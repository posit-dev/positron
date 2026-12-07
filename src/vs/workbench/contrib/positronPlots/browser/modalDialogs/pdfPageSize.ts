/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntrinsicSize, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { IRenderedPlot } from '../../../../services/languageRuntime/common/positronPlotRenderQueue.js';

/**
 * The page size presets offered when saving a plot as a PDF.
 */
export type PdfPreset = 'plotPane' | 'letter' | 'legal' | 'a4' | 'a5' | 'a6' | '4x6' | '5x7' | '6x8' | 'custom';

/**
 * The orientation of a PDF page.
 */
export type PdfOrientation = 'landscape' | 'portrait';

/**
 * The page size chosen for a PDF.
 */
export interface PdfSizeChoice {
	/**
	 * The preset the size comes from.
	 */
	preset: PdfPreset;

	/**
	 * The orientation of the page.
	 */
	orientation: PdfOrientation;

	/**
	 * The width in inches. Only used by the custom preset.
	 */
	width?: number;

	/**
	 * The height in inches. Only used by the custom preset.
	 */
	height?: number;
}

/**
 * The presets in the order they are offered.
 */
export const PDF_PRESETS: readonly PdfPreset[] = ['plotPane', 'letter', 'legal', 'a4', 'a5', 'a6', '4x6', '5x7', '6x8', 'custom'];

type NamedPreset = Exclude<PdfPreset, 'plotPane' | 'custom'>;

const PORTRAIT_PRESET_SIZES: Record<NamedPreset, IPlotSize> = {
	letter: { width: 8.5, height: 11 },
	legal: { width: 8.5, height: 14 },
	a4: { width: 8.27, height: 11.69 },
	a5: { width: 5.83, height: 8.27 },
	a6: { width: 4.13, height: 5.83 },
	'4x6': { width: 4, height: 6 },
	'5x7': { width: 5, height: 7 },
	'6x8': { width: 6, height: 8 },
};

/**
 * Gets the pixels per inch a language's kernel is assumed to draw a plot at, for a kernel that
 * doesn't report it with its renders. See `plotPixelsPerInch`.
 * @param language The plot's language, e.g. 'python' or 'r'.
 * @returns 100 for Python (matplotlib's default `figure.dpi`), else 96 (Ark's default DPI).
 */
export function kernelPixelsPerInch(language: string | undefined): number {
	return language === 'python' ? 100 : 96;
}

/**
 * Gets the pixels per inch a plot was drawn at, so a pixel size can be converted to the inch
 * size the kernel drew.
 * @param lastRender The plot's last render, which carries the value its kernel reported.
 * @param language The plot's language, for a kernel that reports no value.
 * @returns The reported value if it's a positive number, else `kernelPixelsPerInch(language)`.
 */
export function plotPixelsPerInch(lastRender: IRenderedPlot | undefined, language: string | undefined): number {
	const reported = lastRender?.pixelsPerInch;
	return reported !== undefined && Number.isFinite(reported) && reported > 0 ? reported : kernelPixelsPerInch(language);
}

/**
 * The size used when no plot size is known, in inches.
 */
const FALLBACK_PANE_INCHES: IPlotSize = { width: 7, height: 5 };

/**
 * The smallest side of a PDF page, in inches.
 */
export const PDF_MIN_INCHES = 1;

/**
 * The largest side of a PDF page, in inches.
 */
export const PDF_MAX_INCHES = 100;

/**
 * Gets the portrait size of a named preset.
 * @param preset The named preset.
 * @returns The width and height in inches, with the height greater than the width.
 */
export function presetPortraitSize(preset: NamedPreset): IPlotSize {
	return { ...PORTRAIT_PRESET_SIZES[preset] };
}

/**
 * Gets a size in the requested orientation.
 * @param size The size in inches.
 * @param orientation The orientation to return the size in.
 * @returns The size, with its width and height swapped if needed to match the orientation.
 */
export function orient(size: IPlotSize, orientation: PdfOrientation): IPlotSize {
	const isLandscape = size.width >= size.height;
	const wantsLandscape = orientation === 'landscape';
	return isLandscape === wantsLandscape
		? { width: size.width, height: size.height }
		: { width: size.height, height: size.width };
}

/**
 * Gets the orientation of a size.
 * @param width The width.
 * @param height The height.
 * @param fallback The orientation to use when the width and height are equal.
 * @returns Landscape when wider than tall, portrait when taller than wide, otherwise the fallback.
 */
export function orientationOf(width: number, height: number, fallback: PdfOrientation): PdfOrientation {
	if (width > height) {
		return 'landscape';
	}
	if (height > width) {
		return 'portrait';
	}
	return fallback;
}

/**
 * Rounds a size in inches to two decimal places.
 * @param value The value in inches.
 * @returns The value rounded to two decimal places.
 */
export function roundInches(value: number): number {
	return Math.round(value * 100) / 100;
}

/**
 * Gets the size of the Plot Pane preset in inches.
 * @param paneSize The Plot Pane size in pixels, if known.
 * @param intrinsic The plot's intrinsic size, if known.
 * @param pixelsPerInch The pixels per inch the plot's kernel draws at; see `kernelPixelsPerInch`.
 * @returns The pane size in inches, or the intrinsic size in inches, or the intrinsic size
 * in pixels converted to inches, or 7 x 5 inches when none of these is known. A size over
 * PDF_MAX_INCHES is scaled down to fit, keeping its shape; one still under PDF_MIN_INCHES
 * falls back to 7 x 5 inches.
 */
export function plotPaneInches(paneSize: IPlotSize | undefined, intrinsic: IntrinsicSize | undefined, pixelsPerInch: number): IPlotSize {
	const inches = unlimitedPlotPaneInches(paneSize, intrinsic, pixelsPerInch);
	if (!inches) {
		return { ...FALLBACK_PANE_INCHES };
	}
	const scale = Math.min(1, PDF_MAX_INCHES / inches.width, PDF_MAX_INCHES / inches.height);
	const fitted = { width: roundInches(inches.width * scale), height: roundInches(inches.height * scale) };
	return fitted.width >= PDF_MIN_INCHES && fitted.height >= PDF_MIN_INCHES ? fitted : { ...FALLBACK_PANE_INCHES };
}

/**
 * Gets the size of the Plot Pane preset in inches, before the page limits are applied.
 * @returns The size in inches, or undefined when no size is known.
 */
function unlimitedPlotPaneInches(paneSize: IPlotSize | undefined, intrinsic: IntrinsicSize | undefined, pixelsPerInch: number): IPlotSize | undefined {
	if (paneSize) {
		return {
			width: roundInches(paneSize.width / pixelsPerInch),
			height: roundInches(paneSize.height / pixelsPerInch),
		};
	}
	if (intrinsic?.unit === PlotUnit.Inches) {
		return { width: intrinsic.width, height: intrinsic.height };
	}
	if (intrinsic) {
		return {
			width: roundInches(intrinsic.width / pixelsPerInch),
			height: roundInches(intrinsic.height / pixelsPerInch),
		};
	}
	return undefined;
}

/**
 * Resolves a PDF page choice to its size in inches.
 * @param choice The chosen preset, orientation and, for custom, width and height.
 * @param paneInches The Plot Pane size in inches, used by the Plot Pane preset and as the
 * custom fallback.
 * @returns The page size in inches. Presets are oriented as chosen; custom sizes are used as given.
 */
export function resolvePdfSize(choice: PdfSizeChoice, paneInches: IPlotSize): IPlotSize {
	switch (choice.preset) {
		case 'plotPane':
			return orient(paneInches, choice.orientation);
		case 'custom':
			return {
				width: choice.width ?? paneInches.width,
				height: choice.height ?? paneInches.height,
			};
		default:
			return orient(presetPortraitSize(choice.preset), choice.orientation);
	}
}
