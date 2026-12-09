/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISetupList.css';

// React.
import { useLayoutEffect, useRef } from 'react';

// Other dependencies.
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { SetupRowDefinition, SetupRowId } from '../../../../services/positronNewUI/common/newUISetup.js';
import { VIEW_ROW_HEIGHT } from './newUIViewList.js';
import { useListArrowKeys } from './useListArrowKeys.js';

/** The height of the "Setup" heading, in pixels. Keep in sync with newUISetupList.css. */
const SETUP_HEADING_HEIGHT = 22;

/** The space above the heading and below the last row, in pixels. Keep in sync with newUISetupList.css. */
const SETUP_LIST_PADDING = 4;

/** The height the Setup list needs. Its rows are as tall as the view rows. A folded list shows only its heading. */
export function setupListHeight(rowCount: number, collapsed: boolean): number {
	if (rowCount === 0) {
		return 0;
	}
	return SETUP_LIST_PADDING * 2 + SETUP_HEADING_HEIGHT + (collapsed ? 0 : rowCount * VIEW_ROW_HEIGHT);
}

const ROWS_ID = 'positron-new-ui-setup-rows';
const HEADING_ID = 'positron-new-ui-setup-heading';

interface NewUISetupListProps {
	readonly rows: readonly SetupRowDefinition[];
	/** The row whose page is the active editor, if any. */
	readonly selectedRowId: SetupRowId | undefined;
	/** Whether the list is folded down to its heading. */
	readonly collapsed: boolean;
	readonly onOpenRow: (row: SetupRowDefinition) => void;
	readonly onToggleCollapsed: () => void;
}

/**
 * The Setup list at the bottom of the left column. The "Setup" heading is a
 * button that folds the list. A folded list leaves its rows out of the page,
 * so Tab and screen readers skip them. The rows are one Tab stop: Tab lands
 * on the selected row, else the first row, and Up and Down move between rows.
 */
export const NewUISetupList = (props: NewUISetupListProps) => {
	const { rows, selectedRowId, collapsed } = props;
	const { rowRef, onKeyDown } = useListArrowKeys<HTMLButtonElement>(rows.length);
	const headingRef = useRef<HTMLButtonElement>(null);
	const rowElements = useRef(new Map<SetupRowId, HTMLButtonElement>());
	const previousRowIds = useRef<SetupRowId[]>([]);

	// Which row has focus, read before this render can remove it. A removed
	// element does not reliably fire blur.
	let focusedIndex = -1;
	for (const [id, element] of rowElements.current) {
		if (element.ownerDocument.activeElement === element) {
			focusedIndex = previousRowIds.current.indexOf(id);
		}
	}
	const focusedId = focusedIndex >= 0 ? previousRowIds.current[focusedIndex] : undefined;

	// When a row goes away while it has focus (AI Providers after ai.enabled
	// turns off, or Remote Explorer after its views go), focus would fall to
	// the page body. Move it to the row now in its place, or the heading.
	useLayoutEffect(() => {
		previousRowIds.current = rows.map(row => row.id);
		if (focusedId !== undefined && !rows.some(row => row.id === focusedId)) {
			const next = rows[Math.min(focusedIndex, rows.length - 1)];
			(next ? rowElements.current.get(next.id) : headingRef.current)?.focus();
		}
	});

	if (rows.length === 0) {
		return null;
	}
	const tabStopId = rows.some(row => row.id === selectedRowId) ? selectedRowId : rows[0].id;

	return (
		<div className='positron-new-ui-setup'>
			<button
				ref={headingRef}
				aria-controls={collapsed ? undefined : ROWS_ID}
				aria-expanded={!collapsed}
				className='positron-new-ui-setup-heading'
				id={HEADING_ID}
				onClick={props.onToggleCollapsed}
			>
				<span aria-hidden='true' className={`positron-new-ui-setup-chevron ${ThemeIcon.asClassName(collapsed ? Codicon.chevronRight : Codicon.chevronDown)}`} />
				<span>{localize('positron.newUI.setup', "Setup")}</span>
			</button>
			{!collapsed &&
				<ul
					aria-labelledby={HEADING_ID}
					className='positron-new-ui-setup-rows'
					id={ROWS_ID}
					role='list'
					onKeyDown={onKeyDown}
				>
					{rows.map((row, index) => {
						const selected = row.id === selectedRowId;
						return (
							<li key={row.id}>
								<button
									ref={element => {
										rowRef(index)(element);
										if (element) {
											rowElements.current.set(row.id, element);
										} else {
											rowElements.current.delete(row.id);
										}
									}}
									aria-current={selected ? 'page' : undefined}
									className={selected ? 'positron-new-ui-setup-row selected' : 'positron-new-ui-setup-row'}
									tabIndex={row.id === tabStopId ? 0 : -1}
									title={row.label.value}
									onClick={() => props.onOpenRow(row)}
								>
									<span aria-hidden='true' className={`positron-new-ui-setup-icon ${ThemeIcon.asClassName(row.icon)}`} />
									<span className='positron-new-ui-setup-label'>{row.label.value}</span>
								</button>
							</li>
						);
					})}
				</ul>
			}
		</div>
	);
};
