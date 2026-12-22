/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Other dependencies.
import { formatCompactMemory } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { localize } from '../../../../../nls.js';

/**
 * ResourceUsageSuspendedProps interface.
 */
interface ResourceUsageSuspendedProps {
	/** Whether the session is resuming and has not reported its usage yet */
	resuming: boolean;
	/** The memory the session used before it was suspended, in bytes */
	memoryBytes?: number;
	/** The width of the shaded graph in pixels */
	width: number;
	/** The height of the shaded graph in pixels */
	height: number;
}

/**
 * ResourceUsageSuspended component.
 * Stands in for the resource usage graph and stats of a session with no process, at the same size.
 */
export const ResourceUsageSuspended = ({ resuming, memoryBytes, width, height }: ResourceUsageSuspendedProps) => {
	const label = resuming ?
		localize('positron.console.tab.resuming', "Resuming") :
		localize('positron.console.tab.suspended', "Suspended");
	return (
		<>
			<div aria-hidden='true' className='resource-usage-suspended-graph' style={{ width, height }} />
			<div className='resource-usage-stats'>
				<span className='resource-usage-suspended-label'>{label}</span>
				{!!memoryBytes &&
					<span className='resource-usage-suspended-memory'>{formatCompactMemory(memoryBytes)}</span>
				}
			</div>
		</>
	);
};
