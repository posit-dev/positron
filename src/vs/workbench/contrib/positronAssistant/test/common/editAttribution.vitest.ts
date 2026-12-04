/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { changeStates, IChange } from '../../common/editAttribution.js';
import { IPositronTrackedEditState } from '../../common/positronEditReview.js';

/** The file as lines `a` to `e`, with the given lines replaced. */
function file(replaced: Record<string, string> = {}): string {
	return ['a', 'b', 'c', 'd', 'e'].map(line => replaced[line] ?? line).join('\n') + '\n';
}

/** Five groups of edits, each changing one line of the file in turn. */
const oneLineEach: IChange[] = ['a', 'b', 'c', 'd', 'e'].map((_line, i, lines) => {
	const changed = (count: number) => Object.fromEntries(lines.slice(0, count).map(old => [old, old.toUpperCase()]));
	return { before: file(changed(i)), after: file(changed(i + 1)) };
});
const allChanged = file({ a: 'A', b: 'B', c: 'C', d: 'D', e: 'E' });

describe('changeStates', () => {
	it.each<[string, string, string, IPositronTrackedEditState[]]>([
		['nothing reviewed yet', file(), allChanged, ['pending', 'pending', 'pending', 'pending', 'pending']],
		['the first two kept', file({ a: 'A', b: 'B' }), allChanged, ['kept', 'kept', 'pending', 'pending', 'pending']],
		['the third undone', file(), file({ a: 'A', b: 'B', d: 'D', e: 'E' }), ['pending', 'pending', 'undone', 'pending', 'pending']],
		['all settled, the third undone', file({ a: 'A', b: 'B', d: 'D', e: 'E' }), file({ a: 'A', b: 'B', d: 'D', e: 'E' }), ['kept', 'kept', 'undone', 'kept', 'kept']],
	])('tells each change apart: %s', (_name, baseline, current, expected) => {
		expect(changeStates(oneLineEach, baseline, current)).toEqual(expected);
	});

	it('is pending while any of a change is, and partial once settled both ways', () => {
		const both = [{ before: file(), after: file({ a: 'A', e: 'E' }) }];

		expect(changeStates(both, file({ a: 'A' }), file({ a: 'A', e: 'E' }))).toEqual(['pending']);
		expect(changeStates(both, file({ a: 'A' }), file({ a: 'A' }))).toEqual(['partial']);
	});

	it.each<[IPositronTrackedEditState, string, string]>([
		['pending', file(), 'a\nb\nd\ne\n'],
		['kept', 'a\nb\nd\ne\n', 'a\nb\nd\ne\n'],
		['undone', file(), file()],
	])('is %s for a deleted line', (expected, baseline, current) => {
		const deletion = [{ before: file(), after: 'a\nb\nd\ne\n' }];

		expect(changeStates(deletion, baseline, current)).toEqual([expected]);
	});

	it('gives a change rewritten by a later one the outcome of the file', () => {
		const rewritten = [
			{ before: file(), after: file({ c: 'C1' }) },
			{ before: file({ c: 'C1' }), after: file({ c: 'C2' }) },
		];

		expect(changeStates(rewritten, file({ c: 'C2' }), file({ c: 'C2' }))).toEqual(['kept', 'kept']);
		expect(changeStates(rewritten, file(), file())).toEqual(['undone', 'undone']);
	});

	it('does not count edits made between the changes as a change', () => {
		const userEdited = [
			{ before: file(), after: file({ a: 'A' }) },
			// The user changed `e` before the second change.
			{ before: file({ a: 'A', e: 'mine' }), after: file({ a: 'A', c: 'C', e: 'mine' }) },
		];

		expect(changeStates(userEdited, file({ a: 'A', e: 'mine' }), file({ a: 'A', c: 'C', e: 'mine' }))).toEqual(['kept', 'pending']);
	});

	it('tracks a created file', () => {
		const created = [{ before: undefined, after: 'x <- 1\n' }];

		expect(changeStates(created, '', 'x <- 1\n')).toEqual(['pending']);
		expect(changeStates(created, 'x <- 1\n', 'x <- 1\n')).toEqual(['kept']);
	});

	it('keeps a deleted line that a later change adds again as a copy elsewhere', () => {
		const braces = (count: number) => Array.from({ length: count }, () => '}').join('\n');
		const changes = [
			{ before: braces(12), after: braces(11) },
			{ before: braces(11), after: braces(12) },
		];

		expect(changeStates(changes, braces(12), braces(12))).toEqual(['kept', 'kept']);
		// A repeated line put back is still undone.
		expect(changeStates([changes[0]], braces(12), braces(12))).toEqual(['undone']);
	});

	it('does not count edits made after the last change as undone', () => {
		const changes = [{ before: 'a\nb\nc\n', after: 'a\nX\nc\n' }];

		expect(changeStates(changes, 'a\nb\nc\n', 'a\nY\nc\n')).toEqual(['pending']);
		expect(changeStates(changes, 'a\nY\nc\n', 'a\nY\nc\n')).toEqual(['kept']);
	});

	it('is undone for a rejected change next to a line edited outside the review', () => {
		const inserted = [{ before: 'a\nb\nc', after: 'a\nb\nX\nc' }];
		const replaced = [{ before: 'a\nb\nc\nd', after: 'a\nX\nc\nd' }];

		expect(changeStates(inserted, 'a\nB\nc', 'a\nB\nc')).toEqual(['undone']);
		expect(changeStates(replaced, 'a\nb\nC\nd', 'a\nb\nC\nd')).toEqual(['undone']);
	});

	it('is pending for a later change to a line kept in review', () => {
		const changes = [
			{ before: file(), after: file({ c: 'X' }) },
			{ before: file({ c: 'X' }), after: file({ c: 'Z' }) },
		];

		expect(changeStates(changes, file({ c: 'X' }), file({ c: 'Z' }))).toEqual(['kept', 'pending']);
	});

	it('keeps every change when the file ends as the last change left it', () => {
		// A small seeded generator, so that a failure can be reproduced.
		let seed = 17564;
		const random = (count: number) => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed % count;
		};
		// Repeated lines, as closing braces and blank lines are in code.
		const alphabet = ['}', '', ')', 'x', 'y'];
		const edit = (text: string) => {
			const result = text.split('\n');
			for (let n = 1 + random(3); n > 0; n--) {
				const at = random(result.length + 1);
				const kind = random(3);
				if (kind === 0 || result.length === 0) {
					result.splice(at, 0, alphabet[random(alphabet.length)]);
				} else if (kind === 1) {
					result.splice(Math.min(at, result.length - 1), 1);
				} else {
					result[Math.min(at, result.length - 1)] = alphabet[random(alphabet.length)];
				}
			}
			return result.join('\n');
		};

		const failures: string[] = [];
		for (let trial = 0; trial < 500; trial++) {
			const changes: IChange[] = [];
			let text = Array.from({ length: 4 + random(8) }, () => alphabet[random(alphabet.length)]).join('\n');
			for (let n = 2 + random(4); n > 0; n--) {
				const after = edit(text);
				if (after !== text) {
					changes.push({ before: text, after });
				}
				text = after;
			}
			const states = changeStates(changes, text, text);
			if (states.some(state => state !== 'kept')) {
				failures.push(JSON.stringify({ changes, states }));
			}
		}

		// Show only the first few failures, to keep the report short.
		expect(failures.slice(0, 3)).toEqual([]);
	});
});
