/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';

type PanelLayout = Pick<IWorkbenchLayoutService, 'isVisible' | 'getSize' | 'setPartHidden' | 'onDidChangePartVisibility' | 'getPanelPosition' | 'isPanelMinimized'>;
type PanelViews = Pick<IPaneCompositePartService, 'openPaneComposite' | 'getLastActivePaneCompositeId'>;

/**
 * Hides the panel while a walkthrough shows in the stacked layout, and shows it again afterwards.
 */
export class WalkthroughPanel extends Disposable {
	// 'released' means the panel came back by other means, so it is left alone.
	private state: 'untouched' | 'hidden' | 'released' = 'untouched';

	constructor(private readonly layoutService: PanelLayout, private readonly paneCompositeService: PanelViews) {
		super();
		this._register(this.layoutService.onDidChangePartVisibility(e => {
			if (e.partId === Parts.PANEL_PART && e.visible && this.state === 'hidden') {
				this.state = 'released';
			}
		}));
	}

	/**
	 * @returns true when this call hid the panel.
	 */
	update(showingWalkthrough: boolean, stackedLayout: boolean, targetWindow: Window): boolean {
		if (showingWalkthrough && stackedLayout) {
			// Before the editor part has its size, the grid would remember a full-height panel.
			// The panel is in the main window only, so a walkthrough in another window gains nothing.
			const editorLaidOut = targetWindow === mainWindow && this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow) && this.layoutService.getSize(Parts.EDITOR_PART).height > 0;
			// Only a bottom panel gives height. Hiding a side panel changes the editor width, which decides the layout.
			const panelTakesHeight = this.layoutService.isVisible(Parts.PANEL_PART) && this.layoutService.getPanelPosition() === Position.BOTTOM && !this.layoutService.isPanelMinimized();
			if (this.state === 'untouched' && editorLaidOut && panelTakesHeight) {
				this.state = 'hidden';
				this.layoutService.setPartHidden(true, Parts.PANEL_PART);
				return true;
			}
			return false;
		}
		if (showingWalkthrough && this.state !== 'hidden') {
			return false;
		}
		const restore = this.state === 'hidden' && !this.layoutService.isVisible(Parts.PANEL_PART);
		this.state = 'untouched';
		if (restore) {
			this.showPanel();
		}
		return false;
	}

	/**
	 * Shows the panel again before the window closes. The layout saves the hidden panel, but this state is not saved.
	 */
	showBeforeShutdown() {
		if (this.state === 'hidden' && !this.layoutService.isVisible(Parts.PANEL_PART)) {
			this.layoutService.setPartHidden(false, Parts.PANEL_PART);
		}
		this.state = 'untouched';
	}

	private async showPanel() {
		// setPartHidden(false) moves focus into the panel. Opening the panel's view without focus also shows the part.
		const lastView = this.paneCompositeService.getLastActivePaneCompositeId(ViewContainerLocation.Panel);
		try {
			if (lastView) {
				await this.paneCompositeService.openPaneComposite(lastView, ViewContainerLocation.Panel, false);
			}
		} catch {
			// The layout shows the panel below.
		}
		if (this.state !== 'hidden' && !this.layoutService.isVisible(Parts.PANEL_PART)) {
			this.layoutService.setPartHidden(false, Parts.PANEL_PART);
		}
	}
}
