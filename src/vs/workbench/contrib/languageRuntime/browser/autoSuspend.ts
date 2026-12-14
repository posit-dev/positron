/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../base/common/async.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { LanguageRuntimeSessionMode, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { AUTO_SUSPEND_CONSOLE_SETTING, AUTO_SUSPEND_NOTEBOOK_SETTING, ILanguageRuntimeSession, IRuntimeSessionService, SUSPEND_ENABLED_SETTING } from '../../../services/runtimeSession/common/runtimeSessionService.js';

/**
 * Suspends sessions that have been idle and out of sight for the time their
 * setting gives, to free their memory. A console is in sight while it is in
 * the foreground; a notebook while it is showing in an editor.
 */
export class AutoSuspendContribution extends Disposable implements IWorkbenchContribution {
	/** A timer for each session waiting to be suspended, by session ID. */
	private readonly _timers = this._register(new DisposableMap<string>());

	constructor(
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@IEditorService private readonly _editorService: IEditorService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(this._runtimeSessionService.onDidChangeRuntimeState(() => this._update()));
		this._register(this._runtimeSessionService.onDidChangeForegroundSession(() => this._update()));
		this._register(this._runtimeSessionService.onDidUpdateNotebookSessionUri(() => this._update()));
		this._register(this._editorService.onDidVisibleEditorsChange(() => this._update()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AUTO_SUSPEND_CONSOLE_SETTING) ||
				e.affectsConfiguration(AUTO_SUSPEND_NOTEBOOK_SETTING) ||
				e.affectsConfiguration(SUSPEND_ENABLED_SETTING)) {
				this._timers.clearAndDisposeAll();
				this._update();
			}
		}));
		this._update();
	}

	/** Starts a timer for each session that is now waiting, and stops the others. */
	private _update(): void {
		const waiting = new Set<string>();
		for (const session of this._runtimeSessionService.activeSessions) {
			const seconds = this._secondsToWait(session);
			if (!seconds) {
				continue;
			}
			waiting.add(session.sessionId);
			if (!this._timers.has(session.sessionId)) {
				this._timers.set(session.sessionId, disposableTimeout(() => this._suspend(session), seconds * 1000));
			}
		}
		for (const sessionId of [...this._timers.keys()]) {
			if (!waiting.has(sessionId)) {
				this._timers.deleteAndDispose(sessionId);
			}
		}
	}

	/** The seconds the session waits before it is suspended; 0 if it isn't to be suspended now. */
	private _secondsToWait(session: ILanguageRuntimeSession): number {
		if (!session.suspend || this._configurationService.getValue<boolean>(SUSPEND_ENABLED_SETTING) !== true) {
			return 0;
		}
		const state = session.getRuntimeState();
		if ((state !== RuntimeState.Idle && state !== RuntimeState.Ready) ||
			this._runtimeSessionService.foregroundSession?.sessionId === session.sessionId) {
			return 0;
		}
		switch (session.metadata.sessionMode) {
			case LanguageRuntimeSessionMode.Console:
				return this._configurationService.getValue<number>(AUTO_SUSPEND_CONSOLE_SETTING) || 0;
			case LanguageRuntimeSessionMode.Notebook: {
				const notebookUri = session.metadata.notebookUri;
				return this._editorService.visibleEditors.some(editor => isEqual(editor.resource, notebookUri)) ? 0 :
					this._configurationService.getValue<number>(AUTO_SUSPEND_NOTEBOOK_SETTING) || 0;
			}
			default:
				return 0;
		}
	}

	private async _suspend(session: ILanguageRuntimeSession): Promise<void> {
		this._timers.deleteAndDispose(session.sessionId);
		this._logService.info(`Suspending session ${session.sessionId} after it was inactive`);
		try {
			// Don't force: a session with running child processes, or with
			// objects the user has chosen not to lose, stays running.
			await this._runtimeSessionService.suspendSession(session.sessionId, false);
		} catch (err) {
			this._logService.info(`Could not suspend inactive session ${session.sessionId}: ${getErrorMessage(err)}`);
		}
	}
}
