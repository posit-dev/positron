/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';

/**
 * The quality a resized JPEG is encoded at. It is higher than the runtimes' default of 75
 * (matplotlib and R's `jpeg()`), so that the resize adds little loss to an image that has some.
 */
const JPEG_QUALITY = 0.95;

/**
 * Whether {@link resizeRasterImage} can resize an image of this format. The browser can't
 * decode or encode TIFF, and vector formats have no pixel size.
 */
export function canResizeRasterImage(format: PlotRenderFormat): boolean {
	return format === PlotRenderFormat.Png || format === PlotRenderFormat.Jpeg;
}

/**
 * Resizes a PNG or JPEG data URI to an exact pixel size, or returns it unchanged if it already
 * has that size. A scaled plot is drawn on a page in whole pixels (see `scaledPlotSize`), so
 * its image can be a pixel or two off the size asked for.
 *
 * @throws If the image can't be decoded or drawn.
 */
export async function resizeRasterImage(uri: string, pixels: IPlotSize, targetWindow: Window): Promise<string> {
	const image = targetWindow.document.createElement('img');
	image.src = uri;
	try {
		await image.decode();
	} catch {
		throw new Error(`Cannot resize the plot image to ${pixels.width} x ${pixels.height}: the image could not be decoded.`);
	}
	if (image.naturalWidth === pixels.width && image.naturalHeight === pixels.height) {
		return uri;
	}
	const canvas = targetWindow.document.createElement('canvas');
	canvas.width = pixels.width;
	canvas.height = pixels.height;
	const context = canvas.getContext('2d');
	if (!context) {
		throw new Error(`Cannot resize the plot image to ${pixels.width} x ${pixels.height}: no 2D canvas.`);
	}
	context.imageSmoothingQuality = 'high';
	context.drawImage(image, 0, 0, pixels.width, pixels.height);
	const mimeType = uri.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png';
	return canvas.toDataURL(mimeType, JPEG_QUALITY);
}
