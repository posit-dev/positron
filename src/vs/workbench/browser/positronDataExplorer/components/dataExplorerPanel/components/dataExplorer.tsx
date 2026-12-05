/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './dataExplorer.css';

// React.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

// Other dependencies.
import * as DOM from '../../../../../../base/browser/dom.js';
import { PixelRatio } from '../../../../../../base/browser/pixelRatio.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { PositronDataGrid } from '../../../../positronDataGrid/positronDataGrid.js';
import { positronClassNames } from '../../../../../../base/common/positronUtilities.js';
import { IEditorOptions } from '../../../../../../editor/common/config/editorOptions.js';
import { usePositronDataExplorerContext } from '../../../positronDataExplorerContext.js';
import { FontMeasurements } from '../../../../../../editor/browser/config/fontMeasurements.js';
import { SORTING_BUTTON_WIDTH } from '../../../../positronDataGrid/components/dataGridColumnHeader.js';
import { usePositronReactServicesContext } from '../../../../../../base/browser/positronReactRendererContext.js';
import { ColumnWidthCalculators } from '../../../../../services/positronDataExplorer/common/tableDataCache.js';
import { PositronDataExplorerLayout } from '../../../../../services/positronDataExplorer/browser/interfaces/positronDataExplorerService.js';
import { VerticalSplitter, VerticalSplitterResizeParams } from '../../../../../../base/browser/ui/positronComponents/splitters/verticalSplitter.js';
import { SummaryRowActionBar } from './summaryRowActionBar/summaryRowActionBar.js';
import { SummaryProfilesNotice } from './summaryProfilesNotice/summaryProfilesNotice.js';
import { NoSearchResults } from './noSearchResults.js';
import { createBareFontInfoFromRawSettings } from '../../../../../../editor/common/config/fontInfoFromSettings.js';
import { usePositronConfiguration } from '../../../../../../base/browser/positronReactHooks.js';
import { DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY } from '../../../../../services/positronDataExplorer/browser/positronDataExplorerSummary.js';
import { DataExplorerWidthClass, getWidthClass } from '../../../../../services/positronDataExplorer/common/dataExplorerWidthClass.js';
import { observeElementSize } from '../../../../positronDataGrid/utilities/observeElementSize.js';
import { NarrowLayoutBar } from './narrowLayoutBar.js';
import { ColumnSummaryCards } from './columnSummaryCards.js';
import { DataExplorerPart, getFocusedPart, revealColumnAndFocus } from '../utility/dataExplorerFocus.js';

/**
 * Constants.
 */
const MIN_COLUMN_WIDTH = 300;
const DEFAULT_SUMMARY_WIDTH = 350;

/**
 * DataExplorer component.
 * @returns The rendered component.
 */
export const DataExplorer = () => {
	// Context hooks.
	const services = usePositronReactServicesContext();
	const context = usePositronDataExplorerContext();

	// Reference hooks.
	const dataExplorerRef = useRef<HTMLDivElement>(undefined!);
	const columnNameExemplarRef = useRef<HTMLDivElement>(undefined!);
	const typeNameExemplarRef = useRef<HTMLDivElement>(undefined!);
	const sortIndexExemplarRef = useRef<HTMLDivElement>(undefined!);
	const leftColumnRef = useRef<HTMLDivElement>(undefined!);
	const splitterRef = useRef<HTMLDivElement>(undefined!);
	const rightColumnRef = useRef<HTMLDivElement>(undefined!);

	// State hooks.
	const [width, setWidth] = useState(0);
	const [layout, setLayout] = useState(context.instance.layout);
	const [columnsWidth, setColumnsWidth] = useState(0);
	const [animateColumnsWidth, setAnimateColumnsWidth] = useState(false);
	const [columnsCollapsed, setColumnsCollapsed] = useState(context.instance.isSummaryCollapsed);
	const [summaryLoading, setSummaryLoading] = useState(
		() => context.instance.tableSchemaDataGridInstance.loading
	);
	const [summaryProfilesFailure, setSummaryProfilesFailure] = useState(
		() => context.instance.tableSchemaDataGridInstance.columnProfilesFailure
	);
	const [summaryProfilesPartial, setSummaryProfilesPartial] = useState(
		() => context.instance.tableSchemaDataGridInstance.columnProfilesPartial
	);
	const [summaryProfilesRetrying, setSummaryProfilesRetrying] = useState(
		() => context.instance.tableSchemaDataGridInstance.columnProfilesRetrying
	);
	const [measuredWidthClass, setMeasuredWidthClass] = useState<DataExplorerWidthClass | undefined>(undefined);
	const [narrowShowsData, setNarrowShowsData] = useState(() => context.instance.narrowShowsData);

	// The part of the Data Explorer that last had focus. When a layout change unmounts the part
	// that had focus, focus moves to the matching part of the new layout.
	const lastFocusedPartRef = useRef<DataExplorerPart | undefined>(undefined);

	// The grid to focus after Show Data or Show Summary, and the column to put its cursor on.
	const pendingNarrowFocusRef = useRef<{ grid: DataExplorerPart; columnIndex: number } | undefined>(undefined);

	// The width class the Data Explorer shows. With the adaptive layout off it is always wide.
	// With it on, it is undefined until the first width is measured, so that no grid mounts at a
	// layout it is about to leave.
	const adaptiveLayout = usePositronConfiguration<boolean>(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY) === true;
	const widthClass: DataExplorerWidthClass | undefined = adaptiveLayout ? measuredWidthClass : 'wide';
	const showsSummaryOnly = widthClass === 'narrow' && !narrowShowsData;

	// The summary panel's notice row, which reports that the summaries could not be calculated and
	// stays put for as long as a retry of them is running. It has to survive the retry rather than
	// come and go with the message: taking the row away would resize the grid below it, and that
	// resize starts a profile load of its own, which cancels the retry partway.
	//
	// Collapsing the panel hides the notice (see summary-collapsed in dataExplorer.css) rather than
	// removing its row: a notice left visible paints its icon in the sliver beside the splitter, but
	// taking the row away would make the grid jump partway through the collapse animation, and
	// putting it back on expand would resize the grid.
	const summaryNotice = summaryProfilesFailure !== undefined || summaryProfilesRetrying;

	// Track whether the summary panel has anything to show yet, and whether its summary statistics
	// failed to compute. Until the panel has anything it paints a progress indicator, and there is
	// nothing for its action bar to sort or filter -- so the action bar and the row it occupies both
	// come away, which is also what keeps the panel's indicator level with the data grid's rather
	// than 36px below it.
	useEffect(() => {
		// Create the disposable store for cleanup.
		const disposableStore = new DisposableStore();

		// Pick up where the instance stands now, in case it changed before this ran, and follow it
		// from here.
		const summaryInstance = context.instance.tableSchemaDataGridInstance;
		const readSummaryInstance = () => {
			setSummaryLoading(summaryInstance.loading);
			setSummaryProfilesFailure(summaryInstance.columnProfilesFailure);
			setSummaryProfilesPartial(summaryInstance.columnProfilesPartial);
			setSummaryProfilesRetrying(summaryInstance.columnProfilesRetrying);
		};
		readSummaryInstance();
		disposableStore.add(summaryInstance.onDidUpdate(readSummaryInstance));

		// Return the cleanup function that will dispose of the event handlers.
		return () => disposableStore.dispose();
	}, [context.instance.tableSchemaDataGridInstance]);

	// Dynamic column width layout.
	useLayoutEffect(() => {
		// Get the window for the data explorer.
		const window = DOM.getWindow(dataExplorerRef.current);

		// Calculate the horizontal cell padding. This is a setting, so it doesn't change over the
		// lifetime of the table data data grid instance.
		const horizontalCellPadding =
			context.instance.tableDataDataGridInstance.horizontalCellPadding * 2;

		/**
		 * Creates the column header width calculator.
		 *
		 * The canvas, the exemplar fonts, and the basic column header width are all established
		 * here, once, because none of them change while the calculator is in use. The calculator
		 * that comes back reads nothing from the document, which matters because the table data
		 * cache holds it across several backend round trips and calls it once per column: reading a
		 * computed style per call cost a style resolution per column, and threw outright if the
		 * calculator was called after this component unmounted, when the exemplar refs are null.
		 * @returns The column header width calculator.
		 */
		const createColumnHeaderWidthCalculator = (): ColumnWidthCalculators['columnHeaderWidthCalculator'] => {
			// Create a canvas and a 2D rendering context for it to measure text with. The canvas is
			// never added to the document, so it stays usable for as long as the calculator is held.
			const canvas = window.document.createElement('canvas');
			const canvasRenderingContext2D = canvas.getContext('2d');

			// Measure the width of a sort digit and read the exemplar fonts. The sort index is
			// styled with font-variant-numeric tabular-nums, so we can calculate the width of the
			// sort index by multiplying the width of a sort digit by 2.
			let sortIndexWidth = 0;
			let columnNameFont = '';
			let typeNameFont = '';
			if (canvasRenderingContext2D) {
				canvasRenderingContext2D.font =
					DOM.getComputedStyle(sortIndexExemplarRef.current).font;
				sortIndexWidth = canvasRenderingContext2D.measureText('99').width;
				columnNameFont = DOM.getComputedStyle(columnNameExemplarRef.current).font;
				typeNameFont = DOM.getComputedStyle(typeNameExemplarRef.current).font;
			}

			// Calculate the basic column header width. This allows for horizontal cell padding,
			// the sorting button, the sort indicator, the sort index, and the border to be
			// displayed, at a minimum.
			const basicColumnHeaderWidth =
				horizontalCellPadding +	// Horizontal cell padding.
				sortIndexWidth +		// The sort index width.
				6 +						// The sort index padding.
				20 + 					// The sort indicator width
				SORTING_BUTTON_WIDTH +	// The sorting button width.
				1;						// +1 for the border.

			return (columnName, typeName) => {
				// If the column header is empty, or text cannot be measured, return the basic
				// column header width.
				if ((!columnName && !typeName) || !canvasRenderingContext2D) {
					return basicColumnHeaderWidth;
				}

				// Measure the column name width using the font of the column name exemplar.
				let columnNameWidth = 0;
				if (columnName) {
					canvasRenderingContext2D.font = columnNameFont;
					columnNameWidth = canvasRenderingContext2D.measureText(columnName).width;
				}

				// Measure the type name width using the font of the type name exemplar.
				let typeNameWidth = 0;
				if (typeName) {
					canvasRenderingContext2D.font = typeNameFont;
					typeNameWidth = canvasRenderingContext2D.measureText(typeName).width;
				}

				// Calculate and return the column header width.
				return Math.ceil(Math.max(columnNameWidth, typeNameWidth) + basicColumnHeaderWidth);
			};
		};

		// Create the column header width calculator. Once is enough: it measures with the exemplar
		// fonts, which are the inherited workbench font plus static CSS, so nothing it depends on
		// changes over the lifetime of this component.
		const columnHeaderWidthCalculator = createColumnHeaderWidthCalculator();

		/**
		 * Creates the column width calculators. Column values are rendered in the editor font, so the
		 * column value width calculator is rebuilt whenever that font changes.
		 * @returns The column width calculators.
		 */
		const createColumnWidthCalculators = (): ColumnWidthCalculators => {
			// Get the editor font space width.
			const { spaceWidth } = FontMeasurements.readFontInfo(
				window,
				createBareFontInfoFromRawSettings(
					services.configurationService.getValue<IEditorOptions>('editor'),
					PixelRatio.getInstance(window).value
				)
			);

			return {
				columnHeaderWidthCalculator,
				columnValueWidthCalculator: length => Math.ceil(
					(spaceWidth * length) +
					horizontalCellPadding +
					1 // For the border.
				)
			};
		};

		// Set the column width calculators.
		context.instance.tableDataDataGridInstance.setColumnWidthCalculators(createColumnWidthCalculators());

		// Create a disposable store for event handlers within this layout effect
		const disposableStore = new DisposableStore();

		// Add the onDidChangeConfiguration event handler.
		disposableStore.add(services.configurationService.onDidChangeConfiguration(configurationChangeEvent => {
			// When something in the editor changes, determine whether it's font-related and, if it
			// is, apply the new font info.
			if (configurationChangeEvent.affectsConfiguration('editor')) {
				if (configurationChangeEvent.affectedKeys.has('editor.fontFamily') ||
					configurationChangeEvent.affectedKeys.has('editor.fontWeight') ||
					configurationChangeEvent.affectedKeys.has('editor.fontSize') ||
					configurationChangeEvent.affectedKeys.has('editor.fontLigatures') ||
					configurationChangeEvent.affectedKeys.has('editor.fontVariations') ||
					configurationChangeEvent.affectedKeys.has('editor.lineHeight') ||
					configurationChangeEvent.affectedKeys.has('editor.letterSpacing')
				) {
					// Rebuild the column width calculators so column values are measured with the new
					// editor font.
					context.instance.tableDataDataGridInstance.setColumnWidthCalculators(
						createColumnWidthCalculators()
					);
				}
			}
		}));

		// Return the cleanup function that disposes event listeners and cleans up resources
		return () => {
			context.instance.tableDataDataGridInstance.setColumnWidthCalculators(undefined);
			disposableStore.dispose();
		};
	}, [services.configurationService, context.instance.tableDataDataGridInstance]);

	// Main useEffect. This is where we set up event handlers.
	useEffect(() => {
		// Create the disposable store for cleanup.
		const disposableStore = new DisposableStore();

		// Add the onDidChangeLayout event handler.
		disposableStore.add(context.instance.onDidChangeLayout(layout => {
			setLayout(layout);
		}));

		// Add the onDidCollapseSummary event handler.
		disposableStore.add(context.instance.onDidCollapseSummary(() => {
			if (!columnsCollapsed) {
				setAnimateColumnsWidth(!services.accessibilityService.isMotionReduced());
				setColumnsCollapsed(true);
			}
		}));

		// Add the onDidExpandSummary event handler.
		disposableStore.add(context.instance.onDidExpandSummary(() => {
			if (columnsCollapsed) {
				setAnimateColumnsWidth(!services.accessibilityService.isMotionReduced());
				setColumnsCollapsed(false);
			}
		}));

		// Add the onDidChangeNarrowShowsData event handler.
		disposableStore.add(context.instance.onDidChangeNarrowShowsData(showsData => {
			setNarrowShowsData(showsData);
		}));

		// Return the cleanup function that will dispose of the event handlers.
		return () => disposableStore.dispose();
	}, [columnsCollapsed, services.accessibilityService, context.instance]);

	// Automatic layout useLayoutEffect.
	useLayoutEffect(() => {
		// Set the initial width and width class.
		const initialWidth = dataExplorerRef.current.offsetWidth;
		setWidth(initialWidth);
		setMeasuredWidthClass(previous => getWidthClass(initialWidth, previous));

		// Set the initial columns width - use stored width or default
		const savedWidth = context.instance.summaryWidth;
		const columnsWidth = savedWidth > 0
			? Math.max(savedWidth, MIN_COLUMN_WIDTH)
			: DEFAULT_SUMMARY_WIDTH;
		setColumnsWidth(columnsWidth);

		// Collapse the summary panel if it would take up more than 50%
		// of the width and isn't already collapsed. In the adaptive layout, the width class takes
		// the place of this: a narrow Data Explorer shows the narrow layout instead, so the
		// collapsed state means only the user's own choice.
		const adaptiveLayoutAtMount =
			services.configurationService.getValue<boolean>(DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY) === true;
		if (!adaptiveLayoutAtMount && columnsWidth > (initialWidth * 0.5) && !context.instance.isSummaryCollapsed) {
			context.instance.collapseSummary();
			// Set the summary panel collapsed state manually here in case the
			// onDidCollapseSummary event is not registered by the time this
			// layout effect runs
			setColumnsCollapsed(true);
		}

	}, [services.configurationService, context.instance]);

	// Observe the width of the data explorer. With the adaptive layout on, this also works in a
	// floating window. With it off, this uses the main window's ResizeObserver, as before.
	useLayoutEffect(() => {
		// The observer is replaced when the setting changes. Measure now, in case the width changed
		// while the old observer could not see it.
		if (adaptiveLayout) {
			const currentWidth = dataExplorerRef.current.offsetWidth;
			setWidth(currentWidth);
			setMeasuredWidthClass(previous => getWidthClass(currentWidth, previous));
		}

		const widthObserver = observeElementSize(dataExplorerRef.current, newWidth => {
			setWidth(newWidth);
			setMeasuredWidthClass(previous => getWidthClass(newWidth, previous));
		}, adaptiveLayout);

		// Return the cleanup function that will stop observing the width.
		return () => widthObserver.dispose();
	}, [adaptiveLayout]);

	// When the adaptive layout turns off, the summary comes back beside the data grid at the Data
	// Explorer's current width. Collapse it if it would take up more than half, as on mount.
	const adaptiveLayoutRef = useRef(adaptiveLayout);
	useLayoutEffect(() => {
		const wasAdaptiveLayout = adaptiveLayoutRef.current;
		adaptiveLayoutRef.current = adaptiveLayout;
		if (!wasAdaptiveLayout || adaptiveLayout) {
			return;
		}

		const currentWidth = dataExplorerRef.current.offsetWidth;
		if (currentWidth > 0 && columnsWidth > (currentWidth * 0.5) && !context.instance.isSummaryCollapsed) {
			context.instance.collapseSummary();
			setColumnsCollapsed(true);
		}
	}, [adaptiveLayout, columnsWidth, context.instance]);

	// Tell the instance which width class shows, so the editor can set its context key.
	useEffect(() => {
		if (widthClass) {
			context.instance.setWidthClass(widthClass);
		}
	}, [context.instance, widthClass]);

	// Track the part of the Data Explorer that has focus.
	useEffect(() => {
		const dataExplorer = dataExplorerRef.current;
		const focusInHandler = () => {
			lastFocusedPartRef.current = getFocusedPart(dataExplorer);
		};
		const focusOutHandler = (e: FocusEvent) => {
			// Forget the part only when focus moves out of the Data Explorer. Focus that is lost
			// because a layout change unmounted the focused part has no related target, and is
			// restored by the effect below.
			if (e.relatedTarget instanceof Node && !dataExplorer.contains(e.relatedTarget)) {
				lastFocusedPartRef.current = undefined;
			}
		};
		dataExplorer.addEventListener('focusin', focusInHandler);
		dataExplorer.addEventListener('focusout', focusOutHandler);
		return () => {
			dataExplorer.removeEventListener('focusin', focusInHandler);
			dataExplorer.removeEventListener('focusout', focusOutHandler);
		};
	}, []);

	// When a layout change unmounts the part that had focus, move focus to the matching part of
	// the new layout, on the same column. This runs as a passive effect, after the grids of the new
	// layout have subscribed to their focus requests.
	useEffect(() => {
		const lastFocusedPart = lastFocusedPartRef.current;
		if (!lastFocusedPart) {
			return;
		}

		// Restore focus only when it fell to the page body because the focused part unmounted.
		// Focus that moved elsewhere, such as into a webview's iframe, which sends no related
		// target, stays where it is.
		const activeElement = DOM.getActiveElement();
		if (activeElement && activeElement !== activeElement.ownerDocument.body) {
			if (!dataExplorerRef.current.contains(activeElement)) {
				lastFocusedPartRef.current = undefined;
			}
			return;
		}

		// Find the column that had focus.
		const tableData = context.instance.tableDataDataGridInstance;
		const tableSummary = context.instance.tableSchemaDataGridInstance;
		const columnIndex = lastFocusedPart === 'summary' ?
			tableSummary.cursorRowIndex :
			tableData.cursorColumnIndex;

		// Focus the data grid, unless only the summary shows.
		lastFocusedPartRef.current = showsSummaryOnly ? 'summary' : 'data';
		return revealColumnAndFocus(
			showsSummaryOnly ? tableSummary : tableData,
			columnIndex,
			showsSummaryOnly ? 'row' : 'column'
		);
	}, [context.instance, showsSummaryOnly, widthClass]);

	// ColumnsWidth Layout useEffect.
	useLayoutEffect(() => {
		// The columns only exist in the wide layout.
		if (widthClass !== 'wide') {
			return;
		}

		// Set up the columns.
		let tableSchemaColumn: HTMLDivElement;
		let tableDataColumn: HTMLDivElement;
		switch (layout) {
			// Summary on left.
			case PositronDataExplorerLayout.SummaryOnLeft:
				tableSchemaColumn = leftColumnRef.current;
				tableDataColumn = rightColumnRef.current;
				break;

			// Summary on right.
			case PositronDataExplorerLayout.SummaryOnRight:
				tableSchemaColumn = rightColumnRef.current;
				tableDataColumn = leftColumnRef.current;
				break;
		}

		// Layout the columns.
		tableDataColumn.style.width = 'auto';
		if (columnsCollapsed) {
			tableSchemaColumn.style.width = '0';
			if (animateColumnsWidth) {
				tableSchemaColumn.style.transition = 'width 0.1s ease-out';
				setAnimateColumnsWidth(false);
			}
		} else {
			tableSchemaColumn.style.width = `${columnsWidth}px`;
			if (animateColumnsWidth) {
				tableSchemaColumn.style.transition = 'width 0.1s ease-out';
				setAnimateColumnsWidth(false);
			}
		}
	}, [animateColumnsWidth, columnsCollapsed, columnsWidth, layout, widthClass]);

	/**
	 * Switches the narrow layout between the summary and the data grid. Focus moves to the grid
	 * that appears, on the same column.
	 * @param showsData true to show the data grid; false to show the summary.
	 */
	const narrowShowsDataHandler = (showsData: boolean) => {
		const tableData = context.instance.tableDataDataGridInstance;
		const tableSummary = context.instance.tableSchemaDataGridInstance;
		pendingNarrowFocusRef.current = showsData ?
			{ grid: 'data', columnIndex: tableSummary.cursorRowIndex } :
			{ grid: 'summary', columnIndex: tableData.cursorColumnIndex };
		if (showsData) {
			tableData.selectColumn(tableSummary.cursorRowIndex);
			tableData.setCursorColumn(tableSummary.cursorRowIndex);
		}
		context.instance.setNarrowShowsData(showsData);
	};

	// After Show Data or Show Summary, focus the grid that appears, on the same column. This runs
	// as a passive effect, after the new grid has subscribed to its focus requests.
	useEffect(() => {
		const pendingNarrowFocus = pendingNarrowFocusRef.current;
		if (!pendingNarrowFocus) {
			return;
		}
		pendingNarrowFocusRef.current = undefined;
		lastFocusedPartRef.current = pendingNarrowFocus.grid;
		return pendingNarrowFocus.grid === 'data' ?
			revealColumnAndFocus(context.instance.tableDataDataGridInstance, pendingNarrowFocus.columnIndex, 'column') :
			revealColumnAndFocus(context.instance.tableSchemaDataGridInstance, pendingNarrowFocus.columnIndex, 'row');
	}, [context.instance, narrowShowsData]);

	/**
	 * onBeginResize handler.
	 * @returns A VerticalSplitterResizeParams containing the resize parameters.
	 */
	const beginResizeHandler = (): VerticalSplitterResizeParams => ({
		minimumWidth: MIN_COLUMN_WIDTH,
		maximumWidth: Math.trunc(2 * width / 3),
		startingWidth: columnsWidth
	});

	/**
	 * onResize handler.
	 * @param newColumnsWidth The new columns width.
	 */
	const resizeHandler = (newColumnsWidth: number) => {
		setColumnsWidth(newColumnsWidth);
		context.instance.summaryWidth = newColumnsWidth;
	};

	/**
	 * Renders the wide layout: the summary beside the data grid.
	 * @returns The rendered wide layout.
	 */
	const renderWideLayout = () => (
		<>
			<div ref={leftColumnRef} className='left-column'>
				{layout === PositronDataExplorerLayout.SummaryOnLeft && !summaryLoading &&
					<SummaryRowActionBar
						instance={context.instance.tableSchemaDataGridInstance}
					/>
				}
				{layout === PositronDataExplorerLayout.SummaryOnLeft && summaryNotice &&
					<SummaryProfilesNotice
						failure={summaryProfilesFailure}
						instance={context.instance.tableSchemaDataGridInstance}
						partial={summaryProfilesPartial}
						retrying={summaryProfilesRetrying}
					/>
				}
				<div className='data-grid-container' data-part={layout === PositronDataExplorerLayout.SummaryOnLeft ? 'summary' : 'data'}
					data-testid={layout === PositronDataExplorerLayout.SummaryOnLeft ? 'data-explorer-summary' : 'data-explorer-data'}
				>
					<PositronDataGrid
						instance={layout === PositronDataExplorerLayout.SummaryOnLeft ?
							context.instance.tableSchemaDataGridInstance :
							context.instance.tableDataDataGridInstance
						}
					/>
					{layout !== PositronDataExplorerLayout.SummaryOnLeft && <NoSearchResults />}
				</div>
			</div>
			{layout === PositronDataExplorerLayout.SummaryOnLeft && columnsCollapsed &&
				<div className='collapsed-left-spacer' />
			}
			<div ref={splitterRef} className='splitter'>
				<VerticalSplitter
					alwaysShowExpandCollapseButton={true}
					collapsible={true}
					invert={layout === PositronDataExplorerLayout.SummaryOnRight}
					isCollapsed={columnsCollapsed}
					showSash={true}
					onBeginResize={beginResizeHandler}
					onCollapsedChanged={collapsed => {
						setAnimateColumnsWidth(!services.accessibilityService.isMotionReduced());
						if (collapsed) {
							context.instance.collapseSummary();
						} else {
							context.instance.expandSummary();
						}
					}}
					onResize={resizeHandler}
				/>
			</div>
			{layout === PositronDataExplorerLayout.SummaryOnRight && columnsCollapsed &&
				<div className='collapsed-right-spacer' />
			}
			<div ref={rightColumnRef} className='right-column'>
				{layout !== PositronDataExplorerLayout.SummaryOnLeft && !summaryLoading &&
					<SummaryRowActionBar
						instance={context.instance.tableSchemaDataGridInstance}
					/>
				}
				{layout !== PositronDataExplorerLayout.SummaryOnLeft && summaryNotice &&
					<SummaryProfilesNotice
						failure={summaryProfilesFailure}
						instance={context.instance.tableSchemaDataGridInstance}
						partial={summaryProfilesPartial}
						retrying={summaryProfilesRetrying}
					/>
				}
				<div className='data-grid-container' data-part={layout === PositronDataExplorerLayout.SummaryOnLeft ? 'data' : 'summary'}
					data-testid={layout === PositronDataExplorerLayout.SummaryOnLeft ? 'data-explorer-data' : 'data-explorer-summary'}
				>
					<PositronDataGrid
						instance={layout === PositronDataExplorerLayout.SummaryOnLeft ?
							context.instance.tableDataDataGridInstance :
							context.instance.tableSchemaDataGridInstance
						}
					/>
					{layout === PositronDataExplorerLayout.SummaryOnLeft && <NoSearchResults />}
				</div>
			</div>
		</>
	);

	/**
	 * Renders the summary's action bar and its profile failure notice.
	 * @returns The rendered summary header.
	 */
	const renderSummaryHeader = () => (
		<>
			{!summaryLoading &&
				<SummaryRowActionBar
					instance={context.instance.tableSchemaDataGridInstance}
				/>
			}
			{summaryNotice &&
				<SummaryProfilesNotice
					failure={summaryProfilesFailure}
					instance={context.instance.tableSchemaDataGridInstance}
					partial={summaryProfilesPartial}
					retrying={summaryProfilesRetrying}
				/>
			}
		</>
	);

	/**
	 * Renders the narrow layout: the summary only, or the data grid only.
	 * @returns The rendered narrow layout.
	 */
	const renderNarrowLayout = () => (
		<div className='narrow-layout'>
			<NarrowLayoutBar
				showsData={narrowShowsData}
				onShowDataChanged={narrowShowsDataHandler}
			/>
			{showsSummaryOnly && renderSummaryHeader()}
			<div
				className='data-grid-container'
				data-part={showsSummaryOnly ? 'summary' : 'data'}
				data-testid={showsSummaryOnly ? 'data-explorer-summary' : 'data-explorer-data'}
			>
				{showsSummaryOnly ?
					<PositronDataGrid
						key='summary'
						instance={context.instance.tableSchemaDataGridInstance}
					/> :
					<>
						<PositronDataGrid
							key='data'
							instance={context.instance.tableDataDataGridInstance}
						/>
						<NoSearchResults />
					</>
				}
			</div>
		</div>
	);

	/**
	 * Renders the medium layout: the column summary cards above the data grid.
	 * @returns The rendered medium layout.
	 */
	const renderMediumLayout = () => (
		<div className='medium-layout'>
			{renderSummaryHeader()}
			{!summaryLoading && <ColumnSummaryCards instance={context.instance} />}
			<div
				className='data-grid-container'
				data-part='data'
				data-testid='data-explorer-data'
			>
				<PositronDataGrid instance={context.instance.tableDataDataGridInstance} />
				<NoSearchResults />
			</div>
		</div>
	);

	// Render.
	return (
		<div
			ref={dataExplorerRef}
			className={positronClassNames(
				'data-explorer',
				{ 'summary-on-left': widthClass === 'wide' && layout === PositronDataExplorerLayout.SummaryOnLeft },
				{ 'summary-on-right': widthClass === 'wide' && layout === PositronDataExplorerLayout.SummaryOnRight },
				{ 'width-class-narrow': widthClass === 'narrow' },
				{ 'width-class-medium': widthClass === 'medium' },
				{ 'summary-loading': summaryLoading },
				{ 'summary-showing-notice': summaryNotice },
				{ 'summary-collapsed': widthClass === 'wide' && columnsCollapsed }
			)}
			data-testid='data-explorer'
		>
			<div ref={columnNameExemplarRef} className='column-name-exemplar' />
			<div ref={typeNameExemplarRef} className='type-name-exemplar' />
			<div ref={sortIndexExemplarRef} className='sort-index-exemplar' />

			{widthClass === 'narrow' && renderNarrowLayout()}
			{widthClass === 'medium' && renderMediumLayout()}
			{widthClass === 'wide' && renderWideLayout()}
		</div >
	);
};
