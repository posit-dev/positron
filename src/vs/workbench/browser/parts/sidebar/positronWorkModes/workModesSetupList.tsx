/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './workModesSetupList.css';

// Other dependencies.
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { SetupRowDefinition, SetupRowId } from '../../../../services/positronWorkModes/common/workModesSetup.js';
import { MODE_ROW_HEIGHT } from './workModeList.js';
import { useListArrowKeys } from './useListArrowKeys.js';

/** The height of the "Setup" label, in pixels. Keep in sync with workModesSetupList.css. */
const SETUP_LABEL_HEIGHT = 22;

/** The space above the label and below the last row, in pixels. Keep in sync with workModesSetupList.css. */
const SETUP_LIST_PADDING = 4;

/** The height the Setup list needs. Its rows are as tall as the mode rows. */
export function setupListHeight(rowCount: number): number {
	if (rowCount === 0) {
		return 0;
	}
	return SETUP_LIST_PADDING * 2 + SETUP_LABEL_HEIGHT + rowCount * MODE_ROW_HEIGHT;
}

const LABEL_ID = 'positron-work-modes-setup-label';

interface WorkModesSetupListProps {
	readonly rows: readonly SetupRowDefinition[];
	/** The row whose page is the active editor, if any. */
	readonly selectedRowId: SetupRowId | undefined;
	readonly onOpenRow: (row: SetupRowDefinition) => void;
}

/**
 * The Setup list at the bottom of the left column. The "Setup" label is plain
 * text that names the list. The rows are one Tab stop: Tab lands on the
 * selected row, else the first row, and Up and Down move between rows.
 */
export const WorkModesSetupList = (props: WorkModesSetupListProps) => {
	const { rows, selectedRowId } = props;
	const { rowRef, onKeyDown } = useListArrowKeys<HTMLButtonElement>(rows.length);
	if (rows.length === 0) {
		return null;
	}
	const tabStopId = rows.some(row => row.id === selectedRowId) ? selectedRowId : rows[0].id;

	return (
		<div className='positron-work-modes-setup'>
			<div className='positron-work-modes-setup-caption' id={LABEL_ID}>
				{localize('positron.workModes.setup', "Setup")}
			</div>
			<ul
				aria-labelledby={LABEL_ID}
				className='positron-work-modes-setup-rows'
				role='list'
				onKeyDown={onKeyDown}
			>
				{rows.map((row, index) => {
					const selected = row.id === selectedRowId;
					return (
						<li key={row.id}>
							<button
								ref={rowRef(index)}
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
		</div>
	);
};
