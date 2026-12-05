/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { JSX } from 'react';

// Other dependencies.
import { Emitter } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { TableSummaryCache } from '../common/tableSummaryCache.js';
import { ColumnSummaryCell } from './components/columnSummaryCell.js';
import { COLUMN_PROFILE_DATE_LINE_COUNT } from './components/columnProfileDate.js';
import { COLUMN_PROFILE_NUMBER_LINE_COUNT } from './components/columnProfileNumber.js';
import { COLUMN_PROFILE_OBJECT_LINE_COUNT } from './components/columnProfileObject.js';
import { COLUMN_PROFILE_STRING_LINE_COUNT } from './components/columnProfileString.js';
import { COLUMN_PROFILE_BOOLEAN_LINE_COUNT } from './components/columnProfileBoolean.js';
import { PositronReactServices } from '../../../../base/browser/positronReactServices.js';
import { COLUMN_PROFILE_DATE_TIME_LINE_COUNT } from './components/columnProfileDatetime.js';
import { DataGridInstance } from '../../../browser/positronDataGrid/classes/dataGridInstance.js';
import { DataExplorerClientInstance } from '../../languageRuntime/common/languageRuntimeDataExplorerClient.js';
import { PositronActionBarHoverManager } from '../../../../platform/positronActionBar/browser/positronActionBarHoverManager.js';
import { BackendState, ColumnDisplayType, ColumnProfileType, SearchSchemaSortOrder, SupportStatus } from '../../languageRuntime/common/positronDataExplorerComm.js';

/**
 * The width of a column summary card, in pixels. Wide enough for a 200px sparkline and the card's
 * padding.
 */
export const COLUMN_SUMMARY_CARD_WIDTH = 216;

/**
 * The gap between column summary cards, in pixels.
 */
export const COLUMN_SUMMARY_CARD_GAP = 8;

/**
 * The distance from the start of one column summary card to the start of the next, in pixels.
 */
export const COLUMN_SUMMARY_CARD_STRIDE = COLUMN_SUMMARY_CARD_WIDTH + COLUMN_SUMMARY_CARD_GAP;

/**
 * The number of column summary cards rendered past each edge of the row, so a short scroll shows
 * cards that are already rendered.
 */
const COLUMN_SUMMARY_CARD_OVERSCAN = 3;

/**
 * A move of focus between the column summary cards.
 */
export type ColumnSummaryCardFocusMove = 'next' | 'previous' | 'first' | 'last';

/**
 * The column summary cards to render, by position in the summary's order.
 */
export interface ColumnSummaryCardsLayout {
	/** The number of cards. */
	readonly count: number;
	/** The first position rendered. */
	readonly firstRendered: number;
	/** The last position rendered, or less than firstRendered when there are no cards. */
	readonly lastRendered: number;
	/** The position of the card that is the row's Tab stop. */
	readonly focusPosition: number;
}

/**
 * Constants.
 */
const SUMMARY_HEIGHT = 34;
const PROFILE_LINE_HEIGHT = 20;
const OVERSCAN_FACTOR = 3;

/**
 * TableSummaryDataGridInstance class.
 *
 * This class is used to display a summary of each column in the dataset.
 * This instance manages represents a column from the dataset and displays
 * summary information such as data type, null count, and summary statistics.
 */
export class TableSummaryDataGridInstance extends DataGridInstance {
	//#region Private Properties

	/**
	 * Gets the Positron React services.
	 */
	private readonly _services = PositronReactServices.services;

	/**
	 * The current column name search filter text.
	 */
	private _searchText = '';

	/**
	 * The current sort option for the summary rows
	 *
	 * If no sort option is set, the summary rows
	 * are displayed in their original order.
	 */
	private _sortOption: SearchSchemaSortOrder = SearchSchemaSortOrder.Original;

	/**
	 * The onDidSelectColumn event emitter.
	 */
	private readonly _onDidSelectColumnEmitter = this._register(new Emitter<number>);

	/**
	 * The onDidMoveCardFocus event emitter. Fires with the scroll offset that brings the card into
	 * view.
	 */
	private readonly _onDidMoveCardFocusEmitter = this._register(new Emitter<number>);

	public readonly _hoverManager: PositronActionBarHoverManager;

	/**
	 * Whether the data explorer is currently visible.
	 * When not visible, expensive operations are deferred.
	 */
	private _visible = true;

	/**
	 * Whether a schema update is pending because we were not visible when it occurred.
	 */
	private _pendingSchemaUpdate = false;

	/**
	 * Whether a data update is pending because we were not visible when it occurred.
	 */
	private _pendingDataUpdate = false;

	/**
	 * Whether the initial data load has been completed.
	 * Used to trigger initial load when first becoming visible.
	 */
	private _initialLoadComplete = false;

	/**
	 * Whether the layout entries have been applied, which is what tells the panel it knows how many
	 * rows it has -- one per column of the table -- and so has something it can lay out.
	 */
	private _layoutEntriesApplied = false;

	/**
	 * Whether the initial load failed. The panel still has no layout entries, but going on waiting
	 * for entries that are not coming would leave a progress indicator turning forever -- and would
	 * keep the action bar, and with it search and sort, out of the panel. So it paints what it has
	 * instead. Cleared when becoming visible retries the load.
	 */
	private _initialLoadFailed = false;

	/**
	 * Whether the column summary cards show instead of the summary grid.
	 */
	private _cardsShown = false;

	/**
	 * The horizontal scroll offset of the column summary cards row, in pixels.
	 */
	private _cardsScrollLeft = 0;

	/**
	 * The width of the column summary cards row, in pixels.
	 */
	private _cardsViewportWidth = 0;

	/**
	 * The position of the column summary card that is the row's Tab stop.
	 */
	private _cardsFocusPosition = 0;

	/**
	 * The column indexes of the cards in view when their profiles were last loaded, joined.
	 */
	private _cardsInViewKey = '';

	//#endregion Private Properties

	//#region Constructor

	/**
	 * Constructor.
	 * @param _dataExplorerClientInstance The data explorer client instance.
	 * @param _tableSummaryCache The table summary cache.
	 */
	constructor(
		private readonly _dataExplorerClientInstance: DataExplorerClientInstance,
		private readonly _tableSummaryCache: TableSummaryCache
	) {
		// Call the base class's constructor.
		super({
			columnHeaders: false,
			rowHeaders: false,
			defaultColumnWidth: 0,
			defaultRowHeight: SUMMARY_HEIGHT,
			columnResize: false,
			rowResize: false,
			columnPinning: false,
			// We need to enable row pinning so the layout height is properly calculated
			// when there are pinned rows in the TableSummaryDataGridInstance.
			// In TableSummaryDataGridInstance, pinned rows are actually pinned columns
			// There is no UI in the table summary panel to pin/unpin rows. Instead, rows
			// are pinned/unpinned programatically when a user pin/unpins a column in the main
			// data grid.
			rowPinning: true,
			maximumPinnedRows: 10,
			horizontalScrollbar: false,
			verticalScrollbar: true,
			scrollbarThickness: 14,
			scrollbarOverscroll: 0,
			useEditorFont: false,
			automaticLayout: true,
			cellBorders: false,
			internalCursor: false,
			selection: false
		});

		// Set the column layout entries. There is always one column.
		this._columnLayoutManager.setEntries(1);

		// Add the onDidSchemaUpdate event handler.
		this._register(this._dataExplorerClientInstance.onDidSchemaUpdate(async () => {
			// If not visible, defer the update until we become visible.
			if (!this._visible) {
				this._pendingSchemaUpdate = true;
				return;
			}
			// Clear pending flags since we're doing the work now.
			this._pendingSchemaUpdate = false;
			this._pendingDataUpdate = false;
			await this.handleSchemaUpdate();
		}));

		// Add the onDidDataUpdate event handler.
		this._register(this._dataExplorerClientInstance.onDidDataUpdate(async () => {
			// If not visible, defer the update until we become visible.
			if (!this._visible) {
				this._pendingDataUpdate = true;
				return;
			}
			// Clear pending flag since we're doing the work now.
			this._pendingDataUpdate = false;
			await this.handleDataUpdate();
		}));

		// Add the onDidUpdateBackendState event handler.
		// This handles UI-initiated operations (like setRowFilters, setSortColumns)
		// that change the backend state. For backend-initiated events, onDidSchemaUpdate
		// or onDidDataUpdate will also fire and do additional work.
		this._register(this._dataExplorerClientInstance.onDidUpdateBackendState(async state => {
			// If not visible, defer the update until we become visible.
			if (!this._visible) {
				this._pendingDataUpdate = true;
				return;
			}
			// Update layout entries and fetch data with cache invalidation.
			await this.updateLayoutEntries(state);

			// Do not fetch data here. For backend-initiated events,
			// onDidUpdateBackendState fires before onDidSchemaUpdate /
			// onDidDataUpdate. Fetching here would compute profiles
			// twice -- once here and again in the schema/data handler.
			// UI-initiated operations (setRowFilters, sortData) handle
			// their own cache updates explicitly.
		}));

		// Add the table summary cache onDidUpdate event handler.
		this._register(this._tableSummaryCache.onDidUpdate(() =>
			// Fire the onDidUpdate event.
			this.fireOnDidUpdateEvent()
		));

		// Create the hover manager.
		this._hoverManager = this._register(new PositronActionBarHoverManager(
			true,
			this._services.configurationService,
			this._services.hoverService
		));

		// Show tooltip hovers right away.
		this._hoverManager.setCustomHoverDelay(0);
	}

	//#endregion Constructor

	//#region DataGridInstance Properties

	/**
	 * Gets the number of columns.
	 */
	get columns() {
		return 1;
	}

	/**
	 * Gets the number of rows.
	 */
	get rows() {
		return this._tableSummaryCache.columns;
	}

	/**
	 * Gets a value which indicates whether the panel does not yet know enough to lay itself out
	 * correctly. It has one row per column of the table, so it can't lay out until it knows how many
	 * columns there are -- which on a slow backend means waiting on the table's shape, or on the
	 * search that stands in for it while a search or a sort is applied.
	 */
	override get loading() {
		return !this._layoutEntriesApplied && !this._initialLoadFailed;
	}

	/**
	 * Gets the search text.
	 */
	get searchText() {
		return this._searchText;
	}

	/**
	 * Gets the sort option.
	 */
	get sortOption() {
		return this._sortOption;
	}

	/**
	 * Gets the scroll width.
	 */
	override get scrollWidth() {
		return 0;
	}

	/**
	 * Gets the first column.
	 */
	override get firstColumn() {
		return {
			columnIndex: 0,
			left: 0,
			width: 0,
		};
	}

	//#endregion DataGridInstance Properties

	//#region DataGridInstance Methods

	/**
	 * Fetches data.
	 * @param invalidateCache A value which indicates whether to invalidate the cache.
	 * @returns A Promise<void> that resolves when the operation is complete.
	 */
	override async fetchData(invalidateCache?: boolean) {
		const columnIndices = this.visibleColumnIndexes();
		if (columnIndices) {
			await this.fetchColumnProfiles(columnIndices, invalidateCache);
		}
	}

	/**
	 * Gets the custom width of a column.
	 * @param columnIndex The column index.
	 * @returns The custom width of the column; otherwise, undefined.
	 */
	override getCustomColumnWidth(columnIndex: number): number | undefined {
		return columnIndex === 0 ? this.layoutWidth : undefined;
	}

	/**
	 * Gets a cell.
	 * @param columnIndex The column index.
	 * @param rowIndex The row index.
	 * @returns The cell.
	 */
	cell(columnIndex: number, rowIndex: number): JSX.Element | undefined {
		// Column index must be 0.
		if (columnIndex !== 0) {
			return undefined;
		}

		// Get the column schema.
		const columnSchema = this._tableSummaryCache.getColumnSchema(rowIndex);
		if (!columnSchema) {
			return undefined;
		}

		// Return the ColumnSummaryCell.
		return (
			<ColumnSummaryCell
				columnIndex={rowIndex}
				columnSchema={columnSchema}
				instance={this}
				onDoubleClick={() => this._onDidSelectColumnEmitter.fire(rowIndex)}
			/>
		);
	}

	//#endregion DataGridInstance Methods

	//#region Public Events

	/**
	 * onDidSelectColumn event.
	 */
	readonly onDidSelectColumn = this._onDidSelectColumnEmitter.event;

	/**
	 * onDidMoveCardFocus event. A card command moved focus to another column summary card. Fires
	 * with the scroll offset that brings that card into view, so the row can scroll and focus it.
	 */
	readonly onDidMoveCardFocus = this._onDidMoveCardFocusEmitter.event;

	//#endregion Public Events

	//#region Public Properties

	/**
	 * Gets the configuration service.
	 */
	get configurationService() {
		return this._services.configurationService;
	}

	/**
	 * Gets the hover manager.
	 */
	override get hoverManager() {
		return this._hoverManager;
	}

	/**
	 * Gets the profile format options.
	 */
	get profileFormatOptions() {
		return this._dataExplorerClientInstance.profileFormatOptions;
	}

	//#endregion Public Properties

	//#region Public Methods

	/**
	 * Gets the supported features.
	 * @returns The supported features.
	 */
	getSupportedFeatures() {
		return this._dataExplorerClientInstance.getSupportedFeatures();
	}

	/**
	 * Returns a value which indicates whether the specified column index is expanded.
	 * @param columnIndex The columm index.
	 * @returns A value which indicates whether the specified column index is expanded.
	 */
	isColumnExpanded(columnIndex: number) {
		return this._tableSummaryCache.isColumnExpanded(columnIndex);
	}

	/**
	 * Determines whether summary stats is supported.
	 * @returns true, if summary stats is supported; otherwise, false.
	 */
	isSummaryStatsSupported(): boolean {
		// Check if summary stats feature is enabled globally
		const columnProfilesFeatures = this.getSupportedFeatures().get_column_profiles;
		const summaryStatsSupportStatus = columnProfilesFeatures.supported_types.find(status =>
			status.profile_type === ColumnProfileType.SummaryStats
		);

		// If the summary status support status is undefined, return false.
		if (!summaryStatsSupportStatus) {
			return false;
		}

		// Return the summary stats support status.
		return summaryStatsSupportStatus.support_status === SupportStatus.Supported;
	}

	/**
	 * Determines whether the specified column index can be expanded or collapsed.
	 * @param columnIndex The columm index.
	 * @returns true if the column can be expanded or collapsed; otherwise, false.
	 */
	canToggleColumnExpansion(columnIndex: number): boolean {
		// Get the column schema. If it hasn't been loaded yet, return false.
		const columnSchema = this._tableSummaryCache.getColumnSchema(columnIndex);
		if (!columnSchema) {
			return false;
		}

		let summaryStatsSupported;
		switch (columnSchema.type_display) {
			case ColumnDisplayType.Floating:
			case ColumnDisplayType.Integer:
			case ColumnDisplayType.Decimal:
			case ColumnDisplayType.Boolean:
			case ColumnDisplayType.String:
			case ColumnDisplayType.Date:
			case ColumnDisplayType.Datetime:
			case ColumnDisplayType.Object:
				summaryStatsSupported = this.isSummaryStatsSupported();
				break;
			case ColumnDisplayType.Time:
			case ColumnDisplayType.Interval:
			case ColumnDisplayType.Array:
			case ColumnDisplayType.Struct:
			case ColumnDisplayType.Unknown:
				summaryStatsSupported = false;
				break;

			// This shouldn't ever happen.
			default:
				summaryStatsSupported = false;
				break;
		}

		return summaryStatsSupported;
	}

	/**
	 * Toggles the expanded state of the specified column index.
	 * @param columnIndex The columm index.
	 */
	async toggleExpandColumn(columnIndex: number) {
		if (this._tableSummaryCache.isColumnExpanded(columnIndex)) {
			this._rowLayoutManager.clearSizeOverride(columnIndex);
		} else {
			this._rowLayoutManager.setSizeOverride(columnIndex, this.expandedRowHeight(columnIndex));
		}
		return this._tableSummaryCache.toggleExpandColumn(columnIndex);
	}

	/**
	 * Activates the row at the cursor by toggling its expansion. Called by DataGridWaffle
	 * when the user presses Enter while a row is focused.
	 */
	override async onEnterKey(): Promise<void> {
		// Only allow toggle if summary stats are supported for this column.
		if (this.canToggleColumnExpansion(this.cursorRowIndex)) {
			await this.toggleExpandColumn(this.cursorRowIndex);
		}
	}

	/**
	 * Gets the column schema for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column schema for the specified column index
	 */
	getColumnSchema(columnIndex: number) {
		return this._tableSummaryCache.getColumnSchema(columnIndex);
	}

	/**
	 * Gets the column profile null count for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column profile null count for the specified column index
	 */
	getColumnProfileNullCount(columnIndex: number) {
		return this._tableSummaryCache.getColumnProfile(columnIndex)?.null_count;
	}

	/**
	 * Gets a value which indicates whether the backend failed to deliver column profiles, so no
	 * column will get a summary until the user retries or the source comes back.
	 */
	get columnProfilesFailed() {
		return this._tableSummaryCache.columnProfilesFailed;
	}

	/**
	 * Gets why the backend failed to deliver column profiles, or undefined if it hasn't.
	 */
	get columnProfilesFailure() {
		return this._tableSummaryCache.columnProfilesFailure;
	}

	/**
	 * Gets a value which indicates whether the failure left some columns summarized and others not.
	 */
	get columnProfilesPartial() {
		return this._tableSummaryCache.columnProfilesPartial;
	}

	/**
	 * Gets a value which indicates whether a retry of the column profiles is running.
	 */
	get columnProfilesRetrying() {
		return this._tableSummaryCache.columnProfilesRetrying;
	}

	/**
	 * Loads the column schemas and column profiles for the specified columns.
	 * @param columnIndices The indexes of the columns.
	 * @param invalidateCache A value which indicates whether to invalidate the cache.
	 * @returns A Promise<void> that resolves when the operation is complete.
	 */
	async fetchColumnProfiles(columnIndices: number[], invalidateCache?: boolean): Promise<void> {
		// Only update the cache if the column indices array is not empty. This avoids accidentally
		// clearing the cache during UI state transitions (like resizing) which cause the column
		// indices to be temporarily empty.
		if (columnIndices.length > 0 || invalidateCache) {
			await this._tableSummaryCache.update({
				invalidateCache: !!invalidateCache,
				columnIndices,
			});
		}
	}

	/**
	 * Shows the column summary cards instead of the summary grid. While they show, data updates and
	 * retries load profiles for the cards in view.
	 * @returns A disposable that goes back to the summary grid.
	 */
	showCards(): IDisposable {
		this._cardsShown = true;
		this._cardsInViewKey = '';
		this.loadCardsInView();
		return toDisposable(() => {
			this._cardsShown = false;
		});
	}

	/**
	 * Gets the column summary cards to render.
	 */
	get cardsLayout(): ColumnSummaryCardsLayout {
		const count = this.summaryColumnCount;
		const { firstInView, lastInView } = this.cardPositionsInView();
		return {
			count,
			firstRendered: Math.max(firstInView - COLUMN_SUMMARY_CARD_OVERSCAN, 0),
			lastRendered: Math.min(lastInView + COLUMN_SUMMARY_CARD_OVERSCAN, count - 1),
			focusPosition: Math.min(this._cardsFocusPosition, Math.max(count - 1, 0)),
		};
	}

	/**
	 * Sets the horizontal scroll offset of the column summary cards row.
	 * @param scrollLeft The scroll offset, in pixels.
	 */
	setCardsScrollLeft(scrollLeft: number) {
		if (scrollLeft !== this._cardsScrollLeft) {
			this._cardsScrollLeft = scrollLeft;
			this.loadCardsInView();
			this.fireOnDidUpdateEvent();
		}
	}

	/**
	 * Sets the width of the column summary cards row.
	 * @param width The width, in pixels.
	 */
	setCardsViewportWidth(width: number) {
		if (width !== this._cardsViewportWidth) {
			this._cardsViewportWidth = width;
			this.loadCardsInView();
			this.fireOnDidUpdateEvent();
		}
	}

	/**
	 * Makes a column summary card the row's Tab stop.
	 * @param position The card's position.
	 */
	setCardsFocusPosition(position: number) {
		if (position !== this._cardsFocusPosition) {
			this._cardsFocusPosition = position;
			this.fireOnDidUpdateEvent();
		}
	}

	/**
	 * Moves focus to another column summary card, and scrolls it into view.
	 * @param move Where focus moves.
	 */
	moveCardFocus(move: ColumnSummaryCardFocusMove) {
		const { count, focusPosition } = this.cardsLayout;
		if (count === 0) {
			return;
		}
		let position: number;
		switch (move) {
			case 'next':
				position = Math.min(focusPosition + 1, count - 1);
				break;
			case 'previous':
				position = Math.max(focusPosition - 1, 0);
				break;
			case 'first':
				position = 0;
				break;
			case 'last':
				position = count - 1;
				break;
		}

		// Scroll the card into view.
		const cardStart = position * COLUMN_SUMMARY_CARD_STRIDE;
		let scrollLeft = this._cardsScrollLeft;
		if (cardStart < scrollLeft) {
			scrollLeft = cardStart;
		} else if (cardStart + COLUMN_SUMMARY_CARD_WIDTH > scrollLeft + this._cardsViewportWidth) {
			scrollLeft = cardStart + COLUMN_SUMMARY_CARD_WIDTH - this._cardsViewportWidth;
		}

		this._cardsFocusPosition = position;
		this.setCardsScrollLeft(scrollLeft);
		this.fireOnDidUpdateEvent();
		this._onDidMoveCardFocusEmitter.fire(scrollLeft);
	}

	/**
	 * Gets the number of columns the summary lists, after its search.
	 */
	get summaryColumnCount() {
		return this._rowLayoutManager.entryCount;
	}

	/**
	 * Gets the indexes of the columns at a range of positions in the summary's order, which follows
	 * its search, its sort, and its pinned columns.
	 * @param startingPosition The starting position, inclusive.
	 * @param endingPosition The ending position, inclusive.
	 * @returns The column indexes, or an empty array if the positions are not valid.
	 */
	columnIndexesAtPositions(startingPosition: number, endingPosition: number): number[] {
		return this._rowLayoutManager.mapPositionsToIndexes(startingPosition, endingPosition) ?? [];
	}

	/**
	 * Gets the position of a column in the summary's order.
	 * @param columnIndex The column index.
	 * @returns The position, or undefined if the summary does not list the column.
	 */
	positionOfColumnIndex(columnIndex: number): number | undefined {
		return this._rowLayoutManager.mapIndexToPosition(columnIndex);
	}

	/**
	 * Retries the column profiles for the columns currently in view after a failure.
	 */
	async retryColumnProfiles(): Promise<void> {
		await this._tableSummaryCache.retryColumnProfiles(this.visibleColumnIndexes() ?? []);

		// Catch up on what moved while the retry ran. Scrolling and resizing hold off their own
		// profile pass for the length of a retry rather than cancelling it, so the columns the
		// user landed on are asked about here instead -- from where the panel is now, not where it
		// was when they pressed the button. Costs nothing if it didn't move, and asks for nothing
		// if the retry failed, since a failed panel holds off passes of its own accord.
		await this.fetchData(false);
	}

	/**
	 * Gets the column profile null percent for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column profile null percent for the specified column index
	 */
	getColumnProfileNullPercent(columnIndex: number) {
		const rows = this._tableSummaryCache.rows;

		// If the table has no rows, the null percent is 0% (0 nulls out of 0 total).
		if (!rows) {
			return 0;
		}

		// Get the null count. If it hasn't been loaded yet, return undefined.
		const nullCount = this._tableSummaryCache.getColumnProfile(columnIndex)?.null_count;
		if (nullCount === undefined) {
			return undefined;
		}

		// Calculate and return the column null percent.
		return (nullCount * 100) / rows;
	}

	/**
	 * Gets the column profile summary stats for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column profile summary stats for the specified column index
	 */
	getColumnProfileSummaryStats(columnIndex: number) {
		return this._tableSummaryCache.getColumnProfile(columnIndex)?.summary_stats;
	}

	/**
	 * Gets the column profile small histogram for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column profile small histogram for the specified column index
	 */
	getColumnProfileSmallHistogram(columnIndex: number) {
		return this._tableSummaryCache.getColumnProfile(columnIndex)?.small_histogram;
	}

	/**
	 * Gets the column profile large histogram for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column profile large histogram for the specified column index
	 */
	getColumnProfileLargeHistogram(columnIndex: number) {
		return this._tableSummaryCache.getColumnProfile(columnIndex)?.large_histogram;
	}

	/**
	 * Gets the column profile small frequency table for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column profile small frequency table for the specified column index
	 */
	getColumnProfileSmallFrequencyTable(columnIndex: number) {
		return this._tableSummaryCache.getColumnProfile(columnIndex)?.small_frequency_table;
	}

	/**
	 * Gets the column profile large frequency table for the specified column index.
	 * @param columnIndex The column index.
	 * @returns The column profile large frequency table for the specified column index
	 */
	getColumnProfileLargeFrequencyTable(columnIndex: number) {
		return this._tableSummaryCache.getColumnProfile(columnIndex)?.large_frequency_table;
	}

	/**
	 * Updates the pinned rows in the summary panel.
	 *
	 * Note: The summary panel pins column indices as rows.
	 * This is because the summary panel is a single column data grid
	 * where each row represents a column from the main data grid.
	 *
	 * @param pinnedColumnIndices An array of column indices to pin as rows in the summary panel.
	 */
	async updatePinnedRows(pinnedColumnIndices: number[]): Promise<void> {

		// Temporarily reset the layout to allow pinning any column index
		// This is needed for the case where we have an active search/sort
		// because the layout manager checks against the current entry map
		// of filtered columns, but we want to be able to pin columns that
		// are not in the current entry map.
		const state = await this._dataExplorerClientInstance.getBackendState();
		this._rowLayoutManager.setEntries(state.table_shape.num_columns);

		// Now update the pinned indexes in the row layout manager.
		this._rowLayoutManager.setPinnedIndexes(pinnedColumnIndices);

		if (this.hasNoSearchOrSort()) {
			this.fetchData(false);
		} else {
			// If there's an active search or sort, we need to refresh the layout entries
			// to ensure the new pinned columns are included in the combined entry map
			await this.updateLayoutEntries();
			// Invalidate the cache when pinned columns change with active search/sort
			await this.fetchData(true);
		}

		// Force a re-render when the pinned columns change
		this.fireOnDidUpdateEvent();
	}

	/**
	 * Sets the column name search filter.
	 * @param searchText The search text used to filter column names (case insensitive).
	 */
	async setSearchText(searchText: string): Promise<void> {
		if (this._searchText !== searchText) {
			this._searchText = searchText;
			await this.updateLayoutEntries();
			// invalidate the cache when the search and sort is removed
			await this.fetchData(this.hasNoSearchOrSort());
			// Force a re-render when the search or sort options change
			this.fireOnDidUpdateEvent();
		}
	}

	/**
	 * Sets the sort option for the summary rows.
	 * @param sortOption The sort option used to order the rows.
	 */
	async setSortOption(sortOption: SearchSchemaSortOrder): Promise<void> {
		if (this._sortOption !== sortOption) {
			this._sortOption = sortOption;
			await this.updateLayoutEntries();
			// invalidate the cache when the search and sort is removed
			await this.fetchData(this.hasNoSearchOrSort());
			// Force a re-render when the search or sort options change
			this.fireOnDidUpdateEvent();
		}
	}

	/**
	 * Sets the visibility state.
	 * When becoming visible with pending updates, triggers deferred refresh operations.
	 * @param visible Whether the data explorer is currently visible.
	 */
	async setVisible(visible: boolean): Promise<void> {
		const wasHidden = !this._visible;
		this._visible = visible;

		if (!visible) {
			return;
		}

		// Initial load: first time becoming visible, no data loaded yet.
		if (!this._initialLoadComplete) {
			this._initialLoadComplete = true;
			this._initialLoadFailed = false;
			this._pendingSchemaUpdate = false;
			this._pendingDataUpdate = false;
			try {
				await this.updateLayoutEntries();
				await this.fetchData(true);
			} catch (error) {
				// The load didn't finish, so let becoming visible again retry it. Nothing else
				// would ask for the panel's rows -- the caller only logs what comes out of here.
				this._initialLoadComplete = false;

				// Stop waiting on a load that isn't coming back, and repaint so the panel comes
				// out from behind the progress indicator with its action bar.
				this._initialLoadFailed = true;
				this.fireOnDidUpdateEvent();

				throw error;
			}
			return;
		}

		// Deferred updates: becoming visible after being hidden with pending updates.
		// Schema updates take precedence since they're more comprehensive.
		if (wasHidden) {
			if (this._pendingSchemaUpdate) {
				this._pendingSchemaUpdate = false;
				this._pendingDataUpdate = false;
				await this.handleSchemaUpdate();
			} else if (this._pendingDataUpdate) {
				this._pendingDataUpdate = false;
				await this.handleDataUpdate();
			}
		}
	}

	//#endregion Public Methods

	//#region Private Methods

	/**
	 * Gets the indexes of the columns in view: from the view that shows instead of the summary
	 * grid, if there is one, and otherwise from the rows in view in the summary grid.
	 * @returns The column indexes, or undefined if the summary grid has no rows to show.
	 */
	private visibleColumnIndexes(): number[] | undefined {
		if (this._cardsShown) {
			return this.cardColumnIndexesInView();
		}
		if (!this.firstRow) {
			return undefined;
		}
		return this._rowLayoutManager.getLayoutIndexes(this.verticalScrollOffset, this.layoutHeight, OVERSCAN_FACTOR);
	}

	/**
	 * Gets the positions of the first and last column summary cards in view.
	 * @returns The positions. lastInView is less than firstInView when no card is in view.
	 */
	private cardPositionsInView() {
		const count = this.summaryColumnCount;
		return {
			firstInView: Math.min(Math.floor(this._cardsScrollLeft / COLUMN_SUMMARY_CARD_STRIDE), Math.max(count - 1, 0)),
			lastInView: Math.min(Math.ceil((this._cardsScrollLeft + this._cardsViewportWidth) / COLUMN_SUMMARY_CARD_STRIDE), count) - 1,
		};
	}

	/**
	 * Gets the column indexes of the column summary cards in view.
	 * @returns The column indexes.
	 */
	private cardColumnIndexesInView(): number[] {
		const { firstInView, lastInView } = this.cardPositionsInView();
		return lastInView >= firstInView ? this.columnIndexesAtPositions(firstInView, lastInView) : [];
	}

	/**
	 * Loads profiles for the column summary cards in view, if they show and the cards in view
	 * changed since the last load.
	 */
	private loadCardsInView() {
		if (!this._cardsShown) {
			return;
		}
		const columnIndexes = this.cardColumnIndexesInView();
		const key = columnIndexes.join(',');
		if (key && key !== this._cardsInViewKey) {
			this._cardsInViewKey = key;
			void this.fetchColumnProfiles(columnIndexes);
		}
	}

	/**
	 * Helper function to determine if there is a search or sort option applied.
	 * Used to determine when the cache should be invalidated.
	 * @returns A value which indicates whether there is a search or sort option applied.
	 */
	private hasNoSearchOrSort(): boolean {
		return this._searchText === '' && this._sortOption === SearchSchemaSortOrder.Original;
	}

	/**
	 * Handles a schema update from the backend.
	 */
	private async handleSchemaUpdate(): Promise<void> {
		await this.updateLayoutEntries();
		this.softReset();
		await this.fetchData(true);
	}

	/**
	 * Handles a data update from the backend.
	 */
	private async handleDataUpdate(): Promise<void> {
		await this.updateLayoutEntries();
		await this._tableSummaryCache.refreshColumnProfiles();
		await this.fetchData(true);
	}

	/**
	 * Updates the layout entries to render.
	 * @param state The backend state, if known; otherwise, undefined.
	 */
	private async updateLayoutEntries(state?: BackendState) {
		if (this.hasNoSearchOrSort()) {
			// When there is no search or sort option, we need to tell the layout manager
			// to use the original table shape and render all the data
			if (!state) {
				state = await this._dataExplorerClientInstance.getBackendState();
			}
			this._rowLayoutManager.setEntries(state.table_shape.num_columns);
		} else {
			// Get current pinned indexes from the layout manager BEFORE doing anything else
			// This is important because setEntries() can clear the pinned indexes if they're not
			// in the new entry map
			const pinnedColumns = this._rowLayoutManager.pinnedIndexes;

			// When there is a search or sort option, we need to tell the layout manager
			// to use the filtered table shape and render both pinned columns and search results.
			const searchResults = await this._dataExplorerClientInstance.searchSchema2({
				searchText: this._searchText,
				sortOption: this._sortOption,
			});

			// Create a combined entry map that includes both pinned columns and search results
			// Pinned columns should appear first, followed by search results that aren't already pinned
			const pinnedSet = new Set(pinnedColumns);
			const combinedEntries: number[] = [
				...pinnedColumns,
				...searchResults.matches.filter(matchedColumn => !pinnedSet.has(matchedColumn))
			];

			this._rowLayoutManager.setEntries(combinedEntries.length, undefined, combinedEntries);
		}

		// The panel now knows how many rows it has, which is everything it needs to lay itself out.
		// Until this point it has nothing it can paint, so it shows a progress indicator instead.
		const layoutEntriesWereApplied = this._layoutEntriesApplied;
		this._layoutEntriesApplied = true;

		// Ensures the user is not scrolled off the screen
		// For example: this can happen if the user is scrolled to the end of the table,
		// adds a search filter, which results in a single entry. We need to reset the
		// scroll position back to the top so the user can see the data.
		if (!this.firstRow) {
			this._verticalScrollOffset = 0;
		} else if (this._verticalScrollOffset > this.maximumVerticalScrollOffset) {
			this._verticalScrollOffset = this.maximumVerticalScrollOffset;
		}

		// Announce coming out of the progress indicator ourselves rather than leaving it to the
		// cache update that normally follows: a table with no columns has no rows to fetch, so
		// fetchData returns without touching the cache and the indicator would turn forever.
		if (!layoutEntriesWereApplied) {
			this.fireOnDidUpdateEvent();
		}
	}

	/**
	 * Gets an expanded row height.
	 * @param rowIndex The row index of the expanded row height to return.
	 * @returns The expanded row height.
	 */
	private expandedRowHeight(rowIndex: number): number {
		// Get the column schema. If it hasn't been loaded yet, return the summary height.
		const columnSchema = this._tableSummaryCache.getColumnSchema(rowIndex);
		if (!columnSchema) {
			return SUMMARY_HEIGHT;
		}

		/**
		 * Calculates the row height.
		 * @param displaySparkline A value which indicates whether the sparkline will be displayed.
		 * @param profileLines The number of profile lines.
		 * @returns The row height.
		 */
		const rowHeight = (displaySparkline: boolean, profileLines: number) => {
			// Every row displays the column summary.
			let rowHeight = SUMMARY_HEIGHT;

			// Account for the sparkline.
			if (displaySparkline) {
				rowHeight += 50 + 10;
			}

			// Account for the profile lines.
			if (profileLines) {
				rowHeight += (profileLines * PROFILE_LINE_HEIGHT) + 12;
			}

			// Return the row height.
			return rowHeight;
		};

		// Return the row height.
		switch (columnSchema.type_display) {
			// Number (including all numeric subtypes).
			case ColumnDisplayType.Floating:
			case ColumnDisplayType.Integer:
			case ColumnDisplayType.Decimal:
				return rowHeight(true, COLUMN_PROFILE_NUMBER_LINE_COUNT);

			// Boolean.
			case ColumnDisplayType.Boolean:
				return rowHeight(true, COLUMN_PROFILE_BOOLEAN_LINE_COUNT);

			// String.
			case ColumnDisplayType.String: {
				return rowHeight(true, COLUMN_PROFILE_STRING_LINE_COUNT);
			}

			// Date.
			case ColumnDisplayType.Date: {
				return rowHeight(false, COLUMN_PROFILE_DATE_LINE_COUNT);
			}

			// Datetime.
			case ColumnDisplayType.Datetime: {
				return rowHeight(false, COLUMN_PROFILE_DATE_TIME_LINE_COUNT);
			}

			// Object.
			case ColumnDisplayType.Object: {
				return rowHeight(true, COLUMN_PROFILE_OBJECT_LINE_COUNT);
			}

			// Column display types that do not render a profile.
			case ColumnDisplayType.Time:
			case ColumnDisplayType.Interval:
			case ColumnDisplayType.Array:
			case ColumnDisplayType.Struct:
			case ColumnDisplayType.Unknown: {
				return rowHeight(false, 0);
			}

			// This shouldn't ever happen.
			default: {
				return rowHeight(false, 0);
			}
		}
	}

	//#endregion Private Methods
}
