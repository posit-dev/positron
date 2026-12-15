/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// launch.sh's keep_workspace_trust, run alone in bash on the launcher's own
// AUTOMATION_ARGS: --workspace-trust drops one argument and keeps the rest.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const launch = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../scripts/launch.sh'), 'utf8').replace(/\r\n/g, '\n');
const args = launch.match(/^AUTOMATION_ARGS=\([\s\S]*?\)\n/m)?.[0];
const fn = launch.match(/^keep_workspace_trust\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];

/** AUTOMATION_ARGS as the launcher sets it, after keep_workspace_trust when `keep`. */
function automationArgs(keep: boolean): string[] {
	assert.ok(args, 'no AUTOMATION_ARGS=( ... ) in launch.sh');
	assert.ok(fn, 'no keep_workspace_trust() { ... } in launch.sh');
	const r = spawnSync('bash', ['-c', `set -eu\n${args}${fn}${keep ? 'keep_workspace_trust\n' : ''}printf '%s\\n' "\${AUTOMATION_ARGS[@]}"`], { encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim().split('\n');
}

test('by default the launcher turns workspace trust off', () => {
	assert.ok(automationArgs(false).includes('--disable-workspace-trust'));
});

test('--workspace-trust drops that argument and no other', () => {
	const before = automationArgs(false);
	assert.deepEqual(automationArgs(true), before.filter(a => a !== '--disable-workspace-trust'));
	assert.equal(automationArgs(true).length, before.length - 1);
});

test('the flag reaches keep_workspace_trust, and the web server keeps trust on too', () => {
	assert.match(launch, /^\t\t--workspace-trust\) WORKSPACE_TRUST=1; shift ;;$/m);
	assert.match(launch, /^\[\[ "\$WORKSPACE_TRUST" == "1" \]\] && keep_workspace_trust$/m);
	assert.match(launch, /"\$WORKSPACE_TRUST" == "0" \]\] && SERVER_ARGS\+=\(--disable-workspace-trust\)/);
});
