/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// dp-ui.ts's hideValue: what ui.sh fill --env prints and logs in place of the value.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hideValue } from '../scripts/dp-ui.ts';
import { isSetVariable } from '../scripts/dp-lib.ts';

const VALUE = '/sql/1.0/warehouses/0123abcd4567ef89';

test('hideValue names the variable in every string, a diff line cut in the value too, and leaves the rest', () => {
	const cut = `+ text: ${'x'.repeat(130)}${VALUE}`.slice(0, 157) + '...';
	const out = hideValue({ ok: true, changed: true, diff: [`+ text: ${VALUE}`, cut], error: `no field "${VALUE}"` }, VALUE, 'HTTP_PATH');
	assert.deepEqual(out, {
		ok: true,
		changed: true,
		diff: ['+ text: $HTTP_PATH', `+ text: ${'x'.repeat(130)}$HTTP_PATH...`],
		error: 'no field "$HTTP_PATH"',
	});
});

test('isSetVariable takes a set name only, so a token that looks like a name is refused', () => {
	process.env.DP_TEST_SET = 'x';
	process.env.DP_TEST_EMPTY = '';
	assert.deepEqual(['DP_TEST_SET', 'DP_TEST_EMPTY', 'dapiFAKE0123456789', 'two words', ''].map(isSetVariable), [true, false, false, false, false]);
});

test('hideValue leaves keys and literals alone for a short value', () => {
	assert.deepEqual(hideValue({ ok: true, note: 'set to true' }, 'true', 'FLAG'), { ok: true, note: 'set to $FLAG' });
});
