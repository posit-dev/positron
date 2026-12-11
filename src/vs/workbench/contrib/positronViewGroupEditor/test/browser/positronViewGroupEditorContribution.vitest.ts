/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IEditorPaneRegistry } from '../../../../browser/editor.js';
import { EditorExtensions } from '../../../../common/editor.js';
import { OUTPUT_VIEW_ID } from '../../../../services/output/common/output.js';
import { POSITRON_HISTORY_VIEW_ID } from '../../../../services/positronHistory/common/positronHistory.js';
import { POSITRON_PLOTS_CONTAINER_ID } from '../../../../services/positronPlots/common/positronPlots.js';
import { TUNNEL_VIEW_CONTAINER_ID } from '../../../../services/remote/common/remoteExplorerService.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { DEBUG_CONSOLE_CONTAINER_ID, HELP_CONTAINER_ID, HISTORY_CONTAINER_ID, MOVE_VIEW_GROUP_TO_EDITOR_COMMAND_ID, MOVE_VIEW_GROUP_TO_RIGHT_COLUMN_COMMAND_ID, OUTPUT_CONTAINER_ID, PLOTS_CONTAINER_ID, PORTS_CONTAINER_ID, PROBLEMS_CONTAINER_ID, SESSION_CONTAINER_ID, VIEW_GROUP_EDITOR_SCHEME, VIEW_ONLY_EDITOR_GROUPS_KEY, VIEWER_CONTAINER_ID } from '../../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { DEBUG_PANEL_ID } from '../../../debug/common/debug.js';
import { Markers } from '../../../markers/common/markers.js';
import { POSITRON_HELP_VIEW_ID } from '../../../positronHelp/browser/positronHelpService.js';
import { POSITRON_PREVIEW_VIEW_ID } from '../../../positronPreview/browser/positronPreviewSevice.js';
import { POSITRON_SESSION_VIEW_ID } from '../../../positronSession/browser/positronSessionContainer.js';
import { PositronViewGroupEditorContribution, removeViewOnlyEditorGroups } from '../../browser/positronViewGroupEditor.contribution.js';
import { PositronViewGroupEditorInput } from '../../browser/positronViewGroupEditorInput.js';

/** A storage service that records what is read, written, and removed. */
function recordingStorage(initial: Record<string, string>) {
	const values = new Map(Object.entries(initial));
	const calls: string[] = [];
	const service = stubInterface<IStorageService>({
		get: ((key: string) => { calls.push(`get ${key}`); return values.get(key); }) as IStorageService['get'],
		store: (key: string) => { calls.push(`store ${key}`); },
		remove: (key: string) => { calls.push(`remove ${key}`); values.delete(key); },
	});
	return { service, calls };
}

/** An editor groups service over the given groups, each with an id and a tab count. */
function editorGroups(groups: { id: number; count: number }[]) {
	let current = groups.map(({ id, count }) => stubInterface<IEditorGroup>({ id, count, editors: [] }));
	const removed: number[] = [];
	const service = stubInterface<IEditorGroupsService>({
		whenRestored: Promise.resolve(),
		get groups() { return current; },
		get count() { return current.length; },
		getGroup: id => current.find(group => group.id === id),
		removeGroup: group => {
			const id = typeof group === 'number' ? group : group.id;
			removed.push(id);
			current = current.filter(candidate => candidate.id !== id);
		},
	});
	return { service, removed };
}

function registered() {
	return {
		moveToEditor: !!CommandsRegistry.getCommand(MOVE_VIEW_GROUP_TO_EDITOR_COMMAND_ID),
		moveToRightColumn: !!CommandsRegistry.getCommand(MOVE_VIEW_GROUP_TO_RIGHT_COLUMN_COMMAND_ID),
		editorPane: !!Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).getEditorPane(new PositronViewGroupEditorInput('test', 'Test', undefined)),
	};
}

describe('view groups in editor tabs, startup', () => {
	afterEach(() => setNewUIEnabled(false));

	it('setting off, nothing remembered: one storage read, nothing registered, no service created', async () => {
		const storage = recordingStorage({});
		const groups = editorGroups([{ id: 1, count: 2 }, { id: 2, count: 0 }]);
		const instantiationService = stubInterface<IInstantiationService>();

		const contribution = new PositronViewGroupEditorContribution(storage.service, groups.service, instantiationService);
		await Promise.resolve();
		contribution.dispose();

		expect({ storage: storage.calls, removedGroups: groups.removed, registered: registered() }).toEqual({
			storage: [`get ${VIEW_ONLY_EDITOR_GROUPS_KEY}`],
			removedGroups: [],
			registered: { moveToEditor: false, moveToRightColumn: false, editorPane: false },
		});
	});

	it('setting off, an editor group remembered: the empty split is removed and the key is cleared', async () => {
		const storage = recordingStorage({ [VIEW_ONLY_EDITOR_GROUPS_KEY]: JSON.stringify({ groupIds: [2], groupCount: 2 }) });
		const groups = editorGroups([{ id: 1, count: 2 }, { id: 2, count: 0 }]);

		const remembered = await removeViewOnlyEditorGroups(storage.service, groups.service);

		expect({ remembered, storage: storage.calls, removedGroups: groups.removed }).toEqual({
			remembered: true,
			storage: [`get ${VIEW_ONLY_EDITOR_GROUPS_KEY}`, `remove ${VIEW_ONLY_EDITOR_GROUPS_KEY}`],
			removedGroups: [2],
		});
	});

	it('editor group count differs, or the remembered group has tabs: nothing is removed', async () => {
		const countDiffers = editorGroups([{ id: 1, count: 2 }, { id: 2, count: 0 }, { id: 3, count: 0 }]);
		const hasTabs = editorGroups([{ id: 1, count: 2 }, { id: 2, count: 1 }]);
		const raw = JSON.stringify({ groupIds: [2], groupCount: 2 });

		await removeViewOnlyEditorGroups(recordingStorage({ [VIEW_ONLY_EDITOR_GROUPS_KEY]: raw }).service, countDiffers.service);
		await removeViewOnlyEditorGroups(recordingStorage({ [VIEW_ONLY_EDITOR_GROUPS_KEY]: raw }).service, hasTabs.service);

		expect({ countDiffers: countDiffers.removed, hasTabs: hasTabs.removed }).toEqual({ countDiffers: [], hasTabs: [] });
	});

	it('setting on: the view group tabs are put back before the empty editor groups are removed', async () => {
		setNewUIEnabled(true);
		const storage = recordingStorage({ [VIEW_ONLY_EDITOR_GROUPS_KEY]: JSON.stringify({ groupIds: [2], groupCount: 2 }) });
		const groups = editorGroups([{ id: 1, count: 2 }, { id: 2, count: 0 }]);
		const steps: string[] = [];
		const service = {
			restoreViewGroupTabs: async () => { steps.push(`restore tabs, removed so far: ${groups.removed.length}`); },
			saveViewOnlyEditorGroups: () => { steps.push(`track editor groups, removed so far: ${groups.removed.length}`); },
		};
		const instantiationService = stubInterface<IInstantiationService>({ invokeFunction: (() => service) as IInstantiationService['invokeFunction'] });

		const contribution = new PositronViewGroupEditorContribution(storage.service, groups.service, instantiationService);
		await vi.waitFor(() => expect(steps).toHaveLength(2));
		contribution.dispose();

		expect(steps).toEqual(['restore tabs, removed so far: 0', 'track editor groups, removed so far: 1']);
	});

	it('setting on: the editor pane and both commands are registered, and removed with the contribution', async () => {
		setNewUIEnabled(true);
		const instantiationService = stubInterface<IInstantiationService>({ invokeFunction: (() => ({ restoreViewGroupTabs: async () => { }, saveViewOnlyEditorGroups: () => { } })) as IInstantiationService['invokeFunction'] });

		const contribution = new PositronViewGroupEditorContribution(recordingStorage({}).service, editorGroups([{ id: 1, count: 0 }]).service, instantiationService);
		const whileOn = registered();
		await Promise.resolve();
		contribution.dispose();

		expect({ whileOn, afterDispose: registered() }).toEqual({
			whileOn: { moveToEditor: true, moveToRightColumn: true, editorPane: true },
			afterDispose: { moveToEditor: false, moveToRightColumn: false, editorPane: false },
		});
	});
});

describe('Move View to Right Column', () => {
	afterEach(() => setNewUIEnabled(false));

	it('is enabled on any view group tab\'s menu, and listed in the Command Palette only while such a tab is active', async () => {
		setNewUIEnabled(true);
		const instantiationService = stubInterface<IInstantiationService>({ invokeFunction: (() => ({ restoreViewGroupTabs: async () => { }, saveViewOnlyEditorGroups: () => { } })) as IInstantiationService['invokeFunction'] });
		const contribution = new PositronViewGroupEditorContribution(recordingStorage({}).service, editorGroups([{ id: 1, count: 0 }]).service, instantiationService);
		const menuItem = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === MOVE_VIEW_GROUP_TO_RIGHT_COLUMN_COMMAND_ID);

		const tabMenu = menuItem(MenuId.EditorTitleContext);
		const palette = menuItem(MenuId.CommandPalette);
		await Promise.resolve();
		contribution.dispose();

		expect({ enabledWhen: tabMenu?.command.precondition?.serialize(), tabMenuWhen: tabMenu?.when?.serialize(), paletteWhen: palette?.when?.serialize() }).toEqual({
			enabledWhen: 'positronNewUI.enabled',
			tabMenuWhen: `positronNewUI.enabled && resourceScheme == '${VIEW_GROUP_EDITOR_SCHEME}'`,
			paletteWhen: `positronNewUI.enabled && activeEditor == '${PositronViewGroupEditorInput.EDITOR_ID}'`,
		});
	});
});

describe('view group editor tab', () => {
	it('has no saved form and cannot be reopened or split', () => {
		const input = new PositronViewGroupEditorInput(SESSION_CONTAINER_ID, 'Session', undefined);
		const other = new PositronViewGroupEditorInput(SESSION_CONTAINER_ID, 'Session', undefined);

		expect({
			untyped: input.toUntyped(),
			canReopen: input.canReopen(),
			sameGroupMatches: input.matches(other),
			groupId: PositronViewGroupEditorInput.groupIdOf(input.resource),
		}).toEqual({ untyped: undefined, canReopen: false, sameGroupMatches: true, groupId: SESSION_CONTAINER_ID });
		input.dispose();
		other.dispose();
	});
});

describe('New UI copies of view group ids', () => {
	it('match the ids the view groups\' own code exports', () => {
		expect({
			session: SESSION_CONTAINER_ID,
			history: HISTORY_CONTAINER_ID,
			help: HELP_CONTAINER_ID,
			plots: PLOTS_CONTAINER_ID,
			viewer: VIEWER_CONTAINER_ID,
			problems: PROBLEMS_CONTAINER_ID,
			output: OUTPUT_CONTAINER_ID,
			debugConsole: DEBUG_CONSOLE_CONTAINER_ID,
			ports: PORTS_CONTAINER_ID,
		}).toEqual({
			session: POSITRON_SESSION_VIEW_ID,
			history: POSITRON_HISTORY_VIEW_ID,
			help: POSITRON_HELP_VIEW_ID,
			plots: POSITRON_PLOTS_CONTAINER_ID,
			viewer: POSITRON_PREVIEW_VIEW_ID,
			problems: Markers.MARKERS_CONTAINER_ID,
			output: OUTPUT_VIEW_ID,
			debugConsole: DEBUG_PANEL_ID,
			ports: TUNNEL_VIEW_CONTAINER_ID,
		});
	});
});
