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
 * The number of times an input must have followed the previous inputs to be suggested as the next input.
 */
const NEXT_INPUT_MINIMUM_COUNT = 3;

/**
 * The share of the previous inputs' earlier runs that an input must have followed to be suggested as the next input.
 */
const NEXT_INPUT_MINIMUM_SHARE = 0.6;

/**
 * The most recent inputs to match, in sequence, against earlier runs of them to find the next input.
 */
const NEXT_INPUT_MAXIMUM_SEQUENCE = 3;

/**
 * The number of earlier sessions an input must have run in to tell whether it is run once per session.
 */
const RUN_ONCE_MINIMUM_SESSIONS = 2;

/**
 * The share of the earlier sessions that ran an input that must have run it once for it to count as run once per session.
 */
const RUN_ONCE_MINIMUM_SHARE = 0.6;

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
 * Identifies a session process: a session from when it starts or restarts.
 *
 * @param sessionId The ID of the session.
 * @param started When the process started, in milliseconds since the Epoch.
 * @returns The process's key; undefined without a session.
 */
function processKey(sessionId: string | undefined, started: number | undefined) {
	return sessionId === undefined ? undefined : `${sessionId}@${started}`;
}

/**
 * Identifies the session process that ran a history entry.
 */
function processOf(entry: IInputHistoryEntry) {
	return processKey(entry.sessionId, entry.started);
}

/**
 * Finds the inputs that are spent in a session process: those it has run that
 * most earlier processes ran only once, such as loading a package.
 *
 * @param entries The input history entries.
 * @param current The key of the process.
 * @returns The spent inputs, without trailing whitespace.
 */
function findSpentInputs(entries: readonly IInputHistoryEntry[], current: string | undefined) {
	const counts = new Map<string, Map<string, number>>();
	for (const entry of entries) {
		const process = processOf(entry);
		if (process !== undefined) {
			const input = entry.input.trimEnd();
			const perProcess = counts.get(input) ?? new Map<string, number>();
			perProcess.set(process, (perProcess.get(process) ?? 0) + 1);
			counts.set(input, perProcess);
		}
	}
	const spent = new Set<string>();
	for (const [input, perProcess] of counts) {
		if (current === undefined || !perProcess.delete(current)) {
			continue;
		}
		const once = [...perProcess.values()].filter(count => count === 1).length;
		if (perProcess.size >= RUN_ONCE_MINIMUM_SESSIONS && once / perProcess.size >= RUN_ONCE_MINIMUM_SHARE) {
			spent.add(input);
		}
	}
	return spent;
}

/**
 * Tells whether one run of a session process follows another closely enough
 * for the second to count as following the first.
 */
function follows(run: IInputHistoryEntry, next: IInputHistoryEntry) {
	return next.when - run.when <= FOLLOW_WINDOW_MS;
}

/**
 * Groups runs by the session process that ran them, so runs in other
 * processes do not come between them, and collapses reruns, so rerunning an
 * input counts as running it once.
 *
 * @param entries The runs, oldest first.
 * @returns The runs of each process, oldest first, by process key.
 */
function runsByProcess(entries: readonly IInputHistoryEntry[]) {
	const processes = new Map<string | undefined, IInputHistoryEntry[]>();
	for (const entry of entries) {
		const runs = processes.get(processOf(entry)) ?? [];
		const previous = runs.at(-1);
		if (previous && previous.input.trimEnd() === entry.input.trimEnd() && follows(previous, entry)) {
			runs[runs.length - 1] = entry;
		} else {
			runs.push(entry);
		}
		processes.set(processOf(entry), runs);
	}
	return processes;
}

/**
 * Scores the inputs that followed earlier runs of a session process's most
 * recent inputs in sequence.
 *
 * @param processes The runs of each process, as `runsByProcess` returns them.
 * @param now The current time, in milliseconds since the Epoch.
 * @param length The number of most recent inputs to match.
 * @param current The key of the process whose most recent inputs to match.
 * @returns For each following input, its recency-weighted score and the number
 * of times it followed; and the recency-weighted number of earlier runs of the
 * sequence. No scores when the process has run fewer inputs or its most recent
 * inputs do not follow one another.
 */
function scoreNextInputs(processes: ReadonlyMap<string | undefined, readonly IInputHistoryEntry[]>, now: number, length: number, current: string | undefined) {
	const scores = new Map<string, { weight: number; count: number }>();
	let total = 0;
	const recent = current === undefined ? [] : processes.get(current)?.slice(-length) ?? [];
	if (recent.length < length || recent.some((run, j) => j > 0 && !follows(recent[j - 1], run))) {
		return { scores, total };
	}
	for (const [process, runs] of processes) {
		// Whether the `length` runs ending at index `end` match the most
		// recent ones and each follows the one before it.
		const matches = (end: number) => {
			for (let j = 0; j < length; j++) {
				if (runs[end - j].input.trimEnd() !== recent[length - 1 - j].input.trimEnd() || (j > 0 && !follows(runs[end - j], runs[end - j + 1]))) {
					return false;
				}
			}
			return true;
		};
		// The current process's latest run is the one being matched.
		const end = process === current ? runs.length - 1 : runs.length;
		for (let i = length - 1; i < end; i++) {
			if (!matches(i)) {
				continue;
			}
			const weight = recency(runs[i], now);
			total += weight;
			const next = runs[i + 1];
			if (next && follows(runs[i], next)) {
				const input = next.input.trimEnd();
				const score = scores.get(input) ?? { weight: 0, count: 0 };
				scores.set(input, { weight: score.weight + weight, count: score.count + 1 });
			}
		}
	}
	return { scores, total };
}

/**
 * Finds the history entries that complete the given prefix. Inputs spent in
 * the session come last, and of the rest, inputs run in the session come
 * first; within each group, inputs are ranked by frecency: each time an input
 * was entered adds to its score, and older entries add exponentially less than
 * recent ones. Times an input followed the session process's most recent input
 * count extra. Runs that raised an error are ignored.
 *
 * @param entries The input history entries, oldest first.
 * @param prefix The text typed so far.
 * @param now The current time, in milliseconds since the Epoch.
 * @param maxLines The most lines an input can have to be suggested.
 * @param sessionId The ID of the current session, if any.
 * @param started When the session's current process started, in milliseconds since the Epoch.
 * @returns The inputs that complete the prefix, best first; of inputs that
 * score the same, the one first entered most recently comes first.
 */
export function findHistorySuggestions(entries: readonly IInputHistoryEntry[], prefix: string, now: number, maxLines: number, sessionId?: string, started?: number): string[] {
	const succeeded = entries.filter(entry => !entry.failed);
	const scores = new Map<string, { frecency: number; inSession: boolean }>();
	for (const entry of succeeded) {
		const input = entry.input.trimEnd();
		if (input.length > prefix.length && input.startsWith(prefix) && lineCount(input) <= maxLines) {
			const score = scores.get(input) ?? { frecency: 0, inSession: false };
			scores.set(input, {
				frecency: score.frecency + recency(entry, now),
				inSession: score.inSession || entry.sessionId === sessionId,
			});
		}
	}

	const current = processKey(sessionId, started);
	const next = scoreNextInputs(runsByProcess(succeeded), now, 1, current).scores;
	const spent = findSpentInputs(succeeded, current);
	return [...scores]
		.map(([input, { frecency, inSession }], order) => ({ input, order, inSession, spent: spent.has(input), score: frecency + FOLLOW_WEIGHT * (next.get(input)?.weight ?? 0) }))
		.sort((a, b) => Number(a.spent) - Number(b.spent) || Number(b.inSession) - Number(a.inSession) || b.score - a.score || b.order - a.order)
		.map(candidate => candidate.input);
}

/**
 * Finds the input that usually follows the current session process's most
 * recent inputs, ignoring runs that raised an error. Up to the last few inputs
 * are matched against earlier runs of them in sequence, longest first, so that
 * an input that recurs in several sequences is followed by what follows it in
 * this one. Nothing follows a run that raised an error, or a process that has
 * run nothing.
 *
 * @param entries The input history entries, oldest first.
 * @param now The current time, in milliseconds since the Epoch.
 * @param maxLines The most lines an input can have to be suggested.
 * @param sessionId The ID of the current session, if any.
 * @param started When the session's current process started, in milliseconds since the Epoch.
 * @returns The input that followed most earlier runs of the longest sequence
 * of most recent inputs that has a usual follower, if it did so often enough,
 * has at most `maxLines` lines, and is not spent in the session; otherwise,
 * undefined.
 */
export function findNextInput(entries: readonly IInputHistoryEntry[], now: number, maxLines: number, sessionId?: string, started?: number): string | undefined {
	const current = processKey(sessionId, started);
	const latest = current === undefined ? undefined : entries.findLast(entry => processOf(entry) === current);
	if (!latest || latest.failed) {
		return undefined;
	}
	const succeeded = entries.filter(entry => !entry.failed);
	const runs = runsByProcess(succeeded);
	for (let length = NEXT_INPUT_MAXIMUM_SEQUENCE; length > 0; length--) {
		const { scores, total } = scoreNextInputs(runs, now, length, current);
		for (const [input, score] of scores) {
			if (score.count >= NEXT_INPUT_MINIMUM_COUNT && score.weight / total >= NEXT_INPUT_MINIMUM_SHARE) {
				return lineCount(input) <= maxLines && !findSpentInputs(succeeded, current).has(input) ? input : undefined;
			}
		}
	}
	return undefined;
}
