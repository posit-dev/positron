/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './outputLines.css';

// Other dependencies.
import { OutputLine } from './outputLine.js';
import { ANSIOutputLine } from '../../../base/common/ansiOutput.js';
import { applyOutputLineLinks, IOutputLineLink } from './outputLineLinks.js';

// OutputLinesProps interface.
export interface OutputLinesProps {
	readonly outputLines: readonly ANSIOutputLine[];

	/**
	 * Links to apply to the lines, keyed by line id. The Console passes links that extensions
	 * provide; other users of this component pass nothing.
	 */
	readonly linksByLineId?: ReadonlyMap<string, readonly IOutputLineLink[]>;

	/**
	 * Called when the mouse enters a line or moves over it. The Console uses it to ask extensions for links.
	 */
	readonly onMouseOverLine?: (outputLine: ANSIOutputLine) => void;

	/**
	 * Called when the mouse leaves a line.
	 */
	readonly onMouseLeaveLine?: (outputLine: ANSIOutputLine) => void;
}

/**
 * OutputLines component.
 * @param props A OutputLinesProps that contains the component properties.
 * @returns The rendered component.
 */
export const OutputLines = (props: OutputLinesProps) => {
	// Render.
	return (
		<>
			{props.outputLines.map(outputLine => {
				const links = props.linksByLineId?.get(outputLine.id);
				return (
					<OutputLine
						key={outputLine.id}
						linkedRuns={links ? applyOutputLineLinks(outputLine, links) : undefined}
						outputLine={outputLine}
						onMouseLeave={props.onMouseLeaveLine && (() => props.onMouseLeaveLine?.(outputLine))}
						onMouseOverLine={props.onMouseOverLine && (() => props.onMouseOverLine?.(outputLine))}
					/>
				);
			})}
		</>
	);
};
