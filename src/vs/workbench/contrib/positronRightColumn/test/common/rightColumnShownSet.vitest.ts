/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { nextFrontViewGroup, nextShownSet, ShownSetEvent } from '../../common/rightColumnShownSet.js';

const shown = new Set(['plots', 'help']);

describe('nextShownSet', () => {
	it.each<[string, ShownSetEvent, string[]]>([
		['entering a mode keeps allowed view groups with content or no signal',
			{ type: 'enterMode', allowed: [{ id: 'plots', hasContent: false }, { id: 'viewer', hasContent: true }, { id: 'terminal', hasContent: undefined }] },
			['viewer', 'terminal']],
		['entering a mode that allows nothing empties the set', { type: 'enterMode', allowed: [] }, []],
		['opening a view group adds it', { type: 'opened', id: 'terminal' }, ['plots', 'help', 'terminal']],
		['new content adds its view group in any mode', { type: 'newContent', id: 'viewer' }, ['plots', 'help', 'viewer']],
		['content in an allowed view group adds it', { type: 'contentAdded', id: 'console', allowed: true }, ['plots', 'help', 'console']],
		['content in a view group the mode does not allow is ignored', { type: 'contentAdded', id: 'console', allowed: false }, ['plots', 'help']],
		['losing content removes a view group that is not in front', { type: 'contentRemoved', id: 'plots', inFront: false }, ['help']],
		['losing content keeps the view group in front', { type: 'contentRemoved', id: 'plots', inFront: true }, ['plots', 'help']],
		['Hide View removes the view group', { type: 'hidden', id: 'help' }, ['plots']],
	])('%s', (_name, event, expected) => {
		expect([...nextShownSet(shown, event)]).toEqual(expected);
	});

	it('returns the same set when nothing changes', () => {
		expect([
			nextShownSet(shown, { type: 'opened', id: 'plots' }),
			nextShownSet(shown, { type: 'hidden', id: 'viewer' }),
			nextShownSet(shown, { type: 'contentRemoved', id: 'plots', inFront: true }),
		].every(result => result === shown)).toBe(true);
	});
});

describe('nextFrontViewGroup', () => {
	it.each<[string, string, string[], string | undefined]>([
		['picks the next tab after the front one', 'help', ['plots', 'help', 'viewer'], 'viewer'],
		['picks the tab before when the front one is last', 'viewer', ['plots', 'help', 'viewer'], 'help'],
		['picks the first tab when the front one is not in the list', 'terminal', ['plots', 'help'], 'plots'],
		['returns undefined when only the front tab shows', 'plots', ['plots'], undefined],
	])('%s', (_name, front, order, expected) => {
		expect(nextFrontViewGroup(front, order)).toBe(expected);
	});
});
