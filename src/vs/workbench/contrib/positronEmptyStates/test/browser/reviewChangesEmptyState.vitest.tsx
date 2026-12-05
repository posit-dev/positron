/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { ReviewChangesEmptyState } from '../../browser/components/reviewChangesEmptyState.js';

describe('ReviewChangesEmptyState', () => {
	const rtl = setupRTLRenderer();
	const onPull = vi.fn();
	const onViewHistory = vi.fn();

	it('says there are no changes on the branch', () => {
		rtl.render(<ReviewChangesEmptyState state={{ kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: true }} onPull={onPull} onViewHistory={onViewHistory} />);

		expect(screen.getByRole('heading', { name: 'No changes to review' })).toBeInTheDocument();
		expect(screen.getByText('Your working tree matches the last commit on main. Changes from you or the agent show up here.')).toBeInTheDocument();
	});

	it('leaves out the branch when the provider does not know it', () => {
		rtl.render(<ReviewChangesEmptyState state={{ kind: 'clean', branch: undefined, trackedOnly: false, hasUpstream: true }} onPull={onPull} onViewHistory={onViewHistory} />);

		expect(screen.getByText('Your working tree matches the last commit. Changes from you or the agent show up here.')).toBeInTheDocument();
	});

	it('says tracked changes when untracked files are hidden', () => {
		rtl.render(<ReviewChangesEmptyState state={{ kind: 'clean', branch: 'main', trackedOnly: true, hasUpstream: true }} onPull={onPull} onViewHistory={onViewHistory} />);

		expect(screen.getByRole('heading', { name: 'No tracked changes to review' })).toBeInTheDocument();
	});

	it('hides Pull when the branch has no upstream', () => {
		rtl.render(<ReviewChangesEmptyState state={{ kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: false }} onPull={onPull} onViewHistory={onViewHistory} />);

		expect(screen.queryByRole('button', { name: 'Pull' })).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'View History' })).toBeInTheDocument();
	});

	it('shows nothing until the repository is ready', () => {
		rtl.render(<ReviewChangesEmptyState state={{ kind: 'notReady' }} onPull={onPull} onViewHistory={onViewHistory} />);

		expect(screen.queryByRole('heading')).not.toBeInTheDocument();
	});

	it('runs Pull and View History', async () => {
		const user = userEvent.setup();
		rtl.render(<ReviewChangesEmptyState state={{ kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: true }} onPull={onPull} onViewHistory={onViewHistory} />);

		await user.click(screen.getByRole('button', { name: 'Pull' }));
		await user.click(screen.getByRole('button', { name: 'View History' }));

		expect(onPull).toHaveBeenCalledOnce();
		expect(onViewHistory).toHaveBeenCalledOnce();
	});
});
