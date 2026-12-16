/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { positronRightColumnBodyZone, PositronRightColumnGroupsModel } from '../../auxiliarybar/positronRightColumnGroupsModel.js';

/** A model with two groups: the first holds a and b (b shown), the second holds c. */
function twoGroups() {
	const model = new PositronRightColumnGroupsModel();
	const first = model.getGroups()[0].id;
	model.addTab('a', first);
	model.addTab('b', first);
	const second = model.addGroup().id;
	model.addTab('c', second);
	return { model, first, second };
}

describe('PositronRightColumnGroupsModel', () => {
	it('starts with one empty group that is the last focused one', () => {
		const model = new PositronRightColumnGroupsModel();
		const [group] = model.getGroups();
		expect({ groups: model.getGroups(), lastFocused: model.lastFocusedGroupId, empty: model.isEmpty() })
			.toEqual({ groups: [{ id: group.id, tabs: [], shown: undefined }], lastFocused: group.id, empty: true });
	});

	it('adds a tab at the end of a group and shows it', () => {
		const { model, first } = twoGroups();
		expect(model.getGroup(first)).toEqual({ id: first, tabs: ['a', 'b'], shown: 'b' });
	});

	it('moves a tab between groups and removes the group it emptied', () => {
		const { model, first, second } = twoGroups();
		const result = model.addTab('c', first, 0);
		expect({ result, groups: model.getGroups() }).toEqual({
			result: { groupId: first, emptiedGroupIds: [second] },
			groups: [{ id: first, tabs: ['c', 'a', 'b'], shown: 'c' }],
		});
	});

	it('reorders a tab inside its own group', () => {
		const { model, first } = twoGroups();
		model.addTab('b', first, 0);
		expect(model.getGroup(first)).toEqual({ id: first, tabs: ['b', 'a'], shown: 'b' });
	});

	it('shows the next tab after the shown tab closes, or the one before when it was last', () => {
		const model = new PositronRightColumnGroupsModel();
		const group = model.getGroups()[0].id;
		model.addTab('a', group);
		model.addTab('b', group);
		model.addTab('c', group);
		model.showTab('b');
		const afterMiddle = model.closeTab('b');
		const afterLast = model.closeTab('c');
		expect({ afterMiddle, afterLast }).toEqual({
			afterMiddle: { groupId: group, nextShown: 'c', groupRemoved: false },
			afterLast: { groupId: group, nextShown: 'a', groupRemoved: false },
		});
	});

	it('removes a group whose last tab closes, and moves last focus to a group that is left', () => {
		const { model, first, second } = twoGroups();
		model.setLastFocused(second);
		const result = model.closeTab('c');
		expect({ result, groups: model.getGroups().map(g => g.id), lastFocused: model.lastFocusedGroupId })
			.toEqual({ result: { groupId: second, nextShown: undefined, groupRemoved: true }, groups: [first], lastFocused: first });
	});

	it('keeps the last group when its last tab closes', () => {
		const model = new PositronRightColumnGroupsModel();
		const group = model.getGroups()[0].id;
		model.addTab('a', group);
		expect({ result: model.closeTab('a'), empty: model.isEmpty(), groups: model.getGroups().length })
			.toEqual({ result: { groupId: group, nextShown: undefined, groupRemoved: false }, empty: true, groups: 1 });
	});

	it('does nothing when a tab that no group holds closes', () => {
		const { model } = twoGroups();
		expect(model.closeTab('x')).toEqual({ groupId: undefined, nextShown: undefined, groupRemoved: false });
	});

	it('joins every tab into the last focused group and keeps its shown tab', () => {
		const { model, second } = twoGroups();
		model.setLastFocused(second);
		const target = model.joinAll();
		expect({ target, groups: model.getGroups() }).toEqual({ target: second, groups: [{ id: second, tabs: ['a', 'b', 'c'], shown: 'c' }] });
	});

	it('restores saved groups, drops a tab saved twice, and fixes a shown tab that is not in its group', () => {
		const model = new PositronRightColumnGroupsModel();
		model.restore([{ id: 4, tabs: ['a', 'b'], shown: 'z' }, { id: 7, tabs: ['b', 'c'], shown: 'c' }], 7);
		const added = model.addGroup();
		expect({ groups: model.getGroups(), lastFocused: model.lastFocusedGroupId, addedId: added.id }).toEqual({
			groups: [{ id: 4, tabs: ['a', 'b'], shown: 'a' }, { id: 7, tabs: ['c'], shown: 'c' }, { id: 8, tabs: [], shown: undefined }],
			lastFocused: 7,
			addedId: 8,
		});
	});

	it('adds a tab without showing it, unless the group shows no tab yet', () => {
		const model = new PositronRightColumnGroupsModel();
		const group = model.lastFocusedGroupId;
		model.addTab('a', group, undefined, false);
		model.addTab('b', group, undefined, false);
		expect(model.getGroup(group)).toEqual({ id: group, tabs: ['a', 'b'], shown: 'a' });
	});

	it('restores one empty group when the saved layout has none', () => {
		const model = new PositronRightColumnGroupsModel();
		model.restore([], undefined);
		expect({ groups: model.getGroups().length, empty: model.isEmpty() }).toEqual({ groups: 1, empty: true });
	});

	it('picks the nearest edge in the outer quarter of a group, and the middle elsewhere', () => {
		expect([
			positronRightColumnBodyZone(0.5, 0.5),
			positronRightColumnBodyZone(0.1, 0.5),
			positronRightColumnBodyZone(0.95, 0.5),
			positronRightColumnBodyZone(0.5, 0.05),
			positronRightColumnBodyZone(0.2, 0.9),
		]).toEqual([
			{ kind: 'center' },
			{ kind: 'edge', side: 'left' },
			{ kind: 'edge', side: 'right' },
			{ kind: 'edge', side: 'up' },
			{ kind: 'edge', side: 'down' },
		]);
	});
});
