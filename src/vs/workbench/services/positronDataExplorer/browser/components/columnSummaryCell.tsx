/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './columnSummaryCell.css';

// React.
import { useRef, useEffect } from 'react';

// Other dependencies.
import * as nls from '../../../../../nls.js';
import { positronClassNames } from '../../../../../base/common/positronUtilities.js';
import { VectorHistogram } from './vectorHistogram.js';
import { ColumnProfileDate } from './columnProfileDate.js';
import { ColumnProfileNumber } from './columnProfileNumber.js';
import { ColumnProfileInteger } from './columnProfileInteger.js';
import { ColumnProfileObject } from './columnProfileObject.js';
import { ColumnProfileString } from './columnProfileString.js';
import { VectorFrequencyTable } from './vectorFrequencyTable.js';
import { ColumnProfileBoolean } from './columnProfileBoolean.js';
import { ColumnProfileDatetime } from './columnProfileDatetime.js';
import { TableSummaryDataGridInstance } from '../tableSummaryDataGridInstance.js';
import { ColumnDisplayType, ColumnSchema } from '../../../languageRuntime/common/positronDataExplorerComm.js';
import { renderLeadingTrailingWhitespace } from './tableDataCell.js';

/**
 * Constants.
 */
const SPARKLINE_WIDTH = 80;
const SPARKLINE_HEIGHT = 20;
const SPARKLINE_X_AXIS_HEIGHT = 0.5;

/**
 * Formats the percentage of missing values in a column for display.
 * @param nullPercent The percentage of missing values, or undefined if it is not known yet.
 * @returns The formatted percentage, or undefined if it is not known yet.
 */
export function formatNullPercent(nullPercent: number | undefined): string | undefined {
	if (nullPercent === undefined) {
		return undefined;
	} else if (nullPercent <= 0) {
		return '0%';
	} else if (nullPercent >= 100) {
		return '100%';
	} else if (nullPercent > 0 && nullPercent < 1) {
		return '<1%';
	} else {
		// Round the percentage down to an integer to avoid cluttering the UI with decimal places.
		return `${Math.floor(nullPercent)}%`;
	}
}

/**
 * Gets the codicon class for a column's data type.
 * @param typeDisplay The column's display type.
 * @returns The codicon class.
 */
export function dataTypeIconClass(typeDisplay: ColumnDisplayType): string {
	switch (typeDisplay) {
		// Number (including all numeric subtypes).
		case ColumnDisplayType.Floating:
		case ColumnDisplayType.Integer:
		case ColumnDisplayType.Decimal:
			return 'codicon-positron-data-type-number';

		// Boolean.
		case ColumnDisplayType.Boolean:
			return 'codicon-positron-data-type-boolean';

		// String.
		case ColumnDisplayType.String:
			return 'codicon-positron-data-type-string';

		// Date.
		case ColumnDisplayType.Date:
			return 'codicon-positron-data-type-date';

		// Datetime and interval.
		case ColumnDisplayType.Datetime:
		case ColumnDisplayType.Interval:
			return 'codicon-positron-data-type-date-time';

		// Time.
		case ColumnDisplayType.Time:
			return 'codicon-positron-data-type-time';

		// Object.
		case ColumnDisplayType.Object:
			return 'codicon-positron-data-type-object';

		// Array.
		case ColumnDisplayType.Array:
			return 'codicon-positron-data-type-array';

		// Struct.
		case ColumnDisplayType.Struct:
			return 'codicon-positron-data-type-struct';

		// Unknown.
		case ColumnDisplayType.Unknown:
			return 'codicon-positron-data-type-unknown';

		// This shouldn't ever happen.
		default:
			return 'codicon-question';
	}
}

/**
 * ColumnSummaryCellProps interface.
 */
interface ColumnSummaryCellProps {
	instance: TableSummaryDataGridInstance;
	columnSchema: ColumnSchema;
	columnIndex: number;
	onDoubleClick: () => void;
}

/**
 * ColumnSummaryCell component.
 * @param props A ColumnSummaryCellProps that contains the component properties.
 * @returns The rendered component.
 */
export const ColumnSummaryCell = (props: ColumnSummaryCellProps) => {
	// Reference hooks.
	const dataTypeRef = useRef<HTMLDivElement>(undefined!);
	const columnNameRef = useRef<HTMLDivElement>(undefined!);

	/**
	 * ColumnSparkline component.
	 * @returns The rendered component.
	 */
	const ColumnSparkline = () => {
		// Determines whether a sparkline is expected for this column type
		const shouldShowSparkline = () => {
			// With profiles failed there is no sparkline on its way, so the slot renders nothing at
			// all rather than a loading placeholder for work that is over.
			if (props.instance.columnProfilesFailed) {
				return false;
			}

			switch (props.columnSchema.type_display) {
				case ColumnDisplayType.Floating:
				case ColumnDisplayType.Integer:
				case ColumnDisplayType.Decimal:
				case ColumnDisplayType.Boolean:
				case ColumnDisplayType.String:
					return true;
				default:
					return false;
			}
		};

		/**
		 * SparklineLoadingIndicator component.
		 *
		 * Stands in for a sparkline still being computed with the same ellipsis the data grid uses
		 * for a cell still being loaded, rather than with a bar drawn in the null-percent graph's
		 * fill. A bar of that weight and color reads as a datum -- a very wide, very flat one --
		 * and a reader has no way to tell it from a real result until it is replaced. The ellipsis
		 * cannot be mistaken for a measurement.
		 *
		 * It keeps the sparkline's box so nothing shifts when the real one arrives.
		 */
		const SparklineLoadingIndicator = () => {
			return (
				<div
					className='column-sparkline loading-sparkline'
					style={{
						width: SPARKLINE_WIDTH,
						height: SPARKLINE_HEIGHT + SPARKLINE_X_AXIS_HEIGHT
					}}
				>
					<div aria-hidden='true' className='data-grid-loading-mark codicon codicon-ellipsis' />
				</div>
			);
		};

		// Render.
		switch (props.columnSchema.type_display) {
			// Column display types that render a histogram sparkline.
			case ColumnDisplayType.Floating:
			case ColumnDisplayType.Integer:
			case ColumnDisplayType.Decimal: {
				// Get the column histogram.
				const columnHistogram = props.instance.getColumnProfileSmallHistogram(props.columnIndex);
				if (!columnHistogram) {
					return shouldShowSparkline() ? <SparklineLoadingIndicator /> : null;
				}

				// Render the column sparkline.
				return (
					<div
						className='column-sparkline'
						style={{
							width: SPARKLINE_WIDTH,
							height: SPARKLINE_HEIGHT + SPARKLINE_X_AXIS_HEIGHT
						}}
					>
						<VectorHistogram
							columnHistogram={columnHistogram}
							displayType={props.columnSchema.type_display}
							formatOptions={props.instance.profileFormatOptions}
							graphHeight={SPARKLINE_HEIGHT}
							graphWidth={SPARKLINE_WIDTH}
							hoverManager={props.instance.hoverManager}
							xAxisHeight={SPARKLINE_X_AXIS_HEIGHT}
						/>
					</div >
				);
			}

			// Column display types that render a frequency table sparkline.
			case ColumnDisplayType.Boolean:
			case ColumnDisplayType.String: {
				// Get the column frequency table.
				const columnFrequencyTable = props.instance.getColumnProfileSmallFrequencyTable(props.columnIndex);
				if (!columnFrequencyTable) {
					return shouldShowSparkline() ? <SparklineLoadingIndicator /> : null;
				}

				// Render the column sparkline.
				return (
					<div
						className='column-sparkline'
						style={{
							width: SPARKLINE_WIDTH,
							height: SPARKLINE_HEIGHT
						}}
					>
						<VectorFrequencyTable
							columnFrequencyTable={columnFrequencyTable}
							graphHeight={SPARKLINE_HEIGHT}
							graphWidth={SPARKLINE_WIDTH}
							hoverManager={props.instance.hoverManager}
							xAxisHeight={SPARKLINE_X_AXIS_HEIGHT}
						/>
					</div >
				);
			}

			// Column display types that do not render a sparkline.
			case ColumnDisplayType.Date:
			case ColumnDisplayType.Datetime:
			case ColumnDisplayType.Time:
			case ColumnDisplayType.Interval:
			case ColumnDisplayType.Object:
			case ColumnDisplayType.Array:
			case ColumnDisplayType.Struct:
			case ColumnDisplayType.Unknown:
				// Render nothing.
				return null;

			// This shouldn't ever happen.
			default:
				// Render nothing.
				return null;
		}
	};

	/**
	 * ColumnNullPercent component.
	 * @returns The rendered component.
	 */
	const ColumnNullPercent = () => {
		// Get the null percent value for this column
		const nullPercent = props.instance.getColumnProfileNullPercent(props.columnIndex);

		/**
		 * The graph null percent value is used to determine how much of the
		 * "progress bar" for missing values is filled in the UI. This value is
		 * not always the same as the null percent value.
		 *
		 * The null percent value is the percentage of null values in the column.
		 * The graph null percent value may be higher or lower than the null percent
		 * value to ensure the "progress bar" is visually readable by the user.
		 * This is relevant when the percentage of null values is very small or very large.
		 *
		 * In the very small case, we want to ensure that the bar does not look empty.
		 * In the very large case, we want to ensure that the bar does not look completely full.
		 */
		let graphNullPercent = nullPercent;

		if (nullPercent !== undefined) {
			if (nullPercent <= 0) {
				graphNullPercent = 0;
			} else if (nullPercent >= 100) {
				graphNullPercent = 100;
			} else {
				// Pin the graph null percent such that anything above 0% and below 5% reads as 5%
				// and anything below 100% above 95% reads as 95%. This ensures that the missing values
				// "progress bar" is visually readable by the user and does not appear incorrectly empty
				// or full. This is especially important for columns with very few rows.
				graphNullPercent = Math.min(Math.max(nullPercent, 5), 95);
			}
		}

		// Create a reference to the container div
		const containerRef = useRef<HTMLDivElement>(null);

		// Helper function to format the null percentage we display in the UI.
		const getDisplayNullPercent = () => formatNullPercent(nullPercent);

		// Create tooltip text based on nullPercent
		const getTooltipText = () => {
			// Get the null count for this column
			const nullCount = props.instance.getColumnProfileNullCount(props.columnIndex);

			if (nullPercent === undefined || nullCount === undefined) {
				// Nothing to report yet. Which of the two that is depends on whether anything is
				// still working on it: a failed pass stops before the columns behind it, so a
				// column can be left without a count while others around it have one. Asking about
				// this column's own figures first is what keeps the tooltip from contradicting the
				// percentage displayed beside it.
				return props.instance.columnProfilesFailed ?
					nls.localize(
						'positron.missingValues.unavailable',
						'Missing values could not be calculated'
					) :
					nls.localize(
						'positron.missingValues.calculating',
						'Calculating...'
					);
			} else if (nullPercent === 0) {
				return nls.localize(
					'positron.missingValues.none',
					'No missing values'
				);
			} else if (nullPercent === 100) {
				return nls.localize(
					'positron.missingValues.all',
					'All values are missing ({0} values)', nullCount.toLocaleString()
				);
			} else {
				// Format percentage for tooltip
				return nls.localize(
					'positron.missingValues.some',
					'{0} of values are missing ({1} values)',
					getDisplayNullPercent(),
					nullCount.toLocaleString()
				);
			}
		};

		// Show tooltip when mouse enters
		const showTooltip = () => {
			if (containerRef.current) {
				props.instance.hoverManager.showHover(
					containerRef.current,
					getTooltipText()
				);
			}
		};

		// Hide tooltip when mouse leaves
		const hideTooltip = () => {
			props.instance.hoverManager.hideHover();
		};

		// Cleanup when component unmounts
		useEffect(() => {
			return () => {
				props.instance.hoverManager.hideHover();
			};
		}, []);

		// Render.
		return (
			<div
				ref={containerRef}
				className='column-null-percent'
				onMouseEnter={showTooltip}
				onMouseLeave={hideTooltip}
			>
				{nullPercent !== undefined &&
					<div className={positronClassNames('text-percent', { 'zero': nullPercent === 0 })}>
						{getDisplayNullPercent()}
					</div>
				}
				<div className='graph-percent'>
					<svg shapeRendering='geometricPrecision' viewBox='0 0 52 14'>
						<defs>
							<clipPath id='clip-indicator'>
								<rect height='12' rx='6' ry='6' width='50' x='1' y='1' />
							</clipPath>
						</defs>
						{graphNullPercent === undefined ?
							<g>
								<rect className='empty'
									height='12'
									rx='6'
									ry='6'
									strokeWidth='1'
									width='50'
									x='1'
									y='1'
								/>
							</g> :
							<g>
								<rect className='background'
									height='12'
									rx='6'
									ry='6'
									strokeWidth='1'
									width='50'
									x='1'
									y='1'
								/>
								<rect className='indicator'
									clipPath='url(#clip-indicator)'
									height='12'
									rx='6'
									ry='6'
									width={50 * ((100 - graphNullPercent) / 100)}
									x='1'
									y='1'
								/>
							</g>
						}
					</svg>
				</div>
			</div >
		);
	};

	/**
	 * ColumnProfile component.
	 * @returns The rendered component.
	 */
	const ColumnProfile = () => {
		// Return the profile for the display type.
		switch (props.columnSchema.type_display) {
			// Integer - use dedicated integer formatter
			case ColumnDisplayType.Integer:
				return <ColumnProfileInteger columnIndex={props.columnIndex} instance={props.instance} />;

			// Other numeric types
			case ColumnDisplayType.Floating:
			case ColumnDisplayType.Decimal:
				return <ColumnProfileNumber columnIndex={props.columnIndex} instance={props.instance} />;

			// Boolean.
			case ColumnDisplayType.Boolean:
				return <ColumnProfileBoolean columnIndex={props.columnIndex} instance={props.instance} />;

			// String.
			case ColumnDisplayType.String:
				return <ColumnProfileString columnIndex={props.columnIndex} instance={props.instance} />;

			// Date.
			case ColumnDisplayType.Date:
				return <ColumnProfileDate columnIndex={props.columnIndex} instance={props.instance} />;

			// Datetime.
			case ColumnDisplayType.Datetime:
				return <ColumnProfileDatetime columnIndex={props.columnIndex} instance={props.instance} />;

			// Object (pandas columns of dtype=object that are not uniformly typed).
			case ColumnDisplayType.Object:
				return <ColumnProfileObject columnIndex={props.columnIndex} instance={props.instance} />;

			// Column display types that do not render a profile.
			case ColumnDisplayType.Time:
			case ColumnDisplayType.Interval:
			case ColumnDisplayType.Array:
			case ColumnDisplayType.Struct:
			case ColumnDisplayType.Unknown:
				// Render nothing.
				return null;

			// This shouldn't ever happen.
			default:
				// Render nothing.
				return null;
		}
	};

	// Set the data type icon.
	const dataTypeIcon = dataTypeIconClass(props.columnSchema.type_display);

	// Get the expanded state of the column.
	const expanded = props.instance.isColumnExpanded(props.columnIndex);

	// Set the summary stats supported flag.
	const summaryStatsSupported = props.instance.canToggleColumnExpansion(props.columnIndex);

	const renderedColumn = renderLeadingTrailingWhitespace(props.columnSchema.column_name);

	// Determine whether this is the cursor.
	const cursor = props.columnIndex === props.instance.cursorRowIndex;

	// Render.
	return (
		<div
			className='column-summary'
			onDoubleClick={props.onDoubleClick}
			onMouseDown={() => {
				props.instance.scrollToRow(props.columnIndex);
				props.instance.setCursorRow(props.columnIndex);
			}}
		>
			<div
				className={positronClassNames(
					'cursor-indicator',
					{ 'cursor': cursor },
					{ 'focused': cursor && props.instance.focused }
				)}
			/>
			<div className='basic-info'>
				<div
					className={
						positronClassNames(
							'expand-collapse-button',
							{ 'disabled': !summaryStatsSupported }
						)
					}
					onClick={summaryStatsSupported ? async () =>
						await props.instance.toggleExpandColumn(props.columnIndex) : undefined
					}
				>
					{expanded ?
						<div className={`expand-collapse-icon codicon codicon-chevron-down`} /> :
						<div className={`expand-collapse-icon codicon codicon-chevron-right`} />
					}
				</div>
				<div
					ref={dataTypeRef}
					className={`data-type-icon codicon ${dataTypeIcon}`}
					onMouseLeave={() => props.instance.hoverManager.hideHover()}
					onMouseOver={() =>
						props.instance.hoverManager.showHover(
							dataTypeRef.current,
							`${props.columnSchema.type_name}`
						)
					}
				/>
				<div
					ref={columnNameRef}
					className='column-name'
					onMouseLeave={() => props.instance.hoverManager.hideHover()}
					onMouseOver={() => {
						if (props.columnSchema.column_label) {
							props.instance.hoverManager.showHover(
								columnNameRef.current,
								props.columnSchema.column_label
							);
						}
					}}
				>
					{renderedColumn}
				</div>
				{!expanded && <ColumnSparkline />}
				<ColumnNullPercent />
			</div>
			{expanded && <ColumnProfile />}
		</div>
	);
};
