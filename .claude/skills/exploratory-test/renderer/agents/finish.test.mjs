/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withTmpDir } from '../shared/tmp-dirs.mjs';
import { applyVerification, applyVerifyReply, buildVerifyPrompt, changeBase, findingNumbers, fixDrift, MAIN_REPLAY_OFF, unconfirmedMissing, issueMatches, isVerified, checkGaps, checkMessage, observedLinked, parseVerifyReply, verdictMismatch, verifyLogLines, writeVerifyPrompt } from './finish.mjs';

/** report.json with two findings, as the explorer writes them. */
const REPORT = {
	header: { title: 'Exploratory test: something', result: 'It works.' },
	findings: [
		{ n: 1, title: 'first claim', feature: 'modal dialogs', severity: 'major', reproduced: { n: 3, m: 3 } },
		{ n: 2, title: 'second claim', feature: 'console', severity: 'minor', reproduced: { n: 2, m: 2 } },
	],
};

/** What the verifier wrote on each finding, by number. */
const marks = report => Object.fromEntries(report.findings.map(f => [f.n, Object.fromEntries(['title', 'feature', 'verified', 'known', 'intended'].filter(k => f[k] !== undefined).map(k => [k, f[k]]))]));

/** A verifier reply: the json block, then notes. */
const reply = (data, notes = '') => `\`\`\`json\n${JSON.stringify(data, null, '\t')}\n\`\`\`${notes ? `\n\n${notes}` : ''}`;
const verdicts = (...pairs) => ({ findings: pairs.map(([n, verdict, more = {}]) => ({ n, verdict, setup: [], ...more })) });
const apply = (report, data, notes) => applyVerification(report, parseVerifyReply(reply(data, notes)));

test('parseVerifyReply reads the json block and keeps the notes after it, not before', () => {
	const r = parseVerifyReply(`Let me finalize.\n\n${reply(verdicts([1, 'CONFIRMED'], [2, 'false positive']), '- 1: repro holds.')}`);
	assert.deepEqual([...r.findings].map(([n, f]) => [n, f.verified]), [[1, 'confirmed'], [2, 'disputed']]);
	assert.equal(r.notes, '- 1: repro holds.');
	assert.equal(r.problem, '');
});

test('parseVerifyReply says why it read nothing, and keeps the whole reply as notes', () => {
	assert.equal(parseVerifyReply('no block here').problem, 'the reply has no ```json block');
	assert.equal(parseVerifyReply('no block here').notes, 'no block here');
	assert.match(parseVerifyReply('```json\n{ nope\n```').problem, /^its json block does not parse/);
	assert.equal(parseVerifyReply(null).findings.size, 0);
});

test('parseVerifyReply skips each entry it cannot read, and keeps the rest', () => {
	const r = parseVerifyReply(reply({
		findings: [
			{ n: 1, verdict: 'confirmed', known: [15102, 15102, 'x'], feature: 'new folder flow', title: 'a | b', origin: 'exposed', fix: ['src/a.ts', 3, ' '], log: [12, 30], shots: ['shots/S01-02.png', 3] },
			{ n: '2', verdict: 'confirmed' },
			{ n: 3, verdict: 'maybe' },
			{ n: 4, verdict: 'unresolved', intended: [14210], origin: 'unclear', log: [30, 12] },
		],
		linked: [{ issue: 5678, severity: 'Moderate' }, { issue: 5301, severity: 'awful' }, { issue: '9', severity: 'minor' }],
	}));
	assert.deepEqual(Object.fromEntries(r.findings), {
		1: { verified: 'confirmed', known: [15102], intended: [], byDesign: null, intent: null, feature: 'new folder flow', title: null, cause: null, observed: null, tests: null, fix: ['src/a.ts'], log: [12, 30], shots: [{ file: 'S01-02.png', shows: '' }], setup: null, dupes: [] },
		4: { verified: 'unresolved', known: [], intended: [14210], byDesign: null, intent: null, feature: null, title: null, cause: null, observed: null, tests: null, fix: [], log: null, shots: null, setup: null, dupes: [] },
	});
	assert.deepEqual([...r.linked], [[5678, 'moderate']]);
	assert.deepEqual([...issueMatches(r, 'known')], [[1, [15102]]]);
	assert.deepEqual([...issueMatches(r, 'intended')], [[4, [14210]]]);
});

test('parseVerifyReply reads a linked issue the run did not meet only with why, and rates the ones it met', () => {
	const r = parseVerifyReply(reply({
		findings: [],
		linked: [
			{ issue: 20, met: true, severity: 'minor' },
			{ issue: 21, met: false, why: ' only the title fits ' },
			{ issue: 22, met: false },
			{ issue: 23, severity: 'major' },
			{ issue: 24, met: false, severity: 'minor', why: 'never reached the panel' },
		],
	}));
	assert.deepEqual([...r.linked], [[20, 'minor'], [23, 'major']]);
	assert.deepEqual([...r.unmet], [[21, 'only the title fits'], [24, 'never reached the panel']]);
});

test('applyVerification records the linked issues the run did not meet', () => {
	const out = apply(REPORT, { ...verdicts([1, 'confirmed']), linked: [{ issue: 20, met: true, severity: 'minor' }, { issue: 21, met: false, why: 'only the title fits' }] });
	assert.deepEqual(out.verification.linked, [{ issue: 20, severity: 'minor' }]);
	assert.deepEqual(out.verification.unmet, [{ issue: 21, why: 'only the title fits' }]);
	assert.equal(apply(REPORT, verdicts([1, 'confirmed'])).verification.unmet, undefined);
});

test('applyVerification marks a finding the verifier found intended with its source, and leaves the others alone', () => {
	const out = apply(REPORT, verdicts([1, 'false positive', { byDesign: ' The settings doc says the panel closes on blur ' }], [2, 'confirmed', { byDesign: ' ' }]));
	assert.equal(out.findings[0].byDesign, 'The settings doc says the panel closes on blur');
	assert.equal(out.findings[0].verified, 'disputed');
	assert.equal(out.findings[1].byDesign, undefined);
});

test('applyVerification ignores a verifier\'s byDesign given with any verdict but false positive', () => {
	const out = apply(REPORT, verdicts([1, 'confirmed', { byDesign: 'The settings doc says so.' }], [2, 'unresolved', { byDesign: 'The settings doc says so.' }]));
	assert.equal(out.findings[0].byDesign, undefined);
	assert.equal(out.findings[1].byDesign, undefined);
});

test('parseVerifyReply reads an intent overturn only with a known target and a reason', () => {
	const r = parseVerifyReply(reply(verdicts(
		[1, 'confirmed', { intent: { to: 'Bug', reason: ' the docs cover only the console ' } }],
		[2, 'false positive', { intent: { to: 'possibly by design', reason: 'a comment hints at it' } }],
		[3, 'confirmed', { intent: { to: 'bug' } }],
		[4, 'confirmed', { intent: { to: 'maybe', reason: 'x' } }],
	)));
	assert.deepEqual(r.findings.get(1).intent, { to: 'bug', reason: 'the docs cover only the console' });
	assert.deepEqual(r.findings.get(2).intent, { to: 'design', reason: 'a comment hints at it' });
	assert.equal(r.findings.get(3).intent, null);
	assert.equal(r.findings.get(4).intent, null);
});

test('applyVerification lets the verifier overturn the explorer\'s Intended to a bug, or to Possibly by design', () => {
	const report = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, byDesign: 'The PR description says Escape cancels.', design: f.n === 1 ? 'A comment hints at it.' : undefined })) };
	const out = apply(report, verdicts(
		[1, 'confirmed', { intent: { to: 'bug', reason: 'The PR description covers the editor, not the viewer.' } }],
		[2, 'false positive', { intent: { to: 'possibly by design', reason: 'The PR description only hints at this case.' } }],
	));
	const [bug, maybe] = out.findings;
	assert.equal(bug.byDesign, undefined);
	assert.equal(bug.design, undefined);
	assert.deepEqual(bug.overturned, { byDesign: 'The PR description says Escape cancels.', to: 'bug', reason: 'The PR description covers the editor, not the viewer.' });
	assert.equal(maybe.byDesign, undefined);
	assert.equal(maybe.design, 'The PR description says Escape cancels.');
	assert.equal(maybe.overturned.to, 'design');
});

test('applyVerification keeps an Intended the verifier does not overturn, and one it settles with its own source', () => {
	const report = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, byDesign: 'The docs say so.' })) };
	const out = apply(report, verdicts([1, 'confirmed'], [2, 'false positive', { byDesign: 'The help page says so.', intent: { to: 'bug', reason: 'x' } }]));
	assert.equal(out.findings[0].byDesign, 'The docs say so.');
	assert.equal(out.findings[1].byDesign, 'The help page says so.');
	assert.equal(out.findings[1].overturned, undefined);
});

test('applyVerification lets the verifier put a Possibly by design finding back in the count as a bug, and only as a bug', () => {
	const report = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, design: 'A comment hints at it.' })) };
	const out = apply(report, verdicts(
		[1, 'confirmed', { intent: { to: 'bug', reason: 'The comment is about another case.' } }],
		[2, 'confirmed', { intent: { to: 'possibly by design', reason: 'x' } }],
	));
	const [bug, kept] = out.findings;
	assert.equal(bug.design, undefined);
	assert.deepEqual(bug.overturned, { design: 'A comment hints at it.', to: 'bug', reason: 'The comment is about another case.' });
	assert.equal(kept.design, 'A comment hints at it.');
	assert.equal(kept.overturned, undefined);
});

// The scope rule in verifier.md: each case is the reply the rule asks for, and what the page gets from it.
const SCOPE_HINT = 'The PR summary limits the change to when inline output is on.';

test('a Possibly by design finding outside the PR\'s stated scope, which main shares, stays one with its matches', () => {
	const report = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, design: SCOPE_HINT })) };
	const out = apply(report, verdicts([1, 'confirmed', { known: [4338] }]));
	assert.equal(out.findings[0].design, SCOPE_HINT);
	assert.deepEqual(out.findings[0].known, [4338]);
	assert.equal(out.findings[0].overturned, undefined);
});

test('a Possibly by design finding goes back to a bug when it happens only in the change, or the PR states no narrower scope', () => {
	const report = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, design: SCOPE_HINT })) };
	const out = apply(report, verdicts(
		[1, 'confirmed', { intent: { to: 'bug', reason: 'Main does not show it, so the change caused it.' } }],
		[2, 'confirmed', { known: [4338], intent: { to: 'bug', reason: 'The PR states no narrower scope, and this is #4338\'s own example.' } }],
	));
	for (const f of out.findings) {
		assert.equal(f.design, undefined);
		assert.equal(f.overturned.to, 'bug');
	}
	assert.deepEqual(out.findings[1].known, [4338]);
});

test('a PR statement that names the gap outright makes a Possibly by design finding Intended', () => {
	const report = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, design: SCOPE_HINT })) };
	const out = apply(report, verdicts([1, 'false positive', { byDesign: 'The PR trade-offs say inline output off is not covered.' }]));
	assert.equal(out.findings[0].byDesign, 'The PR trade-offs say inline output off is not covered.');
	assert.equal(out.findings[0].overturned, undefined);
});

test('buildVerifyPrompt says an open issue or its linking word is no reason to call a finding a bug', () => {
	const prompt = buildVerifyPrompt(VERIFIER, RUN).replace(/\s+/g, ' ');
	assert.match(prompt, /An open linked issue, or "Addresses" instead of "Fixes", is never evidence/);
	assert.match(prompt, /falls outside that limit and acts the same on main \(its `main`\), it stays possibly by design, with its `known` matches/);
	assert.match(prompt, /It is a bug if it happens only in this change/);
	assert.match(prompt, /including a trade-off that names the gap/);
});

test('parseVerifyReply keeps a confirmed duplicate only when it is a match with a reason', () => {
	const r = parseVerifyReply(reply(verdicts([1, 'confirmed', {
		known: [15102, 15200],
		intended: [14210],
		dupes: [{ issue: 15102, why: ' same blank grid after the same filter ' }, { issue: 14210, why: 'same' }, { issue: 15200 }, { issue: 999, why: 'not a match' }, 15102],
	}])));
	assert.deepEqual(r.findings.get(1).dupes, [{ issue: 15102, why: 'same blank grid after the same filter' }, { issue: 14210, why: 'same' }]);
});

test('applyVerification records the confirmed duplicates on their finding', () => {
	const out = apply(REPORT, verdicts([1, 'confirmed', { known: [15102], dupes: [{ issue: 15102, why: 'same steps' }] }], [2, 'confirmed']));
	assert.deepEqual(out.findings[0].dupes, [{ issue: 15102, why: 'same steps' }]);
	assert.equal(out.findings[1].dupes, undefined);
});

test('applyVerification marks each finding with its verdict, and only the ones it ruled on', () => {
	assert.deepEqual(marks(apply(REPORT, verdicts([1, 'confirmed'], [2, 'false positive']))), {
		1: { title: 'first claim', feature: 'modal dialogs', verified: 'confirmed' },
		2: { title: 'second claim', feature: 'console', verified: 'disputed' },
	});
	assert.equal(apply(REPORT, verdicts([1, 'confirmed'])).findings[1].verified, undefined);
});

test('applyVerification keeps linked severities beside the notes, and takes no origin from the verifier', () => {
	const out = apply(REPORT, { ...verdicts([1, 'confirmed', { origin: 'introduced' }], [2, 'false positive']), linked: [{ issue: 20, severity: 'minor' }] }, '- 1: holds.');
	assert.deepEqual(out.verification, {
		failed: false,
		text: 'A second agent re-read this report with the repository but without driving the app. Advisory only: no finding was removed. A title, feature, cause, observed or test list it corrected replaces the explorer\'s, and a corrected cause or observed is marked on its finding.\n\n- 1: holds.',
		originReason: { 1: { reason: 'no main build', detail: '' } },
		linked: [{ issue: 20, severity: 'minor' }],
	});
	assert.ok(isVerified(out));
	assert.ok(!isVerified(REPORT));
});

test('parseVerifyReply reads a corrected cause, observed and tests, and drops a tests value not in the report\'s shape', () => {
	const tests = { cases: [{ text: 'A list changed in place is resent.', level: 'unit', path: '', isNew: true }, { level: 'unit' }, { text: 'No level.', path: 'a.vitest.ts', isNew: false }], related: [{ path: 'b.vitest.ts', level: 'unit' }] };
	const r = parseVerifyReply(reply(verdicts([1, 'confirmed', { cause: ' The update path compares ids. | detail ', observed: 'The row shows `2`.', tests }], [2, 'confirmed', { cause: '', tests: ['a.vitest.ts'] }])));
	assert.deepEqual([1, 2].map(n => ['cause', 'observed', 'tests'].map(k => r.findings.get(n)[k])), [
		['The update path compares ids. | detail', 'The row shows `2`.', { cases: [tests.cases[0]], related: [] }],
		[null, null, null],
	]);
});

test('applyVerification replaces a corrected field, keeps the explorer\'s under explorer, and lists it as corrected', () => {
	const report = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, cause: 'The CSS squeezes the dot.', observed: 'The tab shows its full name.', tests: { cases: [], related: [{ path: 'a.vitest.ts', level: 'unit', note: 'covers it' }] } })) };
	const out = apply(report, verdicts(
		[1, 'confirmed', { cause: 'A width gate skips the dot.', observed: 'The tab shows `Pytho...`.', tests: { cases: [], related: [] }, title: 'first claim' }],
		[2, 'confirmed'],
	));
	const [one, two] = out.findings;
	assert.deepEqual([one.cause, one.observed, one.tests, one.corrected, one.explorer], [
		'A width gate skips the dot.', 'The tab shows `Pytho...`.', { cases: [], related: [] },
		// A title the reply repeats unchanged is not a correction.
		['cause', 'observed', 'tests'],
		{ cause: 'The CSS squeezes the dot.', observed: 'The tab shows its full name.', tests: report.findings[0].tests },
	]);
	assert.deepEqual([two.corrected, two.explorer, two.cause], [undefined, undefined, 'The CSS squeezes the dot.']);
	// Nor is a test list repeated with its keys in another order.
	const same = apply(report, verdicts([1, 'confirmed', { tests: { related: [{ note: 'covers it', level: 'unit', path: 'a.vitest.ts' }], cases: [] } }], [2, 'confirmed']));
	assert.equal(same.findings[0].corrected, undefined);
});

test('applyVerification changes no finding on a failed pass, and keeps what was said', () => {
	const out = applyVerification(REPORT, parseVerifyReply(reply(verdicts([1, 'confirmed', { feature: 'new folder flow', title: 'other' }]))), { failed: true, text: '_Verification did not complete._' });
	assert.deepEqual(out.findings, REPORT.findings);
	assert.deepEqual(out.verification, { failed: true, text: '_Verification did not complete._', originReason: { 1: { reason: 'not verified', detail: '' }, 2: { reason: 'not verified', detail: '' } } });
	assert.ok(isVerified(out));
});

const VERIFIER = readFileSync(new URL('../../verifier.md', import.meta.url), 'utf8');
const RUN = { workDir: '/tmp/run', repoRoot: '/repo', baseSha: 'aaaa1111', headSha: 'bbbb2222' };

test('buildVerifyPrompt fills verifier.md with the run paths and diff range', () => {
	const prompt = buildVerifyPrompt(VERIFIER, RUN);
	assert.doesNotMatch(prompt, /\{\{/);
	assert.match(prompt, /^You are verifying an exploratory-test report/);
	assert.match(prompt, /Report: `\/tmp\/run\/report\.json`/);
	assert.match(prompt, /`\/tmp\/run\/files\/`/);
	assert.match(prompt, /git -C \/repo diff aaaa1111\.\.\.bbbb2222/);
	assert.match(prompt, /`node \/\S+\/renderer\/known-issues\.mjs --search "<key terms>"`/);
	// The example is what the verifier copies, so it has to read as a reply.
	const example = parseVerifyReply(prompt.slice(prompt.indexOf('```json')));
	assert.equal(example.problem, '');
	assert.deepEqual([...example.findings].map(([n, f]) => [n, f.verified, f.known]), [[1, 'confirmed', []], [2, 'confirmed', []], [3, 'unresolved', [15102]]]);
	assert.deepEqual([...example.linked], [[5678, 'moderate']]);
	assert.equal(example.unmet.size, 1, 'the example shows an issue the run did not meet');
});

test('buildVerifyPrompt gives the verifier lint\'s check of actions.log', () => {
	const check = actionsLog => buildVerifyPrompt(VERIFIER, { ...RUN, actionsLog }).split('\n').filter(l => /lint's check of it|^- actions\.log:/.test(l));
	assert.deepEqual(check('2026-10-05T03:59:24Z shot.sh -s=p: screenshot S01-01.png\n'), [
		'The reporting agent\'s own action log, with timestamps: `/tmp/run/actions.log`. Only the helpers write it, and only by appending; lint\'s check of it: clean: every line is stamped as the helpers stamp it, in time order.',
	]);
	const backdated = check('2026-10-05T03:59:24Z shot.sh -s=p: screenshot S01-01.png\n2026-10-05T03:58:25Z raw press Escape\n');
	assert.equal(backdated.length, 2);
	assert.match(backdated[1], /^- actions\.log: line 2 \(2026-10-05T03:58:25Z\) is earlier than line 1 above it/);
	// With the run's session, a line under another run's session is flagged, as in the explorer's own check.
	const other = '2026-10-05T03:59:24Z ui.sh -s=et-other: click Run\n';
	assert.match(buildVerifyPrompt(VERIFIER, { ...RUN, actionsLog: other, session: 'et-mine' }), /drove Playwright session "et-other", not this run's "et-mine"/);
	assert.doesNotMatch(buildVerifyPrompt(VERIFIER, { ...RUN, actionsLog: other }), /drove Playwright session/);
	// No log at the run's path: said so, not passed off as clean.
	assert.match(buildVerifyPrompt(VERIFIER, RUN), /lint's check of it: no actions\.log in the run directory\./);
});

test('buildVerifyPrompt throws when the template and its values drift apart', () => {
	assert.throws(() => buildVerifyPrompt(`${VERIFIER}\n{{NEW_THING}}`, RUN), /no value for \{\{NEW_THING\}\}/);
	assert.throws(() => buildVerifyPrompt(VERIFIER.replaceAll('{{FILES}}', ''), RUN), /\{\{FILES\}\} not in the template/);
});

/** Calls `fn` with a run directory holding `report` as report.json. */
function withRun(report, fn) {
	return withTmpDir('finish-', dir => {
		writeFileSync(join(dir, 'report.json'), JSON.stringify(report));
		return fn(dir);
	});
}

const readJson = dir => JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));

test('prompt skips a report with no findings', () => {
	withRun({ findings: [] }, dir => {
		assert.equal(writeVerifyPrompt(dir, { repo: '/repo', base: 'a', head: 'b' }), null);
		assert.ok(!existsSync(join(dir, 'verify-prompt.md')));
	});
});

test('apply adds the verdicts once, and drops the notes before the block', () => {
	withRun(REPORT, dir => {
		const text = `Let me finalize.\n\n${reply(verdicts([1, 'confirmed'], [2, 'unresolved']), '- 2: no log.')}`;
		applyVerifyReply(dir, text);
		const report = readJson(dir);
		assert.equal(report.findings[1].verified, 'unresolved');
		assert.doesNotMatch(report.verification.text, /Let me finalize/);
		// A second apply would add a second column.
		assert.deepEqual(applyVerifyReply(dir, text), { already: true });
	});
});

test('apply marks the findings unreviewed when the reply has no verdicts', () => {
	for (const text of ['', 'I could not read the report.', reply({ findings: [] })]) {
		withRun(REPORT, dir => {
			applyVerifyReply(dir, text);
			const report = readJson(dir);
			assert.equal(report.verification.failed, true);
			assert.match(report.verification.text, /^_Verification did not complete.*The findings above are unreviewed\._/);
			assert.ok(report.findings.every(f => f.verified === undefined));
		});
	}
});

const NO_FINDINGS = { findings: [] };
const KNOWN_JSON = { issues: [{ number: 20, relation: 'linked' }, { number: 21, relation: 'linked' }, { number: 10, relation: 'fixes' }] };
const SEEN_LEDGER = '## S01 - a\nStatus: pass\nIssue: #20 observed\nIssue: #10 fix held\n\n## S02 - b\nStatus: pass\nIssue: #21 observed\n';

test('observedLinked lists the linked issues the ledger saw, never fixes', () => {
	assert.deepEqual(observedLinked(KNOWN_JSON, SEEN_LEDGER).sort(), [20, 21]);
	assert.deepEqual(observedLinked(null, SEEN_LEDGER), []);
	assert.deepEqual(observedLinked(KNOWN_JSON, ''), []);
});

test('verifyLogLines names each observed issue the reply gave no severity', () => {
	assert.deepEqual(verifyLogLines(KNOWN_JSON, SEEN_LEDGER, parseVerifyReply(reply({ findings: [], linked: [{ issue: 20, severity: 'minor' }, { issue: 21, severity: 'awful' }] }))), ['Couldn\'t rate #21: verifier line missing or malformed']);
	assert.deepEqual(verifyLogLines(KNOWN_JSON, SEEN_LEDGER, parseVerifyReply('')), ['Couldn\'t rate #20: verifier line missing or malformed', 'Couldn\'t rate #21: verifier line missing or malformed']);
	assert.deepEqual(verifyLogLines(null, SEEN_LEDGER, parseVerifyReply('')), []);
	assert.deepEqual(verifyLogLines(KNOWN_JSON, SEEN_LEDGER, parseVerifyReply(reply({ findings: [], linked: [{ issue: 20, met: true, severity: 'minor' }, { issue: 21, met: false, why: 'only the title fits' }] }))), [], 'one the run did not meet needs no severity');
});

test('verifyLogLines logs a known match on a fix, which the report does not show', () => {
	const r = parseVerifyReply(reply({ ...verdicts([1, 'confirmed', { known: [10] }]), linked: [{ issue: 20, severity: 'minor' }, { issue: 21, severity: 'minor' }] }));
	assert.deepEqual(verifyLogLines(KNOWN_JSON, SEEN_LEDGER, r), ['Finding 1 matches #10, which this PR fixes; the explorer may have missed a fix that didn\'t hold.']);
});

/** withRun with no findings, and a ledger that saw linked issues. */
function withKnownRun(fn) {
	return withRun(NO_FINDINGS, dir => {
		writeFileSync(join(dir, 'ledger.md'), SEEN_LEDGER);
		writeFileSync(join(dir, 'known-issues.json'), JSON.stringify(KNOWN_JSON));
		return fn(dir);
	});
}

test('prompt still runs with no findings when the run saw a linked issue, and names the issues file', () => {
	withKnownRun(dir => {
		const out = writeVerifyPrompt(dir, { repo: '/repo', base: 'a', head: 'b' });
		assert.equal(out, join(dir, 'verify-prompt.md'));
		assert.ok(readFileSync(out, 'utf8').includes(`\`${join(dir, 'known-issues.json')}\``));
	});
});

test('apply takes a reply with no findings and logs the issues it left unrated', () => {
	withKnownRun(dir => {
		const { logLines } = applyVerifyReply(dir, reply({ findings: [], linked: [{ issue: 20, severity: 'moderate' }] }, '- #20: the panel jumped.\n\nNo process issues.'));
		assert.deepEqual(logLines, ['Couldn\'t rate #21: verifier line missing or malformed']);
		assert.deepEqual(readJson(dir).verification.linked, [{ issue: 20, severity: 'moderate' }]);
	});
});

// Findings need not be in number order in report.json: the first is Finding 4.
const SORTED = { findings: [{ n: 4, title: 'data lost' }, { n: 1, title: 'wrong label' }, { n: 2, title: 'slow reload' }] };

test('findingNumbers reads the findings in their order', () => {
	assert.deepEqual(findingNumbers(SORTED), [4, 1, 2]);
	assert.deepEqual(findingNumbers({}), []);
});

test('verdictMismatch names the numbers a reply keyed by row order gets wrong', () => {
	assert.equal(verdictMismatch(SORTED, parseVerifyReply(reply(verdicts([4, 'confirmed'], [1, 'confirmed'], [2, 'false positive'])))), '');
	const why = verdictMismatch(SORTED, parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'confirmed'], [3, 'false positive']))));
	assert.match(why, /verdicts give findings 1, 2, 3, but the report's findings are 1, 2, 4; missing 4; not in the report: 3\./);
	assert.match(why, /by the finding's number, its `n`/);
});

test('apply refuses verdicts keyed to other numbers, writes nothing, and takes a corrected reply', () => {
	withRun(SORTED, dir => {
		const before = readFileSync(join(dir, 'report.json'), 'utf8');
		assert.match(applyVerifyReply(dir, reply(verdicts([1, 'confirmed'], [2, 'confirmed'], [3, 'false positive']), '- 3: no.')).retry, /missing 4; not in the report: 3/);
		assert.equal(readFileSync(join(dir, 'report.json'), 'utf8'), before);
		applyVerifyReply(dir, reply(verdicts([4, 'false positive'], [1, 'confirmed'], [2, 'confirmed']), '- 4: no.'));
		assert.equal(readJson(dir).findings[0].verified, 'disputed');
	});
});

/** Calls `fn` with a throwaway repo: a base, a commit that changes a file, and an empty one on top. */
function withTwoCommitRepo(fn) {
	return withTmpDir('finish-git-', repo => {
		const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();
		git('init', '-q');
		git('commit', '-q', '--allow-empty', '-m', 'base');
		const base = git('rev-parse', 'HEAD');
		writeFileSync(join(repo, 'a.txt'), 'a\n');
		git('add', 'a.txt');
		git('commit', '-q', '-m', 'change');
		const head = git('rev-parse', 'HEAD');
		git('commit', '-q', '--allow-empty', '-m', 'empty');
		return fn({ repo, base, head, empty: git('rev-parse', 'HEAD') });
	});
}

test('changeBase is usable only with commits and a diff between the base and the head', () => {
	withTwoCommitRepo(({ repo, base, head, empty }) => {
		assert.deepEqual(changeBase(repo, base, head, 'main'), { usable: true, reason: '', name: 'main' });
		assert.deepEqual(changeBase(repo, base, head), { usable: true, reason: '', name: null });
		assert.equal(changeBase(repo, '', head, 'main').usable, false);
		assert.equal(changeBase(repo, head, head, 'main').usable, false);
		// A main run: the head is behind or at the base, so nothing is the change's.
		assert.deepEqual(changeBase(repo, head, base, 'main'), { usable: false, reason: 'no commits between the base and the head', name: 'main' });
		assert.equal(changeBase('/no/such/repo', base, head).usable, false);
		assert.deepEqual(changeBase(repo, head, empty, 'main'), { usable: false, reason: 'the diff is empty', name: 'main' });
	});
});

test('buildVerifyPrompt asks for the files of the fix, not an origin', () => {
	const prompt = buildVerifyPrompt(VERIFIER, { ...RUN, changeBase: { usable: true } });
	assert.match(prompt, /`fix`: the files the most direct fix would change/);
	assert.doesNotMatch(prompt, /`origin`|git -C \S+ blame/);
});

test('prompt writes the verifier prompt beside the report, and records the base for the renderer, named when given', () => {
	withTwoCommitRepo(({ repo, base, head }) => withRun(REPORT, dir => {
		assert.equal(writeVerifyPrompt(dir, { repo, base, head, baseName: 'release/1' }), join(dir, 'verify-prompt.md'));
		assert.deepEqual(JSON.parse(readFileSync(join(dir, 'change-base.json'), 'utf8')), { usable: true, name: 'release/1' });
		const prompt = readFileSync(join(dir, 'verify-prompt.md'), 'utf8');
		assert.ok(prompt.includes(`Report: \`${dir}/report.json\``));
		assert.ok(prompt.includes(`git -C ${repo} diff ${base}...${head}`));
	}));
});

const LOG_LEDGER = [
	'## S01 - passes', 'Status: pass', 'Steps:', '1. VERIFY it opens -> PASS', '   Evidence: shots/S01-01.png, actions.log:3', '',
	'## S02 - first breaks', 'Status: fail - Finding 1', 'Steps:', '1. VERIFY it loads -> FAIL - Finding 1', '   Evidence: shots/S02-01.png, actions.log:8', '',
	'## S03 - second breaks', 'Status: fail - Finding 2', 'Steps:', '1. VERIFY it saves -> FAIL - Finding 2', '   Evidence: shots/S03-01.png, actions.log:14', '',
].join('\n');
const ACTIONS = Array.from({ length: 20 }, (_, i) => `2026-10-11T00:00:${String(i).padStart(2, '0')}Z click ${i + 1}`).join('\n');

/** REPORT with a failing VERIFY on each finding, citing the shots its scenario took. */
const SHOT_REPORT = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, steps: [{ kind: 'action', text: 'Open it.' }, { kind: 'verify', text: 'it works', result: 'fail', finding: f.n, shots: [`shots/S0${f.n + 1}-01.png`] }] })) };

test('checkGaps names each check the reply does not show it made: the action log and the failing steps\' screenshots', () => {
	const gaps = data => checkGaps(SHOT_REPORT, parseVerifyReply(reply(data)), { ledger: LOG_LEDGER, actionsLog: ACTIONS });
	const seen = n => ({ shots: [{ file: `S0${n + 1}-01.png`, shows: 'the notice' }] });
	assert.deepEqual(gaps(verdicts([1, 'confirmed', { log: [6, 10], ...seen(1) }], [2, 'confirmed', { log: [12, 15], shots: [{ file: 'shots/S03-01.png', shows: 'an empty grid' }] }])), []);
	assert.deepEqual(gaps(verdicts([1, 'confirmed', seen(1)], [2, 'confirmed', { log: [12, 25], ...seen(2) }])), [
		{ n: 1, kind: 'log', why: 'gave no actions.log lines' },
		{ n: 2, kind: 'log', why: 'gave actions.log lines 12-25, but the log has 20' },
	]);
	// A range that leaves out the line the failing scenario cites was not read where it matters.
	assert.deepEqual(gaps(verdicts([1, 'confirmed', { log: [1, 5], ...seen(1) }], [2, 'confirmed', { log: [12, 15], shots: ['S02-01.png'] }])), [
		{ n: 1, kind: 'log', why: 'gave actions.log lines 1-5, which miss line 8 that its failing scenario cites' },
		{ n: 2, kind: 'shots', why: 'did not list S03-01.png, which its failing VERIFY steps cite' },
	]);
	// A shot named without what it shows, or that the notes say was not opened, was not checked.
	assert.deepEqual(checkGaps(SHOT_REPORT, parseVerifyReply(reply(verdicts([1, 'confirmed', { log: [6, 10], shots: ['S02-01.png'] }], [2, 'confirmed', { log: [12, 15], ...seen(2) }]), 'I did not open S03-01.png.')), { ledger: LOG_LEDGER, actionsLog: ACTIONS }), [
		{ n: 1, kind: 'shots', why: 'listed without saying what it shows S02-01.png, which its failing VERIFY steps cite' },
		{ n: 2, kind: 'shots', why: 'listed but says it did not open S03-01.png, which its failing VERIFY steps cite' },
	]);
	// No action log, nothing to check the steps against; the screenshots still count.
	assert.deepEqual(checkGaps(SHOT_REPORT, parseVerifyReply(reply(verdicts([1, 'confirmed', seen(1)], [2, 'confirmed']))), { ledger: LOG_LEDGER, actionsLog: '' }), [
		{ n: 2, kind: 'shots', why: 'did not list S03-01.png, which its failing VERIFY steps cite' },
	]);
	// A shot listed with what it shows, but that the session never read, was not checked.
	const opened = ['/run/shots/S02-01.png', '/run/actions.log'];
	assert.deepEqual(checkGaps(SHOT_REPORT, parseVerifyReply(reply(verdicts([1, 'confirmed', { log: [6, 10], ...seen(1) }], [2, 'confirmed', { log: [12, 15], shots: [{ file: 'S03-01.png', shows: 'an empty grid' }, { file: 'S01-01.png', shows: 'it opens' }] }]))), { ledger: LOG_LEDGER, actionsLog: ACTIONS, opened }), [
		{ n: 2, kind: 'shots', why: 'listed but never opened S03-01.png, S01-01.png' },
	]);
	// A finding with no failing shots has none to list.
	assert.deepEqual(checkGaps(REPORT, parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'confirmed']))), { ledger: LOG_LEDGER, actionsLog: '' }), []);
	assert.match(checkMessage([{ n: 1, kind: 'log', why: 'gave no actions.log lines' }, { n: 2, kind: 'shots', why: 'did not list S03-01.png' }]), /^Your reply for Finding 1 gave no actions\.log lines; for Finding 2 did not list S03-01\.png\. .*giving that range as `log`.*listing each in `shots` with what it shows/);
	// Only the missing checks are asked for again.
	assert.doesNotMatch(checkMessage([{ n: 1, kind: 'log', why: 'gave no actions.log lines' }]), /shots/);
});

test('checkGaps asks for the run\'s setup on each finding, and for what settles one that alone would show a confirmed finding', () => {
	const gaps = (...pairs) => checkGaps(REPORT, parseVerifyReply(reply(verdicts(...pairs))), { ledger: LOG_LEDGER, actionsLog: '' });
	const alone = { what: 'textLink color set to the background', log: null, alone: true };
	assert.deepEqual(gaps([1, 'confirmed'], [2, 'confirmed', { setup: [{ ...alone, why: 'the dot is hidden at line 84, which a color cannot do' }] }]), []);
	// An unresolved finding has already said the setup is not settled.
	assert.deepEqual(gaps([1, 'confirmed', { setup: undefined }], [2, 'unresolved', { setup: [alone] }]), [{ n: 1, kind: 'setup', why: 'gave no setup list' }]);
	assert.deepEqual(gaps([1, 'confirmed', { setup: [alone, { what: 'panel dragged to 240 px', alone: false }] }], [2, 'confirmed', { setup: [{ why: 'no name' }] }]), [
		{ n: 1, kind: 'setup', why: 'is confirmed with a setup that alone would show it, textLink color set to the background, and does not say what settles it' },
		{ n: 2, kind: 'setup', why: 'listed a setup without saying what it is' },
	]);
	assert.match(checkMessage([{ n: 1, kind: 'setup', why: 'gave no setup list' }]), /list each setup the run made, as question 2 asks, in `setup`/);
	assert.doesNotMatch(checkMessage([{ n: 1, kind: 'log', why: 'gave no actions.log lines' }]), /setup/);
	assert.doesNotMatch(checkMessage([{ n: 1, kind: 'setup', why: 'gave no setup list' }]), /actions\.log|shots/);
});

test('applyVerification says which checks the verifier did not show it made', () => {
	const gaps = [{ n: 2, kind: 'log', why: '' }, { n: 1, kind: 'shots', why: '' }, { n: 2, kind: 'shots', why: '' }, { n: 1, kind: 'setup', why: '' }];
	const out = applyVerification(REPORT, parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'confirmed']), 'No process issues.')), { gaps });
	assert.deepEqual(out.verification.unchecked, { log: [2], shots: [1, 2], setup: [1] });
	// Its all-clear goes: the pipeline found checks missing.
	assert.doesNotMatch(out.verification.text, /No process issues/);
	assert.match(out.verification.text, /\n\n_The verifier did not show it checked the steps of Finding 2 against the action log, or the Observed of Finding 1, Finding 2 against its screenshots, or Finding 1 against the run's setup\._$/);
	assert.match(apply(REPORT, verdicts([1, 'confirmed']), 'No process issues.').verification.text, /No process issues\.$/);
	assert.equal(apply(REPORT, verdicts([1, 'confirmed'])).verification.unchecked, undefined);
});

// Origin comes from each finding's replay on a build of main, not from the verifier.
const MAIN = { version: '2026.11.0-236', commit: '', pubDate: '', platform: 'mac/arm64', binary: '/x' };
// Each finding's step 2 is a failing check, so a main record that counts it is complete.
const failingAt2 = n => [{ kind: 'action', text: 'a' }, { kind: 'verify', text: 'b', result: 'fail', finding: n }];
const withMain = (main1, main2) => ({ ...REPORT, findings: [{ ...REPORT.findings[0], steps: failingAt2(1), main: main1 }, { ...REPORT.findings[1], steps: failingAt2(2), main: main2 }] });

test('a finding that fails on main is inherited, and one that does not is introduced', () => withTmpDir('drift-', dir => {
	const { repo, after } = driftRepo(dir);
	const out = applyVerification(withMain({ steps: [{ step: 2, n: 3, m: 3, saw: 'x', shots: ['shots/M.png'], same: true }] }, { steps: [{ step: 2, n: 0, m: 2, saw: 'y', shots: ['shots/M.png'] }] }), parseVerifyReply(reply(verdicts([1, 'confirmed', { fix: ['a.ts'] }], [2, 'confirmed', { fix: ['a.ts'] }]))), { mainBuild: { ...MAIN, commit: after }, repoRoot: repo, baseSha: after });
	assert.deepEqual(out.verification.origin, { 1: 'inherited', 2: 'introduced' });
	assert.equal(out.verification.originReason, undefined);
}));

test('a finding with no fix files, or one in neither commit, is not Introduced when main and the base differ', () => withTmpDir('drift-', dir => {
	const { repo, before, after } = driftRepo(dir);
	const clean = { steps: [{ step: 2, n: 0, m: 3, saw: 'y', shots: ['shots/M.png'] }] };
	const out = applyVerification(withMain(clean, clean), parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'confirmed', { fix: ['nowhere.ts'] }]))), { mainBuild: { ...MAIN, commit: before }, repoRoot: repo, baseSha: after });
	assert.equal(out.verification.origin, undefined);
	assert.deepEqual(out.verification.originReason, { 1: { reason: 'drift unchecked', detail: '' }, 2: { reason: 'drift unchecked', detail: '' } });
	// Main at the base: nothing can differ, so no fix files are needed.
	assert.deepEqual(applyVerification(withMain(clean, clean), parseVerifyReply(reply(verdicts([1, 'confirmed']))), { mainBuild: { ...MAIN, commit: after }, repoRoot: repo, baseSha: after }).verification.origin, { 1: 'introduced' });
}));

test('a finding the verifier found intended gets an Origin too, and any other false positive none', () => withTmpDir('drift-', dir => {
	const { repo, after } = driftRepo(dir);
	const clean = { steps: [{ step: 2, n: 0, m: 3, saw: 'y', shots: ['shots/M.png'] }] };
	const out = applyVerification(withMain(clean, clean), parseVerifyReply(reply(verdicts([1, 'false positive', { byDesign: 'The settings doc says so.' }], [2, 'false positive']))), { mainBuild: { ...MAIN, commit: after }, repoRoot: repo, baseSha: after });
	assert.deepEqual(out.verification.origin, { 1: 'introduced' });
	assert.equal(out.verification.originReason, undefined);
}));

test('a finding the explorer marked intended and the verifier disputed gets an Origin, unless the verifier overturned it', () => withTmpDir('drift-', dir => {
	const { repo, after } = driftRepo(dir);
	const clean = { steps: [{ step: 2, n: 0, m: 3, saw: 'y', shots: ['shots/M.png'] }] };
	const report = withMain(clean, clean);
	report.findings = report.findings.map(f => ({ ...f, byDesign: 'The settings doc says so.' }));
	const out = applyVerification(report, parseVerifyReply(reply(verdicts([1, 'false positive'], [2, 'false positive', { intent: { to: 'bug', reason: 'The doc covers another case.' } }]))), { mainBuild: { ...MAIN, commit: after }, repoRoot: repo, baseSha: after });
	assert.deepEqual(out.verification.origin, { 1: 'introduced' });
}));

test('a main record lint rejects gives no Origin', () => withTmpDir('drift-', dir => {
	const { repo, after } = driftRepo(dir);
	const out = applyVerification(withMain({ steps: [{ step: 1, n: 0, m: 4, saw: 'x', shots: ['shots/M.png'] }] }, { missing: ['a'], steps: [{ step: 2, n: 2, m: 2, saw: 'y', shots: ['shots/M.png'], same: true }] }), parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'confirmed']))), { mainBuild: { ...MAIN, commit: after }, repoRoot: repo, baseSha: after });
	assert.equal(out.verification.origin, undefined);
	assert.deepEqual(out.verification.originReason, { 1: { reason: 'could not run', detail: 'its replay record is incomplete' }, 2: { reason: 'could not run', detail: 'its replay record is incomplete' } });
}));

/** A repo whose fix file changes between two commits: `{ repo, before, after }`. */
function driftRepo(dir) {
	const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
	git('init', '-q');
	writeFileSync(join(dir, 'a.ts'), 'one\n');
	git('add', '.');
	git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one');
	const before = git('rev-parse', 'HEAD');
	writeFileSync(join(dir, 'a.ts'), 'two\n');
	git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-am', 'two');
	return { repo: dir, before, after: git('rev-parse', 'HEAD') };
}

test('drift leaves no label when main does not fail, and Inherited stands when it fails the same way', () => withTmpDir('drift-', dir => {
	const { repo, before, after } = driftRepo(dir);
	const parsed = parseVerifyReply(reply(verdicts([1, 'confirmed', { fix: ['a.ts'] }], [2, 'confirmed', { fix: ['b.ts'] }])));
	const passes = { steps: [{ step: 2, n: 0, m: 3, saw: 'x', shots: ['shots/M.png'] }] };
	const out = applyVerification(withMain(passes, passes), parsed, { mainBuild: { ...MAIN, commit: before }, repoRoot: repo, baseSha: after });
	assert.equal(out.verification.origin, undefined);
	assert.deepEqual(out.verification.originReason[1], { reason: 'drift', detail: '' });
	const fails = { steps: [{ step: 2, n: 3, m: 3, saw: 'x', shots: ['shots/M.png'], same: true }] };
	const same = applyVerification(withMain(fails, fails), parsed, { mainBuild: { ...MAIN, commit: before }, repoRoot: repo, baseSha: after });
	assert.deepEqual(same.verification.origin, { 1: 'inherited', 2: 'inherited' });
}));

test('fixDrift: drift when a commit is unknown or the files differ, unchecked with no usable files', () => withTmpDir('drift-', dir => {
	const { repo, before, after } = driftRepo(dir);
	assert.equal(fixDrift(repo, 'f'.repeat(40), after, ['a.ts']), 'drift');
	assert.equal(fixDrift(repo, before, after, ['a.ts']), 'drift');
	assert.equal(fixDrift(repo, after, after, []), 'none');
	assert.equal(fixDrift(repo, before, after, []), 'unchecked');
	assert.equal(fixDrift(repo, before, after, ['nowhere.ts']), 'unchecked');
	assert.equal(fixDrift('', before, after, ['a.ts']), 'unchecked');
}));

test('no main build gives every confirmed finding a reason', () => {
	const out = applyVerification(withMain(undefined, undefined), parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'unresolved']))));
	assert.equal(out.verification.origin, undefined);
	assert.deepEqual(out.verification.originReason, { 1: { reason: 'no main build', detail: '' } });
});

/** A repo with a base, a later main, and a head that adds a file and a setting: `{ repo, base, main, head }`. */
function changeRepo(dir) {
	const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
	const commit = message => {
		git('add', '.');
		git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message);
		return git('rev-parse', 'HEAD');
	};
	git('init', '-q');
	mkdirSync(join(dir, 'src'));
	writeFileSync(join(dir, 'src', 'old.ts'), 'register("positron.old");\n');
	const base = commit('base');
	writeFileSync(join(dir, 'src', 'other.ts'), 'unrelated\n');
	const main = commit('main moves on');
	writeFileSync(join(dir, 'src', 'new.ts'), 'register("positron.brandNew");\nconfig(\'quarto.cells\').get(\'autoLoad\');\nconfig("quarto.apart");\n');
	writeFileSync(join(dir, 'src', 'apart.ts'), 'get("lonely");\n');
	const head = commit('the change adds a file');
	return { repo: dir, base, main, head };
}

test('fixDrift: a fix file the change adds cannot have drifted', () => withTmpDir('drift-', dir => {
	const { repo, base, main, head } = changeRepo(dir);
	assert.equal(fixDrift(repo, main, base, ['src/new.ts'], head), 'none');
	assert.equal(fixDrift(repo, main, base, ['src/typo.ts'], head), 'unchecked');
}));

test('a missing ID counts only when the head has it and main does not', () => withTmpDir('drift-', dir => {
	const { repo, base, main, head } = changeRepo(dir);
	const report = { ...REPORT, findings: [
		{ ...REPORT.findings[0], steps: failingAt2(1), main: { missing: ['positron.brandNew'] } },
		{ ...REPORT.findings[1], steps: failingAt2(2), main: { missing: ['positron.old', 'positron.typo'] } },
	] };
	const out = applyVerification(report, parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'confirmed']))), { mainBuild: { ...MAIN, commit: main }, repoRoot: repo, baseSha: base, headSha: head });
	assert.deepEqual(out.verification.origin, { 1: 'introduced' });
	assert.deepEqual(out.verification.originReason, { 2: { reason: 'could not run', detail: 'what it says main lacks could not be confirmed: positron.old, positron.typo' } });
}));

test('a verification that did not finish gives each finding Unknown, not verified', () => {
	const out = applyVerification(withMain({ steps: [{ step: 2, n: 2, m: 2, saw: 'x', shots: ['shots/M.png'], same: true }] }, undefined), parseVerifyReply(''), { failed: true, text: 'x', mainBuild: MAIN });
	assert.deepEqual(out.verification.originReason, { 1: { reason: 'not verified', detail: '' }, 2: { reason: 'not verified', detail: '' } });
});

test('a missing ID is matched whole, not as part of a longer ID', () => withTmpDir('drift-', dir => {
	const { repo, main, head } = changeRepo(dir);
	assert.deepEqual(unconfirmedMissing(repo, main, head, ['positron.brand']), ['positron.brand'], 'only positron.brandNew is in the head');
	assert.deepEqual(unconfirmedMissing(repo, main, head, ['positron.brandNew']), []);
}));

test('a setting read as its section and key counts as in the head, but not when they sit in different files', () => withTmpDir('drift-', dir => {
	const { repo, main, head } = changeRepo(dir);
	assert.deepEqual(unconfirmedMissing(repo, main, head, ['quarto.cells.autoLoad', 'quarto.apart.lonely']), ['quarto.apart.lonely']);
}));

// Main replay switched off on purpose: no groups at all, so the page is the plain table.
test('with main replay off, no finding gets an Origin or a reason, even when verification fails', () => {
	const ok = applyVerification(withMain(undefined, undefined), parseVerifyReply(reply(verdicts([1, 'confirmed'], [2, 'confirmed']))), { replay: false });
	assert.equal(ok.verification.origin, undefined);
	assert.equal(ok.verification.originReason, undefined);
	const failed = applyVerification(withMain(undefined, undefined), parseVerifyReply(''), { failed: true, text: 'x', replay: false });
	assert.deepEqual(failed.verification, { failed: true, text: 'x' });
});

test('a run directory marked main-replay-off verifies with no groups', () => withRun(REPORT, dir => {
	writeFileSync(join(dir, MAIN_REPLAY_OFF), '');
	applyVerifyReply(dir, reply(verdicts([1, 'confirmed'], [2, 'confirmed'])));
	const v = readJson(dir).verification;
	assert.equal(v.origin, undefined);
	assert.equal(v.originReason, undefined);
}));

test('a replay that could not run is introduced when every fix file is new in the change', () => withTmpDir('drift-', dir => {
	const { repo, base, main, head } = changeRepo(dir);
	const cnr = { couldNotRun: 'the new panel is not there' };
	const report = { ...REPORT, findings: [{ ...REPORT.findings[0], steps: failingAt2(1), main: cnr }, { ...REPORT.findings[1], steps: failingAt2(2), main: cnr }] };
	const parsed = parseVerifyReply(reply(verdicts([1, 'confirmed', { fix: ['src/new.ts'] }], [2, 'confirmed', { fix: ['src/new.ts', 'src/old.ts'] }])));
	const out = applyVerification(report, parsed, { mainBuild: { ...MAIN, commit: main }, repoRoot: repo, baseSha: base, headSha: head });
	assert.deepEqual(out.verification.origin, { 1: 'introduced' });
	assert.deepEqual(out.verification.originReason, { 2: { reason: 'could not run', detail: 'the new panel is not there' } });
}));

// Test 4 of #17697: the verifier wrote that Finding 2 contradicts the PR, but sent no `intent`.
const T4_NOTE = '**Finding 1:** Matches the report\'s cause.\n\n**Finding 2:** On Ready, `_load()` reads the dirty buffer. This contradicts the PR\'s stated trade-off "Params reload on save, not on unsaved edits".';
const designed = { ...REPORT, findings: REPORT.findings.map(f => ({ ...f, design: 'The doc comment does not say.' })) };
const intentGaps = (data, notes = T4_NOTE, report = designed) => checkGaps(report, parseVerifyReply(reply(data, notes)), { ledger: '', actionsLog: '' }).filter(g => g.kind === 'intent');

test('checkGaps asks again when the notes say a by-design finding contradicts the PR but no intent overturns it', () => {
	assert.deepEqual(intentGaps(verdicts([1, 'confirmed'], [2, 'confirmed'])).map(g => g.n), [2]);
	assert.match(checkMessage(intentGaps(verdicts([1, 'confirmed'], [2, 'confirmed']))), /for Finding 2 says the finding contradicts the PR.*send `intent` with `to: bug` and quote that statement/);
	// Sent with the overturn, or about a finding the page already counts, there is nothing to ask.
	assert.deepEqual(intentGaps(verdicts([1, 'confirmed'], [2, 'confirmed', { intent: { to: 'bug', reason: 'The PR says params reload on save, not on unsaved edits.' } }])), []);
	assert.deepEqual(intentGaps(verdicts([1, 'confirmed'], [2, 'confirmed']), T4_NOTE, REPORT), []);
});

test('checkGaps reads the contradiction only in that finding\'s own note, and not when negated', () => {
	const none = verdicts([1, 'confirmed'], [2, 'confirmed']);
	assert.deepEqual(intentGaps(none, '**Finding 2:** This does not contradict the PR.'), []);
	assert.deepEqual(intentGaps(none, '**Finding 2:** It doesn\'t contradict the docs.'), []);
	assert.deepEqual(intentGaps(none, '**Finding 2:** It contradicts the report\'s title.'), []);
	assert.deepEqual(intentGaps(none, 'Finding 2 contradicts the PR.'), [], 'no per-finding section, no guess');
	assert.deepEqual(intentGaps(none, '**Finding 1:** It contradicts a test in quarto.vitest.ts.\n\n**Finding 2:** Fine.').map(g => g.n), [1]);
});

test('buildVerifyPrompt says a statement of the opposite behavior needs an intent overturn, not just a note', () => {
	const prompt = buildVerifyPrompt(VERIFIER, RUN).replace(/\s+/g, ' ');
	assert.match(prompt, /\*\*When the PR \(title, summary, trade-offs\), a test or the docs state the opposite of a `design` or `byDesign` finding's behavior, send `intent` with `to: bug` and quote that statement in `reason`\.\*\*/);
	assert.match(prompt, /A note that says so without `intent` leaves the finding off the bug count/);
});
