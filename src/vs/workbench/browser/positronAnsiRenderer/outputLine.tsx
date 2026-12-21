/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './outputLine.css';

// Other dependencies.
import { ILinkedOutputRun } from './outputLineLinks.js';
import { computeOutputRunStyle, OutputRun } from './outputRun.js';
import { ANSIOutputLine } from '../../../base/common/ansiOutput.js';

// OutputLineProps interface.
export interface OutputLineProps {
	readonly outputLine: ANSIOutputLine;

	/**
	 * The line's runs with links from extensions applied, or undefined for no links.
	 */
	readonly linkedRuns?: readonly ILinkedOutputRun[];

	/**
	 * Called when the mouse enters the line or moves over it.
	 */
	readonly onMouseOverLine?: () => void;

	/**
	 * Called when the mouse leaves the line.
	 */
	readonly onMouseLeave?: () => void;
}

/**
 * OutputLine component.
 * @param props A OutputLineProps that contains the component properties.
 * @returns The rendered component.
 */
export const OutputLine = (props: OutputLineProps) => {
	// If there are no output runs, render a line break for an empty line.
	if (!props.outputLine.outputRuns.length) {
		return <br />;
	}

	// Render.
	return (
		// React can miss the mouseenter of a line that appears under a still mouse, so a move
		// counts as entering too.
		<div onMouseEnter={props.onMouseOverLine} onMouseLeave={props.onMouseLeave} onMouseMove={props.onMouseOverLine}>
			{props.linkedRuns
				? props.linkedRuns.map(({ outputRun, pieces }) => pieces
					// A run split by links stays one box with the run's format, so the line
					// wraps and looks as it did before the split.
					? <span key={outputRun.id} className='output-run output-run-split' style={computeOutputRunStyle(outputRun.format)}>
						{pieces.map(piece => <OutputRun key={piece.id} outputRun={piece} />)}
					</span>
					: <OutputRun key={outputRun.id} outputRun={outputRun} />
				)
				: props.outputLine.outputRuns.map(outputRun =>
					<OutputRun key={outputRun.id} outputRun={outputRun} />
				)
			}
		</div>
	);
};
