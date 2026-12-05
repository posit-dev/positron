/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { AccountsActivityActionViewItem, isAccountsActionVisible } from '../../../../globalCompositeBar.js';
import { contextMenuActions, isWorkModesAccountsVisible, WORK_MODES_ACCOUNTS_VISIBILITY_KEY } from '../../workModesFooterRow.js';

describe('Work modes footer row', () => {
	let storageService: InMemoryStorageService;

	beforeEach(() => {
		storageService = new InMemoryStorageService();
		return () => storageService.dispose();
	});

	function runAction(isAccount: boolean, id: string): void {
		const action = contextMenuActions(storageService, isAccount).find(a => a.id === id);
		action?.run();
	}

	it('hides Accounts in the footer without hiding it in the activity bar', () => {
		runAction(true, 'hideAccounts');

		expect({
			footer: isWorkModesAccountsVisible(storageService),
			activityBar: isAccountsActionVisible(storageService),
			upstreamKey: storageService.get(AccountsActivityActionViewItem.ACCOUNTS_VISIBILITY_PREFERENCE_KEY, StorageScope.PROFILE),
		}).toEqual({ footer: false, activityBar: true, upstreamKey: undefined });
	});

	it('shows Accounts again from the Manage menu toggle', () => {
		storageService.store(WORK_MODES_ACCOUNTS_VISIBILITY_KEY, false, StorageScope.PROFILE, StorageTarget.USER);
		runAction(false, 'toggle.hideAccounts');

		expect(isWorkModesAccountsVisible(storageService)).toBe(true);
	});
});
