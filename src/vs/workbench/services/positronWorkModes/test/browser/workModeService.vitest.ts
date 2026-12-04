/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/// <reference types="@testing-library/jest-dom/vitest" />

import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import type { Mock } from 'vitest';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPaneComposite } from '../../../../common/panecomposite.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IEditorService } from '../../../editor/common/editorService.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../panecomposite/browser/panecomposite.js';
import { IPositronViewArrangementService } from '../../../positronLayout/browser/viewArrangementService.js';
import { ArrangementRegistry, ViewArrangement } from '../../../positronLayout/common/viewArrangement.js';
import { DidChangeUserDataProfileEvent, IUserDataProfileService } from '../../../userDataProfile/common/userDataProfile.js';
import { POSITRON_PLOTS_CONTAINER_ID, POSITRON_SESSION_CONTAINER_ID } from '../../../positronPlots/common/positronPlots.js';
import { CURRENT_WORK_MODE_STORAGE_KEY, PANEL_WAS_OPEN_STORAGE_KEY, PositronWorkModeService, PREVIOUS_ARRANGEMENT_STORAGE_KEY } from '../../browser/workModeService.js';
import { WorkModeId } from '../../common/workModes.js';
import { setWorkModesEnabled } from '../../common/workModesStartup.js';

const { mockStatus } = vi.hoisted(() => ({ mockStatus: vi.fn() }));
vi.mock('../../../../../base/browser/ui/aria/aria.js', () => ({ status: mockStatus, alert: vi.fn() }));

/** The command Chat's onEnter runs when Posit Assistant lacks the newer command. */
const OPEN_ASSISTANT_COMMAND = 'posit-assistant.moveToEditorPanel';

const registry: ArrangementRegistry = {
	containers: [
		{ id: 'workbench.view.explorer', defaultArea: 'sidebar', order: 0 },
		{ id: 'console', defaultArea: 'panel', order: 0 },
		{ id: 'session', defaultArea: 'auxiliarybar', order: 0 },
	],
	views: [
		{ id: 'files', defaultContainerId: 'workbench.view.explorer' },
		{ id: 'consoleView', defaultContainerId: 'console' },
		{ id: 'variables', defaultContainerId: 'session' },
	],
};

/** Where every view sits by default, which is also the user's placement in most tests. */
const userArrangement: ViewArrangement = {
	version: 1,
	areas: {
		sidebar: [{ containerId: 'workbench.view.explorer', views: ['files'] }],
		panel: [{ containerId: 'console', views: ['consoleView'] }],
		auxiliarybar: [{ containerId: 'session', views: ['variables'] }],
	},
};

/** The work modes placement for `registry`. */
const fixedArrangement: ViewArrangement = {
	version: 1,
	areas: {
		sidebar: [{ containerId: 'workbench.view.explorer', views: ['files'] }],
		panel: [],
		auxiliarybar: [{ containerId: 'session', views: ['variables'] }, { containerId: 'console', views: ['consoleView'] }],
	},
};

describe('PositronWorkModeService', () => {
	const ctx = createLightTestContainer().build();

	let workbenchState: WorkbenchState;
	let storage: Map<string, string>;
	let profileStorage: Map<string, string>;
	let windowArrangement: ViewArrangement;
	let placementEvents: string[];
	let movesAllowed: boolean;
	let editorCount: number;
	let layoutRestored: DeferredPromise<void>;
	let extensionsRegistered: DeferredPromise<boolean>;
	let configurationService: TestConfigurationService;
	let contextKeyService: MockContextKeyService;
	let executeCommand: Mock<(commandId: string) => Promise<undefined>>;
	let openPaneComposite: Mock<IPaneCompositePartService['openPaneComposite']>;
	let focusSidebarView: Mock<() => void>;
	let focusRightColumnView: Mock<() => void>;
	let visibleParts: Set<Parts>;
	let rightColumnTabs: string[];
	let setPartHidden: Mock<(hidden: boolean, part: Parts) => void>;
	let moveViewContainerToLocation: Mock<(container: ViewContainer, location: ViewContainerLocation) => void>;
	const partVisibilityEmitter = new Emitter<IPartVisibilityChangeEvent>();
	const viewContainersEmitter = new Emitter<{ added: { container: ViewContainer; location: ViewContainerLocation }[]; removed: { container: ViewContainer; location: ViewContainerLocation }[] }>();
	const containerLocationEmitter = new Emitter<{ viewContainer: ViewContainer; from: ViewContainerLocation; to: ViewContainerLocation }>();
	const rightColumnElement = document.createElement('div');
	const profileEmitter = new Emitter<DidChangeUserDataProfileEvent>();
	const registerExtensionsEmitter = new Emitter<void>();

	beforeEach(() => {
		setWorkModesEnabled(true);
		workbenchState = WorkbenchState.FOLDER;
		storage = new Map();
		profileStorage = new Map();
		windowArrangement = userArrangement;
		placementEvents = [];
		movesAllowed = false;
		editorCount = 0;
		layoutRestored = new DeferredPromise();
		extensionsRegistered = new DeferredPromise();
		configurationService = new TestConfigurationService({ 'ai.enabled': true, 'assistant.enabled': true });
		contextKeyService = new MockContextKeyService();
		executeCommand = vi.fn(async (_commandId: string) => undefined);
		openPaneComposite = vi.fn<IPaneCompositePartService['openPaneComposite']>(async () => stubInterface<IPaneComposite>({ focus: vi.fn() }));
		focusSidebarView = vi.fn();
		focusRightColumnView = vi.fn();
		visibleParts = new Set([Parts.EDITOR_PART, Parts.SIDEBAR_PART]);
		rightColumnTabs = ['workbench.panel.positronPlotsContainer'];
		setPartHidden = vi.fn((hidden: boolean, part: Parts) => {
			if (hidden) {
				visibleParts.delete(part);
			} else {
				visibleParts.add(part);
			}
		});
		moveViewContainerToLocation = vi.fn(() => {
			placementEvents.push(movesAllowed ? 'move with lock lifted' : 'move while locked');
		});

		const inst = ctx.instantiationService;
		inst.stub(IConfigurationService, configurationService);
		inst.stub(IContextKeyService, contextKeyService);
		inst.stub(ILogService, new NullLogService());
		inst.stub(ICommandService, { executeCommand: async (commandId: string) => executeCommand(commandId) });
		inst.stub(IEditorService, {
			get editors() { return new Array(editorCount); },
			activeEditorPane: undefined,
		});
		inst.stub(IExtensionService, {
			getExtension: async () => undefined,
			whenInstalledExtensionsRegistered: () => extensionsRegistered.p,
			onDidRegisterExtensions: registerExtensionsEmitter.event,
		});
		inst.stub(IPaneCompositePartService, {
			openPaneComposite,
			getActivePaneComposite: (location: ViewContainerLocation) => stubInterface<IPaneComposite>({
				focus: location === ViewContainerLocation.AuxiliaryBar ? focusRightColumnView : focusSidebarView,
			}),
			getVisiblePaneCompositeIds: () => rightColumnTabs,
		});
		inst.stub(IStorageService, {
			get: ((key: string, scope: StorageScope) => (scope === StorageScope.WORKSPACE ? storage : profileStorage).get(key)) as IStorageService['get'],
			store: (key: string, value: string, scope: StorageScope, target: StorageTarget) => {
				if (scope === StorageScope.PROFILE) {
					placementEvents.push(`save ${key} ${target === StorageTarget.MACHINE ? 'MACHINE' : 'USER'}`);
				}
				(scope === StorageScope.WORKSPACE ? storage : profileStorage).set(key, value);
			},
			remove: (key: string, scope: StorageScope) => {
				placementEvents.push(`remove ${key}`);
				(scope === StorageScope.WORKSPACE ? storage : profileStorage).delete(key);
			},
		});
		inst.stub(IPositronViewArrangementService, {
			getRegistry: () => registry,
			capture: () => windowArrangement,
			apply: async (arrangement: ViewArrangement) => {
				placementEvents.push(`apply ${arrangement === fixedArrangement || JSON.stringify(arrangement) === JSON.stringify(fixedArrangement) ? 'fixed' : 'saved'}${movesAllowed ? ' with lock lifted' : ''}`);
				windowArrangement = arrangement;
			},
		});
		inst.stub(IUserDataProfileService, { onDidChangeCurrentProfile: profileEmitter.event });
		inst.stub(IWorkbenchLayoutService, {
			get whenRestored() { return layoutRestored.p; },
			isVisible: ((part: Parts, _targetWindow?: Window) => visibleParts.has(part)) as IWorkbenchLayoutService['isVisible'],
			setPartHidden,
			onDidChangePartVisibility: partVisibilityEmitter.event,
			getContainer: (() => rightColumnElement) as IWorkbenchLayoutService['getContainer'],
		});
		inst.stub(IViewDescriptorService, {
			onDidChangeViewContainers: viewContainersEmitter.event,
			onDidChangeContainerLocation: containerLocationEmitter.event,
			moveViewContainerToLocation,
			positronAllowMoves: <T>(callback: () => T): T => {
				movesAllowed = true;
				try {
					const result = callback();
					if (result instanceof Promise) {
						return result.finally(() => movesAllowed = false) as T;
					}
					movesAllowed = false;
					return result;
				} catch (error) {
					movesAllowed = false;
					throw error;
				}
			},
		});
		inst.stub(IWorkspaceContextService, { getWorkbenchState: () => workbenchState });
	});

	afterEach(() => {
		setWorkModesEnabled(false);
	});

	/** Creates the service and runs its startup up to the point the test needs. */
	async function createService(options?: { restore?: boolean; registerExtensions?: boolean }) {
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
		if (options?.restore ?? true) {
			layoutRestored.complete();
			await timeout(0);
		}
		if (options?.registerExtensions ?? true) {
			extensionsRegistered.complete(true);
			await timeout(0);
		}
		executeCommand.mockClear();
		openPaneComposite.mockClear();
		mockStatus.mockClear();
		return service;
	}

	function fireConfigurationChange(...keys: string[]) {
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: (key: string) => keys.includes(key),
			affectedKeys: new Set(keys),
			change: { keys, overrides: [] },
			source: ConfigurationTarget.USER,
		} satisfies IConfigurationChangeEvent);
	}

	describe('startup', () => {
		it('sets both context keys before the layout restores', () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
			expect({
				enabled: contextKeyService.getContextKeyValue('positronWorkModes.enabled'),
				mode: contextKeyService.getContextKeyValue('positronWorkMode'),
				current: service.current,
			}).toEqual({ enabled: true, mode: 'exploreData', current: 'exploreData' });
		});

		it.each<[string, WorkbenchState, string | undefined, WorkModeId]>([
			['a window with no folder', WorkbenchState.EMPTY, 'reviewChanges', 'chat'],
			['a folder opened for the first time', WorkbenchState.FOLDER, undefined, 'chat'],
			['a folder with a saved mode', WorkbenchState.FOLDER, 'reviewChanges', 'reviewChanges'],
		])('starts %s in the right mode', async (_name, state, saved, expected) => {
			workbenchState = state;
			if (saved) {
				storage.set(CURRENT_WORK_MODE_STORAGE_KEY, saved);
			}
			const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
			expect(service.current).toBe(expected);
		});

		it('opens the mode\'s view group in the left column once the layout restores, without running onEnter', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'reviewChanges');
			ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
			expect(openPaneComposite).not.toHaveBeenCalled();
			layoutRestored.complete();
			await timeout(0);
			expect(openPaneComposite).toHaveBeenCalledWith('workbench.view.scm', ViewContainerLocation.Sidebar, false);
			expect(mockStatus).not.toHaveBeenCalled();
		});

		it('opens the Posit Assistant tab once in Chat when no editor restored', async () => {
			ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
			layoutRestored.complete();
			await timeout(0);
			expect(executeCommand).not.toHaveBeenCalled();
			extensionsRegistered.complete(true);
			await timeout(0);
			expect(executeCommand).toHaveBeenCalledTimes(1);
			expect(executeCommand).toHaveBeenCalledWith(OPEN_ASSISTANT_COMMAND);
		});

		it('keeps restored editors in front in Chat', async () => {
			editorCount = 2;
			ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
			layoutRestored.complete();
			extensionsRegistered.complete(true);
			await timeout(0);
			expect(executeCommand).not.toHaveBeenCalled();
		});

		it('does not open Posit Assistant at startup if the user picked another mode first', async () => {
			const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
			layoutRestored.complete();
			await timeout(0);
			await service.setMode('exploreData');
			extensionsRegistered.complete(true);
			await timeout(0);
			expect(executeCommand).not.toHaveBeenCalled();
		});
	});

	describe('setMode', () => {
		it('updates the mode, opens its view group, saves it, and announces it', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();
			const fired: WorkModeId[] = [];
			ctx.disposables.add(service.onDidChangeMode(id => fired.push(id)));

			await service.setMode('reviewChanges');

			expect({
				current: service.current,
				contextKey: contextKeyService.getContextKeyValue('positronWorkMode'),
				fired,
				saved: storage.get(CURRENT_WORK_MODE_STORAGE_KEY),
				opened: openPaneComposite.mock.calls,
				announced: mockStatus.mock.calls,
			}).toEqual({
				current: 'reviewChanges',
				contextKey: 'reviewChanges',
				fired: ['reviewChanges'],
				saved: 'reviewChanges',
				opened: [['workbench.view.scm', ViewContainerLocation.Sidebar, false]],
				announced: [['Review Changes mode']],
			});
		});

		it('updates the mode before the first await', () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModeService));
			void service.setMode('createApp');
			expect(service.current).toBe('createApp');
		});

		it('opens the view group again when the user picks the current mode', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();
			const fired: WorkModeId[] = [];
			ctx.disposables.add(service.onDidChangeMode(id => fired.push(id)));

			await service.setMode('exploreData');

			expect(openPaneComposite).toHaveBeenCalledWith('workbench.view.explorer', ViewContainerLocation.Sidebar, false);
			expect(fired).toEqual([]);
		});

		it('runs onEnter only when the user picks a different mode', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();

			await service.setMode('chat', { source: 'restore' });
			expect(executeCommand).not.toHaveBeenCalled();

			await service.setMode('chat', { source: 'user' });
			expect(executeCommand).not.toHaveBeenCalled();

			await service.setMode('exploreData');
			await service.setMode('chat');
			expect(executeCommand).toHaveBeenCalledTimes(1);
		});

		it('lets the second of two quick calls win, and skips an onEnter that has not started', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();
			const blocker = new DeferredPromise<undefined>();
			executeCommand.mockImplementationOnce(() => blocker.p);

			// The first Chat onEnter starts and waits.
			const first = service.setMode('chat');
			await timeout(0);
			expect(executeCommand).toHaveBeenCalledTimes(1);

			// A second Chat pick queues its onEnter behind the first one; a
			// third call comes in before that queued onEnter starts.
			const second = service.setMode('exploreData');
			const third = service.setMode('chat');
			const fourth = service.setMode('reviewChanges');
			blocker.complete(undefined);
			await Promise.all([first, second, third, fourth]);

			expect(service.current).toBe('reviewChanges');
			expect(executeCommand).toHaveBeenCalledTimes(1);
		});

		it('logs and keeps going when the view group is not registered', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();
			openPaneComposite.mockResolvedValueOnce(undefined);

			await service.setMode('reviewChanges');

			expect(service.current).toBe('reviewChanges');
		});

		it('keeps the mode when Posit Assistant\'s command throws', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();
			executeCommand.mockRejectedValueOnce(new Error('command not found'));

			await service.setMode('chat');

			expect(service.current).toBe('chat');
		});
	});

	describe('focus after a switch', () => {
		it('keeps focus on an element that is still on screen, such as the editor', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();
			const input = document.createElement('textarea');
			document.body.appendChild(input);
			input.focus();

			await service.setMode('reviewChanges');

			expect(input).toHaveFocus();
			expect(focusSidebarView).not.toHaveBeenCalled();
			input.remove();
		});

		it('moves focus to the left column\'s view when the focused element went away and no editor is open', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'reviewChanges');
			const service = await createService();
			const scmInput = document.createElement('textarea');
			document.body.appendChild(scmInput);
			scmInput.focus();
			openPaneComposite.mockImplementationOnce(async () => {
				scmInput.remove();
				return stubInterface<IPaneComposite>({ focus: vi.fn() });
			});

			await service.setMode('exploreData');

			expect(focusSidebarView).toHaveBeenCalledTimes(1);
		});

		it('leaves focus to Posit Assistant when Chat\'s onEnter runs', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			const service = await createService();

			await service.setMode('chat');

			expect(focusSidebarView).not.toHaveBeenCalled();
		});
	});

	describe('when AI features turn off and on', () => {
		it('keeps Chat current when ai.enabled turns off, and opens Posit Assistant when it turns back on', async () => {
			const service = await createService();
			expect(service.current).toBe('chat');

			await configurationService.setUserConfiguration('ai.enabled', false);
			fireConfigurationChange('ai.enabled');
			expect(service.current).toBe('chat');

			await configurationService.setUserConfiguration('ai.enabled', true);
			fireConfigurationChange('ai.enabled');
			await timeout(0);
			expect(service.current).toBe('chat');
			expect(executeCommand).toHaveBeenCalledTimes(1);
		});

		it('does not open Posit Assistant when the settings turn on in another mode', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			configurationService = new TestConfigurationService({ 'ai.enabled': true, 'assistant.enabled': false });
			ctx.instantiationService.stub(IConfigurationService, configurationService);
			const service = await createService();

			await configurationService.setUserConfiguration('assistant.enabled', true);
			fireConfigurationChange('assistant.enabled');
			await timeout(0);

			expect(service.current).toBe('exploreData');
			expect(executeCommand).not.toHaveBeenCalled();
		});

		it('does not open Posit Assistant when the user picks Chat with AI features off', async () => {
			storage.set(CURRENT_WORK_MODE_STORAGE_KEY, 'exploreData');
			configurationService = new TestConfigurationService({ 'ai.enabled': false, 'assistant.enabled': true });
			ctx.instantiationService.stub(IConfigurationService, configurationService);
			const service = await createService();

			await service.setMode('chat');

			expect(service.current).toBe('chat');
			expect(executeCommand).not.toHaveBeenCalled();
		});
	});

	describe('no bottom panel', () => {
		it('hides a restored panel and shows a hidden editor area before the mode applies', async () => {
			visibleParts = new Set([Parts.PANEL_PART]);
			await createService({ registerExtensions: false });
			expect({
				panel: visibleParts.has(Parts.PANEL_PART),
				editor: visibleParts.has(Parts.EDITOR_PART),
			}).toEqual({ panel: false, editor: true });
		});

		it.each([true, false])('reopens the panel at the first startup with work modes off, only if it was open before (open: %s)', async wasOpen => {
			visibleParts = new Set(wasOpen ? [Parts.EDITOR_PART, Parts.PANEL_PART] : [Parts.EDITOR_PART]);
			await createService({ registerExtensions: false });
			// The layout saves the hidden panel for this folder, and a later startup with work modes on keeps the first answer.
			expect(storage.get(PANEL_WAS_OPEN_STORAGE_KEY)).toBe(String(wasOpen));

			setWorkModesEnabled(false);
			layoutRestored = new DeferredPromise();
			await createService({ registerExtensions: false });

			expect({ panel: visibleParts.has(Parts.PANEL_PART), saved: storage.has(PANEL_WAS_OPEN_STORAGE_KEY) }).toEqual({ panel: wasOpen, saved: false });
		});

		it('keeps the panel state from before the first hide when work modes start again in the folder', async () => {
			visibleParts = new Set([Parts.EDITOR_PART, Parts.PANEL_PART]);
			await createService({ registerExtensions: false });
			layoutRestored = new DeferredPromise();
			await createService({ registerExtensions: false });
			expect(storage.get(PANEL_WAS_OPEN_STORAGE_KEY)).toBe('true');
		});

		it('hides the panel again when something shows it, and puts focus back', async () => {
			await createService();
			const input = document.createElement('textarea');
			document.body.appendChild(input);
			input.focus();

			visibleParts.add(Parts.PANEL_PART);
			partVisibilityEmitter.fire({ partId: Parts.PANEL_PART, visible: true });
			// Showing the panel moved focus away.
			input.blur();
			await timeout(0);

			expect(visibleParts.has(Parts.PANEL_PART)).toBe(false);
			expect(input).toHaveFocus();
			input.remove();
		});

		it('moves a view group that registers into the panel after startup to the right column', async () => {
			await createService();
			const comments = stubInterface<ViewContainer>({ id: 'workbench.panel.comments' });

			viewContainersEmitter.fire({ added: [{ container: comments, location: ViewContainerLocation.Panel }], removed: [] });
			containerLocationEmitter.fire({ viewContainer: comments, from: ViewContainerLocation.AuxiliaryBar, to: ViewContainerLocation.Panel });
			viewContainersEmitter.fire({ added: [{ container: comments, location: ViewContainerLocation.AuxiliaryBar }], removed: [] });

			expect(moveViewContainerToLocation.mock.calls).toEqual([
				[comments, ViewContainerLocation.AuxiliaryBar, undefined, 'positronWorkModes'],
				[comments, ViewContainerLocation.AuxiliaryBar, undefined, 'positronWorkModes'],
			]);
		});
	});

	describe('view placement', () => {
		/** Switches profile, then lets extensions register again. */
		async function switchProfile(newProfileStorage: Map<string, string>) {
			profileStorage = newProfileStorage;
			profileEmitter.fire(stubInterface<DidChangeUserDataProfileEvent>({}));
			await timeout(0);
			registerExtensionsEmitter.fire();
			await timeout(0);
		}

		it('saves the user\'s placement on first run before anything moves, then applies the fixed one', async () => {
			await createService();

			expect(placementEvents).toEqual([`save ${PREVIOUS_ARRANGEMENT_STORAGE_KEY} MACHINE`, 'apply fixed with lock lifted']);
			expect(JSON.parse(profileStorage.get(PREVIOUS_ARRANGEMENT_STORAGE_KEY)!)).toEqual(userArrangement);
		});

		it('saves Plots inside Session, where it registers with work modes off', async () => {
			windowArrangement = {
				version: 1,
				areas: {
					...userArrangement.areas,
					auxiliarybar: [{ containerId: POSITRON_PLOTS_CONTAINER_ID, views: ['plots'] }, { containerId: POSITRON_SESSION_CONTAINER_ID, views: ['variables'] }],
				},
			};
			await createService();

			expect(JSON.parse(profileStorage.get(PREVIOUS_ARRANGEMENT_STORAGE_KEY)!).areas.auxiliarybar).toEqual([
				{ containerId: POSITRON_SESSION_CONTAINER_ID, views: ['variables', 'plots'] },
			]);
		});

		it('waits for extensions to register before placing views', async () => {
			await createService({ registerExtensions: false });
			expect(placementEvents).toEqual([]);
		});

		it('does not save the fixed placement as the user\'s, when another window placed the views first', async () => {
			windowArrangement = fixedArrangement;
			await createService();

			expect(placementEvents).toEqual(['apply fixed with lock lifted']);
			expect(profileStorage.has(PREVIOUS_ARRANGEMENT_STORAGE_KEY)).toBe(false);
		});

		it('applies the fixed placement at a later startup without overwriting the saved one', async () => {
			const saved = JSON.stringify(userArrangement);
			profileStorage.set(PREVIOUS_ARRANGEMENT_STORAGE_KEY, saved);
			windowArrangement = fixedArrangement;
			await createService();

			expect(placementEvents).toEqual(['apply fixed with lock lifted']);
			expect(profileStorage.get(PREVIOUS_ARRANGEMENT_STORAGE_KEY)).toBe(saved);
		});

		it('moves a later panel view group with the lock lifted', async () => {
			await createService();
			placementEvents = [];

			viewContainersEmitter.fire({ added: [{ container: stubInterface<ViewContainer>({ id: 'comments' }), location: ViewContainerLocation.Panel }], removed: [] });

			expect(placementEvents).toEqual(['move with lock lifted']);
		});

		it('places views for the new profile after a profile switch, saving its placement first', async () => {
			profileStorage.set(PREVIOUS_ARRANGEMENT_STORAGE_KEY, JSON.stringify(userArrangement));
			await createService();
			placementEvents = [];
			windowArrangement = userArrangement;

			await switchProfile(new Map());

			expect(placementEvents).toEqual([`save ${PREVIOUS_ARRANGEMENT_STORAGE_KEY} MACHINE`, 'apply fixed with lock lifted']);
		});

		it('with work modes off, restores the saved placement once and clears the key', async () => {
			setWorkModesEnabled(false);
			profileStorage.set(PREVIOUS_ARRANGEMENT_STORAGE_KEY, JSON.stringify(userArrangement));
			await createService();

			expect(placementEvents).toEqual(['apply saved', `remove ${PREVIOUS_ARRANGEMENT_STORAGE_KEY}`]);
			expect(windowArrangement).toEqual(userArrangement);
		});

		it('with work modes off, does nothing when no placement was saved', async () => {
			setWorkModesEnabled(false);
			await createService();
			expect(placementEvents).toEqual([]);
		});

		it('with work modes off, restores the saved placement of a profile switched to', async () => {
			setWorkModesEnabled(false);
			await createService();

			await switchProfile(new Map([[PREVIOUS_ARRANGEMENT_STORAGE_KEY, JSON.stringify(userArrangement)]]));

			expect(placementEvents).toEqual(['apply saved', `remove ${PREVIOUS_ARRANGEMENT_STORAGE_KEY}`]);
		});

		it('ignores and logs a saved placement it cannot read, and saves a new one', async () => {
			profileStorage.set(PREVIOUS_ARRANGEMENT_STORAGE_KEY, JSON.stringify({ version: 2, areas: {} }));
			const warn = vi.spyOn(ctx.get(ILogService), 'warn');

			await createService();

			expect(warn).toHaveBeenCalledTimes(1);
			expect(placementEvents).toEqual([`save ${PREVIOUS_ARRANGEMENT_STORAGE_KEY} MACHINE`, 'apply fixed with lock lifted']);
		});

		it('logs and keeps the saved placement when the restore fails', async () => {
			setWorkModesEnabled(false);
			const saved = JSON.stringify(userArrangement);
			profileStorage.set(PREVIOUS_ARRANGEMENT_STORAGE_KEY, saved);
			const error = vi.spyOn(ctx.get(ILogService), 'error');
			ctx.instantiationService.stub(IPositronViewArrangementService, 'apply', async () => { throw new Error('boom'); });

			await createService();

			expect(error).toHaveBeenCalledTimes(1);
			expect(profileStorage.get(PREVIOUS_ARRANGEMENT_STORAGE_KEY)).toBe(saved);
		});
	});

	describe('toggleRightColumn', () => {
		it('opens the right column and focuses its view', async () => {
			const service = await createService();
			service.toggleRightColumn();
			expect(visibleParts.has(Parts.AUXILIARYBAR_PART)).toBe(true);
			expect(focusRightColumnView).toHaveBeenCalledTimes(1);
		});

		it('does not open an empty right column, and says so', async () => {
			rightColumnTabs = [];
			const service = await createService();
			service.toggleRightColumn();
			expect(visibleParts.has(Parts.AUXILIARYBAR_PART)).toBe(false);
			expect(mockStatus).toHaveBeenCalledWith('No views to show');
		});

		it('closes the right column, and moves focus to the left column\'s view when focus was inside it', async () => {
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			const service = await createService();
			const button = document.createElement('button');
			rightColumnElement.appendChild(button);
			document.body.appendChild(rightColumnElement);
			button.focus();

			service.toggleRightColumn();

			expect(visibleParts.has(Parts.AUXILIARYBAR_PART)).toBe(false);
			expect(focusSidebarView).toHaveBeenCalledTimes(1);
			rightColumnElement.remove();
			button.remove();
		});
	});

	describe('with work modes off', () => {
		it('sets the enabled key to false and ignores setMode', async () => {
			setWorkModesEnabled(false);
			const service = await createService();

			await service.setMode('reviewChanges');

			expect({
				enabled: service.enabled,
				enabledKey: contextKeyService.getContextKeyValue('positronWorkModes.enabled'),
				modeKey: contextKeyService.getContextKeyValue('positronWorkMode'),
				opened: openPaneComposite.mock.calls.length,
				saved: storage.get(CURRENT_WORK_MODE_STORAGE_KEY),
			}).toEqual({ enabled: false, enabledKey: false, modeKey: undefined, opened: 0, saved: undefined });
		});
	});
});
