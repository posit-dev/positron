/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { PropsWithChildren, useId } from 'react';

interface EmptyStateLayoutProps {
	/** The heading, read first by screen readers. */
	readonly heading: string;
	/** A line under the heading. Hidden when the editor area is short. */
	readonly description?: string;
}

/** The heading, description, and controls of one mode's empty state. */
export const EmptyStateLayout = ({ heading, description, children }: PropsWithChildren<EmptyStateLayoutProps>) => {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className='positron-empty-state'>
			<h2 className='positron-empty-state-heading' id={headingId}>{heading}</h2>
			{description && <p className='positron-empty-state-description'>{description}</p>}
			{children}
		</section>
	);
};

interface EmptyStateButtonProps {
	readonly label: string;
	readonly onClick: () => void;
	/** Draws the button in the primary color. */
	readonly primary?: boolean;
}

/** A button in an empty state. */
export const EmptyStateButton = ({ label, onClick, primary }: EmptyStateButtonProps) => (
	<button
		className={primary ? 'positron-empty-state-button primary' : 'positron-empty-state-button'}
		type='button'
		onClick={onClick}
	>
		{label}
	</button>
);
