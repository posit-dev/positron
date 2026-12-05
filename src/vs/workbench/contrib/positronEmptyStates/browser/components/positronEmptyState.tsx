/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './positronEmptyState.css';

// React.
import { useCallback, useEffect, useRef, useState } from 'react';

// Other dependencies.
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { EmptyStateController } from '../emptyStateController.js';
import { ChatEmptyState } from './chatEmptyState.js';
import { CreateAppEmptyState } from './createAppEmptyState.js';
import { ExploreDataEmptyState } from './exploreDataEmptyState.js';
import { ReviewChangesEmptyState } from './reviewChangesEmptyState.js';

interface PositronEmptyStateProps {
	readonly controller: EmptyStateController;
}

/** The empty state for the current work mode. */
export const PositronEmptyState = ({ controller }: PositronEmptyStateProps) => {
	const ref = useRef<HTMLDivElement>(null);
	const [, setVersion] = useState(0);
	const [focusFirstControl, setFocusFirstControl] = useState(false);

	useEffect(() => {
		const disposables = new DisposableStore();
		disposables.add(controller.onDidChangeMode(() => {
			// The old mode's controls are still on the page here. If one of
			// them has focus, the new mode's first control takes it.
			const element = ref.current;
			if (element?.contains(element.ownerDocument.activeElement)) {
				setFocusFirstControl(true);
			}
		}));
		disposables.add(controller.onDidChange(() => setVersion(version => version + 1)));
		return () => disposables.dispose();
	}, [controller]);

	useEffect(() => {
		if (focusFirstControl) {
			setFocusFirstControl(false);
			// Every control in an empty state is a button. Each mode draws its
			// own controls, so the root holds no ref to the first one.
			// eslint-disable-next-line no-restricted-syntax
			ref.current?.getElementsByTagName('button')[0]?.focus();
		}
	}, [focusFirstControl]);

	return (
		<div ref={ref} className='positron-empty-state-root'>
			{renderMode(controller)}
		</div>
	);
};

function renderMode(controller: EmptyStateController) {
	switch (controller.mode) {
		case 'chat':
			return <ChatEmptyStateForController controller={controller} />;
		case 'exploreData': {
			const model = controller.exploreData;
			return (
				<ExploreDataEmptyState
					canClone={model.canClone}
					recentFolders={model.recentFolders}
					templates={model.templates}
					onClone={() => model.cloneRepository()}
					onNewFolder={template => model.newFolderFromTemplate(template)}
					onOpenFolder={() => model.openFolder()}
					onOpenRecent={uri => model.openRecentFolder(uri)}
				/>
			);
		}
		case 'reviewChanges':
			return (
				<ReviewChangesEmptyState
					state={controller.reviewChanges.state}
					onPull={() => controller.reviewChanges.pull()}
					onViewHistory={() => controller.reviewChanges.viewHistory()}
				/>
			);
		case 'createApp':
			return <CreateAppEmptyState onCreateApp={framework => controller.createApp.createApp(framework)} />;
	}
}

/** The Chat empty state, with handlers that keep their identity across renders. */
const ChatEmptyStateForController = ({ controller }: PositronEmptyStateProps) => {
	const model = controller.chat;
	const onOpenAssistant = useCallback(() => model.openAssistant(), [model]);
	const onShowAssistantExtension = useCallback(() => model.showAssistantExtension(), [model]);
	const onTurnOn = useCallback(() => model.turnOn(), [model]);
	return (
		<ChatEmptyState
			state={model.state}
			onOpenAssistant={onOpenAssistant}
			onShowAssistantExtension={onShowAssistantExtension}
			onTurnOn={onTurnOn}
		/>
	);
};
