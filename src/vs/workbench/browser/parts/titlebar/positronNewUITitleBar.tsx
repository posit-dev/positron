/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronNewUITitleBar.css';
import { $, append } from '../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../base/browser/positronReactRenderer.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { CommandCenter } from '../../../../platform/commandCenter/common/commandCenter.js';
import { ActionBarCommandButton } from '../../../../platform/positronActionBar/browser/components/actionBarCommandButton.js';
import { PositronActionBarContextProvider } from '../../../../platform/positronActionBar/browser/positronActionBarContext.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { NavigateBackwardsAction, NavigateForwardAction } from '../editor/editorActions.js';
import { TopActionBarSessionPicker } from '../positronTopActionBar/components/topActionBarSessionPicker.js';
import { addPositronViewsButton } from './positronViewsMenu.js';

/** The class the title bar gets while it holds the New UI controls. */
const NEW_UI_TITLE_BAR_CLASS = 'positron-new-ui-title-bar';

/** Back and Forward, on the left of the title bar. */
export const TitleBarNavigation = () => (
	<PositronActionBarContextProvider>
		<ActionBarCommandButton
			ariaLabel={CommandCenter.title(NavigateBackwardsAction.ID)}
			commandId={NavigateBackwardsAction.ID}
			icon={ThemeIcon.fromId('chevron-left')}
		/>
		<ActionBarCommandButton
			ariaLabel={CommandCenter.title(NavigateForwardAction.ID)}
			commandId={NavigateForwardAction.ID}
			icon={ThemeIcon.fromId('chevron-right')}
		/>
	</PositronActionBarContextProvider>
);

/** The interpreter picker, on the right of the title bar. */
export const TitleBarSessionPicker = () => (
	<PositronActionBarContextProvider>
		<TopActionBarSessionPicker />
	</PositronActionBarContextProvider>
);

/**
 * Adds the New UI controls to the main window's title bar: Back and Forward on
 * the left, and the interpreter picker and the Views button on the right. The
 * folder name is in the left column, so the window title is hidden. With the
 * New UI off, or in a floating window, it adds nothing.
 *
 * @param leftContent The title bar's left element.
 * @param rightContent The title bar's right element. Call before the layout buttons are added, so the controls sit before them.
 * @param isAuxiliary Whether the title bar belongs to a floating window.
 */
export function positronCreateTitleBarControls(leftContent: HTMLElement, rightContent: HTMLElement, isAuxiliary: boolean, newUI = isNewUIEnabled()): IDisposable {
	if (!newUI || isAuxiliary) {
		return Disposable.None;
	}

	const store = new DisposableStore();

	const titleBar = leftContent.parentElement;
	titleBar?.classList.add(NEW_UI_TITLE_BAR_CLASS);
	store.add(toDisposable(() => titleBar?.classList.remove(NEW_UI_TITLE_BAR_CLASS)));

	const navigation = append(leftContent, $('.positron-title-bar-navigation'));
	const navigationRenderer = store.add(new PositronReactRenderer(navigation));
	navigationRenderer.render(<TitleBarNavigation />);

	const sessionPicker = append(rightContent, $('.positron-title-bar-session-picker'));
	const sessionPickerRenderer = store.add(new PositronReactRenderer(sessionPicker));
	sessionPickerRenderer.render(<TitleBarSessionPicker />);

	store.add(addPositronViewsButton(append(rightContent, $('.positron-title-bar-views'))));

	return store;
}
