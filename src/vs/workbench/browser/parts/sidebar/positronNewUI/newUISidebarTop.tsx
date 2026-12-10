/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISidebarTop.css';
import { localize } from '../../../../../nls.js';

/** The height of the folder name and the Command Palette button, in pixels. Keep in sync with newUISidebarTop.css. */
export const SIDEBAR_TOP_HEIGHT = 62;

interface NewUISidebarTopProps {
	/** The name of the open folder or workspace. Undefined in a window with no folder. */
	readonly folderName: string | undefined;
	/** The keyboard shortcut of the Command Palette, as the user reads it. Undefined when it has none. */
	readonly shortcut: string | undefined;
	/** Opens the Command Palette. */
	readonly onOpenCommandPalette: () => void;
}

/**
 * The top of the left column: the folder name, then a button that opens the
 * Command Palette.
 */
export const NewUISidebarTop = ({ folderName, shortcut, onOpenCommandPalette }: NewUISidebarTopProps) => {
	const name = folderName ?? localize('positron.newUI.noFolder', "No Folder Opened");
	const commandPalette = localize('positron.newUI.commandPalette', "Command Palette");
	return (
		<div className='positron-new-ui-sidebar-top'>
			<div className='positron-new-ui-folder-name' title={name}>{name}</div>
			<button
				className='positron-new-ui-command-palette'
				title={shortcut ? localize('positron.newUI.commandPaletteTitle', "Command Palette ({0})", shortcut) : commandPalette}
				onClick={onOpenCommandPalette}
			>
				<span aria-hidden='true' className='codicon codicon-search' />
				<span className='positron-new-ui-command-palette-label'>{commandPalette}</span>
				{shortcut && <span aria-hidden='true' className='positron-new-ui-command-palette-shortcut'>{shortcut}</span>}
			</button>
		</div>
	);
};
