/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILanguageRuntimeMetadata } from '../../languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionMetadata } from '../../runtimeSession/common/runtimeSessionService.js';

export const IRuntimeSuspendStoreService = createDecorator<IRuntimeSuspendStoreService>('runtimeSuspendStoreService');

/**
 * The size of the store that holds suspended sessions.
 */
export interface IRuntimeSuspendStoreInfo {
	readonly usedBytes: number;
	/** The most bytes the store may use; 0 means no limit. */
	readonly maxBytes: number;
	/**
	 * The bytes the store can still write: the lesser of the free space on its
	 * disk and what is left of the user's disk quota. Undefined when unknown.
	 */
	readonly freeDiskBytes?: number;
	/** The device or file system that holds the store. */
	readonly diskSource?: string;
	/** Whether `freeDiskBytes` is what is left of the user's disk quota. */
	readonly diskQuota?: boolean;
}

/**
 * A suspended session in the store, from any workspace.
 */
export interface IRuntimeSuspendedSessionInfo {
	readonly sessionId: string;
	readonly sessionName: string;
	readonly languageId: string;

	/** `suspending` and `resuming` mean another window is working on it. */
	readonly state: 'suspending' | 'suspended' | 'resuming';
	readonly reason: 'user' | 'idle' | 'shutdown' | 'host';

	/** The folder or workspace file URI; undefined for an empty window. */
	readonly workspaceUri?: string;
	readonly workspaceLabel?: string;
	/** Whether it belongs to this window: its workspace and, on Posit Workbench, its Workbench session. */
	readonly inCurrentWorkspace: boolean;

	readonly suspendedAt?: string;
	readonly lastUsed?: string;
	readonly diskBytes?: number;
	readonly memoryBytes?: number;
	readonly objectCount?: number;
	readonly skipped: readonly { name: string; type: string; reason: string }[];
	readonly lastError?: string;
	readonly runtimeMetadata?: ILanguageRuntimeMetadata;
	readonly sessionMetadata?: IRuntimeSessionMetadata;
}

/**
 * A suspended session with the metadata needed to restore it.
 */
export type IRestorableSuspendedSessionInfo = IRuntimeSuspendedSessionInfo &
	Required<Pick<IRuntimeSuspendedSessionInfo, 'runtimeMetadata' | 'sessionMetadata'>>;

/**
 * Gives access to the store; implemented by the supervisor extension.
 */
export interface IRuntimeSuspendStoreProvider {
	getStoreInfo(): Promise<IRuntimeSuspendStoreInfo>;
	listSuspendedSessions(): Promise<IRuntimeSuspendedSessionInfo[]>;
	deleteSuspendedSession(sessionId: string): Promise<void>;
	adoptSuspendedSession(sessionId: string): Promise<IRuntimeSuspendedSessionInfo>;
	updateSessionMetadata(sessionId: string, sessionMetadata: IRuntimeSessionMetadata): Promise<void>;
	readonly onDidChangeStore: Event<void>;
}

/**
 * The store of suspended sessions across workspaces.
 */
export interface IRuntimeSuspendStoreService {
	readonly _serviceBrand: undefined;

	/** Whether a provider is registered. */
	readonly hasProvider: boolean;

	/** Fires when the store changes, or a provider comes or goes. */
	readonly onDidChangeStore: Event<void>;

	/** Registers the provider, replacing any other. */
	registerProvider(provider: IRuntimeSuspendStoreProvider): IDisposable;

	/** The size of the store, or undefined without a provider. */
	getStoreInfo(): Promise<IRuntimeSuspendStoreInfo | undefined>;

	/** The suspended sessions of every workspace. */
	listSuspendedSessions(): Promise<IRuntimeSuspendedSessionInfo[]>;

	/** Deletes a suspended session that has no session object in this window. */
	deleteSuspendedSession(sessionId: string): Promise<void>;

	/**
	 * Moves a suspended console session to this window's workspace, so it
	 * can be restored and resumed here.
	 */
	adoptSuspendedSession(sessionId: string): Promise<IRestorableSuspendedSessionInfo>;

	/**
	 * Whether the user deleted a suspended session, or moved it to another
	 * workspace, from any window. This workspace's saved sessions may still
	 * name it.
	 */
	wasRemovedFromWorkspace(sessionId: string): boolean;

	/**
	 * Replaces the metadata the supervisor keeps for a session, running or
	 * suspended, as when its notebook moves.
	 */
	updateSessionMetadata(sessionId: string, sessionMetadata: IRuntimeSessionMetadata): Promise<void>;
}
