/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ANSIHyperlink, ANSIOutputLine, ANSIOutputRun } from '../../../base/common/ansiOutput.js';

/**
 * A link to apply to a range of an output line's text.
 *
 * `startIndex` and `length` count UTF-16 code units in the line's text, which is the
 * concatenated text of its output runs.
 */
export interface IOutputLineLink {
	readonly startIndex: number;
	readonly length: number;
	readonly url: string;
	readonly params?: ReadonlyMap<string, string>;
	readonly tooltip?: string;
}

/**
 * An output run, and the pieces that links split it into.
 */
export interface ILinkedOutputRun {
	/** The output run. */
	readonly outputRun: ANSIOutputRun;

	/**
	 * The pieces of the run's text, in order. The linked pieces have a hyperlink. A piece has
	 * no format of its own; it shows the run's format. Undefined when no link touches the run.
	 */
	readonly pieces?: readonly ANSIOutputRun[];
}

/**
 * Splits an output line's runs at link boundaries and gives the linked pieces a hyperlink.
 * Runs that already have a hyperlink (OSC 8) keep it and are not split.
 *
 * @param outputLine The output line.
 * @param links The links, sorted by start, not overlapping, and within the line's text.
 * @returns Each of the line's runs, with its pieces when a link touches it.
 */
export function applyOutputLineLinks(outputLine: ANSIOutputLine, links: readonly IOutputLineLink[]): readonly ILinkedOutputRun[] {
	const linkedRuns: ILinkedOutputRun[] = [];
	let runStart = 0;
	let linkIndex = 0;

	for (const outputRun of outputLine.outputRuns) {
		const runEnd = runStart + outputRun.text.length;

		// Skip links that end at or before the start of the run.
		while (linkIndex < links.length && links[linkIndex].startIndex + links[linkIndex].length <= runStart) {
			linkIndex++;
		}

		if (outputRun.hyperlink || !outputRun.text.length || linkIndex === links.length || links[linkIndex].startIndex >= runEnd) {
			linkedRuns.push({ outputRun });
			runStart = runEnd;
			continue;
		}

		// Build the pieces explicitly. A run from ANSIOutput is a class instance whose fields
		// are getters, so spreading it would drop them.
		const pieces: ANSIOutputRun[] = [];
		let cursor = runStart;
		while (cursor < runEnd) {
			// Skip links that end at or before the cursor.
			while (linkIndex < links.length && links[linkIndex].startIndex + links[linkIndex].length <= cursor) {
				linkIndex++;
			}

			const link = links[linkIndex];
			const inLink = link !== undefined && link.startIndex <= cursor;
			const pieceEnd = inLink
				? Math.min(runEnd, link.startIndex + link.length)
				: Math.min(runEnd, link?.startIndex ?? runEnd);

			pieces.push({
				id: `${outputRun.id}:${cursor}`,
				text: outputRun.text.slice(cursor - runStart, pieceEnd - runStart),
				hyperlink: inLink ? toHyperlink(link) : undefined,
			});
			cursor = pieceEnd;
		}

		linkedRuns.push({ outputRun, pieces });
		runStart = runEnd;
	}

	return linkedRuns;
}

function toHyperlink(link: IOutputLineLink): ANSIHyperlink {
	return {
		url: link.url,
		params: link.params ? new Map(link.params) : undefined,
		tooltip: link.tooltip,
		keepsTextStyle: true,
	};
}
