/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/** How long the status bar menu's Snooze item snoozes for. */
export const DEFAULT_SNOOZE_MS = 5 * 60 * 1000;

/** Global state key holding the last duration picked in the Snooze command. */
const LAST_SNOOZE_DURATION_KEY = 'copilotCompletions.lastSnoozeDuration';

/** Context key that is true while completions are snoozed. */
const SNOOZED_CONTEXT_KEY = 'copilotCompletions.snoozed';

/** A snooze duration offered by the Snooze command. */
type DurationItem = vscode.QuickPickItem & { value: number };

/**
 * Pauses automatic completions in this window for a while. Completions the
 * user asks for explicitly are still served.
 */
export class Snooze implements vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<void>();
	/** Fires when snoozing starts, is extended, or ends. */
	readonly onDidChange = this._onDidChange.event;

	private _endTime: number | undefined;
	private _timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly _context: vscode.ExtensionContext) { }

	/** Milliseconds left in the snooze, or 0 when not snoozing. */
	get timeLeft(): number {
		return this._endTime === undefined ? 0 : Math.max(0, this._endTime - Date.now());
	}

	get active(): boolean {
		return this.timeLeft > 0;
	}

	/** Snooze for `durationMs` from now, replacing any snooze in progress. */
	snooze(durationMs: number): void {
		const wasActive = this.active;
		this._endTime = Date.now() + durationMs;
		clearTimeout(this._timer);
		this._timer = setTimeout(() => this.cancel(), durationMs);
		if (!wasActive) {
			// Hide any suggestion already on screen.
			void vscode.commands.executeCommand('editor.action.inlineSuggest.hide');
			void vscode.commands.executeCommand('setContext', SNOOZED_CONTEXT_KEY, true);
		}
		this._onDidChange.fire();
	}

	cancel(): void {
		if (this._endTime === undefined) {
			return;
		}
		this._endTime = undefined;
		clearTimeout(this._timer);
		void vscode.commands.executeCommand('setContext', SNOOZED_CONTEXT_KEY, false);
		this._onDidChange.fire();
	}

	/**
	 * Ask for a duration and snooze for it. `minutes`, when given (for example
	 * from a keybinding's args), skips the question.
	 */
	async pickAndSnooze(minutes?: unknown): Promise<void> {
		if (typeof minutes === 'number' && minutes > 0) {
			this.snooze(minutes * 60_000);
			return;
		}
		const durationMs = await this.pickDuration();
		if (durationMs) {
			await this._context.globalState.update(LAST_SNOOZE_DURATION_KEY, durationMs);
			this.snooze(durationMs);
		}
	}

	private async pickDuration(): Promise<number | undefined> {
		const items: DurationItem[] = [1, 5, 10, 15, 30, 60].map(minutes => ({
			label: minutes === 1 ? vscode.l10n.t('1 minute') : vscode.l10n.t('{0} minutes', minutes),
			value: minutes * 60_000,
		}));
		const custom: DurationItem = { label: vscode.l10n.t('Custom...'), value: -1 };
		const last = this._context.globalState.get<number>(LAST_SNOOZE_DURATION_KEY, DEFAULT_SNOOZE_MS);
		const quickPick = vscode.window.createQuickPick<DurationItem>();
		quickPick.placeholder = vscode.l10n.t('Select how long to snooze GitHub Copilot Completions');
		quickPick.items = [...items, custom];
		quickPick.activeItems = items.filter(item => item.value === last);
		const picked = await new Promise<DurationItem | undefined>(resolve => {
			quickPick.onDidAccept(() => resolve(quickPick.selectedItems[0]));
			quickPick.onDidHide(() => resolve(undefined));
			quickPick.show();
		});
		quickPick.dispose();
		if (picked !== custom) {
			return picked?.value;
		}
		const input = await vscode.window.showInputBox({
			prompt: vscode.l10n.t('Enter the snooze duration in minutes'),
			placeHolder: vscode.l10n.t('Duration in minutes (e.g. 90)'),
			validateInput: value => {
				const n = Number(value);
				return Number.isFinite(n) && n > 0 ? undefined : vscode.l10n.t('Enter a positive number');
			},
		});
		return input ? Number(input) * 60_000 : undefined;
	}

	dispose(): void {
		clearTimeout(this._timer);
		this._onDidChange.dispose();
	}
}
