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

// In this order everywhere, counted outcomes first and Already on main last. `group` is the evidence filter: fixed, filed, won't fix, not fixed, not merged, PR open, or undetermined;
// `def` explains it under the bar, `brief` under its evidence group.
export const OUTCOMES = [
	{ key: 'fixed-in-pr', label: 'Fixed before merge', group: 'fixed', def: 'A commit pushed to the PR after the run fixed it.', brief: 'Fixed by a later commit on the PR.' },
	{ key: 'fixed-later', label: 'Fixed after merge', group: 'fixed', def: 'Fixed on main after the merge, or its issue was closed as completed.', brief: 'Fixed on main after merging.' },
	{ key: 'filed-issue', label: 'Filed as issue', group: 'filed', def: 'An issue matching the finding was opened after the run, and nothing has fixed it yet.', brief: 'Tracked in an issue, not fixed yet.' },
	{ key: 'wont-fix', label: 'Won\'t fix', group: 'wont-fix', def: 'A matching issue was closed as not planned, so the team chose to leave it.', brief: 'Its issue was closed as not planned.' },
	{ key: 'not-fixed', label: 'Not fixed', group: 'not', def: 'The PR merged with no fix. Moves to Filed as issue or Fixed after merge if that happens afterwards.', brief: 'Merged without a fix.' },
	{ key: 'didnt-ship', label: 'Not merged', group: 'didnt-ship', def: 'The code this finding was about never reached main: the PR closed, or merged without it.', brief: 'The code it was about never reached main.' },
	{ key: 'pending', label: 'PR open', group: 'open', def: 'The PR hasn\'t merged or closed yet.', brief: 'Waiting for the PR to merge or close.' },
	{ key: 'unclear', label: 'Unclear', group: 'cant-tell', def: 'A check failed or the model couldn\'t say.', brief: 'Couldn\'t tell from the diff.' },
	{ key: 'no-paths', label: 'No files named', group: 'cant-tell', def: 'The finding names no file, so main couldn\'t be checked.', brief: 'No files named, so main couldn\'t be checked.' },
	{ key: 'on-main', label: 'Already on main', group: 'on-main', def: 'The bug was already on main before this PR, so the PR didn\'t cause it. If the PR fixed it anyway, it counts as Fixed before merge.', brief: 'The bug was on main before this PR.' },
];
// What the bars, legend, filters and evidence groups show: Unclear and No files named are one "Undetermined". Each finding keeps them apart.
const SHOWN_AS = { 'unclear': 'cant-tell', 'no-paths': 'cant-tell' };
const SHOWN = OUTCOMES.flatMap(o => o.key === 'unclear'
	? [{ key: 'cant-tell', label: 'Undetermined', group: 'cant-tell', def: 'A check failed, the model couldn\'t say, or the finding names no file, so main couldn\'t be checked.', brief: 'Couldn\'t tell from the diff, or no files named.' }]
	: SHOWN_AS[o.key] ? [] : [o]);
const FILTERS = [['fixed', 'Fixed'], ['filed', 'Filed as issue'], ['wont-fix', 'Won\'t fix'], ['not', 'Not fixed'], ['didnt-ship', 'Not merged'], ['open', 'PR open'], ['cant-tell', 'Undetermined'], ['on-main', 'Already on main']];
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

/** "Not merged" as it reads mid-sentence; "PR open" keeps its capitals. */
const lower = label => label.replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase());

/** A By PR tail's style: dashed while the PR is open, else plain grey. */
function prTail(rows) {
	// Read the raw outcome: a pending finding also on main is bucketed as Already on main, but its PR is still open.
	return rows.some(r => r.outcome === 'pending') ? 'tail-open' : 'tail-ex';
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

// A rate whose counts show in a tooltip on hover or keyboard focus.
const hlRate = (id, n, k, what) => `<span class="hl-n" tabindex="0" aria-describedby="${id}">${pct(n, k)}<span class="hl-tip" role="tooltip" id="${id}">${n} of ${k} ${what} with known outcomes</span></span>`;

function header(s, own) {
	const mm = summarize(own.filter(r => r.severity === 'major' || r.severity === 'moderate'));
	const mmPart = mm.counted ? `, and ${hlRate('hl-mm', fixedInPr(mm), mm.counted, 'major and moderate findings')} of major and moderate ones` : '';
	const headline = !s.total ? 'No /explore findings in this date range.'
		: !s.counted ? 'No PRs with findings have merged yet.'
			: `Developers fixed ${hlRate('hl-all', fixedInPr(s), s.counted, 'findings')} of findings before merging${mmPart}.`;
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

/** A severity's dot and label, shared by the week panel and By severity; `none` dims the dot when it has no known outcomes. */
const sevMark = (key, none) => `<i class="sdot ${key}${none ? ' none' : ''}" aria-hidden="true"></i><span class="slb">${SEVERITY_LABEL[key]}</span>`;
/** A fix-rate bar: fixed before merging out of the known outcomes, on an equal-width track. With none known it keeps its space but hides. */
const rateBar = (x, k) => `<span class="rate${k ? '' : ' off'}">${k ? `<i style="width:${Math.round(x / k * 1000) / 10}%"></i>` : ''}</span>`;
/** "x of y" in bold, or a muted dash with no known outcomes. */
const countOf = (x, k) => k ? `<b>${x} of ${k}</b>` : '<span class="dash">&ndash;</span>';

/** A week's panel under the chart: a header, then the week's rate beside one row per severity, on a fixed grid so nothing moves from week to week. */
function weekReadout({ week, rows, s, settling }, shown) {
	const k = s.counted;
	// "Fixed after merge" is Fixed later; it never changes the fixed-before-merging numbers.
	const sev = Object.keys(SEVERITY_LABEL).map(key => {
		const x = summarize(rows.filter(r => r.severity === key));
		const later = x.counts['fixed-later'];
		return sevMark(key, !x.counted) + rateBar(fixedInPr(x), x.counted) + `<span class="wc">${countOf(fixedInPr(x), x.counted)}</span>`
			+ `<span class="am${later ? '' : ' off'}">${later} fixed after merge</span>`;
	}).join('');
	// Several versions show as oldest-newest; unrecorded runs add "Not recorded".
	const vs = [...new Set(rows.map(r => r.skillVersion || null))].sort(cmpVersion);
	const known = vs.filter(v => v !== null).map(v => escapeHtml(ver(v)));
	const versions = [known.length ? (known.length > 1 ? `${known.at(-1)}&ndash;${known[0]}` : known[0]) : '', vs.includes(null) ? 'Not recorded' : ''].filter(Boolean).join(', ');
	return `<div class="wr" id="wr-${week}" data-week="${week}"${shown ? ' data-default' : ' hidden'}>`
		+ `<div class="wh"><b class="wt">Week of ${day(week)}</b><a class="wf" href="#evidence" data-week="${week}" aria-label="Findings for the week of ${day(week)}">Findings<span aria-hidden="true"> &rarr;</span></a><span class="wchip${settling ? '' : ' off'}">PRs still open</span>`
		+ `<span class="wm mono">${versions}</span></div>`
		+ `<div class="wb"><div class="wa">${k ? `<span class="rp">${pct(fixedInPr(s), k)}</span>` : '<span class="rp none">&ndash;</span>'}<span class="ro">${k ? `${fixedInPr(s)} of ${k} fixed before merge` : 'No known outcomes yet'}</span>`
		+ `<span class="rx">${s.notCounted} excluded from fix rate</span></div>`
		+ `<div class="ws">${sev}</div></div></div>`;
}

/** Effectiveness over time: each week's % fixed before merging, joined into one line. */
function trendSection(weeks) {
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
	// At rest the readout shows the latest settled week, and the chart marks it.
	const live = weeks.filter(w => w.rows.length);
	const rest = live.findLast(w => !w.settling) ?? live.at(-1);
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
		return `<button type="button" class="wk${w === rest ? ' sel' : ''}" style="${style}" data-week="${w.week}" aria-label="Week of ${day(w.week)}: ${said}${w.settling ? ', PRs still open' : ''}" aria-pressed="false" aria-describedby="wr-${w.week}">${dot}${under}</button>`;
	}).join('');
	const readout = rest ? `<div class="readout">${live.map(w => weekReadout(w, w === rest)).join('')}</div>` : '';
	return `<section aria-labelledby="trend-h">
<div class="h2-row trend-row"><h2 id="trend-h" class="big">Effectiveness over time</h2><span class="sub">% fixed before merging${SEP}${day(weeks[0].week)} &ndash; ${day(weeks.at(-1).week)}</span></div>
<div class="trend" style="height:${TREND.top + TREND.h + TREND.under}px"><div class="ty" aria-hidden="true">${axis}</div><div class="plot">${band}${grid}`
		+ `<svg class="lines" aria-hidden="true" viewBox="0 0 ${n} ${TREND.h}" preserveAspectRatio="none" style="top:${TREND.top}px;height:${TREND.h}px">${lines}</svg>${cols}</div></div>
${readout}</section>`;
}

/** By outcome: every finding on one bar, known outcomes first, with a label under each segment too narrow to name its own. */
function allBar(s) {
	// Brackets and segments share the grid's columns, one per segment, so the brackets line up with the bar.
	const present = SHOWN.filter(o => s.counts[o.key]);
	const k = present.filter(isCounted).length;
	const split = k > 0 && k < present.length;
	const columns = barColumns(present.map(o => s.counts[o.key]), k);
	const brackets = [
		k ? `<div class="bracket counted" style="grid-column:1 / span ${k}"><b>Known outcomes</b><span>${s.counted}</span></div>` : '',
		k < present.length ? `<div class="bracket not-counted" style="grid-column:${k ? k + 2 : 1} / span ${present.length - k}"><b>Excluded from fix rate</b><span>${s.notCounted}</span></div>` : '',
	].join('');
	// A share of the known outcomes, or a bare count for the rest so denominators don't mix.
	const details = present.map(o => {
		const n = s.counts[o.key];
		const counted = isCounted(o);
		return `<div class="seg-detail" data-for="${o.key}" hidden><span class="hero" style="color:${HERO_COLOR[o.key] ?? INK}">${counted ? pct(n, s.counted) : n}</span>`
			+ `<div><div class="what">${o.label}</div><div class="def">${escapeHtml(o.def)}</div></div></div>`;
	}).join('');
	// The script places these under their segments; without it the key names them instead.
	const labels = `<div class="dl" aria-hidden="true" hidden>${present.map(o => `<span class="dll" data-key="${o.key}"><i class="ldr"></i><span class="dlt">${o.label}</span></span>`).join('')}</div>`;
	const summary = `${s.fixed} fixed${SEP}${s.counts['filed-issue']} filed as issue${s.counts['filed-issue'] === 1 ? '' : 's'}${SEP}${s.counts['not-fixed'] + s.counts['wont-fix']} not fixed${SEP}${s.notCounted} excluded`;
	return accordion('out', 'By outcome', summary, `<div class="all" style="grid-template-columns:${columns}">
<div class="brackets">${brackets}</div>
<div class="bar big">${segments(s)}</div>
<div class="under" aria-live="polite">${details}${labels}${barKey(present.map(o => ({ key: o.key, label: o.label, fits: fitsLabel(o.label, s.counts[o.key], s.total, present.length, split) })), k)}</div>
</div>`);
}

/** A table row on the shared grid; `head` makes it the column headers. */
const tRow = (cells, head) => `<div class="tr${head ? ' th' : ''}" role="row">${cells.map(([c, cls = '']) => `<span role="${head ? 'columnheader' : 'cell'}"${cls ? ` class="${cls}"` : ''}>${c}</span>`).join('')}</div>`;

function severityRows(own) {
	const per = Object.keys(SEVERITY_LABEL).map(key => ({ key, label: SEVERITY_LABEL[key], s: summarize(own.filter(r => r.severity === key)) }));
	const rows = per.map(({ key, s }) => {
		const k = s.counted;
		return tRow([[sevMark(key, !k), 'sname'], [rateBar(fixedInPr(s), k)], [countOf(fixedInPr(s), k), 'num'], [k ? pct(fixedInPr(s), k) : '', 'num rt'], [s.counts['fixed-later'], 'num rt'], [s.notCounted, 'num exn']]);
	}).join('\n');
	const mm = per.filter(p => p.key !== 'minor');
	const [x, y] = [mm.reduce((a, p) => a + fixedInPr(p.s), 0), mm.reduce((a, p) => a + p.s.counted, 0)];
	const lead = y ? `Developers fixed <b>${x} of ${y} major and moderate findings (${pct(x, y)})</b> before merging.` : 'No major or moderate findings have a known outcome yet.';
	// Every finding, like the other sections' counts.
	const summary = per.filter(p => p.s.total).map(p => `${p.s.total} ${p.label.toLowerCase()}`).join(SEP);
	const head = tRow([['Severity'], ['Fixed before merging'], ['Count', 'num'], ['Rate', 'num'], ['Fixed after merge', 'num'], ['Excluded', 'num']], true);
	return accordion('sev', 'By severity', summary, `<p class="lead">${lead}</p>
<div class="tg sg" role="table" aria-label="Fixed before merging by severity">${head}\n${rows}</div>`);
}

/** By skill version: newest first, each version's fix rate and when it ran. */
function versionRows(own, range, weeks, newest) {
	const settling = new Set(weeks.filter(w => w.settling).map(w => w.week));
	const by = new Map();
	own.forEach(r => by.set(r.skillVersion || null, [...(by.get(r.skillVersion || null) ?? []), r]));
	const versions = [...by].sort(([a], [b]) => cmpVersion(a, b));
	const rows = versions.map(([v, list]) => {
		const s = summarize(list);
		const k = s.counted;
		const dates = list.map(r => r.postedAt?.slice(0, 10)).filter(Boolean).sort();
		// The newest version of all is still running unless the range was picked by hand.
		const end = v !== null && v === newest && range.key !== 'custom' ? 'now' : dates.length ? day(dates.at(-1)) : '';
		const ran = !dates.length ? '&ndash;' : end === day(dates[0]) ? end : `${day(dates[0])} &ndash; ${end}`;
		const vweeks = new Set(list.filter(r => r.postedAt).map(r => weekOf(r.postedAt)));
		const open = [...vweeks].filter(w => settling.has(w)).length;
		const settled = summarize(list.filter(r => !r.postedAt || !settling.has(weekOf(r.postedAt))));
		const detail = `${plural(open, 'week')} with PRs still open${open < vweeks.size && settled.counted ? `${SEP}other weeks only: ${pct(fixedInPr(settled), settled.counted)} (${fixedInPr(settled)} of ${settled.counted})` : ''}`;
		const chip = open ? ` <span class="wchip" title="${detail}">PRs still open<span class="vh">: ${detail}</span></span>` : '';
		return tRow([[escapeHtml(ver(v)), v === null ? 'vn' : 'vn mono'], [`${ran}${chip}`, 'ran'], [new Set(list.map(r => r.run)).size, 'num'], [s.total, 'num'],
			[rateBar(fixedInPr(s), k)], [countOf(fixedInPr(s), k), 'num'], [k ? pct(fixedInPr(s), k) : '', 'num rt']]);
	}).join('\n');
	const [v, list] = versions[0] ?? [];
	const s = list && summarize(list);
	const summary = !list ? '' : s.counted ? `${escapeHtml(ver(v))}${SEP}${pct(fixedInPr(s), s.counted)} (${fixedInPr(s)} of ${s.counted})` : `${escapeHtml(ver(v))}${SEP}no known outcomes yet`;
	const head = tRow([['Version'], ['Ran'], ['Runs', 'num'], ['All findings', 'num'], ['Fixed before merging'], ['Count', 'num'], ['Rate', 'num']], true);
	return accordion('ver', 'By skill version', summary, `<div class="tg vg" role="table" aria-label="Fixed before merging by skill version">${head}\n${rows}</div>`);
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
		`<div class="prr"${i >= PR_ROWS ? ' data-more' : ''}><a class="name mono" href="${REPO_URL}/pull/${Number(pr)}" data-pr="${Number(pr)}">#${Number(pr)}</a><span class="nf">${plural(list.length, 'finding')}</span>${splitBar(list, max, prTail(list))}</div>`).join('\n');
	const more = sorted.length > PR_ROWS ? `<button type="button" class="show-all">Show all ${sorted.length} PRs</button>` : '';
	const withFix = [...byPr.values()].filter(list => list.some(isFixed)).length;
	return accordion('pr', 'By PR', `${plural(byPr.size, 'PR')}${SEP}${withFix} with fixes`, `${prLegend(own)}<div class="rows prs${more ? ' clip' : ''}">${rows}</div>${more}`);
}

/** By PR's key, the same for every range; Won't fix only when a bar shows it. */
function prLegend(own) {
	const items = [['o-fixed-in-pr', 'Fixed before merge'], ['o-fixed-later', 'Fixed after merge'], ['o-filed-issue', 'Filed as issue'],
		...summarize(own).counts['wont-fix'] ? [['o-wont-fix', 'Won\'t fix']] : [], ['o-not-fixed', 'Not fixed'], ['tail-open', 'PR open'], ['tail-ex', 'Excluded']];
	return `<ul class="pr-legend" aria-hidden="true">${items.map(([cls, label]) => `<li><span class="lsw ${cls}"></span>${label}</li>`).join('')}</ul>`;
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
	const controls = `<div class="controls"><div role="group" aria-label="Filter by outcome">${filters}<button type="button" class="week-chip" hidden><span class="wl"></span><span class="vh">, show every week</span><span aria-hidden="true">&times;</span></button></div><button type="button" class="toggle-all">Expand all</button></div>`;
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
	const newest = rows.map(r => r.skillVersion || null).filter(v => v !== null).sort(cmpVersion)[0];
	const body = s.total ? [weeks.some(w => w.rows.length) ? trendSection(weeks) : '', `<div class="accordion">\n${allBar(s)}\n${severityRows(own)}\n${versionRows(own, range, weeks, newest)}\n${prRows(own)}\n${evidence(own, s)}\n</div>`] : [];
	return { label: rangeText(range), head: header(s, own), body: body.filter(Boolean).join('\n') };
}

const runDates = rows => rows.map(r => r.postedAt?.slice(0, 10)).filter(Boolean).sort();

// The browser's copy of the view, so it renders the same markup as the server.
const VIEW_FNS = { escapeHtml, safeUrl, ...SHARED_VIEW, pct, codeSpans, plural, isFixed, isCounted, onMainFixedInPr, bucketOf, summarize, splitEvidence, segments, lower, prTail, splitBar, hlRate, header, weekOf, ver, cmpVersion, isSettling, fixedInPr, trendWeeks, sevMark, rateBar, countOf, weekReadout, trendSection, allBar, tRow, severityRows, versionRows, prRows, prLegend, onMainNote, findingRow, evidence, renderView, prCard };
export const VIEW_SOURCE = [
	...Object.entries({ ...SHARED_CONSTS, SEVERITY_LABEL, OUTCOMES, SHOWN_AS, SHOWN, FILTERS, DECIDED_BY, SHIP_REASON, TRIGGER, HERO_COLOR, INK, SEP, PR_ROWS, PR_STATE, SETTLING, TREND }).map(([k, v]) => `const ${k} = ${JSON.stringify(v)};`),
	...Object.entries(VIEW_FNS).map(([k, f]) => `const ${k} = ${f};`),
].join('\n');

const CSS = `
.bracket.not-counted{justify-content:flex-end}
/* Structural headers: the By outcome groups and the tables' column headers. */
.bracket b,.tr.th{font-size:12.5px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#6B6862}
.bracket{padding-bottom:8px}.bracket span{font-size:12.5px;font-weight:600;color:#6B6862}
.bracket.counted{border-bottom:1px solid #B5B1A7}
.bracket.not-counted{border-bottom:1px solid #E2DED5}
#out-body{margin-bottom:14px}
.all .under{min-height:48px}
/* Direct labels under narrow segments, placed by the script; a leader runs up to the bar. */
.dl{position:absolute;inset:0;pointer-events:none}.dl[hidden]{display:none}
.dll{position:absolute;top:0;left:0}.dll[hidden]{display:none}
.ldr{position:absolute;width:1px;background:#D3CEC4}
.dlt{position:absolute;font-size:12px;line-height:16px;color:#5A5751;white-space:nowrap}
.under:has(.seg-detail:not([hidden])) .dl{visibility:hidden}
.pr-legend{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;padding:10px 0;list-style:none;background:#F5F4F0;border-bottom:1px solid #E2DED5;font:12px 'IBM Plex Sans',sans-serif;color:#6B6862}
.pr-legend li{display:flex;align-items:center;gap:6px}
.lsw{width:10px;height:10px;border-radius:2px;box-sizing:border-box}.lsw.tail-open{border-width:1px}
.tail-open{background:#F5F4F0;color:#5A5751;border:1.5px dashed #B5B1A7}
.tail-ex{background:#E6E2D9;color:#7A766F}
.rows.prs{border-top:0}
.prr{display:flex;align-items:center;gap:16px;min-height:46px;box-sizing:border-box;padding:11px 0;border-bottom:1px solid #ECE9E2;font-variant-numeric:tabular-nums}
.prr .name{flex:0 0 76px;font-size:13px}.prr .nf{flex:0 0 76px;font-size:13px;color:#5A5751}.prr .grow{flex:1 1 280px;min-width:0}
/* The shared table family: By severity and By skill version. */
.tg{display:flex;flex-direction:column;font-size:14px;font-variant-numeric:tabular-nums;color:#2B2A27}
.tr{display:grid;column-gap:20px;align-items:center;min-height:46px;border-bottom:1px solid #ECE9E2;white-space:nowrap}
.tr.th{min-height:0;padding-bottom:8px;border-bottom-color:#E2DED5}
.tr:last-child{border-bottom:0}
.tr .num{text-align:right}.tr .rt{color:#5A5751}.tr .exn{font-size:12.5px;color:#9A958C}
.sg .tr{grid-template-columns:112px minmax(160px,1fr) 84px 60px 160px 92px}
.vg .tr{grid-template-columns:72px 220px 56px 112px minmax(140px,1fr) 84px 60px}
.vg .vn.mono{font-size:13px}.vg .ran{overflow:hidden;text-overflow:ellipsis}
.sname{display:flex;align-items:center;gap:8px}
/* The severity mark and fix-rate bar, shared by the week panel and By severity. */
.sdot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%}.sdot.none{opacity:.4}
.sdot.major{background:#C0503F}.sdot.moderate{background:#D9913F}.sdot.minor{background:#9AA3AC}
.slb{font-size:14px;color:#2B2A27}
.rate{display:block;height:6px;border-radius:3px;background:#DCD8CE;overflow:hidden}.rate i{display:block;height:100%;background:#3B7D4F}.rate.off{visibility:hidden}
.dash{color:#B5B1A7;font-weight:400}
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
/* Swatches: outlines drop to 1px at this size. */
i[class^=o-]{display:inline-block;width:12px;height:12px;border-radius:2px;box-sizing:border-box;border-width:1px}
.n{color:#7A766F;font-weight:400}
.group[hidden],.detail[hidden],.finding[hidden]{display:none}
.rows{display:flex;flex-direction:column;border-top:1px solid #2B2A27}
.rows>:last-child{border-bottom:0}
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
/* Hovered or at rest a week's dot grows 1px; a pinned week's grows 2px and keeps its date and guide while others are hovered. */
.wk.on .dot,.plot:not(.has-on) .wk.sel .dot{--d:calc(2 * var(--r) + 2px)}.plot.pinned .wk.sel .dot{--d:calc(2 * var(--r) + 4px)}
.wk .dot.open{background:#F5F4F0;border:1.5px solid #3B7D4F;opacity:.6}
.plot.has-on .wk:not(.on) .dot{opacity:.55}.plot.has-on .wk:not(.on) .dot.open{opacity:.33}
.wx{position:absolute;left:0;right:0;bottom:4px;display:flex;flex-direction:column;align-items:center;gap:1px;white-space:nowrap}
.wd{font-size:12px;color:#5A5751}.wn{font-size:11px;color:#9A958C}.plot.narrow .wn{display:none}.plot.narrow .band span{left:auto;right:4px}.wk.thin .wx{visibility:hidden}
.plot:not(.pinned) .wk.on .wd,.plot:not(.has-on) .wk.sel .wd{font-weight:600;color:#2B2A27}
.wk .guide{display:none;position:absolute;left:50%;border-left:1px dashed #9A958C;pointer-events:none}.plot:not(.pinned) .wk.on .guide,.plot:not(.has-on) .wk.sel .guide{display:block}
.readout{margin:4px 0 0;background:#F0EEE8;border-radius:10px}
.wr{height:158px;box-sizing:border-box;padding:16px 24px;white-space:nowrap;font-variant-numeric:tabular-nums;color:#2B2A27;display:flex;flex-direction:column}
.wr[hidden]{display:none}
.wh{display:flex;align-items:baseline;gap:10px;padding-bottom:10px;border-bottom:1px solid #E2DED5;min-width:0}
.wt{font-size:15px;font-weight:600}
.wf{font-size:12.5px;color:#8A857C;text-decoration:none}a.wf:hover{color:#2F6B55;text-decoration:underline}
.wchip{display:inline-block;font-size:10.5px;font-weight:600;color:#6B6862;background:#E2DED5;border-radius:4px;padding:1px 6px;white-space:nowrap}.wchip.off{visibility:hidden}
.wm{margin-left:auto;font-size:12px;color:#7A766F;overflow:hidden;text-overflow:ellipsis;min-width:0}
.wb{flex:1;display:grid;grid-template-columns:3fr 7fr;align-items:center;min-height:0}
.wa{display:flex;flex-direction:column}
.rp{font-family:'Source Serif 4',Georgia,serif;font-size:44px;font-weight:600;line-height:1;color:#3B7D4F}.rp.none{color:#B5B1A7}
.ro{margin-top:3px;font-size:13.5px;color:#6B6862}.rx{margin-top:1px;font-size:12.5px;color:#9A958C}
/* The page's 56px gap, less 12px, so the panel sits 44px above the accordion. */
section[aria-labelledby="trend-h"]+.accordion{margin-top:-12px}
.ws{display:grid;grid-template-columns:8px 76px 1fr 56px 150px;column-gap:12px;row-gap:10px;align-items:center;padding-left:28px;border-left:1px solid #E2DED5}
.wc{font-size:14px;text-align:right}.wc b{font-weight:600}
.am{font-size:12.5px;color:#6E9479}.am.off{visibility:hidden}
@media (max-width:760px){.wr{height:auto;white-space:normal}.wh{flex-wrap:wrap}.wm{margin-left:0}.wb{grid-template-columns:1fr;gap:12px}.ws{padding-left:0;border-left:0;grid-template-columns:8px 76px 1fr 56px}.am{grid-column:2 / -1}}
.week-chip{display:inline-flex;align-items:center;gap:8px;min-height:36px;padding:0 14px;border-radius:999px;border:1px solid #2B2A27;background:#ECE9E2;color:#2B2A27;font:500 13px 'IBM Plex Sans',sans-serif;cursor:pointer}
.week-chip[hidden]{display:none}
/* The headline's rates; the tooltip's ::before bridges the gap so the pointer can move onto it. */
.hl-n{position:relative;font-weight:600;text-decoration:underline dotted 1.5px #B5B1A7;text-underline-offset:5px;cursor:help}
.hl-tip{display:none;position:absolute;z-index:30;left:50%;top:calc(100% + 8px);transform:translateX(-50%);white-space:nowrap;padding:8px 12px;background:#FBFAF7;border:1px solid #E4E1D9;border-radius:8px;box-shadow:0 8px 24px rgba(43,42,39,.14);font:400 13px/1.4 'IBM Plex Sans',sans-serif;color:#2B2A27;cursor:auto}
.hl-tip::before{content:'';position:absolute;left:0;right:0;top:-9px;height:9px}
.hl-n:hover .hl-tip,.hl-n:focus-visible .hl-tip{display:block}.headline.quiet .hl-n .hl-tip{display:none}
/* On narrow screens the tooltip sits under the headline's left edge and wraps, so it stays on screen. */
@media (max-width:600px){.headline{position:relative}.hl-n{position:static}.hl-tip{left:0;transform:none;white-space:normal;max-width:100%;box-sizing:border-box}}
.lead{margin:0 0 16px;font-size:18px;line-height:1.4}.lead b{font-weight:600}
.none{color:#B5B1A7;font-weight:400}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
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
// Only the findings the outcome and week filters show.
const findings = () => $$('.group:not([hidden]) .finding:not([hidden]) .row');
const card = $('#pr-card');
// Sections the reader opened or closed, kept across range changes; the rest follow each view's default.
const chosen = {};
// By PR's Show all, kept across range changes too.
let allPrs = false;
let anchor = null;
let openTimer;
let closeTimer;
// A section opened after the page drew can only now measure its bar; a finding row has no bar.
const setOpen = (b, open) => { b.setAttribute('aria-expanded', open); const sign = b.querySelector('.sign'); if (sign) { sign.textContent = open ? '\\u2212' : '+'; } document.getElementById(b.getAttribute('aria-controls')).hidden = !open; if (open && b.matches('.acc')) { fitBar(); layout(); } };
const toggle = (b, open) => { chosen[b.getAttribute('aria-controls')] = open; setOpen(b, open); };
const sync = () => { const t = $('.toggle-all'); if (t) { t.textContent = findings().some(b => b.getAttribute('aria-expanded') === 'true') ? 'Collapse all' : 'Expand all'; } };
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
	sync();
};
// With nothing pinned, the hovered or focused week fills the readout and the other dots fade; at rest it shows the
// latest settled week. A pinned week holds the readout, and hovering another week only grows its dot.
let wkOn = null;
let wkTimer;
let pinned = null;
let restWeek = null;
const readWeek = w => { $$('.wr').forEach(r => { r.hidden = w ? r.dataset.week !== w : !r.hasAttribute('data-default'); }); };
const markWeek = () => {
	const plot = $('.plot');
	plot?.classList.toggle('pinned', !!pinned);
	plot?.classList.toggle('has-on', !pinned && !!wkOn);
	readWeek(pinned ? null : wkOn?.dataset.week ?? null);
};
const hideWeek = () => { clearTimeout(wkTimer); if (!wkOn) { return; } wkOn.classList.remove('on'); wkOn = null; markWeek(); };
const showWeek = b => {
	clearTimeout(wkTimer);
	if (b === wkOn) { return; }
	wkOn?.classList.remove('on');
	wkOn = b;
	b.classList.add('on');
	markWeek();
};
const weekOfEl = t => t?.closest?.('button.wk');
// A click pins a week, a click on another moves the pin, and a second click lets it go.
const pin = w => {
	pinned = w;
	const at = w ?? restWeek;
	$$('button.wk').forEach(b => { b.classList.toggle('sel', b.dataset.week === at); b.setAttribute('aria-pressed', b.dataset.week === w); });
	$$('.wr').forEach(r => { r.toggleAttribute('data-default', r.dataset.week === at); });
	markWeek();
};
const showInEvidence = w => {
	hideWeek();
	// A week that starts before the range widens it, so Evidence holds the whole week. All time already holds every finding.
	if (current.key !== 'all' && w < current.from) { apply(w + '..' + current.to, true); }
	toggle($('#ev-h .acc'), true);
	filter('all', w);
	$('#evidence').scrollIntoView({ block: 'start' });
};
// Names each By outcome segment too narrow for its label under it, joined by a leader. A label sits left of, right of or
// centred under its leader. Each group tries every choice on one row, then on two: labels keep 8px apart, never cover a
// leader, and may overhang their group by 40px if they stay 16px from the other group's labels. Fewest rows wins, then the
// least overhang, then the most room between labels. If either group fits neither, both show the key instead.
const LABEL_ROW = 20;
const apart = (p, q, gap) => p.row !== q.row || q.a >= p.b + gap || p.a >= q.b + gap;
// A leader runs down to its label's row; a centred label's stops at the label's top.
const covers = (p, q) => (q.row > p.row || q.row === p.row && !q.mid) && q.cx >= p.a - 2 && q.cx <= p.b + 2;
const fits = (p, q, gap) => apart(p, q, gap) && !covers(p, q) && !covers(q, p);
const arrangements = (items, lo, hi, left, right) => {
	for (let rows = 1; rows <= 2 && items.length <= 6; rows++) {
		const found = [];
		for (let m = 0; m < Math.pow(3 * rows, items.length); m++) {
			let c = m;
			const at = items.map(it => {
				const side = c % 3;
				const row = Math.floor(c / 3) % rows;
				c = Math.floor(c / (3 * rows));
				const a = side === 0 ? it.cx - 6 - it.w : side === 1 ? Math.round(it.cx - it.w / 2) : it.cx + 6;
				return { a, b: a + it.w, row, cx: it.cx, mid: side === 1 };
			});
			if (at.every((p, i) => p.a >= lo && p.b <= hi && at.every((q, j) => i === j || fits(p, q, 8)))) {
				const gaps = at.flatMap(p => at.filter(q => q.row === p.row && q.a >= p.b).map(q => q.a - p.b));
				const over = at.reduce((n, p) => n + Math.max(0, left - p.a) + Math.max(0, p.b - right), 0);
				found.push({ at, over, room: gaps.length ? Math.min(...gaps) : Infinity });
			}
		}
		if (found.length) { return found.sort((x, y) => x.over - y.over || y.room - x.room); }
	}
	return items.length ? null : [{ at: [] }];
};
const placeLabels = () => {
	const all = $('.all');
	const dl = all?.querySelector('.dl');
	if (!dl || !all.offsetWidth) { return; }
	dl.hidden = false;
	const under = all.querySelector('.under').getBoundingClientRect();
	const lift = under.top - all.querySelector('.bar.big').getBoundingClientRect().bottom;
	const groups = [['.bracket.counted', ':not(.nc)'], ['.bracket.not-counted', '.nc']].map(([b, nc]) => {
		const br = all.querySelector(b)?.getBoundingClientRect();
		const segs = $$('.bar.big .seg' + nc);
		segs.forEach(x => { dl.querySelector('[data-key="' + x.dataset.key + '"]').hidden = x.classList.contains('fit'); });
		const items = segs.filter(x => !x.classList.contains('fit')).map(x => {
			const r = x.getBoundingClientRect();
			const el = dl.querySelector('[data-key="' + x.dataset.key + '"]');
			return { el, cx: Math.round(r.left + r.width / 2 - under.left), w: el.querySelector('.dlt').offsetWidth };
		});
		const left = br ? br.left - under.left : 0;
		const right = br ? br.right - under.left : 0;
		return { items, ways: arrangements(items, Math.max(0, left - 40), Math.min(under.width, right + 40), left, right) };
	});
	// The first pair, best first, whose labels keep 16px from each other's.
	const [g, h] = groups;
	let pick = null;
	for (const x of (g.ways ?? []).slice(0, 300)) {
		const y = h.ways?.slice(0, 300).find(y => x.at.every(p => y.at.every(q => fits(p, q, 16))));
		if (y) { pick = [x, y]; break; }
	}
	groups.forEach((gr, n) => gr.items.forEach((it, i) => {
		it.el.hidden = !pick;
		if (!pick) { return; }
		const p = pick[n].at[i];
		const top = 4 + p.row * LABEL_ROW;
		Object.assign(it.el.querySelector('.ldr').style, { left: it.cx + 'px', top: -lift + 'px', height: lift + top + (p.mid ? 0 : 12) + 'px' });
		Object.assign(it.el.querySelector('.dlt').style, { left: p.a + 'px', top: top + 'px' });
	}));
	const key = all.querySelector('.key');
	if (key) {
		key.hidden = false;
		key.querySelectorAll('.ks').forEach(ks => { ks.style.visibility = pick ? 'hidden' : 'visible'; });
	}
};
// When the columns are too narrow for every week's date, drop the "N findings" line and label every Nth week, counting back from the latest.
const thinWeeks = () => {
	const plot = $('.plot');
	const wks = $$('.plot .wk');
	const col = wks[0]?.getBoundingClientRect().width;
	if (!col) { return; }
	plot.classList.remove('narrow');
	wks.forEach(w => w.classList.remove('thin'));
	const widest = x => Math.max(...wks.map(w => w.querySelector(x).getBoundingClientRect().width)) + 8;
	if (Math.max(widest('.wd'), widest('.wn')) <= col) { return; }
	plot.classList.add('narrow');
	const step = Math.ceil(widest('.wd') / col);
	wks.forEach((w, i) => w.classList.toggle('thin', (wks.length - 1 - i) % step !== 0));
};
const layout = () => { placeLabels(); thinWeeks(); };
let frame = 0;
addEventListener('resize', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(layout); });
document.fonts?.ready.then(layout);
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
	restWeek = $('button.wk.sel')?.dataset.week ?? null;
	pin(pinned && $('button.wk[data-week="' + pinned + '"]') ? pinned : null);
	fitBar();
	layout();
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
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!card.hidden) { closeCard(); } hideWeek(); $('.headline')?.classList.add('quiet'); } });
// Escape hides the headline's tooltip until the pointer or focus comes back to a rate.
const unquiet = e => { if (e.target.closest?.('.hl-n')) { $('.headline')?.classList.remove('quiet'); } };
document.addEventListener('mouseover', unquiet);
document.addEventListener('focusin', unquiet);
// Moving between weeks keeps the panel; leaving them returns it to the default week.
document.addEventListener('mouseover', e => { const b = weekOfEl(e.target); if (b) { showWeek(b); } });
document.addEventListener('mouseout', e => { if (wkOn && weekOfEl(e.target) && !weekOfEl(e.relatedTarget) && weekOfEl(document.activeElement) !== wkOn) { clearTimeout(wkTimer); wkTimer = setTimeout(hideWeek, 150); } });
document.addEventListener('focusin', e => { const b = weekOfEl(e.target); if (b) { showWeek(b); } });
document.addEventListener('focusout', e => { if (weekOfEl(e.target) && !weekOfEl(e.relatedTarget)) { hideWeek(); } });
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
	if (weekOfEl(t)) { const w = weekOfEl(t).dataset.week; pin(w === pinned ? null : w); }
	else if (t.closest('.wf')) { e.preventDefault(); showInEvidence(t.closest('.wf').dataset.week); }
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
<noscript><style>.acc-body[hidden]{display:block}#ev-body[hidden]{display:flex;flex-direction:column;gap:32px}.detail[hidden]{display:flex}.rows.clip [data-more]{display:flex}.controls,.show-all,.acc svg{display:none}</style></noscript></head>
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
