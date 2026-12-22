/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './runtimeStarting.css';
import './runtimeSuspend.css';

// React.
import { memo, useState } from 'react';

// Other dependencies.
import { positronClassNames } from '../../../../../base/common/positronUtilities.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { ConsoleOutputLines } from './consoleOutputLines.js';
import { RuntimeItemSuspend, RuntimeItemSuspendAction } from '../../../../services/positronConsole/browser/classes/runtimeItemSuspend.js';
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
	const [pending, setPending] = useState(false);

	const run = async (action: RuntimeItemSuspendAction) => {
		if (pending) {
			return;
		}
		setPending(true);
		try {
			await services.commandService.executeCommand(action.commandId, props.runtimeItemSuspend.sessionId);
		} finally {
			setPending(false);
		}
	};

	return (
		<div className='runtime-suspend'>
			<div className='console-item-starting runtime-starting'>
				<div className={`left-bar${inProgress ? '' : ' idle'}`} />
				<div className='starting-message'>
					<ConsoleOutputLines outputLines={props.runtimeItemSuspend.outputLines} />
				</div>
			</div>
			<div className='runtime-suspend-actions'>
				{props.runtimeItemSuspend.actions.map(action =>
					<button
						key={action.label}
						// Not the disabled attribute, which would drop the focus
						// that a canceled confirmation returns here.
						aria-disabled={pending}
						className={positronClassNames('monaco-text-button', 'runtime-suspend-action', { destructive: action.destructive, disabled: pending })}
						onClick={() => run(action)}
					>
						{action.icon && <span aria-hidden='true' className={ThemeIcon.asClassName(action.icon)} />}
						{action.label}
					</button>
				)}
			</div>
		</div>
	);
});
