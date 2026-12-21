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
 * Splits an output line's runs at link boundaries and gives the linked pieces a hyperlink.
 * Each piece keeps its run's format. Runs that already have a hyperlink (OSC 8) keep it.
 *
 * @param outputLine The output line.
 * @param links The links, sorted by start, not overlapping, and within the line's text.
 * @returns The input line when there are no links; otherwise a new line.
 */
export function applyOutputLineLinks(outputLine: ANSIOutputLine, links: readonly IOutputLineLink[]): ANSIOutputLine {
	if (!links.length) {
		return outputLine;
	}

	const outputRuns: ANSIOutputRun[] = [];
	let runStart = 0;
	let linkIndex = 0;

	for (const run of outputLine.outputRuns) {
		const runEnd = runStart + run.text.length;

		if (run.hyperlink || !run.text.length) {
			outputRuns.push(run);
			runStart = runEnd;
			continue;
		}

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

			outputRuns.push({
				...run,
				id: `${run.id}:${cursor}`,
				text: run.text.slice(cursor - runStart, pieceEnd - runStart),
				hyperlink: inLink ? toHyperlink(link) : undefined,
			});
			cursor = pieceEnd;
		}

		runStart = runEnd;
	}

	return { ...outputLine, outputRuns };
}

function toHyperlink(link: IOutputLineLink): ANSIHyperlink {
	return {
		url: link.url,
		params: link.params ? new Map(link.params) : undefined,
		tooltip: link.tooltip,
		keepsTextStyle: true,
	};
}
