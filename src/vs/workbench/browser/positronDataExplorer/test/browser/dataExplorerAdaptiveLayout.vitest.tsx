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
import { mainWindow } from '../../../../../base/browser/window.js';
import { observeElementSize } from '../../../positronDataGrid/utilities/observeElementSize.js';

// The real PositronDynamicActionBar lays its actions out by measuring text in a canvas, which
// happy-dom does not have, so it renders nothing. Render the action components directly instead.
// Wrap observeElementSize, to see which way the Data Explorer asks it to observe the width.
vi.mock('../../../positronDataGrid/utilities/observeElementSize.js', async importOriginal => {
	const actual = await importOriginal<typeof import('../../../positronDataGrid/utilities/observeElementSize.js')>();
	return { ...actual, observeElementSize: vi.fn(actual.observeElementSize) };
});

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

	/**
	 * Gets the column summary cards.
	 */
	function cards() {
		return within(screen.getByRole('list', { name: 'Column Summaries' })).queryAllByRole('button');
	}

	it('shows the column summary cards above the data grid at medium width', async () => {
		const { instance } = await renderAt(700);
		expect(shownGrids()).toEqual({ data: true, summary: false });
		expect(cards()[0]).toHaveAccessibleName('column_0, integer column, 0% missing');
		expect(instance.widthClass).toBe('medium');
	});

	it('loads profiles for the cards in view at medium width', async () => {
		const { backend } = await renderAt(700, 40);
		const profiled = new Set(backend.profileRequests.flat());
		// 700px holds 4 cards. The summary grid never rendered, so only the cards asked.
		expect([0, 1, 2, 3].every(column => profiled.has(column))).toBe(true);
		expect(profiled.has(30)).toBe(false);
	});

	it('renders no cards for a table with no columns', async () => {
		await renderAt(700, 0);
		expect(cards()).toHaveLength(0);
	});

	it('renders one card for a table with one column', async () => {
		await renderAt(700, 1);
		expect(cards().map(card => [card.closest('[role=listitem]')?.getAttribute('aria-posinset'), card.closest('[role=listitem]')?.getAttribute('aria-setsize')]))
			.toEqual([['1', '1']]);
	});

	it('renders only the cards in view, plus a few on each side, and gives each its place in the row', async () => {
		await renderAt(700, 40);
		const items = within(screen.getByRole('list', { name: 'Column Summaries' })).getAllByRole('listitem');
		expect({
			rendered: items.length,
			first: [items[0].getAttribute('aria-posinset'), items[0].getAttribute('aria-setsize')],
		}).toEqual({ rendered: 7, first: ['1', '40'] });
	});

	it('selects a card\'s column in the data grid on click, and keeps focus on the card', async () => {
		const user = userEvent.setup();
		const { instance } = await renderAt(700);
		await user.click(cards()[2]);
		expect(instance.tableDataDataGridInstance.cursorColumnIndex).toBe(2);
		expect(cards()[2]).toHaveAttribute('aria-pressed', 'true');
		expect(cards()[2]).toHaveFocus();
	});

	it('highlights the card of a column selected in the data grid', async () => {
		const { instance } = await renderAt(700);
		await act(async () => instance.tableDataDataGridInstance.selectColumn(1));
		expect(cards().map(card => card.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false', 'false']);
	});

	it('is one Tab stop, and the card commands move focus between cards', async () => {
		const user = userEvent.setup();
		const { instance } = await renderAt(700);
		expect(cards().map(card => card.tabIndex)).toEqual([0, -1, -1, -1, -1]);

		await user.click(cards()[0]);
		expect(instance.isSummaryCardsFocused).toBe(true);
		act(() => instance.moveSummaryCardFocus('next'));
		expect(cards()[1]).toHaveFocus();
		act(() => instance.moveSummaryCardFocus('last'));
		expect(cards()[4]).toHaveFocus();
		act(() => instance.moveSummaryCardFocus('previous'));
		expect(cards()[3]).toHaveFocus();
		act(() => instance.moveSummaryCardFocus('first'));
		expect(cards()[0]).toHaveFocus();
		expect(cards().map(card => card.tabIndex)).toEqual([0, -1, -1, -1, -1]);
	});

	it('says a card\'s missing values are unavailable when profiles fail', async () => {
		layout = stubLayout(700);
		const backend = createFakeDataExplorerBackend(3);
		backend.failProfiles = true;
		const instance = createTestDataExplorerInstance(backend);
		ctx.disposables.add(instance);
		rtl.render(
			<PositronDataExplorerContextProvider instance={instance}>
				<DataExplorer />
			</PositronDataExplorerContextProvider>
		);
		await flushLoads();
		expect(cards()[0]).toHaveAccessibleName('column_0, integer column, missing values unavailable');
	});

	it('moves focus from the side summary to the data grid when a resize goes medium', async () => {
		const { instance } = await renderAt(1200);
		act(() => instance.tableSchemaDataGridInstance.setCursorRow(3));
		act(() => within(screen.getByTestId('data-explorer-summary')).getByRole('grid').focus());

		await resizeTo(700);
		expect(within(screen.getByTestId('data-explorer-data')).getByRole('grid')).toHaveFocus();
	});

	it('moves focus from the cards to the data grid when a resize goes wide', async () => {
		const user = userEvent.setup();
		const { instance } = await renderAt(700);
		await user.click(cards()[2]);

		await resizeTo(1200);
		expect(within(screen.getByTestId('data-explorer-data')).getByRole('grid')).toHaveFocus();
		expect(instance.tableDataDataGridInstance.cursorColumnIndex).toBe(2);
		expect(instance.isSummaryCardsFocused).toBe(false);
	});

	it('keeps the data grid\'s scroll position, selection, and column widths across wide, medium, and narrow', async () => {
		const { instance } = await renderAt(1200, 40);
		const tableData = instance.tableDataDataGridInstance;
		await act(async () => {
			tableData.selectColumn(5);
			await tableData.setColumnWidth(5, 333);
			await tableData.setScrollOffsets(250, 0);
		});
		// The column widths add up to the scroll width, so it changes if any width changes.
		const before = { scroll: tableData.horizontalScrollOffset, selected: tableData.columnSelectionState(5), widths: tableData.scrollWidth };

		const after = [];
		for (const width of [700, 300, 1200]) {
			await resizeTo(width);
			after.push({ scroll: tableData.horizontalScrollOffset, selected: tableData.columnSelectionState(5), widths: tableData.scrollWidth });
		}
		expect(before).toMatchObject({ scroll: 250, selected: expect.any(Number) });
		expect(before.selected).not.toBe(0);
		expect(after).toEqual([before, before, before]);
	});

	/**
	 * Gets whether each call to observeElementSize for the Data Explorer itself asked it to poll in
	 * a secondary window.
	 */
	function pollRequests() {
		const dataExplorer = screen.getByTestId('data-explorer');
		return vi.mocked(observeElementSize).mock.calls
			.filter(call => call[0] === dataExplorer)
			.map(call => call[2]);
	}

	it('observes the width the way main does when the setting is off, and polls in floating windows once it is on', async () => {
		await configurationService.setUserConfiguration(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, false);
		await renderAt(1200);
		expect(pollRequests()).toEqual([false]);

		await setSetting(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, true);
		expect(pollRequests()).toEqual([false, true]);
	});

	it('does not pull focus back from a webview when a resize changes the layout', async () => {
		await renderAt(1200);
		const summaryGrid = within(screen.getByTestId('data-explorer-summary')).getByRole('grid');
		act(() => summaryGrid.focus());

		// Move focus into an iframe the way Chrome does, with no related target on focusout.
		const iframe = document.createElement('iframe');
		iframe.title = 'webview';
		document.body.appendChild(iframe);
		const dropRelatedTargetFocusOut = (e: FocusEvent) => {
			if (e.relatedTarget) {
				e.stopImmediatePropagation();
			}
		};
		mainWindow.addEventListener('focusout', dropRelatedTargetFocusOut, true);
		act(() => {
			iframe.focus();
			summaryGrid.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
		});
		mainWindow.removeEventListener('focusout', dropRelatedTargetFocusOut, true);
		expect(iframe).toHaveFocus();

		await resizeTo(700);
		expect(iframe).toHaveFocus();
		iframe.remove();
	});

	it('collapses the summary when the setting turns off at a width where the summary would take up more than half', async () => {
		const { instance } = await renderAt(500);
		expect(instance.isSummaryCollapsed).toBe(false);

		await setSetting(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, false);
		expect(instance.isSummaryCollapsed).toBe(true);
	});

	it('keeps the summary open when the setting turns off at a wide width', async () => {
		const { instance } = await renderAt(1200);
		await setSetting(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY, false);
		expect(instance.isSummaryCollapsed).toBe(false);
	});

	it('names a card whose column has not loaded yet', async () => {
		layout = stubLayout(700);
		const backend = createFakeDataExplorerBackend(5);
		// Load the schema of the first three columns only.
		// The fake's getSchema does not use `this`.
		const getSchema = backend.client.getSchema;
		backend.client.getSchema = async (columnIndices: number[]) => getSchema(columnIndices.filter(index => index < 3));
		const instance = createTestDataExplorerInstance(backend);
		ctx.disposables.add(instance);
		rtl.render(
			<PositronDataExplorerContextProvider instance={instance}>
				<DataExplorer />
			</PositronDataExplorerContextProvider>
		);
		await flushLoads();
		expect(cards().map(card => card.getAttribute('aria-label'))).toEqual([
			'column_0, integer column, 0% missing',
			'column_1, string column, 0% missing',
			'column_2, boolean column, 0% missing',
			'Loading column summary',
			'Loading column summary',
		]);
	});
});
