/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as positron from 'positron';
import { ActiveSession, DefaultApi, Status } from './kcclient/api';
import { instanceId, isSuspendedHere, suspendRequestError, workspaceKey } from './KallichoreSession';

/** What `KallichoreSession.create()` stores in a session's `client_metadata`. */
interface ClientMetadata {
	runtimeMetadata?: positron.LanguageRuntimeMetadata;
	sessionMetadata?: positron.RuntimeSessionMetadata;
	sessionName?: string;
	workspaceLabel?: string;
}

/**
 * The suspend store as Kallichore lists it: suspended sessions of every
 * workspace on this machine.
 */
export class KallichoreSuspendStore implements positron.SuspendStoreProvider {
	private readonly _onDidChangeStore = new vscode.EventEmitter<void>();
	readonly onDidChangeStore = this._onDidChangeStore.event;

	/**
	 * @param api Returns the API of the server, once `ensureStarted` resolves.
	 * @param ensureStarted Starts the server if it is not running.
	 */
	constructor(
		private readonly api: () => DefaultApi,
		private readonly ensureStarted: () => Promise<void>,
	) { }

	async getStoreInfo(): Promise<positron.SuspendStoreInfo> {
		await this.ensureStarted();
		const { data: store } = await this.api().getSuspendStore().catch(err => {
			throw suspendRequestError(err);
		});
		return {
			usedBytes: store.used_bytes,
			maxBytes: store.max_bytes,
			freeDiskBytes: store.free_disk_bytes,
			diskSource: store.free_disk_source,
			diskQuota: store.free_disk_quota,
		};
	}

	async listSuspendedSessions(): Promise<positron.SuspendedSessionInfo[]> {
		await this.ensureStarted();
		const sessions = (await this.api().listSessions()).data.sessions;
		return sessions
			.filter(session => session.suspend &&
				(session.status === Status.Suspended || session.status === Status.Suspending))
			.map(toSuspendedSessionInfo);
	}

	async deleteSuspendedSession(sessionId: string): Promise<void> {
		await this.ensureStarted();
		await this.api().deleteSession(sessionId);
		this._onDidChangeStore.fire();
	}

	async adoptSuspendedSession(sessionId: string): Promise<positron.SuspendedSessionInfo> {
		await this.ensureStarted();
		const current = (await this.api().getSession(sessionId)).data;
		const session = (await this.api().reassignSession(sessionId, {
			workspace_key: workspaceKey(),
			client_metadata: { ...current.client_metadata, workspaceLabel: vscode.workspace.name },
		})).data;
		this._onDidChangeStore.fire();
		return toSuspendedSessionInfo(session);
	}

	async updateSessionMetadata(sessionId: string, sessionMetadata: positron.RuntimeSessionMetadata): Promise<void> {
		await this.ensureStarted();
		const current = (await this.api().getSession(sessionId)).data;
		await this.api().updateClientMetadata(sessionId, {
			client_metadata: { ...current.client_metadata, sessionMetadata },
		});
		this._onDidChangeStore.fire();
	}

	/** Tells listeners that the store changed outside the server. */
	notifyChanged() {
		this._onDidChangeStore.fire();
	}

	dispose() {
		this._onDidChangeStore.dispose();
	}
}

function toSuspendedSessionInfo(session: ActiveSession): positron.SuspendedSessionInfo {
	const metadata = (session.client_metadata ?? {}) as ClientMetadata;
	const suspend = session.suspend!;
	return {
		sessionId: session.session_id,
		sessionName: metadata.sessionName ?? session.display_name,
		languageId: metadata.runtimeMetadata?.languageId ?? session.language,
		state: suspend.state ?? (session.status === Status.Suspending ? 'suspending' : 'suspended'),
		reason: suspend.reason,
		workspaceUri: session.workspace_key,
		workspaceLabel: metadata.workspaceLabel,
		// Without a Posit Workbench session, no window owns an empty window's sessions.
		inCurrentWorkspace: (workspaceKey() !== undefined || instanceId !== undefined) && isSuspendedHere(session),
		suspendedAt: suspend.suspended_at,
		lastUsed: suspend.last_used,
		diskBytes: suspend.disk_bytes,
		memoryBytes: suspend.memory_bytes_at_suspend,
		objectCount: suspend.object_count,
		skipped: (suspend.skipped ?? []).map(o => ({ name: o.name, type: o.type ?? '', reason: o.reason ?? '' })),
		lastError: suspend.last_error,
		runtimeMetadata: metadata.runtimeMetadata,
		sessionMetadata: metadata.sessionMetadata,
	};
}
