/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { ReviewChangesState } from '../reviewChangesModel.js';
import { EmptyStateButton, EmptyStateLayout } from './emptyStateLayout.js';

interface ReviewChangesEmptyStateProps {
	readonly state: ReviewChangesState;
	readonly onPull: () => void;
	readonly onViewHistory: () => void;
}

/** Review Changes, when the active repository has no changes. */
export const ReviewChangesEmptyState = ({ state, onPull, onViewHistory }: ReviewChangesEmptyStateProps) => {
	if (state.kind !== 'clean') {
		return null;
	}

	const heading = state.trackedOnly
		? localize('positron.emptyState.reviewChanges.noTrackedChanges', "No tracked changes to review")
		: localize('positron.emptyState.reviewChanges.noChanges', "No changes to review");
	const description = state.branch
		? localize('positron.emptyState.reviewChanges.descriptionBranch', "Your working tree matches the last commit on {0}. Changes from you or the agent show up here.", state.branch)
		: localize('positron.emptyState.reviewChanges.description', "Your working tree matches the last commit. Changes from you or the agent show up here.");

	return (
		<EmptyStateLayout description={description} heading={heading}>
			<div className='positron-empty-state-buttons'>
				{state.hasUpstream && <EmptyStateButton label={localize('positron.emptyState.reviewChanges.pull', "Pull")} onClick={onPull} />}
				<EmptyStateButton label={localize('positron.emptyState.reviewChanges.viewHistory', "View History")} onClick={onViewHistory} />
			</div>
		</EmptyStateLayout>
	);
};
