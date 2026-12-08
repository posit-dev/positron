/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Finding } from './finding.ts';
import { counts, inert, loadNight, prBody, prTitle, smokeCounts, statusLines, statusNotify, statusText, summaryMarkdown, totalCost, type Night, type SmokeCounts, type Status } from './report.ts';

const f = (id: string, extra: Partial<Finding> = {}): Finding => ({
	id, source: 'smoke', case: id, helper: 'x.sh', steps: ['s'], observed: `obs ${id}`, expected: 'e',
	reproductions: [{ at: 't', by: 'smoke', result: 'fail', observed: 'first' }, { at: 't', by: 'rerun', result: 'fail', observed: 'second' }], ...extra,
});
const night = (over: Partial<Night> = {}): Night => ({ findings: [], flakes: [], unconfirmed: [], state: {}, smokeRed: false, jobFailed: null, costs: [], checksDiff: '', ...over });
const smoke = (over: Partial<SmokeCounts> = {}): SmokeCounts => ({ launched: true, passed: 10, failed: 0, rerun: false, held: [], unconfirmed: 0, ...over });
const st = (over: Partial<Status> = {}): Status => ({ linux: smoke(), windows: null, healOn: true, runUrl: 'https://run', link: null, ...over });

test('a night that is green or off everywhere sends nothing', () => {
	assert.deepEqual(
		[
			statusNotify(night(), st()), statusNotify(night(), st({ healOn: false, windows: { result: 'success', counts: smoke() } })),
			statusNotify(night(), st({ linux: smoke({ failed: 1, rerun: true }) })), statusNotify(night({ jobFailed: 'Build' }), st()),
			statusNotify(night({ findings: [f('a', { outcome: 'product' })] }), st()), statusNotify(night({ problems: ['state.json: bad'] }), st()),
			statusNotify(night(), st({ windows: { result: 'success', counts: smoke({ failed: 2, rerun: true, held: ['a', 'b'] }) } })),
		],
		[false, false, true, true, true, true, true]);
});

test('the status has one line per job, and heal links its PR', () => {
	const fixed = night({ findings: [f('a', { outcome: 'fixed' })], state: { gate: 'pass' } });
	assert.deepEqual(statusLines(fixed, st({
		linux: smoke({ passed: 9, failed: 1, rerun: true, held: ['a'] }), windows: { result: 'success', counts: smoke({ passed: 6, failed: 4, rerun: true, held: ['w', 'x', 'y', 'z'] }) },
		link: { kind: 'pr', url: 'https://gh/pull/12' },
	})), [
		'\u{1F7E2} Linux smoke \u00b7 9 passed, 1 fixed by heal',
		'\u{1F534} Windows smoke \u00b7 4 failed, 6 passed',
		'\u{1F527} Heal \u00b7 1 fix ready \u2192 <https://gh/pull/12|review PR #12>',
	]);
	assert.equal(statusText(night(), st()), '\u{1F7E2} Linux smoke \u00b7 10 passed\n\u26AA Heal \u00b7 nothing to fix\n\n\u2192 <https://run|see the run>');
});

test('a fix heals its smoke case only once verified, and a ready fix names a caveat', () => {
	const linux = smoke({ passed: 9, failed: 1, rerun: true, held: ['a'] });
	const lines = (n: Night) => statusLines(n, st({ linux }));
	const fix = (extra: Partial<Finding> = {}) => f('a', { outcome: 'fixed', commit: 'abc', ...extra });
	assert.deepEqual(
		[
			lines(night({ findings: [fix()], state: { gate: 'pass' } })),
			lines(night({ findings: [fix()], state: { gate: 'fail' } })),
			lines(night({ findings: [fix()], state: { gate: 'pass' }, jobFailed: 'Fixer' }))[0],
			lines(night({ findings: [fix({ checksChanged: true, reviewVerdict: 'revise' })], state: { gate: 'pass' } }))[1],
			lines(night({ findings: [fix({ reviewVerdict: 'revise' })], state: { gate: 'pass' } }))[1],
		],
		[
			['\u{1F7E2} Linux smoke \u00b7 9 passed, 1 fixed by heal', '\u{1F527} Heal \u00b7 1 fix ready'],
			['\u{1F534} Linux smoke \u00b7 1 failed, 9 passed', '\u{1F527} Heal \u00b7 1 fix not verified'],
			'\u{1F534} Linux smoke \u00b7 1 failed, 9 passed',
			'\u{1F527} Heal \u00b7 1 fix ready (changes the checks)',
			'\u{1F527} Heal \u00b7 1 fix ready (review wants changes)',
		]);
});

test('a smoke line says flaky, failed, not rerun and not launched apart', () => {
	const line = (c: SmokeCounts | null) => statusLines(night(), st({ linux: c, healOn: false }))[0];
	assert.deepEqual(
		[
			line(smoke({ passed: 9, failed: 1, rerun: true })), line(smoke({ passed: 8, failed: 2, rerun: true, held: ['a'] })),
			line(smoke({ passed: 7, failed: 3, rerun: true, held: ['a'], unconfirmed: 1 })), line(smoke({ passed: 9, failed: 1 })),
			line(smoke({ launched: false, passed: 0 })), line(null),
		],
		[
			'\u{1F7E1} Linux smoke \u00b7 1 flaky, 9 passed', '\u{1F534} Linux smoke \u00b7 1 failed, 1 flaky, 8 passed',
			'\u{1F534} Linux smoke \u00b7 2 failed, 1 flaky, 7 passed', '\u{1F534} Linux smoke \u00b7 1 failed (not rerun), 9 passed',
			'\u26A0\uFE0F Linux smoke \u00b7 did not launch', '\u26A0\uFE0F Linux smoke \u00b7 no results',
		]);
});

test('the Windows line says when its job did not run or ended early, and heal says off, broke or what it found', () => {
	const win = (result: string) => statusLines(night(), st({ windows: { result, counts: null } }))[1];
	assert.deepEqual([win('skipped'), win('failure')], ['\u26AA Windows smoke \u00b7 did not run', '\u26A0\uFE0F Windows smoke \u00b7 the job failed before smoke finished']);
	const heal = (n: Night, over: Partial<Status> = {}) => statusLines(n, st(over)).at(-1);
	assert.deepEqual(
		[
			heal(night(), { healOn: false }), heal(night({ jobFailed: 'Fixer' })), heal(night({ state: { wholesale: true } })),
			heal(night({ findings: [f('p', { outcome: 'product' }), f('n', { notAttempted: 'cap' })] })), heal(night({ findings: [f('a', { outcome: 'fixed' })] })),
		],
		[
			'\u26AA Heal \u00b7 off', '\u26A0\uFE0F Heal \u00b7 the job broke at "Fixer"', '\u26A0\uFE0F Heal \u00b7 no fixer ran: smoke broke wholesale',
			'\u{1F41E} Heal \u00b7 1 product bug, 1 not fixed', '\u{1F527} Heal \u00b7 1 fix not verified',
		]);
});

test('a break after smoke, a fixer flake and a rerun that never ran each show', () => {
	const held = smoke({ passed: 9, failed: 1, rerun: true, held: ['a'] });
	const off = (n: Night) => statusLines(n, st({ linux: held, healOn: false }));
	assert.deepEqual(off(night({ jobFailed: 'Stage the upload set' }))[0], '\u26A0\uFE0F Linux smoke \u00b7 1 failed, 9 passed; then the run broke at "Stage the upload set"');
	assert.equal(statusNotify(night({ jobFailed: 'publish' }), st({ healOn: false })), true);
	assert.equal(statusNotify(night({ problems: ['unconfirmed.json: bad'] }), st({ healOn: false })), true);
	assert.deepEqual(statusLines(night({ findings: [f('a', { outcome: 'flake' })] }), st({ linux: held })), [
		'\u{1F7E1} Linux smoke \u00b7 1 flaky, 9 passed', '\u{1F7E1} Heal \u00b7 1 flake',
	]);
	assert.equal(statusLines(night(), st({ windows: { result: 'failure', counts: smoke({ passed: 8, failed: 2 }) } }))[1],
		'\u26A0\uFE0F Windows smoke \u00b7 2 failed (not rerun), 8 passed; then the job failed');
});

test('smokeCounts reads the smoke run and what the rerun made of it', () => {
	const dir = mkdtempSync(join(tmpdir(), 'report-'));
	assert.equal(smokeCounts(dir), null);
	mkdirSync(join(dir, 'findings'));
	writeFileSync(join(dir, 'smoke-1.json'), JSON.stringify({ launch: 'PASS', cases: [{ status: 'PASS' }, { status: 'FAIL' }, { status: 'FAIL' }, { status: 'KNOWN' }] }));
	writeFileSync(join(dir, 'findings', 'a.json'), JSON.stringify(f('a')));
	writeFileSync(join(dir, 'findings', 'b.json'), JSON.stringify(f('b', { source: 'finder' })));
	writeFileSync(join(dir, 'flakes.json'), '[]');
	writeFileSync(join(dir, 'unconfirmed.json'), '[{"name":"u"}]');
	assert.deepEqual(smokeCounts(dir), { launched: true, passed: 1, failed: 2, rerun: true, held: ['a'], unconfirmed: 1 });
});

test('counts, with rejected fixes apart from fixed', () => {
	const n = night({ findings: [f('a', { outcome: 'fixed' }), f('b', { outcome: 'fixed', rejected: 'r' }), f('c', { outcome: 'resolved', resolvedBy: 'a' }), f('d', { outcome: 'product' }), f('e', { notAttempted: 'cap' })], flakes: [{ name: 'z' }] });
	assert.deepEqual(counts(n), { fixed: 1, product: 1, flake: 1, resolved: 1, rejected: 1, notAttempted: 1 });
});

test('notAttempted comes from the findings, not state.notAttempted', () => {
	const n = night({ findings: [f('e', { notAttempted: 'cap' })], state: { notAttempted: [] } });
	assert.equal(counts(n).notAttempted, 1);
	assert.match(summaryMarkdown(n, 'u'), /not attempted: cap/);
});

test('a capped finding that a fix resolved counts as resolved, not also as not attempted', () => {
	const n = night({ findings: [f('a', { outcome: 'fixed' }), f('c', { outcome: 'resolved', resolvedBy: 'a', notAttempted: 'cap' })], state: { gate: 'pass' } });
	assert.equal(counts(n).notAttempted, 0);
	assert.doesNotMatch(summaryMarkdown(n, 'u'), /not attempted/);
	assert.match(summaryMarkdown(n, 'u'), /c: fixed by a/);
});

test('the fixes lead and what they resolved comes last', () => {
	const n = night({ findings: [f('a', { outcome: 'resolved', resolvedBy: 'z' }), f('b', { outcome: 'product' }), f('z', { outcome: 'fixed' })], state: { gate: 'pass' } });
	const body = prBody(n, 'u');
	assert.ok(body.indexOf('#### z') < body.indexOf('#### b') && body.indexOf('#### b') < body.indexOf('#### a'));
});

test('cost splits finder and fixer', () => {
	assert.deepEqual(totalCost([{ label: 'finder-session', usd: 2 }, { label: 'fixer-a', usd: 1.5 }, { label: 'fixer-b', usd: null }, { label: 'reviewer-a-1', usd: 0.25 }]), { finder: 2, fixer: 1.5, reviewer: 0.25, total: 3.75 });
});

test('PR body lists each finding with both runs, and leads with checks changed', () => {
	const n = night({ findings: [f('a', { outcome: 'fixed', checksChanged: true, reason: 'why it changed' }), f('d', { outcome: 'product' })], checksDiff: 'diff --git a/.claude/skills/drive-positron/test/check.ts b/.claude/skills/drive-positron/test/check.ts\n-old\n+new' });
	const body = prBody(n, 'https://run');
	assert.ok(body.startsWith('### Checks changed'));
	assert.match(body, /why it changed/);
	assert.match(body, /^Changed: `test\/check\.ts`$/m);
	assert.doesNotMatch(body, /```diff|-old/);
	assert.match(body, /first.*second/s);
	assert.equal(prTitle(n), 'drive-positron: fix x.sh from the nightly run');
});

test('summary names a wholesale break and a scope violation', () => {
	assert.match(summaryMarkdown(night({ state: { wholesale: true } }), 'u'), /broke wholesale/);
	assert.match(summaryMarkdown(night({ state: { scopeViolation: 'smoke-a: src/x.ts' } }), 'u'), /outside .*src\/x\.ts/);
});

test('a missing gate never reads as verified', () => {
	const fixed = [f('a', { outcome: 'fixed', commit: 'abc' })];
	for (const n of [night({ findings: fixed }), night({ findings: fixed, state: { scopeViolation: 'x' } })]) {
		for (const text of [prBody(n, 'u'), summaryMarkdown(n, 'u')]) {
			assert.match(text, /not verified/);
			assert.doesNotMatch(text, /ready to review|pass with it|merge this PR/);
		}
		assert.match(prBody(n, 'u'), /Do not merge the fixes yet: the fix loop did not finish/);
	}
	const pass = prBody(night({ findings: fixed, state: { gate: 'pass' } }), 'u');
	assert.match(pass, /1 helper fixed, ready to review/);
	assert.match(pass, /\*\*To do:\*\* Review and merge this PR\./);
	assert.match(pass, /check\.ts and all of smoke pass with it/);
});

test('a fix checked over some sections says which', () => {
	const fixes = [f('a', { outcome: 'fixed', commit: 'abc', smokeSections: ['terminal'] }), f('b', { outcome: 'fixed', commit: 'def', smokeSections: ['editor', 'debug'] })];
	const text = prBody(night({ findings: fixes, state: { gate: 'pass' } }), 'u');
	assert.match(text, /the smoke terminal section pass with it \(the next nightly runs all of smoke\)/);
	assert.match(text, /the smoke editor, debug sections pass/);
});

test('a finding leads with the fixer\'s plain account and folds the evidence away', () => {
	const a = f('smoke-terminal-run-read', { case: 'terminal-run --read', outcome: 'fixed', commit: 'abc', reason: 'the long reason', broke: 'It cannot read.', cause: 'Alt+F2 goes to the shell.', change: 'It uses the palette.' });
	const text = summaryMarkdown(night({ findings: [a], state: { gate: 'pass' } }), 'u');
	assert.match(text, /^## drive-positron nightly: 1 helper fixed, ready to review/);
	assert.match(text, /### terminal-run --read: fixed\n\n- \*\*What broke:\*\* It cannot read\.\n- \*\*Why:\*\* Alt\+F2 goes to the shell\.\n- \*\*Fix:\*\* It uses the palette\.\n- \*\*Checked:\*\* failed 2 of 2 tries before the fix/);
	assert.ok(text.indexOf('<details>') < text.indexOf('the long reason'));
	assert.match(text, /- smoke, fail: first\n- rerun, fail: second/);
});

test('without the plain account, what broke falls back to the helper and what was seen', () => {
	assert.match(summaryMarkdown(night({ findings: [f('a', { outcome: 'product' })] }), 'u'), /### a: product bug\n\n- \*\*What broke:\*\* x\.sh: obs a\n- \*\*Checked:\*\* failed 2 of 2 tries\./);
});

test('the fallback cuts a helper\'s JSON reply down to its error', () => {
	const a = f('a', { outcome: 'product', observed: 'exit 1: {"ok":false,"error":"the \\"view\\" did not open"}' });
	assert.match(summaryMarkdown(night({ findings: [a] }), 'u'), /What broke:\*\* x\.sh: the "view" did not open\n/);
});

test('a fix that came back says the earlier fixes never landed', () => {
	const text = summaryMarkdown(night({ findings: [f('a', { outcome: 'fixed', commit: 'c', fixedBefore: ['12', '9'] })], state: { gate: 'pass' } }), 'u');
	assert.match(text, /"a" came back after being fixed on earlier nights; those fixes were never merged/);
	assert.match(text, /\*\*Seen before:\*\* fixed on 2 earlier nights too \(run 12, run 9\)/);
});

test('to do names product bugs, and is nothing on a quiet night', () => {
	assert.match(summaryMarkdown(night({ findings: [f('d', { outcome: 'product' })] }), 'u'), /\*\*To do:\*\* Look at the 1 product bug below/);
	assert.match(summaryMarkdown(night(), 'u'), /^## drive-positron nightly: all green\n\n\*\*To do:\*\* nothing\./);
});

test('a failed job never reports the fixes as verified', () => {
	const n = night({ findings: [f('a', { outcome: 'fixed', commit: 'abc' })], state: { gate: 'pass' }, jobFailed: 'Fix' });
	for (const text of [prBody(n, 'u'), summaryMarkdown(n, 'u'), statusText(n, st())]) {
		assert.match(text, /the job broke/);
		assert.doesNotMatch(text, /ready to review|pass with it/);
	}
});

test('loadNight skips corrupt inputs, names them, and counts a null cost as $0', () => {
	const dir = mkdtempSync(join(tmpdir(), 'report-'));
	for (const d of ['findings', 'cost']) { mkdirSync(join(dir, d)); }
	writeFileSync(join(dir, 'findings', 'a.json'), JSON.stringify(f('a', { outcome: 'fixed' })));
	writeFileSync(join(dir, 'findings', 'b.json'), '{nope');
	writeFileSync(join(dir, 'findings', 'c.json'), '[]');
	writeFileSync(join(dir, 'state.json'), '[1]');
	writeFileSync(join(dir, 'flakes.json'), '{"name":"x"}');
	writeFileSync(join(dir, 'unconfirmed.json'), 'garbage');
	writeFileSync(join(dir, 'cost', 'finder-1.json'), JSON.stringify({ cost: { total_cost_usd: 2 } }));
	writeFileSync(join(dir, 'cost', 'fixer-a.json'), JSON.stringify({ cost: { total_cost_usd: null } }));
	writeFileSync(join(dir, 'cost', 'fixer-b.json'), 'null');
	writeFileSync(join(dir, 'cost', 'fixer-c.json'), '[3]');
	const n = loadNight(dir, false, null);
	assert.deepEqual(n.findings.map(x => x.id), ['a']);
	assert.deepEqual(n.state, {});
	assert.deepEqual(n.flakes, []);
	assert.equal(totalCost(n.costs).total, 2);
	assert.equal(n.problems?.length, 7);
	const text = summaryMarkdown(n, 'u');
	assert.match(text, /Report problems/);
	assert.match(text, /state\.json/);
	assert.match(text, /not verified/);
	assert.match(text, /had no cost, counted as \$0/);
});

test('loadNight on an empty dir is a quiet green night', () => {
	const n = loadNight(mkdtempSync(join(tmpdir(), 'report-')), false, null);
	assert.equal(statusNotify(n, st()), false);
});

test('PR body stays under the GitHub limit with a huge diff and many findings', () => {
	const many = Array.from({ length: 300 }, (_, i) => f(`f${i}`, { outcome: 'fixed', checksChanged: true, reason: 'r'.repeat(300), observed: 'o'.repeat(500) }));
	const body = prBody(night({ findings: many, checksDiff: '+x\n'.repeat(100000) }), 'https://run');
	assert.ok(body.length < 65536, String(body.length));
	assert.match(body, /And \d+ more, see the run summary/);
});

test('changed checks with a blank diff leave out the file list', () => {
	const body = prBody(night({ findings: [f('a', { outcome: 'fixed', checksChanged: true })], checksDiff: '  \n' }), 'u');
	assert.match(body, /^### Checks changed/);
	assert.doesNotMatch(body, /Changed:/);
});

test('the status escapes mrkdwn and drops empty links', () => {
	const t = statusText(night({ jobFailed: 'A <b> & C' }), st({ runUrl: '' }));
	assert.match(t, /A &lt;b&gt; &amp; C/);
	assert.doesNotMatch(t, /<b>|<\|/);
	const empty = statusText(night({ findings: [f('a', { outcome: 'fixed' })] }), st({ link: { kind: 'pr', url: '' } }));
	assert.doesNotMatch(empty, /<\|/);
	assert.match(empty, /<https:\/\/run\|see the run>$/);
});

test('the To do line says when check.ts was red before the fixes and when the fixer time ran out', () => {
	const n = night({ state: { gate: 'none', checksRedOnMain: ['drift'], outOfTime: 2 } });
	assert.match(prBody(n, 'u'), /check\.ts was already failing on main: drift\./);
	assert.match(summaryMarkdown(n, 'u'), /fixer time ran out; 2 findings were left for the next night/);
});

test('a fix\'s Checked line names the checks already red on main', () => {
	const fixed = night({ findings: [f('a', { outcome: 'fixed', commit: 'c' })], state: { gate: 'pass', checksRedOnMain: ['drift'] } });
	assert.match(prBody(fixed, 'u'), /check\.ts \(apart from drift, already failing on main\) and all of smoke pass/);
});

test('inert wraps mentions and issue references in code spans, outside existing ones', () => {
	assert.equal(inert('ask @someone about #123 and posit-dev/positron#9, GH-4'), 'ask `@someone` about `#123` and `posit-dev/positron#9`, `GH-4`');
	assert.equal(inert('`panel.sh @x #1` stays; mail bot@posit.co, C# and a#1 too'), '`panel.sh @x #1` stays; mail bot@posit.co, C# and a#1 too');
	assert.equal(inert('see `cmd and @alice'), "see 'cmd and `@alice`");
	assert.equal(inert('`@skip` and bad` @bob'), "`@skip` and bad' `@bob`");
	const body = prBody(night({ findings: [f('a', { outcome: 'fixed', broke: 'pinged @org/team', cause: 'see #42', change: 'c', reason: 'r @me' })] }), 'u');
	assert.doesNotMatch(body, /[^`]@org\/team|[^`]#42|[^`]@me/);
	for (const wrapped of ['`@org/team`', '`#42`', '`@me`']) { assert.ok(body.includes(wrapped), wrapped); }
});

test('the title names the fixed helpers, at most three', () => {
	const fixed = (id: string, helper: string) => f(id, { helper, outcome: 'fixed' });
	assert.equal(prTitle(night({ findings: [fixed('a', 'a.sh'), fixed('b', 'b.sh'), fixed('c', 'a.sh')] })), 'drive-positron: fix a.sh, b.sh from the nightly run');
	assert.equal(prTitle(night({ findings: ['a', 'b', 'c', 'd', 'e'].map(h => fixed(h, `${h}.sh`)) })), 'drive-positron: fix a.sh, b.sh, c.sh and 2 more helpers from the nightly run');
	assert.equal(prTitle(night({ findings: ['a', 'b', 'c', 'd'].map(h => fixed(h, `${h}.sh`)) })), 'drive-positron: fix a.sh, b.sh, c.sh and 1 more helper from the nightly run');
	assert.equal(prTitle(night({ findings: [f('a', { outcome: 'fixed', rejected: 'r' })] })), 'drive-positron: helper fixes from the nightly run');
});

test('What broke: invalid JSON in observed is shown cut, not stopped at its stray quote', () => {
	const observed = '{"ok":false,"error":"/tmp/heal/q"x" is not a venv"}';
	const body = summaryMarkdown(night({ findings: [f('a', { source: 'finder', case: undefined, helper: 'run-venv.sh', observed })] }), 'u');
	assert.match(body, /What broke:\*\* run-venv\.sh: \{"ok":false/);
	assert.doesNotMatch(body, /What broke:\*\* run-venv\.sh: \/tmp\/heal\/q\n/);
});

test('a kept fix shows its review notes, its revision, and why it has no smoke case', () => {
	const n = night({ findings: [f('a', { outcome: 'fixed', review: ['dp-x.ts:3 has the same bug'], revised: true, untestable: 'Linux only' })], state: { gate: 'pass' } });
	const body = prBody(n, 'u');
	assert.match(body, /\*\*Review:\*\* sent back once; after the revision: dp-x\.ts:3 has the same bug/);
	assert.match(body, /\*\*No smoke case:\*\* Linux only/);
});

test('the review line says when the last review still asks for changes', () => {
	const body = (extra: Partial<Finding>) => prBody(night({ findings: [f('a', { outcome: 'fixed', ...extra })], state: { gate: 'pass' } }), 'u');
	assert.match(body({ review: ['n1'], revised: true, reviewVerdict: 'revise' }), /\*\*Review:\*\* sent back once and still asks for changes: n1/);
	assert.match(body({ review: ['n1'], revised: true, reviewVerdict: 'revise' }), /\*\*To do:\*\*.*Before merging, read the review notes on "a": the reviewer still asks for changes\./);
	assert.match(body({ review: ['n1'], reviewVerdict: 'revise' }), /\*\*Review:\*\* asks for changes; no time was left to send it back: n1/);
	assert.match(body({ revised: true, reviewVerdict: 'approve' }), /\*\*Review:\*\* sent back once, then approved\n/);
	assert.match(body({ review: ['n1'], reviewVerdict: 'approve' }), /\*\*Review:\*\* approved with notes: n1/);
	assert.doesNotMatch(body({ review: ['n1'], revised: true, reviewVerdict: 'approve' }), /still asks/);
});

test('Checks changed uses the fixer\'s account of the check, never the reason', () => {
	const changed = (extra: Partial<Finding>) => prBody(night({ findings: [f('a', { outcome: 'fixed', checksChanged: true, ...extra })], checksDiff: '+x' }), 'u');
	assert.match(changed({ reason: 'long reason', checks: 'check.ts gains args' }), /^- a: check\.ts gains args$/m);
	assert.match(changed({ reason: 'long reason' }), /^- a: the fixer did not say which check it changed; read the diff$/m);
});

test('the title counts only the helpers the findings showed broken', () => {
	const fixed = (id: string, helper: string, reaches?: string[] | 'all') => f(id, { helper, outcome: 'fixed', ...(reaches ? { reaches } : {}) });
	assert.equal(prTitle(night({ findings: [fixed('a', 'a.sh', ['a.sh', 'b.sh', 'c.sh', 'd.sh', 'e.sh']), fixed('b', 'b.sh', ['b.sh'])] })), 'drive-positron: fix a.sh, b.sh from the nightly run');
	assert.equal(prTitle(night({ findings: [fixed('a', 'a.sh', 'all'), fixed('b', 'b.sh', ['b.sh'])] })), 'drive-positron: fix a.sh, b.sh and code every helper shares from the nightly run');
});

test('a product bug already filed says so, and is not in the to do', () => {
	const known = f('k', { outcome: 'product', issue: 16340 });
	const body = summaryMarkdown(night({ findings: [known] }), 'u');
	assert.match(body, /- \*\*Known issue:\*\* `#16340`, hit again tonight\./);
	assert.match(body, /\*\*To do:\*\* nothing\./);
	assert.match(summaryMarkdown(night({ findings: [known, f('n', { outcome: 'product' })] }), 'u'), /Look at the 1 product bug below/);
});

test('a finding from a lead says what it cost the agent in a real run', () => {
	const led = f('l', { outcome: 'product', lead: 'https://run/1', cost: { kind: 'gave up', evidence: 'took a shot, then opened settings #2' } });
	assert.match(summaryMarkdown(night({ findings: [led] }), 'u'), /- \*\*In a real run:\*\* the agent gave up: took a shot, then opened settings `#2`/);
});

test('a kept fix names the cases that failed after it the way a rerun without it did', () => {
	assert.match(summaryMarkdown(night({ findings: [f('k', { outcome: 'fixed', commit: 'c', flakyAfterFix: ['qmd run 1'] })], state: { gate: 'pass' } }), 'u'),
		/- \*\*Failed after the fix too:\*\* qmd run 1, the same way a rerun without the fix did, so not counted against it; worth a look\./);
});

test('a kept fix to lines earlier commits keep patching names the hot spot', () => {
	const hotSpots = [{ file: 'scripts/page-lib.ts', lines: '223-264', commits: 4 }];
	assert.match(summaryMarkdown(night({ findings: [f('h', { outcome: 'fixed', commit: 'c', hotSpots })], state: { gate: 'pass' } }), 'u'),
		/- \*\*Hot spot:\*\* `scripts\/page-lib\.ts` lines 223-264 \(4 earlier commits in 30 days\); worth a refactor by a person\./);
	assert.doesNotMatch(summaryMarkdown(night({ findings: [f('r', { outcome: 'fixed', commit: 'c', rejected: 'smoke did not run', hotSpots })] }), 'u'), /Hot spot/);
});
