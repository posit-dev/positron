/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IInputHistoryEntry } from '../../../services/positronHistory/common/executionHistoryService.js';

/**
 * The time it takes for a history entry's contribution to frecency to halve.
 */
const FRECENCY_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Finds the history entry that best completes the given prefix, ranked by
 * frecency: each time an input was entered adds to its score, and older
 * entries add exponentially less than recent ones.
 *
 * @param entries The input history entries, oldest first.
 * @param prefix The text typed so far.
 * @param now The current time, in milliseconds since the Epoch.
 * @returns The text that completes the prefix, or undefined if no entry matches.
 */
export function findHistorySuggestion(entries: readonly IInputHistoryEntry[], prefix: string, now: number): string | undefined {
	const scores = new Map<string, number>();
	for (const entry of entries) {
		const input = entry.input.trimEnd();
		if (input.length > prefix.length && input.startsWith(prefix)) {
			const age = Math.max(0, now - entry.when);
			scores.set(input, (scores.get(input) ?? 0) + Math.pow(0.5, age / FRECENCY_HALF_LIFE_MS));
		}
	}

	let best: string | undefined;
	let bestScore = 0;
	for (const [input, score] of scores) {
		if (score >= bestScore) {
			best = input;
			bestScore = score;
		}
	}
	return best?.substring(prefix.length);
}
