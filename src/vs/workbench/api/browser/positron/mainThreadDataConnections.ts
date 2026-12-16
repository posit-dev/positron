/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { POSITRON_DATA_CONNECTIONS_ENABLED_KEY } from '../../../contrib/positronDataConnections/browser/positronDataConnectionsConfiguration.js';
import { extHostNamedCustomer, IExtHostContext } from '../../../services/extensions/common/extHostCustomers.js';
import { IPositronConnectionsService } from '../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { IDataConnectionSchemaSummaryOptions, IDataConnectionSchemaWalk, walkDataConnectionSchema } from '../../../services/positronDataConnections/common/dataConnectionSchemaSummary.js';
import { IPositronDataConnectionsService } from '../../../services/positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { closeDataConnectionHandle, DataConnectionParameterValues, IDataConnectionCodeVariant, IDataConnectionDriver, IDataConnectionDriverMetadata, IDataConnectionHandle, IDataConnectionLineageRequest, IDataConnectionLineageResult, IDataConnectionMechanism, IDataConnectionParameter, IDataConnectionParameterValidation, IDiscoveredDataConnection } from '../../../services/positronDataConnections/common/interfaces/dataConnectionDriver.js';
import { IDataConnectionDriverMetadataDTO, IDataConnectionDriverSummaryDTO, IDataConnectionMechanismDTO, IDataConnectionNodeDetailsDTO, IDataConnectionNodeDTO, IDataConnectionParameterDTO, IDataConnectionSummaryDTO } from '../../../services/positronDataConnections/common/interfaces/dataConnectionDTOs.js';
import { isRuntimeDataConnectionDriverId } from '../../../services/positronConnections/common/runtimeDataConnections.js';
import { ExtHostDataConnectionsShape, ExtHostPositronContext, MainPositronContext, MainThreadDataConnectionsShape } from '../../common/positron/extHost.positron.protocol.js';

/**
 * How long a connection menu waits for a driver to name the languages one connection supports before
 * it offers every language the driver declares.
 */
const SUPPORTED_LANGUAGES_TIMEOUT_MS = 500;

/**
 * Narrows a wire-format IDataConnectionParameterDTO to the service-level
 * IDataConnectionParameter discriminated union, picking up only the fields each variant carries.
 */
function dtoToServiceParameter(dto: IDataConnectionParameterDTO): IDataConnectionParameter {
	const base = { id: dto.id, label: dto.label, description: dto.description, required: dto.required };
	switch (dto.type) {
		case 'boolean':
			return { ...base, type: 'boolean', defaultValue: dto.defaultValue as boolean | undefined };
		case 'file':
			return {
				...base, type: 'file', defaultValue: dto.defaultValue as string | undefined, placeholder: dto.placeholder,
				// Convert the wire-format filters dictionary (label -> extensions) to the ordered
				// FileFilter array the file dialog service consumes. Insertion order is preserved,
				// so the driver's first filter remains the picker's default selection.
				filters: dto.filters && Object.entries(dto.filters).map(([name, extensions]) => ({ name, extensions })),
			};
		case 'number':
			return { ...base, type: 'number', defaultValue: dto.defaultValue as number | undefined, placeholder: dto.placeholder };
		case 'option':
			return { ...base, type: 'option', options: dto.options ?? [], defaultValue: dto.defaultValue as string | undefined, placeholder: dto.placeholder };
		case 'password':
			return { ...base, type: 'password', secret: true, placeholder: dto.placeholder };
		case 'string':
			if (dto.secret) {
				return { ...base, type: 'string', secret: true, masked: dto.masked, placeholder: dto.placeholder };
			}
			return { ...base, type: 'string', secret: false, defaultValue: dto.defaultValue as string | undefined, placeholder: dto.placeholder };
		default:
			throw new Error(`Unknown IDataConnectionParameterDTO type: ${dto.type}`);
	}
}

/**
 * Converts a wire-format mechanism DTO to the service-level shape, narrowing each of its parameters.
 */
function dtoToServiceMechanism(dto: IDataConnectionMechanismDTO): IDataConnectionMechanism {
	return {
		id: dto.id,
		label: dto.label,
		description: dto.description,
		parameters: dto.parameters.map(dtoToServiceParameter),
	};
}

/**
 * Converts a service-level mechanism back to the wire DTO shape for driver summaries returned to
 * the ext host. The service-level parameter variants are structurally assignable to the flat DTO
 * except for the file variant's filters, which flatten from the ordered FileFilter array back to
 * the wire's label -> extensions dictionary.
 */
function serviceMechanismToDto(mechanism: IDataConnectionMechanism): IDataConnectionMechanismDTO {
	return {
		...mechanism,
		parameters: mechanism.parameters.map((parameter): IDataConnectionParameterDTO => {
			if (parameter.type !== 'file') {
				return parameter;
			}
			const { filters, ...rest } = parameter;
			return {
				...rest,
				filters: filters && Object.fromEntries(filters.map(filter => [filter.name, filter.extensions])),
			};
		}),
	};
}

/**
 * Converts a wire-format driver metadata DTO to the service-level shape.
 */
function dtoToServiceMetadata(dto: IDataConnectionDriverMetadataDTO): IDataConnectionDriverMetadata {
	return {
		id: dto.id,
		name: dto.name,
		description: dto.description,
		iconSvg: dto.iconSvg,
		mechanisms: dto.mechanisms.map(dtoToServiceMechanism),
		supportedLanguageIds: dto.supportedLanguageIds,
		validatesParameters: dto.validatesParameters,
		narrowsLanguageIds: dto.narrowsLanguageIds,
	};
}

// Registers this class as a named customer so the extension host manager
// automatically instantiates it when the extension host connects, wiring up
// bidirectional RPC between MainThreadDataConnections and ExtHostDataConnections.
@extHostNamedCustomer(MainPositronContext.MainThreadDataConnections)

/**
 * Main thread counterpart to ExtHostDataConnections. Receives driver
 * registrations from the extension host and forwards them to the
 * IPositronDataConnectionsService so the UI can discover and use them.
 */
export class MainThreadDataConnections implements MainThreadDataConnectionsShape {

	// Proxy to call back into the extension host (e.g. $driverConnect, $connectionGetChildren).
	private readonly _proxy: ExtHostDataConnectionsShape;

	// The disposable store.
	private readonly _disposableStore = new DisposableStore();

	// Connection handles created via $connectToDataConnectionDriver, keyed by handle number, with the
	// id of the driver each was opened through.
	private readonly _connectionHandles = new Map<number, { readonly driverId: string; readonly handle: IDataConnectionHandle }>();

	/**
	 * Constructor.
	 * @param extHostContext The extension host context, used to obtain the RPC proxy.
	 * @param _dataConnectionsService The data connections service for driver registration.
	 */
	constructor(
		extHostContext: IExtHostContext,
		@IPositronDataConnectionsService private readonly _dataConnectionsService: IPositronDataConnectionsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService,
		@IPositronConnectionsService private readonly _connectionsService: IPositronConnectionsService,
	) {
		// Get the ext host proxy so adapters can call back for connect/getChildren/etc.
		this._proxy = extHostContext.getProxy(ExtHostPositronContext.ExtHostDataConnections);

		// Both events, because either can change what getConnections would answer: instances are
		// the connections that are live, profiles are the connections that exist at all.
		const notify = () => this._proxy.$onDidChangeDataConnections();
		this._disposableStore.add(this._dataConnectionsService.onDidChangeInstances(notify));
		this._disposableStore.add(this._dataConnectionsService.onDidChangeProfiles(notify));

		// The service records these only while Data Connections is on, so there is nothing to
		// gate here.
		this._disposableStore.add(this._connectionsService.onDidChangeSessionConnectionCode(e =>
			this._proxy.$onDidChangeSessionConnectionCode(e.sessionId, e.code)));
	}

	/**
	 * Returns the connections the user has configured, live or not.
	 */
	async $getDataConnections(): Promise<IDataConnectionSummaryDTO[]> {
		this._throwIfDisabled();
		const live = new Set(
			this._dataConnectionsService.getInstances().map(instance => instance.profileId),
		);
		return this._dataConnectionsService.getProfiles().map(profile => ({
			profileId: profile.id,
			name: profile.connectionName,
			driverId: profile.driverMetadata.id,
			driverName: profile.driverMetadata.name,
			connected: live.has(profile.id),
		}));
	}

	/**
	 * Opens the user's connection for a profile, if it is not already open.
	 *
	 * The service's connect is idempotent, so a profile that is already connected costs a lookup
	 * rather than a reconnect, and one still connecting is waited on rather than opened twice. The instance it returns is deliberately dropped: this exists so an
	 * extension can ask for a connection to be opened, not so it can hold one.
	 */
	async $openDataConnection(profileId: string): Promise<boolean> {
		this._throwIfDisabled();
		if (!this._dataConnectionsService.getProfile(profileId)) {
			// Nothing to open. A stale id is ordinary -- a caller may have recorded a profile the
			// user has since removed -- so this is not an error, just a no.
			this._logService.warn(`[DataConnections] openConnection: no profile ${profileId}.`);
			return false;
		}
		await this._dataConnectionsService.connect(profileId);
		return true;
	}

	/**
	 * Reads one live connection's schema tree.
	 *
	 * The walk rather than the rendered summary: an extension navigates the schema (a SQL editor
	 * resolving a table to its columns), so it wants the tree. The compact lines are for Assistant.
	 *
	 * The instance's own handle is used without being registered in `_connectionHandles`: that map
	 * is what `$releaseConnectionViaService` frees, and this connection belongs to the user rather
	 * than to the calling extension.
	 */
	async $getDataConnectionSchema(
		profileId: string,
		options: IDataConnectionSchemaSummaryOptions,
		token: CancellationToken = CancellationToken.None,
	): Promise<IDataConnectionSchemaWalk | undefined> {
		this._throwIfDisabled();
		const instance = this._dataConnectionsService.getInstanceForProfile(profileId);
		if (!instance) {
			this._logService.warn(`[DataConnections] getSchema: profile ${profileId} has no live connection.`);
			return undefined;
		}
		const walk = await walkDataConnectionSchema(instance.connectionHandle, options, token);
		if (walk.truncated) {
			this._logService.trace(`[DataConnections] getSchema: profile ${profileId} was truncated by the caller's bounds.`);
		}
		return walk;
	}

	/**
	 * The code behind the connection comm a runtime session opened most recently, as the
	 * connections service recorded it on its way to closing the comm.
	 */
	async $getSessionConnectionCode(sessionId: string): Promise<string | undefined> {
		this._throwIfDisabled();
		return this._connectionsService.getSessionConnectionCode(sessionId);
	}

	/**
	 * Rejects a call about the user's connections when the Data Connections feature is off.
	 *
	 * A rejection rather than an empty answer, so that a caller can tell "the user has none" from
	 * "the user turned this off" -- the same choice positron.runtime.getConsoleHistory makes for
	 * its own setting. Read on every call, since the setting changes without a reload.
	 */
	private _throwIfDisabled(): void {
		if (this._configurationService.getValue<boolean>(POSITRON_DATA_CONNECTIONS_ENABLED_KEY) !== true) {
			throw new Error(`Data connections are unavailable because the "${POSITRON_DATA_CONNECTIONS_ENABLED_KEY}" setting is disabled.`);
		}
	}

	/**
	 * Called by the ext host when an extension registers a data connection driver.
	 * Wraps the driver in an adapter and registers it with the service.
	 * @param driverId The unique identifier for the driver.
	 * @param metadata Serializable driver info (name, parameters, supported languages, etc.).
	 */
	$registerDataConnectionDriver(driverId: string, metadata: IDataConnectionDriverMetadataDTO): void {
		// The runtime driver ids belong to the in-core drivers. Replacing one would hand an
		// extension the R and Python connections, whose comms only an explicit Disconnect may close.
		// The ext host sends this without awaiting it, so the refusal is logged rather than thrown.
		if (isRuntimeDataConnectionDriverId(driverId)) {
			this._logService.error(`[DataConnections] Refusing to register data connection driver '${driverId}': the id is reserved for an in-core driver`);
			return;
		}
		this._dataConnectionsService.driverManager.registerDriver(
			new MainThreadDataConnectionDriverAdapter(driverId, dtoToServiceMetadata(metadata), this._proxy)
		);
	}

	/**
	 * Called by the ext host when a driver is unregistered. Closes the driver's API-opened connections; the service closes the user's.
	 * @param driverId The unique identifier for the driver to remove.
	 */
	$removeDataConnectionDriver(driverId: string): void {
		// No extension can have registered a runtime driver id (see $registerDataConnectionDriver),
		// so removing one is a no-op rather than dropping the in-core driver.
		if (isRuntimeDataConnectionDriverId(driverId)) {
			this._logService.warn(`[DataConnections] Ignoring removal of reserved data connection driver id '${driverId}'`);
			return;
		}
		this._dataConnectionsService.driverManager.removeDriver(driverId);

		for (const [connectionHandle, entry] of this._connectionHandles) {
			if (entry.driverId === driverId) {
				this._connectionHandles.delete(connectionHandle);
				void closeDataConnectionHandle(entry.handle, this._logService, `connection handle ${connectionHandle}`);
			}
		}
	}

	/**
	 * Called by the ext host when a connection's contents changed. Asks the pane to re-fetch what it
	 * has loaded for the user's connection behind the handle. A handle that is not one -- one an
	 * extension opened through the API, or one already closed -- has no row to refresh.
	 * @param connectionHandle The handle the ext host assigned to the connection.
	 */
	$onDidChangeConnectionChildren(connectionHandle: number): void {
		// Handle numbers are only unique within one extension host, so the handle must also have
		// come through this main thread's proxy: another extension host, or an in-core runtime
		// driver, can have a connection under the same number.
		const instance = this._dataConnectionsService.getInstances().find(i =>
			i.connectionHandle instanceof MainThreadDataConnectionHandleAdapter &&
			i.connectionHandle.handle === connectionHandle &&
			i.connectionHandle.isFrom(this._proxy));
		if (instance !== undefined) {
			this._dataConnectionsService.requestRefresh(instance.profileId);
		}
	}

	/**
	 * Returns summaries of all registered drivers from the service, except the in-core runtime
	 * drivers, which serve connections R and Python sessions opened and cannot be connected to.
	 */
	async $getDataConnectionDrivers(): Promise<IDataConnectionDriverSummaryDTO[]> {
		return this._dataConnectionsService.driverManager.getDrivers().filter(driver => !isRuntimeDataConnectionDriverId(driver.id)).map(driver => ({
			id: driver.id,
			name: driver.metadata.name,
			description: driver.metadata.description,
			mechanisms: driver.metadata.mechanisms.map(serviceMechanismToDto),
			supportedLanguageIds: driver.metadata.supportedLanguageIds,
		}));
	}

	/**
	 * Connects to a driver via the service and returns a connection handle.
	 * This goes through the MainThreadDataConnectionDriverAdapter which calls
	 * back into the ext host via $driverConnect, exercising the full RPC
	 * round trip.
	 */
	async $connectToDataConnectionDriver(driverId: string, mechanismId: string, params: DataConnectionParameterValues): Promise<number> {
		// A runtime driver's handle is shared by the pane and the schema summary, so an extension
		// must not hold one. It gets the same error as an unknown driver (Decision 5).
		const driver = isRuntimeDataConnectionDriverId(driverId)
			? undefined
			: this._dataConnectionsService.driverManager.getDriver(driverId);
		if (!driver) {
			throw new Error(`Data connection driver '${driverId}' not found`);
		}
		const handle = await driver.connect(mechanismId, params);

		// Removed while connecting, so nothing else would close this one (checked by id: a re-register keeps it).
		if (!this._dataConnectionsService.driverManager.getDriver(driverId)) {
			await closeDataConnectionHandle(handle, this._logService, `connection handle ${handle.handle}`);
			throw new Error(`Data connection driver '${driverId}' was removed while connecting`);
		}

		this._connectionHandles.set(handle.handle, { driverId, handle });
		return handle.handle;
	}

	/**
	 * Gets top-level children of a connection through the main thread handle.
	 */
	async $connectionGetChildrenViaService(connectionHandle: number): Promise<IDataConnectionNodeDTO[]> {
		return this._getHandle(connectionHandle).getChildren();
	}

	/**
	 * Disconnects a connection through the main thread handle.
	 */
	async $connectionDisconnectViaService(connectionHandle: number): Promise<void> {
		return this._getHandle(connectionHandle).disconnect();
	}

	/**
	 * Checks whether a connection is read-only through the main thread handle.
	 */
	async $connectionIsReadOnlyViaService(connectionHandle: number): Promise<boolean> {
		return this._getHandle(connectionHandle).isReadOnly();
	}

	/** Checks connection status through the main thread handle. Returns false for unknown handles rather than throwing. */
	async $connectionIsConnectedViaService(connectionHandle: number): Promise<boolean> {
		const entry = this._connectionHandles.get(connectionHandle);
		return entry ? entry.handle.isConnected() : false;
	}

	/**
	 * Gets children of a node through the main thread handle.
	 */
	async $nodeGetChildrenViaService(connectionHandle: number, nodeHandle: number): Promise<IDataConnectionNodeDTO[]> {
		return this._getHandle(connectionHandle).nodeGetChildren(nodeHandle);
	}

	/**
	 * Previews a node through the main thread handle. Goes through the service rather than calling
	 * the handle directly so the resulting Data Explorer is recorded against the connection, the
	 * same as a preview started from the Data Connections panel.
	 */
	async $nodePreviewViaService(connectionHandle: number, nodeHandle: number): Promise<string | undefined> {
		return this._dataConnectionsService.previewNode(this._getHandle(connectionHandle), nodeHandle);
	}

	/**
	 * Gets a node's details through the main thread handle.
	 */
	async $nodeGetDetailsViaService(connectionHandle: number, nodeHandle: number): Promise<IDataConnectionNodeDetailsDTO> {
		return this._getHandle(connectionHandle).nodeGetDetails(nodeHandle);
	}

	/**
	 * Releases a connection handle through the main thread handle.
	 */
	$releaseConnectionViaService(connectionHandle: number): void {
		const entry = this._connectionHandles.get(connectionHandle);
		if (entry) {
			entry.handle.release();
			this._connectionHandles.delete(connectionHandle);
		}
	}

	private _getHandle(connectionHandle: number): IDataConnectionHandle {
		const entry = this._connectionHandles.get(connectionHandle);
		if (!entry) {
			throw new Error(`Connection handle ${connectionHandle} not found on the main thread`);
		}
		return entry.handle;
	}

	// Called by the extension host manager when the extension host disconnects.
	dispose(): void {
		this._disposableStore.dispose();
	}
}

/**
 * Adapter that implements the service-level IDataConnectionDriver interface by
 * wrapping calls back through the RPC proxy to the extension host.
 */
class MainThreadDataConnectionDriverAdapter implements IDataConnectionDriver {
	/**
	 * The driver's last answer to getSupportedLanguageIds for each connection (keyed by mechanism and
	 * parameter values), used when the driver is slow or fails.
	 */
	private readonly _lastSupportedLanguageIds = new Map<string, string[]>();

	/**
	 * Constructor.
	 * @param id The unique driver identifier.
	 * @param metadata Serializable driver info forwarded from the ext host.
	 * @param _proxy RPC proxy for calling back into the extension host.
	 */
	constructor(
		readonly id: string,
		readonly metadata: IDataConnectionDriverMetadata,
		private readonly _proxy: ExtHostDataConnectionsShape
	) { }

	/**
	 * Calls the extension's driver.connect() via RPC and wraps the returned
	 * connection handle in an adapter the service can operate on.
	 * @param mechanismId The id of the mechanism the user selected.
	 * @param params User-supplied parameter values from the connection dialog.
	 */
	async connect(mechanismId: string, params: DataConnectionParameterValues): Promise<IDataConnectionHandle> {
		// Ask the ext host to call driver.connect(); returns an integer handle.
		const connectionHandle = await this._proxy.$driverConnect(this.id, mechanismId, params);

		// Wrap the handle so the service can call getChildren/disconnect/etc.
		return new MainThreadDataConnectionHandleAdapter(connectionHandle, this._proxy);
	}

	/**
	 * Asks the ext host to run driver.generateConnectionCode() via RPC, returning the available
	 * code variants. An empty array means code could not be generated from the given parameters.
	 * @param mechanismId The id of the mechanism the user selected.
	 * @param languageId One of the driver's supported language ids.
	 * @param params User-supplied parameter values from the connection dialog.
	 */
	async generateConnectionCode(mechanismId: string, languageId: string, params: DataConnectionParameterValues): Promise<IDataConnectionCodeVariant[]> {
		const variants = await this._proxy.$generateConnectionCode(this.id, mechanismId, languageId, params);
		return variants.map(variant => ({ id: variant.id, label: variant.label, code: variant.code }));
	}

	/**
	 * Asks the ext host to run driver.getSupportedLanguageIds() via RPC. Resolves to every supported
	 * language, without the round trip, when the driver does not narrow them. When the driver fails
	 * or takes longer than {@link SUPPORTED_LANGUAGES_TIMEOUT_MS}, resolves to the driver's last
	 * answer for the same connection, or to every supported language when there is none: a
	 * connection menu waits for this, and offering a language that then reports no code is better
	 * than no menu. An answer that arrives after the timeout is still kept for next time.
	 * @param mechanismId The id of the mechanism the connection uses.
	 * @param params The connection's parameter values, without the secret ones.
	 */
	async getSupportedLanguageIds(mechanismId: string, params: DataConnectionParameterValues): Promise<string[]> {
		if (this.metadata.narrowsLanguageIds !== true) {
			return [...this.metadata.supportedLanguageIds];
		}
		const key = JSON.stringify([mechanismId, params]);
		const fallback = () => [...(this._lastSupportedLanguageIds.get(key) ?? this.metadata.supportedLanguageIds)];
		try {
			const request = this._proxy.$getSupportedLanguageIds(this.id, mechanismId, params).then(languageIds => {
				this._lastSupportedLanguageIds.set(key, languageIds);
				return languageIds;
			});
			return (await raceTimeout(request, SUPPORTED_LANGUAGES_TIMEOUT_MS)) ?? fallback();
		} catch {
			return fallback();
		}
	}

	/**
	 * Asks the ext host to run driver.redactParameterValue() via RPC, returning a display-safe form of
	 * the stored secret value. Resolves to undefined when the driver does not implement redaction.
	 * @param mechanismId The id of the mechanism the connection was configured with.
	 * @param parameterId The id of the parameter to redact.
	 * @param value The stored cleartext parameter value.
	 */
	async redactParameterValue(mechanismId: string, parameterId: string, value: string): Promise<string | undefined> {
		return this._proxy.$redactParameterValue(this.id, mechanismId, parameterId, value);
	}

	/**
	 * Asks the ext host to run driver.validateParameters() via RPC. Resolves to an empty result,
	 * without the round trip, when the driver does not implement validation.
	 * @param mechanismId The id of the mechanism the user selected.
	 * @param params The parameter values the user entered.
	 */
	async validateParameters(mechanismId: string, params: DataConnectionParameterValues): Promise<IDataConnectionParameterValidation> {
		if (this.metadata.validatesParameters !== true) {
			return {};
		}
		return this._proxy.$validateParameters(this.id, mechanismId, params);
	}

	/**
	 * Asks the ext host to run driver.discoverConnections() via RPC, listing the connections already
	 * configured on this machine. Resolves to an empty array for a driver that does not implement
	 * discovery.
	 */
	async discoverConnections(): Promise<IDiscoveredDataConnection[]> {
		const discovered = await this._proxy.$discoverConnections(this.id);
		return discovered.map(connection => ({
			id: connection.id,
			name: connection.name,
			description: connection.description,
			mechanismId: connection.mechanismId,
			parameterValues: connection.parameters,
		}));
	}
}

/**
 * Adapter that wraps a connection handle, delegating all operations back to
 * the extension host through the RPC proxy.
 */
class MainThreadDataConnectionHandleAdapter implements IDataConnectionHandle {
	/**
	 * Constructor.
	 * @param handle The integer connection handle assigned by the ext host.
	 * @param _proxy RPC proxy for calling back into the extension host.
	 */
	constructor(
		readonly handle: number,
		private readonly _proxy: ExtHostDataConnectionsShape
	) { }

	/**
	 * Whether this handle was opened through the given extension host proxy.
	 */
	isFrom(proxy: ExtHostDataConnectionsShape): boolean {
		return this._proxy === proxy;
	}

	/**
	 * Checks whether the extension-side connection is read-only.
	 */
	async isReadOnly(): Promise<boolean> {
		return this._proxy.$connectionIsReadOnly(this.handle);
	}

	/**
	 * Fetches top-level children (databases, schemas, etc.) from the ext host.
	 */
	async getChildren(options?: { retainNodes?: boolean }): Promise<IDataConnectionNodeDTO[]> {
		return this._proxy.$connectionGetChildren(this.handle, options?.retainNodes);
	}

	/**
	 * Frees node handles a `retainNodes` walk collected.
	 */
	releaseNodes(nodeHandles: readonly number[]): void {
		if (nodeHandles.length > 0) {
			this._proxy.$releaseNodes(this.handle, [...nodeHandles]);
		}
	}

	/**
	 * Tells the extension to disconnect but keeps the handle alive.
	 */
	async disconnect(): Promise<void> {
		return this._proxy.$connectionDisconnect(this.handle);
	}

	/**
	 * Checks whether the extension-side connection is still active.
	 */
	async isConnected(): Promise<boolean> {
		return this._proxy.$connectionIsConnected(this.handle);
	}

	/**
	 * Expands a specific node in the tree by its handle.
	 */
	async nodeGetChildren(nodeHandle: number): Promise<IDataConnectionNodeDTO[]> {
		return this._proxy.$nodeGetChildren(this.handle, nodeHandle);
	}

	/**
	 * Triggers a data preview for the given node (e.g. table contents), resolving to the dataset id
	 * the extension opened it under, if it reported one.
	 */
	async nodePreview(nodeHandle: number): Promise<string | undefined> {
		return this._proxy.$nodePreview(this.handle, nodeHandle);
	}

	/**
	 * Gets the details of the given node, for the details editor.
	 */
	async nodeGetDetails(nodeHandle: number): Promise<IDataConnectionNodeDetailsDTO> {
		return this._proxy.$nodeGetDetails(this.handle, nodeHandle);
	}

	/**
	 * Reads an object's lineage from the extension-side connection, resolving to undefined when its
	 * driver does not support lineage.
	 */
	async getLineage(request: IDataConnectionLineageRequest): Promise<IDataConnectionLineageResult | undefined> {
		return this._proxy.$connectionGetLineage(this.handle, request);
	}

	/**
	 * Frees this connection handle and all associated node handles in the ext host.
	 */
	release(): void {
		this._proxy.$releaseConnection(this.handle);
	}
}
