/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// A live Databricks connection implementing the DataConnection interface. Structurally follows the
// Snowflake driver's connection: a Databricks connection can query every catalog its credentials are
// granted on, so it is always browsed cross-catalog -- the top-level nodes are the workspace's
// catalogs, and there is no single-catalog fallback to detect.

import * as positron from 'positron';
import * as vscode from 'vscode';
import { DatabricksClient, DatabricksConnectionOptions } from './databricksClient.js';
import { fetchWarehouseStatus, warehouseIdFromHttpPath, WarehouseStartupWatcher, WarehouseStatus } from './databricksWarehouseStartup.js';
import { createCatalogsGroupNode, IDatabricksPreviewHost } from './databricksNodes.js';
import { IDatabricksDataExplorerHost, DATABRICKS_DATA_EXPLORER_PROVIDER_ID } from './databricksDataExplorerRpcHandler.js';

/** Monotonically increasing id so each connection's previewed datasets get a unique key. */
let nextConnectionId = 1;

/**
 * Builds a collision-proof dataset id from a connection id, a kind tag, and the object-name
 * components. Each component is URL-encoded and joined with ':' -- the one delimiter encoding escapes
 * -- so identifiers containing '.', ':', or other delimiter characters (legal in backtick-quoted
 * Databricks object names) can never map two distinct objects onto the same id.
 */
function datasetKey(connectionId: string, kind: string, ...parts: string[]): string {
	return ['databricks', connectionId, kind, ...parts].map(encodeURIComponent).join(':');
}

/**
 * Shows a notification while an operation waits for a SQL warehouse to start, so a cold start reads
 * as the warehouse starting rather than as Positron being stuck.
 * @param status The warehouse being started.
 * @param until Settles when the waiting operation does.
 */
async function showWarehouseStarting(status: WarehouseStatus, until: Promise<void>): Promise<void> {
	await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: vscode.l10n.t('Starting Databricks SQL warehouse "{0}"', status.name),
	}, async progress => {
		progress.report({
			message: vscode.l10n.t('The warehouse was stopped. Databricks is starting it, which can take a few minutes.'),
		});
		await until;
	});
}

/**
 * Builds the watcher that tells the user when a statement is waiting for the connection's warehouse
 * to start. Undefined when there is no warehouse to check (an all-purpose cluster's HTTP path) or no
 * bearer token to check it with: M2M, and U2M on Azure Government, whose tokens the SDK obtains itself.
 * @param config The connection options.
 * @param logger Logs a failed check.
 */
function createWarehouseStartupWatcher(config: DatabricksConnectionOptions, logger?: positron.DataConnectionLogger): WarehouseStartupWatcher | undefined {
	const warehouseId = warehouseIdFromHttpPath(config.httpPath);
	const tokenProvider = config.tokenProvider ?? (config.token ? async () => config.token! : undefined);
	if (!warehouseId || !tokenProvider) {
		return undefined;
	}
	return new WarehouseStartupWatcher(async () => {
		try {
			return await fetchWarehouseStatus(config.host, warehouseId, await tokenProvider());
		} catch (err) {
			logger?.info(`Could not read the state of warehouse ${warehouseId}: ${err}`);
			return undefined;
		}
	}, showWarehouseStarting);
}

/** The connection configuration passed from the driver: the normalized connection options. */
export type DatabricksConnectionConfig = DatabricksConnectionOptions;

/**
 * A live Databricks connection. Connects via a reconnecting @databricks/sql client and provides
 * schema browsing via getChildren(), always rooted at the workspace's catalogs.
 */
export class DatabricksConnection implements positron.DataConnection, IDatabricksPreviewHost {
	// The reconnecting SDK client, or null after disconnect.
	private _client: DatabricksClient | null;

	// Unique id for this connection, used to key its previewed datasets.
	private readonly _connectionId = `databricks-${nextConnectionId++}`;

	// Dataset ids opened via the preview methods, so they can be released on disconnect.
	private readonly _openedDatasets = new Set<string>();

	/**
	 * Constructor. Call connect() after constructing to establish the connection.
	 * @param _config The connection configuration.
	 * @param _dataExplorerHandler Hosts table views previewed in the Data Explorer.
	 * @param _logger Optional diagnostic log sink for connection lifecycle and query events.
	 */
	constructor(
		private readonly _config: DatabricksConnectionConfig,
		private readonly _dataExplorerHandler: IDatabricksDataExplorerHost,
		private readonly _logger?: positron.DataConnectionLogger
	) {
		const watcher = createWarehouseStartupWatcher(this._config, this._logger);
		this._client = new DatabricksClient(this._config, undefined, undefined, watcher && (work => watcher.watch(work)));
	}

	/** Establishes the connection. Must be called before any other method. */
	async connect(): Promise<void> {
		if (!this._client) {
			throw new Error('Databricks connection has been disconnected');
		}
		this._logger?.info(`Connecting to ${this._config.host}${this._config.httpPath} (${this._config.authType})`);
		try {
			await this._client.connect();
		} catch (err: any) {
			this._client = null;
			const error = new Error(`Failed to connect to Databricks workspace ${this._config.host}: ${err.message}`);
			this._logger?.error(error.message);
			throw error;
		}
		this._logger?.info(`Connected to ${this._config.host}`);
	}

	/**
	 * Gets a value which indicates whether the connection is read only. Databricks connections are
	 * exposed as read/write; read-only is not offered as a connection parameter.
	 */
	async isReadOnly(): Promise<boolean> {
		return false;
	}

	/** Returns top-level children: a single "Catalogs" group listing the workspace's catalogs. */
	async getChildren(): Promise<positron.DataConnectionNode[]> {
		this._ensureConnected();
		return [createCatalogsGroupNode(this._client!, this)];
	}

	/**
	 * Opens the given table or view in the Data Explorer. Registers a table view with the RPC handler
	 * under a stable per-connection dataset id, then asks Positron to open (or focus) the explorer
	 * backed by this extension's provider. Returns the dataset id it was opened under, which Positron
	 * uses to tell that this connection has a Data Explorer open on it.
	 */
	async previewObject(client: DatabricksClient, catalog: string, schemaName: string, tableName: string, kind: 'table' | 'view'): Promise<string> {
		this._ensureConnected();
		const datasetId = datasetKey(this._connectionId, kind, catalog, schemaName, tableName);
		await this._dataExplorerHandler.openTableView(datasetId, this._queryClient(client), catalog, schemaName, tableName, kind);
		this._openedDatasets.add(datasetId);
		await positron.dataExplorer.open({
			providerId: DATABRICKS_DATA_EXPLORER_PROVIDER_ID,
			datasetId,
			displayName: tableName,
		});
		return datasetId;
	}

	/**
	 * Opens a single column of the given table or view in the Data Explorer as a one-column grid.
	 * Uses a dataset id distinct from the table's so both can be open at once. Returns the dataset id
	 * it was opened under.
	 */
	async previewColumn(client: DatabricksClient, catalog: string, schemaName: string, tableName: string, kind: 'table' | 'view', columnName: string): Promise<string> {
		this._ensureConnected();
		const datasetId = datasetKey(this._connectionId, 'column', catalog, schemaName, tableName, columnName);
		await this._dataExplorerHandler.openColumnView(datasetId, this._queryClient(client), catalog, schemaName, tableName, kind, columnName);
		this._openedDatasets.add(datasetId);
		await positron.dataExplorer.open({
			providerId: DATABRICKS_DATA_EXPLORER_PROVIDER_ID,
			datasetId,
			displayName: `${tableName}.${columnName}`,
		});
		return datasetId;
	}

	/**
	 * Opens the result of a query in the Data Explorer. Used for metric views, which are read through
	 * an aggregate query rather than row by row. `key` names what the query reads, so opening the same
	 * thing twice focuses the explorer already open on it. Returns the dataset id it was opened under.
	 */
	async previewQuery(client: DatabricksClient, key: string[], query: string, displayName: string): Promise<string> {
		this._ensureConnected();
		const datasetId = datasetKey(this._connectionId, 'query', ...key);
		await this._dataExplorerHandler.openQueryView(datasetId, this._queryClient(client), query, displayName);
		this._openedDatasets.add(datasetId);
		await positron.dataExplorer.open({
			providerId: DATABRICKS_DATA_EXPLORER_PROVIDER_ID,
			datasetId,
			displayName,
		});
		return datasetId;
	}

	/** A query client over the given SDK client, for the Data Explorer table views. */
	private _queryClient(client: DatabricksClient) {
		return { runQuery: async (sql: string) => (await client.query(sql)).rows };
	}

	/** Closes the connection and releases any previewed table views. Idempotent. */
	async disconnect(): Promise<void> {
		for (const datasetId of this._openedDatasets) {
			this._dataExplorerHandler.closeTableView(datasetId);
		}
		this._openedDatasets.clear();
		if (this._client) {
			await this._client.end();
			this._client = null;
		}
	}

	/** Checks whether the connection is still open and operational. */
	async isConnected(): Promise<boolean> {
		if (!this._client) {
			return false;
		}
		try {
			await this._client.query('SELECT 1');
			return true;
		} catch {
			return false;
		}
	}

	// Throws if the connection has been disconnected.
	private _ensureConnected(): void {
		if (!this._client) {
			throw new Error('Databricks connection is closed');
		}
	}
}
