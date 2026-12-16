/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { positronRightColumnGroups } from '../../../services/positronNewUI/browser/newUIRightColumnGroups.js';
import { AbstractProgressScope, ScopedProgressIndicator } from '../../../services/progress/browser/progressIndicator.js';

/** Counts a view group as active while it is on screen in a right column tab group. */
class PositronRightColumnProgressScope extends AbstractProgressScope {
	constructor(viewGroupId: string) {
		super(viewGroupId, positronRightColumnGroups.isVisible(viewGroupId));
		this._register(positronRightColumnGroups.onDidChangeVisibility(e => {
			if (e.visible) {
				this.onScopeOpened(e.groupId);
			} else {
				this.onScopeClosed(e.groupId);
			}
		}));
	}
}

/**
 * Makes the progress bar of a view group in the right column's tab groups. Several
 * groups are on screen at once, so each view group has a bar of its own, at the top
 * of its content, instead of sharing the right column's one bar.
 * @param disposables Disposes the bar with the view group.
 * @returns The indicator the view group reports its progress to, and the bar's element.
 */
export function createPositronRightColumnProgress(viewGroupId: string, disposables: DisposableStore): { readonly indicator: ScopedProgressIndicator; readonly element: HTMLElement } {
	const element = $('.positron-rc-progress');
	const progressBar = disposables.add(new ProgressBar(element, defaultProgressBarStyles));
	progressBar.hide();
	const scope = disposables.add(new PositronRightColumnProgressScope(viewGroupId));
	const indicator = disposables.add(new ScopedProgressIndicator(progressBar, scope));
	return { indicator, element };
}
