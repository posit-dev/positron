/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, getWindow, isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { ActionBar, ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { IBaseActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { IAction, toAction } from '../../../../../base/common/actions.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IColorTheme, IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { getMenuBarVisibility, MenuSettings } from '../../../../../platform/window/common/window.js';
import { ACCOUNTS_ACTIVITY_ID, GLOBAL_ACTIVITY_ID } from '../../../../common/activity.js';
import { ACTIVITY_BAR_BADGE_BACKGROUND, ACTIVITY_BAR_BADGE_FOREGROUND } from '../../../../common/theme.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { ICodexAccountService } from '../../../../services/agentHost/browser/codexAccountService.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { AccountsActivityActionViewItem, GlobalActivityActionViewItem } from '../../globalCompositeBar.js';
import { CustomMenubarControl } from '../../titlebar/menubarControl.js';

/** The height of the Manage and Accounts row, in pixels. Keep in sync with workModesSidebar.css. */
export const FOOTER_ROW_HEIGHT = 35;

/**
 * The footer is at the bottom of the window, so its menus open upward. The
 * context view puts a menu above its anchor when there is no room below.
 */
const MENU_ALIGNMENT = () => ({ anchorAlignment: AnchorAlignment.LEFT, anchorAxisAlignment: AnchorAxisAlignment.VERTICAL });

const HOVER_OPTIONS = { position: () => HoverPosition.ABOVE };

function badgeColors(options: IBaseActionViewItemOptions) {
	return {
		...options,
		colors: (theme: IColorTheme) => ({
			badgeBackground: theme.getColor(ACTIVITY_BAR_BADGE_BACKGROUND),
			badgeForeground: theme.getColor(ACTIVITY_BAR_BADGE_FOREGROUND),
		}),
		hoverOptions: HOVER_OPTIONS,
		compact: true,
	};
}

/**
 * Whether the footer row shows Accounts. A key of its own, so hiding Accounts
 * here leaves the activity bar and title bar as they were.
 */
export const WORK_MODES_ACCOUNTS_VISIBILITY_KEY = 'positron.workModes.showAccounts';

export function isWorkModesAccountsVisible(storageService: IStorageService): boolean {
	return storageService.getBoolean(WORK_MODES_ACCOUNTS_VISIBILITY_KEY, StorageScope.PROFILE, true);
}

function setAccountsVisible(storageService: IStorageService, visible: boolean): void {
	storageService.store(WORK_MODES_ACCOUNTS_VISIBILITY_KEY, visible, StorageScope.PROFILE, StorageTarget.USER);
}

/** The right-click menu of both buttons. Matches the one the title bar shows. */
export function contextMenuActions(storageService: IStorageService, isAccount: boolean): IAction[] {
	const actions: IAction[] = [];
	if (isAccount) {
		actions.push(toAction({ id: 'hideAccounts', label: localize('positron.workModes.hideAccounts', "Hide Accounts"), run: () => setAccountsVisible(storageService, false) }));
	} else {
		actions.push(toAction({
			id: 'toggle.hideAccounts',
			label: localize('positron.workModes.accounts', "Accounts"),
			checked: isWorkModesAccountsVisible(storageService),
			run: () => setAccountsVisible(storageService, !isWorkModesAccountsVisible(storageService)),
		}));
	}
	return actions;
}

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

/** Manage: the gear and the current profile's name. Its menu opens upward. */
class WorkModesManageViewItem extends GlobalActivityActionViewItem {

	private readonly _keyboardMenu = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		options: IBaseActionViewItemOptions,
		@IUserDataProfileService private readonly _userDataProfileService: IUserDataProfileService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IMenuService menuService: IMenuService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IActivityService activityService: IActivityService,
		@IStorageService storageService: IStorageService,
	) {
		super(() => contextMenuActions(storageService, false), badgeColors(options), MENU_ALIGNMENT, _userDataProfileService, themeService, hoverService, menuService, contextMenuService, contextKeyService, configurationService, environmentService, keybindingService, instantiationService, activityService);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('positron-work-modes-manage');

		// The title already says the profile's name to a screen reader.
		const name = append(container, $('span.positron-work-modes-profile-name'));
		name.setAttribute('aria-hidden', 'true');
		const update = () => name.textContent = this._userDataProfileService.currentProfile.name;
		update();
		this._register(this._userDataProfileService.onDidChangeCurrentProfile(update));

		this._keyboardMenu.value = openContextMenuFromKeyboard(container);
	}
}

/** Accounts: the account icon. Its menu opens upward. */
class WorkModesAccountsViewItem extends AccountsActivityActionViewItem {

	private readonly _keyboardMenu = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		options: IBaseActionViewItemOptions,
		@IThemeService themeService: IThemeService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IHoverService hoverService: IHoverService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IMenuService menuService: IMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAuthenticationService authenticationService: IAuthenticationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IProductService productService: IProductService,
		@IConfigurationService configurationService: IConfigurationService,
		@IKeybindingService keybindingService: IKeybindingService,
		@ISecretStorageService secretStorageService: ISecretStorageService,
		@IStorageService storageService: IStorageService,
		@ILogService logService: ILogService,
		@IActivityService activityService: IActivityService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService commandService: ICommandService,
		@ICodexAccountService codexAccountService: ICodexAccountService,
		@IDefaultAccountService defaultAccountService: IDefaultAccountService,
	) {
		super(() => contextMenuActions(storageService, true), badgeColors(options), MENU_ALIGNMENT, actions => actions, themeService, lifecycleService, hoverService, contextMenuService, menuService, contextKeyService, authenticationService, environmentService, productService, configurationService, keybindingService, secretStorageService, logService, activityService, instantiationService, commandService, codexAccountService, defaultAccountService);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this._keyboardMenu.value = openContextMenuFromKeyboard(container);
	}
}

/**
 * The row at the bottom of the left column: the app menu (only with the
 * `compact` menu bar), Manage with the profile name, and Accounts. The
 * activity bar draws these on main. Work modes hide the activity bar.
 */
export class WorkModesFooterRow extends Disposable {

	readonly element: HTMLElement = $('.positron-work-modes-footer-row');

	private readonly _menubarContainer: HTMLElement;
	private readonly _menubar = this._register(new MutableDisposable<CustomMenubarControl>());
	private readonly _actionBar: ActionBar;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IUserDataProfileService userDataProfileService: IUserDataProfileService,
	) {
		super();

		this._menubarContainer = append(this.element, $('.positron-work-modes-menubar'));
		this.updateMenubar();
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(MenuSettings.MenuBarVisibility)) {
				this.updateMenubar();
			}
		}));

		this._actionBar = this._register(new ActionBar(append(this.element, $('.positron-work-modes-global-actions')), {
			orientation: ActionsOrientation.HORIZONTAL,
			ariaLabel: localize('positron.workModes.footerRow', "Manage and Accounts"),
			actionViewItemProvider: (action, options) => {
				if (action.id === GLOBAL_ACTIVITY_ID) {
					return this._instantiationService.createInstance(WorkModesManageViewItem, options);
				}
				if (action.id === ACCOUNTS_ACTIVITY_ID) {
					return this._instantiationService.createInstance(WorkModesAccountsViewItem, options);
				}
				return undefined;
			},
		}));
		this.updateActions();

		// Hide Accounts writes this key. A profile switch changes its value too.
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, WORK_MODES_ACCOUNTS_VISIBILITY_KEY, this._store)(() => this.updateActions()));
		this._register(userDataProfileService.onDidChangeCurrentProfile(() => this.updateActions()));
	}

	/** Draws Manage, and Accounts unless the user hid it. */
	private updateActions(): void {
		const accountsVisible = isWorkModesAccountsVisible(this._storageService);
		const shownIds = this._actionBar.viewItems.map(item => item.action?.id);
		const wantedIds = accountsVisible ? [GLOBAL_ACTIVITY_ID, ACCOUNTS_ACTIVITY_ID] : [GLOBAL_ACTIVITY_ID];
		if (shownIds.length === wantedIds.length && shownIds.every((id, index) => id === wantedIds[index])) {
			return;
		}

		// Hiding Accounts removes the button that had focus. Move focus to Manage.
		const hadFocus = isAncestorOfActiveElement(this.element);
		this._actionBar.clear();
		this._actionBar.push(wantedIds.map(id => toAction({ id, label: '', run: () => { } })), { icon: true, label: false });
		if (hadFocus) {
			this._actionBar.focus(0);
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
