/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { describeSuspendProgress } from '../../../../services/runtimeSession/common/runtimeSuspendProgress.js';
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
	/** The progress of a suspend or resume, if one is underway. */
	readonly progress?: string;
	/** Memory in use, or disk used by the saved state. */
	readonly size?: { readonly memoryBytes?: number; readonly diskBytes?: number };
	/** Milliseconds since the epoch. */
	readonly lastUsed?: number;
	readonly actions: readonly SessionRowAction[];
	/** Set for a store record: the workspace to open it in. */
	readonly workspaceUri?: string;
	/** Set for a live session: the session object. */
	readonly session?: ILanguageRuntimeSession;
	/** Set for a notebook's session: the notebook, which resuming opens. */
	readonly notebookUri?: URI;
	readonly runtimeId?: string;
}

/** A labeled group of rows. */
export interface ISessionGroup {
	readonly label: string;
	/** Set for another workspace's group, whose label is the workspace's folder name or "No Folder". */
	readonly otherWorkspace?: { readonly hasFolder: boolean };
	readonly rows: readonly ISessionRow[];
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
	if (restore?.state === 'paused') {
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
		notebookUri: record.sessionMetadata?.notebookUri,
		runtimeId: record.runtimeMetadata?.runtimeId,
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
	const addGroup = (label: string, rows: ISessionRow[], otherWorkspace?: ISessionGroup['otherWorkspace']) => {
		if (rows.length) {
			groups.push({ label, otherWorkspace, rows });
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
			progress: describeSuspendProgress(session.getRuntimeState(), false,
				session.suspendProgress, session.restoreProgress)?.label,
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
				notebookUri: session.metadata.notebookUri,
				runtimeId: session.runtimeMetadata.runtimeId,
			};
		});
	const unlisted = records.filter(record => !sessionIds.has(record.sessionId));
	const isConsole = (record: IRuntimeSuspendedSessionInfo) =>
		record.sessionMetadata?.sessionMode === LanguageRuntimeSessionMode.Console;
	// A notebook's session resumes in its notebook, which an untitled one no longer has.
	const canResumeHere = (record: IRuntimeSuspendedSessionInfo) => isConsole(record) ||
		(!!record.runtimeMetadata && record.sessionMetadata?.notebookUri?.scheme !== undefined &&
			record.sessionMetadata.notebookUri.scheme !== Schemas.untitled);
	suspendedHere.push(...unlisted
		.filter(record => record.inCurrentWorkspace)
		.map(record => recordRow(record, canResumeHere(record) ? ['resume', 'delete'] : ['delete'])));
	addGroup(localize('positron.suspendedSessions.suspendedHere', "Suspended in This Workspace"), suspendedHere);

	const others = new Map<string, ISessionRow[]>();
	const noFolder = localize('positron.suspendedSessions.noFolder', "No Folder");
	for (const record of unlisted.filter(record => !record.inCurrentWorkspace)) {
		const label = record.workspaceUri ?
			record.workspaceLabel ?? basename(URI.parse(record.workspaceUri)) : noFolder;
		const actions: SessionRowAction[] = record.workspaceUri ? ['open'] : [];
		if (isConsole(record)) {
			actions.push('adopt');
		}
		actions.push('delete');
		others.set(label, [...others.get(label) ?? [], recordRow(record, actions)]);
	}
	const byLabel = (a: string, b: string) => Number(a === noFolder) - Number(b === noFolder) || a.localeCompare(b);
	for (const label of [...others.keys()].sort(byLabel)) {
		addGroup(label, others.get(label)!, { hasFolder: label !== noFolder });
	}
	return groups;
}
