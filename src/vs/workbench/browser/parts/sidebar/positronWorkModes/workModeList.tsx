/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './workModeList.css';

// React.
import { useEffect, useState } from 'react';

// Other dependencies.
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IPositronWorkModeService, WorkModeId } from '../../../../services/positronWorkModes/common/workModes.js';
import { useListArrowKeys } from './useListArrowKeys.js';

/** The height of one mode row, in pixels. Keep in sync with workModeList.css. */
export const MODE_ROW_HEIGHT = 28;

/** Padding inside the mode list box, in pixels. Keep in sync with workModeList.css. */
const LIST_PADDING = 4;

/** The width of the mode list box's border, in pixels. Keep in sync with workModeList.css. */
const LIST_BORDER = 1;

/** The space around the mode list box, in pixels. Keep in sync with workModeList.css. */
const LIST_MARGIN = 8;

/** The height the mode list needs for a number of modes. */
export function workModeListHeight(modeCount: number): number {
	return LIST_MARGIN * 2 + LIST_BORDER * 2 + LIST_PADDING * 2 + modeCount * MODE_ROW_HEIGHT;
}

/** The id of a mode's row. The side bar content is labelled by the current mode's row. */
export function workModeTabId(id: WorkModeId): string {
	return `positron-work-mode-tab-${id}`;
}

/** The id of the side bar content, which each mode row controls. */
export const WORK_MODES_CONTENT_ID = 'positron-work-modes-content';

interface WorkModeListProps {
	readonly workModeService: Pick<IPositronWorkModeService, 'modes' | 'current' | 'onDidChangeMode' | 'setMode'>;
}

/**
 * The mode list at the top of the left column. It follows the tabs pattern
 * with manual activation: Up and Down move focus without switching, and
 * Enter, Space, or a click switches. Switching rearranges the window, so it
 * waits for the user to choose.
 */
export const WorkModeList = ({ workModeService }: WorkModeListProps) => {
	const [current, setCurrent] = useState<WorkModeId>(() => workModeService.current);
	const { rowRef, onKeyDown } = useListArrowKeys<HTMLButtonElement>(workModeService.modes.length);

	useEffect(() => {
		const disposable = workModeService.onDidChangeMode(id => setCurrent(id));
		// The mode can change between the first render and this subscription.
		setCurrent(workModeService.current);
		return () => disposable.dispose();
	}, [workModeService]);

	return (
		<div
			aria-label={localize('positron.workModes.modeList', "Mode")}
			aria-orientation='vertical'
			className='positron-work-mode-list'
			role='tablist'
			onKeyDown={onKeyDown}
		>
			{workModeService.modes.map((mode, index) => {
				const selected = mode.id === current;
				return (
					<button
						key={mode.id}
						ref={rowRef(index)}
						aria-controls={WORK_MODES_CONTENT_ID}
						aria-selected={selected}
						className={selected ? 'positron-work-mode-row selected' : 'positron-work-mode-row'}
						id={workModeTabId(mode.id)}
						role='tab'
						// Tab enters the list on the current mode.
						tabIndex={selected ? 0 : -1}
						title={mode.label.value}
						onClick={() => workModeService.setMode(mode.id, { source: 'user' })}
					>
						<span aria-hidden='true' className={`positron-work-mode-icon ${ThemeIcon.asClassName(mode.icon)}`} />
						<span className='positron-work-mode-label'>{mode.label.value}</span>
					</button>
				);
			})}
		</div>
	);
};
