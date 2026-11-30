/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { LcsDiff } from '../../../../base/common/diff/diff.js';
import { IPositronTrackedEditState } from './positronEditReview.js';

/** One group of edits' change to a file: its text before and after; undefined while it does not exist. */
export interface IChange {
	readonly before: string | undefined;
	readonly after: string | undefined;
}

/** A line of the file, and which change wrote it. */
interface ILine {
	readonly text: string;
	/** The index of the change that added the line; undefined for lines it did not add. */
	readonly owner: number | undefined;
	/** The line's index in the text before the first change; undefined for lines added since. */
	readonly origin: number | undefined;
	/**
	 * Set once the line is deleted, with the index of the change that deleted
	 * it; `by` is undefined when it was deleted outside the changes. A deleted
	 * line keeps its place in the file, so that a copy of it put back there
	 * can be told apart from a copy elsewhere.
	 */
	readonly deleted?: { readonly by: number | undefined };
}

/**
 * What became of each of `changes`, made in order to one file, as the user
 * reviews them. `baseline` is the file with the changes kept so far and
 * `current` is the file as the editor has it; once the review is over, both
 * are the file's final text.
 *
 * Each line a change added, or original line it deleted, is kept when the
 * baseline has the change, pending when only the editor does, and undone when
 * neither does. A change whose lines were all rewritten by later changes
 * shares the outcome of the file as a whole.
 *
 * A deleted line is put back only when its text is back in its place. Added
 * lines replaced by more text than puts back deleted lines and replaces
 * lines no change added were edited outside the review, for example by a
 * formatter or a shell command, and still count as present.
 */
export function changeStates(changes: readonly IChange[], baseline: string, current: string): IPositronTrackedEditState[] {
	let file: ILine[] = lines(changes[0]?.before).map((text, origin) => ({ text, owner: undefined, origin }));
	changes.forEach((change, index) => {
		// The file may have been edited outside the changes since the previous one.
		file = rebase(file, lines(change.before), undefined);
		file = rebase(file, lines(change.after), index);
	});

	const inBaseline = present(file, lines(baseline));
	const inCurrent = present(file, lines(current));

	const outcomes = changes.map(() => new Set<IPositronTrackedEditState>());
	const all = new Set<IPositronTrackedEditState>();
	const add = (owner: number, outcome: IPositronTrackedEditState) => {
		outcomes[owner].add(outcome);
		all.add(outcome);
	};
	file.forEach((line, i) => {
		if (!line.deleted) {
			if (line.owner !== undefined) {
				add(line.owner, inBaseline[i] ? 'kept' : inCurrent[i] ? 'pending' : 'undone');
			}
		} else if (line.deleted.by !== undefined && line.origin !== undefined) {
			// A deleted line is present when it was put back.
			add(line.deleted.by, !inBaseline[i] ? 'kept' : inCurrent[i] ? 'undone' : 'pending');
		}
	});
	const whole = combine(all);
	return outcomes.map(outcome => outcome.size > 0 ? combine(outcome) : whole);
}

function lines(text: string | undefined): string[] {
	return text === undefined || text === '' ? [] : text.split('\n');
}

/** For each line of `from`, its index in `to`, or undefined when `to` lacks it. */
function match(from: readonly string[], to: readonly string[]): (number | undefined)[] {
	const result: (number | undefined)[] = [];
	let i = 0;
	let j = 0;
	const { changes } = new LcsDiff({ getElements: () => [...from] }, { getElements: () => [...to] }).ComputeDiff(false);
	for (const change of changes) {
		while (i < change.originalStart) {
			result[i++] = j++;
		}
		for (let k = 0; k < change.originalLength; k++) {
			result[i++] = undefined;
		}
		j += change.modifiedLength;
	}
	while (i < from.length) {
		result[i++] = j++;
	}
	return result;
}

/** For each line of `file`, its index in `to`, or undefined when `to` lacks it or the line is deleted. */
function matchLines(file: readonly ILine[], to: readonly string[]): (number | undefined)[] {
	const live = file.filter(line => !line.deleted);
	const matched = match(live.map(line => line.text), to);
	let i = 0;
	return file.map(line => line.deleted ? undefined : matched[i++]);
}

/**
 * Carry `file` over to `target`: lines both share keep their owner, lines
 * only `target` has belong to `owner`, and lines `target` drops are marked as
 * deleted by `owner`.
 */
function rebase(file: readonly ILine[], target: readonly string[], owner: number | undefined): ILine[] {
	const matched = matchLines(file, target);
	const result: ILine[] = [];
	let next = 0;
	const addUpTo = (end: number) => {
		while (next < end) {
			result.push({ text: target[next++], owner, origin: undefined });
		}
	};
	file.forEach((line, i) => {
		const j = matched[i];
		if (line.deleted) {
			result.push(line);
		} else if (j === undefined) {
			result.push({ ...line, deleted: { by: owner } });
		} else {
			addUpTo(j);
			result.push(line);
			next++;
		}
	});
	addUpTo(target.length);
	return result;
}

/**
 * Whether each line of `file` is in `target`. A line a change deleted is
 * present when `target` put it back: its text is among the lines `target` has
 * in its place. An added line `target` lacks is present when the lines in its
 * place are more than put back deleted lines and replace lines no change
 * added, since some were then edited outside the review.
 */
function present(file: readonly ILine[], target: readonly string[]): boolean[] {
	const matched = matchLines(file, target);
	const result = file.map(() => false);
	// The lines of `file` that `target` lacks, and where the lines `target` has in their place start.
	let gap: number[] = [];
	let start = 0;
	const closeGap = (end: number) => {
		const unmatched = target.slice(start, end);
		for (const i of gap) {
			const at = file[i].deleted?.by !== undefined ? unmatched.indexOf(file[i].text) : -1;
			if (at >= 0) {
				unmatched.splice(at, 1);
				result[i] = true;
			}
		}
		// The remaining lines replace the gap's lines that no change added before any it did.
		const replaced = gap.filter(i => !file[i].deleted && file[i].owner === undefined).length;
		if (unmatched.length > replaced) {
			for (const i of gap) {
				if (!file[i].deleted) {
					result[i] = true;
				}
			}
		}
		gap = [];
	};
	file.forEach((_line, i) => {
		const j = matched[i];
		if (j === undefined) {
			gap.push(i);
		} else {
			closeGap(j);
			result[i] = true;
			start = j + 1;
		}
	});
	closeGap(target.length);
	return result;
}

function combine(outcomes: ReadonlySet<IPositronTrackedEditState>): IPositronTrackedEditState {
	if (outcomes.has('pending')) {
		return 'pending';
	}
	return outcomes.size === 1 ? [...outcomes][0] : outcomes.size === 0 ? 'kept' : 'partial';
}
