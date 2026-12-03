/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CaseResult, SmokeResults } from '../test/smoke-lib.ts';
import { addFields, type Finding, type HotSpot, type Reproduction } from './finding.ts';
import { SKILL_PREFIX } from './scope.ts';

/** The report's plain-language account, one sentence each; a session may leave any of them out. */
export type Plain = { broke?: string; cause?: string; change?: string; checks?: string };
/** `plain` holds only the fields the session wrote; the outcome file has them at the top level. */
export type FixerOutcome = { outcome: 'fixed' | 'product' | 'flake'; reason: string; reproduction: Reproduction; plain: Plain; untestable?: string; covers?: string[]; issue?: number };

export function queue(findings: Finding[], smokeOrder: string[], cap = 5): { attempt: Finding[]; notAttempted: Finding[] } {
	const at = (f: Finding) => f.source === 'smoke' ? smokeOrder.indexOf(f.case ?? '') : smokeOrder.length;
	const open = findings.filter(f => f.outcome === undefined).sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id));
	return { attempt: open.slice(0, cap), notAttempted: open.slice(cap) };
}

/** Pre-fix failures of cases the nightly smoke passed: case name to the problems the reruns saw. */
export type Unsteady = ReadonlyMap<string, string[]>;

/** A problem with its numbers blanked, so the same failure with other timings or counts matches. */
const shape = (problem: string) => problem.replace(/\d+/g, '#').trim();

/** Whether `a`, a post-fix failure, is one a rerun of the unchanged tree already had. */
const seenBefore = (a: CaseResult, unsteady: Unsteady) => unsteady.get(a.name)?.some(p => shape(p) === shape(a.problem)) ?? false;

/** Cases that passed before a fix and do not pass after it. A failure a rerun of the unchanged tree already had (`unsteady`) does not count; a new problem does. */
export function regressions(before: SmokeResults, after: SmokeResults, unsteady: Unsteady = new Map()): CaseResult[] {
	const now = new Map(after.cases.map(c => [c.name, c]));
	return before.cases.filter(c => c.status === 'PASS').flatMap(c => {
		const a = now.get(c.name);
		if (!a) { return [{ ...c, status: 'FAIL' as const, problem: 'not reached' }]; }
		return a.status === 'PASS' || seenBefore(a, unsteady) ? [] : [a];
	});
}

/** The post-fix failures `regressions` let through because a rerun had the same one: recorded so the report shows them. */
export function flakyAfterFix(before: SmokeResults, after: SmokeResults, unsteady: Unsteady): string[] {
	const passed = new Set(before.cases.filter(c => c.status === 'PASS').map(c => c.name));
	return after.cases.filter(a => passed.has(a.name) && a.status !== 'PASS' && seenBefore(a, unsteady)).map(a => a.name);
}

/** The cases that passed in the nightly smoke but failed in a rerun of the unchanged tree, with each rerun's problem. */
export function flakedBefore(first: SmokeResults, reruns: SmokeResults[]): Map<string, string[]> {
	const passed = new Set(first.cases.filter(c => c.status === 'PASS').map(c => c.name));
	const out = new Map<string, string[]>();
	for (const c of reruns.flatMap(r => r.cases)) {
		if (c.status !== 'PASS' && passed.has(c.name)) { out.set(c.name, [...out.get(c.name) ?? [], c.problem]); }
	}
	return out;
}

/** Only the cases in these sections; a post-fix run of some sections is compared on those alone. */
export function inSections(r: SmokeResults, ids: string[]): SmokeResults {
	return { ...r, cases: r.cases.filter(c => c.group !== undefined && ids.includes(c.group)) };
}

/** The baseline with `after`'s results in place of its own, for a run that covered only some sections. */
export function replaceCases(baseline: SmokeResults, after: SmokeResults): SmokeResults {
	const now = new Map(after.cases.map(c => [c.name, c]));
	return { ...baseline, cases: baseline.cases.map(c => now.get(c.name) ?? c) };
}

export function readOutcome(text: string | null): FixerOutcome | string {
	if (text === null) { return 'the fixer wrote no outcome file'; }
	let o: (Partial<Omit<FixerOutcome, 'plain' | 'untestable' | 'covers' | 'issue'>> & Partial<Record<keyof Plain | 'untestable' | 'covers' | 'issue', unknown>>) | null;
	try { o = JSON.parse(text); } catch { return `the outcome file is not JSON: ${text.slice(0, 120)}`; }
	if (!o || typeof o !== 'object') { return `the outcome file is not a JSON object: ${text.slice(0, 120)}`; }
	if (!['fixed', 'product', 'flake'].includes(o.outcome as string)) { return `outcome "${o.outcome}" is not fixed, product or flake`; }
	if (typeof o.reason !== 'string' || !o.reason.trim()) { return 'the outcome has no reason'; }
	const r = o.reproduction;
	if (!r || typeof r.observed !== 'string' || (r.result !== 'fail' && r.result !== 'pass')) { return 'the outcome has no reproduction'; }
	const plain: Plain = {};
	for (const k of ['broke', 'cause', 'change', 'checks'] as const) {
		const v = o[k];
		if (typeof v === 'string' && v.trim()) { plain[k] = v.trim(); }
	}
	const untestable = typeof o.untestable === 'string' && o.untestable.trim() ? o.untestable.trim() : undefined;
	const covers = Array.isArray(o.covers) ? o.covers.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
	const issue = o.outcome === 'product' && Number.isInteger(o.issue) && (o.issue as number) > 0 ? o.issue as number : undefined;
	return {
		outcome: o.outcome as FixerOutcome['outcome'], reason: o.reason, reproduction: { ...r, by: 'fixer' } as Reproduction, plain,
		...(untestable ? { untestable } : {}), ...(covers.length ? { covers } : {}), ...(issue ? { issue } : {}),
	};
}

/** Tonight's other open findings, one line each, for the fixer to check its fix against. */
export function otherOpen(findings: Finding[], id: string): string[] {
	return findings.filter(x => x.id !== id && x.outcome === undefined)
		.map(x => `- ${x.id} (${x.helper}): ${String(x.observed).replace(/\s+/g, ' ').slice(0, 200)}`);
}

/** Marks the open finder findings a kept fix covers as resolved by it; smoke findings wait for the post-fix run. */
export function applyCovers(findings: Finding[], fixedId: string, covers: string[], at: string): Finding[] {
	return findings.map(x => covers.includes(x.id) && x.id !== fixedId && x.outcome === undefined && x.source === 'finder'
		? addFields(x, { outcome: 'resolved', resolvedBy: fixedId, reproductions: [{ at, by: 'fixer', result: 'pass', observed: `the ${fixedId} fixer re-ran its steps after the fix` }] })
		: x);
}

/** The same finding on another night: the same id, or the same smoke case under a new id. */
export function sameFinding(a: Finding, b: Finding): boolean {
	return a.id === b.id || (a.source === 'smoke' && b.source === 'smoke' && a.case !== undefined && a.case === b.case);
}

const verdict = (run: string, x: Finding, label = '') => `run ${run}${label}: ${x.outcome}${x.issue ? ` (issue #${x.issue})` : ''}${x.rejected ? ` (rejected: ${x.rejected})` : ''}: ${x.reason ?? ''}`;

/** The latest verdicts on finding `f` from earlier nights, newest first; a finder finding's ids drift, so same-helper ones follow, labeled. */
export function earlierVerdicts(runs: Map<string, Finding[]>, f: Finding, max = 3): string[] {
	const newest = [...runs].sort(([a], [b]) => Number(b) - Number(a));
	const decided = (x: Finding) => x.outcome !== undefined && x.outcome !== 'resolved';
	const exact = newest.flatMap(([run, fs]) => fs.filter(x => decided(x) && sameFinding(x, f)).map(x => verdict(run, x)));
	const related = f.source !== 'finder' ? [] : newest.flatMap(([run, fs]) => fs.filter(x => decided(x) && x.source === 'finder' && x.helper === f.helper && !sameFinding(x, f))
		.map(x => verdict(run, x, ` (related, same helper ${f.helper})`)));
	return [...exact, ...related].slice(0, max);
}

/** Issue number to state, as recent.ts fetched them; an issue missing here counts as not known open. */
export type IssueStates = Record<number, 'open' | 'closed'>;

/** The newest earlier verdict on `f` when it was a product bug filed as an issue still open; null otherwise. */
export function knownProduct(runs: Map<string, Finding[]>, f: Finding, states: IssueStates): { run: string; issue: number; finding: Finding } | null {
	const newest = [...runs].sort(([a], [b]) => Number(b) - Number(a))
		.flatMap(([run, fs]) => fs.filter(x => x.outcome !== undefined && x.outcome !== 'resolved' && sameFinding(x, f)).map(finding => ({ run, finding })))[0];
	const issue = newest?.finding.outcome === 'product' ? newest.finding.issue : undefined;
	return issue && states[issue] === 'open' ? { run: newest.run, issue, finding: newest.finding } : null;
}

/** The earlier runs, newest first, that fixed finding `f` and kept the fix. */
export function fixedBefore(runs: Map<string, Finding[]>, f: Finding): string[] {
	return [...runs].filter(([, fs]) => fs.some(x => sameFinding(x, f) && x.outcome === 'fixed' && x.commit && !x.rejected))
		.map(([run]) => run).sort((a, b) => Number(b) - Number(a));
}

/** check.ts's verdict per check, from the `PASS|FAIL <name>` line it prints for each. */
export function parseChecks(out: string): Map<string, 'PASS' | 'FAIL'> {
	return new Map([...out.matchAll(/^(PASS|FAIL) (\S+)/gm)].map(m => [m[2], m[1] as 'PASS' | 'FAIL']));
}

/** The checks a fix turned red: failing now but not before, or passing before and gone now. */
export function newCheckFailures(before: Map<string, 'PASS' | 'FAIL'>, after: Map<string, 'PASS' | 'FAIL'>): string[] {
	const failing = [...after].filter(([name, v]) => v === 'FAIL' && before.get(name) !== 'FAIL').map(([name]) => name);
	const gone = [...before].filter(([name, v]) => v === 'PASS' && !after.has(name)).map(([name]) => name);
	return [...failing, ...gone];
}

export type AddedCase = { name: string; helper: string };

/**
 * The cases a `-U0` smoke.ts diff adds and the helper each runs; null when the diff does anything
 * else. A comment or a new check helper (`const x = (o: Out) => ...`) is not a change to what
 * judges the fix.
 */
export function addedCases(diff: string): AddedCase[] | null {
	const out: AddedCase[] = [];
	for (const l of diff.split('\n')) {
		if (/^(diff |index |--- |\+\+\+ |@@|\\| )/.test(l) || l === '' || /^\+\s*(\/\/.*|\/\*\*.*\*\/)?$/.test(l) || /^\+const \w+ = \(o: Out\) => /.test(l)) { continue; }
		const m = l.match(/^\+\t+\{ name: '((?:[^'\\]|\\.)+)',.*\brun: (?:\(\) => )?\['([a-z-]+\.sh)'/);
		if (!m) { return null; }
		out.push({ name: m[1].replace(/\\(.)/g, '$1'), helper: m[2] });
	}
	return out;
}

/** Why a fix cannot be kept for want of a smoke case, or '' when it can. A smoke finding's own case already fails without the fix. */
export function caseGate(touched: string[], added: AddedCase[] | null, untestable: string | undefined, source: 'smoke' | 'finder'): string {
	const helperChanged = touched.some(p => p.startsWith(`${SKILL_PREFIX}scripts/`));
	return source === 'finder' && helperChanged && added !== null && !added.length && !untestable ? 'it changes a helper but adds no smoke case' : '';
}

/** The added cases that did not run, or ran and did not pass, after the fix. */
export function newCaseProblems(added: AddedCase[], after: SmokeResults): string[] {
	return added.flatMap(a => {
		const c = after.cases.find(x => x.name === a.name);
		return !c ? [`its new case "${a.name}" did not run`] : c.status !== 'PASS' ? [`its new case "${a.name}" fails: ${c.problem.slice(0, 160)}`] : [];
	});
}

export type Review = { verdict: 'approve' | 'revise'; notes: string[] };

/** The reviewer's verdict from its final message: the last `{"verdict"...}` in it. A revise with no notes has nothing to act on, so it approves. */
export function readReview(text: string | null): Review | string {
	if (text === null) { return 'the reviewer wrote no final text'; }
	const at = [...text.matchAll(/\{\s*"verdict"/g)].at(-1)?.index ?? -1;
	if (at < 0) { return `the review has no JSON: ${text.slice(0, 120)}`; }
	// The object ends at the first '}' that closes valid JSON; notes and prose may hold braces.
	let o: { verdict?: unknown; notes?: unknown } | undefined;
	for (let end = text.indexOf('}', at); end >= 0 && !o; end = text.indexOf('}', end + 1)) {
		try { o = JSON.parse(text.slice(at, end + 1)); } catch { /* not the end yet */ }
	}
	if (!o) { return `the review has no JSON: ${text.slice(at, at + 120)}`; }
	if (o.verdict !== 'approve' && o.verdict !== 'revise') { return `review verdict "${String(o.verdict)}" is not approve or revise`; }
	const notes = Array.isArray(o.notes) ? o.notes.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : [];
	return { verdict: o.verdict === 'revise' && notes.length ? 'revise' : 'approve', notes };
}

/**
 * The post-fix sections from the committed smoke.ts (`smoke.ts --list`): the baseline's last case
 * misses a case appended after it, and an added case's section may have no baseline case at all.
 */
export function placeSections(sections: { id: string; last: string }[], listed: { name: string; group: string }[], added: AddedCase[]): { id: string; last: string }[] {
	const want = new Set([...sections.map(s => s.id), ...added.flatMap(a => listed.filter(l => l.name === a.name).map(l => l.group))]);
	const last = new Map<string, string>();
	for (const l of listed) { if (want.has(l.group)) { last.set(l.group, l.name); } }
	return [...last].map(([id, name]) => ({ id, last: name }));
}

/** A fix's lines are a hot spot when this many commits within HOT_SPOT_DAYS changed them (the one that wrote them counts). */
export const HOT_SPOT_COMMITS = 3;
export const HOT_SPOT_DAYS = 30;

/** The old-side line ranges a `-U0` diff changes in scripts/, for `git log -L`; an insertion counts the line it follows. */
export function changedRanges(diff: string): { file: string; start: number; end: number }[] {
	const out: { file: string; start: number; end: number }[] = [];
	let file = '';
	for (const l of diff.split('\n')) {
		if (l.startsWith('--- ')) {
			const m = l.match(/^--- a\/(.+)$/);
			file = m && m[1].startsWith(`${SKILL_PREFIX}scripts/`) ? m[1] : '';
			continue;
		}
		const h = file ? l.match(/^@@ -(\d+)(?:,(\d+))? /) : null;
		if (!h) { continue; }
		const start = Math.max(1, Number(h[1]));
		out.push({ file, start, end: start + Math.max(1, h[2] === undefined ? 1 : Number(h[2])) - 1 });
	}
	return out;
}

/** The hot spots among a fix's ranges, given each file's `git log -L --format=commit:%h` output. */
export function hotSpots(ranges: { file: string; start: number; end: number }[], log: (file: string, ranges: { start: number; end: number }[]) => string): HotSpot[] {
	const byFile = new Map<string, { start: number; end: number }[]>();
	for (const r of ranges) { byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]); }
	return [...byFile].flatMap(([file, rs]) => {
		const commits = new Set([...log(file, rs).matchAll(/^commit:([0-9a-f]+)$/gm)].map(m => m[1])).size;
		const lines = `${Math.min(...rs.map(r => r.start))}-${Math.max(...rs.map(r => r.end))}`;
		return commits >= HOT_SPOT_COMMITS ? [{ file: file.slice(SKILL_PREFIX.length), lines, commits }] : [];
	});
}
