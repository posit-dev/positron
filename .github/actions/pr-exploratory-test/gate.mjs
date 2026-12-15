/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs in a job of its own, before anything is built. The explore job needs a
// compile, an Xvfb, a launch and a Playwright attach; a change this pass would
// decline should not pay for any of it.

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addedLinesByPath, cleanNote, describeChange, GATE_ENVIRONMENT, gitIn, isProductPath, mustEnv, parsePosIntEnv, parseGate, parseWeb, parseWindows, renderGateSummary, renderPrBody, renderWebRecord, settleWeb, WEB_HELPERS_FILE, WINDOWS_HELPERS_FILE, webHints, webQuestion, windowsByRule, settleWindows, windowsQuestion } from './lib.mjs';
import { runSession } from './session.mjs';

const REPO_ROOT = mustEnv('REPO_ROOT');
const BASE_SHA = mustEnv('BASE_SHA');
const HEAD_SHA = mustEnv('HEAD_SHA');
const GATE_MODEL = process.env.GATE_MODEL || 'sonnet';
const GATE_MAX_TURNS = parsePosIntEnv('GATE_MAX_TURNS', 30, process.env.GATE_MAX_TURNS);
const CLAUDE_CODE_PATH = process.env.CLAUDE_CODE_PATH || undefined;
const GITHUB_OUTPUT = process.env.GITHUB_OUTPUT;
const GITHUB_STEP_SUMMARY = process.env.GITHUB_STEP_SUMMARY;
const PR_BODY_FILE = process.env.PR_BODY_FILE || '';
// The branch the PR merges into; empty is read as main.
const BASE_REF = process.env.BASE_REF || '';
mustEnv('ANTHROPIC_API_KEY');

const NO_WINDOWS = { windows: false, note: '' };
const NO_WEB = { web: false, note: '' };

// Set once a verdict is in $GITHUB_OUTPUT, so main's catch never writes a second one.
let verdictWritten = false;
// The Ark rule's Windows answer, set before the model is asked so the catch keeps it.
let windowsFromRule = NO_WINDOWS;
// The summary lines that show the web answer and its hints.
let webRecord = '';

// The `reason` output is only a decline's: report shows it as why the run did
// not happen. The summary says why either way.
function emit(testable, reason, note = '', cost = undefined, windows = NO_WINDOWS, web = NO_WEB) {
	console.log(`[gate] testable=${testable}${reason ? ` reason=${reason}` : ''} windows=${windows.windows} web=${web.web}`);
	if (GITHUB_OUTPUT) {
		appendFileSync(GITHUB_OUTPUT, `testable=${testable}\nreason=${testable === 'false' ? reason : ''}\nwindows=${windows.windows}\nwindows_note=${cleanNote(windows.note)}\nweb=${web.web}\nweb_note=${cleanNote(web.note)}\n`);
	}
	verdictWritten = true;
	// The verdict is written; a summary that cannot be written must not fail the gate.
	if (GITHUB_STEP_SUMMARY) {
		try {
			appendFileSync(GITHUB_STEP_SUMMARY, renderGateSummary(testable === 'true', reason, note, cost) + (webRecord ? `\n${webRecord}` : ''));
		} catch (err) {
			console.error(`[gate] could not write the step summary: ${err}`);
		}
	}
}

/** A file's text, or null when it or its folder is not there. Any other read error throws. */
function readOrNull(path) {
	try {
		return readFileSync(path, 'utf8');
	} catch (err) {
		if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
			return null;
		}
		throw err;
	}
}

/** The branch's helper script that shows whether it has the Windows fixes, or null. */
const readHelpers = () => readOrNull(join(REPO_ROOT, WINDOWS_HELPERS_FILE));
/** The branch's launch script, which shows whether it can start Positron Web, or null. */
const readWebHelpers = () => readOrNull(join(REPO_ROOT, WEB_HELPERS_FILE));

/**
 * Decides, before the expensive run, whether this change can be exercised here.
 *
 * Bails only on a blocker it can name: a dependency that is not released, a
 * code path that runs on neither Linux nor Windows, a diff with nothing user-visible in it.
 * Awkward is not the same as impossible -- a cached probe or a binary on PATH
 * is the job, and a run that talked itself out of that found nothing at all.
 *
 * Also answers whether the run should be on Windows: by rule for an Ark bump,
 * else by the model. When the branch's test helpers predate the Windows fixes,
 * a Windows answer declines a PR into main (the reason says to merge main) and
 * sends a PR into any other branch to Linux.
 *
 * Also asks whether Positron Web would find more. A YES runs on Positron Web
 * when the run is not on Windows; older helpers are handled as for Windows.
 * A missing or unclear answer means Linux.
 *
 * Fails open. An unparseable answer, a missing line, or a thrown error all mean
 * explore anyway, keeping the rule's Windows answer and its helpers check: a
 * gate whose own bugs skip runs is worse than no gate.
 */
async function main() {
	// Free, and not up to the model: a diff with no product file in it has
	// nothing to explore.
	const git = gitIn(REPO_ROOT);
	const { entries, stat, upstream } = describeChange({ git, base: BASE_SHA, head: HEAD_SHA });
	const files = entries.map(e => e.path);
	if (files.length && !files.some(isProductPath)) {
		emit('false', `Only tests, docs or CI files changed (${files.length} files); nothing a user can see.`);
		return;
	}
	// Always worth a run, and none of the blockers below can apply to one.
	if (upstream) {
		console.log(`[gate] upstream merge ${upstream.from} -> ${upstream.to}: ${upstream.seam} of ${upstream.files} files meet Positron`);
		emit('true', '', `An upstream merge (${upstream.from} -> ${upstream.to}) is always worth a run.`);
		return;
	}

	// Before the model is asked, so the fail-open path keeps it too.
	const byRule = windowsByRule(entries);
	if (byRule) {
		windowsFromRule = { windows: true, note: byRule };
	}

	// Hints for the web question. A diff that cannot be read gives path hints only.
	let added = new Map();
	try {
		added = addedLinesByPath(git(['diff', '-U0', '--no-renames', `${BASE_SHA}...${HEAD_SHA}`]));
	} catch (err) {
		console.log(`[gate] no added lines for web hints: ${err}`);
	}
	const hints = webHints(entries, added);
	webRecord = renderWebRecord(null, hints);

	// No PR, or a fetch that failed, gets the prompt it always had.
	let prBody = '';
	try {
		prBody = PR_BODY_FILE ? renderPrBody(readFileSync(PR_BODY_FILE, 'utf8')) : '';
	} catch (err) {
		console.log(`[gate] no PR body: ${err}`);
	}

	// The platform table is shared with the positron-review skill.
	let signals = '';
	try {
		signals = readFileSync(new URL('./platform-signals.md', import.meta.url), 'utf8');
	} catch (err) {
		console.log(`[gate] no platform table: ${err}`);
	}

	const prompt = [
		'Decide whether a change is worth exploratory testing in this environment, and answer in three lines.',
		'',
		'These are the files the change touches:',
		'',
		'```',
		stat,
		'```',
		'',
		`Read any of them with \`git -C ${REPO_ROOT} diff ${BASE_SHA}...${HEAD_SHA} -- <path>\`, and the commit messages with \`git -C ${REPO_ROOT} log ${BASE_SHA}..${HEAD_SHA}\`. Do not rule on the change without reading the parts of it you are ruling on.`,
		'',
		...(prBody ? [prBody, ''] : []),
		'Ignore files under `.github/` and `.claude/`. They are never the change under test.',
		'',
		GATE_ENVIRONMENT,
		'',
		'Answer NOT TESTABLE only when you can name the blocker:',
		'- a dependency the change needs is not released or not pinned here, so the new behavior cannot run. A companion PR the description says this needs counts, unless it says that PR has shipped;',
		'- the changed code path only runs on macOS, or another platform that is neither Linux nor Windows. Code that runs only on Windows is not a blocker: answer TESTABLE and WINDOWS: YES. Code that runs only on Positron Web, the browser workbench Posit Workbench users get, is not a blocker either: answer TESTABLE and WEB: YES;',
		'- the changed behavior is reachable only through something listed as not available above. A change that also touches UI or error handling reachable without it is TESTABLE;',
		'- the diff changes nothing a user can observe (a refactor, a comment, tests or docs only).',
		'',
		'Awkward is not the same as impossible. A tool that has to be removed, a cache that has to be cleared, a window that has to be reloaded, a host that has to be blocked: that is the work, not a reason to decline it. If you are unsure, answer TESTABLE.',
		'',
		windowsQuestion(signals),
		'',
		webQuestion(hints),
		'',
		'Reply with exactly three lines and nothing else. The first is one of the two GATE lines below, the second is the WINDOWS line and the third the WEB line described above:',
		'',
		'GATE: TESTABLE - <what a user could see change>',
		'',
		'or',
		'',
		'GATE: NOT TESTABLE - <the blocker, and the files it applies to>',
		'',
		'A bail-out has to survive someone reading the file list above it, so name what you are declining on. If any file outside `.github/` and `.claude/` changes behavior a user could see, the answer is TESTABLE.',
	].join('\n');

	const { texts, cost } = await runSession({
		prompt, model: GATE_MODEL, cwd: REPO_ROOT, allowedTools: ['Bash', 'Read', 'Glob', 'Grep'], maxTurns: GATE_MAX_TURNS,
		thinking: { type: 'disabled' }, claudeCodePath: CLAUDE_CODE_PATH, label: 'gate',
	});
	const usd = typeof cost.total_cost_usd === 'number' ? cost.total_cost_usd.toFixed(2) : undefined;
	if (GITHUB_OUTPUT && usd) {
		appendFileSync(GITHUB_OUTPUT, `cost=${usd}\nturns=${cost.num_turns}\n`);
	}
	const gate = parseGate(texts.join('\n'));
	const web = parseWeb(texts.join('\n'));
	console.log(`[gate] web answer=${web === null ? 'unclear' : web.web}${hints.length ? ` hints=${hints.length}` : ''}`);
	webRecord = renderWebRecord(web, hints);
	// Fails open: an unparseable answer, a missing line or a refusal to commit
	// all mean explore anyway. A gate whose own bugs skip runs is worse than none.
	if (gate && !gate.testable) {
		emit('false', gate.reason, '', usd);
		return;
	}
	// A missing or unclear Windows answer means Linux.
	const windows = byRule ? windowsFromRule : (parseWindows(texts.join('\n')) ?? NO_WINDOWS);
	// The run uses the branch's own helpers; one older than the Windows fixes cannot run there.
	const settled = settleWindows(windows, readHelpers, BASE_REF);
	if (settled.decline) {
		emit('false', settled.decline, '', usd);
		return;
	}
	// Windows wins when both answers are YES.
	const webSettled = settled.windows.windows ? NO_WEB : settleWeb(web, readWebHelpers, BASE_REF);
	if (webSettled.decline) {
		emit('false', webSettled.decline, '', usd);
		return;
	}
	const webPick = webSettled.web ? { web: true, note: web.note } : NO_WEB;
	emit('true', gate?.reason ?? '', settled.note || webSettled.note || (gate ? '' : 'The check gave no clear verdict, so the run goes ahead.'), usd, settled.windows, webPick);
}

main().catch(err => {
	console.error(`[gate] failed: ${err}`);
	// A verdict already written stands; a second one could overrule a decline.
	if (verdictWritten) {
		return;
	}
	const settled = settleWindows(windowsFromRule, readHelpers, BASE_REF);
	if (settled.decline) {
		emit('false', settled.decline);
		return;
	}
	emit('true', '', `The check failed (${err}), so the run goes ahead.`, undefined, settled.windows);
});

