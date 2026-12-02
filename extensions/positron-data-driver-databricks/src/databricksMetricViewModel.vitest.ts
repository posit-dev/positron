/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	describeJsonDocument,
	isTimeType,
	jsonTypeName,
	metricViewQuery,
	parseMetricView,
} from './databricksMetricViewModel';

// `DESCRIBE TABLE EXTENDED ... AS JSON` documents captured from a Databricks SQL warehouse
// (DBSQL 2026.44), with the catalog, schema, and owner renamed and the Spark configuration dropped.

/** A single-table metric view with a filter, agent metadata, a composed ratio, and a window measure. */
const ORDERS_METRICS: Record<string, unknown> = {
	table_name: 'orders_metrics',
	catalog_name: 'cat',
	namespace: [
		'sch',
	],
	schema_name: 'sch',
	columns: [
		{
			name: 'Order Month',
			type: {
				name: 'timestamp_ltz',
			},
			nullable: true,
			comment: 'Month the order was placed',
			metadata: {
				display_name: 'Order month',
				format: {
					date: {
						date_format: 'LOCALE_SHORT_MONTH',
					},
				},
			},
		},
		{
			name: 'Order Status',
			type: {
				name: 'string',
				collation: 'UTF8_BINARY',
			},
			nullable: false,
			metadata: {
				synonyms: [
					'status',
					'fulfillment state',
				],
			},
		},
		{
			name: 'Order Priority',
			type: {
				name: 'string',
				collation: 'UTF8_BINARY',
			},
			nullable: true,
		},
		{
			name: 'Order Count',
			type: {
				name: 'bigint',
			},
			nullable: false,
			comment: 'Number of orders',
			is_measure: true,
		},
		{
			name: 'Total Revenue',
			type: {
				name: 'decimal',
				precision: 28,
				scale: 2,
			},
			nullable: true,
			comment: 'Gross order value',
			is_measure: true,
			metadata: {
				display_name: 'Total revenue',
				synonyms: [
					'revenue',
					'sales',
				],
				format: {
					currency: {
						decimal_places: {
							type: 'EXACT',
							places: 2,
						},
						currency_code: 'USD',
					},
				},
			},
		},
		{
			name: 'Revenue per Order',
			type: {
				name: 'decimal',
				precision: 38,
				scale: 12,
			},
			nullable: true,
			is_measure: true,
		},
		{
			name: 'Open Order Revenue',
			type: {
				name: 'decimal',
				precision: 28,
				scale: 2,
			},
			nullable: true,
			is_measure: true,
		},
		{
			name: 'Trailing 3 Month Revenue',
			type: {
				name: 'decimal',
				precision: 28,
				scale: 2,
			},
			nullable: true,
			is_measure: true,
		},
	],
	owner: 'owner@example.com',
	created_time: '2026-11-17T06:36:33Z',
	last_access: 'UNKNOWN',
	created_by: 'Spark ',
	type: 'METRIC_VIEW',
	comment: 'Order KPIs over TPC-H orders',
	view_text: 'version: 1.1\n\nsource: samples.tpch.orders\n\nfilter: o_orderdate >= DATE\'1993-01-01\'\n\ncomment: Order KPIs over TPC-H orders\n\ndimensions:\n  - name: Order Month\n    expr: "DATE_TRUNC(\'MONTH\', o_orderdate)"\n    comment: Month the order was placed\n    display_name: Order month\n    format:\n      type: date\n      date_format: locale_short_month\n\n  - name: Order Status\n    expr: CASE WHEN o_orderstatus = \'O\' THEN \'Open\' WHEN o_orderstatus = \'F\' THEN\n      \'Fulfilled\' ELSE \'Partial\' END\n    synonyms:\n      - status\n      - fulfillment state\n\n  - name: Order Priority\n    expr: o_orderpriority\n\nmeasures:\n  - name: Order Count\n    expr: COUNT(1)\n    comment: Number of orders\n\n  - name: Total Revenue\n    expr: SUM(o_totalprice)\n    comment: Gross order value\n    display_name: Total revenue\n    format:\n      type: currency\n      currency_code: USD\n      decimal_places:\n        type: exact\n        places: 2\n    synonyms:\n      - revenue\n      - sales\n\n  - name: Revenue per Order\n    expr: MEASURE(`Total Revenue`) / MEASURE(`Order Count`)\n\n  - name: Open Order Revenue\n    expr: SUM(o_totalprice) FILTER (WHERE o_orderstatus = \'O\')\n\n  - name: Trailing 3 Month Revenue\n    expr: SUM(o_totalprice)\n    window:\n      - order: Order Month\n        semiadditive: last\n        range: trailing 3 month',
	language: 'YAML',
	table_properties: {
		'metric_view.from.name': 'samples.tpch.orders',
		'metric_view.from.type': 'ASSET',
		'metric_view.materialization.enabled': 'false',
		'metric_view.where': 'o_orderdate >= DATE\'1993-01-01\'',
	},
	collation: 'UTF8_BINARY',
};

/** A star-schema metric view with nested joins. */
const LINEITEM_STAR: Record<string, unknown> = {
	table_name: 'lineitem_star',
	catalog_name: 'cat',
	namespace: [
		'sch',
	],
	schema_name: 'sch',
	columns: [
		{
			name: 'Ship Mode',
			type: {
				name: 'string',
				collation: 'UTF8_BINARY',
			},
			nullable: true,
		},
		{
			name: 'Customer Segment',
			type: {
				name: 'string',
				collation: 'UTF8_BINARY',
			},
			nullable: true,
		},
		{
			name: 'Nation',
			type: {
				name: 'string',
				collation: 'UTF8_BINARY',
			},
			nullable: true,
		},
		{
			name: 'Quantity',
			type: {
				name: 'decimal',
				precision: 28,
				scale: 2,
			},
			nullable: true,
			is_measure: true,
		},
		{
			name: 'Net Revenue',
			type: {
				name: 'decimal',
				precision: 38,
				scale: 4,
			},
			nullable: true,
			comment: 'Extended price after discount',
			is_measure: true,
		},
		{
			name: 'Distinct Customers',
			type: {
				name: 'bigint',
			},
			nullable: false,
			is_measure: true,
		},
	],
	owner: 'owner@example.com',
	created_time: '2026-11-17T06:36:37Z',
	last_access: 'UNKNOWN',
	created_by: 'Spark ',
	type: 'METRIC_VIEW',
	comment: 'Line items with order, customer, and nation joins',
	view_text: 'version: 1.1\n\nsource: samples.tpch.lineitem\n\njoins:\n  - name: dim_orders\n    source: samples.tpch.orders\n    "on": source.l_orderkey = dim_orders.o_orderkey\n    joins:\n      - name: dim_customer\n        source: samples.tpch.customer\n        "on": dim_orders.o_custkey = dim_customer.c_custkey\n        joins:\n          - name: dim_nation\n            source: samples.tpch.nation\n            "on": dim_customer.c_nationkey = dim_nation.n_nationkey\n\ncomment: "Line items with order, customer, and nation joins"\n\ndimensions:\n  - name: Ship Mode\n    expr: l_shipmode\n\n  - name: Customer Segment\n    expr: dim_orders.dim_customer.c_mktsegment\n\n  - name: Nation\n    expr: dim_orders.dim_customer.dim_nation.n_name\n\nmeasures:\n  - name: Quantity\n    expr: SUM(l_quantity)\n\n  - name: Net Revenue\n    expr: SUM(l_extendedprice * (1 - l_discount))\n    comment: Extended price after discount\n\n  - name: Distinct Customers\n    expr: COUNT(DISTINCT dim_orders.o_custkey)',
	language: 'YAML',
	table_properties: {
		'metric_view.from.name': 'samples.tpch.lineitem',
		'metric_view.from.type': 'ASSET',
		'metric_view.joins': '[{"name":"dim_orders","joins":[{"name":"dim_customer","joins":[{"name":"dim_nation"}]}]}]',
		'metric_view.materialization.enabled': 'false',
	},
	collation: 'UTF8_BINARY',
};

describe('parseMetricView', () => {
	it('splits columns into dimensions and measures, in definition order', () => {
		const view = parseMetricView(ORDERS_METRICS);
		expect(view.dimensions.map(f => f.name)).toEqual(['Order Month', 'Order Status', 'Order Priority']);
		expect(view.measures.map(f => f.name)).toEqual(['Order Count', 'Total Revenue', 'Revenue per Order', 'Open Order Revenue', 'Trailing 3 Month Revenue']);
	});

	it('reads the view-level properties', () => {
		const view = parseMetricView(ORDERS_METRICS);
		expect(view.source).toBe('samples.tpch.orders');
		expect(view.filter).toBe('o_orderdate >= DATE\'1993-01-01\'');
		expect(view.comment).toBe('Order KPIs over TPC-H orders');
		expect(view.owner).toBe('owner@example.com');
		expect(view.version).toBe('1.1');
		expect(view.materialized).toBe(false);
		expect(view.definition).toContain('dimensions:');
		expect(view.definitionError).toBeUndefined();
	});

	it('takes types and metadata from the columns, and expressions from the YAML', () => {
		const view = parseMetricView(ORDERS_METRICS);
		const revenue = view.measures.find(f => f.name === 'Total Revenue')!;
		expect(revenue.dataType).toBe('decimal(28,2)');
		expect(revenue.expr).toBe('SUM(o_totalprice)');
		expect(revenue.comment).toBe('Gross order value');
		expect(revenue.displayName).toBe('Total revenue');
		expect(revenue.synonyms).toEqual(['revenue', 'sales']);
		expect(revenue.format).toMatchObject({ type: 'currency', currency_code: 'USD' });

		const month = view.dimensions.find(f => f.name === 'Order Month')!;
		expect(month.dataType).toBe('timestamp');
		expect(month.expr).toBe('DATE_TRUNC(\'MONTH\', o_orderdate)');

		const ratio = view.measures.find(f => f.name === 'Revenue per Order')!;
		expect(ratio.expr).toBe('MEASURE(`Total Revenue`) / MEASURE(`Order Count`)');
	});

	it('reads window specs', () => {
		const view = parseMetricView(ORDERS_METRICS);
		const trailing = view.measures.find(f => f.name === 'Trailing 3 Month Revenue')!;
		expect(trailing.window).toEqual([{ order: 'Order Month', range: 'trailing 3 month', semiadditive: 'last' }]);
	});

	it('flattens nested joins with the alias path expressions use', () => {
		const view = parseMetricView(LINEITEM_STAR);
		expect(view.joins.map(j => [j.path, j.source, j.depth])).toEqual([
			['dim_orders', 'samples.tpch.orders', 0],
			['dim_orders.dim_customer', 'samples.tpch.customer', 1],
			['dim_orders.dim_customer.dim_nation', 'samples.tpch.nation', 2],
		]);
		expect(view.joins[0].on).toBe('source.l_orderkey = dim_orders.o_orderkey');
	});

	it('keeps the columns when the YAML cannot be parsed', () => {
		const view = parseMetricView({ ...ORDERS_METRICS, view_text: 'dimensions: [unclosed' });
		expect(view.definitionError).toBeDefined();
		expect(view.dimensions).toHaveLength(3);
		expect(view.measures).toHaveLength(5);
		expect(view.measures[0].expr).toBeUndefined();
		// The source and filter still come from the table properties.
		expect(view.source).toBe('samples.tpch.orders');
		expect(view.filter).toBe('o_orderdate >= DATE\'1993-01-01\'');
	});

	it('falls back on the YAML when no columns are reported', () => {
		const view = parseMetricView({ view_text: ORDERS_METRICS.view_text });
		expect(view.dimensions.map(f => f.name)).toEqual(['Order Month', 'Order Status', 'Order Priority']);
		expect(view.measures).toHaveLength(5);
	});
});

describe('describeJsonDocument', () => {
	it('reads the json_metadata column', () => {
		expect(describeJsonDocument([{ json_metadata: '{"type":"METRIC_VIEW"}' }])).toEqual({ type: 'METRIC_VIEW' });
	});

	it('throws when there is no document', () => {
		expect(() => describeJsonDocument([])).toThrow();
	});
});

describe('jsonTypeName', () => {
	it('renders types the way DESCRIBE does', () => {
		expect(jsonTypeName({ name: 'decimal', precision: 38, scale: 4 })).toBe('decimal(38,4)');
		expect(jsonTypeName({ name: 'string', collation: 'UTF8_BINARY' })).toBe('string');
		expect(jsonTypeName({ name: 'timestamp_ltz' })).toBe('timestamp');
		expect(jsonTypeName({ name: 'array', element_type: { name: 'int' } })).toBe('array<int>');
		expect(jsonTypeName({ name: 'map', key_type: { name: 'string' }, value_type: { name: 'bigint' } })).toBe('map<string,bigint>');
	});
});

describe('isTimeType', () => {
	it('recognizes dates and timestamps only', () => {
		expect(isTimeType('date')).toBe(true);
		expect(isTimeType('timestamp')).toBe(true);
		expect(isTimeType('timestamp_ntz')).toBe(true);
		expect(isTimeType('array<timestamp>')).toBe(false);
		expect(isTimeType('string')).toBe(false);
		expect(isTimeType(undefined)).toBe(false);
	});
});

describe('metricViewQuery', () => {
	const ref = '`cat`.`sch`.`orders_metrics`';

	it('selects dimensions and wraps measures in MEASURE()', () => {
		expect(metricViewQuery(ref, ['Order Status'], ['Total Revenue'])).toBe(
			'SELECT `Order Status`, MEASURE(`Total Revenue`) AS `Total Revenue` FROM `cat`.`sch`.`orders_metrics` GROUP BY ALL');
	});

	it('totals measures when no dimension is chosen', () => {
		expect(metricViewQuery(ref, [], ['Order Count'])).toBe(
			'SELECT MEASURE(`Order Count`) AS `Order Count` FROM `cat`.`sch`.`orders_metrics`');
	});

	it('escapes backticks in names', () => {
		expect(metricViewQuery(ref, ['a`b'], [])).toContain('`a``b`');
	});

	it('lays the query out on lines when asked', () => {
		expect(metricViewQuery(ref, ['Order Status'], ['Order Count', 'Total Revenue'], true)).toBe([
			'SELECT',
			'  `Order Status`,',
			'  MEASURE(`Order Count`) AS `Order Count`,',
			'  MEASURE(`Total Revenue`) AS `Total Revenue`',
			'FROM `cat`.`sch`.`orders_metrics`',
			'GROUP BY ALL',
			'ORDER BY ALL',
		].join('\n'));
	});
});
