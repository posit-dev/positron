/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { getForegroundDebugState } from '../../../contrib/debug/common/debug.js';
import { IInputHistoryEntry, inputHistorySizeSettingId } from './executionHistoryService.js';
import { ILanguageRuntimeSession, RuntimeStartMode } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { RuntimeState } from '../../languageRuntime/common/languageRuntimeService.js';

/** The most session start times kept in storage; the least recently set are dropped first */
const MAX_STORED_SESSION_STARTS = 100;

/**
 * Records input history for a given language. This is a separate class from the
 * runtime execution history because the input history is language-specific,
 * whereas the execution history is session-specific.
 *
 * Because multiple runtimes may be associated with the same language, each must
 * be attached individually.
 */
export class LanguageInputHistory extends Disposable {
	/** The sessions to which we are attached (listening to inputs) */
	private readonly _attachedSessions = new WeakSet<ILanguageRuntimeSession>();

	/** When each attached session's current process started, by session ID */
	private readonly _sessionStarts = new Map<string, number>();

	/** The set of entries that have not been flushed to storage  */
	private readonly _pendingEntries: IInputHistoryEntry[] = [];

	/** The unique storage key used to persist entries */
	private readonly _storageKey: string;

	/** The storage key used to persist session start times, so reconnected sessions can find theirs */
	private readonly _sessionStartsStorageKey: string;

	/** The timer used to debounce writes to the history */
	private _timerId?: Timeout;

	constructor(
		private readonly _languageId: string,
		private readonly _storageService: IStorageService,
		private readonly _storageScope: StorageScope,
		private readonly _logService: ILogService,
		private readonly _configurationService: IConfigurationService,
		private readonly _contextKeyService: IContextKeyService) {
		super();

		// The storage key is unique to the language ID.
		this._storageKey = `positron.languageInputHistory.${this._languageId}`;
		this._sessionStartsStorageKey = `${this._storageKey}.sessionStarts`;

		// Ensure that any pending entries are flushed to storage during
		// shutdown.
		this._register(this._storageService.onWillSaveState(() => {
			this.save(true);
		}));
	}

	public attachSession(session: ILanguageRuntimeSession, startMode: RuntimeStartMode): void {
		// Don't attach to the same runtime twice.
		if (this._attachedSessions.has(session)) {
			this._logService.debug(`LanguageInputHistory (${this._languageId}): ` +
				`Already attached to session ${session.dynState.sessionName} (${session.sessionId})`);
			return;
		}

		// Safety check: ensure that this runtime is associated with the
		// language for this history recorder.
		if (session.runtimeMetadata.languageId !== this._languageId) {
			this._logService.warn(`LanguageInputHistory (${this._languageId}): Language mismatch ` +
				`(expected ${this._languageId}, got ${session.runtimeMetadata.languageId}))`);
			return;
		}

		this._attachedSessions.add(session);

		// A reconnected session's process started before this window attached.
		const sessionId = session.sessionId;
		this.setSessionStart(sessionId, (startMode === RuntimeStartMode.Reconnecting ?
			this.getStoredSessionStarts()[sessionId] : undefined) ?? Date.now());
		this._register(session.onDidChangeRuntimeState(state => {
			if (state === RuntimeState.Restarting || state === RuntimeState.Exited) {
				this.setSessionStart(sessionId, Date.now());
			}
		}));

		// The entry for the input being run, so that an error raised by
		// running it can be recorded.
		let running: { parentId: string; entry: IInputHistoryEntry } | undefined;

		// When a runtime records an input, emit it to the history.
		this._register(session.onDidReceiveRuntimeMessageInput(languageRuntimeMessageInput => {
			// Do not record history for empty codes.
			if (languageRuntimeMessageInput.code.length > 0) {
				// Record the input with the current timestamp.
				let when = Date.now();

				// If the input message has a timestamp, try to use that instead. Not all
				// runtimes provide this, but if they do, it should be more accurate.
				if (languageRuntimeMessageInput.when) {
					const parsedTime = Date.parse(languageRuntimeMessageInput.when);
					if (isNaN(parsedTime)) {
						this._logService.warn(
							`Invalid timestamp '${when}' on input message ${languageRuntimeMessageInput.id}; ` +
							`Using current time instead.`);
					} else {
						when = parsedTime;
					}
				}

				const entry: IInputHistoryEntry = {
					when: when,
					input: languageRuntimeMessageInput.code,
					debug: getForegroundDebugState(this._contextKeyService),
					sessionId,
					started: this._sessionStarts.get(sessionId)
				};
				this._pendingEntries.push(entry);
				running = { parentId: languageRuntimeMessageInput.parent_id, entry };
				this.delayedSave();
			}
		}));

		this._register(session.onDidReceiveRuntimeMessageError(languageRuntimeMessageError => {
			if (running?.parentId === languageRuntimeMessageError.parent_id) {
				this.markError(running.entry);
				running = undefined;
			}
		}));
	}

	/**
	 * Gets when an attached session's current process started.
	 *
	 * @param sessionId The ID of the session.
	 * @returns The time, in milliseconds since the Epoch, or undefined if the
	 * session is not attached.
	 */
	public getSessionStart(sessionId: string): number | undefined {
		return this._sessionStarts.get(sessionId);
	}

	/**
	 * Gets the session start times kept in storage.
	 *
	 * @returns The times, in milliseconds since the Epoch, by session ID,
	 * least recently set first.
	 */
	private getStoredSessionStarts(): Record<string, number> {
		return this._storageService.getObject<Record<string, number>>(this._sessionStartsStorageKey, this._storageScope, {});
	}

	/**
	 * Sets when a session's current process started, here and in storage.
	 *
	 * @param sessionId The ID of the session.
	 * @param start The time, in milliseconds since the Epoch.
	 */
	private setSessionStart(sessionId: string, start: number): void {
		this._sessionStarts.set(sessionId, start);
		const stored = this.getStoredSessionStarts();
		delete stored[sessionId];
		stored[sessionId] = start;
		this._storageService.store(this._sessionStartsStorageKey,
			Object.fromEntries(Object.entries(stored).slice(-MAX_STORED_SESSION_STARTS)),
			this._storageScope,
			StorageTarget.MACHINE);
	}

	/**
	 * Records that running an entry's input raised an error.
	 *
	 * @param entry The entry, which may already have been flushed to storage.
	 */
	private markError(entry: IInputHistoryEntry): void {
		entry.failed = true;
		if (this._pendingEntries.includes(entry)) {
			return;
		}

		let parsedEntries: IInputHistoryEntry[];
		try {
			parsedEntries = JSON.parse(this._storageService.get(this._storageKey, this._storageScope, '[]'));
		} catch (err) {
			this._logService.error(`LanguageInputHistory (${this._languageId}): Failed to parse JSON from storage: ${err}.`);
			return;
		}
		const stored = parsedEntries.findLast(e => e.when === entry.when && e.input === entry.input);
		if (stored) {
			stored.failed = true;
			this._storageService.store(this._storageKey,
				JSON.stringify(parsedEntries),
				this._storageScope,
				StorageTarget.USER);
		}
	}

	/**
	 * Save the input history entries to storage after a delay. The history can
	 * become somewhat large, so we don't want to save it synchronously during
	 * every execution.
	 */
	private delayedSave(): void {
		this.clearSaveTimer();

		// Set a new 10 second timer
		this._timerId = setTimeout(() => {
			this.save(false);
		}, 10000);
	}

	/**
	 * Gets the input history entries for this language.
	/**
	 * Gets the input history for this language.
	 */
	public getInputHistory(): IInputHistoryEntry[] {
		// Read the existing entries from storage.
		const entries = this._storageService.get(this._storageKey, this._storageScope, '[]');
		let parsedEntries: IInputHistoryEntry[] = [];
		try {
			parsedEntries = JSON.parse(entries);
			// Fix any entries with invalid timestamps (null or NaN from old storage)
			parsedEntries = parsedEntries.map(entry => {
				if (entry.when === null || entry.when === undefined || isNaN(entry.when)) {
					// Use a timestamp of 0 for entries with unknown dates
					return { ...entry, when: 0 };
				}
				return entry;
			});
		} catch (err) {
			this._logService.error(`LanguageInputHistory (${this._languageId}): Failed to parse JSON from storage: ${err}.`);
		}

		// Return the parsed entries, plus any pending entries that have not yet
		// been saved.
		return parsedEntries.concat(this._pendingEntries);
	}

	/**
	 * Clears the input history for this language.
	 */
	public clear() {
		// Clear any running save timer
		this.clearSaveTimer();

		// Clear any pending entries to ensure they never get flushed to storage
		this._pendingEntries.splice(0, this._pendingEntries.length);

		// Clear the underlying storage
		this._storageService.remove(this._storageKey, this._storageScope);
	}

	/**
	 * Deletes a single input history entry for this language.
	 * @param when The timestamp of the entry to delete
	 * @param input The input text of the entry to delete
	 */
	public deleteEntry(when: number, input: string): void {
		// Clear any running save timer
		this.clearSaveTimer();

		// Remove from pending entries if present
		const pendingIndex = this._pendingEntries.findIndex(entry =>
			entry.when === when && entry.input === input
		);
		if (pendingIndex >= 0) {
			this._pendingEntries.splice(pendingIndex, 1);
		}

		// Read existing entries from storage
		const entries = this._storageService.get(this._storageKey, this._storageScope, '[]');
		let parsedEntries: IInputHistoryEntry[] = [];
		try {
			parsedEntries = JSON.parse(entries);
		} catch (err) {
			this._logService.error(`LanguageInputHistory (${this._languageId}): Failed to parse JSON from storage: ${err}.`);
			return;
		}

		// Remove the matching entry. The matching criteria are:
		// - The timestamp matches the 'when' parameter, or both are 0/undefined
		// - The input text matches the 'input' parameter
		const filteredEntries = parsedEntries.filter(entry =>
			!(
				(entry.when === when || (!when && !entry.when)) &&
				entry.input === input
			)
		);

		// Save the filtered entries back to storage
		const storageState = JSON.stringify(filteredEntries);
		this._storageService.store(this._storageKey,
			storageState,
			this._storageScope,
			StorageTarget.USER);

		this._logService.trace(`Deleted entry from input history in key ${this._storageKey}`);
	}

	private save(forShutdown: boolean): void {
		// Clear any running save timer
		this.clearSaveTimer();

		if (this._pendingEntries.length === 0) {
			// Nothing to save
			return;
		}

		// Read the existing entries. We do this every time we save because
		// another instance of the app may have written to the same storage.
		const entries = this._storageService.get(this._storageKey, this._storageScope, '[]');
		let parsedEntries: IInputHistoryEntry[] = [];
		try {
			parsedEntries = JSON.parse(entries);
		} catch (err) {
			// If we can't parse the JSON, the storage is corrupt, so we can't
			// meaningfully do anything with it.
			this._logService.error(`LanguageInputHistory (${this._languageId}): Failed to parse JSON from storage: ${err}.`);

			if (forShutdown) {
				// If we're shutting down, we can't do anything else, so just
				// return. No need to try to reset the whole storage state on
				// our way down.
				return;
			}

			// If we're not shutting down, we will recover (so we can store the
			// new state) by clearing the state and starting over with a fresh
			// input history.
			this._logService.warn(`LanguageInputHistory (${this._languageId}: Clearing to recover from error.`);
		}

		// Append the pending entries to the parsed entries.
		parsedEntries = parsedEntries.concat(this._pendingEntries);

		// Discard old entries from the front of the history if we've reached
		// the configured maximum.
		const max = this._configurationService.getValue<number>(inputHistorySizeSettingId);
		const overflow = parsedEntries.length - max;
		if (overflow > 0) {
			parsedEntries = parsedEntries.splice(overflow);
		}

		// Serialize the entries to JSON and write them to storage.
		const storageState = JSON.stringify(parsedEntries);
		this._logService.trace(`Saving input history in key ${this._storageKey} (${parsedEntries.length} items, ${storageState.length} bytes)`);

		// Write to machine/workspace specific storage so we can restore the
		// history in this "session"
		this._storageService.store(this._storageKey,
			storageState,
			this._storageScope,
			StorageTarget.USER);

		// Clear the pending entries now that they've been flushed to storage.
		this._pendingEntries.splice(0, this._pendingEntries.length);
	}

	/**
	 * Clears the save timer if it's running.
	 */
	private clearSaveTimer(): void {
		if (this._timerId) {
			clearTimeout(this._timerId);
			this._timerId = undefined;
		}
	}

	public override dispose() {
		// If we are currently waiting for a debounced save to complete, make
		// sure we do it right away since we're about to be destroyed.
		if (this._timerId) {
			this.save(true);
		}
		super.dispose();
	}
}
