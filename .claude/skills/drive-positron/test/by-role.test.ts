/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { makeLib } from '../scripts/page-lib.ts';
import { css, names } from '../scripts/selectors.ts';

// A scope whose elements are just names: getByRole keeps the ones its name regex matches.
const fakePage = () => {
	const loc = { filter: () => loc };
	// lib.failure asks what is on top; with no page there is nothing.
	return { locator: () => loc, evaluate: () => Promise.reject(new Error('no page')), waitForFunction: () => Promise.resolve(), waitForTimeout: () => Promise.resolve() } as unknown as Page;
};
const lib = makeLib(fakePage(), { css, names });
const scopeOf = (shown: string[]) => ({
	getByRole: (_role: string, o: { name: RegExp }) => {
		const hits = shown.filter(n => o.name.test(n));
		return { hits, count: async () => hits.length };
	},
});
const find = async (shown: string[], name: string, role = 'menuitem', inMenu = false) =>
	((await lib.byRole(scopeOf(shown) as never, role, name, false, inMenu)) as unknown as { hits: string[] }).hits;
// Every name regex byRole tries, in order, for a name nothing matches.
const triesFor = async (name: string, role = 'menuitem') => {
	const seen: RegExp[] = [];
	await lib.byRole({ getByRole: (_r: string, o: { name: RegExp }) => { seen.push(o.name); return { count: async () => 0 }; } } as never, role, name, false);
	return seen;
};

test('byRole matches a menu item whose name ends in a bare shortcut', async () => {
	assert.deepEqual(await find(['Copy Path Ctrl+Alt+C'], 'Copy Path'), ['Copy Path Ctrl+Alt+C']);
	assert.deepEqual(await find(['Copy Path \u2325\u2318C'], 'Copy Path'), ['Copy Path \u2325\u2318C']);
	assert.deepEqual(await find(['Reveal in Finder \u2325\u2318R'], 'Reveal in Finder'), ['Reveal in Finder \u2325\u2318R']);
	assert.deepEqual(await find(['Rename... F2'], 'Rename...'), ['Rename... F2']);
	assert.deepEqual(await find(['Delete \u2318\u232b'], 'Delete'), ['Delete \u2318\u232b']);
	assert.deepEqual(await find(['Open Folder Ctrl+K Ctrl+O'], 'Open Folder'), ['Open Folder Ctrl+K Ctrl+O']);
	assert.deepEqual(await find(['Open Folder \u2318K \u2318O'], 'Open Folder'), ['Open Folder \u2318K \u2318O']);
	assert.deepEqual(await find(['Format Document Shift+Alt+F'], 'format document'), ['Format Document Shift+Alt+F']);
});

test('byRole matches a menu item whose shortcut is one bare macOS key symbol', async () => {
	assert.deepEqual(await find(['Rename... \u21a9'], 'Rename...'), ['Rename... \u21a9']);
	assert.deepEqual(await find(['Open \u23ce'], 'Open'), ['Open \u23ce']);
	assert.deepEqual(await find(['Delete \u232b'], 'Delete'), ['Delete \u232b']);
	assert.deepEqual(await find(['Delete \u2326'], 'Delete'), ['Delete \u2326']);
	assert.deepEqual(await find(['Indent \u21e5'], 'Indent'), ['Indent \u21e5']);
	assert.deepEqual(await find(['Close \u238b'], 'Close'), ['Close \u238b']);
	assert.deepEqual(await find(['Open \u23ce Recent'], 'Open'), []);
});

test('byRole: an exact name wins over one with a shortcut', async () => {
	assert.deepEqual(await find(['Copy Ctrl+C', 'Copy'], 'Copy'), ['Copy']);
});

test('byRole: a label never matches a longer, different label', async () => {
	assert.deepEqual(await find(['Copy Path Ctrl+Alt+C', 'Copy Ctrl+C'], 'Copy'), ['Copy Ctrl+C']);
	assert.deepEqual(await find(['Copy Path Ctrl+Alt+C', 'Copy Relative Path'], 'Copy'), []);
	assert.deepEqual(await find(['Open Up'], 'Open'), []);
	assert.deepEqual(await find(['Copy A'], 'Copy'), []);
});

test('byRole still matches a bracketed shortcut', async () => {
	assert.deepEqual(await find(['Continue (F5)'], 'Continue', 'button'), ['Continue (F5)']);
});

test('byRole: only a menu item matches a bare shortcut', async () => {
	assert.deepEqual(await find(['Open F1'], 'Open', 'treeitem'), []);
	assert.deepEqual(await find(['Open Ctrl+O'], 'Open', 'button'), []);
	assert.deepEqual(await find(['Open F1'], 'Open', 'menuitem'), ['Open F1']);
	assert.deepEqual(await find(['Word Wrap Alt+Z'], 'Word Wrap', 'menuitemcheckbox'), ['Word Wrap Alt+Z']);
	assert.deepEqual(await find(['Explorer Ctrl+Shift+E'], 'Explorer', 'menuitemradio'), ['Explorer Ctrl+Shift+E']);
});

test('byRole matches VS Code numpad, pause, context menu and caps lock key labels', async () => {
	for (const shown of ['Zoom In Ctrl+NumPad_Add', 'Zoom In Ctrl+NumPad_Subtract', 'Zoom In Ctrl+NumPad_Multiply', 'Zoom In Ctrl+NumPad_Divide',
		'Zoom In Ctrl+NumPad_Decimal', 'Zoom In Ctrl+NumPad0', 'Zoom In Ctrl+Numpad9', 'Zoom In Ctrl+NumpadAdd', 'Zoom In \u2318NumPad_Add',
		'Zoom In Ctrl+PauseBreak', 'Zoom In Shift+ContextMenu', 'Zoom In Ctrl+CapsLock']) {
		assert.deepEqual(await find([shown], 'Zoom In'), [shown], shown);
	}
});

test('failure names the plain item, without the shortcut pattern', async () => {
	const tries = await triesFor('Copy Path');
	assert.ok(tries.some(re => re.source.includes("ctrl|control")), "the shortcut try ran");
	for (const re of tries) {
		const r = await lib.failure(new Error(`locator.click: Timeout 3000ms exceeded.\nCall log:\n  - waiting for getByRole('menuitem', { name: ${re} })`));
		assert.match(r.error, /^the click on menuitem "Copy Path" did not happen within 3 s/, String(re));
	}
});

test('byRole: a button in a menu matches a bare shortcut, a button elsewhere does not', async () => {
	assert.deepEqual(await find(['Copy Ctrl+C'], 'Copy', 'button', true), ['Copy Ctrl+C']);
	assert.deepEqual(await find(['Copy Ctrl+C'], 'Copy', 'button', false), []);
	assert.deepEqual(await find(['Copy Path Ctrl+Alt+C'], 'Copy', 'button', true), []);
});

test('byRole: a chord step after the first may be a plain key', async () => {
	assert.deepEqual(await find(['Close Folder Ctrl+K F'], 'Close Folder'), ['Close Folder Ctrl+K F']);
	assert.deepEqual(await find(['Zen Mode Ctrl+K Z'], 'Zen Mode'), ['Zen Mode Ctrl+K Z']);
	assert.deepEqual(await find(['Close Folder \u2318K F'], 'Close Folder'), ['Close Folder \u2318K F']);
	// The first step still needs a modifier.
	assert.deepEqual(await find(['Close F'], 'Close'), []);
	assert.deepEqual(await find(['Close Folder Ctrl+K F'], 'Close'), []);
});

test('byRole: macOS modifier symbols may be spaced', async () => {
	assert.deepEqual(await find(['Copy \u2325 \u2318 C'], 'Copy'), ['Copy \u2325 \u2318 C']);
	assert.deepEqual(await find(['Copy \u2318 C'], 'Copy', 'button', true), ['Copy \u2318 C']);
	assert.deepEqual(await find(['Copy Path \u2325 \u2318 C'], 'Copy'), []);
});

// A menu already open with these item names; every click takes.
const choose = (names: string[], item: string) => {
	const el = { elementHandle: async () => null, hover: async () => { }, click: async () => { } };
	const box = { isVisible: async () => false };
	return lib.choose(item, { box, items: { nth: () => el }, names, off: names.map(() => false) } as never);
};

test('choose picks a menu item whose name ends in a bare shortcut', async () => {
	assert.deepEqual(await choose(['Copy Ctrl+C', 'Copy Path Ctrl+Alt+C'], 'Copy Path'), { ok: true, chose: 'Copy Path Ctrl+Alt+C' });
	assert.deepEqual(await choose(['Copy Path Ctrl+Alt+C', 'Copy Ctrl+C'], 'Copy'), { ok: true, chose: 'Copy Ctrl+C' });
	assert.equal((await choose(['Copy Path Ctrl+Alt+C'], 'Copy')).ok, false);
});
