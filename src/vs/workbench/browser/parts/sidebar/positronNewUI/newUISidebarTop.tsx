/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISidebarTop.css';
import { localize } from '../../../../../nls.js';

/** The height of the Command Palette row with the space around it, in pixels. Keep in sync with newUISidebarTop.css. */
export const SIDEBAR_TOP_HEIGHT = 40;

interface NewUISidebarTopProps {
	/** The keyboard shortcut of the Command Palette, as the user reads it. Undefined when it has none. */
	readonly shortcut: string | undefined;
	/** Opens the Command Palette. */
	readonly onOpenCommandPalette: () => void;
}

/** The top of the left column: a row that opens the Command Palette. */
export const NewUISidebarTop = ({ shortcut, onOpenCommandPalette }: NewUISidebarTopProps) => {
	const commandPalette = localize('positron.newUI.commandPalette', "Command Palette");
	return (
		<div className='positron-new-ui-sidebar-top'>
			<button
				className='positron-new-ui-command-palette'
				title={shortcut ? localize('positron.newUI.commandPaletteTitle', "Command Palette ({0})", shortcut) : commandPalette}
				onClick={onOpenCommandPalette}
			>
				<span className='positron-new-ui-command-palette-label'>{commandPalette}</span>
				{shortcut && <span aria-hidden='true' className='positron-new-ui-command-palette-shortcut'>{shortcut}</span>}
			</button>
		</div>
	);
};
