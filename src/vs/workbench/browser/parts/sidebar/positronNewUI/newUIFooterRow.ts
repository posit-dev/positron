/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, getWindow, isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { ActionBar, ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { BaseActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { toAction } from '../../../../../base/common/actions.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { getMenuBarVisibility, MenuSettings } from '../../../../../platform/window/common/window.js';
import { ACCOUNTS_ACTIVITY_ID, GLOBAL_ACTIVITY_ID } from '../../../../common/activity.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { IPositronSimpleActivityOptions, isAccountsActionVisible, SimpleAccountActivityActionViewItem, SimpleGlobalActivityActionViewItem } from '../../globalCompositeBar.js';
import { CustomMenubarControl } from '../../titlebar/menubarControl.js';
import { newUIStorageKey } from '../../../../services/positronNewUI/common/newUIStorageKeys.js';

/** The height of the Manage and Accounts row, in pixels. Keep in sync with newUISidebar.css. */
export const FOOTER_ROW_HEIGHT = 35;

/**
 * The footer is at the bottom of the window, so its menus open upward. The
 * context view puts a menu above its anchor when there is no room below.
 */
const MENU_ALIGNMENT = () => ({ anchorAlignment: AnchorAlignment.LEFT, anchorAxisAlignment: AnchorAxisAlignment.VERTICAL });

const HOVER_OPTIONS = { position: () => HoverPosition.ABOVE };

/**
 * Whether the footer row shows Accounts. A key of its own, so hiding Accounts
 * here leaves the activity bar and title bar as they were.
 */
export const NEW_UI_ACCOUNTS_VISIBILITY_KEY = newUIStorageKey('activity.showAccounts');

export function isNewUIAccountsVisible(storageService: IStorageService): boolean {
	return isAccountsActionVisible(storageService, NEW_UI_ACCOUNTS_VISIBILITY_KEY);
}

/** Manage and Accounts are the title bar's buttons, with the footer's own key and menus that open upward. */
const SIMPLE_ACTIVITY_OPTIONS: IPositronSimpleActivityOptions = {
	accountsVisibilityKey: NEW_UI_ACCOUNTS_VISIBILITY_KEY,
	contextMenuAlignment: MENU_ALIGNMENT,
};

/**
 * Opens an item's right-click menu with Shift+F10 on macOS, which does not
 * fire `contextmenu` for that key. Windows and Linux fire it themselves.
 */
function openContextMenuFromKeyboard(container: HTMLElement): DisposableStore {
	const store = new DisposableStore();
	if (!isMacintosh) {
		return store;
	}
	store.add(addDisposableListener(container, EventType.KEY_DOWN, (e: KeyboardEvent) => {
		const event = new StandardKeyboardEvent(e);
		if (event.equals(KeyMod.Shift | KeyCode.F10) || event.equals(KeyCode.ContextMenu)) {
			event.preventDefault();
			event.stopPropagation();
			const rect = container.getBoundingClientRect();
			container.dispatchEvent(new (getWindow(container).MouseEvent)('contextmenu', {
				bubbles: true,
				cancelable: true,
				clientX: rect.left,
				clientY: rect.top,
			}));
		}
	}));
	return store;
}

/**
 * Opens the Setup menu above the Setup button.
 * @param anchor The Setup button.
 * @param onClose To call when the menu closes, with or without a pick.
 */
export type OpenSetupMenu = (anchor: HTMLElement, onClose: () => void) => void;

/**
 * The row at the bottom of the left column: Setup, the app menu (only with
 * the `compact` menu bar), Manage, and Accounts. The activity bar draws the
 * last three on main. The New UI hides the activity bar.
 */
export class NewUIFooterRow extends Disposable {

	readonly element: HTMLElement = $('.positron-new-ui-footer-row');

	private readonly _menubarContainer: HTMLElement;
	private readonly _menubar = this._register(new MutableDisposable<CustomMenubarControl>());
	private readonly _actionBar: ActionBar;
	private readonly _manageDecorations = this._register(new MutableDisposable<DisposableStore>());

	/**
	 * @param openSetupMenu Opens the Setup menu.
	 */
	constructor(
		openSetupMenu: OpenSetupMenu,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IUserDataProfileService private readonly _userDataProfileService: IUserDataProfileService,
	) {
		super();

		// Setup opens a menu, so it says so and whether the menu is open.
		const setupButton = append(this.element, $('button.positron-new-ui-setup-button'));
		setupButton.setAttribute('aria-haspopup', 'menu');
		setupButton.setAttribute('aria-expanded', 'false');
		append(setupButton, $('span.codicon.codicon-wrench')).setAttribute('aria-hidden', 'true');
		append(setupButton, $('span')).textContent = localize('positron.newUI.setup', "Setup");
		this._register(addDisposableListener(setupButton, EventType.CLICK, () => {
			setupButton.setAttribute('aria-expanded', 'true');
			openSetupMenu(setupButton, () => setupButton.setAttribute('aria-expanded', 'false'));
		}));

		// menubar.css positions the open menu with `.menubar` rules. Without
		// the class, the menu is laid out inside this row instead of over the window.
		this._menubarContainer = append(this.element, $('.positron-new-ui-menubar.menubar'));
		this.updateMenubar();
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(MenuSettings.MenuBarVisibility)) {
				this.updateMenubar();
			}
		}));

		this._actionBar = this._register(new ActionBar(append(this.element, $('.positron-new-ui-global-actions')), {
			orientation: ActionsOrientation.HORIZONTAL,
			ariaLabel: localize('positron.newUI.footerRow', "Manage and Accounts"),
			actionViewItemProvider: (action, options) => {
				if (action.id === GLOBAL_ACTIVITY_ID) {
					return this._instantiationService.createInstance(SimpleGlobalActivityActionViewItem, HOVER_OPTIONS, options, SIMPLE_ACTIVITY_OPTIONS);
				}
				if (action.id === ACCOUNTS_ACTIVITY_ID) {
					return this._instantiationService.createInstance(SimpleAccountActivityActionViewItem, HOVER_OPTIONS, options, SIMPLE_ACTIVITY_OPTIONS);
				}
				return undefined;
			},
		}));
		this.updateActions();

		// Hide Accounts writes this key. A profile switch changes its value too.
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, NEW_UI_ACCOUNTS_VISIBILITY_KEY, this._store)(() => this.updateActions()));
		this._register(this._userDataProfileService.onDidChangeCurrentProfile(() => this.updateActions()));
	}

	/** Draws Manage, and Accounts unless the user hid it. */
	private updateActions(): void {
		const accountsVisible = isNewUIAccountsVisible(this._storageService);
		const shownIds = this._actionBar.viewItems.map(item => item.action?.id);
		const wantedIds = accountsVisible ? [GLOBAL_ACTIVITY_ID, ACCOUNTS_ACTIVITY_ID] : [GLOBAL_ACTIVITY_ID];
		if (shownIds.length === wantedIds.length && shownIds.every((id, index) => id === wantedIds[index])) {
			return;
		}

		// Hiding Accounts removes the button that had focus. Move focus to Manage.
		const hadFocus = isAncestorOfActiveElement(this.element);
		this._actionBar.clear();
		this._actionBar.push(wantedIds.map(id => toAction({ id, label: '', run: () => { } })), { icon: true, label: false });
		this.decorateButtons();
		if (hadFocus) {
			this._actionBar.focus(0);
		}
	}

	/** Opens each button's right-click menu from the keyboard on macOS. */
	private decorateButtons(): void {
		const store = new DisposableStore();
		this._manageDecorations.value = store;
		for (const item of this._actionBar.viewItems) {
			const container = item instanceof BaseActionViewItem ? item.element : undefined;
			if (!container) {
				continue;
			}
			store.add(openContextMenuFromKeyboard(container));
			if (item.action?.id === GLOBAL_ACTIVITY_ID) {
				container.classList.add('positron-new-ui-manage');
			}
		}
	}

	/** Shows the app menu button while the menu bar is `compact`, as the activity bar does. */
	private updateMenubar(): void {
		if (getMenuBarVisibility(this._configurationService) === 'compact') {
			if (!this._menubar.value) {
				this._menubar.value = this._instantiationService.createInstance(CustomMenubarControl);
				this._menubar.value.create(this._menubarContainer);
			}
		} else {
			this._menubar.value = undefined;
			this._menubarContainer.replaceChildren();
		}
	}
}
