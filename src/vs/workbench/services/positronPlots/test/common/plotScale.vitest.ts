/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { PlotRenderFormat } from '../../../languageRuntime/common/positronPlotComm.js';
import { canScalePlot, enlargeSvg, MAX_PLOT_SCALE, MIN_PLOT_SCALE, normalizePlotScale, scaledRenderSettings, stepPlotScale } from '../../common/plotScale.js';

const size = { width: 800, height: 600 };

describe('plotScale', () => {
	describe('canScalePlot', () => {
		it('scales raster and SVG renders that have a size', () => {
			expect([PlotRenderFormat.Png, PlotRenderFormat.Jpeg, PlotRenderFormat.Tiff, PlotRenderFormat.Svg]
				.map(format => canScalePlot(format, size))).toEqual([true, true, true, true]);
		});

		it('does not scale a PDF', () => {
			expect(canScalePlot(PlotRenderFormat.Pdf, size)).toBe(false);
		});

		it('does not scale a render at the intrinsic size', () => {
			expect(canScalePlot(PlotRenderFormat.Png, undefined)).toBe(false);
		});
	});

	describe('normalizePlotScale', () => {
		it.each([
			[1.5, 1.5],
			[MIN_PLOT_SCALE, MIN_PLOT_SCALE],
			[MAX_PLOT_SCALE, MAX_PLOT_SCALE],
			[undefined, 1],
			['2', 1],
			[Number.NaN, 1],
			[Number.POSITIVE_INFINITY, 1],
			[0, 1],
			[-2, 1],
			[MAX_PLOT_SCALE + 0.25, 1],
		])('normalizes %s to %s', (value, expected) => {
			expect(normalizePlotScale(value)).toBe(expected);
		});
	});

	describe('stepPlotScale', () => {
		it.each([
			[1, 1, 1.25],
			[1, -1, 0.75],
			[1.1, 1, 1.25],
			[1.1, -1, 1],
			[MAX_PLOT_SCALE, 1, MAX_PLOT_SCALE],
			[MIN_PLOT_SCALE, -1, MIN_PLOT_SCALE],
		] as const)('steps %s by %s to %s', (scale, direction, expected) => {
			expect(stepPlotScale(scale, direction)).toBe(expected);
		});
	});

	describe('scaledRenderSettings', () => {
		it('draws a raster plot on a smaller page at a larger pixel ratio', () => {
			expect(scaledRenderSettings(size, 2, PlotRenderFormat.Png, 2)).toEqual({
				size: { width: 400, height: 300 },
				pixelRatio: 4,
			});
		});

		it('rounds the smaller page to whole pixels', () => {
			expect(scaledRenderSettings({ width: 1000, height: 801 }, 1, PlotRenderFormat.Png, 1.5)).toEqual({
				size: { width: 667, height: 534 },
				pixelRatio: 1.5,
			});
		});

		it('keeps the pixel ratio of an SVG, which is enlarged afterwards', () => {
			expect(scaledRenderSettings(size, 1, PlotRenderFormat.Svg, 2)).toEqual({
				size: { width: 400, height: 300 },
				pixelRatio: 1,
			});
		});

		it.each([
			['the scale is 1', size, PlotRenderFormat.Png, 1],
			['the format is PDF', size, PlotRenderFormat.Pdf, 2],
			['there is no size', undefined, PlotRenderFormat.Png, 2],
		] as const)('changes nothing when %s', (_name, requested, format, scale) => {
			expect(scaledRenderSettings(requested, 2, format, scale)).toEqual({ size: requested, pixelRatio: 2 });
		});
	});

	describe('enlargeSvg', () => {
		it('enlarges the declared size and keeps the viewBox (matplotlib)', () => {
			const svg = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="460.8pt" height="345.6pt" viewBox="0 0 460.8 345.6" version="1.1">\n<g width="10"/></svg>';
			expect(enlargeSvg(svg, 1.5)).toBe('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="691.2pt" height="518.4pt" viewBox="0 0 460.8 345.6" version="1.1">\n<g width="10"/></svg>');
		});

		it('handles single quotes and no unit (svglite)', () => {
			const svg = `<svg xmlns='http://www.w3.org/2000/svg' class='svglite' width='720.00pt' height='576.00pt' viewBox='0 0 720.00 576.00'></svg>`;
			expect(enlargeSvg(svg, 0.5)).toContain(`width='360pt' height='288pt' viewBox='0 0 720.00 576.00'`);
		});

		it('handles unitless sizes', () => {
			expect(enlargeSvg('<svg width="100" height="50" viewBox="0 0 100 50"/>', 2)).toBe('<svg width="200" height="100" viewBox="0 0 100 50"/>');
		});

		it.each([
			['no <svg> element', '<html></html>', /no <svg> element/],
			['no viewBox', '<svg width="100" height="50"></svg>', /no viewBox/],
			['no height', '<svg width="100" viewBox="0 0 100 50"></svg>', /no numeric width and height/],
			['a percentage size', '<svg width="100%" height="100%" viewBox="0 0 100 50"></svg>', /no numeric width and height/],
		])('rejects an SVG with %s', (_name, svg, message) => {
			expect(() => enlargeSvg(svg, 2)).toThrow(message);
		});
	});
});
