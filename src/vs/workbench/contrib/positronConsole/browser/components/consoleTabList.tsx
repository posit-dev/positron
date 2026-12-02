/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './consoleTabList.css';

// React.
import React, { useCallback, useEffect, useRef, useState } from 'react';

// Other dependencies.
import { ConsoleTab } from './consoleTab.js';
import { usePositronConsoleContext } from '../positronConsoleContext.js';
import { PositronConsoleTabFocused } from '../../../../common/contextkeys.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { usePositronHoverManager } from '../../../../../platform/positronActionBar/browser/usePositronHoverManager.js';
import { AnchorAlignment, AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { useContextMenuTrigger } from '../../../../../base/browser/positronContextMenuTrigger.js';
import { consoleHideTabsTitle, IConsoleTabsCommandOptions, PositronConsoleTabsCommandId } from '../../common/positronConsoleTabsCommands.js';

// ConsoleTabListProps interface.
interface ConsoleTabListProps {
	readonly width: number;
	readonly height: number;
}

export const ConsoleTabList = (props: ConsoleTabListProps) => {
	const services = usePositronReactServicesContext();
	const positronConsoleContext = usePositronConsoleContext();
	const positronConsoleTabFocusedContextKey = PositronConsoleTabFocused.bindTo(services.contextKeyService);

	const tabListRef = useRef<HTMLDivElement>(null);

	// One hover manager shared by every tab. Sharing it is what makes moving from
	// one tab to the next show the next name instantly instead of waiting out the
	// hover delay again.
	const hoverManager = usePositronHoverManager();

	// The sessions whose tab has no room left for its name. Names are hidden on
	// every tab as soon as one of them runs out of room, so that the list
	// collapses to icons all at once instead of tab by tab.
	const [sessionsWithHiddenName, setSessionsWithHiddenName] = useState<ReadonlySet<string>>(() => new Set());
	const handleSessionNameHiddenChange = useCallback((sessionId: string, hidden: boolean) => {
		setSessionsWithHiddenName(current => {
			if (current.has(sessionId) === hidden) {
				return current;
			}
			const updated = new Set(current);
			if (hidden) {
				updated.add(sessionId);
			} else {
				updated.delete(sessionId);
			}
			return updated;
		});
	}, []);
	const hideSessionNames = sessionsWithHiddenName.size > 0;

	// Sort console sessions by created time, oldest to newest
	const consoleInstances = Array.from(positronConsoleContext.positronConsoleInstances.values()).sort((a, b) => {
		return a.sessionMetadata.createdTimestamp - b.sessionMetadata.createdTimestamp;
	});

	// Handles setting and resetting the tab focus context key
	useEffect(() => {
		// Capture the current tabListRef element to avoid stale ref during cleanup
		const tabListElement = tabListRef.current;
		if (!tabListElement) {
			return;
		}

		// Set up handlers to track focus of a tab element
		const handleFocus = (e: FocusEvent) => {
			// Check if the focused element is a child of tabListElement
			if (tabListElement.contains(e.target as Node)) {
				positronConsoleTabFocusedContextKey.set(true);
			}
		};

		// Setup handler to reset the context key
		const handleBlur = (e: FocusEvent) => {
			// Only reset the context key if focus is moving outside the tab list
			if (!tabListElement?.contains(e.relatedTarget as Node)) {
				positronConsoleTabFocusedContextKey.set(false);
			}
		};

		// Add event listeners to the tabListRef element
		if (tabListElement) {
			tabListElement.addEventListener('focusin', handleFocus);
			tabListElement.addEventListener('focusout', handleBlur);
		}

		// Clean up when component unmounts
		return () => {
			tabListElement.removeEventListener('focusin', handleFocus);
			tabListElement.removeEventListener('focusout', handleBlur);
			positronConsoleTabFocusedContextKey.set(false);
		};
	}, [positronConsoleTabFocusedContextKey]);

	/**
	 * Function to change the foreground session to one associated with the given console tab.
	 * This is called when a user clicks on a console tab or uses the keyboard to navigate
	 * between tabs.
	 *
	 * @param sessionId The Id of the session that should be active
	 */
	const handleChangeForegroundSession = async (sessionId: string): Promise<void> => {
		services.positronConsoleService.activateConsoleForSession(sessionId);
	};

	/**
	 * Shows the context menu for the empty area of the tab list. Its one item
	 * hides the tab list.
	 * @param x The x coordinate to show the menu at.
	 * @param y The y coordinate to show the menu at.
	 */
	const showEmptyAreaContextMenu = (x: number, y: number) => {
		services.contextMenuService.showContextMenu({
			getActions: () => [{
				id: PositronConsoleTabsCommandId.HideTabs,
				label: consoleHideTabsTitle,
				tooltip: '',
				class: undefined,
				enabled: true,
				run: () => services.commandService.executeCommand(PositronConsoleTabsCommandId.HideTabs, { focusConsole: true } satisfies IConsoleTabsCommandOptions)
			}],
			getAnchor: () => ({ x, y }),
			anchorAlignment: AnchorAlignment.LEFT,
			anchorAxisAlignment: AnchorAxisAlignment.VERTICAL
		});
	};

	/**
	 * Opens the empty area's context menu on right-click, Shift+F10, and the Menu key. Tabs open
	 * their own menu, so only events on the list itself count.
	 */
	const contextMenuTrigger = useContextMenuTrigger<HTMLDivElement>(
		({ anchor }) => showEmptyAreaContextMenu(anchor.x, anchor.y),
		// The list fills the pane, so a keyboard menu opens at its top instead of below it.
		{ onlyWhenTargetIsElement: true, keyboardAnchor: 'inside' }
	);

	/**
	 * Handles keys on the tab list. The context menu keys go to the context menu trigger, and the
	 * arrow keys, Home, and End switch consoles.
	 */
	const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		contextMenuTrigger.onKeyDown(e);
		if (e.defaultPrevented) {
			return;
		}

		if (!consoleInstances || consoleInstances.length === 0) {
			return;
		}

		// Find the index of the currently active console instance
		const activeIndex = consoleInstances.findIndex(instance =>
			instance.sessionId === positronConsoleContext.activePositronConsoleInstance?.sessionMetadata.sessionId);

		// Determine the new index based on the key pressed
		let newIndex = activeIndex;
		switch (e.code) {
			case 'ArrowDown':
				e.preventDefault();
				e.stopPropagation();
				// Select the next tab if it exists, otherwise select the last tab
				newIndex = Math.min(consoleInstances.length - 1, activeIndex + 1);
				break;
			case 'ArrowUp':
				e.preventDefault();
				e.stopPropagation();
				// Select the previous tab if it exists, otherwise select the first tab
				newIndex = Math.max(0, activeIndex - 1);
				break;
			case 'Home':
				e.preventDefault();
				e.stopPropagation();
				newIndex = 0;
				break;
			case 'End':
				e.preventDefault();
				e.stopPropagation();
				newIndex = consoleInstances.length - 1;
				break;
		}

		if (newIndex !== activeIndex && newIndex >= 0 && newIndex < consoleInstances.length) {
			// Get the console instance for the new index
			const consoleInstance = consoleInstances[newIndex];
			handleChangeForegroundSession(consoleInstance.sessionId).then(() => {
				// Focus the tab after it becomes active
				if (tabListRef.current) {
					const tabElements = tabListRef.current.children;
					if (tabElements && tabElements[newIndex]) {
						(tabElements[newIndex] as HTMLElement).focus();
					}
				}
			});
		}
	};

	// Render.
	return (
		<div
			ref={tabListRef}
			aria-orientation='vertical'
			className='tabs-container'
			role='tablist'
			style={{ height: props.height, width: props.width }}
			tabIndex={0}
			onContextMenu={contextMenuTrigger.onContextMenu}
			onKeyDown={handleKeyDown}
		>
			{consoleInstances.map((positronConsoleInstance) =>
				<ConsoleTab
					key={positronConsoleInstance.sessionId}
					hideSessionName={hideSessionNames}
					hoverManager={hoverManager}
					positronConsoleInstance={positronConsoleInstance}
					width={props.width}
					onChangeSession={() => handleChangeForegroundSession(positronConsoleInstance.sessionId)}
					onSessionNameHiddenChange={handleSessionNameHiddenChange}
				/>
			)}
		</div>
	);
};
