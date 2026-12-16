/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { OUTCOMES, prCard, renderOutcomesPage, renderView, resolveRange, runUrl, splitEvidence, summarize, VIEW_SOURCE } from './outcomes-page.mjs';

const row = (outcome, extra = {}) => ({
	pr: 1, run: '10', finding: 1, title: 'A finding', severity: 'minor', trigger: 'explore', decidedBy: 'diff+model',
	reportUrl: 'https://example.com/r/index.html', skillVersion: '1.9', model: 'opus', outcome, evidence: '', paths: [], ...extra,
});
const NOW = new Date('2026-10-14T12:00:00Z');
const preview = extra => ({ title: 'Plots: <one> name', author: 'someone', state: 'merged', date: '2026-10-03T09:00:00Z', additions: 38, deletions: 12, files: 3, desc: 'Fixes the thing.', ...extra });
const render = rows => renderOutcomesPage(rows, { now: NOW });
// Visible text only (not screen-reader-only text), with tags dropped and the entities used here undone.
const text = html => html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/g, '').replace(/<div class="how-panel"[\s\S]*?<\/ol><\/div>/g, '').replace(/<div class="range-menu"[\s\S]*?<\/div><\/div>/, '').replace(/<span class="vh">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ')
	.replace(/&middot;/g, '~').replace(/&ndash;/g, '-').replace(/&divide;/g, '/').replace(/&mdash;/g, '--').replace(/&#39;/g, '\'').replace(/\s+/g, ' ');
// The markup, without the embedded rows and the script's copy of the view.
const markup = html => html.replace(/<script[\s\S]*?<\/script>/g, '');
const section = (html, id) => html.slice(html.indexOf(`id="${id}"`)).split('</section>')[0];
// Today's data from the handoff: 8 fixed in the PR, 1 fixed later, 3 not fixed (all on merged PR 1), 4 on open PR 2.
const today = [
	...[...Array(4)].map(() => row('fixed-in-pr', { severity: 'moderate' })),
	...[...Array(4)].map(() => row('fixed-in-pr')),
	row('fixed-later'),
	row('not-fixed', { severity: 'moderate', decidedBy: 'merged-no-fix' }),
	...[...Array(2)].map(() => row('not-fixed', { decidedBy: 'merged-no-fix' })),
	...[...Array(3)].map(() => row('pending', { pr: 2, severity: 'moderate', decidedBy: 'pr-open' })),
	row('pending', { pr: 2, decidedBy: 'pr-open' }),
];

test('summarize counts fixed, counted and not counted yet, after dropping duplicates', () => {
	const s = summarize([
		row('fixed-in-pr'), row('fixed-in-pr'), row('fixed-later'), row('not-fixed'),
		row('pending'), row('unclear'), row('no-paths'), row('fixed-in-pr', { dupOf: '9#1' }),
	]);
	assert.equal(s.total, 7);
	assert.equal(s.fixed, 3);
	assert.equal(s.counted, 4);
	assert.equal(s.notCounted, 3);
	assert.equal(s.counts['fixed-in-pr'], 2);
	const filed = summarize([row('fixed-in-pr'), row('filed-issue'), row('pending')]);
	assert.equal(filed.fixed, 1);
	assert.equal(filed.counted, 2);
	assert.equal(filed.notCounted, 1);
});

test('the headline counts findings fixed out of those with a known outcome, with the rate unless it is all or none, then how many were fixed before merging', () => {
	const html = render(today);
	assert.match(text(html), /Does \/explore change what lands on main\? Developers fixed 9 of 12 findings \(75%\) ?, 8 of them before merging\./);
	assert.match(html, /Developers fixed <span class="metric">9 of 12 findings \(75%\)<\/span>, 8 of them before merging\./);
	assert.match(render([row('fixed-in-pr'), row('fixed-in-pr'), row('not-fixed')]), /Developers fixed <span class="metric">2 of 3 findings \(67%\)<\/span>, all before merging\./);
	assert.match(render([row('fixed-later'), row('fixed-later'), row('not-fixed')]), /Developers fixed <span class="metric">2 of 3 findings \(67%\)<\/span>, all after merging\./);
	assert.match(render([row('fixed-in-pr'), row('fixed-in-pr'), row('pending')]), /Developers fixed <span class="metric">all 2 findings<\/span>, all before merging\./);
	assert.match(text(render([row('fixed-in-pr')])), /Developers fixed all 1 finding ?, before merging\./);
	assert.match(text(render([row('fixed-later'), row('not-fixed')])), /Developers fixed 1 of 2 findings \(50%\) ?, after merging\./);
	assert.match(render([row('not-fixed'), row('filed-issue')]), /Developers haven't fixed any of the <span class="metric">2 findings<\/span> yet\./);
	assert.match(text(render([row('pending')])), /No PRs with findings have merged yet\./);
});

test('the top row gives the date range, with the year once, and the footer gives only the update time', () => {
	const one = render([row('fixed-in-pr', { postedAt: '2026-08-18T10:00:00Z' }), row('pending', { postedAt: '2026-10-13T08:00:00Z' })]);
	assert.match(text(one.match(/<button type="button" class="range-btn"[\s\S]*?<\/button>/)[0]), /^ Aug 18 - Oct 13, 2026 $/);
	assert.match(one, /<time datetime="2026-08-18">Aug 18<\/time>/);
	const mixed = text(render([row('fixed-in-pr', { postedAt: '2025-12-20T10:00:00Z' }), row('pending', { trigger: 'auto', postedAt: '2026-01-05T08:00:00Z' })]));
	assert.match(mixed, /\/explore PR outcomes Triage outcomes Dec 20, 2025 - Jan 5, 2026 Does/);
	assert.match(mixed, /Updated Oct 14, 12:00 PM $/);
});

test('the header ends with the headline: no summary cards', () => {
	const html = render(today);
	assert.match(text(html), /before merging\. Findings by outcome/);
	assert.doesNotMatch(html, /class="cards?"|Findings fixed|PRs with fixes/);
	assert.match(text(render([row('pending')])), /No PRs with findings have merged yet\. Findings by outcome/);
});

test('the header leaves out what the handoff removed', () => {
	const t = text(render(today));
	assert.doesNotMatch(t, /Outcome report|findings across|resolved|tracked|pending|acted on|scored|can't check yet|30 days|(?<!not |aren't )counted/i);
	// The card is gone; the PR still open outcome keeps its label.
	assert.doesNotMatch(t, /Still open/);
	assert.doesNotMatch(t.slice(0, t.indexOf('Findings by outcome')), /Generated|started by/);
});

test('the bar has one linked segment per outcome present, in palette order', () => {
	const html = render([row('pending'), row('fixed-later'), row('fixed-in-pr'), row('fixed-in-pr')]);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'fixed-later', 'pending']);
	assert.match(bar, /<a class="seg o-fixed-in-pr fit" href="#evidence" data-filter="fixed" data-key="fixed-in-pr"[^>]*><span class="cnt">2<\/span><span class="lbl">Fixed in the PR<\/span><\/a>/);
	assert.doesNotMatch(bar, /width:/);
	assert.match(bar, /class="seg o-fixed-later fit"[^>]*><span class="cnt">1<\/span><span class="lbl">Fixed later<\/span>/);
	assert.match(bar, /class="seg o-pending nc fit g2"/);
	assert.doesNotMatch(bar, /title=/);
	assert.match(text(section(html, 'all-h')), /Findings by outcome \? Outcome known 3 Not counted 1/);
});

test('the row under the bar holds the hover details over a key of the segments whose label didn\'t fit', () => {
	const html = render([row('pending'), row('fixed-later'), ...[...Array(4)].map(() => row('fixed-in-pr'))]);
	assert.doesNotMatch(html, /class="legend"|\.legend/);
	assert.match(html, /<div class="under" aria-live="polite"><div class="seg-detail" data-for="fixed-in-pr" hidden>/);
	// All three fit, so the key is hidden.
	assert.match(html, /<div class="key" aria-hidden="true" hidden><span class="ks" style="grid-column:1 \/ span 2"><span class="ki" data-key="fixed-in-pr" hidden>[\s\S]*?<span class="ki" data-key="pending" hidden>/);
	// Hidden, it keeps its row, so the page doesn't move when it comes and goes.
	assert.match(html, /\.key\{grid-column:1 \/ -1;display:grid;grid-template-columns:subgrid;font-size:12px;font-weight:400;color:#6B6862\}\.key\[hidden\]\{display:grid;visibility:hidden\}/);
	assert.match(html, /\.ks\{display:flex;flex-wrap:wrap;gap:6px 16px;min-width:0\}\.ks\.r\{justify-content:flex-end\}/);
	assert.match(html, /\.key \.ki i\{flex:0 0 auto;display:inline-block;width:10px;height:10px;border-radius:2px;box-sizing:border-box;border-width:1px\}/);
	// One segment without its label isn't enough for a key either.
	assert.match(render([...[...Array(30)].map(() => row('fixed-in-pr')), row('not-fixed')]), /<div class="key" aria-hidden="true" hidden>/);
	assert.match(html, /\.under\{grid-column:1 \/ -1;display:grid;grid-template-columns:subgrid;position:relative;min-height:20px;margin-top:4px\}/);
});

test('a segment shows its label when count + label + padding fit, else the key names it: counted on the left, the rest on the right', () => {
	const html = render([...[...Array(30)].map(() => row('fixed-in-pr')), row('not-fixed'), row('pending'), row('unclear')]);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.match(bar, /class="seg o-fixed-in-pr fit"/);
	assert.match(bar, /class="seg o-not-fixed"/);
	assert.match(bar, /class="seg o-cant-tell nc"/);
	const key = html.match(/<div class="key" aria-hidden="true">([\s\S]*?)<\/div>/)[1];
	// Each side spans its own group's columns, after the 4px spacer for the not-counted one.
	assert.equal(key, '<span class="ks" style="grid-column:1 / span 2"><span class="ki" data-key="fixed-in-pr" hidden><i class="o-fixed-in-pr"></i>Fixed in the PR</span><span class="ki" data-key="not-fixed"><i class="o-not-fixed"></i>Not fixed</span></span>'
		+ '<span class="ks r" style="grid-column:4 / -1"><span class="ki" data-key="pending"><i class="o-pending"></i>PR still open</span><span class="ki" data-key="cant-tell"><i class="o-cant-tell"></i>Can\'t tell</span></span>');
	assert.match(html, /const fitBar = /);
	// Hovering an entry highlights its segment like hovering the segment; clicking it clicks the segment.
	assert.match(html, /\.bar\.big:has\(\.seg:hover,\.seg:focus-visible,\.seg\.hl\) \.seg:not\(:hover,:focus-visible,\.hl\)\{opacity:\.35\}/);
	assert.match(html, /const keySeg = /);
	assert.match(html, /document\.addEventListener\('click', e => \{ const s = keySeg\(e\.target\); if \(s\) \{ s\.click\(\); \} \}\);/);
});

test('the brackets and the bar share one grid, a column per segment sized by its count', () => {
	const html = render([row('pending'), row('fixed-later'), row('fixed-in-pr'), row('fixed-in-pr')]);
	// A 4px spacer column before the not-counted group puts the groups 10px apart; the fr columns share the rest.
	assert.match(html, /<div class="all" style="grid-template-columns:minmax\(0, 2fr\) minmax\(0, 1fr\) 4px minmax\(0, 1fr\)">/);
	assert.match(html, /<div class="bracket counted" style="grid-column:1 \/ span 2">/);
	assert.match(html, /<div class="bracket not-counted" style="grid-column:4 \/ span 1">/);
	assert.match(html, /class="seg o-pending nc fit g2" style="grid-column-start:4"/);
	assert.match(markup(render([row('pending')])), /<div class="bracket not-counted" style="grid-column:1 \/ span 1">/);
	assert.match(markup(render([row('pending')])), /style="grid-template-columns:minmax\(0, 1fr\)">/);
	assert.doesNotMatch(markup(render([row('pending')])), /class="seg[^"]* g2/);
	assert.match(html, /\.all\{display:grid;column-gap:3px;row-gap:8px\}/);
	assert.match(html, /\.brackets,\.bar\.big\{grid-column:1 \/ -1;display:grid;grid-template-columns:subgrid/);
	// Each group rounds its own outer corners.
	assert.match(html, /\.bar\.big \.seg:first-child,\.bar\.big \.seg\.g2\{border-top-left-radius:6px;border-bottom-left-radius:6px\}/);
	assert.match(html, /\.bar\.big \.seg:last-child,\.bar\.big \.seg:has\(\+\.g2\)\{border-top-right-radius:6px;border-bottom-right-radius:6px\}/);
});

test('with no known outcome the Outcome known bracket is left out', () => {
	const html = render([row('pending'), row('unclear')]);
	assert.doesNotMatch(markup(html), /class="bracket counted"/);
	assert.match(text(html), /Not counted 2/);
});

test('each bar segment has a detail to show on hover: share of known outcomes, or a bare count with none, then the label alone', () => {
	const html = render([row('pending'), row('fixed-in-pr'), row('fixed-in-pr'), row('fixed-in-pr'), row('not-fixed')]);
	const detail = html.match(/<div class="seg-detail" data-for="fixed-in-pr" hidden>[\s\S]*?<\/div><\/div>/)[0];
	assert.match(detail, /<span class="hero" style="color:#3B7D4F">75%<\/span>/);
	assert.match(text(detail), /75% Fixed in the PR A commit pushed to the PR after the run fixed it\./);
	const open = html.match(/<div class="seg-detail" data-for="pending" hidden>[\s\S]*?<\/div><\/div>/)[0];
	assert.match(open, /<span class="hero" style="color:#2B2A27">1<\/span>/);
	assert.match(text(open), /1 PR still open The PR hasn't merged or closed yet\./);
	assert.doesNotMatch(text(open), /no outcome yet|known outcome/);
	assert.match(render([row('not-fixed')]), /<span class="hero" style="color:#7D7568">100%/);
});

test('the palette is the warm one from the handoff', () => {
	const html = render([row('not-fixed')]);
	assert.match(html, /\.o-not-fixed\{background:#7D7568;color:#FFF\}/);
	assert.match(html, /\.o-fixed-in-pr\{background:#3B7D4F;color:#FFF\}/);
	assert.match(html, /\.o-filed-issue\{background:repeating-linear-gradient\(135deg,#CFC8BB 0 8px,#C5BEB0 8px 10px\);color:#2B2A27\}/);
	assert.match(html, /body\{[^}]*background:#F5F4F0/);
	assert.match(html, /main\{padding:56px 24px 96px\}/);
	assert.match(html, /\.page\{width:100%;max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:56px\}/);
	assert.match(html, /<body><main><div class="page">[\s\S]*<\/div><\/main>/);
	assert.match(html, /a:not\(\.seg\):hover\{color:#1F4D3D\}/);
	assert.match(html, /family=Source\+Serif\+4/);
});

test('By severity is the first accordion section, listing Major, Moderate and Minor with % fixed and its denominator', () => {
	const html = render(today);
	const sev = section(html, 'sev-h');
	assert.ok(html.indexOf('<div class="accordion">') < html.indexOf('id="sev-h"'));
	assert.ok(html.indexOf('id="sev-h"') < html.indexOf('id="pr-h"') && html.indexOf('id="pr-h"') < html.indexOf('id="ev-h"'));
	assert.match(text(sev), /By severity 8 moderate ~ 8 minor Severity % fixed Outcomes Major - No Major findings in this period Moderate 80% 4 of 5 4 1 3 Minor 71% 5 of 7 4 1 2 1 % fixed includes fixes made after merging\. Findings that aren't counted aren't in it\./);
	assert.match(sev, /<div class="pct"><span class="rate">80%<\/span><span class="of">4 of 5<\/span><\/div>/);
	assert.match(sev, /<span class="grow">Outcomes<\/span><\/div>/);
	assert.doesNotMatch(sev, /class="end|not counted|class="sub"/);
	const waiting = render([row('pending', { severity: 'major' }), row('unclear', { severity: 'major' })]);
	assert.match(text(section(waiting, 'sev-h')), /Major - 2 Moderate/);
	assert.match(section(waiting, 'sev-h'), /<div class="pct none" aria-label="No outcome yet">&ndash;<\/div>/);
	assert.match(html, /\.foot\{margin:12px 0 0;font-size:13px;color:#7A766F\}/);
});

test('severity and PR bars: counted outcomes flush, then one tail with the rest, on a scale shared with the section', () => {
	const sev = section(render(today), 'sev-h');
	const moderate = sev.slice(sev.indexOf('>Moderate<')).split('sev-row')[0];
	assert.match(moderate, /<div class="grow"><span class="rbar" style="width:calc\(\(100% - 6px\) \* 1 \+ 6px\)"><span class="rb-counted" style="flex:5 1 0"><span class="seg o-fixed-in-pr" style="flex:4 1 0" title="4 Fixed in the PR"><span class="c" aria-hidden="true">4<\/span><span class="vh">4 Fixed in the PR<\/span><\/span><span class="seg o-not-fixed" style="flex:1 1 0" title="1 Not fixed"><span class="c" aria-hidden="true">1<\/span><span class="vh">1 Not fixed<\/span><\/span><\/span><span class="seg rb-tail tail-rest" style="flex:3 1 0" title="3 PR still open"><span class="c" aria-hidden="true">3<\/span><span class="vh">3 PR still open<\/span><\/span><\/span><\/div>/);
	// Minor has 1 finding to Moderate's 4.
	const scaled = section(render([row('fixed-in-pr'), ...[...Array(4)].map(() => row('fixed-in-pr', { severity: 'moderate' }))]), 'sev-h');
	assert.match(scaled.slice(scaled.indexOf('>Minor<')), /class="rbar" style="width:calc\(\(100% - 6px\) \* 0\.25 \+ 0px\)"/);
	const html = render(today);
	assert.match(html, /\.rb-counted\{display:flex;gap:1px;min-width:0\}/);
	assert.match(html, /\.rb-counted\+\.rb-tail\{margin-left:6px\}/);
	assert.match(html, /@container \(width < 22px\)\{\.rbar \.c\{display:none\}\}/);
	assert.match(html, /\.tail-rest\{background:#EFECE6;color:#5A5751\}/);
	assert.match(html, /\.tail-open\{background:#F5F4F0;color:#5A5751;border:1\.5px dashed #B5B1A7\}/);
	assert.match(html, /\.tail-closed\{background:#F5F4F0;color:#7A766F;border:1px solid #C9C5BB\}/);
	assert.match(html, /\.tail-mixed\{background:#EFECE6;color:#7A766F\}/);
});

test('the tail lists what it holds on hover, and a row with nothing counted is just the tail', () => {
	const sev = section(render([row('didnt-ship'), row('pending'), row('pending'), row('unclear'), row('no-paths')]), 'sev-h');
	assert.match(sev, /<span class="rbar" style="width:calc\(\(100% - 6px\) \* 1 \+ 0px\)"><span class="seg rb-tail tail-rest" style="flex:5 1 0" title="1 not merged &middot; 2 PR still open &middot; 2 can't tell"><span class="c" aria-hidden="true">5<\/span><span class="vh">1 not merged &middot; 2 PR still open &middot; 2 can't tell<\/span><\/span><\/span>/);
	assert.doesNotMatch(sev, /rb-counted/);
});

test('a PR\'s tail takes the style of what it holds: open, all Not merged, or anything else', () => {
	const pr = section(render([
		row('fixed-in-pr', { pr: 5 }), row('pending', { pr: 5, finding: 2 }), row('didnt-ship', { pr: 5, finding: 3 }),
		row('didnt-ship', { pr: 6 }), row('didnt-ship', { pr: 6, finding: 2 }),
		row('fixed-in-pr', { pr: 7 }), row('unclear', { pr: 7, finding: 2 }),
		row('didnt-ship', { pr: 8 }), row('unclear', { pr: 8, finding: 2 }),
		row('pending', { pr: 9, origin: 'inherited' }),
	]), 'pr-h');
	assert.match(pr, /data-pr="5">[\s\S]*?rb-tail tail-open/);
	assert.match(pr, /data-pr="6">[\s\S]*?rb-tail tail-closed/);
	assert.match(pr, /data-pr="7">[\s\S]*?rb-tail tail-mixed/);
	assert.match(pr, /data-pr="8">[\s\S]*?rb-tail tail-mixed/);
	// Also on main, so bucketed as Already on main, but the PR is still open.
	assert.match(pr, /data-pr="9">[\s\S]*?rb-tail tail-open/);
	assert.doesNotMatch(pr, /tail-rest/);
});

test('By PR has a legend of the outcomes its rows show; the other row sections have none', () => {
	const html = render([row('fixed-in-pr', { pr: 5 }), row('pending', { pr: 5, finding: 2 }), row('not-fixed', { pr: 6 }), row('unclear', { pr: 6, finding: 2 })]);
	const legend = section(html, 'pr-h').match(/<ul class="pr-legend">[\s\S]*?<\/ul>/)[0];
	assert.deepEqual([...legend.matchAll(/class="lsw ([^"]+)"[^>]*><\/span>([^<]+)/g)].map(m => [m[1], m[2]]), [
		['o-fixed-in-pr', 'Fixed in the PR'], ['o-not-fixed', 'Not fixed'], ['tail-open', 'Not counted, PR still open'], ['tail-mixed', 'Not counted'],
	]);
	const shut = section(render([row('didnt-ship', { pr: 5 })]), 'pr-h').match(/<ul class="pr-legend">[\s\S]*?<\/ul>/)[0];
	assert.match(shut, /class="lsw tail-closed"[^>]*><\/span>Not counted, not merged/);
	assert.ok(section(html, 'pr-h').indexOf('class="pr-legend"') < section(html, 'pr-h').indexOf('class="rows'));
	assert.doesNotMatch(section(html, 'sev-h'), /class="pr-legend"/);
	const closed = section(render([row('fixed-later', { pr: 7 })]), 'pr-h');
	assert.doesNotMatch(closed, /tail-|o-fixed-in-pr/);
	assert.match(html, /\.pr-legend\{[^}]*font:12px 'IBM Plex Sans',sans-serif;color:#5A5751\}/);
	assert.match(html, /\.lsw\{width:12px;height:9px;/);
});

test('By PR shows 20 rows, then a button for the rest', () => {
	const many = [...Array(23)].map((_, i) => row('fixed-in-pr', { pr: 100 + i }));
	const pr = section(render(many), 'pr-h');
	assert.equal([...pr.matchAll(/class="grid-row pr"/g)].length, 23);
	assert.equal([...pr.matchAll(/class="grid-row pr" data-more/g)].length, 3);
	assert.match(pr, /<div class="rows clip">[\s\S]*<\/div><button type="button" class="show-all">Show all 23 PRs<\/button>/);
	assert.doesNotMatch(section(render(many.slice(0, 20)), 'pr-h'), /show-all|clip|data-more/);
	// The 20th row is the last one shown, so it drops its divider.
	assert.match(render(many), /\.rows\.clip>:nth-child\(20\)\{border-bottom:0\}/);
});

test('Show all stays on across range changes, and focuses the first new row rather than its link', () => {
	const script = render([row('fixed-in-pr')]).match(/<script>([\s\S]*?)<\/script>/g).join('');
	assert.match(script, /if \(allPrs\) \{ showAllPrs\(\); \}/);
	assert.match(script, /allPrs = true;\s*showAllPrs\(\);\s*\/\/[^\n]*\s*const first = \$\('#pr-body \[data-more\]'\);\s*if \(first\) \{ first\.tabIndex = -1; first\.focus\(\); \}/);
});

test('a row bar segment carries its outcome as hidden text for screen readers', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed')]);
	assert.match(section(html, 'sev-h'), /<span class="seg o-not-fixed" style="flex:1 1 0" title="1 Not fixed"><span class="c" aria-hidden="true">1<\/span><span class="vh">1 Not fixed<\/span><\/span>/);
	assert.match(html, /\.rbar \.vh\{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset\(50%\);white-space:nowrap\}/);
});

test('the severity header has its ink rule under the labels, not above', () => {
	const html = render(today);
	assert.match(section(html, 'sev-h'), /<div class="rows sev-rows">\n<div class="grid-row cols"/);
	assert.match(html, /\.cols\{padding:0 0 8px;color:#6B6862;border-bottom:1px solid #2B2A27\}/);
	assert.match(html, /\.sev-rows\{border-top:0\}/);
});

test('By severity starts collapsed however many findings there are, with the findings at each severity in its heading', () => {
	const many = render([['major', 1], ['moderate', 3], ['minor', 5]].flatMap(([severity, fixed]) => [...Array(7)].map((_, i) => row(i < fixed ? 'fixed-in-pr' : 'not-fixed', { severity }))));
	for (const html of [render(today), many]) {
		assert.match(html, /<h2 id="sev-h"><button type="button" class="acc" aria-expanded="false" aria-controls="sev-body">/);
		assert.match(html, /<div class="acc-body" id="sev-body" hidden>/);
	}
	assert.match(text(section(many, 'sev-h')), /By severity 7 major ~ 7 moderate ~ 7 minor Severity/);
	// Counts every finding, including the ones with no outcome yet, and skips a severity with none.
	assert.match(text(section(render(today), 'sev-h')), /By severity 8 moderate ~ 8 minor Severity/);
});

test('the last row of each list drops its hairline, so the divider under it is the only line', () => {
	assert.match(render(today), /\.rows>:last-child\{border-bottom:0\}/);
});

test('By PR and Evidence start collapsed behind a heading button, the PR run most recently first and the newest PR on ties', () => {
	const at = postedAt => ({ postedAt });
	const html = render([row('fixed-in-pr', { pr: 5, ...at('2026-10-12T00:00:00Z') }), row('pending', { pr: 7, ...at('2026-10-01T00:00:00Z') }), row('not-fixed', { pr: 7, finding: 2, ...at('2026-10-02T00:00:00Z') }), row('not-fixed', { pr: 9, ...at('2026-10-02T00:00:00Z') })]);
	assert.match(html, /<h2 id="pr-h"><button type="button" class="acc" aria-expanded="false" aria-controls="pr-body">/);
	assert.match(html, /<div class="acc-body" id="pr-body" hidden>/);
	assert.match(html, /aria-controls="ev-body">/);
	assert.match(html, /id="ev-body" hidden>/);
	const by = section(html, 'pr-h');
	assert.match(text(by), /By PR 3 PRs ~ 1 with fixes/);
	assert.match(text(by), /#5 1 finding 1 #9 1 finding 1 #7 2 findings 1 1/);
	assert.doesNotMatch(by, /class="end/);
	assert.match(text(section(html, 'ev-h')), /> Evidence 4 findings All 4/);
});

test('evidence lists each group like By PR: the newest run first, then the newest PR, then the report\'s finding order', () => {
	const f = (pr, finding, postedAt) => row('not-fixed', { pr, finding, postedAt, title: `PR ${pr} finding ${finding}` });
	const html = render([f(5, 1, '2026-10-01T00:00:00Z'), f(7, 2, '2026-10-12T00:00:00Z'), f(9, 1, '2026-10-02T00:00:00Z'), f(7, 1, '2026-10-12T00:00:00Z'), f(8, 1, '2026-10-02T00:00:00Z')]);
	const order = [...text(section(html, 'ev-h')).matchAll(/PR (\d+) finding (\d+)/g)].map(m => `${m[1]}#${m[2]}`);
	assert.deepEqual(order, ['7#1', '7#2', '9#1', '8#1', '5#1']);
});

test('didn\'t ship is its own group, first of the not counted, left out of the % fixed', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed'), row('didnt-ship', { decidedBy: 'dropped' }), row('pending')]);
	assert.match(text(section(html, 'all-h')), /Findings by outcome \? Outcome known 2 Not counted 2/);
	assert.match(text(section(html, 'ev-h')), /All 4 Fixed 1 Not fixed 1 Not merged 1 PR still open 1 Expand all/);
	assert.match(html, /<div class="group" data-group="didnt-ship">/);
	assert.match(html, /\.o-didnt-ship\{background:#F5F4F0;color:#5A5751;border:1px solid #C9C5BB\}/);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'not-fixed', 'didnt-ship', 'pending']);
	assert.match(text(html), /1 Not merged The code this finding was about never reached main: the PR closed, or merged without it\./);
});

test('won\'t fix is its own group, counted in the % fixed but never as a fix', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed'), row('wont-fix', { decidedBy: 'issue-not-planned' }), row('didnt-ship', { decidedBy: 'dropped' }), row('pending')]);
	assert.match(text(section(html, 'all-h')), /Findings by outcome \? Outcome known 3 Not counted 2/);
	assert.match(text(section(html, 'ev-h')), /All 5 Fixed 1 Won't fix 1 Not fixed 1 Not merged 1 PR still open 1 Expand all/);
	assert.match(html, /<div class="group" data-group="wont-fix">/);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'wont-fix', 'not-fixed', 'didnt-ship', 'pending']);
	assert.match(text(html), /Developers fixed 1 of 3 findings \(33%\)/);
	assert.match(text(section(html, 'ev-h')), /Won't fix 1 Its issue was closed as not planned\. .*Decided by Its issue was closed as not planned/);
});

test('a finding that also happened on main is its own group, left out of the % fixed unless the PR fixed it', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed'), row('not-fixed', { origin: 'inherited', title: 'Also on main' }), row('fixed-later', { origin: 'inherited', title: 'Fixed elsewhere' }), row('not-fixed', { origin: 'introduced' }), row('pending')]);
	assert.match(text(html), /Developers fixed 1 of 3 findings \(33%\)/);
	assert.match(text(section(html, 'all-h')), /Findings by outcome \? Outcome known 3 Not counted 3/);
	assert.match(text(section(html, 'ev-h')), /All 6 Fixed 1 Not fixed 2 PR still open 1 Already on main 2 Expand all/);
	assert.match(html, /<div class="group" data-group="on-main">/);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'not-fixed', 'pending', 'on-main']);
	assert.match(text(section(html, 'ev-h')), /Already on main 2 The bug was on main before this PR\. .*Outcome Not fixed .*Outcome Fixed later/);
});

test('a finding that reproduces on main is Already on main, not counted, and last in the bar, the filters and the groups', () => {
	const html = render([row('not-fixed', { origin: 'inherited', title: 'Old bug' }), row('didnt-ship', { decidedBy: 'dropped' }), row('pending'), row('unclear'), row('no-paths'), row('wont-fix'), row('fixed-in-pr')]);
	const s = summarize([row('not-fixed', { origin: 'inherited' }), row('not-fixed')]);
	assert.equal(s.counts['on-main'], 1);
	assert.equal(s.counted, 1);
	assert.equal(s.notCounted, 1);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'wont-fix', 'didnt-ship', 'pending', 'cant-tell', 'on-main']);
	assert.deepEqual([...markup(html).matchAll(/class="filter" data-filter="([a-z-]+)"/g)].map(m => m[1]), ['all', 'fixed', 'wont-fix', 'didnt-ship', 'open', 'cant-tell', 'on-main']);
	assert.deepEqual([...markup(html).matchAll(/<div class="group" data-group="([a-z-]+)">/g)].map(m => m[1]).slice(-1), ['on-main']);
	assert.match(text(html), /1 Already on main The bug was already on main before this PR, so the PR didn't cause it\./);
});

test('not counted styles: only PR still open is dashed, Already on main is the lightest fill, and nothing is dotted', () => {
	const css = render([row('not-fixed')]).match(/<style>([\s\S]*?)<\/style>/)[1];
	assert.match(css, /\.o-didnt-ship\{background:#F5F4F0;color:#5A5751;border:1px solid #C9C5BB\}/);
	assert.match(css, /\.o-cant-tell\{background:#E6E2D9;color:#7A766F\}/);
	// Their counts in the big bar are lighter than the counted ones'.
	assert.match(css, /\.bar\.big \.seg\.nc\{font-weight:500\}/);
	assert.match(css, /\.o-pending\{background:#F5F4F0;color:#5A5751;border:1\.5px dashed #B5B1A7\}/);
	assert.match(css, /\.o-unclear\{background:#E6E2D9;color:#5A5751\}/);
	assert.match(css, /\.o-no-paths\{background:#E6E2D9;color:#5A5751\}/);
	assert.match(css, /\.o-on-main\{background:#EFECE6;color:#7A766F\}/);
	assert.equal(css.match(/\.o-[\w-]+\{[^}]*dashed/g).length, 1);
	assert.doesNotMatch(css, /border[^;}]*dotted/);
	// Swatches keep the fill, with a 1px outline.
	assert.match(css, /i\[class\^=o-\]\{[^}]*border-width:1px\}/);
});

test('a 1-finding segment shows only its count with no padding, so the 3px gaps on both sides stay visible', () => {
	const html = render([...[...Array(9)].map(() => row('fixed-in-pr')), row('unclear'), ...[...Array(9)].map(() => row('not-fixed', { origin: 'inherited' }))]);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.match(bar, /<a class="seg o-cant-tell nc g2" [^>]*data-key="cant-tell"[^>]*><span class="cnt">1<\/span><span class="lbl">Can't tell<\/span><\/a>/);
	assert.match(bar, /<a class="seg o-on-main nc fit" [^>]*data-key="on-main"/);
	assert.match(html, /\.bar\.big \.seg\{border-radius:0;gap:10px;padding:0;/);
	assert.match(html, /\.bar\.big \.seg\.fit\{justify-content:flex-start;padding:0 12px\}/);
	assert.match(html, /\.bar\.big \.seg:not\(\.fit\) \.lbl\{position:absolute;visibility:hidden\}/);
	assert.match(html, /\.all\{display:grid;column-gap:3px;/);
});

test('the PR card is placed from its own link: below it, or directly above it near the bottom of the viewport', () => {
	const html = render([row('fixed-in-pr')]);
	assert.match(html, /const r = a\.getBoundingClientRect\(\);/);
	assert.match(html, /card\.style\.top = scrollY \+ \(above \? r\.top - 8 - card\.offsetHeight : r\.bottom \+ 8\) \+ 'px';/);
});

test('a finding already on main shows what became of it on its row: its issue, fixed later, or won\'t fix', () => {
	const html = render([
		row('filed-issue', { origin: 'inherited', title: 'Tracked', issue: { number: 17200, url: 'https://github.com/posit-dev/positron/issues/17200', state: 'open' } }),
		row('fixed-later', { origin: 'inherited', title: 'Fixed elsewhere' }),
		row('wont-fix', { origin: 'inherited', title: 'Left alone' }),
		row('not-fixed', { origin: 'inherited', title: 'Untracked' }),
		row('filed-issue', { title: 'Counted' }),
	]);
	const notes = [...markup(html).matchAll(/<span class="title"><span class="t" title="[^"]*">([^<]+)<\/span>(?:<span class="why">([^<]+)<\/span>)?/g)].map(m => [m[1], m[2] ?? null]);
	assert.deepEqual(notes.sort(), [['Counted', null], ['Fixed elsewhere', 'Fixed later'], ['Left alone', 'Won\'t fix'], ['Tracked', 'Issue #17200'], ['Untracked', null]]);
});

test('a finding\'s title stays on one line with its pills, cut short with ..., and wraps once the row is open', () => {
	const html = render([row('not-fixed', { title: 'A "quoted" title' })]);
	assert.match(html, /<span class="t" title="A &quot;quoted&quot; title">/);
	assert.match(html, /\.title \.t\{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
	assert.match(html, /\.row\[aria-expanded="true"\] \.title \.t\{white-space:normal\}/);
});

test('a finding already on main that the PR fixed counts as fixed in the PR, tagged on its row', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed'), row('fixed-in-pr', { origin: 'inherited', title: 'Old bug' })]);
	assert.match(text(html), /Developers fixed 2 of 3 findings \(67%\)/);
	assert.doesNotMatch(html, /data-group="on-main"/);
	assert.match(text(section(html, 'ev-h')), /Fixed in the PR 2 .*Old bug Already on main/);
	assert.doesNotMatch(text(section(html, 'ev-h')), /A finding Already on main/);
});

test('a fix that didn\'t hold counts like any finding and is tagged on its row', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed', { origin: 'target', title: 'Still listed' }), row('not-fixed', { origin: 'inherited' })]);
	assert.match(text(html), /Developers fixed 1 of 2 findings \(50%\)/);
	assert.match(text(section(html, 'ev-h')), /Not fixed 1 .*Still listed Fix didn't hold/);
	assert.match(text(section(html, 'ev-h')), /Already on main 1/);
});

test('the ? opens how each finding is checked, in decideOutcome\'s order, and is kept across range changes', () => {
	const html = render(today);
	assert.match(html, /<h2 id="all-h">Findings by outcome<\/h2><button type="button" class="how" aria-expanded="false" aria-controls="how" aria-label="How outcomes are counted"/);
	const panel = html.match(/<div class="how-panel" id="how" hidden>[\s\S]*?<\/ol><\/div>/)[0];
	const steps = [...panel.matchAll(/<li><span class="step">(\d)<\/span><span class="outs">(.*?)<\/span><\/span><span>/g)].map(m => `${m[1]} ${m[2].replace(/<[^>]+>/g, ' ').trim().replace(/\s+/g, ' ')}`);
	assert.deepEqual(steps, ['1 Already on main', '2 PR still open', '3 Fixed in the PR', '4 Fixed later', '5 Filed as issue', '6 Won\'t fix', '7 Not merged', '8 Unclear No files named', '9 Not fixed']);
	assert.doesNotMatch(panel, /Outcomes can move later/);
	assert.match(html, /let howOpen = false;/);
	assert.match(html, /setHow\(howOpen\);/);
});

test('a didn\'t-ship row says why', () => {
	const html = render([row('didnt-ship', { pr: 3, decidedBy: 'closed-unmerged' }), row('didnt-ship', { pr: 4, finding: 2, decidedBy: 'dropped' })]);
	assert.match(text(section(html, 'ev-h')), /Not merged 2 The code it was about never reached main\. A finding Change dropped #4 .*Decided by PR merged without the change .*A finding PR closed #3 .*Decided by PR closed without merging/);
	assert.match(html, /<span class="why">PR closed<\/span>/);
	assert.match(html, /\.why\{flex:none;white-space:nowrap;font-size:12px;font-weight:400;color:#6B6862;background:#ECE9E2;padding:2px 8px;border-radius:999px\}/);
});

test('the evidence filters leave out empty groups, and findings are grouped in palette order', () => {
	const html = render(today);
	const ev = text(section(html, 'ev-h'));
	assert.match(ev, /All 16 Fixed 9 Not fixed 3 PR still open 4 Expand all/);
	assert.doesNotMatch(text(section(render([row('fixed-in-pr')]), 'ev-h')), /Not fixed 0|PR still open 0|Can't tell 0/);
	assert.match(ev, /Fixed in the PR 8 Fixed by a later commit on the PR\. .*Fixed later 1 Fixed on main after merging\. .*Not fixed 3 Merged without a fix\. .*PR still open 4 Waiting for the PR to merge or close\./);
	// One Can't tell group and filter; each finding still says which it was.
	const unsure = render([row('unclear'), row('no-paths', { finding: 2 })]);
	assert.match(text(section(unsure, 'ev-h')), /All 2 Can't tell 2 Expand all Can't tell 2 Couldn't tell from the diff, or no files named\. /);
	assert.match(unsure, /<span class="why">Unclear<\/span>/);
	assert.match(unsure, /<span class="why">No files named<\/span>/);
	assert.match(unsure, /<dt>Outcome<\/dt><dd>No files named<\/dd>/);
	assert.match(unsure, /<ol class="how-steps"[\s\S]*?<i class="o-unclear" aria-hidden="true"><\/i>Unclear<\/span><span><i class="o-no-paths" aria-hidden="true"><\/i>No files named/);
	assert.match(html, /\.brief\{font-size:13px;color:#7A766F\}/);
	const filed = render([row('fixed-in-pr'), row('filed-issue'), row('not-fixed'), row('pending')]);
	assert.match(text(section(filed, 'ev-h')), /All 4 Fixed 1 Filed as issue 1 Not fixed 1 PR still open 1 Expand all/);
	assert.match(filed, /data-filter="filed" aria-pressed="false">Filed as issue 1</);
	assert.match(filed, /<div class="group" data-group="filed">/);
	assert.match(text(section(filed, 'ev-h')), /Fixed in the PR 1 .*Filed as issue 1 Tracked in an issue, not fixed yet\. .*Not fixed 1 Merged without a fix\./);
});

test('filed as issue sits between fixed later and not fixed, counted but not fixed, with an ink hero', () => {
	const html = render([row('not-fixed'), row('filed-issue'), row('fixed-later'), row('fixed-in-pr')]);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'fixed-later', 'filed-issue', 'not-fixed']);
	assert.match(bar, /data-filter="filed" data-key="filed-issue"/);
	const detail = html.match(/<div class="seg-detail" data-for="filed-issue" hidden>[\s\S]*?<\/div><\/div>/)[0];
	assert.match(detail, /<span class="hero" style="color:#2B2A27">25%<\/span>/);
	assert.match(text(detail), /25% Filed as issue An issue matching/);
	assert.match(text(html), /Developers fixed 2 of 4 findings \(50%\) ?, 1 of them before merging\./);
	assert.match(text(html), /25% Fixed later Fixed on main after the merge, or its issue was closed as completed\./);
});

test('a finding with an issue shows it as a linked chip with its state, else the issue from its evidence', () => {
	const html = render([row('filed-issue', { decidedBy: 'issue+model', evidence: 'issue #16290: same', issue: { number: 16290, url: 'https://github.com/posit-dev/positron/issues/16290', state: 'open' } })]);
	assert.match(html, /<dt>Issue<\/dt><dd><a class="chip" href="https:\/\/github.com\/posit-dev\/positron\/issues\/16290">#16290 &middot; open<\/a><\/dd>/);
	assert.match(text(html), /Decided by A matching issue, confirmed by the model/);
	assert.match(text(render([row('fixed-later', { decidedBy: 'issue-closed', issue: { number: 7, url: 'https://github.com/posit-dev/positron/issues/7', state: 'closed as completed' } })])), /Decided by Its issue was closed as completed .*Issue #7 ~ closed as completed/);
	assert.match(render([row('filed-issue', { evidence: 'issue #12: same' })]), /<dt>Issue<\/dt><dd><a class="chip" href="https:\/\/github.com\/posit-dev\/positron\/issues\/12">#12<\/a>/);
	assert.doesNotMatch(markup(render([row('filed-issue', { issue: { number: 3, url: 'javascript:alert(1)', state: 'open' } })])), /javascript:/);
	assert.doesNotMatch(render([row('fixed-in-pr')]), /<dt>Issue/);
});

test('splitEvidence takes the source off the front: commits, issue, or none', () => {
	assert.deepEqual(splitEvidence('pr a15cdab1c1,73456c1fcd: fixes it'), { where: 'pr', commits: ['a15cdab1c1', '73456c1fcd'], issue: null, text: 'fixes it' });
	assert.deepEqual(splitEvidence('pr (whole) abc1234: yes'), { where: 'pr', commits: ['abc1234'], issue: null, text: 'yes' });
	assert.deepEqual(splitEvidence('pr (rebased, whole): no change: here'), { where: 'pr', commits: [], issue: null, text: 'no change: here' });
	assert.deepEqual(splitEvidence('main 9abcdef: later'), { where: 'main', commits: ['9abcdef'], issue: null, text: 'later' });
	assert.deepEqual(splitEvidence('issue #16290: same'), { where: 'issue', commits: [], issue: 16290, text: 'same' });
	assert.deepEqual(splitEvidence('the cause names no file'), { where: null, commits: [], issue: null, text: 'the cause names no file' });
});

test('an expanded finding shows its evidence, commits as chips, files, run and links', () => {
	const html = render([row('fixed-in-pr', { pr: 16556, run: '37', finding: 2, paths: ['src/a.ts'], evidence: 'pr abc1234: drops `<b>` now' })]);
	assert.match(html, /<div class="finding" id="f1"><button type="button" class="row" aria-expanded="false" aria-controls="d1"><span class="title">/);
	assert.doesNotMatch(html, /class="num"/);
	assert.match(html, /\.link\{flex:0 0 72px;font-size:12px;color:#6B6862;text-decoration:underline dotted #C9C5BB;text-underline-offset:3px\}/);
	assert.match(html, /\.sev\{flex:0 0 72px;font-size:12px;color:#7A766F\}/);
	assert.match(html, /\.detail\{margin:0 0 20px;padding:4px 0 4px 16px;border-left:2px solid #E4E1D9;display:flex;flex-direction:column;gap:12px\}/);
	assert.match(html, /<p class="ev">drops <code>&lt;b&gt;<\/code> now<\/p>/);
	assert.match(html, /<dt>Commits on the PR<\/dt><dd><a class="chip" href="https:\/\/github.com\/posit-dev\/positron\/commit\/abc1234">abc1234<\/a><\/dd>/);
	assert.match(html, /<dt>Files<\/dt><dd><code class="chip">src\/a.ts<\/code><\/dd>/);
	assert.match(text(html), /Decided by The diff, read by the model/);
	assert.match(text(html), /Run 37#2 ~ started by \/explore ~ skill 1\.9 ~ opus/);
	assert.match(html, /<a href="https:\/\/example.com\/r\/index.html#f2">Open report<\/a>/);
	assert.match(html, /<a href="https:\/\/github.com\/posit-dev\/positron\/pull\/16556" data-pr="16556">Open PR<\/a>/);
	assert.match(text(render([row('not-fixed', { decidedBy: 'merged-no-fix' })])), /Decided by Merged with no fix found/);
});

test('a finding without paths or a source prefix has no Files or Commits line', () => {
	const html = render([row('no-paths', { decidedBy: 'none', evidence: 'the cause names no file' })]);
	assert.doesNotMatch(html, /<dt>Files<\/dt>/);
	assert.doesNotMatch(html, /<dt>Commits/);
	assert.match(text(html), /Decided by --/);
});

test('a possible duplicate is counted and tagged; a sure duplicate appears nowhere, not even as a footer count', () => {
	const html = render([row('fixed-in-pr', { dupMaybe: '9#1' }), row('fixed-in-pr', { title: 'Hidden twin', dupOf: '9#2' })]);
	assert.match(html, /<span class="maybe">Possible duplicate<\/span>/);
	assert.ok(!markup(html).includes('Hidden twin'));
	assert.match(text(html), /All 1 /);
	assert.doesNotMatch(text(html), /uplicates? (of|were|left)|removed/);
});

test('the top row has only the page switch and the date range; the footer has the build time, linked to the run', () => {
	const html = renderOutcomesPage(today, { now: NOW, runUrl: 'https://github.com/o/r/actions/runs/42' });
	const top = html.slice(html.indexOf('<div class="top">')).split('<div class="head">')[0];
	assert.match(top, /^<div class="top"><nav class="switch" aria-label="Report"><span class="cmd">\/explore<\/span><span class="pages"><a aria-current="page" href="https:\/\/connect\.posit\.it\/explore-outcomes\/">PR outcomes<\/a><a class="switch-link" href="https:\/\/connect\.posit\.it\/explore-triage\/">Triage outcomes<\/a><\/span><\/nav><span class="range">/);
	assert.doesNotMatch(top, /Updated|started/);
	assert.match(html, /<footer>Updated <a class="quiet" href="https:\/\/github\.com\/o\/r\/actions\/runs\/42" title="Open the workflow run that built this report"><time datetime="2026-10-14T12:00:00\.000Z">Oct 14, 12:00 PM<\/time><\/a><\/footer>\s*<\/div><\/main>/);
	assert.match(renderOutcomesPage([], { now: new Date('2026-10-14T09:05:00Z') }), />Updated <a [^>]*><time datetime="2026-10-14T09:05:00\.000Z">Oct 14, 9:05 AM<\/time>/);
	assert.match(renderOutcomesPage([], { now: new Date('2026-10-15T00:30:00Z') }), />Oct 15, 12:30 AM<\/time>/);
	assert.match(html, /\.range\{position:relative;margin-left:auto\}/);
	assert.match(html, /\.range-menu\{position:absolute;top:38px;right:-6px;/);
	assert.match(html, /footer\{margin-top:-24px;font-size:13px;color:#7A766F\}/);
	assert.match(html, /footer a\.quiet\{color:inherit;text-decoration:none\}footer a\.quiet:hover\{color:#2F6B55;text-decoration:underline;text-underline-offset:3px\}/);
	assert.doesNotMatch(text(html), /Generated/);
});

test('a finding filed as an issue links to that issue on the triage page', () => {
	const html = render([row('filed-issue', { issue: { number: 16645, url: 'https://github.com/posit-dev/positron/issues/16645', state: 'open' } }), row('not-fixed', { evidence: 'issue #16646: no fix' })]);
	assert.match(html, /<a href="https:\/\/connect\.posit\.it\/explore-triage\/\?issue=16645">See its triage<\/a>/);
	assert.doesNotMatch(html, /issue=16646/);
});

test('runUrl: the Actions run when built there, else the workflow page', () => {
	const workflow = 'https://github.com/posit-dev/positron-builds/actions/workflows/explore-outcomes.yml';
	assert.equal(runUrl({ GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '42' }), 'https://github.com/o/r/actions/runs/42');
	assert.equal(runUrl({}), workflow);
	assert.equal(runUrl({ GITHUB_REPOSITORY: 'o/r' }), workflow);
	assert.ok(render([]).includes(`href="${workflow}"`));
});

test('titles are escaped and a report URL that is not http(s) is not linked', () => {
	const html = markup(render([row('pending', { title: '<img src=x onerror=alert(1)>', reportUrl: 'javascript:alert(1)' })]));
	assert.ok(!html.includes('<img src=x'));
	assert.ok(!html.includes('javascript:'));
});

const at = (outcome, postedAt, extra = {}) => row(outcome, { postedAt: `${postedAt}T10:00:00Z`, ...extra });
const spread = [at('fixed-in-pr', '2026-10-13'), at('not-fixed', '2026-10-01'), at('pending', '2026-08-20', { pr: 2 }), at('fixed-later', '2025-12-20', { pr: 3 })];

test('resolveRange: presets end on the generated date, all time spans the runs, custom is swapped, anything else is 30 days', () => {
	const dates = ['2025-12-20', '2026-08-20', '2026-10-13'];
	assert.deepEqual(resolveRange('7d', dates, '2026-10-14'), { key: '7d', from: '2026-10-08', to: '2026-10-14' });
	assert.deepEqual(resolveRange('30d', dates, '2026-10-14'), { key: '30d', from: '2026-09-15', to: '2026-10-14' });
	assert.deepEqual(resolveRange('90d', dates, '2026-10-14'), { key: '90d', from: '2026-07-17', to: '2026-10-14' });
	assert.deepEqual(resolveRange('all', dates, '2026-10-14'), { key: 'all', from: '2025-12-20', to: '2026-10-13' });
	assert.deepEqual(resolveRange('2026-09-30..2026-09-01', dates, '2026-10-14'), { key: 'custom', from: '2026-09-01', to: '2026-09-30' });
	for (const bad of [null, '', 'week', '2026-13-01..2026-09-01', '2026-09-01..', '2026-02-30..2026-03-01']) {
		assert.deepEqual(resolveRange(bad, dates, '2026-10-14'), { key: '30d', from: '2026-09-15', to: '2026-10-14' }, String(bad));
	}
});

test('the range filters findings by run date and everything recalculates', () => {
	const view = renderView(spread, { now: '2026-10-14', range: resolveRange('30d', [], '2026-10-14') });
	const t = text(view.head + view.body);
	assert.match(t, /Developers fixed 1 of 2 findings \(50%\) ?, before merging\./);
	assert.match(t, /All 2 Fixed 1 Not fixed 1 Expand all/);
	assert.doesNotMatch(t, /PR still open \d|Fixed later \d/);
	assert.match(text(view.label), /^ ?Sep 15 - Oct 14, 2026 ?$/);
	const all = renderView(spread, { now: '2026-10-14', range: resolveRange('all', spread.map(r => r.postedAt.slice(0, 10)), '2026-10-14') });
	assert.match(text(all.body), /All 4 /);
	assert.match(text(all.label), /Dec 20, 2025 - Oct 13, 2026/);
});

test('an empty range says so and leaves out the sections', () => {
	const view = renderView(spread, { now: '2026-10-14', range: resolveRange('2026-09-02..2026-09-10', [], '2026-10-14') });
	assert.match(text(view.head), /Does \/explore change what lands on main\? No \/explore findings in this date range\./);
	assert.doesNotMatch(view.head, /class="cards"/);
	assert.doesNotMatch(view.body, /Findings by outcome|By severity|By PR|Evidence/);
});

test('the browser renders the same view as the server from the shipped source', () => {
	const ctx = vm.createContext({});
	vm.runInContext(`${VIEW_SOURCE}; globalThis.renderView = renderView; globalThis.resolveRange = resolveRange;`, ctx);
	const dates = spread.map(r => r.postedAt.slice(0, 10));
	const rows = [...spread, row('filed-issue', { postedAt: '2026-10-02T00:00:00Z', issue: { number: 4, url: 'https://github.com/posit-dev/positron/issues/4', state: 'open' } }), row('no-paths', { postedAt: '2026-10-03T00:00:00Z', severity: 'major', dupMaybe: '1#1' })];
	for (const key of ['7d', '30d', 'all', '2026-08-01..2026-10-02']) {
		const range = resolveRange(key, dates, '2026-10-14');
		assert.deepEqual(JSON.parse(JSON.stringify(ctx.resolveRange(key, dates, '2026-10-14'))), range);
		assert.deepEqual(JSON.parse(JSON.stringify(ctx.renderView(rows, { now: '2026-10-14', range }))), renderView(rows, { now: '2026-10-14', range }), key);
	}
});

test('the page renders all time with an inert picker, and embeds the rows where a title cannot close the script', () => {
	const html = render([...spread, at('pending', '2026-10-10', { title: '</script><img src=x>' })]);
	assert.match(html, /<button type="button" class="range-btn" aria-haspopup="menu" aria-expanded="false" aria-label="Date range: Dec 20, 2025 &ndash; Oct 13, 2026" disabled>/);
	assert.match(text(section(html, 'ev-h')), /All 5 /);
	const data = html.match(/<script id="rows" type="application\/json">([\s\S]*?)<\/script>/)[1];
	assert.ok(!data.includes('<'));
	assert.equal(JSON.parse(data).rows.length, 5);
	assert.equal(JSON.parse(data).now, '2026-10-14');
	assert.match(html, /<div class="range-menu" role="menu" aria-label="Date range" hidden>/);
	assert.deepEqual([...html.matchAll(/role="menuitemradio" data-range="([^"]+)"/g)].map(m => m[1]), ['7d', '30d', '90d', 'all', 'custom']);
	assert.match(html, /<input id="range-from" type="date" min="2025-12-20" max="2026-10-14">/);
});

test('the detail covers the row under the bar, key included, and hangs into the gap below, so nothing moves', () => {
	const html = render(today);
	assert.match(html, /\.under\{grid-column:1 \/ -1;display:grid;grid-template-columns:subgrid;position:relative;min-height:20px;margin-top:4px\}/);
	assert.match(html, /\.seg-detail\{position:absolute;top:0;bottom:0;left:0;right:0;/);
	assert.match(html, /\.hero\{[^}]*font-size:44px/);
});


test('the page embeds one PR preview per PR, not one per finding', () => {
	const html = render([row('fixed-in-pr', { pr: 7, prPreview: preview() }), row('not-fixed', { pr: 7, prPreview: preview() }), row('pending', { pr: 8 })]);
	const data = JSON.parse(html.match(/<script id="rows" type="application\/json">([\s\S]*?)<\/script>/)[1]);
	assert.deepEqual(Object.keys(data.prs), ['7']);
	assert.equal(data.prs[7].title, 'Plots: <one> name');
	assert.ok(data.rows.every(r => !('prPreview' in r)));
});

test('the page leaves out the model replies saved on each row', () => {
	const html = render([row('not-fixed', { replies: { abc: 'no. Not this change.' } })]);
	const data = JSON.parse(html.match(/<script id="rows" type="application\/json">([\s\S]*?)<\/script>/)[1]);
	assert.ok(data.rows.every(r => !('replies' in r)));
});

test('every PR link is marked for the card, and the page has one hidden card', () => {
	const html = markup(render([row('fixed-in-pr', { pr: 7 })]));
	assert.match(html, /<a class="name mono" href="https:\/\/github.com\/posit-dev\/positron\/pull\/7" data-pr="7">#7<\/a>/);
	assert.match(html, /<span class="mono link" data-pr="7">#7<\/span>/);
	assert.match(html, /<a href="https:\/\/github.com\/posit-dev\/positron\/pull\/7" data-pr="7">Open PR<\/a>/);
	assert.match(html, /<div class="pr-card" id="pr-card" role="tooltip" hidden><\/div>/);
});

test('the PR card shows state and date, title, author, size and the description', () => {
	assert.equal(text(prCard(7, preview({ title: 'Plots: one name' }))).trim(), 'Merged Oct 3, 2026 #7 Plots: one name @someone ~ +38 &minus;12 ~ 3 files Fixes the thing.');
	assert.match(prCard(7, preview()), /Plots: &lt;one&gt; name/);
	assert.match(prCard(7, preview()), /<span class="pill merged">/);
	assert.match(text(prCard(8, preview({ state: 'open', date: '2026-10-01T10:00:00Z' }))), /^ ?Open opened Oct 1, 2026 #8/);
	assert.match(text(prCard(9, preview({ state: 'closed' }))), /^ ?Closed Oct 3, 2026 #9/);
	assert.match(prCard(10, preview({ state: 'draft' })), /<span class="pill draft">Draft<\/span>opened Oct 3, 2026/);
	assert.match(text(prCard(7, preview({ files: 1, desc: '' }))), /~ 1 file $/);
	assert.ok(!prCard(7, preview({ desc: '' })).includes('<p>'));
});

test('PR card pills: tinted in GitHub state colours, with no dot or border', () => {
	const css = render([row('fixed-in-pr')]).match(/<style>([\s\S]*?)<\/style>/)[1];
	assert.match(css, /\.pill\{padding:2px 9px;border-radius:999px;font-size:12px;font-weight:500\}/);
	assert.match(css, /\.pill\.merged\{background:#EFE9F8;color:#5E3FA3\}/);
	assert.match(css, /\.pill\.open\{background:#E6F0E8;color:#2F6B42\}/);
	assert.match(css, /\.pill\.draft\{background:#ECE9E2;color:#5A5751\}/);
	assert.match(css, /\.pill\.closed\{background:#F5E6E2;color:#8A3F31\}/);
	assert.doesNotMatch(css, /\.pill[^{]*\{[^}]*border:|\.pill i\b/);
	assert.ok(!prCard(7, preview()).includes('<i>'));
});

test('a finding on a draft PR is still PR still open', () => {
	const html = render([row('pending', { decidedBy: 'pr-open', prPreview: preview({ state: 'draft' }) })]);
	assert.match(text(section(html, 'all-h')), /Not counted 1/);
	assert.match(html, /data-key="pending"/);
});

test('every outcome set by hand in finding-overrides.json is one the page shows, with a reason', () => {
	const overrides = JSON.parse(readFileSync(new URL('./finding-overrides.json', import.meta.url), 'utf8'));
	const known = new Set(OUTCOMES.map(o => o.key));
	for (const [key, entry] of Object.entries(overrides)) {
		assert.ok(entry.why, `${key} has no why`);
		if (entry.outcome !== undefined) {
			assert.ok(known.has(entry.outcome), `${key} sets unknown outcome ${entry.outcome}`);
		}
	}
});
