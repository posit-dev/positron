/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';

interface TitleBarCommandPaletteProps {
	/** The keyboard shortcut of the Command Palette, as the user reads it. Undefined when it has none. */
	readonly shortcut: string | undefined;
	/** Opens the Command Palette. */
	readonly onOpenCommandPalette: () => void;
}

/** The button in the middle of the title bar that opens the Command Palette. */
export const TitleBarCommandPalette = ({ shortcut, onOpenCommandPalette }: TitleBarCommandPaletteProps) => {
	const commandPalette = localize('positron.newUI.commandPalette', "Command Palette");
	return (
		<button
			className='positron-title-bar-command-palette'
			title={shortcut ? localize('positron.newUI.commandPaletteTitle', "Command Palette ({0})", shortcut) : commandPalette}
			type='button'
			onClick={onOpenCommandPalette}
		>
			<span aria-hidden='true' className={`positron-title-bar-command-palette-icon ${ThemeIcon.asClassName(Codicon.terminal)}`} />
			<span className='positron-title-bar-command-palette-label'>{commandPalette}</span>
			{shortcut && <span aria-hidden='true' className='positron-title-bar-command-palette-shortcut'>{shortcut}</span>}
		</button>
	);
};
