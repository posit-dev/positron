/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCommand } from './command.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'command.mjs');
const p = r => { const { timeLimit, os, twoOses, focus } = parseCommand(r); return [timeLimit, os, twoOses, focus]; };
const run = rest => execFileSync(process.execPath, [script], { env: { ...process.env, REST: rest }, encoding: 'utf8' });

test('parseCommand reads the time limit, the OS word and the focus', () => {
	assert.deepStrictEqual([
		p(''), p('20m'), p('Windows'), p('win the picker'), p('20M LINUX'), p('window'),
		p('window title updates'), p('windows linux'), p('linux win x'), p('the windows installer'),
		p('win 20m'), p('linux 20m the picker'), p('20m win 30m'), p('linux window'), p('linux linux'), p('win windows x'),
		p('window 20m'), p('window 20m later'), p('20m window 30m'), p('win window 20m'),
	], [
		['', 'auto', false, ''], ['20m', 'auto', false, ''], ['', 'windows', false, ''], ['', 'windows', false, 'the picker'], ['20m', 'linux', false, ''], ['', 'windows', false, ''],
		['', 'auto', false, 'window title updates'], ['', 'windows', true, ''], ['', 'linux', true, 'x'], ['', 'auto', false, 'the windows installer'],
		['20m', 'windows', false, ''], ['20m', 'linux', false, 'the picker'], ['20m', 'windows', false, '30m'], ['', 'linux', true, ''], ['', 'linux', false, ''], ['', 'windows', false, 'x'],
		['20m', 'windows', false, ''], ['', 'auto', false, 'window 20m later'], ['20m', 'auto', false, 'window 30m'], ['20m', 'windows', false, ''],
	]);
});

test('parseCommand reads web as a target, before a time limit or a focus, and only as the whole word', () => {
	assert.deepStrictEqual([
		p('web'), p('WEB 20m the Help pane'), p('20m web'), p('web linux'), p('web web x'), p('webviews in notebooks'), p('the web build'),
	], [
		['', 'web', false, ''], ['20m', 'web', false, 'the Help pane'], ['20m', 'web', false, ''], ['', 'web', true, ''], ['', 'web', false, 'x'],
		['', 'auto', false, 'webviews in notebooks'], ['', 'auto', false, 'the web build'],
	]);
});

test('parseCommand collapses whitespace and caps the focus at 500 characters', () => {
	assert.deepStrictEqual([
		p('  20m \r\n win\tthe \n\n picker  '), p('20m window'), p('x'.repeat(600))[3].length,
	], [
		['20m', 'windows', false, 'the picker'], ['20m', 'windows', false, ''], 500,
	]);
});

test('the script prints four lines, with the focus on one line', () => {
	assert.deepStrictEqual([
		run('20m win linux the picker\nsecond line'), run(''), run('window'),
	], [
		'time_limit=20m\nos=windows\ntwo_oses=true\nfocus=the picker second line\n',
		'time_limit=\nos=auto\ntwo_oses=\nfocus=\n',
		'time_limit=\nos=windows\ntwo_oses=\nfocus=\n',
	]);
});
