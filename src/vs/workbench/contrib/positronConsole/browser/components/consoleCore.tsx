/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './consoleCore.css';

// React.
import { useEffect, useState } from 'react';

// Other dependencies.
import { ActionBar } from './actionBar.js';
import { EmptyConsole } from './emptyConsole.js';
import { StartupStatus } from './startupStatus.js';
import { ConsoleTabList } from './consoleTabList.js';
import { ConsoleInstance } from './consoleInstance.js';
import { usePositronConsoleContext } from '../positronConsoleContext.js';
import { positronClassNames } from '../../../../../base/common/positronUtilities.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { RuntimeStartupPhase } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { VerticalSplitter, VerticalSplitterResizeParams } from '../../../../../base/browser/ui/positronComponents/splitters/verticalSplitter.js';

// Constants.
const ACTION_BAR_HEIGHT = 28;
const MINIMUM_CONSOLE_TAB_LIST_WIDTH = 60;
const COMPACT_CONSOLE_TAB_LIST_WIDTH = 32;
const MINIMUM_CONSOLE_PANE_WIDTH = 120;
const CONSOLE_TAB_LIST_WIDTH_STORAGE_KEY = 'positron.console.tabListWidth';

/**
 * Snaps a tab list narrower than its minimum to the compact, icons-only width. A width of 0 means
 * the view has not been laid out yet, and is left alone.
 */
const snapTabListWidth = (width: number) =>
	width > 0 && width < MINIMUM_CONSOLE_TAB_LIST_WIDTH ? COMPACT_CONSOLE_TAB_LIST_WIDTH : width;

// ConsoleCoreProps interface.
interface ConsoleCoreProps {
	readonly width: number;
	readonly height: number;
	readonly reactComponentContainer: IReactComponentContainer;
}

/**
 * ConsoleCore component.
 * @param props A ConsoleCoreProps that contains the component properties.
 * @returns The rendered component.
 */
export const ConsoleCore = (props: ConsoleCoreProps) => {
	// Calculate the adjusted height (the height minus the action bar height).
	const adjustedHeight = props.height - ACTION_BAR_HEIGHT;

	// Context hooks.
	const services = usePositronReactServicesContext();
	const positronConsoleContext = usePositronConsoleContext();

	// State hooks.
	const [consoleWidth, setConsoleWidth] = useState(0);
	const [consolePaneWidth, setConsolePaneWidth] = useState(0);
	const [consoleTabListWidth, setConsoleTabListWidth] = useState(0);
	const [startupPhase, setStartupPhase] = useState(services.languageRuntimeService.startupPhase);

	// Main useEffect hook.
	useEffect(() => {
		// Re-read the current phase to close the race between the initial
		// useState snapshot and the subscription below. If the phase changed
		// between component construction and this effect, the update would
		// otherwise be lost.
		setStartupPhase(services.languageRuntimeService.startupPhase);

		const disposables = services.languageRuntimeService.onDidChangeRuntimeStartupPhase(e => {
			setStartupPhase(e);
		});
		return () => disposables.dispose();
	}, [services.languageRuntimeService]);

	// Console Width Effect
	useEffect(() => {
		// With no saved width, the tab list starts at 1/5 of the total available width
		const DEFAULT_CONSOLE_TAB_LIST_WIDTH = Math.trunc(props.width / 5);

		// Keep the stored split while the tab list is hidden, so it comes back at its old width.
		if (!positronConsoleContext.consoleTabListVisible) {
			return;
		}

		// Initialize the width for the console pane and console tab list if it hasn't been
		if (consoleWidth === 0) {
			// Restore the width the user last chose, as far as it fits. A compact tab list stays compact.
			const storedWidth = services.storageService.getNumber(CONSOLE_TAB_LIST_WIDTH_STORAGE_KEY, StorageScope.PROFILE);
			const initialTabListWidth = snapTabListWidth(storedWidth === undefined ?
				DEFAULT_CONSOLE_TAB_LIST_WIDTH :
				Math.max(Math.min(storedWidth, props.width - MINIMUM_CONSOLE_PANE_WIDTH), Math.min(storedWidth, MINIMUM_CONSOLE_TAB_LIST_WIDTH)));
			setConsoleTabListWidth(initialTabListWidth);
			// Allocate the remaining width to the console pane
			setConsolePaneWidth(props.width - initialTabListWidth);
		} else if (props.width >= consoleWidth) {
			// Allocate any additional width to the console pane when parent width is increased
			setConsolePaneWidth(props.width - consoleTabListWidth);
		} else if (props.width < consoleWidth) {
			const newConsolePaneWidth = props.width - consoleTabListWidth;
			// Decrease the console pane width first as long as we have not hit the minimum width,
			// or if the tab list is compact and has no width to give up.
			if (newConsolePaneWidth >= MINIMUM_CONSOLE_PANE_WIDTH || consoleTabListWidth < MINIMUM_CONSOLE_TAB_LIST_WIDTH) {
				setConsolePaneWidth(newConsolePaneWidth);
			} else {
				// Decrease the tab list width when the console pane can no longer be decreased in width
				setConsoleTabListWidth(Math.max(props.width - consolePaneWidth, MINIMUM_CONSOLE_TAB_LIST_WIDTH));
			}
		}

		// Track the console width to accurately resize in future
		setConsoleWidth(props.width);
	}, [consolePaneWidth, consoleTabListWidth, consoleWidth, props.width, positronConsoleContext.consoleTabListVisible, services.storageService]);

	/**
	 * onBeginResize handler.
	 * @returns A VerticalSplitterResizeParams containing the resize parameters.
	 */
	const handleBeginResize = (): VerticalSplitterResizeParams => ({
		// A pane already below its minimum keeps its width on a click on the sash.
		minimumWidth: Math.min(MINIMUM_CONSOLE_PANE_WIDTH, consolePaneWidth),
		maximumWidth: props.width - COMPACT_CONSOLE_TAB_LIST_WIDTH,
		startingWidth: consolePaneWidth,
	});

	/**
	 * onResize event handler.
	 * @param newConsolePaneWidth The new console pane width.
	 */
	const handleResize = (newConsolePaneWidth: number) => {
		// Adjust the column widths.
		const newTabListWidth = snapTabListWidth(props.width - newConsolePaneWidth);
		setConsolePaneWidth(props.width - newTabListWidth);
		setConsoleTabListWidth(newTabListWidth);
		services.storageService.store(CONSOLE_TAB_LIST_WIDTH_STORAGE_KEY, newTabListWidth, StorageScope.PROFILE, StorageTarget.USER);
	};

	// If there are no console instances, render the empty console and return.
	if (positronConsoleContext.positronConsoleInstances.length === 0) {
		if (startupPhase === RuntimeStartupPhase.Complete) {
			return <EmptyConsole />;
		} else {
			return <StartupStatus />;
		}
	}

	// The stored split is 0 until the width effect first sets it. Drawing the pane at 0 would
	// remove the consoles and reset their input and scroll position (#6845).
	const renderedConsolePaneWidth = positronConsoleContext.consoleTabListVisible && consolePaneWidth > 0 ?
		consolePaneWidth :
		props.width;

	// Render.
	return (
		<div className={positronClassNames('console-core')}>
			<div className='console-pane' style={{ width: renderedConsolePaneWidth }}>
				<ActionBar {...props} showDeleteButton={!positronConsoleContext.consoleTabListVisible} />
				{/* #6845 - Only render console instances when the console pane width is greater than 0. */}
				{renderedConsolePaneWidth > 0 &&
					<div className='console-instances-container'>
						{positronConsoleContext.positronConsoleInstances.map(positronConsoleInstance =>
							<ConsoleInstance
								key={positronConsoleInstance.sessionId}
								active={positronConsoleInstance.sessionId === positronConsoleContext.activePositronConsoleInstance?.sessionId}
								height={adjustedHeight}
								positronConsoleInstance={positronConsoleInstance}
								reactComponentContainer={props.reactComponentContainer}
								width={renderedConsolePaneWidth}
							/>
						)}
					</div>
				}
			</div>
			{positronConsoleContext.consoleTabListVisible && consoleTabListWidth > 0 &&
				<VerticalSplitter
					onBeginResize={handleBeginResize}
					onResize={handleResize}
				/>
			}
			{positronConsoleContext.consoleTabListVisible && consoleTabListWidth > 0 &&
				<ConsoleTabList
					compact={consoleTabListWidth < MINIMUM_CONSOLE_TAB_LIST_WIDTH}
					height={props.height}
					width={consoleTabListWidth}
				/>
			}
		</div>
	);
};
