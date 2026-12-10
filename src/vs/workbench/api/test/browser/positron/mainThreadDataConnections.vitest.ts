/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IExtHostContext } from '../../../../services/extensions/common/extHostCustomers.js';
import { IPositronDataConnectionsService } from '../../../../services/positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { IPositronConnectionsService, ISessionConnectionCodeChangeEvent } from '../../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { IDataConnectionsDriverManager } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionsDriverManager.js';
import { IDataConnectionDriver, IDataConnectionHandle, IDataConnectionProfile } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionDriver.js';
import { IDataConnectionInstance } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionInstance.js';
import { IDataConnectionDriverMetadataDTO, IDiscoveredDataConnectionDTO } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionDTOs.js';
import { ExtHostDataConnectionsShape } from '../../../common/positron/extHost.positron.protocol.js';
import { MainThreadDataConnections } from '../../../browser/positron/mainThreadDataConnections.js';

describe('MainThreadDataConnections', () => {
	const disposables = ensureNoLeakedDisposables();

	// Driver metadata as an extension would declare it, with a file parameter carrying two
	// file-picker filters (order matters: the first is the picker's default selection).
	const metadataDto: IDataConnectionDriverMetadataDTO = {
		id: 'duckdb',
		name: 'DuckDB',
		description: 'Connect to DuckDB databases',
		iconSvg: '<svg/>',
		supportedLanguageIds: ['python', 'r'],
		mechanisms: [{
			id: 'file',
			label: 'Database File',
			description: 'Connect to a database file',
			parameters: [
				{
					id: 'databasePath',
					label: 'Database File',
					type: 'file',
					required: true,
					filters: { 'DuckDB Files': ['duckdb', 'ddb'], 'Backups': ['bak'] },
				},
				{ id: 'readOnly', label: 'Read Only', type: 'boolean', defaultValue: false },
			],
		}],
	};

	// The ext host end of $discoverConnections, wired into the proxy below. The discovery test sets
	// what it answers with; the others never call it.
	const $discoverConnections = vi.fn<() => Promise<IDiscoveredDataConnectionDTO[]>>();

	// The ext host end of the change notification, so a test can see that one was sent.
	const $onDidChangeDataConnections = vi.fn<() => void>();

	// The ext host end of $validateParameters, so a test can see whether the round trip was made.
	const $validateParameters = vi.fn(async () => ({ normalizedValues: { databasePath: '/ws/db.duckdb' } }));

	// The ext host end of $getSupportedLanguageIds, so a test can see whether the round trip was made.
	const $getSupportedLanguageIds = vi.fn(async () => ['python']);

	// The ext host end of the session connection code notification.
	const $onDidChangeSessionConnectionCode = vi.fn<(sessionId: string, code: string | undefined) => void>();

	// The service's refresh request, so a test can see which connection the pane is asked to reload.
	const requestRefresh = vi.fn<(profileId: string) => void>();

	// The service's own connect, which openConnection goes through. A test sets what it does; by
	// default it opens the profile it was asked for.
	const connect = vi.fn<(profileId: string) => Promise<IDataConnectionInstance>>();

	/** A saved connection, as the service reports one. Only the fields the DTO is built from. */
	function profile(id: string, name: string): IDataConnectionProfile {
		return {
			id,
			connectionName: name,
			mechanismId: 'file',
			parameterValues: {},
			driverMetadata: { id: 'duckdb', name: 'DuckDB', iconSvg: '<svg/>', supportedLanguageIds: ['python'] },
		};
	}

	/** A live connection for a profile, wrapping a handle whose tree the test controls. */
	function instance(profileId: string, handle: Partial<IDataConnectionHandle>): IDataConnectionInstance {
		return stubInterface<IDataConnectionInstance>({
			profileId,
			connectionHandle: stubInterface<IDataConnectionHandle>({ handle: 1, releaseNodes: () => { }, ...handle }),
		});
	}

	let registeredDrivers: IDataConnectionDriver[];
	let mainThread: MainThreadDataConnections;
	let configurationService: TestConfigurationService;
	let profiles: IDataConnectionProfile[];
	let instances: IDataConnectionInstance[];
	let onDidChangeInstances: Emitter<IDataConnectionInstance[]>;
	let onDidChangeProfiles: Emitter<IDataConnectionProfile[]>;
	let onDidChangeSessionConnectionCode: Emitter<ISessionConnectionCodeChangeEvent>;
	let sessionConnectionCode: Map<string, string>;

	beforeEach(() => {
		registeredDrivers = [];
		profiles = [];
		instances = [];
		onDidChangeInstances = disposables.add(new Emitter<IDataConnectionInstance[]>());
		onDidChangeProfiles = disposables.add(new Emitter<IDataConnectionProfile[]>());
		onDidChangeSessionConnectionCode = disposables.add(new Emitter<ISessionConnectionCodeChangeEvent>());
		sessionConnectionCode = new Map();
		configurationService = new TestConfigurationService({ dataConnections: { enabled: true } });
		$onDidChangeDataConnections.mockClear();
		$onDidChangeSessionConnectionCode.mockClear();
		requestRefresh.mockClear();
		connect.mockReset();
		connect.mockImplementation(async (profileId: string) => instance(profileId, {}));
		const driverManager = stubInterface<IDataConnectionsDriverManager>({
			registerDriver: driver => { registeredDrivers.push(driver); },
			removeDriver: driverId => { registeredDrivers = registeredDrivers.filter(d => d.id !== driverId); },
			getDrivers: () => registeredDrivers,
			getDriver: driverId => registeredDrivers.find(d => d.id === driverId),
		});
		const dataConnectionsService = stubInterface<IPositronDataConnectionsService>({
			driverManager,
			getProfiles: () => profiles,
			getProfile: (id: string) => profiles.find(p => p.id === id),
			getInstances: () => instances,
			getInstanceForProfile: (profileId: string) => instances.find(i => i.profileId === profileId),
			connect,
			requestRefresh,
			onDidChangeInstances: onDidChangeInstances.event,
			onDidChangeProfiles: onDidChangeProfiles.event,
		});
		const extHostContext = stubInterface<IExtHostContext>({
			getProxy: (<T>() => stubInterface<ExtHostDataConnectionsShape>({
				$discoverConnections,
				$driverConnect: async () => 7,
				$onDidChangeDataConnections,
				$validateParameters,
				$getSupportedLanguageIds,
				$onDidChangeSessionConnectionCode,
			}) as T) as IExtHostContext['getProxy'],
		});
		const connectionsService = stubInterface<IPositronConnectionsService>({
			getSessionConnectionCode: (sessionId: string) => sessionConnectionCode.get(sessionId),
			onDidChangeSessionConnectionCode: onDidChangeSessionConnectionCode.event,
		});
		mainThread = disposables.add(
			new MainThreadDataConnections(
				extHostContext, dataConnectionsService, configurationService, new NullLogService(), connectionsService,
			),
		);
	});

	/**
	 * Returns the file parameter of the single registered driver, narrowed to the file variant so
	 * its filters are accessible.
	 */
	function registeredFileParameter() {
		const parameter = registeredDrivers[0].metadata.mechanisms[0].parameters.find(p => p.type === 'file');
		if (parameter?.type !== 'file') {
			throw new Error('expected the registered driver to have a file parameter');
		}
		return parameter;
	}

	it('converts the file parameter filters dictionary to an ordered FileFilter array', () => {
		mainThread.$registerDataConnectionDriver('duckdb', metadataDto);

		expect(registeredFileParameter().filters).toMatchInlineSnapshot(`
			[
			  {
			    "extensions": [
			      "duckdb",
			      "ddb",
			    ],
			    "name": "DuckDB Files",
			  },
			  {
			    "extensions": [
			      "bak",
			    ],
			    "name": "Backups",
			  },
			]
		`);
	});

	it('validates parameters through the ext host only for a driver that implements validation', async () => {
		mainThread.$registerDataConnectionDriver('duckdb', metadataDto);
		mainThread.$registerDataConnectionDriver('validating', { ...metadataDto, id: 'validating', validatesParameters: true });
		const [plain, validating] = registeredDrivers;

		const results = [
			await plain.validateParameters('file', { databasePath: 'db.duckdb' }),
			await validating.validateParameters('file', { databasePath: 'db.duckdb' }),
		];

		expect({ results, calls: $validateParameters.mock.calls }).toEqual({
			results: [{}, { normalizedValues: { databasePath: '/ws/db.duckdb' } }],
			calls: [['validating', 'file', { databasePath: 'db.duckdb' }]],
		});
	});

	it('asks the ext host for a connection\'s languages only for a driver that narrows them', async () => {
		mainThread.$registerDataConnectionDriver('duckdb', metadataDto);
		mainThread.$registerDataConnectionDriver('narrowing', { ...metadataDto, id: 'narrowing', narrowsLanguageIds: true });
		const [plain, narrowing] = registeredDrivers;

		const results = [
			await plain.getSupportedLanguageIds('file', { databasePath: 'db.duckdb' }),
			await narrowing.getSupportedLanguageIds('file', { databasePath: 'db.duckdb' }),
		];

		expect({ results, calls: $getSupportedLanguageIds.mock.calls }).toEqual({
			results: [['python', 'r'], ['python']],
			calls: [['narrowing', 'file', { databasePath: 'db.duckdb' }]],
		});
	});

	it('falls back to every supported language when the driver fails to narrow them', async () => {
		$getSupportedLanguageIds.mockRejectedValueOnce(new Error('driver threw'));
		mainThread.$registerDataConnectionDriver('narrowing', { ...metadataDto, id: 'narrowing', narrowsLanguageIds: true });
		const [narrowing] = registeredDrivers;

		expect(await narrowing.getSupportedLanguageIds('file', {})).toEqual(['python', 'r']);
	});

	it('stops waiting for a driver that does not answer, and offers every supported language', async () => {
		vi.useFakeTimers();
		try {
			$getSupportedLanguageIds.mockReturnValueOnce(new Promise<string[]>(() => { }));
			mainThread.$registerDataConnectionDriver('narrowing', { ...metadataDto, id: 'narrowing', narrowsLanguageIds: true });
			const [narrowing] = registeredDrivers;

			const languageIds = narrowing.getSupportedLanguageIds('file', {});
			await vi.advanceTimersByTimeAsync(1000);

			expect(await languageIds).toEqual(['python', 'r']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('uses the connection\'s last answer when the driver is slow, not every supported language', async () => {
		vi.useFakeTimers();
		try {
			mainThread.$registerDataConnectionDriver('narrowing', { ...metadataDto, id: 'narrowing', narrowsLanguageIds: true });
			const [narrowing] = registeredDrivers;
			const first = await narrowing.getSupportedLanguageIds('file', { databasePath: 'a' });

			$getSupportedLanguageIds.mockReturnValueOnce(new Promise<string[]>(() => { }));
			const languageIds = narrowing.getSupportedLanguageIds('file', { databasePath: 'a' });
			await vi.advanceTimersByTimeAsync(1000);

			expect({ first, slow: await languageIds }).toEqual({ first: ['python'], slow: ['python'] });
		} finally {
			vi.useRealTimers();
		}
	});

	it('round-trips driver mechanisms back to the wire shape in driver summaries', async () => {
		mainThread.$registerDataConnectionDriver('duckdb', metadataDto);

		const summaries = await mainThread.$getDataConnectionDrivers();

		// The summary must equal what the extension declared: the FileFilter array flattens back
		// to the label -> extensions dictionary and non-file parameters pass through untouched.
		expect(summaries[0].mechanisms).toEqual(metadataDto.mechanisms);
	});

	describe('runtime drivers', () => {
		/** The in-core R driver, registered with the service directly rather than through the ext host. */
		function registerRuntimeDriver() {
			const runtimeConnect = vi.fn(async () => stubInterface<IDataConnectionHandle>({ handle: -1 }));
			registeredDrivers.push(stubInterface<IDataConnectionDriver>({
				id: 'runtime-r',
				metadata: { ...metadataDto, id: 'runtime-r', name: 'R Session', mechanisms: [], supportedLanguageIds: [] },
				connect: runtimeConnect,
			}));
			return runtimeConnect;
		}

		it('hides runtime drivers from getDrivers', async () => {
			registerRuntimeDriver();
			mainThread.$registerDataConnectionDriver('duckdb', metadataDto);

			const summaries = await mainThread.$getDataConnectionDrivers();

			expect(summaries.map(summary => summary.id)).toEqual(['duckdb']);
		});

		// The runtime handle is shared by the pane and the schema summary; an extension that held it
		// could release or disconnect the user's R connection.
		it('rejects connecting to a runtime driver', async () => {
			const runtimeConnect = registerRuntimeDriver();

			await expect(mainThread.$connectToDataConnectionDriver('runtime-r', 'live', { connectionId: 'x' }))
				.rejects.toThrow('Data connection driver \'runtime-r\' not found');
			expect(runtimeConnect).not.toHaveBeenCalled();
		});

		// Replacing or dropping the in-core driver would leave the user's R connection to an
		// extension, or close its comm if a connect was in flight.
		it('refuses to register or remove a driver under a runtime id', () => {
			registerRuntimeDriver();
			const inCoreDriver = registeredDrivers[0];

			mainThread.$registerDataConnectionDriver('runtime-r', { ...metadataDto, id: 'runtime-r' });
			mainThread.$removeDataConnectionDriver('runtime-r');

			expect(registeredDrivers).toEqual([inCoreDriver]);
		});
	});

	it('maps a discovered connection onto the service shape, renaming parameters to parameterValues', async () => {
		mainThread.$registerDataConnectionDriver('duckdb', metadataDto);
		$discoverConnections.mockResolvedValue([{
			id: 'pagila',
			name: 'Pagila',
			description: 'localhost:5432/pagila',
			mechanismId: 'file',
			parameters: { databasePath: '/data/pagila.duckdb', readOnly: true },
		}]);

		const discovered = await registeredDrivers[0].discoverConnections();

		// The one field that changes name across the boundary is `parameters` -> `parameterValues`.
		// A rename that silently stops landing leaves the connection with nothing to connect with,
		// which reaches the user as a failure on empty credentials rather than as a mapping bug --
		// so the whole mapped shape is pinned here, description included.
		expect(discovered).toMatchInlineSnapshot(`
			[
			  {
			    "description": "localhost:5432/pagila",
			    "id": "pagila",
			    "mechanismId": "file",
			    "name": "Pagila",
			    "parameterValues": {
			      "databasePath": "/data/pagila.duckdb",
			      "readOnly": true,
			    },
			  },
			]
		`);
	});

	// A driver that reports no summary must not invent one: the pane falls back to the driver name,
	// and an empty string would render as a bare separator with nothing after it.
	it('leaves a discovered connection description undefined when the driver reports none', async () => {
		mainThread.$registerDataConnectionDriver('duckdb', metadataDto);
		$discoverConnections.mockResolvedValue([{
			id: 'pagila',
			name: 'Pagila',
			mechanismId: 'file',
			parameters: {},
		}]);

		const discovered = await registeredDrivers[0].discoverConnections();

		expect(discovered[0].description).toBeUndefined();
	});

	it('leaves filters undefined across the boundary when the file parameter declares none', async () => {
		const withoutFilters: IDataConnectionDriverMetadataDTO = {
			...metadataDto,
			mechanisms: [{
				...metadataDto.mechanisms[0],
				parameters: [{ id: 'databasePath', label: 'Database File', type: 'file', required: true }],
			}],
		};
		mainThread.$registerDataConnectionDriver('duckdb', withoutFilters);

		expect(registeredFileParameter().filters).toBeUndefined();

		const summaries = await mainThread.$getDataConnectionDrivers();
		expect(summaries[0].mechanisms[0].parameters[0].filters).toBeUndefined();
	});

	describe('reading the user\'s own connections', () => {

		it('reports every saved connection, and which of them are live', async () => {
			profiles = [profile('p1', 'Sales'), profile('p2', 'Archive')];
			instances = [instance('p1', {})];

			await expect(mainThread.$getDataConnections()).resolves.toMatchInlineSnapshot(`
				[
				  {
				    "connected": true,
				    "driverId": "duckdb",
				    "driverName": "DuckDB",
				    "name": "Sales",
				    "profileId": "p1",
				  },
				  {
				    "connected": false,
				    "driverId": "duckdb",
				    "driverName": "DuckDB",
				    "name": "Archive",
				    "profileId": "p2",
				  },
				]
			`);
		});

		it('carries no connection parameters', async () => {
			// The payload says what the user is connected to, not how. A host name or an account
			// identifier here is one every consumer would then have to be careful with.
			profiles = [{ ...profile('p1', 'Sales'), parameterValues: { host: 'secret.internal', token: 'hunter2' } }];

			const [summary] = await mainThread.$getDataConnections();

			expect(JSON.stringify(summary)).not.toContain('secret.internal');
			expect(JSON.stringify(summary)).not.toContain('hunter2');
		});

		it('rejects rather than reporting no connections when the feature is disabled', async () => {
			// An empty list would read the same as a user with no connections, and the caller
			// could not tell which one to explain.
			profiles = [profile('p1', 'Sales')];
			configurationService.setUserConfiguration('dataConnections', { enabled: false });

			await expect(mainThread.$getDataConnections()).rejects.toThrow('"dataConnections.enabled" setting is disabled');
		});

		it('opens a connection the user configured', async () => {
			profiles = [profile('p1', 'Sales')];

			await expect(mainThread.$openDataConnection('p1')).resolves.toBe(true);
			expect(connect).toHaveBeenCalledWith('p1');
		});

		it('says no rather than opening anything for a profile that no longer exists', async () => {
			// A caller can hold an id the user has since removed -- a file that remembers the
			// database it was written against, say -- and that is ordinary, not an error.
			await expect(mainThread.$openDataConnection('gone')).resolves.toBe(false);
			expect(connect).not.toHaveBeenCalled();
		});

		it('rejects and opens nothing when the feature is disabled', async () => {
			profiles = [profile('p1', 'Sales')];
			configurationService.setUserConfiguration('dataConnections', { enabled: false });

			await expect(mainThread.$openDataConnection('p1')).rejects.toThrow('"dataConnections.enabled" setting is disabled');
			expect(connect).not.toHaveBeenCalled();
		});

		it('surfaces the driver\'s failure rather than reporting a connection that is not open', async () => {
			// Credentials expire and hosts go away. The caller needs the reason to say anything
			// useful about it, and must not be told the connection is open when it is not.
			profiles = [profile('p1', 'Sales')];
			connect.mockRejectedValue(new Error('password authentication failed'));

			await expect(mainThread.$openDataConnection('p1')).rejects.toThrow('password authentication failed');
		});

		it('summarizes a live connection\'s schema', async () => {
			instances = [instance('p1', {
				getChildren: async () => [
					{ name: 'orders', kind: 'table', nodeHandle: 2, hasGetChildren: true, hasPreview: true, hasDetails: false },
				],
				nodeGetChildren: async () => [
					{ name: 'id', kind: 'field', dataType: 'int', nodeHandle: 3, hasGetChildren: false, hasPreview: false, hasDetails: false },
				],
			})];

			const schema = await mainThread.$getDataConnectionSchema('p1', {});

			expect(schema?.nodes).toMatchInlineSnapshot(`
				[
				  {
				    "children": [
				      {
				        "dataType": "int",
				        "kind": "field",
				        "name": "id",
				      },
				    ],
				    "kind": "table",
				    "name": "orders",
				  },
				]
			`);
		});

		it('says the schema was truncated when a bound left something out', async () => {
			// The caller needs this to know it cannot tell a name the schema is missing from a
			// name the user got wrong.
			instances = [instance('p1', {
				getChildren: async () => [
					{ name: 'a', kind: 'table', nodeHandle: 2, hasGetChildren: false, hasPreview: true, hasDetails: false },
					{ name: 'b', kind: 'table', nodeHandle: 3, hasGetChildren: false, hasPreview: true, hasDetails: false },
				],
			})];

			const schema = await mainThread.$getDataConnectionSchema('p1', { maxNodesPerLevel: 1 });

			expect(schema?.truncated).toBe(true);
		});

		it('stops a schema walk the extension cancels, before its next query', async () => {
			// A caller that stopped waiting would otherwise leave the walk querying the database.
			const cancellation = new CancellationTokenSource();
			const nodeGetChildren = vi.fn(async () => []);
			instances = [instance('p1', {
				getChildren: async () => {
					cancellation.cancel();
					return [{ name: 'orders', kind: 'table', nodeHandle: 2, hasGetChildren: true, hasPreview: true, hasDetails: false }];
				},
				nodeGetChildren,
			})];

			await expect(mainThread.$getDataConnectionSchema('p1', {}, cancellation.token)).rejects.toThrow('Canceled');
			expect(nodeGetChildren).not.toHaveBeenCalled();
			cancellation.dispose();
		});

		it('has no schema for a connection that is not live', async () => {
			profiles = [profile('p1', 'Sales')];

			await expect(mainThread.$getDataConnectionSchema('p1', {})).resolves.toBeUndefined();
		});

		it('rejects a schema read when the feature is disabled, even for a live connection', async () => {
			instances = [instance('p1', { getChildren: async () => [] })];
			configurationService.setUserConfiguration('dataConnections', { enabled: false });

			await expect(mainThread.$getDataConnectionSchema('p1', {})).rejects.toThrow('"dataConnections.enabled" setting is disabled');
		});

		it('does not register a borrowed handle, so it cannot be released', async () => {
			// The connection belongs to the user. Releasing or disconnecting it is not something
			// an extension that merely read its schema should be able to do.
			const release = vi.fn();
			instances = [instance('p1', { getChildren: async () => [], release })];

			await mainThread.$getDataConnectionSchema('p1', {});
			mainThread.$releaseConnectionViaService(1);

			expect(release).not.toHaveBeenCalled();
		});

		it('tells the extension host when a connection opens or closes', () => {
			onDidChangeInstances.fire([]);

			expect($onDidChangeDataConnections).toHaveBeenCalledTimes(1);
		});

		it('tells the extension host when a profile is added or removed', () => {
			// Both events matter: instances are which connections are live, profiles are which
			// connections exist at all, and either changes what getConnections would answer.
			onDidChangeProfiles.fire([]);

			expect($onDidChangeDataConnections).toHaveBeenCalledTimes(1);
		});
	});

	describe('an extension\'s own connections when their driver is removed', () => {
		/** A connection handle whose teardown the test can count. */
		function countedHandle(handle: number) {
			return stubInterface<IDataConnectionHandle>({
				handle,
				disconnect: vi.fn(async () => { }),
				release: vi.fn(),
				isConnected: async () => true,
			});
		}

		// The extension host leaves a removed driver's connections open for the main thread to
		// close, so the ones an extension opened through the API are closed here.
		it('disconnects and releases that driver\'s connections, and only that driver\'s', async () => {
			const removed = countedHandle(1);
			const kept = countedHandle(2);
			registeredDrivers.push(
				stubInterface<IDataConnectionDriver>({ id: 'duckdb', connect: async () => removed }),
				stubInterface<IDataConnectionDriver>({ id: 'sqlite', connect: async () => kept }),
			);
			await mainThread.$connectToDataConnectionDriver('duckdb', 'file', {});
			await mainThread.$connectToDataConnectionDriver('sqlite', 'file', {});

			mainThread.$removeDataConnectionDriver('duckdb');

			await vi.waitFor(() => {
				expect(removed.release).toHaveBeenCalled();
			});
			const isConnected = (connectionHandle: number) => mainThread.$connectionIsConnectedViaService(connectionHandle)
				.then(String, (err: Error) => err.message);
			expect({
				removedDisconnects: vi.mocked(removed.disconnect).mock.calls.length,
				removedReleases: vi.mocked(removed.release).mock.calls.length,
				removedIsConnected: await isConnected(1),
				keptDisconnects: vi.mocked(kept.disconnect).mock.calls.length,
				keptReleases: vi.mocked(kept.release).mock.calls.length,
				keptIsConnected: await isConnected(2),
			}).toEqual({
				removedDisconnects: 1,
				removedReleases: 1,
				removedIsConnected: 'false',
				keptDisconnects: 0,
				keptReleases: 0,
				keptIsConnected: 'true',
			});
		});

		it('closes a connection that finishes opening after its driver was removed', async () => {
			let finishConnecting!: (handle: IDataConnectionHandle) => void;
			registeredDrivers.push(stubInterface<IDataConnectionDriver>({
				id: 'duckdb',
				connect: () => new Promise<IDataConnectionHandle>(resolve => { finishConnecting = resolve; }),
			}));
			const handle = countedHandle(1);

			const connecting = mainThread.$connectToDataConnectionDriver('duckdb', 'file', {});
			mainThread.$removeDataConnectionDriver('duckdb');
			finishConnecting(handle);

			await expect(connecting).rejects.toThrow('was removed while connecting');
			expect({
				disconnects: vi.mocked(handle.disconnect).mock.calls.length,
				releases: vi.mocked(handle.release).mock.calls.length,
			}).toEqual({ disconnects: 1, releases: 1 });
		});

		// The ODBC driver unregisters and re-registers back to back. The connection itself is live,
		// so one that lands after the driver is back keeps going, under the driver's id.
		it('keeps a connection that finishes opening after its driver was re-registered', async () => {
			let finishConnecting!: (handle: IDataConnectionHandle) => void;
			const driver = stubInterface<IDataConnectionDriver>({
				id: 'duckdb',
				connect: () => new Promise<IDataConnectionHandle>(resolve => { finishConnecting = resolve; }),
			});
			registeredDrivers.push(driver);
			const handle = countedHandle(1);

			const connecting = mainThread.$connectToDataConnectionDriver('duckdb', 'file', {});
			mainThread.$removeDataConnectionDriver('duckdb');
			registeredDrivers.push(driver);
			finishConnecting(handle);

			expect(await connecting).toBe(1);
			expect({
				connected: await mainThread.$connectionIsConnectedViaService(1),
				disconnects: vi.mocked(handle.disconnect).mock.calls.length,
			}).toEqual({ connected: true, disconnects: 0 });
		});
	});

	describe('a session\'s connection code', () => {
		const code = '-- @connect: duckdb:///data/shop.duckdb';

		it('reports what the connections service recorded for the session', async () => {
			sessionConnectionCode.set('s1', code);

			expect(await mainThread.$getSessionConnectionCode('s1')).toBe(code);
		});

		it('rejects while Data Connections is off', async () => {
			sessionConnectionCode.set('s1', code);
			configurationService.setUserConfiguration('dataConnections', { enabled: false });

			await expect(mainThread.$getSessionConnectionCode('s1')).rejects.toThrow();
		});

		it('passes changes on to the extension host', () => {
			onDidChangeSessionConnectionCode.fire({ sessionId: 's1', code });
			onDidChangeSessionConnectionCode.fire({ sessionId: 's1', code: undefined });

			expect($onDidChangeSessionConnectionCode.mock.calls).toEqual([['s1', code], ['s1', undefined]]);
		});
	});

	describe('a connection whose contents changed', () => {
		it('asks the pane to refresh the user\'s connection behind the handle', async () => {
			// Opened the way the service opens the user's connection: through the driver the
			// extension registered, with the instance wrapping the adapter its connect returned.
			mainThread.$registerDataConnectionDriver('duckdb', metadataDto);
			const handle = await registeredDrivers[0].connect('file', {});
			instances.push(stubInterface<IDataConnectionInstance>({ profileId: 'discovered:duckdb:a', connectionHandle: handle }));

			mainThread.$onDidChangeConnectionChildren(handle.handle);

			expect(requestRefresh.mock.calls).toEqual([['discovered:duckdb:a']]);
		});

		it('ignores a handle that is not one of the user\'s live connections', async () => {
			// An in-core runtime driver's connection, under the number the extension host hands out.
			instances.push(instance('runtime-profile', { handle: 7 }));

			mainThread.$onDidChangeConnectionChildren(7);
			mainThread.$onDidChangeConnectionChildren(99);

			expect(requestRefresh).not.toHaveBeenCalled();
		});

		it('ignores a handle with the same number from another extension host', async () => {
			// Handle numbers count up per extension host, so a second host hands out 7 as well. Its
			// connection is wrapped in an adapter over that host's own proxy, which is what `isFrom`
			// tells apart from this main thread's: only a different proxy gets this past `instanceof`.
			let otherDriver: IDataConnectionDriver | undefined;
			const otherMainThread = disposables.add(new MainThreadDataConnections(
				stubInterface<IExtHostContext>({
					getProxy: (<T>() => stubInterface<ExtHostDataConnectionsShape>({ $driverConnect: async () => 7 }) as T) as IExtHostContext['getProxy'],
				}),
				stubInterface<IPositronDataConnectionsService>({
					driverManager: stubInterface<IDataConnectionsDriverManager>({ registerDriver: driver => { otherDriver = driver; } }),
					onDidChangeInstances: Event.None,
					onDidChangeProfiles: Event.None,
				}),
				configurationService,
				new NullLogService(),
				stubInterface<IPositronConnectionsService>({ onDidChangeSessionConnectionCode: Event.None }),
			));
			otherMainThread.$registerDataConnectionDriver('duckdb', metadataDto);
			const otherHandle = await otherDriver!.connect('file', {});
			instances.push(stubInterface<IDataConnectionInstance>({ profileId: 'discovered:duckdb:other', connectionHandle: otherHandle }));

			mainThread.$onDidChangeConnectionChildren(7);

			expect(requestRefresh).not.toHaveBeenCalled();
		});
	});
});
