/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { raceTimeout } from '../../../../base/common/async.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEditorService } from '../../editor/common/editorService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { PositronDataExplorerUri } from '../common/positronDataExplorerUri.js';
import { DataExplorerClientInstance } from '../../languageRuntime/common/languageRuntimeDataExplorerClient.js';
import { PositronDataExplorerInstance } from './positronDataExplorerInstance.js';
import { ILanguageRuntimeSession, IRuntimeClientInstance, IRuntimeSessionService, RuntimeClientType } from '../../runtimeSession/common/runtimeSessionService.js';
import { IPositronDataExplorerService, OpenExtensionBackendPayload } from './interfaces/positronDataExplorerService.js';
import { IPositronDataExplorerInstance } from './interfaces/positronDataExplorerInstance.js';
import { DataExplorerBackendRequest, PositronDataExplorerComm } from '../../languageRuntime/common/positronDataExplorerComm.js';
import { duckDBClientId, PositronDataExplorerDuckDBBackend } from '../common/positronDataExplorerDuckDBBackend.js';
import { PositronDataExplorerExtensionBackend } from '../common/positronDataExplorerExtensionBackend.js';
import { IDataExplorerRpcTransport, IDataExplorerUiEventDto } from '../common/dataExplorerRpcTransport.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { URI } from '../../../../base/common/uri.js';
import { RuntimeState } from '../../languageRuntime/common/languageRuntimeService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { DataExplorerPreviewEnabled } from './positronDataExplorerSummary.js';
import { parseVariablePath } from '../common/utils.js';

/**
 * Event data for when a data explorer client is opened.
 */
interface DataExplorerClientOpenedEvent {
	/** The data explorer client instance */
	client: DataExplorerClientInstance;
	/** Whether this is for inline display only (should not open full editor) */
	inlineOnly: boolean;
	/** The canonical variable path, if available from comm-open metadata */
	variablePath?: string[];
}

/**
 * DataExplorerRuntime class.
 */
class DataExplorerRuntime extends Disposable {
	//#region Private Properties

	/**
	 * The onDidOpenDataExplorerClient event emitter.
	 */
	private readonly _onDidOpenDataExplorerClientEmitter =
		this._register(new Emitter<DataExplorerClientOpenedEvent>);

	/**
	 * The onDidCloseDataExplorerClient event emitter.
	 */
	private readonly _onDidCloseDataExplorerClientEmitter =
		this._register(new Emitter<DataExplorerClientInstance>);

	//#endregion Private Properties

	/**
	 * The onDidOpenDataExplorerClient event.
	 */
	readonly onDidOpenDataExplorerClient = this._onDidOpenDataExplorerClientEmitter.event;

	/**
	 * The onDidCloseDataExplorerClient event.
	 */
	readonly onDidCloseDataExplorerClient = this._onDidCloseDataExplorerClientEmitter.event;

	//#region Constructor & Dispose

	/**
	 * Constructor.
	 * @param _notificationService The notification service.
	 * @param _session The session.
	 */
	constructor(
		private readonly _notificationService: INotificationService,
		private readonly _session: ILanguageRuntimeSession
	) {
		// Call the disposable constrcutor.
		super();

		/**
		 * Add the onDidCreateClientInstance event handler.
		 */
		this._register(this._session.onDidCreateClientInstance(async e => {
			try {
				// Ignore client types we don't process.
				if (e.client.getClientType() !== RuntimeClientType.DataExplorer) {
					return;
				}

				// Create and register the DataExplorerClientInstance for the client instance.
				const commInstance = new PositronDataExplorerComm(e.client, {
					[DataExplorerBackendRequest.GetDataValues]: {
						timeout: 10000, // 10 seconds instead of the default 5
					},
				});
				const dataExplorerClientInstance = new DataExplorerClientInstance(commInstance);
				this._register(dataExplorerClientInstance);

				// Register the onDidClose event handler on the DataExplorerClientInstance
				// so that we can clean up the instance when it is closed.
				this._register(dataExplorerClientInstance.onDidClose(() => {
					this._onDidCloseDataExplorerClientEmitter.fire(dataExplorerClientInstance);
				}));

				// Check if this is an inline-only data explorer (should not auto-open editor)
				const inlineOnly = e.message.data?.inline_only === true;
				const variablePath = parseVariablePath(e.message.data?.variable_path);

				// Raise the onDidOpenDataExplorerClient event.
				this._onDidOpenDataExplorerClientEmitter.fire({
					client: dataExplorerClientInstance,
					inlineOnly,
					variablePath
				});
			} catch (err) {
				this._notificationService.error(`Can't open data explorer: ${err.message}`);
			}
		}));
	}

	//#endregion Constructor & Dispose
}

/**
 * How long to wait for a host to claim a provider after activating it: activation can resolve before
 * the host's `$registerRpcHandler` lands, e.g. when the extension awaits work inside `activate()`.
 * Matches the ext host's own wait for a handler, so an absent provider fails on the same budget.
 */
const PROVIDER_REGISTRATION_TIMEOUT_MS = 30_000;

/**
 * Activation event a Data Explorer backend extension declares so it activates lazily when a dataset
 * it owns is first accessed. The provider id is the suffix, e.g.
 * `onPositronDataExplorerBackend:positron-duckdb`.
 */
function dataExplorerBackendActivationEvent(providerId: string): string {
	return `onPositronDataExplorerBackend:${providerId}`;
}

/**
 * PositronDataExplorerService class.
 */
export class PositronDataExplorerService extends Disposable implements IPositronDataExplorerService {
	//#region Private Properties

	/**
	 * A map of the data explorer runtimes keyed by session ID.
	 */
	private readonly _dataExplorerRuntimes = new Map<string, DataExplorerRuntime>();

	/** Waits for reattached sessions to become idle, keyed by session ID. */
	private readonly _idleWaiters = this._register(new DisposableMap<string>());

	/**
	 * The Positron data explorer instances keyed by data explorer client instance identifier.
	 */
	private _positronDataExplorerInstances = new Map<string, PositronDataExplorerInstance>();

	/**
	 * The Positron data explorer variable-to-instance map.
	 */
	private _varIdToInstanceIdMap = new Map<string, string>();

	/**
	 * Canonical variable path to instance ID map.
	 * Key format: `JSON.stringify([sessionId, variablePath])`.
	 */
	private _variablePathToInstanceIdMap = new Map<string, string>();

	/**
	 * A registry of frontend UI-event handlers, keyed by dataset identifier. Fed by
	 * `routeUiEvent` from the typed Data Explorer channel.
	 */
	private _uiEventHandlers = new Map<
		string, (event: IDataExplorerUiEventDto) => void
	>();

	/**
	 * The transport for the extension host each provider's RPC handler registered in. A provider only
	 * ever exists in one host (positron-duckdb is native, so it is always the remote one in web). This
	 * is the routing table: a host announces its providers as they register, and RPCs go to the owner.
	 */
	private readonly _providerTransports = new Map<string, IDataExplorerRpcTransport>();

	/**
	 * Fires the provider id whenever a host claims one, so a resolution in flight can pick up a
	 * registration that lands after activation resolved.
	 */
	private readonly _onDidRegisterRpcProviderEmitter = this._register(new Emitter<string>());

	/**
	 * The transport handed to backends: it resolves the owning host per RPC rather than binding a
	 * backend to whichever host happened to be connected when the Data Explorer opened.
	 */
	private readonly _rpcRouter: IDataExplorerRpcTransport = {
		handleRpc: async (providerId, rpc) => {
			const transport = await this._resolveRpcTransport(providerId);
			return transport.handleRpc(providerId, rpc);
		},
		disposeBackend: (providerId, datasetId) => {
			this._providerTransports.get(providerId)?.disposeBackend(providerId, datasetId);
		},
		supportsRefresh: providerId => {
			return this._providerTransports.get(providerId)?.supportsRefresh(providerId) ?? false;
		},
		refreshDataset: async (providerId, datasetId) => {
			// Unlike handleRpc, never activates: an open dataset's provider has already registered, so
			// a missing owner means its host went away.
			const transport = this._providerTransports.get(providerId);
			if (!transport) {
				throw new Error(`No extension host registered the Data Explorer provider '${providerId}'`);
			}
			return transport.refreshDataset(providerId, datasetId);
		}
	};

	/**
	 * The onDidRegisterInstance event emitter.
	 */
	private readonly _onDidRegisterInstanceEmitter = this._register(new Emitter<IPositronDataExplorerInstance>());

	//#endregion Private Properties

	//#region Constructor & Dispose

	/**
	 * Constructor.
	 */
	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IEditorService private readonly _editorService: IEditorService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService
	) {
		// Call the disposable constructor.
		super();

		// Add a data explorer runtime for each running runtime.
		this._runtimeSessionService.activeSessions.forEach(async session => {
			await this.attachSession(session);
		});

		// Register the onWillStartSession event handler.
		this._register(this._runtimeSessionService.onWillStartSession(async e => {
			await this.attachSession(e.session);
		}));

		// Register the onDidStartRuntime event handler.
		this._register(this._runtimeSessionService.onDidStartRuntime(runtime => {
			// console.log(`++++++++++ PositronDataExplorerService: onDidStartRuntime ${runtime.metadata.runtimeId}`);
		}));

		// Register the onDidFailStartRuntime event handler.
		this._register(this._runtimeSessionService.onDidFailStartRuntime(runtime => {
			// console.log(`++++++++++ PositronDataExplorerService: onDidFailStartRuntime ${runtime.metadata.runtimeId}`);
		}));

		// Register the onDidChangeRuntimeState event handler.
		this._register(this._runtimeSessionService.onDidChangeRuntimeState(stateEvent => {
			// console.log(`++++++++++ PositronDataExplorerService: onDidChangeRuntimeState from ${stateEvent.old_state} to ${stateEvent.new_state}`);
		}));

	}

	/**
	 * Ties a host's provider claims to its connection. Called by MainThreadDataExplorer for the
	 * extension host's lifetime.
	 * @param transport The host's transport.
	 * @returns A disposable that drops the host's remaining provider claims.
	 */
	registerRpcHost(transport: IDataExplorerRpcTransport): IDisposable {
		// Nothing to record up front: a host is only interesting once it claims a provider. Disposal
		// drops any claims it still owns, so a disconnecting host stops receiving RPCs.
		return toDisposable(() => {
			for (const [providerId, registered] of this._providerTransports) {
				if (registered === transport) {
					this._providerTransports.delete(providerId);
				}
			}
		});
	}

	/**
	 * Records the extension host a provider's RPC handler registered in.
	 * @param providerId The provider id.
	 * @param transport The transport for that host.
	 */
	registerRpcProvider(providerId: string, transport: IDataExplorerRpcTransport): void {
		this._providerTransports.set(providerId, transport);
		this._onDidRegisterRpcProviderEmitter.fire(providerId);
	}

	/**
	 * Forgets the extension host a provider's RPC handler registered in.
	 * @param providerId The provider id.
	 * @param transport The transport that previously registered it.
	 */
	unregisterRpcProvider(providerId: string, transport: IDataExplorerRpcTransport): void {
		if (this._providerTransports.get(providerId) === transport) {
			this._providerTransports.delete(providerId);
		}
	}

	/**
	 * Routes a frontend UI event (from a backend-providing extension, via the typed channel) to the
	 * backend registered for its dataset. Unknown datasets are ignored.
	 * @param event The UI event.
	 */
	routeUiEvent(event: IDataExplorerUiEventDto): void {
		this._uiEventHandlers.get(event.uri)?.(event);
	}

	/**
	 * dispose override method.
	 */
	public override dispose(): void {
		// Dispose of the data explorer runtimes.
		this._dataExplorerRuntimes.forEach(dataExplorerRuntime => {
			dataExplorerRuntime.dispose();
		});

		// Clear the data explorer runtimes.
		this._dataExplorerRuntimes.clear();

		// Call the base class's dispose method.
		super.dispose();
	}

	/**
	 * Gets the Positron data explorer instance for the specified variable.
	 *
	 * @param variableId The variable ID.
	 * @returns The Positron data explorer instance.
	 */
	getInstanceForVar(variableId: string): IPositronDataExplorerInstance | undefined {
		const instanceId = this._varIdToInstanceIdMap.get(variableId);
		if (instanceId === undefined) {
			return undefined;
		}
		return this._positronDataExplorerInstances.get(instanceId);
	}

	/**
	 * Sets the instance for the specified variable.
	 *
	 * It's OK if the instance doesn't exist yet; this binding will be used when
	 * the instance is created.
	 *
	 * @param instanceId The instance ID.
	 * @param variableId The variable ID.
	 */
	setInstanceForVar(instanceId: string, variableId: string): void {
		this._varIdToInstanceIdMap.set(variableId, instanceId);
	}

	/**
	 * Gets the Positron data explorer instance for the specified canonical variable path.
	 *
	 * @param sessionId The runtime session ID.
	 * @param variablePath The encoded variable path.
	 * @returns The Positron data explorer instance.
	 */
	getInstanceForVariablePath(sessionId: string, variablePath: string[]): IPositronDataExplorerInstance | undefined {
		const key = this._variablePathKey(sessionId, variablePath);
		const instanceId = this._variablePathToInstanceIdMap.get(key);
		if (instanceId === undefined) {
			return undefined;
		}
		return this._positronDataExplorerInstances.get(instanceId);
	}

	//#endregion Constructor & Dispose

	//#region IPositronDataExplorerService Implementation

	/**
	 * Needed for service branding in dependency injector.
	 */
	declare readonly _serviceBrand: undefined;


	/**
	 * Placeholder that gets called to "initialize" the PositronDataExplorerService.
	 */
	initialize() {
	}

	/**
	 * Gets a Positron data explorer instance.
	 * @param identifier The identifier of the Positron data explorer instance.
	 */
	getInstance(identifier: string): IPositronDataExplorerInstance | undefined {
		return this._positronDataExplorerInstances.get(identifier);
	}

	/**
	 * Event that fires when a new data explorer instance is registered.
	 */
	readonly onDidRegisterInstance = this._onDidRegisterInstanceEmitter.event;

	/**
	 * Gets a data explorer instance by identifier, waiting for it to be registered if needed.
	 * This is necessary for inline data explorers where the React component mounts before
	 * the Python kernel has registered the instance via comm messages.
	 *
	 * Note: The InlineDataExplorer component uses a smart timeout strategy:
	 * - 500ms when fallback HTML is available (fast fail to fallback)
	 * - 10000ms when no fallback is available (wait longer for comm)
	 *
	 * @param identifier The instance identifier (comm ID).
	 * @param timeoutMs Maximum time to wait for registration (default 5000ms).
	 * @returns A promise that resolves to the instance, or undefined if not found within timeout.
	 */
	async getInstanceAsync(identifier: string, timeoutMs: number = 5000): Promise<IPositronDataExplorerInstance | undefined> {
		// First check if the instance already exists
		const existingInstance = this._positronDataExplorerInstances.get(identifier);
		if (existingInstance) {
			return existingInstance;
		}

		// Wait for the instance to be registered, with timeout.
		// Event.toPromise returns a CancelablePromise -- we must cancel it
		// when the timeout wins so the filtered event listener is cleaned up.
		// Without this, stale comm IDs (common after notebook reload) would
		// leak listeners indefinitely.
		const eventPromise = Event.toPromise(
			Event.filter(
				this._onDidRegisterInstanceEmitter.event,
				instance => instance.dataExplorerClientInstance.identifier === identifier
			)
		);

		// Note: cancel() removes the event listener but does not settle the
		// promise -- it becomes orphaned and GC'd after raceTimeout returns.
		const result = await raceTimeout(eventPromise, timeoutMs, () => {
			eventPromise.cancel();
		});

		return result;
	}

	/**
	 * Open a workspace file using the positron-duckdb extension for use with
	 * the data explorer.
	 * @param filePath Path to file to open with positron-duckdb extension
	 */
	async openWithDuckDB(uri: URI) {
		// If a Data Explorer is already open for the file, keep it rather than building a second
		// backend that would replace it while its tab still shows it. The editor resolver calls this
		// again when an open file is reopened, because it looks for an open editor by the file's URI
		// and the open tab's resource is the Data Explorer URI. Closing the tab releases the
		// instance (see registerExtensionBackend), so reopening a closed file starts fresh.
		if (this._positronDataExplorerInstances.has(duckDBClientId(uri))) {
			return;
		}

		const backend = new PositronDataExplorerDuckDBBackend(this._rpcRouter, uri);

		// TODO: error handling if opening the file failed

		this.registerExtensionBackend('duckdb', backend);
	}

	/**
	 * Opens a Data Explorer backed by a built-in extension over the typed channel. Used by data
	 * connection drivers to preview a table or view without a backing file. If an explorer is
	 * already open for the dataset, the existing editor is focused rather than opening a second one.
	 * @param payload The provider id, dataset identifier, and display name.
	 */
	async openWithExtensionBackend(payload: OpenExtensionBackendPayload): Promise<void> {
		const { providerId, datasetId, displayName } = payload;

		// Only build and register a new backend if no Data Explorer is open for the dataset;
		// otherwise just focus the already-open editor below. Closing the editor releases the
		// instance (see registerExtensionBackend), so reopening a closed dataset starts fresh.
		if (!this._positronDataExplorerInstances.has(datasetId)) {
			this.registerExtensionBackend(
				displayName,
				new PositronDataExplorerExtensionBackend(this._rpcRouter, providerId, datasetId)
			);
		}

		const pinned = !DataExplorerPreviewEnabled(this._configurationService);
		const editorPane = await this._editorService.openEditor({
			resource: PositronDataExplorerUri.generate(datasetId),
			options: { pinned }
		});

		if (!editorPane) {
			this._notificationService.error(localize(
				'positron.dataExplorer.couldNotOpenExtensionEditor',
				"An editor could not be opened."
			));
		}
	}

	/**
	 * Resolves the transport for the extension host that can service `providerId`, activating the
	 * provider if no host has claimed it yet. `activateByEvent` fans out to every extension host;
	 * only the host the extension is installed in does anything, and it registers its handler as it
	 * activates, which is what identifies the owning transport.
	 */
	private async _resolveRpcTransport(providerId: string): Promise<IDataExplorerRpcTransport> {
		const registered = this._providerTransports.get(providerId);
		if (registered) {
			return registered;
		}

		// Subscribe before activating, so a registration that lands while activation is still settling
		// isn't missed. Event.toPromise returns a CancelablePromise; cancel it so the filtered listener
		// is cleaned up on every path.
		const registration = Event.toPromise(
			Event.filter(this._onDidRegisterRpcProviderEmitter.event, id => id === providerId)
		);

		try {
			await this._extensionService.activateByEvent(dataExplorerBackendActivationEvent(providerId));
			if (!this._providerTransports.has(providerId)) {
				await raceTimeout(registration, PROVIDER_REGISTRATION_TIMEOUT_MS);
			}

			const owner = this._providerTransports.get(providerId);
			if (!owner) {
				throw new Error(`No extension host registered the Data Explorer provider '${providerId}'.`);
			}
			return owner;
		} finally {
			registration.cancel();
		}
	}

	//#endregion IPositronDataExplorerService Implementation

	//#region Private Methods

	/**
	 * Builds a canonical key from session ID and variable path.
	 */
	private _variablePathKey(sessionId: string, variablePath: string[]): string {
		return JSON.stringify([sessionId, variablePath]);
	}

	/**
	 * Attach a session to the Positron data explorer service.
	 *
	 * If the session is being reattached, we wait for it to become idle before
	 * adding it.
	 *
	 * @param session
	 */
	private async attachSession(session: ILanguageRuntimeSession) {
		if (this._dataExplorerRuntimes.has(session.sessionId) &&
			session.getRuntimeState() !== RuntimeState.Idle) {
			// Replace any waiter from an earlier attach that never saw Idle.
			this._idleWaiters.set(session.sessionId,
				session.onDidChangeRuntimeState(async newState => {
					if (newState === RuntimeState.Idle) {
						// If the runtime is idle, we can add the data explorer session.
						this._idleWaiters.deleteAndDispose(session.sessionId);
						await this.addDataExplorerSession(session);
					}
				}));
		} else {
			// If the runtime is already idle, we can add the data explorer session.
			await this.addDataExplorerSession(session);
		}
	}

	/**
	 * Adds a data explorer runtime.
	 *
	 * @param session The runtime session.
	 */
	private async addDataExplorerSession(session: ILanguageRuntimeSession) {
		// If the runtime has already been added, check if we need to open a Data Explorer client.
		if (this._dataExplorerRuntimes.has(session.sessionId)) {
			// Get the Data Explorer clients for the session.
			const sessionClients: Array<IRuntimeClientInstance<unknown, unknown>> = [];
			try {
				sessionClients.push(...await session.listClients(RuntimeClientType.DataExplorer));
			} catch (err) {
				this._logService.error('Error listing Data Explorer clients:', err);
			}

			// For each client, check if we already have a Data Explorer client instance.
			for (const client of sessionClients) {
				const existingInstance = this.getInstance(client.getClientId());
				// If we don't have a Data Explorer client instance, create one and open the editor.
				if (!existingInstance) {
					const commInstance = new PositronDataExplorerComm(client, {
						[DataExplorerBackendRequest.GetDataValues]: {
							timeout: 10000, // 10 seconds instead of the default 5
						},
					});
					const dataExplorerClientInstance = new DataExplorerClientInstance(commInstance);
					this.openEditor(session.runtimeMetadata.languageName, dataExplorerClientInstance);
				}
			}

			// Dispose the old DataExplorerRuntime if it exists and create a new
			// one below.
			const dataExplorerRuntime = this._dataExplorerRuntimes.get(session.sessionId);
			dataExplorerRuntime?.dispose();
			this._dataExplorerRuntimes.delete(session.sessionId);
		}

		// Create and add the data explorer runtime.
		const dataExplorerRuntime = new DataExplorerRuntime(this._notificationService, session);
		this._dataExplorerRuntimes.set(session.sessionId, dataExplorerRuntime);

		// Add the onDidOpenDataExplorerClient event handler.
		this._register(
			dataExplorerRuntime.onDidOpenDataExplorerClient(event => {
				if (event.inlineOnly) {
					// For inline-only data explorers, register without opening editor.
					// Mark as inline so an editor tab later opened against this shared
					// comm (e.g. via the Variables pane or "Open in Data Explorer") does
					// not dispose it on close -- see issue #13283.
					this.registerDataExplorerClient(session.runtimeMetadata.languageName, event.client, true);
				} else {
					// Normal behavior: register and open editor
					this.openEditor(session.runtimeMetadata.languageName, event.client);
				}

				// Register the canonical variable path mapping if available.
				// This enables deduplication across inline and Variables pane paths.
				if (event.variablePath && event.variablePath.length > 0) {
					const key = this._variablePathKey(session.sessionId, event.variablePath);
					this._variablePathToInstanceIdMap.set(key, event.client.identifier);
				}
			})
		);

		// Add the onDidCloseDataExplorerClient event handler.
		this._register(
			dataExplorerRuntime.onDidCloseDataExplorerClient(dataExplorerClientInstance => {
				this.closeEditor(dataExplorerClientInstance);
			})
		);
	}

	/**
	 * Opens the editor for the specified DataExplorerClientInstance.
	 * @param languageName The language name.
	 * @param dataExplorerClientInstance The DataExplorerClientInstance for the editor.
	 */
	private async openEditor(
		languageName: string,
		dataExplorerClientInstance: DataExplorerClientInstance
	): Promise<void> {
		// Ensure that only one editor is open for the specified DataExplorerClientInstance.
		if (this._positronDataExplorerInstances.has(dataExplorerClientInstance.identifier)) {
			return;
		}

		this.registerDataExplorerClient(languageName, dataExplorerClientInstance);

		// Determine pinned state based on preview setting
		const pinned = !DataExplorerPreviewEnabled(this._configurationService);

		// Open an editor for the Positron data explorer client instance.
		const editorPane = await this._editorService.openEditor({
			resource: PositronDataExplorerUri.generate(dataExplorerClientInstance.identifier),
			options: { pinned }
		});

		// If the editor could not be opened, notify the user and return.
		if (!editorPane) {
			this._notificationService.error(localize(
				'positron.dataExplorer.couldNotOpenEditor',
				"An editor could not be opened."
			));
			return;
		}
	}

	/**
	 * Registers a Data Explorer whose backend is serviced by an extension, and releases it when its
	 * backend closes, so that the next open of the dataset builds a fresh backend and instance.
	 * @param displayName The display name (used as the instance's language name).
	 * @param backend The extension backend.
	 */
	private registerExtensionBackend(displayName: string, backend: PositronDataExplorerExtensionBackend) {
		const client = new DataExplorerClientInstance(backend);
		const { instance, registration } = this.registerDataExplorerClient(displayName, client);

		// Route async UI events (e.g. column profiles) for this dataset back to this backend. Set only
		// once the instance is registered, so a failed registration leaves no handler behind. Events
		// are tagged with the dataset uri (the bare file uri for DuckDB), so route by that, not the
		// clientId.
		const uiEventHandler = (event: IDataExplorerUiEventDto) => backend.handleUiEvent(event);
		this._uiEventHandlers.set(backend.datasetUri, uiEventHandler);

		// The backend closes when it is disposed, which happens when its Data Explorer editor closes.
		// Forget the instance and its UI event handler, and dispose the instance. Dataset ids are
		// reused across opens, so only remove the entries if they are still this registration's;
		// a close must never evict a newer registration of the same dataset.
		registration.add(client.onDidClose(() => {
			if (this._positronDataExplorerInstances.get(client.identifier) === instance) {
				this._positronDataExplorerInstances.delete(client.identifier);
			}
			if (this._uiEventHandlers.get(backend.datasetUri) === uiEventHandler) {
				this._uiEventHandlers.delete(backend.datasetUri);
			}
			this._store.delete(registration);
		}));
	}

	/**
	 * Registers a DataExplorerClientInstance so that it is available when the
	 * PositronDataExplorerEditor is instantiated.
	 * @returns The instance, and the registration that holds it and its event handlers. Disposing
	 * the registration disposes the instance.
	 */
	private registerDataExplorerClient(languageName: string, client: DataExplorerClientInstance, inline: boolean = false) {
		const registration = this._register(new DisposableStore());
		const instance = registration.add(new PositronDataExplorerInstance(
			languageName,
			client,
			inline
		));

		// Set the Positron data explorer client instance.
		this._positronDataExplorerInstances.set(
			client.identifier,
			instance
		);

		// Fire the onDidRegisterInstance event
		this._onDidRegisterInstanceEmitter.fire(instance);

		registration.add(client.onDidClose(() => {
			// When the data explorer client instance is closed, clean up
			// references to variables. We may still need to keep the instance
			// map since the defunct instances may still be bound to open
			// editors.
			for (const [key, value] of this._varIdToInstanceIdMap.entries()) {
				if (value === client.identifier) {
					this._varIdToInstanceIdMap.delete(key);
				}
			}
			for (const [key, value] of this._variablePathToInstanceIdMap.entries()) {
				if (value === client.identifier) {
					this._variablePathToInstanceIdMap.delete(key);
				}
			}
		}));

		return { instance, registration };
	}

	/**
	 * Closes the editor for the specified DataExplorerClientInstance.
	 * @param dataExplorerClientInstance The DataExplorerClientInstance for the editor.
	 */
	private closeEditor(dataExplorerClientInstance: DataExplorerClientInstance) {
		// Get the data explorer client instance. If it was found, delete it from the map.
		// We don't need to dispose it explicitly here as it's already registered with the parent
		// disposable store and will be disposed when the service is disposed.
		const positronDataExplorerInstance = this._positronDataExplorerInstances.get(
			dataExplorerClientInstance.identifier
		);
		if (positronDataExplorerInstance) {
			this._positronDataExplorerInstances.delete(dataExplorerClientInstance.identifier);
		}
	}

	//#endregion Private Methods
}

// Register the Positron data explorer service.
registerSingleton(
	IPositronDataExplorerService,
	PositronDataExplorerService,
	InstantiationType.Delayed
);
