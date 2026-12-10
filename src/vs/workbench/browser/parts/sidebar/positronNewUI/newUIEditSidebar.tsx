/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUIEditSidebar.css';

// React.
import { useEffect, useRef, useState } from 'react';

// Other dependencies.
import * as DOM from '../../../../../base/browser/dom.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { PositronModalPopup } from '../../../positronComponents/positronModalPopup/positronModalPopup.js';
import { RowIcon } from './newUIViewList.js';

/** The width of the popup, in pixels. */
const EDIT_SIDEBAR_WIDTH = 240;

const TITLE_ID = 'positron-new-ui-edit-sidebar-title';
const EXTENSIONS_ID = 'positron-new-ui-edit-sidebar-extensions';

/** One view group in the Edit Sidebar list. */
export interface EditSidebarItem {
	readonly containerId: string;
	readonly title: string;
	readonly icon: ThemeIcon | URI | undefined;
	/** Whether the view group has a row in the side bar when the list opens. */
	readonly shown: boolean;
}

interface EditSidebarListProps {
	/** The top row views: Files, Search, Source Control. */
	readonly coreItems: readonly EditSidebarItem[];
	/** The other side bar view groups, listed under Extensions. */
	readonly otherItems: readonly EditSidebarItem[];
	/** Shows or hides a view group's row. The change applies at once. */
	readonly onToggle: (containerId: string, shown: boolean) => void;
}

/**
 * The "Show in Sidebar" list: one checkbox per view group. Focus starts on
 * the first checkbox. Tab moves between the checkboxes and Space toggles one.
 */
export const EditSidebarList = ({ coreItems, otherItems, onToggle }: EditSidebarListProps) => {
	const [shown, setShown] = useState(() => new Map([...coreItems, ...otherItems].map(item => [item.containerId, item.shown])));
	const firstCheckboxRef = useRef<HTMLInputElement>(null);
	const firstContainerId = (coreItems[0] ?? otherItems[0])?.containerId;

	// The popup does not focus anything inside itself when it opens.
	useEffect(() => {
		firstCheckboxRef.current?.focus();
	}, []);

	const checkbox = (item: EditSidebarItem) => (
		<label key={item.containerId} className='positron-new-ui-edit-sidebar-row'>
			<input
				ref={item.containerId === firstContainerId ? firstCheckboxRef : undefined}
				checked={shown.get(item.containerId) ?? false}
				type='checkbox'
				onChange={event => {
					const checked = event.target.checked;
					setShown(previous => new Map(previous).set(item.containerId, checked));
					onToggle(item.containerId, checked);
				}}
			/>
			<RowIcon icon={item.icon} />
			<span className='positron-new-ui-edit-sidebar-label'>{item.title}</span>
		</label>
	);

	return (
		<div aria-labelledby={TITLE_ID} className='positron-new-ui-edit-sidebar' role='group'>
			<div className='positron-new-ui-edit-sidebar-title' id={TITLE_ID}>
				{localize('positron.newUI.showInSidebar', "Show in Sidebar")}
			</div>
			{coreItems.map(checkbox)}
			{otherItems.length > 0 &&
				<div aria-labelledby={EXTENSIONS_ID} className='positron-new-ui-edit-sidebar-group' role='group'>
					<div className='positron-new-ui-edit-sidebar-heading' id={EXTENSIONS_ID}>
						{localize('positron.newUI.editSidebarExtensions', "Extensions")}
					</div>
					{otherItems.map(checkbox)}
				</div>
			}
		</div>
	);
};

/**
 * Opens Edit Sidebar beside the More row: to the right, or to the left when
 * the right has no room. Escape or a click outside closes it and focus goes
 * back to the element that had it, which is the More row.
 */
export function showEditSidebar(anchor: HTMLElement, props: EditSidebarListProps): void {
	const renderer = new PositronModalReactRenderer({
		container: PositronReactServices.services.workbenchLayoutService.getContainer(DOM.getWindow(anchor)),
		parent: anchor,
	});
	renderer.render(
		<PositronModalPopup
			anchorElement={anchor}
			anchorMode='avoid'
			height='auto'
			keyboardNavigationStyle='dialog'
			popupAlignment='right'
			popupPosition='bottom'
			renderer={renderer}
			width={EDIT_SIDEBAR_WIDTH}
		>
			<EditSidebarList {...props} />
		</PositronModalPopup>
	);
}
