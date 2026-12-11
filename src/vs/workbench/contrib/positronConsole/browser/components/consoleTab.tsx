/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './consoleTab.css';

// React.
import React, { KeyboardEvent, MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { useObservedValue } from '../../../../../base/browser/useObservedValue.js';
import { IHoverManager } from '../../../../../platform/hover/browser/hoverManager.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { ConsoleSessionStatusIcon } from './consoleSessionStatusIcon.js';
import { usePositronConsoleContext } from '../positronConsoleContext.js';
import { IPositronConsoleInstance, PositronConsoleState } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IAction, Separator } from '../../../../../base/common/actions.js';
import { AnchorAlignment, AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { RuntimeIcon } from './runtimeIcon.js';
import { RESUME_SESSION_COMMAND_ID, SUSPEND_ENABLED_SETTING, SUSPEND_SESSION_COMMAND_ID } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { getFittedSessionName, getSessionDisplayName } from '../../common/sessionDisplayUtils.js';
import { ResourceUsageGraph } from './resourceUsageGraph.js';
import { ResourceUsageStats } from './resourceUsageStats.js';
import { formatCompactMemory } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { useResourceUsageHistory } from './useResourceUsageHistory.js';
import { consoleHideTabsTitle, IConsoleTabsCommandOptions, PositronConsoleTabsCommandId } from '../../common/positronConsoleTabsCommands.js';

/**
 * The minimum width required for the delete action to be displayed on the console tab.
 * The width of the tab is set to accommodate the language icon, session state,
 * session name (truncated), and the delete button.
 */
const MINIMUM_ACTION_CONSOLE_TAB_WIDTH = 110;

/**
 * The height of the resource usage graph in pixels.
 */
const RESOURCE_GRAPH_HEIGHT = 24;

/**
 * Gets the tab's tooltip when executions ran while it was not being looked at.
 * @param sessionName The session name to lead with, when the tab cuts it short;
 *   undefined when the tab already shows it in full.
 */
function getUnreadExecutionsTooltip(sessionName: string | undefined, count: number): string {
	if (sessionName === undefined) {
		return count === 1 ?
			localize('positron.console.tab.unreadExecution', "1 new execution") :
			localize('positron.console.tab.unreadExecutions', "{0} new executions", count);
	}
	return count === 1 ?
		localize('positron.console.tab.unreadExecutionWithName', "{0} \u2022 1 new execution", sessionName) :
		localize('positron.console.tab.unreadExecutionsWithName', "{0} \u2022 {1} new executions", sessionName, count);
}

/**
 * Gets the tab's accessible name when executions ran while it was not being
 * looked at. A comma rather than the tooltip's bullet, which screen readers
 * have no good way to read.
 */
function getUnreadExecutionsAriaLabel(sessionName: string, count: number): string {
	return count === 1 ?
		localize('positron.console.tab.unreadExecutionAriaLabel', "{0}, 1 new execution", sessionName) :
		localize('positron.console.tab.unreadExecutionsAriaLabel', "{0}, {1} new executions", sessionName, count);
}

interface ConsoleTabProps {
	readonly positronConsoleInstance: IPositronConsoleInstance;
	readonly width: number; // The width of the console tab list.
	readonly hideSessionName: boolean; // Set when any tab has no room for its name.
	readonly hoverManager: IHoverManager | undefined; // Shared by every tab in the list.
	readonly onSessionNameHiddenChange: (sessionId: string, hidden: boolean) => void;
	readonly onChangeSession: (instance: IPositronConsoleInstance) => void;
}

export const ConsoleTab = ({ positronConsoleInstance, width, hideSessionName, hoverManager, onSessionNameHiddenChange, onChangeSession }: ConsoleTabProps) => {

	// Context
	const services = usePositronReactServicesContext();
	const positronConsoleContext = usePositronConsoleContext();

	// Compute the session display name.
	const sessionDisplayName = getSessionDisplayName({
		notebookUri: positronConsoleInstance.sessionMetadata.notebookUri,
		sessionName: positronConsoleInstance.sessionName,
	});

	// State
	const [deleteDisabled, setDeleteDisabled] = useState(false);
	const [isRenamingSession, setIsRenamingSession] = useState(false);
	const [sessionName, setSessionName] = useState(sessionDisplayName);
	const resourceUsageHistory = useResourceUsageHistory(positronConsoleInstance);
	const [consoleState, setConsoleState] = useState(positronConsoleInstance.state);
	const [fittedSessionName, setFittedSessionName] = useState(sessionDisplayName);
	const [mouseInside, setMouseInside] = useState(false);
	const [suspendedMemoryBytes, setSuspendedMemoryBytes] = useState<number>();
	const unreadExecutionCount = useObservedValue(positronConsoleInstance.unreadExecutionCount);
	const [showResourceMonitor, setShowResourceMonitor] = useState(() =>
		services.configurationService.getValue<boolean>('console.showResourceMonitor') ?? true
	);

	// Refs
	const tabRef = useRef<HTMLDivElement>(null);
	const inputRef = React.useRef<HTMLInputElement>(null);
	const sessionNameRef = useRef<HTMLParagraphElement>(null);

	// Variables
	const isActiveTab = positronConsoleContext.activePositronConsoleInstance?.sessionMetadata.sessionId === positronConsoleInstance.sessionId;
	const hasUnreadExecutions = !isActiveTab && unreadExecutionCount > 0;

	useEffect(() => {
		// Create the disposable store for cleanup.
		const disposableStore = new DisposableStore();

		// Add listener for showResourceMonitor configuration changes
		disposableStore.add(
			services.configurationService.onDidChangeConfiguration((e: IConfigurationChangeEvent) => {
				if (e.affectsConfiguration('console.showResourceMonitor')) {
					setShowResourceMonitor(
						services.configurationService.getValue<boolean>('console.showResourceMonitor') ?? true
					);
				}
			})
		);

		// Add the onDidUpdateSessionName event handler.
		disposableStore.add(
			services.runtimeSessionService.onDidUpdateSessionName(session => {
				if (session.sessionId === positronConsoleInstance.sessionId) {
					setSessionName(getSessionDisplayName({
						notebookUri: session.dynState.currentNotebookUri,
						sessionName: session.dynState.sessionName,
					}));
				}
			})
		);

		// Add the onDidChangeState event handler.
		disposableStore.add(
			positronConsoleInstance.onDidChangeState(state => {
				setConsoleState(state);
			})
		);

		// Add the onDidUpdateNotebookSessionUri event handler.
		//
		// Notebook session URI changes can change what the label shows; if we
		// get one of these events for our session and there's a new label for
		// the session, pick it up.
		disposableStore.add(
			services.runtimeSessionService.onDidUpdateNotebookSessionUri(e => {
				if (e.sessionId === positronConsoleInstance.sessionId) {
					const session = services.runtimeSessionService.getActiveSession(positronConsoleInstance.sessionId);
					if (session) {
						setSessionName(getSessionDisplayName({
							notebookUri: session.session.dynState.currentNotebookUri,
							sessionName: session.session.dynState.sessionName,
						}));
					}
				}
			})
		);

		// Return cleanup function to dispose of the store when effect cleans up.
		return () => {
			disposableStore.dispose();
		};
	}, [services.configurationService, services.runtimeSessionService, positronConsoleInstance]);

	// Read the memory a suspended session used from the suspend store.
	const suspended = consoleState === PositronConsoleState.Suspended;
	useEffect(() => {
		if (!suspended) {
			setSuspendedMemoryBytes(undefined);
			return;
		}
		const store = services.runtimeSuspendStoreService;
		let disposed = false;
		const refresh = async () => {
			const records = await store.listSuspendedSessions();
			if (!disposed) {
				setSuspendedMemoryBytes(records.find(r => r.sessionId === positronConsoleInstance.sessionId)?.memoryBytes);
			}
		};
		refresh();
		const listener = store.onDidChangeStore(refresh);
		return () => {
			disposed = true;
			listener.dispose();
		};
	}, [services.runtimeSuspendStoreService, positronConsoleInstance.sessionId, suspended]);

	// Fit the session name to the space the tab has for it, ellipsizing it as the
	// tab narrows. This runs in a layout effect so that the measurement happens
	// after the tab has been laid out at its new width, but before the browser
	// paints.
	useLayoutEffect(() => {
		const sessionNameElement = sessionNameRef.current;
		if (!sessionNameElement) {
			return;
		}

		// Candidate names are measured in a hidden element inside the session
		// name element so that they're measured in the font that will render
		// them. It's positioned absolutely so that it takes no part in layout.
		const measureElement = sessionNameElement.ownerDocument.createElement('span');
		measureElement.style.position = 'absolute';
		measureElement.style.visibility = 'hidden';
		measureElement.style.whiteSpace = 'pre';
		sessionNameElement.appendChild(measureElement);

		try {
			// The session name element is a flex item with a basis of zero, so
			// its width is the space left over by the icons and the delete
			// button, regardless of the name currently rendered in it.
			const availableWidth = sessionNameElement.getBoundingClientRect().width;
			const fittedName = getFittedSessionName(sessionName, availableWidth, text => {
				measureElement.textContent = text;
				return measureElement.getBoundingClientRect().width;
			});
			setFittedSessionName(fittedName);

			// Report a name with no room left, so that the tab list can hide the
			// names on the other tabs too rather than showing a ragged mix of
			// named and unnamed tabs.
			onSessionNameHiddenChange(positronConsoleInstance.sessionId, fittedName.length === 0);
		} finally {
			measureElement.remove();
		}
	}, [width, sessionName, isRenamingSession, hasUnreadExecutions, onSessionNameHiddenChange, positronConsoleInstance.sessionId]);

	// Stop counting this tab's name once the tab goes away.
	useEffect(() => {
		return () => onSessionNameHiddenChange(positronConsoleInstance.sessionId, false);
	}, [onSessionNameHiddenChange, positronConsoleInstance.sessionId]);

	// Show the full session name on hover, but only while the tab is showing
	// less than all of it. A tooltip repeating a name that's already fully
	// legible is just noise, and renaming shows the whole name in an input, so
	// there's nothing to reveal then either.
	//
	// The hover targets the whole tab rather than the name element, because the
	// case that most needs a tooltip is the one where the name has been squeezed
	// out entirely and there is no name left to hover over.
	//
	// Unread executions always get a tooltip, since the dot alone doesn't
	// say how many there were; it names the session only if the tab can't.
	const nameIsCutShort = hideSessionName || fittedSessionName !== sessionName;
	const tooltip = isRenamingSession ? undefined :
		hasUnreadExecutions ? getUnreadExecutionsTooltip(nameIsCutShort ? sessionName : undefined, unreadExecutionCount) :
			nameIsCutShort ? sessionName : undefined;

	// Re-runs when the tooltip changes as well as when the mouse moves in, so a
	// name that gets cut short while the pointer is already on the tab updates
	// the hover in place.
	useEffect(() => {
		if (mouseInside) {
			hoverManager?.showHover(tabRef.current!, tooltip);
		}
	}, [mouseInside, hoverManager, tooltip]);

	// When entering rename mode, focus the input and select its text.
	useEffect(() => {
		if (isRenamingSession && inputRef.current) {
			inputRef.current.focus();
			inputRef.current.select();
		}
	}, [isRenamingSession]);

	/**
	 * Handles the click event for the console tab.
	 * Changes the active console instance and focuses the tab for keyboard navigation.
	 */
	const handleClick = (e: MouseEvent<HTMLDivElement>) => {
		// Prevent the console from stealing focus from the tab element
		e.stopPropagation();

		// Don't leave the hover sitting over the tab the user just acted on.
		hoverManager?.hideHover();

		// Change the active console instance if clicking a different tab
		if (!isActiveTab) {
			onChangeSession(positronConsoleInstance);
		}

		// Focus the tab for keyboard navigation
		setTimeout(() => {
			if (tabRef.current) {
				tabRef.current.focus();
			}
		}, 0);
	};

	/**
	 * The mouse down handler for the parent element of the console tab
	 * instance.  This handler is used to show the context menu when the user
	 * right-clicks on a tab.
	 */
	const isNotebookConsole = positronConsoleInstance.sessionMetadata.sessionMode ===
		LanguageRuntimeSessionMode.Notebook;
	const handleMouseDown =
		(e: MouseEvent<HTMLDivElement>) => {
			// Prevent the default action and stop the event from propagating.
			e.preventDefault();
			e.stopPropagation();

			// Show the context menu when the user right-clicks on a tab or
			// when the user executes ctrl + left-click on macOS
			if ((e.button === 0 && isMacintosh && e.ctrlKey) || e.button === 2) {
				// Get the hover out of the way of the menu.
				hoverManager?.hideHover();
				showContextMenu(e.clientX, e.clientY);
			}
		};

	/**
	 * Opens the context menu below the tab on Shift+F10 or the Menu key. The tab opens its menu on
	 * mouse down, not on contextmenu, so these keys are handled here on every platform.
	 */
	const handleKeyDown =
		(e: KeyboardEvent<HTMLDivElement>) => {
			// Leave keys typed in the rename input to the input.
			if (e.target !== e.currentTarget) {
				return;
			}
			if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
				e.preventDefault();
				e.stopPropagation();
				hoverManager?.hideHover();
				const rect = e.currentTarget.getBoundingClientRect();
				showContextMenu(rect.left, rect.bottom);
			}
		};

	/**
	 * Tracks whether the pointer is over the tab, which drives the hover. React's
	 * onMouseEnter / onMouseLeave map to mouseenter / mouseleave, which don't
	 * bubble, so moving between the tab's children doesn't re-trigger them.
	 */
	const handleMouseEnter = () => setMouseInside(true);
	const handleMouseLeave = () => {
		setMouseInside(false);
		hoverManager?.hideHover();
	};

	/**
	 * Shows the context menu when a user right-clicks on a console instance tab.
	 * @param x The x coordinate of the mouse event.
	 * @param y The y coordinate of the mouse event.
	 * @returns A promise that resolves when the context menu is shown.
	 */
	const showContextMenu = async (x: number, y: number): Promise<void> => {
		// The actions that are built below.
		const actions: IAction[] = [];

		// Notebook consoles are named after their notebook and can't be renamed.
		if (!isNotebookConsole) {
			// Add the rename action
			actions.push({
				id: 'workbench.action.positronConsole.renameConsoleSession',
				label: localize('positron.console.renameInstance', "Rename..."),
				tooltip: '',
				class: undefined,
				enabled: true,
				run: () => showRenameInputField()
			});
		}

		// Add the suspend or resume action
		const session = services.runtimeSessionService.getSession(positronConsoleInstance.sessionId);
		if (session?.checkSuspend &&
			services.configurationService.getValue<boolean>(SUSPEND_ENABLED_SETTING) === true) {
			const suspended = consoleState === PositronConsoleState.Suspended;
			actions.push({
				id: suspended ? RESUME_SESSION_COMMAND_ID : SUSPEND_SESSION_COMMAND_ID,
				label: suspended ?
					localize('positron.console.resumeInstance', "Resume") :
					localize('positron.console.suspendInstance', "Suspend"),
				tooltip: '',
				class: undefined,
				enabled: suspended || consoleState === PositronConsoleState.Ready || consoleState === PositronConsoleState.Busy,
				run: () => services.commandService.executeCommand(
					suspended ? RESUME_SESSION_COMMAND_ID : SUSPEND_SESSION_COMMAND_ID, positronConsoleInstance.sessionId)
			});
		}

		// Add the delete action
		actions.push({
			id: 'workbench.action.positronConsole.deleteConsoleSession',
			label: localize('positron.console.deleteInstance', "Delete"),
			tooltip: '',
			class: undefined,
			enabled: !deleteDisabled,
			run: () => deleteSession()
		});

		// Add the show resource monitor toggle action
		actions.push({
			id: 'workbench.action.positronConsole.toggleShowResourceMonitor',
			label: localize('positron.console.showResourceMonitor', "Show Resource Monitor"),
			tooltip: '',
			class: undefined,
			enabled: true,
			checked: showResourceMonitor,
			run: () => {
				services.configurationService.updateValue(
					'console.showResourceMonitor',
					!showResourceMonitor
				);
			}
		});

		actions.push(new Separator());

		// Add the hide tabs action
		actions.push({
			id: PositronConsoleTabsCommandId.HideTabs,
			label: consoleHideTabsTitle,
			tooltip: '',
			class: undefined,
			enabled: true,
			run: () => services.commandService.executeCommand(PositronConsoleTabsCommandId.HideTabs, { focusConsole: true } satisfies IConsoleTabsCommandOptions)
		});

		// Show the context menu.
		services.contextMenuService.showContextMenu({
			getActions: () => actions,
			getAnchor: () => ({ x, y }),
			anchorAlignment: AnchorAlignment.LEFT,
			anchorAxisAlignment: AnchorAxisAlignment.VERTICAL
		});
	};

	/**
	 * Shows the rename console session prompt in the UI.
	 */
	const showRenameInputField = async () => {
		// Show a prompt to rename the console session in the UI
		setIsRenamingSession(true);
	};

	/**
	 * Submits the new session name on Enter or blur.
	 */
	const handleRenameSubmit = async () => {
		// Validate the new session name
		const newName = sessionName.trim();
		if (newName.length === 0 || newName === positronConsoleInstance.sessionName) {
			// Hide the input field
			setIsRenamingSession(false);
			// Restore the original session name
			setSessionName(positronConsoleInstance.sessionName);
			return;
		}

		try {
			services.runtimeSessionService.updateSessionName(
				positronConsoleInstance.sessionId,
				newName
			);
			setSessionName(newName);
		} catch (error) {
			services.notificationService.error(
				localize('positron.console.renameSession.error',
					"Failed to rename session {0}: {1}",
					positronConsoleInstance.sessionId,
					error
				)
			);
			setSessionName(positronConsoleInstance.sessionName);
		} finally {
			// Hide the input field
			setIsRenamingSession(false);
		}
	};

	/**
	 * This function is called when the user clicks on the delete button.
	 */
	const handleDeleteClick = async (e: MouseEvent<HTMLButtonElement>) => {
		e.stopPropagation();
		deleteSession();
	};

	/**
	 * This function attempts to delete the console instance and the accompanying session.
	 */
	const deleteSession = async () => {
		// Prevent the button from being clicked multiple times
		setDeleteDisabled(true);
		const deleted = await services.positronConsoleService.deleteConsole(positronConsoleInstance.sessionId);
		if (!deleted) {
			// Re-enable the button if the session could not be deleted.
			// If it is deleted, the component is destroyed and the
			// button is no longer clickable anyway.
			setDeleteDisabled(false);
		}
	};

	/**
	 * The mouse down handler for the delete button.
	 * This handler is used to prevent the context menu from showing up
	 * when the user right-clicks on the delete button.
	 */
	const handleDeleteMouseDown = (e: MouseEvent<HTMLButtonElement>) => {
		e.preventDefault();
		e.stopPropagation();
	};

	/**
	 * Handles the key down event for the delete button.
	 * This function is called when the user presses Enter on the delete button.
	 * This prevents the rename action from triggering which fires when Enter is
	 * pressed on the tab element.
	 */
	const handleDeleteKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			e.stopPropagation();
			deleteSession();
		}
	};

	/**
	 * Handles keyboard events for the input field.
	 * If the user presses Enter, the new session name is submitted.
	 * If the user presses Escape, the rename operation is cancelled.
	 * Supports copy, cut, paste, and select all operations using Ctrl/Cmd + C/X/V/A.
	 */
	const handleInputKeyDown = async (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			handleRenameSubmit();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			// hide the input field
			setIsRenamingSession(false);
			// restore the original session name
			setSessionName(positronConsoleInstance.sessionName);
		} else if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
			e.preventDefault();
			// Avoid triggering this action in the console instance
			e.stopPropagation();
			// Select all text in the input field
			if (inputRef.current) {
				inputRef.current.select();
			}
		} else if ((e.ctrlKey || e.metaKey) && e.key === 'x') {
			e.preventDefault();

			// Check if the input field has a selection
			const hasSelection = inputRef.current &&
				typeof inputRef.current.selectionStart === 'number' &&
				typeof inputRef.current.selectionEnd === 'number';

			if (hasSelection) {
				// Copy the selected text to the clipboard
				const start = inputRef.current!.selectionStart as number;
				const end = inputRef.current!.selectionEnd as number;
				const selectedText = sessionName.substring(start, end);
				services.clipboardService.writeText(selectedText);

				// Remove the selected text from the input field
				const newValue = sessionName.substring(0, start) + sessionName.substring(end);
				setSessionName(newValue);
			}
		} else if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
			e.preventDefault();

			// Check if the input field has a selection
			const hasSelection = inputRef.current &&
				typeof inputRef.current.selectionStart === 'number' &&
				typeof inputRef.current.selectionEnd === 'number';

			if (hasSelection) {
				// Copy the selected text to the clipboard
				const start = inputRef.current!.selectionStart as number;
				const end = inputRef.current!.selectionEnd as number;
				const selectedText = sessionName.substring(start, end);
				services.clipboardService.writeText(selectedText);
			}
		} else if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
			e.preventDefault();
			// Avoid triggering this action in the console instance
			e.stopPropagation();
			// Paste the text from the clipboard into the input field
			const newSessionName = await services.clipboardService.readText();
			setSessionName(newSessionName);
		}
	};

	// Get the latest resource usage data point for the stats display
	const latestResourceUsage = resourceUsageHistory.length > 0
		? resourceUsageHistory[resourceUsageHistory.length - 1]
		: null;

	// Calculate the graph width (tab width minus padding)
	const graphWidth = Math.max(0, width - 20);

	return (
		<div
			ref={tabRef}
			aria-controls={`console-panel-${positronConsoleInstance.sessionMetadata.sessionId}`}
			// The displayed name rather than the raw one off the instance: for a
			// notebook session those differ (the tab shows the notebook's
			// filename), and the accessible name should be what the tab reads
			// as. It's also the full name, which the rendered one may not be
			// once it has been ellipsized to fit.
			//
			// The dot is a mark in the corner of the tab, so what it says goes in
			// the tab's accessible name.
			aria-label={hasUnreadExecutions ?
				getUnreadExecutionsAriaLabel(sessionName, unreadExecutionCount) :
				sessionName}
			aria-selected={positronConsoleContext.activePositronConsoleInstance?.sessionMetadata.sessionId === positronConsoleInstance.sessionId}
			className={`tab-button ${positronConsoleContext.activePositronConsoleInstance?.sessionMetadata.sessionId === positronConsoleInstance.sessionId && 'tab-button--active'}`}
			data-testid={`console-tab-${positronConsoleInstance.sessionMetadata.sessionId}`}
			role='tab'
			tabIndex={isActiveTab ? 0 : -1}
			onClick={handleClick}
			onKeyDown={handleKeyDown}
			onMouseDown={handleMouseDown}
			onMouseEnter={handleMouseEnter}
			onMouseLeave={handleMouseLeave}
		>
			{/* Header row with session info */}
			<div className='tab-header show-file-icons'>
				<ConsoleSessionStatusIcon positronConsoleInstance={positronConsoleInstance} />
				<RuntimeIcon
					languageId={positronConsoleInstance.runtimeMetadata.languageId}
					notebookUri={positronConsoleInstance.sessionMetadata.notebookUri}
					owner={positronConsoleInstance.sessionMetadata.owner}
					sessionMode={positronConsoleInstance.sessionMetadata.sessionMode}
				/>
				{isRenamingSession ? (
					<input
						ref={inputRef}
						className='session-name-input'
						type='text'
						value={sessionName}
						onBlur={handleRenameSubmit}
						onChange={e => setSessionName(e.target.value)}
						onClick={e => e.stopPropagation()} // Keeps the input field open when clicked
						onKeyDown={handleInputKeyDown}
						onMouseDown={e => e.stopPropagation()} // Allows text selection in the input field
					/>
				) : (
					<>
						<p ref={sessionNameRef} className='session-name'>{hideSessionName ? '' : fittedSessionName}</p>
						{/* Marks executions that ran while the tab was not being looked at; the delete button replaces it on hover */
							width > MINIMUM_ACTION_CONSOLE_TAB_WIDTH && hasUnreadExecutions &&
							<span className='unread-executions' data-testid='unread-executions' />
						}
						{/* Show the delete button only if the width of the tab is greater than the minimum width */
							width > MINIMUM_ACTION_CONSOLE_TAB_WIDTH &&
							<button
								aria-label={localize('positron.console.tab.deleteSession', "Delete Session")}
								className='delete-button'
								data-testid='trash-session'
								disabled={deleteDisabled}
								onClick={handleDeleteClick}
								onKeyDown={handleDeleteKeyDown}
								onMouseDown={handleDeleteMouseDown}
							>
								<span className='codicon codicon-trash' />
							</button>
						}
					</>
				)}
			</div>

			{/* Resource usage section */}
			{isActiveTab && // Only show resource usage for the active tab
				showResourceMonitor && // Only show resource usage if enabled in settings
				resourceUsageHistory.length > 0 && // Only show resource usage if we have data
				consoleState !== PositronConsoleState.Exited && // Only show resource usage if the console is not exited
				!suspended && // A suspended session has no process
				(
					<div className='resource-usage-section'>
						<ResourceUsageGraph
							data={resourceUsageHistory}
							height={RESOURCE_GRAPH_HEIGHT}
							width={graphWidth}
						/>
						{latestResourceUsage && (
							<ResourceUsageStats
								cpuPercent={latestResourceUsage.cpu_percent}
								memoryBytes={latestResourceUsage.memory_bytes}
							/>
						)}
					</div>
				)}

			{/* Suspended badge, in place of resource usage */}
			{isActiveTab && showResourceMonitor && suspended && (
				<div className='resource-usage-section'>
					{suspendedMemoryBytes ? (
						<>
							<span className='suspended-badge suspended-badge--wide'>
								{localize('positron.console.tab.suspendedWithSize', "Suspended ({0})", formatCompactMemory(suspendedMemoryBytes))}
							</span>
							<span className='suspended-badge suspended-badge--narrow'>
								{formatCompactMemory(suspendedMemoryBytes)}
							</span>
						</>
					) : (
						<span className='suspended-badge'>
							{localize('positron.console.tab.suspended', "Suspended")}
						</span>
					)}
				</div>
			)}
		</div>
	);
};
