/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { KeyboardEvent, useRef, useState } from 'react';

/** A card in a card row. */
export interface EmptyStateCard {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly onClick: () => void;
}

interface EmptyStateCardRowProps {
	/** The accessible name of the row. */
	readonly label: string;
	readonly cards: readonly EmptyStateCard[];
}

/**
 * A row of cards. The row is one Tab stop. Left and Right arrows, Home, and
 * End move between cards, as the WAI-ARIA toolbar pattern does.
 */
export const EmptyStateCardRow = ({ label, cards }: EmptyStateCardRowProps) => {
	const [activeIndex, setActiveIndex] = useState(0);
	const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

	// Keep the Tab stop on a card that exists after cards come or go.
	const tabStopIndex = Math.min(activeIndex, cards.length - 1);

	const moveTo = (index: number) => {
		setActiveIndex(index);
		buttonRefs.current[index]?.focus();
	};

	// Arrow keys inside a composite widget are fixed by the WAI-ARIA pattern,
	// like Tab, so they are handled here rather than as commands.
	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const last = cards.length - 1;
		let next: number | undefined;
		switch (e.key) {
			case 'ArrowRight':
				next = tabStopIndex === last ? 0 : tabStopIndex + 1;
				break;
			case 'ArrowLeft':
				next = tabStopIndex === 0 ? last : tabStopIndex - 1;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = last;
				break;
		}
		if (next !== undefined) {
			e.preventDefault();
			moveTo(next);
		}
	};

	if (cards.length === 0) {
		return null;
	}

	return (
		<div aria-label={label} className='positron-empty-state-cards' role='toolbar' onKeyDown={onKeyDown}>
			{cards.map((card, index) => (
				<button
					key={card.id}
					ref={element => { buttonRefs.current[index] = element; }}
					className='positron-empty-state-card'
					tabIndex={index === tabStopIndex ? 0 : -1}
					type='button'
					onClick={card.onClick}
					onFocus={() => setActiveIndex(index)}
				>
					<span className='positron-empty-state-card-title'>{card.title}</span>
					<span className='positron-empty-state-card-description'>{card.description}</span>
				</button>
			))}
		</div>
	);
};
