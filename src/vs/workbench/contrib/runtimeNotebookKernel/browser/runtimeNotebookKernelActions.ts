/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { KeyChord, KeyCode } from '../../../../base/common/keyCodes.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { RuntimeExitReason } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { INotebookLanguageRuntimeSession, IRuntimeSessionService, RESUME_SESSION_COMMAND_ID, SessionStartReasonId, SUSPEND_ENABLED_SETTING, SUSPEND_SESSION_COMMAND_ID } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IActiveNotebookEditor } from '../../notebook/browser/notebookBrowser.js';
import { NOTEBOOK_KERNEL } from '../../notebook/common/notebookContextKeys.js';
import { IPositronNotebookInstance } from '../../positronNotebook/browser/IPositronNotebookInstance.js';
import { POSITRON_NOTEBOOK_COMMAND_MODE } from '../../positronNotebook/browser/positronNotebook.contribution.js';
import { PositronNotebookInstance } from '../../positronNotebook/browser/PositronNotebookInstance.js';
import { IPositronNotebookService } from '../../positronNotebook/browser/positronNotebookService.js';
import { POSITRON_NOTEBOOK_EDITOR_ID, usingPositronNotebooks } from '../../positronNotebook/common/positronNotebookCommon.js';
import { ActiveNotebookHasRunningRuntime, ActiveNotebookRuntimeSuspended, isNotebookEditorInput } from '../common/activeRuntimeNotebookContextManager.js';
import { IRuntimeNotebookKernelService } from '../common/interfaces/runtimeNotebookKernelService.js';
import { POSITRON_RUNTIME_NOTEBOOK_KERNELS_EXTENSION_ID } from '../common/runtimeNotebookKernelConfig.js';

const category = localize2('positron.runtimeNotebookKernel.category', "Notebook");

/** Whether a Positron kernel is selected for the active notebook. */
const NOTEBOOK_POSITRON_KERNEL_SELECTED = ContextKeyExpr.regex(NOTEBOOK_KERNEL.key, new RegExp(`${POSITRON_RUNTIME_NOTEBOOK_KERNELS_EXTENSION_ID}\/.*`));

/** The context for actions run from the VSCode notebook editor toolbar. */
interface INotebookEditorToolbarContext {
	ui: boolean;
	notebookEditor: IActiveNotebookEditor;
	source: 'notebookToolbar';
}

/** The context for actions run from the Positron notebook editor action bar. */
export interface IPositronNotebookActionBarContext {
	/** The active notebook instance */
	instance: IPositronNotebookInstance;
}

function isPositronNotebookActionBarContext(obj: unknown): obj is IPositronNotebookActionBarContext {
	const context = obj as IPositronNotebookActionBarContext;
	return !!context &&
		context.instance instanceof PositronNotebookInstance;
}

function isNotebookEditorToolbarContext(obj: unknown): obj is INotebookEditorToolbarContext {
	const context = obj as INotebookEditorToolbarContext;
	return !!context && context.source === 'notebookToolbar' && !!context.notebookEditor?.textModel;
}

/** The context for actions in a notebook using a language runtime kernel. */
interface IRuntimeNotebookKernelActionContext {
	/** The notebook's URI */
	notebookUri: URI;
	viewType?: string;
	/** The notebook's language runtime session, if any */
	runtimeSession: INotebookLanguageRuntimeSession | undefined;
	/** The source of the action */
	source: {
		id: 'positronNotebookActionBar' | 'vscodeNotebookToolbar' | 'command';
		/** Debug message noting the source of the action */
		debugMessage: string;
	};
}

abstract class BaseRuntimeNotebookKernelAction extends Action2 {
	abstract runWithContext(accessor: ServicesAccessor, context: IRuntimeNotebookKernelActionContext): Promise<void>;

	override async run(
		accessor: ServicesAccessor,
		context?: INotebookEditorToolbarContext | IPositronNotebookActionBarContext | URI
	): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const runtimeSessionService = accessor.get(IRuntimeSessionService);

		/**
		 * Resolve the notebook URI and source. The action is invoked from four places
		 * and each has its own context shape:
		 * - kernel badge dropdown: IPositronNotebookActionBarContext (instance)
		 * - VSCode notebook toolbar: INotebookEditorToolbarContext (notebookEditor)
		 * - editor action bar button: URI (the active editor's resource)
		 * - command palette: undefined (look up active editor)
		 */
		let notebookUri: URI;
		let source: IRuntimeNotebookKernelActionContext['source'];
		if (isPositronNotebookActionBarContext(context)) {
			source = {
				id: 'positronNotebookActionBar',
				debugMessage: `User clicked ${this.desc.id} button in Positron notebook editor toolbar`,
			};
			notebookUri = context.instance.uri;
			context.instance.grabFocus();
		} else if (isNotebookEditorToolbarContext(context)) {
			source = {
				id: 'vscodeNotebookToolbar',
				debugMessage: `User clicked ${this.desc.id} button in VSCode notebook editor toolbar`
			};
			notebookUri = context.notebookEditor.textModel.uri;
		} else if (URI.isUri(context)) {
			source = {
				id: 'positronNotebookActionBar',
				debugMessage: `User clicked ${this.desc.id} button in Positron notebook editor action bar`,
			};
			notebookUri = context;
			accessor.get(IPositronNotebookService).listInstances(notebookUri)[0]?.grabFocus();
		} else {
			source = {
				id: 'command',
				debugMessage: `${this.desc.id} notebook kernel command executed`,
			};
			const activeEditor = editorService.activeEditor;
			if (!isNotebookEditorInput(activeEditor)) {
				throw new Error(`No active notebook. Command ${this.desc.id} should only be available when a notebook is active.`);
			}
			notebookUri = activeEditor.resource;
		}

		const runtimeSession = runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);

		return this.runWithContext(accessor, { notebookUri, runtimeSession, source });
	}
}

/** Restart the active runtime notebook kernel. */
export class RuntimeNotebookKernelRestartAction extends BaseRuntimeNotebookKernelAction {
	public static readonly ID = 'positron.runtimeNotebookKernel.restart';

	constructor() {
		super({
			id: RuntimeNotebookKernelRestartAction.ID,
			title: localize2('positron.command.restartNotebookInterpreter', 'Restart Kernel'),
			positronActionBarOptions: {
				controlType: 'button',
				displayTitle: false
			},
			icon: Codicon.positronRestartRuntimeThin,
			f1: true,
			category,
			precondition: NOTEBOOK_POSITRON_KERNEL_SELECTED,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyChord(KeyCode.Digit0, KeyCode.Digit0),
				when: POSITRON_NOTEBOOK_COMMAND_MODE,
			},
			menu: [
				// VSCode notebooks
				{
					id: MenuId.NotebookToolbar,
					group: 'navigation/execute@5',
					order: 5,
					when: NOTEBOOK_POSITRON_KERNEL_SELECTED
				},
				// Positron notebooks
				{
					id: MenuId.EditorActionsRight,
					group: 'navigation',
					order: 10,
					when: ContextKeyExpr.equals('activeEditor', POSITRON_NOTEBOOK_EDITOR_ID),
				}
			]
		});
	}

	override async runWithContext(accessor: ServicesAccessor, context: IRuntimeNotebookKernelActionContext): Promise<void> {
		const { runtimeSession: session, notebookUri } = context;

		const configurationService = accessor.get(IConfigurationService);
		const progressService = accessor.get(IProgressService);
		const notificationService = accessor.get(INotificationService);
		const runtimeSessionService = accessor.get(IRuntimeSessionService);

		if (!session) {
			if (!notebookUri) {
				throw new Error(`No session or URI found for active notebook. Command ${this.desc.id} should only be enabled when a URI is available.`);
			}

			// If trying to restart with no active session, start a new session
			const runtimeNotebookKernelService = accessor.get(IRuntimeNotebookKernelService);
			await runtimeNotebookKernelService.ensureSessionStarted(notebookUri, { id: SessionStartReasonId.NotebookKernelRestart });
			return;
		}

		// Restart the session.
		try {
			const restart = () => runtimeSessionService.restartSession(session.metadata.sessionId, context.source.debugMessage);
			// Don't show a progress bar if using Positron notebooks
			if (usingPositronNotebooks(configurationService)) {
				await restart();
			} else {
				await progressService.withProgress({
					location: ProgressLocation.Notification,
					title: localize("positron.notebook.restart.restarting", "Restarting {0} interpreter for '{1}'",
						session.runtimeMetadata.runtimeName, session.metadata.notebookUri.fsPath),
				}, restart);
			}
		} catch (error) {
			notificationService.error(
				localize("positron.notebook.restart.failed", "Restarting {0} interpreter for '{1}' failed. Reason: {2}",
					session.runtimeMetadata.runtimeName, session.metadata.notebookUri.fsPath, error.message));
		}
	}
}

/** Shutdown the active runtime notebook kernel. */
export class RuntimeNotebookKernelShutdownAction extends BaseRuntimeNotebookKernelAction {
	public static readonly ID = 'positron.runtimeNotebookKernel.shutdown';

	constructor() {
		super({
			id: RuntimeNotebookKernelShutdownAction.ID,
			title: localize2('positron.command.shutdownNotebookInterpreter', 'Shutdown Kernel'),
			positronActionBarOptions: {
				controlType: 'button',
				displayTitle: false
			},
			icon: Codicon.positronPowerButtonThin,
			f1: true,
			category,
			precondition: ActiveNotebookHasRunningRuntime,
			menu: [
				// Positron notebooks
				{
					id: MenuId.PositronNotebookKernelSubmenu,
					order: 20,
				}
			]
		});
	}

	override async runWithContext(accessor: ServicesAccessor, context: IRuntimeNotebookKernelActionContext): Promise<void> {
		const session = context.runtimeSession;
		if (!session) {
			// If there's already no session, nothing to do
			return;
		}

		const configurationService = accessor.get(IConfigurationService);
		const progressService = accessor.get(IProgressService);
		const notificationService = accessor.get(INotificationService);
		const runtimeSessionService = accessor.get(IRuntimeSessionService);

		// Shutdown the session.
		try {
			const shutdown = () => runtimeSessionService.shutdownNotebookSession(session.metadata.notebookUri, RuntimeExitReason.Shutdown, context.source.debugMessage);
			// Don't show a progress bar if using Positron notebooks
			if (usingPositronNotebooks(configurationService)) {
				await shutdown();
			} else {
				await progressService.withProgress({
					location: ProgressLocation.Notification,
					title: localize("positron.notebook.shutdown.shuttingDown", "Shutting down {0} interpreter for '{1}'",
						session.runtimeMetadata.runtimeName, session.metadata.notebookUri.fsPath),
				}, shutdown);
			}
		} catch (error) {
			notificationService.error(
				localize("positron.notebook.shutdown.failed", "Shutting down {0} interpreter for '{1}' failed. Reason: {2}",
					session.runtimeMetadata.runtimeName, session.metadata.notebookUri.fsPath, error.message));
		}
	}
}

const SUSPEND_ENABLED = ContextKeyExpr.equals(`config.${SUSPEND_ENABLED_SETTING}`, true);

/** Suspend the active runtime notebook kernel. */
export class RuntimeNotebookKernelSuspendAction extends BaseRuntimeNotebookKernelAction {
	public static readonly ID = 'positron.runtimeNotebookKernel.suspend';

	constructor() {
		const when = ContextKeyExpr.and(SUSPEND_ENABLED, ActiveNotebookHasRunningRuntime);
		super({
			id: RuntimeNotebookKernelSuspendAction.ID,
			title: localize2('positron.command.suspendNotebookInterpreter', 'Suspend Kernel'),
			f1: true,
			category,
			precondition: when,
			menu: [{ id: MenuId.PositronNotebookKernelSubmenu, order: 30, when }]
		});
	}

	override async runWithContext(accessor: ServicesAccessor, context: IRuntimeNotebookKernelActionContext): Promise<void> {
		if (context.runtimeSession) {
			await accessor.get(ICommandService).executeCommand(
				SUSPEND_SESSION_COMMAND_ID, context.runtimeSession.sessionId);
		}
	}
}

/** Resume the active runtime notebook kernel. */
export class RuntimeNotebookKernelResumeAction extends BaseRuntimeNotebookKernelAction {
	public static readonly ID = 'positron.runtimeNotebookKernel.resume';

	constructor() {
		const when = ContextKeyExpr.and(SUSPEND_ENABLED, ActiveNotebookRuntimeSuspended);
		super({
			id: RuntimeNotebookKernelResumeAction.ID,
			title: localize2('positron.command.resumeNotebookInterpreter', 'Resume Kernel'),
			f1: true,
			category,
			precondition: when,
			menu: [{ id: MenuId.PositronNotebookKernelSubmenu, order: 30, when }]
		});
	}

	override async runWithContext(accessor: ServicesAccessor, context: IRuntimeNotebookKernelActionContext): Promise<void> {
		if (context.runtimeSession) {
			await accessor.get(ICommandService).executeCommand(RESUME_SESSION_COMMAND_ID, context.runtimeSession.sessionId);
		}
	}
}

export function registerRuntimeNotebookKernelActions(): void {
	registerAction2(RuntimeNotebookKernelRestartAction);
	registerAction2(RuntimeNotebookKernelShutdownAction);
	registerAction2(RuntimeNotebookKernelSuspendAction);
	registerAction2(RuntimeNotebookKernelResumeAction);
}
