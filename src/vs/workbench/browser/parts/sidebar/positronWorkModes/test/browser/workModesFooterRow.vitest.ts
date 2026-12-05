/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { AccountsActivityActionViewItem, isAccountsActionVisible, simpleActivityContextMenuActions } from '../../../../globalCompositeBar.js';
import { isWorkModesAccountsVisible, WORK_MODES_ACCOUNTS_VISIBILITY_KEY } from '../../workModesFooterRow.js';

describe('Work modes footer row', () => {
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
		runAction(true, 'hideAccounts', WORK_MODES_ACCOUNTS_VISIBILITY_KEY);

		expect({
			footer: isWorkModesAccountsVisible(storageService),
			activityBar: isAccountsActionVisible(storageService),
			upstreamKey: storageService.get(AccountsActivityActionViewItem.ACCOUNTS_VISIBILITY_PREFERENCE_KEY, StorageScope.PROFILE),
		}).toEqual({ footer: false, activityBar: true, upstreamKey: undefined });
	});

	it('shows Accounts again from the Manage menu toggle', () => {
		storageService.store(WORK_MODES_ACCOUNTS_VISIBILITY_KEY, false, StorageScope.PROFILE, StorageTarget.USER);
		runAction(false, 'toggle.hideAccounts', WORK_MODES_ACCOUNTS_VISIBILITY_KEY);

		expect(isWorkModesAccountsVisible(storageService)).toBe(true);
	});

	it('shows the same menu items as the title bar', () => {
		const ids = (key?: string) => simpleActivityContextMenuActions(storageService, true, key).map(action => action.id);

		expect(ids(WORK_MODES_ACCOUNTS_VISIBILITY_KEY)).toEqual(ids());
	});

	it('leaves the footer as it was when the title bar hides Accounts', () => {
		runAction(true, 'hideAccounts', undefined);

		expect({
			footer: isWorkModesAccountsVisible(storageService),
			activityBar: isAccountsActionVisible(storageService),
		}).toEqual({ footer: true, activityBar: false });
	});
});
