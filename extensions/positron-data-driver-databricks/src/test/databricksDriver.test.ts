/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as positron from 'positron';
import { DatabricksConnection, DatabricksConnectionConfig } from '../databricksConnection.js';
import {
	connectionOptions,
	DatabricksClient,
	DatabricksSdkClientFactory,
	defaultClientFactory,
	IDatabricksOperation,
	IDatabricksSdkClient,
	IDatabricksSession,
} from '../databricksClient.js';
import { DBSQLClient } from '@databricks/sql';
import { createCatalogNode, createSchemaNode } from '../databricksNodes.js';
import { formatFileSize } from '../fileSize.js';
import { databricksDisplayType, parseDescribeRows } from '../databricksSql.js';
import { databricksConnectionLanguageIds, databricksWorkbenchGgsqlCode, ggsqlAddsDatabricksToken, generateConnectionCode, parseDatabricksHost, parseDatabricksHttpPath, validateRequired } from '../databricksDriver.js';

// Default config for tests -- not used to connect, just to construct.
const TEST_CONFIG: DatabricksConnectionConfig = {
	host: 'dbc-a1b2c3d4.cloud.databricks.com',
	httpPath: '/sql/1.0/warehouses/abc123',
	authType: 'pat',
	token: 'dapi-test-token',
};

// A no-op Data Explorer host: these tests exercise schema browsing, not previewing, and a real
// handler would register a Data Explorer provider that collides with the activated extension's. One
// object satisfies both the connection's host interface and the node-builder's preview-host interface.
const noopHost = {
	previewObject: async () => 'noop-dataset',
	previewColumn: async () => 'noop-dataset',
	previewQuery: async () => 'noop-dataset',
	openTableView: async () => { },
	openColumnView: async () => { },
	openQueryView: async () => { },
	closeTableView: () => { },
};

// Creates a mock DatabricksClient with configurable query results. `relations` answers the metadata
// listing the Tables and Views groups use, in the JDBC getTables shape.
function createMockClient(queryHandler?: (sql: string) => { rows: any[] }, relations: any[] = []): any {
	const defaultHandler = () => ({ rows: [] });
	const handler = queryHandler || defaultHandler;
	return {
		connect: async () => { },
		query: async (sql: string) => handler(sql),
		listTables: async () => ({ rows: relations }),
		end: async () => { },
	};
}

// A row in the JDBC getTables shape, as the metadata API returns it.
function relationRow(schema: string, name: string, type: string): Record<string, unknown> {
	return { TABLE_CAT: 'main', TABLE_SCHEM: schema, TABLE_NAME: name, TABLE_TYPE: type };
}

// Injects a mock client into a DatabricksConnection, bypassing the real SDK client.
function createTestConnection(mockClient: any): DatabricksConnection {
	const conn = new DatabricksConnection(TEST_CONFIG, noopHost);
	// eslint-disable-next-line local/code-no-any-casts
	(conn as any)._client = mockClient;
	return conn;
}

// Expands the connection's single Catalogs group to its catalog nodes.
async function catalogsOf(conn: DatabricksConnection): Promise<positron.DataConnectionNode[]> {
	const [catalogsGroup] = await conn.getChildren();
	return catalogsGroup.getChildren!();
}

// Expands a catalog node to its Schemas group children (schema nodes).
async function schemasOf(catalogNode: positron.DataConnectionNode): Promise<positron.DataConnectionNode[]> {
	const [schemasGroup] = await catalogNode.getChildren!();
	return schemasGroup.getChildren!();
}

// Expands a schema node to the children of the group of the given kind.
async function groupChildren(schemaNode: positron.DataConnectionNode, kind: positron.DataConnectionNodeKind): Promise<positron.DataConnectionNode[]> {
	const groups = await schemaNode.getChildren!();
	return groups.find(g => g.kind === kind)!.getChildren!();
}

// Expands a table or view node to its Columns group children (field nodes).
async function columnsOf(relationNode: positron.DataConnectionNode): Promise<positron.DataConnectionNode[]> {
	const groups = await relationNode.getChildren!();
	const columnsGroup = groups.find(g => g.kind === positron.DataConnectionNodeKind.GroupColumns)!;
	return columnsGroup.getChildren!();
}

suite('Databricks Driver Tests', () => {

	// --- Connection lifecycle ---

	test('connect and disconnect', async () => {
		const mock = createMockClient((sql) => {
			if (sql === 'SELECT 1') {
				return { rows: [{ '1': 1 }] };
			}
			return { rows: [] };
		});
		const conn = createTestConnection(mock);

		assert.strictEqual(await conn.isConnected(), true);
		await conn.disconnect();
		assert.strictEqual(await conn.isConnected(), false);
	});

	test('disconnect is idempotent', async () => {
		const conn = createTestConnection(createMockClient());

		await conn.disconnect();
		await conn.disconnect();
		assert.strictEqual(await conn.isConnected(), false);
	});

	test('connect failure throws', async () => {
		const conn = new DatabricksConnection(TEST_CONFIG, noopHost);
		// eslint-disable-next-line local/code-no-any-casts
		(conn as any)._client = {
			connect: async () => { throw new Error('Invalid access token'); },
		};

		await assert.rejects(
			() => conn.connect(),
			/Failed to connect to Databricks workspace/
		);
		// After failed connect, isConnected should return false.
		assert.strictEqual(await conn.isConnected(), false);
	});

	test('connect on already-disconnected connection throws', async () => {
		const conn = createTestConnection(createMockClient());
		await conn.disconnect();

		await assert.rejects(
			() => conn.connect(),
			/disconnected/
		);
	});

	test('isReadOnly returns false', async () => {
		const conn = createTestConnection(createMockClient());
		assert.strictEqual(await conn.isReadOnly(), false);
		await conn.disconnect();
	});

	// --- Schema browsing ---

	test('getChildren returns a single Catalogs group node', async () => {
		const conn = createTestConnection(createMockClient());
		const children = await conn.getChildren();

		assert.strictEqual(children.length, 1);
		assert.strictEqual(children[0].name, 'Catalogs');
		assert.strictEqual(children[0].kind, positron.DataConnectionNodeKind.GroupCatalogs);
		await conn.disconnect();
	});

	test('Catalogs group expands to sorted catalog nodes via SHOW CATALOGS', async () => {
		const mock = createMockClient((sql) => {
			if (/SHOW CATALOGS/.test(sql)) {
				return { rows: [{ catalog: 'samples' }, { catalog: 'hive_metastore' }, { catalog: 'main' }] };
			}
			return { rows: [] };
		});
		const conn = createTestConnection(mock);

		const catalogs = await catalogsOf(conn);
		assert.deepStrictEqual(catalogs.map(c => c.name), ['hive_metastore', 'main', 'samples']);
		assert.deepStrictEqual(catalogs.map(c => c.kind), Array(3).fill(positron.DataConnectionNodeKind.Catalog));
		await conn.disconnect();
	});

	test('catalog node expands to schema nodes via SHOW SCHEMAS', async () => {
		const mock = createMockClient((sql) => {
			if (/SHOW SCHEMAS IN `main`/.test(sql)) {
				return { rows: [{ databaseName: 'sales' }, { databaseName: 'default' }] };
			}
			return { rows: [] };
		});
		const catalogNode = createCatalogNode(mock, noopHost, 'main');

		const schemas = await schemasOf(catalogNode);
		assert.deepStrictEqual(schemas.map(s => s.name), ['default', 'sales']);
		assert.deepStrictEqual(schemas.map(s => s.kind), [positron.DataConnectionNodeKind.Schema, positron.DataConnectionNodeKind.Schema]);
	});

	test('SHOW SCHEMAS is read through its column aliases across versions', async () => {
		// Open-source Spark reports the schema name as `namespace` rather than `databaseName`; the
		// tree must still show names rather than a row of "undefined".
		const mock = createMockClient((sql) => {
			if (/SHOW SCHEMAS/.test(sql)) {
				return { rows: [{ namespace: 'bronze' }, { namespace: 'silver' }] };
			}
			return { rows: [] };
		});

		const schemas = await schemasOf(createCatalogNode(mock, noopHost, 'main'));
		assert.deepStrictEqual(schemas.map(s => s.name), ['bronze', 'silver']);
	});

	test('schema getChildren returns Tables, Views, Metric Views, and Volumes groups', async () => {
		const schemaNode = createSchemaNode(createMockClient(), noopHost, 'main', 'sales');
		const groups = await schemaNode.getChildren!();

		assert.deepStrictEqual(groups.map(g => g.name), ['Tables', 'Views', 'Metric Views', 'Volumes']);
		assert.deepStrictEqual(groups.map(g => g.kind), [
			positron.DataConnectionNodeKind.GroupTables,
			positron.DataConnectionNodeKind.GroupViews,
			positron.DataConnectionNodeKind.GroupSemanticViews,
			positron.DataConnectionNodeKind.GroupVolumes,
		]);
	});

	test('relations are split into Tables and Views by their reported type', async () => {
		const mock = createMockClient(undefined, [
			relationRow('sales', 'orders', 'TABLE'),
			relationRow('sales', 'orders_summary', 'VIEW'),
			relationRow('sales', 'customers', 'MANAGED'),
			relationRow('sales', 'daily_totals', 'MATERIALIZED VIEW'),
			relationRow('sales', 'events', 'STREAMING_TABLE'),
		]);
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');

		const tables = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupTables);
		const views = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupViews);
		// Managed and streaming tables are tables; anything the server calls a view is a view.
		assert.deepStrictEqual(tables.map(t => t.name), ['customers', 'events', 'orders']);
		assert.deepStrictEqual(tables.map(t => t.kind), Array(3).fill(positron.DataConnectionNodeKind.Table));
		assert.deepStrictEqual(views.map(v => v.name), ['daily_totals', 'orders_summary']);
		assert.deepStrictEqual(views.map(v => v.kind), Array(2).fill(positron.DataConnectionNodeKind.View));
	});

	test('a schema-pattern over-match from another schema is filtered out', async () => {
		// The metadata API treats the schema as a LIKE pattern, where '_' matches any character, so
		// listing `raw_data` can also return rows from `raw2data`.
		const mock = createMockClient(undefined, [
			relationRow('raw_data', 'orders', 'TABLE'),
			relationRow('raw2data', 'not_ours', 'TABLE'),
			// A server that reports no schema is kept: it cannot be an over-match, and dropping it
			// would empty the group.
			{ TABLE_NAME: 'unqualified', TABLE_TYPE: 'TABLE' },
		]);
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'raw_data');

		const tables = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupTables);
		assert.deepStrictEqual(tables.map(t => t.name), ['orders', 'unqualified']);
	});

	test('relations with no reported type all land under Tables', async () => {
		const mock = createMockClient(undefined, [{ TABLE_SCHEM: 'sales', TABLE_NAME: 'orders' }]);
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');

		const tables = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupTables);
		const views = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupViews);
		// Better to show an untyped relation as a table than to have it vanish from both groups.
		assert.deepStrictEqual(tables.map(t => t.name), ['orders']);
		assert.deepStrictEqual(views.map(v => v.name), []);
	});

	test('table Columns group returns field nodes with types', async () => {
		const mock = createMockClient((sql) => {
			if (/DESCRIBE TABLE `main`.`sales`.`orders`/.test(sql)) {
				return {
					rows: [
						{ col_name: 'id', data_type: 'bigint', comment: null },
						{ col_name: 'total', data_type: 'decimal(10,2)', comment: null },
						{ col_name: 'placed_at', data_type: 'timestamp', comment: null },
					],
				};
			}
			return { rows: [] };
		}, [relationRow('sales', 'orders', 'TABLE')]);
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const [orders] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupTables);

		const columns = await columnsOf(orders);
		assert.deepStrictEqual(
			columns.map(c => ({ name: c.name, dataType: c.dataType, kind: c.kind, isPrimaryKey: c.isPrimaryKey })),
			[
				{ name: 'id', dataType: 'bigint', kind: positron.DataConnectionNodeKind.Field, isPrimaryKey: false },
				{ name: 'total', dataType: 'decimal(10,2)', kind: positron.DataConnectionNodeKind.Field, isPrimaryKey: false },
				{ name: 'placed_at', dataType: 'timestamp', kind: positron.DataConnectionNodeKind.Field, isPrimaryKey: false },
			]);
	});

	test('table getChildren returns only a Columns group', async () => {
		const mock = createMockClient(undefined, [relationRow('sales', 'orders', 'TABLE')]);
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const [orders] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupTables);

		const groups = await orders.getChildren!();
		assert.deepStrictEqual(groups.map(g => g.name), ['Columns']);
	});

	// --- Metric views ---

	// A star-schema metric view's `DESCRIBE TABLE EXTENDED ... AS JSON` document, as captured from a
	// SQL warehouse (with the catalog, schema, and owner renamed).
	const LINEITEM_STAR_JSON = '{"table_name": "lineitem_star", "catalog_name": "cat", "namespace": ["sch"], "schema_name": "sch", "columns": [{"name": "Ship Mode", "type": {"name": "string", "collation": "UTF8_BINARY"}, "nullable": true}, {"name": "Customer Segment", "type": {"name": "string", "collation": "UTF8_BINARY"}, "nullable": true}, {"name": "Nation", "type": {"name": "string", "collation": "UTF8_BINARY"}, "nullable": true}, {"name": "Quantity", "type": {"name": "decimal", "precision": 28, "scale": 2}, "nullable": true, "is_measure": true}, {"name": "Net Revenue", "type": {"name": "decimal", "precision": 38, "scale": 4}, "nullable": true, "comment": "Extended price after discount", "is_measure": true}, {"name": "Distinct Customers", "type": {"name": "bigint"}, "nullable": false, "is_measure": true}], "owner": "owner@example.com", "created_time": "2026-11-17T06:36:37Z", "last_access": "UNKNOWN", "created_by": "Spark ", "type": "METRIC_VIEW", "comment": "Line items with order, customer, and nation joins", "view_text": "version: 1.1\\n\\nsource: samples.tpch.lineitem\\n\\njoins:\\n  - name: dim_orders\\n    source: samples.tpch.orders\\n    \\"on\\": source.l_orderkey = dim_orders.o_orderkey\\n    joins:\\n      - name: dim_customer\\n        source: samples.tpch.customer\\n        \\"on\\": dim_orders.o_custkey = dim_customer.c_custkey\\n        joins:\\n          - name: dim_nation\\n            source: samples.tpch.nation\\n            \\"on\\": dim_customer.c_nationkey = dim_nation.n_nationkey\\n\\ncomment: \\"Line items with order, customer, and nation joins\\"\\n\\ndimensions:\\n  - name: Ship Mode\\n    expr: l_shipmode\\n\\n  - name: Customer Segment\\n    expr: dim_orders.dim_customer.c_mktsegment\\n\\n  - name: Nation\\n    expr: dim_orders.dim_customer.dim_nation.n_name\\n\\nmeasures:\\n  - name: Quantity\\n    expr: SUM(l_quantity)\\n\\n  - name: Net Revenue\\n    expr: SUM(l_extendedprice * (1 - l_discount))\\n    comment: Extended price after discount\\n\\n  - name: Distinct Customers\\n    expr: COUNT(DISTINCT dim_orders.o_custkey)", "language": "YAML", "table_properties": {"metric_view.from.name": "samples.tpch.lineitem", "metric_view.from.type": "ASSET", "metric_view.joins": "[{\\"name\\":\\"dim_orders\\",\\"joins\\":[{\\"name\\":\\"dim_customer\\",\\"joins\\":[{\\"name\\":\\"dim_nation\\"}]}]}]", "metric_view.materialization.enabled": "false"}, "collation": "UTF8_BINARY"}';

	// A mock client for a schema holding one table, one view, and the metric view above, which the
	// metadata API reports as a plain VIEW and information_schema as a METRIC_VIEW.
	function metricViewClient(queries: string[] = []) {
		return createMockClient((sql) => {
			queries.push(sql);
			if (/information_schema\.tables/.test(sql)) {
				return { rows: [{ table_name: 'lineitem_star', table_owner: 'owner@example.com', comment: 'Line items', created: '2026-11-17T06:36:37Z' }] };
			}
			if (/^DESCRIBE TABLE EXTENDED `main`\.`sales`\.`lineitem_star` AS JSON$/.test(sql)) {
				return { rows: [{ json_metadata: LINEITEM_STAR_JSON }] };
			}
			return { rows: [] };
		}, [
			relationRow('sales', 'orders', 'TABLE'),
			relationRow('sales', 'orders_summary', 'VIEW'),
			relationRow('sales', 'lineitem_star', 'VIEW'),
		]);
	}

	test('metric views are listed under Metric Views and left out of Views', async () => {
		const queries: string[] = [];
		const schemaNode = createSchemaNode(metricViewClient(queries), noopHost, 'main', 'sales');
		const groups = await schemaNode.getChildren!();
		const views = await groups.find(g => g.kind === positron.DataConnectionNodeKind.GroupViews)!.getChildren!();
		const metricViews = await groups.find(g => g.kind === positron.DataConnectionNodeKind.GroupSemanticViews)!.getChildren!();

		assert.deepStrictEqual(views.map(v => v.name), ['orders_summary']);
		assert.deepStrictEqual(metricViews.map(v => [v.name, v.kind, v.path]), [
			['lineitem_star', positron.DataConnectionNodeKind.SemanticView, '`main`.`sales`.`lineitem_star`'],
		]);
		// One information_schema lookup serves both groups.
		assert.strictEqual(queries.filter(q => /information_schema\.tables/.test(q)).length, 1);
		assert.match(queries.find(q => /information_schema\.tables/.test(q))!, /FROM `main`\.information_schema\.tables WHERE table_catalog = 'main' AND table_schema = 'sales' AND table_type = 'METRIC_VIEW'/);
	});

	test('hive_metastore has no Metric Views group, keeps its views, and sends no information_schema query', async () => {
		const queries: string[] = [];
		const mock = createMockClient((sql) => {
			queries.push(sql);
			return { rows: [] };
		}, [relationRow('sales', 'orders_summary', 'VIEW')]);
		const schemaNode = createSchemaNode(mock, noopHost, 'hive_metastore', 'sales');

		assert.deepStrictEqual((await schemaNode.getChildren!()).map(g => g.kind), [
			positron.DataConnectionNodeKind.GroupTables,
			positron.DataConnectionNodeKind.GroupViews,
			positron.DataConnectionNodeKind.GroupVolumes,
		]);
		assert.deepStrictEqual((await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupViews)).map(v => v.name), ['orders_summary']);
		assert.deepStrictEqual(queries.filter(q => /information_schema/.test(q)), []);
	});

	test('a catalog with no information_schema has no metric views and keeps its views', async () => {
		const mock = createMockClient((sql) => {
			if (/information_schema/.test(sql)) {
				throw new Error('[TABLE_OR_VIEW_NOT_FOUND] The table or view `legacy`.`information_schema`.`tables` cannot be found');
			}
			return { rows: [] };
		}, [relationRow('sales', 'orders_summary', 'VIEW')]);
		const schemaNode = createSchemaNode(mock, noopHost, 'legacy', 'sales');

		assert.deepStrictEqual((await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupViews)).map(v => v.name), ['orders_summary']);
		assert.deepStrictEqual(await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupSemanticViews), []);
	});

	test('Views still lists its views when the metric views cannot be listed', async () => {
		const mock = createMockClient((sql) => {
			if (/information_schema\.tables/.test(sql)) {
				throw new Error('Query timed out');
			}
			return { rows: [] };
		}, [relationRow('sales', 'orders_summary', 'VIEW')]);
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const groups = await schemaNode.getChildren!();

		assert.deepStrictEqual((await groups.find(g => g.kind === positron.DataConnectionNodeKind.GroupViews)!.getChildren!()).map(v => v.name), ['orders_summary']);
		await assert.rejects(async () => groups.find(g => g.kind === positron.DataConnectionNodeKind.GroupSemanticViews)!.getChildren!(), /timed out/);
	});

	test('a metric view expands to Dimensions, Measures, and Joins from one DESCRIBE', async () => {
		const queries: string[] = [];
		const schemaNode = createSchemaNode(metricViewClient(queries), noopHost, 'main', 'sales');
		const [metricView] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupSemanticViews);

		const groups = await metricView.getChildren!();
		assert.deepStrictEqual(groups.map(g => [g.name, g.kind, g.childCount]), [
			['Dimensions', positron.DataConnectionNodeKind.GroupDimensions, 3],
			['Measures', positron.DataConnectionNodeKind.GroupMetrics, 3],
			['Joins', positron.DataConnectionNodeKind.GroupRelationships, 3],
		]);
		const [dimensions, measures, joins] = await Promise.all(groups.map(g => g.getChildren!()));
		assert.deepStrictEqual(dimensions.map(d => [d.name, d.kind, d.dataType]), [
			['Ship Mode', positron.DataConnectionNodeKind.Dimension, 'string'],
			['Customer Segment', positron.DataConnectionNodeKind.Dimension, 'string'],
			['Nation', positron.DataConnectionNodeKind.Dimension, 'string'],
		]);
		assert.deepStrictEqual(measures.map(m => [m.name, m.kind, m.dataType]), [
			['Quantity', positron.DataConnectionNodeKind.Metric, 'decimal(28,2)'],
			['Net Revenue', positron.DataConnectionNodeKind.Metric, 'decimal(38,4)'],
			['Distinct Customers', positron.DataConnectionNodeKind.Metric, 'bigint'],
		]);
		assert.deepStrictEqual(joins.map(j => [j.name, j.dataType, j.path]), [
			['dim_orders', 'samples.tpch.orders', '`samples`.`tpch`.`orders`'],
			['dim_customer', 'samples.tpch.customer', '`samples`.`tpch`.`customer`'],
			['dim_nation', 'samples.tpch.nation', '`samples`.`tpch`.`nation`'],
		]);

		// Clicking the metric view reuses the DESCRIBE its expansion ran.
		const details = await metricView.getDetails!();
		assert.deepStrictEqual(details.tabs!.map(t => t.title), ['Overview', 'Query', 'Definition']);
		assert.strictEqual(queries.filter(q => /^DESCRIBE TABLE EXTENDED/.test(q)).length, 1);
	});

	test('a metric view with no joins has no Joins group', async () => {
		const doc = JSON.parse(LINEITEM_STAR_JSON);
		doc.view_text = doc.view_text.replace(/joins:[\s\S]*?(?=\ncomment:)/, '');
		const mock = createMockClient((sql) => {
			if (/information_schema\.tables/.test(sql)) {
				return { rows: [{ table_name: 'single' }] };
			}
			if (/^DESCRIBE TABLE EXTENDED/.test(sql)) {
				return { rows: [{ json_metadata: JSON.stringify(doc) }] };
			}
			return { rows: [] };
		});
		const [metricView] = await groupChildren(createSchemaNode(mock, noopHost, 'main', 'sales'), positron.DataConnectionNodeKind.GroupSemanticViews);
		assert.deepStrictEqual((await metricView.getChildren!()).map(g => g.name), ['Dimensions', 'Measures']);
	});

	test('a metric view with no readable fields offers no query rather than SELECT *', async () => {
		const previewed: string[] = [];
		const mock = createMockClient((sql) => {
			if (/information_schema\.tables/.test(sql)) {
				return { rows: [{ table_name: 'broken' }] };
			}
			if (/^DESCRIBE TABLE EXTENDED `main`\.`sales`\.`broken` AS JSON$/.test(sql)) {
				// No columns, and a definition that does not parse: no dimension or measure can be read.
				return { rows: [{ json_metadata: JSON.stringify({ type: 'METRIC_VIEW', view_text: 'dimensions: [', columns: [] }) }] };
			}
			return { rows: [] };
		}, [relationRow('sales', 'broken', 'VIEW')]);
		const host = { ...noopHost, previewQuery: async (_client: unknown, _key: string[], query: string) => { previewed.push(query); return 'ds'; } };
		const [broken] = await groupChildren(createSchemaNode(mock, host, 'main', 'sales'), positron.DataConnectionNodeKind.GroupSemanticViews);

		await assert.rejects(async () => broken.preview!(), /No dimensions or measures could be read from metric view broken/);
		assert.deepStrictEqual(previewed, []);
		const queryTab = (await broken.getDetails!()).tabs!.find(t => t.title === 'Query')!;
		assert.deepStrictEqual(queryTab.sections.map(s => s.title), ['How to Query']);
	});

	test('metric view details show its source, members, a query, and its YAML', async () => {
		const schemaNode = createSchemaNode(metricViewClient(), noopHost, 'main', 'sales');
		const [metricView] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupSemanticViews);
		const details = await metricView.getDetails!();
		const [overview, query, definition] = details.tabs!;

		const properties = overview.sections.find(s => s.kind === 'properties') as positron.DataConnectionNodeDetailsPropertiesSection;
		assert.deepStrictEqual(properties.properties.find(p => p.name === 'Source'), { name: 'Source', value: 'samples.tpch.lineitem' });
		const measures = overview.sections.find(s => s.kind === 'group' && s.title === 'Measures') as positron.DataConnectionNodeDetailsGroupSection;
		const items = (measures.sections[0] as positron.DataConnectionNodeDetailsItemsSection).items;
		assert.deepStrictEqual(items.find(i => i.name === 'Net Revenue')!.code, 'SUM(l_extendedprice * (1 - l_discount))');

		const example = query.sections[0] as positron.DataConnectionNodeDetailsCodeSection;
		assert.match(example.code, /MEASURE\(`Net Revenue`\) AS `Net Revenue`/);
		assert.match(example.code, /FROM `main`\.`sales`\.`lineitem_star`/);

		const yaml = definition.sections[0] as positron.DataConnectionNodeDetailsCodeSection;
		assert.strictEqual(yaml.languageId, 'yaml');
		assert.match(yaml.code, /^version: 1\.1/);
	});

	test('a metric view opens an aggregate query in the Data Explorer, not SELECT *', async () => {
		const previews: Array<{ key: string[]; query: string; displayName: string }> = [];
		const host = { ...noopHost, previewQuery: async (_client: unknown, key: string[], query: string, displayName: string) => { previews.push({ key, query, displayName }); return 'dataset'; } };
		const schemaNode = createSchemaNode(metricViewClient(), host, 'main', 'sales');
		const [metricView] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupSemanticViews);
		assert.strictEqual(metricView.defaultAction, 'details');

		await metricView.preview!();
		const [, measuresGroup] = await metricView.getChildren!();
		const [quantity] = await measuresGroup.getChildren!();
		await quantity.preview!();

		assert.strictEqual(previews[0].query,
			'SELECT `Ship Mode`, `Customer Segment`, `Nation`, ' +
			'MEASURE(`Quantity`) AS `Quantity`, MEASURE(`Net Revenue`) AS `Net Revenue`, MEASURE(`Distinct Customers`) AS `Distinct Customers` ' +
			'FROM `main`.`sales`.`lineitem_star` GROUP BY ALL');
		assert.deepStrictEqual(previews[0].key, ['main', 'sales', 'lineitem_star']);
		assert.strictEqual(previews[1].query,
			'SELECT `Ship Mode`, `Customer Segment`, `Nation`, MEASURE(`Quantity`) AS `Quantity` FROM `main`.`sales`.`lineitem_star` GROUP BY ALL');
		assert.deepStrictEqual(previews[1].key, ['main', 'sales', 'lineitem_star', 'measure', 'Quantity']);
	});

	test('a dimension shows its expression and an example query', async () => {
		const schemaNode = createSchemaNode(metricViewClient(), noopHost, 'main', 'sales');
		const [metricView] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupSemanticViews);
		const [dimensionsGroup] = await metricView.getChildren!();
		const nation = (await dimensionsGroup.getChildren!()).find(d => d.name === 'Nation')!;
		const details = await nation.getDetails!();

		assert.strictEqual(details.description, 'Dimension');
		const codes = details.sections.filter(s => s.kind === 'code') as positron.DataConnectionNodeDetailsCodeSection[];
		assert.deepStrictEqual(codes.map(c => c.title), ['Expression', 'Example Query']);
		assert.strictEqual(codes[0].code, 'dim_orders.dim_customer.dim_nation.n_name');
		assert.match(codes[1].code, /GROUP BY ALL/);
	});

	// --- Details and paths ---

	test('catalog, schema, table, and volume nodes carry their paths', async () => {
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				return { rows: [{ volume_name: 'raw files' }] };
			}
			if (/^LIST /.test(sql)) {
				return { rows: [{ name: 'a.csv', size: 10 }, { name: 'dir/', size: 0 }] };
			}
			return { rows: [] };
		}, [relationRow('sales', 'orders', 'TABLE')]);
		const catalogNode = createCatalogNode(mock, noopHost, 'main');
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const [orders] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupTables);
		const [volume] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupVolumes);
		const files = await volume.getChildren!();

		assert.deepStrictEqual([catalogNode, schemaNode, orders, volume, ...files].map(n => n.path), [
			'`main`',
			'`main`.`sales`',
			'`main`.`sales`.`orders`',
			'/Volumes/main/sales/raw files',
			'/Volumes/main/sales/raw files/dir',
			'/Volumes/main/sales/raw files/a.csv',
		]);
	});

	test('catalog details list what DESCRIBE CATALOG reports', async () => {
		const mock = createMockClient((sql) => {
			if (/^DESCRIBE CATALOG EXTENDED `main`$/.test(sql)) {
				return {
					rows: [
						{ info_name: 'Catalog Name', info_value: 'main' },
						{ info_name: 'Comment', info_value: '' },
						{ info_name: 'Owner', info_value: 'data team' },
						{ info_name: 'Catalog Type', info_value: 'Regular' },
					],
				};
			}
			if (/catalog_tags/.test(sql)) {
				return { rows: [{ tag_name: 'tier', tag_value: 'gold' }] };
			}
			return { rows: [] };
		});
		const details = await createCatalogNode(mock, noopHost, 'main').getDetails!();

		assert.deepStrictEqual(details.sections, [
			{ kind: 'properties', title: undefined, properties: [{ name: 'Path', value: '`main`' }] },
			{ kind: 'properties', title: undefined, properties: [{ name: 'Owner', value: 'data team' }, { name: 'Catalog Type', value: 'Regular' }] },
			{ kind: 'properties', title: undefined, properties: [{ name: 'Tags', value: 'tier: gold' }] },
		]);
	});

	test('table details show the overview, commented columns, and properties', async () => {
		const describe = {
			table_name: 'orders', type: 'MANAGED', provider: 'delta', owner: 'ana', comment: 'All orders',
			created_time: '2026-01-02T03:04:05Z', clustering_columns: ['region'],
			columns: [{ name: 'id', type: { name: 'bigint' }, comment: 'Order id' }, { name: 'total', type: { name: 'decimal', precision: 10, scale: 2 } }],
			table_properties: { 'delta.minReaderVersion': '3', team: 'sales' },
		};
		const mock = createMockClient((sql) => {
			if (/^DESCRIBE TABLE EXTENDED `main`\.`sales`\.`orders` AS JSON$/.test(sql)) {
				return { rows: [{ json_metadata: JSON.stringify(describe) }] };
			}
			if (/^DESCRIBE DETAIL/.test(sql)) {
				return { rows: [{ sizeInBytes: 2048, numFiles: 3 }] };
			}
			// The tag views name the schema column `schema_name` (only information_schema.tables calls
			// it `table_schema`), so match the whole statement: a wrong column name gets no tags.
			if (sql === 'SELECT * FROM `main`.information_schema.table_tags WHERE catalog_name = \'main\' AND schema_name = \'sales\' AND table_name = \'orders\'') {
				return { rows: [{ tag_name: 'tier', tag_value: 'gold' }] };
			}
			if (sql === 'SELECT * FROM `main`.information_schema.column_tags WHERE catalog_name = \'main\' AND schema_name = \'sales\' AND table_name = \'orders\'') {
				return { rows: [{ column_name: 'id', tag_name: 'pii', tag_value: '' }] };
			}
			return { rows: [] };
		}, [relationRow('sales', 'orders', 'TABLE')]);
		const [orders] = await groupChildren(createSchemaNode(mock, noopHost, 'main', 'sales'), positron.DataConnectionNodeKind.GroupTables);
		const details = await orders.getDetails!();

		assert.strictEqual(details.description, 'Managed table');
		assert.deepStrictEqual(details.tabs!.map(t => t.title), ['Overview', 'Columns', 'Properties']);
		const overview = (details.tabs![0].sections[0] as positron.DataConnectionNodeDetailsPropertiesSection).properties;
		assert.deepStrictEqual(overview.filter(p => ['Type', 'Owner', 'Size', 'Files', 'Clustered By', 'Tags', 'Comment'].includes(p.name)), [
			{ name: 'Type', value: 'MANAGED' },
			{ name: 'Owner', value: 'ana' },
			{ name: 'Size', value: formatFileSize(2048) },
			{ name: 'Files', value: '3' },
			{ name: 'Clustered By', value: 'region' },
			{ name: 'Tags', value: 'tier: gold' },
			{ name: 'Comment', value: 'All orders' },
		]);
		assert.deepStrictEqual((details.tabs![1].sections[0] as positron.DataConnectionNodeDetailsItemsSection).items, [
			{ name: 'id', dataType: 'bigint', description: 'Order id | Tags: pii', kind: positron.DataConnectionNodeKind.Field },
			{ name: 'total', dataType: 'decimal(10,2)', description: undefined, kind: positron.DataConnectionNodeKind.Field },
		]);
		// Properties people set come before Delta's own.
		assert.deepStrictEqual((details.tabs![2].sections[0] as positron.DataConnectionNodeDetailsTableSection).rows, [
			['team', 'sales'],
			['delta.minReaderVersion', '3'],
		]);
	});

	test('table details fall back on the columns when DESCRIBE AS JSON is not supported', async () => {
		const mock = createMockClient((sql) => {
			if (/AS JSON$/.test(sql)) {
				throw new Error('[PARSE_SYNTAX_ERROR] Syntax error at or near \'AS\'');
			}
			if (/^DESCRIBE TABLE `hive_metastore`/.test(sql)) {
				return { rows: [{ col_name: 'id', data_type: 'int' }] };
			}
			return { rows: [] };
		}, [relationRow('sales', 'legacy', 'TABLE')]);
		const [legacy] = await groupChildren(createSchemaNode(mock, noopHost, 'hive_metastore', 'sales'), positron.DataConnectionNodeKind.GroupTables);
		const details = await legacy.getDetails!();

		assert.deepStrictEqual((details.tabs![1].sections[0] as positron.DataConnectionNodeDetailsItemsSection).items.map(i => [i.name, i.dataType]), [['id', 'int']]);
	});

	// --- Volumes ---

	test('Volumes group lists the schema volumes from information_schema', async () => {
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				// The lookup is a three-part table reference, which is allowed across catalogs.
				assert.match(sql, /FROM `main`\.information_schema\.volumes WHERE volume_schema = 'sales'/);
				return { rows: [{ volume_name: 'raw_files' }, { volume_name: 'images' }] };
			}
			return { rows: [] };
		});
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');

		const volumes = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupVolumes);
		assert.deepStrictEqual(volumes.map(v => v.name), ['images', 'raw_files']);
		assert.deepStrictEqual(volumes.map(v => v.kind), Array(2).fill(positron.DataConnectionNodeKind.Volume));
	});

	test('a catalog with no information_schema reports no volumes rather than an error', async () => {
		// hive_metastore has no information_schema, and no volumes either -- volumes are a Unity Catalog
		// concept -- so an empty group is the correct answer.
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				throw new Error('[TABLE_OR_VIEW_NOT_FOUND] The table or view `hive_metastore`.`information_schema`.`volumes` cannot be found');
			}
			return { rows: [] };
		});
		const schemaNode = createSchemaNode(mock, noopHost, 'hive_metastore', 'default');

		const volumes = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupVolumes);
		assert.deepStrictEqual(volumes, []);
	});

	test('a volumes lookup that fails for any other reason surfaces the error', async () => {
		// A permission denial means the volumes may well exist; reporting an empty group would be a wrong
		// answer dressed up as an empty one.
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				throw new Error('[INSUFFICIENT_PERMISSIONS] User does not have SELECT on volumes');
			}
			return { rows: [] };
		});
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const volumesGroup = (await schemaNode.getChildren!())
			.find(g => g.kind === positron.DataConnectionNodeKind.GroupVolumes)!;

		await assert.rejects(() => volumesGroup.getChildren!() as Promise<unknown>, /INSUFFICIENT_PERMISSIONS/);
	});

	test('a volume expands to its files and directories, directories first', async () => {
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				return { rows: [{ volume_name: 'raw_files' }] };
			}
			if (/^LIST '\/Volumes\/main\/sales\/raw_files'$/.test(sql)) {
				return {
					rows: [
						{ path: 'dbfs:/Volumes/main/sales/raw_files/orders.parquet', name: 'orders.parquet', size: 2048 },
						{ path: 'dbfs:/Volumes/main/sales/raw_files/archive/', name: 'archive/', size: 0 },
						{ path: 'dbfs:/Volumes/main/sales/raw_files/logo.png', name: 'logo.png', size: 512 },
					],
				};
			}
			return { rows: [] };
		});
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const [volume] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupVolumes);

		const contents = await volume.getChildren!();
		assert.deepStrictEqual(
			contents.map(node => ({ name: node.name, kind: node.kind, dataType: node.dataType })),
			[
				{ name: 'archive', kind: positron.DataConnectionNodeKind.Directory, dataType: undefined },
				{ name: 'logo.png', kind: positron.DataConnectionNodeKind.File, dataType: '512 B' },
				{ name: 'orders.parquet', kind: positron.DataConnectionNodeKind.File, dataType: '2.0 KB' },
			]);
	});

	test('a volume file shows its size and its modification time as a date', async () => {
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				return { rows: [{ volume_name: 'raw_files' }] };
			}
			if (/^LIST /.test(sql)) {
				// LIST reports modification_time as a BIGINT of epoch milliseconds, which the client
				// returns as a bigint.
				return { rows: [{ name: 'orders.parquet', size: 2048n, modification_time: 1732000000000n }] };
			}
			return { rows: [] };
		});
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const [volume] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupVolumes);
		const [file] = await volume.getChildren!();
		const details = await file.getDetails!();

		assert.deepStrictEqual((details.sections[0] as positron.DataConnectionNodeDetailsPropertiesSection).properties, [
			{ name: 'Path', value: '/Volumes/main/sales/raw_files/orders.parquet' },
			{ name: 'Size', value: `${formatFileSize(2048)} (${(2048).toLocaleString()} bytes)` },
			{ name: 'Last Modified', value: new Date(1732000000000).toLocaleString() },
		]);
	});

	test('a directory inside a volume expands against its own path', async () => {
		const listed: string[] = [];
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				return { rows: [{ volume_name: 'raw_files' }] };
			}
			if (/^LIST /.test(sql)) {
				listed.push(sql);
				// The volume root holds one directory; the directory itself holds one file.
				return sql.includes('/archive')
					? { rows: [{ name: 'old.csv', size: 10 }] }
					: { rows: [{ name: 'archive/', size: 0 }] };
			}
			return { rows: [] };
		});
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const [volume] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupVolumes);
		const [directory] = await volume.getChildren!();

		const contents = await directory.getChildren!();
		assert.deepStrictEqual(contents.map(node => node.name), ['old.csv']);
		// The child path is rebuilt from the parent path and the entry name, not from the reported
		// `path` column, whose scheme-qualified form LIST may not accept back.
		assert.deepStrictEqual(listed, [
			`LIST '/Volumes/main/sales/raw_files'`,
			`LIST '/Volumes/main/sales/raw_files/archive'`,
		]);
	});

	test('nothing under a volume offers a Data Explorer preview', async () => {
		// A volume holds files rather than rows, so no node beneath it is previewable.
		const mock = createMockClient((sql) => {
			if (/information_schema\.volumes/.test(sql)) {
				return { rows: [{ volume_name: 'raw_files' }] };
			}
			if (/^LIST /.test(sql)) {
				return { rows: [{ name: 'orders.parquet', size: 1 }, { name: 'archive/', size: 0 }] };
			}
			return { rows: [] };
		});
		const schemaNode = createSchemaNode(mock, noopHost, 'main', 'sales');
		const [volume] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupVolumes);
		const contents = await volume.getChildren!();

		assert.strictEqual(volume.preview, undefined);
		assert.deepStrictEqual(contents.map(node => node.preview), [undefined, undefined]);
	});

	test('file sizes are formatted for display', () => {
		assert.deepStrictEqual(
			[0, 512, 1024, 1536, 5 * 1024 * 1024, 3 * 1024 * 1024 * 1024].map(formatFileSize),
			['0 B', '512 B', '1.0 KB', '1.5 KB', '5.0 MB', '3.0 GB']);
	});

	test('getChildren after disconnect throws', async () => {
		const conn = createTestConnection(createMockClient());
		await conn.disconnect();

		await assert.rejects(() => conn.getChildren(), /closed/);
	});

	// --- Previews ---

	test('table node preview opens the table in the Data Explorer with its full identity', async () => {
		const opened: Array<{ datasetId: string; catalog: string; schemaName: string; tableName: string; kind: string }> = [];
		const host = {
			...noopHost,
			previewObject: async (client: any, catalog: string, schemaName: string, tableName: string, kind: 'table' | 'view') => {
				const datasetId = `databricks-test:${catalog}.${schemaName}.${tableName}`;
				opened.push({ datasetId, catalog, schemaName, tableName, kind });
				return datasetId;
			},
		};
		const mock = createMockClient(undefined, [relationRow('sales', 'orders', 'TABLE')]);
		const schemaNode = createSchemaNode(mock, host, 'main', 'sales');
		const [orders] = await groupChildren(schemaNode, positron.DataConnectionNodeKind.GroupTables);

		const datasetId = await orders.preview!();
		assert.deepStrictEqual(opened, [{
			datasetId: 'databricks-test:main.sales.orders',
			catalog: 'main',
			schemaName: 'sales',
			tableName: 'orders',
			kind: 'table',
		}]);
		assert.strictEqual(datasetId, 'databricks-test:main.sales.orders');
	});

	test('preview dataset ids do not collide for names containing delimiters', async () => {
		// Backtick-quoted Databricks names may contain '.' and ':', so the dataset id encodes each
		// component: `a.b`.`c` and `a`.`b.c` must not map onto the same id.
		const ids: string[] = [];
		const handler = {
			openTableView: async (datasetId: string) => { ids.push(datasetId); },
			openColumnView: async () => { },
			openQueryView: async () => { },
			closeTableView: () => { },
		};
		const conn = new DatabricksConnection(TEST_CONFIG, handler);
		const client = createMockClient();
		// eslint-disable-next-line local/code-no-any-casts
		(conn as any)._client = client;

		// positron.dataExplorer.open is unavailable in this harness, so the ids are captured from the
		// handler and the open call is allowed to reject.
		await conn.previewObject(client, 'main', 'a.b', 'c', 'table').catch(() => { });
		await conn.previewObject(client, 'main', 'a', 'b.c', 'table').catch(() => { });

		assert.strictEqual(ids.length, 2);
		assert.notStrictEqual(ids[0], ids[1]);
	});
});

suite('Databricks Describe Parsing', () => {

	test('stops at the partition-information trailer', () => {
		// DESCRIBE repeats a partitioned table's partition columns after a metadata header; parsing
		// past the trailer would list them twice.
		const columns = parseDescribeRows([
			{ col_name: 'id', data_type: 'bigint' },
			{ col_name: 'event_date', data_type: 'date' },
			{ col_name: '', data_type: '' },
			{ col_name: '# Partition Information', data_type: '' },
			{ col_name: '# col_name', data_type: 'data_type' },
			{ col_name: 'event_date', data_type: 'date' },
		]);

		assert.deepStrictEqual(columns, [
			{ name: 'id', dataType: 'bigint' },
			{ name: 'event_date', dataType: 'date' },
		]);
	});

	test('maps Databricks types to display types', () => {
		const mapped = ['boolean', 'bigint', 'int', 'decimal(10,2)', 'decimal(10,0)', 'double', 'string',
			'varchar(32)', 'date', 'timestamp', 'timestamp_ntz', 'binary', 'map<string,int>', 'variant',
			'interval day to second', 'something_new']
			.map(type => [type, databricksDisplayType(type)]);

		assert.deepStrictEqual(mapped, [
			['boolean', 'boolean'],
			['bigint', 'integer'],
			['int', 'integer'],
			['decimal(10,2)', 'decimal'],
			// A zero-scale decimal holds only whole numbers, so it reads as an integer.
			['decimal(10,0)', 'integer'],
			['double', 'floating'],
			['string', 'string'],
			['varchar(32)', 'string'],
			['date', 'date'],
			['timestamp', 'datetime'],
			['timestamp_ntz', 'datetime'],
			['binary', 'object'],
			['map<string,int>', 'object'],
			['variant', 'object'],
			['interval day to second', 'interval'],
			// An unrecognized type is not guessed at as a string.
			['something_new', 'unknown'],
		]);
	});

	test('complex types are classified by their outer type, not their element type', () => {
		// 'array<timestamp>' contains "timestamp"; matching on the base type name keeps it an array.
		assert.strictEqual(databricksDisplayType('array<timestamp>'), 'array');
		assert.strictEqual(databricksDisplayType('struct<placed_at:timestamp,total:decimal(10,2)>'), 'struct');
		assert.strictEqual(databricksDisplayType('array<int>'), 'array');
	});
});

suite('Databricks Client', () => {

	/**
	 * Answers a query for the client generation it was issued on. The generation is the 1-based index of
	 * the SDK client the statement ran through, so a test can say "the first session is dead" without
	 * depending on timers to flip a flag at the right moment.
	 */
	type QueryHandler = (sql: string, generation: number) => Array<Record<string, unknown>>;

	/**
	 * Builds a client factory whose clients answer queries from `handler`. `connectErrors[n]` fails the
	 * nth client's connect, so the retry path can be exercised; `state` records the lifecycle.
	 */
	function fakeSdk(handler: QueryHandler, connectErrors: Array<Error | undefined> = []) {
		const state = {
			clientsCreated: 0,
			connects: 0,
			sessionsOpened: 0,
			sessionsClosed: 0,
			clientsClosed: 0,
			closedOperations: [] as string[],
			queries: [] as string[],
		};
		const factory: DatabricksSdkClientFactory = async () => {
			const generation = ++state.clientsCreated;
			// Both statements and metadata calls resolve to an operation, so one builder serves each; the
			// metadata call is recorded under a synthetic label so tests can assert on it like a query.
			const openOperation = (label: string): IDatabricksOperation => {
				state.queries.push(label);
				return {
					fetchAll: async () => handler(label, generation),
					close: async () => { state.closedOperations.push(label); },
				};
			};
			const session: IDatabricksSession = {
				executeStatement: async (sql: string) => openOperation(sql),
				getTables: async (request) => openOperation(`getTables ${request.catalogName}.${request.schemaName}`),
				close: async () => { state.sessionsClosed++; },
			};
			const client: IDatabricksSdkClient = {
				connect: async () => {
					state.connects++;
					const error = connectErrors[generation - 1];
					if (error) {
						throw error;
					}
					return client;
				},
				openSession: async () => {
					state.sessionsOpened++;
					return session;
				},
				close: async () => { state.clientsClosed++; },
			};
			return client;
		};
		return { factory, state };
	}

	/** A handler whose first client's session is dead and whose later ones answer normally. */
	const firstSessionDead: QueryHandler = (_sql, generation) => {
		if (generation === 1) {
			throw new Error('Invalid SessionHandle: 01ee-...');
		}
		return [{ ok: 1 }];
	};

	/**
	 * A backoff hook that parks the client's connect-retry sleep until the test releases it, plus a
	 * `reached` promise that resolves once the client is parked there. Pairing the two gives the tests a
	 * deterministic "the reconnect is in flight right now" window with no timers to race.
	 */
	function parkedBackoff() {
		let release!: () => void;
		let reached!: () => void;
		const released = new Promise<void>(r => { release = r; });
		const reachedBackoff = new Promise<void>(r => { reached = r; });
		return {
			sleep: () => { reached(); return released; },
			reached: reachedBackoff,
			release,
		};
	}

	const noSleep = async () => { };

	test('hands a token provider to the SDK as its external-token callback', () => {
		// A Workbench-managed token is rotated externally, so the SDK must be able to ask for a fresh one
		// mid-session rather than being handed a single static token at connect.
		const tokenProvider = async () => 'token-1';
		const options = connectionOptions({ ...TEST_CONFIG, token: undefined, tokenProvider });

		assert.deepStrictEqual(
			{ authType: options.authType, getToken: options.getToken, token: options.token, tokenProvider: options.tokenProvider },
			{ authType: 'external-token', getToken: tokenProvider, token: undefined, tokenProvider: undefined });
	});

	test('the SDK re-reads a rotating token once the cached one nears expiry', async () => {
		// Drives the real DBSQLClient's auth provider (connect() builds it without touching the network)
		// to show a live session picks up a rotated token rather than reusing the first until it 401s.
		const jwt = (expiresInSeconds: number, id: string) => {
			const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds, jti: id })).toString('base64url');
			return `header.${payload}.signature`;
		};
		// The first token is inside the SDK's refresh window (5 minutes) but not yet expired; the second
		// is good for an hour.
		const tokens = [jwt(120, 'first'), jwt(3600, 'second')];
		const issued = [...tokens];
		let calls = 0;
		const tokenProvider = async () => { calls++; return tokens.shift()!; };

		const client = new DBSQLClient();
		try {
			await client.connect(connectionOptions({ ...TEST_CONFIG, token: undefined, tokenProvider }) as unknown as Parameters<DBSQLClient['connect']>[0]);
			const auth = client.getAuthProvider()!;
			const headers: string[] = [];
			for (let i = 0; i < 3; i++) {
				headers.push((await auth.authenticate() as Record<string, string>).Authorization);
			}

			assert.deepStrictEqual(
				{ calls, headers },
				{ calls: 2, headers: [`Bearer ${issued[0]}`, `Bearer ${issued[1]}`, `Bearer ${issued[1]}`] });
		} finally {
			await client.close();
		}
	});

	test('maps each mechanism onto the SDK auth options', () => {
		const pat = connectionOptions({ ...TEST_CONFIG });
		const getToken = async () => 'oauth-token';
		const u2m = connectionOptions({ ...TEST_CONFIG, authType: 'u2m', token: undefined, tokenProvider: getToken });
		const m2m = connectionOptions({ ...TEST_CONFIG, authType: 'm2m', token: undefined, clientId: 'cid', clientSecret: 'secret' });

		assert.strictEqual(pat.token, 'dapi-test-token');
		assert.strictEqual(pat.authType, undefined);
		// Positron runs the U2M sign-in itself and hands the SDK the session's token provider; with
		// no session (Azure Government) the SDK runs its own flow.
		assert.deepStrictEqual({ authType: u2m.authType, getToken: u2m.getToken }, { authType: 'external-token', getToken });
		assert.strictEqual(connectionOptions({ ...TEST_CONFIG, authType: 'u2m', token: undefined }).authType, 'databricks-oauth');
		assert.deepStrictEqual(
			{ authType: m2m.authType, id: m2m.oauthClientId, secret: m2m.oauthClientSecret },
			{ authType: 'databricks-oauth', id: 'cid', secret: 'secret' });
		// Every mechanism shares the locators and the precision/telemetry posture.
		assert.deepStrictEqual(
			{ host: pat.host, path: pat.path, precise: pat.preserveBigNumericPrecision, telemetry: pat.telemetryEnabled },
			{ host: TEST_CONFIG.host, path: TEST_CONFIG.httpPath, precise: true, telemetry: false });
	});

	test('passes queries through the connected session', async () => {
		const { factory, state } = fakeSdk(() => [{ n: 42 }]);
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);
		await client.connect();

		const result = await client.query('SELECT count(*) AS n FROM t');
		assert.deepStrictEqual(result.rows, [{ n: 42 }]);
		assert.strictEqual(state.connects, 1);
		assert.strictEqual(state.sessionsOpened, 1);
		// The operation is released once its rows have been fetched.
		assert.deepStrictEqual(state.closedOperations, ['SELECT count(*) AS n FROM t']);
		await client.end();
	});

	test('lists relations through the metadata API, not a SQL statement', async () => {
		// The SHOW form cannot name a schema in a non-current catalog, so the listing must go through
		// getTables with the catalog as a parameter.
		const { factory, state } = fakeSdk(() => [{ TABLE_NAME: 'orders' }]);
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);
		await client.connect();

		const result = await client.listTables('samples', 'accuweather');
		assert.deepStrictEqual(result.rows, [{ TABLE_NAME: 'orders' }]);
		assert.deepStrictEqual(state.queries, ['getTables samples.accuweather']);
		assert.deepStrictEqual(state.closedOperations, ['getTables samples.accuweather']);
		await client.end();
	});

	test('a metadata listing recovers across a dead session too', async () => {
		const { factory, state } = fakeSdk(firstSessionDead);
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);
		await client.connect();

		const result = await client.listTables('samples', 'accuweather');
		assert.deepStrictEqual(result.rows, [{ ok: 1 }]);
		assert.strictEqual(state.clientsCreated, 2);
		await client.end();
	});

	test('closes the operation even when fetching fails', async () => {
		const { factory, state } = fakeSdk(() => { throw new Error('AnalysisException: cannot resolve `nope`'); });
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);
		await client.connect();

		await assert.rejects(() => client.query('SELECT nope FROM t'), /cannot resolve/);
		assert.deepStrictEqual(state.closedOperations, ['SELECT nope FROM t']);
		await client.end();
	});

	test('reconnects once and retries when the session is dead', async () => {
		const { factory, state } = fakeSdk(firstSessionDead);
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);
		await client.connect();

		const result = await client.query('SELECT 1');
		assert.deepStrictEqual(result.rows, [{ ok: 1 }]);
		// One reconnect: a second connect and session, and the dead one torn down.
		assert.deepStrictEqual(
			{ connects: state.connects, sessions: state.sessionsOpened, clientsClosed: state.clientsClosed },
			{ connects: 2, sessions: 2, clientsClosed: 1 });
		await client.end();
	});

	test('does not reconnect on a non-connection error', async () => {
		const { factory, state } = fakeSdk(() => { throw new Error('TABLE_OR_VIEW_NOT_FOUND'); });
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);
		await client.connect();

		await assert.rejects(() => client.query('SELECT * FROM nope'), /TABLE_OR_VIEW_NOT_FOUND/);
		assert.strictEqual(state.connects, 1);
		await client.end();
	});

	test('coalesces concurrent reconnects into one', async () => {
		const { factory, state } = fakeSdk(firstSessionDead);
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);
		await client.connect();

		// Every in-flight query hits the dead session; one shared reconnect revives them all.
		const results = await Promise.all([client.query('SELECT 1'), client.query('SELECT 2'), client.query('SELECT 3')]);

		assert.deepStrictEqual(results.map(r => r.rows), [[{ ok: 1 }], [{ ok: 1 }], [{ ok: 1 }]]);
		// Three failed queries, but only one rebuild.
		assert.strictEqual(state.clientsCreated, 2);
		assert.strictEqual(state.sessionsOpened, 2);
		await client.end();
	});

	test('retries a transient failure during connect', async () => {
		const { factory, state } = fakeSdk(() => [], [new Error('socket hang up')]);
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);

		await client.connect();
		assert.strictEqual(state.connects, 2);
		await client.end();
	});

	test('does not retry a terminal error during connect', async () => {
		const { factory, state } = fakeSdk(() => [], [new Error('Invalid access token')]);
		const client = new DatabricksClient(TEST_CONFIG, factory, noSleep);

		await assert.rejects(() => client.connect(), /Invalid access token/);
		assert.strictEqual(state.connects, 1);
		// The half-open client is torn down rather than left dangling.
		assert.strictEqual(state.clientsClosed, 1);
	});

	test('a query starting during a reconnect waits for it instead of failing as closed', async () => {
		// The second client's connect fails transiently, so the reconnect parks in the backoff sleep and
		// the window a query can arrive in is held open for as long as the test wants.
		const backoff = parkedBackoff();
		const { factory } = fakeSdk(firstSessionDead, [undefined, new Error('socket hang up')]);
		const client = new DatabricksClient(TEST_CONFIG, factory, backoff.sleep);
		await client.connect();

		// This query finds the dead session and starts the reconnect, which parks in the backoff.
		const first = client.query('SELECT 1');
		await backoff.reached;
		// This one arrives mid-reconnect: `_session` is transiently null, but the client is not closed.
		const second = client.query('SELECT 2');
		backoff.release();
		const [a, b] = await Promise.all([first, second]);

		assert.deepStrictEqual(a.rows, [{ ok: 1 }]);
		assert.deepStrictEqual(b.rows, [{ ok: 1 }]);
		await client.end();
	});

	test('end() during a reconnect tears down the session the reconnect installs', async () => {
		const backoff = parkedBackoff();
		const { factory, state } = fakeSdk(firstSessionDead, [undefined, new Error('socket hang up')]);
		const client = new DatabricksClient(TEST_CONFIG, factory, backoff.sleep);
		await client.connect();

		// Start a query that triggers a reconnect, park it in the backoff, then close mid-rebuild.
		const pending = client.query('SELECT 1');
		await backoff.reached;
		const ended = client.end();
		backoff.release();
		await ended;
		await pending.catch(() => { /* the closed client may reject the retry */ });

		// Whatever the reconnect installed has been closed: no live session outlives end().
		assert.strictEqual(state.sessionsClosed, state.sessionsOpened);
		assert.strictEqual(state.clientsClosed, state.clientsCreated);
	});
});

suite('Databricks Host and Path Parsing', () => {

	test('bare hostname is unchanged', () => {
		assert.strictEqual(parseDatabricksHost('dbc-a1b2c3d4.cloud.databricks.com'), 'dbc-a1b2c3d4.cloud.databricks.com');
	});

	test('full workspace URL is reduced to the hostname', () => {
		assert.strictEqual(parseDatabricksHost('https://dbc-a1b2c3d4.cloud.databricks.com/'), 'dbc-a1b2c3d4.cloud.databricks.com');
		assert.strictEqual(parseDatabricksHost('https://adb-1234567890123456.7.azuredatabricks.net/?o=1234567890123456'), 'adb-1234567890123456.7.azuredatabricks.net');
	});

	test('trailing path, port, and surrounding whitespace are stripped', () => {
		assert.strictEqual(parseDatabricksHost('  https://example.cloud.databricks.com/sql/warehouses/abc  '), 'example.cloud.databricks.com');
		assert.strictEqual(parseDatabricksHost('example.cloud.databricks.com:443'), 'example.cloud.databricks.com');
	});

	test('an API http path is unchanged', () => {
		assert.strictEqual(parseDatabricksHttpPath('/sql/1.0/warehouses/abc123def456'), '/sql/1.0/warehouses/abc123def456');
		assert.strictEqual(parseDatabricksHttpPath('sql/protocolv1/o/1234567890/0101-cluster'), '/sql/protocolv1/o/1234567890/0101-cluster');
	});

	test('a bare warehouse id is expanded to the warehouse path', () => {
		assert.strictEqual(parseDatabricksHttpPath('abc123def456'), '/sql/1.0/warehouses/abc123def456');
	});

	test('a warehouse URL copied from the console is rewritten to the API path', () => {
		// The console URL omits the API version, which the SQL endpoint requires.
		assert.strictEqual(parseDatabricksHttpPath('https://example.cloud.databricks.com/sql/warehouses/abc123'), '/sql/1.0/warehouses/abc123');
		assert.strictEqual(parseDatabricksHttpPath('/sql/warehouses/abc123'), '/sql/1.0/warehouses/abc123');
	});

	test('a workspace-id query is preserved and a trailing slash dropped', () => {
		// The SDK reads `?o=` for account-level routing, so it must survive normalization.
		assert.strictEqual(parseDatabricksHttpPath('/sql/1.0/warehouses/abc123?o=1234567890'), '/sql/1.0/warehouses/abc123?o=1234567890');
		assert.strictEqual(parseDatabricksHttpPath('/sql/1.0/warehouses/abc123/'), '/sql/1.0/warehouses/abc123');
	});
});

suite('Databricks Required Parameters', () => {

	const locators = { host: 'example.cloud.databricks.com', httpPath: '/sql/1.0/warehouses/abc' };

	test('the locators are required by every mechanism', () => {
		for (const mechanism of ['pat', 'oauth-u2m', 'oauth-m2m']) {
			assert.throws(() => validateRequired(mechanism, { httpPath: locators.httpPath }), /Server Hostname is required/);
			assert.throws(() => validateRequired(mechanism, { host: locators.host }), /HTTP Path is required/);
		}
	});

	test('each mechanism requires its own credentials', () => {
		assert.throws(() => validateRequired('pat', { ...locators }), /Access Token is required/);
		assert.throws(() => validateRequired('oauth-m2m', { ...locators }), /Client ID is required/);
		assert.throws(() => validateRequired('oauth-m2m', { ...locators, clientId: 'cid' }), /Client Secret is required/);
		// Interactive sign-in needs nothing beyond the locators.
		assert.doesNotThrow(() => validateRequired('oauth-u2m', { ...locators }));
	});

	test('the Workbench mechanism needs only the HTTP path', () => {
		// The token and host come from the credential Workbench provisions.
		assert.doesNotThrow(() => validateRequired('workbench-oauth', { httpPath: locators.httpPath }));
		assert.throws(() => validateRequired('workbench-oauth', {}), /HTTP Path is required/);
	});

	test('an unknown mechanism is rejected', () => {
		assert.throws(() => validateRequired('nope', { ...locators }), /Unknown connection mechanism/);
	});
});

suite('Databricks Connection Code', () => {

	// A pasted console URL and a bare warehouse id, so the generated code is also asserted to carry
	// the normalized locators rather than whatever the user typed.
	const locators = {
		host: 'https://example.cloud.databricks.com/',
		httpPath: '/sql/warehouses/abc123',
	};

	function code(mechanismId: string, languageId: string, params: Record<string, string>): string {
		const variants = generateConnectionCode(mechanismId, languageId, { ...locators, ...params });
		return variants.length > 0 ? variants[0].code : '';
	}

	test('Workbench-managed code references the provisioned profile and embeds no credential', () => {
		// The driver passes the host of Workbench's credential in as `host`.
		const params = { host: 'example.cloud.databricks.com', httpPath: locators.httpPath, catalog: 'main' };
		assert.deepStrictEqual(
			{
				python: generateConnectionCode('workbench-oauth', 'python', params)[0]?.code,
				r: generateConnectionCode('workbench-oauth', 'r', params)[0]?.code,
				missingPath: generateConnectionCode('workbench-oauth', 'python', { host: params.host }),
			},
			{
				python:
					'from databricks import sql\n' +
					'from databricks.sdk.core import Config\n\n' +
					`config = Config(profile="${process.env.DATABRICKS_CONFIG_PROFILE?.trim() || 'workbench'}")\n\n` +
					'conn = sql.connect(\n' +
					'\tserver_hostname="example.cloud.databricks.com",\n' +
					'\thttp_path="/sql/1.0/warehouses/abc123",\n' +
					'\tcredentials_provider=lambda: config.authenticate,\n' +
					'\tcatalog="main",\n' +
					')\n',
				r:
					'library(DBI)\n\n' +
					'con <- dbConnect(\n' +
					'\todbc::databricks(),\n' +
					'\tworkspace = "https://example.cloud.databricks.com",\n' +
					'\thttpPath = "/sql/1.0/warehouses/abc123",\n' +
					'\tcatalog = "main"\n' +
					')\n',
				missingPath: [],
			});
	});

	test('Python PAT code carries the normalized locators and the token', () => {
		assert.strictEqual(code('pat', 'python', { token: 'dapi123' }),
			'from databricks import sql\n\n' +
			'conn = sql.connect(\n' +
			'\tserver_hostname="example.cloud.databricks.com",\n' +
			'\thttp_path="/sql/1.0/warehouses/abc123",\n' +
			'\taccess_token="dapi123",\n' +
			')\n');
	});

	test('Python U2M code asks the connector for the browser flow', () => {
		assert.strictEqual(code('oauth-u2m', 'python', { catalog: 'main', schema: 'sales' }),
			'from databricks import sql\n\n' +
			'conn = sql.connect(\n' +
			'\tserver_hostname="example.cloud.databricks.com",\n' +
			'\thttp_path="/sql/1.0/warehouses/abc123",\n' +
			'\tauth_type="databricks-oauth",\n' +
			'\tcatalog="main",\n' +
			'\tschema="sales",\n' +
			')\n');
	});

	test('Python M2M code builds a service-principal credentials provider', () => {
		// The connector has no inline client-credentials option, so the code defines the provider the
		// SDK expects rather than passing the secret to sql.connect directly.
		const generated = code('oauth-m2m', 'python', { clientId: 'cid', clientSecret: 'secret' });
		assert.match(generated, /from databricks\.sdk\.core import Config, oauth_service_principal/);
		assert.match(generated, /host="https:\/\/example\.cloud\.databricks\.com",/);
		assert.match(generated, /client_id="cid",/);
		assert.match(generated, /credentials_provider=credential_provider,/);
	});

	test('R PAT code passes the token as the password with the "token" user', () => {
		assert.strictEqual(code('pat', 'r', { token: 'dapi123' }),
			'library(DBI)\n\n' +
			'con <- dbConnect(\n' +
			'\todbc::databricks(),\n' +
			'\tworkspace = "https://example.cloud.databricks.com",\n' +
			'\thttpPath = "/sql/1.0/warehouses/abc123",\n' +
			'\tuid = "token",\n' +
			'\tpwd = "dapi123"\n' +
			')\n');
	});

	test('R U2M code supplies no credentials, leaving odbc to run the browser flow', () => {
		const generated = code('oauth-u2m', 'r', {});
		assert.match(generated, /odbc::databricks\(\)/);
		assert.doesNotMatch(generated, /pwd|uid/);
	});

	test('no code is generated where it cannot be faithful', () => {
		// R has no inline form for a service principal's credentials; an unsupported language and a
		// missing required parameter likewise yield nothing rather than half-working code.
		assert.deepStrictEqual(generateConnectionCode('oauth-m2m', 'r', { ...locators, clientId: 'cid', clientSecret: 's' }), []);
		assert.deepStrictEqual(generateConnectionCode('pat', 'julia', { ...locators, token: 'dapi123' }), []);
		assert.deepStrictEqual(generateConnectionCode('pat', 'python', { ...locators }), []);
		assert.deepStrictEqual(generateConnectionCode('pat', 'python', { token: 'dapi123' }), []);
	});

	test('quotes in a value are escaped rather than closing the literal', () => {
		const generated = code('pat', 'python', { token: 'dapi"123', catalog: 'my"catalog' });
		assert.match(generated, /access_token="dapi\\"123"/);
		assert.match(generated, /catalog="my\\"catalog"/);
	});
});

suite('Databricks ggsql Connection Code', () => {
	const odbcDriver = '/opt/rstudio-drivers/spark/bin/lib/libsparkodbc_sb64.so';

	test('the Workbench line names the Workbench host and carries no token', () => {
		assert.deepStrictEqual(
			databricksWorkbenchGgsqlCode('https://example.cloud.databricks.com', { httpPath: '/sql/warehouses/abc123', catalog: 'main' }, odbcDriver),
			[{ id: 'ggsql', label: 'ggsql', code: `-- @connect: odbc://Driver=${odbcDriver};Host=example.cloud.databricks.com;Port=443;HTTPPath=/sql/1.0/warehouses/abc123;SSL=1;ThriftTransport=2;Catalog=main` }]);
	});

	// The Databricks UI shows warehouse URLs with `?o=<workspace id>`. The ODBC driver does not need
	// it (the host names the workspace), and ggsql would cut the line at the `?`.
	test('a pasted warehouse URL with a workspace query gives a line without the query', () => {
		const [variant] = databricksWorkbenchGgsqlCode('example.cloud.databricks.com', { httpPath: 'https://example.cloud.databricks.com/sql/warehouses/abc?o=123' }, odbcDriver);
		assert.strictEqual(variant.code, `-- @connect: odbc://Driver=${odbcDriver};Host=example.cloud.databricks.com;Port=443;HTTPPath=/sql/1.0/warehouses/abc;SSL=1;ThriftTransport=2`);
	});

	test('a host that is not a bare hostname gives no line', () => {
		assert.deepStrictEqual(databricksWorkbenchGgsqlCode('token@example.cloud.databricks.com', { httpPath: '/sql/1.0/warehouses/abc' }, odbcDriver), []);
	});

	test('a missing HTTP path gives no line', () => {
		assert.deepStrictEqual(databricksWorkbenchGgsqlCode('example.cloud.databricks.com', {}, odbcDriver), []);
	});

	test('ggsql is offered only for a ggsql that adds the Workbench token for Databricks', () => {
		assert.deepStrictEqual({
			// No ggsql at all: offering it leads to Positron's ggsql Not Installed dialog.
			notInstalled: ggsqlAddsDatabricksToken(undefined, false),
			// The extension is installed but its runtime has not registered yet: the version is unknown.
			notRegisteredYet: ggsqlAddsDatabricksToken(undefined, true),
			released: ggsqlAddsDatabricksToken('0.5.2', true),
			older: ggsqlAddsDatabricksToken('0.4.9', true),
			nextPatch: ggsqlAddsDatabricksToken('0.5.3', true),
			first: ggsqlAddsDatabricksToken('0.6.0', true),
			laterPatch: ggsqlAddsDatabricksToken('0.6.1', true),
			major: ggsqlAddsDatabricksToken('1.0.0', true),
			withSuffix: ggsqlAddsDatabricksToken('0.6.0-dev', true),
			unreadable: ggsqlAddsDatabricksToken('unknown', true),
		}, {
			notInstalled: true,
			notRegisteredYet: false,
			released: false,
			older: false,
			nextPatch: false,
			first: true,
			laterPatch: true,
			major: true,
			withSuffix: true,
			unreadable: false,
		});
	});

	test('Connect With offers only the languages each connection can generate code for', () => {
		const warehouse = { httpPath: '/sql/1.0/warehouses/abc' };
		assert.deepStrictEqual({
			workbench: databricksConnectionLanguageIds('workbench-oauth', warehouse),
			// A pasted warehouse URL with `?o=` still gets a line, without the query.
			workbenchPathWithQuery: databricksConnectionLanguageIds('workbench-oauth', { httpPath: 'https://h/sql/warehouses/abc?o=123' }),
			workbenchNoPath: databricksConnectionLanguageIds('workbench-oauth', {}),
			// A catalog that would break the line gets no line either.
			workbenchBadCatalog: databricksConnectionLanguageIds('workbench-oauth', { ...warehouse, catalog: 'a;b' }),
			pat: databricksConnectionLanguageIds('pat', warehouse),
			u2m: databricksConnectionLanguageIds('oauth-u2m', warehouse),
			m2m: databricksConnectionLanguageIds('oauth-m2m', warehouse),
		}, {
			workbench: ['python', 'r', 'ggsql'],
			workbenchPathWithQuery: ['python', 'r', 'ggsql'],
			workbenchNoPath: ['python', 'r'],
			workbenchBadCatalog: ['python', 'r'],
			pat: ['python', 'r'],
			u2m: ['python', 'r'],
			m2m: ['python'],
		});
	});
});

suite('Databricks Lazy SDK Loading', () => {
	// The SDK is reached through a dynamic import() inside the default factory rather than a
	// top-level import, so that opening the Data Connections pane does not pay to load it. That
	// import is resolved at runtime against the real package, so an export the module namespace does
	// not actually carry still type-checks and only fails at the user's first connect.
	test('the default factory builds a real client from the deferred import', async () => {
		const client = await defaultClientFactory();
		assert.deepStrictEqual(
			{ connect: typeof client.connect, openSession: typeof client.openSession },
			{ connect: 'function', openSession: 'function' });
	});
});
