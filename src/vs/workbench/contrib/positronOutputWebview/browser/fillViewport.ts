/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Head content for a fixed-size webview, such as the Plots pane, so Vega charts with
 * `height: "container"` fill it instead of collapsing to zero (#4892).
 *
 * - Height: Vega marks these charts `fit-y`, on `.vega-embed` or, when the actions
 *   menu shows, on `.chart-wrapper`, which Vega's own CSS sizes. Only the elements
 *   above the chart get a height.
 * - Stacked controls: Altair's snippet makes `.vega-embed` a flex row, keyed on the
 *   chart id, so overriding it needs !important. Without the actions menu the
 *   controls are its direct child and would sit beside the chart at its full height.
 * - Block marks: an inline chart sits on the text baseline and overflows by a few
 *   pixels; the scrollbar that adds takes width from the chart.
 * - Actions button: Altair keeps it in the layout, but it is added after Vega first
 *   measures, so the chart width changed between draws. Taking it out of the layout
 *   puts it in the padding Vega reserves for it, as Vega's own CSS does. Altair's
 *   rule is keyed on the chart id, so overriding it needs !important.
 * - Clip: after the pane shrinks, the old chart overflows until Vega redraws, and
 *   Vega measures the scrollbars that adds. Only charts sized to the pane both
 *   ways: a fixed width or height can exceed the pane and must scroll. Charts with
 *   input controls are left alone, since the controls sit below the chart in the
 *   same box.
 * - Input controls: Vega sizes the chart to its container's clientHeight and puts
 *   the controls (`.vega-bindings`, empty when there are none) inside that same
 *   container, so CSS alone gives the chart the whole pane and pushes the controls
 *   out of view (#17458). The script shrinks the container by the controls' height
 *   and fires a window resize, the only event on which Vega measures the container
 *   again. A no-op animation on the controls signals when they appear, so other
 *   outputs run no code. The chart keeps a minimum height, so a short pane scrolls
 *   instead of hiding the chart.
 */
export const FILL_VIEWPORT_HEAD = `
<style>
	:has(.vega-embed.fit-y, .chart-wrapper.fit-y),
	.vega-embed.fit-y {
		height: 100%;
	}
	.fit-y > .marks {
		display: block;
	}
	.vega-embed.fit-y {
		display: block !important;
	}
	.fit-x.fit-y:has(> .marks):not(:has(> .vega-bindings:not(:empty))) {
		overflow: hidden;
	}
	.vega-embed:has(> .chart-wrapper.fit-x) > details {
		position: absolute !important;
		top: 0;
		right: 0;
	}
	.fit-y > .vega-bindings:not(:empty) {
		animation: positron-vega-bindings 1ms;
	}
	@keyframes positron-vega-bindings {
		from { opacity: 0.99; }
		to { opacity: 1; }
	}
</style>
<script>
	document.addEventListener('animationstart', event => {
		if (event.animationName !== 'positron-vega-bindings') {
			return;
		}
		const bindings = event.target;
		const chart = bindings.parentElement;
		new ResizeObserver(() => {
			const style = getComputedStyle(bindings);
			const height = bindings.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
			chart.style.height = 'max(150px, 100% - ' + height + 'px)';
			window.dispatchEvent(new Event('resize'));
		}).observe(bindings);
	});
</script>`;
