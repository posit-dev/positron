/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// launch.sh's dev_reload_key_rule and own_copy, run alone in bash: the rule
// added to a profile's keybindings.json, what is kept of a file that is
// already there, and the rule taken out again.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { lstatSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const launch = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../scripts/launch.sh'), 'utf8').replace(/\r\n/g, '\n');
const fn = launch.match(/^dev_reload_key_rule\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
const ownCopy = launch.match(/^own_copy\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
const RULE = { command: '-workbench.action.reloadWindow', when: 'isDevelopment' };
const MINE = { key: 'ctrl+k', command: 'x.y', when: 'a[0] == "]" // not a comment' };

/** keybindings.json after dev_reload_key_rule, starting from `before` (undefined: no file). */
function patch(before?: string, mode: 'add' | 'drop' = 'add'): { status: number | null; text: string; stdout: string; stderr: string } {
	assert.ok(fn, 'no dev_reload_key_rule() { ... } in launch.sh');
	const file = join(mkdtempSync(join(tmpdir(), 'launch-keybindings-')), 'keybindings.json');
	if (before !== undefined) { writeFileSync(file, before); }
	const r = spawnSync('bash', ['-c', `set -u\n${fn}dev_reload_key_rule "$1" "$2"`, 'bash', file, mode], { encoding: 'utf8' });
	let text = '';
	try { text = readFileSync(file, 'utf8'); } catch { /* no file written */ }
	return { status: r.status, text, stdout: r.stdout.trim(), stderr: r.stderr };
}

/** The file as the app reads it: comments and trailing commas dropped, strings kept. */
function parse(text: string): unknown[] {
	const code = text.replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => m[0] === '"' ? m : ' ');
	return JSON.parse(code.replace(/,(\s*\])/g, '$1'));
}

test('with no file, or an empty one, it writes the rule alone', () => {
	for (const before of [undefined, '', '  \n']) {
		const r = patch(before);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(parse(r.text), [RULE]);
		assert.equal(r.stdout, 'changed');
	}
});

test('a file of comments alone is an empty file: the rule goes after the comments', () => {
	for (const before of ['// Place your key bindings in this file to override the defaults\n', '/* none yet */']) {
		const r = patch(before);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(parse(r.text), [RULE], before);
		assert.ok(r.text.startsWith(before.trimEnd()), r.text);
		const dropped = patch(before, 'drop');
		assert.equal(dropped.status, 0, dropped.stderr);
		assert.equal(dropped.text, before);
	}
});

test('the rule names no key, so it is the same on every platform', () => {
	assert.ok(!('key' in (parse(patch().text)[0] as object)));
});

test('it adds the rule after the rules a profile has, and keeps its comments', () => {
	const mine = JSON.stringify(MINE);
	const cases = [
		'// Place your key bindings in this file to override the defaults\n[\n]',
		'[]',
		`[\n\t${mine}\n]\n`,
		`[\n\t// mine\n\t${mine},\n]\n`,
		`[${mine}, /* two */ ${mine}]`,
		// Brackets in comments, and a rule that ends in a line comment.
		`// see [the wiki]\n[\n]\n`,
		`[\n\t${mine} // the last one\n] // old list [see wiki]\n`,
		`[\n\t${mine}\n\t// { "command": "-workbench.action.reloadWindow", "when": "isDevelopment" }\n]\n`,
	];
	for (const before of cases) {
		const r = patch(before);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(parse(r.text), [...parse(before), RULE], before);
		for (const comment of before.match(/\/\/ [^\n"]*$|\/\*[\s\S]*?\*\//gm) ?? []) {
			assert.ok(r.text.includes(comment), before);
		}
	}
});

test('a second call changes nothing: a reused profile has the rule', () => {
	const once = patch('[\n\t{ "key": "ctrl+k", "command": "x.y" }\n]\n').text;
	const twice = patch(once);
	assert.equal(twice.text, once);
	assert.equal(twice.stdout, '');
	// The same rule written another way counts too.
	const other = '[{"when":"isDevelopment","command":"-workbench.action.reloadWindow"}]';
	assert.equal(patch(other).text, other);
});

test('a file that is not an array is refused and left as it is', () => {
	for (const before of ['{ "key": "ctrl+k" }', ']  [']) {
		const r = patch(before);
		assert.equal(r.status, 1, before);
		assert.match(r.stderr, /not an array/, before);
		assert.equal(r.text, before);
	}
});

test('drop takes the rule out again and keeps the rest', () => {
	const mine = JSON.stringify(MINE);
	for (const before of ['[]', `[\n\t${mine}\n]\n`, `[\n\t// mine\n\t${mine},\n]\n`, `[\n\t${mine} // the last one\n]\n`]) {
		const added = patch(before).text;
		const r = patch(added, 'drop');
		assert.equal(r.status, 0, r.stderr);
		assert.equal(r.stdout, 'changed');
		assert.deepEqual(parse(r.text), parse(before), before);
	}
	// First in the array, and a rule with a key left alone.
	const keyed = '{ "key": "ctrl+r", "command": "-workbench.action.reloadWindow", "when": "isDevelopment" }';
	const r = patch(`[${JSON.stringify(RULE)}, ${mine}, ${keyed}]`, 'drop');
	assert.deepEqual(parse(r.text), [MINE, JSON.parse(keyed)]);
});

test('drop changes nothing where there is no rule, no file, or no array', () => {
	for (const before of [undefined, '', '[]', '[\n\t{ "key": "ctrl+k", "command": "x.y" }\n]\n', '{ "key": "ctrl+k" }']) {
		const r = patch(before, 'drop');
		assert.equal(r.status, 0, r.stderr);
		assert.equal(r.stdout, '');
		assert.equal(r.text, before ?? '');
	}
});

test('own_copy turns a symlinked file into a regular one, so a write cannot reach the link target', { skip: process.platform === 'win32' ? 'no symlinks' : false }, () => {
	assert.ok(ownCopy, 'no own_copy() { ... } in launch.sh');
	const dir = mkdtempSync(join(tmpdir(), 'launch-own-copy-'));
	const [real, link, broken, plain] = ['real.json', 'link.json', 'broken.json', 'plain.json'].map(n => join(dir, n));
	writeFileSync(real, '[]\n');
	writeFileSync(plain, '{}\n');
	symlinkSync(real, link);
	symlinkSync(join(dir, 'gone.json'), broken);
	const r = spawnSync('bash', ['-c', `set -eu\n${ownCopy}for f in "$@"; do own_copy "$f"; done; echo x >> "$1"`, 'bash', link, broken, plain, join(dir, 'absent.json')], { encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(lstatSync(link).isFile() && lstatSync(broken).isFile());
	assert.equal(readFileSync(link, 'utf8'), '[]\nx\n');
	assert.equal(readFileSync(real, 'utf8'), '[]\n');
	assert.equal(readFileSync(broken, 'utf8'), '');
	assert.equal(readFileSync(plain, 'utf8'), '{}\n');
});
