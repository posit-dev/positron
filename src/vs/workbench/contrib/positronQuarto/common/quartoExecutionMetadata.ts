/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { QuartoFigureDefaults } from './quartoTypes.js';

/** Figure size fields the kernels read as finite numbers (inches). */
const FIGURE_SIZE_KEYS = ['fig-width', 'fig-height'] as const;

/**
 * Merges the execution metadata sent with a Quarto cell. Later parts win, per
 * key: editor layout < frontmatter figure defaults < metadata passed by an
 * extension < the cell's own options. After the merge, a `fig-width` or
 * `fig-height` that isn't a finite number is removed, so the kernel falls back
 * to its own default rather than rejecting the request; a less specific value
 * doesn't show through.
 *
 * @returns The merged metadata, or undefined when there is nothing to send.
 */
export function mergeExecutionMetadata(parts: {
	/** Editor layout metadata; typed as `object` so an interface such as `EditorLayoutMetadata` fits. */
	layout?: object;
	figureDefaults?: QuartoFigureDefaults;
	external?: Record<string, unknown>;
	cell?: Record<string, unknown>;
}): Record<string, unknown> | undefined {
	const merged: Record<string, unknown> = {
		...parts.layout,
		...parts.figureDefaults,
		...parts.external,
		...parts.cell,
	};
	for (const key of FIGURE_SIZE_KEYS) {
		if (key in merged) {
			const value = merged[key];
			if (typeof value !== 'number' || !Number.isFinite(value)) {
				delete merged[key];
			}
		}
	}
	return Object.keys(merged).length > 0 ? merged : undefined;
}
