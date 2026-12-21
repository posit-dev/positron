/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './columnSummaryCards.css';
import '../../../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import { Ref, useEffect, useLayoutEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../../nls.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { positronClassNames } from '../../../../../../base/common/positronUtilities.js';
import { keepWheelFromWorkbench } from '../../../../positronWorkbenchWheel.js';
import { observeElementSize } from '../../../../positronDataGrid/utilities/observeElementSize.js';
import { ColumnSelectionState } from '../../../../positronDataGrid/classes/dataGridInstance.js';
import { IPositronDataExplorerInstance } from '../../../../../services/positronDataExplorer/browser/interfaces/positronDataExplorerInstance.js';
import { COLUMN_SUMMARY_CARD_GAP, COLUMN_SUMMARY_CARD_STRIDE, COLUMN_SUMMARY_CARD_WIDTH, TableSummaryDataGridInstance } from '../../../../../services/positronDataExplorer/browser/tableSummaryDataGridInstance.js';
import { ColumnDisplayType } from '../../../../../services/languageRuntime/common/positronDataExplorerComm.js';
import { dataTypeIconClass, formatNullPercent } from '../../../../../services/positronDataExplorer/browser/components/columnSummaryCell.js';
import { ColumnProfileSparklineFrequencyTable, ColumnProfileSparklineHistogram } from '../../../../../services/positronDataExplorer/browser/components/columnProfileSparklines.js';

/**
 * Localized strings.
 */
const cardsLabel = localize('positron.dataExplorer.columnSummaryCards', "Column Summaries");
const missingUnknown = localize('positron.dataExplorer.columnSummaryCard.missingUnknown', "missing values not calculated yet");
const missingUnavailable = localize('positron.dataExplorer.columnSummaryCard.missingUnavailable', "missing values unavailable");
const loadingCardLabel = localize('positron.dataExplorer.columnSummaryCard.loading', "Loading column summary");

/**
 * Gets the accessible name of a card, like "region, string column, 0% missing".
 * @param columnName The column name.
 * @param typeDisplay The column's display type.
 * @param nullPercent The formatted percentage of missing values, or undefined if not known.
 * @param profilesFailed Whether the column profiles failed to load.
 * @returns The accessible name.
 */
function cardName(columnName: string, typeDisplay: string, nullPercent: string | undefined, profilesFailed: boolean) {
	if (nullPercent !== undefined) {
		return localize(
			'positron.dataExplorer.columnSummaryCard.name',
			"{0}, {1} column, {2} missing",
			columnName,
			typeDisplay,
			nullPercent
		);
	}
	return localize(
		'positron.dataExplorer.columnSummaryCard.nameNoMissing',
		"{0}, {1} column, {2}",
		columnName,
		typeDisplay,
		profilesFailed ? missingUnavailable : missingUnknown
	);
}

/**
 * ColumnSummaryCardProps interface.
 */
interface ColumnSummaryCardProps {
	readonly summary: TableSummaryDataGridInstance;
	readonly columnIndex: number;
	readonly position: number;
	readonly count: number;
	readonly focusable: boolean;
	readonly selected: boolean;
	readonly buttonRef?: Ref<HTMLButtonElement>;
	readonly onPressed: (columnIndex: number, position: number) => void;
}

/**
 * ColumnSummaryCard component. One column's type, name, sparkline, and missing values.
 * @param props A ColumnSummaryCardProps that contains the component properties.
 * @returns The rendered component.
 */
const ColumnSummaryCard = (props: ColumnSummaryCardProps) => {
	// The card fills in once the column's schema loads.
	const columnSchema = props.summary.getColumnSchema(props.columnIndex);
	const nullPercent = formatNullPercent(props.summary.getColumnProfileNullPercent(props.columnIndex));
	const profilesFailed = props.summary.columnProfilesFailed;

	/**
	 * Renders the sparkline, a loading mark while it loads, or nothing for a type without one.
	 * @returns The rendered sparkline.
	 */
	const renderSparkline = () => {
		if (!columnSchema) {
			return null;
		}
		switch (columnSchema.type_display) {
			case ColumnDisplayType.Floating:
			case ColumnDisplayType.Integer:
			case ColumnDisplayType.Decimal: {
				const columnHistogram = props.summary.getColumnProfileSmallHistogram(props.columnIndex);
				return columnHistogram ?
					<ColumnProfileSparklineHistogram
						columnHistogram={columnHistogram}
						displayType={columnSchema.type_display}
						formatOptions={props.summary.profileFormatOptions}
						hoverManager={props.summary.hoverManager}
					/> :
					!profilesFailed && <div aria-hidden='true' className='card-sparkline-loading codicon codicon-ellipsis' />;
			}
			case ColumnDisplayType.Boolean:
			case ColumnDisplayType.String: {
				const columnFrequencyTable = props.summary.getColumnProfileSmallFrequencyTable(props.columnIndex);
				return columnFrequencyTable ?
					<ColumnProfileSparklineFrequencyTable
						columnFrequencyTable={columnFrequencyTable}
						hoverManager={props.summary.hoverManager}
					/> :
					!profilesFailed && <div aria-hidden='true' className='card-sparkline-loading codicon codicon-ellipsis' />;
			}
			default:
				return null;
		}
	};

	// Render.
	return (
		<div
			aria-posinset={props.position + 1}
			aria-setsize={props.count}
			className='column-summary-card-item'
			role='listitem'
			style={{ left: props.position * COLUMN_SUMMARY_CARD_STRIDE, width: COLUMN_SUMMARY_CARD_WIDTH }}
		>
			<button
				ref={props.buttonRef}
				aria-label={columnSchema ?
					cardName(columnSchema.column_name, columnSchema.type_display, nullPercent, profilesFailed) :
					loadingCardLabel
				}
				aria-pressed={props.selected}
				className={positronClassNames('column-summary-card', { 'selected': props.selected })}
				data-position={props.position}
				tabIndex={props.focusable ? 0 : -1}
				type='button'
				onClick={() => props.onPressed(props.columnIndex, props.position)}
			>
				{columnSchema ?
					<>
						<div aria-hidden='true' className='card-header'>
							<div className={`card-type-icon codicon ${dataTypeIconClass(columnSchema.type_display)}`} />
							<div className='card-column-name'>{columnSchema.column_name}</div>
						</div>
						<div aria-hidden='true' className='card-type-name'>{columnSchema.type_name}</div>
						<div aria-hidden='true' className='card-sparkline'>{renderSparkline()}</div>
						<div aria-hidden='true' className='card-missing'>
							{nullPercent !== undefined ?
								localize('positron.dataExplorer.columnSummaryCard.missing', "{0} missing", nullPercent) :
								profilesFailed ? missingUnavailable : '⋯'
							}
						</div>
					</> :
					<div aria-hidden='true' className='card-sparkline-loading codicon codicon-ellipsis' />
				}
			</button>
		</div>
	);
};

/**
 * ColumnSummaryCardsProps interface.
 */
interface ColumnSummaryCardsProps {
	readonly instance: IPositronDataExplorerInstance;
}

/**
 * ColumnSummaryCards component. One card per column, in a row that scrolls sideways, in the
 * summary's order. Only the cards in view render, plus a few on each side. Clicking a card selects
 * its column in the data grid and scrolls the grid to it.
 *
 * The row is one Tab stop. The card commands move focus between the cards (Left, Right, Home,
 * and End by default).
 * @param props A ColumnSummaryCardsProps that contains the component properties.
 * @returns The rendered component.
 */
export const ColumnSummaryCards = (props: ColumnSummaryCardsProps) => {
	// Reference hooks.
	const scrollRef = useRef<HTMLDivElement>(undefined!);
	const pendingFocusRef = useRef(false);
	const focusableCardRef = useRef<HTMLButtonElement>(null);

	// State hooks.
	const [, setRenderCount] = useState(0);

	// Get the grids. The summary instance owns which cards are in view and which card is the Tab
	// stop.
	const summary = props.instance.tableSchemaDataGridInstance;
	const tableData = props.instance.tableDataDataGridInstance;
	const { count, firstRendered, lastRendered, focusPosition } = summary.cardsLayout;

	// Re-render when the summary or the cards change, or the data grid's selection changes.
	useEffect(() => {
		const disposableStore = new DisposableStore();
		const rerender = () => setRenderCount(renderCount => renderCount + 1);
		disposableStore.add(summary.onDidUpdate(rerender));
		disposableStore.add(tableData.onDidUpdate(rerender));
		return () => disposableStore.dispose();
	}, [summary, tableData]);

	// Show the cards instead of the summary grid. This is a layout effect so that, when the cards
	// go away, the summary goes back to its grid before the grid asks for its own profiles.
	useLayoutEffect(() => {
		const disposable = summary.showCards();
		return () => disposable.dispose();
	}, [summary]);

	// Track the width of the row. The cards show only with the adaptive layout on, so they check
	// the width in a floating window too.
	useLayoutEffect(() => {
		summary.setCardsViewportWidth(scrollRef.current.offsetWidth);
		const widthObserver = observeElementSize(scrollRef.current, width => summary.setCardsViewportWidth(width), true);
		return () => widthObserver.dispose();
	}, [summary]);

	// Tell the instance whether the cards hold focus, so the card commands apply.
	useEffect(() => {
		const scroll = scrollRef.current;
		const focusInHandler = () => props.instance.setSummaryCardsFocused(true);
		const focusOutHandler = (e: FocusEvent) => {
			if (!(e.relatedTarget instanceof Node) || !scroll.contains(e.relatedTarget)) {
				props.instance.setSummaryCardsFocused(false);
			}
		};
		scroll.addEventListener('focusin', focusInHandler);
		scroll.addEventListener('focusout', focusOutHandler);
		return () => {
			scroll.removeEventListener('focusin', focusInHandler);
			scroll.removeEventListener('focusout', focusOutHandler);
			props.instance.setSummaryCardsFocused(false);
		};
	}, [props.instance]);

	// When a card command moves focus, scroll the card into view. It gets focus once it renders.
	useEffect(() => {
		const disposable = summary.onDidMoveCardFocus(scrollLeft => {
			scrollRef.current.scrollLeft = scrollLeft;
			pendingFocusRef.current = true;
			setRenderCount(renderCount => renderCount + 1);
		});
		return () => disposable.dispose();
	}, [summary]);

	// Focus the card a card command moved to, once it renders.
	useEffect(() => {
		if (pendingFocusRef.current) {
			pendingFocusRef.current = false;
			focusableCardRef.current?.focus();
		}
	});

	/**
	 * Selects a card's column in the data grid and scrolls the grid to it. Focus stays on the card.
	 * @param columnIndex The column index.
	 * @param position The card's position.
	 */
	const cardPressedHandler = (columnIndex: number, position: number) => {
		summary.setCardsFocusPosition(position);
		tableData.selectColumn(columnIndex);
		tableData.setCursorColumn(columnIndex);
		void tableData.scrollToColumn(columnIndex);
	};

	// Render. The focusable card may be scrolled out of view, so it renders too, to keep the row a
	// Tab stop.
	const renderedColumnIndexes = lastRendered >= firstRendered ?
		summary.columnIndexesAtPositions(firstRendered, lastRendered) :
		[];
	const renderedPositions = renderedColumnIndexes.map((columnIndex, i) => ({ columnIndex, position: firstRendered + i }));
	if (count > 0 && (focusPosition < firstRendered || focusPosition > lastRendered)) {
		const columnIndex = summary.columnIndexesAtPositions(focusPosition, focusPosition)[0];
		if (columnIndex !== undefined) {
			renderedPositions.push({ columnIndex, position: focusPosition });
		}
	}
	return (
		<div
			ref={scrollRef}
			className='column-summary-cards positron-scrollbar'
			data-part='cards'
			onScroll={e => summary.setCardsScrollLeft(e.currentTarget.scrollLeft)}
			onWheel={e => {
				keepWheelFromWorkbench(e);
				// The row only scrolls sideways, so a vertical wheel scrolls it sideways too.
				if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
					e.currentTarget.scrollLeft += e.deltaY;
				}
			}}
		>
			<div
				aria-label={cardsLabel}
				className='column-summary-cards-list'
				role='list'
				style={{ width: Math.max(count * COLUMN_SUMMARY_CARD_STRIDE - COLUMN_SUMMARY_CARD_GAP, 0) }}
			>
				{renderedPositions.map(({ columnIndex, position }) =>
					<ColumnSummaryCard
						key={columnIndex}
						buttonRef={position === focusPosition ? focusableCardRef : undefined}
						columnIndex={columnIndex}
						count={count}
						focusable={position === focusPosition}
						position={position}
						selected={tableData.columnSelectionState(columnIndex) !== ColumnSelectionState.None}
						summary={summary}
						onPressed={cardPressedHandler}
					/>
				)}
			</div>
		</div>
	);
};
