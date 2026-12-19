/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './consoleTabList.css';
import '../../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import React, { useCallback, useEffect, useRef, useState } from 'react';

// Other dependencies.
import { ConsoleTab } from './consoleTab.js';
import { usePositronConsoleContext } from '../positronConsoleContext.js';
import { PositronConsoleTabFocused } from '../../../../common/contextkeys.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { usePositronHoverManager } from '../../../../../platform/positronActionBar/browser/usePositronHoverManager.js';
import { AnchorAlignment, AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { consoleHideTabsTitle, IConsoleTabsCommandOptions, PositronConsoleTabsCommandId } from '../../common/positronConsoleTabsCommands.js';

// ConsoleTabListProps interface.
interface ConsoleTabListProps {
	readonly compact?: boolean;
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
	 * Opens the empty area's context menu on right-click. Tabs open their own
	 * menu, so only clicks on the list itself count.
	 */
	const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
		if (e.target !== e.currentTarget) {
			return;
		}
		e.preventDefault();
		showEmptyAreaContextMenu(e.clientX, e.clientY);
	};

	/**
	 * Handles keys on the tab list. Shift+F10 and the Menu key open the empty
	 * area's context menu, and the arrow keys, Home, and End switch consoles.
	 */
	const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		// macOS fires no contextmenu event for these keys. Windows and Linux do, and
		// handleContextMenu opens the menu there.
		if (isMacintosh && e.target === e.currentTarget && ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu')) {
			e.preventDefault();
			e.stopPropagation();
			const rect = e.currentTarget.getBoundingClientRect();
			showEmptyAreaContextMenu(rect.left, rect.top);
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
			className='console-tabs-container positron-scrollbar'
			role='tablist'
			style={{ height: props.height, width: props.width }}
			tabIndex={0}
			onContextMenu={handleContextMenu}
			onKeyDown={handleKeyDown}
		>
			{consoleInstances.map((positronConsoleInstance) =>
				<ConsoleTab
					key={positronConsoleInstance.sessionId}
					compact={props.compact}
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
