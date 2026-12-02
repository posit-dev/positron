/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { findDataConnectionNode, IDataConnectionRootNotFound } from './dataConnectionSchemaSummary.js';
import { IDataConnectionNodeDetailsDTO, IDataConnectionNodeDetailsItemDTO, IDataConnectionNodeDetailsSectionDTO, IDataConnectionNodeDTO } from './interfaces/dataConnectionDTOs.js';
import { IDataConnectionHandle } from './interfaces/dataConnectionDriver.js';

// Enough for the details of a wide table or a metric view with dozens of members, while keeping a
// single reply well inside an agent's context.
const DEFAULT_MAX_LINES = 400;

/**
 * Bounds for a {@link describeDataConnectionNode} call.
 */
export interface IDataConnectionDetailsSummaryOptions {
	// The most lines to return. Lines past the cap are dropped and counted in a final line.
	maxLines?: number;
}

/**
 * What {@link describeDataConnectionNode} found.
 *
 * - `described`: the node's details, rendered as Markdown lines.
 * - `not-found`: no node has that path; `resolvedPath` is the part of it that did resolve, and
 *   `candidateNames` the names that exist where the next one was looked for, closest first.
 * - `no-details`: the node exists but its driver offers no details for it.
 */
export type DataConnectionDetailsSummary =
	| { readonly status: 'described'; readonly kind: string; readonly lines: string[]; readonly truncated: boolean }
	| ({ readonly status: 'not-found' } & IDataConnectionRootNotFound)
	| { readonly status: 'no-details'; readonly kind: string };

/**
 * Renders text so it cannot break the line it is placed on: line breaks become spaces, and a
 * pipe -- the cell delimiter of a Markdown table -- is escaped.
 * @param text The text to render.
 */
function inline(text: string): string {
	return text.replace(/\r?\n|\r/g, ' ').replace(/\|/g, '\\|');
}

/**
 * Renders a code block, fenced so that any run of backticks inside it cannot end it early.
 * @param code The code.
 * @param languageId The language to tag the fence with, if known.
 * @param indent Text to put before each line, so a block can sit under a list item.
 */
function renderCode(code: string, languageId: string | undefined, indent = ''): string[] {
	const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map(run => run.length));
	const fence = '`'.repeat(Math.max(3, longestRun + 1));
	return [
		`${indent}${fence}${languageId ?? ''}`,
		...code.replace(/\s+$/, '').split(/\r?\n|\r/).map(line => `${indent}${line}`),
		`${indent}${fence}`,
	];
}

/**
 * Renders one item of an items section: `- name [kind] dataType: description`, then its code.
 * @param item The item.
 */
function renderItem(item: IDataConnectionNodeDetailsItemDTO): string[] {
	let line = `- ${inline(item.name)}`;
	if (item.kind) {
		line += ` [${inline(item.kind)}]`;
	}
	if (item.dataType) {
		line += ` ${inline(item.dataType)}`;
	}
	if (item.description) {
		line += `: ${inline(item.description)}`;
	}
	if (item.code === undefined || item.code.length === 0) {
		return [line];
	}
	// A one-line expression reads best inline; anything longer keeps its own block.
	if (!/[\r\n]/.test(item.code) && !item.code.includes('`')) {
		return [`${line} -- \`${item.code}\``];
	}
	return [line, ...renderCode(item.code, undefined, '  ')];
}

/**
 * Renders a list of sections as Markdown, giving each titled section a heading at `level`.
 * @param sections The sections.
 * @param level The heading level for these sections' titles, capped at 6.
 */
function renderSections(sections: readonly IDataConnectionNodeDetailsSectionDTO[], level: number): string[] {
	const heading = (title: string | undefined, suffix = ''): string[] =>
		title ? [`${'#'.repeat(Math.min(level, 6))} ${inline(title)}${suffix}`] : [];

	const lines: string[] = [];
	for (const section of sections) {
		switch (section.kind) {
			case 'properties':
				lines.push(...heading(section.title));
				for (const property of section.properties) {
					lines.push(`- ${inline(property.name)}: ${inline(property.value)}`);
				}
				break;
			case 'code':
				lines.push(...heading(section.title));
				lines.push(...renderCode(section.code, section.languageId));
				break;
			case 'table':
				lines.push(...heading(section.title));
				lines.push(`| ${section.columns.map(inline).join(' | ')} |`);
				lines.push(`|${section.columns.map(() => ' --- |').join('')}`);
				for (const row of section.rows) {
					lines.push(`| ${row.map(inline).join(' | ')} |`);
				}
				break;
			case 'items':
				lines.push(...heading(section.title));
				if (section.items.length === 0 && section.emptyText) {
					lines.push(inline(section.emptyText));
				}
				for (const item of section.items) {
					lines.push(...renderItem(item));
				}
				break;
			case 'group':
				lines.push(...heading(section.title, section.count === undefined ? '' : ` (${section.count})`));
				lines.push(...renderSections(section.sections, level + 1));
				break;
		}
	}
	return lines;
}

/**
 * Renders a node's details -- everything the details editor shows, every tab included -- as
 * Markdown lines an agent can read: tabs and titled sections become headings, properties and
 * items become list entries, code becomes fenced blocks, and tables stay tables.
 * @param details The details, as the driver returned them.
 */
export function renderDataConnectionDetails(details: IDataConnectionNodeDetailsDTO): string[] {
	const lines: string[] = [];
	if (details.description) {
		lines.push(inline(details.description));
	}
	lines.push(...renderSections(details.sections, 2));
	for (const tab of details.tabs ?? []) {
		lines.push(`## ${inline(tab.title)}`);
		lines.push(...renderSections(tab.sections, 3));
	}
	return lines;
}

/**
 * Finds the node a path of exact names leads to (see {@link findDataConnectionNode}) and renders
 * its details with {@link renderDataConnectionDetails}, capped at `maxLines`. Frees every node
 * handle it was given before returning, as the schema walk does.
 * @param handle The live data connection handle.
 * @param path The exact names from the root down, container rows left out.
 * @param options Bounds; see {@link IDataConnectionDetailsSummaryOptions}.
 * @param token Stops the lookup before its next fetch.
 */
export async function describeDataConnectionNode(
	handle: IDataConnectionHandle,
	path: readonly string[],
	options?: IDataConnectionDetailsSummaryOptions,
	token: CancellationToken = CancellationToken.None,
): Promise<DataConnectionDetailsSummary> {
	const maxLines = options?.maxLines ?? DEFAULT_MAX_LINES;
	const collected: number[] = [];
	const collect = (dtos: IDataConnectionNodeDTO[]): IDataConnectionNodeDTO[] => {
		for (const dto of dtos) {
			collected.push(dto.nodeHandle);
		}
		return dtos;
	};

	try {
		const lookup = await findDataConnectionNode(handle, path, collect, token);
		if (!lookup.found) {
			return { status: 'not-found', resolvedPath: lookup.resolvedPath, candidateNames: lookup.candidateNames };
		}
		const { node } = lookup;
		if (!node.hasDetails) {
			return { status: 'no-details', kind: node.kind };
		}

		const lines = renderDataConnectionDetails(await handle.nodeGetDetails(node.nodeHandle));
		if (lines.length <= maxLines) {
			return { status: 'described', kind: node.kind, lines, truncated: false };
		}
		const kept = lines.slice(0, Math.max(0, maxLines - 1));
		kept.push(`+${lines.length - kept.length} more lines`);
		return { status: 'described', kind: node.kind, lines: kept, truncated: true };
	} finally {
		handle.releaseNodes(collected);
	}
}
