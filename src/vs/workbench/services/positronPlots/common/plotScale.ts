/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { PlotRenderFormat } from '../../languageRuntime/common/positronPlotComm.js';
import { IPlotSize } from './sizingPolicy.js';

/**
 * A plot's scale makes its text, points, and lines larger or smaller without changing the
 * size of the image. The runtime draws the plot on a page `scale` times smaller, and the image
 * is then enlarged back to the requested size: raster formats through a larger pixel ratio,
 * SVG by enlarging its declared width and height.
 *
 * Each plot keeps its own scale in its metadata, and a new plot starts at 1x. Unlike the sizing
 * policy, a new plot does not take the last scale set: a scale suits one plot, not the next.
 */

export const DEFAULT_PLOT_SCALE = 1;
export const MIN_PLOT_SCALE = 0.25;
export const MAX_PLOT_SCALE = 4;
export const PLOT_SCALE_STEP = 0.25;

/**
 * Whether a render can be scaled. A PDF can't: its page is drawn by the runtime's own device,
 * which has no way to enlarge it. A render with no size draws at the plot's intrinsic size,
 * which scale does not apply to.
 */
export function canScalePlot(format: PlotRenderFormat, size: IPlotSize | undefined): boolean {
	return size !== undefined && format !== PlotRenderFormat.Pdf;
}

/**
 * Returns `scale` if it is a valid plot scale, or the default scale otherwise, e.g. for a
 * value restored from storage that is missing or out of range.
 */
export function normalizePlotScale(scale: unknown): number {
	if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < MIN_PLOT_SCALE || scale > MAX_PLOT_SCALE) {
		return DEFAULT_PLOT_SCALE;
	}
	return scale;
}

/**
 * Steps a scale one step up or down, onto the step grid and within the scale limits.
 */
export function stepPlotScale(scale: number, direction: 1 | -1): number {
	const steps = scale / PLOT_SCALE_STEP;
	const next = direction > 0 ? Math.floor(steps + 1e-9) + 1 : Math.ceil(steps - 1e-9) - 1;
	return Math.min(MAX_PLOT_SCALE, Math.max(MIN_PLOT_SCALE, next * PLOT_SCALE_STEP));
}

/**
 * The size the runtime draws a scaled plot at, in logical pixels: the requested size divided
 * by the scale, in whole pixels as the plot comm requires.
 */
export function scaledPlotSize(size: IPlotSize, scale: number): IPlotSize {
	if (scale === DEFAULT_PLOT_SCALE) {
		return size;
	}
	return {
		width: Math.max(1, Math.round(size.width / scale)),
		height: Math.max(1, Math.round(size.height / scale)),
	};
}

/**
 * The size and pixel ratio to send the runtime for a render at `scale`. A raster format gets a
 * pixel ratio `scale` times larger, so the image keeps (to within rounding) its pixel size. A
 * vector format keeps its pixel ratio; its declared size is enlarged afterwards by
 * {@link enlargeSvg}.
 */
export function scaledRenderSettings(
	size: IPlotSize | undefined,
	pixelRatio: number,
	format: PlotRenderFormat,
	scale: number,
): { size: IPlotSize | undefined; pixelRatio: number } {
	if (!size || scale === DEFAULT_PLOT_SCALE || !canScalePlot(format, size)) {
		return { size, pixelRatio };
	}
	return {
		size: scaledPlotSize(size, scale),
		pixelRatio: format === PlotRenderFormat.Svg ? pixelRatio : pixelRatio * scale,
	};
}

const SVG_ROOT = /<svg\b[^>]*>/;
const SIZE_ATTRIBUTE = /(\s(?:width|height)\s*=\s*)(["'])\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)\s*\2/gi;

/**
 * Enlarges an SVG's declared width and height by `scale`. Its viewBox keeps the drawing's own
 * coordinates, so everything in it is drawn `scale` times larger.
 *
 * @throws If the SVG has no root element, no viewBox, or no numeric width and height.
 */
export function enlargeSvg(svg: string, scale: number): string {
	const root = SVG_ROOT.exec(svg);
	if (!root) {
		throw new Error('Cannot scale the plot: the SVG has no <svg> element.');
	}
	const tag = root[0];
	if (!/\sviewBox\s*=/.test(tag)) {
		throw new Error('Cannot scale the plot: the SVG has no viewBox.');
	}
	let sizes = 0;
	const enlarged = tag.replace(SIZE_ATTRIBUTE, (_match, name: string, quote: string, value: string, unit: string) => {
		sizes++;
		const scaled = Math.round(Number(value) * scale * 100) / 100;
		return `${name}${quote}${scaled}${unit}${quote}`;
	});
	if (sizes !== 2) {
		throw new Error('Cannot scale the plot: the SVG has no numeric width and height.');
	}
	return svg.slice(0, root.index) + enlarged + svg.slice(root.index + tag.length);
}
