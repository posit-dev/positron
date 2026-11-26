/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The model of a Unity Catalog metric view, read from `DESCRIBE TABLE EXTENDED ... AS JSON`.
//
// A metric view is Databricks' semantic layer: a YAML definition over a source table (or query, or
// other metric view) that names its dimensions (grouping attributes), its measures (aggregations,
// queried through MEASURE()), and the joins that reach dimension tables. It is listed with the
// relations of its schema, with the table type METRIC_VIEW.
//
// One `DESCRIBE TABLE EXTENDED ... AS JSON` returns nearly everything about one:
// - `columns`: each dimension and measure, in definition order, with its resolved data type, its
//   comment, and `is_measure` set on measures. Agent metadata -- `display_name`, `synonyms`, and
//   `format` -- arrives under `metadata`.
// - `view_text`: the YAML definition itself, which is the only place the expressions, the filter,
//   the joins, and window specs live.
// - `owner`, `created_time`, `comment`, and `table_properties` (which also carry the source and
//   filter as `metric_view.from.name` and `metric_view.where`).
//
// The columns are taken as the authority on what the view exposes and in what order (they are what
// a query can reference), and the YAML is read for what only it holds. A YAML that fails to parse
// still leaves a usable model: every dimension and measure, without expressions.
//
// This module does not import `vscode` or `positron`, so it can be unit tested with Vitest.

import * as yaml from 'js-yaml';
import { quoteIdentifier } from './databricksSql.js';

/** A dimension or measure of a metric view. */
export interface MetricViewField {
	/** The name, as queried (backtick-quoted when it has spaces). */
	readonly name: string;
	/** Whether this is a measure (queried through MEASURE()) rather than a dimension. */
	readonly isMeasure: boolean;
	/** The resolved Databricks data type, e.g. `decimal(28,2)`. */
	readonly dataType?: string;
	/** The field's comment. */
	readonly comment?: string;
	/** The SQL expression that defines it. */
	readonly expr?: string;
	/** A human-readable label for visualizations. */
	readonly displayName?: string;
	/** Alternate names, used by Genie and other agents to match how people ask. */
	readonly synonyms: readonly string[];
	/** The display format hint, e.g. `{ type: 'currency', currency_code: 'USD' }`. */
	readonly format?: Readonly<Record<string, unknown>>;
	/** The window specs of a window measure (trailing, cumulative, period-over-period). */
	readonly window: readonly MetricViewWindow[];
}

/** One window spec of a window measure. */
export interface MetricViewWindow {
	/** The dimension that orders the window. */
	readonly order: string;
	/** The range, e.g. `trailing 3 month`, `cumulative`, `current`. */
	readonly range: string;
	/** The value used when the order dimension is not grouped on: `first` or `last`. */
	readonly semiadditive?: string;
}

/** A join of a metric view, flattened out of its nesting. */
export interface MetricViewJoin {
	/** The join's alias. */
	readonly name: string;
	/**
	 * The alias path that reaches it from the metric view's source, e.g. `dim_orders.dim_customer`
	 * for a join nested under `dim_orders`. This is how a dimension expression refers to its columns.
	 */
	readonly path: string;
	/** The joined table or view, as written in the definition. */
	readonly source?: string;
	/** The join condition (`on`), when the join uses one. */
	readonly on?: string;
	/** The join columns (`using`), when the join uses them. */
	readonly using: readonly string[];
	/** How deeply the join is nested: 0 for a join from the source itself. */
	readonly depth: number;
}

/** Everything known about a metric view. */
export interface MetricView {
	/** The YAML definition, as stored. */
	readonly definition?: string;
	/** The YAML spec version, e.g. `1.1`. */
	readonly version?: string;
	/** The source: a table, view, metric view, or SQL query. */
	readonly source?: string;
	/** The filter applied to every query, as a SQL boolean expression. */
	readonly filter?: string;
	/** The metric view's comment. */
	readonly comment?: string;
	/** Who owns it. */
	readonly owner?: string;
	/** When it was created, as reported (ISO 8601). */
	readonly created?: string;
	/** Whether materialization is configured. */
	readonly materialized?: boolean;
	/** The dimensions, in definition order. */
	readonly dimensions: readonly MetricViewField[];
	/** The measures, in definition order. */
	readonly measures: readonly MetricViewField[];
	/** The joins, depth-first in definition order. */
	readonly joins: readonly MetricViewJoin[];
	/** Why the YAML definition could not be read, when it couldn't. */
	readonly definitionError?: string;
}

/** Reads a value as a non-empty string, or undefined. */
function str(value: unknown): string | undefined {
	if (value === null || value === undefined) {
		return undefined;
	}
	const text = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
	return text.length > 0 ? text : undefined;
}

/** Reads a value as an object, or undefined. */
function obj(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Reads a value as an array of objects, dropping anything else. */
function objects(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.map(obj).filter((item): item is Record<string, unknown> => item !== undefined) : [];
}

/** Reads a value as a list of strings. A single string is a list of one. */
function strings(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.map(str).filter((item): item is string => item !== undefined);
	}
	const single = str(value);
	return single === undefined ? [] : [single];
}

/**
 * Renders a type from DESCRIBE ... AS JSON (e.g. `{ name: 'decimal', precision: 28, scale: 2 }`) the
 * way plain DESCRIBE renders it (`decimal(28,2)`), so types read the same everywhere in the tree.
 */
export function jsonTypeName(type: unknown): string | undefined {
	if (typeof type === 'string') {
		return type;
	}
	const t = obj(type);
	const name = str(t?.name);
	if (!t || !name) {
		return undefined;
	}
	switch (name) {
		case 'decimal':
			return t.precision !== undefined ? `decimal(${t.precision},${t.scale ?? 0})` : 'decimal';
		case 'varchar':
		case 'char':
			return t.length !== undefined ? `${name}(${t.length})` : name;
		case 'array':
			return `array<${jsonTypeName(t.element_type) ?? '?'}>`;
		case 'map':
			return `map<${jsonTypeName(t.key_type) ?? '?'},${jsonTypeName(t.value_type) ?? '?'}>`;
		case 'struct':
			return `struct<${objects(t.fields).map(field => `${str(field.name) ?? '?'}:${jsonTypeName(field.type) ?? '?'}`).join(',')}>`;
		case 'timestamp_ltz':
			// DESCRIBE calls the session-local timestamp plain `timestamp`.
			return 'timestamp';
		default:
			return name;
	}
}

/**
 * Turns the format hint DESCRIBE reports in a column's metadata (`{ currency: { currency_code:
 * 'USD' } }`) into the shape the YAML spells it in (`{ type: 'currency', currency_code: 'USD' }`),
 * so formats read the same whichever one they came from.
 */
function normalizeFormat(format: unknown): Record<string, unknown> | undefined {
	const f = obj(format);
	if (!f) {
		return undefined;
	}
	if (f.type !== undefined) {
		return f;
	}
	const keys = Object.keys(f);
	if (keys.length === 1) {
		return { type: keys[0], ...(obj(f[keys[0]]) ?? {}) };
	}
	return f;
}

/** Flattens a definition's (possibly nested) joins, depth first. */
function flattenJoins(joins: unknown, parent: string, depth: number, out: MetricViewJoin[]): MetricViewJoin[] {
	for (const join of objects(joins)) {
		const name = str(join.name);
		if (!name) {
			continue;
		}
		const path = parent ? `${parent}.${name}` : name;
		out.push({
			name,
			path,
			source: str(join.source),
			on: str(join.on),
			using: strings(join.using),
			depth,
		});
		flattenJoins(join.joins, path, depth + 1, out);
	}
	return out;
}

/** Reads one window spec, accepting the list form (`window: [...]`) and the single-object form. */
function windows(value: unknown): MetricViewWindow[] {
	const list = Array.isArray(value) ? objects(value) : obj(value) ? [obj(value)!] : [];
	return list
		.map(w => ({ order: str(w.order) ?? '', range: str(w.range) ?? '', semiadditive: str(w.semiadditive) }))
		.filter(w => w.order.length > 0 || w.range.length > 0);
}

/**
 * Parses a metric view's `DESCRIBE TABLE EXTENDED ... AS JSON` document.
 * @param describe The parsed JSON document.
 */
export function parseMetricView(describe: Record<string, unknown>): MetricView {
	const definition = str(describe.view_text);
	let spec: Record<string, unknown> = {};
	let definitionError: string | undefined;
	if (definition) {
		try {
			spec = obj(yaml.load(definition)) ?? {};
		} catch (err) {
			definitionError = err instanceof Error ? err.message : String(err);
		}
	}

	// The YAML's own entries, by name, for what only the YAML holds.
	const specFields = new Map<string, Record<string, unknown>>();
	for (const entry of [...objects(spec.dimensions), ...objects(spec.measures)]) {
		const name = str(entry.name);
		if (name) {
			specFields.set(name, entry);
		}
	}
	const specMeasures = new Set(objects(spec.measures).map(entry => str(entry.name)));

	const fields: MetricViewField[] = [];
	const columns = objects(describe.columns);
	if (columns.length > 0) {
		for (const column of columns) {
			const name = str(column.name);
			if (!name) {
				continue;
			}
			const entry = specFields.get(name) ?? {};
			const metadata = obj(column.metadata) ?? {};
			fields.push({
				name,
				isMeasure: column.is_measure === true || (column.is_measure === undefined && specMeasures.has(name)),
				dataType: jsonTypeName(column.type),
				comment: str(column.comment) ?? str(entry.comment),
				expr: str(entry.expr),
				displayName: str(metadata.display_name) ?? str(entry.display_name),
				synonyms: strings(metadata.synonyms ?? entry.synonyms),
				format: normalizeFormat(entry.format ?? metadata.format),
				window: windows(entry.window),
			});
		}
	} else {
		// No columns reported: fall back on the YAML alone.
		for (const [name, entry] of specFields) {
			fields.push({
				name,
				isMeasure: specMeasures.has(name),
				comment: str(entry.comment),
				expr: str(entry.expr),
				displayName: str(entry.display_name),
				synonyms: strings(entry.synonyms),
				format: normalizeFormat(entry.format),
				window: windows(entry.window),
			});
		}
	}

	const properties = obj(describe.table_properties) ?? {};
	const materializedProperty = str(properties['metric_view.materialization.enabled']);
	return {
		definition,
		version: str(spec.version),
		source: str(spec.source) ?? str(properties['metric_view.from.name']) ?? str(properties['metric_view.from.sql']),
		filter: str(spec.filter) ?? str(properties['metric_view.where']),
		comment: str(describe.comment) ?? str(spec.comment),
		owner: str(describe.owner),
		created: str(describe.created_time),
		materialized: materializedProperty !== undefined ? materializedProperty.toLowerCase() === 'true' : spec.materialization !== undefined ? true : undefined,
		dimensions: fields.filter(field => !field.isMeasure),
		measures: fields.filter(field => field.isMeasure),
		joins: flattenJoins(spec.joins, '', 0, []),
		definitionError,
	};
}

/** The SQL that describes a metric view as JSON. `ref` is an already-quoted reference. */
export function describeMetricViewSql(ref: string): string {
	return `DESCRIBE TABLE EXTENDED ${ref} AS JSON`;
}

/**
 * Reads the JSON document out of a `DESCRIBE ... AS JSON` result, which comes back as a single row
 * with a single `json_metadata` column.
 */
export function describeJsonDocument(rows: Array<Record<string, unknown>>): Record<string, unknown> {
	const row = rows[0] ?? {};
	const text = row.json_metadata ?? Object.values(row)[0];
	if (typeof text !== 'string') {
		throw new Error('DESCRIBE AS JSON returned no document');
	}
	return obj(JSON.parse(text)) ?? {};
}

/** Whether a data type is a date or timestamp, which makes its dimension a time dimension. */
export function isTimeType(dataType: string | undefined): boolean {
	const base = (dataType ?? '').trim().toLowerCase().split(/[(<\s]/)[0];
	return base === 'date' || base.startsWith('timestamp');
}

/**
 * Builds an aggregate query over a metric view: the given dimensions, each measure through
 * MEASURE(), grouped by every dimension. Each measure keeps its own name as its column name, so
 * the result reads like the metric view itself.
 * @param ref The metric view's quoted reference.
 * @param dimensions The dimensions to group by. With none, the measures are totalled.
 * @param measures The measures to compute.
 * @param pretty Whether to lay the query out on several lines, for reading and copying.
 */
export function metricViewQuery(ref: string, dimensions: readonly string[], measures: readonly string[], pretty = false): string {
	const select = [
		...dimensions.map(quoteIdentifier),
		...measures.map(name => `MEASURE(${quoteIdentifier(name)}) AS ${quoteIdentifier(name)}`),
	];
	if (select.length === 0) {
		select.push('*');
	}
	const groupBy = dimensions.length > 0 ? 'GROUP BY ALL' : undefined;
	if (!pretty) {
		return [`SELECT ${select.join(', ')}`, `FROM ${ref}`, groupBy].filter(Boolean).join(' ');
	}
	return [
		'SELECT',
		select.map((item, index) => `  ${item}${index < select.length - 1 ? ',' : ''}`).join('\n'),
		`FROM ${ref}`,
		...(groupBy ? [groupBy] : []),
		...(dimensions.length > 0 ? ['ORDER BY ALL'] : []),
	].join('\n');
}
