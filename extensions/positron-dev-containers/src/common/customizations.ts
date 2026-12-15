/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as jsonc from 'jsonc-parser';

/**
 * Editor customizations collected from dev container metadata.
 *
 * Dev containers carry tool-specific settings under `customizations`. Positron
 * reads both `customizations.vscode` (so existing dev containers work as-is)
 * and `customizations.positron`; when both define the same item, the Positron
 * value wins.
 *
 * Supported properties (see https://containers.dev/supporting and VS Code's
 * devContainer.vscode.schema.json):
 * - `extensions`: extension IDs to install; `-publisher.name` removes an ID
 *   added earlier, and `publisher.name@version` pins a version
 * - `settings`: machine settings written into the container
 * - `mcp`: MCP server configuration (`servers` and `inputs`)
 */
export interface EditorCustomizations {
	/** Extensions to install, in order, without any removed ones */
	extensions: string[];

	/** Machine settings to write into the container */
	settings: Record<string, unknown>;

	/** MCP servers, keyed by name */
	mcpServers: Record<string, unknown>;

	/** MCP inputs referenced by the servers */
	mcpInputs: McpInput[];

	/** Entries of `extensions` that are not valid extension IDs, and were skipped */
	invalidExtensions?: string[];
}

/**
 * An MCP input variable definition; only the `id` is interpreted.
 */
interface McpInput {
	id: string;
	[key: string]: unknown;
}

/**
 * The customization objects, keyed by tool, that Positron reads. They are
 * applied in this order, so later ones win.
 */
const TOOL_KEYS = ['vscode', 'positron'] as const;

/**
 * Formatting used when editing JSON files in the container.
 */
const FORMATTING: jsonc.FormattingOptions = { tabSize: 1, insertSpaces: false, eol: '\n' };

/**
 * Valid `extensions` entries, per the VS Code dev container schema: an
 * optional removal marker, `publisher.name`, and an optional version or
 * `@prerelease`. Entries are also interpolated into a shell script, so
 * anything else is ignored.
 */
const EXTENSION_ENTRY = /^-?[a-z0-9A-Z][a-z0-9A-Z-]*\.[a-z0-9A-Z][a-z0-9A-Z-]*(@[a-z0-9A-Z.+-]+)?$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns the extension ID of an `extensions` entry, without the removal
 * marker or version suffix, in lower case for comparison.
 */
function extensionKey(entry: string): string {
	return entry.replace(/^-/, '').replace(/@.*$/, '').toLowerCase();
}

/**
 * Parses the `devcontainer.metadata` label of a dev container image, which
 * holds an array of metadata entries (one per Feature and per config that
 * contributed to the image). Returns an empty list if the label is absent or
 * cannot be parsed.
 */
export function parseImageMetadataLabel(label: string | undefined): unknown[] {
	if (!label) {
		return [];
	}
	try {
		const parsed = JSON.parse(label);
		if (Array.isArray(parsed)) {
			return parsed;
		}
		return isPlainObject(parsed) ? [parsed] : [];
	} catch {
		return [];
	}
}

/**
 * Returns the tool customization objects of a metadata entry or
 * devcontainer.json, in the order they apply. The deprecated top-level
 * `extensions` and `settings` properties count as VS Code customizations.
 */
function toolCustomizations(entry: unknown): Record<string, unknown>[] {
	if (!isPlainObject(entry)) {
		return [];
	}
	const result: Record<string, unknown>[] = [];
	if (entry.extensions !== undefined || entry.settings !== undefined) {
		result.push({ extensions: entry.extensions, settings: entry.settings });
	}
	const customizations = entry.customizations;
	if (isPlainObject(customizations)) {
		for (const tool of TOOL_KEYS) {
			const value = customizations[tool];
			if (isPlainObject(value)) {
				result.push(value);
			}
		}
	}
	return result;
}

/**
 * Resolves the editor customizations from a list of metadata sources. Sources
 * apply in order, so pass image metadata entries first and the
 * devcontainer.json last; within each source `positron` applies after
 * `vscode`. Later values win: a later setting or MCP server replaces an
 * earlier one with the same key, and a later `-id` removes an extension.
 *
 * @param sources Metadata entries and dev container configs, in order
 * @param defaultExtensions Extensions to install before any from the sources
 */
export function resolveCustomizations(sources: unknown[], defaultExtensions: string[] = []): EditorCustomizations {
	const extensions = new Map<string, string>();
	const settings: Record<string, unknown> = {};
	const mcpServers: Record<string, unknown> = {};
	const mcpInputs = new Map<string, McpInput>();
	const invalidExtensions: string[] = [];

	const applyExtension = (entry: unknown) => {
		if (typeof entry !== 'string') {
			return;
		}
		const id = entry.trim();
		if (!EXTENSION_ENTRY.test(id)) {
			invalidExtensions.push(entry);
			return;
		}
		const key = extensionKey(id);
		// Delete first so that a re-added extension moves to the end
		extensions.delete(key);
		if (!id.startsWith('-')) {
			extensions.set(key, id);
		}
	};

	defaultExtensions.forEach(applyExtension);

	for (const source of sources) {
		for (const tool of toolCustomizations(source)) {
			if (Array.isArray(tool.extensions)) {
				tool.extensions.forEach(applyExtension);
			}
			if (isPlainObject(tool.settings)) {
				Object.assign(settings, tool.settings);
			}
			if (isPlainObject(tool.mcp)) {
				if (isPlainObject(tool.mcp.servers)) {
					Object.assign(mcpServers, tool.mcp.servers);
				}
				if (Array.isArray(tool.mcp.inputs)) {
					for (const input of tool.mcp.inputs) {
						if (isPlainObject(input) && typeof input.id === 'string') {
							mcpInputs.set(input.id, input as McpInput);
						}
					}
				}
			}
		}
	}

	return {
		extensions: Array.from(extensions.values()),
		settings,
		mcpServers,
		mcpInputs: Array.from(mcpInputs.values()),
		invalidExtensions,
	};
}

/**
 * Returns whether there is anything to apply.
 */
export function hasCustomizations(customizations: EditorCustomizations): boolean {
	return customizations.extensions.length > 0
		|| Object.keys(customizations.settings).length > 0
		|| Object.keys(customizations.mcpServers).length > 0;
}

/**
 * Applies a set of property edits to the text of a JSON (or JSONC) file,
 * preserving its comments and formatting. An empty file is replaced with a
 * new object. Throws if the file can't be parsed, so a user's file with a
 * syntax error is left alone rather than overwritten.
 */
function applyEdits(text: string, edits: [jsonc.JSONPath, unknown][]): string {
	if (text.trim() === '') {
		text = '{}';
	}
	const errors: jsonc.ParseError[] = [];
	const parsed = jsonc.parse(text, errors, { allowTrailingComma: true });
	if (errors.length > 0 || !isPlainObject(parsed)) {
		throw new Error('The existing file is not valid JSON, so it was left as is');
	}
	let result = text;
	for (const [path, value] of edits) {
		result = jsonc.applyEdits(result, jsonc.modify(result, path, value, { formattingOptions: FORMATTING }));
	}
	return result.endsWith('\n') ? result : result + '\n';
}

/**
 * Merges settings into the text of a settings.json file. Settings already in
 * the file are kept unless the customizations set them.
 */
export function mergeSettingsFile(text: string, settings: Record<string, unknown>): string {
	return applyEdits(text, Object.entries(settings).map(([key, value]) => [[key], value]));
}

/**
 * Merges MCP servers and inputs into the text of an mcp.json file. Servers
 * and inputs already in the file are kept unless the customizations define
 * one with the same name or ID.
 */
export function mergeMcpFile(text: string, servers: Record<string, unknown>, inputs: McpInput[]): string {
	const edits: [jsonc.JSONPath, unknown][] = Object.entries(servers).map(([name, value]) => [['servers', name], value]);
	if (inputs.length > 0) {
		const existing = jsonc.parse(text, [], { allowTrailingComma: true });
		const existingInputs: unknown[] = isPlainObject(existing) && Array.isArray(existing.inputs) ? existing.inputs : [];
		const ids = new Set(inputs.map(input => input.id));
		const kept = existingInputs.filter(input => !(isPlainObject(input) && typeof input.id === 'string' && ids.has(input.id)));
		edits.push([['inputs'], [...kept, ...inputs]]);
	}
	return applyEdits(text, edits);
}
