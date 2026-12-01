/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// What a night produced, as the step summary, the PR title and body, and the Slack message.
//
//   node .claude/skills/drive-positron/heal/report.ts --dir D --run-url U [--job-failed STEP] [--smoke-red] summary|title|body|slack|notify? [--link-kind compare|pr|patch --link URL]
//
// Exit 2 on a usage error, 1 on anything else. An unreadable input file never
// crashes the report; it is listed under "Report problems".

import { existsSync, readdirSync, readFileSync, realpathSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { flagValue, unknownArg } from '../test/smoke-lib.ts';
import type { Finding, State } from './finding.ts';
import { HOT_SPOT_DAYS } from './fix-lib.ts';
import { SKILL_PREFIX } from './scope.ts';

export interface Night {
	findings: Finding[]; flakes: { name: string }[]; unconfirmed: { name: string }[]; state: State; smokeRed: boolean; jobFailed: string | null;
	costs: { label: string; usd: number | null }[]; checksDiff: string;
	/** Input files that could not be read; the report says so rather than guessing. */
	problems?: string[];
}

export function counts(n: Night) {
	const fs = n.findings;
	return {
		fixed: fs.filter(f => f.outcome === 'fixed' && !f.rejected).length,
		product: fs.filter(f => f.outcome === 'product').length,
		flake: n.flakes.length + fs.filter(f => f.outcome === 'flake').length,
		resolved: fs.filter(f => f.outcome === 'resolved').length,
		rejected: fs.filter(f => f.rejected).length,
		notAttempted: fs.filter(waiting).length,
	};
}

export function totalCost(costs: Night['costs']) {
	const sum = (p: string) => costs.filter(c => c.label.startsWith(p)).reduce((s, c) => s + (c.usd ?? 0), 0);
	const finder = sum('finder'), fixer = sum('fixer'), reviewer = sum('reviewer');
	return { finder, fixer, reviewer, total: finder + fixer + reviewer };
}

export function shouldNotify(n: Night): boolean {
	return n.smokeRed || n.jobFailed !== null || n.findings.length > 0 || Boolean(n.state.scopeViolation) || Boolean(n.problems?.length);
}

/** Why the fixes are not verified, or null when they are: check.ts and a smoke run passed over each kept fix. */
function unverified(n: Night): string | null {
	if (n.jobFailed) { return `the job broke at "${n.jobFailed}" before the checks finished`; }
	switch (n.state.gate) {
		case 'pass': return null;
		case 'fail': return 'a fix failed its checks';
		case 'none': return 'no fix was accepted';
		default: return 'the fix loop did not finish';
	}
}

const s = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const kept = (f: Finding) => f.outcome === 'fixed' && !f.rejected;
const title = (f: Finding) => f.case ?? f.id;
// A capped finding that another fix then resolved is resolved, not waiting.
const waiting = (f: Finding) => Boolean(f.notAttempted) && f.outcome !== 'resolved';
const RANK = (f: Finding) => kept(f) ? 0 : f.rejected ? 1 : f.outcome === 'product' ? 2 : waiting(f) ? 3 : f.outcome === 'resolved' ? 5 : 4;
/** The fixes first, what they resolved last. */
const ordered = (fs: Finding[]) => [...fs].sort((a, b) => RANK(a) - RANK(b));

/** One line on the night: what it found and whether anything is ready. */
function headline(n: Night, short = false): string {
	const c = counts(n);
	const found = [
		c.fixed ? (short ? s(c.fixed, 'fix', 'fixes') : `${s(c.fixed, 'helper')} fixed`) : '', c.product ? s(c.product, 'product bug') : '',
		c.rejected ? s(c.rejected, 'fix rejected', 'fixes rejected') : '', c.notAttempted ? `${c.notAttempted} not attempted` : '',
		c.resolved ? `${c.resolved} fixed by another fix` : '', c.flake ? s(c.flake, 'flake') : '',
	].filter(Boolean);
	const status = n.jobFailed ? 'the job broke' : n.state.wholesale ? 'smoke broke wholesale'
		: !c.fixed ? '' : unverified(n) === null ? (short ? '' : 'ready to review') : 'not verified';
	return [...found, status].filter(Boolean).join(', ') || 'all green';
}

/** What the reader is asked to do, most urgent first. */
function toDo(n: Night, where: 'summary' | 'pr' | 'slack'): string {
	const out: string[] = [];
	if (n.jobFailed) { out.push(`Find out why the job broke at "${n.jobFailed}"; nothing below is checked.`); }
	if (n.state.wholesale) { out.push('Check the app and the runner: more than a quarter of the smoke cases failed twice, which is the environment, not the helpers. No fixer ran.'); }
	if (n.state.scopeViolation) { out.push(`A fixer edited outside .claude/skills/drive-positron/ (${n.state.scopeViolation}); its change was thrown away and fixing stopped.`); }
	if (n.problems?.length) { out.push('Some report inputs could not be read; see Report problems.'); }
	if (n.state.checksRedOnMain?.length) { out.push(`check.ts was already failing on main: ${n.state.checksRedOnMain.join(', ')}.`); }
	if (n.state.outOfTime) { out.push(`The night's fixer time ran out; ${s(n.state.outOfTime, 'finding was', 'findings were')} left for the next night.`); }
	const fixes = n.findings.filter(kept);
	if (fixes.length) {
		const why = unverified(n);
		// Slack shows the review link and each finding's history on their own lines.
		if (why !== null) { out.push(`Do not merge the fixes yet: ${why}, so they are unchecked.`); }
		else if (where !== 'slack') { out.push(where === 'pr' ? 'Review and merge this PR.' : 'Review the fix: the Slack DM links the branch, and the patch is in the run artifacts.'); }
		// The PR body and summary open with the Checks changed section; Slack has only this line.
		if (where === 'slack' && fixes.some(f => f.checksChanged)) { out.push('A fix changes test/ or heal/, which judge the fixes; review that diff first.'); }
		const unsettled = fixes.filter(f => f.reviewVerdict === 'revise');
		if (unsettled.length) { out.push(`Before merging, read the review notes on ${unsettled.map(f => `"${title(f)}"`).join(', ')}: the reviewer still asks for changes.`); }
		const back = fixes.filter(f => f.fixedBefore?.length);
		if (back.length && where !== 'slack') { out.push(`${back.map(f => `"${title(f)}"`).join(', ')} came back after being fixed on earlier nights; those fixes were never merged.`); }
	}
	const product = n.findings.filter(f => f.outcome === 'product' && !f.issue).length;
	if (product) { out.push(`Look at the ${s(product, 'product bug')} below and file an issue if there is none.`); }
	if (n.smokeRed && !n.findings.length && n.unconfirmed.length) { out.push('Smoke failed, but the rerun never reached those cases; see Unconfirmed.'); }
	return where === 'slack' ? out.join(' ') : `**To do:** ${out.join(' ') || 'nothing.'}`;
}

function status(f: Finding): string {
	if (f.rejected) { return 'fix rejected'; }
	if (waiting(f)) { return 'not attempted'; }
	if (f.outcome === 'resolved') { return `fixed by ${f.resolvedBy}`; }
	return f.outcome === 'product' ? 'product bug' : f.outcome ?? 'no outcome';
}

/** What was seen, with a helper's JSON reply cut down to its error. */
const seen = (f: Finding) => { const m = String(f.observed).match(/"error":"((?:[^"\\]|\\.)*)"\s*[,}]/); return m ? m[1].replace(/\\"/g, '"') : cut(f.observed, 200); };
/** Cut at the last whole word within `max`. */
const cut = (t: unknown, max: number) => { const x = String(t ?? ''); return x.length > max ? `${x.slice(0, max)}...` : x; };

/** Model text with each @mention and issue reference in a code span, so the PR body pings and links nothing. Existing code spans are left alone. */
export function inert(t: string): string {
	// Backticks pair left to right, so an odd one out is the last; left in, it would shift every span after it.
	if ((t.match(/`/g)?.length ?? 0) % 2) { t = t.replace(/`([^`]*)$/, "'$1"); }
	return t.split(/(`[^`]*`)/).map((part, i) => i % 2 ? part : part.replace(/(?<![\w`])(@[A-Za-z0-9][\w-]*(?:\/[\w.-]+)?|(?:[\w.-]+\/[\w.-]+)?#\d+|GH-\d+)/g, '`$1`')).join('');
}

function checked(f: Finding, n: Night): string {
	const fails = f.reproductions.filter(r => r.result === 'fail').length;
	const tries = `failed ${fails} of ${s(f.reproductions.length, 'try', 'tries')}`;
	if (f.rejected) { return `${tries}; the fix was rejected: ${cut(f.rejected, 300)}`; }
	if (waiting(f)) { return `${tries}; not attempted: ${f.notAttempted}`; }
	if (f.outcome === 'resolved') { return `${tries}; passes after the ${f.resolvedBy} fix`; }
	if (!kept(f)) { return tries; }
	const why = unverified(n);
	if (why !== null) { return `${tries} before the fix; not verified: ${why}`; }
	const ss = f.smokeSections;
	const red = n.state.checksRedOnMain?.length ? ` (apart from ${n.state.checksRedOnMain.join(', ')}, already failing on main)` : '';
	return `${tries} before the fix; check.ts${red} and ${ss ? `the smoke ${ss.join(', ')} ${ss.length === 1 ? 'section' : 'sections'}` : 'all of smoke'} pass with it${ss ? ' (the next nightly runs all of smoke)' : ''}`;
}

/** The last review's verdict and its notes; a revise on a kept fix was recorded, not obeyed. */
function reviewLine(f: Finding): string {
	const notes = f.review?.length ? inert(f.review.join('; ')) : '';
	if (f.reviewVerdict === 'revise') { return `${f.revised ? 'sent back once and still asks for changes' : 'asks for changes; no time was left to send it back'}: ${notes}`; }
	if (f.reviewVerdict === 'approve') { return `${f.revised ? 'sent back once, then approved' : 'approved'}${notes ? ` with notes: ${notes}` : ''}`; }
	return `${f.revised ? 'sent back once; after the revision: ' : ''}${notes || 'no notes'}`;
}

const COST = { 'gave up': 'the agent gave up', 'by hand': 'the agent did it by hand', 'repeated': 'the agent hit it again' };

/** A finding as a heading, the plain account, and the evidence folded away. */
function block(f: Finding, n: Night, h: string): string {
	const runs = f.fixedBefore ?? [];
	return [
		`${h} ${title(f)}: ${status(f)}`, '',
		`- **What broke:** ${inert(f.broke ?? `${f.helper}: ${seen(f)}`)}`,
		...(f.cause ? [`- **Why:** ${inert(f.cause)}`] : []),
		...(f.cost ? [`- **In a real run:** ${COST[f.cost.kind] ?? f.cost.kind}: ${inert(cut(f.cost.evidence, 300).replace(/\s+/g, ' '))}`] : []),
		...(f.issue ? [`- **Known issue:** \`#${f.issue}\`, hit again tonight.`] : []),
		...(f.change && f.outcome === 'fixed' ? [`- **Fix:** ${inert(f.change)}`] : []),
		...(f.untestable && kept(f) ? [`- **No smoke case:** ${inert(f.untestable)}`] : []),
		...(f.review?.length || f.revised ? [`- **Review:** ${reviewLine(f)}`] : []),
		...(f.flakyAfterFix?.length && kept(f) ? [`- **Failed after the fix too:** ${f.flakyAfterFix.map(x => inert(x)).join(', ')}, the same way a rerun without the fix did, so not counted against it; worth a look.`] : []),
		...(f.hotSpots?.length && kept(f) ? [`- **Hot spot:** ${f.hotSpots.map(h => `\`${h.file}\` lines ${h.lines} (${h.commits} earlier commits in ${HOT_SPOT_DAYS} days)`).join(', ')}; worth a refactor by a person.`] : []),
		`- **Checked:** ${inert(checked(f, n))}.`,
		...(runs.length ? [`- **Seen before:** fixed on ${s(runs.length, 'earlier night')} too (${runs.map(r => `run ${r}`).join(', ')}) and came back, so those fixes never landed.`] : []),
		'', '<details><summary>Evidence</summary>', '',
		...(f.reason ? [`**Reason:** ${inert(cut(f.reason, 1500))}`, ''] : []),
		'**Tries:**', ...f.reproductions.map(r => `- ${r.by}, ${r.result}: ${inert(cut(r.observed, 300).replace(/\s+/g, ' '))}`), '',
		'**To reproduce:**', '', fenced(cut(f.steps.join('\n'), 500), 'sh'), '',
		...(f.commit ? [`**Commit:** ${f.commit}`, ''] : []),
		'</details>', '',
	].join('\n');
}

/** The findings' blocks, as many as fit in `budget` characters. */
function blocks(n: Night, h: string, budget: number): string[] {
	const out: string[] = [];
	let used = 0;
	for (const [i, f] of ordered(n.findings).entries()) {
		const b = block(f, n, h);
		if (used + b.length > budget) { out.push(`And ${n.findings.length - i} more, see the run summary.`, ''); break; }
		out.push(b);
		used += b.length;
	}
	return out;
}
const problemLines = (n: Night) => n.problems?.length ? ['**Report problems** (these inputs were skipped):', ...n.problems.map(p => `- ${p}`), ''] : [];

const MAX_LISTED = 40;

/** A code fence longer than any backtick run in the text, so the text cannot close it. */
function fenced(text: string, info: string): string {
	const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map(r => r.length + 1)));
	return `${fence}${info}\n${text}\n${fence}`;
}

function checksSection(n: Night): string {
	const changed = n.findings.filter(f => f.checksChanged && !f.rejected);
	if (!changed.length) { return ''; }
	// The diff itself is in the PR's files; the body names them.
	const files = [...n.checksDiff.matchAll(/^diff --git a\/(\S+)/gm)].map(m => `\`${m[1].replace(SKILL_PREFIX, '')}\``);
	return ['### Checks changed', '', ...changed.slice(0, MAX_LISTED).map(f => `- ${f.id}: ${inert(f.checks ?? 'the fixer did not say which check it changed; read the diff')}`), ...(changed.length > MAX_LISTED ? [`- and ${changed.length - MAX_LISTED} more, see the run summary`] : []), '', ...(files.length ? [`Changed: ${files.join(', ')}`, ''] : []), ''].join('\n');
}

export function prTitle(n: Night): string {
	const fixes = n.findings.filter(kept);
	const helpers = [...new Set(fixes.map(f => f.helper))];
	const shown = helpers.slice(0, 3);
	const all = fixes.some(f => f.reaches === 'all');
	// Only the helpers a finding showed broken; the others a change can reach are in the body.
	const more = helpers.length - shown.length;
	const named = all ? `${shown.join(', ')} and code every helper shares` : more ? `${shown.join(', ')} and ${s(more, 'more helper')}` : shown.join(', ');
	return named ? `drive-positron: fix ${named} from the nightly run` : 'drive-positron: helper fixes from the nightly run';
}

/** GitHub caps a PR body at 65536 characters; the findings get what the rest leaves, with room to spare. */
const PR_MAX = 60000;

export function prBody(n: Night, runUrl: string): string {
	const head = [checksSection(n) + '### Summary', '', `Nightly self-heal: ${headline(n)}.`, '', toDo(n, 'pr'), '', ...problemLines(n)];
	const tail = `Run: ${runUrl}`;
	return [...head, ...blocks(n, '####', PR_MAX - head.join('\n').length - tail.length), tail].join('\n');
}

const others = (n: Night) => [
	...(n.flakes.length ? [`Flakes (failed, then passed on the rerun): ${n.flakes.map(f => f.name).join(', ')}`, ''] : []),
	...(n.unconfirmed.length ? [`Unconfirmed (the rerun never reached them): ${n.unconfirmed.map(f => f.name).join(', ')}`, ''] : []),
];

export function summaryMarkdown(n: Night, runUrl: string): string {
	const cost = totalCost(n.costs);
	const unpriced = n.costs.filter(c => c.usd === null).length;
	return [
		`## drive-positron nightly: ${headline(n)}`, '', toDo(n, 'summary'), '', ...problemLines(n), checksSection(n), ...blocks(n, '###', 500000), ...others(n),
		`Cost: $${cost.total.toFixed(2)} (finder $${cost.finder.toFixed(2)}, fixer $${cost.fixer.toFixed(2)}, reviewer $${cost.reviewer.toFixed(2)})${unpriced ? `; ${s(unpriced, 'session')} had no cost, counted as $0` : ''}. Run: ${runUrl}`,
	].join('\n');
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const MAX_SLACK_FINDINGS = 5;

const DOT = ' \u00b7 ';

export function slackText(n: Night, runUrl: string, link: { kind: 'compare' | 'pr' | 'patch'; url: string } | null): string {
	const pr = link?.url.match(/\/pull\/(\d+)/)?.[1];
	const go = link?.url ? `<${link.url}|${link.kind === 'pr' ? `review PR${pr ? ` #${pr}` : ''}` : link.kind === 'compare' ? 'open the PR' : 'get the patch'}>`
		: runUrl ? `<${runUrl}|see the run>` : '';
	const todo = toDo(n, 'slack');
	// A fix's block names what it resolved, so those findings get no block of their own.
	const fs = ordered(n.findings.filter(f => f.outcome !== 'resolved'));
	const resolved = (f: Finding) => n.findings.filter(r => r.outcome === 'resolved' && r.resolvedBy === f.id).map(title);
	const also = (rs: string[]) => `_It also fixes ${rs.length} more: ${rs.length > 6 ? `${rs.slice(0, 5).join(', ')} and ${rs.length - 5} others` : rs.length > 1 ? `${rs.slice(0, -1).join(', ')} and ${rs.at(-1)}` : rs[0]}._`;
	const block = (f: Finding) => [
		`\`${esc(title(f))}\``,
		`*Broke*${DOT}${esc(f.broke ?? seen(f))}`,
		kept(f) && f.change ? `*Fix*${DOT}${esc(f.change)}` : kept(f) ? '' : `*Status*${DOT}${esc(status(f))}`,
		!kept(f) && f.cause ? `*Why*${DOT}${esc(f.cause)}` : '',
		f.issue ? `_Known issue #${f.issue}, hit again tonight._` : '',
		kept(f) && resolved(f).length ? esc(also(resolved(f))) : '',
		kept(f) && f.fixedBefore?.length ? `_Fixed on ${s(f.fixedBefore.length, 'earlier nightly', 'earlier nightlies')} too, but those fixes never merged._` : '',
	].filter(Boolean).join('\n');
	return [
		`*/drive-positron locator repairs${DOT}${esc(headline(n, true))}*`,
		...(todo ? [`*To do*${DOT}${esc(todo)}`] : []),
		...fs.slice(0, MAX_SLACK_FINDINGS).map(block),
		...(fs.length > MAX_SLACK_FINDINGS ? [`And ${fs.length - MAX_SLACK_FINDINGS} more.`] : []),
		...(go ? [`\u2192 ${go}`] : []),
	].join('\n\n');
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Reads one JSON file; returns undefined and records a problem when it cannot be read or parsed (JSON null is a value). */
function readJson(file: string, problems: string[], name: string): unknown {
	try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { problems.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); return undefined; }
}

const named = (x: unknown): { name: string }[] => Array.isArray(x) ? x.filter(isObject).filter(e => typeof e.name === 'string') as { name: string }[] : [];

/** Loads the night from a heal dir; every read is guarded so a bad file is skipped and named. */
export function loadNight(dir: string, smokeRed: boolean, jobFailed: string | null): Night {
	const problems: string[] = [];
	const list = (file: string): { name: string }[] => {
		if (!existsSync(join(dir, file))) { return []; }
		const v = readJson(join(dir, file), problems, file);
		if (v === undefined) { return []; }
		if (!Array.isArray(v)) { problems.push(`${file}: not a list`); return []; }
		return named(v);
	};
	const findings: Finding[] = [];
	const fdir = join(dir, 'findings');
	for (const f of existsSync(fdir) ? readdirSync(fdir).filter(x => x.endsWith('.json')).sort() : []) {
		const v = readJson(join(fdir, f), problems, `findings/${f}`);
		if (v === undefined) { continue; }
		if (!isObject(v) || typeof v.id !== 'string' || !Array.isArray(v.reproductions) || !v.reproductions.every(isObject)) { problems.push(`findings/${f}: not a finding`); continue; }
		findings.push(v as unknown as Finding);
	}
	let state: State = {};
	if (existsSync(join(dir, 'state.json'))) {
		const v = readJson(join(dir, 'state.json'), problems, 'state.json');
		if (isObject(v)) { state = v as State; } else if (v !== undefined) { problems.push('state.json: not an object'); }
	}
	const costs: Night['costs'] = [];
	const cdir = join(dir, 'cost');
	for (const f of existsSync(cdir) ? readdirSync(cdir).filter(x => x.endsWith('.json')).sort() : []) {
		const v = readJson(join(cdir, f), problems, `cost/${f}`);
		const total = isObject(v) && isObject(v.cost) ? v.cost.total_cost_usd : null;
		if (v !== undefined && !isObject(v)) { problems.push(`cost/${f}: not an object`); }
		costs.push({ label: f.replace(/\.json$/, ''), usd: typeof total === 'number' && Number.isFinite(total) ? total : null });
	}
	const diff = join(dir, 'checks.diff');
	return { findings, flakes: list('flakes.json'), unconfirmed: list('unconfirmed.json'), state, smokeRed, jobFailed, costs, checksDiff: existsSync(diff) ? readFileSync(diff, 'utf8') : '', problems };
}

const VERBS = ['summary', 'title', 'body', 'slack', 'notify?', 'notify'];
const KINDS = ['compare', 'pr', 'patch'];

function isMain(): boolean {
	try { return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]); } catch { return false; }
}

function main(): number {
	const all = process.argv.slice(2).filter(a => a !== '--smoke-red');
	const smokeRed = process.argv.slice(2).includes('--smoke-red');
	// The verb sits among the flags, so find the one that is not a flag's value.
	const FLAGS = ['--dir', '--run-url', '--job-failed', '--link-kind', '--link'];
	const at = all.findIndex((a, i) => VERBS.includes(a) && !FLAGS.includes(all[i - 1]));
	if (at < 0) { console.log(`report: name one of ${VERBS.join(', ')}`); return 2; }
	const verb = all[at];
	const own = [...all.slice(0, at), ...all.slice(at + 1)];
	const bad = unknownArg(own, FLAGS);
	if (bad !== null) { console.log(`report: unknown argument ${JSON.stringify(bad)}`); return 2; }
	const flag = (name: string): string | null => {
		const v = flagValue(own, name);
		if (v instanceof Error) { console.log(`report: ${v.message}`); process.exit(2); }
		return v;
	};
	const dir = flag('--dir') ?? '/tmp/heal';
	const runUrl = flag('--run-url') ?? '';
	const kind = flag('--link-kind');
	const url = flag('--link');
	if ((kind === null) !== (url === null)) { console.log('report: --link-kind and --link go together'); return 2; }
	if (kind !== null && !KINDS.includes(kind)) { console.log(`report: --link-kind must be one of ${KINDS.join(', ')}`); return 2; }
	const n = loadNight(dir, smokeRed, flag('--job-failed') || null);
	const link = kind !== null && url !== null ? { kind: kind as 'compare' | 'pr' | 'patch', url } : null;
	const out = verb === 'title' ? prTitle(n) : verb === 'body' ? prBody(n, runUrl) : verb === 'slack' ? slackText(n, runUrl, link)
		: verb === 'summary' ? summaryMarkdown(n, runUrl) : String(shouldNotify(n));
	process.stdout.write(`${out}\n`);
	return 0;
}

if (isMain()) {
	try { process.exit(main()); } catch (e) { console.log(`report: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); }
}
