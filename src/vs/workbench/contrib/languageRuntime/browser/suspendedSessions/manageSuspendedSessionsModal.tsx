/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './manageSuspendedSessionsModal.css';

// React.
import { useEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { fromNow } from '../../../../../base/common/date.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ByteSize } from '../../../../../platform/files/common/files.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IMemoryUsageSnapshot, IPositronMemoryUsageService } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { ProgressBar } from '../../../../../base/browser/ui/positronComponents/progressBar.js';
import { PositronDynamicModalDialog } from '../../../../browser/positronComponents/positronDynamicModalDialog/positronDynamicModalDialog.js';
import { FooterButton } from '../../../../browser/positronComponents/positronDynamicModalDialog/components/footerButton.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { DELETE_SESSION_COMMAND_ID, IRuntimeSessionService, RESUME_SESSION_COMMAND_ID } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreInfo, IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { buildSessionGroups, ISessionRow, SessionRowAction } from './suspendedSessionsModel.js';

/** The command that suspends a session, with a dry run and confirmation first. */
const SUSPEND_SESSION_COMMAND_ID = 'workbench.action.language.runtime.suspendSession';

/** The services the dialog uses. */
export interface IManageSuspendedSessionsServices {
	readonly commandService: ICommandService;
	readonly memoryUsageService: IPositronMemoryUsageService;
	readonly modalDialogsService: IPositronModalDialogsService;
	readonly notificationService: INotificationService;
	readonly runtimeSessionService: IRuntimeSessionService;
	readonly suspendStoreService: IRuntimeSuspendStoreService;
}

interface ManageSuspendedSessionsModalProps {
	readonly renderer: PositronModalReactRenderer;
	readonly services: IManageSuspendedSessionsServices;
}

const actionLabels: Record<SessionRowAction, string> = {
	suspend: localize('positron.suspendedSessions.suspend', "Suspend"),
	resume: localize('positron.suspendedSessions.resume', "Resume"),
	adopt: localize('positron.suspendedSessions.adopt', "Open Here"),
	open: localize('positron.suspendedSessions.open', "Open Workspace"),
	delete: localize('positron.suspendedSessions.delete', "Delete"),
};

/** Describes a row's memory and disk use. */
function describeSize(row: ISessionRow): string | undefined {
	const memory = row.size?.memoryBytes;
	const disk = row.size?.diskBytes;
	if (!row.suspended) {
		return memory !== undefined ?
			localize('positron.suspendedSessions.memory', "{0} memory", ByteSize.formatSize(memory)) : undefined;
	}
	if (disk === undefined) {
		return undefined;
	}
	return memory !== undefined ?
		localize('positron.suspendedSessions.diskAndMemory', "{0} on disk ({1} in memory)",
			ByteSize.formatSize(disk), ByteSize.formatSize(memory)) :
		localize('positron.suspendedSessions.disk', "{0} on disk", ByteSize.formatSize(disk));
}

/** A labeled usage bar. */
const UsageBar = (props: { label: string; used: number; max: number; text: string }) => (
	<div className='usage'>
		<span className='usage-label'>{props.label}</span>
		<ProgressBar max={props.max} value={props.used} />
		<span className='usage-text'>{props.text}</span>
	</div>
);

/**
 * The Manage Suspended Sessions dialog: this window's sessions, and the
 * suspended sessions of every workspace, with what can be done to each.
 */
const ManageSuspendedSessionsModal = ({ renderer, services }: ManageSuspendedSessionsModalProps) => {
	const [records, setRecords] = useState<IRuntimeSuspendedSessionInfo[]>([]);
	const [storeInfo, setStoreInfo] = useState<IRuntimeSuspendStoreInfo | undefined>();
	const [error, setError] = useState<string | undefined>();
	const [snapshot, setSnapshot] = useState<IMemoryUsageSnapshot | undefined>(() => services.memoryUsageService.currentSnapshot);
	const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
	const [, setSessionsChanged] = useState(0);
	const sectionsRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const disposables = new DisposableStore();
		const refresh = async () => {
			try {
				const [list, info] = await Promise.all([
					services.suspendStoreService.listSuspendedSessions(),
					services.suspendStoreService.getStoreInfo(),
				]);
				setRecords(list);
				setStoreInfo(info);
				setError(undefined);
			} catch (err) {
				setError(getErrorMessage(err));
			}
		};
		const sessionsChanged = () => setSessionsChanged(n => n + 1);
		disposables.add(services.suspendStoreService.onDidChangeStore(refresh));
		disposables.add(services.runtimeSessionService.onWillStartSession(sessionsChanged));
		disposables.add(services.runtimeSessionService.onDidChangeRuntimeState(e => {
			sessionsChanged();
			if (e.new_state === RuntimeState.Suspended || e.new_state === RuntimeState.Exited) {
				refresh();
			}
		}));
		disposables.add(services.runtimeSessionService.onDidDeleteRuntimeSession(() => {
			sessionsChanged();
			refresh();
		}));
		disposables.add(services.memoryUsageService.onDidUpdateMemoryUsage(setSnapshot));
		refresh();
		return () => disposables.dispose();
	}, [services]);

	const memory = new Map(snapshot?.kernelSessions.map(s => [s.sessionId, s.memoryBytes]) ?? []);
	const groups = buildSessionGroups(services.runtimeSessionService.activeSessions, records, memory);

	const run = async (row: ISessionRow, action: SessionRowAction) => {
		if (action === 'delete') {
			const confirmed = await services.modalDialogsService.showSimpleModalDialogPrompt(
				localize('positron.suspendedSessions.confirmDelete', "Delete {0}?", row.name),
				row.suspended ?
					localize('positron.suspendedSessions.confirmDeleteSaved', "Its saved data will be deleted.") :
					localize('positron.suspendedSessions.confirmDeleteLive', "The session will end and its data in memory will be lost."),
				actionLabels.delete,
			);
			if (!confirmed) {
				return;
			}
		}
		setPending(current => new Set(current).add(row.sessionId));
		try {
			switch (action) {
				case 'suspend':
					await services.commandService.executeCommand(SUSPEND_SESSION_COMMAND_ID, row.sessionId);
					break;
				case 'resume':
					if (row.session) {
						await services.commandService.executeCommand(RESUME_SESSION_COMMAND_ID, row.sessionId);
					} else {
						await services.suspendStoreService.adoptSuspendedSession(row.sessionId);
					}
					break;
				case 'adopt':
					await services.suspendStoreService.adoptSuspendedSession(row.sessionId);
					break;
				case 'open':
					await services.commandService.executeCommand('vscode.openFolder',
						URI.parse(row.workspaceUri!), { forceNewWindow: true });
					break;
				case 'delete':
					if (row.session) {
						await services.commandService.executeCommand(DELETE_SESSION_COMMAND_ID, row.sessionId);
					} else {
						await services.suspendStoreService.deleteSuspendedSession(row.sessionId);
					}
					break;
			}
			// The row's buttons go away with it, so keep focus in the dialog.
			if (action === 'delete' || action === 'adopt' || (action === 'resume' && !row.session)) {
				sectionsRef.current?.focus();
			}
		} catch (err) {
			services.notificationService.error(getErrorMessage(err));
		} finally {
			setPending(current => {
				const next = new Set(current);
				next.delete(row.sessionId);
				return next;
			});
		}
	};

	const renderRow = (row: ISessionRow) => {
		const busy = pending.has(row.sessionId);
		const details = [
			describeSize(row),
			row.lastUsed !== undefined ?
				localize('positron.suspendedSessions.used', "Used {0}", fromNow(row.lastUsed, true)) : undefined,
		].filter(detail => !!detail).join(', ');
		return (
			<li key={row.sessionId} aria-label={row.name} className='session-row'>
				<span aria-hidden='true' className={`codicon codicon-${row.suspended ? 'debug-pause' : 'circle-filled'}`} />
				<div className='session-text'>
					<div className='session-name'>{row.name}</div>
					<div className='session-details'>
						{busy ? localize('positron.suspendedSessions.working', "Working...") : row.status}
						{details && <span>{', '}{details}</span>}
					</div>
				</div>
				<div className='session-actions'>
					{row.actions.map(action =>
						<button
							key={action}
							aria-label={`${actionLabels[action]} ${row.name}`}
							className='monaco-text-button'
							disabled={busy}
							onClick={() => run(row, action)}
						>
							{actionLabels[action]}
						</button>
					)}
				</div>
			</li>
		);
	};

	const usedMemory = snapshot ? snapshot.totalSystemMemory - snapshot.freeSystemMemory : 0;
	return (
		<PositronDynamicModalDialog
			content={
				<div className='manage-suspended-sessions'>
					<div className='usage-bars'>
						{snapshot && <UsageBar
							label={localize('positron.suspendedSessions.memoryLabel', "Memory")}
							max={snapshot.totalSystemMemory}
							text={localize('positron.suspendedSessions.memoryUsage', "{0} of {1} in use",
								ByteSize.formatSize(usedMemory), ByteSize.formatSize(snapshot.totalSystemMemory))}
							used={usedMemory}
						/>}
						{storeInfo && <UsageBar
							label={localize('positron.suspendedSessions.diskLabel', "Disk")}
							max={storeInfo.maxBytes}
							text={localize('positron.suspendedSessions.diskUsage', "{0} of {1} used by suspended sessions",
								ByteSize.formatSize(storeInfo.usedBytes), ByteSize.formatSize(storeInfo.maxBytes))}
							used={storeInfo.usedBytes}
						/>}
					</div>
					{error && <div className='store-error' role='alert'>{error}</div>}
					<div ref={sectionsRef} className='session-sections positron-scrollbar' tabIndex={-1}>
						{groups.length === 0 &&
							<div className='no-sessions'>{localize('positron.suspendedSessions.none', "There are no sessions.")}</div>}
						{groups.map(({ label, rows }) =>
							<section key={label} aria-label={label}>
								<h3 className='session-section'>{label}</h3>
								<ul className='session-list'>{rows.map(renderRow)}</ul>
							</section>
						)}
					</div>
				</div>
			}
			footer={
				<div className='manage-suspended-sessions-footer'>
					<FooterButton default onPressed={() => renderer.dispose()}>
						{localize('positron.suspendedSessions.close', "Close")}
					</FooterButton>
				</div>
			}
			renderer={renderer}
			title={localize('positron.suspendedSessions.title', "Manage Sessions")}
			width={640}
			onCancel={() => renderer.dispose()}
		/>
	);
};

/**
 * Shows the Manage Suspended Sessions dialog.
 */
export function showManageSuspendedSessionsModal(services: IManageSuspendedSessionsServices) {
	const renderer = new PositronModalReactRenderer();
	renderer.render(<ManageSuspendedSessionsModal renderer={renderer} services={services} />);
}
