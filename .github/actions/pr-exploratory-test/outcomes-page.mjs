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
import { accordion, barColumns, barKey, day, fitsLabel, FONTS, footer, inlineJson, inlineScript, PAGES, rangeText, resolveRange, rowBar, runUrl, SHARED_CONSTS, SHARED_VIEW, SHELL_CSS, SHELL_SCRIPT, topRow } from './explore-pages.mjs';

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

/** A severity or PR row's bar, `max` being the section's largest row: counted outcomes flush, then one tail for the rest, styled `tailCls`. */
function splitBar(rows, max, tailCls = 'tail-rest') {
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
	const metric = s.fixed === s.counted ? `all ${s.counted} ${noun}` : `${s.fixed} of ${s.counted} ${noun} (${pct(s.fixed, s.counted)})`;
	// "all" only reads right when more than one finding was fixed.
	const all = s.fixed === 1 ? '' : 'all ';
	const when = inPr === s.fixed ? `${all}before merging` : inPr ? `${inPr} of them before merging` : `${all}after merging`;
	const headline = !s.total ? 'No /explore findings in this date range.'
		: !s.counted ? 'No PRs with findings have merged yet.'
			: s.fixed ? `Developers fixed <span class="metric">${metric}</span>, ${when}.`
				: `Developers haven't fixed any of the <span class="metric">${s.counted} ${noun}</span> yet.`;
	return `<div class="lede"><h1>Does /explore change what lands on main?</h1><p class="headline">${headline}</p></div>`;
}

function allBar(s) {
	// Brackets and segments share the grid's columns, one per segment, so the brackets line up with the bar.
	const present = SHOWN.filter(o => s.counts[o.key]);
	const k = present.filter(isCounted).length;
	const columns = barColumns(present.map(o => s.counts[o.key]), k);
	const brackets = [
		k ? `<div class="bracket counted" style="grid-column:1 / span ${k}"><b>Outcome known</b><span>${s.counted}</span></div>` : '',
		k < present.length ? `<div class="bracket not-counted" style="grid-column:${k ? k + 2 : 1} / span ${present.length - k}"><b>Not counted</b><span>${s.notCounted}</span></div>` : '',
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

function severityRows(own) {
	const per = Object.keys(SEVERITY_LABEL).map(key => {
		const list = own.filter(r => r.severity === key);
		return { label: SEVERITY_LABEL[key], list, s: summarize(list) };
	});
	const max = Math.max(...per.map(p => p.s.total));
	const rows = per.map(({ label, list, s }) => {
		const rate = s.counted ? `<div class="pct"><span class="rate">${pct(s.fixed, s.counted)}</span><span class="of">${s.fixed} of ${s.counted}</span></div>`
			: '<div class="pct none" aria-label="No outcome yet">&ndash;</div>';
		return `<div class="grid-row sev-row"><div class="name">${label}</div>${rate}${s.total ? splitBar(list, max) : `<div class="grow empty">No ${label} findings in this period</div>`}</div>`;
	}).join('\n');
	// Every finding, like the other sections' counts.
	const summary = per.filter(p => p.s.total).map(p => `${p.s.total} ${p.label.toLowerCase()}`).join(SEP);
	return accordion('sev', 'By severity', summary, `<div class="rows sev-rows">
<div class="grid-row cols" aria-hidden="true"><span class="name">Severity</span><span class="pct">% fixed</span><span class="grow">Outcomes</span></div>
${rows}
</div>
<p class="foot">% fixed includes fixes made after merging. Findings that aren't counted aren't in it.</p>`);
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
	const names = [['tail-open', 'Not counted, PR still open'], ['tail-closed', 'Not counted, not merged'], ['tail-mixed', 'Not counted']];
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
	return `<div class="finding" id="f${n}"><button type="button" class="row" aria-expanded="false" aria-controls="d${n}">`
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
	const controls = `<div class="controls"><div role="group" aria-label="Filter by outcome">${filters}</div><button type="button" class="toggle-all">Expand all</button></div>`;
	return accordion('ev', 'Evidence', plural(s.total, 'finding'), `${controls}\n${groups}`, ' id="evidence"');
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
	const body = s.total ? [allBar(s), `<div class="accordion">\n${severityRows(own)}\n${prRows(own)}\n${evidence(own, s)}\n</div>`] : [];
	return { label: rangeText(range), head: header(s), body: body.join('\n') };
}

const runDates = rows => rows.map(r => r.postedAt?.slice(0, 10)).filter(Boolean).sort();

// The browser's copy of the view, so it renders the same markup as the server.
const VIEW_FNS = { escapeHtml, safeUrl, ...SHARED_VIEW, pct, codeSpans, plural, isFixed, isCounted, onMainFixedInPr, bucketOf, summarize, splitEvidence, segments, lower, prTail, splitBar, header, allBar, howPanel, severityRows, prRows, prLegend, onMainNote, findingRow, evidence, renderView, prCard };
export const VIEW_SOURCE = [
	...Object.entries({ ...SHARED_CONSTS, SEVERITY_LABEL, OUTCOMES, SHOWN_AS, SHOWN, FILTERS, DECIDED_BY, SHIP_REASON, STEPS, TRIGGER, HERO_COLOR, INK, SEP, PR_ROWS, PR_STATE }).map(([k, v]) => `const ${k} = ${JSON.stringify(v)};`),
	...Object.entries(VIEW_FNS).map(([k, f]) => `const ${k} = ${f};`),
].join('\n');

const CSS = `
.small{font-size:13px;color:#5A5751}
.bracket.not-counted{justify-content:flex-end}
.bracket.counted{border-bottom:1px solid #5A5751}
.bracket.not-counted{border-bottom:1px solid #C9C5BB}.bracket.not-counted b{color:#5A5751}
.tail-rest{background:#EFECE6;color:#5A5751}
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
.group[hidden],.detail[hidden]{display:none}
.rows{display:flex;flex-direction:column;border-top:1px solid #2B2A27}
.grid-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 24px;padding:12px 0;box-sizing:border-box;border-bottom:1px solid #E4E1D9}
.grid-row .name{flex:0 0 120px}.grid-row .pct{flex:0 0 160px}.grid-row .grow{flex:1 1 280px;min-width:0}
.rows>:last-child{border-bottom:0}
.cols{padding:0 0 8px;color:#6B6862;border-bottom:1px solid #2B2A27}
.sev-rows{border-top:0}
.sev-row{min-height:56px}.sev-row .name{font-size:16px;font-weight:600}
.sev-row .pct{display:flex;align-items:baseline;gap:8px}.sev-row .rate{font-size:18px;font-weight:600;line-height:1;color:#2B2A27;font-variant-numeric:tabular-nums}.of{font-size:13px;color:#6B6862}
.sev-row .pct.none{font-size:18px;line-height:1;font-weight:400;color:#B5B1A7}
.empty{font-size:13px;color:#7A766F}
.pr{min-height:56px}.pr .name{font-size:14px;font-weight:500}
#ev-body:not([hidden]){display:flex;flex-direction:column;gap:32px}
.controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px}
.controls [role=group]{display:flex;flex-wrap:wrap;gap:6px}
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
const filter = key => {
	$$('.filter').forEach(b => b.setAttribute('aria-pressed', b.dataset.filter === key));
	$$('.group').forEach(g => { g.hidden = key !== 'all' && g.dataset.group !== key; });
};
const setHow = open => { howOpen = open; const b = $('.how'); if (b) { b.setAttribute('aria-expanded', open); $('#how').hidden = !open; } };
const show = key => { $$('.seg-detail').forEach(d => { d.hidden = d.dataset.for !== key; }); };
const showAllPrs = () => { $('#pr-body .rows')?.classList.remove('clip'); $('#pr-body .show-all')?.remove(); };
const apply = (param, write) => {
	const range = resolveRange(param, dates, data.now);
	const view = renderView(data.rows, { range });
	closeCard();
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
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !card.hidden) { closeCard(); } });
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
	else if (seg(e)) { toggle($('#ev-h .acc'), true); filter(seg(e).dataset.filter); }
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
