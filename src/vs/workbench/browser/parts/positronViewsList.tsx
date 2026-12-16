/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronViewsList.css';

// React.
import { CSSProperties, MutableRefObject } from 'react';

// Other dependencies.
import { asCSSUrl } from '../../../base/browser/cssValue.js';
import { PositronReactRenderer } from '../../../base/browser/positronReactRenderer.js';
import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../common/views.js';
import { AI_ENABLED_KEY, isAIEnabled } from '../../services/positronNewUI/common/newUISetup.js';
import { groupViewsMenuItems, ViewsMenuItem } from '../../services/positronNewUI/common/newUIViewsMenuGroups.js';
import { keepWheelFromWorkbench } from '../positronWorkbenchWheel.js';
import { useListArrowKeys } from './sidebar/positronNewUI/useListArrowKeys.js';

/** Draws a view group's icon. Extensions give a URI, drawn as a mask in the text color. */
const RowIcon = ({ icon }: { icon: ThemeIcon | URI | undefined }) => {
	if (ThemeIcon.isThemeIcon(icon)) {
		return <span aria-hidden='true' className={`positron-new-ui-row-icon ${ThemeIcon.asClassName(icon)}`} />;
	}
	if (URI.isUri(icon)) {
		const url = asCSSUrl(icon);
		const style: CSSProperties = { maskImage: url, WebkitMaskImage: url };
		return <span aria-hidden='true' className='positron-new-ui-row-icon uri-icon' style={style} />;
	}
	return <span aria-hidden='true' className='positron-new-ui-row-icon' />;
};

/** A row for one view group. */
export interface PositronViewsListRow extends ViewsMenuItem {
	readonly icon: ThemeIcon | URI | undefined;
}

interface PositronViewsListProps {
	readonly rows: readonly PositronViewsListRow[];
	/** Whether AI features are on. Posit Assistant's row shows only while they are. */
	readonly aiEnabled: boolean;
	/** Opens a row's view group. */
	readonly onOpenRow: (id: string) => void;
	/** Receives the row that is the Tab stop, so the part can focus the list. */
	readonly tabStopRef?: MutableRefObject<HTMLButtonElement | null>;
}

/**
 * The list a part shows when none of its view groups is open. It has one row for each view group
 * the part can show, in the same groups as the Views menu. A click, Enter, or Space on a row opens
 * its view group.
 *
 * The list is one Tab stop: Tab lands on the first row, and Up, Down, Home, and End move between
 * rows, across all groups.
 */
export const PositronViewsList = ({ rows, aiEnabled, onOpenRow, tabStopRef }: PositronViewsListProps) => {
	const groups = groupViewsMenuItems(rows, aiEnabled);
	let firstIndex = 0;
	const sections = groups.map(group => {
		const section = { headingId: `positron-views-list-${group.id}`, heading: group.label, rows: group.items, firstIndex };
		firstIndex += group.items.length;
		return section;
	});
	const { rowRef, onKeyDown } = useListArrowKeys<HTMLButtonElement>(firstIndex);

	if (firstIndex === 0) {
		return <div className='empty-pane-message'>{localize('positron.newUI.emptyPane', "No views to show")}</div>;
	}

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
 * The view groups a part can show that have views to show.
 * @param viewDescriptorService The view descriptor service.
 * @param location The part's location.
 */
export function positronViewsListRows(viewDescriptorService: IViewDescriptorService, location: ViewContainerLocation): PositronViewsListRow[] {
	const rows: PositronViewsListRow[] = [];
	for (const container of viewDescriptorService.getViewContainersByLocation(location)) {
		const model = viewDescriptorService.getViewContainerModel(container);
		// A view group with no views to show has no tab either.
		if (model.activeViewDescriptors.length > 0) {
			rows.push({ id: container.id, title: model.title, icon: model.icon, fromExtension: !!container.extensionId });
		}
	}
	return rows;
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
	 * @param _openGroup Opens a view group and focuses it.
	 */
	constructor(
		container: HTMLElement,
		private readonly _location: ViewContainerLocation,
		private readonly _openGroup: (id: string) => void,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) {
		super();
		this._renderer = this._register(new PositronReactRenderer(container));
		this._register(this._viewDescriptorService.onDidChangeViewContainers(() => this.render()));
		this._register(this._viewDescriptorService.onDidChangeContainerLocation(() => this.render()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_ENABLED_KEY)) {
				this.render();
			}
		}));
		this.render();
	}

	/** Moves keyboard focus to the first row. Does nothing when the list has no rows. */
	focus(): void {
		this._tabStopRef.current?.focus();
	}

	/** Draws the list again. */
	render(): void {
		this._modelListeners.clear();
		for (const container of this._viewDescriptorService.getViewContainersByLocation(this._location)) {
			const model = this._viewDescriptorService.getViewContainerModel(container);
			this._modelListeners.add(model.onDidChangeActiveViewDescriptors(() => this.render()));
			this._modelListeners.add(model.onDidChangeContainerInfo(() => this.render()));
		}
		this._renderer.render(
			<PositronViewsList
				aiEnabled={isAIEnabled(this._configurationService)}
				rows={positronViewsListRows(this._viewDescriptorService, this._location)}
				tabStopRef={this._tabStopRef}
				onOpenRow={this._openGroup}
			/>
		);
	}
}
