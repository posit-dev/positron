/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs the real gate.mjs over the sampled PRs plus three extra ones.
//
// The gate.mjs in the snapshot has two edits, made by hand in the snapshot only:
// the `mustEnv('ANTHROPIC_API_KEY')` precondition is removed (so the model call
// goes through the local claude CLI login), and one console.log of the Windows
// answer ("[backtest] windows_asked=...") is added just before the "old helpers"
// rule is applied. That rule would turn every answer into false for these old PRs.
//
// Usage: node run-gate.mjs <snapshotDir> <scratchDir> <sourceRepo> <claudePath> [workers]
//   snapshotDir  folder holding .github/actions/pr-exploratory-test and the renderer
//   scratchDir   folder for per-worker clones, logs and output files
//   sourceRepo   a posit-dev/positron checkout to clone from (cloned with --shared)
//   claudePath   the local claude binary
// Reads sample.json next to this file; writes results-fixed.json next to it.
// Set ONLY_PRS=17516,17510 to run a subset (writes partial-results.json in scratchDir).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const [snapshot, scratch, source, claudePath, workersArg] = process.argv.slice(2).map((a, i) => i < 4 ? resolve(a) : a);
const WORKERS = Math.min(4, Number(workersArg) || 4);
const UPSTREAM = 'https://github.com/posit-dev/positron.git';
const EXTRA = [17421, 17532, 17439];
const ONLY = (process.env.ONLY_PRS || '').split(',').filter(Boolean).map(Number);

function git(cwd, ...args) {
	return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gh(...args) {
	return execFileSync('gh', args, { encoding: 'utf8' });
}

function loadPrs() {
	const prs = JSON.parse(readFileSync(join(HERE, 'sample.json'), 'utf8')).map(p => ({ n: p.n, t: p.t, c: p.c }));
	for (const n of EXTRA) {
		const j = JSON.parse(gh('pr', 'view', String(n), '-R', 'posit-dev/positron', '--json', 'mergeCommit,title,state'));
		if (j.state !== 'MERGED' || !j.mergeCommit) {
			throw new Error(`PR ${n} is not merged`);
		}
		prs.push({ n, t: j.title, c: j.mergeCommit.oid });
	}
	return ONLY.length ? prs.filter(p => ONLY.includes(p.n)) : prs;
}

function parseOutput(text) {
	const out = {};
	for (const line of text.split('\n')) {
		const i = line.indexOf('=');
		if (i > 0) {
			out[line.slice(0, i)] = line.slice(i + 1);
		}
	}
	return out;
}

function runGate(env, cwd, logFile) {
	return new Promise(res => {
		const p = spawn('node', ['gate.mjs'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
		let log = '';
		p.stdout.on('data', d => log += d);
		p.stderr.on('data', d => log += d);
		const timer = setTimeout(() => p.kill('SIGKILL'), 600000);
		p.on('close', code => {
			clearTimeout(timer);
			writeFileSync(logFile, log);
			res({ code, log });
		});
	});
}

async function runPr(pr, clone) {
	const base = join(scratch, 'runs', String(pr.n));
	mkdirSync(base, { recursive: true });
	const bodyFile = join(base, 'body.txt');
	writeFileSync(bodyFile, gh('pr', 'view', String(pr.n), '-R', 'posit-dev/positron', '--json', 'body', '-q', '.body'));
	try {
		git(clone, 'cat-file', '-e', `${pr.c}^{commit}`);
	} catch {
		git(clone, 'fetch', '-q', UPSTREAM, pr.c);
	}
	git(clone, 'checkout', '-q', '--detach', pr.c);
	const baseSha = git(clone, 'rev-parse', `${pr.c}^1`);
	let last;
	for (let attempt = 1; attempt <= 2; attempt++) {
		const outFile = join(base, `output-${attempt}.txt`);
		writeFileSync(outFile, '');
		const env = { ...process.env, REPO_ROOT: clone, BASE_SHA: baseSha, HEAD_SHA: pr.c, CLAUDE_CODE_PATH: claudePath, GITHUB_OUTPUT: outFile, PR_BODY_FILE: bodyFile };
		delete env.ANTHROPIC_API_KEY;
		delete env.GATE_MODEL;
		const { code, log } = await runGate(env, join(snapshot, '.github/actions/pr-exploratory-test'), join(base, `log-${attempt}.txt`));
		const o = parseOutput(readFileSync(outFile, 'utf8'));
		const asked = /\[backtest\] windows_asked=(\{.*\})/.exec(log);
		let askedObj = null;
		try {
			askedObj = asked ? JSON.parse(asked[1]) : null;
		} catch { }
		const fail = code !== 0 || o.testable === undefined || /\[gate\] failed/.test(log);
		last = {
			n: pr.n, t: pr.t, c: pr.c, failed: fail, attempts: attempt,
			testable: o.testable, reason: o.reason, windows: o.windows, windows_note: o.windows_note,
			windows_asked: askedObj ? askedObj.windows : null,
			windows_asked_note: askedObj ? askedObj.note : null,
			source: askedObj ? (askedObj.byRule ? 'ark-rule' : 'model') : null,
			cost: Number(o.cost || 0), turns: Number(o.turns || 0),
			verdict_line: (/GATE: (?:NOT )?TESTABLE[^\n]*/.exec(log) || [''])[0],
			hit_turn_cap: Number(o.turns || 0) >= 30,
			missing_windows_line: !/WINDOWS:/.test(log) && !(askedObj && askedObj.byRule),
		};
		if (!fail) {
			break;
		}
	}
	return last;
}

const prs = loadPrs();
mkdirSync(scratch, { recursive: true });
const queue = [...prs];
const rows = [];
await Promise.all(Array.from({ length: WORKERS }, async (_, w) => {
	const clone = join(scratch, `clone${w}`);
	if (!existsSync(clone)) {
		execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', source, clone], { stdio: 'ignore' });
	}
	while (queue.length) {
		const pr = queue.shift();
		const row = await runPr(pr, clone);
		rows.push(row);
		console.log(`done ${pr.n} failed=${row.failed} asked=${row.windows_asked} final=${row.windows} cost=${row.cost}`);
	}
}));

rows.sort((a, b) => b.n - a.n);
const outPath = ONLY.length ? join(scratch, 'partial-results.json') : join(HERE, 'results-fixed.json');
writeFileSync(outPath, JSON.stringify(rows, null, 1));
console.log(`PRs ${rows.length}; failed ${rows.filter(r => r.failed).length}; asked-yes ${rows.filter(r => r.windows_asked).length}; cost $${rows.reduce((a, r) => a + r.cost, 0).toFixed(2)}`);
