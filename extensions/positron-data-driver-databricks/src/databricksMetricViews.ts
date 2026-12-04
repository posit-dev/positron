/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Tree nodes and details for Unity Catalog metric views, Databricks' semantic layer.
//
// Each schema has a Metric Views group, beside Tables and Views. A metric view expands to its
// Dimensions, Measures, and Joins, all from one `DESCRIBE TABLE EXTENDED ... AS JSON` shared by the
// node (see databricksMetricViewModel.ts). The node kinds are the semantic view kinds Snowflake's
// driver uses -- a metric view is a SemanticView, a measure is a Metric, a join is a Relationship --
// so the pane, the details editor, and the AI schema summary treat both alike.
//
// A metric view can't be read with SELECT *: its measures must be wrapped in MEASURE() and grouped.
// So rather than a row preview, "Open in Data Explorer" runs an aggregate query -- every dimension
// with every measure on the metric view; one dimension with every measure on a dimension; every
// dimension with one measure on a measure -- and the details show a ready-to-run query to start from.

import * as positron from 'positron';
import * as vscode from 'vscode';
import { propertiesSection, showTimestamp } from './databricksCatalogDetails.js';
import { DatabricksClient } from './databricksClient.js';
import type { IDatabricksPreviewHost } from './databricksNodes.js';
import { metadataString, quoteIdentifier, quoteLiteral, tableRef } from './databricksSql.js';
import {
	describeJsonDocument,
	describeMetricViewSql,
	isTimeType,
	MetricView,
	MetricViewField,
	MetricViewJoin,
	metricViewQuery,
	parseMetricView,
} from './databricksMetricViewModel.js';

/** A schema's metric views, by name, with their rows from information_schema.tables. */
export type MetricViewListing = Map<string, Record<string, unknown>>;

/**
 * Whether an error says the relation being queried does not exist -- here, that the catalog has no
 * information_schema, so is not a Unity Catalog catalog (see databricksNodes.ts).
 */
function isMissingRelationError(err: unknown): boolean {
	const message = err instanceof Error ? err.message : String(err ?? '');
	return /TABLE_OR_VIEW_NOT_FOUND|SCHEMA_NOT_FOUND|UNRESOLVED_[A-Z_]*RELATION|cannot be found|does not exist/i.test(message);
}

/**
 * Lists a schema's metric views from `<catalog>.information_schema.tables`.
 *
 * The metadata API that lists a schema's tables and views reports a metric view as a plain VIEW, so
 * information_schema, which reports it as METRIC_VIEW, is the only listing that tells them apart.
 * Metric views are a Unity Catalog feature, so a catalog without an information_schema has none, and
 * the failed lookup is an empty listing rather than an error.
 */
export async function listMetricViews(client: DatabricksClient, catalog: string, schemaName: string): Promise<MetricViewListing> {
	// The legacy Hive metastore has no information_schema; don't spend a query finding out.
	if (catalog === 'hive_metastore') {
		return new Map();
	}
	const sql = `SELECT table_name, table_owner, comment, created, last_altered FROM ${quoteIdentifier(catalog)}.information_schema.tables ` +
		// Filter on the catalog too: the `system` catalog's information_schema covers every catalog.
		`WHERE table_catalog = '${quoteLiteral(catalog)}' AND table_schema = '${quoteLiteral(schemaName)}' AND table_type = 'METRIC_VIEW'`;
	let rows: Array<Record<string, unknown>>;
	try {
		rows = (await client.query(sql)).rows;
	} catch (err) {
		if (!isMissingRelationError(err)) {
			throw err;
		}
		return new Map();
	}
	const listing: MetricViewListing = new Map();
	for (const row of rows) {
		const name = metadataString(row, ['table_name']);
		if (name) {
			listing.set(name, row);
		}
	}
	return listing;
}

/**
 * Creates the "Metric Views" group inside a schema.
 * @param listMetricViewsOnce The schema's metric views, shared with its Views group, which leaves them
 * out.
 */
export function createMetricViewsGroupNode(
	client: DatabricksClient,
	host: IDatabricksPreviewHost,
	catalog: string,
	schemaName: string,
	listMetricViewsOnce: () => Promise<MetricViewListing>
): positron.DataConnectionNode {
	return {
		name: vscode.l10n.t('Metric Views'),
		kind: positron.DataConnectionNodeKind.GroupSemanticViews,
		async getChildren() {
			const listing = await listMetricViewsOnce();
			return [...listing.keys()]
				.sort((a, b) => a.localeCompare(b))
				.map(name => createMetricViewNode(client, host, catalog, schemaName, name, listing.get(name)!));
		},
	};
}

/**
 * Memoizes an async load: concurrent and later calls share one result. A failed load is forgotten,
 * so the next call retries it.
 */
export function memoizeAsync<T>(load: () => Promise<T>): () => Promise<T> {
	let pending: Promise<T> | undefined;
	return () => {
		if (!pending) {
			const attempt = load();
			pending = attempt;
			attempt.catch(() => {
				if (pending === attempt) {
					pending = undefined;
				}
			});
		}
		return pending;
	};
}

/** Everything a metric view's member nodes need to know about where they live. */
interface MetricViewContext {
	readonly client: DatabricksClient;
	readonly host: IDatabricksPreviewHost;
	readonly catalog: string;
	readonly schemaName: string;
	readonly name: string;
	/** The metric view's quoted three-part reference. */
	readonly ref: string;
}

/**
 * Creates a metric view node. Expanding it and clicking it share one DESCRIBE, so neither repeats
 * the other's query; refreshing the tree rebuilds the node, and with it the DESCRIBE.
 * @param listingRow The metric view's row from information_schema.tables.
 */
function createMetricViewNode(
	client: DatabricksClient,
	host: IDatabricksPreviewHost,
	catalog: string,
	schemaName: string,
	name: string,
	listingRow: Record<string, unknown>
): positron.DataConnectionNode {
	const ref = tableRef(catalog, schemaName, name);
	const context: MetricViewContext = { client, host, catalog, schemaName, name, ref };
	const describe = memoizeAsync(async () =>
		parseMetricView(describeJsonDocument((await client.query(describeMetricViewSql(ref))).rows)));
	const K = positron.DataConnectionNodeKind;
	return {
		name,
		kind: K.SemanticView,
		path: ref,
		// What a metric view holds is its definition; its data is an aggregate query away, which
		// "Open in Data Explorer" runs. A double-click shouldn't start an aggregation over the whole
		// source on its own.
		defaultAction: 'details',
		async getChildren() {
			const view = await describe();
			const groups = [
				createMemberGroupNode(vscode.l10n.t('Dimensions'), K.GroupDimensions, view.dimensions.map(field => createFieldNode(context, view, field))),
				createMemberGroupNode(vscode.l10n.t('Measures'), K.GroupMetrics, view.measures.map(field => createFieldNode(context, view, field))),
			];
			// Joins are optional, and most metric views read a single table, so the group is shown only
			// when there are joins to list.
			if (view.joins.length > 0) {
				groups.push(createMemberGroupNode(vscode.l10n.t('Joins'), K.GroupRelationships, view.joins.map(join => createJoinNode(context, join))));
			}
			return groups;
		},
		async getDetails() {
			return metricViewDetails(context, await describe(), listingRow);
		},
		async preview() {
			const view = await describe();
			// With nothing to select, the only query left is SELECT *, which a metric view rejects.
			if (!hasFields(view)) {
				throw new Error(vscode.l10n.t('No dimensions or measures could be read from metric view {0}, so there is nothing to query.', name));
			}
			return host.previewQuery(
				client,
				[catalog, schemaName, name],
				metricViewQuery(ref, view.dimensions.map(f => f.name), view.measures.map(f => f.name)),
				name);
		},
	};
}

/**
 * Creates a group of a metric view's members. The members are already in hand, from the metric
 * view's DESCRIBE, so the group can say how many it holds before it is expanded.
 */
function createMemberGroupNode(name: string, kind: positron.DataConnectionNodeKind, members: positron.DataConnectionNode[]): positron.DataConnectionNode {
	return {
		name,
		kind,
		childCount: members.length,
		async getChildren() {
			return members;
		},
	};
}

/** The node kind of a dimension or measure: time dimensions are dimensions of a date or timestamp type. */
function fieldKind(field: MetricViewField): positron.DataConnectionNodeKind {
	const K = positron.DataConnectionNodeKind;
	return field.isMeasure ? K.Metric : isTimeType(field.dataType) ? K.TimeDimension : K.Dimension;
}

/** What a field is, in a word, for its details. */
function fieldDescription(field: MetricViewField): string {
	if (field.isMeasure) {
		return field.window.length > 0 ? vscode.l10n.t('Window measure') : vscode.l10n.t('Measure');
	}
	return isTimeType(field.dataType) ? vscode.l10n.t('Time dimension') : vscode.l10n.t('Dimension');
}

/**
 * Creates a dimension or measure node. Opening one in the Data Explorer breaks the metric view down
 * by it: a dimension with every measure, or a measure by every dimension.
 */
function createFieldNode(context: MetricViewContext, view: MetricView, field: MetricViewField): positron.DataConnectionNode {
	return {
		name: field.name,
		kind: fieldKind(field),
		// Like a column, a field shows its type.
		dataType: field.dataType,
		defaultAction: 'details',
		async getDetails() {
			return fieldDetails(context, view, field);
		},
		async preview() {
			const dimensions = field.isMeasure ? view.dimensions.map(f => f.name) : [field.name];
			const measures = field.isMeasure ? [field.name] : view.measures.map(f => f.name);
			return context.host.previewQuery(
				context.client,
				[context.catalog, context.schemaName, context.name, field.isMeasure ? 'measure' : 'dimension', field.name],
				metricViewQuery(context.ref, dimensions, measures),
				`${context.name}: ${field.name}`);
		},
	};
}

/**
 * Splits a join's source into a three-part name, when it is one -- the form a table or view takes.
 * Returns undefined for anything else, such as a SQL query.
 */
function threePartName(source: string | undefined): [string, string, string] | undefined {
	if (!source) {
		return undefined;
	}
	const parts: string[] = [];
	const pattern = /\s*(?:`(?<quoted>(?:[^`]|``)*)`|(?<bare>[A-Za-z0-9_]+))\s*(?<separator>\.|$)/y;
	let match: RegExpExecArray | null;
	while (pattern.lastIndex < source.length && (match = pattern.exec(source)) !== null) {
		const { quoted, bare, separator } = match.groups!;
		parts.push(quoted !== undefined ? quoted.replace(/``/g, '`') : bare);
		if (separator === '') {
			break;
		}
	}
	return parts.length === 3 && pattern.lastIndex >= source.length ? [parts[0], parts[1], parts[2]] : undefined;
}

/** Creates a join node. It shows the table it joins as its type, and opens that table's data. */
function createJoinNode(context: MetricViewContext, join: MetricViewJoin): positron.DataConnectionNode {
	const node: positron.DataConnectionNode = {
		// Aliases are unique within a metric view, and the tree has little room beside the joined
		// table's name, so the node goes by its alias; its details give the full alias path.
		name: join.name,
		kind: positron.DataConnectionNodeKind.Relationship,
		dataType: join.source,
		async getDetails() {
			return joinDetails(join);
		},
	};
	const target = threePartName(join.source);
	if (target) {
		const [catalog, schemaName, table] = target;
		node.path = tableRef(catalog, schemaName, table);
		node.defaultAction = 'details';
		// The joined object may be a table or a view; the kind only tags the dataset id.
		node.preview = () => context.host.previewObject(context.client, catalog, schemaName, table, 'table');
	}
	return node;
}

/** Turns a YAML key into a label: `currency_code` becomes "currency code". */
function words(key: string): string {
	return key.replace(/_/g, ' ');
}

/**
 * Describes a format hint in words, e.g. "currency, USD, exact 2 decimal places". The keys and
 * values are the YAML's own, so this follows the spec as it grows without tracking it.
 */
function formatSummary(format: Readonly<Record<string, unknown>> | undefined): string | undefined {
	if (!format) {
		return undefined;
	}
	const parts: string[] = [];
	if (format.type !== undefined) {
		parts.push(String(format.type).toLowerCase());
	}
	for (const [key, value] of Object.entries(format)) {
		if (key === 'type' || value === undefined || value === null) {
			continue;
		}
		if (key === 'decimal_places' && typeof value === 'object') {
			const places = value as Record<string, unknown>;
			const type = String(places.type ?? '').toLowerCase();
			parts.push(places.places !== undefined
				? vscode.l10n.t('{0} {1} decimal places', type, String(places.places)).trim()
				: vscode.l10n.t('{0} decimal places', type).trim());
		} else if (key === 'currency_code') {
			parts.push(String(value));
		} else if (typeof value === 'boolean') {
			if (value) {
				parts.push(words(key));
			}
		} else {
			parts.push(`${words(key)}: ${typeof value === 'object' ? JSON.stringify(value) : String(value).toLowerCase()}`);
		}
	}
	return parts.join(', ');
}

/** Describes a window measure's windows in words, e.g. "trailing 3 month over Order Month (last)". */
function windowSummary(field: MetricViewField): string | undefined {
	if (field.window.length === 0) {
		return undefined;
	}
	return field.window.map(w => {
		const over = w.order ? vscode.l10n.t('{0} over {1}', w.range, w.order) : w.range;
		return w.semiadditive ? vscode.l10n.t('{0} (semiadditive: {1})', over, w.semiadditive) : over;
	}).join('; ');
}

/** Builds an overview item for a dimension or measure: its icon, type, comment, and expression. */
function fieldItem(field: MetricViewField): positron.DataConnectionNodeDetailsItem {
	const notes = [
		field.comment,
		field.displayName && field.displayName !== field.name ? vscode.l10n.t('Display name: {0}', field.displayName) : undefined,
		field.synonyms.length > 0 ? vscode.l10n.t('Synonyms: {0}', field.synonyms.join(', ')) : undefined,
		field.window.length > 0 ? vscode.l10n.t('Window: {0}', windowSummary(field)!) : undefined,
	].filter((note): note is string => note !== undefined && note.length > 0);
	return {
		name: field.name,
		kind: fieldKind(field),
		dataType: field.dataType,
		description: notes.length > 0 ? notes.join(' | ') : undefined,
		code: field.expr,
	};
}

/** Describes a join's condition as SQL. */
function joinCondition(join: MetricViewJoin): string | undefined {
	if (join.on) {
		return join.on;
	}
	return join.using.length > 0 ? `USING (${join.using.join(', ')})` : undefined;
}

/** Builds an overview item for a join. */
function joinItem(join: MetricViewJoin): positron.DataConnectionNodeDetailsItem {
	return {
		name: join.path,
		kind: positron.DataConnectionNodeKind.Relationship,
		dataType: join.source,
		description: vscode.l10n.t('Many rows map to one {0} row.', join.source ?? join.name),
		code: joinCondition(join),
	};
}

/** A group section of the overview. */
function overviewGroup(
	title: string,
	groupKind: positron.DataConnectionNodeKind,
	items: positron.DataConnectionNodeDetailsItem[],
	emptyText: string
): positron.DataConnectionNodeDetailsGroupSection {
	return {
		kind: 'group',
		title,
		count: items.length,
		// The overview's groups mirror the tree's, by name, so each heading can show its node.
		treePath: [{ kind: groupKind, name: title }],
		sections: [{ kind: 'items', items, emptyText }],
	};
}

/**
 * Builds the details of a metric view:
 * - an Overview: where it reads from, its filter, owner and comment, then its dimensions, measures,
 *   and joins with their expressions;
 * - a Query tab with a query to start from, since MEASURE() is what newcomers to metric views
 *   most often trip over;
 * - a Definition tab with its YAML.
 */
function metricViewDetails(context: MetricViewContext, view: MetricView, listingRow: Record<string, unknown>): positron.DataConnectionNodeDetails {
	const K = positron.DataConnectionNodeKind;
	const overview: positron.DataConnectionNodeDetailsSection[] = [
		...propertiesSection([
			{ name: vscode.l10n.t('Path'), value: context.ref },
			{ name: vscode.l10n.t('Source'), value: view.source },
			{ name: vscode.l10n.t('Filter'), value: view.filter },
			{ name: vscode.l10n.t('Owner'), value: view.owner ?? metadataString(listingRow, ['table_owner']) },
			{ name: vscode.l10n.t('Created'), value: showTimestamp(view.created ?? listingRow.created) },
			{ name: vscode.l10n.t('Last Altered'), value: showTimestamp(listingRow.last_altered) },
			{ name: vscode.l10n.t('Materialized'), value: view.materialized === undefined ? undefined : view.materialized ? vscode.l10n.t('Yes') : vscode.l10n.t('No') },
			{ name: vscode.l10n.t('Spec Version'), value: view.version },
			{ name: vscode.l10n.t('Comment'), value: view.comment ?? metadataString(listingRow, ['comment']) },
		]),
		overviewGroup(vscode.l10n.t('Dimensions'), K.GroupDimensions, view.dimensions.map(fieldItem), vscode.l10n.t('No dimensions')),
		overviewGroup(vscode.l10n.t('Measures'), K.GroupMetrics, view.measures.map(fieldItem), vscode.l10n.t('No measures')),
	];
	if (view.joins.length > 0) {
		overview.push(overviewGroup(vscode.l10n.t('Joins'), K.GroupRelationships, view.joins.map(joinItem), vscode.l10n.t('No joins')));
	}

	const definition: positron.DataConnectionNodeDetailsSection[] = view.definition
		? [
			...(view.definitionError ? propertiesSection([{ name: vscode.l10n.t('Could Not Parse'), value: view.definitionError }]) : []),
			{ kind: 'code', languageId: 'yaml', code: view.definition },
		]
		: propertiesSection([{ name: vscode.l10n.t('Unavailable'), value: vscode.l10n.t('The definition is not available to the current user.') }]);

	return {
		description: vscode.l10n.t('Metric view'),
		sections: [],
		tabs: [
			{ title: vscode.l10n.t('Overview'), sections: overview },
			{ title: vscode.l10n.t('Query'), sections: querySections(context, view) },
			{ title: vscode.l10n.t('Definition'), sections: definition },
		],
	};
}

/** Whether any dimension or measure of the metric view could be read, so it has something to select. */
function hasFields(view: MetricView): boolean {
	return view.dimensions.length > 0 || view.measures.length > 0;
}

/**
 * Builds the sections that show how to query a metric view: a query by its first dimension (by its
 * first time dimension, if it has one, since that's the breakdown most people want first), a query
 * by every dimension, and a short guide to how a metric view is queried. The example queries are left
 * out when no dimensions or measures could be read, since there is nothing to select.
 */
function querySections(context: MetricViewContext, view: MetricView): positron.DataConnectionNodeDetailsSection[] {
	const firstDimension = view.dimensions.find(f => isTimeType(f.dataType)) ?? view.dimensions[0];
	const measures = view.measures.map(f => f.name);
	const examples: positron.DataConnectionNodeDetailsSection[] = hasFields(view) ? [
		{
			kind: 'code',
			title: vscode.l10n.t('Example'),
			languageId: 'sql',
			code: metricViewQuery(context.ref, firstDimension ? [firstDimension.name] : [], measures, true),
		},
		{
			kind: 'code',
			title: vscode.l10n.t('All Dimensions and Measures'),
			languageId: 'sql',
			code: metricViewQuery(context.ref, view.dimensions.map(f => f.name), measures, true),
		},
	] : [];
	return [
		...examples,
		{
			kind: 'items',
			title: vscode.l10n.t('How to Query'),
			items: [
				{ name: vscode.l10n.t('Wrap each measure in MEASURE()'), description: vscode.l10n.t('Measures are aggregations, computed for each group the query asks for. SELECT * fails on a metric view.') },
				{ name: vscode.l10n.t('Group by the dimensions you select'), description: vscode.l10n.t('GROUP BY ALL groups by every dimension in the SELECT list. Leave dimensions out to total the measures.') },
				{ name: vscode.l10n.t('Filter on dimensions with WHERE'), description: vscode.l10n.t('A WHERE clause filters rows before measures are computed; the metric view\'s own filter always applies.') },
			],
		},
	];
}

/** Builds the details of a dimension or measure. */
function fieldDetails(context: MetricViewContext, view: MetricView, field: MetricViewField): positron.DataConnectionNodeDetails {
	const sections: positron.DataConnectionNodeDetailsSection[] = [
		...propertiesSection([
			{ name: vscode.l10n.t('Data Type'), value: field.dataType },
			{ name: vscode.l10n.t('Display Name'), value: field.displayName },
			{ name: vscode.l10n.t('Synonyms'), value: field.synonyms.join(', ') },
			{ name: vscode.l10n.t('Format'), value: formatSummary(field.format) },
			{ name: vscode.l10n.t('Window'), value: windowSummary(field) },
			{ name: vscode.l10n.t('Comment'), value: field.comment },
		]),
	];
	if (field.expr) {
		sections.push({ kind: 'code', title: vscode.l10n.t('Expression'), languageId: 'sql', code: field.expr });
	}
	const dimensions = field.isMeasure
		? [(view.dimensions.find(f => isTimeType(f.dataType)) ?? view.dimensions[0])?.name].filter((name): name is string => name !== undefined)
		: [field.name];
	// A dimension's example shows a few measures, enough to show the pattern while staying short.
	const measures = field.isMeasure ? [field.name] : view.measures.slice(0, 3).map(f => f.name);
	sections.push({
		kind: 'code',
		title: vscode.l10n.t('Example Query'),
		languageId: 'sql',
		code: metricViewQuery(context.ref, dimensions, measures, true),
	});
	return { description: fieldDescription(field), sections };
}

/** Builds the details of a join. */
function joinDetails(join: MetricViewJoin): positron.DataConnectionNodeDetails {
	const sections: positron.DataConnectionNodeDetailsSection[] = propertiesSection([
		{ name: vscode.l10n.t('Alias'), value: join.name },
		{ name: vscode.l10n.t('Alias Path'), value: join.depth > 0 ? join.path : undefined },
		{ name: vscode.l10n.t('Joins'), value: join.source },
		{ name: vscode.l10n.t('Reached Through'), value: join.depth > 0 ? join.path.slice(0, join.path.length - join.name.length - 1) : undefined },
	]);
	const condition = joinCondition(join);
	if (condition) {
		sections.push({ kind: 'code', title: vscode.l10n.t('Condition'), languageId: 'sql', code: condition });
	}
	sections.push({
		kind: 'items',
		items: [{
			name: vscode.l10n.t('Referring to its columns'),
			description: vscode.l10n.t('Dimension and measure expressions reach this table\'s columns as {0}.<column>.', join.path),
		}],
	});
	return { description: vscode.l10n.t('Join'), sections };
}
