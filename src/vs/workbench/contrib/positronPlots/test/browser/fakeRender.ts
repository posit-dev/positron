/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../../base/common/async.js';
import { IOneTimeRender, IRenderedPlot } from '../../../../services/languageRuntime/common/positronPlotRenderQueue.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';

/**
 * A one-time render that tests settle by hand. `cancel` is passed in because the main build, which
 * has no Vitest globals, compiles this file; it does not reject, so a later result tests the ignore.
 */
export class FakeRender implements IOneTimeRender {
	readonly result = new DeferredPromise<IRenderedPlot>();
	readonly startedDeferred = new DeferredPromise<void>();
	constructor(readonly cancel: () => void) { }
	get promise() { return this.result.p; }
	get started() { return this.startedDeferred.p; }
}

export const rendered = (size: IPlotSize, uri: string): IRenderedPlot => ({ size, pixel_ratio: 1, uri, renderTimeMs: 0 });

export const plot = (width: number, height: number): IRenderedPlot => rendered({ width, height }, `u${width}`);
