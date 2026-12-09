/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The report's stylesheet. Both themes share every rule below the token block:
// only the custom properties and the three font families differ, so a layout
// change lands in both themes at once and cannot drift between them.

/** Professional: calm, warm, editorial. The default. */
const PROFESSIONAL = `
	--page: #F6F5F1;
	--card: #FFFFFF;
	--border: #E7E4DC;
	--hairline: #EFEDE7;
	--thead: #FBFAF7;
	--ink: #1C1F23;
	--body: #3D4148;
	--muted: #6A6F76;
	--faint: #8A8F96;
	--faint-rate: #7A7F86;
	--dot-neutral: #CFCAC0;
	--sep: #B8B4AA;
	--divider: #CFCAC0;
	--legend-sep: #CFCAC0;
	--hover-border: #CFCAC0;
	--code-bg: #EFEDE7;
	--code-text: #2B2F35;
	--link: #2E6B5E;
	--link-hover: #1F5046;

	--major-dot: #D1492F;
	--major-text: #A12C1F;
	--major-bg: #FBECE9;
	--moderate-dot: #D9953A;
	--moderate-text: #8F530A;
	--moderate-bg: #FCF1E1;
	--minor-dot: #A3ABB6;
	--minor-text: #4A5563;
	--minor-bg: #EEF0F3;
	/* One green and one red per theme for every status mark: checks, PASS/FAIL, dots, the fix x. */
	--success: #1A7F45;
	--danger: #A12C1F;
	--pass-bg: #E8F3EC;
	--notrun-bar: #DAD6CD;
	--stage-1: #5E646C;
	--stage-2: #CFCAC0;

	--cmp-major: #D8654F;
	--cmp-moderate: #D9953A;
	--cmp-minor: #8E98A8;
	--cmp-minor-t: #46505F;
	--cmp-tint: 5%;
	--cmp-minor-tint: 9%;
	--cmp-exp-rule: #E3E6EB;
	--cmp-exp-bg: #FAFBFC;

	--thumb-border: #EFEDE7;
	--thumb-a: #F9F8F5;
	--thumb-b: #F3F1EC;
	--dash: #D9D5CB;
	--cv-chev: #C4C0B6;
	--st-ev: #8A8F96;
	--st-target: #F6F1E4;
	--st-pass-bg: #EDF7F0;
	--st-fail-bg: #FBE7E3;
	--cv-open: #F7F6F1;
	--cv-open-hover: #F2F0EA;
	--pop-border: #E7E4DC;
	--pop-sep: #EFEDE7;
	--pop-shadow: 0 8px 24px rgba(28,31,35,.12);
	--ki-closed: #8A6BBE;

	--label-color: var(--muted);
	--label-ls: 0.1em;
	--label-font: var(--sans);
	--label-weight: 600;
	--eyebrow-ls: 0.12em;
	--eyebrow-color: var(--ink);
	--eyebrow-weight: 600;

	--num-color: var(--ink);
	--num-size: 30px;
	--num-weight: 600;
	--num-font: var(--sans);

	--display: 'Source Serif 4', Georgia, 'Times New Roman', serif;
	--sans: 'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
	--mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;

	--card-shadow: none;
	--tile-shadow: none;
	--major-card-shadow: none;
	--focus: #2E6B5E;
	--ln-ring: rgba(46,107,94,.35);

	--sig-bug: #6A6F76;
	--sig-bug-glow: none;
	--sig-medium: #6A6F76;
	--sig-bang: #A12C1F;
	--sig-ok: var(--success);
	--sig-ok-glow: none;
	--sig-legal: #A8A49A;
	--lb-nav-bg: #FFFFFF;
	--lb-nav-border: #E7E4DC;
	--lb-nav-text: #3D4148;

	--lb-backdrop: rgba(28,31,35,.72);
	--lb-shadow: 0 12px 40px rgba(28,31,35,.18);

	--tip-bg: #FFFFFF;
	--tip-border: #E7E4DC;
	--tip-text: #3D4148;
	--tip-shadow: 0 1px 2px rgba(28,31,35,0.06);
	--og-shadow: 0 4px 14px rgba(0,0,0,.08);
	--rej-title: #A3A7AD;
	--badge-num: #6A6F76;
	--badge-pr-ring: #8A8F96;
	--badge-pr-num: #3D4148;
	--badge-dash: #9A9EA4;
	--vtag-border: #C9C4B9;
	--vtag-bg: #F4F2EC;
	--code-blk-bg: #F1EFEA;
	--rt-tag-bg: #EFEDE7;
	--rt-tag-ink: #3D4148;
	--code-blk-border: transparent;
	--code-cp-hover-bg: rgba(28,31,35,.06);
	--code-chip-hover-bg: #E5E2DA;
	--ev-underline: #A8A49A;
	--ev-mark: #FCEFC7;
	--cp-rest: #C4C0B6;
	--cp-hover-bg: #F6F5F1;
	--toast-bg: #1C1F23;
	--toast-text: #FFFFFF;
	--toast-border: #1C1F23;
	--toast-check: #8FD3A8;

	--totop-bg: #FFFFFF;
	--totop-border: #E7E4DC;
	--totop-icon: #3D4148;
	--totop-icon-hover: #1C1F23;
	--totop-shadow: 0 2px 8px rgba(28,31,35,.08);

	--pill-bg: #FFFFFF;
	--pill-border: #E7E4DC;
	--th-sw-icon: #8A8F96;
	--th-sw-hover-bg: #EFEDE7;
	--fb-done-bg: rgba(46,107,94,.08);
	--fb-done-hover-bg: rgba(46,107,94,.16);
`;

/** Party: dark 80s synthwave. */
const PARTY = `
	--page: #15102B;
	--card: #1E1838;
	--border: #342A5C;
	--hairline: #2A2250;
	--thead: #241D42;
	--ink: #F5F1FF;
	--body: #CFC8EA;
	--muted: #9D95C6;
	--faint: #8A82B8;
	--faint-rate: #8A82B8;
	--dot-neutral: #4E4580;
	--sep: #5B4F92;
	--divider: #4A3F7A;
	--legend-sep: #5B4F92;
	--hover-border: #5B4F92;
	--code-bg: #2A2250;
	--code-text: #EDE7FF;
	--link: #5CE1E6;
	--link-hover: #9AF0F2;

	--major-dot: #FF4F81;
	--major-text: #FF8FA8;
	--major-bg: #3A1834;
	--moderate-dot: #FFB547;
	--moderate-text: #FFC56E;
	--moderate-bg: #3A2A1C;
	--minor-dot: #8E86C4;
	--minor-text: #C9C2EE;
	--minor-bg: #2C2654;
	--success: #3BD69E;
	--danger: #FF8FA8;
	--pass-bg: #17352C;
	--notrun-bar: #4A3F7A;
	--stage-1: #5CE1E6;
	--stage-2: #6E64A8;

	--cmp-major: #FF6B8B;
	--cmp-moderate: #FFB547;
	--cmp-minor: #8E86C4;
	--cmp-minor-t: #C9C2EE;
	--cmp-tint: 9%;
	--cmp-minor-tint: 12%;
	--cmp-exp-rule: rgba(142,134,196,.30);
	--cmp-exp-bg: rgba(142,134,196,.05);

	--thumb-border: #2A2250;
	--thumb-a: #1C1636;
	--thumb-b: #19132F;
	--dash: #4A3F7A;
	--cv-chev: #5B4F92;
	--st-ev: #8A82B8;
	--st-target: #2A2250;
	--st-pass-bg: #153B35;
	--st-fail-bg: #3A1834;
	--cv-open: #2A2250;
	--cv-open-hover: #302860;
	--pop-border: #5B4F92;
	--pop-sep: #342A5C;
	--pop-shadow: 0 8px 24px rgba(0,0,0,.4);
	--ki-closed: #B79CFF;

	--label-color: #FF6AC1;
	--label-ls: 0.14em;
	--label-font: 'Chakra Petch', var(--sans);
	--label-weight: 600;
	--eyebrow-ls: 0.16em;
	--eyebrow-color: #FF6AC1;
	--eyebrow-weight: 700;

	--num-color: #5CE1E6;
	--num-size: 34px;
	--num-weight: 700;
	--num-font: 'Chakra Petch', var(--sans);

	--display: 'Chakra Petch', var(--sans);
	--sans: 'Figtree', system-ui, -apple-system, 'Segoe UI', sans-serif;
	--mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;

	--card-shadow: 6px 6px 0 #0B0719;
	--tile-shadow: 6px 6px 0 #0B0719;
	--major-card-shadow: 0 0 0 1px #FF4F81, 0 0 32px rgba(255,79,129,0.18);
	--focus: #5CE1E6;
	--ln-ring: rgba(92,225,230,.4);

	--sig-bug: #FF6AC1;
	--sig-bug-glow: drop-shadow(0 0 3px rgba(255,106,193,.6));
	--sig-medium: #C4BCEB;
	--sig-bang: #FF6AC1;
	--sig-ok: #5CE1E6;
	--sig-ok-glow: drop-shadow(0 0 4px rgba(92,225,230,.75));
	--sig-legal: #6E66A0;
	--lb-nav-bg: #241D42;
	--lb-nav-border: #5B4F92;
	--lb-nav-text: #F5F1FF;

	--lb-backdrop: rgba(10,7,25,.84);
	--lb-shadow: 8px 8px 0 #0B0719;

	--tip-bg: #241D42;
	--tip-border: #5B4F92;
	--tip-text: #F5F1FF;
	--tip-shadow: none;
	--og-shadow: 0 4px 14px rgba(0,0,0,.35);
	--rej-title: #6F6799;
	--badge-num: #9D95C6;
	--badge-pr-ring: #8A82B8;
	--badge-pr-num: #CFC8EA;
	--badge-dash: #8A82B8;
	--vtag-border: #6A5FA0;
	--vtag-bg: #2A2250;
	--code-blk-bg: #19132F;
	--rt-tag-bg: #3A2F6B;
	--rt-tag-ink: #F5F1FF;
	--code-blk-border: #2A2250;
	--code-cp-hover-bg: rgba(245,241,255,.08);
	--code-chip-hover-bg: #3A3070;
	--ev-underline: #8A82B8;
	--ev-mark: #4A3A12;
	--cp-rest: #4E4580;
	--cp-hover-bg: #2A2250;
	--toast-bg: #241D42;
	--toast-text: #F5F1FF;
	--toast-border: #5B4F92;
	--toast-check: #3BD69E;

	--totop-bg: #1E1838;
	--totop-border: #342A5C;
	--totop-icon: #C4BCEB;
	--totop-icon-hover: #F5F1FF;
	--totop-shadow: 4px 4px 0 #0B0719;

	--pill-bg: #1E1838;
	--pill-border: #342A5C;
	--th-sw-icon: #9D95C6;
	--th-sw-hover-bg: #2A2250;
	--fb-done-bg: rgba(92,225,230,.10);
	--fb-done-hover-bg: rgba(92,225,230,.20);
`;

export const FONT_HREF = 'https://fonts.googleapis.com/css2'
	+ '?family=IBM+Plex+Mono:wght@400;500'
	+ '&family=IBM+Plex+Sans:wght@400;500;600'
	+ '&family=Source+Serif+4:opsz,wght@8..60,500;8..60,600'
	+ '&family=Figtree:wght@400;500;600;700'
	+ '&family=Chakra+Petch:wght@500;600;700'
	+ '&display=swap';

export const REPORT_CSS = `
:root[data-theme="professional"]{${PROFESSIONAL}}
:root[data-theme="party"]{${PARTY}}

*,*::before,*::after{box-sizing:border-box}
html{scroll-behavior:smooth}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition-duration:.01ms !important;animation-duration:.01ms !important}}
body{margin:0;background:var(--page);color:var(--body);font-family:var(--sans);-webkit-font-smoothing:antialiased}
p{margin:0}
a{color:var(--link);text-decoration:none}
a:hover{color:var(--link-hover);text-decoration:underline}
/* A symbol name has no break opportunities, so one long enough to outrun the
   viewport pushed the whole page sideways on a phone. */
code{font-family:var(--mono);font-size:0.86em;background:var(--code-bg);color:var(--code-text);padding:1px 5px;border-radius:4px;overflow-wrap:anywhere}
/* A block of source is one surface, not a pill per line. Without this the
   inline code styling above was all a fenced block got, so a repro step that
   pasted a notebook cell came out as a stack of grey fragments. */
pre{margin:8px 0;padding:12px 14px;background:var(--code-bg);border-radius:8px;overflow-x:auto}
pre code{display:block;background:none;padding:0;font-size:12px;line-height:1.6;white-space:pre;overflow-wrap:normal}
ol{margin:0;padding-left:20px}
ol li{margin:0 0 8px;padding-left:4px}
ol li:last-child{margin-bottom:0}
img{max-width:100%}

/* One measure for every run of prose on the page. Containers stay full card
   width; only the text inside them is capped, so every box edge lines up with
   the card and every paragraph ends on the same line. */
:root{--gutter:32px;--measure:800px}
.page{width:100%;padding:56px var(--gutter) 80px;background:var(--page)}
.wrap{max-width:1080px;margin:0 auto;display:flex;flex-direction:column;gap:40px}

/* Header */
.head{position:relative;display:flex;flex-direction:column;gap:16px}
.eyebrow{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:12px;color:var(--muted);min-height:36px}
.eyebrow .kicker{text-transform:uppercase;letter-spacing:var(--eyebrow-ls);font-weight:var(--eyebrow-weight);color:var(--eyebrow-color);font-family:var(--label-font)}
.eyebrow .bullet{width:3px;height:3px;border-radius:50%;background:var(--sep)}
.os-chip{display:inline-flex;align-items:center;gap:5px;padding:1px 5px;border-radius:4px;background:var(--code-bg);color:var(--code-text);font-size:11px;font-weight:400;line-height:14px;white-space:nowrap}
.os-chip svg{flex-shrink:0}
.pr-link{font-weight:500;white-space:nowrap}
.pr-link svg{margin-left:3px;vertical-align:0}
h1.title{margin:0;font-family:var(--display);font-weight:600;font-size:34px;line-height:1.22;letter-spacing:-0.01em;color:var(--ink);max-width:var(--measure)}
.lead{font-size:16px;line-height:1.6;color:var(--body);max-width:var(--measure)}
.lead strong{color:var(--ink);font-weight:600}

/* Header actions: the theme toggle and Share, at the end of the eyebrow. When
   the row wraps, margin-left:auto keeps them right-aligned on their own line. */
.hd-act.hd-inline{display:inline-flex;align-items:center;margin:0 0 0 auto;gap:8px}
.mode-tip{position:relative;transition:background-color .15s ease,color .15s ease}
.mode-tip:hover::after,.mode-tip:focus-visible::after{content:attr(data-tip);position:absolute;top:calc(100% + 6px);right:0;white-space:nowrap;padding:2px 7px;border-radius:5px;background:var(--tip-bg);color:var(--tip-text);border:1px solid var(--tip-border);box-shadow:var(--tip-shadow);font-family:var(--sans);font-size:11px;font-weight:500;line-height:1.5;letter-spacing:0;text-transform:none;pointer-events:none;z-index:3}
.th-sw{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:999px;background:transparent;color:var(--th-sw-icon);cursor:pointer}
.th-sw:hover{color:var(--ink);background:var(--th-sw-hover-bg)}
.th-sw svg{width:14px;height:14px}
.th-sw .th-sun,:root[data-theme="party"] .th-sw .th-moon{display:none}
:root[data-theme="party"] .th-sw .th-sun{display:block}
.sh-btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:28px;padding:0 11px;gap:5px;border:1px solid var(--pill-border);border-radius:999px;background:var(--pill-bg);color:var(--body);font:500 12px/1 var(--sans);cursor:pointer;transition:color .15s ease,border-color .15s ease}
.sh-btn:hover{color:var(--ink);border-color:var(--hover-border)}
.sh-btn svg{width:13px;height:13px}
.sh-btn .sh-ok{display:none}
.sh-btn.is-copied{color:var(--success)}
.sh-btn.is-copied .sh-ok{display:block}
.sh-btn.is-copied .sh-ico{display:none}
@media (prefers-reduced-motion:reduce){.mode-tip,.sh-btn{transition:none}}

/* Posit team feedback: pre-filled Google Form links, on a published page only. */
.fb{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:16px;border-top:1px solid var(--hairline)}
.fb-q{font-size:13px;font-weight:600;color:var(--body);margin-right:6px}
.fb a{font-size:12.5px;font-weight:500;line-height:1.2;padding:5px 11px;border-radius:999px;border:1px solid var(--dash);background:transparent;color:var(--body);text-decoration:none;transition:color .15s ease,border-color .15s ease}
.fb a:hover,.fb a:focus-visible{color:var(--link);border-color:var(--link);outline:none}
/* A recorded verdict: the pill is the button that changes it. */
.fb-done{display:inline-flex;align-items:center;gap:5px;font:600 12.5px/1.2 var(--sans);padding:5px 9px 5px 11px;border-radius:999px;border:1px solid var(--link);color:var(--link);background:var(--fb-done-bg);cursor:pointer;transition:background-color .15s ease}
.fb-done:hover,.fb-done:focus-visible{background:var(--fb-done-hover-bg);outline:none}
.fb-done:focus-visible{box-shadow:0 0 0 2px var(--card),0 0 0 3.5px var(--link)}
.fb-done .fb-car{margin-left:1px;opacity:.75}
.fb-done.tip::after{left:50%;bottom:calc(100% + 6px);transform:translateX(-50%)}
.fb .fb-act{font:500 12.5px/1.2 var(--sans);margin-left:4px;padding:5px 2px;border:0;border-bottom:1px dashed transparent;border-radius:0;background:none;color:var(--body);cursor:pointer;text-decoration:none}
.fb .fb-act:hover,.fb .fb-act:focus-visible{color:var(--link);border-bottom-color:currentColor;outline:none}
@media (prefers-reduced-motion:reduce){.fb a,.fb-done{transition:none}}

/* One tooltip style for the whole page: tiles, back to top, a precondition's P. */
.tip{position:relative}
.tip::after{content:attr(data-tip);position:absolute;white-space:nowrap;padding:2px 7px;border-radius:5px;background:var(--tip-bg);color:var(--tip-text);border:1px solid var(--tip-border);box-shadow:var(--tip-shadow);font-family:var(--sans);font-size:11px;font-weight:500;line-height:1.5;letter-spacing:0;text-transform:none;pointer-events:none;opacity:0;transition:opacity .15s ease;z-index:3}
.tip:hover::after,.tip:focus-visible::after{opacity:1}

/* Summary tiles */
.tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.tile{background:var(--card);border:1px solid var(--border);border-radius:12px;box-shadow:var(--tile-shadow);padding:18px 20px;display:flex;flex-direction:column;gap:12px;position:relative;color:inherit;text-decoration:none;transition:border-color .15s ease}
.tile::after{bottom:calc(100% + 5px);right:10px}
a.tile:hover{border-color:var(--hover-border);text-decoration:none;color:inherit}
.tile-arrow{position:absolute;top:16px;right:16px;opacity:0;color:var(--muted);transition:opacity .15s ease}
a.tile:hover .tile-arrow,a.tile:focus-visible .tile-arrow{opacity:1}
.tile-label{font-size:12px;font-weight:500;color:var(--muted)}
.tile-num{font-family:var(--num-font);font-size:var(--num-size);font-weight:var(--num-weight);color:var(--num-color);line-height:1}
.tile-figure{display:flex;align-items:baseline;gap:6px}
.tile-figure .unit{font-size:14px;color:var(--muted)}
.tile-bar{display:flex;gap:3px;height:6px}
.tile-bar span{min-width:6px;border-radius:3px}
.tile-legend{display:flex;flex-wrap:wrap;gap:4px 8px;font-family:var(--sans);font-size:12px;line-height:1.5;color:var(--muted)}
.legend-item{white-space:nowrap}
.legend-item b{font-weight:500;color:var(--body)}
.legend-sep{color:var(--legend-sep)}

/* Section labels */
.section{display:flex;flex-direction:column;gap:14px;scroll-margin-top:24px}
.section-label{margin:0;font-family:var(--label-font);font-size:13px;font-weight:var(--label-weight);letter-spacing:var(--label-ls);text-transform:uppercase;color:var(--label-color)}
.section-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px}

/* Grid tables: findings list, coverage */
/* Panels carry no shadow in either theme: the Party offset shadow marks a card
   or a tile, and putting one on a full-width table read as a second surface. */
.panel{position:relative;background:var(--card);border:1px solid var(--border);border-radius:12px;overflow:hidden}
.row{display:grid;gap:16px;padding:16px 20px;border-bottom:1px solid var(--hairline);align-items:start;color:inherit;text-decoration:none}
.row:last-child{border-bottom:0}
/* Coverage collapses past its first passes. A checkbox, so it works without script. */
.cov-toggle{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}
.cov-toggle:not(:checked)~.cov-extra{display:none !important}
.cov-more{display:flex;align-items:center;gap:6px;padding:11px 20px;font-size:13px;font-weight:500;color:var(--muted);cursor:pointer;transition:color .15s ease}
.cov-more:hover{color:var(--link)}
.cov-toggle:focus-visible~.cov-more{outline:2px solid var(--focus);outline-offset:-2px;border-radius:0 0 12px 12px}
.cov-less{display:none}
.cov-toggle:checked~.cov-more .cov-all{display:none}
.cov-toggle:checked~.cov-more .cov-less{display:inline}
.cov-chev{transition:transform .15s ease}
.cov-toggle:checked~.cov-more .cov-chev{transform:rotate(180deg)}
a.row:hover{text-decoration:none;color:inherit;background:var(--thead)}
a.row:focus-visible{outline:2px solid var(--focus);outline-offset:-2px}
.row-head{padding:12px 20px;border-bottom:1px solid var(--border);font-size:12px;font-weight:600;color:var(--muted);background:var(--thead)}
.findings-grid{grid-template-columns:110px minmax(0,1fr) 156px}
.coverage-grid{grid-template-columns:minmax(0,40fr) minmax(0,60fr) 12px;padding:12px 20px}
.right{text-align:right}

.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600}
.pill .dot{width:6px;height:6px;border-radius:50%;align-self:center}
.pill.is-dim{filter:grayscale(1);opacity:.6}
/* A faded row already halves it, so the pill there is not faded again. */
.row.is-rej .pill.is-dim{opacity:1}
.sev-major{background:var(--major-bg);color:var(--major-text)}
.sev-major .dot{background:var(--major-dot)}
.sev-moderate{background:var(--moderate-bg);color:var(--moderate-text)}
.sev-moderate .dot{background:var(--moderate-dot)}
.sev-minor{background:var(--minor-bg);color:var(--minor-text)}
.sev-minor .dot{background:var(--minor-dot)}

.finding-cell{display:flex;flex-direction:column;gap:4px}
.finding-cell .claim{font-size:15px;font-weight:500;color:var(--ink);line-height:1.4}
.finding-cell .claim .n{font-family:var(--mono);color:var(--faint);margin-right:8px}
/* Tooltips in the findings table and on cards. Rows are links, so a row's
   tooltip also opens on the row's keyboard focus rather than on a focusable cell. */
.og{position:relative;display:inline-block;cursor:help}
.og-tip{position:absolute;top:calc(100% + 8px);left:0;display:flex;flex-direction:column;gap:2px;width:max-content;max-width:340px;padding:7px 10px;border-radius:6px;background:var(--tip-bg);border:1px solid var(--tip-border);box-shadow:var(--og-shadow);font-family:var(--sans);font-size:12px;font-weight:400;letter-spacing:0;line-height:1.45;color:var(--muted);text-align:left;text-transform:none;text-decoration:none;white-space:normal;opacity:0;visibility:hidden;pointer-events:none;z-index:5;transition:opacity .12s ease,visibility 0s linear .12s}
.og-tip b{font-weight:600;color:var(--tip-text)}
/* In the table the tip opens leftward from its cell; in a card's meta line, rightward. */
.og .og-tip{left:auto;right:0}
.og-meta .og-tip{left:0;right:auto}
.og-none{color:var(--faint)}
.ki-nry{position:relative;font-size:13px;color:var(--faint);text-decoration:underline dotted;text-underline-offset:3px}
.ki-nry .og-tip{left:auto;right:0;transform:none;width:260px;white-space:normal}
/* Over the next row, so a tooltip opening down isn't covered. */
.ff-card a.row:hover{position:relative;z-index:2}
.og-h{text-decoration:underline dotted;text-underline-offset:3px}
.og-h:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:3px}
.og-meta{font-size:12px;color:var(--muted);font-weight:400;text-decoration:underline dotted;text-decoration-color:currentColor;text-underline-offset:3px}
.og-meta:focus-visible{outline:2px solid currentColor;outline-offset:2px;border-radius:3px}
.og-up .og-tip{top:auto;bottom:calc(100% + 8px)}
.og:hover .og-tip,.og:focus-visible .og-tip,a.row:focus-visible .og-tip{opacity:1;visibility:visible;transition:opacity .15s ease .4s,visibility 0s linear .4s}
/* A finding verify rejected: the row fades, and a square tag after the title (not a pill) says why. */
.row.is-rej>:not(:nth-child(2)){opacity:.5}
.row.is-rej .claim{color:var(--rej-title)}
.row.is-rej .claim .n{opacity:.7}
.vtag{display:inline-block;padding:0 6px;border:1px solid var(--vtag-border);background:var(--vtag-bg);border-radius:4px;font-size:12px;font-weight:500;line-height:18px;color:var(--body);vertical-align:1px;white-space:nowrap;cursor:help}
.row .vtag{margin-left:8px}
.og.vtag .og-tip{left:0;right:auto;transform:none;width:260px;white-space:normal}
.vtag:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.nowrap{white-space:nowrap}
.og-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
@media (prefers-reduced-motion:reduce){.og-tip{transition:none}}

/* Findings grouped by the replay on main's latest daily build. The tabs reuse
   the Coverage filter's styles; the finding number marks the group: a ring for
   Only in PR, plain for Also in latest build, a dashed ring for Unknown. */
#ff-all:checked~.cf-tabs .ff-tab-all,#ff-pr:checked~.cf-tabs .ff-tab-pr,#ff-ex:checked~.cf-tabs .ff-tab-ex,#ff-un:checked~.cf-tabs .ff-tab-un{color:var(--ink);border-bottom-color:var(--ink)}
#ff-all:checked~.cf-tabs .ff-tab-all .cf-l,#ff-pr:checked~.cf-tabs .ff-tab-pr .cf-l,#ff-ex:checked~.cf-tabs .ff-tab-ex .cf-l,#ff-un:checked~.cf-tabs .ff-tab-un .cf-l{font-weight:600}
#ff-all:focus-visible~.cf-tabs .ff-tab-all,#ff-pr:focus-visible~.cf-tabs .ff-tab-pr,#ff-ex:focus-visible~.cf-tabs .ff-tab-ex,#ff-un:focus-visible~.cf-tabs .ff-tab-un{outline:2px solid var(--focus);outline-offset:4px;border-radius:3px}
#ff-pr:checked~.ff-card a.row[data-og]:not([data-og="pr"]),#ff-ex:checked~.ff-card a.row[data-og]:not([data-og="ex"]),#ff-un:checked~.ff-card a.row[data-og]:not([data-og="un"]){display:none !important}
.ff-card{overflow:visible}
.ff-card>.row-head{border-radius:11px 11px 0 0}
.ff-card .ki-grp{position:relative;margin-top:-1px}
.ff-card .ki-bar{border-radius:0 0 11px 11px}
.ff-card .row>:last-child{padding-left:24px}
.f-t{display:flex;align-items:flex-start;gap:10px}
.f-b{position:relative;cursor:help;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;margin-top:.5px;border-radius:50%;box-sizing:border-box;font-family:var(--mono);font-size:11.5px;font-weight:500;line-height:1;color:var(--badge-num)}
.f-b-pr{box-shadow:inset 0 0 0 1px var(--badge-pr-ring);color:var(--badge-pr-num)}
.f-b-un{border:1px dashed var(--badge-dash)}
.f-n{cursor:inherit}
.f-b .og-tip{left:calc(100% + 10px);right:auto;top:50%;bottom:auto;transform:translateY(-50%);font-family:var(--sans)}
.f-b:hover .og-tip{opacity:1;visibility:visible;transition:opacity .15s ease .4s,visibility 0s linear .4s}
/* Fade the colour, not the opacity, or the tooltip goes see-through. */
.row.is-rej .f-b.f-n{opacity:1;color:var(--rej-title)}
.ffi{margin-left:auto;align-self:center;padding-bottom:10px;position:relative}
.ffi-btn{display:flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:50%;background:none;color:var(--faint);cursor:pointer}
.ffi-btn:hover,.ffi:focus-within .ffi-btn{color:var(--ink)}
.ffi-btn:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.ffi-pop{position:absolute;right:-4px;top:calc(100% - 4px);z-index:60;width:300px;box-sizing:border-box;padding:12px 14px;display:flex;flex-direction:column;gap:10px;background:var(--tip-bg);border:1px solid var(--pop-border);border-radius:8px;box-shadow:var(--pop-shadow);font-family:var(--sans);font-size:12.5px;line-height:1.45;color:var(--muted);text-align:left;white-space:normal;opacity:0;visibility:hidden;transition:opacity .15s ease .15s,visibility 0s linear .3s}
.ffi:hover .ffi-pop,.ffi:focus-within .ffi-pop{opacity:1;visibility:visible;transition:opacity .15s ease .15s,visibility 0s linear .15s}
.ffi-h{font-weight:600;color:var(--ink);font-size:13px}
.ffi-p{margin:0}
.ffi-p .ffi-l{align-self:auto}
.ffi-b{white-space:nowrap}
.ffi-l{align-self:flex-start;color:var(--link);text-decoration:underline;text-underline-offset:2px}
@media (max-width:820px){.ffi{display:none}.ff .cf-tabs{overflow-x:auto;scrollbar-width:none}.ff .cf-tabs::-webkit-scrollbar{display:none}.ki-bar{grid-template-columns:minmax(0,1fr) !important;gap:4px !important}.ki-sum .ki-cnt{white-space:nowrap}.ff-card .row>:last-child{padding-left:0}}
/* At phone width a label near the right edge has no room for its tooltip, and
   a hidden one still widens the page, so a card label's tooltip spans the meta
   line, a number's spans the finding title, and the Related column, now under
   the title, opens its tooltips rightward. */
@media (max-width:820px){.og-tip{max-width:calc(100vw - 32px)}.card .meta,.ff-card .claim{position:relative}.og-meta,.ff-card .f-b{position:static}.og-meta .og-tip,.ff-card .f-b .og-tip{left:0;right:0;width:auto;max-width:none;transform:none}.ff-card .f-b .og-tip{top:calc(100% + 6px);bottom:auto}.ff-card .row>:last-child .og-tip{left:0;right:auto;transform:none;max-width:calc(100vw - 64px)}}
@media (prefers-reduced-motion:reduce){.ffi-pop,.ffi:hover .ffi-pop{transition:none}}

/* Known issues: the Findings table's Status labels and "Known issues" row,
   the card's linked issues, GitHub issue links, and their preview card */
/* Related: one line per issue or PR, left-aligned so the icons and labels line up. */
.ki-st{display:flex;flex-direction:column;align-items:flex-start;gap:0;text-align:left;font-size:13px;line-height:21px;color:var(--body)}
.ki-mt{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.ki-reg{display:inline-flex;align-items:center;gap:6px;color:var(--body);font-weight:400}
.ki-x{display:inline-flex;color:var(--danger)}
.ki-st .ki-state{font-size:13px;color:var(--muted)}
.ki-bar{display:grid;grid-template-columns:110px minmax(0,1fr);gap:16px;align-items:center;padding:11px 20px;background:var(--thead);border-top:1px solid var(--border);font-size:12.5px;color:var(--faint)}
.ki-grp .ki-lbl{display:inline-flex;align-items:center;gap:8px;white-space:nowrap}
.ki-bar b{font-weight:600;color:var(--body)}
.ki-dot{color:var(--dot-neutral);margin:0 6px}
.ki-cnt{color:var(--muted);text-decoration:underline dotted;text-decoration-thickness:1px;text-decoration-color:color-mix(in srgb,var(--muted) 50%,transparent);text-underline-offset:3px;cursor:pointer;border-radius:2px}
.ki-cnt:hover,.ki-cnt[aria-expanded="true"]{color:var(--ink);text-decoration-color:currentColor}
.ki-lc{position:fixed;z-index:60;width:420px;max-width:calc(100vw - 24px);max-height:none;overflow:visible;box-sizing:border-box;background:var(--tip-bg);border:1px solid var(--pop-border);border-radius:10px;box-shadow:var(--pop-shadow);padding:10px 12px;display:none;flex-direction:column;font-family:var(--sans);text-align:left}
.ki-lc.ki-lc-scroll{max-height:calc(100vh - 24px);overflow-y:auto}
.ki-lc.is-open{display:flex}
.ki-lc-h{font-size:11.5px;font-weight:600;color:var(--faint);padding:2px 2px 6px}
.ki-lc-it{display:grid;grid-template-columns:56px 1fr;gap:8px;padding:6px 2px;border-top:1px solid var(--hairline);font-size:12.5px;line-height:1.4;color:var(--body)}
.ki-lc-m{display:block;font-size:11.5px;color:var(--faint);margin-top:1px}
a.ki-lc-n{font-family:var(--mono);font-size:12px;color:var(--link);text-decoration:underline dotted;text-decoration-thickness:1px;text-decoration-color:color-mix(in srgb,var(--link) 50%,transparent);text-underline-offset:3px}
a.ki-lc-n:hover,a.ki-lc-n:focus-visible{text-decoration:underline dotted;text-decoration-color:currentColor}
/* The row draws its own top border. */
.row:has(+ .ki-grp){border-bottom:0}
/* A dotted text underline, never a border: the global a:hover underline would draw a second line. */
a.ki-num,a.ki-ev{color:var(--link);text-decoration:underline dotted;text-decoration-thickness:1px;text-decoration-color:color-mix(in srgb,var(--link) 50%,transparent);text-underline-offset:3px}
a.ki-num,.ki-num-t{font-family:var(--mono);font-size:12px}
.ki-num-t[data-title]:hover{text-decoration:underline dotted;text-decoration-thickness:1px}
a.ki-num:hover,a.ki-num:focus-visible,a.ki-ev:hover,a.ki-ev:focus-visible{color:var(--link-hover);text-decoration:underline dotted;text-decoration-thickness:1px;text-decoration-color:currentColor;outline:none}
a.ki-num:focus-visible,a.ki-ev:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:2px}
.ki-empty{display:flex;align-items:center;gap:12px;padding:20px}
.ki-empty-ic{width:28px;height:28px;border-radius:50%;background:var(--pass-bg);color:var(--success);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.ki-empty b{display:block;font-size:15px;font-weight:600;color:var(--ink);line-height:1.4}
.ki-empty-sum{font-size:13px;line-height:1.6;color:var(--muted)}
.ki-empty-sum b{display:inline;font-size:13px;font-weight:500;color:var(--body)}
a.ki-empty-go{margin-left:auto;font-size:13px;white-space:nowrap}
.ki-card{position:fixed;z-index:60;width:340px;max-width:calc(100vw - 24px);box-sizing:border-box;background:var(--tip-bg);border:1px solid var(--pop-border);border-radius:10px;box-shadow:var(--pop-shadow);padding:12px 14px;display:none;flex-direction:column;gap:6px;pointer-events:none;font-family:var(--sans);text-align:left}
.ki-card.is-open{display:flex}
.ki-card-top{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)}
.ki-card-top .ki-s{font-weight:500}
.ki-card-top .ki-s.is-open{color:var(--success)}
.ki-card-top .ki-s.is-closed{color:var(--ki-closed)}
.ki-card-top .ki-n{font-family:var(--mono);font-size:11.5px;color:var(--faint)}
.ki-card-top .ki-d{margin-left:auto;color:var(--faint)}
.ki-card-t{font-size:13.5px;font-weight:600;color:var(--ink);line-height:1.35}
.ki-card-x{font-size:12.5px;color:var(--body);line-height:1.5;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.ki-card-f{font-size:11.5px;color:var(--faint);border-top:1px solid var(--hairline);padding-top:7px;margin-top:2px}

/* Finding cards */
.card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:32px;display:flex;flex-direction:column;gap:28px;box-shadow:var(--card-shadow);scroll-margin-top:24px}
.card.major{box-shadow:var(--major-card-shadow)}
.card > header{display:flex;flex-direction:column;gap:12px}

/* The meta line is one type token: 12px on one baseline. Hierarchy comes from
   weight, colour, icon and badge, never from size. */
.meta{display:flex;flex-wrap:wrap;align-items:baseline;column-gap:14px;row-gap:6px;font-size:12px;line-height:18px}
.meta .group{display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:8px}
.meta .group.identity{gap:10px}
/* The one place the meta row's single type size is broken, deliberately: an
   uppercase kicker for the title, in the same family as REPRODUCE and EVIDENCE.
   At 11px its capitals stand as tall as the row's 12px lowercase, so it still
   sits on the shared baseline, and being muted it introduces the finding
   without competing with the severity badge beside it. */
.meta .who{font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:var(--muted)}
.meta .group.context{color:var(--muted)}
.meta .rule{align-self:center;width:1px;height:12px;background:var(--divider)}
.meta .sep{color:var(--sep)}
.meta .confirmed{display:inline-flex;align-items:baseline;gap:4px;color:var(--muted);font-weight:400}
.meta .confirmed svg{align-self:center;color:var(--success)}
.meta .reproduced{color:var(--faint-rate)}
/* A finding's linked issues end the meta line; a label never wraps away from its number. */
.meta .f-ki{color:var(--faint-rate);white-space:nowrap}
.cp-btn,.ln-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:-6px -6px -6px auto;align-self:center;position:relative;border:0;padding:0;border-radius:7px;background:transparent;color:var(--cp-rest);cursor:pointer;transition:color .15s ease,background-color .15s ease}
.card .cp-btn:hover,.card .ln-btn:hover{color:var(--ink);background:var(--cp-hover-bg)}
.card .cp-btn:focus-visible,.gh-btn:focus-visible,.card .ln-btn:focus-visible,.code-cp:focus-visible{outline:2px solid var(--focus);outline-offset:1px;color:var(--ink)}
.cp-btn:hover::after,.cp-btn:focus-visible::after,.cp-btn.is-copied::after,.gh-btn:hover::after,.gh-btn:focus-visible::after,.ln-btn:hover::after,.ln-btn:focus-visible::after,.ln-btn.is-copied::after{content:attr(data-tip);position:absolute;top:calc(100% + 6px);right:0;white-space:nowrap;padding:2px 7px;border-radius:5px;background:var(--tip-bg);color:var(--tip-text);border:1px solid var(--tip-border);box-shadow:var(--tip-shadow);font-family:var(--sans);font-size:11px;font-weight:500;line-height:1.5;pointer-events:none;z-index:3}
.cp-btn .cp-ok{display:none}
/* File a GitHub issue: sits just left of Copy, the pair pushed right together. */
.gh-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:-6px 0 -6px auto;align-self:center;position:relative;border-radius:7px;color:var(--cp-rest);text-decoration:none;transition:color .15s ease,background-color .15s ease}
.gh-btn:last-child{margin-right:-6px}
.gh-btn+.cp-btn{margin-left:-19px}
.gh-btn:hover{color:var(--ink);background:var(--cp-hover-bg)}
/* A bug nobody has reported: a labelled button, flashed on arrival from its row. */
.gh-btn.is-file{width:auto;height:30px;gap:6px;padding:0 12px 0 10px;border:1px solid var(--border);border-radius:8px;background:var(--card);color:var(--body);font-size:12.5px;font-weight:500;white-space:nowrap}
.gh-btn.is-file:hover{color:var(--ink);background:var(--card);border-color:var(--muted)}
.gh-btn.is-file::after{display:none}
.gh-btn.is-file+.cp-btn,.gh-btn.is-file+.ln-btn{margin-left:-12px}
@keyframes fileFlash{from{outline-color:var(--focus)}to{outline-color:transparent}}
.gh-btn.is-file.flash{outline:2px solid var(--focus);outline-offset:3px;animation:fileFlash 1.2s ease-out forwards}
@media (prefers-reduced-motion:reduce){.gh-btn.is-file.flash{animation:none}}
.gh-toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,8px);display:flex;align-items:center;gap:8px;padding:9px 14px;border-radius:8px;background:var(--toast-bg);color:var(--toast-text);border:1px solid var(--toast-border);font-family:var(--sans);font-size:13px;box-shadow:0 6px 18px rgba(0,0,0,.2);opacity:0;pointer-events:none;transition:opacity .15s ease,transform .15s ease;z-index:50}
.gh-toast.show{opacity:1;transform:translate(-50%,0)}
.gh-toast svg{color:var(--toast-check)}
@media (prefers-reduced-motion:reduce){.gh-btn,.gh-toast{transition:none}}
.cp-btn.is-copied,.ln-btn.is-copied{color:var(--success) !important}
.cp-btn.is-copied .cp-ok{display:block}
.cp-btn.is-copied .cp-ico{display:none}
/* Copy link: last in the row, after Copy prompt, and styled with it above. */
.cp-btn:has(+.ln-btn){margin-right:0}
.cp-btn+.ln-btn,.gh-btn+.ln-btn{margin-left:-19px}
.ln-btn .ln-ok{display:none}
.ln-btn.is-copied .ln-ok{display:block}
.ln-btn.is-copied .ln-ico{display:none}
/* Opened from a shared link: a short ring shows which finding was meant. */
article.card:target{animation:ln-ring 2.4s ease-out 1}
@keyframes ln-ring{0%,40%{box-shadow:0 0 0 4px var(--ln-ring)}100%{box-shadow:0 0 0 4px transparent}}
@media (prefers-reduced-motion:reduce){.ln-btn{transition:none}article.card:target{animation:none;box-shadow:0 0 0 2px var(--ln-ring)}}

/* Code block in a step: its copy button shows on hover or focus, so at rest
   it doesn't compete with the agent button. */
.code-blk{position:relative;margin:8px 0 6px}
.code-blk pre{margin:0;padding:12px 44px 12px 14px;background:var(--code-blk-bg);border:1px solid var(--code-blk-border);border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere}
/* A step's code wraps rather than scrolls: a scrollbar the OS hides reads as text cut off at the card's edge. Copy keeps the lines as written. */
.code-blk pre code{font-family:var(--mono);font-size:13px;line-height:1.6;color:var(--code-text);white-space:inherit;overflow-wrap:inherit}
.code-cp{position:absolute;top:7px;right:7px;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;border:0;padding:0;border-radius:6px;background:transparent;color:var(--faint);cursor:pointer;opacity:0;transition:opacity .15s ease,color .15s ease,background-color .15s ease}
.code-blk:hover .code-cp,.code-blk:focus-within .code-cp,.code-cp.is-copied{opacity:1}
.code-cp:hover{color:var(--ink);background:var(--code-cp-hover-bg)}
/* Inline code in Steps to Reproduce: click to copy. The ordinary pointer, not the copy
   cursor, and a tooltip above the chip that turns green once it has copied. */
code.cc{position:relative;cursor:pointer;transition:background-color .15s ease}
code.cc:hover{background:var(--code-chip-hover-bg)}
code.cc:hover::after,code.cc.is-copied::after{content:attr(data-tip);position:absolute;left:50%;bottom:calc(100% + 6px);transform:translateX(-50%);white-space:nowrap;padding:2px 7px;border-radius:5px;background:var(--tip-bg);color:var(--tip-text);border:1px solid var(--tip-border);box-shadow:var(--tip-shadow);font-family:var(--sans);font-size:11px;font-weight:500;line-height:1.5;pointer-events:none;z-index:5}
code.cc.is-copied::after{color:var(--success)}
@media (prefers-reduced-motion:reduce){code.cc{transition:none}}
.code-cp:hover::after,.code-cp:focus-visible::after,.code-cp.is-copied::after{content:attr(data-tip);position:absolute;top:calc(100% + 6px);right:0;white-space:nowrap;padding:2px 7px;border-radius:5px;background:var(--tip-bg);color:var(--tip-text);border:1px solid var(--tip-border);font-family:var(--sans);font-size:11px;font-weight:500;line-height:1.5;pointer-events:none;z-index:3}
.code-cp .cp-ok{display:none}
.code-cp.is-copied{color:var(--success) !important}
.code-cp.is-copied .cp-ok{display:block}
.code-cp.is-copied .cp-ico{display:none}
@media (hover:none){.code-cp{opacity:.8}}
@media (prefers-reduced-motion:reduce){.code-cp{transition:none}}

h2.card-title{margin:0;font-family:var(--display);font-size:24px;font-weight:600;line-height:1.3;color:var(--ink)}
.card-summary{font-size:15px;line-height:1.65;color:var(--body);max-width:var(--measure)}

/* Below the title, one 720px reading column of plain sections; the card's gap spaces them. */
.f-sec{display:flex;flex-direction:column;gap:10px;max-width:720px}
.f-lab{font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:var(--body)}
.f-txt{margin:0;font-size:15px;line-height:1.6;color:var(--body)}
article.card .card-details{max-width:720px}
/* Observed and Expected read as one comparison. Severity colour marks Observed
   as the problem; Expected is quieter by its rule, fill and label only, so its
   text never looks disabled. Expected is a cool grey, so on a Minor card the two
   are darker and lighter steps of one grey rather than two temperatures. */
.f-cmp{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;--sev:var(--cmp-minor);--sev-t:var(--cmp-minor-t);--tint:var(--cmp-minor-tint)}
.f-cmp.major{--sev:var(--cmp-major);--sev-t:var(--major-text);--tint:var(--cmp-tint)}
.f-cmp.moderate{--sev:var(--cmp-moderate);--sev-t:var(--moderate-text);--tint:var(--cmp-tint)}
.f-cmp>div{display:flex;flex-direction:column;gap:8px;padding:14px 18px;border-left:3px solid;border-radius:0 8px 8px 0}
.f-cmp>.f-cmp-o{border-left-color:var(--sev);background:color-mix(in srgb,var(--sev) var(--tint),transparent)}
.f-cmp-o .f-lab{color:var(--sev-t)}
.f-cmp>.f-cmp-e{border-left-color:var(--cmp-exp-rule);background:var(--cmp-exp-bg)}
.f-cmp-e .f-lab{color:var(--muted)}
@media (max-width:640px){.f-cmp{grid-template-columns:1fr}}


/* Steps to Reproduce answers "how do I make this happen?", so it is text only and one
   column. Screenshots all live under Evidence, which answers "show me that it
   happened"; a featured shot here meant the same image appeared twice. */
/* What must be true first, then what to do. Setup is Coverage's P row, so
   neither part needs a label. */
.repro-group{display:flex;flex-direction:column;gap:4px}
.repro-group.steps{margin-top:4px}
.repro-steps{font-size:14px;line-height:1.6;color:var(--body)}

/* The end of a card: closed rows, fact then hypothesis then suggestion. Solid
   for what the run saw or found, dashed for the guess. */
.card-details{display:flex;flex-direction:column;gap:8px}
.lc{border:1px solid var(--border);border-radius:10px;padding:0 20px}
.lc.hyp{border-style:dashed;border-color:var(--dash)}
.lc>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;padding:14px 0;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:var(--body);transition:color .15s ease}
.lc>summary::-webkit-details-marker{display:none}
.lc>summary:hover{color:var(--ink)}
/* The ring follows the row's own rounded border, open or closed, rather than circling the summary line inside it. */
.lc>summary:focus-visible{outline:none}
.lc:has(>summary:focus-visible){outline:2px solid var(--focus);outline-offset:-1px}
.lc-tail{font-weight:500;color:var(--faint)}
/* A count reads "2x" with a letter on the baseline, kept lowercase in an uppercase label. */
.n-x{text-transform:none;letter-spacing:.02em}
.lc .lc-chev{flex:none;transition:transform .15s ease}
.lc[open] .lc-chev{transform:rotate(90deg)}
.lc-body{padding:0 0 16px 20px;display:flex;flex-direction:column;gap:14px;min-width:0}
.lc-body p{font-size:14px;line-height:1.65;color:var(--body);max-width:var(--measure)}
/* Evidence: a muted header over the text as logged, mono for the log and sans
   for everything about it. The row is the only box; red marks only the error. */
.lc.ev .lc-body{gap:16px}
.ev-snip{display:flex;flex-direction:column;gap:6px;min-width:0}
.ev-snip-h{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;font-size:12px;color:var(--muted)}
.ev-snip-h .log-link{font-weight:500}
.ev-snip-b{font-family:var(--mono);font-size:12px;line-height:1.7;color:var(--body);background:var(--thead);border-radius:6px;padding:10px 14px;white-space:pre;overflow-x:auto}
.ev-snip a{color:var(--body);text-decoration:underline dotted var(--ev-underline);text-underline-offset:3px}
.ev-snip a:hover{color:var(--link);text-decoration-color:var(--link)}
.ev-snip mark{background:var(--ev-mark);color:inherit;border-radius:2px;padding:0 1px}
.ev-err{color:var(--danger)}
.ev-miss-k{font-weight:600;color:var(--body)}
.ev-miss .ev-snip-b{background:none;border:1px dashed var(--hairline);color:var(--muted)}
/* Regression test: one label style, one meta style; sizes fixed so the block never inherits the page's. */
.rt-group{display:flex;flex-direction:column;gap:6px}
.rt-group+.rt-group{gap:4px}
.rt-label{font-size:12px;font-weight:600;line-height:1.5;color:var(--body)}
.rt-cases{margin:0;padding-left:20px;font-size:14px;line-height:1.6;color:var(--body);max-width:var(--measure)}
.rt-cases>li{margin:0 0 10px;padding-left:4px}
.rt-cases>li:last-child{margin-bottom:0}
.rt-other{margin:0;padding-left:20px;list-style:disc;font-size:12.5px;line-height:1.55}
.rt-other>li{margin:0 0 2px;padding-left:4px}
.rt-other>li::marker{color:var(--sep)}
.rt-meta{margin-top:3px;font-size:12.5px;line-height:1.55;color:var(--muted)}
.rt-other .rt-meta{margin-top:0}
.rt-meta code{background:none;padding:0;font-size:12px;color:var(--body)}
.rt-row{display:flex;align-items:baseline;gap:8px}
.rt-file{font-family:var(--mono);font-size:12px;color:var(--link);text-decoration:none;word-break:break-all}
a.rt-file:hover{text-decoration:underline}
span.rt-file{color:var(--body)}
.rt-sep{color:var(--sep)}
.rt-t{flex:none;min-width:30px;box-sizing:border-box;text-align:center;font-size:10.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;line-height:1}
.rt-t-tint{padding:3px 5px;border-radius:4px;background:var(--rt-tag-bg);color:var(--rt-tag-ink)}

/* Coverage */
/* Filter tabs are labels for hidden radios, which precede the tabs and the
   card so both can react to the checked one. The selected tab is ink, not an
   accent: colour here means status or link. Each label stacks a hidden
   semibold copy in the same grid cell, so selecting one never shifts the row. */
.cf{display:flex;flex-direction:column;gap:14px}
.cf-radio{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}
.cf-tabs{display:flex;gap:20px;border-bottom:1px solid var(--border)}
.cf-tab{display:inline-grid;padding:0 0 10px;margin-bottom:-1px;font-size:13px;color:var(--muted);cursor:pointer;border-bottom:2px solid transparent;white-space:nowrap;transition:color .15s ease}
.cf-tab>span{grid-area:1/1}
.cf-tab .cf-l{font-weight:500}
.cf-tab .cf-g{visibility:hidden;font-weight:600;padding-right:3px}
.cf-tab .cf-cnt{color:var(--faint);font-weight:400;margin-left:3px}
.cf-tab:hover{color:var(--ink)}
#cf-all:checked~.cf-tabs .cf-tab-all,#cf-i:checked~.cf-tabs .cf-tab-i,#cf-p:checked~.cf-tabs .cf-tab-p,#cf-n:checked~.cf-tabs .cf-tab-n{color:var(--ink);border-bottom-color:var(--ink)}
#cf-all:checked~.cf-tabs .cf-tab-all .cf-l,#cf-i:checked~.cf-tabs .cf-tab-i .cf-l,#cf-p:checked~.cf-tabs .cf-tab-p .cf-l,#cf-n:checked~.cf-tabs .cf-tab-n .cf-l{font-weight:600}
#cf-all:focus-visible~.cf-tabs .cf-tab-all,#cf-i:focus-visible~.cf-tabs .cf-tab-i,#cf-p:focus-visible~.cf-tabs .cf-tab-p,#cf-n:focus-visible~.cf-tabs .cf-tab-n{outline:2px solid var(--focus);outline-offset:4px;border-radius:3px}
#cf-i:checked~.cf-card .cf-r:not(.cf-i),#cf-p:checked~.cf-card .cf-r:not(.cf-p),#cf-n:checked~.cf-card .cf-r:not(.cf-n){display:none !important}
/* "Show all" belongs to All: a single kind lists every row and has no footer. */
#cf-i:checked~.cf-card .cov-more,#cf-p:checked~.cf-card .cov-more,#cf-n:checked~.cf-card .cov-more{display:none !important}
#cf-p:checked~.cf-card details.cov-extra.cf-p{display:block !important}
#cf-p:checked~.cf-card .row.cov-extra.cf-p{display:grid !important}
/* Every row keeps its hairline; the -1px tucks whichever row is last in the
   current filter under the card border instead of doubling it. */
.cov-rows{position:relative;margin-bottom:-1px;font-size:14px;line-height:1.5}
.cov-rows>.row,.cov-rows>.cv{border-bottom:1px solid var(--hairline)}
/* The status dot sits inside the scenario cell, not in a column of its own: it
   belongs to that scenario. The gap is wider than bullet-list spacing so the
   dot reads as a status marker rather than a bullet, and the top margin centres
   it on the first line, so a scenario that wraps keeps its dot beside line one.
   The two header indents below are this gap plus the dot, so they move with
   it. */
.cov-scenario{display:flex;align-items:flex-start;gap:13px;color:var(--ink)}
.cov-dot{flex:none;width:8px;height:8px;margin-top:7px;border-radius:50%}
.cov-dot.pass{background:var(--success)}
.cov-dot.issue{background:var(--moderate-dot)}
.cov-dot.none{background:var(--dot-neutral)}
/* Indented by the dot plus the gap, so the label starts where the text does. */
.cov-head-scenario{padding-left:21px}
.cov-result{color:var(--body)}
.cv-f{font-weight:500}
/* The deep teal sits too close to the body text to stand out alone; Party's
   cyan does not need the help. */
:root[data-theme=professional] .cv-f{text-decoration:underline;text-decoration-color:rgba(46,107,94,.35);text-decoration-thickness:1px;text-underline-offset:3px}
:root[data-theme=professional] .cv-f:hover{text-decoration-color:currentColor}
.cov-notrun{grid-column:span 2;color:var(--muted)}
.cov-nr{font-weight:500;color:var(--body)}
/* A passing row is its own disclosure: the whole row toggles its steps. Only
   the header tints; the body never does. */
.cv>summary{border-bottom:0;list-style:none;cursor:pointer;transition:background-color .15s ease}
.cv>summary::-webkit-details-marker{display:none}
.cv>summary:hover{background:var(--thead)}
.cv>summary:focus-visible{outline:2px solid var(--focus);outline-offset:-2px}
/* The open row's divider would cut through the ring's bottom edge. */
.cv[open]>summary:focus-visible::after{display:none}
.cv[open]>summary{background:var(--cv-open);position:relative}
.cv[open]>summary:hover{background:var(--cv-open-hover)}
.cv[open]>summary::after{content:"";position:absolute;left:41px;right:20px;bottom:0;height:1px;background:var(--border)}
.cv-chev-cell{display:inline-flex;justify-content:flex-end;margin-top:5px;color:var(--cv-chev)}
.cv .cv-chev{flex:none;transition:transform .15s ease,color .15s ease}
.cv[open] .cv-chev{transform:rotate(90deg)}
.cv>summary:hover .cv-chev,.cv[open] .cv-chev,.cv>summary:focus-visible .cv-chev{color:var(--muted)}
@media (prefers-reduced-motion:reduce){.cv .cv-chev,.cv>summary{transition:none}}
/* Two edges: step numbers and the P sit in the gutter under the dot, and all
   body text starts under the scenario name. */
.cv-steps{padding:10px 20px 14px 41px}
.cv-steps ol{margin:0;padding-left:0;list-style:none;counter-reset:st;font-size:13px;line-height:1.6;color:var(--body)}
.cv-steps ol>li{position:relative;margin:0 0 2px;padding-left:0;counter-increment:st}
/* Inline, not absolute, so the gutter number shares the text's baseline;
   the margins pull it into the gutter and give the text its 41px edge back. */
.cv-steps ol>li::before{content:counter(st);display:inline-block;width:20px;margin:0 7px 0 -27px;text-align:center;font-size:12px;color:var(--faint);font-variant-numeric:tabular-nums}
/* Coverage card: let popovers overflow */
.cf-card{overflow:visible}
.cf-card>.row-head{border-radius:11px 11px 0 0}
.cf-card .cov-more{border-radius:0 0 11px 11px}
/* Preconditions line: "P" in the step-number gutter, full view on hover */
.cv-pre{position:relative;width:fit-content;max-width:100%;margin:0 0 2px;font-size:13px;line-height:1.6;color:var(--body);cursor:help;outline:none}
.cv-pre .pre-mark{display:inline-block;width:20px;margin:0 7px 0 -27px;text-align:center;font-size:12px;font-weight:400;font-variant-numeric:tabular-nums;color:var(--faint);transition:color .15s ease}
.cv-pre:hover .pre-mark,.cv-pre:focus-visible .pre-mark{color:var(--link)}
.cv-pre:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:3px}
.pre-pop{position:absolute;bottom:calc(100% + 6px);left:-33px;z-index:6;width:440px;max-width:75vw;display:block;visibility:hidden;opacity:0;transition:opacity .12s ease,visibility 0s linear .12s;background:var(--card);border:1px solid var(--pop-border);border-radius:10px;box-shadow:var(--pop-shadow);padding:12px 14px;font-size:13px;line-height:1.55;color:var(--body);white-space:normal;cursor:auto}
/* Opens upward over rows already read; hover waits 150ms so a passing mouse does not open it. */
.cv-pre:hover .pre-pop{visibility:visible;opacity:1;transition:opacity .12s ease .15s,visibility 0s linear .15s}
.cv-pre:focus .pre-pop,.cv-pre:focus-within .pre-pop{visibility:visible;opacity:1;transition:none}
.pre-pop .pre-t{display:block;font-size:11.5px;font-weight:400;color:var(--faint);margin-bottom:4px}
.pre-pop .pre-i{display:block}
.pre-pop .pre-i+.pre-i{margin-top:8px;padding-top:8px;border-top:1px solid var(--pop-sep)}
.pre-pop b{display:block;font-weight:600;color:var(--ink);font-size:12.5px;margin-bottom:2px}
@media (prefers-reduced-motion:reduce){.cv-pre .pre-mark,.pre-pop,.cv-pre:hover .pre-pop{transition:none}}
/* On a finding card the row sits over the steps: its text on the step text, its P over the digits. */
.f-pl{list-style:none;margin:0 0 10px 20px;padding:0;display:flex;flex-direction:column;gap:4px;font-size:14px;line-height:1.6;color:var(--body)}
.f-pl li{position:relative}
.f-pl-p{position:absolute;right:calc(100% + 8px);top:0;font-size:13px;color:var(--faint);cursor:help}
.f-pl-p::after{left:-4px;top:calc(100% + 3px)}
.cov-empty{margin:0;font-size:14px;color:var(--muted)}
/* The screenshot icon supports the check: faint at rest, ink on hover or focus */
.st-ev{color:var(--st-ev);white-space:nowrap;padding:2px 3px;margin-left:3px;border-radius:4px;cursor:zoom-in;transition:color .15s ease}
.st-ev svg{width:1.15em;height:1.15em;stroke-width:1.25;vertical-align:-0.245em}
.st-ev:hover,.st-ev:focus-visible{color:var(--ink) !important;background:none;text-decoration:none}

/* Steps: action / verify / result */
.st-v{color:inherit}
/* PASS / FAIL as tinted tags, like the severity pills */
.st-rs{display:inline-block;margin-left:8px;padding:2px 6px 1px;border-radius:4px;font-size:10.5px;font-weight:700;letter-spacing:.06em;line-height:1.3;vertical-align:.08em;white-space:nowrap}
.st-pass{background:var(--st-pass-bg);color:var(--success)}
.st-fail{background:var(--st-fail-bg);color:var(--danger)}
.st-sep{color:var(--sep)}
/* The tag already separates the icon from the text */
.st-rs+.st-sep{display:none}
.st-ev .st-n{font-size:.86em;margin-left:2px}
/* A step's screenshot, previewed on hover or focus: its crop at full size, or
   the whole window fitted. Fixed to the window and placed by the page script,
   above the icon when there is room, so a wide one is never cut off.
   Clicking opens the whole window in the lightbox. */
.ev-pop{position:fixed;left:-9999px;top:-9999px;z-index:60;width:max-content;max-width:min(1000px,calc(100vw - 24px));box-sizing:border-box;padding:8px;border-radius:10px;background:var(--card);border:1px solid var(--pop-border);box-shadow:var(--pop-shadow);display:flex;flex-direction:column;gap:6px;white-space:normal;cursor:zoom-in;visibility:hidden;opacity:0;pointer-events:none;transition:opacity .12s ease,visibility 0s linear .12s}
/* A tall crop is fitted to the window, keeping its shape, so a laptop screen shows all of it. */
.ev-pop img{display:block;width:auto;max-width:100%;height:auto;max-height:calc(100vh - 72px);object-fit:contain;border:1px solid var(--thumb-border);border-radius:6px;background:repeating-linear-gradient(135deg,var(--thumb-a) 0 8px,var(--thumb-b) 8px 16px)}
.ev-cap{font-family:var(--sans);font-size:11.5px;font-weight:400;line-height:1.3;letter-spacing:0;color:var(--muted)}
a.st-ev:hover .ev-pop,a.st-ev:focus-visible .ev-pop{visibility:visible;opacity:1;transition:opacity .12s ease .12s,visibility 0s linear .12s}
@media (prefers-reduced-motion:reduce){.ev-pop{transition:none}}
/* Every preview is clickable: it stays open as the pointer crosses into it, and a click opens the viewer. */
a.st-ev:hover .ev-pop,a.st-ev:focus-visible .ev-pop{pointer-events:auto;cursor:pointer}
.ev-pop::before,.ev-pop::after{content:"";position:absolute;left:0;right:0;height:14px}
.ev-pop::before{top:-14px}
.ev-pop::after{bottom:-14px}
/* A step compared with the latest build: both builds side by side in the preview, each with its result, stacked on a narrow window. */
.ev-cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.ev-col{display:flex;flex-direction:column;gap:5px;min-width:0}
.ev-h{display:flex;align-items:center;gap:6px;font-family:var(--sans);font-size:12px;line-height:1.3;white-space:nowrap;min-width:0}
.ev-h b{font-weight:600;color:var(--ink)}
.ev-h .st-rs{margin-left:0}
.ev-bd{color:var(--muted);font-size:11.5px;overflow:hidden;text-overflow:ellipsis}
.ev-pop.ev-cmp img{width:min(440px,calc((100vw - 70px)/2));max-width:none}
.ev-none{display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:min(440px,calc((100vw - 70px)/2));aspect-ratio:16/10;border:1px dashed var(--thumb-border);border-radius:6px;font-family:var(--sans);font-size:12px;color:var(--muted);text-align:center;padding:8px}
.ev-ft{font-family:var(--sans);font-size:11.5px;color:var(--muted);text-align:center;padding-top:2px}
a.st-ev:hover .ev-pop .ev-ft{text-decoration:underline;text-underline-offset:2px}
@media (max-width:640px){.ev-cols{grid-template-columns:minmax(0,1fr)}.ev-pop.ev-cmp img,.ev-none{width:calc(100vw - 50px)}}
/* The viewer's two builds side by side, stacked on a narrow screen. */
.lb-cmp{display:grid;grid-template-columns:1fr 1fr;gap:16px;line-height:normal;padding:0 0 2px}
.lb-cmp[hidden],.lb-img>img[hidden]{display:none}
.lb-cmp img.shot-full[hidden]{display:none}
.lb-cmp>div{display:flex;flex-direction:column;gap:8px;min-width:0}
.lb-cmp-h{display:flex;align-items:center;gap:8px;font-family:var(--sans);font-size:13px;line-height:1.3;min-width:0}
.lb-cmp-h b{font-weight:600;color:var(--ink)}
.lb-cmp-h .st-rs{margin-left:0}
.lb-cmp-h .st-rs[hidden]{display:none}
.lb-cmp-h .lb-bd{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lb-cmp img.shot-full{display:block;width:100%;height:auto;max-height:calc(100vh - 220px);border-radius:6px;border:1px solid var(--border);object-fit:contain}
.lb-none{margin:0;box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:16/10;max-height:calc(100vh - 220px);padding:12px;border:1px dashed var(--border);border-radius:6px;font-family:var(--sans);font-size:13px;color:var(--muted);text-align:center}
.lb-none[hidden]{display:none}
/* A comparison keeps the arrows in the panel's side margins, off both screenshots. */
.lb.is-cmp .lb-img{padding:0 48px}
.lb.is-cmp .lb-prev{left:4px}.lb.is-cmp .lb-next{right:4px}
@media (max-width:900px){.lb-cmp{grid-template-columns:1fr}}
/* Stacked, each build gets half the height, so both fit with the caption and close button. */
@media (max-width:900px){.lb-cmp img.shot-full{max-height:calc(50vh - 130px)}}
/* Three or more matches of one kind: "+N more", the rest in a tooltip. */
.ki-more{position:relative;margin-left:4px;text-decoration:underline dotted;text-underline-offset:3px;cursor:help}
.ki-more .og-tip{left:auto;right:0;transform:none;white-space:normal;width:300px;top:calc(100% + 6px)}
.ki-more:hover .og-tip{opacity:1;visibility:visible;transition:opacity .15s ease .4s,visibility 0s linear .4s}
.ki-src,.ki-sim{position:relative;text-decoration:underline dotted;text-underline-offset:3px;cursor:help}
.ki-src .og-tip{left:0;right:auto;transform:none;width:280px;top:calc(100% + 6px);bottom:auto;white-space:normal}
.ki-sim .og-tip{left:auto;right:0;transform:none;width:260px;white-space:normal}
.ki-sim-c .og-tip{left:0;right:auto}
.ki-src:hover .og-tip,.ki-src:focus-visible .og-tip,.ki-sim:hover .og-tip,.ki-sim:focus-visible .og-tip{opacity:1;visibility:visible;transition:opacity .15s ease .4s,visibility 0s linear .4s}
.ki-sev{display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:5px;vertical-align:1px}
.ki-sev-major{background:var(--major-dot)}
.ki-sev-moderate{background:var(--moderate-dot)}
.ki-sev-minor{background:var(--minor-dot)}
.st-obs{display:block;font-size:13px;line-height:1.5;color:var(--muted);margin-top:2px}
.steps li{scroll-margin-top:24px;border-radius:4px;transition:background-color .6s ease}
.steps li:target{background:var(--st-target)}
@media (prefers-reduced-motion:reduce){.st-ev,.steps li{transition:none}}

/* Collapsible sections */
.folds{display:flex;flex-direction:column;border-top:1px solid var(--border)}
.folds details{border-bottom:1px solid var(--border);scroll-margin-top:24px}
.folds summary{display:flex;align-items:center;gap:10px;padding:16px 0;font-size:14px;font-weight:600;color:var(--ink);cursor:pointer;list-style:none}
.folds summary::-webkit-details-marker{display:none}
.folds summary .hint{font-weight:400;color:var(--muted);font-size:13px}
.chev{flex:none;transition:transform .15s ease;color:var(--muted)}
.folds details[open] .chev{transform:rotate(90deg)}
.fold-body{padding:0 0 20px 24px;display:flex;flex-direction:column;gap:16px;font-size:14px;line-height:1.65;color:var(--body);max-width:var(--measure)}
.fold-body p{margin:0 0 10px}
.fold-body p:last-child{margin-bottom:0}
.fold-part{display:flex;flex-direction:column;gap:4px}
.fold-part .fold-label{font-size:12px;font-weight:600;color:var(--muted)}
.log-file{font-family:var(--mono);font-size:13px}
.log-list{margin:2px 0 0;padding-left:20px;font-size:13px;line-height:1.6}
.log-list li{margin:0 0 2px;padding-left:4px}
.log-sep{color:var(--sep)}
.log-note{color:var(--muted)}
.agents-table{display:flex;flex-direction:column;max-width:480px}
.agents-row{display:grid;grid-template-columns:90px 110px 70px 1fr;gap:12px;padding:6px 0;border-bottom:1px solid var(--hairline);font-size:14px;line-height:1.5;color:var(--body)}
.agents-row.agents-head{padding:0 0 4px;font-size:12px;color:var(--muted)}
.agents-row.agents-total{border-bottom:0;color:var(--ink);font-weight:500}
.agents-row .num{font-family:var(--mono);font-size:13px}
.agents-row .muted{color:var(--muted);font-weight:400}
.verdicts{display:flex;flex-wrap:wrap;gap:8px}
.verdict{font-family:var(--mono);font-size:12px;padding:3px 8px;border-radius:6px;background:var(--pass-bg);color:var(--success)}
.verdict.disputed{background:var(--major-bg);color:var(--major-text)}
.verdict.unresolved{background:var(--minor-bg);color:var(--minor-text)}

/* A maker's mark, not a section: a bug is found, looked at and fixed, in the
   time it takes to notice it. The run's cost lives on the Run tile; repeating
   it here made the page end on an invoice. */
footer.sig{display:flex;flex-direction:column;align-items:center;gap:12px;padding:56px 0 8px}
.sig p{margin:0;font-family:var(--mono);font-size:11px;color:var(--faint)}
.sig-link{color:var(--muted);text-decoration:none}
.sig .sig-legal{margin-top:-6px;font-size:10.5px;color:var(--sig-legal)}
.sig-link:hover{color:var(--link);text-decoration:underline}

/* The performance still takes 7s; the cycle is 11. Every beat below is its old
   percentage scaled by 7/11, so the animation itself is paced exactly as
   before -- the extra four seconds are an empty dotted line at the end. It
   reads as a mark that occasionally does something rather than a loop, which
   needs the resting state to be the plain footer: resting on the check would
   leave a result sitting there as though it belonged to this report. */
.sg{position:relative;width:180px;height:40px;--sig-loop:11s}
.sg-line{position:absolute;left:0;right:0;bottom:3px;border-bottom:1.5px dotted var(--divider)}
.sg-bug{position:absolute;left:0;bottom:5px;display:block;width:16px;height:14px;color:var(--sig-bug);filter:var(--sig-bug-glow);opacity:0;animation:sg-bug var(--sig-loop) ease-in-out infinite}
.sg-bug svg{display:block}
.sg-mag{position:absolute;left:0;bottom:3px;color:var(--sig-medium);opacity:0;animation:sg-mag var(--sig-loop) ease-in-out infinite}
.sg-q,.sg-bang{position:absolute;bottom:22px;font-family:var(--mono);font-size:12px;font-weight:500;opacity:0}
.sg-q{left:124px;color:var(--sig-medium);animation:sg-q var(--sig-loop) ease infinite}
.sg-bang{left:66px;color:var(--sig-bang);animation:sg-bang var(--sig-loop) ease infinite}
.sg-pop{position:absolute;left:60px;bottom:6px;color:var(--sig-ok);filter:var(--sig-ok-glow);opacity:0;animation:sg-pop var(--sig-loop) ease infinite}
@keyframes sg-bug{0%{transform:translateX(0px) translateY(0px) rotate(90deg);opacity:0}2.5%{opacity:1}8.9%{transform:translateX(40px) translateY(0px) rotate(90deg)}12.7%{transform:translateX(32px) translateY(0px) rotate(-90deg)}19.1%,36.3%{transform:translateX(60px) translateY(0px) rotate(90deg)}37.5%{transform:translateX(60px) translateY(-9px) rotate(90deg)}38.8%{transform:translateX(60px) translateY(0px) rotate(90deg)}39.5%{transform:translateX(60px) translateY(-2px) rotate(90deg)}40.1%{transform:translateX(60px) translateY(0px) rotate(90deg);opacity:1}41.4%,100%{transform:translateX(60px) translateY(0px) rotate(90deg);opacity:0}}
@keyframes sg-mag{0%,3.8%{transform:translateX(-26px);opacity:0}7.6%{opacity:1}21.6%{transform:translateX(58px)}29.3%,33.1%{transform:translateX(114px)}36.9%,40.7%{transform:translateX(57px);opacity:1}42%,100%{transform:translateX(57px);opacity:0}}
@keyframes sg-q{0%,28.6%{opacity:0;transform:translateY(4px) scale(.6)}29.9%{opacity:1;transform:translateY(-1px) scale(1.25)}31.2%,33.1%{opacity:1;transform:translateY(0) scale(1)}34.4%,100%{opacity:0}}
@keyframes sg-bang{0%,36.3%{opacity:0;transform:translateY(4px) scale(.6)}37.5%{opacity:1;transform:translateY(-1px) scale(1.25)}38.8%,40.7%{opacity:1;transform:translateY(0) scale(1)}42%,100%{opacity:0}}
@keyframes sg-pop{0%,41.4%{opacity:0;transform:scale(.4)}43.9%{opacity:1;transform:scale(1.2)}45.8%,57.3%{opacity:1;transform:scale(1)}61.7%,100%{opacity:0}}
/* The magnifier leaves as the check arrives, in place, rather than drifting
   back down the line while it fades. The check is the answer to the question it
   was asking, so once the check is there the magnifier has nothing left to do
   and lingering read as though it were still looking. */

/* Reduced motion keeps the punchline and drops the performance: the line and
   the check, which is what the mark is actually saying. */
@media (prefers-reduced-motion:reduce){
	.sg *{animation:none !important}
	.sg-pop{opacity:1}
	.sg-bug,.sg-mag,.sg-q,.sg-bang{opacity:0 !important}
}

/* Lightbox. The thumbnail is a real link to the raw image, so without
   JavaScript clicking it still shows the full size; the script intercepts and
   opens this instead. */
.lb[hidden]{display:none}
.lb{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:32px;background:var(--lb-backdrop)}
.lb-backdrop{position:absolute;inset:0;border:0;padding:0;background:transparent;cursor:zoom-out}
.lb-panel{position:relative;width:min(1562px,100%);max-height:100%;overflow:auto;padding:16px;border-radius:12px;background:var(--card);border:1px solid var(--border);box-shadow:var(--lb-shadow);display:flex;flex-direction:column;gap:12px}
.lb-panel img{display:block;width:auto;max-width:100%;height:auto;max-height:calc(100vh - 140px);margin:0 auto;object-fit:contain;border-radius:8px;background:repeating-linear-gradient(135deg,var(--thumb-a) 0 12px,var(--thumb-b) 12px 24px)}
.lb-img{position:relative}
.lb-nav{position:absolute;top:50%;transform:translateY(-50%);width:34px;height:34px;padding:0;border-radius:999px;display:flex;align-items:center;justify-content:center;background:var(--lb-nav-bg);border:1px solid var(--lb-nav-border);color:var(--lb-nav-text);box-shadow:0 1px 3px rgba(0,0,0,.14);cursor:pointer}
.lb-nav[hidden]{display:none}
.lb-prev{left:12px}.lb-next{right:12px}.lb-nav.dis{opacity:.35;pointer-events:none}
.lb-pos{margin:0 -6px 0 auto;align-self:flex-start;line-height:1.5;font-size:14px;font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap}
.lb-foot{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.lb-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.lb-cap{font-size:14px;line-height:1.5;color:var(--body)}
.lb-step{font-weight:600;color:var(--ink);text-decoration:none}.lb-step:hover{text-decoration:underline}
.lb-cap .step-sep{color:var(--sep)}
.lb-file{font-family:var(--mono);font-size:11px;color:var(--muted);word-break:break-all}
.lb-file a{font-family:var(--mono)}
.lb-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border-radius:999px;background:var(--card);border:1px solid var(--border);color:var(--body);cursor:pointer;transition:border-color .15s ease,color .15s ease}
.lb-close:hover{border-color:var(--hover-border);color:var(--ink)}

/* Test files: the name opens the viewer, where Copy and Download live */
.fn{font-family:var(--mono);font-size:.9em;background:var(--code-bg);padding:1px 5px;border-radius:4px;color:var(--link);text-decoration:none;border-bottom:1px dashed color-mix(in srgb,var(--link) 45%,transparent);cursor:zoom-in}
.fn:hover{color:var(--link-hover);border-bottom-style:solid;text-decoration:none}
.fv-panel{position:relative;width:min(960px,100%);max-height:100%;display:flex;flex-direction:column;border-radius:12px;overflow:hidden;background:var(--card);border:1px solid var(--border);box-shadow:var(--lb-shadow)}
.fv-h{display:flex;align-items:center;gap:10px;padding:10px 12px 10px 16px;border-bottom:1px solid var(--hairline);background:var(--thead)}
.fv-n{min-width:0;display:flex;white-space:nowrap;font-family:var(--mono);font-size:13px;font-weight:500;color:var(--ink)}
.fv-dir{min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:400;color:var(--faint)}
.fv-f{flex:none}
.fv-m{white-space:nowrap;font-size:12px;color:var(--faint)}
.fv-acts{flex:none;margin-left:auto;display:flex;align-items:center;gap:2px}
.fv-b{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:0;border-radius:6px;background:transparent;color:var(--muted);font:500 12.5px var(--sans);cursor:pointer;text-decoration:none}
.fv-b:hover{background:var(--code-cp-hover-bg);color:var(--ink);text-decoration:none}
.fv-b:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
.fv-b.is-done{color:var(--success)}
.fv .lb-close{margin-left:6px;width:30px;height:30px}
.fv-src{flex:1 1 auto;min-height:0;margin:0;padding:12px 16px 14px 0;overflow:auto;background:none;font-family:var(--mono);font-size:13px;line-height:1.6;color:var(--code-text);counter-reset:fl}
.fv-src .l{display:block;position:relative;padding-left:52px;white-space:pre}
.fv-src .l::before{counter-increment:fl;content:counter(fl);position:absolute;left:0;width:36px;text-align:right;font-size:12px;color:var(--sep)}
.fv-cells{flex:1 1 auto;min-height:0;overflow:auto}
.fv-cells .fv-src{overflow:visible;padding-top:4px}
.fv-cell+.fv-cell{border-top:1px solid var(--hairline)}
.fv-ct{padding:10px 16px 0 52px;font-size:11.5px;font-weight:500;color:var(--faint)}
.fv-markdown .fv-src{color:var(--body)}
.fn-view{white-space:nowrap}
.fv-table{flex:1 1 auto;min-height:0;overflow:auto}
.fv-table table{border-collapse:collapse;font-family:var(--mono);font-size:12.5px;line-height:1.5;color:var(--code-text)}
.fv-table th,.fv-table td{padding:6px 14px;text-align:left;white-space:pre;border-bottom:1px solid var(--hairline)}
.fv-table th{position:sticky;top:0;background:var(--thead);font-weight:500;color:var(--ink)}
.fv-note{margin:0;padding:10px 16px;border-top:1px solid var(--hairline);font-size:13px;color:var(--muted)}

/* Back to top */
.to-top{position:fixed;right:24px;bottom:24px;z-index:20;display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:999px;background:var(--totop-bg);border:1px solid var(--totop-border);color:var(--totop-icon);box-shadow:var(--totop-shadow);text-decoration:none;opacity:0;pointer-events:none;transform:translateY(8px);transition:opacity .2s ease,transform .2s ease,border-color .15s ease,color .15s ease}
.to-top.show{opacity:1;pointer-events:auto;transform:translateY(0)}
.to-top:hover{border-color:var(--hover-border);color:var(--totop-icon-hover);text-decoration:none}
/* The shared focus ring. Last, so .folds summary still beats .lc>summary and .cv>summary. */
.mode-tip:focus-visible,.sh-btn:focus-visible,a.tile:focus-visible,.ki-cnt:focus-visible,.st-ev:focus-visible,.folds summary:focus-visible,.lb-nav:focus-visible,.lb-close:focus-visible,.fn:focus-visible,.to-top:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.to-top::after{right:calc(100% + 8px);top:50%;transform:translateY(-50%)}

@media (max-width:820px){
	:root{--gutter:16px}
	.tiles{grid-template-columns:minmax(0,1fr)}
	.agents-row{grid-template-columns:minmax(0,1fr) minmax(0,1.2fr) auto auto;gap:10px}
	.row{grid-template-columns:minmax(0,1fr) !important;gap:8px}
	.row-head{display:none}
	.cov-notrun{grid-column:auto}
	.cv-chev-cell{justify-content:flex-start}
	.lb{padding:12px}
	.fv-m{display:none}
	.fv-b{padding:0 7px}
	.card{padding:20px}
	.to-top{right:16px;bottom:16px}
	h1.title{font-size:28px}
}
`;
