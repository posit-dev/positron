/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { useEffect, useRef } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { ChatState } from '../chatModel.js';
import { EmptyStateButton, EmptyStateLayout } from './emptyStateLayout.js';

interface ChatEmptyStateProps {
	readonly state: ChatState;
	readonly onOpenAssistant: () => void;
	readonly onShowAssistantExtension: () => void;
	readonly onTurnOn: () => void;
}

/** Chat with Agent, when the Posit Assistant tab is not open. */
export const ChatEmptyState = ({ state, onOpenAssistant, onShowAssistantExtension, onTurnOn }: ChatEmptyStateProps) => {
	// When Posit Assistant becomes active while this empty state is on
	// screen, open its tab. A user who closed the tab sees the button instead.
	const previousState = useRef(state);
	useEffect(() => {
		const previous = previousState.current;
		previousState.current = state;
		if (state === 'running' && (previous === 'starting' || previous === 'notAvailable')) {
			onOpenAssistant();
		}
	}, [state, onOpenAssistant]);

	switch (state) {
		case 'aiEnforcedOff':
			return (
				<EmptyStateLayout heading={localize('positron.emptyState.chat.aiEnforcedOff', "Your administrator turned off AI features.")} />
			);
		case 'aiOff':
			return (
				<EmptyStateLayout heading={localize('positron.emptyState.chat.aiOff', "AI features are turned off.")}>
					<div className='positron-empty-state-buttons'>
						<EmptyStateButton primary label={localize('positron.emptyState.chat.turnOnAI', "Turn On AI Features")} onClick={onTurnOn} />
					</div>
				</EmptyStateLayout>
			);
		case 'assistantEnforcedOff':
			return (
				<EmptyStateLayout heading={localize('positron.emptyState.chat.assistantEnforcedOff', "Your administrator turned off Posit Assistant.")} />
			);
		case 'assistantOff':
			return (
				<EmptyStateLayout heading={localize('positron.emptyState.chat.assistantOff', "Posit Assistant is turned off.")}>
					<div className='positron-empty-state-buttons'>
						<EmptyStateButton primary label={localize('positron.emptyState.chat.turnOnAssistant', "Turn On Posit Assistant")} onClick={onTurnOn} />
					</div>
				</EmptyStateLayout>
			);
		case 'notAvailable':
			return (
				<EmptyStateLayout heading={localize('positron.emptyState.chat.notAvailable', "Posit Assistant is not available.")}>
					<div className='positron-empty-state-buttons'>
						<EmptyStateButton primary label={localize('positron.emptyState.chat.viewAssistantExtension', "View Posit Assistant Extension")} onClick={onShowAssistantExtension} />
					</div>
				</EmptyStateLayout>
			);
		// Posit Assistant may not activate until something opens it, so the
		// starting state offers the same button as the running one.
		case 'starting':
		case 'running':
			return (
				<EmptyStateLayout heading={localize('positron.emptyState.chat.heading', "Chat with Agent")}>
					<div className='positron-empty-state-buttons'>
						<EmptyStateButton primary label={localize('positron.emptyState.chat.openAssistant', "Open Posit Assistant")} onClick={onOpenAssistant} />
					</div>
				</EmptyStateLayout>
			);
	}
};
