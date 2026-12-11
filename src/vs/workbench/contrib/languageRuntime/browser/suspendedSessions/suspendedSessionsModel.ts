/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { basename } from '../../../../../base/common/resources.js';
import { ByteSize } from '../../../../../platform/files/common/files.js';
import { URI } from '../../../../../base/common/uri.js';
import { LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';

/** What a row offers. `resume` and `delete` act on the session object when there is one; `quit` ends a live session. */
export type SessionRowAction = 'suspend' | 'resume' | 'adopt' | 'open' | 'quit' | 'delete';

/** A session in the dialog. */
export interface ISessionRow {
	readonly sessionId: string;
	readonly name: string;
	readonly languageId: string;
	readonly suspended: boolean;
	/** The state, or why the session can't be acted on. */
	readonly status: string;
	/** Memory in use, or disk used by the saved state. */
	readonly size?: { readonly memoryBytes?: number; readonly diskBytes?: number };
	/** Milliseconds since the epoch. */
	readonly lastUsed?: number;
	readonly actions: readonly SessionRowAction[];
	/** Set for a store record: the workspace to open it in. */
	readonly workspaceUri?: string;
	/** Set for a live session: the session object. */
	readonly session?: ILanguageRuntimeSession;
}

/** A labeled group of rows. */
export interface ISessionGroup {
	readonly label: string;
	/** Set for another workspace's group: the workspace's folder name. */
	readonly folder?: string;
	readonly rows: readonly ISessionRow[];
}

/** Formats a size with at most one decimal place, and none from 10 up. */
export function formatSize(bytes: number): string {
	return ByteSize.formatSize(bytes).replace(/\d+(\.\d+)?/, n => {
		const value = Number(n);
		return String(Number(value.toFixed(value >= 10 ? 0 : 1)));
	});
}

function isLive(state: RuntimeState) {
	return state !== RuntimeState.Uninitialized && state !== RuntimeState.Exited &&
		state !== RuntimeState.Suspended;
}

function canSuspendNow(session: ILanguageRuntimeSession) {
	const state = session.getRuntimeState();
	return !!session.checkSuspend &&
		(state === RuntimeState.Idle || state === RuntimeState.Ready);
}

function liveStatus(session: ILanguageRuntimeSession): string {
	const state = session.getRuntimeState();
	if (!session.checkSuspend) {
		return localize('positron.suspendedSessions.cannotSuspend', "Can't be suspended");
	}
	if (state === RuntimeState.Busy) {
		return localize('positron.suspendedSessions.busy', "Busy; can't suspend now");
	}
	const restore = session.restoreProgress;
	if (restore?.state === 'loading' || restore?.state === 'paused') {
		return localize('positron.suspendedSessions.restoring', "Restoring {0} of {1} objects",
			restore.loaded_objects, restore.total_objects);
	}
	return state.charAt(0).toUpperCase() + state.slice(1);
}

function toTime(iso: string | undefined): number | undefined {
	const time = iso ? Date.parse(iso) : NaN;
	return isNaN(time) ? undefined : time;
}

function recordRow(record: IRuntimeSuspendedSessionInfo, actions: SessionRowAction[]): ISessionRow {
	const available = record.state === 'suspended';
	return {
		sessionId: record.sessionId,
		name: record.sessionName,
		languageId: record.languageId,
		suspended: true,
		status: available
			? localize('positron.suspendedSessions.suspended', "Suspended")
			: localize('positron.suspendedSessions.inUse', "In use by another window"),
		size: { diskBytes: record.diskBytes, memoryBytes: record.memoryBytes },
		lastUsed: toTime(record.lastUsed ?? record.suspendedAt),
		actions: available ? actions : [],
		workspaceUri: record.workspaceUri,
	};
}

/**
 * Builds the dialog's list: active and suspended sessions of this window, then
 * suspended sessions of other workspaces, grouped by workspace.
 *
 * @param sessions The sessions of this window.
 * @param records The suspended sessions in the store, from every workspace.
 * @param memory Memory in use by each live session, by session ID.
 */
export function buildSessionGroups(
	sessions: readonly ILanguageRuntimeSession[],
	records: readonly IRuntimeSuspendedSessionInfo[],
	memory: ReadonlyMap<string, number>,
): ISessionGroup[] {
	const recordsById = new Map(records.map(record => [record.sessionId, record]));
	const groups: ISessionGroup[] = [];
	const addGroup = (label: string, rows: ISessionRow[], folder?: string) => {
		if (rows.length) {
			groups.push({ label, folder, rows });
		}
	};

	const active = sessions
		.filter(session => isLive(session.getRuntimeState()))
		.map((session): ISessionRow => ({
			sessionId: session.sessionId,
			name: session.dynState.sessionName,
			languageId: session.runtimeMetadata.languageId,
			suspended: false,
			status: liveStatus(session),
			size: { memoryBytes: memory.get(session.sessionId) },
			lastUsed: session.lastUsed || undefined,
			actions: canSuspendNow(session) ? ['suspend', 'quit'] : ['quit'],
			session,
		}));
	addGroup(localize('positron.suspendedSessions.active', "Active in This Workspace"), active);

	const sessionIds = new Set(sessions.map(session => session.sessionId));
	const suspendedHere: ISessionRow[] = sessions
		.filter(session => session.getRuntimeState() === RuntimeState.Suspended)
		.map(session => {
			const record = recordsById.get(session.sessionId);
			return {
				sessionId: session.sessionId,
				name: session.dynState.sessionName,
				languageId: session.runtimeMetadata.languageId,
				suspended: true,
				status: localize('positron.suspendedSessions.suspended', "Suspended"),
				size: { diskBytes: record?.diskBytes, memoryBytes: record?.memoryBytes },
				lastUsed: toTime(record?.lastUsed ?? record?.suspendedAt),
				actions: ['resume', 'delete'],
				session,
			};
		});
	const unlisted = records.filter(record => !sessionIds.has(record.sessionId));
	const isConsole = (record: IRuntimeSuspendedSessionInfo) =>
		record.sessionMetadata?.sessionMode === LanguageRuntimeSessionMode.Console;
	suspendedHere.push(...unlisted
		.filter(record => record.inCurrentWorkspace)
		.map(record => recordRow(record, isConsole(record) ? ['resume', 'delete'] : ['delete'])));
	addGroup(localize('positron.suspendedSessions.suspendedHere', "Suspended in This Workspace"), suspendedHere);

	const others = new Map<string, ISessionRow[]>();
	const folders = new Map<string, string>();
	const noFolder = localize('positron.suspendedSessions.noFolder', "No Folder");
	for (const record of unlisted.filter(record => !record.inCurrentWorkspace)) {
		let label = noFolder;
		if (record.workspaceUri) {
			const folder = record.workspaceLabel ?? basename(URI.parse(record.workspaceUri));
			label = localize('positron.suspendedSessions.otherWorkspace', "Suspended in {0}", folder);
			folders.set(label, folder);
		}
		const actions: SessionRowAction[] = record.workspaceUri ? ['open'] : [];
		if (isConsole(record)) {
			actions.push('adopt');
		}
		actions.push('delete');
		others.set(label, [...others.get(label) ?? [], recordRow(record, actions)]);
	}
	const byLabel = (a: string, b: string) => Number(a === noFolder) - Number(b === noFolder) || a.localeCompare(b);
	for (const label of [...others.keys()].sort(byLabel)) {
		addGroup(label, others.get(label)!, folders.get(label));
	}
	return groups;
}
