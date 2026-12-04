/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { DataExplorer } from '../../components/dataExplorerPanel/components/dataExplorer.js';
import { PositronDataExplorerContextProvider } from '../../positronDataExplorerContext.js';
import { DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, USE_DATA_EXPLORER_SUMMARY_COLLAPSED_KEY } from '../../../../services/positronDataExplorer/browser/positronDataExplorerSummary.js';
import { createFakeDataExplorerBackend, createTestDataExplorerInstance, FakeLayout, stubLayout } from '../../../../services/positronDataExplorer/test/vitest/dataExplorerTestHelpers.js';
import { DynamicActionBarAction } from '../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js';

// The real PositronDynamicActionBar lays its actions out by measuring text in a canvas, which
// happy-dom does not have, so it renders nothing. Render the action components directly instead.
vi.mock('../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js', async importOriginal => {
	const actual = await importOriginal<typeof import('../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js')>();
	return {
		...actual,
		PositronDynamicActionBar: ({ leftActions, rightActions }: { leftActions: DynamicActionBarAction[]; rightActions: DynamicActionBarAction[] }) =>
			<div>
				{[...leftActions, ...rightActions].map((action, i) => (
					<div key={i}>{typeof action.component === 'function' ? action.component() : action.component}</div>
				))}
			</div>,
	};
});

describe('DataExplorer adaptive layout', () => {
	const configurationService = new TestConfigurationService();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IConfigurationService, configurationService)
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	let layout: FakeLayout | undefined;

	beforeEach(async () => {
		// The Data Explorer instance and its grids read the PositronReactServices singleton in
		// their constructors.
		PositronReactServices.services = ctx.reactServices;
		await configurationService.setUserConfiguration(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, true);
		await configurationService.setUserConfiguration(USE_DATA_EXPLORER_SUMMARY_COLLAPSED_KEY, false);
		// The data grid measures column values in the editor font.
		await configurationService.setUserConfiguration('editor', {});
	});

	afterEach(() => {
		layout?.restore();
		layout = undefined;
		vi.unstubAllGlobals();
	});

	afterAll(() => {
		PositronReactServices.services = undefined!;
	});

	/**
	 * Renders a Data Explorer at a width, over a fake backend with the given number of columns.
	 */
	async function renderAt(width: number, columns = 5) {
		layout = stubLayout(width);
		const backend = createFakeDataExplorerBackend(columns);
		const instance = createTestDataExplorerInstance(backend);
		ctx.disposables.add(instance);
		rtl.render(
			<PositronDataExplorerContextProvider instance={instance}>
				<DataExplorer />
			</PositronDataExplorerContextProvider>
		);
		await flushLoads();
		return { instance, backend };
	}

	/**
	 * Lets the grids finish loading from the fake backend.
	 */
	async function flushLoads() {
		await act(async () => await new Promise(resolve => setTimeout(resolve, 0)));
	}

	/**
	 * Changes the width of the Data Explorer.
	 */
	async function resizeTo(width: number) {
		await act(async () => layout!.setWidth(width));
	}

	/**
	 * Changes a setting, the way the Settings editor does.
	 */
	async function setSetting(key: string, value: unknown) {
		await act(async () => {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: (k: string) => k === key,
				affectedKeys: new Set([key]),
				source: 2,
				change: { keys: [key], overrides: [] },
			});
		});
	}

	/**
	 * Gets which grids show.
	 */
	function shownGrids() {
		return {
			data: screen.queryByTestId('data-explorer-data') !== null,
			summary: screen.queryByTestId('data-explorer-summary') !== null,
		};
	}

	it('shows the summary beside the data grid when the setting is off, at any width', async () => {
		await configurationService.setUserConfiguration(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, false);
		const { instance } = await renderAt(300);
		expect(shownGrids()).toEqual({ data: true, summary: true });
		expect(instance.widthClass).toBe('wide');
	});

	it('shows only the summary, with Show Data, when narrow', async () => {
		const { instance } = await renderAt(300);
		expect(shownGrids()).toEqual({ data: false, summary: true });
		expect(screen.getByRole('button', { name: 'Show Data' })).toBeInTheDocument();
		expect(instance.widthClass).toBe('narrow');
	});

	it('does not mount the data grid in the first frame when it opens narrow', async () => {
		layout = stubLayout(300);
		const backend = createFakeDataExplorerBackend(5);
		const instance = createTestDataExplorerInstance(backend);
		ctx.disposables.add(instance);
		const setSize = vi.spyOn(instance.tableDataDataGridInstance, 'setSize');
		rtl.render(
			<PositronDataExplorerContextProvider instance={instance}>
				<DataExplorer />
			</PositronDataExplorerContextProvider>
		);
		await flushLoads();
		expect(setSize).not.toHaveBeenCalled();
	});

	it('swaps to the data grid with Show Data, focuses it, and swaps back with Show Summary', async () => {
		const user = userEvent.setup();
		const { instance } = await renderAt(300);

		await user.click(screen.getByRole('button', { name: 'Show Data' }));
		expect(shownGrids()).toEqual({ data: true, summary: false });
		expect(within(screen.getByTestId('data-explorer-data')).getByRole('grid')).toHaveFocus();
		expect(instance.narrowShowsData).toBe(true);
		expect(instance.isDataGridShown).toBe(true);

		await user.click(screen.getByRole('button', { name: 'Show Summary' }));
		expect(shownGrids()).toEqual({ data: false, summary: true });
		expect(within(screen.getByTestId('data-explorer-summary')).getByRole('grid')).toHaveFocus();
		expect(instance.isDataGridShown).toBe(false);
	});

	it('selects the summary\'s column in the data grid on Show Data', async () => {
		const user = userEvent.setup();
		const { instance } = await renderAt(300);
		act(() => instance.tableSchemaDataGridInstance.setCursorRow(3));

		await user.click(screen.getByRole('button', { name: 'Show Data' }));
		expect(instance.tableDataDataGridInstance.cursorColumnIndex).toBe(3);
	});

	it('keeps the Show Data choice across a resize to wide and back', async () => {
		const user = userEvent.setup();
		const { instance } = await renderAt(300);
		await user.click(screen.getByRole('button', { name: 'Show Data' }));

		await resizeTo(1200);
		expect(shownGrids()).toEqual({ data: true, summary: true });
		expect(instance.widthClass).toBe('wide');

		await resizeTo(300);
		expect(shownGrids()).toEqual({ data: true, summary: false });
	});

	it('moves focus from the data grid to the summary when a resize goes narrow', async () => {
		const { instance } = await renderAt(1200);
		act(() => instance.tableDataDataGridInstance.setCursorColumn(2));
		act(() => within(screen.getByTestId('data-explorer-data')).getByRole('grid').focus());

		await resizeTo(300);
		expect(within(screen.getByTestId('data-explorer-summary')).getByRole('grid')).toHaveFocus();
		expect(instance.tableSchemaDataGridInstance.cursorRowIndex).toBe(2);
	});

	it('leaves focus alone when a resize goes narrow and focus is elsewhere', async () => {
		await renderAt(1200);
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		act(() => outside.focus());

		await resizeTo(300);
		expect(outside).toHaveFocus();
		outside.remove();
	});

	it('keeps the layout at width 0, while the editor is hidden', async () => {
		const { instance } = await renderAt(300);
		await resizeTo(0);
		expect(shownGrids()).toEqual({ data: false, summary: true });
		expect(instance.widthClass).toBe('narrow');
	});

	it('does not flip the layout for a width that moves inside the band', async () => {
		const { instance } = await renderAt(300);
		await resizeTo(455);
		expect(instance.widthClass).toBe('narrow');
	});

	it('changes the layout when the setting turns on or off while open', async () => {
		const { instance } = await renderAt(300);
		await setSetting(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, false);
		expect(shownGrids()).toEqual({ data: true, summary: true });
		expect(instance.widthClass).toBe('wide');

		await setSetting(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, true);
		expect(shownGrids()).toEqual({ data: false, summary: true });
		expect(instance.widthClass).toBe('narrow');
	});

	it('does not collapse the summary at mount in the adaptive layout', async () => {
		// Without the adaptive layout, a summary wider than half the editor collapses at mount.
		// Here it opens at 500px, and the summary is still expanded once the editor is wide.
		const { instance } = await renderAt(500);
		await resizeTo(1200);
		expect(instance.isSummaryCollapsed).toBe(false);
	});

	it('still collapses a wide summary at mount with the setting off', async () => {
		await configurationService.setUserConfiguration(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, false);
		const { instance } = await renderAt(500);
		expect(instance.isSummaryCollapsed).toBe(true);
	});

	it('applies summaryCollapsed at startup in wide, and ignores it in narrow', async () => {
		await configurationService.setUserConfiguration(USE_DATA_EXPLORER_SUMMARY_COLLAPSED_KEY, true);
		const { instance } = await renderAt(300);
		expect(shownGrids()).toEqual({ data: false, summary: true });

		await resizeTo(1200);
		expect(instance.isSummaryCollapsed).toBe(true);
		expect(screen.getByTestId('data-explorer-summary').closest('.data-explorer')).toHaveClass('summary-collapsed');
	});
});
