/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mergeMcpFile, mergeSettingsFile, parseImageMetadataLabel, resolveCustomizations } from './customizations';

describe('resolveCustomizations', () => {
	it('reads only the vscode customizations when there are no positron ones', () => {
		const result = resolveCustomizations([{
			customizations: {
				vscode: {
					extensions: ['ms-python.python'],
					settings: { 'editor.tabSize': 2 },
					mcp: { servers: { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } } },
				},
				jetbrains: { backend: 'PyCharm' },
			},
		}]);
		expect(result).toEqual({
			extensions: ['ms-python.python'],
			settings: { 'editor.tabSize': 2 },
			mcpServers: { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } },
			mcpInputs: [],
			invalidExtensions: [],
		});
	});

	it('reads only the positron customizations when there are no vscode ones', () => {
		const result = resolveCustomizations([{
			customizations: { positron: { extensions: ['posit.shiny'], settings: { 'editor.tabSize': 4 } } },
		}]);
		expect([result.extensions, result.settings]).toEqual([['posit.shiny'], { 'editor.tabSize': 4 }]);
	});

	it('merges vscode and positron customizations, with positron winning conflicts', () => {
		const result = resolveCustomizations([{
			customizations: {
				vscode: {
					extensions: ['REditorSupport.r', 'ms-python.python', '-posit.shiny'],
					settings: { 'editor.tabSize': 2, 'files.eol': '\n' },
					mcp: { servers: { a: { command: 'vscode-a' }, b: { command: 'vscode-b' } } },
				},
				positron: {
					extensions: ['-reditorsupport.r', 'posit.shiny'],
					settings: { 'editor.tabSize': 4 },
					mcp: { servers: { b: { command: 'positron-b' } } },
				},
			},
		}]);
		expect([result.extensions, result.settings, result.mcpServers]).toEqual([
			['ms-python.python', 'posit.shiny'],
			{ 'editor.tabSize': 4, 'files.eol': '\n' },
			{ a: { command: 'vscode-a' }, b: { command: 'positron-b' } },
		]);
	});

	it('applies sources in order, so devcontainer.json can remove image extensions', () => {
		const image = parseImageMetadataLabel(JSON.stringify([
			{ id: 'feature', customizations: { vscode: { extensions: ['ms-azuretools.vscode-containers', 'ms-python.python'] } } },
			{ customizations: { vscode: { settings: { 'a.b': 1 } } } },
		]));
		const config = {
			extensions: ['deprecated.top-level'],
			customizations: { vscode: { extensions: ['-ms-azuretools.vscode-containers', 'ms-python.python@2024.1.0'], settings: { 'a.b': 2 } } },
		};
		const result = resolveCustomizations([...image, config], ['default.ext']);
		expect([result.extensions, result.settings]).toEqual([
			['default.ext', 'deprecated.top-level', 'ms-python.python@2024.1.0'],
			{ 'a.b': 2 },
		]);
	});

	it('skips extension entries that are not extension IDs', () => {
		const result = resolveCustomizations([{ customizations: { vscode: { extensions: ['a.b', 'a.b"; rm -rf /', 42, 'nodot'] } } }]);
		expect([result.extensions, result.invalidExtensions]).toEqual([['a.b'], ['a.b"; rm -rf /', 'nodot']]);
	});
});

describe('parseImageMetadataLabel', () => {
	it('returns no entries for a missing or malformed label', () => {
		expect([parseImageMetadataLabel(undefined), parseImageMetadataLabel('{oops'), parseImageMetadataLabel('3')]).toEqual([[], [], []]);
	});
});

describe('mergeSettingsFile', () => {
	it('creates a settings file', () => {
		expect(mergeSettingsFile('', { 'editor.tabSize': 2 })).toBe('{\n\t"editor.tabSize": 2\n}\n');
	});

	it('keeps comments and existing settings', () => {
		const existing = '{\n\t// mine\n\t"files.eol": "\\n",\n\t"editor.tabSize": 8\n}\n';
		expect(mergeSettingsFile(existing, { 'editor.tabSize': 2 })).toBe('{\n\t// mine\n\t"files.eol": "\\n",\n\t"editor.tabSize": 2\n}\n');
	});

	it('refuses to overwrite a file it cannot parse', () => {
		expect(() => mergeSettingsFile('{ "editor.tabSize": 8, oops }', { 'editor.tabSize': 2 })).toThrow(/not valid JSON/);
		expect(() => mergeSettingsFile('[]', { 'editor.tabSize': 2 })).toThrow(/not valid JSON/);
	});
});

describe('mergeMcpFile', () => {
	it('adds servers and replaces inputs with the same ID', () => {
		const existing = JSON.stringify({ servers: { mine: { command: 'x' } }, inputs: [{ id: 'keep' }, { id: 'key', old: true }] });
		const merged = JSON.parse(mergeMcpFile(existing, { fetch: { command: 'uvx' } }, [{ id: 'key', type: 'promptString' }]));
		expect(merged).toEqual({
			servers: { mine: { command: 'x' }, fetch: { command: 'uvx' } },
			inputs: [{ id: 'keep' }, { id: 'key', type: 'promptString' }],
		});
	});
});
