/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { useEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { ActionBarButton } from '../../../../../platform/positronActionBar/browser/components/actionBarButton.js';
import { usePositronActionBarContext } from '../../../../../platform/positronActionBar/browser/positronActionBarContext.js';
import { useRegisterWithActionBar } from '../../../../../platform/positronActionBar/browser/useRegisterWithActionBar.js';
import { CustomContextMenuEntry, showCustomContextMenu } from '../../../../browser/positronComponents/customContextMenu/customContextMenu.js';

const positronMoreSessionActions = localize('positronMoreSessionActions', "More Session Actions");

interface SessionActionButtonProps {
	readonly dataTestId: string;
	readonly disabled: boolean;
	readonly icon: string;
	readonly label: string;
	/** Gets the entries of the dropdown menu. */
	readonly menuEntries: () => CustomContextMenuEntry[];
	readonly onPressed: () => void;
}

/**
 * A split button that runs a session lifecycle action, with all of the
 * session's lifecycle actions in its dropdown menu.
 */
export const SessionActionButton = ({ dataTestId, disabled, icon, label, menuEntries, onPressed }: SessionActionButtonProps) => {
	const { setMenuShowing } = usePositronActionBarContext();
	const [expanded, setExpanded] = useState(false);

	// With a split button, the ref is to the dropdown part.
	const dropdownRef = useRef<HTMLButtonElement>(undefined!);
	useRegisterWithActionBar([dropdownRef]);

	useEffect(() => {
		dropdownRef.current.setAttribute('aria-haspopup', 'menu');
		dropdownRef.current.setAttribute('aria-expanded', String(expanded));
	}, [expanded]);

	const showMenu = () => {
		setMenuShowing(true);
		setExpanded(true);
		showCustomContextMenu({
			anchorElement: dropdownRef.current,
			popupPosition: 'auto',
			popupAlignment: 'right',
			entries: menuEntries(),
			onClose: () => {
				setMenuShowing(false);
				setExpanded(false);
			}
		});
	};

	return (
		<ActionBarButton
			ref={dropdownRef}
			align='right'
			ariaLabel={label}
			dataTestId={dataTestId}
			disabled={disabled}
			dropdownAriaLabel={positronMoreSessionActions}
			dropdownIndicator='enabled-split'
			dropdownTooltip={positronMoreSessionActions}
			icon={ThemeIcon.fromId(icon)}
			tooltip={label}
			onDropdownPressed={showMenu}
			onPressed={onPressed}
		/>
	);
};
