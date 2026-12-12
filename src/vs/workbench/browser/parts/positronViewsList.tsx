/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronViewsList.css';

// React.
import { MutableRefObject } from 'react';

// Other dependencies.
import { PositronReactRenderer } from '../../../base/browser/positronReactRenderer.js';
import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../common/views.js';
import { keepWheelFromWorkbench } from '../positronWorkbenchWheel.js';
import { RowIcon } from './sidebar/positronNewUI/newUIViewList.js';
import { useListArrowKeys } from './sidebar/positronNewUI/useListArrowKeys.js';

/** A row for one view group. */
export interface PositronViewsListRow {
	readonly id: string;
	readonly title: string;
	readonly icon: ThemeIcon | URI | undefined;
	/** Whether Positron ships the view group, as opposed to an extension the user installed. */
	readonly builtIn: boolean;
}

interface PositronViewsListProps {
	readonly rows: readonly PositronViewsListRow[];
	/** Opens a row's view group. */
	readonly onOpenRow: (id: string) => void;
	/** Receives the row that is the Tab stop, so the part can focus the list. */
	readonly tabStopRef?: MutableRefObject<HTMLButtonElement | null>;
}

const BUILT_IN_HEADING_ID = 'positron-views-list-built-in';
const EXTENSIONS_HEADING_ID = 'positron-views-list-extensions';

/**
 * The list a part shows when none of its view groups is open. It has one row for each view group
 * the part can show, with Positron's own view groups first and the ones from extensions after.
 * A click, Enter, or Space on a row opens its view group.
 *
 * The list is one Tab stop: Tab lands on the first row, and Up, Down, Home, and End move between
 * rows, across both sections.
 */
export const PositronViewsList = ({ rows, onOpenRow, tabStopRef }: PositronViewsListProps) => {
	const { rowRef, onKeyDown } = useListArrowKeys<HTMLButtonElement>(rows.length);

	if (rows.length === 0) {
		return <div className='empty-pane-message'>{localize('positron.newUI.emptyPane', "No views to show")}</div>;
	}

	// Sections keep the rows' order, so a row's place in `rows` is also its place among the
	// buttons on the page.
	const builtIn = rows.filter(row => row.builtIn);
	const sections = [
		{ headingId: BUILT_IN_HEADING_ID, heading: localize('positron.newUI.viewsList.builtIn', "Built In"), rows: builtIn, firstIndex: 0 },
		{ headingId: EXTENSIONS_HEADING_ID, heading: localize('positron.newUI.viewsList.fromExtensions', "From Extensions"), rows: rows.filter(row => !row.builtIn), firstIndex: builtIn.length },
	].filter(section => section.rows.length > 0);

	return (
		// The wrapper is not a control. It passes arrow keys on to the focused row, and keeps
		// wheel scrolling of a long list away from the workbench.
		// eslint-disable-next-line jsx-a11y/no-static-element-interactions
		<div className='positron-views-list' onKeyDown={onKeyDown} onWheel={keepWheelFromWorkbench}>
			{sections.map(section =>
				<section key={section.headingId}>
					<h3 className='positron-views-list-heading' id={section.headingId}>{section.heading}</h3>
					<ul aria-labelledby={section.headingId} className='positron-views-list-rows' role='list'>
						{section.rows.map((row, index) => {
							const rowIndex = section.firstIndex + index;
							const setRef = rowRef(rowIndex);
							return (
								<li key={row.id}>
									<button
										ref={element => {
											setRef(element);
											if (rowIndex === 0 && tabStopRef) {
												tabStopRef.current = element;
											}
										}}
										className='positron-views-list-row'
										tabIndex={rowIndex === 0 ? 0 : -1}
										title={row.title}
										onClick={() => onOpenRow(row.id)}
									>
										<RowIcon icon={row.icon} />
										<span className='positron-views-list-label'>{row.title}</span>
									</button>
								</li>
							);
						})}
					</ul>
				</section>
			)}
		</div>
	);
};

/**
 * Orders view group rows as a tab row orders its tabs. A view group the tab row does not list
 * goes last.
 */
export function orderViewsListRows(rows: readonly PositronViewsListRow[], tabOrder: readonly string[]): PositronViewsListRow[] {
	const place = (row: PositronViewsListRow) => {
		const index = tabOrder.indexOf(row.id);
		return index === -1 ? tabOrder.length : index;
	};
	return [...rows].sort((a, b) => place(a) - place(b));
}

/**
 * Draws the views list of one part and keeps it current as view groups come and go.
 */
export class PositronViewsListView extends Disposable {
	private readonly _renderer: PositronReactRenderer;
	private readonly _modelListeners = this._register(new DisposableStore());
	private readonly _tabStopRef: MutableRefObject<HTMLButtonElement | null> = { current: null };

	/**
	 * @param container The element to draw the list in.
	 * @param _location The part's location. Its view groups get the rows.
	 * @param _getTabOrder Gets the ids of the part's view groups in tab row order.
	 * @param _openGroup Opens a view group and focuses it.
	 */
	constructor(
		container: HTMLElement,
		private readonly _location: ViewContainerLocation,
		private readonly _getTabOrder: () => readonly string[],
		private readonly _openGroup: (id: string) => void,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
	) {
		super();
		this._renderer = this._register(new PositronReactRenderer(container));
		this._register(this._viewDescriptorService.onDidChangeViewContainers(() => this.render()));
		this._register(this._viewDescriptorService.onDidChangeContainerLocation(() => this.render()));
		this.render();
	}

	/** Moves keyboard focus to the first row. Does nothing when the list has no rows. */
	focus(): void {
		this._tabStopRef.current?.focus();
	}

	/** The part's view groups that have views to show, in tab row order. */
	rows(): PositronViewsListRow[] {
		const rows: PositronViewsListRow[] = [];
		for (const container of this._viewDescriptorService.getViewContainersByLocation(this._location)) {
			const model = this._viewDescriptorService.getViewContainerModel(container);
			// A view group with no views to show has no tab either.
			if (model.activeViewDescriptors.length > 0) {
				rows.push({ id: container.id, title: model.title, icon: model.icon, builtIn: !container.extensionId });
			}
		}
		return orderViewsListRows(rows, this._getTabOrder());
	}

	/** Draws the list again. The part calls this when its tab order changes. */
	render(): void {
		this._modelListeners.clear();
		for (const container of this._viewDescriptorService.getViewContainersByLocation(this._location)) {
			const model = this._viewDescriptorService.getViewContainerModel(container);
			this._modelListeners.add(model.onDidChangeActiveViewDescriptors(() => this.render()));
			this._modelListeners.add(model.onDidChangeContainerInfo(() => this.render()));
		}
		this._renderer.render(
			<PositronViewsList
				rows={this.rows()}
				tabStopRef={this._tabStopRef}
				onOpenRow={this._openGroup}
			/>
		);
	}
}
