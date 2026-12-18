/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronNewUITitleBar.css';
import { $, append } from '../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../base/browser/positronReactRenderer.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { CommandCenter } from '../../../../platform/commandCenter/common/commandCenter.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ActionBarCommandButton } from '../../../../platform/positronActionBar/browser/components/actionBarCommandButton.js';
import { PositronActionBarContextProvider } from '../../../../platform/positronActionBar/browser/positronActionBarContext.js';
import { PositronTitleBarSideBarToggleMenu } from '../../../services/positronNewUI/common/newUIMenus.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { NavigateBackwardsAction, NavigateForwardAction } from '../editor/editorActions.js';
import { TitleBarCommandPalette } from './positronTitleBarCommandPalette.js';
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

/** The command the Command Palette button runs. */
const SHOW_COMMANDS_COMMAND_ID = 'workbench.action.showCommands';

/** What the title bar gives its New UI controls. */
export interface PositronTitleBarControlsOptions {
	/** Builds the side bar toggle's toolbar and reads the Command Palette's shortcut. */
	readonly instantiationService: IInstantiationService;
	/** Called when a control shows or hides, so the title bar checks again whether its toolbars fit. */
	readonly onDidChangeSize: () => void;
}

/**
 * Adds the New UI controls to the main window's title bar: the side bar
 * toggle, Back and Forward on the left, the Command Palette button in the
 * middle, and the Views button on the right. The folder name is in the left
 * column, and sessions are in the left column's list, so the window title and
 * the interpreter picker are left out. With the New UI off, or in a floating
 * window, it adds nothing.
 *
 * @param leftContent The title bar's left element. The controls go after the app icon and before the menu bar.
 * @param centerContent The title bar's middle element.
 * @param rightContent The title bar's right element. Call before the layout buttons are added, so the controls sit before them.
 * @param isAuxiliary Whether the title bar belongs to a floating window.
 * @param options What the controls need from the title bar.
 */
export function positronCreateTitleBarControls(leftContent: HTMLElement, centerContent: HTMLElement, rightContent: HTMLElement, isAuxiliary: boolean, options: PositronTitleBarControlsOptions, newUI = isNewUIEnabled()): IDisposable {
	if (!newUI || isAuxiliary) {
		return Disposable.None;
	}

	const store = new DisposableStore();

	const titleBar = leftContent.parentElement;
	titleBar?.classList.add(NEW_UI_TITLE_BAR_CLASS);
	store.add(toDisposable(() => titleBar?.classList.remove(NEW_UI_TITLE_BAR_CLASS)));

	// The side bar toggle and Back and Forward. They go first in the left element, after the
	// app icon on Windows and Linux, so the keyboard reaches them in the order they show.
	const left = $('.positron-title-bar-left');
	const appIcon = leftContent.firstElementChild?.classList.contains('window-appicon') ? leftContent.firstElementChild : undefined;
	if (appIcon) {
		appIcon.after(left);
	} else {
		leftContent.prepend(left);
	}
	store.add(toDisposable(() => left.remove()));

	const sideBarToggle = store.add(options.instantiationService.createInstance(MenuWorkbenchToolBar, append(left, $('.positron-title-bar-side-bar-toggle')), PositronTitleBarSideBarToggleMenu, {
		contextMenu: MenuId.TitleBarContext,
		hiddenItemStrategy: HiddenItemStrategy.NoHide,
		toolbarOptions: { primaryGroup: () => true },
	}));
	store.add(sideBarToggle.onDidChangeMenuItems(() => options.onDidChangeSize()));

	const navigation = append(left, $('.positron-title-bar-navigation'));
	const navigationRenderer = store.add(new PositronReactRenderer(navigation));
	navigationRenderer.render(<TitleBarNavigation />);

	// The Command Palette button.
	const commandPalette = append(centerContent, $('.positron-title-bar-command-palette-container'));
	store.add(toDisposable(() => commandPalette.remove()));
	const commandPaletteRenderer = store.add(new PositronReactRenderer(commandPalette));
	options.instantiationService.invokeFunction(accessor => {
		const keybindingService = accessor.get(IKeybindingService);
		const commandService = accessor.get(ICommandService);
		const notificationService = accessor.get(INotificationService);
		const openCommandPalette = async () => {
			try {
				await commandService.executeCommand(SHOW_COMMANDS_COMMAND_ID);
			} catch (error) {
				notificationService.error(error);
			}
		};
		const render = () => commandPaletteRenderer.render(
			<TitleBarCommandPalette
				shortcut={keybindingService.lookupKeybinding(SHOW_COMMANDS_COMMAND_ID)?.getLabel() ?? undefined}
				onOpenCommandPalette={openCommandPalette}
			/>
		);
		store.add(keybindingService.onDidUpdateKeybindings(render));
		render();
	});

	const views = append(rightContent, $('.positron-title-bar-views'));
	store.add(toDisposable(() => views.remove()));
	store.add(addPositronViewsButton(views));

	return store;
}
