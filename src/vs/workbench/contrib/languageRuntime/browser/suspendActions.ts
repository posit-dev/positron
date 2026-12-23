/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandMetadata, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { IAction, toAction } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { ILanguageRuntimeService, IRuntimeSuspendBlocker, IRuntimeSuspendCheck, RuntimeRestoreAction, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { CANCEL_SUSPEND_COMMAND_ID, DELETE_SESSION_COMMAND_ID, ILanguageRuntimeSession, IRuntimeSessionService, MANAGE_SUSPENDED_SESSIONS_COMMAND_ID, RESUME_SESSION_COMMAND_ID, SUSPEND_ENABLED_SETTING, SUSPEND_MAX_SIZE_SETTING, SUSPEND_SESSION_COMMAND_ID } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendStoreService } from '../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { describeSuspendStoreSpace, formatSize, ISuspendStoreSpace, suspendBytesNeeded, suspendStoreSpace } from '../../../services/runtimeSuspendStore/common/suspendStoreSpace.js';
import { IPositronMemoryUsageService } from '../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { showManageSuspendedSessionsModal } from './suspendedSessions/manageSuspendedSessionsModal.js';
import { confirmResumeMemory, IResumeMemoryServices } from './suspendedSessions/resumeMemoryCheck.js';
import { chooseResumeInterpreter, IMissingInterpreterServices } from './suspendedSessions/missingInterpreterModal.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';
import { IPositronModalDialogsService } from '../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { IDeleteConsoleOptions, IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { LANGUAGE_RUNTIME_ACTION_CATEGORY } from '../common/languageRuntime.js';

const category = { value: LANGUAGE_RUNTIME_ACTION_CATEGORY, original: 'Interpreter' };

const SUSPEND_ENABLED = ContextKeyExpr.equals(`config.${SUSPEND_ENABLED_SETTING}`, true);

/** Blocker kinds the user can accept by suspending anyway. */
const SOFT_BLOCKERS = new Set(['unserializable', 'child_processes']);

const canSuspend = (session: ILanguageRuntimeSession) => {
	const state = session.getRuntimeState();
	return !!session.checkSuspend &&
		(state === RuntimeState.Idle || state === RuntimeState.Ready || state === RuntimeState.Busy);
};

const isSuspended = (session: ILanguageRuntimeSession) =>
	session.getRuntimeState() === RuntimeState.Suspended;

/** Blocker kinds that mean the session's data doesn't fit in the space left. */
const SPACE_BLOCKERS = new Set(['cache_full', 'disk_full']);

const describeBlockers = (blockers: IRuntimeSuspendBlocker[]) =>
	blockers.map(b => b.objects?.length ? `${b.message} (${b.objects.join(', ')})` : b.message).join('\n');

/**
 * Explains that a session doesn't fit: the size of its data, the space that
 * takes, and the space left and what limits it. Undefined if the store
 * doesn't say.
 */
async function describeNoSpace({ suspendStoreService }: ISuspendServices, check: IRuntimeSuspendCheck): Promise<{ text: string; limit: ISuspendStoreSpace['limit'] } | undefined> {
	const info = await suspendStoreService.getStoreInfo();
	const space = info && suspendStoreSpace(info);
	if (!info || !space || check.estimate_bytes === undefined) {
		return undefined;
	}
	const estimate = check.estimate_bytes;
	const size = check.object_count !== undefined ?
		localize('positron.suspend.sizeOfObjects', "Its data is estimated at {0}, from the size of its {1} objects.", formatSize(estimate), check.object_count) :
		localize('positron.suspend.size', "Its data is estimated at {0}.", formatSize(estimate));
	const text = localize('positron.suspend.noSpace', "{0} Saving it needs about {1}, but there is only {2}.",
		size, formatSize(suspendBytesNeeded(estimate, space)), describeSuspendStoreSpace(info, space));
	return { text, limit: space.limit };
}

/** The services the suspend actions use, taken before any await. */
interface ISuspendServices extends IResumeMemoryServices, IMissingInterpreterServices {
	readonly sessionService: IRuntimeSessionService;
	readonly notificationService: INotificationService;
	readonly quickInputService: IQuickInputService;
	readonly consoleService: IPositronConsoleService;
	readonly commandService: ICommandService;
	readonly progressService: IProgressService;
}

function getServices(accessor: ServicesAccessor): ISuspendServices {
	return {
		sessionService: accessor.get(IRuntimeSessionService),
		runtimeSessionService: accessor.get(IRuntimeSessionService),
		languageRuntimeService: accessor.get(ILanguageRuntimeService),
		notificationService: accessor.get(INotificationService),
		dialogService: accessor.get(IDialogService),
		quickInputService: accessor.get(IQuickInputService),
		consoleService: accessor.get(IPositronConsoleService),
		commandService: accessor.get(ICommandService),
		progressService: accessor.get(IProgressService),
		memoryUsageService: accessor.get(IPositronMemoryUsageService),
		preferencesService: accessor.get(IPreferencesService),
		suspendStoreService: accessor.get(IRuntimeSuspendStoreService),
	};
}

/**
 * The action that helps with a suspend or resume error: restarting a
 * supervisor started without suspend, changing a suspend location that can't
 * be used, or else reading the supervisor log.
 */
function errorAction({ commandService, preferencesService }: ISuspendServices, err: unknown): IAction {
	switch (err instanceof Error ? err.name : undefined) {
		case 'SuspendDisabled':
			return toAction({
				id: 'positron.suspend.restartSupervisor',
				label: localize('positron.suspend.restartSupervisor', "Restart Supervisor"),
				run: () => commandService.executeCommand('positron.supervisor.restartSupervisor')
			});
		case 'SuspendLocationUnusable':
			return toAction({
				id: 'positron.suspend.openLocationSetting',
				label: localize('positron.suspend.openLocationSetting', "Open Settings"),
				run: () => preferencesService.openSettings({ query: '@id:kernelSupervisor.suspend.location' })
			});
		default:
			return toAction({
				id: 'positron.suspend.showSupervisorLog',
				label: localize('positron.suspend.showSupervisorLog', "Show Supervisor Log"),
				run: () => commandService.executeCommand('positron.supervisor.showKernelSupervisorLog')
			});
	}
}

/** Shows a suspend or resume error with the given action, or else the one that helps with it. */
function showError(services: ISuspendServices, message: string, err?: unknown, primary?: IAction) {
	const action = primary ?? errorAction(services, err);
	services.notificationService.notify({ severity: Severity.Error, message, actions: { primary: [action] } });
}

/**
 * Finds the session to act on: the given one, the foreground one, or one the
 * user picks from those that match.
 */
async function resolveSession(
	{ sessionService, quickInputService, notificationService }: ISuspendServices,
	sessionId: unknown,
	mode: 'foreground' | 'pick',
	filter: (session: ILanguageRuntimeSession) => boolean,
	title: string
): Promise<ILanguageRuntimeSession | undefined> {
	if (typeof sessionId === 'string') {
		return sessionService.getSession(sessionId);
	}
	if (mode === 'foreground') {
		return sessionService.foregroundSession;
	}
	const sessions = sessionService.activeSessions.filter(filter);
	if (!sessions.length) {
		notificationService.info(localize('positron.suspend.noSessions', "No sessions are available."));
		return undefined;
	}
	const pick = await quickInputService.pick(
		sessions.map(s => ({ id: s.sessionId, label: s.dynState.sessionName, description: s.getRuntimeState() })),
		{ title }
	);
	return pick && sessionService.getSession(pick.id);
}

/** The result of the suspend command, for programmatic callers. */
interface ISuspendResult {
	readonly suspended: boolean;
	readonly sessionId?: string;
	readonly message?: string;
}

/** The result of the resume command, for programmatic callers. */
interface IResumeResult {
	readonly resumed: boolean;
	readonly sessionId?: string;
	readonly message?: string;
}

/**
 * Suspends a session: a dry run first, then a confirmation when something
 * would be lost. The dry run doesn't look inside objects, so the save can
 * still find some that can't be saved; it then stops, to ask about those.
 */
async function suspendSession(services: ISuspendServices, session: ILanguageRuntimeSession): Promise<ISuspendResult> {
	const { notificationService, dialogService, sessionService } = services;
	const name = session.dynState.sessionName;
	const sessionId = session.sessionId;
	if (!canSuspend(session)) {
		const message = localize('positron.suspend.cannot', "{0} can't be suspended now.", name);
		notificationService.info(message);
		return { suspended: false, sessionId, message };
	}
	try {
		const check = await session.checkSuspend!();
		const hard = check.blockers.filter(b => !SOFT_BLOCKERS.has(b.kind));
		if (hard.length) {
			const noSpace = hard.some(b => SPACE_BLOCKERS.has(b.kind)) ? await describeNoSpace(services, check) : undefined;
			const others = hard.filter(b => !noSpace || !SPACE_BLOCKERS.has(b.kind));
			const detail = [noSpace?.text, others.length ? describeBlockers(others) : undefined].filter(d => !!d).join('\n');
			const configure = noSpace?.limit === 'cache' ? toAction({
				id: 'positron.suspend.configureCacheSize',
				label: localize('positron.suspend.configureCacheSize', "Configure Cache Size"),
				run: () => services.preferencesService.openSettings({ query: `@id:${SUSPEND_MAX_SIZE_SETTING}` })
			}) : undefined;
			const message = localize('positron.suspend.blocked', "{0} can't be suspended:\n{1}", name, detail);
			showError(services, message, undefined, configure);
			return { suspended: false, sessionId, message };
		}
		const confirm = async (detail: string) => (await dialogService.confirm({
			message: localize('positron.suspend.confirm', "Suspend {0}?", name),
			detail,
			primaryButton: localize('positron.suspend.anyway', "Suspend Anyway"),
		})).confirmed;
		const declined = { suspended: false, sessionId, message: localize('positron.suspend.declined', "The user chose not to suspend {0}.", name) };
		if (check.blockers.length && !await confirm(describeBlockers(check.blockers))) {
			return declined;
		}
		const acceptedLoss = check.blockers.some(b => b.kind === 'unserializable');
		try {
			await sessionService.suspendSession(sessionId, check.blockers.length > 0, !acceptedLoss);
		} catch (err) {
			if (!(err instanceof Error) || err.name !== 'SuspendUnserializable') {
				throw err;
			}
			if (!await confirm(localize('positron.suspend.wouldLose', "Some objects can't be saved and will be lost:\n{0}", err.message))) {
				return declined;
			}
			await sessionService.suspendSession(sessionId, true);
		}
		return { suspended: true, sessionId };
	} catch (err) {
		const message = getErrorMessage(err);
		showError(services, message, err);
		return { suspended: false, sessionId, message };
	}
}

async function resumeSession(services: ISuspendServices, session: ILanguageRuntimeSession): Promise<IResumeResult> {
	const name = session.dynState.sessionName;
	const sessionId = session.sessionId;
	const declined = { resumed: false, sessionId, message: localize('positron.suspend.resumeDeclined', "The user chose not to resume {0}.", name) };
	try {
		const runtime = await chooseResumeInterpreter(services, session.runtimeMetadata, name);
		if (runtime === 'delete') {
			await services.commandService.executeCommand(DELETE_SESSION_COMMAND_ID, sessionId);
			return { resumed: false, sessionId, message: localize('positron.suspend.resumeDeleted', "The interpreter of {0} is no longer installed, and the user chose to delete it.", name) };
		}
		if (!runtime || !await confirmResumeMemory(services, sessionId, name)) {
			return declined;
		}
		await services.sessionService.resumeSession(sessionId, runtime);
		return { resumed: true, sessionId };
	} catch (err) {
		const message = localize('positron.suspend.resumeFailed', "Could not resume {0}: {1}", name, getErrorMessage(err));
		showError(services, message);
		return { resumed: false, sessionId, message };
	}
}

async function restoreSession(services: ISuspendServices, sessionId: unknown, action: RuntimeRestoreAction) {
	const session = await resolveSession(services, sessionId, 'foreground', () => true, '');
	if (!session?.restore) {
		return;
	}
	try {
		await session.restore(action);
	} catch (err) {
		services.notificationService.error(getErrorMessage(err));
	}
}

/**
 * Suspends the running sessions so that they survive a supervisor restart,
 * with progress counted in objects processed. Asks before letting sessions exit
 * when they can't be suspended or there isn't space for them. Resolves to
 * the IDs of the sessions it suspended, or undefined to cancel the restart.
 */
async function suspendForSupervisorRestart(services: ISuspendServices): Promise<string[] | undefined> {
	const { sessionService, dialogService, progressService, suspendStoreService } = services;
	const sessions = sessionService.activeSessions.filter(canSuspend);
	if (!sessions.length) {
		return [];
	}
	const confirmExit = async (message: string, detail: string) => (await dialogService.confirm({
		type: Severity.Warning,
		message,
		detail: localize('positron.suspend.restartLost', "{0}\n\nIf you proceed, they will exit and their data will be lost.", detail),
		primaryButton: localize('positron.suspend.proceed', "Proceed"),
	})).confirmed;

	// Check each session, then whether those that can be suspended fit together
	const checked = await Promise.all(sessions.map(async session => {
		try {
			const check = await session.checkSuspend!();
			const hard = check.blockers.filter(b => !SOFT_BLOCKERS.has(b.kind));
			return { session, check, problem: hard.length ? describeBlockers(hard) : undefined };
		} catch (err) {
			return { session, check: undefined, problem: getErrorMessage(err) };
		}
	}));
	const blocked = checked.filter(c => c.problem);
	if (blocked.length && !await confirmExit(
		localize('positron.suspend.restartBlocked', "Some interpreter sessions can't be suspended before the kernel supervisor restarts."),
		blocked.map(c => `${c.session.dynState.sessionName}: ${c.problem}`).join('\n'))) {
		return undefined;
	}
	const toSuspend = checked.filter(c => !c.problem);
	if (!toSuspend.length) {
		return [];
	}
	const estimate = toSuspend.reduce((sum, c) => sum + (c.check?.estimate_bytes ?? 0), 0);
	const info = await suspendStoreService.getStoreInfo();
	const space = info && suspendStoreSpace(info);
	if (info && space && suspendBytesNeeded(estimate, space) > space.bytes) {
		return await confirmExit(
			localize('positron.suspend.restartNoSpace', "There isn't enough space to suspend the interpreter sessions before the kernel supervisor restarts."),
			localize('positron.suspend.restartNoSpaceDetail', "Their data is estimated at {0}. Saving it needs about {1}, but there is only {2}.",
				formatSize(estimate), formatSize(suspendBytesNeeded(estimate, space)), describeSuspendStoreSpace(info, space))) ? [] : undefined;
	}

	const total = toSuspend.reduce((sum, c) => sum + (c.check?.object_count ?? 0), 0);
	const results = await progressService.withProgress({
		location: ProgressLocation.Notification,
		title: localize('positron.suspend.restartProgress', "Suspending interpreter sessions to restart the kernel supervisor"),
		total: total || undefined,
	}, async progress => {
		const done = new Map<string, number>();
		let reported = 0;
		const disposables = new DisposableStore();
		for (const { session } of toSuspend) {
			const listener = session.onDidChangeSuspendProgress?.(p => {
				done.set(session.sessionId, p.objects_done ?? 0);
				const saved = Math.min(total, [...done.values()].reduce((sum, n) => sum + n, 0));
				if (total) {
					progress.report({
						increment: saved - reported,
						message: localize('positron.suspend.restartSaved', "{0} of {1} objects processed", saved, total),
					});
				}
				reported = saved;
			});
			if (listener) {
				disposables.add(listener);
			}
		}
		try {
			return await Promise.allSettled(toSuspend.map(c => sessionService.suspendSession(c.session.sessionId, true)));
		} finally {
			disposables.dispose();
		}
	});

	const suspended = toSuspend.filter((_, i) => results[i].status === 'fulfilled').map(c => c.session.sessionId);
	const failed = results.flatMap(r => r.status === 'rejected' ? [getErrorMessage(r.reason)] : []);
	if (failed.length && !await confirmExit(
		localize('positron.suspend.restartFailed', "Some interpreter sessions could not be suspended before the kernel supervisor restarts."),
		failed.join('\n'))) {
		await Promise.allSettled(suspended.map(id => sessionService.resumeSession(id)));
		return undefined;
	}
	return suspended;
}

const sessionIdArg: Pick<ICommandMetadata, 'args'> = {
	args: [{
		name: 'sessionId',
		description: 'The ID of the session. When omitted, the command picks or uses the foreground session.',
		isOptional: true,
		schema: { type: 'string' },
	}]
};

/** The session argument of the commands agents call; omitting it waits on the user. */
const agentSessionIdArg = (verb: string): Pick<ICommandMetadata, 'args'> => ({
	args: [{
		name: 'sessionId',
		description: `The ID of the session to ${verb}. Always supply this when running the command programmatically: with no ID the command opens a session picker and waits for the user to choose one.`,
		isOptional: true,
		schema: { type: 'string' },
	}]
});

const noSessionMessage = (sessionId: unknown) => typeof sessionId === 'string' ?
	localize('positron.suspend.noSuchSession', "No session has the ID {0}.", sessionId) :
	localize('positron.suspend.noSessionPicked', "No session was chosen.");

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SUSPEND_SESSION_COMMAND_ID,
			title: localize2('positron.suspend.suspendSession', "Suspend Interpreter Session..."),
			category, f1: true, precondition: SUSPEND_ENABLED,
			metadata: {
				description: localize('positron.suspend.suspendSession.description', "Suspend an interpreter session to free its memory: its variables are saved to disk and its process exits. The session stays listed with state 'suspended' and can be resumed later with its variables restored. Asks the user to confirm when some objects can't be saved or child processes would be stopped."),
				agentCompatible: true,
				...agentSessionIdArg('suspend'),
				returns: 'An object with suspended, sessionId, and message. suspended is true once the session has saved its state and its process has exited. When suspended is false, message explains why: the session is not idle or busy, it does not support suspend, there is no space to save it, the user declined, or the suspend failed.',
			},
		});
	}
	async run(accessor: ServicesAccessor, sessionId?: unknown): Promise<ISuspendResult> {
		const services = getServices(accessor);
		const session = await resolveSession(services, sessionId, 'pick', canSuspend,
			localize('positron.suspend.pickSuspend', "Select Session To Suspend"));
		return session ? suspendSession(services, session) : { suspended: false, message: noSessionMessage(sessionId) };
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.language.runtime.suspendActiveSession',
			title: localize2('positron.suspend.suspendActiveSession', "Suspend Active Interpreter Session"),
			category, f1: true, precondition: SUSPEND_ENABLED,
		});
	}
	async run(accessor: ServicesAccessor) {
		const services = getServices(accessor);
		const session = services.sessionService.foregroundSession;
		if (session) {
			await suspendSession(services, session);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: RESUME_SESSION_COMMAND_ID,
			title: localize2('positron.suspend.resumeSession', "Resume Interpreter Session..."),
			category, f1: true, precondition: SUSPEND_ENABLED,
			metadata: {
				description: localize('positron.suspend.resumeSession.description', "Resume a suspended interpreter session: start a new process for it and restore its saved variables. Asks the user to confirm when resuming may not fit in the memory available, and to choose another interpreter or delete the session when its interpreter is no longer installed."),
				agentCompatible: true,
				...agentSessionIdArg('resume'),
				returns: 'An object with resumed, sessionId, and message. resumed is true once the session is ready to run code; its saved variables may still be loading. When resumed is false, message explains why: the session is not suspended, the user declined, the user deleted it because its interpreter is no longer installed, or the resume failed.',
			},
		});
	}
	async run(accessor: ServicesAccessor, sessionId?: unknown): Promise<IResumeResult> {
		const services = getServices(accessor);
		const session = await resolveSession(services, sessionId, 'pick', isSuspended,
			localize('positron.suspend.pickResume', "Select Session To Resume"));
		return session ? resumeSession(services, session) : { resumed: false, message: noSessionMessage(sessionId) };
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.language.runtime.resumeActiveSession',
			title: localize2('positron.suspend.resumeActiveSession', "Resume Active Interpreter Session"),
			category, f1: true, precondition: SUSPEND_ENABLED,
		});
	}
	async run(accessor: ServicesAccessor) {
		const services = getServices(accessor);
		const session = services.sessionService.foregroundSession;
		if (session) {
			await resumeSession(services, session);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CANCEL_SUSPEND_COMMAND_ID,
			title: localize2('positron.suspend.cancel', "Cancel Suspending Interpreter Session"),
			category, f1: true, precondition: SUSPEND_ENABLED,
			metadata: { description: 'Cancel a suspend in progress', ...sessionIdArg },
		});
	}
	async run(accessor: ServicesAccessor, sessionId?: unknown) {
		const services = getServices(accessor);
		const session = await resolveSession(services, sessionId, 'foreground', () => true, '');
		try {
			await session?.cancelSuspend?.();
		} catch (err) {
			services.notificationService.error(getErrorMessage(err));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: DELETE_SESSION_COMMAND_ID,
			title: localize2('positron.suspend.delete', "Delete Interpreter Session"),
			category,
			metadata: { description: 'Delete a session; a suspended session loses its saved state, so the user is asked first unless skipConfirmation is set', ...sessionIdArg },
		});
	}
	async run(accessor: ServicesAccessor, sessionId?: unknown, options?: IDeleteConsoleOptions) {
		if (typeof sessionId === 'string') {
			await accessor.get(IPositronConsoleService).deleteConsole(sessionId, options);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.language.runtime.suspendForSupervisorRestart',
			title: localize2('positron.suspend.suspendForSupervisorRestart', "Suspend Interpreter Sessions for Supervisor Restart"),
			category,
			metadata: { description: 'Suspend the running sessions before the supervisor restarts; returns the IDs of those suspended, or undefined to cancel the restart' },
		});
	}
	run(accessor: ServicesAccessor) {
		return suspendForSupervisorRestart(getServices(accessor));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.language.runtime.pauseRestore',
			title: localize2('positron.suspend.pauseRestore', "Pause Restoring Interpreter Session"),
			category, f1: true, precondition: SUSPEND_ENABLED,
			metadata: { description: 'Pause loading saved objects', ...sessionIdArg },
		});
	}
	run(accessor: ServicesAccessor, sessionId?: unknown) {
		return restoreSession(getServices(accessor), sessionId, 'pause');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.language.runtime.continueRestore',
			title: localize2('positron.suspend.continueRestore', "Continue Restoring Interpreter Session"),
			category, f1: true, precondition: SUSPEND_ENABLED,
			metadata: { description: 'Continue loading saved objects', ...sessionIdArg },
		});
	}
	run(accessor: ServicesAccessor, sessionId?: unknown) {
		return restoreSession(getServices(accessor), sessionId, 'load');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.language.runtime.discardUnrestored',
			title: localize2('positron.suspend.discard', "Discard Unrestored Objects"),
			category, f1: true, precondition: SUSPEND_ENABLED,
			metadata: { description: 'Discard saved objects that are not loaded yet or failed to load', ...sessionIdArg },
		});
	}
	run(accessor: ServicesAccessor, sessionId?: unknown) {
		return restoreSession(getServices(accessor), sessionId, 'discard');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: MANAGE_SUSPENDED_SESSIONS_COMMAND_ID,
			title: localize2('positron.suspend.manage', "Manage Suspended Interpreter Sessions"),
			category, f1: true, precondition: SUSPEND_ENABLED,
		});
	}
	run(accessor: ServicesAccessor) {
		showManageSuspendedSessionsModal({
			commandService: accessor.get(ICommandService),
			dialogService: accessor.get(IDialogService),
			editorService: accessor.get(IEditorService),
			languageRuntimeService: accessor.get(ILanguageRuntimeService),
			memoryUsageService: accessor.get(IPositronMemoryUsageService),
			modalDialogsService: accessor.get(IPositronModalDialogsService),
			notificationService: accessor.get(INotificationService),
			preferencesService: accessor.get(IPreferencesService),
			runtimeSessionService: accessor.get(IRuntimeSessionService),
			suspendStoreService: accessor.get(IRuntimeSuspendStoreService),
		});
	}
});
