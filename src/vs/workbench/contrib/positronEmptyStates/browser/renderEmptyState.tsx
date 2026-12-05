/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { PositronReactRenderer } from '../../../../base/browser/positronReactRenderer.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { PositronEmptyState } from './components/positronEmptyState.js';
import { EmptyStateController } from './emptyStateController.js';

/** Draws the work mode empty state into a container with React. */
export function renderEmptyState(container: HTMLElement, controller: EmptyStateController): IDisposable {
	const renderer = new PositronReactRenderer(container);
	renderer.render(<PositronEmptyState controller={controller} />);
	return renderer;
}
