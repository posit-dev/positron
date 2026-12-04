/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isAncestorOfActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Sequencer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { ASSISTANT_ENABLED_KEY } from '../../../contrib/positronAssistant/common/positAssistantEditorPanel.js';
import { AI_ENABLED_KEY } from '../../../contrib/positronAssistant/common/positronAIConfigurationKeys.js';
import { IEditorService } from '../../editor/common/editorService.js';
import { IExtensionService } from '../../extensions/common/extensions.js';
import { IWorkbenchLayoutService, Parts } from '../../layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../panecomposite/browser/panecomposite.js';
import { IPositronViewArrangementService } from '../../positronLayout/browser/viewArrangementService.js';
import { arrangementsEqual, buildWorkModesArrangement, mergeViewGroupInto, parseArrangement, ViewArrangement } from '../../positronLayout/common/viewArrangement.js';
import { POSITRON_PLOTS_CONTAINER_ID, POSITRON_SESSION_CONTAINER_ID } from '../../positronPlots/common/positronPlots.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';
import { DEFAULT_WORK_MODE, getWorkMode, IPositronWorkModeService, isChatAvailable, PositronWorkModeContext, PositronWorkModesEnabledContext, resolveStartupMode, WORK_MODES, WorkModeDefinition, WorkModeId, workModeAnnouncement } from '../common/workModes.js';
import { isWorkModesEnabled } from '../common/workModesStartup.js';

/** The mode this folder or workspace was in last. */
export const CURRENT_WORK_MODE_STORAGE_KEY = 'positron.workModes.current';

/**
 * Where the window's views were before work modes first placed them.
 * Restored at the first startup with work modes off.
 */
export const PREVIOUS_ARRANGEMENT_STORAGE_KEY = 'positron.workModes.previousArrangement';

/**
 * Whether this folder's bottom panel was open before work modes first hid it.
 * Restored at the first startup in the folder with work modes off.
 */
export const PANEL_WAS_OPEN_STORAGE_KEY = 'positron.workModes.panelWasOpen';

/**
 * Owns the current work mode of this window. With work modes off, it only
 * sets the `positronWorkModes.enabled` context key to false.
 */
export class PositronWorkModeService extends Disposable implements IPositronWorkModeService {

	declare readonly _serviceBrand: undefined;

	readonly enabled: boolean;
	readonly modes = WORK_MODES;

	private _current: WorkModeId = DEFAULT_WORK_MODE;

	/** Counts `setMode` calls, so a queued `onEnter` can tell a later call came in. */
	private _setModeCount = 0;

	/** Runs `onEnter` calls one at a time. */
	private readonly _onEnterSequencer = new Sequencer();

	/** Runs view placement and restores one at a time. */
	private readonly _placementSequencer = new Sequencer();

	/** Whether Chat could open Posit Assistant when the settings last changed. */
	private _chatAvailable: boolean;

	private readonly _modeContextKey: IContextKey<string | undefined>;

	private readonly _onDidChangeMode = this._register(new Emitter<WorkModeId>());
	readonly onDidChangeMode = this._onDidChangeMode.event;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IEditorService private readonly _editorService: IEditorService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IPaneCompositePartService private readonly _paneCompositePartService: IPaneCompositePartService,
		@IPositronViewArrangementService private readonly _arrangementService: IPositronViewArrangementService,
		@IStorageService private readonly _storageService: IStorageService,
		@IUserDataProfileService userDataProfileService: IUserDataProfileService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super();

		this.enabled = isWorkModesEnabled();
		PositronWorkModesEnabledContext.bindTo(contextKeyService).set(this.enabled);
		this._modeContextKey = PositronWorkModeContext.bindTo(contextKeyService);
		this._chatAvailable = isChatAvailable(this._configurationService);

		this._register(userDataProfileService.onDidChangeCurrentProfile(() => this.onDidChangeProfile()));

		if (!this.enabled) {
			this.restoreBottomPanelAtStartup();
			this.restorePreviousArrangementAtStartup();
			return;
		}

		this._current = resolveStartupMode(
			workspaceContextService.getWorkbenchState(),
			this._storageService.get(CURRENT_WORK_MODE_STORAGE_KEY, StorageScope.WORKSPACE),
		);
		this._modeContextKey.set(this._current);

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_ENABLED_KEY) || e.affectsConfiguration(ASSISTANT_ENABLED_KEY)) {
				this.onDidChangeChatAvailability();
			}
		}));

		this.restoreAtStartup();
	}

	get current(): WorkModeId {
		return this._current;
	}

	async setMode(id: WorkModeId, options?: { source: 'user' | 'restore' }): Promise<void> {
		if (!this.enabled) {
			return;
		}

		const source = options?.source ?? 'user';
		const mode = getWorkMode(id);
		const changed = this._current !== id;
		const callNumber = ++this._setModeCount;
		const focusedBefore = getActiveElement();

		// Update the mode before any await, so a call that arrives while this
		// one waits sees the new mode.
		if (changed) {
			this._current = id;
			this._modeContextKey.set(id);
			this._onDidChangeMode.fire(id);
		}

		await this.openSidebarContainer(mode);

		let ranOnEnter = false;
		if (source === 'user' && changed && mode.onEnter) {
			ranOnEnter = await this._onEnterSequencer.queue(async () => {
				// A later setMode call wins: skip an onEnter that has not started.
				if (callNumber !== this._setModeCount) {
					return false;
				}
				await this.runOnEnter(mode);
				return true;
			});
		}

		this._storageService.store(CURRENT_WORK_MODE_STORAGE_KEY, this._current, StorageScope.WORKSPACE, StorageTarget.MACHINE);

		if (source === 'user') {
			status(workModeAnnouncement(mode));
			// onEnter moves focus itself, for example into the Posit Assistant prompt.
			if (!ranOnEnter && callNumber === this._setModeCount) {
				this.restoreFocus(focusedBefore);
			}
		}
	}

	/**
	 * Applies the saved mode once the layout has restored, so the mode's view
	 * group replaces whatever the left column restored. Then, in Chat with no
	 * restored editor, opens the Posit Assistant tab once.
	 */
	private async restoreAtStartup(): Promise<void> {
		await this._layoutService.whenRestored;

		// The layout may have restored the panel, and Positron's panel maximize
		// block may have hidden the editor area. Undo both. The layout saves the
		// panel's open state per folder, so note it first, to reopen the panel
		// once work modes are off.
		if (this._storageService.get(PANEL_WAS_OPEN_STORAGE_KEY, StorageScope.WORKSPACE) === undefined) {
			this._storageService.store(PANEL_WAS_OPEN_STORAGE_KEY, String(this._layoutService.isVisible(Parts.PANEL_PART)), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		this.hideBottomPanel();
		if (!this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
			this._layoutService.setPartHidden(false, Parts.EDITOR_PART);
		}
		this._register(this._layoutService.onDidChangePartVisibility(e => {
			if (e.partId === Parts.PANEL_PART && e.visible) {
				this.onDidShowBottomPanel();
			}
		}));

		const hadEditors = this._editorService.editors.length > 0;
		const callNumber = this._setModeCount;
		await this.setMode(this._current, { source: 'restore' });

		await this._extensionService.whenInstalledExtensionsRegistered();
		await this._placementSequencer.queue(() => this.placeViews());
		this.watchForBottomPanelViewGroups();

		// Skip it if the user already picked a mode, or editors restored.
		if (hadEditors || this._current !== 'chat' || this._setModeCount !== callNumber + 1) {
			return;
		}
		await this._onEnterSequencer.queue(() => this.runOnEnter(getWorkMode('chat')));
	}

	/**
	 * Puts every view in its work modes place. The first time, it saves the
	 * placement from before, so turning work modes off can bring it back.
	 */
	private async placeViews(): Promise<void> {
		try {
			const registry = this._arrangementService.getRegistry();
			const fixed = buildWorkModesArrangement(registry, POSITRON_PLOTS_CONTAINER_ID);
			if (!this.readPreviousArrangement()) {
				// Another window that started at the same time may have placed
				// the views already. Then the capture is the fixed placement,
				// not the user's own, so it is not saved.
				const captured = this._arrangementService.capture();
				if (!arrangementsEqual(captured, fixed, registry)) {
					// The capture runs with Plots in its own view group, which
					// exists only with work modes on. With them off, Plots is
					// the last view in Session, so save it there.
					const toSave = mergeViewGroupInto(captured, POSITRON_PLOTS_CONTAINER_ID, POSITRON_SESSION_CONTAINER_ID);
					this._storageService.store(PREVIOUS_ARRANGEMENT_STORAGE_KEY, JSON.stringify(toSave), StorageScope.PROFILE, StorageTarget.MACHINE);
				}
			}
			await this._viewDescriptorService.positronAllowMoves(() => this._arrangementService.apply(fixed));
		} catch (error) {
			this._logService.error('[work modes] Could not place the views.', error);
		}
	}

	/** With work modes off, reopens the bottom panel if it was open before work modes hid it, once. */
	private async restoreBottomPanelAtStartup(): Promise<void> {
		const wasOpen = this._storageService.get(PANEL_WAS_OPEN_STORAGE_KEY, StorageScope.WORKSPACE);
		if (wasOpen === undefined) {
			return;
		}
		await this._layoutService.whenRestored;
		if (wasOpen === 'true' && !this._layoutService.isVisible(Parts.PANEL_PART)) {
			this._layoutService.setPartHidden(false, Parts.PANEL_PART);
		}
		this._storageService.remove(PANEL_WAS_OPEN_STORAGE_KEY, StorageScope.WORKSPACE);
	}

	/** With work modes off, brings back the placement saved at the first run, once. */
	private async restorePreviousArrangementAtStartup(): Promise<void> {
		await this._extensionService.whenInstalledExtensionsRegistered();
		await this._placementSequencer.queue(() => this.restorePreviousArrangement());
	}

	private async restorePreviousArrangement(): Promise<void> {
		const previous = this.readPreviousArrangement();
		if (!previous) {
			return;
		}
		try {
			await this._arrangementService.apply(previous);
			this._storageService.remove(PREVIOUS_ARRANGEMENT_STORAGE_KEY, StorageScope.PROFILE);
		} catch (error) {
			this._logService.error('[work modes] Could not restore the view placement from before work modes.', error);
		}
	}

	/** Reads the saved placement. A value that cannot be read is logged and ignored. */
	private readPreviousArrangement(): ViewArrangement | undefined {
		const value = this._storageService.get(PREVIOUS_ARRANGEMENT_STORAGE_KEY, StorageScope.PROFILE);
		const arrangement = parseArrangement(value);
		if (value && !arrangement) {
			this._logService.warn('[work modes] Ignoring a saved view placement that cannot be read.');
		}
		return arrangement;
	}

	/**
	 * A profile switch changes the saved placement in place and restarts the
	 * extension hosts. Once extensions register again, place the views for
	 * the new profile, or restore its old placement with work modes off.
	 */
	private async onDidChangeProfile(): Promise<void> {
		await Event.toPromise(this._extensionService.onDidRegisterExtensions, this._store);
		await this._placementSequencer.queue(() => this.enabled ? this.placeViews() : this.restorePreviousArrangement());
	}

	/** Opens Posit Assistant when AI features turn on while Chat is current. */
	private onDidChangeChatAvailability(): void {
		const wasAvailable = this._chatAvailable;
		this._chatAvailable = isChatAvailable(this._configurationService);
		if (!wasAvailable && this._chatAvailable && this._current === 'chat') {
			this._onEnterSequencer.queue(() => this.runOnEnter(getWorkMode('chat')));
		}
	}

	/**
	 * Opens the right column if it has a tab to show, or closes it. Bound to
	 * Cmd+J in place of Toggle Panel, since work modes have no bottom panel.
	 */
	toggleRightColumn(): void {
		if (this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
			const container = this._layoutService.getContainer(mainWindow, Parts.AUXILIARYBAR_PART);
			const hadFocus = !!container && isAncestorOfActiveElement(container);
			this._layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			if (hadFocus) {
				this.focusEditorOrSidebar();
			}
			return;
		}
		if (this._paneCompositePartService.getVisiblePaneCompositeIds(ViewContainerLocation.AuxiliaryBar).length === 0) {
			status(localize('positron.workModes.noViewsToShow', "No views to show"));
			return;
		}
		this._layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		this._paneCompositePartService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)?.focus();
	}

	/** Hides the bottom panel if it is showing. */
	private hideBottomPanel(): void {
		if (this._layoutService.isVisible(Parts.PANEL_PART)) {
			this._layoutService.setPartHidden(true, Parts.PANEL_PART);
		}
	}

	/**
	 * Something showed the bottom panel. Hide it again, and put focus back on
	 * the element that had it, since hiding the panel moves focus to the editor.
	 */
	private onDidShowBottomPanel(): void {
		const focusedBefore = getActiveElement();
		// Hide it outside the layout's own show call.
		queueMicrotask(() => {
			this.hideBottomPanel();
			if (isStillOnScreen(focusedBefore) && getActiveElement() !== focusedBefore) {
				focusedBefore.focus();
			}
		});
	}

	/**
	 * Moves view groups that land in the bottom panel after startup to the
	 * right column. Comments registers on first use, and an extension the user
	 * installs can add a panel view group.
	 */
	private watchForBottomPanelViewGroups(): void {
		this._register(this._viewDescriptorService.onDidChangeViewContainers(({ added }) => {
			for (const { container, location } of added) {
				if (location === ViewContainerLocation.Panel) {
					this.moveToRightColumn(container);
				}
			}
		}));
		this._register(this._viewDescriptorService.onDidChangeContainerLocation(({ viewContainer, to }) => {
			if (to === ViewContainerLocation.Panel) {
				this.moveToRightColumn(viewContainer);
			}
		}));
	}

	/** Moves a view group to the right column. */
	private moveToRightColumn(container: ViewContainer): void {
		try {
			this._viewDescriptorService.positronAllowMoves(() =>
				this._viewDescriptorService.moveViewContainerToLocation(container, ViewContainerLocation.AuxiliaryBar, undefined, 'positronWorkModes'));
		} catch (error) {
			this._logService.error(`[work modes] Could not move ${container.id} to the right column.`, error);
		}
	}

	/** Shows the mode's view group in the left column, opening the column if it is closed. */
	private async openSidebarContainer(mode: WorkModeDefinition): Promise<void> {
		try {
			const opened = await this._paneCompositePartService.openPaneComposite(mode.sidebarContainer, ViewContainerLocation.Sidebar, false);
			if (!opened) {
				this._logService.warn(`[work modes] The view group ${mode.sidebarContainer} for mode ${mode.id} is not registered.`);
			}
		} catch (error) {
			this._logService.error(`[work modes] Could not open the view group ${mode.sidebarContainer} for mode ${mode.id}.`, error);
		}
	}

	/** Runs a mode's `onEnter`, logging failures. The mode's empty state covers a failure. */
	private async runOnEnter(mode: WorkModeDefinition): Promise<void> {
		if (!mode.onEnter) {
			return;
		}
		try {
			await this._instantiationService.invokeFunction(accessor => mode.onEnter!(accessor));
		} catch (error) {
			this._logService.error(`[work modes] Entering mode ${mode.id} failed.`, error);
		}
	}

	/**
	 * Keeps focus where it was if that element is still on screen. Otherwise
	 * moves it to the active editor, or else to the left column's view.
	 */
	private restoreFocus(focusedBefore: Element | null): void {
		if (isStillOnScreen(focusedBefore)) {
			if (getActiveElement() !== focusedBefore) {
				focusedBefore.focus();
			}
			return;
		}
		this.focusEditorOrSidebar();
	}

	/** Focuses the active editor, or else the left column's view. */
	private focusEditorOrSidebar(): void {
		const activeEditor = this._editorService.activeEditorPane;
		if (activeEditor) {
			activeEditor.focus();
			return;
		}
		this._paneCompositePartService.getActivePaneComposite(ViewContainerLocation.Sidebar)?.focus();
	}
}

/** Whether an element can still take focus: it is in the page and visible. */
function isStillOnScreen(element: Element | null): element is HTMLElement {
	return isHTMLElement(element)
		&& element !== element.ownerDocument.body
		&& element.isConnected
		&& (typeof element.checkVisibility !== 'function' || element.checkVisibility());
}
