/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './positronConsoleView.css';

// Other dependencies.
import * as DOM from '../../../../base/browser/dom.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { PositronConsoleActiveHasSessionContext, PositronConsoleActiveSessionModeContext, PositronConsoleFocused, PositronConsoleInstanceCountContext } from '../../../common/contextkeys.js';
import { IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { PositronViewPane } from '../../../browser/positronViewPane/positronViewPane.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronConsole } from './positronConsole.js';
import { IRuntimeSessionService, RuntimeStartMode, SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { LanguageRuntimeSessionMode } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { IReactComponentContainer, ISize, PositronReactRenderer } from '../../../../base/browser/positronReactRenderer.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IActionViewItem } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { IDropdownMenuActionViewItemOptions } from '../../../../base/browser/ui/dropdown/dropdownActionViewItem.js';
import { Action, IAction, Separator } from '../../../../base/common/actions.js';
import { LANGUAGE_RUNTIME_DUPLICATE_ACTIVE_CONSOLE_SESSION_ID, LANGUAGE_RUNTIME_START_NEW_AGENT_SESSION_ID, LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID } from '../../languageRuntime/browser/languageRuntimeActions.js';
import { AI_ENABLED_KEY, AGENT_SESSIONS_ENABLED_KEY } from '../../positronAssistant/common/positronAIConfiguration.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { localize } from '../../../../nls.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { buildRuntimesDropdown } from '../common/sessionDropdownUtils.js';
import { PositronConsoleTabsCommandId } from '../common/positronConsoleTabsCommands.js';
import { SwitchConsoleActionViewItem } from './switchConsoleActionViewItem.js';

/**
 * PositronConsoleViewPane class.
 */
export class PositronConsoleViewPane extends PositronViewPane implements IReactComponentContainer {
	//#region Private Properties

	/**
	 * The onSizeChanged event emitter.
	 */
	private _onSizeChangedEmitter = this._register(new Emitter<ISize>());

	/**
	 * The onVisibilityChanged event emitter.
	 */
	private _onVisibilityChangedEmitter = this._register(new Emitter<boolean>());

	/**
	 * The onSaveScrollPosition event emitter.
	 */
	private _onSaveScrollPositionEmitter = this._register(new Emitter<void>());

	/**
	 * The onRestoreScrollPosition event emitter.
	 */
	private _onRestoreScrollPositionEmitter = this._register(new Emitter<void>());

	/**
	 * The onFocused event emitter.
	 */
	private _onFocusedEmitter = this._register(new Emitter<void>());

	/**
	 * Gets or sets the width. This value is set in layoutBody and is used to implement the
	 * IReactComponentContainer interface.
	 */
	private _width = 0;

	/**
	 * Gets or sets the height. This value is set in layoutBody and is used to implement the
	 * IReactComponentContainer interface.
	 */
	private _height = 0;

	/**
	 * Gets or sets the Positron console container - contains the entire Positron console UI.
	 */
	private _positronConsoleContainer!: HTMLElement;

	/**
	 * Gets or sets the PositronReactRenderer for the PositronConsole component.
	 */
	private _positronReactRenderer: PositronReactRenderer | undefined;

	/**
	 * Gets or sets the PositronConsoleFocused context key.
	 */
	private _positronConsoleFocusedContextKey: IContextKey<boolean>;

	/**
	 * Holds session dropdown button
	 */
	private readonly _sessionDropdown: MutableDisposable<DropdownWithPrimaryActionViewItem> = this._register(new MutableDisposable());

	/**
	 * Context key that holds the number of Positron console instances. The "+" session dropdown
	 * button shows when there is at least one, and the Switch Console dropdown when there are two
	 * or more.
	 */
	private _positronConsoleInstanceCountContextKey: IContextKey<number>;

	/**
	 * Gets or sets the context key that holds the session mode of the active console.
	 */
	private _positronConsoleActiveSessionModeContextKey: IContextKey<string>;

	/**
	 * Gets or sets the context key that is true when the active console has a runtime session.
	 */
	private _positronConsoleActiveHasSessionContextKey: IContextKey<boolean>;

	/**
	 * The listener for a session attaching to the active console.
	 */
	private readonly _activeConsoleAttachListener = this._register(new MutableDisposable());

	//#endregion Private Properties

	//#region IReactComponentContainer

	/**
	 * Gets the width.
	 */
	get width() {
		return this._width;
	}

	/**
	 * Gets the height.
	 */
	get height() {
		return this._height;
	}

	/**
	 * Gets the container visibility.
	 */
	get containerVisible() {
		return this.isBodyVisible();
	}

	/**
	 * Directs the React component container to take focus.
	 */
	takeFocus(): void {
		this.focus();
	}

	focusChanged(focused: boolean) {
		this._positronConsoleFocusedContextKey.set(focused);

		if (focused) {
			// When the console pane gains focus, ensure the foreground session matches
			// the active console instance. This handles the case where the user clicks
			// in the console body (not a tab). For notebook console sessions, we skip
			// this step because the new console gaining focus is happening as a side
			// effect of the active tab switching rather than a deliberate user gesture.
			if (!this.positronConsoleService.isDeletingNotebookConsole) {
				const activeInstance = this.positronConsoleService.activePositronConsoleInstance;
				if (activeInstance?.attachedRuntimeSession) {
					this.runtimeSessionService.foregroundSession = activeInstance.attachedRuntimeSession;
				}
			}
			this._onFocusedEmitter.fire();
		}
	}

	/**
	 * The onSizeChanged event.
	 */
	readonly onSizeChanged: Event<ISize> = this._onSizeChangedEmitter.event;

	/**
	 * The onVisibilityChanged event.
	 */
	readonly onVisibilityChanged: Event<boolean> = this._onVisibilityChangedEmitter.event;

	/**
	 * The onSaveScrollPosition event.
	 */
	readonly onSaveScrollPosition: Event<void> = this._onSaveScrollPositionEmitter.event;

	/**
	 * The onRestoreScrollPosition event.
	 */
	readonly onRestoreScrollPosition: Event<void> = this._onRestoreScrollPositionEmitter.event;

	/**
	 * The onFocused event.
	 */
	readonly onFocused: Event<void> = this._onFocusedEmitter.event;

	//#endregion IReactComponentContainer

	//#region Constructor & Dispose

	/**
	 * Constructor.
	 * @param options View pane options.
	 */
	constructor(
		options: IViewPaneOptions,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IHoverService hoverService: IHoverService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IKeybindingService keybindingService: IKeybindingService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService openerService: IOpenerService,
		@IPositronConsoleService private readonly positronConsoleService: IPositronConsoleService,
		@IRuntimeSessionService private readonly runtimeSessionService: IRuntimeSessionService,
		@IThemeService themeService: IThemeService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
	) {
		super(
			options,
			keybindingService,
			contextMenuService,
			configurationService,
			contextKeyService,
			viewDescriptorService,
			instantiationService,
			openerService,
			themeService,
			hoverService);

		// Bind the context keys
		this._positronConsoleFocusedContextKey = PositronConsoleFocused.bindTo(contextKeyService);
		this._positronConsoleInstanceCountContextKey = PositronConsoleInstanceCountContext.bindTo(contextKeyService);
		this._positronConsoleActiveSessionModeContextKey = PositronConsoleActiveSessionModeContext.bindTo(contextKeyService);
		this._positronConsoleActiveHasSessionContextKey = PositronConsoleActiveHasSessionContext.bindTo(contextKeyService);

		// Register the onDidChangeBodyVisibility event handler.
		this._register(this.onDidChangeBodyVisibility(visible => {
			// Relay event for our `IReactComponentContainer` implementation
			this._onVisibilityChangedEmitter.fire(visible);
		}));

		this._register(this.runtimeSessionService.onDidStartRuntime(() => this.updateActions()));
		this._register(this.runtimeSessionService.onDidChangeForegroundSession(() => this.updateActions()));
		this._register(this.runtimeSessionService.onDidDeleteRuntimeSession(() => this.updateActions()));

		// Rebuild the session dropdown so "Start Agent Console Session..." follows
		// ai.enabled and ai.agentSessions.enabled.
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_ENABLED_KEY) || e.affectsConfiguration(AGENT_SESSIONS_ENABLED_KEY)) {
				this.updateActions();
			}
		}));

		// Update the context key used to manage the session dropdown when the console instances change.
		this._register(this.positronConsoleService.onDidStartPositronConsoleInstance(() => {
			this.updateConsoleInstanceCountContext();
		}));

		// Update the context key used to manage the session dropdown when the console instances change.
		this._register(this.positronConsoleService.onDidDeletePositronConsoleInstance(() => {
			this.updateConsoleInstanceCountContext();
		}));

		// Update the context keys that describe the active console when it changes.
		this._register(this.positronConsoleService.onDidChangeActivePositronConsoleInstance(() => {
			this.updateActiveConsoleContext();
		}));
	}

	/**
	 * Dispose.
	 */
	public override dispose(): void {
		// Call the base class's method.
		super.dispose();
	}

	//#endregion Constructor & Dispose

	//#region Overrides

	/**
	 * Renders the body.
	 * @param container The container HTMLElement.
	 */
	protected override renderBody(container: HTMLElement): void {
		// Call the base class's method.
		super.renderBody(container);

		// Append the Positron console container.
		this._positronConsoleContainer = DOM.$('.positron-console-container');
		container.appendChild(this._positronConsoleContainer);

		// Render the Positron console.
		this._positronReactRenderer = this._register(new PositronReactRenderer(this._positronConsoleContainer));
		this._positronReactRenderer.render(
			<PositronConsole reactComponentContainer={this} />
		);

		// Create a focus tracker that updates the PositronConsoleFocused context key.
		const focusTracker = this._register(DOM.trackFocus(this.element));
		this._register(focusTracker.onDidFocus(() => this.focusChanged(true)));
		this._register(focusTracker.onDidBlur(() => this.focusChanged(false)));

		// Initialize context key state
		this.updateConsoleInstanceCountContext();
		this.updateActiveConsoleContext();
	}

	/**
	 * Drive focus to inner element.
	 * Called by `super.focus()`.
	 */
	override focusElement(): void {
		// Trigger event that eventually causes console input widgets (main
		// input, readline input, or restart buttons) to focus. Must be after
		// the super call.
		this.positronConsoleService.activePositronConsoleInstance?.focusInput();
	}

	/**
	 * layoutBody override method.
	 * @param height The height of the body.
	 * @param width The width of the body.
	 */
	protected override layoutBody(height: number, width: number): void {
		// Call the base class's method.
		super.layoutBody(height, width);

		// Adjust the size of the Positron console container.
		this._positronConsoleContainer.style.width = `${width}px`;
		this._positronConsoleContainer.style.height = `${height}px`;

		// Set the width and height.
		this._width = width;
		this._height = height;

		// Raise the onSizeChanged event.
		this._onSizeChangedEmitter.fire({
			width,
			height
		});
	}

	override createActionViewItem(action: IAction, options?: IDropdownMenuActionViewItemOptions): IActionViewItem | undefined {
		// The Switch Console dropdown, shown while the console tab list is hidden.
		if (action.id === PositronConsoleTabsCommandId.SwitchConsole) {
			return this.instantiationService.createInstance(SwitchConsoleActionViewItem, action);
		}

		// Do not create the session dropdown if there are no Positron console instances.
		if (action.id === LANGUAGE_RUNTIME_DUPLICATE_ACTIVE_CONSOLE_SESSION_ID && this.positronConsoleService.positronConsoleInstances.length > 0) {
			if (action instanceof MenuItemAction) {
				const dropdownAction = new Action('console.session.quickLaunch', localize('console.session.quickLaunch', 'Quick Launch Session...'), 'codicon-chevron-down', true);
				this._register(dropdownAction);

				this._sessionDropdown.value = new DropdownWithPrimaryActionViewItem(
					action,
					dropdownAction,
					[],
					'',
					{},
					this.contextMenuService, this.keybindingService, this.notificationService, this.contextKeyService, this.themeService, this.accessibilityService);
				this.updateSessionDropdown(dropdownAction);

				return this._sessionDropdown.value;
			}
		}
		return super.createActionViewItem(action, options);
	}

	private updateSessionDropdown(dropdownAction: Action): void {
		const currentRuntime = this.runtimeSessionService.foregroundSession?.runtimeMetadata;
		const activeRuntimes = buildRuntimesDropdown(currentRuntime, this.runtimeSessionService.activeSessions);

		const dropdownMenuActions: IAction[] = activeRuntimes.map(runtime => new Action(
			`console.startSession.${runtime.runtimeId}`,
			runtime.runtimeName,
			undefined,
			true,
			() => {
				this.runtimeSessionService.startNewRuntimeSession(
					runtime.runtimeId,
					runtime.runtimeName,
					LanguageRuntimeSessionMode.Console,
					undefined,
					{ id: SessionStartReasonId.UserSelectedRuntime },
					RuntimeStartMode.Starting,
					true,
					{ userSelected: true }
				);
			})
		);

		if (dropdownMenuActions.length === 0) {
			dropdownMenuActions.push(
				new Action(
					'console.startSession.none',
					localize('console.startSession.none', 'No Sessions'),
					undefined,
					false
				)
			);
		}

		dropdownMenuActions.push(new Action(
			'console.startSession.other',
			localize('console.startSession.other', 'Start Another...'),
			undefined,
			true,
			() => {
				this.commandService.executeCommand(LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID);
			})
		);

		if (this.configurationService.getValue<boolean>(AI_ENABLED_KEY) === true &&
			this.configurationService.getValue<boolean>(AGENT_SESSIONS_ENABLED_KEY) === true) {
			// Set apart from the user's own sessions: this starts one for an agent.
			dropdownMenuActions.push(new Separator());
			dropdownMenuActions.push(new Action(
				'console.startSession.agent',
				localize('console.startSession.agent', 'Start Agent Console Session...'),
				undefined,
				true,
				() => {
					this.commandService.executeCommand(LANGUAGE_RUNTIME_START_NEW_AGENT_SESSION_ID);
				})
			);
		}

		// Separators are plain IActions with nothing to dispose.
		dropdownMenuActions.forEach(action => {
			if (action instanceof Action) {
				this._register(action);
			}
		});

		this._sessionDropdown.value?.update(dropdownAction, dropdownMenuActions, 'codicon-chevron-down');
	}

	private updateConsoleInstanceCountContext(): void {
		this._positronConsoleInstanceCountContextKey.set(this.positronConsoleService.positronConsoleInstances.length);
	}

	/**
	 * Updates the context keys that describe the active console. A console can become active
	 * before its session connects, so the keys are updated again when a session attaches to it.
	 */
	private updateActiveConsoleContext(): void {
		const activeInstance = this.positronConsoleService.activePositronConsoleInstance;
		if (!activeInstance) {
			this._activeConsoleAttachListener.clear();
			this._positronConsoleActiveSessionModeContextKey.reset();
			this._positronConsoleActiveHasSessionContextKey.reset();
			return;
		}

		this._activeConsoleAttachListener.value = activeInstance.onDidAttachSession(() => this.updateActiveConsoleContext());
		this._positronConsoleActiveSessionModeContextKey.set(activeInstance.sessionMetadata.sessionMode);
		this._positronConsoleActiveHasSessionContextKey.set(!!this.runtimeSessionService.getSession(activeInstance.sessionId));
	}

	//#endregion Public Overrides
}
