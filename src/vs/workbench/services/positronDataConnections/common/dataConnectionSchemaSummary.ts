/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { quoteCompactToken } from './dataConnectionCompactFormat.js';
import { IDataConnectionNodeDTO } from './interfaces/dataConnectionDTOs.js';
import { DataConnectionNodeKind, IDataConnectionHandle } from './interfaces/dataConnectionDriver.js';

// Defaults keep a single summarization call cheap for both the driver (bounded number of
// nodeGetChildren round-trips) and the consumer (bounded JSON payload size).
const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_NODES_PER_LEVEL = 50;
const DEFAULT_MAX_TOTAL_NODES = 500;

// Node kinds that only group sibling nodes for display (e.g. "Tables", "Views") and carry no schema
// information of their own. Exported because revealing a row in the pane has to walk past the same
// rows this summary flattens away. A set of strings rather than of kinds because what it is checked
// against is a DTO's kind, which is whatever string the driver sent.
export const CONTAINER_ONLY_KINDS: ReadonlySet<string> = new Set<string>([
	DataConnectionNodeKind.GroupDatabases,
	DataConnectionNodeKind.GroupCatalogs,
	DataConnectionNodeKind.GroupSchemas,
	DataConnectionNodeKind.GroupTables,
	DataConnectionNodeKind.GroupViews,
	DataConnectionNodeKind.GroupColumns,
	DataConnectionNodeKind.GroupIndexes,
	DataConnectionNodeKind.GroupVolumes,
	DataConnectionNodeKind.GroupStages,
	DataConnectionNodeKind.GroupSemanticViews,
	DataConnectionNodeKind.GroupLogicalTables,
	DataConnectionNodeKind.GroupRelationships,
	DataConnectionNodeKind.GroupFacts,
	DataConnectionNodeKind.GroupDimensions,
	DataConnectionNodeKind.GroupTimeDimensions,
	DataConnectionNodeKind.GroupNamedFilters,
	DataConnectionNodeKind.GroupMetrics,
	DataConnectionNodeKind.GroupDerivedMetrics,
]);

// Node kinds whose children are files rather than schema, and so are summarized as leaves: the walk
// records the node itself and stops, without expanding it or counting what it holds. A Unity Catalog
// volume or a Snowflake stage can hold thousands of files, the listing changes far more often than a
// table definition does, and listing it costs a round-trip to the warehouse -- so what a consumer
// wants from a *schema* summary is that the volume exists, not an arbitrary 50 of its filenames.
//
// This is deliberately a separate rule from the depth cap. Leaving a kind out of
// CONTAINER_ONLY_KINDS also keeps its contents out of the default 4 levels, but only by accident of
// arithmetic, and it does not avoid the work: at the depth limit the walk still fetches a node's
// children in order to count them (see summarizeSiblings), so the listing is paid for and then
// discarded. Stating the intent here instead skips the fetch outright.
const SUMMARY_LEAF_KINDS: ReadonlySet<string> = new Set<string>([
	DataConnectionNodeKind.Volume,
	DataConnectionNodeKind.Stage,
]);

// The node kind a driver reports a table's or view's columns as. Columns are the bulk of any
// schema, and unlike every other kind they are pure leaves, so the renderer folds them onto their
// parent's line instead of giving each one a line of its own.
const COLUMN_KIND = DataConnectionNodeKind.Field;

// The characters a rendered schema line uses as delimiters: `.` between path segments, `,` between
// folded columns, `:` between a column and its type, the brackets around a node's kind and its
// column list, and the space that separates a line's path, kind, dataType, `PK` and `+<n> more`
// parts. A name containing one of these is quoted; see quoteCompactToken. The space matters as
// much as the rest: `Order Details` and `timestamp without time zone` are both ordinary names in a
// real schema, and left unquoted a consumer splitting a line on spaces reads them as several parts.
const SCHEMA_UNSAFE_CHARACTERS = '.,:()[] ';

/**
 * Bounds for a {@link summarizeDataConnectionSchema} call. All fields default when omitted; see
 * DEFAULT_MAX_DEPTH, DEFAULT_MAX_NODES_PER_LEVEL, DEFAULT_MAX_TOTAL_NODES.
 */
export interface IDataConnectionSchemaSummaryOptions {
	// Maximum depth of real (non-container) nodes in the returned tree. Root-level nodes are
	// depth 1. Container nodes (see CONTAINER_ONLY_KINDS) are flattened and don't consume a depth
	// level.
	maxDepth?: number;

	// Maximum number of nodes returned under any single parent (or at the root), after container
	// flattening. Extra siblings are counted into that parent's truncatedChildCount rather than
	// dropped without a trace.
	maxNodesPerLevel?: number;

	// Maximum number of nodes in the entire summary, across all levels combined. Once reached, no
	// further nodes are added anywhere in the tree.
	maxTotalNodes?: number;

	// The object to start the walk from, as the exact names on its path (container rows such as
	// "Tables" left out) -- e.g. a catalog and schema. Its children become the summary's root
	// level, so the depth and node caps apply below it rather than being spent on the rest of the
	// connection. Omitted, the walk starts at the connection's root.
	rootPath?: readonly string[];
}

/**
 * A single node in the schema tree the walk builds. Rendered to compact lines (see
 * {@link renderSchemaLines}) for the callers that want a summary to read, and carried as-is on
 * {@link IDataConnectionSchemaSummary.nodes} for the ones that navigate the structure.
 */
export interface IDataConnectionSchemaNode {
	name: string;
	kind: string; // Normally a DataConnectionNodeKind value; see IDataConnectionNodeDTO.kind
	dataType?: string;
	isPrimaryKey?: boolean;

	// Present only when this node has at least one included child.
	children?: IDataConnectionSchemaNode[];

	// Number of this node's children left out of the summary by a maxDepth, maxNodesPerLevel, or
	// maxTotalNodes cap. Present only when at least one child was left out.
	truncatedChildCount?: number;

	// Why this node's children could not be listed, when the driver failed to list them -- a
	// foreign catalog whose source is unreachable, say. The rest of the walk carries on.
	unreadable?: string;
}

/**
 * A bounded, JSON-serializable summary of a data connection's schema tree, produced by
 * {@link summarizeDataConnectionSchema}.
 */
export interface IDataConnectionSchemaSummary {
	// Identifies the connection instance the schema was read from (the handle's RPC connection
	// handle, stringified).
	instanceId: string;

	// The schema, one line per object, in walk order. See {@link renderSchemaLines} for the grammar.
	lines: string[];

	// True if any cap (maxDepth, maxNodesPerLevel, maxTotalNodes) truncated the output.
	truncated: boolean;

	// Set when the walk was asked to start at an object (rootPath) that does not exist; `lines` is
	// then empty.
	rootNotFound?: IDataConnectionRootNotFound;
}

/**
 * Where a path to an object stopped resolving, so a caller can correct it rather than guess again.
 */
export interface IDataConnectionRootNotFound {
	// The leading names that did resolve.
	readonly resolvedPath: readonly string[];

	// Names that do exist where the next name was looked for, closest to it first, capped at
	// MAX_CANDIDATE_NAMES.
	readonly candidateNames: readonly string[];
}

// Mutable counters threaded through the recursive walk. summarizeDataConnectionSchema allocates
// one of these per call; sharing it across recursive calls is what makes maxTotalNodes a global
// (not per-branch) budget.
interface IWalkState {
	totalNodes: number;
	truncated: boolean;
}

/**
 * Whether a node is a column that can be folded onto its parent's line. A column with children of
 * its own (a struct field, say) or with children left out by a cap has more to report than the
 * folded form can carry, so it keeps its own line.
 * @param node The node to test.
 */
function isFoldableColumn(node: IDataConnectionSchemaNode): boolean {
	return node.kind === COLUMN_KIND
		&& node.children === undefined
		&& node.truncatedChildCount === undefined;
}

/**
 * Renders one folded column: `<name>[:<dataType>][ PK]`.
 * @param node The column node.
 */
function renderColumn(node: IDataConnectionSchemaNode): string {
	const name = quoteCompactToken(node.name, SCHEMA_UNSAFE_CHARACTERS);
	const dataType = node.dataType === undefined
		? ''
		: `:${quoteCompactToken(node.dataType, SCHEMA_UNSAFE_CHARACTERS)}`;

	return `${name}${dataType}${node.isPrimaryKey ? ' PK' : ''}`;
}

/**
 * Renders a schema tree as one line per object, in walk order. This is the payload's whole shape:
 * a nested JSON tree spends most of its bytes repeating the keys `name`, `kind`, `dataType` and
 * `children` once per node, which is pure overhead for a consumer that only wants to know which
 * tables and columns exist. Folding columns onto their table's line and naming each object by its
 * fully qualified path carries the same information in roughly half the characters -- and the
 * qualified path is what a query needs anyway.
 *
 * The grammar of a line is:
 *
 *     <path> [<kind>][ <dataType>][ PK][ (<column>, ...)][ +<n> more]
 *
 * where `<path>` is the dot-joined names from the root, `<column>` is a folded child column, and
 * `+<n> more` reports children a cap left out (see
 * {@link IDataConnectionSchemaNode.truncatedChildCount}). Any name containing a delimiter is
 * quoted as a JSON string. For example:
 *
 *     sales.public [schema]
 *     sales.public.orders [table] (order_id:integer PK, customer_id:integer, total:numeric)
 *     sales.public.events [table] (id:bigint PK) +37 more
 *     sales.raw [schema] +12 more
 *
 * @param nodes The sibling nodes to render.
 * @param prefix The qualified path of their parent, or undefined at the root. Tested against
 * undefined rather than for truthiness: a parent whose rendered name is empty still contributes a
 * path segment, and treating it as the root would render its descendants one level shallower than
 * the schema really is.
 */
function renderSchemaLines(nodes: readonly IDataConnectionSchemaNode[], prefix?: string): string[] {
	const lines: string[] = [];

	for (const node of nodes) {
		const name = quoteCompactToken(node.name, SCHEMA_UNSAFE_CHARACTERS);
		const path = prefix === undefined ? name : `${prefix}.${name}`;

		// A stray column at a level of its own (no parent to fold onto) still reports its type, so
		// dataType is rendered here as well as in the folded form. The kind is quoted like the rest:
		// every DataConnectionNodeKind value is delimiter-free, but the DTO carries it as a plain
		// string, so a nonconforming driver can't break the line grammar.
		let line = `${path} [${quoteCompactToken(node.kind, SCHEMA_UNSAFE_CHARACTERS)}]`;
		if (node.dataType !== undefined) {
			line += ` ${quoteCompactToken(node.dataType, SCHEMA_UNSAFE_CHARACTERS)}`;
		}
		if (node.isPrimaryKey) {
			line += ' PK';
		}

		const children = node.children ?? [];
		const columns = children.filter(isFoldableColumn);
		if (columns.length > 0) {
			line += ` (${columns.map(renderColumn).join(', ')})`;
		}
		if (node.truncatedChildCount !== undefined) {
			line += ` +${node.truncatedChildCount} more`;
		}
		if (node.unreadable !== undefined) {
			line += ` !unreadable ${JSON.stringify(node.unreadable)}`;
		}
		lines.push(line);

		// Everything that was not folded gets its own line, under this node's path.
		lines.push(...renderSchemaLines(children.filter(child => !isFoldableColumn(child)), path));
	}

	return lines;
}

/**
 * Finds the node a path of names leads to, as {@link findDataConnectionNode} reports it.
 */
export type DataConnectionNodeLookup =
	| { readonly found: true; readonly node: IDataConnectionNodeDTO }
	| ({ readonly found: false } & IDataConnectionRootNotFound);

// The most candidate names a failed lookup reports; enough to show the near misses in a catalog
// or schema without listing all of a large one.
const MAX_CANDIDATE_NAMES = 20;

/**
 * Orders the names that exist at a level by how close each is to the name that was not found: the
 * same name in another case first, then names that start with or are the start of it, then names
 * that contain it or are contained in it, then the rest in listed order. Capped at
 * MAX_CANDIDATE_NAMES.
 * @param names The names listed at the level, in driver order.
 * @param wanted The name that was not found.
 */
function rankCandidateNames(names: readonly string[], wanted: string): string[] {
	const target = wanted.toLowerCase();
	const rank = (name: string): number => {
		const candidate = name.toLowerCase();
		if (candidate === target) {
			return 0;
		}
		if (candidate.startsWith(target) || target.startsWith(candidate)) {
			return 1;
		}
		if (candidate.includes(target) || target.includes(candidate)) {
			return 2;
		}
		return 3;
	};
	return [...new Set(names)]
		.map((name, index) => ({ name, index, rank: rank(name) }))
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.slice(0, MAX_CANDIDATE_NAMES)
		.map(({ name }) => name);
}

/**
 * Walks down a connection's tree to the node a path of exact names leads to. Container rows (see
 * CONTAINER_ONLY_KINDS) are looked through rather than named, matching the paths getSchema
 * prints, and are opened only when no real node at that level has the name -- so finding a table
 * opens "Tables" but not "Views" or "Volumes" when the table is listed first. Where two nodes at
 * one level share a name (a dimension and a join of a metric view, say) the first one the driver
 * listed wins.
 *
 * Every node handle the lookup is given is passed to `collect`, so the caller can release them
 * once it has finished with the node it found.
 * @param handle The live data connection handle.
 * @param path The exact names from the root down.
 * @param collect Receives every DTO list the lookup fetched.
 * @param token Stops the lookup before its next fetch, which then rejects with a CancellationError.
 */
export async function findDataConnectionNode(
	handle: IDataConnectionHandle,
	path: readonly string[],
	collect: (dtos: IDataConnectionNodeDTO[]) => IDataConnectionNodeDTO[],
	token: CancellationToken = CancellationToken.None,
): Promise<DataConnectionNodeLookup> {
	const fetch = async (dto: IDataConnectionNodeDTO | undefined): Promise<IDataConnectionNodeDTO[]> => {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (dto === undefined) {
			return collect(await handle.getChildren({ retainNodes: true }));
		}
		return dto.hasGetChildren ? collect(await handle.nodeGetChildren(dto.nodeHandle)) : [];
	};

	// Searches one level for `name`: the real nodes listed directly first, then -- breadth first --
	// the contents of each container row, which cost a fetch apiece.
	// Returns the names of every real node it looked at when there is no match, which by then is
	// the whole level: each container was opened.
	const findAtLevel = async (dtos: IDataConnectionNodeDTO[], name: string): Promise<IDataConnectionNodeDTO | string[]> => {
		const seen: string[] = [];
		let pending = dtos;
		while (pending.length > 0) {
			const match = pending.find(dto => !CONTAINER_ONLY_KINDS.has(dto.kind) && dto.name === name);
			if (match) {
				return match;
			}
			seen.push(...pending.filter(dto => !CONTAINER_ONLY_KINDS.has(dto.kind)).map(dto => dto.name));
			const containers = pending.filter(dto => CONTAINER_ONLY_KINDS.has(dto.kind));
			pending = [];
			for (const container of containers) {
				pending.push(...await fetch(container));
			}
		}
		return seen;
	};

	let current: IDataConnectionNodeDTO | undefined;
	for (let index = 0; index < path.length; index++) {
		const next = await findAtLevel(await fetch(current), path[index]);
		if (Array.isArray(next)) {
			return { found: false, resolvedPath: path.slice(0, index), candidateNames: rankCandidateNames(next, path[index]) };
		}
		current = next;
	}
	return current === undefined
		? { found: false, resolvedPath: [], candidateNames: [] }
		: { found: true, node: current };
}

// The longest reason an unreadable node carries; a driver error can run to a stack of SQL.
const MAX_UNREADABLE_LENGTH = 200;

/**
 * The first non-empty line of an error's message, capped at MAX_UNREADABLE_LENGTH: the part that
 * says what went wrong, without the query text or stack a driver error often carries after it.
 * @param err The error.
 */
function firstLineOf(err: unknown): string {
	const message = err instanceof Error ? err.message : String(err);
	const line = message.split(/\r?\n/).map(text => text.trim()).find(text => text.length > 0) ?? 'unknown error';
	return line.length > MAX_UNREADABLE_LENGTH ? `${line.slice(0, MAX_UNREADABLE_LENGTH - 3)}...` : line;
}

/**
 * The walk's own output: the schema as a tree, before it is rendered to lines.
 */
export interface IDataConnectionSchemaWalk {
	// The schema tree, in walk order.
	nodes: IDataConnectionSchemaNode[];

	// Root-level siblings a cap left out. Reported separately because, unlike deeper levels, the
	// root has no parent node to carry a truncatedChildCount.
	omitted: number;

	// True if any cap (maxDepth, maxNodesPerLevel, maxTotalNodes) truncated the output.
	truncated: boolean;

	// Set when options.rootPath named an object the walk could not find; the tree is then empty.
	rootNotFound?: IDataConnectionRootNotFound;
}

/**
 * Recursively walks a data connection's schema tree via {@link IDataConnectionHandle.getChildren}
 * and {@link IDataConnectionHandle.nodeGetChildren}, producing a bounded tree. Container-only node
 * kinds (see CONTAINER_ONLY_KINDS) are flattened into their parent since they add no schema
 * information of their own, and file-holding kinds (see SUMMARY_LEAF_KINDS) are recorded without
 * being expanded. Output is bounded by maxDepth, maxNodesPerLevel, and maxTotalNodes; whenever a
 * cap leaves children out, the parent node is annotated with truncatedChildCount rather than the
 * data being dropped silently.
 *
 * Exposed alongside {@link summarizeDataConnectionSchema} because the two consumers want different
 * things from the same walk. Assistant wants the compact lines and would only pay for a tree it
 * cannot read; the extension API hands the schema to callers that navigate it -- a SQL editor
 * resolving a table to its columns -- and would have to parse the lines back into a tree.
 * @param handle The live data connection handle to walk.
 * @param options Bounds for the walk; see {@link IDataConnectionSchemaSummaryOptions}.
 * @param token Stops the walk before its next fetch, which then rejects with a CancellationError.
 *   A caller that has stopped waiting would otherwise leave it querying the database to the end.
 */
export async function walkDataConnectionSchema(
	handle: IDataConnectionHandle,
	options?: IDataConnectionSchemaSummaryOptions,
	token: CancellationToken = CancellationToken.None,
): Promise<IDataConnectionSchemaWalk> {
	const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
	const maxNodesPerLevel = options?.maxNodesPerLevel ?? DEFAULT_MAX_NODES_PER_LEVEL;
	const maxTotalNodes = options?.maxTotalNodes ?? DEFAULT_MAX_TOTAL_NODES;

	const state: IWalkState = { totalNodes: 0, truncated: false };

	// Every node handle the walk is given, so they can be freed when it is done. The walk shares the
	// connection's handle space with the Data Connections pane; see the root fetch below.
	const collected: number[] = [];
	const collect = (dtos: IDataConnectionNodeDTO[]): IDataConnectionNodeDTO[] => {
		for (const dto of dtos) {
			collected.push(dto.nodeHandle);
		}
		return dtos;
	};

	const fetchChildren = async (dto: IDataConnectionNodeDTO): Promise<IDataConnectionNodeDTO[]> => {
		if (!dto.hasGetChildren) {
			return [];
		}
		// Checked before each fetch, as each one is a query against the database.
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		return collect(await handle.nodeGetChildren(dto.nodeHandle));
	};

	// Expands container-only kinds (e.g. "Tables", "Columns" group nodes) in place, replacing each
	// with its own children -- recursively, in case a driver nests containers -- so the caller sees
	// a flat list of only the real, schema-bearing nodes at this level. Done as its own pass (rather
	// than inline while budgeting) so every real node is counted against maxNodesPerLevel/
	// maxTotalNodes exactly once, regardless of how many container levels it was nested under.
	async function flattenContainers(dtos: IDataConnectionNodeDTO[]): Promise<IDataConnectionNodeDTO[]> {
		const flattened: IDataConnectionNodeDTO[] = [];
		for (const dto of dtos) {
			if (CONTAINER_ONLY_KINDS.has(dto.kind)) {
				flattened.push(...await flattenContainers(await fetchChildren(dto)));
			} else {
				flattened.push(dto);
			}
		}
		return flattened;
	}

	/**
	 * Summarizes one sibling list -- the children of a single node, or the root list -- after
	 * flattening container-only kinds directly into it. `depth` is the depth these (real) nodes
	 * occupy; container nodes are transparent and don't consume a depth level, so their flattened
	 * contents share the depth of the list they were flattened into. Returns the accepted nodes
	 * plus a count of siblings left out by the maxNodesPerLevel/maxTotalNodes budgets.
	 */
	async function summarizeSiblings(dtos: IDataConnectionNodeDTO[], depth: number): Promise<{ nodes: IDataConnectionSchemaNode[]; omitted: number }> {
		const nodes: IDataConnectionSchemaNode[] = [];
		let omitted = 0;

		for (const dto of await flattenContainers(dtos)) {
			if (nodes.length >= maxNodesPerLevel || state.totalNodes >= maxTotalNodes) {
				omitted++;
				state.truncated = true;
				continue;
			}
			state.totalNodes++;

			const node: IDataConnectionSchemaNode = { name: dto.name, kind: dto.kind };
			if (dto.dataType !== undefined) {
				node.dataType = dto.dataType;
			}
			if (dto.isPrimaryKey !== undefined) {
				node.isPrimaryKey = dto.isPrimaryKey;
			}
			nodes.push(node);

			// A file-holding node (see SUMMARY_LEAF_KINDS) is recorded and left unexpanded, so no
			// listing is fetched and no truncatedChildCount is reported for it.
			if (dto.hasGetChildren && !SUMMARY_LEAF_KINDS.has(dto.kind)) {
				// One object the driver cannot list -- a foreign catalog whose source is down, an
				// object the user may not read -- is reported on its own line, not allowed to fail
				// the summary of everything else. Only the listing of this node's own children is
				// guarded; a failure further down is caught by the node it belongs to.
				let children: IDataConnectionNodeDTO[];
				try {
					children = await fetchChildren(dto);
					if (depth >= maxDepth) {
						children = await flattenContainers(children);
					}
				} catch (err) {
					if (isCancellationError(err)) {
						throw err;
					}
					node.unreadable = firstLineOf(err);
					continue;
				}
				if (depth < maxDepth) {
					const result = await summarizeSiblings(children, depth + 1);
					if (result.nodes.length > 0) {
						node.children = result.nodes;
					}
					if (result.omitted > 0) {
						node.truncatedChildCount = result.omitted;
						state.truncated = true;
					}
				} else if (children.length > 0) {
					// At the depth limit: report that (real) children exist without descending into them.
					node.truncatedChildCount = children.length;
					state.truncated = true;
				}
			}
		}

		return { nodes, omitted };
	}

	// Fetched without freeing the handles already handed out: an ordinary top-level fetch is a
	// refresh that does, and would leave the Data Connections pane's rows -- an expanded "Tables",
	// a reveal walking down to a table -- pointing at handles that no longer exist.
	if (token.isCancellationRequested) {
		throw new CancellationError();
	}
	try {
		let roots: IDataConnectionNodeDTO[];
		if (options?.rootPath === undefined || options.rootPath.length === 0) {
			roots = collect(await handle.getChildren({ retainNodes: true }));
		} else {
			const lookup = await findDataConnectionNode(handle, options.rootPath, collect, token);
			if (!lookup.found) {
				return {
					nodes: [],
					omitted: 0,
					truncated: false,
					rootNotFound: { resolvedPath: lookup.resolvedPath, candidateNames: lookup.candidateNames },
				};
			}
			roots = await fetchChildren(lookup.node);
		}
		const { nodes, omitted } = await summarizeSiblings(roots, 1);
		return { nodes, omitted, truncated: state.truncated };
	} finally {
		handle.releaseNodes(collected);
	}
}

/**
 * Renders a data connection's schema as a bounded, plain JSON-serializable summary suitable for
 * handing to Assistant: one compact line per schema object (see {@link renderSchemaLines}), rather
 * than a nested tree that would spend most of its size on repeated JSON keys.
 * @param handle The live data connection handle to summarize.
 * @param options Bounds for the walk; see {@link IDataConnectionSchemaSummaryOptions}.
 */
export async function summarizeDataConnectionSchema(
	handle: IDataConnectionHandle,
	options?: IDataConnectionSchemaSummaryOptions,
): Promise<IDataConnectionSchemaSummary> {
	const { nodes, omitted, truncated, rootNotFound } = await walkDataConnectionSchema(handle, options);

	// Lines under a root object keep their full path from the connection down, so each one still
	// names its object the way getLineage and getDetails expect.
	const prefix = options?.rootPath?.length
		? options.rootPath.map(name => quoteCompactToken(name, SCHEMA_UNSAFE_CHARACTERS)).join('.')
		: undefined;

	// Root-level siblings have no parent line to carry a truncatedChildCount, so objects a cap
	// leaves out at the root get their own trailing `+<n> more` line -- otherwise they would be the
	// one place the summary drops data with nothing but the bare `truncated` flag to show for it.
	const lines = renderSchemaLines(nodes, prefix);
	if (omitted > 0) {
		lines.push(`+${omitted} more`);
	}

	const summary: IDataConnectionSchemaSummary = {
		instanceId: String(handle.handle),
		lines,
		truncated,
	};
	if (rootNotFound) {
		summary.rootNotFound = rootNotFound;
	}
	return summary;
}
