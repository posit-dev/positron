/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IInputHistoryEntry } from '../../../services/positronHistory/common/executionHistoryService.js';

/**
 * The time it takes for a history entry's contribution to a score to halve.
 */
const FRECENCY_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The longest time between two inputs for the second to count as following the first.
 */
const FOLLOW_WINDOW_MS = 10 * 60 * 1000;

/**
 * How much more an input that followed the previous input counts than any other run of it.
 */
const FOLLOW_WEIGHT = 3;

/**
 * The number of times an input must have followed the previous input to be suggested as the next input.
 */
const NEXT_INPUT_MINIMUM_COUNT = 3;

/**
 * The share of the previous input's earlier runs that an input must have followed to be suggested as the next input.
 */
const NEXT_INPUT_MINIMUM_SHARE = 0.6;

/**
 * Counts the lines in an input.
 */
function lineCount(input: string) {
	return input.split('\n').length;
}

/**
 * Computes how much a history entry adds to a score: 1 now, halving every half-life.
 */
function recency(entry: IInputHistoryEntry, now: number) {
	return Math.pow(0.5, Math.max(0, now - entry.when) / FRECENCY_HALF_LIFE_MS);
}

/**
 * Scores the inputs that followed earlier runs of the most recent input. A run
 * followed by the same input is not counted, so rerunning an input counts as
 * running it once.
 *
 * @returns For each following input, its recency-weighted score and the number
 * of times it followed; and the recency-weighted number of earlier runs.
 */
function scoreNextInputs(entries: readonly IInputHistoryEntry[], now: number) {
	const scores = new Map<string, { weight: number; count: number }>();
	let total = 0;
	const previous = entries.at(-1)?.input.trimEnd();
	for (let i = 0; i < entries.length - 1; i++) {
		const next = entries[i + 1];
		const input = next.input.trimEnd();
		if (entries[i].input.trimEnd() !== previous || input === previous) {
			continue;
		}
		const weight = recency(entries[i], now);
		total += weight;
		if (next.when - entries[i].when <= FOLLOW_WINDOW_MS) {
			const score = scores.get(input) ?? { weight: 0, count: 0 };
			scores.set(input, { weight: score.weight + weight, count: score.count + 1 });
		}
	}
	return { scores, total };
}

/**
 * Finds the history entries that complete the given prefix. Inputs run since
 * the session started come first; within each group, inputs are ranked by
 * frecency: each time an input was entered adds to its score, and older
 * entries add exponentially less than recent ones. Times an input followed
 * the most recent input count extra. Runs that raised an error are ignored.
 *
 * @param entries The input history entries, oldest first.
 * @param prefix The text typed so far.
 * @param now The current time, in milliseconds since the Epoch.
 * @param maxLines The most lines an input can have to be suggested.
 * @param sessionStart The time the session started, in milliseconds since the
 * Epoch; by default, all entries count as run in the session.
 * @returns The inputs that complete the prefix, best first; of inputs that
 * score the same, the one first entered most recently comes first.
 */
export function findHistorySuggestions(entries: readonly IInputHistoryEntry[], prefix: string, now: number, maxLines: number, sessionStart = 0): string[] {
	const succeeded = entries.filter(entry => !entry.failed);
	const scores = new Map<string, { frecency: number; inSession: boolean }>();
	for (const entry of succeeded) {
		const input = entry.input.trimEnd();
		if (input.length > prefix.length && input.startsWith(prefix) && lineCount(input) <= maxLines) {
			const score = scores.get(input) ?? { frecency: 0, inSession: false };
			scores.set(input, {
				frecency: score.frecency + recency(entry, now),
				inSession: score.inSession || entry.when >= sessionStart,
			});
		}
	}

	const next = scoreNextInputs(succeeded, now).scores;
	return [...scores]
		.map(([input, { frecency, inSession }], order) => ({ input, order, inSession, score: frecency + FOLLOW_WEIGHT * (next.get(input)?.weight ?? 0) }))
		.sort((a, b) => Number(b.inSession) - Number(a.inSession) || b.score - a.score || b.order - a.order)
		.map(candidate => candidate.input);
}

/**
 * Finds the input that usually follows the most recent input, ignoring runs
 * that raised an error. Nothing follows a run that raised an error.
 *
 * @param entries The input history entries, oldest first.
 * @param now The current time, in milliseconds since the Epoch.
 * @param maxLines The most lines an input can have to be suggested.
 * @returns The input that followed most of the most recent input's earlier
 * runs, if it did so often enough and has at most `maxLines` lines;
 * otherwise, undefined.
 */
export function findNextInput(entries: readonly IInputHistoryEntry[], now: number, maxLines: number): string | undefined {
	if (entries.at(-1)?.failed) {
		return undefined;
	}
	const { scores, total } = scoreNextInputs(entries.filter(entry => !entry.failed), now);
	for (const [input, score] of scores) {
		if (score.count >= NEXT_INPUT_MINIMUM_COUNT && score.weight / total >= NEXT_INPUT_MINIMUM_SHARE) {
			return lineCount(input) <= maxLines ? input : undefined;
		}
	}
	return undefined;
}
