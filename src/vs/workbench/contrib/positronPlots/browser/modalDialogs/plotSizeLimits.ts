/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { linkedHeight } from './aspectRatioLock.js';

/** The smallest plot size, in pixels, for each side. */
export const MIN_PLOT_SIZE = 100;

/** The largest plot size, in pixels, for each side. */
export const MAX_PLOT_SIZE = 10000;

/** The matplotlib default DPI, used to show an intrinsic size in inches as pixels. */
export const BASE_DPI = 100;

/** How long to wait after the last typed change before committing a size. */
export const TYPED_SIZE_DELAY_MS = 300;

/**
 * A unit, other than pixels, that the size editor shows sizes in, such as inches for a PDF page.
 * Sizes are still passed around as whole numbers: they count steps of 1 / stepsPerUnit.
 */
export interface PlotSizeUnit {
	/** The steps in one unit, e.g. 100 for inches to two decimal places. */
	stepsPerUnit: number;
	/** The unit's short name, such as "in". */
	label: string;
	/** The smallest size for each side, in steps. */
	min: number;
	/** The largest size for each side, in steps. */
	max: number;
}

/** Why a typed plot dimension is not valid. */
export type PlotSizeError = 'empty' | 'tooSmall' | 'tooLarge';

/**
 * Parses a typed plot dimension.
 * @param text The text in a size box.
 * @param max The largest valid value.
 * @param min The smallest valid value.
 * @param stepsPerUnit The steps in one unit of the text: 1 for pixels, 100 for inches to two decimals.
 * @returns The value in whole pixels (or steps), or undefined for empty or non-numeric text. The
 * error is set when the text is not a valid size; an out of range value is still returned.
 */
export function parsePlotDimension(text: string, max = MAX_PLOT_SIZE, min = MIN_PLOT_SIZE, stepsPerUnit = 1): { value?: number; error?: PlotSizeError } {
	const trimmed = text.trim();
	const parsed = Number(trimmed);
	if (trimmed === '' || !Number.isFinite(parsed)) {
		return { error: 'empty' };
	}
	// Pixels drop a fraction; other units round, so 8.27 in is 827 steps, not 826.
	const value = stepsPerUnit === 1 ? Math.floor(parsed) : Math.round(parsed * stepsPerUnit);
	if (value < min) {
		return { value, error: 'tooSmall' };
	}
	if (value > max) {
		return { value, error: 'tooLarge' };
	}
	return { value };
}

/**
 * Gets the largest size a drag can reach, which leaves room for the dialog around the plot.
 * @param container The size of the window or element the dialog is in.
 * @param max The largest plot size.
 * @returns The largest size, within the plot size limits.
 */
export function maxDragSize(container: { width: number; height: number }, max = MAX_PLOT_SIZE): IPlotSize {
	const clamp = (value: number) => Math.min(max, Math.max(MIN_PLOT_SIZE, value));
	return { width: clamp(container.width - 100), height: clamp(container.height - 200) };
}

/**
 * Gets the size after a drag.
 * @param start The size when the drag started.
 * @param dx The horizontal pointer movement.
 * @param dy The vertical pointer movement.
 * @param ratio The aspect ratio (width / height) to keep, or undefined to resize freely.
 * @param max The largest size the drag can reach.
 * @param min The smallest size for each side.
 * @returns The new size, in whole pixels (or steps), between min and max.
 */
export function resizeFromDrag(start: IPlotSize, dx: number, dy: number, ratio: number | undefined, max: IPlotSize, min = MIN_PLOT_SIZE): IPlotSize {
	const clampWidth = (value: number) => Math.min(max.width, Math.max(min, Math.round(value)));
	const clampHeight = (value: number) => Math.min(max.height, Math.max(min, Math.round(value)));

	let width = start.width + dx;
	let height = start.height + dy;
	if (ratio === undefined) {
		return { width: clampWidth(width), height: clampHeight(height) };
	}

	// Follow the side that changed more, relative to its size.
	if (Math.abs(dx / start.width) >= Math.abs(dy / start.height)) {
		height = width / ratio;
	} else {
		width = height * ratio;
	}

	// Each clamp re-links the other side; a ratio too extreme for the limits is clamped last.
	if (width > max.width) { width = max.width; height = width / ratio; }
	if (height > max.height) { height = max.height; width = height * ratio; }
	if (width < min) { width = min; height = width / ratio; }
	if (height < min) { height = min; width = height * ratio; }
	width = Math.round(width);
	return { width: clampWidth(width), height: clampHeight(linkedHeight(width, ratio)) };
}
