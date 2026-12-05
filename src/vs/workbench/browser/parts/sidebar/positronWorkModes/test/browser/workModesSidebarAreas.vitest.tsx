/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/// <reference types="@testing-library/jest-dom/vitest" />

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { PositronReactServices } from '../../../../../../../base/browser/positronReactServices.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { createTestContainer } from '../../../../../../../test/vitest/positronTestContainer.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { IPositronWorkModeService, WORK_MODES, WorkModeId } from '../../../../../../services/positronWorkModes/common/workModes.js';
import { WorkModesSidebarAreas } from '../../workModesSidebarAreas.js';

// The footer row draws VS Code's own Manage and Accounts buttons, which need
// most of the workbench. These tests cover the header, Setup, and heights.
vi.mock('../../workModesFooterRow.js', () => ({
	FOOTER_ROW_HEIGHT: 35,
	WorkModesFooterRow: class {
		readonly element = document.createElement('div');
		dispose() { }
	},
}));

const MODE_LIST_HEIGHT = 8 * 2 + 1 * 2 + 4 * 2 + 4 * 28;
const SETUP = (rows: number) => 4 + 22 + rows * 28 + 4;
const FOOTER_ROW = 35;

describe('WorkModesSidebarAreas', () => {
	const ctx = createTestContainer().withReactServices().build();
	const activeEditorEmitter = new Emitter<void>();
	const modeEmitter = new Emitter<WorkModeId>();

	let configurationService: TestConfigurationService;
	let activeTypeId: string | undefined;
	let currentMode: WorkModeId;
	let executeCommand: ReturnType<typeof vi.fn<(id: string) => Promise<undefined>>>;
	let notifyError: ReturnType<typeof vi.fn<(message: unknown) => void>>;

	beforeEach(() => {
		// The areas render through PositronReactRenderer, whose provider reads the services singleton.
		PositronReactServices.services = ctx.reactServices;
		configurationService = new TestConfigurationService({ 'ai.enabled': true, 'dataConnections.enabled': true });
		activeTypeId = undefined;
		currentMode = 'chat';
		executeCommand = vi.fn<(id: string) => Promise<undefined>>(async () => undefined);
		notifyError = vi.fn<(message: unknown) => void>();

		const inst = ctx.instantiationService;
		inst.stub(ICommandService, { executeCommand: async (id: string) => executeCommand(id) });
		inst.stub(IConfigurationService, configurationService);
		inst.stub(IContextKeyService, new MockContextKeyService());
		inst.stub(IEditorService, {
			get activeEditor() { return activeTypeId ? { typeId: activeTypeId } : undefined; },
			onDidActiveEditorChange: activeEditorEmitter.event,
		} as unknown as IEditorService);
		inst.stub(INotificationService, { error: (message: unknown) => notifyError(message) });
		inst.stub(IPositronWorkModeService, {
			modes: WORK_MODES,
			get current() { return currentMode; },
			onDidChangeMode: modeEmitter.event,
			setMode: vi.fn(),
		});
	});

	afterEach(() => {
		document.body.replaceChildren();
	});

	function createAreas() {
		const contentArea = document.createElement('div');
		let areas!: WorkModesSidebarAreas;
		act(() => {
			areas = ctx.disposables.add(ctx.instantiationService.createInstance(WorkModesSidebarAreas, contentArea));
		});
		document.body.append(areas.header, contentArea, areas.footer);
		const heightChanges = vi.fn();
		ctx.disposables.add(areas.onDidChangeHeight(heightChanges));
		return { areas, contentArea, heightChanges };
	}

	function fireConfigurationChange(key: string, value: unknown) {
		configurationService.setUserConfiguration(key, value);
		act(() => configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: (k: string) => k === key,
		} as IConfigurationChangeEvent));
	}

	it('sizes the header for four modes and the footer for Setup plus the Manage row', () => {
		const { areas, contentArea } = createAreas();

		expect({
			header: areas.headerHeight,
			footer: areas.footerHeight,
			role: contentArea.getAttribute('role'),
			labelledBy: contentArea.getAttribute('aria-labelledby'),
		}).toEqual({
			header: MODE_LIST_HEIGHT,
			footer: SETUP(3) + FOOTER_ROW,
			role: 'tabpanel',
			labelledBy: 'positron-work-mode-tab-chat',
		});
	});

	it('hides and shows the AI Providers row as ai.enabled changes, and asks for a relayout', () => {
		const { areas, heightChanges } = createAreas();

		fireConfigurationChange('ai.enabled', false);
		const offRows = screen.getAllByRole('listitem').map(item => item.textContent);
		const offFooter = areas.footerHeight;
		fireConfigurationChange('ai.enabled', true);

		expect({ offRows, offFooter, onRows: screen.getAllByRole('listitem').length, relayouts: heightChanges.mock.calls.length }).toEqual({
			offRows: ['Data Connections', 'Extensions'],
			offFooter: SETUP(2) + FOOTER_ROW,
			onRows: 3,
			relayouts: 2,
		});
	});

	it('reads dataConnections.enabled once at startup', () => {
		configurationService.setUserConfiguration('dataConnections.enabled', false);
		createAreas();

		fireConfigurationChange('dataConnections.enabled', true);

		expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['AI Providers', 'Extensions']);
	});

	it('runs a row\'s command, and shows an error when it fails', async () => {
		const user = userEvent.setup();
		createAreas();
		executeCommand.mockRejectedValueOnce(new Error('no such view'));

		await user.click(screen.getByRole('button', { name: 'Data Connections' }));
		await user.click(screen.getByRole('button', { name: 'Extensions' }));

		expect(executeCommand.mock.calls).toEqual([
			['workbench.panel.positronDataConnections.focus'],
			['workbench.view.extensions'],
		]);
		expect(notifyError).toHaveBeenCalledOnce();
	});

	it('selects the row whose page is the active editor', () => {
		createAreas();

		activeTypeId = 'workbench.input.positronExtensionsPage';
		act(() => activeEditorEmitter.fire());

		expect(screen.getByRole('button', { name: 'Extensions' })).toHaveAttribute('aria-current', 'page');
	});

	it('labels the content with the current mode after a switch', () => {
		const { contentArea } = createAreas();

		act(() => {
			currentMode = 'reviewChanges';
			modeEmitter.fire('reviewChanges');
		});

		expect(contentArea).toHaveAttribute('aria-labelledby', 'positron-work-mode-tab-reviewChanges');
	});
});
