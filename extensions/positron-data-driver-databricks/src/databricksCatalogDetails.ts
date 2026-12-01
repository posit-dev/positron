/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Details for the Unity Catalog objects in a Databricks connection's tree: catalogs, schemas,
// tables, views, volumes, and the files in volumes. Each comes from the DESCRIBE command for its
// kind, which Unity Catalog and `hive_metastore` both answer, so no details lean on
// information_schema except tags, which are a Unity Catalog feature and are left out when missing.
//
// The details editor renders whatever a node's getDetails() returns (see positron.d.ts); the
// Snowflake driver's details are the model for these.

import * as positron from 'positron';
import * as vscode from 'vscode';
import { DatabricksClient } from './databricksClient.js';
import { formatFileSize } from './fileSize.js';
import { jsonTypeName, describeJsonDocument } from './databricksMetricViewModel.js';
import { describeTableSql, metadataString, parseDescribeRows, quoteIdentifier, quoteLiteral, tableRef } from './databricksSql.js';

/** A name/value pair for a properties section; pairs with no value are left out. */
type Property = { name: string; value: string | undefined };

/** Formats a value for display, or returns undefined when there's nothing to show. */
function show(value: unknown): string | undefined {
	if (value === null || value === undefined) {
		return undefined;
	}
	if (value instanceof Date) {
		return value.toLocaleString();
	}
	const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
	return text.trim().length > 0 ? text : undefined;
}

/**
 * Formats a timestamp for display in local time. Accepts ISO strings, epoch milliseconds (as a number,
 * bigint, or digit string), Dates, and the `2023-11-21 AD at 18:11:17 UTC` form DESCRIBE CATALOG and
 * DESCRIBE SCHEMA print; anything else is shown as it came.
 */
export function showTimestamp(value: unknown): string | undefined {
	if (value instanceof Date) {
		return value.toLocaleString();
	}
	// Epoch milliseconds. A BIGINT column (LIST's modification_time) arrives as a bigint.
	if (typeof value === 'number' || typeof value === 'bigint' || (typeof value === 'string' && /^\d{12,}$/.test(value))) {
		return new Date(Number(value)).toLocaleString();
	}
	const text = show(value);
	if (text === undefined || text === 'UNKNOWN') {
		return undefined;
	}
	const described = /^(?<date>\d{4}-\d{2}-\d{2}) AD at (?<time>\d{2}:\d{2}:\d{2}) UTC$/.exec(text);
	if (described?.groups) {
		return new Date(`${described.groups.date}T${described.groups.time}Z`).toLocaleString();
	}
	const time = /^\d{4}-\d{2}-\d{2}T/.test(text) ? Date.parse(text) : NaN;
	return isNaN(time) ? text : new Date(time).toLocaleString();
}

/**
 * Builds a properties section, leaving out the pairs with no value or an empty one; no section when
 * none has one.
 */
export function propertiesSection(properties: Property[], title?: string): positron.DataConnectionNodeDetailsSection[] {
	const present = properties.filter((property): property is { name: string; value: string } => property.value !== undefined && property.value.length > 0);
	return present.length > 0 ? [{ kind: 'properties', title, properties: present }] : [];
}

/**
 * Runs a details load that may fail, turning a failure into a section saying why, so the rest of the
 * details still show.
 */
async function settle(load: () => Promise<positron.DataConnectionNodeDetailsSection[]>): Promise<positron.DataConnectionNodeDetailsSection[]> {
	try {
		return await load();
	} catch (error) {
		return [{ kind: 'properties', properties: [{ name: vscode.l10n.t('Unavailable'), value: error instanceof Error ? error.message : String(error) }] }];
	}
}

/** Runs a query whose failure only means a detail goes missing. */
async function optional<T>(load: () => Promise<T>): Promise<T | undefined> {
	try {
		return await load();
	} catch {
		return undefined;
	}
}

/**
 * Parses the `Properties` value DESCRIBE SCHEMA EXTENDED reports, `((key,value), (key,value))`, into
 * pairs. Returns an empty list for a value in any other shape.
 */
function parseDescribeProperties(value: string | undefined): [string, string][] {
	if (!value) {
		return [];
	}
	const pairs: [string, string][] = [];
	// DESCRIBE does not escape the pairs, so a key that holds a comma or a parenthesis, or a value
	// that holds a parenthesis, is not read correctly.
	const pattern = /\((?<key>[^(),]+),(?<value>[^()]*)\)/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(value)) !== null) {
		pairs.push([match.groups!.key.trim(), match.groups!.value.trim()]);
	}
	return pairs;
}

/** A Properties tab of key/value rows, or none when there are no properties. */
function propertiesTab(pairs: [string, string][]): positron.DataConnectionNodeDetailsTab[] {
	if (pairs.length === 0) {
		return [];
	}
	// The ones people set come first; Delta's and Unity Catalog's own bookkeeping follow.
	const isSystem = (key: string) => /^(delta|io\.unitycatalog|unity\.catalog|spark|clusterByAuto|clusteringColumns|metric_view)\b/.test(key);
	const sorted = [...pairs].sort(([a], [b]) => Number(isSystem(a)) - Number(isSystem(b)) || a.localeCompare(b));
	return [{
		title: vscode.l10n.t('Properties'),
		sections: [{ kind: 'table', columns: [vscode.l10n.t('Name'), vscode.l10n.t('Value')], rows: sorted.map(([k, v]) => [k, v]) }],
	}];
}

/**
 * Reads the info rows of `DESCRIBE CATALOG` / `DESCRIBE SCHEMA` (name/value pairs under
 * version-specific column names) into an ordered list.
 */
function infoRows(rows: Array<Record<string, unknown>>): [string, string][] {
	return rows
		.map(row => [
			metadataString(row, ['info_name', 'database_description_item']),
			metadataString(row, ['info_value', 'database_description_value']),
		] as [string, string])
		.filter(([name]) => name.length > 0);
}

/** Tags as `key` or `key: value`, for one line of a properties section. */
function tagList(rows: Array<Record<string, unknown>> | undefined): string | undefined {
	if (!rows || rows.length === 0) {
		return undefined;
	}
	return rows
		.map(row => {
			const name = metadataString(row, ['tag_name']);
			const value = metadataString(row, ['tag_value']);
			return value ? `${name}: ${value}` : name;
		})
		.join(', ');
}

/**
 * Reads Unity Catalog tags from an information_schema tags view; undefined where there are none to read.
 * @param where Further conditions, beyond the catalog, that pick out the object's tags.
 */
async function tags(client: DatabricksClient, catalog: string, view: string, where?: string): Promise<Array<Record<string, unknown>> | undefined> {
	// The legacy Hive metastore has no information_schema and no tags; don't spend a query finding out.
	if (catalog === 'hive_metastore') {
		return undefined;
	}
	// Filter on the catalog too: the `system` catalog's information_schema covers every catalog in the
	// metastore.
	const conditions = [`catalog_name = '${quoteLiteral(catalog)}'`, ...(where ? [where] : [])].join(' AND ');
	return optional(async () =>
		(await client.query(`SELECT * FROM ${quoteIdentifier(catalog)}.information_schema.${view} WHERE ${conditions}`)).rows);
}

/** Builds the details of a catalog, from `DESCRIBE CATALOG EXTENDED` and its tags. */
export async function catalogDetails(client: DatabricksClient, catalog: string): Promise<positron.DataConnectionNodeDetails> {
	const [info, catalogTags] = await Promise.all([
		settle(async () => {
			const rows = infoRows((await client.query(`DESCRIBE CATALOG EXTENDED ${quoteIdentifier(catalog)}`)).rows);
			return propertiesSection(rows
				.filter(([name]) => name !== 'Catalog Name')
				.map(([name, value]) => ({ name, value: /\bAt$/.test(name) ? showTimestamp(value) : show(value) })));
		}),
		tags(client, catalog, 'catalog_tags'),
	]);
	return {
		description: vscode.l10n.t('Catalog'),
		sections: [
			...propertiesSection([{ name: vscode.l10n.t('Path'), value: quoteIdentifier(catalog) }]),
			...info,
			...propertiesSection([{ name: vscode.l10n.t('Tags'), value: tagList(catalogTags) }]),
		],
	};
}

/** Builds the details of a schema, from `DESCRIBE SCHEMA EXTENDED` and its tags. */
export async function schemaDetails(client: DatabricksClient, catalog: string, schemaName: string): Promise<positron.DataConnectionNodeDetails> {
	let pairs: [string, string][] = [];
	const [info, schemaTags] = await Promise.all([
		settle(async () => {
			const rows = infoRows((await client.query(`DESCRIBE SCHEMA EXTENDED ${quoteIdentifier(catalog)}.${quoteIdentifier(schemaName)}`)).rows);
			pairs = parseDescribeProperties(rows.find(([name]) => name === 'Properties')?.[1]);
			return propertiesSection(rows
				.filter(([name]) => name !== 'Catalog Name' && name !== 'Namespace Name' && name !== 'Properties')
				.map(([name, value]) => ({ name, value: show(value) })));
		}),
		tags(client, catalog, 'schema_tags', `schema_name = '${quoteLiteral(schemaName)}'`),
	]);
	const overview = [
		...propertiesSection([{ name: vscode.l10n.t('Path'), value: `${quoteIdentifier(catalog)}.${quoteIdentifier(schemaName)}` }]),
		...info,
		...propertiesSection([{ name: vscode.l10n.t('Tags'), value: tagList(schemaTags) }]),
	];
	const extra = propertiesTab(pairs);
	return extra.length === 0
		? { description: vscode.l10n.t('Schema'), sections: overview }
		: { description: vscode.l10n.t('Schema'), sections: [], tabs: [{ title: vscode.l10n.t('Overview'), sections: overview }, ...extra] };
}

/** What a table's `type` says it is, in words. */
function relationDescription(type: string | undefined, kind: 'table' | 'view', provider: string | undefined): string {
	switch ((type ?? '').toUpperCase()) {
		case 'MANAGED': return provider && provider.toLowerCase() !== 'delta' ? vscode.l10n.t('Managed {0} table', provider) : vscode.l10n.t('Managed table');
		case 'EXTERNAL': return vscode.l10n.t('External table');
		case 'STREAMING_TABLE': return vscode.l10n.t('Streaming table');
		case 'MATERIALIZED_VIEW': return vscode.l10n.t('Materialized view');
		case 'FOREIGN': return vscode.l10n.t('Foreign table');
		case 'VIEW': return vscode.l10n.t('View');
		default: return kind === 'view' ? vscode.l10n.t('View') : vscode.l10n.t('Table');
	}
}

/**
 * Loads a table's or view's details. `DESCRIBE TABLE EXTENDED ... AS JSON` supplies nearly all of it
 * in one query; `DESCRIBE DETAIL` adds a Delta table's size and file count, and information_schema
 * adds Unity Catalog tags. Older runtimes that can't answer AS JSON still get the columns, from the
 * plain DESCRIBE the tree itself uses.
 */
export async function relationDetails(
	client: DatabricksClient,
	catalog: string,
	schemaName: string,
	name: string,
	kind: 'table' | 'view'
): Promise<positron.DataConnectionNodeDetails> {
	const ref = tableRef(catalog, schemaName, name);
	let doc: Record<string, unknown>;
	try {
		doc = describeJsonDocument((await client.query(`DESCRIBE TABLE EXTENDED ${ref} AS JSON`)).rows);
	} catch (error) {
		const columns = await settle(async () => [columnsSection(parseDescribeRows((await client.query(describeTableSql(ref))).rows)
			.map(column => ({ name: column.name, dataType: column.dataType })))]);
		return {
			description: kind === 'view' ? vscode.l10n.t('View') : vscode.l10n.t('Table'),
			sections: [],
			tabs: [
				{
					title: vscode.l10n.t('Overview'), sections: [
						...propertiesSection([{ name: vscode.l10n.t('Path'), value: ref }]),
						...propertiesSection([{ name: vscode.l10n.t('Unavailable'), value: error instanceof Error ? error.message : String(error) }]),
					]
				},
				{ title: vscode.l10n.t('Columns'), sections: columns },
			],
		};
	}

	const type = show(doc.type);
	const provider = show(doc.provider);
	const isDelta = provider?.toLowerCase() === 'delta' && kind === 'table';
	// The tag views name the schema column `schema_name`, unlike information_schema.tables.
	const tableWhere = `schema_name = '${quoteLiteral(schemaName)}' AND table_name = '${quoteLiteral(name)}'`;
	const [detail, tableTags, columnTags] = await Promise.all([
		isDelta ? optional(async () => (await client.query(`DESCRIBE DETAIL ${ref}`)).rows[0]) : Promise.resolve(undefined),
		tags(client, catalog, 'table_tags', tableWhere),
		tags(client, catalog, 'column_tags', tableWhere),
	]);

	const listed = (value: unknown) => Array.isArray(value) && value.length > 0 ? value.map(String).join(', ') : undefined;
	const overview = propertiesSection([
		{ name: vscode.l10n.t('Path'), value: ref },
		{ name: vscode.l10n.t('Type'), value: type },
		{ name: vscode.l10n.t('Format'), value: provider },
		{ name: vscode.l10n.t('Owner'), value: show(doc.owner) },
		{ name: vscode.l10n.t('Created'), value: showTimestamp(doc.created_time) },
		{ name: vscode.l10n.t('Last Modified'), value: showTimestamp(detail?.lastModified) },
		{ name: vscode.l10n.t('Size'), value: detail?.sizeInBytes !== undefined && detail?.sizeInBytes !== null ? formatFileSize(Number(detail.sizeInBytes)) : undefined },
		{ name: vscode.l10n.t('Files'), value: detail?.numFiles !== undefined && detail?.numFiles !== null ? Number(detail.numFiles).toLocaleString() : undefined },
		{ name: vscode.l10n.t('Partitioned By'), value: listed(doc.partition_columns) },
		{ name: vscode.l10n.t('Clustered By'), value: listed(doc.clustering_columns) },
		{ name: vscode.l10n.t('Location'), value: show(doc.location) },
		{ name: vscode.l10n.t('Tags'), value: tagList(tableTags) },
		{ name: vscode.l10n.t('Comment'), value: show(doc.comment) },
	]);

	const tagsByColumn = new Map<string, Array<Record<string, unknown>>>();
	for (const row of columnTags ?? []) {
		const column = metadataString(row, ['column_name']);
		tagsByColumn.set(column, [...(tagsByColumn.get(column) ?? []), row]);
	}
	const columns = (Array.isArray(doc.columns) ? doc.columns as Array<Record<string, unknown>> : []).map(column => {
		const columnName = String(column.name);
		const columnTagList = tagList(tagsByColumn.get(columnName));
		const comment = show(column.comment);
		return {
			name: columnName,
			dataType: jsonTypeName(column.type),
			description: [comment, columnTagList ? vscode.l10n.t('Tags: {0}', columnTagList) : undefined].filter(Boolean).join(' | ') || undefined,
		};
	});

	const tabs: positron.DataConnectionNodeDetailsTab[] = [
		{ title: vscode.l10n.t('Overview'), sections: overview },
		{ title: vscode.l10n.t('Columns'), sections: [columnsSection(columns)] },
	];
	const viewText = show(doc.view_text);
	if (kind === 'view' || viewText) {
		tabs.push({
			title: vscode.l10n.t('Definition'),
			sections: viewText
				? [{ kind: 'code', languageId: 'sql', code: viewText }]
				: propertiesSection([{ name: vscode.l10n.t('Unavailable'), value: vscode.l10n.t('The definition is not available to the current user.') }]),
		});
	}
	const properties = doc.table_properties && typeof doc.table_properties === 'object'
		? Object.entries(doc.table_properties as Record<string, unknown>).map(([k, v]) => [k, String(v)] as [string, string])
		: [];
	tabs.push(...propertiesTab(properties));
	return { description: relationDescription(type, kind, provider), sections: [], tabs };
}

/** The Columns tab's list. */
function columnsSection(columns: Array<{ name: string; dataType?: string; description?: string }>): positron.DataConnectionNodeDetailsSection {
	return {
		kind: 'items',
		items: columns.map(column => ({ ...column, kind: positron.DataConnectionNodeKind.Field })),
		emptyText: vscode.l10n.t('No columns'),
	};
}

/** Builds the details of a volume, from `DESCRIBE VOLUME`. */
export async function volumeDetails(client: DatabricksClient, catalog: string, schemaName: string, volumeName: string, path: string): Promise<positron.DataConnectionNodeDetails> {
	const sections = await settle(async () => {
		const row = (await client.query(`DESCRIBE VOLUME ${tableRef(catalog, schemaName, volumeName)}`)).rows[0] ?? {};
		return propertiesSection([
			{ name: vscode.l10n.t('Path'), value: path },
			{ name: vscode.l10n.t('Type'), value: show(row.volume_type) },
			{ name: vscode.l10n.t('Owner'), value: show(row.owner) },
			{ name: vscode.l10n.t('Storage Location'), value: show(row.storage_location) },
			{ name: vscode.l10n.t('Comment'), value: show(row.comment) },
		]);
	});
	return { description: vscode.l10n.t('Volume'), sections };
}

/** Builds the details of a file in a volume, from its row in the `LIST` of its directory. */
export function fileDetails(path: string, row: Record<string, unknown>): positron.DataConnectionNodeDetails {
	const size = row.size === null || row.size === undefined ? undefined : Number(row.size);
	return {
		description: vscode.l10n.t('File'),
		sections: propertiesSection([
			{ name: vscode.l10n.t('Path'), value: path },
			{ name: vscode.l10n.t('Size'), value: size === undefined || !isFinite(size) ? undefined : `${formatFileSize(size)} (${size.toLocaleString()} bytes)` },
			{ name: vscode.l10n.t('Last Modified'), value: showTimestamp(row.modification_time) },
		]),
	};
}
