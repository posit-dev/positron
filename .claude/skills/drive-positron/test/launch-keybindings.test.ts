/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// launch.sh's remove_dev_reload_key, run alone in bash: the rule it adds to a
// profile's keybindings.json, and what it keeps of a file that is already there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const launch = join(dirname(fileURLToPath(import.meta.url)), '../scripts/launch.sh');
const fn = readFileSync(launch, 'utf8').replace(/\r\n/g, '\n').match(/^remove_dev_reload_key\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
const RULE = { command: '-workbench.action.reloadWindow', when: 'isDevelopment' };

/** keybindings.json after remove_dev_reload_key, starting from `before` (undefined: no file). */
function patch(before?: string): { status: number | null; text: string; stderr: string } {
	assert.ok(fn, 'no remove_dev_reload_key() { ... } in launch.sh');
	const file = join(mkdtempSync(join(tmpdir(), 'launch-keybindings-')), 'keybindings.json');
	if (before !== undefined) { writeFileSync(file, before); }
	const r = spawnSync('bash', ['-c', `set -u\n${fn}remove_dev_reload_key "$1"`, 'bash', file], { encoding: 'utf8' });
	let text = '';
	try { text = readFileSync(file, 'utf8'); } catch { /* no file written */ }
	return { status: r.status, text, stderr: r.stderr };
}

/** The file as the app reads it: comments and trailing commas dropped. */
function parse(text: string): unknown[] {
	return JSON.parse(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '').replace(/,(\s*\])/g, '$1'));
}

test('with no file, or an empty one, it writes the rule alone', () => {
	for (const before of [undefined, '', '  \n']) {
		const r = patch(before);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(parse(r.text), [RULE]);
	}
});

test('the rule names no key, so it is the same on every platform', () => {
	assert.ok(!('key' in (parse(patch().text)[0] as object)));
});

test('it adds the rule after the rules a profile has, and keeps its comments', () => {
	const mine = { key: 'ctrl+k', command: 'x.y', when: 'a[0] == "]"' };
	const cases = [
		'// Place your key bindings in this file to override the defaults\n[\n]',
		'[]',
		`[\n\t${JSON.stringify(mine)}\n]\n`,
		`[\n\t// mine\n\t${JSON.stringify(mine)},\n]\n`,
		`[${JSON.stringify(mine)}, /* two */ ${JSON.stringify(mine)}]`,
	];
	for (const before of cases) {
		const r = patch(before);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(parse(r.text), [...parse(before), RULE], before);
		for (const comment of before.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) ?? []) {
			assert.ok(r.text.includes(comment), before);
		}
	}
});

test('a second call changes nothing: a reused profile has the rule', () => {
	const once = patch('[\n\t{ "key": "ctrl+k", "command": "x.y" }\n]\n').text;
	assert.equal(patch(once).text, once);
});

test('a file that is not an array is refused and left as it is', () => {
	for (const before of ['{ "key": "ctrl+k" }', ']  [']) {
		const r = patch(before);
		assert.equal(r.status, 1, before);
		assert.match(r.stderr, /not an array/, before);
		assert.equal(r.text, before);
	}
});
