/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUIViewList.css';

// React.
import { CSSProperties, Fragment, useLayoutEffect, useRef } from 'react';

// Other dependencies.
import { asCSSUrl } from '../../../../../base/browser/cssValue.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { useListArrowKeys } from './useListArrowKeys.js';

/** The height of one row, in pixels. Keep in sync with newUIViewList.css. */
export const VIEW_ROW_HEIGHT = 28;

/** Padding inside the list box, in pixels. Keep in sync with newUIViewList.css. */
const LIST_PADDING = 4;

/** The width of the list box's border, in pixels. Keep in sync with newUIViewList.css. */
const LIST_BORDER = 1;

/** The space around the list box, in pixels. Keep in sync with newUIViewList.css. */
const LIST_MARGIN = 8;

/** The height of the line above the rows the user added, with the space around it. Keep in sync with newUIViewList.css. */
const DIVIDER_HEIGHT = 9;

/**
 * The height the list needs for a number of view rows, with the More button under them.
 * @param hasDivider Whether the rows include one the user added in Edit Sidebar.
 */
export function viewListHeight(rowCount: number, hasDivider: boolean): number {
	return LIST_MARGIN * 2 + LIST_BORDER * 2 + LIST_PADDING * 2 + (rowCount + 1) * VIEW_ROW_HEIGHT + (hasDivider ? DIVIDER_HEIGHT : 0);
}

/** The id of the side bar content, which each row controls. */
export const NEW_UI_CONTENT_ID = 'positron-new-ui-content';

/** The id of the temporary row. It keeps one id, so it changes in place. */
const TEMPORARY_ROW_ID = 'positron-new-ui-row-temporary';

/** The id of a row's element. The side bar content is labelled by the selected row. */
export function viewRowElementId(containerId: string, temporary: boolean): string {
	return temporary ? TEMPORARY_ROW_ID : `positron-new-ui-row-${containerId}`;
}

/** A row for one view group. */
export interface NewUIViewRow {
	readonly containerId: string;
	readonly title: string;
	readonly icon: ThemeIcon | URI | undefined;
	/** Whether this is the temporary row, for a view group without a row of its own. */
	readonly temporary: boolean;
	/** Whether the user added this row in Edit Sidebar. A line sits above the first such row. */
	readonly pinned?: boolean;
	/** The keyboard shortcut that opens the view group, as the user reads it. Undefined when it has none. */
	readonly shortcut?: string;
}

interface NewUIViewListProps {
	readonly rows: readonly NewUIViewRow[];
	/** The side bar's active view group. */
	readonly activeContainerId: string | undefined;
	/** Opens a row's view group. `selected` is whether it was already the active one. */
	readonly onOpenRow: (containerId: string, selected: boolean) => void;
	/** Opens the More menu under the button. */
	readonly onOpenMore: (anchor: HTMLElement) => void;
	/** Receives the row that is the Tab stop, or More when there are no rows, so Focus Activity Bar can focus it. */
	readonly onTabStopRow?: (element: HTMLButtonElement | null) => void;
}

/** Draws a view group's icon. Extensions give a URI, drawn as a mask in the text color. */
export const RowIcon = ({ icon }: { icon: ThemeIcon | URI | undefined }) => {
	if (ThemeIcon.isThemeIcon(icon)) {
		return <span aria-hidden='true' className={`positron-new-ui-row-icon ${ThemeIcon.asClassName(icon)}`} />;
	}
	if (URI.isUri(icon)) {
		const url = asCSSUrl(icon);
		const style: CSSProperties = { maskImage: url, WebkitMaskImage: url };
		return <span aria-hidden='true' className='positron-new-ui-row-icon uri-icon' style={style} />;
	}
	return <span aria-hidden='true' className='positron-new-ui-row-icon' />;
};

/**
 * The view rows at the top of the left column: Files, Search, Source Control,
 * the rows the user added, and the temporary row, then the More button. The
 * user can hide any row in Edit Sidebar. The rows follow the tabs
 * pattern with manual activation: Up and Down move focus without opening, and
 * Enter, Space, or a click opens.
 */
export const NewUIViewList = ({ rows, activeContainerId, onOpenRow, onOpenMore, onTabStopRow }: NewUIViewListProps) => {
	const { rowRef, onKeyDown } = useListArrowKeys<HTMLButtonElement>(rows.length);
	const moreRef = useRef<HTMLButtonElement>(null);
	const rowElements = useRef(new Map<string, HTMLButtonElement>());
	const rowKey = (row: NewUIViewRow) => row.temporary ? TEMPORARY_ROW_ID : row.containerId;

	// Which row has focus, read before this render can remove it. A removed
	// element does not reliably fire blur.
	let focusedKey: string | undefined;
	for (const [key, element] of rowElements.current) {
		if (element.ownerDocument.activeElement === element) {
			focusedKey = key;
		}
	}
	const focusedRowIsGone = focusedKey !== undefined && !rows.some(row => rowKey(row) === focusedKey);

	// A row can go away while it has focus: the temporary row when another
	// view opens, or a row whose extension is turned off. Focus would fall to
	// the page body. Move it to More, the next control.
	useLayoutEffect(() => {
		if (focusedRowIsGone) {
			moreRef.current?.focus();
		}
	}, [focusedRowIsGone]);

	// Tab enters the list on the selected row, or on the first row when no
	// row is selected.
	const tabStopId = rows.some(row => row.containerId === activeContainerId) ? activeContainerId : rows[0]?.containerId;

	const firstPinnedIndex = rows.findIndex(row => row.pinned);

	return (
		<div className='positron-new-ui-view-list'>
			{/* A tab list with no tabs would be announced as an empty list, so it is left out. */}
			{rows.length > 0 && <div
				aria-label={localize('positron.newUI.viewList', "Views")}
				aria-orientation='vertical'
				className='positron-new-ui-view-tabs'
				role='tablist'
				onKeyDown={onKeyDown}
			>
				{rows.map((row, index) => {
					const selected = row.containerId === activeContainerId;
					const setRef = rowRef(index);
					const key = rowKey(row);
					return (<Fragment key={key}>
						{index === firstPinnedIndex && <div className='positron-new-ui-row-divider' role='presentation' />}
						<button
							ref={element => {
								setRef(element);
								if (element) {
									rowElements.current.set(key, element);
								} else {
									rowElements.current.delete(key);
								}
								if (row.containerId === tabStopId) {
									onTabStopRow?.(element);
								}
							}}
							aria-controls={NEW_UI_CONTENT_ID}
							aria-selected={selected}
							className={selected ? 'positron-new-ui-row selected' : 'positron-new-ui-row'}
							id={viewRowElementId(row.containerId, row.temporary)}
							role='tab'
							tabIndex={row.containerId === tabStopId ? 0 : -1}
							title={row.shortcut ? localize('positron.newUI.rowTitle', "{0} ({1})", row.title, row.shortcut) : row.title}
							onClick={() => onOpenRow(row.containerId, selected)}
						>
							<RowIcon icon={row.icon} />
							<span className='positron-new-ui-row-label'>{row.title}</span>
							{row.shortcut && <span aria-hidden='true' className='positron-new-ui-row-shortcut'>{row.shortcut}</span>}
						</button>
					</Fragment>);
				})}
			</div>}
			<button
				ref={element => {
					moreRef.current = element;
					if (rows.length === 0) {
						onTabStopRow?.(element);
					}
				}}
				aria-haspopup='menu'
				className='positron-new-ui-row positron-new-ui-more'
				title={localize('positron.newUI.moreTitle', "More Views")}
				onClick={event => onOpenMore(event.currentTarget)}
			>
				<span aria-hidden='true' className='positron-new-ui-row-icon codicon codicon-ellipsis' />
				<span className='positron-new-ui-row-label'>{localize('positron.newUI.more', "More")}</span>
				<span aria-hidden='true' className='codicon codicon-chevron-right' />
			</button>
		</div>
	);
};
