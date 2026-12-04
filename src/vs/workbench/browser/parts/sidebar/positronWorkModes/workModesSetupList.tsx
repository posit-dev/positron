/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './workModesSetupList.css';

// Other dependencies.
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { SetupRowDefinition, SetupRowId } from '../../../../services/positronWorkModes/common/workModesSetup.js';
import { ROVING_GROUP_ATTRIBUTE, ROVING_ITEM_ATTRIBUTE } from './workModesSidebarKeyboard.js';

/** The height of the Setup heading, in pixels. Keep in sync with workModesSetupList.css. */
const SETUP_HEADING_HEIGHT = 26;

/** The height of one Setup row, in pixels. Keep in sync with workModesSetupList.css. */
const SETUP_ROW_HEIGHT = 24;

/** The space below the last Setup row, in pixels. Keep in sync with workModesSetupList.css. */
const SETUP_LIST_PADDING = 4;

/** The height the Setup list needs. */
export function setupListHeight(rowCount: number, collapsed: boolean): number {
	if (collapsed || rowCount === 0) {
		return SETUP_HEADING_HEIGHT;
	}
	return SETUP_HEADING_HEIGHT + rowCount * SETUP_ROW_HEIGHT + SETUP_LIST_PADDING;
}

const HEADING_ID = 'positron-work-modes-setup-heading';

interface WorkModesSetupListProps {
	readonly rows: readonly SetupRowDefinition[];
	readonly collapsed: boolean;
	/** The row whose page is the active editor, if any. */
	readonly selectedRowId: SetupRowId | undefined;
	readonly onToggleCollapsed: () => void;
	readonly onOpenRow: (row: SetupRowDefinition) => void;
}

/**
 * The Setup list at the bottom of the left column. The heading collapses the
 * list, like a view header. The rows are one Tab stop: Tab lands on the
 * selected row, else the first row, and Up and Down move between rows.
 */
export const WorkModesSetupList = (props: WorkModesSetupListProps) => {
	const { rows, collapsed, selectedRowId } = props;
	const tabStopId = rows.some(row => row.id === selectedRowId) ? selectedRowId : rows[0]?.id;

	return (
		<div className='positron-work-modes-setup'>
			<button
				aria-expanded={!collapsed}
				className='positron-work-modes-setup-heading'
				id={HEADING_ID}
				onClick={props.onToggleCollapsed}
			>
				<span aria-hidden='true' className={ThemeIcon.asClassName(collapsed ? Codicon.chevronRight : Codicon.chevronDown)} />
				<span className='positron-work-modes-setup-heading-label'>{localize('positron.workModes.setup', "Setup")}</span>
			</button>
			{!collapsed &&
				<ul
					{...{ [ROVING_GROUP_ATTRIBUTE]: '' }}
					aria-labelledby={HEADING_ID}
					className='positron-work-modes-setup-rows'
					role='list'
				>
					{rows.map(row => {
						const selected = row.id === selectedRowId;
						return (
							<li key={row.id}>
								<button
									{...{ [ROVING_ITEM_ATTRIBUTE]: '' }}
									aria-current={selected ? 'page' : undefined}
									className={selected ? 'positron-work-modes-setup-row selected' : 'positron-work-modes-setup-row'}
									tabIndex={row.id === tabStopId ? 0 : -1}
									title={row.label.value}
									onClick={() => props.onOpenRow(row)}
								>
									<span aria-hidden='true' className={`positron-work-modes-setup-icon ${ThemeIcon.asClassName(row.icon)}`} />
									<span className='positron-work-modes-setup-label'>{row.label.value}</span>
								</button>
							</li>
						);
					})}
				</ul>
			}
		</div>
	);
};
