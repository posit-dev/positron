/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// One HTML page from the rows outcomes.mjs writes: how many findings developers
// fixed, by outcome, severity and PR, then the evidence for each.
//   node outcomes-page.mjs rows.jsonl > outcomes.html

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { REPO_URL, SEVERITY_LABEL } from '../../../.claude/skills/exploratory-test/renderer/page/page-common.mjs';
import { escapeHtml, safeUrl } from '../../../.claude/skills/exploratory-test/renderer/shared/text.mjs';
import { accordion, barColumns, barKey, day, fitsLabel, FONTS, footer, inlineJson, inlineScript, minusDays, PAGES, rangeText, resolveRange, rowBar, runUrl, SHARED_CONSTS, SHARED_VIEW, SHELL_CSS, SHELL_SCRIPT, topRow } from './explore-pages.mjs';

export { resolveRange, runUrl };

// In this order everywhere, counted outcomes first and Already on main last. `group` is the evidence filter: fixed, filed, won't fix, not fixed, not merged, PR still open, or can't tell;
// `def` explains it under the bar, `brief` under its evidence group.
export const OUTCOMES = [
	{ key: 'fixed-in-pr', label: 'Fixed in the PR', group: 'fixed', def: 'A commit pushed to the PR after the run fixed it.', brief: 'Fixed by a later commit on the PR.' },
	{ key: 'fixed-later', label: 'Fixed later', group: 'fixed', def: 'Fixed on main after the merge, or its issue was closed as completed.', brief: 'Fixed on main after merging.' },
	{ key: 'filed-issue', label: 'Filed as issue', group: 'filed', def: 'An issue matching the finding was opened after the run, and nothing has fixed it yet.', brief: 'Tracked in an issue, not fixed yet.' },
	{ key: 'wont-fix', label: 'Won\'t fix', group: 'wont-fix', def: 'A matching issue was closed as not planned, so the team chose to leave it.', brief: 'Its issue was closed as not planned.' },
	{ key: 'not-fixed', label: 'Not fixed', group: 'not', def: 'The PR merged with no fix. Moves to Filed as issue or Fixed later if that happens afterwards.', brief: 'Merged without a fix.' },
	{ key: 'didnt-ship', label: 'Not merged', group: 'didnt-ship', def: 'The code this finding was about never reached main: the PR closed, or merged without it.', brief: 'The code it was about never reached main.' },
	{ key: 'pending', label: 'PR still open', group: 'open', def: 'The PR hasn\'t merged or closed yet.', brief: 'Waiting for the PR to merge or close.' },
	{ key: 'unclear', label: 'Unclear', group: 'cant-tell', def: 'A check failed or the model couldn\'t say.', brief: 'Couldn\'t tell from the diff.' },
	{ key: 'no-paths', label: 'No files named', group: 'cant-tell', def: 'The finding names no file, so main couldn\'t be checked.', brief: 'No files named, so main couldn\'t be checked.' },
	{ key: 'on-main', label: 'Already on main', group: 'on-main', def: 'The bug was already on main before this PR, so the PR didn\'t cause it. If the PR fixed it anyway, it counts as Fixed in the PR.', brief: 'The bug was on main before this PR.' },
];
// What the bars, legend, filters and evidence groups show: Unclear and No files named are one "Can't tell". The ? panel and each finding keep them apart.
const SHOWN_AS = { 'unclear': 'cant-tell', 'no-paths': 'cant-tell' };
const SHOWN = OUTCOMES.flatMap(o => o.key === 'unclear'
	? [{ key: 'cant-tell', label: 'Can\'t tell', group: 'cant-tell', def: 'A check failed, the model couldn\'t say, or the finding names no file, so main couldn\'t be checked.', brief: 'Couldn\'t tell from the diff, or no files named.' }]
	: SHOWN_AS[o.key] ? [] : [o]);
const FILTERS = [['fixed', 'Fixed'], ['filed', 'Filed as issue'], ['wont-fix', 'Won\'t fix'], ['not', 'Not fixed'], ['didnt-ship', 'Not merged'], ['open', 'PR still open'], ['cant-tell', 'Can\'t tell'], ['on-main', 'Already on main']];
const DECIDED_BY = {
	'diff+model': 'The diff, read by the model',
	'issue+model': 'A matching issue, confirmed by the model',
	'issue-closed': 'Its issue was closed as completed',
	'issue-not-planned': 'Its issue was closed as not planned',
	'pr-open': 'PR is still open',
	'merged-no-fix': 'Merged with no fix found',
	'closed-unmerged': 'PR closed without merging',
	'dropped': 'PR merged without the change',
	'sha': 'A specific commit',
	'by-hand': 'Set by hand',
};
// Why a finding wasn't merged, on its evidence row.
const SHIP_REASON = { 'closed-unmerged': 'PR closed', 'dropped': 'Change dropped' };
// The checks each finding goes through, in decideOutcome's order, behind the ? next to the bar's heading.
const STEPS = [
	[['on-main'], 'Does the finding reproduce on main without the PR? Then the PR didn\'t cause it, so it isn\'t counted. Two cases still count: a commit on the PR fixed it (its row says Already on main), or it is the bug the PR was meant to fix (its row says Fix didn\'t hold).'],
	[['pending'], 'Is the PR still open? Then nothing is decided yet. It\'s checked again on the next build.'],
	[['fixed-in-pr'], 'Did the PR merge with commits pushed after the /explore run? The model reads that diff against the finding and decides whether it fixes it.'],
	[['fixed-later'], 'After the PR merged or closed, did a commit on main change the files the finding names, and does the model judge it a fix? Or was the finding\'s issue closed as completed?'],
	[['filed-issue'], 'Was an issue opened after the run that matches the finding (confirmed by the model) and is still open?'],
	[['wont-fix'], 'Was the matching issue closed as not planned? Then the team chose not to fix it. It still counts.'],
	[['didnt-ship'], 'Did the PR close without merging, or merge without the code the finding is about? Then it never reached main, so it isn\'t counted.'],
	[['unclear', 'no-paths'], 'A check failed or the model couldn\'t decide: Unclear. The finding names no files, so main can\'t be searched: No files named.'],
	[['not-fixed'], 'None of the above, and the PR has merged: no fix was found.'],
];
const TRIGGER = { auto: 'started automatically', explore: 'started by /explore' };
const HERO_COLOR = { 'fixed-in-pr': '#3B7D4F', 'not-fixed': '#7D7568' };
const INK = '#2B2A27';
const SEP = ' &middot; ';
const PR_ROWS = 20;
// The PR card's state pill, and what goes before its date.
const PR_STATE = { merged: ['Merged', ''], open: ['Open', 'opened '], draft: ['Draft', 'opened '], closed: ['Closed', ''] };

const pct = (a, b) => `${Math.round(a / b * 100)}%`;
const codeSpans = text => escapeHtml(text).replace(/`([^`]+)`/g, '<code>$1</code>');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isFixed = r => r.outcome === 'fixed-in-pr' || r.outcome === 'fixed-later';
// Outcomes in the % fixed; the rest are counted apart.
const isCounted = o => !['open', 'cant-tell', 'didnt-ship', 'on-main'].includes(o.group);
// A finding that also happened on main is shown apart, unless the PR fixed it anyway: that fix still counts.
const onMainFixedInPr = r => r.origin === 'inherited' && r.outcome === 'fixed-in-pr';
const bucketOf = r => r.origin === 'inherited' && !onMainFixedInPr(r) ? 'on-main' : SHOWN_AS[r.outcome] ?? r.outcome;

/** Counts for `rows`; rows marked `dupOf` are dropped first. */
export function summarize(rows) {
	const own = rows.filter(r => !r.dupOf);
	const counts = Object.fromEntries(SHOWN.map(o => [o.key, own.filter(r => bucketOf(r) === o.key).length]));
	const fixed = counts['fixed-in-pr'] + counts['fixed-later'];
	const counted = fixed + counts['filed-issue'] + counts['wont-fix'] + counts['not-fixed'];
	return { total: own.length, counts, fixed, counted, notCounted: own.length - counted };
}

/** Evidence split into its source (commits on the PR or main, or an issue) and the model's reason. */
export function splitEvidence(evidence) {
	const text = String(evidence ?? '');
	const m = text.match(/^(pr|main|issue)\b([^:]*): /);
	if (!m) {
		return { where: null, commits: [], issue: null, text };
	}
	const issue = m[1] === 'issue' ? Number(m[2].match(/#(\d+)/)?.[1]) || null : null;
	return { where: m[1], commits: m[1] === 'issue' ? [] : m[2].match(/\b[0-9a-f]{7,40}\b/g) ?? [], issue, text: text.slice(m[0].length) };
}

/** The big bar's segments, leaving out outcomes with none, each a link to its evidence. Those whose label doesn't fit show only the count. */
function segments(s) {
	const present = SHOWN.filter(o => s.counts[o.key]);
	const k = present.filter(isCounted).length;
	const split = k > 0 && k < present.length;
	return present.map((o, i) => {
		const n = s.counts[o.key];
		// The first not-counted segment starts after the spacer column, and rounds its own left corners.
		const start = split && i === k ? ` g2" style="grid-column-start:${k + 2}` : '';
		const cls = `seg o-${o.key}${isCounted(o) ? '' : ' nc'}${fitsLabel(o.label, n, s.total, present.length, split) ? ' fit' : ''}${start}`;
		return `<a class="${cls}" href="#evidence" data-filter="${o.group}" data-key="${o.key}" aria-label="${n} ${o.label}, show these findings"><span class="cnt">${n}</span><span class="lbl">${o.label}</span></a>`;
	}).join('');
}

/** "Not merged" as it reads mid-sentence; "PR still open" keeps its capitals. */
const lower = label => label.replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase());

/** A By PR tail's style, after what it holds: dashed while the PR is open, outlined when all of it is Not merged, else a plain grey. */
function prTail(rows) {
	// Read the raw outcome: a pending finding also on main is bucketed as Already on main, but its PR is still open.
	if (rows.some(r => r.outcome === 'pending')) {
		return 'tail-open';
	}
	const { counts } = summarize(rows);
	const rest = SHOWN.filter(o => !isCounted(o) && counts[o.key]).map(o => o.key);
	return rest.length && rest.every(k => k === 'didnt-ship') ? 'tail-closed' : 'tail-mixed';
}

/** A PR row's bar, `max` being the section's largest row: counted outcomes flush, then one tail for the rest, styled `tailCls`. */
function splitBar(rows, max, tailCls) {
	const s = summarize(rows);
	const present = SHOWN.filter(o => s.counts[o.key]);
	const counted = present.filter(isCounted).map(o => ({ n: s.counts[o.key], cls: `o-${o.key}`, title: `${s.counts[o.key]} ${o.label}` }));
	const rest = present.filter(o => !isCounted(o));
	const tail = rest.length ? { n: s.notCounted, cls: tailCls, title: rest.map(o => `${s.counts[o.key]} ${lower(o.label)}`).join(SEP) } : null;
	return `<div class="grow">${rowBar(counted, tail, s.total / max)}</div>`;
}

function header(s) {
	const inPr = s.counts['fixed-in-pr'];
	const noun = s.counted === 1 ? 'finding' : 'findings';
	const headline = !s.total ? 'No /explore findings in this date range.'
		: !s.counted ? 'No PRs with findings have merged yet.'
			: `Developers fixed <span class="metric">${inPr} of ${s.counted} ${noun} (${pct(inPr, s.counted)}) before merging</span>, ${s.fixed} in total.`;
	return `<div class="lede"><h1>Does /explore change what lands on main?</h1><p class="headline">${headline}</p></div>`;
}

/** The Monday (UTC) of the week a date falls in. */
const weekOf = iso => {
	const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
	return d.toISOString().slice(0, 10);
};
const ver = v => v === null || v === undefined || v === '' ? 'Not recorded' : /^v/i.test(String(v)) ? String(v) : `v${v}`;
/** Newest version first; no recorded version last. */
function cmpVersion(a, b) {
	if ((a ?? null) === null || (b ?? null) === null) {
		return (a ?? null) === null ? ((b ?? null) === null ? 0 : 1) : -1;
	}
	// A part like 3-beta compares as 3; one with no leading number falls back to text order.
	const [x, y] = [a, b].map(v => String(v).replace(/^v/i, '').split('.').map(p => parseInt(p, 10)));
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		const d = (y[i] ?? 0) - (x[i] ?? 0);
		if (isNaN(d)) {
			return String(b).localeCompare(String(a));
		}
		if (d) {
			return d;
		}
	}
	return 0;
}
// A week is still settling while this many of its findings are on PRs that are still open.
const SETTLING = 3;
const isSettling = rows => rows.filter(r => r.outcome === 'pending').length >= SETTLING;
const fixedInPr = s => s.counts['fixed-in-pr'];
// The chart's geometry in px: space above 100% for labels, the 0-100% height, and the rows under it.
const TREND = { top: 24, h: 176, under: 46, min: 8 };

/** The chart's weeks: those in the range, at least the last TREND.min, from the first week with a finding. `own` stops at the range's end. */
function trendWeeks(own, range) {
	const end = weekOf(range.to);
	const back = minusDays(end, 7 * (TREND.min - 1));
	const dates = own.map(r => r.postedAt?.slice(0, 10)).filter(Boolean).sort();
	let start = weekOf(range.from) < back ? weekOf(range.from) : back;
	if (dates.length && weekOf(dates[0]) > start) {
		start = weekOf(dates[0]);
	}
	const weeks = [];
	for (let w = start; w <= end; w = minusDays(w, -7)) {
		const rows = own.filter(r => r.postedAt && weekOf(r.postedAt) === w);
		weeks.push({ week: w, rows, s: summarize(rows), settling: isSettling(rows) });
	}
	return weeks;
}

/** A week's readout under the chart: a context line, then one row of outcomes on a fixed grid, so nothing moves from week to week. */
function weekReadout({ week, rows, s, settling }, shown) {
	const k = s.counted;
	const cell = (cls, label, value, bar = '') => `<div class="rc ${cls}"><span class="rl">${label}</span><span class="rv">${value}</span>${bar}</div>`;
	// "After merge" is Fixed later; it never changes the fixed-before-merging numbers.
	const sev = Object.keys(SEVERITY_LABEL).map(key => {
		const x = summarize(rows.filter(r => r.severity === key));
		const later = x.counts['fixed-later'] ?? 0;
		const note = `<span class="am${later ? '' : ' off'}">+${later} after merge</span>`;
		const value = x.counted ? `<b>${fixedInPr(x)} of ${x.counted}</b>${note}` : `<span class="none">&ndash;</span>${note}`;
		const fill = x.counted ? `<i style="width:${Math.round(fixedInPr(x) / x.counted * 100)}%"></i>` : '';
		return cell(`rs ${key}`, SEVERITY_LABEL[key], value, `<span class="mb ${key}${x.counted ? '' : ' off'}">${fill}</span>`);
	}).join('');
	// Several versions show as oldest-newest; unrecorded runs add "Not recorded".
	const vs = [...new Set(rows.map(r => r.skillVersion || null))].sort(cmpVersion);
	const known = vs.filter(v => v !== null).map(v => escapeHtml(ver(v)));
	const versions = [known.length ? (known.length > 1 ? `${known.at(-1)}&ndash;${known[0]}` : known[0]) : '', vs.includes(null) ? 'Not recorded' : ''].filter(Boolean).join(', ');
	return `<div class="wr" id="wr-${week}" data-week="${week}"${shown ? ' data-default' : ' hidden'}>`
		+ `<div class="wh"><b class="wt">Week of ${day(week)}</b><span class="wm">fixed before merging &middot; <span class="sk mono">${versions}</span></span>`
		+ `<span class="wchip${settling ? '' : ' off'}">PRs still open</span><a href="#evidence" class="wk-ev" data-week="${week}">Evidence &rarr;</a></div>`
		+ '<div class="wo">'
		+ cell('all', 'All severities', k ? `<span class="rp">${pct(fixedInPr(s), k)}</span><span class="ro">${fixedInPr(s)} of ${k}</span>` : '<span class="rp none">&ndash;</span>')
		+ sev
		+ cell('ex', 'Excluded', `<span class="ctx">${s.notCounted}</span>`)
		+ '</div></div>';
}

/** Effectiveness over time: each week's % fixed before merging, joined into one line. */
function trendSection(weeks, range) {
	const n = weeks.length;
	const at = i => Math.round(i / n * 1e5) / 1e3;
	const y = s => TREND.top + Math.round((1 - fixedInPr(s) / s.counted) * TREND.h * 100) / 100;
	const grid = [1, 0.5, 0].map(f => `<div class="gl${f ? '' : ' base'}" style="top:${TREND.top + (1 - f) * TREND.h}px"></div>`).join('');
	const axis = [1, 0.5, 0].map(f => `<span style="top:${TREND.top + (1 - f) * TREND.h}px">${f * 100}%</span>`).join('');
	// Settling weeks in a row share one band.
	const bands = [];
	weeks.forEach((w, i) => {
		if (w.settling) {
			const last = bands.at(-1);
			if (last && last.end === i) {
				last.end = i + 1;
			} else {
				bands.push({ start: i, end: i + 1 });
			}
		}
	});
	const band = bands.map(b => `<div class="band" style="left:${at(b.start)}%;width:${at(b.end - b.start)}%"><span>PRs still open</span></div>`).join('');
	// Adjacent weeks with a % are joined, so a week without one breaks the line; into and through a settling week it is dashed.
	const lines = weeks.slice(1).map((w, i) => {
		const a = weeks[i];
		if (!a.s.counted || !w.s.counted) {
			return '';
		}
		return `<line class="${a.settling || w.settling ? 'ln settle' : 'ln'}" x1="${i + 0.5}" y1="${y(a.s) - TREND.top}" x2="${i + 1.5}" y2="${y(w.s) - TREND.top}" vector-effect="non-scaling-stroke"/>`;
	}).join('');
	// Dots grow subtly with the week's known findings: 3.5px to 7px radius.
	const most = Math.max(1, ...weeks.map(w => w.s.counted));
	const cols = weeks.map((w, i) => {
		const k = w.s.counted;
		const r = Math.round((3.5 + 3.5 * Math.sqrt(k / most)) * 100) / 100;
		const below = Math.round((y(w.s) + r + 8) * 100) / 100;
		const style = `left:${at(i)}%;width:${at(1)}%`;
		const under = `<span class="wx"><span class="wd">${day(w.week)}</span><span class="wn">${plural(k, 'finding')}</span></span>`;
		if (!w.rows.length) {
			return `<div class="wk none" style="${style}">${under}</div>`;
		}
		const said = k ? `${pct(fixedInPr(w.s), k)} fixed before merging, ${fixedInPr(w.s)} of ${k}` : 'no findings with known outcomes yet';
		// The guide starts 8px below the hovered dot, so it doesn't show through a hollow one.
		const dot = k ? `<span class="dot${w.settling ? ' open' : ''}" style="top:${y(w.s)}px;--r:${r}px"></span><span class="guide" style="top:${below}px;height:${Math.round((TREND.top + TREND.h - below) * 100) / 100}px"></span>` : '';
		return `<button type="button" class="wk" style="${style}" data-week="${w.week}" aria-label="Week of ${day(w.week)}: ${said}${w.settling ? ', PRs still open' : ''}. Show in Evidence" aria-describedby="wr-${w.week}">${dot}${under}</button>`;
	}).join('');
	// At rest the readout shows the latest settled week.
	const live = weeks.filter(w => w.rows.length);
	const rest = live.findLast(w => !w.settling) ?? live.at(-1);
	const readout = rest ? `<div class="readout" aria-live="polite">${live.map(w => weekReadout(w, w === rest)).join('')}</div>` : '';
	const before = weeks.some(w => w.rows.some(r => r.postedAt.slice(0, 10) < range.from));
	const note = before && n ? `<p class="foot trend-note">Shows ${day(weeks[0].week)} &ndash; ${day(range.to)}; extends before the selected range.</p>` : '';
	return `<section aria-labelledby="trend-h">
<div class="h2-row trend-row"><h2 id="trend-h" class="big">Effectiveness over time</h2><span class="sub">% fixed before merging, by week</span></div>
<div class="trend" style="height:${TREND.top + TREND.h + TREND.under}px"><div class="ty" aria-hidden="true">${axis}</div><div class="plot">${band}${grid}`
		+ `<svg class="lines" aria-hidden="true" viewBox="0 0 ${n} ${TREND.h}" preserveAspectRatio="none" style="top:${TREND.top}px;height:${TREND.h}px">${lines}</svg>${cols}</div></div>
${readout}${note}</section>`;
}

function allBar(s) {
	// Brackets and segments share the grid's columns, one per segment, so the brackets line up with the bar.
	const present = SHOWN.filter(o => s.counts[o.key]);
	const k = present.filter(isCounted).length;
	const columns = barColumns(present.map(o => s.counts[o.key]), k);
	const brackets = [
		k ? `<div class="bracket counted" style="grid-column:1 / span ${k}"><b>Outcome known</b><span>${s.counted}</span></div>` : '',
		k < present.length ? `<div class="bracket not-counted" style="grid-column:${k ? k + 2 : 1} / span ${present.length - k}"><b>Excluded from fix rate</b><span>${s.notCounted}</span></div>` : '',
	].join('');
	// A share of the known outcomes, or a bare count for the rest so denominators don't mix.
	const details = present.map(o => {
		const n = s.counts[o.key];
		const counted = isCounted(o);
		return `<div class="seg-detail" data-for="${o.key}" hidden><span class="hero" style="color:${HERO_COLOR[o.key] ?? INK}">${counted ? pct(n, s.counted) : n}</span>`
			+ `<div><div class="what">${o.label}</div><div class="def">${escapeHtml(o.def)}</div></div></div>`;
	}).join('');
	return `<section aria-labelledby="all-h">
<div class="h2-row"><h2 id="all-h">Findings by outcome</h2><button type="button" class="how" aria-expanded="false" aria-controls="how" aria-label="How outcomes are counted" title="How outcomes are counted">?</button></div>
${howPanel()}
<div class="all" style="grid-template-columns:${columns}">
<div class="brackets">${brackets}</div>
<div class="bar big">${segments(s)}</div>
<div class="under" aria-live="polite">${details}${barKey(present.map(o => ({ key: o.key, label: o.label, fits: fitsLabel(o.label, s.counts[o.key], s.total, present.length, k > 0 && k < present.length) })), k)}</div>
</div>
</section>`;
}

/** How each finding is checked, behind the ? next to the heading. */
function howPanel() {
	const label = key => OUTCOMES.find(o => o.key === key).label;
	const steps = STEPS.map(([keys, q], i) => `<li><span class="step">${i + 1}</span><span class="outs">${keys.map(k => `<span><i class="o-${k}" aria-hidden="true"></i>${label(k)}</span>`).join('')}</span><span>${escapeHtml(q)}</span></li>`).join('');
	return `<div class="how-panel" id="how" hidden><div class="muted-line">Each time the report is built, every finding is checked against GitHub, in this order. The first check that matches decides its outcome.</div>
<ol class="how-steps" role="list">${steps}</ol></div>`;
}

/** Fixed before merging out of `known`, green on the rest; `width` is its share of the cell, or null for the CSS width. */
function knownBar(fixed, known, width, track) {
	const parts = known ? [['kf', fixed], ['kr', known - fixed]].filter(([, x]) => x).map(([cls, x]) => `<span class="${cls}" style="flex:${x} 1 0"></span>`).join('') : '';
	return `<span class="kb ${track}"${width === null ? '' : ` style="width:${Math.round(width * 1e4) / 1e2}%"`}>${parts}</span>`;
}

function severityRows(own) {
	const per = Object.keys(SEVERITY_LABEL).map(key => ({ key, label: SEVERITY_LABEL[key], s: summarize(own.filter(r => r.severity === key)) }));
	const max = Math.max(1, ...per.map(p => p.s.counted));
	const rows = per.map(({ key, label, s }) => {
		const k = s.counted;
		return `<tr><th scope="row"><span class="pill sev-${key}"><i class="sd ${key}"></i>${label}</span></th>`
			+ `<td class="of15">${k ? `<b>${fixedInPr(s)} of ${k}</b>` : '<span class="none">&ndash;</span>'}</td>`
			+ `<td class="p">${k ? pct(fixedInPr(s), k) : '<span class="none">&ndash;</span>'}</td>`
			+ `<td>${knownBar(fixedInPr(s), k, k / max, 'grey')}</td><td class="ex">${s.notCounted} excluded</td></tr>`;
	}).join('\n');
	const mm = per.filter(p => p.key !== 'minor');
	const [x, y] = [mm.reduce((a, p) => a + fixedInPr(p.s), 0), mm.reduce((a, p) => a + p.s.counted, 0)];
	const lead = y ? `Developers fixed <b>${x} of ${y} major and moderate findings (${pct(x, y)})</b> before merging.` : 'No major or moderate findings have a known outcome yet.';
	// Every finding, like the other sections' counts.
	const summary = per.filter(p => p.s.total).map(p => `${p.s.total} ${p.label.toLowerCase()}`).join(SEP);
	return accordion('sev', 'By severity', summary, `<p class="lead">${lead}</p>
<table class="tbl sv">
<thead><tr class="cols"><th scope="col">Severity</th><th scope="col">Fixed before merging</th><th scope="col" class="p">%</th><th scope="col">Of findings with known outcomes</th><th scope="col"><span class="vh">Excluded from fix rate</span></th></tr></thead>
<tbody>${rows}</tbody>
</table>
<p class="foot">Green: fixed before merging. Grey: the rest of the findings with known outcomes. Bars share one scale.</p>`);
}

/** By skill version: newest first, each version's fix rate and when it ran. */
function versionRows(own, range, weeks, newest) {
	const settling = new Set(weeks.filter(w => w.settling).map(w => w.week));
	const by = new Map();
	own.forEach(r => by.set(r.skillVersion ?? null, [...(by.get(r.skillVersion ?? null) ?? []), r]));
	const versions = [...by].sort(([a], [b]) => cmpVersion(a, b));
	const rows = versions.map(([v, list], i) => {
		const s = summarize(list);
		const k = s.counted;
		const dates = list.map(r => r.postedAt?.slice(0, 10)).filter(Boolean).sort();
		// The newest version of all is still running unless the range was picked by hand.
		const end = v !== null && v === newest && range.key !== 'custom' ? 'now' : dates.length ? day(dates.at(-1)) : '';
		const ran = !dates.length ? '&ndash;' : end === day(dates[0]) ? end : `${day(dates[0])} &ndash; ${end}`;
		const vweeks = new Set(list.filter(r => r.postedAt).map(r => weekOf(r.postedAt)));
		const open = [...vweeks].filter(w => settling.has(w)).length;
		const settled = summarize(list.filter(r => !r.postedAt || !settling.has(weekOf(r.postedAt))));
		const note = !open ? '' : open === vweeks.size ? `<span class="vnote">PRs still open</span>`
			: `<span class="vnote">${plural(open, 'week')} with PRs still open${settled.counted ? `${SEP}other weeks only: ${pct(fixedInPr(settled), settled.counted)} (${fixedInPr(settled)} of ${settled.counted})` : ''}</span>`;
		return `<tr><th scope="row"${v === null ? '' : ' class="mono"'}>${escapeHtml(ver(v))}</th><td>${ran}</td><td>${vweeks.size}</td><td>${new Set(list.map(r => r.run)).size}</td><td>${s.total}</td><td>${k}</td>`
			+ `<td><b>${fixedInPr(s)}</b> of ${k}</td><td class="vrate"><span class="vbar"><span class="p">${k ? pct(fixedInPr(s), k) : '&ndash;'}</span>${knownBar(fixedInPr(s), k, null, 'track')}</span>${note}</td></tr>`;
	}).join('\n');
	const [v, list] = versions[0] ?? [];
	const s = list && summarize(list);
	const summary = !list ? '' : s.counted ? `${escapeHtml(ver(v))}${SEP}${pct(fixedInPr(s), s.counted)} (${fixedInPr(s)} of ${s.counted})` : `${escapeHtml(ver(v))}${SEP}no known outcomes yet`;
	return accordion('ver', 'By skill version', summary, `<table class="tbl vt">
<thead><tr class="cols"><th scope="col">Version</th><th scope="col">Ran</th><th scope="col">Weeks</th><th scope="col">Runs</th><th scope="col">Findings</th><th scope="col">Known outcomes</th><th scope="col">Fixed before merging</th><th scope="col"><span class="vh">% fixed before merging</span></th></tr></thead>
<tbody>${rows}</tbody>
</table>
<p class="foot">Findings are grouped by the skill version that produced them. Versions ran at different times, so other changes may also affect the difference.</p>`);
}

function prRows(own) {
	const byPr = new Map();
	for (const r of own) {
		byPr.set(r.pr, [...(byPr.get(r.pr) ?? []), r]);
	}
	// The PR run most recently first, then the newest PR.
	const latest = list => list.reduce((m, r) => (r.postedAt ?? '') > m ? r.postedAt : m, '');
	const sorted = [...byPr].sort(([a, x], [b, y]) => latest(y).localeCompare(latest(x)) || b - a);
	const max = Math.max(...sorted.map(([, list]) => list.length));
	// The first PR_ROWS, then the rest behind "Show all".
	const rows = sorted.map(([pr, list], i) =>
		`<div class="grid-row pr"${i >= PR_ROWS ? ' data-more' : ''}><a class="name mono" href="${REPO_URL}/pull/${Number(pr)}" data-pr="${Number(pr)}">#${Number(pr)}</a><span class="pct small">${plural(list.length, 'finding')}</span>${splitBar(list, max, prTail(list))}</div>`).join('\n');
	const more = sorted.length > PR_ROWS ? `<button type="button" class="show-all">Show all ${sorted.length} PRs</button>` : '';
	const withFix = [...byPr.values()].filter(list => list.some(isFixed)).length;
	return accordion('pr', 'By PR', `${plural(byPr.size, 'PR')}${SEP}${withFix} with fixes`, `${prLegend(sorted.map(([, list]) => list))}<div class="rows${more ? ' clip' : ''}">${rows}</div>${more}`);
}

/** By PR's key: the counted outcomes its rows show, then the tails they show. */
function prLegend(lists) {
	const all = summarize(lists.flat());
	const items = SHOWN.filter(o => isCounted(o) && all.counts[o.key]).map(o => [`o-${o.key}`, o.label]);
	const tails = new Set(lists.filter(list => summarize(list).notCounted).map(prTail));
	const names = [['tail-open', 'Excluded from fix rate, PR still open'], ['tail-closed', 'Excluded from fix rate, not merged'], ['tail-mixed', 'Excluded from fix rate']];
	items.push(...names.filter(([cls]) => tails.has(cls)));
	return `<ul class="pr-legend">${items.map(([cls, label]) => `<li><span class="lsw ${cls}" aria-hidden="true"></span>${label}</li>`).join('')}</ul>`;
}

/** What became of a finding in the Already on main group, which hides its outcome: plain text, as the row is a button. */
function onMainNote(r, issueNum) {
	if (bucketOf(r) !== 'on-main') {
		return '';
	}
	const note = r.outcome === 'filed-issue' ? (issueNum ? `Issue #${Number(issueNum)}` : 'Issue filed')
		: r.outcome === 'fixed-later' || r.outcome === 'wont-fix' ? OUTCOMES.find(o => o.key === r.outcome).label : '';
	return note ? `<span class="why">${escapeHtml(note)}</span>` : '';
}

function findingRow(r, n) {
	const ev = splitEvidence(r.evidence);
	const report = safeUrl(r.reportUrl);
	// The report's card for the finding.
	const card = Number(r.finding) ? `#f${Number(r.finding)}` : '';
	const pr = Number(r.pr);
	const issueNum = Number(r.issue?.number) || ev.issue;
	const issueUrl = safeUrl(r.issue?.url);
	const issue = r.issue && issueUrl ? `<a class="chip" href="${escapeHtml(issueUrl)}">#${Number(r.issue.number)}${SEP}${escapeHtml(r.issue.state)}</a>`
		: ev.issue ? `<a class="chip" href="${REPO_URL}/issues/${ev.issue}">#${ev.issue}</a>` : '';
	const dl = [
		bucketOf(r) === 'on-main' || bucketOf(r) === 'cant-tell' ? ['Outcome', escapeHtml(OUTCOMES.find(o => o.key === r.outcome)?.label ?? r.outcome ?? '')] : null,
		['Decided by', DECIDED_BY[r.decidedBy] ? escapeHtml(DECIDED_BY[r.decidedBy]) : '&mdash;'],
		ev.commits.length ? [ev.where === 'main' ? 'Commits on main' : 'Commits on the PR', ev.commits.map(c => `<a class="chip" href="${REPO_URL}/commit/${c}">${c}</a>`).join(' ')] : null,
		issue ? ['Issue', issue] : null,
		r.paths?.length ? ['Files', r.paths.map(p => `<code class="chip">${escapeHtml(p)}</code>`).join(' ')] : null,
		['Run', `<span class="mono">${escapeHtml(r.run)}#${escapeHtml(r.finding)}</span>${SEP}${TRIGGER[r.trigger] ?? 'trigger unknown'}${SEP}skill ${escapeHtml(r.skillVersion ?? '?')}${SEP}${escapeHtml(r.model ?? '?')}`],
	].filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
	// A filed issue's triage outcome lives on the other page.
	const triage = r.outcome === 'filed-issue' && issueNum ? `<a href="${PAGES.triage.url}?issue=${issueNum}">See its triage</a>` : '';
	const links = [report ? `<a href="${escapeHtml(report)}${card}">Open report</a>` : '', `<a href="${REPO_URL}/pull/${pr}" data-pr="${pr}">Open PR</a>`, triage].join('');
	return `<div class="finding" id="f${n}"${r.postedAt ? ` data-week="${weekOf(r.postedAt)}"` : ''}><button type="button" class="row" aria-expanded="false" aria-controls="d${n}">`
		+ `<span class="title"><span class="t" title="${escapeHtml(r.title)}">${codeSpans(r.title)}</span>${r.dupMaybe ? '<span class="maybe">Possible duplicate</span>' : ''}${r.origin === 'target' ? '<span class="maybe">Fix didn\'t hold</span>' : ''}${onMainFixedInPr(r) ? '<span class="maybe">Already on main</span>' : ''}${r.outcome === 'didnt-ship' && SHIP_REASON[r.decidedBy] ? `<span class="why">${SHIP_REASON[r.decidedBy]}</span>` : ''}${onMainNote(r, issueNum)}${bucketOf(r) === 'cant-tell' ? `<span class="why">${OUTCOMES.find(o => o.key === r.outcome).label}</span>` : ''}</span>`
		+ `<span class="mono link" data-pr="${pr}">#${pr}</span><span class="sev">${escapeHtml(SEVERITY_LABEL[r.severity] ?? r.severity ?? '')}</span><span class="sign" aria-hidden="true">+</span></button>`
		+ `<div class="detail" id="d${n}" hidden>${ev.text ? `<p class="ev">${codeSpans(ev.text)}</p>` : ''}<dl>${dl}</dl><div class="links">${links}</div></div></div>`;
}

function evidence(own, s) {
	let n = 0;
	// Like By PR: the newest run first, then the newest PR, then the report's finding order.
	const newestFirst = (a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? '') || b.pr - a.pr || a.finding - b.finding;
	const groups = SHOWN.map(o => {
		const items = own.filter(r => bucketOf(r) === o.key).sort(newestFirst);
		return items.length
			? `<div class="group" data-group="${o.group}"><div class="group-head"><h3><i class="o-${o.key}"></i>${o.label} <span class="n">${items.length}</span></h3><span class="brief">${escapeHtml(o.brief)}</span></div>`
			+ `<div class="rows">${items.map(r => findingRow(r, ++n)).join('\n')}</div></div>`
			: '';
	}).join('\n');
	const counts = { fixed: s.fixed, filed: s.counts['filed-issue'], 'wont-fix': s.counts['wont-fix'], not: s.counts['not-fixed'], 'didnt-ship': s.counts['didnt-ship'], 'on-main': s.counts['on-main'], open: s.counts.pending, 'cant-tell': s.counts['cant-tell'] };
	const filters = [`<button type="button" class="filter" data-filter="all" aria-pressed="true">All ${s.total}</button>`,
	...FILTERS.filter(([k]) => counts[k]).map(([k, label]) => `<button type="button" class="filter" data-filter="${k}" aria-pressed="false">${label} ${counts[k]}</button>`)].join('');
	const controls = `<div class="controls"><div role="group" aria-label="Filter by outcome">${filters}<button type="button" class="week-chip" aria-label="Show every week" hidden><span class="wl"></span><span aria-hidden="true">&times;</span></button></div><button type="button" class="toggle-all">Expand all</button></div>`;
	return accordion('ev', 'Evidence', plural(s.total, 'finding'), `${controls}\n<p class="ev-none" hidden>No findings match.</p>\n${groups}`, ' id="evidence"');
}

/** The card shown over a PR link: the PR as it was when the page was built. */
export function prCard(n, p) {
	const [label, lead] = PR_STATE[p.state] ?? PR_STATE.closed;
	const dot = '<span class="pc-dot" aria-hidden="true">&middot;</span>';
	return `<div class="pc-state"><span class="pill ${PR_STATE[p.state] ? p.state : 'closed'}">${label}</span>${p.date ? lead + day(p.date, true) : ''}</div>`
		+ `<div class="pc-title"><span class="mono">#${Number(n)}</span> ${escapeHtml(p.title ?? '')}</div>`
		+ `<div class="pc-meta"><span>@${escapeHtml(p.author ?? '')}</span>${dot}<span class="mono"><span class="add">+${Number(p.additions)}</span> <span class="del">&minus;${Number(p.deletions)}</span></span>${dot}<span>${plural(Number(p.files), 'file')}</span></div>`
		+ (p.desc ? `<p>${escapeHtml(p.desc)}</p>` : '');
}


/** The parts of the page that change with the date range: the button's dates, the lede, and the sections. */
export function renderView(rows, { range }) {
	const inRange = range.key === 'all' ? rows : rows.filter(r => {
		const d = r.postedAt?.slice(0, 10);
		return d && d >= range.from && d <= range.to;
	});
	const own = inRange.filter(r => !r.dupOf);
	const s = summarize(inRange);
	// The chart can reach back before the range, so it reads every finding up to the range's end.
	const weeks = trendWeeks(rows.filter(r => !r.dupOf && r.postedAt && r.postedAt.slice(0, 10) <= range.to), range);
	const newest = rows.map(r => r.skillVersion ?? null).filter(v => v !== null).sort(cmpVersion)[0];
	const body = s.total ? [weeks.some(w => w.rows.length) ? trendSection(weeks, range) : '', allBar(s), `<div class="accordion">\n${severityRows(own)}\n${versionRows(own, range, weeks, newest)}\n${prRows(own)}\n${evidence(own, s)}\n</div>`] : [];
	return { label: rangeText(range), head: header(s), body: body.filter(Boolean).join('\n') };
}

const runDates = rows => rows.map(r => r.postedAt?.slice(0, 10)).filter(Boolean).sort();

// The browser's copy of the view, so it renders the same markup as the server.
const VIEW_FNS = { escapeHtml, safeUrl, ...SHARED_VIEW, pct, codeSpans, plural, isFixed, isCounted, onMainFixedInPr, bucketOf, summarize, splitEvidence, segments, lower, prTail, splitBar, header, weekOf, ver, cmpVersion, isSettling, fixedInPr, trendWeeks, weekReadout, trendSection, allBar, howPanel, knownBar, severityRows, versionRows, prRows, prLegend, onMainNote, findingRow, evidence, renderView, prCard };
export const VIEW_SOURCE = [
	...Object.entries({ ...SHARED_CONSTS, SEVERITY_LABEL, OUTCOMES, SHOWN_AS, SHOWN, FILTERS, DECIDED_BY, SHIP_REASON, STEPS, TRIGGER, HERO_COLOR, INK, SEP, PR_ROWS, PR_STATE, SETTLING, TREND }).map(([k, v]) => `const ${k} = ${JSON.stringify(v)};`),
	...Object.entries(VIEW_FNS).map(([k, f]) => `const ${k} = ${f};`),
].join('\n');

const CSS = `
.small{font-size:13px;color:#5A5751}
.bracket.not-counted{justify-content:flex-end}
.bracket.counted{border-bottom:1px solid #5A5751}
.bracket.not-counted{border-bottom:1px solid #C9C5BB}.bracket.not-counted b{color:#5A5751}
.pr-legend{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0 0 12px;padding:0;list-style:none;font:12px 'IBM Plex Sans',sans-serif;color:#5A5751}
.pr-legend li{display:flex;align-items:center;gap:6px}
.lsw{width:12px;height:9px;border-radius:2px;box-sizing:border-box}
.tail-open{background:#F5F4F0;color:#5A5751;border:1.5px dashed #B5B1A7}
.tail-closed{background:#F5F4F0;color:#7A766F;border:1px solid #C9C5BB}
.tail-mixed{background:#EFECE6;color:#7A766F}
.rows.clip [data-more]{display:none}
.rows.clip>:nth-child(${PR_ROWS}){border-bottom:0}
.show-all{display:block;margin-top:12px;padding:0;border:0;background:transparent;color:#2F6B55;font:13px 'IBM Plex Sans',sans-serif;text-decoration:underline;cursor:pointer}.show-all:hover{color:#1F4D3D}
.o-fixed-in-pr{background:#3B7D4F;color:#FFF}
.o-fixed-later{background:#9CC7A6;color:#1F3D28}
.o-filed-issue{background:repeating-linear-gradient(135deg,#CFC8BB 0 8px,#C5BEB0 8px 10px);color:#2B2A27}
.o-not-fixed{background:#7D7568;color:#FFF}
.o-pending{background:#F5F4F0;color:#5A5751;border:1.5px dashed #B5B1A7}
.o-unclear{background:#E6E2D9;color:#5A5751}
.o-no-paths{background:#E6E2D9;color:#5A5751}
.o-cant-tell{background:#E6E2D9;color:#7A766F}
.o-didnt-ship{background:#F5F4F0;color:#5A5751;border:1px solid #C9C5BB}
.bar.big .seg.nc{font-weight:500}
.o-on-main{background:#EFECE6;color:#7A766F}
.o-wont-fix{background:#A89F91;color:#2B2A27}
.how-steps{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;border-top:1px solid #2B2A27}
.how-steps li{display:grid;grid-template-columns:22px minmax(150px,190px) minmax(0,1fr);gap:14px;align-items:baseline;padding:10px 0;border-bottom:1px solid #E4E1D9;line-height:1.5}
.how-steps li:last-child{border-bottom:0}
.how-steps .step{font-variant-numeric:tabular-nums;font-weight:600;color:#7A766F}
.how-steps .outs{display:flex;flex-direction:column;gap:4px}.how-steps .outs span{display:inline-flex;align-items:center;gap:8px;font-weight:600;color:#2B2A27}
.how-steps i{flex:0 0 auto}
/* Swatches: outlines drop to 1px at this size. */
i[class^=o-]{display:inline-block;width:12px;height:12px;border-radius:2px;box-sizing:border-box;border-width:1px}
.n{color:#7A766F;font-weight:400}
.group[hidden],.detail[hidden],.finding[hidden]{display:none}
.rows{display:flex;flex-direction:column;border-top:1px solid #2B2A27}
.grid-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 24px;padding:12px 0;box-sizing:border-box;border-bottom:1px solid #E4E1D9}
.grid-row .name{flex:0 0 120px}.grid-row .pct{flex:0 0 160px}.grid-row .grow{flex:1 1 280px;min-width:0}
.rows>:last-child{border-bottom:0}
.cols{padding:0 0 8px;color:#6B6862;border-bottom:1px solid #2B2A27}
.trend-row{align-items:baseline;gap:14px}
h2.big{font-size:28px}
.sub{font-size:14px;color:#6B6862}
.trend{display:grid;grid-template-columns:52px minmax(0,1fr)}
.ty{position:relative}
.ty span{position:absolute;right:12px;transform:translateY(-50%);font-size:11px;color:#7A766F;font-variant-numeric:tabular-nums}
.plot{position:relative}
.gl{position:absolute;left:0;right:0;border-top:1px solid #E4E1D9}.gl.base{border-color:#C9C5BB}
.band{position:absolute;top:0;bottom:0;background:rgba(236,233,226,.7)}
.band span{position:absolute;top:6px;left:10px;font-size:11px;color:#7A766F;white-space:nowrap}
.lines{position:absolute;left:0;width:100%;overflow:visible;pointer-events:none}
.ln{stroke:#3B7D4F;stroke-width:1.5px;stroke-opacity:.5;fill:none}
.ln.settle{stroke-width:1.2px;stroke-dasharray:3 4;stroke-opacity:.3}
.wk{position:absolute;top:0;bottom:0;padding:0;border:0;background:transparent;font:inherit;color:inherit}
button.wk{cursor:pointer}
.wk:focus-visible{outline:2px solid #2B2A27;outline-offset:-2px;border-radius:4px}
.wk .dot{--d:calc(2 * var(--r));position:absolute;left:50%;width:var(--d);height:var(--d);margin:calc(var(--d) / -2) 0 0 calc(var(--d) / -2);border-radius:50%;box-sizing:border-box;background:#3B7D4F;transition:opacity .15s}
.wk.on .dot{--d:calc(2 * var(--r) + 2px)}
.wk .dot.open{background:#F5F4F0;border:1.5px solid #3B7D4F;opacity:.6}
.plot.has-on .wk:not(.on) .dot{opacity:.55}.plot.has-on .wk:not(.on) .dot.open{opacity:.33}
.wx{position:absolute;left:0;right:0;bottom:4px;display:flex;flex-direction:column;align-items:center;gap:1px;white-space:nowrap}
.wd{font-size:12px;color:#5A5751}.wn{font-size:11px;color:#9A958C}
.wk.on .wd{font-weight:600;color:#2B2A27}
.wk .guide{display:none;position:absolute;left:50%;border-left:1px dashed #9A958C;pointer-events:none}.wk.on .guide{display:block}
.readout{margin:4px 0 0 52px;background:#F0EEE8;border-radius:10px}
.wr{height:112px;box-sizing:border-box;padding:14px 22px 16px;white-space:nowrap;font-variant-numeric:tabular-nums;color:#2B2A27}
.wr[hidden]{display:none}
.wh{display:flex;align-items:baseline;gap:10px;margin-bottom:10px;min-width:0}
.wt{font-size:14px;font-weight:600}
.wm{font-size:13px;color:#6B6862;overflow:hidden;text-overflow:ellipsis;min-width:0}
.sk{font-size:12px;color:#7A766F}
.wchip{font-size:10.5px;font-weight:600;color:#6B6862;background:#E2DED5;border-radius:4px;padding:1px 6px}.wchip.off{visibility:hidden}
.wr .wk-ev{margin-left:auto;font-size:13px;color:#2F6B55;text-decoration:underline}
.wo{display:grid;grid-template-columns:1.3fr 1fr 1fr 1fr auto;grid-template-rows:auto auto auto;column-gap:32px}
/* Cells flatten into the row grid so every value shares one baseline. */
.rc{display:contents}
.rc.all>*{grid-column:1}.rc.major>*{grid-column:2}.rc.moderate>*{grid-column:3}.rc.minor>*{grid-column:4}.rc.ex>*{grid-column:5}
.rl{grid-row:1;margin-bottom:4px;font-size:11.5px;color:#7A766F}
.rv{grid-row:2;display:flex;align-items:baseline;gap:8px;min-width:0;align-self:last baseline}
.rv b{font-size:16px;font-weight:600}.rv .none{font-size:16px;color:#B5B1A7}
.rp{font-family:'Source Serif 4',Georgia,serif;font-size:30px;font-weight:600;line-height:1;color:#3B7D4F}.rp.none{color:#B5B1A7}
.ro{font-size:13px;color:#6B6862}
.am{font-size:12px;color:#6E9479}.am.off{visibility:hidden}
.ctx{font-size:16px;color:#6B6862}
.rc.ex .rl{text-align:right}.rc.ex .rv{justify-content:flex-end}
.mb{grid-row:3;display:block;width:96px;height:4px;margin-top:6px;border-radius:2px;background:#DCD8CE;overflow:hidden}.mb i{display:block;height:100%}.mb.off{visibility:hidden}
.mb.major i{background:#C0503F}.mb.moderate i{background:#D9913F}.mb.minor i{background:#9AA3AC}
@media (max-width:760px){.wr{height:auto;white-space:normal}.wh{flex-wrap:wrap}.wo{display:flex;flex-wrap:wrap;gap:12px 24px}.rc{display:flex;flex-direction:column}.rc.ex .rv{justify-content:flex-start}}
.sd{display:inline-block;flex:none;width:6px;height:6px;border-radius:50%;margin-right:8px}
.sd.major{background:#D1492F}.sd.moderate{background:#D9953A}.sd.minor{background:#A3ABB6}
.pill.sev-major,.pill.sev-moderate,.pill.sev-minor{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;font-weight:600}.pill .sd{margin:0}
.sev-major{background:#FBECE9;color:#A12C1F}.sev-moderate{background:#FCF1E1;color:#8F530A}.sev-minor{background:#EEF0F3;color:#4A5563}
.week-chip{display:inline-flex;align-items:center;gap:8px;min-height:36px;padding:0 14px;border-radius:999px;border:1px solid #2B2A27;background:#ECE9E2;color:#2B2A27;font:500 13px 'IBM Plex Sans',sans-serif;cursor:pointer}
.week-chip[hidden]{display:none}
.lead{margin:0 0 16px;font-size:18px;line-height:1.4}.lead b{font-weight:600}
.tbl{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
.tbl th,.tbl td{padding:12px 16px 12px 0;text-align:left;vertical-align:middle;font-weight:400;border-bottom:1px solid #E4E1D9}
.tbl thead th{padding-top:0;padding-bottom:8px;color:#6B6862;font-weight:600;border-bottom:1px solid #2B2A27;white-space:nowrap}
.tbl tbody tr:last-child>*{border-bottom:0}
.tbl .p{font-weight:600;text-align:right;color:#2B2A27}
.none{color:#B5B1A7;font-weight:400}
.sv th[scope=row]{width:130px}.sv .of15{width:150px;font-size:15px}.sv td.p{width:56px;font-size:18px}.sv .ex{width:96px;padding-right:0;font-size:12px;color:#9A958C;text-align:right}
.kb{display:flex;gap:1px;height:12px;border-radius:3px;overflow:hidden}.kb.track{gap:0;background:#E4E1D9;height:8px;flex:none;width:160px}
.kf{background:#3B7D4F}.kr{background:#DCD8CE}.kb.track .kr{background:transparent}
.vt th[scope=row]{font-size:13px;font-weight:500}.vt td{white-space:nowrap}
.vt .vrate{width:220px;padding-right:0;white-space:normal}
.vbar{display:flex;align-items:center;gap:12px}.vbar .p{flex:none;min-width:44px;font-size:16px;text-align:left}
.vnote{display:block;margin-top:4px;font-size:12px;line-height:1.4;color:#7A766F}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.pr{min-height:56px}.pr .name{font-size:14px;font-weight:500}
#ev-body:not([hidden]){display:flex;flex-direction:column;gap:32px}
.controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px}
.controls [role=group]{display:flex;flex-wrap:wrap;gap:6px}
.ev-none{margin:0;font-size:14px;color:#5A5751}
.filter{min-height:36px;padding:0 14px;border-radius:999px;border:1px solid #D6D2C8;background:#FBFAF7;color:#3A3833;font:500 13px 'IBM Plex Sans',sans-serif;cursor:pointer}
.filter[aria-pressed=true]{border-color:#2B2A27;background:#2B2A27;color:#FFF}
.toggle-all{min-height:36px;padding:0;border:0;background:transparent;color:#2F6B55;font:500 13px 'IBM Plex Sans',sans-serif;cursor:pointer;text-decoration:underline}
.group{display:flex;flex-direction:column}
.group-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;padding-bottom:12px}
.brief{font-size:13px;color:#7A766F}
h3{margin:0;display:flex;align-items:center;gap:8px;font-size:16px;font-weight:600}
.finding{border-bottom:1px solid #E4E1D9}
.row{width:100%;display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px;padding:12px 0;background:transparent;border:0;color:inherit;text-align:left;cursor:pointer;font:inherit;min-height:52px}
.title{flex:1 1 380px;min-width:0;display:flex;align-items:center;gap:6px 10px;font-size:16px;line-height:1.4;font-weight:500}
.title .t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row[aria-expanded="true"] .title .t{white-space:normal}
.why{flex:none;white-space:nowrap;font-size:12px;font-weight:400;color:#6B6862;background:#ECE9E2;padding:2px 8px;border-radius:999px}
.maybe{flex:none;white-space:nowrap;font-size:12px;font-weight:400;color:#7A3E00;background:#FDF0E1;padding:2px 8px;border-radius:999px}
.link{flex:0 0 72px;font-size:12px;color:#6B6862;text-decoration:underline dotted #C9C5BB;text-underline-offset:3px}
.sev{flex:0 0 72px;font-size:12px;color:#7A766F}
.sign{flex:0 0 20px;text-align:center;font-size:16px;color:#5A5751}
.detail{margin:0 0 20px;padding:4px 0 4px 16px;border-left:2px solid #E4E1D9;display:flex;flex-direction:column;gap:12px}
.ev{margin:0;font-size:15px;line-height:1.6;color:#3A3833;max-width:820px}
code{font-size:13px;background:#ECE9E2;padding:1px 5px;border-radius:3px}
dl{margin:0;display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 16px;font-size:13px;color:#5A5751;max-width:820px}
dt{color:#7A766F}dd{margin:0;display:flex;flex-wrap:wrap;gap:6px;align-items:baseline}
.chip{font-size:12px;color:#3A3833;border:1px solid #E4E1D9;padding:1px 6px;border-radius:3px;text-decoration:none}
code.chip{background:#ECE9E2;border:0}
.links{display:flex;gap:16px;font-size:13px}
.pr-card{position:absolute;z-index:30;width:340px;max-width:calc(100vw - 16px);box-sizing:border-box;padding:16px;background:#FBFAF7;border:1px solid #E4E1D9;border-radius:10px;box-shadow:0 8px 24px rgba(43,42,39,.14);display:flex;flex-direction:column;gap:10px;font-size:13px;color:#2B2A27}
.pr-card[hidden]{display:none}.pr-card.passive{pointer-events:none}
.pc-state{display:flex;align-items:center;gap:8px;font-size:12px;color:#6B6862}
.pill{padding:2px 9px;border-radius:999px;font-size:12px;font-weight:500}
/* GitHub's state colours, softened to a tint. */
.pill.merged{background:#EFE9F8;color:#5E3FA3}
.pill.open{background:#E6F0E8;color:#2F6B42}
.pill.draft{background:#ECE9E2;color:#5A5751}
.pill.closed{background:#F5E6E2;color:#8A3F31}
.pc-title{font-size:15px;line-height:1.4;font-weight:600}.pc-title .mono{font-weight:500;color:#6B6862}
.pc-meta{display:flex;flex-wrap:wrap;gap:4px 8px;font-size:12px;color:#6B6862}.pc-dot{color:#D6D2C8}.add{color:#3B7D4F}.del{color:#7D7568}
.pr-card p{margin:0;padding-top:10px;border-top:1px solid #E4E1D9;line-height:1.5;color:#3A3833;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
`;

// The range, accordions, filters, segment clicks, the bar's hover detail, expanding rows and the PR card; runs after VIEW_SOURCE and SHELL_SCRIPT.
// Without it the page shows all time with everything expanded (see the noscript style).
const SCRIPT = `
const data = JSON.parse($('#rows').textContent);
const dates = data.rows.map(r => r.postedAt?.slice(0, 10)).filter(Boolean).sort();
const findings = () => $$('.finding .row');
const card = $('#pr-card');
// Sections the reader opened or closed, kept across range changes; the rest follow each view's default.
const chosen = {};
// By PR's Show all, kept across range changes too.
let allPrs = false;
let howOpen = false;
let anchor = null;
let openTimer;
let closeTimer;
const setOpen = (b, open) => { b.setAttribute('aria-expanded', open); const sign = b.querySelector('.sign'); if (sign) { sign.textContent = open ? '\\u2212' : '+'; } document.getElementById(b.getAttribute('aria-controls')).hidden = !open; };
const toggle = (b, open) => { chosen[b.getAttribute('aria-controls')] = open; setOpen(b, open); };
const sync = () => { $('.toggle-all').textContent = findings().some(b => b.getAttribute('aria-expanded') === 'true') ? 'Collapse all' : 'Expand all'; };
// Evidence shows one outcome group, or all, and optionally one week's findings.
let shown = 'all';
let week = null;
let current;
const filter = (key = shown, w = week) => {
	shown = key;
	week = w;
	$$('.finding').forEach(f => { f.hidden = !!w && f.dataset.week !== w; });
	const seen = { all: 0 };
	$$('.group').forEach(g => {
		const n = g.querySelectorAll('.finding:not([hidden])').length;
		seen[g.dataset.group] = (seen[g.dataset.group] ?? 0) + n;
		seen.all += n;
		const c = g.querySelector('.n');
		c.dataset.all ??= c.textContent;
		c.textContent = w ? n : c.dataset.all;
		g.hidden = (key !== 'all' && g.dataset.group !== key) || !n;
	});
	// With a week picked, the buttons count that week's findings.
	$$('.filter').forEach(b => {
		b.setAttribute('aria-pressed', b.dataset.filter === key);
		b.dataset.all ??= b.textContent;
		b.textContent = w ? b.dataset.all.replace(/\\d+$/, seen[b.dataset.filter] ?? 0) : b.dataset.all;
	});
	const none = $('.ev-none');
	if (none) { none.hidden = $$('.group').some(g => !g.hidden); }
	const chip = $('.week-chip');
	if (chip) { chip.hidden = !w; chip.querySelector('.wl').textContent = w ? 'Week of ' + day(w) : ''; }
};
// The hovered or focused week fills the readout; at rest it shows the latest settled week.
let wkOn = null;
let wkTimer;
const readWeek = w => { $$('.wr').forEach(r => { r.hidden = w ? r.dataset.week !== w : !r.hasAttribute('data-default'); }); };
const hideWeek = () => { clearTimeout(wkTimer); if (!wkOn) { return; } wkOn.classList.remove('on'); wkOn.closest('.plot')?.classList.remove('has-on'); wkOn = null; readWeek(null); };
const showWeek = b => {
	clearTimeout(wkTimer);
	if (b === wkOn) { return; }
	hideWeek();
	wkOn = b;
	b.classList.add('on');
	b.closest('.plot').classList.add('has-on');
	readWeek(b.dataset.week);
};
const weekOfEl = t => t?.closest?.('button.wk');
const inReadout = t => !!t?.closest?.('.readout');
const showInEvidence = w => {
	hideWeek();
	// A week that starts before the range widens it, so Evidence holds the whole week.
	if (w < current.from) { apply(w + '..' + current.to, true); }
	toggle($('#ev-h .acc'), true);
	filter('all', w);
	$('#evidence').scrollIntoView({ block: 'start' });
};
const setHow = open => { howOpen = open; const b = $('.how'); if (b) { b.setAttribute('aria-expanded', open); $('#how').hidden = !open; } };
const show = key => { $$('.seg-detail').forEach(d => { d.hidden = d.dataset.for !== key; }); };
const showAllPrs = () => { $('#pr-body .rows')?.classList.remove('clip'); $('#pr-body .show-all')?.remove(); };
const apply = (param, write) => {
	const range = resolveRange(param, dates, data.now);
	current = range;
	const view = renderView(data.rows, { range });
	closeCard();
	wkOn = null;
	shown = 'all';
	week = null;
	$('.head').innerHTML = view.head;
	$('.view').innerHTML = view.body;
	fitBar();
	setHow(howOpen);
	Object.entries(chosen).forEach(([id, open]) => { const b = $('.acc[aria-controls="' + id + '"]'); if (b) { setOpen(b, open); } });
	if (allPrs) { showAllPrs(); }
	syncPicker(range, write);
};
apply(new URLSearchParams(location.search).get('range'), false);
// One card for every PR link, below it or above it when there's no room. The number in an evidence row sits inside the row's button, so its card can't be hovered.
function openCard(a) {
	clearTimeout(openTimer);
	clearTimeout(closeTimer);
	const p = data.prs?.[a.dataset.pr];
	if (!p || a === anchor) { return; }
	anchor?.removeAttribute('aria-describedby');
	anchor = a;
	card.innerHTML = prCard(a.dataset.pr, p);
	card.classList.toggle('passive', !!a.closest('.row'));
	if (a.matches('a')) { a.setAttribute('aria-describedby', 'pr-card'); }
	card.hidden = false;
	const r = a.getBoundingClientRect();
	const above = r.bottom + 8 + card.offsetHeight > innerHeight && r.top - 8 - card.offsetHeight >= 0;
	card.style.top = scrollY + (above ? r.top - 8 - card.offsetHeight : r.bottom + 8) + 'px';
	card.style.left = scrollX + Math.max(8, Math.min(r.left - 12, document.documentElement.clientWidth - card.offsetWidth - 8)) + 'px';
}
function closeCard() {
	clearTimeout(openTimer);
	clearTimeout(closeTimer);
	card.hidden = true;
	anchor?.removeAttribute('aria-describedby');
	anchor = null;
}
const closeSoon = () => { clearTimeout(openTimer); clearTimeout(closeTimer); closeTimer = setTimeout(closeCard, 150); };
const prLink = t => t?.closest?.('[data-pr]');
const onCard = t => !!t?.closest?.('#pr-card');
if (matchMedia('(hover: hover)').matches) {
	document.addEventListener('mouseover', e => {
		const a = prLink(e.target);
		if (a) { clearTimeout(closeTimer); if (a !== anchor) { clearTimeout(openTimer); openTimer = setTimeout(() => openCard(a), anchor ? 0 : 300); } }
		else if (onCard(e.target)) { clearTimeout(closeTimer); }
	});
	document.addEventListener('mouseout', e => {
		const next = e.relatedTarget;
		if ((prLink(e.target) || onCard(e.target)) && !(next && (prLink(next) === anchor && anchor || onCard(next)))) { closeSoon(); }
	});
	document.addEventListener('focusin', e => { const a = prLink(e.target); if (a && a.matches('a')) { openCard(a); } });
	document.addEventListener('focusout', e => { if (prLink(e.target)) { closeSoon(); } });
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!card.hidden) { closeCard(); } hideWeek(); } });
// Moving from a week down to the readout keeps it, so its Evidence link can be reached.
document.addEventListener('mouseover', e => { const b = weekOfEl(e.target); if (b) { showWeek(b); } else if (inReadout(e.target)) { clearTimeout(wkTimer); } });
document.addEventListener('mouseout', e => { const t = e.target; const next = e.relatedTarget; if (wkOn && (weekOfEl(t) || inReadout(t)) && !weekOfEl(next) && !inReadout(next) && weekOfEl(document.activeElement) !== wkOn) { clearTimeout(wkTimer); wkTimer = setTimeout(hideWeek, 150); } });
document.addEventListener('focusin', e => { const b = weekOfEl(e.target); if (b) { showWeek(b); } });
document.addEventListener('focusout', e => { if ((weekOfEl(e.target) || inReadout(e.target)) && !weekOfEl(e.relatedTarget) && !inReadout(e.relatedTarget)) { hideWeek(); } });
addEventListener('resize', closeCard);
const seg = e => e.target.closest?.('.bar.big .seg');
document.addEventListener('mouseover', e => { if (seg(e)) { show(seg(e).dataset.key); } });
document.addEventListener('mouseout', e => { if (seg(e) && !seg({ target: e.relatedTarget ?? document.body })) { show(document.activeElement?.closest?.('.bar.big') ? document.activeElement.dataset.key : null); } });
document.addEventListener('focusin', e => { if (seg(e)) { show(seg(e).dataset.key); } });
document.addEventListener('focusout', e => { if (seg(e)) { show(null); } });
document.addEventListener('click', e => {
	const t = e.target;
	const acc = t.closest('.acc');
	const row = t.closest('.finding .row');
	const f = t.closest('.filter');
	if (t.closest('.how')) { setHow(!howOpen); }
	else if (t.closest('.wk-ev')) { e.preventDefault(); showInEvidence(t.closest('.wk-ev').dataset.week); }
	else if (t.closest('button.wk')) { showInEvidence(t.closest('button.wk').dataset.week); }
	else if (t.closest('.week-chip')) { filter(shown, null); }
	else if (seg(e)) { toggle($('#ev-h .acc'), true); filter(seg(e).dataset.filter, null); }
	else if (acc) { toggle(acc, acc.getAttribute('aria-expanded') !== 'true'); }
	else if (row) { setOpen(row, row.getAttribute('aria-expanded') !== 'true'); sync(); }
	else if (f) { filter(f.dataset.filter); }
	else if (t.closest('.show-all')) {
		allPrs = true;
		showAllPrs();
		// The row, not its link: focus on a PR link opens its card.
		const first = $('#pr-body [data-more]');
		if (first) { first.tabIndex = -1; first.focus(); }
	}
	else if (t.closest('.toggle-all')) { const open = t.textContent === 'Expand all'; findings().forEach(b => setOpen(b, open)); sync(); }
});
`;

/** The whole page for `rows`, as outcomes.mjs writes them: all time, which the script narrows to `?range=` (last 30 days by default). */
export function renderOutcomesPage(rows, { now = new Date(), runUrl: run = runUrl({}) } = {}) {
	const today = now.toISOString().slice(0, 10);
	const dates = runDates(rows);
	const range = resolveRange('all', dates, today);
	const prs = Object.fromEntries(rows.filter(r => r.prPreview).map(r => [r.pr, r.prPreview]));
	const view = renderView(rows, { range });
	const data = inlineJson({ rows: rows.map(({ prPreview, replies, ...r }) => r), now: today, prs });
	const script = inlineScript(`${VIEW_SOURCE}\n${SHELL_SCRIPT}\n${SCRIPT}`);
	return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>/explore PR outcomes</title>
${FONTS}
<style>${SHELL_CSS}${CSS}</style>
<noscript><style>.acc-body[hidden]{display:block}#ev-body[hidden]{display:flex;flex-direction:column;gap:32px}.detail[hidden]{display:flex}.how-panel[hidden]{display:flex}.rows.clip [data-more]{display:flex}.controls,.how,.show-all,.acc svg{display:none}</style></noscript></head>
<body><main><div class="page">
<header>
${topRow('impact', range, dates, today)}
<div class="head">${view.head}</div>
</header>
<div class="view">${view.body}</div>
${footer(now, escapeHtml(run))}
</div></main>
<div class="pr-card" id="pr-card" role="tooltip" hidden></div>
<script id="rows" type="application/json">${data}</script>
<script>${script}</script>
</body></html>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const rows = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
	process.stdout.write(renderOutcomesPage(rows, { runUrl: runUrl(process.env) }));
}
