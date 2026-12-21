/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// dp-lib.ts's findRepo: where the helpers find playwright-cli. CI runs a copy
// of the scripts in .harness, inside the checkout, with no node_modules of its own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepo } from '../scripts/dp-lib.ts';

const SCRIPTS = '.claude/skills/drive-positron/scripts';

test('a copy without node_modules uses the checkout around it; a checkout uses its own', (t) => {
	const ws = mkdtempSync(join(tmpdir(), 'find-repo-'));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	mkdirSync(join(ws, 'node_modules/@playwright/cli'), { recursive: true });
	writeFileSync(join(ws, 'node_modules/@playwright/cli/playwright-cli.js'), '');
	const harness = join(ws, '.harness');
	mkdirSync(join(harness, SCRIPTS), { recursive: true });
	assert.equal(findRepo(join(harness, SCRIPTS)), ws);
	mkdirSync(join(harness, 'node_modules/@playwright/cli'), { recursive: true });
	writeFileSync(join(harness, 'node_modules/@playwright/cli/playwright-cli.js'), '');
	assert.equal(findRepo(join(harness, SCRIPTS)), harness);
});

test('a CLI two folders up is not used: only the checkout and the folder holding it count', (t) => {
	const ws = mkdtempSync(join(tmpdir(), 'find-repo-'));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	mkdirSync(join(ws, 'node_modules/@playwright/cli'), { recursive: true });
	writeFileSync(join(ws, 'node_modules/@playwright/cli/playwright-cli.js'), '');
	const checkout = join(ws, 'a/b');
	mkdirSync(join(checkout, SCRIPTS), { recursive: true });
	assert.equal(findRepo(join(checkout, SCRIPTS)), checkout);
});

test('with no CLI anywhere above, the checkout root as before', (t) => {
	const ws = mkdtempSync(join(tmpdir(), 'find-repo-'));
	t.after(() => rmSync(ws, { recursive: true, force: true }));
	mkdirSync(join(ws, SCRIPTS), { recursive: true });
	assert.equal(findRepo(join(ws, SCRIPTS)), ws);
});
