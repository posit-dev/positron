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
import { ViewContainerLocation } from '../../../../common/views.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IEditorService } from '../../../editor/common/editorService.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../panecomposite/browser/panecomposite.js';
import { CURRENT_WORK_MODE_STORAGE_KEY, PositronWorkModeService, SIDEBAR_WIDENED_STORAGE_KEY } from '../../browser/workModeService.js';
import { WorkModeId } from '../../common/workModes.js';
import { setWorkModesEnabled } from '../../common/workModesStartup.js';

const { mockStatus } = vi.hoisted(() => ({ mockStatus: vi.fn() }));
vi.mock('../../../../../base/browser/ui/aria/aria.js', () => ({ status: mockStatus, alert: vi.fn() }));

/** The command Chat's onEnter runs when Posit Assistant lacks the newer command. */
const OPEN_ASSISTANT_COMMAND = 'posit-assistant.moveToEditorPanel';

describe('PositronWorkModeService', () => {
	const ctx = createLightTestContainer().build();

	let workbenchState: WorkbenchState;
	let storage: Map<string, string>;
	let storageWrites: string[];
	let profileStorage: Map<string, string>;
	let sidebarWidth: number;
	let setSize: Mock<(part: Parts, size: { width: number; height: number }) => void>;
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
	let setPartHidden: Mock<(hidden: boolean, part: Parts) => void>;
	const partVisibilityEmitter = new Emitter<IPartVisibilityChangeEvent>();
	const rightColumnElement = document.createElement('div');

	beforeEach(() => {
		setWorkModesEnabled(true);
		workbenchState = WorkbenchState.FOLDER;
		storage = new Map();
		storageWrites = [];
		profileStorage = new Map();
		sidebarWidth = 300;
		setSize = vi.fn();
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
		setPartHidden = vi.fn((hidden: boolean, part: Parts) => {
			if (hidden) {
				visibleParts.delete(part);
			} else {
				visibleParts.add(part);
			}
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
		});
		inst.stub(IPaneCompositePartService, {
			openPaneComposite,
			getActivePaneComposite: (location: ViewContainerLocation) => stubInterface<IPaneComposite>({
				focus: location === ViewContainerLocation.AuxiliaryBar ? focusRightColumnView : focusSidebarView,
			}),
		});
		inst.stub(IStorageService, {
			get: ((key: string, scope: StorageScope) => scope === StorageScope.WORKSPACE ? storage.get(key) : undefined) as IStorageService['get'],
			getBoolean: ((key: string, scope: StorageScope, fallback: boolean) => scope === StorageScope.PROFILE && profileStorage.has(key) ? profileStorage.get(key) === 'true' : fallback) as IStorageService['getBoolean'],
			store: (key: string, value: string | boolean, scope: StorageScope, _target: StorageTarget) => {
				if (scope === StorageScope.PROFILE && key === SIDEBAR_WIDENED_STORAGE_KEY) {
					profileStorage.set(key, String(value));
					return;
				}
				storageWrites.push(key);
				if (scope === StorageScope.WORKSPACE) {
					storage.set(key, String(value));
				}
			},
			remove: (key: string) => {
				storageWrites.push(`remove ${key}`);
			},
		});
		inst.stub(IWorkbenchLayoutService, {
			get whenRestored() { return layoutRestored.p; },
			isVisible: ((part: Parts, _targetWindow?: Window) => visibleParts.has(part)) as IWorkbenchLayoutService['isVisible'],
			setPartHidden,
			onDidChangePartVisibility: partVisibilityEmitter.event,
			getContainer: (() => rightColumnElement) as IWorkbenchLayoutService['getContainer'],
			getSize: () => ({ width: sidebarWidth, height: 800 }),
			setSize,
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

	describe('left column width', () => {
		it('widens a narrow left column to 260px once per profile', async () => {
			sidebarWidth = 170;
			await createService();
			const firstRun = setSize.mock.calls.slice();
			setSize.mockClear();
			layoutRestored = new DeferredPromise();
			extensionsRegistered = new DeferredPromise();
			await createService();

			expect({ firstRun, secondRun: setSize.mock.calls }).toEqual({
				firstRun: [[Parts.SIDEBAR_PART, { width: 260, height: 800 }]],
				secondRun: [],
			});
		});

		it('waits for a startup with the left column open before widening it', async () => {
			sidebarWidth = 170;
			visibleParts.delete(Parts.SIDEBAR_PART);
			await createService();
			const closedRun = setSize.mock.calls.slice();
			visibleParts.add(Parts.SIDEBAR_PART);
			layoutRestored = new DeferredPromise();
			extensionsRegistered = new DeferredPromise();
			await createService();

			expect({ closedRun, openRun: setSize.mock.calls }).toEqual({
				closedRun: [],
				openRun: [[Parts.SIDEBAR_PART, { width: 260, height: 800 }]],
			});
		});

		it('leaves a left column that is already wide enough', async () => {
			sidebarWidth = 290;
			await createService();

			expect(setSize).not.toHaveBeenCalled();
		});

		it('with work modes off, leaves a narrow left column and saves nothing', async () => {
			setWorkModesEnabled(false);
			sidebarWidth = 170;
			await createService();

			expect({ setSize: setSize.mock.calls, widenedSaved: profileStorage.has(SIDEBAR_WIDENED_STORAGE_KEY) }).toEqual({ setSize: [], widenedSaved: false });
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
	});

	describe('toggleRightColumn', () => {
		it('opens the right column and focuses its view', async () => {
			const service = await createService();
			service.toggleRightColumn();
			await Promise.resolve();
			expect(visibleParts.has(Parts.AUXILIARYBAR_PART)).toBe(true);
			expect(focusRightColumnView).toHaveBeenCalledTimes(1);
		});

		it('leaves focus where it was when the right column has nothing to show', async () => {
			// The right column service closes a column with no tab to show
			// once the open finishes.
			setPartHidden.mockImplementation((hidden: boolean, part: Parts) => {
				if (!hidden && part === Parts.AUXILIARYBAR_PART) {
					queueMicrotask(() => visibleParts.delete(part));
				}
			});
			const service = await createService();
			service.toggleRightColumn();
			await Promise.resolve();
			expect(visibleParts.has(Parts.AUXILIARYBAR_PART)).toBe(false);
			expect(focusRightColumnView).not.toHaveBeenCalled();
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

		it('writes no storage and changes no part', async () => {
			setWorkModesEnabled(false);
			visibleParts = new Set([Parts.EDITOR_PART, Parts.PANEL_PART]);
			await createService();

			expect({ writes: storageWrites, setPartHidden: setPartHidden.mock.calls.length }).toEqual({ writes: [], setPartHidden: 0 });
		});
	});
});
