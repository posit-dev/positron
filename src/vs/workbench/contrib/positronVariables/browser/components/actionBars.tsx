/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './actionBars.css';

// React.
import { PropsWithChildren, useEffect, useLayoutEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ActionBarButton } from '../../../../../platform/positronActionBar/browser/components/actionBarButton.js';
import { ActionBarFilter, ActionBarFilterHandle } from '../../../../../platform/positronActionBar/browser/components/actionBarFilter.js';
import { SortingMenuButton } from './sortingMenuButton.js';
import { GroupingMenuButton } from './groupingMenuButton.js';
import { MemoryUsageMeter, MEMORY_METER_CHROME_WIDTH, MEMORY_METER_NO_BAR_WIDTH, MEMORY_BAR_MAX_WIDTH, MEMORY_BAR_MIN_WIDTH, MEMORY_METER_WARNING_WIDTH } from './memoryUsageMeter.js';
import { PositronActionBarContextProvider } from '../../../../../platform/positronActionBar/browser/positronActionBarContext.js';
import { usePositronVariablesContext } from '../positronVariablesContext.js';
import { DeleteAllVariablesModalDialog } from '../modalDialogs/deleteAllVariablesModalDialog.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { ByteSize } from '../../../../../platform/files/common/files.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IMemoryUsageSnapshot } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { PositronDynamicActionBar, DynamicActionBarAction, DEFAULT_ACTION_BAR_BUTTON_WIDTH, DEFAULT_ACTION_BAR_DROPDOWN_BUTTON_WIDTH, DEFAULT_ACTION_BAR_SEPARATOR_WIDTH } from '../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js';
import { PositronDataExplorerCommandId } from '../../../positronDataExplorerEditor/browser/positronDataExplorerActions.js';
import { IRuntimeRestoreProgress } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { useEventState } from '../../../../../base/browser/ui/react/useEventState.js';

// Constants.
const kPaddingLeft = 8;
const kPaddingRight = 8;
const kFilterTimeout = 800;
const kFilterWidth = 150;
const kFilterMinWidth = 60;

/**
 * Localized strings.
 */
const positronRefreshObjects = localize('positronRefreshObjects', "Refresh Objects");
const positronDeleteAllObjects = localize('positronDeleteAllObjects', "Delete All Objects");
const positronImportData = localize('positronImportDataFromFile', "Import Data");
const positronLoadAllNow = localize('positron.variables.loadAllNow', "Load All Now");

/**
 * ActionBars component.
 * @param props An ActionBarsProps that contains the component properties.
 * @returns The rendered component.
 */
export const ActionBars = (props: PropsWithChildren<{}>) => {
	// Context hooks.
	const positronVariablesContext = usePositronVariablesContext();
	const services = usePositronReactServicesContext();

	// State hooks.
	const [filterText, setFilterText] = useState(positronVariablesContext.activePositronVariablesInstance?.getFilterText() ?? '');
	const filterRef = useRef<ActionBarFilterHandle>(null);
	const prevActiveInstance = useRef(positronVariablesContext.activePositronVariablesInstance);

	// Track the action bar container width so we can decide whether to
	// include the memory meter before passing actions to the
	// DynamicActionBar. This avoids the meter getting highest layout
	// priority simply because it is first in the visual order.
	const actionBarsRef = useRef<HTMLDivElement>(null);
	const [actionBarWidth, setActionBarWidth] = useState(0);

	useLayoutEffect(() => {
		const el = actionBarsRef.current;
		if (!el) {
			return;
		}
		const disposables = new DisposableStore();
		setActionBarWidth(el.offsetWidth);
		const observer = new ResizeObserver(() => {
			setActionBarWidth(el.offsetWidth);
		});
		observer.observe(el);
		disposables.add(toDisposable(() => observer.disconnect()));
		return () => disposables.dispose();
	}, []);

	// Whether the memory usage feature is enabled.
	const [memoryEnabled, setMemoryEnabled] = useState(
		() => services.positronMemoryUsageService.enabled
	);

	// Memory usage snapshot state (lifted up so we can pass the label text
	// to the DynamicActionBarAction for width measurement).
	const [memorySnapshot, setMemorySnapshot] = useState<IMemoryUsageSnapshot | undefined>(
		() => services.positronMemoryUsageService.currentSnapshot
	);

	// Subscribe to memory usage updates and enabled state changes.
	useEffect(() => {
		const disposables = new DisposableStore();
		disposables.add(services.positronMemoryUsageService.onDidUpdateMemoryUsage(s => {
			setMemorySnapshot(s);
		}));
		disposables.add(services.positronMemoryUsageService.onDidChangeEnabled(enabled => {
			setMemoryEnabled(enabled);
			if (!enabled) {
				setMemorySnapshot(undefined);
			}
		}));
		return () => disposables.dispose();
	}, [services.positronMemoryUsageService]);

	// Whether the active session still has saved objects to load.
	const activeInstance = positronVariablesContext.activePositronVariablesInstance;
	const activeSession = useEventState<ILanguageRuntimeSession | undefined>(
		activeInstance?.onDidChangeSession, () => activeInstance?.session);
	const [restoring, setRestoring] = useState(false);
	useEffect(() => {
		const isRestoring = (progress?: IRuntimeRestoreProgress) =>
			progress?.state === 'loading' || progress?.state === 'paused';
		setRestoring(isRestoring(activeSession?.restoreProgress));
		const disposable = activeSession?.onDidChangeRestoreProgress?.(progress => setRestoring(isRestoring(progress)));
		return () => disposable?.dispose();
	}, [activeSession]);

	// Find text change handler.
	useEffect(() => {

		const instanceChanged = positronVariablesContext.activePositronVariablesInstance !== prevActiveInstance.current;

		if (instanceChanged) {
			prevActiveInstance.current = positronVariablesContext.activePositronVariablesInstance;
			// This will trigger a setFilterText, which causes this effect to re-run.
			// However it will be a no-op since the filter text is already set in the variable instance.
			filterRef.current?.setFilterText(positronVariablesContext.activePositronVariablesInstance?.getFilterText() ?? '');
			return;
		}

		if (filterText === '') {
			positronVariablesContext.activePositronVariablesInstance?.setFilterText('');
			return;
		} else {
			// Start the filter timeout.
			const filterTimeout = setTimeout(() => {
				positronVariablesContext.activePositronVariablesInstance?.setFilterText(
					filterText
				);
			}, kFilterTimeout);

			// Clear the find timeout.
			return () => clearTimeout(filterTimeout);
		}
	}, [filterText, positronVariablesContext.activePositronVariablesInstance]);

	/**
	 * Delete all objects event handler.
	 */
	const deleteAllObjectsHandler = async () => {
		// Create the renderer.
		const renderer = new PositronModalReactRenderer();

		// Show the delete all variables modal dialog.
		renderer.render(
			<DeleteAllVariablesModalDialog
				deleteAllVariablesAction={async deleteAllVariablesResult =>
					positronVariablesContext.activePositronVariablesInstance?.requestClear(
						deleteAllVariablesResult.includeHiddenObjects
					)
				}
				renderer={renderer}
			/>
		);
	};

	/**
	 * Refresh objects event handler
	 */
	const refreshObjectsHandler = () => {
		positronVariablesContext.activePositronVariablesInstance?.requestRefresh();
	};

	/**
	 * Load all now event handler.
	 */
	const loadAllNowHandler = () => {
		activeSession?.restore?.('load');
	};

	/**
	 * Import data event handler. Runs the global Import Data command, which opens a file picker
	 * and then the Import Data dialog over the file in the Data Explorer.
	 */
	const importDataHandler = () => {
		services.commandService.executeCommand(PositronDataExplorerCommandId.ImportDataFromFileAction);
	};

	// If there are no instances, return null.
	// TODO@softwarenerd - Render something specific for this case. TBD.
	if (positronVariablesContext.positronVariablesInstances.length === 0) {
		return null;
	}

	// Build left actions for the primary action bar.
	const leftActions: DynamicActionBarAction[] = [
		{
			fixedWidth: DEFAULT_ACTION_BAR_DROPDOWN_BUTTON_WIDTH,
			separator: false,
			component: <GroupingMenuButton />
		},
		{
			fixedWidth: DEFAULT_ACTION_BAR_DROPDOWN_BUTTON_WIDTH,
			separator: false,
			component: <SortingMenuButton />
		},
	];

	// Build right actions for the primary action bar.
	// The memory meter is first for visual ordering (meter | refresh | clear).
	const rightActions: DynamicActionBarAction[] = [];

	// Compute the minimum width needed for all actions *without* the meter:
	// left actions + right actions + separators + overflow button + padding.
	const baseWidth =
		(DEFAULT_ACTION_BAR_DROPDOWN_BUTTON_WIDTH * 2) + // grouping + sorting
		(DEFAULT_ACTION_BAR_BUTTON_WIDTH * 2) +          // refresh + delete
		(DEFAULT_ACTION_BAR_SEPARATOR_WIDTH * 1) +        // separator between refresh and delete
		DEFAULT_ACTION_BAR_BUTTON_WIDTH +                 // overflow button reserved by DynamicActionBar
		kPaddingLeft + kPaddingRight;

	// Include the memory meter when enabled and the action bar is wide enough.
	// Three visual states based on available space:
	//   - Bar + label + arrow: bar scales between MIN and MAX widths.
	//   - Label + arrow: bar omitted when even a minimum-width bar won't fit.
	//   - Hidden: not enough room for the label.
	// When no snapshot is available yet, show in loading state with "Mem" label.
	//
	// Note: we pre-compute the meter's full pixel width and pass it via
	// `fixedWidth` rather than letting DynamicActionBar measure the label
	// itself. DAB's measurement uses a 12px-font exemplar, but the label
	// renders at 10px (see memoryUsageMeter.css), so DAB would over-allocate
	// the meter cell and steal space from the sorting button.
	if (memoryEnabled) {
		const loading = !memorySnapshot;
		const sizeLabel = loading
			? 'Mem'
			: ByteSize.formatSize(
				memorySnapshot.kernelTotalBytes +
				memorySnapshot.positronOverheadBytes +
				memorySnapshot.extensionHostOverheadBytes
			);
		// Approximate the label's rendered width at 10px font, clamped to the
		// CSS min-width on .memory-size-label. Slightly conservative so the
		// content never overflows the cell.
		const labelWidth = Math.max(35, Math.ceil(sizeLabel.length * 6));

		// The low-memory warning icon adds a fixed amount of chrome to the left
		// of the bar when the system is in a low-memory state.
		const warningWidth = memorySnapshot?.lowMemory ? MEMORY_METER_WARNING_WIDTH : 0;

		// Space remaining for the meter after the other actions and a separator.
		const meterSpace = actionBarWidth - baseWidth - DEFAULT_ACTION_BAR_SEPARATOR_WIDTH;
		const spaceForBar = meterSpace - MEMORY_METER_CHROME_WIDTH - labelWidth - warningWidth;

		if (spaceForBar >= MEMORY_BAR_MIN_WIDTH) {
			// Bar + label + arrow (+ warning icon when low on memory).
			const barWidth = Math.min(MEMORY_BAR_MAX_WIDTH, Math.floor(spaceForBar));
			rightActions.push({
				fixedWidth: MEMORY_METER_CHROME_WIDTH + barWidth + labelWidth + warningWidth,
				separator: true,
				component: <MemoryUsageMeter barWidth={barWidth} loading={loading} snapshot={memorySnapshot} />
			});
		} else if (meterSpace >= MEMORY_METER_NO_BAR_WIDTH + labelWidth + warningWidth) {
			// Label + arrow (+ warning icon when low on memory), no bar.
			rightActions.push({
				fixedWidth: MEMORY_METER_NO_BAR_WIDTH + labelWidth + warningWidth,
				separator: true,
				component: <MemoryUsageMeter loading={loading} snapshot={memorySnapshot} />
			});
		} else if (meterSpace >= MEMORY_METER_NO_BAR_WIDTH + labelWidth) {
			// Too narrow for the warning icon: drop the icon but keep the
			// label + arrow rather than hiding the meter entirely.
			rightActions.push({
				fixedWidth: MEMORY_METER_NO_BAR_WIDTH + labelWidth,
				separator: true,
				component: <MemoryUsageMeter loading={loading} showWarning={false} snapshot={memorySnapshot} />
			});
		}
		// Otherwise: hidden entirely.
	}

	rightActions.push(
		{
			fixedWidth: DEFAULT_ACTION_BAR_BUTTON_WIDTH,
			separator: true,
			component: (
				<ActionBarButton
					align='right'
					ariaLabel={positronRefreshObjects}
					icon={ThemeIcon.fromId('refresh')}
					tooltip={positronRefreshObjects}
					onPressed={refreshObjectsHandler}
				/>
			),
			overflowContextMenuItem: {
				commandId: 'positron.refreshObjects',
				icon: 'refresh',
				label: positronRefreshObjects,
				onSelected: refreshObjectsHandler
			}
		},
		{
			fixedWidth: DEFAULT_ACTION_BAR_BUTTON_WIDTH,
			separator: false,
			component: (
				<ActionBarButton
					align='right'
					ariaLabel={positronDeleteAllObjects}
					icon={ThemeIcon.fromId('trash')}
					tooltip={positronDeleteAllObjects}
					onPressed={deleteAllObjectsHandler}
				/>
			),
			overflowContextMenuItem: {
				commandId: 'positron.deleteAllObjects',
				icon: 'trash',
				label: positronDeleteAllObjects,
				onSelected: deleteAllObjectsHandler
			}
		},
	);

	// Build the secondary action bar. Import Data lives here rather than on the primary bar:
	// the primary bar's width is shared with the memory usage meter, whose bar shrinks and
	// then disappears as actions are added, and at common pane widths there is not room for
	// both. The secondary bar carries only the filter, so the button fits alongside it.
	const secondaryLeftActions: DynamicActionBarAction[] = [
		{
			fixedWidth: DEFAULT_ACTION_BAR_BUTTON_WIDTH,
			separator: false,
			component: (
				<ActionBarButton
					ariaLabel={positronImportData}
					icon={Codicon.positronImportData}
					tooltip={positronImportData}
					onPressed={importDataHandler}
				/>
			),
			overflowContextMenuItem: {
				commandId: PositronDataExplorerCommandId.ImportDataFromFileAction,
				icon: 'positron-import-data',
				label: positronImportData,
				// The commandId above already runs the import; onSelected is called
				// AFTER the command executes, so it must be a no-op to avoid a
				// second invocation (and a second stacked file picker).
				onSelected: () => { }
			}
		},
	];
	if (restoring) {
		secondaryLeftActions.push({
			fixedWidth: DEFAULT_ACTION_BAR_BUTTON_WIDTH,
			separator: false,
			component: (
				<ActionBarButton
					ariaLabel={positronLoadAllNow}
					icon={ThemeIcon.fromId('cloud-download')}
					tooltip={positronLoadAllNow}
					onPressed={loadAllNowHandler}
				/>
			),
			overflowContextMenuItem: {
				commandId: 'positron.loadAllObjects',
				icon: 'cloud-download',
				label: positronLoadAllNow,
				onSelected: loadAllNowHandler
			}
		});
	}

	// The filter is allocated its minimum width and then grows into whatever space is left
	// over, up to its preferred width. It has no overflow menu entry, so a fixed preferred
	// width would make DynamicActionBar drop it outright once the pane got narrow enough;
	// shrinking keeps filtering reachable instead. The component fills the granted cell.
	const secondaryRightActions: DynamicActionBarAction[] = [
		{
			fixedWidth: kFilterMinWidth,
			maxWidth: kFilterWidth,
			separator: false,
			component: (
				<ActionBarFilter
					ref={filterRef}
					initialFilterText={filterText}
					width='100%'
					onFilterTextChanged={filterText => setFilterText(filterText)} />
			)
		},
	];

	// Render.
	return (
		<PositronActionBarContextProvider {...props}>
			<div ref={actionBarsRef} className='action-bars'>
				<PositronDynamicActionBar
					borderBottom={true}
					borderTop={true}
					leftActions={leftActions}
					paddingLeft={kPaddingLeft}
					paddingRight={kPaddingRight}
					rightActions={rightActions}
				/>
				<PositronDynamicActionBar
					borderBottom={true}
					leftActions={secondaryLeftActions}
					paddingLeft={kPaddingLeft}
					paddingRight={kPaddingRight}
					rightActions={secondaryRightActions}
				/>
			</div>
		</PositronActionBarContextProvider>
	);
};
