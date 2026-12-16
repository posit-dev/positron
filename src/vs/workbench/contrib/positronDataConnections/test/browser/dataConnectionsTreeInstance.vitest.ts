/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { DataConnectionNode, DataConnectionsTreeInstance, formatGroupCount, reloadKey } from '../../browser/classes/dataConnectionsTreeInstance.js';
import { IDataConnectionNodeDetailsDTO, IDataConnectionNodeDTO } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionDTOs.js';
import { DataConnectionNodeDetailsEditorInput } from '../../browser/editor/dataConnectionNodeDetailsEditorInput.js';
import { IDataConnectionInstance } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionInstance.js';
import { DataConnectionNodeKind, IDataConnectionDriver, IDataConnectionHandle, IDataConnectionProfile } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionDriver.js';
import { IDataConnectionRevealOptions, IDataConnectionNodeRevealRequest, IDataConnectionRevealRequest, IPositronDataConnectionsService } from '../../../../services/positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { discoveredProfileId, PositronDataConnectionsService } from '../../../../services/positronDataConnections/browser/positronDataConnectionsService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IExtensionService, NullExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';

// The tree's hover manager hides the hover when the tree is disposed; nothing here shows one.
const hoverService = stubInterface<IHoverService>({ hideHover: vi.fn() });

function createProfile(overrides: Partial<IDataConnectionProfile> = {}): IDataConnectionProfile {
	return {
		id: 'conn-1',
		driverMetadata: {
			id: 'test-driver',
			name: 'Test Driver',
			iconSvg: '',
			supportedLanguageIds: ['python', 'r'],
		},
		connectionName: 'My Connection',
		mechanismId: 'test-mechanism',
		parameterValues: { host: 'localhost' },
		...overrides,
	};
}

function createHandle(handle: number): IDataConnectionHandle {
	return stubInterface<IDataConnectionHandle>({ handle });
}

/**
 * An entry node for the given profile.
 */
function entryNode(profile: IDataConnectionProfile): DataConnectionNode {
	return { kind: 'entry', entry: { profile } };
}

/**
 * A DTO node. nodeHandle defaults to a throwaway value because the whole point of reloadKey is
 * that it doesn't participate -- tests that care pass it explicitly.
 */
function dtoNode(
	dto: Partial<IDataConnectionNodeDTO> & Pick<IDataConnectionNodeDTO, 'kind' | 'name'>,
	handle = 1
): DataConnectionNode {
	return {
		kind: 'dto',
		dto: { nodeHandle: 99, hasGetChildren: true, hasPreview: false, hasDetails: false, ...dto },
		handle: createHandle(handle),
	};
}

describe('dataConnectionsTreeInstance reloadKey', () => {
	it('keys an entry on its profile id, so a renamed connection keeps its identity', () => {
		const before = reloadKey(entryNode(createProfile({ connectionName: 'Sales DB' })));
		const after = reloadKey(entryNode(createProfile({ connectionName: 'Sales Warehouse' })));

		expect({ before, after, stable: before === after }).toMatchInlineSnapshot(`
			{
			  "after": "entry:conn-1",
			  "before": "entry:conn-1",
			  "stable": true,
			}
		`);
	});

	it('gives different profiles different keys', () => {
		expect(reloadKey(entryNode(createProfile({ id: 'conn-1' }))))
			.not.toBe(reloadKey(entryNode(createProfile({ id: 'conn-2' }))));
	});

	// The property the whole reload/re-expand path depends on: node handles are minted from a
	// counter on every fetch, so the same logical node comes back with a different handle (and
	// therefore a different node id) and must still match its pre-reload counterpart.
	it('keys a DTO on kind and name, ignoring the per-fetch node handle', () => {
		const before = reloadKey(dtoNode({ kind: 'schema', name: 'public', nodeHandle: 7 }));
		const after = reloadKey(dtoNode({ kind: 'schema', name: 'public', nodeHandle: 412 }));

		expect({ before, after, stable: before === after }).toMatchInlineSnapshot(`
			{
			  "after": "["schema","public"]",
			  "before": "["schema","public"]",
			  "stable": true,
			}
		`);
	});

	it('ignores the originating connection handle, since matching is per sibling level', () => {
		expect(reloadKey(dtoNode({ kind: 'table', name: 'users' }, 1)))
			.toBe(reloadKey(dtoNode({ kind: 'table', name: 'users' }, 2)));
	});

	it('distinguishes a name from a kind, and both from the other DTO fields', () => {
		const keys = [
			reloadKey(dtoNode({ kind: 'table', name: 'users' })),
			reloadKey(dtoNode({ kind: 'view', name: 'users' })),
			reloadKey(dtoNode({ kind: 'table', name: 'orders' })),
			// dataType / isPrimaryKey / hasPreview are not part of the identity: a column whose
			// type changed between fetches is still the same column.
			reloadKey(dtoNode({ kind: 'table', name: 'users', dataType: 'int', isPrimaryKey: true, hasPreview: true, hasDetails: false })),
		];

		expect(keys).toMatchInlineSnapshot(`
			[
			  "["table","users"]",
			  "["view","users"]",
			  "["table","orders"]",
			  "["table","users"]",
			]
		`);
	});

	// The reason the pair is JSON-encoded rather than concatenated. Under a naive \`\${kind}:\${name}\`
	// both of these pairs would render as 'a:b:c' and the tree would restore the wrong sibling.
	it('does not collide when a name contains the separator', () => {
		expect(reloadKey(dtoNode({ kind: 'a', name: 'b:c' })))
			.not.toBe(reloadKey(dtoNode({ kind: 'a:b', name: 'c' })));
	});

	it('does not collide when a name contains quotes or brackets', () => {
		const keys = [
			reloadKey(dtoNode({ kind: 'table', name: '","' })),
			reloadKey(dtoNode({ kind: 'table', name: '' })),
			reloadKey(dtoNode({ kind: 'table', name: '"]' })),
		];

		expect(new Set(keys).size).toBe(keys.length);
	});

	it('never collides with an entry key', () => {
		// An entry key is 'entry:<id>'; a DTO key is a JSON array, so the two spaces can't meet
		// even for a DTO deliberately named to look like an entry.
		expect(reloadKey(dtoNode({ kind: 'entry', name: 'conn-1' })))
			.not.toBe(reloadKey(entryNode(createProfile({ id: 'conn-1' }))));
	});
});

describe('dataConnectionsTreeInstance formatGroupCount', () => {
	it('shows the count in parentheses, including none', () => {
		expect([formatGroupCount(14), formatGroupCount(0)]).toEqual(['(14)', '(0)']);
	});

	it('formats the count for the locale', () => {
		expect(formatGroupCount(12345)).toBe(`(${(12345).toLocaleString()})`);
	});
});

describe('DataConnectionsTreeInstance', () => {
	const ctx = createLightTestContainer().build();

	// The tree's id for the single profile these tests use.
	const ENTRY_ID = 'entry:conn-1';

	// The tree's id for the one node under that profile: `dto:<connection handle>:<node handle>`.
	const DTO_ID = 'dto:1:7';

	const profile = createProfile({
		connectionName: 'Test Connection',
		driverMetadata: {
			id: 'test-driver',
			name: 'Test Driver',
			iconSvg: '',
			supportedLanguageIds: [],
		},
		parameterValues: {},
	});

	// Fires when the service's set of live connections changes, which is what drives the tree to
	// rebuild its roots.
	const onDidChangeInstances = new Emitter<IDataConnectionInstance[]>();

	/**
	 * Builds a tree over one profile, connected unless `connected` says otherwise. `setConnected`
	 * flips the profile's live state and notifies the tree, standing in for the service connecting or
	 * disconnecting it.
	 */
	function createTree(
		connected = true,
		discoveredProfiles: IDataConnectionProfile[] = [],
		nodes: IDataConnectionNodeDTO[] = [{
			nodeHandle: 7,
			name: 'flights',
			kind: 'table',
			hasGetChildren: false,
			hasPreview: true,
			hasDetails: false,
		}],
		// A reveal recorded before the tree exists, as one that had to open the pane would be.
		initialPendingReveal?: IDataConnectionNodeRevealRequest,
		// Seeded with the indent keys the tree reads, since the real configuration service always
		// has them: both are registered with numeric defaults.
		configurationService = new TestConfigurationService({
			'workbench.tree.indent': 16,
			'dataConnections.tree.indent': 0,
		}),
		// Set to make the service's connect() reject, standing in for a driver that fails to open.
		connectError?: Error
	) {
		// One leaf under the connection by default, so a test has a real non-entry node to act on.
		// Its node id is DTO_ID below.
		const getChildren = vi.fn(async () => nodes);
		const instance = stubInterface<IDataConnectionInstance>({
			id: 'instance-1',
			profileId: profile.id,
			connectionHandle: stubInterface<IDataConnectionHandle>({
				handle: 1,
				getChildren,
				nodeGetChildren: (nodeHandle: number) => nodeGetChildren(nodeHandle),
			}),
		});

		// Held as locals as well as on the stub, so a test can read their call lists (the stub is typed
		// as the interface, where they are plain functions rather than mocks).
		const disconnect = vi.fn(async () => { });
		const disconnectWhenUnused = vi.fn();
		const notificationError = vi.fn<INotificationService['error']>();
		const notificationService = stubInterface<INotificationService>({ error: notificationError });

		// Children of the one node the default tree has, for the deeper walks reveal tests need.
		const nodeGetChildren = vi.fn(async (_handle: number) => [] as IDataConnectionNodeDTO[]);

		let liveInstance = connected ? instance : undefined;
		const onDidRequestReveal = new Emitter<IDataConnectionNodeRevealRequest>();
		let pendingReveal: IDataConnectionNodeRevealRequest | undefined = initialPendingReveal;
		const service = stubInterface<IPositronDataConnectionsService>({
			onDidChangeProfiles: Event.None,
			onDidChangeInstances: onDidChangeInstances.event,
			onDidChangeDiscoveredProfiles: Event.None,
			// No connection-reveal request is outstanding in these tests; the tree takes one on
			// construction.
			onDidRequestRevealConnection: Event.None,
			onDidRequestRefresh: Event.None,
			takePendingRevealConnection: () => undefined,
			isActiveNodeOpener: () => true,
			onDidChangeNodeOpeners: Event.None,
			onDidRequestReveal: onDidRequestReveal.event,
			takePendingReveal: () => {
				const request = pendingReveal;
				pendingReveal = undefined;
				return request;
			},
			getAllProfiles: () => [profile, ...discoveredProfiles],
			getInstanceForProfile: () => liveInstance,
			connect: connectError ? async () => { throw connectError; } : async () => instance,
			disconnect,
			disconnectWhenUnused,
			cancelDisconnectWhenUnused: vi.fn(),
		});

		const tree = new DataConnectionsTreeInstance(service, configurationService, notificationService, hoverService, stubInterface<IEditorService>());
		ctx.disposables.add(tree);

		const setConnected = (nowConnected: boolean) => {
			liveInstance = nowConnected ? instance : undefined;
			onDidChangeInstances.fire(nowConnected ? [instance] : []);
		};

		// Stands in for the service: record the request, then tell the tree to claim it.
		const requestReveal = (request: IDataConnectionNodeRevealRequest) => {
			pendingReveal = request;
			onDidRequestReveal.fire(request);
		};

		return {
			tree, service, getChildren, nodeGetChildren, setConnected, disconnect,
			disconnectWhenUnused, requestReveal, notificationError,
		};
	}

	/**
	 * Builds a tree whose connection returns `rootDtos`, with `nodeGetChildren` answering for the
	 * levels below. Separate from createTree, which pins one flat table: breadcrumbing is decided by
	 * what a level's children turn out to be, so these tests need to shape the whole subtree.
	 */
	function createTreeOverNodes(
		rootDtos: IDataConnectionNodeDTO[],
		childrenOf: (nodeHandle: number) => IDataConnectionNodeDTO[] | Promise<IDataConnectionNodeDTO[]>,
		profiles: IDataConnectionProfile[] = [profile],
		// Defaulted to the setting's own default, so a test that says nothing gets what a user gets:
		// a lone schema dropped from the tree. The breadcrumb tests below opt in explicitly.
		showSingleSchema = false,
		// For the details tests: how the connection answers for a node's details, and where they open.
		{ nodeGetDetails, editorService = stubInterface<IEditorService>() }: {
			nodeGetDetails?: IDataConnectionHandle['nodeGetDetails'];
			editorService?: IEditorService;
		} = {}
	) {
		const nodeGetChildren = vi.fn(async (nodeHandle: number) => childrenOf(nodeHandle));
		const notificationError = vi.fn<INotificationService['error']>();
		const notificationService = stubInterface<INotificationService>({ error: notificationError });

		// One instance per profile, each with its own connection handle, so node ids stay distinct
		// across connections the way they do in the real service.
		const instances = new Map(profiles.map((forProfile, index) => [
			forProfile.id,
			stubInterface<IDataConnectionInstance>({
				id: `instance-${index + 1}`,
				profileId: forProfile.id,
				connectionHandle: stubInterface<IDataConnectionHandle>({
					handle: index + 1,
					getChildren: async () => rootDtos,
					nodeGetChildren,
					...(nodeGetDetails ? { nodeGetDetails } : {}),
				}),
			}),
		]));
		const service = stubInterface<IPositronDataConnectionsService>({
			onDidChangeProfiles: Event.None,
			onDidChangeInstances: onDidChangeInstances.event,
			onDidChangeDiscoveredProfiles: Event.None,
			// No reveal request is outstanding in these tests; the tree takes one of each on
			// construction.
			onDidRequestRevealConnection: Event.None,
			onDidRequestRefresh: Event.None,
			takePendingRevealConnection: () => undefined,
			isActiveNodeOpener: () => true,
			onDidChangeNodeOpeners: Event.None,
			onDidRequestReveal: Event.None,
			takePendingReveal: () => undefined,
			getAllProfiles: () => profiles,
			getInstanceForProfile: (profileId: string) => instances.get(profileId),
			connect: async (profileId: string) => instances.get(profileId)!,
			disconnect: vi.fn(async () => { }),
			cancelDisconnectWhenUnused: vi.fn(),
		});

		const tree = new DataConnectionsTreeInstance(service, new TestConfigurationService({
			'workbench.tree.indent': 16,
			'dataConnections.tree.indent': 0,
			'dataConnections.tree.showSingleSchema': showSingleSchema,
		}), notificationService, hoverService, editorService);
		ctx.disposables.add(tree);
		return { tree, nodeGetChildren, notificationError };
	}

	/** A node DTO, defaulting to an expandable, non-previewable one. */
	function nodeDto(overrides: Partial<IDataConnectionNodeDTO> & Pick<IDataConnectionNodeDTO, 'nodeHandle' | 'name' | 'kind'>): IDataConnectionNodeDTO {
		return { hasGetChildren: true, hasPreview: false, hasDetails: false, ...overrides };
	}

	/** The visible rows as name / breadcrumb prefix / expanded triples. */
	function rows(tree: DataConnectionsTreeInstance) {
		return tree.visibleNodes.map(visible => ({
			name: visible.node.data.kind === 'dto' ? visible.node.data.dto.name : 'connection',
			prefix: visible.node.data.kind === 'dto' ? visible.node.data.labelPrefix : undefined,
			expanded: tree.isExpanded(visible.node.id),
		}));
	}

	it('drops a preview-mode details result that a later click has overtaken', async () => {
		// The first node's details are slow (a semantic view resuming a warehouse for GET_DDL); the
		// second's are instant, so the second click's tab opens first.
		let releaseSlow!: () => void;
		const nodeGetDetails = vi.fn((nodeHandle: number) => nodeHandle === 1
			? new Promise<IDataConnectionNodeDetailsDTO>(resolve => { releaseSlow = () => resolve({ description: 'slow', sections: [] }); })
			: Promise.resolve({ description: 'fast', sections: [] }));
		const opened: string[] = [];
		const openEditor = vi.fn(async (input: DataConnectionNodeDetailsEditorInput) => {
			ctx.disposables.add(input);
			opened.push(input.target.name);
			return undefined;
		});
		const { tree } = createTreeOverNodes(
			[
				nodeDto({ nodeHandle: 1, name: 'CHAOS_MODEL', kind: 'semantic-view', hasGetChildren: false, hasDetails: true }),
				nodeDto({ nodeHandle: 2, name: 'NET_REVENUE', kind: 'metric', hasGetChildren: false, hasDetails: true }),
			],
			() => [],
			[profile],
			false,
			{
				nodeGetDetails,
				// openEditor is overloaded for every kind of input; the tree only passes this one.
				editorService: stubInterface<IEditorService>({ editors: [], activeEditor: undefined, openEditor: openEditor as unknown as IEditorService['openEditor'] }),
			}
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		const rowOf = (name: string) => tree.visibleNodes.findIndex(visible => visible.node.data.kind === 'dto' && visible.node.data.dto.name === name);

		const slow = tree.openNodeDetails(rowOf('CHAOS_MODEL'), false);
		await tree.openNodeDetails(rowOf('NET_REVENUE'), false);
		releaseSlow();
		await slow;

		// Only the click the tree still has in hand opens; the overtaken one is dropped rather than
		// replacing it.
		expect(opened).toEqual(['NET_REVENUE']);
	});

	it('drops a preview-mode details result when the row opens its data meanwhile', async () => {
		// A double-click on a table: its first click starts fetching the details, which are slow; the
		// double-click opens the Data Explorer before they arrive.
		let releaseDetails!: () => void;
		const nodeGetDetails = vi.fn(() => new Promise<IDataConnectionNodeDetailsDTO>(resolve => { releaseDetails = () => resolve({ description: 'Table', sections: [] }); }));
		const openEditor = vi.fn(async (input: DataConnectionNodeDetailsEditorInput) => {
			ctx.disposables.add(input);
			return undefined;
		});
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'ORDERS', kind: 'table', hasGetChildren: false, hasPreview: true, hasDetails: true })],
			() => [],
			[profile],
			false,
			{
				nodeGetDetails,
				// openEditor is overloaded for every kind of input; the tree only passes this one.
				editorService: stubInterface<IEditorService>({ editors: [], activeEditor: undefined, openEditor: openEditor as unknown as IEditorService['openEditor'] }),
			}
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		const row = tree.visibleNodes.findIndex(visible => visible.node.data.kind === 'dto' && visible.node.data.dto.name === 'ORDERS');

		const details = tree.openNodeDetails(row, false);
		tree.dropPendingDetails();
		releaseDetails();
		await details;

		// Details tabs open active, so arriving now they would cover the Data Explorer; they're dropped.
		expect(openEditor).not.toHaveBeenCalled();
	});

	it('breadcrumbs a namespace group holding one child into that child, and opens it', async () => {
		// connection > Schemas > public > Tables. Only one schema, so "Schemas" is ceremony. Opted
		// into showing that schema, since the tree drops it entirely by default -- see the elide
		// test below.
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1
				? [nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })]
				: nodeHandle === 2
					? [nodeDto({ nodeHandle: 3, name: 'Tables', kind: 'group-tables' })]
					: [],
			[profile],
			true
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		// The Schemas row is gone; public wears its name and is already open, so the Tables group the
		// user was heading for is on screen without the two clicks that used to stand in front of it.
		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'public', prefix: 'Schemas', expanded: true },
			{ name: 'Tables', prefix: undefined, expanded: false },
		]);
	});

	/**
	 * connection > Schemas > public > Tables, Views, where the Views group (handle 4) answers with
	 * whatever `views` returns at the time it is asked. The lone schema is elided by default, so
	 * Tables and Views sit directly under the connection.
	 */
	function lonePublicSchema(
		views: () => IDataConnectionNodeDTO[] | Promise<IDataConnectionNodeDTO[]>,
		viewsGroup: Partial<IDataConnectionNodeDTO> = {},
		profiles?: IDataConnectionProfile[]
	) {
		return createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1
				? [nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })]
				: nodeHandle === 2
					? [
						nodeDto({ nodeHandle: 3, name: 'Tables', kind: 'group-tables' }),
						nodeDto({ nodeHandle: 4, name: 'Views', kind: 'group-views', ...viewsGroup }),
					]
					: nodeHandle === 4
						? views()
						: [],
			profiles
		);
	}

	const view = nodeDto({ nodeHandle: 5, name: 'v_orders', kind: 'view', hasGetChildren: false });

	it('drops a lone schema out of the tree by default, standing its contents where it stood', async () => {
		// connection > Schemas > public > Tables, Views. With one schema there is nothing to choose
		// between, so both tiers go and the objects they held move up to the connection.
		const { tree } = lonePublicSchema(() => [view]);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		// Neither tier left a row behind, and nothing wears a breadcrumb: the schema is not folded
		// into anything here, it is simply gone.
		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'Tables', prefix: undefined, expanded: false },
			{ name: 'Views', prefix: undefined, expanded: false },
		]);
	});

	it('keeps a lone schema that holds nothing, rather than leaving the connection looking empty', async () => {
		// Same single schema, but with no tables or views under it. Eliding it would leave the
		// connection with no rows at all, which reads as a connection that failed rather than as a
		// schema with nothing in it, so it falls back to the breadcrumbed row.
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1
				? [nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })]
				: []
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'public', prefix: 'Schemas', expanded: true },
		]);
	});

	it('leaves a namespace group with several children alone, and opens it without querying again', async () => {
		const { tree, nodeGetChildren } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1
				? [
					nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' }),
					nodeDto({ nodeHandle: 3, name: 'staging', kind: 'schema' }),
				]
				: []
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		// The look-ahead that counted the schemas holds them for the expand rather than throwing them
		// away, so opening the group adds no query of its own. On a warehouse connection that saved
		// query is seconds, at every namespace level, on every reload.
		const callsBeforeExpanding = nodeGetChildren.mock.calls.length;
		await tree.expand('dto:1:1');

		expect({
			rows: rows(tree),
			callsBeforeExpanding,
			callsAfterExpanding: nodeGetChildren.mock.calls.length,
		}).toEqual({
			rows: [
				{ name: 'connection', prefix: undefined, expanded: true },
				{ name: 'Schemas', prefix: undefined, expanded: true },
				{ name: 'public', prefix: undefined, expanded: false },
				{ name: 'staging', prefix: undefined, expanded: false },
			],
			callsBeforeExpanding: 1,
			callsAfterExpanding: 1,
		});
	});

	it('goes back to the source when a collapsed group that kept its look-ahead is refreshed', async () => {
		// Refreshing a collapsed row keeps its id, so the query parked for it before the refresh
		// must not answer its next expand. A schema created in between shows up.
		let schemas = [
			nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' }),
			nodeDto({ nodeHandle: 3, name: 'staging', kind: 'schema' }),
		];
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1 ? schemas : []
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		schemas = [...schemas, nodeDto({ nodeHandle: 4, name: 'analytics', kind: 'schema' })];
		await tree.reload('dto:1:1');
		await tree.expand('dto:1:1');

		expect(rows(tree).map(row => row.name)).toEqual(['connection', 'Schemas', 'public', 'staging', 'analytics']);
	});

	it('drops an empty Views group from a lone schema\'s contents', async () => {
		const { tree } = lonePublicSchema(() => []);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'Tables', prefix: undefined, expanded: false },
		]);
	});

	it('keeps a Views group that holds views, and opens it without querying again', async () => {
		const { tree, nodeGetChildren } = lonePublicSchema(() => [view]);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		const callsBeforeExpanding = nodeGetChildren.mock.calls.length;
		await tree.expand('dto:1:4');

		expect({
			rows: rows(tree),
			callsAfterExpanding: nodeGetChildren.mock.calls.length,
		}).toEqual({
			rows: [
				{ name: 'connection', prefix: undefined, expanded: true },
				{ name: 'Tables', prefix: undefined, expanded: false },
				{ name: 'Views', prefix: undefined, expanded: true },
				{ name: 'v_orders', prefix: undefined, expanded: false },
			],
			callsAfterExpanding: callsBeforeExpanding,
		});
	});

	it('keeps a Views group whose look-ahead fails, and shows the error when it is opened', async () => {
		// The failed look-ahead is not reused: opening the row sends the query again, and that
		// second failure is the one the row shows.
		let viewsQueries = 0;
		const { tree } = lonePublicSchema(() => {
			viewsQueries++;
			throw new Error('boom');
		});
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		await tree.expand('dto:1:4');

		expect({
			rows: rows(tree).map(row => row.name),
			error: tree.getError('dto:1:4'),
			viewsQueries,
		}).toEqual({
			rows: ['connection', 'Tables', 'Views'],
			error: new Error('boom'),
			viewsQueries: 2,
		});
	});

	describe('look-ahead deadline', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		/**
		 * Expands a row whose look-aheads are pending, through the level's deadline. Returns the row
		 * names just short of it, when the level has not rendered yet.
		 */
		async function expandThroughDeadline(tree: DataConnectionsTreeInstance, id = ENTRY_ID) {
			const expanding = tree.expand(id);
			await vi.advanceTimersByTimeAsync(4_999);
			const beforeDeadline = rows(tree).map(row => row.name);
			await vi.advanceTimersByTimeAsync(1);
			await expanding;
			return beforeDeadline;
		}

		it('keeps a Views group when its look-ahead times out, and opens it with the same query', async () => {
			// A metadata query that never answers must not pin the level. Tables needed no look-ahead
			// of its own, and the Views row stays so the user can open it. Opening awaits the query
			// that is already running instead of sending it again.
			const lookAhead = new DeferredPromise<IDataConnectionNodeDTO[]>();
			const lateView = nodeDto({ nodeHandle: 6, name: 'v_late', kind: 'view', hasGetChildren: false });
			let viewsQueries = 0;
			const { tree, nodeGetChildren } = lonePublicSchema(() => {
				viewsQueries++;
				return lookAhead.p;
			});
			await tree.refresh();

			const beforeDeadline = await expandThroughDeadline(tree);
			const callsBeforeExpanding = nodeGetChildren.mock.calls.length;

			// The in-flight query answers after the row is opened. The expand waits for it and shows
			// what it returns, and does not send a second query.
			const opening = tree.expand('dto:1:4');
			lookAhead.complete([lateView]);
			await opening;

			expect({
				beforeDeadline,
				rows: rows(tree).map(row => row.name),
				viewsQueries,
				callsAfterExpanding: nodeGetChildren.mock.calls.length,
			}).toEqual({
				beforeDeadline: ['connection'],
				rows: ['connection', 'Tables', 'Views', 'v_late'],
				viewsQueries: 1,
				callsAfterExpanding: callsBeforeExpanding,
			});
		});

		it('retries a Views look-ahead that fails after the timeout when the row is opened', async () => {
			const lookAhead = new DeferredPromise<IDataConnectionNodeDTO[]>();
			const retriedView = nodeDto({ nodeHandle: 6, name: 'v_retry', kind: 'view', hasGetChildren: false });
			let viewsQueries = 0;
			const { tree } = lonePublicSchema(() => {
				viewsQueries++;
				return viewsQueries === 1 ? lookAhead.p : [retriedView];
			});
			await tree.refresh();
			await expandThroughDeadline(tree);

			lookAhead.error(new Error('late boom'));
			await vi.advanceTimersByTimeAsync(0);
			await tree.expand('dto:1:4');

			expect({
				rows: rows(tree).map(row => row.name),
				error: tree.getError('dto:1:4'),
				viewsQueries,
			}).toEqual({
				rows: ['connection', 'Tables', 'Views', 'v_retry'],
				error: undefined,
				viewsQueries: 2,
			});
		});

		it('does not let a look-ahead from before a reload drop the one after it', async () => {
			// The first Views query times out and is still running when the connection is reloaded.
			// The reload sends a fresh query for the same row. When the old query then fails, it must
			// not remove the fresh one, so opening the row sends no third query.
			const firstLookAhead = new DeferredPromise<IDataConnectionNodeDTO[]>();
			let viewsQueries = 0;
			const { tree } = lonePublicSchema(() => {
				viewsQueries++;
				return viewsQueries === 1 ? firstLookAhead.p : [view];
			});
			await tree.refresh();
			await expandThroughDeadline(tree);

			await tree.reload(ENTRY_ID);
			firstLookAhead.error(new Error('stale boom'));
			await vi.advanceTimersByTimeAsync(0);
			await tree.expand('dto:1:4');

			expect({
				rows: rows(tree).map(row => row.name),
				error: tree.getError('dto:1:4'),
				viewsQueries,
			}).toEqual({
				rows: ['connection', 'Tables', 'Views', 'v_orders'],
				error: undefined,
				viewsQueries: 2,
			});
		});

		it('keeps another connection\'s in-flight look-ahead when one connection reloads', async () => {
			// Both connections' Views queries time out and stay in flight. Reloading the first sends
			// its own query again, but the second's parked query is untouched, so opening its Views
			// row sends nothing new.
			const second = createProfile({ id: 'conn-2', connectionName: 'Second Connection' });
			const lookAhead = new DeferredPromise<IDataConnectionNodeDTO[]>();
			let viewsQueries = 0;
			const { tree } = lonePublicSchema(() => {
				viewsQueries++;
				return lookAhead.p;
			}, {}, [profile, second]);
			await tree.refresh();
			await expandThroughDeadline(tree);
			await expandThroughDeadline(tree, 'entry:conn-2');

			const reloading = tree.reload(ENTRY_ID);
			await vi.advanceTimersByTimeAsync(5_000);
			await reloading;
			const opening = tree.expand('dto:2:4');
			lookAhead.complete([view]);
			await opening;

			expect({
				opened: tree.isExpanded('dto:2:4'),
				viewsQueries,
			}).toEqual({
				opened: true,
				viewsQueries: 3,
			});
		});

		it('keeps a namespace group as a plain row when its look-ahead times out, and opens it with the same query', async () => {
			// The group is not breadcrumbed, even though it turns out to hold one schema: the tree
			// cannot wait for the answer to decide. Opening the group awaits the query that is
			// already running.
			const lookAhead = new DeferredPromise<IDataConnectionNodeDTO[]>();
			let schemasQueries = 0;
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
				nodeHandle => {
					if (nodeHandle === 1) {
						schemasQueries++;
						return lookAhead.p;
					}
					return [];
				}
			);
			await tree.refresh();

			const beforeDeadline = await expandThroughDeadline(tree);
			const afterDeadline = rows(tree).map(row => row.name);

			const opening = tree.expand('dto:1:1');
			lookAhead.complete([nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })]);
			await opening;

			expect({
				beforeDeadline,
				afterDeadline,
				opened: rows(tree),
				schemasQueries,
			}).toEqual({
				beforeDeadline: ['connection'],
				afterDeadline: ['connection', 'Schemas'],
				opened: [
					{ name: 'connection', prefix: undefined, expanded: true },
					{ name: 'Schemas', prefix: undefined, expanded: true },
					{ name: 'public', prefix: undefined, expanded: false },
				],
				schemasQueries: 1,
			});
		});

		it('breadcrumbs a lone schema whose own look-ahead times out, and opens it with the same query', async () => {
			// The Schemas group answers at once with one schema, but the schema's contents do not
			// answer by the deadline, so it cannot be elided. It falls back to "Schemas / public",
			// which opens on its own and awaits the query that is already running.
			const lookAhead = new DeferredPromise<IDataConnectionNodeDTO[]>();
			let schemaQueries = 0;
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
				nodeHandle => {
					if (nodeHandle === 1) {
						return [nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })];
					}
					if (nodeHandle === 2) {
						schemaQueries++;
						return lookAhead.p;
					}
					return [];
				}
			);
			await tree.refresh();

			// Not expandThroughDeadline: the expand also opens the breadcrumbed row, which waits
			// for the query, so it does not settle until the query answers.
			const expanding = tree.expand(ENTRY_ID);
			await vi.advanceTimersByTimeAsync(5_000);
			const atDeadline = rows(tree).map(row => [row.prefix, row.name]);
			lookAhead.complete([nodeDto({ nodeHandle: 3, name: 'Tables', kind: 'group-tables' })]);
			await expanding;

			expect({
				atDeadline,
				opened: rows(tree),
				schemaQueries,
			}).toEqual({
				atDeadline: [[undefined, 'connection'], ['Schemas', 'public']],
				opened: [
					{ name: 'connection', prefix: undefined, expanded: true },
					{ name: 'public', prefix: 'Schemas', expanded: true },
					{ name: 'Tables', prefix: undefined, expanded: false },
				],
				schemaQueries: 1,
			});
		});

		it('holds a level for one timeout in total, however many look-aheads it chains', async () => {
			// Each query on the single-schema path takes 2s: the Schemas group, then public, then
			// Views. One after another that is 6s, but the level renders at 5s. The Views look-ahead
			// runs out of time, so its group is kept even though it turns out to be empty.
			const slowly = (children: IDataConnectionNodeDTO[]) =>
				new Promise<IDataConnectionNodeDTO[]>(resolve => setTimeout(() => resolve(children), 2_000));
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
				nodeHandle => nodeHandle === 1
					? slowly([nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })])
					: nodeHandle === 2
						? slowly([
							nodeDto({ nodeHandle: 3, name: 'Tables', kind: 'group-tables' }),
							nodeDto({ nodeHandle: 4, name: 'Views', kind: 'group-views' }),
						])
						: slowly([])
			);
			await tree.refresh();

			const beforeDeadline = await expandThroughDeadline(tree);

			expect({
				beforeDeadline,
				atDeadline: rows(tree).map(row => row.name),
			}).toEqual({
				beforeDeadline: ['connection'],
				atDeadline: ['connection', 'Tables', 'Views'],
			});
		});
	});

	it('keeps a Views group it cannot look into, without fetching', async () => {
		const { tree, nodeGetChildren } = lonePublicSchema(() => [], { hasGetChildren: false });
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		expect({
			rows: rows(tree).map(row => row.name),
			askedForViews: nodeGetChildren.mock.calls.some(([nodeHandle]) => nodeHandle === 4),
		}).toEqual({
			rows: ['connection', 'Tables', 'Views'],
			askedForViews: false,
		});
	});

	it('falls back to the schema row when its only content is an empty Views group', async () => {
		// Dropping the group leaves the schema with nothing to stand in its place, so it is kept
		// rather than leaving the connection looking empty -- the same fallback as an empty schema.
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1
				? [nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })]
				: nodeHandle === 2
					? [nodeDto({ nodeHandle: 4, name: 'Views', kind: 'group-views' })]
					: []
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'public', prefix: 'Schemas', expanded: true },
		]);
	});

	it('decides each schema\'s Views group on its own expand', async () => {
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => {
				switch (nodeHandle) {
					case 1: return [
						nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' }),
						nodeDto({ nodeHandle: 3, name: 'staging', kind: 'schema' }),
					];
					case 2: return [nodeDto({ nodeHandle: 4, name: 'Views', kind: 'group-views' })];
					case 3: return [nodeDto({ nodeHandle: 6, name: 'Views', kind: 'group-views' })];
					case 4: return [view];
					default: return [];
				}
			}
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		await tree.expand('dto:1:1');
		await tree.expand('dto:1:2');
		await tree.expand('dto:1:3');

		expect(rows(tree).map(row => row.name)).toEqual(['connection', 'Schemas', 'public', 'Views', 'staging']);
	});

	it('shows a Views group once views appear and the connection is refreshed', async () => {
		// There is no Views row to refresh, so a view created after the tree loaded shows up when
		// the level above it is refreshed: here, the connection row's own Refresh.
		let views: IDataConnectionNodeDTO[] = [];
		const { tree } = lonePublicSchema(() => views);
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		const before = rows(tree).map(row => row.name);

		views = [view];
		await tree.reload(ENTRY_ID);

		expect({ before, after: rows(tree).map(row => row.name) }).toEqual({
			before: ['connection', 'Tables'],
			after: ['connection', 'Tables', 'Views'],
		});
	});

	it('keeps breadcrumbed rows open under every connection when several reload at once', async () => {
		// Two profiles, so Refresh All fans reload out across both roots concurrently. A breadcrumbed
		// row that was open has to come back open on both, which the base does by matching rows to
		// their counterparts by reload key -- the auto-open deliberately sits out the reload path, so
		// nothing else is holding these open. See reload in DataConnectionsTreeInstance.
		const second = createProfile({ id: 'conn-2', connectionName: 'Second Connection' });
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1
				? [nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' })]
				: [],
			[profile, second],
			true
		);
		await tree.refresh();
		await Promise.all([tree.expand(ENTRY_ID), tree.expand('entry:conn-2')]);
		await tree.reloadAll();

		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'public', prefix: 'Schemas', expanded: true },
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'public', prefix: 'Schemas', expanded: true },
		]);
	});

	it('leaves a breadcrumbed row the user closed closed when the tree is refreshed', async () => {
		// The extension host mints a fresh node handle every time it serializes a node, so the rows a
		// refresh brings back carry different ids from the ones they replace. Modelled here: with a
		// stub that returned fixed handles, an "already opened these ids" set would look like it
		// worked, and the row would reopen in the product.
		let nextSchemaHandle = 10;
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
			nodeHandle => nodeHandle === 1
				? [nodeDto({ nodeHandle: nextSchemaHandle++, name: 'public', kind: 'schema' })]
				: [],
			[profile],
			true
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		// Closed by the user, then refreshed the way the row's own Refresh action does it. The base
		// restores expansion by reload key, so the replacement row comes back closed too.
		tree.collapse(tree.visibleNodes.find(visible => visible.node.data.kind === 'dto')!.node.id);
		await tree.reload(ENTRY_ID);

		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'public', prefix: 'Schemas', expanded: false },
		]);
	});

	it('does not breadcrumb an object group, however few children it has', async () => {
		// "Tables" over a lone table still says what that row is, so it keeps its own row.
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
			nodeHandle => nodeHandle === 1
				? [nodeDto({ nodeHandle: 2, name: 'flights', kind: 'table', hasGetChildren: false, hasPreview: true, hasDetails: false })]
				: []
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		expect(rows(tree)).toEqual([
			{ name: 'connection', prefix: undefined, expanded: true },
			{ name: 'Tables', prefix: undefined, expanded: false },
		]);
	});

	describe('group counts', () => {
		// The node id of the Tables group these tests expand.
		const TABLES_ID = 'dto:1:1';

		/**
		 * A connection holding a Tables group of three tables and a notice. `tablesError` makes the
		 * Tables group fail to load.
		 */
		function tablesTree(tablesError?: Error) {
			return createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
				nodeHandle => {
					switch (nodeHandle) {
						case 1:
							if (tablesError) {
								throw tablesError;
							}
							return [
								nodeDto({ nodeHandle: 2, name: 'customers', kind: 'table' }),
								nodeDto({ nodeHandle: 3, name: 'orders', kind: 'table' }),
								nodeDto({ nodeHandle: 4, name: 'products', kind: 'table' }),
								nodeDto({ nodeHandle: 5, name: 'Only the first 3 tables were listed', kind: 'notice', hasGetChildren: false }),
							];
						default:
							return [];
					}
				}
			);
		}

		/** The count of every visible row that has one, by row name. */
		function counts(tree: DataConnectionsTreeInstance) {
			return Object.fromEntries(tree.visibleNodes.flatMap((visible, index) => {
				const count = tree.groupCount(index);
				return count === undefined || visible.node.data.kind !== 'dto' ? [] : [[visible.node.data.dto.name, count]];
			}));
		}

		it('has no count for a group whose children have not been loaded', async () => {
			const { tree } = tablesTree();
			await tree.refresh();
			await tree.expand(ENTRY_ID);

			expect(counts(tree)).toEqual({});
		});

		it('counts the rows of an opened group, leaving out notices', async () => {
			const { tree } = tablesTree();
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand(TABLES_ID);

			expect(counts(tree)).toEqual({ Tables: 3 });
		});

		it('keeps the count of a group that was opened and closed again', async () => {
			const { tree } = tablesTree();
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand(TABLES_ID);
			tree.collapse(TABLES_ID);

			expect(counts(tree)).toEqual({ Tables: 3 });
		});

		it('counts a group that turned out to be empty as holding none', async () => {
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
				() => []
			);
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand(TABLES_ID);

			expect(counts(tree)).toEqual({ Tables: 0 });
		});

		it('has no count for a group whose children failed to load', async () => {
			const { tree } = tablesTree(new Error('permission denied'));
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand(TABLES_ID);

			expect({ error: tree.getError(TABLES_ID) !== undefined, counts: counts(tree) }).toEqual({ error: true, counts: {} });
		});

		it('counts a group by what its driver says it holds, before it is opened', async () => {
			const { tree, nodeGetChildren } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables', childCount: 14 })],
				() => []
			);
			await tree.refresh();
			await tree.expand(ENTRY_ID);

			expect({ counts: counts(tree), fetched: nodeGetChildren.mock.calls.length }).toEqual({ counts: { Tables: 14 }, fetched: 0 });
		});

		it('counts what an opened group holds, whatever its driver said before', async () => {
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables', childCount: 99 })],
				nodeHandle => nodeHandle === 1
					? [
						nodeDto({ nodeHandle: 2, name: 'customers', kind: 'table' }),
						nodeDto({ nodeHandle: 3, name: 'orders', kind: 'table' }),
					]
					: []
			);
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			const before = counts(tree);
			await tree.expand(TABLES_ID);

			// The driver's count can be stale by the time the group is opened; the rows are what is there.
			expect({ before, after: counts(tree) }).toEqual({ before: { Tables: 99 }, after: { Tables: 2 } });
		});

		/**
		 * A connection holding a Schemas group of two schemas and a notice, whose driver sent a count
		 * the look-ahead will find stale, beside a Tables group of one table.
		 */
		function schemasAndTablesTree() {
			return createTreeOverNodes(
				[
					nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas', childCount: 9 }),
					nodeDto({ nodeHandle: 4, name: 'Tables', kind: 'group-tables' }),
				],
				nodeHandle => {
					switch (nodeHandle) {
						case 1:
							return [
								nodeDto({ nodeHandle: 2, name: 'public', kind: 'schema' }),
								nodeDto({ nodeHandle: 3, name: 'staging', kind: 'schema' }),
								nodeDto({ nodeHandle: 6, name: 'Only the first 2 schemas were listed', kind: 'notice', hasGetChildren: false }),
							];
						case 4:
							return [nodeDto({ nodeHandle: 5, name: 'flights', kind: 'table' })];
						default:
							return [];
					}
				}
			);
		}

		it('counts a group the look-ahead has already looked into, before it is opened, over its driver\'s count', async () => {
			const { tree } = schemasAndTablesTree();
			await tree.refresh();
			await tree.expand(ENTRY_ID);

			expect({ expanded: tree.isExpanded('dto:1:1'), counts: counts(tree) }).toEqual({ expanded: false, counts: { Schemas: 2 } });
		});

		/** The views the look-ahead finds in the Views groups below: two, and a notice about them. */
		const twoViewsAndANotice = () => [
			nodeDto({ nodeHandle: 5, name: 'v_orders', kind: 'view', hasGetChildren: false }),
			nodeDto({ nodeHandle: 7, name: 'v_customers', kind: 'view', hasGetChildren: false }),
			nodeDto({ nodeHandle: 8, name: 'Only the first 2 views were listed', kind: 'notice', hasGetChildren: false }),
		];

		it('counts a Views group by what the look-ahead found in it, before it is opened', async () => {
			// No childCount from the driver, as on Snowflake: the look-ahead is the only source.
			const { tree } = createTreeOverNodes(
				[
					nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' }),
					nodeDto({ nodeHandle: 4, name: 'Views', kind: 'group-views' }),
				],
				nodeHandle => nodeHandle === 4 ? twoViewsAndANotice() : []
			);
			await tree.refresh();
			await tree.expand(ENTRY_ID);

			expect({ expanded: tree.isExpanded('dto:1:4'), counts: counts(tree) }).toEqual({ expanded: false, counts: { Views: 2 } });
		});

		it('counts a Views group standing in for a dropped lone schema, and keeps it standing in for that schema', async () => {
			const { tree } = lonePublicSchema(twoViewsAndANotice);
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			const views = tree.visibleNodes.find(visible => visible.node.id === 'dto:1:4')?.node.data;

			expect({
				counts: counts(tree),
				elidedSchema: views?.kind === 'dto' ? views.elidedSchema : undefined,
			}).toEqual({ counts: { Views: 2 }, elidedSchema: 'public' });
		});

		it('shows no count for a group whose listing failed, even one its driver counted', async () => {
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables', childCount: 14 })],
				() => {
					throw new Error('permission denied');
				}
			);
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand(TABLES_ID);

			expect({ error: tree.getError(TABLES_ID) !== undefined, counts: counts(tree) }).toEqual({ error: true, counts: {} });
		});

		it('keeps a closed group\'s look-ahead count when some other row is refreshed', async () => {
			const { tree } = schemasAndTablesTree();
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand('dto:1:4');
			await tree.reload('dto:1:4');

			expect(counts(tree)).toEqual({ Schemas: 2, Tables: 1 });
		});

		it('drops a Views group its driver says is empty, without looking into it', async () => {
			const { tree, nodeGetChildren } = createTreeOverNodes(
				[
					nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables', childCount: 2 }),
					nodeDto({ nodeHandle: 2, name: 'Views', kind: 'group-views', childCount: 0 }),
				],
				() => []
			);
			await tree.refresh();
			await tree.expand(ENTRY_ID);

			expect({ rows: rows(tree).map(row => row.name), fetched: nodeGetChildren.mock.calls }).toEqual({ rows: ['connection', 'Tables'], fetched: [] });
		});

		/**
		 * A Tables group whose driver counted two tables when the connection was opened, and whose
		 * listing returns however many tables `tables.count` says at the time.
		 */
		function growingTablesTree() {
			const tables = { count: 2 };
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables', childCount: 2 })],
				nodeHandle => nodeHandle === 1
					? Array.from({ length: tables.count }, (_, index) => nodeDto({ nodeHandle: 100 + index, name: `table${index}`, kind: 'table' }))
					: []
			);
			return { tree, tables };
		}

		it('shows no count for a group refreshed while collapsed after being opened, until it is opened again', async () => {
			const { tree, tables } = growingTablesTree();
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand(TABLES_ID);
			tables.count = 5;
			await tree.reload(TABLES_ID);
			tree.collapse(TABLES_ID);
			const collapsed = counts(tree);
			await tree.reload(TABLES_ID);
			// The refresh fetched nothing, and the driver's count is from before it.
			const refreshedWhileCollapsed = counts(tree);
			await tree.expand(TABLES_ID);

			expect({ collapsed, refreshedWhileCollapsed, reopened: counts(tree) }).toEqual({
				collapsed: { Tables: 5 },
				refreshedWhileCollapsed: {},
				reopened: { Tables: 5 },
			});
		});

		it('shows no count for a group never opened once it is refreshed, until it is opened', async () => {
			const { tree, tables } = growingTablesTree();
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			const fromDriver = counts(tree);
			tables.count = 3;
			await tree.reload(TABLES_ID);
			const refreshed = counts(tree);
			await tree.expand(TABLES_ID);

			expect({ fromDriver, refreshed, opened: counts(tree) }).toEqual({
				fromDriver: { Tables: 2 },
				refreshed: {},
				opened: { Tables: 3 },
			});
		});

		it('counts what a group holds after a refresh', async () => {
			let tableCount = 2;
			const { tree } = createTreeOverNodes(
				[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
				nodeHandle => nodeHandle === 1
					? Array.from({ length: tableCount }, (_, index) => nodeDto({ nodeHandle: 100 + index, name: `table${index}`, kind: 'table' }))
					: []
			);
			await tree.refresh();
			await tree.expand(ENTRY_ID);
			await tree.expand(TABLES_ID);
			const before = counts(tree);
			tableCount = 5;
			await tree.reload(ENTRY_ID);

			expect({ before, after: counts(tree) }).toEqual({ before: { Tables: 2 }, after: { Tables: 5 } });
		});
	});

	it('inherits the workbench tree indent until its own setting overrides it, and follows both live', async () => {
		// The view's own indent at its inheriting default of 0.
		const configurationService = new TestConfigurationService({
			'workbench.tree.indent': 16,
			'dataConnections.tree.indent': 0,
		});
		const { tree } = createTree(true, [], undefined, undefined, configurationService);

		// Changes reach the tree without a window reload: a user dialing either setting in wants the
		// tree to answer as they drag it.
		const change = async (key: string, value: number) => {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire(
				stubInterface<IConfigurationChangeEvent>({
					affectsConfiguration: (affected: string) => affected === key,
				})
			);
			return tree.indentWidth;
		};

		expect({
			inherited: tree.indentWidth,
			// The workbench setting still drives the tree while this view's own is unset.
			workbenchChanged: await change('workbench.tree.indent', 8),
			// Setting the view's own indent takes over from it.
			overridden: await change('dataConnections.tree.indent', 12),
			// The workbench setting no longer reaches the tree while the override stands.
			workbenchIgnored: await change('workbench.tree.indent', 16),
			// Clearing the override back to 0 falls through to the workbench setting again.
			clearedBackToInherit: await change('dataConnections.tree.indent', 0),
		}).toEqual({
			inherited: 16,
			workbenchChanged: 8,
			overridden: 12,
			workbenchIgnored: 12,
			clearedBackToInherit: 16,
		});
	});

	it('lists discovered connections after the saved ones', async () => {
		const discovered = createProfile({
			id: 'discovered:odbc:Pagila',
			connectionName: 'Pagila',
			discovered: true,
		});
		const { tree } = createTree(true, [discovered]);
		await tree.refresh();

		// Saved first, then discovered: on a machine with a large odbc.ini the discoveries can
		// outnumber the user's own connections several times over.
		expect(tree.visibleNodes.map(visible => visible.node.id)).toEqual([
			ENTRY_ID,
			'entry:discovered:odbc:Pagila',
		]);
	});

	it('gives up its use of the connection when a connected entry is collapsed', async () => {
		const { tree, service } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		tree.collapse(ENTRY_ID);

		// The service decides whether that closes the connection now or once the last Data Explorer
		// previewed from it is closed.
		expect(service.disconnectWhenUnused).toHaveBeenCalledWith(profile.id);
	});

	it('does not touch the connection when an entry that is not connected is collapsed', async () => {
		const { tree, service } = createTree(false);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		tree.collapse(ENTRY_ID);

		expect(service.disconnectWhenUnused).not.toHaveBeenCalled();
	});

	it('cancels a pending close when the entry is expanded again', async () => {
		const { tree, service } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		tree.collapse(ENTRY_ID);

		await tree.expand(ENTRY_ID);

		expect(service.cancelDisconnectWhenUnused).toHaveBeenCalledWith(profile.id);
	});

	it('keeps the loaded subtree across a collapse while the connection is still open', async () => {
		const { tree, getChildren } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		expect(getChildren).toHaveBeenCalledTimes(1);

		tree.collapse(ENTRY_ID);
		await tree.expand(ENTRY_ID);

		// The node handles in the loaded subtree are still valid, so re-expanding costs no round trip.
		expect(getChildren).toHaveBeenCalledTimes(1);
	});

	it('closes the connection and collapses the row when an entry is disconnected', async () => {
		const { tree, disconnect, disconnectWhenUnused } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		await tree.disconnectEntry(ENTRY_ID);

		// An explicit disconnect doesn't wait on the previews the way a collapse does, so it must not
		// route through disconnectWhenUnused; the row collapses because there's nothing left to browse.
		expect({
			closed: disconnect.mock.calls,
			deferred: disconnectWhenUnused.mock.calls.length,
			expanded: tree.isExpanded(ENTRY_ID),
		}).toMatchInlineSnapshot(`
			{
			  "closed": [
			    [
			      "conn-1",
			    ],
			  ],
			  "deferred": 0,
			  "expanded": false,
			}
		`);
	});

	// Only an entry owns a connection, so a node id that resolves to something else -- or to nothing
	// at all -- must not take one down.
	it('does nothing when asked to disconnect a node that is not an entry', async () => {
		const { tree, disconnect } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		await tree.disconnectEntry(DTO_ID);
		await tree.disconnectEntry('entry:no-such-profile');

		expect(disconnect).not.toHaveBeenCalled();
	});

	it('drops the loaded subtree once the connection closes', async () => {
		const { tree, getChildren, setConnected } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		tree.collapse(ENTRY_ID);

		// The connection closes -- here after its last Data Explorer did, which the service drives.
		setConnected(false);

		// Its node handles died with it, so re-expanding has to fetch the subtree again.
		await tree.expand(ENTRY_ID);
		expect(getChildren).toHaveBeenCalledTimes(2);
	});

	it('collapses an entry that was still expanded when its connection closed', async () => {
		const { tree, setConnected } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		// The connection closes under an expanded entry: an edit to its parameters, or the driver
		// dropping it. Dropping the subtree alone would leave the row expanded with no children,
		// which the projection reads as a fetch in flight and renders as a twisty spinning forever.
		setConnected(false);

		expect({
			expanded: tree.isExpanded(ENTRY_ID),
			expandState: tree.visibleNodes[0].expandState,
		}).toEqual({ expanded: false, expandState: 'collapsed' });
	});

	it('reports a notification when connecting an entry fails, alongside the tree\'s own error state', async () => {
		const connectError = new Error('boom');
		const { tree, notificationError } = createTree(
			false, [], undefined, undefined, undefined, connectError);
		await tree.refresh();

		await tree.expand(ENTRY_ID);

		expect({
			notified: notificationError.mock.calls,
			expandState: tree.visibleNodes[0].expandState,
		}).toEqual({
			notified: [['Could not expand \'Test Connection\': boom']],
			expandState: 'error',
		});
	});

	it('reports a notification when fetching a node\'s children fails, alongside the tree\'s own error state', async () => {
		const nodeError = new Error('boom');
		const { tree, notificationError } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
			nodeHandle => { if (nodeHandle === 1) { throw nodeError; } return []; }
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		await tree.expand('dto:1:1');

		expect({
			notified: notificationError.mock.calls,
			expandState: tree.visibleNodes[1].expandState,
		}).toEqual({
			notified: [['Could not expand \'Tables\': boom']],
			expandState: 'error',
		});
	});

	it('reports a notification again when a retry from the error twisty fails again', async () => {
		const connectError = new Error('boom');
		const { tree, notificationError } = createTree(
			false, [], undefined, undefined, undefined, connectError);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		await tree.toggle(ENTRY_ID);

		expect({
			notified: notificationError.mock.calls,
			expandState: tree.visibleNodes[0].expandState,
		}).toEqual({
			notified: [
				['Could not expand \'Test Connection\': boom'],
				['Could not expand \'Test Connection\': boom'],
			],
			expandState: 'error',
		});
	});

	it('fetches a failed node again when it is collapsed and expanded', async () => {
		let tablesFail = true;
		const { tree } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
			nodeHandle => {
				if (nodeHandle === 1 && tablesFail) {
					throw new Error('busy');
				}
				return nodeHandle === 1 ? [nodeDto({ nodeHandle: 2, name: 'mtcars', kind: 'table', hasGetChildren: false })] : [];
			}
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		await tree.expand('dto:1:1');

		tablesFail = false;
		tree.collapse('dto:1:1');
		await tree.expand('dto:1:1');

		expect(tree.visibleNodes.map(visible => [visible.node.data.kind === 'dto' ? visible.node.data.dto.name : 'connection', visible.expandState]))
			.toEqual([['connection', 'expanded'], ['Tables', 'expanded'], ['mtcars', 'leaf']]);
	});

	it('reports a connection that fails on Refresh once, however many times Refresh is pressed', async () => {
		const { tree, getChildren, notificationError } = createTree();
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		// The server has gone away since the connection opened. Pressing Refresh again while the
		// first is running joins it, so it must not add a second notification for the same failure.
		getChildren.mockRejectedValue(new Error('server gone'));
		await Promise.all([tree.reloadAll(), tree.reloadAll()]);

		expect({
			notified: notificationError.mock.calls,
			expandState: tree.visibleNodes[0].expandState,
		}).toEqual({
			notified: [['Could not expand \'Test Connection\': server gone']],
			expandState: 'error',
		});
	});

	it('does not notify for a branch that fails while a reload restores it, leaving it collapsed', async () => {
		// The base leaves a restored branch that fails collapsed and unloaded rather than in the error
		// state, so the user sees no error on it until they expand it themselves. A notification here
		// would report an error the tree is not showing.
		let tablesFail = false;
		const { tree, notificationError } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
			nodeHandle => {
				if (nodeHandle === 1 && tablesFail) {
					throw new Error('boom');
				}
				return [];
			}
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);
		await tree.expand('dto:1:1');

		tablesFail = true;
		await tree.reloadAll();

		expect({
			notified: notificationError.mock.calls,
			tablesExpanded: tree.isExpanded('dto:1:1'),
		}).toEqual({ notified: [], tablesExpanded: false });
	});

	it('does not notify for a fetch the user abandoned by disconnecting', async () => {
		// Disconnecting kills the handle the fetch is running against, so the fetch rejects after the
		// row it was for has already left the tree. Reporting that would name a row that is gone,
		// for a failure the user caused on purpose.
		const { tree, nodeGetChildren, notificationError } = createTreeOverNodes(
			[nodeDto({ nodeHandle: 1, name: 'Tables', kind: 'group-tables' })],
			() => []
		);
		await tree.refresh();
		await tree.expand(ENTRY_ID);

		let rejectTables: (error: Error) => void = () => { };
		nodeGetChildren.mockReturnValueOnce(new Promise((_, reject) => { rejectTables = reject; }));
		const expanding = tree.expand('dto:1:1');
		await tree.disconnectEntry(ENTRY_ID);
		rejectTables(new Error('connection handle is closed'));
		await expanding;

		expect(notificationError.mock.calls).toEqual([]);
	});
	describe('reveal', () => {
		const FLIGHTS = { kind: DataConnectionNodeKind.Table, name: 'flights' };

		/**
		 * A tree shaped like a real connection: the schema sits under a "Tables" grouping row,
		 * which a reveal path never names and the walk has to see past on its own.
		 */
		function createNestedTree() {
			const built = createTree(true, [], [
				{ nodeHandle: 7, name: 'Tables', kind: 'group-tables', hasGetChildren: true, hasPreview: false, hasDetails: false },
			]);
			built.nodeGetChildren.mockImplementation(async (handle: number) => {
				if (handle === 7) {
					return [{ nodeHandle: 8, name: 'flights', kind: 'table', hasGetChildren: true, hasPreview: true, hasDetails: false }];
				}
				if (handle === 8) {
					return [{ nodeHandle: 9, name: 'dep_time', kind: 'field', hasGetChildren: false, hasPreview: false, hasDetails: false }];
				}
				return [];
			});
			return built;
		}

		it('expands to the row a path names and selects it', async () => {
			const { tree } = createTree();
			await tree.refresh();

			await tree.reveal({ profileId: 'conn-1', path: [FLIGHTS] });

			expect({
				selected: tree.getSelectedNode()?.id,
				expanded: tree.isExpanded(ENTRY_ID),
			}).toEqual({ selected: DTO_ID, expanded: true });
		});

		it('walks past the grouping rows a path leaves out', async () => {
			// The path says table -> field; the tree puts a "Tables" row in between.
			const { tree } = createNestedTree();
			await tree.refresh();

			await tree.reveal({
				profileId: 'conn-1',
				path: [FLIGHTS, { kind: DataConnectionNodeKind.Field, name: 'dep_time' }],
			});

			expect(tree.getSelectedNode()?.id).toBe('dto:1:9');
		});

		it('matches a name whose kind has changed since the path was built', async () => {
			// A path is a snapshot; a driver that has started calling this table a view should
			// still be reachable from it.
			const { tree } = createTree();
			await tree.refresh();

			await tree.reveal({ profileId: 'conn-1', path: [{ kind: DataConnectionNodeKind.View, name: 'flights' }] });

			expect(tree.getSelectedNode()?.id).toBe(DTO_ID);
		});

		it('matches a name in a different case', async () => {
			const { tree } = createTree();
			await tree.refresh();

			await tree.reveal({ profileId: 'conn-1', path: [{ kind: DataConnectionNodeKind.Table, name: 'FLIGHTS' }] });

			expect(tree.getSelectedNode()?.id).toBe(DTO_ID);
		});

		it('prefers a name in the same case over one that only matches without it', async () => {
			// Quoted identifiers let a database keep both; the path asked for the lower-case one.
			const { tree } = createTree(true, [], [
				{ nodeHandle: 7, name: 'Users', kind: 'table', hasGetChildren: false, hasPreview: true, hasDetails: false },
				{ nodeHandle: 8, name: 'users', kind: 'table', hasGetChildren: false, hasPreview: true, hasDetails: false },
			]);
			await tree.refresh();

			await tree.reveal({ profileId: 'conn-1', path: [{ kind: DataConnectionNodeKind.Table, name: 'users' }] });

			expect(tree.getSelectedNode()?.id).toBe('dto:1:8');
		});

		describe.each([false, true])('through a lone schema with showSingleSchema %s', showSingleSchema => {
			// Shaped like a DuckDB connection: connection > Schemas > main > Tables > flights. By
			// default the tree drops the schema row, but a path built from getSchema still names it.
			it('reveals a table the path reaches through its schema', async () => {
				const { tree } = createTreeOverNodes(
					[nodeDto({ nodeHandle: 1, name: 'Schemas', kind: 'group-schemas' })],
					nodeHandle => nodeHandle === 1
						? [nodeDto({ nodeHandle: 2, name: 'main', kind: 'schema' })]
						: nodeHandle === 2
							? [nodeDto({ nodeHandle: 3, name: 'Tables', kind: 'group-tables' })]
							: nodeHandle === 3
								? [nodeDto({ nodeHandle: 4, name: 'flights', kind: 'table', hasGetChildren: false })]
								: [],
					[profile],
					showSingleSchema
				);
				await tree.refresh();

				await tree.reveal({
					profileId: 'conn-1',
					path: [{ kind: DataConnectionNodeKind.Schema, name: 'main' }, FLIGHTS],
				});

				expect(tree.getSelectedNode()?.id).toBe('dto:1:4');
			});
		});

		it('gives up quietly on a path that no longer resolves', async () => {
			// The table was dropped or renamed since the path was built. Nothing to select, and
			// nothing worth interrupting the user over.
			const { tree } = createTree();
			await tree.refresh();

			await tree.reveal({ profileId: 'conn-1', path: [{ kind: DataConnectionNodeKind.Table, name: 'gone' }] });

			expect(tree.getSelectedNode()).toBeUndefined();
		});

		it('ignores a path into a profile the tree does not have', async () => {
			const { tree } = createTree();
			await tree.refresh();

			await tree.reveal({ profileId: 'no-such-profile', path: [FLIGHTS] });

			expect(tree.getSelectedNode()).toBeUndefined();
		});

		it('reveals on a request raised while it is listening', async () => {
			const { tree, requestReveal } = createTree();
			await tree.refresh();

			requestReveal({ profileId: 'conn-1', path: [FLIGHTS] });

			await vi.waitFor(() => expect(tree.getSelectedNode()?.id).toBe(DTO_ID));
		});

		it('claims a reveal that was raised before it existed', async () => {
			// A reveal that had to open the pane fires before the tree is constructed, so the
			// request waits on the service; the tree claims it on construction and acts on it once
			// its roots have loaded.
			const { tree } = createTree(true, [], undefined, { profileId: 'conn-1', path: [FLIGHTS] });

			await tree.refresh();

			await vi.waitFor(() => expect(tree.getSelectedNode()?.id).toBe(DTO_ID));
		});
	});
});

describe('DataConnectionsTreeInstance reveal', () => {
	const ctx = createLightTestContainer().build();

	// The tree's id for the single profile these tests use.
	const ENTRY_ID = 'entry:conn-1';

	const profile = createProfile();

	// The service's nudge that a connection is waiting to be shown. The profile itself always comes
	// from takePendingRevealConnection, so the two ways a tree can hear about a request -- being
	// built while one is outstanding, and one arriving while it is alive -- run the same path.
	const onDidRequestRevealConnection = new Emitter<void>();

	// Fired as a connection opens, as the real service does before connect resolves, so the entry
	// the tree shows for it has its instance by the time the tree acts on it.
	const onDidChangeInstances = new Emitter<IDataConnectionInstance[]>();

	/**
	 * Builds a tree over one connected profile, with `pendingReveal` outstanding on its service.
	 * The request is handed over the way the real service hands it over: once, to whoever asks
	 * first. `requestReveal` puts a new one up and nudges the tree, standing in for a press of the
	 * database file page's button while the pane is already open.
	 */
	function createTree({ pendingReveal, connected = true, profilesAbove = 0, grouped = false, previewFails = false, groupFails = false, connectFails = false, previewable = true, connectGate }: {
		pendingReveal?: string;
		connected?: boolean;
		profilesAbove?: number;
		// Put the connection's table inside a Tables group, the way a real schema holds its tables,
		// and give the table details.
		grouped?: boolean;
		// Make opening the table in the Data Explorer fail, as it does without a warehouse.
		previewFails?: boolean;
		// Make listing the Tables group fail, as it does when the session has expired.
		groupFails?: boolean;
		// Make connecting fail, as it does when signing in fails.
		connectFails?: boolean;
		// Whether the table can be opened in the Data Explorer.
		previewable?: boolean;
		// Hold connecting until this settles, as a browser sign-in does.
		connectGate?: Promise<void>;
	} = {}) {
		let pending: IDataConnectionRevealRequest | undefined = pendingReveal === undefined ? undefined : { profileId: pendingReveal };

		const flights = {
			nodeHandle: 7,
			name: 'flights',
			kind: 'table',
			hasGetChildren: false,
			hasPreview: previewable,
			hasDetails: grouped,
		};
		// Lists the Tables group, counted so a test can tell a failed load isn't tried again.
		const nodeGetChildren = vi.fn(async () => {
			if (groupFails) {
				throw new Error('Session expired.');
			}
			return [flights];
		});
		const instance = stubInterface<IDataConnectionInstance>({
			id: 'instance-1',
			profileId: profile.id,
			connectionHandle: stubInterface<IDataConnectionHandle>({
				handle: 1,
				getChildren: async () => grouped
					? [{ nodeHandle: 6, name: 'Tables', kind: 'group-tables', hasGetChildren: true, hasPreview: false, hasDetails: false }]
					: [flights],
				...(grouped ? {
					nodeGetChildren,
					nodeGetDetails: async () => ({ sections: [] }),
				} : {}),
			}),
		});

		// Connecting is what opening an entry does when it isn't live yet, which is the state the
		// database file page's button finds a saved connection in.
		let liveInstance = connected ? instance : undefined;
		const connect = vi.fn(async () => {
			await connectGate;
			if (connectFails) {
				throw new Error('Authentication failed.');
			}
			liveInstance = instance;
			onDidChangeInstances.fire([instance]);
			return instance;
		});
		const previewNode = vi.fn(async (_handle: IDataConnectionHandle, _nodeHandle: number) => {
			if (previewFails) {
				throw new Error('No active warehouse selected in the current session.');
			}
			return 'dataset-1';
		});
		const disconnectWhenUnused = vi.fn();
		const notifyError = vi.fn();

		// The profile to reveal sits last, so a tree laid out shorter than its rows has to scroll
		// to bring it into view.
		const filler = Array.from({ length: profilesAbove },
			(_, index) => createProfile({ id: `filler-${index}` }));

		// Where a revealed node's details open. The editor would own the input it is handed; with no
		// editor here, the test's store does.
		const openEditor = vi.fn(async (input: IDisposable) => {
			ctx.disposables.add(input);
			return undefined;
		});
		// openEditor is overloaded for every kind of input; the tree only ever passes an EditorInput,
		// so the one-signature mock stands in for all of them.
		const editorService = stubInterface<IEditorService>({ editors: [], activeEditor: undefined, openEditor: openEditor as unknown as IEditorService['openEditor'] });

		const service = stubInterface<IPositronDataConnectionsService>({
			onDidChangeProfiles: Event.None,
			onDidChangeInstances: onDidChangeInstances.event,
			onDidChangeDiscoveredProfiles: Event.None,
			onDidRequestRevealConnection: onDidRequestRevealConnection.event,
			onDidRequestRefresh: Event.None,
			takePendingRevealConnection: () => {
				const taken = pending;
				pending = undefined;
				return taken;
			},
			// These tests are about revealing a whole connection; no row-level reveal is
			// outstanding, but the tree still takes one on construction.
			isActiveNodeOpener: () => true,
			onDidChangeNodeOpeners: Event.None,
			onDidRequestReveal: Event.None,
			takePendingReveal: () => undefined,
			getAllProfiles: () => [...filler, profile],
			getInstanceForProfile: (profileId: string) => profileId === profile.id ? liveInstance : undefined,
			connect,
			previewNode,
			cancelDisconnectWhenUnused: vi.fn(),
			disconnectWhenUnused,
		});

		const tree = new DataConnectionsTreeInstance(service, new TestConfigurationService({
			'workbench.tree.indent': 16,
			'dataConnections.tree.indent': 0,
		}), stubInterface<INotificationService>({ error: notifyError }), hoverService, editorService);
		ctx.disposables.add(tree);

		// The tree asks the view rendering it to take keyboard focus, which is the part of a reveal
		// that puts the arrow keys on the revealed row. Counted here because there is no view.
		let focusRequests = 0;
		ctx.disposables.add(tree.onDidRequestFocus(() => focusRequests++));

		return {
			tree,
			connect,
			previewNode,
			disconnectWhenUnused,
			notifyError,
			nodeGetChildren,
			openEditor,
			focusRequested: () => focusRequests > 0,
			requestReveal: (profileId: string, options?: IDataConnectionRevealOptions) => {
				pending = { profileId, ...options };
				onDidRequestRevealConnection.fire();
			},
		};
	}

	/** Waits for the connection to be open, selected, under the cursor, and holding focus. */
	async function expectRevealed(
		{ tree, focusRequested }: { tree: DataConnectionsTreeInstance; focusRequested: () => boolean }
	) {
		await vi.waitFor(() => expect({
			expanded: tree.isExpanded(ENTRY_ID),
			selected: tree.getSelectedNode()?.id,
			cursor: tree.focusedId,
			focusRequested: focusRequested(),
		}).toEqual({
			expanded: true,
			selected: ENTRY_ID,
			cursor: ENTRY_ID,
			focusRequested: true,
		}));
	}

	it('takes a reveal request outstanding when the tree is built', async () => {
		// The pane is opened first and its tree is built a moment later, so a request made in
		// between has nothing listening for it; the tree has to pick it up on the way up.
		const revealed = createTree({ pendingReveal: 'conn-1' });

		await expectRevealed(revealed);
	});

	it('reveals a connection requested while the tree is alive', async () => {
		const revealed = createTree();
		await revealed.tree.refresh();
		expect(revealed.tree.isExpanded(ENTRY_ID)).toBe(false);

		revealed.requestReveal('conn-1');

		await expectRevealed(revealed);
	});

	it('walks a path down through a group, and opens the node\'s details, when a breadcrumb asks', async () => {
		const revealed = createTree({ grouped: true });
		await revealed.tree.refresh();

		revealed.requestReveal('conn-1', {
			nodePath: [JSON.stringify(['group-tables', 'Tables']), JSON.stringify(['table', 'flights'])],
			openDetails: true,
			preserveFocus: true,
		});

		await vi.waitFor(() => expect(revealed.openEditor).toHaveBeenCalled());
		const selected = revealed.tree.getSelectedNode()?.data;
		expect(selected?.kind === 'dto' ? selected.dto.name : undefined).toBe('flights');
		// The breadcrumb's editor keeps focus.
		expect(revealed.focusRequested()).toBe(false);
	});

	it('finds a node inside a group its path leaves out, and takes focus when not asked to leave it', async () => {
		const revealed = createTree({ grouped: true });
		await revealed.tree.refresh();

		revealed.requestReveal('conn-1', { nodePath: [JSON.stringify(['table', 'flights'])] });

		await vi.waitFor(() => {
			const selected = revealed.tree.getSelectedNode()?.data;
			expect(selected?.kind === 'dto' ? selected.dto.name : undefined).toBe('flights');
		});
		expect(revealed.focusRequested()).toBe(true);
	});

	it('stops at the deepest node it can still find when the path no longer matches', async () => {
		const revealed = createTree({ grouped: true });
		await revealed.tree.refresh();

		revealed.requestReveal('conn-1', { nodePath: [JSON.stringify(['table', 'dropped_since'])] });

		// Nothing below the connection matches, so the connection is where it lands; the Tables
		// group, opened only to look, is closed again.
		await expectRevealed(revealed);
		expect(revealed.tree.visibleNodes.some(visible =>
			visible.node.data.kind === 'dto' && visible.node.data.dto.name === 'flights')).toBe(false);
	});

	// The path a details editor records for the table: every row on the way, group rows included.
	const FLIGHTS_PATH = [JSON.stringify(['group-tables', 'Tables']), JSON.stringify(['table', 'flights'])];

	it('opens a node in the Data Explorer for a details editor without changing what the tree shows', async () => {
		const revealed = createTree({ grouped: true });
		await revealed.tree.refresh();
		const rowsBefore = revealed.tree.visibleNodes.map(visible => visible.node.id);

		await revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights');

		// The connection was already open, so its use is left as it was.
		expect({
			previewed: revealed.previewNode.mock.calls.map(call => call[1]),
			rows: revealed.tree.visibleNodes.map(visible => visible.node.id),
			expanded: revealed.tree.isExpanded(ENTRY_ID),
			selected: revealed.tree.getSelectedNode()?.id,
			focusRequested: revealed.focusRequested(),
			handedOver: revealed.disconnectWhenUnused.mock.calls.length,
		}).toEqual({ previewed: [7], rows: rowsBefore, expanded: false, selected: undefined, focusRequested: false, handedOver: 0 });
	});

	it('connects a closed connection to open a node, and hands it over to close again when the preview fails', async () => {
		const revealed = createTree({ grouped: true, connected: false, previewFails: true });
		await revealed.tree.refresh();

		await revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights');

		// The tree holds open only a connection it shows, so the one opened to find the node is
		// handed over: with the preview failed, nothing is using it.
		expect({
			connected: revealed.connect.mock.calls.length,
			reported: revealed.notifyError.mock.calls.map(call => call[0]),
			handedOver: revealed.disconnectWhenUnused.mock.calls,
			expanded: revealed.tree.isExpanded(ENTRY_ID),
		}).toEqual({
			connected: 1,
			reported: [`Could not open 'flights' in the Data Explorer: No active warehouse selected in the current session.`],
			handedOver: [['conn-1']],
			expanded: false,
		});
	});

	it('says so when the path no longer reaches the node, and opens nothing', async () => {
		const revealed = createTree({ grouped: true });
		await revealed.tree.refresh();

		await revealed.tree.openInDataExplorer('conn-1', [JSON.stringify(['table', 'dropped_since'])], 'dropped_since');

		expect({
			previewed: revealed.previewNode.mock.calls.length,
			reported: revealed.notifyError.mock.calls.map(call => call[0]),
			expanded: revealed.tree.isExpanded(ENTRY_ID),
		}).toEqual({
			previewed: 0,
			reported: [`Could not open 'dropped_since' in the Data Explorer: it is no longer in its connection.`],
			expanded: false,
		});
	});

	it('reports a load that fails on the way as the reason, leaving no error on a row the user hasn\'t opened', async () => {
		const revealed = createTree({ grouped: true, groupFails: true });
		await revealed.tree.refresh();
		// The tree logs a failed fetch; keep that out of the test output.
		vi.spyOn(console, 'error').mockImplementation(() => { });

		await revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights');

		// Opening the connection afterwards shows its Tables group as it was before: the failure
		// was reported against the node, so the row carries none of it.
		await revealed.tree.expand(ENTRY_ID);
		const tables = revealed.tree.visibleNodes.find(visible => visible.node.data.kind === 'dto' && visible.node.data.dto.name === 'Tables');
		expect({
			reported: revealed.notifyError.mock.calls.map(call => call[0]),
			tablesError: tables === undefined ? 'missing' : revealed.tree.getError(tables.node.id),
		}).toEqual({ reported: [`Could not open 'flights' in the Data Explorer: Session expired.`], tablesError: undefined });
	});

	it('says so when the node is still there but can no longer be previewed', async () => {
		const revealed = createTree({ grouped: true, previewable: false });
		await revealed.tree.refresh();

		await revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights');

		expect({
			previewed: revealed.previewNode.mock.calls.length,
			reported: revealed.notifyError.mock.calls.map(call => call[0]),
		}).toEqual({ previewed: 0, reported: [`Could not open 'flights' in the Data Explorer: it can no longer be previewed.`] });
	});

	it('leaves the connection to the tree when its entry is expanded while the node is opening', async () => {
		let signIn!: () => void;
		const revealed = createTree({ grouped: true, connected: false, connectGate: new Promise<void>(resolve => { signIn = resolve; }) });
		await revealed.tree.refresh();

		// The user opens the connection while the open is still signing in to it.
		const opening = revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights');
		await vi.waitFor(() => expect(revealed.connect).toHaveBeenCalled());
		const expanding = revealed.tree.expand(ENTRY_ID);
		signIn();
		await Promise.all([opening, expanding]);

		// The tree now shows what the connection holds, so it isn't handed over to close.
		expect({
			previewed: revealed.previewNode.mock.calls.map(call => call[1]),
			connected: revealed.connect.mock.calls.length,
			expanded: revealed.tree.isExpanded(ENTRY_ID),
			handedOver: revealed.disconnectWhenUnused.mock.calls.length,
		}).toEqual({ previewed: [7], connected: 1, expanded: true, handedOver: 0 });
	});

	it('tries a connection that fails to open once', async () => {
		const revealed = createTree({ grouped: true, connected: false, connectFails: true });
		await revealed.tree.refresh();
		vi.spyOn(console, 'error').mockImplementation(() => { });

		await revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights');

		expect({
			connected: revealed.connect.mock.calls.length,
			reported: revealed.notifyError.mock.calls.map(call => call[0]),
		}).toEqual({ connected: 1, reported: [`Could not open 'flights' in the Data Explorer: Authentication failed.`] });
	});

	it('opens two nodes at once without either disturbing the other', async () => {
		const revealed = createTree({ grouped: true });
		await revealed.tree.refresh();

		await Promise.all([
			revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights'),
			revealed.tree.openInDataExplorer('conn-1', FLIGHTS_PATH, 'flights'),
		]);

		expect({
			previewed: revealed.previewNode.mock.calls.map(call => call[1]),
			expanded: revealed.tree.isExpanded(ENTRY_ID),
		}).toEqual({ previewed: [7, 7], expanded: false });
	});

	it('reveals as far as a failed load, leaving that row collapsed with its error, and reports it once', async () => {
		const revealed = createTree({ grouped: true, groupFails: true });
		await revealed.tree.refresh();
		vi.spyOn(console, 'error').mockImplementation(() => { });

		revealed.requestReveal('conn-1', { nodePath: FLIGHTS_PATH });

		await vi.waitFor(() => expect(revealed.notifyError).toHaveBeenCalled());
		const selected = revealed.tree.getSelectedNode();
		expect({
			selected: selected?.data.kind === 'dto' ? selected.data.dto.name : undefined,
			expanded: selected === undefined ? undefined : revealed.tree.isExpanded(selected.id),
			showsError: selected === undefined ? undefined : revealed.tree.getError(selected.id) !== undefined,
			listed: revealed.nodeGetChildren.mock.calls.length,
			reported: revealed.notifyError.mock.calls.map(call => call[0]),
		}).toEqual({
			selected: 'Tables',
			expanded: false,
			showsError: true,
			listed: 1,
			reported: [`Could not expand 'Tables': Session expired.`],
		});
	});

	it('connects a connection that is not live when it is revealed', async () => {
		// The state the page's Open Data Connection button finds a saved connection in: known, but
		// not open. Opening the entry is what connects it, which is what makes its tables browsable.
		const revealed = createTree({ connected: false, pendingReveal: 'conn-1' });

		await expectRevealed(revealed);

		expect(revealed.connect).toHaveBeenCalledWith('conn-1');
		expect(revealed.tree.visibleNodes.some(visible =>
			visible.node.data.kind === 'dto' && visible.node.data.dto.name === 'flights')).toBe(true);
	});

	it('scrolls the revealed connection into view once the tree has been laid out', async () => {
		// A reveal lands while the pane is still coming up, so the tree has no viewport to scroll
		// within yet. The scroll has to wait for one rather than being dropped -- or, worse, being
		// computed against a zero height, which scrolls the rows off the top.
		const revealed = createTree({ pendingReveal: 'conn-1', profilesAbove: 30 });
		await expectRevealed(revealed);
		expect(revealed.tree.verticalScrollOffset).toBe(0);

		await revealed.tree.setSize(300, 100);

		await vi.waitFor(() => expect(revealed.tree.verticalScrollOffset).toBeGreaterThan(0));
	});
});

// A row that goes away while it holds the keyboard focus (hidden or removed from its own actions
// menu, which hands focus back to the row as it closes) would otherwise take the focus with it,
// leaving nothing focused. The next quick input then has nowhere to return focus to.
describe('DataConnectionsTreeInstance focus when a row goes away', () => {
	const ctx = createLightTestContainer().build();

	const first = createProfile({ id: 'conn-1', connectionName: 'First' });
	const second = createProfile({ id: 'conn-2', connectionName: 'Second' });
	const onDidChangeProfiles = new Emitter<IDataConnectionProfile[]>();

	function createTree() {
		let profiles = [first, second];
		const service = stubInterface<IPositronDataConnectionsService>({
			onDidChangeProfiles: onDidChangeProfiles.event,
			onDidChangeInstances: Event.None,
			onDidChangeDiscoveredProfiles: Event.None,
			onDidRequestRevealConnection: Event.None,
			takePendingRevealConnection: () => undefined,
			isActiveNodeOpener: () => true,
			onDidChangeNodeOpeners: Event.None,
			onDidRequestReveal: Event.None,
			takePendingReveal: () => undefined,
			onDidRequestRefresh: Event.None,
			getAllProfiles: () => profiles,
			getInstanceForProfile: () => undefined,
		});
		const tree = new DataConnectionsTreeInstance(service, new TestConfigurationService({
			'workbench.tree.indent': 16,
			'dataConnections.tree.indent': 0,
		}), stubInterface<INotificationService>(), hoverService, stubInterface<IEditorService>());
		ctx.disposables.add(tree);

		// Counted here because there is no view to answer the request.
		let focusRequests = 0;
		ctx.disposables.add(tree.onDidRequestFocus(() => focusRequests++));

		const setProfiles = (next: IDataConnectionProfile[]) => {
			profiles = next;
			onDidChangeProfiles.fire(next);
		};
		return { tree, setProfiles, focusRequests: () => focusRequests };
	}

	it('keeps the focus in the tree when a row goes away while the tree has it', async () => {
		const { tree, setProfiles, focusRequests } = createTree();
		await tree.refresh();
		tree.setFocused(true);

		setProfiles([second]);

		expect(focusRequests()).toBe(1);
	});

	it('leaves the focus alone when the tree does not have it', async () => {
		const { tree, setProfiles, focusRequests } = createTree();
		await tree.refresh();

		setProfiles([second]);

		expect(focusRequests()).toBe(0);
	});

	it('leaves the focus alone when no row goes away', async () => {
		const { tree, setProfiles, focusRequests } = createTree();
		await tree.refresh();
		tree.setFocused(true);

		setProfiles([first, second, createProfile({ id: 'conn-3', connectionName: 'Third' })]);

		expect(focusRequests()).toBe(0);
	});
});

// A connection an R session opened, shown by the real Data Connections service: always live, and
// closed only by an explicit Disconnect.
describe('DataConnectionsTreeInstance runtime rows', () => {
	const ctx = createLightTestContainer()
		.stub(IWorkspaceContextService, { getWorkbenchState: () => WorkbenchState.FOLDER })
		.stub(IExtensionService, new NullExtensionService())
		.stub(ILogService, new NullLogService())
		.stub(IViewsService, { openView: async () => null })
		.stub(IEditorService, { onDidCloseEditor: Event.None, findEditors: () => [] })
		.stub(ISecretStorageService, new TestSecretStorageService())
		.build();

	const PROFILE_ID = discoveredProfileId('runtime-r', 's1:c1');
	const ENTRY_ID = `entry:${PROFILE_ID}`;

	/**
	 * Builds the real service with a runtime driver holding one live connection, connects it as the
	 * bridge does, and builds a tree over the service.
	 */
	async function createRuntimeTree() {
		const storageService = ctx.disposables.add(new TestStorageService());
		ctx.instantiationService.stub(IStorageService, storageService);
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronDataConnectionsService));

		const getChildren = vi.fn(async (): Promise<IDataConnectionNodeDTO[]> => [{
			nodeHandle: 7, name: 'mtcars', kind: 'table', hasGetChildren: false, hasPreview: true, hasDetails: false,
		}]);
		const handle = stubInterface<IDataConnectionHandle>({
			handle: -1,
			getChildren,
			disconnect: vi.fn(async () => { }),
			release: vi.fn(),
			releaseNodes: vi.fn(),
			isConnected: async () => true,
		});
		service.driverManager.registerDriver(stubInterface<IDataConnectionDriver>({
			id: 'runtime-r',
			metadata: {
				id: 'runtime-r',
				name: 'R Session',
				description: '',
				iconSvg: '',
				supportedLanguageIds: [],
				mechanisms: [{ id: 'live', label: 'Live', description: '', parameters: [] }],
			},
			discoverConnections: async () => [{
				id: 's1:c1', name: 'mtcars.sqlite', description: 'R 4.5.1', mechanismId: 'live', parameterValues: { connectionId: 's1:c1' },
			}],
			connect: async () => handle,
		}));
		await vi.waitFor(() => expect(service.getDiscoveredProfiles().map(profile => profile.id)).toEqual([PROFILE_ID]));
		await service.connect(PROFILE_ID);

		const tree = ctx.disposables.add(new DataConnectionsTreeInstance(
			service,
			new TestConfigurationService({ 'workbench.tree.indent': 16, 'dataConnections.tree.indent': 0 }),
			stubInterface<INotificationService>({ error: vi.fn() }),
			hoverService,
			stubInterface<IEditorService>(),
		));
		await tree.refresh();
		return { service, tree, handle, getChildren };
	}

	it('reloads a loaded runtime row on a refresh request', async () => {
		const { service, tree, getChildren } = await createRuntimeTree();
		await tree.expand(ENTRY_ID);
		expect(getChildren).toHaveBeenCalledTimes(1);

		service.requestRefresh(PROFILE_ID);

		await vi.waitFor(() => expect(getChildren).toHaveBeenCalledTimes(2));
		expect(tree.isExpanded(ENTRY_ID)).toBe(true);
	});

	// The fetch in flight may have read the contents from before the change, so the request waits
	// for it and then reloads, rather than being dropped (first load) or joined (reload).
	it.each([
		['its first load', 0, 2],
		['a reload', 1, 3],
	])('reloads a runtime row whose refresh request arrived during %s', async (_label, reloadsFirst, expectedFetches) => {
		const { service, tree, getChildren } = await createRuntimeTree();
		if (reloadsFirst) {
			await tree.expand(ENTRY_ID);
		}
		const fetchAnswered = new DeferredPromise<void>();
		const fetchAsked = new DeferredPromise<void>();
		getChildren.mockImplementationOnce(async () => {
			fetchAsked.complete();
			await fetchAnswered.p;
			return [];
		});
		const load = reloadsFirst ? tree.reload(ENTRY_ID) : tree.expand(ENTRY_ID);
		await fetchAsked.p;

		service.requestRefresh(PROFILE_ID);
		fetchAnswered.complete();
		await load;

		await vi.waitFor(() => expect(getChildren).toHaveBeenCalledTimes(expectedFetches));
		await vi.waitFor(() => expect(tree.getLoadedChildren(ENTRY_ID)?.map(node => node.data.kind === 'dto' && node.data.dto.name)).toEqual(['mtcars']));
	});

	// A collapsed runtime row stays connected and keeps its subtree, so without this the subtree
	// would stay stale until the session ends.
	it('a refresh request drops a collapsed runtime row\'s children', async () => {
		const { service, tree, getChildren } = await createRuntimeTree();
		await tree.expand(ENTRY_ID);
		tree.collapse(ENTRY_ID);

		service.requestRefresh(PROFILE_ID);
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(getChildren).toHaveBeenCalledTimes(1);

		await tree.expand(ENTRY_ID);
		expect(getChildren).toHaveBeenCalledTimes(2);
	});

	it('collapsing a runtime row keeps it connected', async () => {
		const { service, tree, handle } = await createRuntimeTree();
		await tree.expand(ENTRY_ID);

		tree.collapse(ENTRY_ID);
		await new Promise(resolve => setTimeout(resolve, 0));

		expect({
			connected: service.getInstanceForProfile(PROFILE_ID) !== undefined,
			disconnects: vi.mocked(handle.disconnect).mock.calls.length,
		}).toEqual({ connected: true, disconnects: 0 });
	});
});
