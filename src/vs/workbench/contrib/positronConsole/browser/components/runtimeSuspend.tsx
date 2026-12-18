/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './runtimeStarting.css';
import './runtimeSuspend.css';

// React.
import { memo } from 'react';

// Other dependencies.
import { ConsoleOutputLines } from './consoleOutputLines.js';
import { RuntimeItemSuspend } from '../../../../services/positronConsole/browser/classes/runtimeItemSuspend.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';

export interface RuntimeSuspendProps {
	runtimeItemSuspend: RuntimeItemSuspend;
}

/**
 * RuntimeSuspend component.
 */
export const RuntimeSuspend = memo((props: RuntimeSuspendProps) => {
	const services = usePositronReactServicesContext();
	const inProgress = props.runtimeItemSuspend.inProgress;
	return (
		<div className='runtime-suspend'>
			{inProgress ?
				<div className='runtime-starting'>
					<div className='left-bar' />
					<ConsoleOutputLines outputLines={props.runtimeItemSuspend.outputLines} />
				</div> :
				<ConsoleOutputLines outputLines={props.runtimeItemSuspend.outputLines} />
			}
			<div className='runtime-suspend-actions'>
				{props.runtimeItemSuspend.actions.map(action =>
					<button
						key={action.label}
						className={`monaco-text-button runtime-suspend-action${action.destructive ? ' destructive' : ''}`}
						onClick={e => {
							e.currentTarget.disabled = true;
							services.commandService.executeCommand(action.commandId, props.runtimeItemSuspend.sessionId);
						}}>
						{action.label}
					</button>
				)}
			</div>
		</div>
	);
});
