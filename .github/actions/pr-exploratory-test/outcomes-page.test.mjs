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
// The headline's counts, from the tooltip on its overall rate.
const headCounts = html => html.match(/id="hl-all">(\d+) of (\d+) findings with known outcomes</)?.slice(1).map(Number);
// Visible text only (not screen-reader-only text), with tags dropped and the entities used here undone.
const text = html => html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/g, '').replace(/<div class="how-panel"[\s\S]*?<\/ol><\/div>/g, '').replace(/<div class="range-menu"[\s\S]*?<\/div><\/div>/, '').replace(/<button type="button" class="week-chip"[\s\S]*?<\/button>/g, '').replace(/<p class="ev-none" hidden>[^<]*<\/p>/g, '').replace(/<span class="vh">[^<]*<\/span>/g, '').replace(/<span class="hl-tip"[^>]*>[^<]*<\/span>/g, '').replace(/<span class="am off">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ')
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

test('the headline gives the share of findings fixed before merging, and of major and moderate ones, with the counts in tooltips', () => {
	const html = render(today);
	assert.match(text(html), /Does \/explore change what lands on main\? Developers fixed 67% of findings before merging, and 80% of major and moderate ones\./);
	assert.match(html, /Developers fixed <span class="hl-n" tabindex="0" aria-describedby="hl-all">67%<span class="hl-tip" role="tooltip" id="hl-all">8 of 12 findings with known outcomes<\/span><\/span> of findings before merging, and <span class="hl-n" tabindex="0" aria-describedby="hl-mm">80%<span class="hl-tip" role="tooltip" id="hl-mm">4 of 5 major and moderate findings with known outcomes<\/span><\/span> of major and moderate ones\./);
	assert.doesNotMatch(html.match(/<p class="headline">.*?<\/p>/)[0], /after merging/);
	// With no major or moderate finding known, the sentence stops after the overall rate.
	assert.match(text(render([row('fixed-later', { severity: 'minor' }), row('not-fixed', { severity: 'minor' }), row('pending', { severity: 'major' })])), /Developers fixed 0% of findings before merging\./);
	assert.deepEqual(headCounts(render([row('fixed-in-pr'), row('pending')])), [1, 1]);
	assert.match(text(render([row('pending')])), /No PRs with findings have merged yet\./);
	const css = render([row('fixed-in-pr')]);
	assert.match(css, /\.hl-n\{position:relative;font-weight:600;text-decoration:underline dotted 1\.5px #B5B1A7;text-underline-offset:5px;cursor:help\}/);
	assert.match(css, /\.hl-n:hover \.hl-tip,\.hl-n:focus-visible \.hl-tip\{display:block\}\.headline\.quiet \.hl-n \.hl-tip\{display:none\}/);
	// Escape hides it until the pointer or focus comes back.
	assert.match(css, /hideWeek\(\); \$\('\.headline'\)\?\.classList\.add\('quiet'\);/);
	assert.match(css, /const unquiet = e => \{ if \(e\.target\.closest\?\.\('\.hl-n'\)\) \{ \$\('\.headline'\)\?\.classList\.remove\('quiet'\); \} \};/);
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
	assert.match(text(html), /of major and moderate ones\. By outcome/);
	assert.doesNotMatch(html, /class="cards?"|Findings fixed|PRs with fixes/);
	assert.match(text(render([row('pending')])), /No PRs with findings have merged yet\. By outcome/);
});

test('the header leaves out what the handoff removed', () => {
	const t = text(render(today));
	assert.doesNotMatch(t, /Outcome report|findings across|resolved|tracked|pending|acted on|scored|can't check yet|30 days|(?<!not |aren't |are )counted/i);
	// The card is gone; the PR open outcome keeps its label.
	assert.doesNotMatch(t, /Still open/);
	assert.doesNotMatch(t.slice(0, t.indexOf('By outcome')), /Generated|started by/);
});

test('the bar has one linked segment per outcome present, in palette order', () => {
	const html = render([row('pending'), row('fixed-later'), row('fixed-in-pr'), row('fixed-in-pr')]);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'fixed-later', 'pending']);
	assert.match(bar, /<a class="seg o-fixed-in-pr fit" href="#evidence" data-filter="fixed" data-key="fixed-in-pr"[^>]*><span class="cnt">2<\/span><span class="lbl">Fixed before merge<\/span><\/a>/);
	assert.doesNotMatch(bar, /width:/);
	assert.match(bar, /class="seg o-fixed-later fit"[^>]*><span class="cnt">1<\/span><span class="lbl">Fixed after merge<\/span>/);
	assert.match(bar, /class="seg o-pending nc fit g2"/);
	assert.doesNotMatch(bar, /title=/);
	assert.match(text(section(html, 'out-h')), /^ ?id="out-h"> By outcome 3 fixed ~ 0 filed as issues ~ 0 not fixed ~ 1 excluded Known outcomes 3 Excluded from fix rate 1 /);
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
	assert.equal(key, '<span class="ks" style="grid-column:1 / span 2"><span class="ki" data-key="fixed-in-pr" hidden><i class="o-fixed-in-pr"></i>Fixed before merge</span><span class="ki" data-key="not-fixed"><i class="o-not-fixed"></i>Not fixed</span></span>'
		+ '<span class="ks r" style="grid-column:4 / -1"><span class="ki" data-key="pending"><i class="o-pending"></i>PR open</span><span class="ki" data-key="cant-tell"><i class="o-cant-tell"></i>Undetermined</span></span>');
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
	assert.match(text(html), /Excluded from fix rate 2/);
});

test('each bar segment has a detail to show on hover: share of known outcomes, or a bare count with none, then the label alone', () => {
	const html = render([row('pending'), row('fixed-in-pr'), row('fixed-in-pr'), row('fixed-in-pr'), row('not-fixed')]);
	const detail = html.match(/<div class="seg-detail" data-for="fixed-in-pr" hidden>[\s\S]*?<\/div><\/div>/)[0];
	assert.match(detail, /<span class="hero" style="color:#3B7D4F">75%<\/span>/);
	assert.match(text(detail), /75% Fixed before merge A commit pushed to the PR after the run fixed it\./);
	const open = html.match(/<div class="seg-detail" data-for="pending" hidden>[\s\S]*?<\/div><\/div>/)[0];
	assert.match(open, /<span class="hero" style="color:#2B2A27">1<\/span>/);
	assert.match(text(open), /1 PR open The PR hasn't merged or closed yet\./);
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

test('By severity follows By outcome: fixed before merging out of known outcomes per severity, then fixed after merge and how many are excluded', () => {
	const html = render(today);
	const sev = section(html, 'sev-h');
	assert.ok(html.indexOf('<div class="accordion">') < html.indexOf('id="out-h"'));
	assert.ok(html.indexOf('id="out-h"') < html.indexOf('id="sev-h"') && html.indexOf('id="sev-h"') < html.indexOf('id="ver-h"') && html.indexOf('id="ver-h"') < html.indexOf('id="pr-h"') && html.indexOf('id="pr-h"') < html.indexOf('id="ev-h"'));
	assert.match(text(sev), /By severity 8 moderate ~ 8 minor Developers fixed 4 of 5 major and moderate findings \(80%\) before merging\. Severity Fixed before merging Count Rate Fixed after merge Excluded Major - 0 0 Moderate 4 of 5 80% 0 3 Minor 4 of 7 57% 1 1 $/);
	assert.match(sev, /<div class="tr" role="row"><span role="cell" class="sname"><i class="sdot moderate" aria-hidden="true"><\/i><span class="slb">Moderate<\/span><\/span><span role="cell"><span class="rate"><i style="width:80%"><\/i><\/span><\/span><span role="cell" class="num"><b>4 of 5<\/b><\/span><span role="cell" class="num rt">80%<\/span><span role="cell" class="num rt">0<\/span><span role="cell" class="num exn">3<\/span><\/div>/);
	// A severity with no known outcomes: a faded dot and a dash.
	assert.match(sev, /<i class="sdot major none" aria-hidden="true"><\/i>[\s\S]*?<span class="rate off"><\/span><\/span><span role="cell" class="num"><span class="dash">&ndash;<\/span>/);
	assert.doesNotMatch(sev, /class="foot"/);
	assert.match(text(section(render([row('pending', { severity: 'major' })]), 'sev-h')), /No major or moderate findings have a known outcome yet\./);
	assert.match(html, /\.sg \.tr\{grid-template-columns:112px minmax\(160px,1fr\) 84px 60px 160px 92px\}/);
});

test('a fix-rate bar fills to its own rate on an equal-width track, and hides with none known', () => {
	const sev = section(render(today), 'sev-h');
	assert.match(sev, /<span class="rate"><i style="width:80%"><\/i><\/span>/);
	assert.match(sev, /<span class="rate"><i style="width:57\.1%"><\/i><\/span>/);
	assert.match(sev, /<span class="rate off"><\/span>/);
	assert.match(render(today), /\.rate\{display:block;height:6px;border-radius:3px;background:#DCD8CE;overflow:hidden\}\.rate i\{display:block;height:100%;background:#3B7D4F\}\.rate\.off\{visibility:hidden\}/);
});

test('a PR bar: counted outcomes flush, then one tail with the rest that lists what it holds on hover', () => {
	const pr = section(render([...[...Array(4)].map(() => row('fixed-in-pr')), row('not-fixed'), ...[...Array(3)].map(() => row('pending'))]), 'pr-h');
	assert.match(pr, /<div class="prr"><a class="name mono" href="https:\/\/github.com\/posit-dev\/positron\/pull\/1" data-pr="1">#1<\/a><span class="nf">8 findings<\/span><div class="grow"><span class="rbar" style="width:calc\(\(100% - 6px\) \* 1 \+ 6px\)"><span class="rb-counted" style="flex:5 1 0"><span class="seg o-fixed-in-pr" style="flex:4 1 0" title="4 Fixed before merge"><span class="c" aria-hidden="true">4<\/span><span class="vh">4 Fixed before merge<\/span><\/span><span class="seg o-not-fixed" style="flex:1 1 0" title="1 Not fixed">[\s\S]*?<\/span><\/span><span class="seg rb-tail tail-open" style="flex:3 1 0" title="3 PR open">/);
	const tail = section(render([row('didnt-ship'), row('pending'), row('pending'), row('unclear'), row('no-paths')]), 'pr-h');
	assert.match(tail, /<span class="rbar" style="width:calc\(\(100% - 6px\) \* 1 \+ 0px\)"><span class="seg rb-tail tail-open" style="flex:5 1 0" title="1 not merged &middot; 2 PR open &middot; 2 undetermined"><span class="c" aria-hidden="true">5<\/span><span class="vh">1 not merged &middot; 2 PR open &middot; 2 undetermined<\/span><\/span><\/span>/);
	assert.doesNotMatch(tail, /rb-counted/);
	const html = render(today);
	assert.match(html, /\.rb-counted\{display:flex;gap:1px;min-width:0\}/);
	assert.match(html, /\.rb-counted\+\.rb-tail\{margin-left:6px\}/);
	assert.match(html, /@container \(width < 22px\)\{\.rbar \.c\{display:none\}\}/);
	assert.match(html, /\.tail-open\{background:#F5F4F0;color:#5A5751;border:1\.5px dashed #B5B1A7\}/);
	assert.match(html, /\.tail-ex\{background:#E6E2D9;color:#7A766F\}/);
	assert.doesNotMatch(html, /tail-rest|tail-closed|tail-mixed/);
	assert.match(html, /\.prr\{/);
});

test('a PR\'s tail is dashed while the PR is open, else plain grey', () => {
	const pr = section(render([
		row('fixed-in-pr', { pr: 5 }), row('pending', { pr: 5, finding: 2 }), row('didnt-ship', { pr: 5, finding: 3 }),
		row('didnt-ship', { pr: 6 }), row('didnt-ship', { pr: 6, finding: 2 }),
		row('fixed-in-pr', { pr: 7 }), row('unclear', { pr: 7, finding: 2 }),
		row('pending', { pr: 9, origin: 'inherited' }),
	]), 'pr-h');
	assert.match(pr, /data-pr="5">[\s\S]*?rb-tail tail-open/);
	assert.match(pr, /data-pr="6">[\s\S]*?rb-tail tail-ex/);
	assert.match(pr, /data-pr="7">[\s\S]*?rb-tail tail-ex/);
	// Also on main, so bucketed as Already on main, but the PR is still open.
	assert.match(pr, /data-pr="9">[\s\S]*?rb-tail tail-open/);
});

test('By PR has one fixed legend above its rows, with Won\'t fix only when a bar shows it; the other sections have none', () => {
	const legend = html => section(html, 'pr-h').match(/<ul class="pr-legend" aria-hidden="true">[\s\S]*?<\/ul>/)[0];
	const items = html => [...legend(html).matchAll(/class="lsw ([^"]+)"[^>]*><\/span>([^<]+)/g)].map(m => [m[1], m[2]]);
	const html = render([row('fixed-in-pr', { pr: 5 }), row('pending', { pr: 5, finding: 2 }), row('not-fixed', { pr: 6 }), row('unclear', { pr: 6, finding: 2 })]);
	const fixed = [['o-fixed-in-pr', 'Fixed before merge'], ['o-fixed-later', 'Fixed after merge'], ['o-filed-issue', 'Filed as issue'], ['o-not-fixed', 'Not fixed'], ['tail-open', 'PR open'], ['tail-ex', 'Excluded']];
	assert.deepEqual(items(html), fixed);
	assert.deepEqual(items(render([row('didnt-ship', { pr: 5 })])), fixed);
	assert.deepEqual(items(render([row('wont-fix')])).map(([, l]) => l), ['Fixed before merge', 'Fixed after merge', 'Filed as issue', 'Won\'t fix', 'Not fixed', 'PR open', 'Excluded']);
	assert.ok(section(html, 'pr-h').indexOf('class="pr-legend"') < section(html, 'pr-h').indexOf('class="rows'));
	assert.doesNotMatch(section(html, 'sev-h'), /class="pr-legend"/);
	// No column headers, and a legend that stays in view while the rows scroll.
	assert.doesNotMatch(section(html, 'pr-h'), /class="tr th"/);
	assert.match(html, /\.pr-legend\{position:sticky;top:0;[^}]*font:12px 'IBM Plex Sans',sans-serif;color:#6B6862\}/);
	assert.match(html, /\.lsw\{width:10px;height:10px;/);
});

test('By PR shows 20 rows, then a button for the rest', () => {
	const many = [...Array(23)].map((_, i) => row('fixed-in-pr', { pr: 100 + i }));
	const pr = section(render(many), 'pr-h');
	assert.equal([...pr.matchAll(/<div class="prr"/g)].length, 23);
	assert.equal([...pr.matchAll(/<div class="prr" data-more/g)].length, 3);
	assert.match(pr, /<div class="rows prs clip">[\s\S]*<\/div><button type="button" class="show-all">Show all 23 PRs<\/button>/);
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
	assert.match(section(html, 'pr-h'), /<span class="seg o-not-fixed" style="flex:1 1 0" title="1 Not fixed"><span class="c" aria-hidden="true">1<\/span><span class="vh">1 Not fixed<\/span><\/span>/);
	assert.match(html, /\.rbar \.vh\{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset\(50%\);white-space:nowrap\}/);
});

test('the severity and version tables share one style: uppercase column headers over a light rule, and 46px rows', () => {
	const html = render(today);
	assert.match(section(html, 'sev-h'), /<div class="tg sg" role="table" aria-label="Fixed before merging by severity"><div class="tr th" role="row"><span role="columnheader">Severity<\/span>/);
	assert.match(section(html, 'ver-h'), /<div class="tg vg" role="table" aria-label="Fixed before merging by skill version"><div class="tr th" role="row"><span role="columnheader">Version<\/span>/);
	assert.match(html, /\.bracket b,\.tr\.th\{font-size:12\.5px;font-weight:600;letter-spacing:0\.06em;text-transform:uppercase;color:#6B6862\}/);
	assert.match(html, /\.tr\{display:grid;column-gap:20px;align-items:center;min-height:46px;border-bottom:1px solid #ECE9E2;/);
	assert.match(html, /\.tr\.th\{min-height:0;padding-bottom:8px;border-bottom-color:#E2DED5\}/);
});

test('By severity starts collapsed however many findings there are, with the findings at each severity in its heading', () => {
	const many = render([['major', 1], ['moderate', 3], ['minor', 5]].flatMap(([severity, fixed]) => [...Array(7)].map((_, i) => row(i < fixed ? 'fixed-in-pr' : 'not-fixed', { severity }))));
	for (const html of [render(today), many]) {
		assert.match(html, /<h2 id="sev-h"><button type="button" class="acc" aria-expanded="false" aria-controls="sev-body">/);
		assert.match(html, /<div class="acc-body" id="sev-body" hidden>/);
	}
	assert.match(text(section(many, 'sev-h')), /By severity 7 major ~ 7 moderate ~ 7 minor Developers fixed 4 of 14 major and moderate findings \(29%\) before merging\./);
	// Counts every finding, including the ones with no outcome yet, and skips a severity with none.
	assert.match(text(section(render(today), 'sev-h')), /By severity 8 moderate ~ 8 minor Developers/);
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
	assert.match(text(section(html, 'out-h')), / Known outcomes 2 Excluded from fix rate 2 /);
	assert.match(text(section(html, 'ev-h')), /All 4 Fixed 1 Not fixed 1 Not merged 1 PR open 1 Expand all/);
	assert.match(html, /<div class="group" data-group="didnt-ship">/);
	assert.match(html, /\.o-didnt-ship\{background:#F5F4F0;color:#5A5751;border:1px solid #C9C5BB\}/);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'not-fixed', 'didnt-ship', 'pending']);
	assert.match(text(html), /1 Not merged The code this finding was about never reached main: the PR closed, or merged without it\./);
});

test('won\'t fix is its own group, counted in the % fixed but never as a fix', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed'), row('wont-fix', { decidedBy: 'issue-not-planned' }), row('didnt-ship', { decidedBy: 'dropped' }), row('pending')]);
	assert.match(text(section(html, 'out-h')), / Known outcomes 3 Excluded from fix rate 2 /);
	assert.match(text(section(html, 'ev-h')), /All 5 Fixed 1 Won't fix 1 Not fixed 1 Not merged 1 PR open 1 Expand all/);
	assert.match(html, /<div class="group" data-group="wont-fix">/);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'wont-fix', 'not-fixed', 'didnt-ship', 'pending']);
	assert.deepEqual(headCounts(html), [1, 3]);
	assert.match(text(section(html, 'ev-h')), /Won't fix 1 Its issue was closed as not planned\. .*Decided by Its issue was closed as not planned/);
});

test('a finding that also happened on main is its own group, left out of the % fixed unless the PR fixed it', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed'), row('not-fixed', { origin: 'inherited', title: 'Also on main' }), row('fixed-later', { origin: 'inherited', title: 'Fixed elsewhere' }), row('not-fixed', { origin: 'introduced' }), row('pending')]);
	assert.deepEqual(headCounts(html), [1, 3]);
	assert.match(text(section(html, 'out-h')), / Known outcomes 3 Excluded from fix rate 3 /);
	assert.match(text(section(html, 'ev-h')), /All 6 Fixed 1 Not fixed 2 PR open 1 Already on main 2 Expand all/);
	assert.match(html, /<div class="group" data-group="on-main">/);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'not-fixed', 'pending', 'on-main']);
	assert.match(text(section(html, 'ev-h')), /Already on main 2 The bug was on main before this PR\. .*Outcome Not fixed .*Outcome Fixed after merge/);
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
	assert.match(bar, /<a class="seg o-cant-tell nc g2" [^>]*data-key="cant-tell"[^>]*><span class="cnt">1<\/span><span class="lbl">Undetermined<\/span><\/a>/);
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
	assert.deepEqual(notes.sort(), [['Counted', null], ['Fixed elsewhere', 'Fixed after merge'], ['Left alone', 'Won\'t fix'], ['Tracked', 'Issue #17200'], ['Untracked', null]]);
});

test('a finding\'s title stays on one line with its pills, cut short with ..., and wraps once the row is open', () => {
	const html = render([row('not-fixed', { title: 'A "quoted" title' })]);
	assert.match(html, /<span class="t" title="A &quot;quoted&quot; title">/);
	assert.match(html, /\.title \.t\{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
	assert.match(html, /\.row\[aria-expanded="true"\] \.title \.t\{white-space:normal\}/);
});

test('a finding already on main that the PR fixed counts as fixed in the PR, tagged on its row', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed'), row('fixed-in-pr', { origin: 'inherited', title: 'Old bug' })]);
	assert.deepEqual(headCounts(html), [2, 3]);
	assert.doesNotMatch(html, /data-group="on-main"/);
	assert.match(text(section(html, 'ev-h')), /Fixed before merge 2 .*Old bug Already on main/);
	assert.doesNotMatch(text(section(html, 'ev-h')), /A finding Already on main/);
});

test('a fix that didn\'t hold counts like any finding and is tagged on its row', () => {
	const html = render([row('fixed-in-pr'), row('not-fixed', { origin: 'target', title: 'Still listed' }), row('not-fixed', { origin: 'inherited' })]);
	assert.deepEqual(headCounts(html), [1, 2]);
	assert.match(text(section(html, 'ev-h')), /Not fixed 1 .*Still listed Fix didn't hold/);
	assert.match(text(section(html, 'ev-h')), /Already on main 1/);
});

test('By outcome has no explainer: no ? row and no tooltip', () => {
	const html = render(today);
	assert.match(html, /<h2 id="out-h"><button type="button" class="acc" aria-expanded="false" aria-controls="out-body"><span>By outcome<span class="count">/);
	assert.doesNotMatch(html, /class="how"|class="how-panel"|how-steps|setHow|class="info"|class="tip"|How outcomes are counted/);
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
	assert.match(ev, /All 16 Fixed 9 Not fixed 3 PR open 4 Expand all/);
	assert.doesNotMatch(text(section(render([row('fixed-in-pr')]), 'ev-h')), /Not fixed 0|PR open 0|Undetermined 0/);
	assert.match(ev, /Fixed before merge 8 Fixed by a later commit on the PR\. .*Fixed after merge 1 Fixed on main after merging\. .*Not fixed 3 Merged without a fix\. .*PR open 4 Waiting for the PR to merge or close\./);
	// One Undetermined group and filter; each finding still says which it was.
	const unsure = render([row('unclear'), row('no-paths', { finding: 2 })]);
	assert.match(text(section(unsure, 'ev-h')), /All 2 Undetermined 2 Expand all Undetermined 2 Couldn't tell from the diff, or no files named\. /);
	assert.match(unsure, /<span class="why">Unclear<\/span>/);
	assert.match(unsure, /<span class="why">No files named<\/span>/);
	assert.match(unsure, /<dt>Outcome<\/dt><dd>No files named<\/dd>/);
	assert.match(html, /\.brief\{font-size:13px;color:#7A766F\}/);
	const filed = render([row('fixed-in-pr'), row('filed-issue'), row('not-fixed'), row('pending')]);
	assert.match(text(section(filed, 'ev-h')), /All 4 Fixed 1 Filed as issue 1 Not fixed 1 PR open 1 Expand all/);
	assert.match(filed, /data-filter="filed" aria-pressed="false">Filed as issue 1</);
	assert.match(filed, /<div class="group" data-group="filed">/);
	assert.match(text(section(filed, 'ev-h')), /Fixed before merge 1 .*Filed as issue 1 Tracked in an issue, not fixed yet\. .*Not fixed 1 Merged without a fix\./);
});

test('filed as issue sits between fixed later and not fixed, counted but not fixed, with an ink hero', () => {
	const html = render([row('not-fixed'), row('filed-issue'), row('fixed-later'), row('fixed-in-pr')]);
	const bar = html.match(/<div class="bar big">([\s\S]*?)<\/div>/)[1];
	assert.deepEqual([...bar.matchAll(/class="seg o-([a-z-]+)[ "]/g)].map(m => m[1]), ['fixed-in-pr', 'fixed-later', 'filed-issue', 'not-fixed']);
	assert.match(bar, /data-filter="filed" data-key="filed-issue"/);
	const detail = html.match(/<div class="seg-detail" data-for="filed-issue" hidden>[\s\S]*?<\/div><\/div>/)[0];
	assert.match(detail, /<span class="hero" style="color:#2B2A27">25%<\/span>/);
	assert.match(text(detail), /25% Filed as issue An issue matching/);
	assert.deepEqual(headCounts(html), [1, 4]);
	assert.match(text(html), /25% Fixed after merge Fixed on main after the merge, or its issue was closed as completed\./);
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
	assert.doesNotMatch(section(html, 'ev-h'), /class="num"/);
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

// Five weeks over two skill versions: v1.8 for two weeks, a week with no runs, then v1.9, whose last week is still settling.
const weekly = [
	at('fixed-in-pr', '2026-09-08', { skillVersion: '1.8', severity: 'major', run: '1' }), at('fixed-in-pr', '2026-09-08', { skillVersion: '1.8', run: '1' }), at('not-fixed', '2026-09-09', { skillVersion: '1.8', severity: 'major', run: '2', pr: 2 }),
	at('fixed-in-pr', '2026-09-15', { skillVersion: '1.8', run: '3', pr: 3 }), at('fixed-later', '2026-09-16', { skillVersion: '1.8', run: '3', pr: 3 }), at('didnt-ship', '2026-09-16', { skillVersion: '1.8', run: '3', pr: 3 }),
	...[...Array(3)].map(() => at('fixed-in-pr', '2026-09-29', { severity: 'moderate', run: '4', pr: 4 })), at('not-fixed', '2026-09-30', { run: '4', pr: 4 }),
	at('fixed-in-pr', '2026-10-06', { run: '5', pr: 5 }), ...[...Array(3)].map(() => at('pending', '2026-10-07', { run: '6', pr: 6, severity: 'moderate' })), at('unclear', '2026-10-08', { run: '6', pr: 6 }),
];
const readout = (html, week) => html.match(new RegExp(`<div class="wr" id="wr-${week}"[\\s\\S]*?</div></div></div>`))[0];
const weeklyView = key => renderView(weekly, { now: '2026-10-14', range: resolveRange(key, weekly.map(r => r.postedAt.slice(0, 10)), '2026-10-14') });

test('Effectiveness over time comes first: a week per column with its known findings under the date, and a dot for each week with any', () => {
	const { body } = weeklyView('all');
	const trend = section(body, 'trend-h');
	assert.ok(body.indexOf('id="trend-h"') < body.indexOf('id="out-h"'));
	assert.match(text(trend), /Effectiveness over time % fixed before merging ~ Sep 7 - Oct 5 100% 50% 0%/);
	// From the first week with a finding; the week with no runs stays as an empty column.
	assert.deepEqual([...trend.matchAll(/<span class="wd">([^<]+)<\/span><span class="wn">([^<]+)<\/span>/g)].map(m => `${m[1]}: ${m[2]}`), ['Sep 7: 3 findings', 'Sep 14: 2 findings', 'Sep 21: 0 findings', 'Sep 28: 4 findings', 'Oct 5: 1 finding']);
	assert.match(trend, /<div class="wk none" style="left:40%;width:20%">/);
	assert.match(trend, /<button type="button" class="wk" style="left:0%;width:20%" data-week="2026-09-07" aria-label="Week of Sep 7: 67% fixed before merging, 2 of 3" aria-pressed="false" aria-describedby="wr-2026-09-07"><span class="dot" style="top:82\.67px;--r:6\.53px"><\/span><span class="guide" style="top:97\.2px;height:102\.8px"><\/span>/);
	assert.match(trend, /<div class="gl base" style="top:200px"><\/div>/);
	assert.doesNotMatch(trend, /trend-note|extends before/);
	// With nothing hovered, the panel's week is marked on the chart: a bigger dot, a bold date and the guide.
	assert.deepEqual([...trend.matchAll(/class="wk sel"[^>]*data-week="([\d-]+)"/g)].map(m => m[1]), ['2026-09-28']);
	const html = render(today);
	assert.match(html, /\.wk\.on \.dot,\.plot:not\(\.has-on\) \.wk\.sel \.dot\{--d:calc\(2 \* var\(--r\) \+ 2px\)\}/);
	assert.match(html, /\.plot:not\(\.pinned\) \.wk\.on \.wd,\.plot:not\(\.has-on\) \.wk\.sel \.wd\{font-weight:600;color:#2B2A27\}/);
	assert.match(html, /\.plot:not\(\.pinned\) \.wk\.on \.guide,\.plot:not\(\.has-on\) \.wk\.sel \.guide\{display:block\}/);
	// Pinned, its dot grows 2px; hovering others neither moves the readout nor fades the dots.
	assert.match(html, /\.plot\.pinned \.wk\.sel \.dot\{--d:calc\(2 \* var\(--r\) \+ 4px\)\}/);
	assert.match(html, /plot\?\.classList\.toggle\('has-on', !pinned && !!wkOn\);\n\treadWeek\(pinned \? null : wkOn\?\.dataset\.week \?\? null\);/);
	// No dated finding, no chart.
	assert.doesNotMatch(markup(render(today)), /id="trend-h"/);
});

test('the trend joins every week with a % into one line across version changes, with no version marks, and marks settling weeks', () => {
	const trend = section(weeklyView('all').body, 'trend-h');
	assert.doesNotMatch(trend, /class="vb"|class="v[lr]"/);
	// Sep 7 to Sep 14, and Sep 28 to Oct 5 (dashed into the settling week); nothing across the empty week.
	assert.deepEqual([...trend.matchAll(/<line class="([^"]+)" x1="([\d.]+)"[^>]*x2="([\d.]+)"/g)].map(m => `${m[1]} ${m[2]}-${m[3]}`), ['ln 0.5-1.5', 'ln settle 3.5-4.5']);
	// Oct 5 has 3 findings on open PRs, so its dot is hollow under a band.
	assert.match(trend, /<div class="band" style="left:80%;width:20%"><span>PRs still open<\/span><\/div>/);
	assert.match(trend, /data-week="2026-10-05"[^>]*><span class="dot open"/);
	assert.equal([...trend.matchAll(/class="dot open"/g)].length, 1);
	// Dots grow with the week's known findings, 3.5px to 7px, hollow ones too: Sep 28 has the most (4), Oct 5 has 1.
	assert.deepEqual([...trend.matchAll(/data-week="([\d-]+)"[^>]*><span class="dot[^"]*" style="top:[\d.]+px;--r:([\d.]+)px"/g)].map(m => `${m[1]} ${m[2]}`), ['2026-09-07 6.53', '2026-09-14 5.97', '2026-09-28 7', '2026-10-05 5.25']);
	// A week of another version joins its neighbours; a week with findings but none known breaks the line and keeps its card, without a %.
	const rows = [...weekly, at('fixed-in-pr', '2026-09-22', { skillVersion: '1.85', run: '7', pr: 7 }), at('pending', '2026-10-13', { run: '8', pr: 8 })];
	const joined = section(renderView(rows, { now: '2026-10-14', range: resolveRange('all', rows.map(r => r.postedAt.slice(0, 10)), '2026-10-14') }).body, 'trend-h');
	assert.deepEqual([...joined.matchAll(/<line class="([^"]+)" x1="([\d.]+)"/g)].map(m => `${m[1]} ${m[2]}`), ['ln 0.5', 'ln 1.5', 'ln 2.5', 'ln settle 3.5']);
	assert.match(joined, /<button type="button" class="wk sel" style="[^"]+" data-week="2026-10-12" aria-label="Week of Oct 12: no findings with known outcomes yet" aria-pressed="false" aria-describedby="wr-2026-10-12"><span class="wx">/);
	assert.match(text(readout(joined, '2026-10-12')), /^ ?Week of Oct 12 Findings &rarr; PRs still open v1\.9 - No known outcomes yet 1 excluded from fix rate Major - Moderate - Minor - $/);
});

test('a week\'s panel gives its rate beside all three severities, the excluded count and the skill; at rest it shows the latest settled week', () => {
	const trend = section(weeklyView('all').body, 'trend-h');
	assert.match(trend, /<div class="readout"><div class="wr" id="wr-2026-09-07" data-week="2026-09-07" hidden>/);
	const sep7 = readout(trend, '2026-09-07');
	assert.match(text(sep7), /^ ?Week of Sep 7 Findings &rarr; PRs still open v1\.8 67% 2 of 3 fixed before merge 0 excluded from fix rate Major 1 of 2 Moderate - Minor 1 of 1 $/);
	assert.match(sep7, /<div class="wh"><b class="wt">Week of Sep 7<\/b><a class="wf"[^>]*>Findings<span aria-hidden="true"> &rarr;<\/span><\/a><span class="wchip off">PRs still open<\/span><span class="wm mono">v1\.8<\/span><\/div>/);
	assert.match(sep7, /<span class="ro">2 of 3 fixed before merge<\/span><span class="rx">0 excluded from fix rate<\/span><\/div>/);
	assert.match(sep7, /<i class="sdot major" aria-hidden="true"><\/i><span class="slb">Major<\/span><span class="rate"><i style="width:50%"><\/i><\/span><span class="wc"><b>1 of 2<\/b><\/span>/);
	// A severity with none known: a faded dot, no bar, a dash.
	assert.match(sep7, /<i class="sdot moderate none" aria-hidden="true"><\/i><span class="slb">Moderate<\/span><span class="rate off"><\/span><span class="wc"><span class="dash">&ndash;<\/span><\/span>/);
	assert.doesNotMatch(sep7, /wk-ev|Evidence/);
	// Sep 14's Fixed later finding shows as an after-merge note; the fixed-before-merging numbers stay 1 of 2. The note keeps its space when there is none.
	assert.match(text(readout(trend, '2026-09-14')), /50% 1 of 2 fixed before merge .*Minor 1 of 2 1 fixed after merge $/);
	assert.match(sep7, /<span class="am off">0 fixed after merge<\/span>/);
	// Oct 5 is settling, so Sep 28 is the one shown at rest.
	assert.match(readout(trend, '2026-10-05'), /<span class="wchip">PRs still open<\/span>/);
	assert.match(text(readout(trend, '2026-10-05')), /^ ?Week of Oct 5 Findings &rarr; PRs still open v1\.9 100% 1 of 1 fixed before merge 4 excluded from fix rate /);
	assert.match(trend, /data-week="2026-10-05" aria-label="Week of Oct 5: [^"]*, PRs still open" aria-pressed="false"/);
	assert.doesNotMatch(text(trend), /settl/i);
	assert.match(trend, /<div class="wr" id="wr-2026-09-28" data-week="2026-09-28" data-default>/);
	assert.equal([...trend.matchAll(/class="wr"[^>]*data-default/g)].length, 1);
	const html = render(today);
	// Full section width, left edge on the heading's, not the plot's.
	assert.match(html, /\.readout\{margin:4px 0 0;background:#F0EEE8;border-radius:10px\}/);
	assert.match(html, /\.wr\{height:158px;box-sizing:border-box;padding:16px 24px;/);
	// The body fills the space under the header rule; the left column's lines sit 3px and 1px apart.
	assert.match(html, /\.wh\{display:flex;align-items:baseline;gap:10px;padding-bottom:10px;border-bottom:1px solid #E2DED5;min-width:0\}/);
	assert.match(html, /\.wb\{flex:1;display:grid;grid-template-columns:3fr 7fr;align-items:center;min-height:0\}/);
	assert.match(html, /\.wa\{display:flex;flex-direction:column\}/);
	assert.match(html, /\.ro\{margin-top:3px;[^}]*\}\.rx\{margin-top:1px;/);
	assert.match(html, /section\[aria-labelledby="trend-h"\]\+\.accordion\{margin-top:-12px\}/);
	assert.match(html, /\.ws\{display:grid;grid-template-columns:8px 76px 1fr 56px 150px;/);
});

test('the trend shows at least the last 8 weeks, and its subtitle names the weeks shown', () => {
	const trend = section(weeklyView('30d').body, 'trend-h');
	assert.deepEqual([...trend.matchAll(/<span class="wd">([^<]+)<\/span>/g)].map(m => m[1]), ['Sep 7', 'Sep 14', 'Sep 21', 'Sep 28', 'Oct 5', 'Oct 12']);
	assert.match(text(trend), /Effectiveness over time % fixed before merging ~ Sep 7 - Oct 12 /);
	const all = [...weekly, at('not-fixed', '2026-06-01', { skillVersion: '1.7' })];
	const seven = section(renderView(all, { now: '2026-10-14', range: resolveRange('7d', [], '2026-10-14') }).body, 'trend-h');
	assert.equal([...seven.matchAll(/<span class="wd">/g)].length, 8);
	assert.match(seven, /<span class="wd">Aug 24<\/span>/);
});

test('By skill version lists the newest version first with when it ran, its counts and its rate, and the settled-weeks rate on its chip', () => {
	const ver = section(weeklyView('all').body, 'ver-h');
	assert.match(ver, /^id="ver-h"><button type="button" class="acc" aria-expanded="false" aria-controls="ver-body">/);
	assert.match(text(ver), /By skill version v1\.9 ~ 80% \(4 of 5\) Version Ran Runs All findings Fixed before merging Count Rate v1\.9 Sep 29 - now PRs still open 3 9 4 of 5 80% v1\.8 Sep 8 - Sep 16 3 6 3 of 5 60% ?$/);
	assert.doesNotMatch(ver, /class="foot"/);
	assert.match(ver, /<span class="wchip" title="1 week with PRs still open &middot; other weeks only: 75% \(3 of 4\)">PRs still open<span class="vh">: 1 week with PRs still open &middot; other weeks only: 75% \(3 of 4\)<\/span><\/span>/);
	assert.doesNotMatch(text(ver), /because|improv|caused|led to|Weeks|Known/i);
	assert.match(render(today), /\.vg \.tr\{grid-template-columns:72px 220px 56px 112px minmax\(140px,1fr\) 84px 60px\}/);
	// A range picked by hand has an end, so nothing is "now".
	const custom = renderView(weekly, { now: '2026-10-14', range: resolveRange('2026-09-01..2026-10-10', [], '2026-10-14') });
	assert.match(text(section(custom.body, 'ver-h')), /v1\.9 Sep 29 - Oct 8 /);
	assert.match(text(section(render([row('pending')]), 'ver-h')), /By skill version v1\.9 ~ no known outcomes yet/);
});

test('By skill version puts runs with no recorded version (null or empty) last as one Not recorded row, and a version whose weeks are all settling just says so', () => {
	const rows = [...weekly, at('not-fixed', '2026-09-08', { skillVersion: '', run: '9', pr: 9 }), at('fixed-in-pr', '2026-10-06', { skillVersion: null, run: '9', pr: 9 }),
		...[...Array(3)].map(() => at('pending', '2026-10-13', { skillVersion: '2.0', run: '10', pr: 10 })), at('fixed-in-pr', '2026-10-13', { skillVersion: '2.0', run: '10', pr: 10 })];
	const view = renderView(rows, { now: '2026-10-14', range: resolveRange('all', rows.map(r => r.postedAt.slice(0, 10)), '2026-10-14') });
	const ver = section(view.body, 'ver-h');
	assert.deepEqual([...ver.matchAll(/<span role="cell" class="vn[^"]*">([^<]+)<\/span>/g)].map(m => m[1]), ['v2.0', 'v1.9', 'v1.8', 'Not recorded']);
	assert.match(ver, /<span role="cell" class="vn">Not recorded<\/span><span role="cell" class="ran">Sep 8 &ndash; Oct 6 /);
	assert.match(ver, /<span role="cell" class="vn mono">v2\.0<\/span><span role="cell" class="ran">Oct 13 &ndash; now /);
	const single = renderView([...weekly, at('fixed-in-pr', '2026-09-10', { skillVersion: '1.7' })], { now: '2026-10-14', range: resolveRange('all', ['2026-09-08'], '2026-10-14') });
	assert.match(section(single.body, 'ver-h'), /v1\.7<\/span><span role="cell" class="ran">Sep 10<\/span>/);
	// Several versions in one week show as a range, oldest first.
	const mixed = [...weekly, at('fixed-in-pr', '2026-09-10', { skillVersion: '1.7' })];
	assert.match(renderView(mixed, { now: '2026-10-14', range: resolveRange('all', mixed.map(r => r.postedAt.slice(0, 10)), '2026-10-14') }).body, /<span class="wm mono">v1\.7&ndash;v1\.8<\/span>/);
	// v2.0's only week is still settling, so its chip has no other-weeks rate.
	assert.match(text(ver), /v2\.0 Oct 13 - now PRs still open 1 4 1 of 1 100% v1\.9/);
	assert.match(ver, /title="1 week with PRs still open">/);
	assert.doesNotMatch(ver, /unknown|0 of 0\)/);
	// The panel names each version that ran, and Not recorded for the rest.
	assert.match(text(readout(section(view.body, 'trend-h'), '2026-09-07')), /PRs still open v1\.8, Not recorded /);
	assert.doesNotMatch(view.body, /unknown/);
});

test('clicking a week pins it, and its panel\'s Findings link filters Evidence to it: each finding has its week, and a chip clears it', () => {
	const { body } = weeklyView('all');
	const ev = section(body, 'ev-h');
	assert.equal([...ev.matchAll(/<div class="finding" id="f\d+" data-week="2026-09-07">/g)].length, 3);
	assert.match(ev, /<button type="button" class="week-chip" hidden><span class="wl"><\/span><span class="vh">, show every week<\/span><span aria-hidden="true">&times;<\/span><\/button>/);
	const script = render([row('fixed-in-pr')]).match(/<script>([\s\S]*?)<\/script>/g).join('');
	assert.match(script, /if \(weekOfEl\(t\)\) \{ const w = weekOfEl\(t\)\.dataset\.week; pin\(w === pinned \? null : w\); \}/);
	assert.match(script, /else if \(t\.closest\('\.wf'\)\) \{ e\.preventDefault\(\); showInEvidence\(t\.closest\('\.wf'\)\.dataset\.week\); \}/);
	// The pin moves the chart's mark and the panel's resting week, and survives a range change when its week is still shown.
	assert.match(script, /b\.classList\.toggle\('sel', b\.dataset\.week === at\); b\.setAttribute\('aria-pressed', b\.dataset\.week === w\);/);
	assert.match(script, /r\.toggleAttribute\('data-default', r\.dataset\.week === at\);/);
	assert.match(script, /pin\(pinned && \$\('button\.wk\[data-week="' \+ pinned \+ '"\]'\) \? pinned : null\);/);
	const trend = section(body, 'trend-h');
	assert.match(trend, /<div class="wh"><b class="wt">Week of Sep 7<\/b><a class="wf" href="#evidence" data-week="2026-09-07" aria-label="Findings for the week of Sep 7">Findings<span aria-hidden="true"> &rarr;<\/span><\/a><span class="wchip/);
	assert.match(render([row('fixed-in-pr')]), /\.wf\{font-size:12\.5px;color:#8A857C;text-decoration:none\}a\.wf:hover\{color:#2F6B55;text-decoration:underline\}/);
	assert.doesNotMatch(script, /wk-ev/);
	assert.match(script, /week-chip/);
});

test('Expand all and its label act only on the findings the filters show, and opening a finding does not re-measure the bar', () => {
	const script = render([row('fixed-in-pr')]).match(/<script>([\s\S]*?)<\/script>/g).join('');
	assert.match(script, /const findings = \(\) => \$\$\('\.group:not\(\[hidden\]\) \.finding:not\(\[hidden\]\) \.row'\);/);
	assert.match(script, /chip\.querySelector\('\.wl'\)\.textContent = w \? 'Week of ' \+ day\(w\) : ''; \}\n\tsync\(\);\n\};/);
	assert.match(script, /if \(open && b\.matches\('\.acc'\)\) \{ fitBar\(\); layout\(\); \}/);
});

test('narrow charts drop the findings line and label every Nth week from the latest, re-laid out once per frame on resize', () => {
	const html = render([row('fixed-in-pr')]);
	const script = html.match(/<script>([\s\S]*?)<\/script>/g).join('');
	assert.match(html, /\.plot\.narrow \.wn\{display:none\}\.plot\.narrow \.band span\{left:auto;right:4px\}\.wk\.thin \.wx\{visibility:hidden\}/);
	assert.match(script, /w\.classList\.toggle\('thin', \(wks\.length - 1 - i\) % step !== 0\)/);
	assert.match(script, /addEventListener\('resize', \(\) => \{ cancelAnimationFrame\(frame\); frame = requestAnimationFrame\(layout\); \}\);/);
	assert.doesNotMatch(script, /addEventListener\('resize', placeLabels\)/);
});

test('a week click widens a range that starts after it, and the filters count only that week, with a line when none match', () => {
	const script = render([row('fixed-in-pr')]).match(/<script>([\s\S]*?)<\/script>/g).join('');
	assert.match(script, /if \(current\.key !== 'all' && w < current\.from\) \{ apply\(w \+ '\.\.' \+ current\.to, true\); \}/);
	assert.match(script, /b\.textContent = w \? b\.dataset\.all\.replace\(\/\\d\+\$\/, seen\[b\.dataset\.filter\] \?\? 0\)/);
	// Fixed in the PR and Fixed later share the Fixed button, so their counts add up.
	assert.match(script, /seen\[g\.dataset\.group\] = \(seen\[g\.dataset\.group\] \?\? 0\) \+ n;/);
	assert.match(section(weeklyView('all').body, 'ev-h'), /<p class="ev-none" hidden>No findings match\.<\/p>/);
	// Tabbing off the weeks lets the week go.
	assert.match(script, /if \(weekOfEl\(e\.target\) && !weekOfEl\(e\.relatedTarget\)\) \{ hideWeek\(\); \}/);
});

test('versions sort newest first by number, a part like 3-beta as 3, and no recorded version last', () => {
	const ctx = vm.createContext({});
	vm.runInContext(`${VIEW_SOURCE}; globalThis.cmpVersion = cmpVersion;`, ctx);
	assert.deepEqual(['1.2', null, '1.108', '1.3-beta', '1.97', 'v2.0'].sort(ctx.cmpVersion), ['v2.0', '1.108', '1.97', '1.3-beta', '1.2', null]);
});

test('By skill version says now only for the newest version of all, not the newest in the range', () => {
	const rows = [...weekly, at('fixed-in-pr', '2026-08-03', { skillVersion: '2.0', run: '0', pr: 9 })];
	const view = renderView(rows, { now: '2026-10-14', range: resolveRange('30d', rows.map(r => r.postedAt.slice(0, 10)), '2026-10-14') });
	assert.match(text(section(view.body, 'ver-h')), /v1\.9 Sep 29 - Oct 8 /);
	assert.match(text(section(weeklyView('30d').body, 'ver-h')), /v1\.9 Sep 29 - now /);
});

test('the numbers reconcile: every finding is known or excluded, and the weeks, versions and severities add up to the headline', () => {
	const sum = xs => xs.reduce((a, b) => a + b, 0);
	for (const rows of [weekly, [...weekly, at('fixed-in-pr', '2026-10-06', { skillVersion: null, severity: 'major' }), at('pending', '2026-09-29', { dupOf: '4#1' })]]) {
		const { head, body } = renderView(rows, { now: '2026-10-14', range: resolveRange('all', rows.map(r => r.postedAt.slice(0, 10)), '2026-10-14') });
		const [fixed, known] = headCounts(head);
		const out = section(body, 'out-h');
		const excluded = Number(out.match(/<b>Excluded from fix rate<\/b><span>(\d+)<\/span>/)[1]);
		assert.equal(Number(out.match(/<b>Known outcomes<\/b><span>(\d+)<\/span>/)[1]), known);
		assert.equal(known + excluded, rows.filter(r => !r.dupOf).length);
		// All time, so the chart window is the range.
		const weekKnown = [...section(body, 'trend-h').matchAll(/<span class="wn">(\d+) findings?<\/span>/g)].map(m => Number(m[1]));
		assert.equal(sum(weekKnown), known);
		const ver = [...section(body, 'ver-h').matchAll(/<span role="cell" class="num"><b>(\d+) of (\d+)<\/b><\/span>/g)];
		assert.equal(sum(ver.map(m => Number(m[2]))), known);
		assert.equal(sum(ver.map(m => Number(m[1]))), fixed);
		const sev = [...section(body, 'sev-h').matchAll(/<span role="cell" class="num"><b>(\d+) of (\d+)<\/b><\/span>/g)];
		assert.equal(sum(sev.map(m => Number(m[2]))), known);
		assert.equal(sum(sev.map(m => Number(m[1]))), fixed);
		// Each week's panel adds up to its known findings under the date.
		const weekFixed = [...section(body, 'trend-h').matchAll(/<span class="ro">(\d+) of (\d+) fixed before merge<\/span>/g)];
		assert.equal(sum(weekFixed.map(m => Number(m[1]))), fixed);
		assert.equal(sum(weekFixed.map(m => Number(m[2]))), known);
	}
});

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
	assert.match(t, /Developers fixed 50% of findings before merging\./);
	assert.deepEqual(headCounts(view.head), [1, 2]);
	assert.match(t, /All 2 Fixed 1 Not fixed 1 Expand all/);
	assert.doesNotMatch(t, /PR open \d|Fixed after merge \d/);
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

test('a finding on a draft PR is still PR open', () => {
	const html = render([row('pending', { decidedBy: 'pr-open', prPreview: preview({ state: 'draft' }) })]);
	assert.match(text(section(html, 'out-h')), /Excluded from fix rate 1/);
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
