/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The layout the Data Explorer picks from its own width when the adaptive layout is on.
 * - narrow: the summary only, with a button that shows the data grid instead.
 * - medium: column summary cards in a row above the data grid.
 * - wide: the summary beside the data grid.
 */
export type DataExplorerWidthClass = 'narrow' | 'medium' | 'wide';

/**
 * Below this width, in pixels, the Data Explorer is narrow.
 */
export const NARROW_WIDTH_LIMIT = 450;

/**
 * At or above this width, in pixels, the Data Explorer is wide.
 */
export const WIDE_WIDTH_LIMIT = 900;

/**
 * The width of the band, in pixels, centered on each limit, inside which the previous width class
 * is kept. A width that moves a few pixels back and forth across a limit does not flip the layout.
 */
export const WIDTH_CLASS_BAND = 16;

/**
 * Classifies a width without regard to the previous width class.
 * @param width The width, in pixels.
 * @returns The width class.
 */
function classifyWidth(width: number): DataExplorerWidthClass {
	if (width < NARROW_WIDTH_LIMIT) {
		return 'narrow';
	} else if (width < WIDE_WIDTH_LIMIT) {
		return 'medium';
	} else {
		return 'wide';
	}
}

/**
 * Picks the width class for a width.
 * @param width The width, in pixels.
 * @param previous The previous width class, or undefined if there is none yet.
 * @returns The width class, or undefined when the width is 0 and there is no previous width class.
 * A width of 0 means the Data Explorer is hidden, so it keeps the previous width class.
 */
export function getWidthClass(
	width: number,
	previous: DataExplorerWidthClass | undefined
): DataExplorerWidthClass | undefined {
	// A hidden Data Explorer measures 0. Keep the previous width class.
	if (width <= 0) {
		return previous;
	}

	// Classify the width at both edges of the band around it. If both agree, the width is not
	// inside a band.
	const halfBand = WIDTH_CLASS_BAND / 2;
	const lower = classifyWidth(width - halfBand);
	const upper = classifyWidth(width + halfBand);
	if (lower === upper) {
		return lower;
	}

	// The width is inside a band. Keep the previous width class if it is one of the two on either
	// side of the limit. Otherwise, classify the width itself.
	if (previous === lower || previous === upper) {
		return previous;
	}
	return classifyWidth(width);
}
