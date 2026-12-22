/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './runtimeActivity.css';

// React.
import { memo } from 'react';

// Other dependencies.
import { FontInfo } from '../../../../../editor/common/config/fontInfo.js';
import { ActivityInput } from './activityInput.js';
import { ActivityPrompt } from './activityPrompt.js';
import { ActivityItemInput } from '../../../../services/positronConsole/browser/classes/activityItemInput.js';
import { ActivityItemPrompt } from '../../../../services/positronConsole/browser/classes/activityItemPrompt.js';
import { RuntimeItemActivity } from '../../../../services/positronConsole/browser/classes/runtimeItemActivity.js';
import { ActivityOutputPlot } from './activityOutputPlot.js';
import { ActivityOutputHtml } from './activityOutputHtml.js';
import { ActivityErrorStream } from './activityErrorStream.js';
import { ActivityOutputStream } from './activityOutputStream.js';
import { ActivityErrorMessage } from './activityErrorMessage.js';
import { ActivityErrorSuggestion } from './activityErrorSuggestion.js';
import { ActivityItemOutputPlot } from '../../../../services/positronConsole/browser/classes/activityItemOutputPlot.js';
import { ActivityItemOutputHtml } from '../../../../services/positronConsole/browser/classes/activityItemOutputHtml.js';
import { ActivityOutputMessage } from './activityOutputMessage.js';
import { ActivityItemErrorMessage } from '../../../../services/positronConsole/browser/classes/activityItemErrorMessage.js';
import { ActivityItemErrorSuggestion } from '../../../../services/positronConsole/browser/classes/activityItemErrorSuggestion.js';
import { IPositronConsoleInstance } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { ActivityItemOutputMessage } from '../../../../services/positronConsole/browser/classes/activityItemOutputMessage.js';
import { ActivityItemStream, ActivityItemStreamType } from '../../../../services/positronConsole/browser/classes/activityItemStream.js';

// RuntimeActivityProps interface.
export interface RuntimeActivityProps {
	fontInfo: FontInfo;
	runtimeItemActivity: RuntimeItemActivity;
	version: number;
	positronConsoleInstance: IPositronConsoleInstance;
}

/**
 * RuntimeActivity component.
 * @param props A RuntimeActivityProps that contains the component properties.
 * @returns The memoized component.
 */
export const RuntimeActivity = memo((props: RuntimeActivityProps) => {
	const linkSource = {
		sessionId: props.positronConsoleInstance.sessionId,
		languageId: props.positronConsoleInstance.runtimeMetadata.languageId,
	};

	return (
		<div className='runtime-activity' data-execution-id={props.runtimeItemActivity.id}>
			{props.runtimeItemActivity.activityItems.map(activityItem => {
				if (activityItem instanceof ActivityItemInput) {
					return (
						<ActivityInput
							key={activityItem.id}
							activityItemInput={activityItem}
							fontInfo={props.fontInfo}
							positronConsoleInstance={props.positronConsoleInstance}
						/>
					);
				} else if (activityItem instanceof ActivityItemStream) {
					if (activityItem.type === ActivityItemStreamType.OUTPUT) {
						return (
							<ActivityOutputStream
								key={activityItem.id}
								activityItemStream={activityItem}
								linkSource={linkSource}
							/>);
					} else if (activityItem.type === ActivityItemStreamType.ERROR) {
						return (
							<ActivityErrorStream
								key={activityItem.id}
								activityItemStream={activityItem}
								linkSource={linkSource}
							/>
						);
					} else {
						// This indicates a bug. A new stream type was added but not handled here.
						return null;
					}
				} else if (activityItem instanceof ActivityItemPrompt) {
					return (
						<ActivityPrompt
							key={activityItem.id}
							activityItemPrompt={activityItem}
							positronConsoleInstance={props.positronConsoleInstance}
						/>
					);
				} else if (activityItem instanceof ActivityItemOutputHtml) {
					return (
						<ActivityOutputHtml
							key={activityItem.id}
							activityItemOutputHtml={activityItem}
						/>
					);
				} else if (activityItem instanceof ActivityItemOutputMessage) {
					return (
						<ActivityOutputMessage
							key={activityItem.id}
							activityItemOutputMessage={activityItem}
							linkSource={linkSource}
						/>
					);
				} else if (activityItem instanceof ActivityItemOutputPlot) {
					return (
						<ActivityOutputPlot
							key={activityItem.id}
							activityItemOutputPlot={activityItem}
						/>
					);
				} else if (activityItem instanceof ActivityItemErrorMessage) {
					return (
						<ActivityErrorMessage
							key={activityItem.id}
							activityItemErrorMessage={activityItem}
							code={getInputCode(props.runtimeItemActivity)}
							positronConsoleInstance={props.positronConsoleInstance}
						/>
					);
				} else if (activityItem instanceof ActivityItemErrorSuggestion) {
					return (
						<ActivityErrorSuggestion
							key={activityItem.id}
							activityItemErrorSuggestion={activityItem}
						/>
					);
				} else {
					// This indicates a bug. A new activity item was added but not handled here.
					return null;
				}
			})}
		</div>
	);
}, (prev, next) =>
	// Skip re-render when the activity instance, its mutation version, and
	// the other referenced props are all unchanged. `version` is compared as
	// a scalar snapshot rather than via runtimeItemActivity.version because
	// prev and next hold the same instance - reading .version off both would
	// always return the current value and defeat memoization.
	prev.runtimeItemActivity === next.runtimeItemActivity &&
	prev.version === next.version &&
	prev.fontInfo === next.fontInfo &&
	prev.positronConsoleInstance === next.positronConsoleInstance
);

/**
 * Get the code an activity ran, for errors sent to an assistant.
 *
 * The first input is the right one even if the activity holds more than one.
 * An activity is one execution: the console keys it by the execution's id,
 * and every item it receives carries that id as its parent. When the runtime
 * echoes the input, `RuntimeItemActivity.addActivityItem` swaps the echo in
 * for the provisional input it replaces, so a second input item is only ever
 * a repeat echo of the same submission, never different code.
 *
 * @returns The code, or undefined when the activity has no input (e.g. a
 *   silent execution, or one trimmed from the scrollback) or it is blank.
 */
function getInputCode(runtimeItemActivity: RuntimeItemActivity): string | undefined {
	const input = runtimeItemActivity.activityItems.find(activityItem => activityItem instanceof ActivityItemInput);
	return input?.code.trim() ? input.code : undefined;
}
