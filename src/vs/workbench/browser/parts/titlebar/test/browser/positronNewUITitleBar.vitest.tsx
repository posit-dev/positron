/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, within } from '@testing-library/react';
import { $, append } from '../../../../../../base/browser/dom.js';
import { PositronReactServices } from '../../../../../../base/browser/positronReactServices.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { CommandCenter } from '../../../../../../platform/commandCenter/common/commandCenter.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { NavigateBackwardsAction, NavigateForwardAction } from '../../../editor/editorActions.js';
// Registers the side bar toggle in the title bar menus.
import '../../../../actions/layoutActions.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { PositronTitleBarSideBarToggleMenu } from '../../../../../services/positronNewUI/common/newUIMenus.js';
import { positronCreateTitleBarControls, TitleBarNavigation } from '../../positronNewUITitleBar.js';

describe('New UI title bar controls', () => {
	beforeAll(() => {
		CommandCenter.addCommandInfo({ id: NavigateBackwardsAction.ID, title: 'Go Back' });
		CommandCenter.addCommandInfo({ id: NavigateForwardAction.ID, title: 'Go Forward' });
	});

	const ctx = createTestContainer()
		.withReactServices()
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	it('the title bar has Back and Forward', () => {
		rtl.render(<TitleBarNavigation />);

		expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Go Back', 'Go Forward']);
	});

	/** A title bar's three elements, with the app icon and menu bar that Windows and Linux add to the left before the controls. */
	function titleBar() {
		const container = document.createElement('div');
		const left = append(container, $('.titlebar-left'));
		append(left, $('a.window-appicon'));
		append(left, $('.menubar'));
		const center = append(container, $('.titlebar-center'));
		append(center, $('.window-title'));
		const right = append(container, $('.titlebar-right'));
		return { left, center, right };
	}

	beforeEach(() => {
		// PositronReactRenderer reads the services from this singleton, as the title bar does at runtime.
		PositronReactServices.services = ctx.reactServices;
	});

	const options = () => ({ instantiationService: ctx.instantiationService, onDidChangeSize: () => { } });

	it('setting on: the side bar toggle and Back and Forward go between the app icon and the menu bar, the Command Palette button in the middle, and the Views button on the right', async () => {
		const { left, center, right } = titleBar();

		ctx.disposables.add(positronCreateTitleBarControls(left, center, right, false, options(), true));
		const commandPalette = await within(center).findByRole('button', { name: /Command Palette/ });

		expect({
			left: [...left.children].map(child => child.className),
			leftControls: [...left.children[1].children].map(child => child.classList[0]),
			center: [...center.children].map(child => child.className),
			commandPalette: commandPalette.textContent,
			right: [...right.children].map(child => child.className),
		}).toEqual({
			left: ['window-appicon', 'positron-title-bar-left', 'menubar'],
			leftControls: ['positron-title-bar-side-bar-toggle', 'positron-title-bar-navigation'],
			center: ['window-title', 'positron-title-bar-command-palette-container'],
			commandPalette: 'Command Palette',
			right: ['positron-title-bar-views'],
		});
	});

	it('removes its controls when disposed', () => {
		const { left, center, right } = titleBar();

		positronCreateTitleBarControls(left, center, right, false, options(), true).dispose();

		expect([left, center, right].map(element => [...element.children].map(child => child.className))).toEqual([
			['window-appicon', 'menubar'],
			['window-title'],
			[],
		]);
	});

	/**
	 * Where the primary side bar toggle shows for the given settings: the New UI
	 * title bar's left toolbar, or the layout buttons on the right.
	 */
	function sideBarToggles(values: Record<string, string | boolean>) {
		const context = { getValue: <T,>(key: string) => ({ 'isAuxiliaryWindow': false, ...values })[key] as T };
		const shown = (menu: MenuId) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.filter(item => item.command.id === 'workbench.action.toggleSidebarVisibility' && (item.when?.evaluate(context) ?? true))
			.map(item => ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined);
		return { left: shown(PositronTitleBarSideBarToggleMenu), right: shown(MenuId.LayoutControlMenu) };
	}

	it('the side bar toggle shows on the left with the New UI on and the side bar on the left, and keeps its place otherwise', () => {
		const defaults = {
			'config.workbench.layoutControl.enabled': true,
			'config.workbench.layoutControl.type': 'both',
			'config.workbench.sideBar.location': 'left',
		};

		expect({
			newUI: sideBarToggles({ ...defaults, 'positronNewUI.enabled': true }),
			newUIOff: sideBarToggles({ ...defaults, 'positronNewUI.enabled': false }),
			sideBarOnRight: sideBarToggles({ ...defaults, 'positronNewUI.enabled': true, 'config.workbench.sideBar.location': 'right' }),
			layoutControlsOff: sideBarToggles({ ...defaults, 'positronNewUI.enabled': true, 'config.workbench.layoutControl.enabled': false }),
			layoutMenuOnly: sideBarToggles({ ...defaults, 'positronNewUI.enabled': true, 'config.workbench.layoutControl.type': 'menu' }),
		}).toEqual({
			newUI: { left: ['panel-left-off'], right: [] },
			// The New UI title bar is not built with the New UI off, so its left toolbar never shows.
			newUIOff: { left: ['panel-left-off'], right: ['panel-left-off'] },
			sideBarOnRight: { left: [], right: ['panel-right-off'] },
			layoutControlsOff: { left: [], right: [] },
			layoutMenuOnly: { left: [], right: [] },
		});
	});

	it('setting off: nothing is added to the title bar', () => {
		const { left, center, right } = titleBar();

		const controls = positronCreateTitleBarControls(left, center, right, false, options(), false);

		expect({ none: controls === Disposable.None, left: left.childElementCount, center: center.childElementCount, right: right.childElementCount }).toEqual({ none: true, left: 2, center: 1, right: 0 });
	});

	it('a floating window gets no controls', () => {
		const { left, center, right } = titleBar();

		const controls = positronCreateTitleBarControls(left, center, right, true, options(), true);

		expect({ none: controls === Disposable.None, left: left.childElementCount, center: center.childElementCount, right: right.childElementCount }).toEqual({ none: true, left: 2, center: 1, right: 0 });
	});
});
