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
 * Finds the history entry that best completes the given prefix, ranked by
 * frecency: each time an input was entered adds to its score, and older
 * entries add exponentially less than recent ones. Times an input followed
 * the most recent input count extra. Runs that raised an error are ignored.
 *
 * @param entries The input history entries, oldest first.
 * @param prefix The text typed so far.
 * @param now The current time, in milliseconds since the Epoch.
 * @returns The input that completes the prefix, or undefined if no entry matches.
 */
export function findHistorySuggestion(entries: readonly IInputHistoryEntry[], prefix: string, now: number): string | undefined {
	const succeeded = entries.filter(entry => !entry.failed);
	const scores = new Map<string, number>();
	for (const entry of succeeded) {
		const input = entry.input.trimEnd();
		if (input.length > prefix.length && input.startsWith(prefix)) {
			scores.set(input, (scores.get(input) ?? 0) + recency(entry, now));
		}
	}

	const next = scoreNextInputs(succeeded, now).scores;
	let best: string | undefined;
	let bestScore = 0;
	for (const [input, frecency] of scores) {
		const score = frecency + FOLLOW_WEIGHT * (next.get(input)?.weight ?? 0);
		if (score >= bestScore) {
			best = input;
			bestScore = score;
		}
	}
	return best;
}

/**
 * Finds the input that usually follows the most recent input, ignoring runs
 * that raised an error. Nothing follows a run that raised an error.
 *
 * @param entries The input history entries, oldest first.
 * @param now The current time, in milliseconds since the Epoch.
 * @returns The input that followed most of the most recent input's earlier
 * runs, if it did so often enough; otherwise, undefined.
 */
export function findNextInput(entries: readonly IInputHistoryEntry[], now: number): string | undefined {
	if (entries.at(-1)?.failed) {
		return undefined;
	}
	const { scores, total } = scoreNextInputs(entries.filter(entry => !entry.failed), now);
	for (const [input, score] of scores) {
		if (score.count >= NEXT_INPUT_MINIMUM_COUNT && score.weight / total >= NEXT_INPUT_MINIMUM_SHARE) {
			return input;
		}
	}
	return undefined;
}
