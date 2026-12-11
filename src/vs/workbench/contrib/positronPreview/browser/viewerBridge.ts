/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The bridge reads the DOM of a third-party app in the Viewer, which Positron
// didn't build and has no element references into, so it has to use selectors.
/* eslint-disable eslint-js/no-restricted-syntax */

import type { IViewerActOutcome, IViewerBridge, IViewerDialog, IViewerDialogPolicy, IViewerDragPoint, IViewerFile, IViewerIdleOptions, IViewerIdleResult, IViewerLocateOptions, IViewerLocation, IViewerSnapshotOptions, IViewerTarget, IViewerViewport, ViewerAction, ViewerBridgeSnapshot } from '../common/positronViewerAgent.js';

/**
 * Caches the bridge in the app's window on Desktop, where each call is a
 * separate script, with the document it was made for.
 */
const BRIDGE_GLOBAL = '__positronViewerBridge2';

/**
 * Returns a script that runs one bridge method in the app's frame and resolves
 * to `{ ok: true, value }` or `{ ok: false, error }`. `args` must be
 * JSON-serializable. Used on Desktop, where the app's frame is cross-origin
 * and can only be reached through the main process.
 *
 * @param fromHost Whether the script runs in the webview's host frame rather
 *   than the app's, and has to find the app's window from there.
 */
export function viewerBridgeScript(method: keyof IViewerBridge, args: readonly unknown[], fromHost = false): string {
	const target = fromHost ? `(${findViewerContentWindow})(window, false)` : 'window';
	const cache = `target[${JSON.stringify(BRIDGE_GLOBAL)}]`;
	// A frame keeps its window when its first page replaces the initial blank
	// one, so a bridge cached there can be for a document that's gone.
	return `(async () => {
	try {
		const target = ${target};
		if (${cache}?.document !== target.document) {
			${cache} = { document: target.document, bridge: (${createViewerBridge})(target) };
		}
		const bridge = ${cache}.bridge;
		const args = JSON.parse(${JSON.stringify(JSON.stringify(args))});
		return { ok: true, value: await bridge[${JSON.stringify(method)}](...args) };
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
})()
//# sourceURL=positronViewerBridge.js
`;
}

/**
 * Finds the window of the content a webview shows, starting from its host
 * frame, the one running the webview's own index.html. The content is the
 * page in the #preview-iframe that the Viewer loads URIs and HTML strings in,
 * or else the #active-frame itself, where notebook renderers draw output.
 *
 * This function MUST be self-contained, like `createViewerBridge`: on Desktop
 * it's serialized into the script that runs in the host frame.
 *
 * @param requirePreviewFrame Whether the content must be in a #preview-iframe,
 *   as for a URI: without one, the URI's page hasn't loaded yet.
 */
export function findViewerContentWindow(host: Window, requirePreviewFrame: boolean): Window & typeof globalThis {
	const active = host.document.querySelector<HTMLIFrameElement>('#active-frame');
	if (!active?.contentDocument) {
		throw new Error('The Viewer\'s content hasn\'t loaded yet.');
	}
	// Only the Viewer's own frame, not one that output happens to give the same ID.
	const app = active.contentDocument.body?.querySelector<HTMLIFrameElement>(':scope > #preview-iframe');
	if (!app && requirePreviewFrame) {
		throw new Error('The Viewer\'s content hasn\'t loaded yet.');
	}
	const appWindow = app ? app.contentWindow : active.contentWindow;
	if (!appWindow || (app && !app.contentDocument)) {
		throw new Error('Positron can\'t read the Viewer\'s content, because the page is served from a different origin than Positron.');
	}
	return appWindow as Window & typeof globalThis;
}

/**
 * Creates the Viewer bridge for the window of an app showing in the Viewer. It
 * reads the page as an outline for agents, modeled on agent-browser's and
 * Playwright's snapshots (roles, names, key properties, and refs for the
 * controls), and takes actions on the controls.
 *
 * This function MUST be self-contained. On Desktop it's serialized with
 * `Function.prototype.toString` and run in the app's frame, so it can't use
 * imports, module-level values or other functions from this file. It must also
 * use the app window's own constructors (`win.MutationObserver`), because in
 * web builds it runs in Positron's page but acts on the app's same-origin
 * frame, where `instanceof` checks against Positron's classes fail.
 */
export function createViewerBridge(win: Window & typeof globalThis): IViewerBridge {
	const doc = win.document;
	const ELEMENT_NODE = 1;
	const TEXT_NODE = 3;
	const SHOW_TEXT = 4;
	const MAX_ROWS_PER_TABLE = 50;
	const MAX_OPTIONS = 20;
	const DEFAULT_MAX_CHARS = 50_000;
	// The longest an action waits, well within the service's timeout for a call.
	const MAX_WAIT_MS = 15_000;
	const SLIDER_TIME_MS = 8_000;
	const COMBOBOX_LIST_MS = 1_500;

	const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK']);
	// 'listbox' is deliberately absent: its options are the things to act on
	// (Dash's radio items, checklists and dropdown popups are listboxes of
	// options). A native <select> is still one control.
	const INTERACTIVE = new Set(['link', 'button', 'textbox', 'searchbox', 'spinbutton', 'checkbox', 'radio',
		'switch', 'slider', 'combobox', 'option', 'tab', 'menuitem']);
	const INTERACTIVE_SELECTOR = 'a[href],button,input:not([type="hidden"]),select,textarea,' +
		[...INTERACTIVE].map(role => `[role="${role}"]`).join(',');
	// Roles whose content is summarized by their name. Other roles are containers.
	const LEAF_ROLES = new Set([...INTERACTIVE, 'heading', 'img', 'progressbar', 'meter']);
	const TABLE_ROLES = new Set(['table', 'grid', 'treegrid']);
	const IGNORED_ROLES = new Set(['presentation', 'none', 'generic']);
	const HAS_STRUCTURE = 'a[href],button,input,select,textarea,img,svg,canvas,iframe,h1,h2,h3,h4,h5,h6,table,[role]';

	interface WalkState {
		readonly lines: string[];
		readonly interactiveOnly: boolean;
		readonly maxChars: number;
		/** Shadow hosts and their ancestors, whose content `querySelector` can't see. */
		readonly shadowHosts: Set<Element>;
		chars: number;
		truncated: boolean;
	}

	// A control keeps its ref for as long as it's on the page, so refs from any
	// snapshot stay good until the app re-renders the control.
	const refElements = new Map<string, WeakRef<Element>>();
	const elementRefs = new WeakMap<Element, string>();
	let nextRef = 1;

	// The widgets' own objects, which frameworks keep on the element or behind jQuery.
	interface IonRangeSliderData {
		result?: { from?: number; min?: number; max?: number };
		update?(options: { from: number }): void;
	}
	// bootstrap-datepicker's instance. Its dates are UTC midnights.
	interface DatepickerData {
		o: { startDate: unknown; endDate: unknown };
		dateWithinRange(date: Date): boolean;
		dateIsDisabled(date: Date): boolean;
	}
	interface JQueryLike {
		data(key: 'ionRangeSlider'): IonRangeSliderData | undefined;
		data(key: 'datepicker'): DatepickerData | undefined;
		trigger?(event: string): void;
		// Shiny's bootstrap-datepicker, renamed so it doesn't clash with others.
		bsDatepicker?(method: 'setUTCDate' | 'getUTCDate', date?: Date): unknown;
	}
	interface SelectizeLike {
		options: Record<string, Record<string, unknown>>;
		settings: { valueField: string; labelField?: string; maxItems?: number | null };
		getValue(): string | string[];
		setValue(value: string | string[]): void;
	}
	interface PlotlyTraceLike { type?: string; name?: string }
	interface PlotlyPointLike { p?: unknown; s?: unknown; x?: unknown; y?: unknown; trace?: PlotlyTraceLike }
	interface PlotlyGraphLike {
		data: PlotlyTraceLike[];
		calcdata?: (PlotlyPointLike[] | undefined)[];
		// The traces with their data decoded (Plotly 6 sends arrays base64-encoded).
		_fullData?: ({ x?: ArrayLike<unknown>; y?: ArrayLike<unknown> } | undefined)[];
		layout?: { title?: string | { text?: string } };
	}

	const clean = (s: string | null | undefined, max = 100): string => {
		const text = (s || '').replace(/\s+/g, ' ').trim();
		return text.length > max ? text.slice(0, max - 3) + '...' : text;
	};
	// SVG elements have no innerText; join their text nodes with spaces so axis labels don't run together.
	const textNodesOf = (el: Element): string => {
		const walker = el.ownerDocument.createTreeWalker(el, SHOW_TEXT);
		const parts: string[] = [];
		while (walker.nextNode()) {
			parts.push(walker.currentNode.textContent || '');
		}
		return parts.join(' ');
	};
	// Canvas fallback content isn't rendered, so its innerText is empty; read textContent there.
	const textOf = (el: Element, max?: number, fallback = false): string => {
		if (fallback) {
			return clean(textNodesOf(el), max);
		}
		const inner = (el as HTMLElement).innerText;
		return clean(typeof inner === 'string' ? inner : textNodesOf(el), max);
	};
	// The text of an element as it reads, without the parts hidden from
	// assistive technology (icons, KaTeX's visual copy), which innerText keeps.
	// Inline elements run on; other elements are words of their own.
	const readableTextOf = (el: Element, fallback: boolean, own = true): string => {
		let text = '';
		for (const node of el.childNodes) {
			if (node.nodeType === TEXT_NODE) {
				text += own ? node.textContent : '';
			} else if (node.nodeType === ELEMENT_NODE) {
				const child = node as Element;
				const state = renderStateOf(child, fallback);
				if (state !== 'hidden') {
					// A visibility:hidden element's own text doesn't show, but its descendants' can.
					const inner = readableTextOf(child, fallback, state === 'shown');
					text += viewOf(child).getComputedStyle(child).display.startsWith('inline') ? inner : ` ${inner} `;
				}
			}
		}
		return text;
	};
	const directTextOf = (el: Element): string => clean([...el.childNodes]
		.filter(n => n.nodeType === TEXT_NODE)
		.map(n => n.textContent)
		.join(' '), 300);
	const viewOf = (el: Element): Window & typeof globalThis => (el.ownerDocument.defaultView || win) as Window & typeof globalThis;
	const rootOf = (el: Element): Document | ShadowRoot => el.getRootNode() as Document | ShadowRoot;
	// A <label> tied to a control names it, so its text is already in the
	// control's line. Dash's html.Label is often tied to nothing, and then its
	// text is all that says what the control below it is.
	const namesControl = (label: Element): boolean => {
		const root = rootOf(label);
		const target = label.getAttribute('for');
		return !!label.querySelector(INTERACTIVE_SELECTOR) ||
			!!(target && root.getElementById(target)) ||
			!!(label.id && root.querySelector(`[aria-labelledby~="${win.CSS.escape(label.id)}"]`));
	};
	const labelForId = (el: Element, id: string | null | undefined): Element | null =>
		id ? rootOf(el).querySelector(`label[for="${win.CSS.escape(id)}"]`) : null;

	// Framework widgets whose real <input>/<select> is hidden behind custom chrome.
	const isShinySlider = (el: Element): boolean => el.tagName === 'INPUT' && el.classList.contains('js-range-slider');
	const selectizeOf = (el: Element): SelectizeLike | undefined =>
		el.tagName === 'SELECT' ? (el as unknown as { selectize?: SelectizeLike }).selectize : undefined;
	const isShinyDateInput = (el: Element): boolean => el.tagName === 'INPUT' && !!el.closest('.shiny-date-input, .shiny-date-range-input');
	// Streamlit's multiselect shows its picks as tags, hidden from assistive
	// technology, beside its combobox.
	const tagValue = (tag: Element) => tag.getAttribute('aria-label') ?? textOf(tag);
	const multiSelectTags = (el: Element): string[] | undefined => {
		const box = el.tagName === 'INPUT' && el.getAttribute('role') === 'combobox' ? el.closest('[data-testid="stMultiSelect"]') : null;
		return box ? [...box.querySelectorAll('[data-tag]')].map(tagValue) : undefined;
	};
	// Shiny covers the page with this overlay when the app's server has gone.
	const shinyDisconnected = (): boolean => !!doc.getElementById('shiny-disconnected-overlay');
	const isWidgetChrome = (el: Element): boolean => el.classList.contains('irs') ||
		el.classList.contains('selectize-control') ||
		// Streamlit's Deploy / main-menu toolbar, and the hover toolbars on charts and dataframes.
		['stHeader', 'stElementToolbar'].includes((el as HTMLElement).dataset?.testid ?? '');
	const plotlyOf = (el: Element): PlotlyGraphLike | undefined => {
		const graph = el as unknown as PlotlyGraphLike;
		return el.classList.contains('js-plotly-plot') && Array.isArray(graph.data) ? graph : undefined;
	};
	// A button that opens a listbox popup behaves like a select (Dash 4's
	// dcc.Dropdown). Not the "Open" toggle beside an editable combobox
	// (Streamlit's selectbox); that input is the control.
	const isPopupSelect = (el: Element): boolean => {
		if (el.tagName !== 'BUTTON' || el.getAttribute('aria-haspopup') !== 'listbox') {
			return false;
		}
		for (let a = el.parentElement, depth = 0; a && depth < 3; a = a.parentElement, depth++) {
			if (a.querySelector('input[role="combobox"]')) {
				return false;
			}
		}
		return true;
	};

	/**
	 * Whether an element shows on the page: `hidden` (nothing in it renders),
	 * `invisible` (visibility: hidden, so the element's own content doesn't
	 * show but a descendant can make itself visible again), or `shown`.
	 */
	function renderStateOf(el: Element, fallback: boolean): 'hidden' | 'invisible' | 'shown' {
		if ((el as HTMLElement).hidden || el.getAttribute('aria-hidden') === 'true') {
			return 'hidden';
		}
		const style = viewOf(el).getComputedStyle(el);
		if (style.display === 'none') {
			return 'hidden';
		}
		// Canvas fallback content is never rendered, so it has no layout to check.
		if (!fallback && el.getClientRects().length === 0 && style.display !== 'contents') {
			return 'hidden';
		}
		return style.visibility === 'hidden' || style.visibility === 'collapse' ? 'invisible' : 'shown';
	}

	// Marks the elements under `root` (and `root`) that have an open shadow
	// root, and their ancestors across shadow boundaries, since `querySelector`
	// can't see into shadow roots.
	function addShadowHosts(marked: Set<Element>, root: Element): void {
		const mark = (host: Element) => {
			for (let a: Element | null = host; a && !marked.has(a); a = a.parentElement ?? (a.getRootNode() as ShadowRoot).host ?? null) {
				marked.add(a);
			}
		};
		const visit = (scope: Element | ShadowRoot) => {
			for (const el of scope.querySelectorAll('*')) {
				if (el.shadowRoot) {
					mark(el);
					visit(el.shadowRoot);
				}
			}
		};
		if (root.shadowRoot) {
			mark(root);
			visit(root.shadowRoot);
		}
		visit(root);
	}

	// The elements that render in place of `el`'s children: an open shadow
	// root's children, or the elements assigned to a slot.
	function childrenOf(el: Element): Element[] {
		if (el.shadowRoot) {
			return [...el.shadowRoot.children];
		}
		if (el.tagName === 'SLOT') {
			const assigned = (el as HTMLSlotElement).assignedElements({ flatten: true });
			return assigned.length ? assigned : [...el.children];
		}
		return [...el.children];
	}

	function roleOf(el: Element): string | null {
		const explicit = el.getAttribute('role');
		if (explicit) {
			return explicit.split(/\s+/)[0];
		}
		if (isPopupSelect(el)) {
			return 'combobox';
		}
		switch (el.tagName) {
			case 'A': return el.hasAttribute('href') ? 'link' : null;
			case 'BUTTON': return 'button';
			case 'SELECT': {
				const select = el as HTMLSelectElement;
				return select.multiple || select.size > 1 ? 'listbox' : 'combobox';
			}
			case 'TEXTAREA': return 'textbox';
			case 'IMG': return 'img';
			case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': return 'heading';
			case 'TABLE': return 'table';
			case 'NAV': return 'navigation';
			case 'MAIN': return 'main';
			case 'CANVAS': return 'canvas';
			case 'IFRAME': return 'iframe';
			case 'INPUT': {
				const type = (el.getAttribute('type') || 'text').toLowerCase();
				if (type === 'hidden') {
					return null;
				}
				// A file input is a button that opens a file chooser, as Chromium reads it.
				if (['button', 'submit', 'reset', 'image', 'file'].includes(type)) {
					return 'button';
				}
				if (type === 'checkbox') {
					return 'checkbox';
				}
				if (type === 'radio') {
					return 'radio';
				}
				if (type === 'range') {
					return 'slider';
				}
				if (type === 'number') {
					return 'spinbutton';
				}
				if (type === 'search') {
					return 'searchbox';
				}
				return 'textbox';
			}
		}
		return null;
	}

	function labelFor(el: Element, fallback: boolean): string {
		const root = rootOf(el);
		const labelledBy = el.getAttribute('aria-labelledby');
		if (labelledBy) {
			// Per the accessible-name rules, a self-reference contributes the element's own aria-label.
			const label = clean(labelledBy.split(/\s+/).map(id => {
				const ref = root.getElementById(id);
				if (!ref) {
					return '';
				}
				return ref === el ? el.getAttribute('aria-label') || '' : textOf(ref, 200, fallback);
			}).join(' '));
			if (label) {
				return label;
			}
		}
		const aria = el.getAttribute('aria-label');
		if (aria) {
			return clean(aria);
		}
		if (el.id) {
			const label = labelForId(el, el.id) || root.getElementById(`${el.id}-label`); // Shiny's convention
			if (label) {
				return textOf(label, undefined, fallback);
			}
		}
		// A label names the controls it wraps, not an icon beside its text.
		const wrapping = el.matches(INTERACTIVE_SELECTOR) ? el.closest('label') : null;
		if (wrapping) {
			return textOf(wrapping, undefined, fallback);
		}
		// Dash puts the component id (and so the <label for>) on a wrapper, not the focusable element.
		for (let a = el.parentElement, depth = 0; a && depth < 4; a = a.parentElement, depth++) {
			const label = labelForId(el, a.id);
			if (label) {
				return textOf(label, undefined, fallback);
			}
		}
		return '';
	}

	function nameOf(el: Element, role: string, fallback: boolean): string {
		// A popup select's accessible name is often its current value; the <label for> says what it is.
		const popupLabel = isPopupSelect(el) && labelForId(el, el.id);
		if (popupLabel) {
			return textOf(popupLabel, undefined, fallback);
		}
		const label = labelFor(el, fallback);
		if (label) {
			return label;
		}
		if (role === 'img') {
			return clean(el.getAttribute('alt') || el.getAttribute('title'));
		}
		if (TABLE_ROLES.has(role) && el.tagName === 'TABLE') {
			const caption = (el as HTMLTableElement).caption;
			if (caption) {
				return textOf(caption, undefined, fallback);
			}
		}
		if (['button', 'link', 'heading', 'tab', 'menuitem', 'option', 'checkbox', 'radio'].includes(role)) {
			if (el.tagName === 'INPUT') {
				return clean((el as HTMLInputElement).value || el.getAttribute('title'));
			}
			return textOf(el, undefined, fallback) ||
				clean(el.querySelector('img')?.getAttribute('alt') || el.getAttribute('title'));
		}
		return clean(el.getAttribute('placeholder') || el.getAttribute('title'));
	}

	function propsOf(el: Element, role: string, fallback: boolean): string {
		const p: string[] = [];
		const input = el as HTMLInputElement;
		const isInput = el.tagName === 'INPUT';
		if (role === 'heading') {
			p.push(`[level=${el.getAttribute('aria-level') || (/^H[1-6]$/.test(el.tagName) ? el.tagName[1] : '?')}]`);
		}
		if (['textbox', 'searchbox', 'spinbutton'].includes(role) && (isInput || el.tagName === 'TEXTAREA')) {
			p.push(`value=${JSON.stringify(clean(input.value, 80))}`);
		}
		if (role === 'slider') {
			p.push(isInput
				? `value=${input.value} min=${input.min} max=${input.max}`
				: `value=${el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow')} min=${el.getAttribute('aria-valuemin')} max=${el.getAttribute('aria-valuemax')}`);
		}
		if (role === 'combobox' && isInput) {
			p.push(`value=${JSON.stringify(clean(input.value, 80))}`);
			const tags = multiSelectTags(el);
			if (tags) {
				p.push(`selected=${JSON.stringify(tags)}`);
			}
		}
		if (isPopupSelect(el)) {
			p.push(`value=${JSON.stringify(textOf(el, 80, fallback))}`);
		}
		if (el.getAttribute('aria-selected') === 'true') {
			p.push('selected');
		}
		const ariaChecked = el.getAttribute('aria-checked');
		if (ariaChecked && !isInput) {
			p.push(ariaChecked === 'true' ? 'checked' : ariaChecked === 'mixed' ? 'mixed' : 'unchecked');
		}
		if (el.getAttribute('aria-pressed') === 'true') {
			p.push('pressed');
		}
		const expanded = el.getAttribute('aria-expanded');
		if (expanded && role !== 'combobox' && !isInput) {
			p.push(expanded === 'true' ? 'expanded' : 'collapsed');
		}
		if (['checkbox', 'radio', 'switch'].includes(role) && isInput) {
			p.push(input.checked ? 'checked' : 'unchecked');
		}
		if ((role === 'combobox' || role === 'listbox') && el.tagName === 'SELECT') {
			const select = el as HTMLSelectElement;
			p.push(`value=${JSON.stringify([...select.selectedOptions].map(o => o.text.trim()).join(', '))}`);
			p.push(`options=${JSON.stringify([...select.options].slice(0, MAX_OPTIONS).map(o => o.text.trim()))}`);
		}
		// :disabled also covers controls in a disabled <fieldset>.
		if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') {
			p.push('disabled');
		}
		return p.join(' ');
	}

	/** Adds a line unless it would go over the budget. */
	function push(state: WalkState, line: string): boolean {
		if (state.truncated) {
			return false;
		}
		if (state.chars + line.length + 1 > state.maxChars) {
			state.truncated = true;
			return false;
		}
		state.lines.push(line);
		state.chars += line.length + 1;
		return true;
	}

	function pop(state: WalkState): void {
		const line = state.lines.pop();
		if (line !== undefined) {
			state.chars -= line.length + 1;
		}
	}

	/** Adds an element's line, with a ref if it's a control. Returns whether a line was added. */
	function emit(state: WalkState, indent: number, role: string, name: string, el: Element, props: string): boolean {
		const interactive = INTERACTIVE.has(role) || el.tagName === 'SELECT';
		if (state.interactiveOnly && !interactive) {
			return false;
		}
		let line = `${'  '.repeat(indent)}- ${role}`;
		if (name) {
			line += ` ${JSON.stringify(name)}`;
		}
		const ref = interactive ? elementRefs.get(el) ?? `e${nextRef}` : undefined;
		if (ref) {
			line += ` [ref=${ref}]`;
		}
		if (props) {
			line += ` ${props}`;
		}
		if (!push(state, line)) {
			return false;
		}
		// Only controls that made it into a snapshot get a ref.
		if (ref && !elementRefs.has(el)) {
			elementRefs.set(el, ref);
			refElements.set(ref, new WeakRef(el));
			nextRef++;
		}
		return true;
	}

	function pushText(state: WalkState, indent: number, text: string): void {
		if (text && !state.interactiveOnly) {
			push(state, `${'  '.repeat(indent)}- text ${JSON.stringify(text)}`);
		}
	}

	// Plotly draws unlabeled SVG paths but keeps the plotted numbers on the
	// graph div. One line per trace: bar and histogram bins as position:size,
	// other points as x:y (the first 30).
	function emitPlotly(state: WalkState, indent: number, graph: PlotlyGraphLike): void {
		if (state.interactiveOnly) {
			return;
		}
		const num = (v: unknown) => typeof v === 'number' ? +v.toPrecision(4) : v;
		const pad = '  '.repeat(indent);
		const title = graph.layout?.title;
		if (!push(state, `${pad}- chart ${JSON.stringify(typeof title === 'string' ? title : title?.text || '')} (plotly)`)) {
			return;
		}
		(graph.calcdata || []).forEach((cd, i) => {
			const trace = cd?.[0]?.trace || graph.data[i] || {};
			// WebGL traces (scattergl) keep one placeholder point with x: false in
			// calcdata; their values are only in the trace's full data.
			const points = (cd || []).filter(d => d && (d.p !== undefined || (d.x !== undefined && d.x !== false)));
			let pairs = points.slice(0, 30).map(d => d.p !== undefined ? `${num(d.p)}:${num(d.s)}` : `${num(d.x)}:${num(d.y)}`);
			let count = points.length;
			const full = graph._fullData?.[i];
			if (!count && full?.x && typeof full.x.length === 'number') {
				const xs = full.x;
				const ys = full.y;
				count = xs.length;
				pairs = Array.from({ length: Math.min(30, count) }, (_, k) => `${num(xs[k])}:${num(ys?.[k])}`);
			}
			const list = pairs.length ? ` [${pairs.join(' ')}${count > 30 ? ' ...' : ''}]` : '';
			push(state, `${pad}  - ${trace.type || 'trace'}${trace.name ? ` ${JSON.stringify(trace.name)}` : ''} n=${count}${list}`);
		});
	}

	// The rows of a table, not counting the rows of tables nested in it.
	function rowsOf(table: Element): Element[] {
		if (table.tagName === 'TABLE') {
			return [...(table as HTMLTableElement).rows];
		}
		return [...table.querySelectorAll('[role="row"]')]
			.filter(row => row.parentElement?.closest('table,[role="table"],[role="grid"],[role="treegrid"]') === table);
	}

	function cellsOf(row: Element): Element[] {
		if (row.tagName === 'TR') {
			return [...(row as HTMLTableRowElement).cells];
		}
		return [...row.querySelectorAll('[role="cell"],[role="gridcell"],[role="columnheader"],[role="rowheader"]')]
			.filter(cell => cell.parentElement?.closest('tr,[role="row"]') === row);
	}

	// Tables are summarized one line per row, with the cells' text joined by
	// " | ". A row with controls in it is walked instead, so the controls get refs.
	function emitTable(state: WalkState, indent: number, role: string, el: Element, fallback: boolean): void {
		if (state.interactiveOnly) {
			walkChildren(state, el, indent, fallback);
			return;
		}
		if (!emit(state, indent, role, nameOf(el, role, fallback), el, '')) {
			return;
		}
		const pad = '  '.repeat(indent + 1);
		const rows = rowsOf(el);
		let listed = 0;
		for (let i = 0; i < rows.length && !state.truncated; i++) {
			const row = rows[i];
			// Checked one row at a time, so a long table costs only the rows it lists.
			if (renderStateOf(row, fallback) !== 'shown') {
				continue;
			}
			if (listed === MAX_ROWS_PER_TABLE) {
				// The rest weren't checked, and some may be hidden or empty.
				push(state, `${pad}- text "(up to ${rows.length - i} more rows)"`);
				return;
			}
			if (row.querySelector(INTERACTIVE_SELECTOR)) {
				listed++;
				walkChildren(state, row, indent + 1, fallback);
				continue;
			}
			const cells = cellsOf(row).map(cell => textOf(cell, 100, fallback));
			// Empty rows (spacers) don't count toward the cap.
			if (cells.some(text => text)) {
				listed++;
				push(state, `${pad}- row ${JSON.stringify(cells.join(' | '))}`);
			}
		}
	}

	function walkChildren(state: WalkState, el: Element, indent: number, fallback: boolean): void {
		for (const child of childrenOf(el)) {
			if (state.truncated) {
				return;
			}
			walk(state, child, indent, fallback);
		}
	}

	/**
	 * Adds the outline of an element and its content.
	 *
	 * @param fallback Whether the element is canvas fallback content, which is
	 *   in the DOM for assistive technology but never rendered.
	 */
	function walk(state: WalkState, el: Element, indent: number, fallback: boolean): void {
		if (state.truncated || SKIP_TAGS.has(el.tagName) || isWidgetChrome(el)) {
			return;
		}

		// Framework adapters run before the hidden check: their real inputs are hidden.
		if (isShinySlider(el)) {
			const r = (viewOf(el) as unknown as { jQuery?: (el: Element) => JQueryLike }).jQuery?.(el).data('ionRangeSlider')?.result;
			const input = el as HTMLInputElement;
			emit(state, indent, 'slider', labelFor(el, fallback), el,
				`value=${r?.from ?? input.value} min=${r?.min ?? input.dataset.min} max=${r?.max ?? input.dataset.max}`);
			return;
		}
		const selectize = selectizeOf(el);
		if (selectize) {
			const options = Object.values(selectize.options).map(o => o[selectize.settings.valueField]);
			emit(state, indent, 'combobox', labelFor(el, fallback), el,
				`value=${JSON.stringify(selectize.getValue())} options=${JSON.stringify(options.slice(0, MAX_OPTIONS))}`);
			return;
		}

		const renderState = renderStateOf(el, fallback);
		if (renderState === 'hidden') {
			return;
		}
		if (renderState === 'invisible') {
			walkChildren(state, el, indent, fallback);
			return;
		}

		const plotly = plotlyOf(el);
		if (plotly) {
			emitPlotly(state, indent, plotly);
			return;
		}

		const role = roleOf(el);
		if (role && !IGNORED_ROLES.has(role)) {
			const childIndent = state.interactiveOnly ? indent : indent + 1;
			if (TABLE_ROLES.has(role)) {
				emitTable(state, indent, role, el, fallback);
				return;
			}
			const name = nameOf(el, role, fallback);
			const props = propsOf(el, role, fallback);
			const emitted = emit(state, indent, role, name, el, props);
			const linesBefore = state.lines.length;
			if (role === 'iframe') {
				let inner: HTMLElement | null | undefined;
				try {
					inner = (el as HTMLIFrameElement).contentDocument?.body;
				} catch {
					// cross-origin
				}
				if (inner) {
					// A same-origin frame is its own document, so scan it for shadow hosts too.
					addShadowHosts(state.shadowHosts, inner);
					walk(state, inner, childIndent, false);
				} else if (emitted) {
					push(state, `${'  '.repeat(childIndent)}- text "(cross-origin frame, not readable)"`);
				}
				return;
			}
			if (role === 'canvas') {
				// Canvas grids (Streamlit's st.dataframe) keep an accessible
				// copy of their content inside the <canvas>.
				walkChildren(state, el, childIndent, true);
				return;
			}
			if (LEAF_ROLES.has(role) || el.tagName === 'SELECT') {
				return;
			}
			pushText(state, childIndent, directTextOf(el));
			walkChildren(state, el, childIndent, fallback);
			// Leave out containers with nothing in them.
			if (emitted && !name && !props && state.lines.length === linesBefore && !state.truncated) {
				pop(state);
			}
			return;
		}

		// No role: plain text if nothing structural is inside, otherwise descend.
		const label = el.closest('label');
		const isLabelText = !!label && namesControl(label);
		if (!state.shadowHosts.has(el) && !el.querySelector(HAS_STRUCTURE)) {
			if (!isLabelText) {
				const hasHiddenParts = !!el.querySelector('[aria-hidden="true"]');
				pushText(state, indent, hasHiddenParts ? clean(readableTextOf(el, fallback), 300) : textOf(el, 300, fallback));
			}
			return;
		}
		if (!isLabelText) {
			pushText(state, indent, directTextOf(el));
		}
		walkChildren(state, el, indent, fallback);
	}

	// Options can arrive as null: on Desktop the arguments cross into the app's
	// frame as JSON, where a missing argument becomes null.
	function snapshot(options?: IViewerSnapshotOptions | null): ViewerBridgeSnapshot {
		options ??= {};
		const root = options.selector ? doc.querySelector(options.selector) : doc.body || doc.documentElement;
		if (!root) {
			throw new Error(`Nothing in the Viewer matches the selector ${JSON.stringify(options.selector)}.`);
		}
		const state: WalkState = {
			lines: [],
			interactiveOnly: !!options.interactiveOnly,
			maxChars: options.maxChars && options.maxChars > 0 ? options.maxChars : DEFAULT_MAX_CHARS,
			shadowHosts: new Set(),
			chars: 0,
			truncated: false,
		};
		// Forget the refs of controls that are gone for good.
		for (const [ref, element] of refElements) {
			if (!element.deref()) {
				refElements.delete(ref);
			}
		}
		addShadowHosts(state.shadowHosts, root);
		walk(state, root, 0, false);
		let text = state.lines.join('\n');
		if (!text) {
			// Say why there's nothing: an empty page, or a first line too long for maxChars.
			text = state.truncated
				? `(nothing fits in maxChars=${state.maxChars}; ask for more)`
				: state.interactiveOnly ? '(no controls)' : '(no content)';
		}
		if (shinyDisconnected()) {
			text = `(The Shiny app has disconnected from its server, so its controls do nothing. Run the app again.)\n${text}`;
		}
		return {
			text,
			title: doc.title,
			truncated: state.truncated,
		};
	}

	// Framework "still computing" signals: the page still loading, Shiny's busy
	// class, Streamlit's Running... status widget, and Dash's default update title.
	const isBusy = (): boolean => doc.readyState === 'loading' ||
		doc.documentElement.classList.contains('shiny-busy') ||
		/Running/i.test(doc.querySelector('[data-testid="stStatusWidget"]')?.textContent || '') ||
		doc.title === 'Updating...';

	// Settled = the framework isn't busy and the DOM hasn't changed for quietMs (or timeoutMs has passed).
	function waitForIdle(options?: IViewerIdleOptions | null): Promise<IViewerIdleResult> {
		const quietMs = options?.quietMs ?? 500;
		const timeoutMs = options?.timeoutMs ?? 5000;
		return new Promise(resolve => {
			const start = Date.now();
			let lastMutation = start;
			const observer = new win.MutationObserver(() => {
				lastMutation = Date.now();
			});
			observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
			const tick = () => {
				const now = Date.now();
				const timedOut = now - start >= timeoutMs;
				if ((!isBusy() && now - lastMutation >= quietMs) || timedOut) {
					observer.disconnect();
					resolve({ waitedMs: now - start, timedOut });
				} else {
					win.setTimeout(tick, 50);
				}
			};
			win.setTimeout(tick, Math.min(100, quietMs));
		});
	}

	function viewport(): IViewerViewport {
		return { width: win.innerWidth, height: win.innerHeight };
	}

	// --- Actions -------------------------------------------------------------

	/** What an action did, before the app has settled. */
	interface ActStep {
		/** What was done, for when the result can't be checked (the page went away). */
		readonly done: string;
		/** Checks the action took, once the app has settled, and says what happened. Throws if it didn't take. */
		readonly check?: () => string;
		/** Set when the action was itself a wait, so there's no need to wait again. */
		readonly waited?: IViewerIdleResult;
	}

	const sleep = (ms: number) => new Promise<void>(resolve => win.setTimeout(resolve, ms));
	const quote = (s: string) => JSON.stringify(s);
	// When the window isn't focused (common while an agent works), the browser
	// moves focus without sending focus or blur events, so send them: frameworks
	// that track focus (Streamlit's react-aria) must agree with the page.
	const hasFocus = (el: Element) => (el.getRootNode() as Document | ShadowRoot).activeElement === el;
	function focus(el: Element): void {
		// A control stays the page's active element when Positron takes focus
		// back after an action, but it has been blurred, so focus it again.
		if (hasFocus(el) && el.ownerDocument.hasFocus()) {
			return;
		}
		(el as HTMLElement).focus?.({ preventScroll: true });
		if (!el.ownerDocument.hasFocus()) {
			const view = viewOf(el);
			el.dispatchEvent(new view.FocusEvent('focus'));
			el.dispatchEvent(new view.FocusEvent('focusin', { bubbles: true }));
		}
	}
	const scrollToCenter = (el: Element) => el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
	const waitTimeout = (ms: unknown, fallback: number) => typeof ms === 'number' && ms >= 0 ? Math.min(ms, MAX_WAIT_MS) : fallback;
	// Values match as text, or as numbers when both are numbers ("10" and "10.0").
	const sameValue = (a: string, b: string) => a === b || (a.trim() !== '' && b.trim() !== '' && Number(a) === Number(b));
	const sameValues = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
	const isComboboxInput = (el: Element) => el.tagName === 'INPUT' && el.getAttribute('role') === 'combobox';

	/** How to refer to a control in messages: its role and name, as in a snapshot. */
	function describe(el: Element): string {
		const widget = isShinySlider(el) ? 'slider' : selectizeOf(el) ? 'combobox' : undefined;
		const role = widget ?? roleOf(el) ?? el.tagName.toLowerCase();
		const name = widget ? labelFor(el, false) : nameOf(el, role, false);
		return name ? `${role} ${quote(name)}` : role;
	}

	/** Whether an action names an element, by ref or selector. */
	const hasTarget = (target: IViewerTarget | null | undefined): target is IViewerTarget =>
		!!target && ((target.ref !== undefined && target.ref !== null) || (target.selector !== undefined && target.selector !== null));

	/** Finds the element for a ref from a snapshot, or a CSS selector that matches one element. */
	function resolve(target: IViewerTarget | null | undefined): Element {
		const selector = target?.selector;
		if (typeof selector === 'string' && selector) {
			let matches: Element[];
			try {
				matches = Array.from(doc.querySelectorAll(selector));
			} catch {
				throw new Error(`${quote(selector)} isn't a valid CSS selector.`);
			}
			if (matches.length !== 1) {
				throw new Error(matches.length ?
					`The selector ${quote(selector)} matches ${matches.length} elements. Use one that matches only one, or a ref.` :
					`Nothing on the page matches the selector ${quote(selector)}.`);
			}
			return matches[0];
		}
		const ref = target?.ref;
		if (typeof ref !== 'string' || !ref) {
			throw new Error('This action needs the ref of a control from an outline of the page, such as "e3", or a CSS selector.');
		}
		const el = refElements.get(ref)?.deref();
		if (!el) {
			throw new Error(`There's no control ${ref} on this page. Read the page again and use a ref from it.`);
		}
		if (!el.isConnected) {
			throw new Error(`The control ${ref} is gone from the page, probably because the app redrew it. Read the page again and use a ref from it.`);
		}
		return el;
	}

	/** Throws if a control can't be used right now. Framework widgets hide their real inputs, so skip those. */
	function checkUsable(el: Element, what: string): void {
		if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') {
			throw new Error(`The ${what} is disabled.`);
		}
		if (!isShinySlider(el) && !selectizeOf(el) && typeof el.checkVisibility === 'function' && !el.checkVisibility({ visibilityProperty: true })) {
			throw new Error(`The ${what} is hidden right now. Read the page again to see what's showing.`);
		}
	}

	// Pointer and mouse events in the order a real pointer sends them.
	const HOVER_EVENTS = ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'];
	// Returns whether the page let the last event's default action happen.
	function sendPointer(el: Element, types: readonly string[], extra: MouseEventInit = {}): boolean {
		const view = viewOf(el);
		const rect = el.getBoundingClientRect();
		const init: MouseEventInit = {
			bubbles: true, cancelable: true, composed: true, view,
			clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
			...extra,
		};
		let allowed = true;
		for (const type of types) {
			const Ctor = type.startsWith('pointer') ? view.PointerEvent : view.MouseEvent;
			allowed = el.dispatchEvent(new Ctor(type, type.endsWith('enter') ? { ...init, bubbles: false } : init));
		}
		return allowed;
	}

	// Legacy keyCode values, which older page code still reads (jQuery's `which`).
	const KEY_CODES: Record<string, number> = {
		Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34,
		End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
	};

	// Returns whether the page let the key's default action happen, which the
	// browser never runs for a script's events (press() does it). `asBrowser`
	// adds keypress, on which Chromium runs Enter's default, and legacy key
	// codes. The slider and select code leaves it off, so its widgets get the
	// plain keydown and keyup they were built against.
	function pressKey(el: Element, key: string, asBrowser = false, modifiers: KeyModifiers = {}, onPress?: () => void): boolean {
		const view = viewOf(el);
		const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : key === ' ' ? 'Space' : key;
		const send = (type: string, legacyCode: number, charCode = 0) => {
			const event = new view.KeyboardEvent(type, { key, code, bubbles: true, cancelable: true, composed: true, ...modifiers });
			if (asBrowser) {
				// KeyboardEventInit has no reliable way to set these.
				Object.defineProperties(event, { keyCode: { value: legacyCode }, which: { value: legacyCode }, charCode: { value: charCode } });
			}
			return el.dispatchEvent(event);
		};
		// Only letters and digits have codes that don't depend on the keyboard layout.
		const keyCode = KEY_CODES[key] ?? (/^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
		let allowed = send('keydown', keyCode);
		// No keypress for a shortcut, as browsers send none with Control or Meta.
		if (asBrowser && allowed && (key === 'Enter' || key.length === 1) && !modifiers.ctrlKey && !modifiers.metaKey) {
			const charCode = key === 'Enter' ? 13 : key.charCodeAt(0);
			allowed = send('keypress', charCode, charCode);
		}
		if (allowed) {
			onPress?.();
		}
		send('keyup', keyCode);
		return allowed;
	}

	interface KeyModifiers {
		readonly ctrlKey?: boolean;
		readonly shiftKey?: boolean;
		readonly altKey?: boolean;
		readonly metaKey?: boolean;
	}

	// The names a key combination can use for its modifiers, as Playwright's.
	const MODIFIERS: Record<string, { readonly key: string; readonly flag: keyof KeyModifiers }> = {
		control: { key: 'Control', flag: 'ctrlKey' }, ctrl: { key: 'Control', flag: 'ctrlKey' },
		shift: { key: 'Shift', flag: 'shiftKey' },
		alt: { key: 'Alt', flag: 'altKey' }, option: { key: 'Alt', flag: 'altKey' },
		meta: { key: 'Meta', flag: 'metaKey' }, cmd: { key: 'Meta', flag: 'metaKey' }, command: { key: 'Meta', flag: 'metaKey' },
		controlormeta: { key: /Mac/.test(win.navigator.platform) ? 'Meta' : 'Control', flag: /Mac/.test(win.navigator.platform) ? 'metaKey' : 'ctrlKey' },
	};

	/** Splits a key combination such as "Control+Shift+a" into its modifiers and key. */
	function parseKey(combo: string): { readonly key: string; readonly modifiers: KeyModifiers; readonly modifierKeys: string[] } {
		// "+" alone, or at the end ("Control++"), is the plus key.
		const parts = combo.length > 1 ? combo.split(/\+(?=.)/) : [combo];
		const key = parts.pop()!;
		const modifiers: Record<string, boolean> = {};
		const modifierKeys: string[] = [];
		for (const part of parts) {
			const modifier = MODIFIERS[part.toLowerCase()];
			if (!modifier) {
				throw new Error(`${quote(part)} isn't a modifier key. Use Control, Shift, Alt, Meta or ControlOrMeta, as in "Control+a".`);
			}
			modifiers[modifier.flag] = true;
			modifierKeys.push(modifier.key);
		}
		return { key: key === 'Space' || key === 'Spacebar' ? ' ' : key, modifiers, modifierKeys };
	}

	// Sets a value with the native setter from the element's own prototype, so
	// React's value tracking sees the change (Streamlit, Dash).
	function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
		const view = viewOf(el);
		const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
		el.dispatchEvent(new view.Event('input', { bubbles: true }));
	}

	function leave(el: Element): void {
		if (!el.ownerDocument.hasFocus() || !hasFocus(el)) {
			const view = viewOf(el);
			el.dispatchEvent(new view.FocusEvent('blur'));
			el.dispatchEvent(new view.FocusEvent('focusout', { bubbles: true }));
		}
		(el as HTMLElement).blur?.();
	}

	// Frameworks that apply text when it's committed (Streamlit, Dash's
	// debounce) listen for change or focusout. Deliberately not Enter: inside a
	// Streamlit form, Enter submits the whole form.
	function commit(el: Element): void {
		el.dispatchEvent(new (viewOf(el).Event)('change', { bubbles: true }));
		leave(el);
	}

	/** What Shiny's server last received for an input, when the page is a Shiny app. */
	function shinyValue(el: Element): unknown {
		const values = (viewOf(el) as unknown as { Shiny?: { shinyapp?: { $inputValues?: Record<string, unknown> } } })
			.Shiny?.shinyapp?.$inputValues;
		if (!values || !el.id) {
			return undefined;
		}
		// Keys can carry a type, as in "go:shiny.action".
		const key = Object.keys(values).find(k => k === el.id || k.startsWith(`${el.id}:`));
		return key === undefined ? undefined : values[key];
	}

	/** Throws if a Shiny app's server didn't receive what the page shows. */
	function checkShiny(el: Element, expected: string | readonly string[], what: string): void {
		// A date slider sends timestamps, whatever the page shows; setShinyDate
		// checks dateInput itself.
		if (el.closest('.shiny-date-input, .shiny-date-range-input') || /^date/.test((el as HTMLElement).dataset?.dataType ?? '')) {
			return;
		}
		const server = shinyValue(el);
		if (server === undefined || server === null) {
			return;
		}
		let received = Array.isArray(server) ? server.map(String) : [String(server)];
		const shown = typeof expected === 'string' ? [expected] : expected;
		// A two-handle slider sends [from, to]; an agent sets from.
		if (isShinySlider(el) && shown.length === 1 && received.length === 2) {
			received = received.slice(0, 1);
		}
		if (!sameValues(received, shown)) {
			throw new Error(`The ${what} shows ${quote(shown.join(', '))} on the page, but the Shiny app received ${quote(received.join(', '))}.`);
		}
	}

	function noOption(what: string, wanted: string, options: readonly string[], listLabel = 'its options'): Error {
		const listed = options.slice(0, MAX_OPTIONS).map(quote).join(', ') + (options.length > MAX_OPTIONS ? ', ...' : '');
		return new Error(`The ${what} has no option ${quote(wanted)}${options.length ? ` (${listLabel}: ${listed})` : ''}.`);
	}

	function oneValueOnly(what: string, count: number): Error {
		return new Error(`The ${what} takes one value, not ${count}.`);
	}

	function toNumber(value: string, what: string): number {
		const n = Number(value);
		if (value.trim() === '' || !Number.isFinite(n)) {
			throw new Error(`The ${what} takes a number, not ${quote(value)}.`);
		}
		return n;
	}

	/**
	 * Returns a check that an action toggled a checkbox or switch (with
	 * `radio`, also a radio button), which throws if it didn't.
	 */
	function toggleCheck(el: Element, done: string, radio = false): () => string {
		const role = roleOf(el);
		const state = () => role !== 'checkbox' && role !== 'switch' && !(radio && role === 'radio') ? undefined :
			el.tagName === 'INPUT' ? (el as HTMLInputElement).checked : el.getAttribute('aria-checked') === 'true';
		const before = state();
		return () => {
			const after = state();
			if (after === undefined || !el.isConnected) {
				return `${done}.`;
			}
			if (after === before) {
				if (role === 'radio' && after) {
					return `${done}; it was already selected.`;
				}
				throw new Error(`${done}, but it's still ${after ? 'checked' : 'unchecked'}.`);
			}
			return `${done}; it's now ${after ? 'checked' : 'unchecked'}.`;
		};
	}

	// The mouse buttons, as MouseEvent's `button` and `buttons` number them.
	const BUTTONS = { left: { button: 0, buttons: 1 }, middle: { button: 1, buttons: 4 }, right: { button: 2, buttons: 2 } };

	function click(el: Element, dblClick?: unknown, button?: unknown): ActStep {
		if (button !== undefined && button !== null && button !== 'left' && button !== 'right' && button !== 'middle') {
			throw new Error(`${quote(String(button))} isn't a mouse button. Use left, right or middle.`);
		}
		if (button === 'right' || button === 'middle' || dblClick === true) {
			return clickWith(el, dblClick === true, button ?? 'left');
		}
		const what = describe(el);
		checkUsable(el, what);
		scrollToCenter(el);
		const check = toggleCheck(el, `Clicked the ${what}`);
		// Pressing moves focus, unless the page stops it (react-aria's options
		// do, to keep focus in their combobox).
		if (sendPointer(el, [...HOVER_EVENTS, 'pointerdown', 'mousedown'])) {
			focus(el);
		}
		sendPointer(el, ['pointerup', 'mouseup']);
		if (typeof (el as HTMLElement).click === 'function') {
			(el as HTMLElement).click();
		} else {
			sendPointer(el, ['click']); // SVG elements
		}
		return { done: `Clicked the ${what}.`, check };
	}

	/** A double click, or a click with the right or middle button. */
	function clickWith(el: Element, dblClick: boolean, button: 'left' | 'right' | 'middle'): ActStep {
		const what = describe(el);
		checkUsable(el, what);
		scrollToCenter(el);
		const { button: number, buttons } = BUTTONS[button];
		sendPointer(el, HOVER_EVENTS);
		for (let detail = 1; detail <= (dblClick ? 2 : 1); detail++) {
			if (sendPointer(el, ['pointerdown', 'mousedown'], { button: number, buttons, detail })) {
				focus(el);
			}
			sendPointer(el, ['pointerup', 'mouseup'], { button: number, detail });
			// A right click opens the context menu; other buttons click.
			sendPointer(el, [button === 'right' ? 'contextmenu' : button === 'middle' ? 'auxclick' : 'click'], { button: number, detail });
		}
		if (dblClick) {
			sendPointer(el, ['dblclick'], { button: number, detail: 2 });
		}
		const clicked = `${button === 'left' ? '' : `${button}-`}clicked`;
		const how = dblClick ? `Double-${clicked}` : clicked[0].toUpperCase() + clicked.slice(1);
		return { done: `${how} the ${what}.` };
	}

	function hover(el: Element): ActStep {
		const what = describe(el);
		checkUsable(el, what);
		scrollToCenter(el);
		sendPointer(el, HOVER_EVENTS);
		return { done: `Hovered over the ${what}.` };
	}

	async function fill(el: Element, value: unknown, submit: unknown): Promise<ActStep> {
		if (typeof value !== 'string') {
			throw new Error('fill needs a value, as a string.');
		}
		if (submit === true) {
			return fillAndSubmit(el, value);
		}
		// An agent may well fill a dropdown; that's picking an option.
		if (selectizeOf(el) || el.tagName === 'SELECT' || isPopupSelect(el) || multiSelectTags(el)) {
			return select(el, value);
		}
		const what = describe(el);
		checkUsable(el, what);
		if (isShinyDateInput(el)) {
			return setShinyDate(el as HTMLInputElement, value, what);
		}
		// A combobox can be a list to pick from or a text box with suggestions:
		// pick the option with this text if there is one, or else keep the text.
		if (isComboboxInput(el)) {
			return selectInCombobox(el as HTMLInputElement, value, what, true);
		}
		if (isShinySlider(el)) {
			return setShinySlider(el as HTMLInputElement, value, what);
		}
		const role = roleOf(el);
		if (role === 'slider') {
			return setSlider(el, value, what);
		}
		const isText = role === 'textbox' || role === 'searchbox';
		if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && (isText || role === 'spinbutton'))) {
			const input = el as HTMLInputElement;
			if (input.readOnly) {
				throw new Error(`The ${what} is read-only.`);
			}
			scrollToCenter(input);
			focus(input);
			setNativeValue(input, value);
			commit(input);
			return {
				done: `Filled the ${what} with ${quote(value)}.`,
				check: () => {
					if (!(role === 'spinbutton' ? sameValue(input.value, value) : input.value === value)) {
						throw new Error(`Filled the ${what}, but it shows ${quote(input.value)}, not ${quote(value)}.`);
					}
					checkShiny(input, input.value, what);
					return `Filled the ${what} with ${quote(value)}.`;
				},
			};
		}
		if ((el as HTMLElement).isContentEditable) {
			return fillEditable(el as HTMLElement, value, what);
		}
		throw new Error(`Can't fill the ${what}. fill works on text boxes, number boxes, editable areas, sliders and dropdowns.`);
	}

	/** Fills a control, then presses Enter in it, as a user submitting it would. */
	async function fillAndSubmit(el: Element, value: string): Promise<ActStep> {
		const filled = await fill(el, value, false);
		// Checked now, since Enter can take the page away.
		const done = (filled.check?.() ?? filled.done).replace(/\.$/, '');
		focus(el);
		const pressed = `${done}, then pressed Enter`;
		if (!pressKey(el, 'Enter', true) || !el.isConnected) {
			return { done: `${pressed}.` };
		}
		return keyDefault(el, 'Enter', pressed) ?? { done: `${pressed}.` };
	}

	/**
	 * Inserts text at the selection in an editable area, with the beforeinput
	 * and input events editors listen for. Returns false where the browser
	 * won't, as when the document doesn't have focus.
	 */
	function insertText(el: Element, text: string): boolean {
		const editing = el.ownerDocument as Document & { execCommand?: Document['execCommand'] };
		return typeof editing.execCommand === 'function' && editing.execCommand('insertText', false, text);
	}

	/** Replaces the text of an editable area, as typing would. */
	function fillEditable(el: HTMLElement, value: string, what: string): ActStep {
		scrollToCenter(el);
		focus(el);
		el.ownerDocument.getSelection()?.selectAllChildren(el);
		// insertText fires the beforeinput and input events editors listen for,
		// but only while the document has focus.
		if (!insertText(el, value) || el.innerText.replace(/\n$/, '') !== value) {
			el.textContent = value;
			el.dispatchEvent(new (viewOf(el).InputEvent)('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
		}
		return {
			done: `Filled the ${what} with ${quote(value)}.`,
			check: () => {
				const shown = el.innerText.replace(/\n$/, '');
				if (shown !== value) {
					throw new Error(`Filled the ${what}, but it shows ${quote(shown)}, not ${quote(value)}.`);
				}
				return `Filled the ${what} with ${quote(value)}.`;
			},
		};
	}

	/** Says where a slider ended up. Throws if it didn't move. */
	function sliderResult(el: Element, what: string, before: number, target: number, final: number): string {
		if (final !== target && final === before) {
			throw new Error(`The ${what} stays at ${final}; it can't be set to ${target}.`);
		}
		checkShiny(el, String(final), what);
		return final === target ? `Set the ${what} to ${final}.` : `Set the ${what} to ${final}, the closest it goes to ${target}.`;
	}

	// Shiny's dateInput and dateRangeInput (bootstrap-datepicker) read the date
	// from the widget, which ignores text set on the input; go through the widget.
	function setShinyDate(el: HTMLInputElement, value: string, what: string): ActStep {
		const target = value.trim();
		const parts = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/.exec(target)?.groups;
		// The widget only takes a Date from its own window.
		const date = parts && new (viewOf(el).Date)(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
		if (!date || date.toISOString().slice(0, 10) !== target) {
			throw new Error(`The ${what} takes a date as YYYY-MM-DD, such as 2026-02-03, not ${quote(value)}.`);
		}
		const widget = (viewOf(el) as unknown as { jQuery?: (el: Element) => JQueryLike }).jQuery?.(el);
		const picker = widget?.data('datepicker');
		if (!widget?.bsDatepicker || !picker) {
			throw new Error(`The ${what} isn't ready yet. Try again in a moment.`);
		}
		const isoOf = (d: unknown) => d instanceof viewOf(el).Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : undefined;
		// The widget's own range, which updateDateInput changes without the
		// input's data-min-date. Out of range, it would clear the input and send no date.
		if (!picker.dateWithinRange(date)) {
			const min = isoOf(picker.o.startDate), max = isoOf(picker.o.endDate);
			const range = min && max ? `from ${min} to ${max}` : min ? `from ${min} on` : `up to ${max}`;
			throw new Error(`The ${what} takes dates ${range}, not ${target}.`);
		}
		// The widget takes dates the app disabled, which a user can't pick.
		if (picker.dateIsDisabled(date)) {
			throw new Error(`The ${what} doesn't take ${target}: the app has disabled that date.`);
		}
		widget.bsDatepicker('setUTCDate', date);
		const container = el.closest('.shiny-date-input, .shiny-date-range-input')!;
		return {
			done: `Set the ${what} to ${target}.`,
			check: () => {
				if (isoOf(widget.bsDatepicker!('getUTCDate')) !== target) {
					throw new Error(`Set the ${what} to ${target}, but it shows ${quote(el.value)}.`);
				}
				// A dateRangeInput sends [start, end].
				const server = shinyValue(container);
				const received = Array.isArray(server) ? server[[...container.querySelectorAll('input')].indexOf(el)] : server;
				if (received !== undefined && received !== null && String(received) !== target) {
					throw new Error(`The ${what} shows ${target} on the page, but the Shiny app received ${quote(String(received))}.`);
				}
				return `Set the ${what} to ${target}.`;
			},
		};
	}

	// Shiny's sliderInput (ion.rangeSlider) hides its real input; go through the widget.
	function setShinySlider(el: HTMLInputElement, value: string, what: string): ActStep {
		const target = toNumber(value, what);
		const jQuery = (viewOf(el) as unknown as { jQuery?: (el: Element) => JQueryLike }).jQuery;
		const slider = jQuery?.(el).data('ionRangeSlider');
		if (!jQuery || !slider?.update || !slider.result) {
			throw new Error(`The ${what} isn't ready yet. Try again in a moment.`);
		}
		const result = slider.result;
		const before = Number(result.from);
		slider.update({ from: target });
		jQuery(el).trigger?.('change');
		return {
			done: `Set the ${what} to ${target}.`,
			check: () => sliderResult(el, what, before, target, Number(result.from)),
		};
	}

	// Sliders are moved with their own keyboard handling, which tells the server
	// (react-aria's in Streamlit, around a hidden range input; Radix's in Dash).
	// Setting the value moves the slider on the page without telling the server,
	// so only a plain range input, which ignores synthetic keys, gets it set.
	async function setSlider(el: Element, value: string, what: string): Promise<ActStep> {
		const target = toNumber(value, what);
		const input = el.tagName === 'INPUT' ? el as HTMLInputElement : undefined;
		const read = () => {
			if (input) {
				return Number(input.value);
			}
			// Some sliders only give their value as text, such as "20 minutes".
			const now = el.getAttribute('aria-valuenow');
			return now !== null ? Number(now) : parseFloat(el.getAttribute('aria-valuetext') ?? '');
		};
		const before = read();
		if (Number.isNaN(before)) {
			throw new Error(`The ${what} doesn't say what its value is, so it can't be set.`);
		}
		scrollToCenter(el);
		focus(el);
		// Presses a key and waits for the widget to show its new value.
		const step = async (key: string): Promise<number> => {
			const from = read();
			pressKey(el, key);
			for (let waited = 0; waited < 300 && read() === from; waited += 20) {
				await sleep(20);
			}
			return read();
		};
		// Page keys cover the distance quickly; arrow keys finish the job.
		const deadline = Date.now() + SLIDER_TIME_MS;
		let current = before;
		let usePageKeys = true;
		// In a right-to-left slider the left and right arrows swap roles.
		let increase = 'ArrowRight';
		let decrease = 'ArrowLeft';
		let swapped = false;
		while (current !== target && el.isConnected) {
			if (Date.now() > deadline) {
				throw new Error(`Gave up moving the ${what}: it's at ${current}, not ${target}.`);
			}
			const up = target > current;
			if (usePageKeys) {
				const next = await step(up ? 'PageUp' : 'PageDown');
				// No page keys, keys that go the other way, or a jump past the
				// target: go on with arrow keys.
				if (next === current || next > current !== up || (up ? next > target : next < target)) {
					usePageKeys = false;
				}
				current = next;
				continue;
			}
			const next = await step(up ? increase : decrease);
			if (next === current) {
				break; // the end of its range
			}
			if (next > current !== up) {
				if (swapped) {
					throw new Error(`Gave up moving the ${what}: its arrow keys don't move it toward ${target}.`);
				}
				[increase, decrease] = [decrease, increase];
				swapped = true;
				current = next;
				continue;
			}
			current = next;
			if (up ? current > target : current < target) {
				break; // its steps don't land on the target
			}
		}
		if (input && current === before && target !== before) {
			setNativeValue(input, String(target));
			commit(input);
		}
		return {
			done: `Set the ${what} to ${target}.`,
			check: () => sliderResult(el, what, before, target, read()),
		};
	}

	async function select(el: Element, value: unknown): Promise<ActStep> {
		const wanted = typeof value === 'string' ? [value] :
			Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'string') ? value as string[] : undefined;
		if (!wanted) {
			throw new Error('select needs a value: the text or value of an option, or a list of them.');
		}
		const what = describe(el);
		checkUsable(el, what);
		const selectize = selectizeOf(el);
		if (selectize) {
			return selectInSelectize(el, selectize, wanted, what);
		}
		if (el.tagName === 'SELECT') {
			return selectInSelect(el as HTMLSelectElement, wanted, what);
		}
		if (multiSelectTags(el)) {
			return selectInMultiSelect(el as HTMLInputElement, wanted, what);
		}
		if (wanted.length > 1) {
			throw oneValueOnly(what, wanted.length);
		}
		if (isComboboxInput(el)) {
			return selectInCombobox(el as HTMLInputElement, wanted[0], what, false);
		}
		if (isPopupSelect(el)) {
			return selectInPopup(el, wanted[0], what);
		}
		// Lists of options (Dash's radio items and checklists) have no ref of their own; their options do.
		throw new Error(`Can't select in the ${what}. select works on dropdowns; to pick an option in a list, click the option.`);
	}

	const picked = (wanted: readonly string[], what: string) => `Picked ${quote(wanted.join(', '))} in the ${what}.`;
	const notPicked = (wanted: readonly string[], what: string, shown: string) =>
		new Error(`Picked ${quote(wanted.join(', '))} in the ${what}, but it shows ${quote(shown)}.`);

	// Shiny's selectInput (selectize) hides its real <select>; go through the widget.
	function selectInSelectize(el: Element, selectize: SelectizeLike, wanted: readonly string[], what: string): ActStep {
		const { valueField, labelField = 'label', maxItems } = selectize.settings;
		const options = Object.values(selectize.options);
		const values = wanted.map(w => {
			const option = options.find(o => String(o[valueField]) === w) ?? options.find(o => String(o[labelField]) === w);
			if (!option) {
				throw noOption(what, w, options.map(o => String(o[labelField] ?? o[valueField])));
			}
			return String(option[valueField]);
		});
		const single = maxItems === 1;
		if (single && values.length > 1) {
			throw oneValueOnly(what, values.length);
		}
		selectize.setValue(single ? values[0] : values);
		return {
			done: picked(wanted, what),
			check: () => {
				const current = selectize.getValue();
				const shown = (Array.isArray(current) ? current : [current]).filter(v => v !== '');
				if (!sameValues(shown, values)) {
					throw notPicked(wanted, what, shown.join(', '));
				}
				checkShiny(el, single ? values[0] : values, what);
				return picked(wanted, what);
			},
		};
	}

	function selectInSelect(el: HTMLSelectElement, wanted: readonly string[], what: string): ActStep {
		if (!el.multiple && wanted.length > 1) {
			throw oneValueOnly(what, wanted.length);
		}
		const options = [...el.options];
		const chosen = wanted.map(w => {
			const option = options.find(o => o.value === w) ?? options.find(o => o.text.trim() === w);
			if (!option) {
				throw noOption(what, w, options.map(o => o.text.trim()));
			}
			return option;
		});
		for (const option of options) {
			option.selected = chosen.includes(option);
		}
		const view = viewOf(el);
		el.dispatchEvent(new view.Event('input', { bubbles: true }));
		el.dispatchEvent(new view.Event('change', { bubbles: true }));
		const values = chosen.map(o => o.value);
		return {
			done: picked(wanted, what),
			check: () => {
				const shown = options.filter(o => o.selected);
				if (!sameValues(shown.map(o => o.value), values)) {
					throw notPicked(wanted, what, shown.map(o => o.text.trim()).join(', '));
				}
				checkShiny(el, el.multiple ? values : values[0], what);
				return picked(wanted, what);
			},
		};
	}

	/**
	 * The options a combobox is showing: those in the list it controls, or
	 * else the ones that weren't on the page before it was typed into.
	 */
	function comboboxOptions(el: Element, before: ReadonlySet<Element>): Element[] {
		const listId = (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '').split(/\s+/)[0];
		const list = listId ? rootOf(el).getElementById(listId) : null;
		const options = list ? [...list.querySelectorAll('[role="option"]')] :
			[...doc.querySelectorAll('[role="option"]')].filter(o => !before.has(o));
		return options.filter(o => renderStateOf(o, false) === 'shown');
	}

	/** Types into a combobox and waits for its list to show an option with exactly that text. */
	async function typeInCombobox(el: HTMLInputElement, wanted: string): Promise<{ options: Element[]; match?: Element; opened: boolean }> {
		const before = new Set(doc.querySelectorAll('[role="option"]'));
		scrollToCenter(el);
		focus(el);
		setNativeValue(el, wanted);
		// The list can take a moment to show (about 330 ms for Streamlit's when
		// it reopens), and some only open for Down (Streamlit's, on first use).
		let options: Element[] = [];
		let match: Element | undefined;
		let opened = false;
		for (const start = Date.now(); !match && Date.now() - start < COMBOBOX_LIST_MS;) {
			await sleep(100);
			options = comboboxOptions(el, before);
			match = options.find(o => textOf(o) === wanted);
			if (!match && !options.length && !opened && Date.now() - start >= 400) {
				pressKey(el, 'ArrowDown');
				opened = true;
			}
		}
		return { options, match, opened };
	}

	// ARIA comboboxes (Streamlit's selectbox): type to filter the list, then
	// click the option with exactly that text (the keyboard would take the first
	// match, which can be another option containing the text). With freeText (a
	// fill), text that matches no option is kept, as in a search box.
	async function selectInCombobox(el: HTMLInputElement, wanted: string, what: string, freeText: boolean): Promise<ActStep> {
		const { options, match, opened } = await typeInCombobox(el, wanted);
		if (match) {
			click(match);
		} else if (freeText) {
			commit(el);
			return {
				done: `Filled the ${what} with ${quote(wanted)}.`,
				check: () => {
					if (el.value !== wanted) {
						throw new Error(`Filled the ${what}, but it shows ${quote(el.value)}, not ${quote(wanted)}.`);
					}
					return `Filled the ${what} with ${quote(wanted)}.`;
				},
			};
		} else if (options.length) {
			pressKey(el, 'Escape');
			leave(el);
			throw noOption(what, wanted, options.map(o => textOf(o)), 'options with that text');
		} else {
			// No list to read: take the first match with the keyboard, and check it below.
			if (!opened) {
				pressKey(el, 'ArrowDown');
				await sleep(150);
			}
			pressKey(el, 'Enter');
			// Leaving puts back the real choice if nothing matched the typed text.
			leave(el);
		}
		return {
			done: picked([wanted], what),
			check: () => {
				// Streamlit 1.5x leaves the input empty and names the choice in its label.
				if (el.value !== wanted && !labelFor(el, false).includes(`Selected ${wanted}.`)) {
					throw notPicked([wanted], what, el.value);
				}
				return picked([wanted], what);
			},
		};
	}

	// Streamlit's multiselect: the values given become the picks. Remove the
	// others with their tags' buttons first, since at max_selections the list
	// offers nothing more, then pick each missing value from the list.
	async function selectInMultiSelect(el: HTMLInputElement, wanted: readonly string[], what: string): Promise<ActStep> {
		const picks = () => multiSelectTags(el) ?? [];
		const box = el.closest('[data-testid="stMultiSelect"]')!;
		const remove = async (value: string) => {
			const button = [...box.querySelectorAll('[data-tag]')].find(tag => tagValue(tag) === value)?.querySelector('button');
			if (!button) {
				throw new Error(`Can't remove ${quote(value)} from the ${what}.`);
			}
			click(button);
			await sleep(150);
		};
		// Picks a value from the list, or returns the list's options if it isn't one.
		const add = async (value: string): Promise<Element[] | undefined> => {
			const { options, match } = await typeInCombobox(el, value);
			if (!match) {
				pressKey(el, 'Escape');
				setNativeValue(el, '');
				return options;
			}
			click(match);
			await sleep(150);
			return undefined;
		};
		const removed = picks().filter(v => !wanted.includes(v));
		for (const extra of removed) {
			await remove(extra);
		}
		const added: string[] = [];
		for (const value of wanted.filter(v => !picks().includes(v))) {
			const options = await add(value);
			if (options) {
				// Leave the picks as they were.
				for (const v of added) {
					await remove(v);
				}
				for (const v of removed) {
					await add(v);
				}
				pressKey(el, 'Escape');
				// Streamlit also lists "No results" and "Select 2 matches" as
				// options, and at max_selections only a note saying so.
				const real = options.filter(o => o.hasAttribute('aria-selected') && !o.getAttribute('data-key')?.startsWith('__'));
				const note = real.length ? undefined : options.map(o => textOf(o)).find(text => text && text !== 'No results');
				throw note ? new Error(`The ${what} can't take ${quote(value)}: ${quote(note)}`) :
					noOption(what, value, real.map(o => textOf(o)), 'options with that text');
			}
			added.push(value);
		}
		pressKey(el, 'Escape');
		return {
			done: picked(wanted, what),
			check: () => {
				const shown = picks();
				if (shown.length !== wanted.length || !wanted.every(v => shown.includes(v))) {
					throw notPicked(wanted, what, shown.join(', '));
				}
				return picked(wanted, what);
			},
		};
	}

	// Buttons that open a listbox popup (Dash's dcc.Dropdown): open it, then
	// click the option. The popup's options are the ones that weren't on the
	// page before it opened.
	async function selectInPopup(el: Element, wanted: string, what: string): Promise<ActStep> {
		const before = new Set(doc.querySelectorAll('[role="option"]'));
		const newOptions = () => [...doc.querySelectorAll('[role="option"]')]
			.filter(o => !before.has(o) && renderStateOf(o, false) === 'shown');
		click(el);
		await sleep(300);
		let options = newOptions();
		let match = options.find(o => textOf(o) === wanted);
		// Searching filters the list, so name the options from before it.
		const seen = options.map(o => textOf(o));
		if (!match) {
			// Long or virtualized lists: type into the popup's search box to bring the option into view.
			const search = options[0]?.closest('[role="dialog"], [data-state="open"]')
				?.querySelector<HTMLInputElement>('input[type="search"], input[type="text"]');
			if (search) {
				focus(search);
				setNativeValue(search, wanted);
				await sleep(300);
				options = newOptions();
				match = options.find(o => textOf(o) === wanted);
			}
		}
		if (!match) {
			pressKey(el, 'Escape');
			throw noOption(what, wanted, seen);
		}
		click(match);
		return {
			done: picked([wanted], what),
			check: () => {
				if (!textOf(el).includes(wanted)) {
					throw notPicked([wanted], what, textOf(el));
				}
				return picked([wanted], what);
			},
		};
	}

	// Input types where Enter submits the form (implicit submission).
	const SUBMITS_ON_ENTER = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date', 'month', 'week', 'time', 'datetime-local']);
	const inputType = (el: Element) => el.tagName === 'INPUT' ? (el as HTMLInputElement).type : undefined;
	const isSubmitButton = (el: Element) => el.tagName === 'BUTTON' ? (el as HTMLButtonElement).type === 'submit' : inputType(el) === 'submit' || inputType(el) === 'image';
	const isButton = (el: Element) => el.tagName === 'BUTTON' || ['button', 'submit', 'reset', 'image'].includes(inputType(el) ?? '');
	const isLink = (el: Element) => (el.tagName === 'A' || el.tagName === 'AREA') && el.hasAttribute('href');

	/** A form's first submit button. form.elements would leave out image buttons. */
	function defaultButton(form: HTMLFormElement): HTMLButtonElement | HTMLInputElement | undefined {
		const candidates = (form.getRootNode() as ParentNode).querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input');
		return Array.from(candidates).find(el => isSubmitButton(el) && el.form === form);
	}

	/**
	 * Enter in a text box, as a browser handles it: clicks the form's first
	 * submit button, or submits a form with one text box and no button.
	 */
	function submitOnEnter(input: HTMLInputElement, pressed: string): ActStep {
		const form = input.form;
		// Outside a form the browser does nothing for Enter either, so nothing
		// was skipped. Data apps' text boxes are rarely in one.
		if (!form) {
			return { done: `${pressed}.` };
		}
		const button = defaultButton(form);
		if (!button && Array.from(form.elements).filter(f => SUBMITS_ON_ENTER.has(inputType(f) ?? '')).length > 1) {
			return { done: `${pressed}, but that doesn't submit its form: the form has no submit button and more than one text box. Click a button to submit it.` };
		}
		// :disabled also covers a button in a disabled fieldset.
		if (button?.matches(':disabled')) {
			return { done: `${pressed}, but its form wasn't submitted: the ${describe(button)} is disabled.` };
		}
		// Submitting fires invalid at fields that fail validation. It doesn't bubble.
		let submitted = false;
		let invalid = false;
		const onSubmit = () => {
			submitted = true;
		};
		const onInvalid = () => {
			invalid = true;
		};
		const root = form.getRootNode();
		form.addEventListener('submit', onSubmit, true);
		root.addEventListener('invalid', onInvalid, true);
		try {
			if (button) {
				button.click();
			} else {
				form.requestSubmit();
			}
		} finally {
			form.removeEventListener('submit', onSubmit, true);
			root.removeEventListener('invalid', onInvalid, true);
		}
		if (submitted) {
			return { done: `${pressed}, which submitted its form.` };
		}
		if (invalid) {
			return { done: `${pressed}, but its form wasn't submitted: a field in it is empty or invalid.` };
		}
		return { done: button ? `${pressed}, which clicked the ${describe(button)}, but the page didn't submit the form.` : `${pressed}, but its form wasn't submitted.` };
	}

	/** ArrowUp or ArrowDown in a number box, as a browser handles it. */
	function stepNumber(input: HTMLInputElement, up: boolean, pressed: string): ActStep | undefined {
		if (input.readOnly) {
			return { done: `${pressed}, but it's read-only.` };
		}
		const before = input.value;
		if (input.getAttribute('step')?.trim().toLowerCase() === 'any') {
			// stepUp() refuses step="any"; the browser's arrow keys move by 1.
			const current = before === '' ? 0 : Number(before);
			if (Number.isNaN(current)) {
				return undefined;
			}
			const min = input.min === '' ? -Infinity : Number(input.min);
			const max = input.max === '' ? Infinity : Number(input.max);
			input.valueAsNumber = Math.min(Math.max(current + (up ? 1 : -1), Number.isNaN(min) ? -Infinity : min), Number.isNaN(max) ? Infinity : max);
		} else {
			try {
				if (up) {
					input.stepUp();
				} else {
					input.stepDown();
				}
			} catch {
				return undefined;
			}
		}
		if (input.value === before) {
			return { done: `${pressed}, but it stayed at ${quote(before)}.` };
		}
		const view = viewOf(input);
		for (const type of ['input', 'change']) {
			input.dispatchEvent(new view.Event(type, { bubbles: true, composed: true }));
		}
		return { done: `${pressed}, which set it to ${quote(input.value)}.` };
	}

	/**
	 * Does what the browser would for a key in a control, since it doesn't for
	 * a script's key events. Undefined for keys it leaves alone.
	 */
	function keyDefault(el: Element, key: string, pressed: string): ActStep | undefined {
		const type = inputType(el);
		if (key === 'Enter' && type !== undefined && SUBMITS_ON_ENTER.has(type)) {
			return submitOnEnter(el as HTMLInputElement, pressed);
		}
		if ((key === 'Enter' && (isButton(el) || isLink(el))) || (key === ' ' && isButton(el))) {
			(el as HTMLElement).click();
			return { done: `${pressed}, which clicked it.` };
		}
		if (key === ' ' && (type === 'checkbox' || type === 'radio')) {
			const check = toggleCheck(el, pressed, true);
			(el as HTMLElement).click();
			return { done: `${pressed}.`, check };
		}
		if ((key === 'ArrowUp' || key === 'ArrowDown') && type === 'number') {
			return stepNumber(el as HTMLInputElement, key === 'ArrowUp', pressed);
		}
		return undefined;
	}

	function press(combo: unknown, at: IViewerTarget): ActStep {
		if (typeof combo !== 'string' || !combo) {
			throw new Error('press needs a key, such as "Enter", "Escape", "ArrowDown" or "Control+a".');
		}
		// The key a browser reports for the space bar is ' '.
		const { key: sent, modifiers, modifierKeys } = parseKey(combo);
		const name = [...modifierKeys, sent === ' ' ? 'Space' : sent].join('+');
		const shortName = modifierKeys.length ? quote(name) : sent === ' ' ? 'Space' : sent.length === 1 ? quote(sent) : sent;
		const el = hasTarget(at) ? resolve(at) : undefined;
		if (el) {
			checkUsable(el, describe(el));
			focus(el);
		}
		const target = el ?? doc.activeElement ?? doc.body ?? doc.documentElement;
		if (modifierKeys.length) {
			return pressCombo(target, sent, modifiers, modifierKeys, el ? ` in the ${describe(target)}` : '', shortName);
		}
		const allowed = pressKey(target, sent, true);
		const where = el || (target !== doc.body && target !== doc.documentElement) ? ` in the ${describe(target)}` : '';
		const pressed = `Pressed ${shortName}${where}`;
		// The page took the key itself.
		if (!allowed || !target.isConnected) {
			return { done: `${pressed}.` };
		}
		return keyDefault(target, sent, pressed) ?? {
			done: `${pressed}. The page's own key handlers got it, but the browser won't do what ${shortName} normally does for a key sent this way. ` +
				'If the page didn\'t change, use fill to type, select to pick an option, or click to press a button or follow a link.',
		};
	}

	/** A key with modifiers: each modifier goes down, then the key, then they come up. */
	function pressCombo(target: Element, key: string, modifiers: KeyModifiers, modifierKeys: readonly string[], where: string, name: string): ActStep {
		const held: Record<string, boolean> = {};
		for (const modifier of modifierKeys) {
			held[MODIFIERS[modifier.toLowerCase()].flag] = true;
			sendKeyEvent(target, 'keydown', modifier, held);
		}
		pressKey(target, key, true, modifiers);
		for (const modifier of [...modifierKeys].reverse()) {
			sendKeyEvent(target, 'keyup', modifier, held);
			held[MODIFIERS[modifier.toLowerCase()].flag] = false;
		}
		return {
			done: `Pressed ${name}${where}. The page's own key handlers got it, but the browser won't do what the shortcut normally does ` +
				'(copy, paste, select all, move focus) for keys sent this way.',
		};
	}

	function sendKeyEvent(el: Element, type: string, key: string, modifiers: KeyModifiers): void {
		el.dispatchEvent(new (viewOf(el).KeyboardEvent)(type, { key, code: `${key}Left`, bubbles: true, cancelable: true, composed: true, ...modifiers }));
	}

	const canScroll = (el: Element): boolean => {
		const style = viewOf(el).getComputedStyle(el);
		const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
		return (scrolls(style.overflowY) && el.scrollHeight > el.clientHeight + 1) ||
			(scrolls(style.overflowX) && el.scrollWidth > el.clientWidth + 1);
	};

	/** The scrolling area to scroll: the control's nearest one, or the page's. */
	function scrollerFor(el: Element | undefined): Element {
		for (let a = el?.parentElement; a; a = a.parentElement) {
			if (canScroll(a)) {
				return a;
			}
		}
		const page = doc.scrollingElement ?? doc.documentElement;
		// A control with no scrolling area of its own scrolls with the page.
		if (el || page.scrollHeight > page.clientHeight + 1 || page.scrollWidth > page.clientWidth + 1) {
			return page;
		}
		// Streamlit scrolls an inner element, not the page; take the biggest area that scrolls.
		let best: Element | undefined;
		for (const candidate of doc.body?.querySelectorAll('*') ?? []) {
			if (canScroll(candidate) && (!best || candidate.clientWidth * candidate.clientHeight > best.clientWidth * best.clientHeight)) {
				best = candidate;
			}
		}
		return best ?? page;
	}

	function scroll(at: IViewerTarget, dx: unknown, dy: unknown): ActStep {
		const el = hasTarget(at) ? resolve(at) : undefined;
		const x = typeof dx === 'number' ? dx : 0;
		const y = typeof dy === 'number' ? dy : 0;
		if (el && !x && !y) {
			const what = describe(el);
			scrollToCenter(el);
			return { done: `Scrolled the ${what} into view.` };
		}
		const scroller = scrollerFor(el);
		const area = scroller === (doc.scrollingElement ?? doc.documentElement) ? 'the page' : 'the scrolling area';
		const before = { left: scroller.scrollLeft, top: scroller.scrollTop };
		scroller.scrollLeft += x;
		// With no distance, scroll down most of a screenful.
		scroller.scrollTop += x || y ? y : Math.round(scroller.clientHeight * 0.8);
		const position = () => `it's now ${Math.round(scroller.scrollTop)} px down, of ${Math.max(0, scroller.scrollHeight - scroller.clientHeight)}` +
			(scroller.scrollWidth > scroller.clientWidth ? `, and ${Math.round(scroller.scrollLeft)} px across, of ${scroller.scrollWidth - scroller.clientWidth}` : '');
		return {
			done: `Scrolled ${area}.`,
			check: () => scroller.scrollLeft === before.left && scroller.scrollTop === before.top ?
				`Nothing moved: ${area} can't scroll any further that way (${position()}).` :
				`Scrolled ${area}; ${position()}.`,
		};
	}

	async function wait(kind: unknown, text: unknown, timeoutMs: unknown): Promise<ActStep> {
		if (kind === 'idle') {
			const waited = await waitForIdle({ timeoutMs: waitTimeout(timeoutMs, 5000) });
			const done = waited.timedOut ? `The app was still busy after ${waited.waitedMs} ms.` : `The app settled after ${waited.waitedMs} ms.`;
			return { done, waited };
		}
		if (kind === 'text') {
			if (typeof text !== 'string' || !text) {
				throw new Error('Waiting for text needs the text to wait for.');
			}
			const limit = waitTimeout(timeoutMs, 10_000);
			const start = Date.now();
			const inPageText = () => ((doc.body as HTMLElement | null)?.innerText ?? '').includes(text);
			// The snapshot also reads shadow roots, same-origin frames and canvas
			// fallback content, which innerText leaves out. It costs more, so
			// check it less often.
			const inSnapshot = () => snapshot({ maxChars: Number.MAX_SAFE_INTEGER }).text.includes(quote(text).slice(1, -1));
			for (let tick = 0; !inPageText() && !(tick % 5 === 0 && inSnapshot()); tick++) {
				if (Date.now() - start >= limit) {
					throw new Error(`The text ${quote(text)} didn't show up on the page within ${limit} ms.`);
				}
				await sleep(100);
			}
			return { done: `The text ${quote(text)} is on the page (after ${Date.now() - start} ms).` };
		}
		throw new Error('A wait needs "for": "idle" or "text".');
	}

	/** Whether text typed into an element goes into its value. */
	const takesText = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
		el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && SUBMITS_ON_ENTER.has(inputType(el) ?? '') && inputType(el) !== 'number');

	/** Puts a character in a text box at its cursor, with the input event a browser sends. */
	function insertCharacter(el: Element, ch: string): void {
		const view = viewOf(el);
		if ((el as HTMLElement).isContentEditable) {
			if (!insertText(el, ch)) {
				el.append(ch);
				el.dispatchEvent(new view.InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: ch }));
			}
			return;
		}
		if (!takesText(el) || el.readOnly) {
			return;
		}
		if (!el.dispatchEvent(new view.InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: ch }))) {
			return;
		}
		// Some input types (email) have no selection, so type at the end.
		const start = el.selectionStart ?? el.value.length;
		const end = el.selectionEnd ?? el.value.length;
		const value = el.value.slice(0, start) + ch + el.value.slice(end);
		const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
		try {
			el.setSelectionRange(start + ch.length, start + ch.length);
		} catch {
			// Input types without a selection.
		}
		el.dispatchEvent(new view.InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: ch }));
	}

	/** Types text one key at a time, for widgets that build their value from key events. */
	async function typeText(text: unknown, at: IViewerTarget, submit: unknown): Promise<ActStep> {
		if (typeof text !== 'string' || !text) {
			throw new Error('type needs the text to type.');
		}
		const el = hasTarget(at) ? resolve(at) : undefined;
		if (el) {
			checkUsable(el, describe(el));
			scrollToCenter(el);
			focus(el);
		}
		const target = el ?? doc.activeElement ?? doc.body ?? doc.documentElement;
		const where = target !== doc.body && target !== doc.documentElement ? ` into the ${describe(target)}` : '';
		for (const ch of text) {
			const key = ch === '\n' ? 'Enter' : ch;
			pressKey(target, key, true, {}, () => key === 'Enter' ? undefined : insertCharacter(target, ch));
			// Let the page's handlers run between keys, as they would for a person.
			await sleep(0);
		}
		const typed = `Typed ${quote(text)}${where}`;
		if (submit === true && target.isConnected) {
			const pressed = `${typed}, then pressed Enter`;
			if (!pressKey(target, 'Enter', true) || !target.isConnected) {
				return { done: `${pressed}.` };
			}
			return keyDefault(target, 'Enter', pressed) ?? { done: `${pressed}.` };
		}
		return { done: `${typed}.` };
	}

	/** Where a drag point is, in the viewport. Without a target, it's on `base`. */
	function pointOf(point: IViewerDragPoint | null | undefined, base: Element | undefined, name: string): { el: Element; x: number; y: number } {
		const el = hasTarget(point) ? resolve(point) : base;
		if (!el) {
			throw new Error(`The drag's ${name} needs a ref or a selector.`);
		}
		const rect = el.getBoundingClientRect();
		const dx = typeof point?.dx === 'number' ? point.dx : undefined;
		const dy = typeof point?.dy === 'number' ? point.dy : undefined;
		return {
			el,
			x: dx === undefined && dy === undefined ? rect.left + rect.width / 2 : rect.left + (dx ?? 0),
			y: dx === undefined && dy === undefined ? rect.top + rect.height / 2 : rect.top + (dy ?? 0),
		};
	}

	/** The element a pointer at a point would reach, or `fallback`. */
	function elementAt(x: number, y: number, fallback: Element): Element {
		return typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(x, y) ?? fallback : fallback;
	}

	/**
	 * Drags with the pointer, in steps, and with HTML drag and drop when the
	 * element under the pointer is draggable.
	 */
	async function drag(from: IViewerDragPoint, to: IViewerDragPoint): Promise<ActStep> {
		const source = resolve(from);
		const what = describe(source);
		checkUsable(source, what);
		scrollToCenter(source);
		const start = pointOf(from, undefined, 'start');
		const end = pointOf(to, source, 'end');
		const view = viewOf(source);
		const pressed = elementAt(start.x, start.y, source);
		const at = (x: number, y: number): MouseEventInit => ({ clientX: x, clientY: y, button: 0, buttons: 1 });
		sendPointer(pressed, HOVER_EVENTS, { clientX: start.x, clientY: start.y });
		sendPointer(pressed, ['pointerdown', 'mousedown'], at(start.x, start.y));
		// The browser drags an element marked draggable, or a link or image.
		const draggable = pressed.closest('[draggable="true"], a[href], img');
		const dataTransfer = draggable && typeof view.DataTransfer === 'function' ? new view.DataTransfer() : undefined;
		const dragEvent = (el: Element, type: string, x: number, y: number) => el.dispatchEvent(new view.DragEvent(type, {
			bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer,
		}));
		const dragging = !!draggable && !!dataTransfer && dragEvent(draggable, 'dragstart', start.x, start.y);
		let over: Element | undefined;
		const STEPS = 10;
		for (let i = 1; i <= STEPS; i++) {
			const x = start.x + (end.x - start.x) * i / STEPS;
			const y = start.y + (end.y - start.y) * i / STEPS;
			const el = elementAt(x, y, end.el);
			if (dragging) {
				if (el !== over) {
					dragEvent(el, 'dragenter', x, y);
					over = el;
				}
				dragEvent(el, 'dragover', x, y);
			} else {
				sendPointer(el, ['pointermove', 'mousemove'], at(x, y));
			}
			// Libraries such as Plotly handle moves on animation frames.
			await sleep(16);
		}
		const released = elementAt(end.x, end.y, end.el);
		if (dragging) {
			dragEvent(released, 'drop', end.x, end.y);
			dragEvent(draggable, 'dragend', end.x, end.y);
		} else {
			sendPointer(released, ['pointerup', 'mouseup'], { clientX: end.x, clientY: end.y, button: 0, buttons: 0 });
		}
		const target = released === source || source.contains(released) ? 'within it' : `to the ${describe(released)}`;
		return { done: `Dragged the ${what} ${target}.` };
	}

	function decodeFile(view: Window & typeof globalThis, file: IViewerFile): File {
		const binary = view.atob(file.data);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return new view.File([bytes], file.name, { type: file.type });
	}

	/**
	 * Attaches files to a file input, the one in the element if it isn't one,
	 * or else drops them on the element, for drop zones.
	 */
	function upload(el: Element, files: unknown): ActStep {
		if (!Array.isArray(files) || !files.length) {
			throw new Error('upload needs the files to attach.');
		}
		const what = describe(el);
		const view = viewOf(el);
		const dataTransfer = new view.DataTransfer();
		for (const file of files as IViewerFile[]) {
			dataTransfer.items.add(decodeFile(view, file));
		}
		const names = (files as IViewerFile[]).map(file => quote(file.name)).join(', ');
		const input = el.matches('input[type="file"]') ? el as HTMLInputElement : el.querySelector<HTMLInputElement>('input[type="file"]');
		if (input) {
			if (input.matches(':disabled')) {
				throw new Error(`The ${what} is disabled.`);
			}
			if (!input.multiple && files.length > 1) {
				throw new Error(`The ${what} takes one file, not ${files.length}.`);
			}
			input.files = dataTransfer.files;
			for (const type of ['input', 'change']) {
				input.dispatchEvent(new view.Event(type, { bubbles: true, composed: true }));
			}
			return { done: `Attached ${names} to the ${what}.` };
		}
		for (const type of ['dragenter', 'dragover', 'drop']) {
			el.dispatchEvent(new view.DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer }));
		}
		return { done: `Dropped ${names} on the ${what}.` };
	}

	function perform(action: ViewerAction): ActStep | Promise<ActStep> {
		switch (action.kind) {
			case 'click': return click(resolve(action), action.dblClick, action.button);
			case 'hover': return hover(resolve(action));
			case 'fill': return fill(resolve(action), action.value, action.submit);
			case 'select': return select(resolve(action), action.value);
			case 'press': return press(action.key, action);
			case 'type': return typeText(action.text, action, action.submit);
			case 'drag': return drag(action.from, action.to);
			case 'upload': return upload(resolve(action), action.files);
			case 'scroll': return scroll(action, action.dx, action.dy);
			case 'wait': return wait(action.for, action.text, action.timeoutMs);
			// Actions arrive from extensions, so the kind can be anything.
			default: throw new Error(`Unknown action ${quote(String((action as { kind?: unknown }).kind))}. Use click, hover, fill, select, press, type, drag, upload, scroll or wait.`);
		}
	}

	function locate(target: IViewerTarget | null, options?: IViewerLocateOptions | null): IViewerLocation {
		const el = resolve(target);
		const description = describe(el);
		if (options?.usable) {
			checkUsable(el, description);
		}
		if (options?.scrollIntoView) {
			scrollToCenter(el);
		}
		if (options?.focus) {
			focus(el);
		}
		const rect = el.getBoundingClientRect();
		const role = roleOf(el);
		const checked = role === 'checkbox' || role === 'switch' || role === 'radio' ?
			(el.tagName === 'INPUT' ? (el as HTMLInputElement).checked : el.getAttribute('aria-checked') === 'true') : undefined;
		// A pointer reaches the element if it's what's at its center, or inside
		// it, or a label for it (custom checkboxes hide the input under one).
		const top = rect.width && rect.height ? elementAt(rect.left + rect.width / 2, rect.top + rect.height / 2, el) : undefined;
		const labels = (el as HTMLInputElement).labels;
		const pointable = !!top && (el.contains(top) || (!!labels && Array.from(labels).some(label => label.contains(top))));
		const draggable = !!el.closest('[draggable="true"], a[href], img');
		return { x: rect.left, y: rect.top, width: rect.width, height: rect.height, description, checked, pointable, draggable };
	}

	// The page's own dialog functions, while the bridge answers dialogs instead.
	let pageDialogs: Pick<Window, 'alert' | 'confirm' | 'prompt'> | undefined;
	let dialogPolicy: IViewerDialogPolicy = { accept: true };
	const dialogLog: IViewerDialog[] = [];

	function dialogs(policy: IViewerDialogPolicy | null): IViewerDialog[] {
		if (policy) {
			dialogPolicy = policy;
			if (!pageDialogs) {
				pageDialogs = { alert: win.alert, confirm: win.confirm, prompt: win.prompt };
				win.alert = (message?: unknown) => {
					dialogLog.push({ type: 'alert', message: String(message ?? '') });
				};
				win.confirm = (message?: string) => {
					dialogLog.push({ type: 'confirm', message: String(message ?? '') });
					return dialogPolicy.accept;
				};
				win.prompt = (message?: string, defaultValue?: string) => {
					dialogLog.push({ type: 'prompt', message: String(message ?? '') });
					return dialogPolicy.accept ? dialogPolicy.promptText ?? defaultValue ?? '' : null;
				};
			}
		} else if (pageDialogs) {
			Object.assign(win, pageDialogs);
			pageDialogs = undefined;
		}
		return dialogLog.splice(0);
	}

	/** Turns a value from the page into JSON, or into text when it isn't data. */
	function toJson(value: unknown): string {
		if (value === undefined) {
			return 'undefined';
		}
		try {
			const seen = new WeakSet<object>();
			const json = JSON.stringify(value, (_key, v: unknown) => {
				if (typeof v === 'bigint') {
					return v.toString();
				}
				if (typeof v === 'function') {
					return `[function ${v.name || 'anonymous'}]`;
				}
				if (v instanceof win.Element) {
					return `[element ${describe(v)}]`;
				}
				if (typeof v === 'object' && v !== null) {
					if (seen.has(v)) {
						return '[circular]';
					}
					seen.add(v);
				}
				return v;
			});
			return json ?? String(value);
		} catch {
			return String(value);
		}
	}

	async function evaluate(expression: unknown): Promise<string> {
		if (typeof expression !== 'string' || !expression.trim()) {
			throw new Error('evaluate needs a JavaScript expression.');
		}
		// Indirect eval, so the expression runs in the page's global scope.
		const pageEval = win.eval;
		return toJson(await pageEval(expression));
	}

	// Like snapshot()'s options, the arguments can arrive as null on Desktop.
	async function act(action: ViewerAction | null, idle?: IViewerIdleOptions | null): Promise<IViewerActOutcome> {
		if (!action || typeof action !== 'object') {
			throw new Error('An action needs a kind: click, hover, fill, select, press, scroll or wait.');
		}
		if (shinyDisconnected() && action.kind !== 'wait' && action.kind !== 'scroll') {
			throw new Error('The Shiny app in the Viewer has disconnected from its server, so the action would do nothing. Run the app again, then read the page.');
		}
		// A link or a form can take the page to another document. Report that
		// rather than wait on a page that's going away.
		let navigated = false;
		let onPageHide = () => { };
		const pageHidden = new Promise<undefined>(resolve => {
			onPageHide = () => {
				navigated = true;
				resolve(undefined);
			};
		});
		win.addEventListener('pagehide', onPageHide);
		try {
			const step = await perform(action);
			const settled = step.waited ?? await Promise.race([waitForIdle(idle), pageHidden]);
			if (navigated) {
				return { message: `${step.done} The page went to another address.`, navigated, timedOut: false };
			}
			return { message: step.check?.() ?? step.done, navigated, timedOut: settled?.timedOut ?? false };
		} finally {
			win.removeEventListener('pagehide', onPageHide);
		}
	}

	return { snapshot, waitForIdle, viewport, act, locate, dialogs, evaluate };
}
