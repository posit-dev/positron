/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Other dependencies.
import { ANSIOutputLine } from '../../../../../base/common/ansiOutput.js';
import { OutputLines } from '../../../../browser/positronAnsiRenderer/outputLines.js';
import { ConsoleLinkSource, useConsoleOutputLinks } from './useConsoleOutputLinks.js';

// ConsoleOutputLinesProps interface.
export interface ConsoleOutputLinesProps {
	readonly outputLines: readonly ANSIOutputLine[];

	/**
	 * The session that wrote the lines. When set, extensions can contribute links to them.
	 */
	readonly linkSource?: ConsoleLinkSource;
}

/**
 * A remap of the `OutputLines` component that gets the services from the console context. Done to
 * avoid having to prop-drill the services every place we use `OutputLines` in the console. (A lot
 * of places.)
 * @param props A OutputLinesProps that contains the component properties.
 * @returns The rendered component.
 */
export const ConsoleOutputLines = (props: ConsoleOutputLinesProps) => {
	const { linksByLineId, onMouseEnterLine, onMouseLeaveLine } = useConsoleOutputLinks(props.outputLines, props.linkSource);

	// Render.
	return <OutputLines linksByLineId={linksByLineId} outputLines={props.outputLines} onMouseEnterLine={onMouseEnterLine} onMouseLeaveLine={onMouseLeaveLine} />;
};
