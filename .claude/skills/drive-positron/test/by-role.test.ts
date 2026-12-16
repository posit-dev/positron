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
	return { locator: () => loc } as unknown as Page;
};
const lib = makeLib(fakePage(), { css, names });
const scopeOf = (shown: string[]) => ({
	getByRole: (_role: string, o: { name: RegExp }) => {
		const hits = shown.filter(n => o.name.test(n));
		return { hits, count: async () => hits.length };
	},
});
const find = async (shown: string[], name: string, role = 'menuitem') =>
	((await lib.byRole(scopeOf(shown) as never, role, name, false)) as unknown as { hits: string[] }).hits;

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
