/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Decides what happened to each confirmed finding on PRs with an exploratory
// result comment, and prints a table to read by hand. Run locally from a
// checkout with origin fetched; the model check uses your own `claude` login,
// or with --api the Anthropic API and ANTHROPIC_API_KEY (CI). --previous takes
// an earlier --out and keeps its settled rows instead of checking them again;
// --recheck checks them all again anyway, as after a change to the checks.
// Each row also saves the model replies its checks used, and a later run reuses
// a reply when the model and prompt are the same.
//   node outcomes.mjs [--pr N] [--since YYYY-MM-DD] [--model opus] [--api] [--previous rows.jsonl] [--recheck] [--out rows.jsonl]

import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runClaude, WRAP_UP_MINUTES } from '../../../.claude/skills/exploratory-test/renderer/agents/claude-cli.mjs';
import { searchIssues } from '../../../.claude/skills/exploratory-test/renderer/known-issues.mjs';
import { skillVersion } from '../../../.claude/skills/exploratory-test/renderer/page/page-common.mjs';
import { buildCheckPrompt, candidateIssues, capDiff, decideOutcome, diffEvidence, droppedPaths, extractPaths, fillSkillVersions, isCut, fetchReport, findingOrigin, mapLimit, outcomeFindings, guarded, issueOf, markDuplicates, packDiffs, parseCheck, priorRows, pickPrCheck, reportFromRows, handOutcome, withHand, prSettled, prOwnChanges, prOwnMessages, prPreview, renderTable, replyKey, resolveTestedSha, resultsByPr, savedPrChecks, savedReplies, searchTerms, settledRows, shippedVia } from './outcomes-lib.mjs';

const REPO = 'posit-dev/positron';
const API = 'https://api.github.com';
// A diff past this is cut. Main's diff of a busy file since the merge can run past 30000, and a cut there leaves unclear.
const MAX_DIFF_CHARS = 60000;
// The whole PR's change, less lockfiles.
const WHOLE = ['.', ':(exclude)**/package-lock.json'];
// PRs opened only to try the harness, whose findings no one meant to act on.
const SKIPPED_PRS = new Set([16616]);
// PRs closed without merging whose commits shipped in another PR, read as merged with that PR.
const SHIPPED_VIA = new Map([[16866, 16878]]);
// PRs read at once. Git runs synchronously, so only the GitHub and model calls overlap.
const PR_CONCURRENCY = 6;
const { values: args } = parseArgs({ options: { pr: { type: 'string' }, since: { type: 'string', default: '2026-09-15' }, model: { type: 'string', default: 'opus' }, api: { type: 'boolean', default: false }, previous: { type: 'string' }, recheck: { type: 'boolean', default: false }, out: { type: 'string' } } });
// Every saved row, even with --recheck: a report that can't be read keeps its rows instead of dropping them.
const PRIOR = args.previous ? readFileSync(args.previous, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const PREVIOUS = args.recheck ? [] : PRIOR;
const SETTLED = settledRows(PREVIOUS);
// Origins and outcomes set by hand, keyed by run#finding, for findings the checks get wrong.
// A PR that isn't read again keeps what it saved, so run with --recheck after removing an entry.
const OVERRIDES = JSON.parse(readFileSync(new URL('./finding-overrides.json', import.meta.url), 'utf8'));
const SAVED_PR_CHECKS = savedPrChecks(PREVIOUS);
const SAVED_REPLIES = savedReplies(PREVIOUS);
const TOKEN = process.env.GH_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

async function ghFetch(url) {
	const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json' } });
	if (!res.ok) {
		throw new Error(`GitHub GET ${url.slice(API.length)} failed: ${res.status}`);
	}
	return res;
}

/** A GitHub object, or every page of a list. Numbered pages are read a few at a time; a list paged by cursor, one after another. */
async function gh(path) {
	let res = await ghFetch(`${API}${path}`);
	const data = await res.json();
	const last = Number(res.headers.get('link')?.match(/[?&]page=(\d+)>;\s*rel="last"/)?.[1]);
	if (!Array.isArray(data)) {
		return data;
	}
	if (last) {
		const pageUrl = page => {
			const url = new URL(`${API}${path}`);
			url.searchParams.set('page', String(page));
			return url.href;
		};
		const rest = await mapLimit(Array.from({ length: last - 1 }, (_, i) => i + 2), PR_CONCURRENCY, async page => (await ghFetch(pageUrl(page))).json());
		return [data, ...rest].flat();
	}
	const all = [...data];
	for (let next = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1]; next; next = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1]) {
		res = await ghFetch(next);
		all.push(...await res.json());
	}
	return all;
}

const git = (...a) => execFileSync('git', ['-C', ROOT, '--no-pager', ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
// For a cause that names a file without its folder.
const FILES = git('ls-files').split('\n').filter(Boolean);

async function fetchJson(url) {
	const res = await fetch(url);
	return res.ok ? res.json() : null;
}

/** The results on each PR since --since, or every result on the PR --pr names. */
async function prResults() {
	if (args.pr) {
		return resultsByPr(await gh(`/repos/${REPO}/issues/${args.pr}/comments?per_page=100`), 0);
	}
	// The repo's comment list rather than search: search is slow to index a new comment and misses some for good.
	const since = new Date(args.since);
	if (Number.isNaN(since.getTime())) {
		throw new Error(`--since ${args.since} is not a date`);
	}
	const results = resultsByPr(await gh(`/repos/${REPO}/issues/comments?since=${since.toISOString()}&per_page=100`), since);
	return new Map([...results].filter(([n]) => !SKIPPED_PRS.has(n)).sort(([a], [b]) => a - b));
}

let anthropic = null;

/** The model's reply to `prompt`: through the API with --api, else `claude -p`. Either is stopped after WRAP_UP_MINUTES, which leaves no reply. */
async function ask(prompt) {
	if (args.api) {
		const { default: Anthropic } = await import('@anthropic-ai/sdk');
		anthropic ??= new Anthropic({ timeout: WRAP_UP_MINUTES * 60000 });
		const response = await anthropic.messages.create({ model: args.model, max_tokens: 2000, messages: [{ role: 'user', content: prompt }] });
		return response.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
	}
	// A zero limit with no tools: nothing to warn, so it is stopped once the wrap-up minutes pass.
	return (await runClaude({ prompt, model: args.model, tools: [], cwd: ROOT, timeLimitMinutes: 0, feed: () => { } })).text;
}

// The replies a finding's checks used, by `replyKey`, saved on its row for the next run.
const usedReplies = new AsyncLocalStorage();

/** `ask`, reusing a saved reply to the same prompt. A cut diff is asked again, as is a prompt whose reply was unclear. */
async function cachedAsk(prompt, cut) {
	const key = replyKey(args.model, prompt);
	const reply = (cut ? undefined : SAVED_REPLIES.get(key)) ?? await ask(prompt);
	const used = usedReplies.getStore();
	if (used && !cut && parseCheck(reply).answer !== 'unclear') {
		used[key] = reply;
	}
	return reply;
}

async function check(finding, evidence, source) {
	const cut = isCut(evidence);
	try {
		return { ...parseCheck(await cachedAsk(buildCheckPrompt({ finding, ...evidence }), cut)), source, ...(cut ? { cut: true } : {}) };
	} catch (err) {
		return { answer: 'unclear', reason: `model failed: ${String(err).slice(0, 200)}`, source };
	}
}

/** The diff of `paths` between two commits, uncut, or '' when they did not change. */
function pathDiff(from, to, paths) {
	return git('diff', '--no-color', `${from}..${to}`, '--', ...paths);
}

/** The PR's own changes to `paths`: one range, or commit by commit to leave out main merged into the branch. */
function ownDiff(own, paths) {
	if (own.range) {
		const [from, to] = own.range;
		const commits = git('log', '--format=%h', `${from}..${to}`, '--', ...paths).split('\n').filter(Boolean);
		return { diff: pathDiff(from, to, paths), commits };
	}
	const parts = own.shas.map(sha => ({ sha, diff: git('show', '--no-color', '--format=', sha, '--', ...paths) })).filter(p => p.diff);
	return { diff: parts.map(p => p.diff).join('\n'), commits: parts.map(p => p.sha.slice(0, 10)) };
}

/** A force-pushed PR: its own change as tested against its own change as merged, each measured from its base on main. */
async function rebasedCheck(finding, paths, pr, prCommits, testedSha) {
	let named = null;
	try {
		git('fetch', '-q', 'origin', testedSha, pr.head.sha, pr.base.sha);
		const messages = prCommits.map(c => `${c.sha.slice(0, 10)} ${(c.commit?.message ?? '').trim()}`).join('\n\n');
		const own = (sha, p, max) => capDiff(git('diff', '--no-color', `${git('merge-base', sha, pr.base.sha).trim()}..${sha}`, '--', ...p), max);
		const versions = (p, max) => ({ before: own(testedSha, p, max), text: own(pr.head.sha, p, max) });
		if (paths.length) {
			const v = versions(paths, MAX_DIFF_CHARS / 2);
			named = v.before !== v.text ? await check(finding, { kind: 'diff', messages, ...v }, 'pr (rebased)') : null;
			if (named?.answer === 'yes') {
				return named;
			}
		}
		const v = versions(WHOLE, MAX_DIFF_CHARS / 2);
		return pickPrCheck(named, v.before !== v.text ? await check(finding, { kind: 'diff', messages, whole: true, ...v }, 'pr (rebased, whole)') : null);
	} catch (err) {
		return named ?? { answer: 'unclear', reason: `tested commit is not among the PR's commits and could not be compared: ${String(err).slice(0, 200)}`, source: 'pr' };
	}
}

/** Whether the PR fixed the finding: its own changes to the finding's files, then, unless that said yes, its whole change. */
async function prCheck(finding, paths, pr, prCommits, testedSha) {
	const own = prOwnChanges(prCommits, testedSha);
	if (!own) {
		return rebasedCheck(finding, paths, pr, prCommits, testedSha);
	}
	const messages = prOwnMessages(prCommits, testedSha);
	let named = null;
	try {
		const { diff, commits } = paths.length ? ownDiff(own, paths) : { diff: '' };
		named = diff ? await check(finding, { ...diffEvidence(diff, paths, MAX_DIFF_CHARS), messages }, `pr ${commits.join(',')}`) : null;
		if (named?.answer === 'yes') {
			return named;
		}
		const whole = ownDiff(own, WHOLE);
		return pickPrCheck(named, whole.diff ? await check(finding, { kind: 'diff', text: capDiff(whole.diff, MAX_DIFF_CHARS), messages, whole: true }, `pr (whole) ${whole.commits.join(',')}`) : null);
	} catch (err) {
		return named ?? { answer: 'unclear', reason: `pr diff failed: ${String(err).slice(0, 200)}`, source: 'pr' };
	}
}

/** The files the tested commit's own change touched, from where it left main; none when that can't be read. */
function testedFiles(testedSha, pr) {
	try {
		git('fetch', '-q', 'origin', testedSha, pr.base.sha);
		const base = git('merge-base', testedSha, pr.base.sha).trim();
		return git('diff', '--name-only', `${base}..${testedSha}`).split('\n').filter(Boolean);
	} catch (err) {
		console.error(`[outcomes] #${pr.number} tested change ${testedSha.slice(0, 10)} not read, so a dropped change is not detected: ${err}`);
		return [];
	}
}

async function laterChecks(finding, paths, pr, postedAt, timeline) {
	const main = paths.length && (pr.merged_at || pr.closed_at) ? await guarded('main diff', async () => {
		// A closed PR never reached main, so look from where main stood when it closed.
		const base = pr.merged_at ? pr.merge_commit_sha : git('rev-list', '-1', '--first-parent', `--before=${pr.closed_at}`, 'origin/main').trim();
		const diff = base ? pathDiff(base, 'origin/main', paths) : '';
		if (!diff) {
			return [];
		}
		const commits = git('log', '--format=%h', `${base}..origin/main`, '--', ...paths).split('\n').filter(Boolean);
		if (diff.length <= MAX_DIFF_CHARS) {
			return [await check(finding, diffEvidence(diff, paths, MAX_DIFF_CHARS), `main ${commits.join(',')}`)];
		}
		// Too long to read whole without cutting, which hides a fix past the cut: read it a few commits at a time instead.
		// A group leaves out the other commits, so it doesn't say which named files did not change.
		const parts = commits.reverse().map(sha => ({ sha, diff: git('show', '--no-color', '--format=', sha, '--', ...paths) })).filter(p => p.diff);
		const checks = [];
		for (const group of packDiffs(parts, MAX_DIFF_CHARS)) {
			const c = await check(finding, diffEvidence(group.diff, [], MAX_DIFF_CHARS), `main ${group.shas.join(',')}`);
			checks.push(c);
			if (c.answer === 'yes') {
				break;
			}
		}
		return checks;
	}) : [];
	const issues = await guarded('issue search', async () => {
		const terms = searchTerms(finding.title);
		const found = terms ? await searchIssues(terms, REPO) : [];
		const checks = [];
		for (const issue of candidateIssues({ found, timeline, postedAt, repo: REPO })) {
			const c = await check(finding, { kind: 'issue', text: `#${issue.number}: ${issue.title}\n\n${String(issue.body ?? '').slice(0, 4000)}` }, `issue #${issue.number}`);
			checks.push({ ...c, issue: { ...issueOf(issue), mentionsPr: issue.mentionsPr } });
		}
		return checks;
	});
	return [...main, ...issues];
}

/** The issues the run matched that are closed as not planned now: a known one closed since, or a not-planned one not reopened. */
async function notPlanned(numbers) {
	const issues = [];
	for (const n of numbers) {
		const issue = await gh(`/repos/${REPO}/issues/${n}`).catch(err => {
			console.error(`[outcomes] issue #${n} not read, so not counted as won't fix: ${err}`);
			return null;
		});
		if (issue?.state === 'closed' && issue.state_reason === 'not_planned') {
			issues.push(issueOf(issue));
		}
	}
	return issues;
}

/** The issues the PR says it closes, from its description or its linked issues; none when they can't be read. */
async function closingIssues(number) {
	const [owner, name] = REPO.split('/');
	const query = 'query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $n) { closingIssuesReferences(first: 50) { nodes { number } } } } }';
	try {
		const res = await fetch(`${API}/graphql`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query, variables: { owner, name, n: number } }) });
		const data = await res.json();
		if (!res.ok || data.errors) {
			throw new Error(`${res.status} ${JSON.stringify(data.errors ?? data).slice(0, 200)}`);
		}
		return data.data.repository.pullRequest.closingIssuesReferences.nodes.map(i => i.number);
	} catch (err) {
		console.error(`[outcomes] #${number} closing issues not read, so a fix that didn't hold is not detected: ${err}`);
		return [];
	}
}

async function prRows(number, results) {
	const viaNumber = SHIPPED_VIA.get(number);
	const pr = shippedVia(await gh(`/repos/${REPO}/pulls/${number}`), viaNumber && await gh(`/repos/${REPO}/pulls/${viaNumber}`));
	const prState = pr.merged_at ? 'merged' : pr.state === 'open' ? 'open' : 'closed';
	const preview = prPreview(pr);
	if (!FETCHED_ALL) {
		git('fetch', '-q', 'origin', `refs/pull/${number}/head`, 'main');
	}
	const prCommits = await gh(`/repos/${REPO}/pulls/${number}/commits?per_page=100`);
	// A failed timeline leaves the title search, rather than skipping the PR.
	const timeline = await gh(`/repos/${REPO}/issues/${number}/timeline?per_page=100`).catch(err => {
		console.error(`[outcomes] #${number} timeline failed, issues that mention the PR not checked: ${err}`);
		return [];
	});
	// For a change dropped before the merge.
	const mergedFiles = prState === 'merged' ? (await gh(`/repos/${REPO}/pulls/${viaNumber ?? number}/files?per_page=100`)).map(f => f.filename) : [];
	const closes = await closingIssues(number);
	const rows = [];
	for (const parsed of results) {
		let report = await fetchReport(parsed.reportBase).catch(err => {
			console.error(`[outcomes] #${number} run ${parsed.run}: report fetch failed: ${err}`);
			return null;
		});
		if (!report) {
			// Reports on the retired CDN are gone for good. Their rows keep their outcome but show the PR as it is now,
			// and are decided again from what they saved once the PR has merged or closed since.
			const prior = priorRows(PRIOR, number, parsed.run);
			report = reportFromRows(prior, prState);
			if (!report) {
				rows.push(...prior.map(r => ({ ...withHand(r, OVERRIDES), prPreview: preview })));
				console.error(`[outcomes] #${number} run ${parsed.run}: no report, kept ${prior.length} previous rows`);
				continue;
			}
			console.error(`[outcomes] #${number} run ${parsed.run}: no report, deciding ${prior.length} saved rows again now the PR is ${prState}`);
		}
		const stats = report.fromRows ? report.stats : await fetchJson(`${parsed.reportBase}/stats.json`);
		const tested = await resolveTestedSha({ headSha: report.header?.headSha, shortSha: parsed.shortSha, lookup: async s => (await gh(`/repos/${REPO}/commits/${s}`)).sha });
		// A report from before the Origin column lists only the findings whose fix was in the change.
		const origin = new Map([...(report.verification?.related ?? []).map(n => [n, 'introduced']), ...Object.entries(report.verification?.origin ?? {}).map(([n, o]) => [Number(n), o])]);
		for (const finding of outcomeFindings(report, stats)) {
			// A fix in a PR that later closed never shipped, so it's decided again.
			const kept = SETTLED.get(`${parsed.run}#${finding.n}`);
			// A page-only or rebuilt report has no Origin column, so a row keeps the origin it was saved with.
			const override = OVERRIDES[`${parsed.run}#${finding.n}`];
			const forced = override?.origin;
			const hand = handOutcome(override);
			const findingOrig = report.fromPage || report.fromRows ? (forced ?? kept?.origin ?? finding.origin ?? null) : findingOrigin(forced ?? origin.get(finding.n) ?? null, finding, closes);
			if (kept && !hand && !viaNumber && !(prState === 'closed' && kept.outcome === 'fixed-in-pr')) {
				rows.push({ ...kept, origin: findingOrig, prPreview: preview });
				console.error(`[outcomes] #${number} ${parsed.run}#${finding.n}: ${kept.outcome} (kept from --previous)`);
				continue;
			}
			const paths = finding.paths ?? extractPaths(finding, FILES, mergedFiles);
			// Only the PR's own answer is reused; the checks for a later fix on main or an issue run every time, reusing a saved reply when the prompt is unchanged.
			const saved = prState === 'merged' ? SAVED_PR_CHECKS.get(`${parsed.run}#${finding.n}`) : undefined;
			const replies = {};
			const { inPr, later } = hand ? { inPr: null, later: [] } : await usedReplies.run(replies, async () => ({
				inPr: saved ?? (tested.sha && prState !== 'open' ? await prCheck(finding, paths, pr, prCommits, tested.sha) : null),
				later: prState === 'open' && findingOrig !== 'inherited' ? [] : await laterChecks(finding, paths, pr, parsed.postedAt, timeline),
			}));
			// A shared name taken because the merged PR changes it would always hide a drop, so only the names that are unique count here.
			const dropped = !hand && prState === 'merged' && tested.sha ? droppedPaths({ paths: finding.paths ?? extractPaths(finding, FILES), tested: testedFiles(tested.sha, pr), merged: mergedFiles }) : [];
			const intended = hand ? [] : await notPlanned([...(finding.intended ?? []), ...(finding.known ?? [])]);
			// A closed PR didn't ship whatever was tested, so it needs no tested commit.
			const decided = hand ?? (tested.sha || prState === 'closed'
				? decideOutcome({ prState, hasPaths: paths.length > 0, prCheck: inPr, laterChecks: later, dropped, intended, inherited: findingOrig === 'inherited' })
				: { outcome: 'pending', decidedBy: 'sha', evidence: tested.reason });
			rows.push({
				pr: number, run: parsed.run, trigger: parsed.trigger, postedAt: parsed.postedAt, testedSha: tested.sha, reportUrl: `${parsed.reportBase}/index.html`,
				skillVersion: stats?.version ?? null, model: stats?.model ?? null,
				finding: finding.n, title: finding.title, severity: finding.severity, feature: finding.feature, verified: finding.verified,
				// Saved so the row can be decided again if its report is ever gone.
				observed: finding.observed, expected: finding.expected, cause: finding.cause,
				origin: findingOrig, paths, ...decided, prCheck: prState === 'merged' ? inPr : null, decidedAt: new Date().toISOString().slice(0, 10), prPreview: preview,
				...(Object.keys(replies).length ? { replies } : {}),
			});
			console.error(`[outcomes] #${number} ${parsed.run}#${finding.n}: ${decided.outcome}${saved ? ' (PR check kept from --previous)' : ''}`);
		}
	}
	return rows;
}

const results = await prResults();
const numbers = [...results.keys()];
// A merged PR whose rows can't change isn't read again, which saves several GitHub calls each. A PR shipped through
// another is decided again every time, and one asked for with --pr is always read.
const settledPrs = new Set(args.pr ? [] : numbers.filter(n => !SHIPPED_VIA.has(n) && prSettled(PREVIOUS, SETTLED, OVERRIDES, n, results.get(n).map(r => r.run))));
console.error(`[outcomes] ${settledPrs.size} settled PRs kept without reading, ${numbers.length - settledPrs.size} to read`);
// One fetch for every PR rather than one each; if it fails, each PR fetches its own.
let FETCHED_ALL = false;
try {
	git('fetch', '-q', 'origin', 'main', ...numbers.filter(n => !settledPrs.has(n)).map(n => `refs/pull/${n}/head`));
	FETCHED_ALL = true;
} catch (err) {
	console.error(`[outcomes] fetching every PR at once failed, fetching each instead: ${err}`);
}
const rows = (await mapLimit(numbers, PR_CONCURRENCY, async number => {
	if (settledPrs.has(number)) {
		return priorRows(PREVIOUS, number);
	}
	try {
		return await prRows(number, results.get(number));
	} catch (err) {
		const prior = priorRows(PRIOR, number);
		console.error(`[outcomes] #${number} failed, kept ${prior.length} previous rows: ${err}`);
		return prior;
	}
})).flat();
// Windows runs before the CRLF fix saved no skill version: use the one on main when the run posted.
const SKILL_MD = '.claude/skills/exploratory-test/SKILL.md';
const versions = new Map();
const byTime = new Map();
const versionOnMain = at => byTime.has(at) ? byTime.get(at) : byTime.set(at, lookUpVersion(at)).get(at);
const lookUpVersion = at => {
	try {
		const sha = git('rev-list', '-1', '--first-parent', `--before=${at}`, 'origin/main', '--', SKILL_MD).trim();
		if (sha && !versions.has(sha)) {
			versions.set(sha, skillVersion(git('show', `${sha}:${SKILL_MD}`)));
		}
		return sha ? versions.get(sha) : null;
	} catch (err) {
		console.error(`[outcomes] skill version on main at ${at} not found: ${err}`);
		return null;
	}
};
const marked = markDuplicates(fillSkillVersions(rows, versionOnMain));
if (args.out) {
	writeFileSync(args.out, marked.map(r => JSON.stringify(r)).join('\n') + '\n');
}
console.log(renderTable(marked));
