/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Sequencer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { IPositronPlotsService, PlotsDisplayLocation, POSITRON_PLOTS_LOCATION_CONTEXT, POSITRON_PLOTS_VIEW_ID } from '../../../services/positronPlots/common/positronPlots.js';
import { PositronConsoleInstanceCountContext } from '../../../common/contextkeys.js';
import { POSITRON_CONSOLE_VIEW_ID } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronTabFilterService, pickShownViewContainer } from '../../../services/positronTabFilter/common/positronTabFilter.js';
import { getWorkMode, IPositronWorkModeService } from '../../../services/positronWorkModes/common/workModes.js';
import { POSITRON_HELP_HAS_CONTENT, POSITRON_PLOTS_HAS_PLOTS } from '../../../services/positronWorkModes/common/workModesContentKeys.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IPositronHelpService, POSITRON_HELP_VIEW_ID } from '../../positronHelp/browser/positronHelpService.js';
import { isHelpTopic } from '../../positronWorkModes/browser/workModesContentKeys.js';
import { POSITRON_VIEWER_HAS_CONTENT } from '../../positronPreview/browser/positronPreviewActions.js';
import { IPositronPreviewService, POSITRON_PREVIEW_VIEW_ID } from '../../positronPreview/browser/positronPreviewSevice.js';
import { POSITRON_PACKAGES_HAS_ACTIVE_SESSION } from '../../positronPackages/browser/positronPackagesContextKeys.js';
import { POSITRON_VARIABLES_VIEW_ID } from '../../positronVariables/browser/positronVariables.contribution.js';
import { IAllowedViewGroup, nextFrontViewGroup, nextShownSet, ShownSetEvent } from '../common/rightColumnShownSet.js';

/** The rule that says whether a view has something to show, by view id. */
const CONTENT_RULES: ReadonlyMap<string, ContextKeyExpression> = new Map([
	[POSITRON_PLOTS_VIEW_ID, ContextKeyExpr.and(POSITRON_PLOTS_HAS_PLOTS, POSITRON_PLOTS_LOCATION_CONTEXT.isEqualTo(PlotsDisplayLocation.MainWindow))!],
	[POSITRON_PREVIEW_VIEW_ID, POSITRON_VIEWER_HAS_CONTENT],
	[POSITRON_HELP_VIEW_ID, POSITRON_HELP_HAS_CONTENT],
	[POSITRON_CONSOLE_VIEW_ID, ContextKeyExpr.greater(PositronConsoleInstanceCountContext.key, 0)],
	[POSITRON_VARIABLES_VIEW_ID, POSITRON_PACKAGES_HAS_ACTIVE_SESSION],
]);

export const IPositronRightColumnService = createDecorator<IPositronRightColumnService>('positronRightColumnService');

/**
 * Decides which tabs show in the right column while work modes are on, and
 * keeps the column open only while it has a tab to show.
 */
export interface IPositronRightColumnService {
	readonly _serviceBrand: undefined;

	/** The view groups whose tabs show, in tab order. */
	readonly shown: readonly string[];

	/**
	 * Hides the tab in front of the right column. The next shown tab comes to
	 * front, or the column closes if none is left. If focus was in the column,
	 * it moves to the next tab's view, else to the editor.
	 */
	hideFrontView(): Promise<void>;
}

/** How to move focus when the tab in front hides. */
type FrontFocus = 'nextTab' | 'editor';

/** Keeps the right column's shown tabs in step with the mode and the views' content. */
export class PositronRightColumnService extends Disposable implements IPositronRightColumnService {
	declare readonly _serviceBrand: undefined;

	/** The mode's allowed view groups that were in the right column when the mode was entered. */
	private _resolvedAllowed: ReadonlySet<string> = new Set();

	/** The view groups whose tabs show. The filter catches up after each sync. */
	private _shown: ReadonlySet<string> = new Set();

	/** Whether the layout has restored. Until then, the layout decides whether the column is open. */
	private _restored = false;

	/** Runs syncs one at a time, since each may wait for a view group to open. */
	private readonly _syncSequencer = new Sequencer();

	constructor(
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IEditorService private readonly _editorService: IEditorService,
		@ILogService private readonly _logService: ILogService,
		@IPaneCompositePartService private readonly _paneCompositePartService: IPaneCompositePartService,
		@IPositronHelpService helpService: IPositronHelpService,
		@IPositronPlotsService private readonly _plotsService: IPositronPlotsService,
		@IPositronPreviewService previewService: IPositronPreviewService,
		@IPositronTabFilterService private readonly _tabFilterService: IPositronTabFilterService,
		@IPositronWorkModeService private readonly _workModeService: IPositronWorkModeService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IViewsService viewsService: IViewsService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
	) {
		super();

		if (!this._tabFilterService.enabled) {
			return;
		}

		// Build the set before the layout restores, so the restore can only
		// open a view group the mode shows.
		this.enterMode();

		this._register(this._workModeService.onDidChangeMode(() => this.enterMode()));

		this._register(viewsService.onDidChangeViewContainerVisibility(({ id, visible, location }) => {
			if (visible && location === ViewContainerLocation.AuxiliaryBar) {
				this.apply({ type: 'opened', id });
			}
		}));

		const contentKeys = new Set([...CONTENT_RULES.values()].flatMap(rule => rule.keys()));
		this._register(this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(contentKeys)) {
				this.onDidChangeContentKeys(keys => e.affectsSome(keys));
			}
		}));

		// A new plot, help topic, or preview shows its tab in any mode. The
		// content key alone misses a second plot, since it is already true.
		this._register(this._plotsService.onDidEmitPlot(() => {
			if (this._plotsService.displayLocation === PlotsDisplayLocation.MainWindow) {
				this.applyNewContent(POSITRON_PLOTS_VIEW_ID);
			}
		}));
		this._register(helpService.onDidChangeCurrentHelpEntry(entry => {
			if (isHelpTopic(entry)) {
				this.applyNewContent(POSITRON_HELP_VIEW_ID);
			}
		}));
		this._register(previewService.onDidChangeActivePreviewWebview(() => {
			if (previewService.activePreviewWebview) {
				this.applyNewContent(POSITRON_PREVIEW_VIEW_ID);
			}
		}));

		// A view group can register or move into the right column after the
		// mode was entered, like Terminal. Show it if the mode allows it.
		this._register(this._viewDescriptorService.onDidChangeViewContainers(() => this.addLateViewGroups()));
		this._register(this._viewDescriptorService.onDidChangeContainerLocation(() => this.addLateViewGroups()));

		// Something opened the column with no tab to show, like Cmd+J or the
		// title bar toggle. Close it again and say why. This is the only place
		// that handles an empty right column.
		this._register(this._layoutService.onDidChangePartVisibility(({ partId, visible }) => {
			if (partId === Parts.AUXILIARYBAR_PART && visible && this._restored && this._shown.size === 0) {
				queueMicrotask(() => {
					if (this._shown.size === 0 && this.isColumnOpen()) {
						this._layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
						status(localize('positron.workModes.noViewsToShow', "No views to show"));
					}
				});
			}
		}));

		this.whenRestored();
	}

	/**
	 * Once the layout has restored, closes a column that restored with no tab
	 * to show. From then on, a tab that joins the set opens the column.
	 */
	private async whenRestored(): Promise<void> {
		await this._layoutService.whenRestored;
		await this._syncSequencer.queue(async () => {
			if (this._shown.size === 0 && this.isColumnOpen()) {
				this._layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			}
		});
		this._restored = true;
	}

	get shown(): readonly string[] {
		return this.inTabOrder(this._shown);
	}

	hideFrontView(): Promise<void> {
		const front = this.frontViewGroup();
		if (!this._tabFilterService.enabled || !front) {
			return Promise.resolve();
		}
		return this.apply({ type: 'hidden', id: front }, 'nextTab');
	}

	/** Replaces the set with what the current mode allows. */
	private enterMode(): void {
		const allowed = this.allowedViewGroups();
		this._resolvedAllowed = new Set(allowed.map(({ id }) => id));
		this.apply({ type: 'enterMode', allowed }, 'editor');
	}

	/** Adds allowed view groups that reached the right column after the mode was entered. */
	private addLateViewGroups(): void {
		const allowed = this.allowedViewGroups();
		const late = allowed.filter(({ id }) => !this._resolvedAllowed.has(id));
		this._resolvedAllowed = new Set(allowed.map(({ id }) => id));
		for (const { id, hasContent } of late) {
			if (hasContent !== false) {
				this.apply({ type: 'contentAdded', id, allowed: true });
			}
		}
	}

	/** Handles content keys that changed. A rule that turns false removes its tab unless it is in front. */
	private onDidChangeContentKeys(affects: (keys: ReadonlySet<string>) => boolean): void {
		const allowed = new Set(this.allowedViewGroups().map(({ id }) => id));
		const front = this.frontViewGroup();
		for (const [viewId, rule] of CONTENT_RULES) {
			if (!affects(new Set(rule.keys()))) {
				continue;
			}
			const id = this.viewGroupOf(viewId);
			if (!id) {
				continue;
			}
			if (this._contextKeyService.contextMatchesRules(rule)) {
				this.apply({ type: 'contentAdded', id, allowed: allowed.has(id) });
			} else {
				this.apply({ type: 'contentRemoved', id, inFront: id === front });
			}
		}
	}

	private applyNewContent(viewId: string): void {
		const id = this.viewGroupOf(viewId);
		if (id) {
			this.apply({ type: 'newContent', id });
		}
	}

	/** Updates the set, then brings the right column in step with it. */
	private apply(event: ShownSetEvent, frontFocus: FrontFocus = 'editor'): Promise<void> {
		const next = nextShownSet(this._shown, event);
		if (next === this._shown) {
			return Promise.resolve();
		}
		this._shown = next;
		return this.sync(frontFocus);
	}

	/**
	 * Brings the right column in step with the set:
	 * - If the tab in front is leaving the set, opens the next tab first.
	 *   Hiding the front tab first would let the tab row open a view group of
	 *   its own choosing.
	 * - Shows and hides tabs to match the set.
	 * - Opens the column, without focus, when a tab joins the set.
	 * - Closes the column when the set is empty.
	 */
	private sync(frontFocus: FrontFocus = 'editor'): Promise<void> {
		return this._syncSequencer.queue(async () => {
			const hadFocus = this._layoutService.hasFocus(Parts.AUXILIARYBAR_PART);
			const front = this.frontViewGroup();
			let closed = false;
			if (front && !this._shown.has(front)) {
				const nextFront = nextFrontViewGroup(front, this.inTabOrder(new Set([...this._shown, front])));
				const opened = nextFront && await this.openViewGroup(nextFront, hadFocus && frontFocus === 'nextTab');
				if (!opened) {
					this.closeColumn(hadFocus);
					closed = true;
				} else if (hadFocus && frontFocus === 'editor') {
					this.focusEditorOrSidebar();
				}
			}

			const before = this._tabFilterService.shown;
			const shown = this.inTabOrder(this._shown);
			this._tabFilterService.setShown(shown);

			const added = shown.filter(id => !before.includes(id));
			if (this._restored && !closed && added.length > 0 && !this.isColumnOpen()) {
				// One new tab comes to front. After a mode switch, the tab that
				// was last in front comes back if the mode shows it.
				const candidate = added.length === 1 ? added[0] : this._paneCompositePartService.getLastActivePaneCompositeId(ViewContainerLocation.AuxiliaryBar);
				const toOpen = pickShownViewContainer(candidate, shown);
				if (toOpen) {
					await this.openViewGroup(toOpen, false);
				}
			}

			if (this._restored && this._shown.size === 0 && !closed && this.isColumnOpen()) {
				this.closeColumn(hadFocus);
			}
		});
	}

	/** Closes the right column. If focus was in it, moves focus to the editor. */
	private closeColumn(hadFocus: boolean): void {
		this._layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
		status(localize('positron.workModes.rightColumnClosed', "Right column closed"));
		if (hadFocus) {
			this.focusEditorOrSidebar();
		}
	}

	private isColumnOpen(): boolean {
		return this._layoutService.isVisible(Parts.AUXILIARYBAR_PART);
	}

	/** Opens a right column view group. Returns false if it is gone. */
	private async openViewGroup(id: string, focus: boolean): Promise<boolean> {
		try {
			const opened = await this._paneCompositePartService.openPaneComposite(id, ViewContainerLocation.AuxiliaryBar, focus);
			if (opened) {
				return true;
			}
		} catch (error) {
			this._logService.error(`[work modes] Could not open the view group ${id}.`, error);
		}
		this._shown = nextShownSet(this._shown, { type: 'hidden', id });
		return false;
	}

	/** The view groups the current mode allows, with whether each has content. */
	private allowedViewGroups(): IAllowedViewGroup[] {
		const allowed: IAllowedViewGroup[] = [];
		for (const viewId of getWorkMode(this._workModeService.current).rightColumnViews) {
			const id = this.viewGroupOf(viewId);
			if (!id) {
				continue;
			}
			const rule = CONTENT_RULES.get(viewId);
			allowed.push({ id, hasContent: rule ? this._contextKeyService.contextMatchesRules(rule) : undefined });
		}
		return allowed;
	}

	/** The right column view group that holds a view, if the view is in the right column. */
	private viewGroupOf(viewId: string): string | undefined {
		const viewContainer = this._viewDescriptorService.getViewContainerByViewId(viewId);
		if (!viewContainer || this._viewDescriptorService.getViewContainerLocation(viewContainer) !== ViewContainerLocation.AuxiliaryBar) {
			return undefined;
		}
		return viewContainer.id;
	}

	/** The view group in front of the right column, if the column is open. */
	private frontViewGroup(): string | undefined {
		return this._paneCompositePartService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)?.getId();
	}

	/** Sorts view group ids in the right column's tab order. Ids not in the column come last. */
	private inTabOrder(ids: ReadonlySet<string>): string[] {
		const order = this._viewDescriptorService.getViewContainersByLocation(ViewContainerLocation.AuxiliaryBar).map(({ id }) => id);
		const rank = (id: string) => {
			const index = order.indexOf(id);
			return index === -1 ? order.length : index;
		};
		return [...ids].sort((a, b) => rank(a) - rank(b));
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
