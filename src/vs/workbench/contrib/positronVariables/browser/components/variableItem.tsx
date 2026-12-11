/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './variableItem.css';

// React.
import { CSSProperties, MouseEvent, useEffect, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { isNumber } from '../../../../../base/common/types.js';
import * as platform from '../../../../../base/common/platform.js';
import { IAction, Separator } from '../../../../../base/common/actions.js';
import { positronClassNames } from '../../../../../base/common/positronUtilities.js';
import { AnchorAlignment, AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { IVariableItem } from '../../../../services/positronVariables/common/interfaces/variableItem.js';
import { canViewVariableItem, opensInObjectExplorer, viewVariableItem } from '../../../../services/positronDataExplorer/browser/positronDataExplorerViewVariableItem.js';
import { VerticalSplitter, VerticalSplitterResizeParams } from '../../../../../base/browser/ui/positronComponents/splitters/verticalSplitter.js';
import { IPositronVariablesInstance, PositronVariablesSorting } from '../../../../services/positronVariables/common/interfaces/positronVariablesInstance.js';
import { POSITRON_VARIABLES_COLLAPSE, POSITRON_VARIABLES_COPY_AS_HTML, POSITRON_VARIABLES_COPY_AS_TEXT, POSITRON_VARIABLES_EXPAND, POSITRON_VARIABLES_VIEW } from '../positronVariablesIdentifiers.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { VariableLoadState } from '../../../../services/languageRuntime/common/positronVariablesComm.js';
import { Event } from '../../../../../base/common/event.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';

/**
 * Formats a size for display.
 * @param size The size to format.
 * @returns The formatted size.
 */
export const formatSize = (size: number) => {
	// Sizes.
	const KB = 1024;
	const MB = KB * KB;
	const GB = MB * KB;
	const TB = GB * KB;

	// If the value isn't a number, set the size to 0.
	if (!isNumber(size)) {
		size = 0;
	}

	// < KB.
	if (size < KB) {
		if (size === 1) {
			return localize('positron.sizeByte', "{0} Byte", size.toFixed(0));
		} else {
			return localize('positron.sizeBytes', "{0} Bytes", size.toFixed(0));
		}
	}

	// < MB.
	if (size < MB) {
		return localize('positron.sizeKB', "{0} KB", (size / KB).toFixed(2));
	}

	// < GB.
	if (size < GB) {
		return localize('positron.sizeMB', "{0} MB", (size / MB).toFixed(2));
	}

	// < TB.
	if (size < TB) {
		return localize('positron.sizeGB', "{0} GB", (size / GB).toFixed(2));
	}

	// >= TB.
	return localize('positron.sizeTB', "{0} TB", (size / TB).toFixed(2));
};

const viewQueuedLabel = (variableItem: IVariableItem) => {
	switch (variableItem.kind) {
		case 'table':
			return localize('positron.variables.viewTableQueued', 'Data Table Queued...');
		case 'connection':
			return localize('positron.variables.viewConnectionQueued', 'Connection Queued...');
		default:
			return localize('positron.variables.viewQueued', 'View Queued...');
	}
};

const viewLabel = (variableItem: IVariableItem) => {
	if (opensInObjectExplorer(variableItem)) {
		return localize('positron.variables.openInObjectExplorer', "Open in Object Explorer");
	}
	switch (variableItem.kind) {
		case 'table':
			return localize('positron.variables.viewTable', 'View Data Table');
		case 'connection':
			return localize('positron.variables.viewConnection', 'View Connection');
		default:
			return localize('positron.variables.view', 'View');
	}
};

/**
 * VariableItemProps interface.
 */
export interface VariableItemProps {
	nameColumnWidth: number;
	detailsColumnWidth: number;
	rightColumnVisible: boolean;
	variableItem: IVariableItem;
	selected: boolean;
	focused: boolean;
	disabled: boolean;
	style: CSSProperties;
	onSelected: () => void;
	onDeselected: () => void;
	onToggleExpandCollapse: () => void;
	onBeginResizeNameColumn: () => VerticalSplitterResizeParams;
	onResizeNameColumn: (newNameColumnWidth: number) => void;
	positronVariablesInstance: IPositronVariablesInstance;
}

/**
 * VariableItem component.
 * @param props A VariableItemProps that contains the component properties.
 * @returns The rendered component.
 */
export const VariableItem = (props: VariableItemProps) => {
	/**
	 * Context hooks.
	 */
	const services = usePositronReactServicesContext();

	/**
	 * State hooks.
	 */
	const [isRecent, setIsRecent] = useState(props.variableItem.isRecent.get());
	const [isViewLoading, setIsViewLoading] = useState(props.variableItem.isViewLoading.get());

	useEffect(() => {
		const disposableStore = new DisposableStore();

		const onDidChangeIsRecent = Event.fromObservable(props.variableItem.isRecent, disposableStore);
		disposableStore.add(onDidChangeIsRecent(e => setIsRecent(e)));

		const onDidChangeIsViewLoading = Event.fromObservable(props.variableItem.isViewLoading, disposableStore);
		disposableStore.add(onDidChangeIsViewLoading(e => setIsViewLoading(e)));

		return () => disposableStore.dispose();
	}, [props.variableItem]);

	const hasViewer = canViewVariableItem(props.variableItem);

	/**
	 * Opens a viewer for the variable item, or activates the existing viewer
	 * if one is already open.
	 *
	 * @param item The variable item to view or open.
	 */
	const openVariableItemViewer = (item: IVariableItem) =>
		viewVariableItem(
			props.positronVariablesInstance.session.sessionId,
			item,
			services.positronDataExplorerService,
			services.positronObjectExplorerService,
			services.notificationService,
		);

	// A top-level variable of a resumed session that is not loaded yet can be
	// loaded on request.
	const loadState = props.variableItem.loadState;
	const restore = props.positronVariablesInstance.session.restore;
	const canLoadNow = !!restore && props.variableItem.indentLevel === 0 &&
		(loadState === VariableLoadState.Pending || loadState === VariableLoadState.Failed);
	const loadNow = () => restore?.('load', [props.variableItem.displayName]).catch(err =>
		services.notificationService.error(err));
	const discard = () => restore?.('discard', [props.variableItem.displayName]).catch(err =>
		services.notificationService.error(err));

	/**
	 * onDoubleClick handler.
	 * @param e A MouseEvent<HTMLElement> that describes a user interaction with the mouse.
	 */
	const doubleClickHandler = (e: MouseEvent<HTMLElement>) => {
		// Ignore if disabled.
		if (props.disabled) {
			return;
		}

		// Consume the event.
		e.preventDefault();
		e.stopPropagation();

		// If the variable item has a viewer, launch it.
		if (hasViewer) {
			openVariableItemViewer(props.variableItem);
		} else if (canLoadNow) {
			loadNow();
		}
	};

	/**
	 * onMouseDown handler.
	 * @param e A MouseEvent<HTMLElement> that describes a user interaction with the mouse.
	 */
	const mouseDownHandler = (e: MouseEvent<HTMLElement>) => {
		// Ignore if disabled.
		if (props.disabled) {
			return;
		}

		// Consume the event.
		e.preventDefault();
		e.stopPropagation();

		// Handle the event.
		switch (e.button) {
			// Main button.
			case 0:
				if (props.selected && (platform.isMacintosh ? e.metaKey : e.ctrlKey)) {
					props.onDeselected();
				} else {
					props.onSelected();
					if (platform.isMacintosh && e.ctrlKey) {
						showContextMenu(e.clientX, e.clientY);
					}
				}
				break;

			// Secondary button.
			case 2:
				props.onSelected();
				showContextMenu(e.clientX, e.clientY);
				break;
		}
	};

	/**
	 * MouseDown handler for the chevron.
	 * @param e A MouseEvent<HTMLElement> that describes a user interaction with the mouse.
	 */
	const chevronMouseDownHandler = (e: MouseEvent<HTMLElement>) => {
		// Ignore if disabled.
		if (props.disabled) {
			return;
		}

		// Process the event if the variable item has children.
		if (props.variableItem.hasChildren) {
			// Consume the event.
			e.preventDefault();
			e.stopPropagation();
		}
	};

	/**
	 * MouseUp handler for the chevron.
	 * @param e A MouseEvent<HTMLElement> that describes a user interaction with the mouse.
	 */
	const chevronMouseUpHandler = (e: MouseEvent<HTMLElement>) => {
		// Ignore if disabled.
		if (props.disabled) {
			return;
		}

		// Process the event if the variable item has children.
		if (props.variableItem.hasChildren) {
			// Consume the event.
			e.preventDefault();
			e.stopPropagation();

			// Call the toggle expand / collapse callback.
			props.onToggleExpandCollapse();
		}
	};

	/**
	 * MouseDown handler for the viewer icon.
	 * @param e A MouseEvent<HTMLElement> that describes a user interaction with the mouse.
	 */
	const viewerMouseDownHandler = (e: MouseEvent<HTMLElement>) => {
		// Ignore if disabled.
		if (props.disabled) {
			return;
		}

		// Consume the event.
		e.preventDefault();
		e.stopPropagation();

		// Launch the viewer.
		openVariableItemViewer(props.variableItem);
	};

	/**
	 * Shows the context menu.
	 * @param x The x coordinate.
	 * @param y The y coordinate.
	 */
	const showContextMenu = (x: number, y: number) => {
		// Build the actions.
		const actions: IAction[] = [];

		// If this is a table, add an action to view it.
		if (!props.disabled && hasViewer) {
			actions.push({
				id: POSITRON_VARIABLES_VIEW,
				label: viewLabel(props.variableItem),
				tooltip: '',
				class: undefined,
				enabled: !isViewLoading,
				run: () => openVariableItemViewer(props.variableItem)
			});
		}

		if (canLoadNow) {
			actions.push({
				id: 'positron.variables.loadNow',
				label: localize('positron.variables.loadNow', "Load Now"),
				tooltip: '',
				class: undefined,
				enabled: true,
				run: loadNow
			});
		}
		if (canLoadNow && loadState === VariableLoadState.Failed) {
			actions.push({
				id: 'positron.variables.discard',
				label: localize('positron.variables.discardObject', "Discard"),
				tooltip: '',
				class: undefined,
				enabled: true,
				run: discard
			});
		}

		// If the variable item has children, add the toggle expand / collapse action.
		if (!props.disabled && props.variableItem.hasChildren) {
			// Push a separator, if there are actions above this action.
			if (actions.length) {
				actions.push(new Separator());
			}

			// Push the expand or collapse action.
			if (props.variableItem.expanded) {
				actions.push({
					id: POSITRON_VARIABLES_COLLAPSE,
					label: localize('positron.variables.collapse', "Collapse"),
					tooltip: '',
					class: undefined,
					enabled: true,
					run: () => props.onToggleExpandCollapse()
				});
			} else {
				actions.push({
					id: POSITRON_VARIABLES_EXPAND,
					label: localize('positron.variables.expand', "Expand"),
					tooltip: '',
					class: undefined,
					enabled: true,
					run: () => props.onToggleExpandCollapse()
				});
			}

			// Push a separator.
			actions.push(new Separator());
		}

		// Add the copy name action.
		actions.push({
			id: 'copy-name',
			label: 'Copy Name',
			tooltip: '',
			class: undefined,
			enabled: true,
			run: () => services.clipboardService.writeText(
				props.variableItem.displayName
			)
		});

		// Add copy value actions, if we're not disabled.
		if (!props.disabled) {
			// Push a separator.
			actions.push(new Separator());

			// Add the copy as text action.
			actions.push({
				id: POSITRON_VARIABLES_COPY_AS_TEXT,
				label: 'Copy as Text',
				tooltip: '',
				class: undefined,
				enabled: true,
				run: async () => {
					const text = await props.variableItem.formatForClipboard('text/plain');
					services.clipboardService.writeText(text);
				}
			} satisfies IAction);

			// Add the copy as HTML action.
			actions.push({
				id: POSITRON_VARIABLES_COPY_AS_HTML,
				label: 'Copy as HTML',
				tooltip: '',
				class: undefined,
				enabled: true,
				run: async () => {
					const text = await props.variableItem.formatForClipboard('text/html');
					services.clipboardService.writeText(text);
				}
			} satisfies IAction);
		}

		// Show the context menu.
		services.contextMenuService.showContextMenu({
			getActions: () => actions,
			getAnchor: () => ({ x, y }),
			anchorAlignment: AnchorAlignment.LEFT,
			anchorAxisAlignment: AnchorAxisAlignment.VERTICAL
		});
	};

	// Create the class names.
	const classNames = positronClassNames(
		'variable-item',
		{
			'selected': props.selected
		},
		{
			'focused': props.focused
		},
		{
			'disabled': props.disabled
		},
		{
			'recent': isRecent
		},
		{
			'pending': loadState === VariableLoadState.Pending,
			'failed': loadState === VariableLoadState.Failed
		}
	);

	/**
	 * RightColumn component.
	 * @returns The rendered component.
	 */
	const RightColumn = () => {
		if (!props.disabled && hasViewer) {
			let icon = 'codicon codicon-open-preview';
			if (isViewLoading) {
				icon = 'codicon codicon-notebook-state-pending';
			} else if (props.variableItem.kind === 'table') {
				icon = 'codicon codicon-table';
			} else if (props.variableItem.kind === 'connection') {
				icon = 'codicon codicon-database';
			} else if (opensInObjectExplorer(props.variableItem)) {
				icon = 'codicon codicon-list-tree';
			}
			const enablement = isViewLoading ? 'disabled' : 'enabled';
			icon = `viewer-icon ${enablement} ${icon} ${props.variableItem.kind}`;

			return (
				<div className='right-column'>
					<div
						className={icon}
						title={isViewLoading ?
							viewQueuedLabel(props.variableItem) :
							viewLabel(props.variableItem)}
						onMouseDown={isViewLoading ? undefined : viewerMouseDownHandler}
					></div>
				</div>
			);
		} else if (props.rightColumnVisible) {
			if (props.positronVariablesInstance.sorting === PositronVariablesSorting.Size) {
				return (
					<div className='right-column'>
						<span>{formatSize(props.variableItem.size)}</span>
					</div>
				);
			} else {
				return (
					<div className='right-column'>
						<span>{props.variableItem.displayType}</span>
					</div>
				);
			}
		} else {
			return null;
		}
	};

	// Render.
	return (
		<div className={classNames} style={props.style} onDoubleClick={isViewLoading ? undefined : doubleClickHandler} onMouseDown={mouseDownHandler}>
			<div className='name-column' style={{ width: props.nameColumnWidth, minWidth: props.nameColumnWidth }}>
				<div className='name-column-indenter' style={{ marginLeft: props.variableItem.indentLevel * 20 }}>
					<div className='gutter'>
						<div className='expand-collapse-area' onMouseDown={chevronMouseDownHandler} onMouseUp={chevronMouseUpHandler} >
							{!props.disabled &&
								props.variableItem.hasChildren && (
									props.variableItem.expanded ?
										<div className={`expand-collapse-icon codicon codicon-chevron-down`} /> :
										<div className={`expand-collapse-icon codicon codicon-chevron-right`} />
								)}
						</div>
					</div>
					{loadState === VariableLoadState.Loading &&
						<div className='load-state-icon codicon codicon-loading codicon-modifier-spin'
							title={localize('positron.variables.loading', "Loading")} />}
					{loadState === VariableLoadState.Failed &&
						<div className='load-state-icon codicon codicon-error'
							title={localize('positron.variables.loadFailed', "Could not be restored")} />}
					<div className='name-value'>
						{props.variableItem.displayName}
					</div>
				</div>
			</div>
			<VerticalSplitter
				onBeginResize={props.onBeginResizeNameColumn}
				onResize={props.onResizeNameColumn}
			/>
			<div className='details-column' style={{ width: props.detailsColumnWidth - 6, minWidth: props.detailsColumnWidth - 6 }}>
				<div className='value'>
					{props.variableItem.displayValue}
				</div>
				<RightColumn />
			</div>
		</div>
	);
};
