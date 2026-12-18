/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Event } from '../../../../../../../base/common/event.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { createTestContainer } from '../../../../../../../test/vitest/positronTestContainer.js';
import { IActivityService } from '../../../../../../services/activity/common/activity.js';
import { AccountsActivityActionViewItem, isAccountsActionVisible, simpleActivityContextMenuActions } from '../../../../globalCompositeBar.js';
import { isNewUIAccountsVisible, NEW_UI_ACCOUNTS_VISIBILITY_KEY, NewUIFooterRow, OpenSetupMenu } from '../../newUIFooterRow.js';

describe('New UI footer row', () => {
	let storageService: InMemoryStorageService;

	beforeEach(() => {
		storageService = new InMemoryStorageService();
		return () => storageService.dispose();
	});

	/** Runs a menu item of the footer's buttons, or of the title bar's when the key is undefined. */
	function runAction(isAccount: boolean, id: string, key: string | undefined): void {
		const action = simpleActivityContextMenuActions(storageService, isAccount, key).find(a => a.id === id);
		action?.run();
	}

	it('hides Accounts in the footer without hiding it in the activity bar', () => {
		runAction(true, 'hideAccounts', NEW_UI_ACCOUNTS_VISIBILITY_KEY);

		expect({
			footer: isNewUIAccountsVisible(storageService),
			activityBar: isAccountsActionVisible(storageService),
			upstreamKey: storageService.get(AccountsActivityActionViewItem.ACCOUNTS_VISIBILITY_PREFERENCE_KEY, StorageScope.PROFILE),
		}).toEqual({ footer: false, activityBar: true, upstreamKey: undefined });
	});

	it('shows Accounts again from the Manage menu toggle', () => {
		storageService.store(NEW_UI_ACCOUNTS_VISIBILITY_KEY, false, StorageScope.PROFILE, StorageTarget.USER);
		runAction(false, 'toggle.hideAccounts', NEW_UI_ACCOUNTS_VISIBILITY_KEY);

		expect(isNewUIAccountsVisible(storageService)).toBe(true);
	});

	it('shows the same menu items as the title bar', () => {
		const ids = (key?: string) => simpleActivityContextMenuActions(storageService, true, key).map(action => action.id);

		expect(ids(NEW_UI_ACCOUNTS_VISIBILITY_KEY)).toEqual(ids());
	});

	it('leaves the footer as it was when the title bar hides Accounts', () => {
		runAction(true, 'hideAccounts', undefined);

		expect({
			footer: isNewUIAccountsVisible(storageService),
			activityBar: isAccountsActionVisible(storageService),
		}).toEqual({ footer: true, activityBar: false });
	});
});

describe('New UI footer row element', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IActivityService, { onDidChangeActivity: Event.None, getActivity: () => [] })
		.build();

	/** Draws the row in the page. Accounts is hidden so the test needs no authentication services. */
	function createRow(openSetupMenu: OpenSetupMenu): NewUIFooterRow {
		ctx.get(IStorageService).store(NEW_UI_ACCOUNTS_VISIBILITY_KEY, false, StorageScope.PROFILE, StorageTarget.USER);
		const row = ctx.disposables.add(ctx.instantiationService.createInstance(NewUIFooterRow, openSetupMenu));
		document.body.appendChild(row.element);
		ctx.disposables.add({ dispose: () => row.element.remove() });
		return row;
	}

	it('holds the app menu in a .menubar element, which menubar.css needs to open the menu over the window', () => {
		const row = createRow(() => { });

		// The app menu's holder has no role or text of its own until the menu bar is drawn.
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		expect(row.element.querySelector('.positron-new-ui-menubar')).toHaveClass('menubar');
	});

	it('Setup opens its menu from the button and says whether the menu is open', async () => {
		const user = userEvent.setup();
		const opened: { anchor: HTMLElement; onClose: () => void }[] = [];
		createRow((anchor, onClose) => opened.push({ anchor, onClose }));
		const button = screen.getByRole('button', { name: 'Setup' });
		const before = button.getAttribute('aria-expanded');

		await user.click(button);
		const whileOpen = button.getAttribute('aria-expanded');
		opened[0].onClose();

		expect({
			hasPopup: button.getAttribute('aria-haspopup'),
			before,
			whileOpen,
			afterClose: button.getAttribute('aria-expanded'),
			anchorIsButton: opened[0].anchor === button,
		}).toEqual({ hasPopup: 'menu', before: 'false', whileOpen: 'true', afterClose: 'false', anchorIsButton: true });
	});

	it('shows no profile name', () => {
		const row = createRow(() => { });

		expect(row.element).toHaveTextContent(/^Setup$/);
	});
});
