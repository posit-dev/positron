/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { ReactElement } from 'react';

// Other dependencies.
import * as DOM from '../../../base/browser/dom.js';
import { Emitter } from '../../../base/common/event.js';
import { MutableDisposable } from '../../../base/common/lifecycle.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { IEditorOptions } from '../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { IEditorOpenContext } from '../../common/editor.js';
import { EditorInput } from '../../common/editor/editorInput.js';
import { EditorPane } from '../parts/editor/editorPane.js';
import { IEditorGroup } from '../../services/editor/common/editorGroupsService.js';
import { IReactComponentContainer, ISize, PositronReactRenderer } from '../../../base/browser/positronReactRenderer.js';

/**
 * PositronReactSetupPagePane class.
 * The base editor pane for a setup page whose content is a React component. The pane is the
 * component's IReactComponentContainer, the same way a Positron view pane is, so a component written
 * for a side bar view can be hosted in an editor tab unchanged. It reports the tab's size, whether the
 * tab is showing, and when the tab takes focus.
 */
export abstract class PositronReactSetupPagePane extends EditorPane implements IReactComponentContainer {
	//#region Private Properties

	private readonly _onSizeChangedEmitter = this._register(new Emitter<ISize>());
	private readonly _onVisibilityChangedEmitter = this._register(new Emitter<boolean>());
	private readonly _onSaveScrollPositionEmitter = this._register(new Emitter<void>());
	private readonly _onRestoreScrollPositionEmitter = this._register(new Emitter<void>());

	// When focus is asked for before the component has subscribed, as on the first open, the
	// request is kept and delivered when the component subscribes.
	private readonly _onFocusedEmitter = this._register(new Emitter<void>({
		onDidAddFirstListener: () => {
			if (this._focusWhenSubscribed) {
				this._focusWhenSubscribed = false;
				queueMicrotask(() => this._onFocusedEmitter.fire());
			}
		}
	}));

	/**
	 * Whether focus was asked for before the component subscribed to onFocused.
	 */
	private _focusWhenSubscribed = false;

	/**
	 * The container element the React component is rendered into.
	 */
	private readonly _container: HTMLElement;

	/**
	 * The React renderer. It is created when an input is set and disposed when the input is
	 * cleared, so the page unmounts when its tab closes.
	 */
	private readonly _reactRenderer = this._register(new MutableDisposable<PositronReactRenderer>());

	private _width = 0;
	private _height = 0;

	//#endregion Private Properties

	//#region IReactComponentContainer Implementation

	readonly onSizeChanged = this._onSizeChangedEmitter.event;
	readonly onVisibilityChanged = this._onVisibilityChangedEmitter.event;
	readonly onSaveScrollPosition = this._onSaveScrollPositionEmitter.event;
	readonly onRestoreScrollPosition = this._onRestoreScrollPositionEmitter.event;
	readonly onFocused = this._onFocusedEmitter.event;

	get width() {
		return this._width;
	}

	get height() {
		return this._height;
	}

	get containerVisible() {
		return this.isVisible();
	}

	takeFocus() {
		this.focus();
	}

	//#endregion IReactComponentContainer Implementation

	//#region Constructor

	/**
	 * Constructor.
	 * @param id The editor pane's id.
	 * @param className The class name of the element the component renders into.
	 * @param group The editor group this pane belongs to.
	 * @param telemetryService The telemetry service.
	 * @param themeService The theme service.
	 * @param storageService The storage service.
	 */
	constructor(
		id: string,
		className: string,
		group: IEditorGroup,
		telemetryService: ITelemetryService,
		themeService: IThemeService,
		storageService: IStorageService,
	) {
		super(id, group, telemetryService, themeService, storageService);
		// Focusable but out of the tab order, so focusing the tab always lands on the page, even when
		// the page has nothing of its own to focus, such as an empty tree.
		this._container = DOM.$(`.${className}`);
		this._container.tabIndex = -1;

		// When the element holding focus inside the page is removed, focus falls to the document
		// body and keyboard input goes nowhere. The page takes focus back instead. This happens on
		// the first open of a page whose tree loads empty: the tree's grid takes focus, then is
		// replaced by the empty state.
		this._register(DOM.addDisposableListener(this._container, DOM.EventType.FOCUS_OUT, e => {
			const target = e.target;
			if (e.relatedTarget || !DOM.isHTMLElement(target) || target === this._container) {
				return;
			}
			// The element is still attached while its focusout runs, so check after it is removed.
			queueMicrotask(() => {
				const targetDocument = DOM.getWindow(this._container).document;
				if (!target.isConnected && this._container.isConnected && this.isVisible() &&
					(!targetDocument.activeElement || targetDocument.activeElement === targetDocument.body)) {
					this._container.focus();
				}
			});
		}));
	}

	//#endregion Constructor

	//#region Protected Methods

	/**
	 * Renders the page's content.
	 */
	protected abstract renderPage(): ReactElement;

	/**
	 * Called each time the tab starts showing.
	 */
	protected onDidShow(): void { }

	//#endregion Protected Methods

	//#region EditorPane Overrides

	protected override createEditor(parent: HTMLElement): void {
		parent.appendChild(this._container);
	}

	override async setInput(
		input: EditorInput,
		options: IEditorOptions | undefined,
		context: IEditorOpenContext,
		token: CancellationToken,
	): Promise<void> {
		await super.setInput(input, options, context, token);

		// A page's input holds no state, so the component is rendered once and kept until the
		// input is cleared. Keeping it mounted is what keeps the page's own state, such as a tree's
		// expanded rows, while the tab is hidden behind another one.
		if (!this._reactRenderer.value) {
			this._reactRenderer.value = new PositronReactRenderer(this._container);
			this._reactRenderer.value.render(this.renderPage());
		}
	}

	override clearInput(): void {
		// The tab closed. The editor keeps this pane for the next time the page opens, so unmount
		// the page now. A page left mounted would keep its listeners and take reveals meant for
		// the next one.
		this._reactRenderer.clear();
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			this._onRestoreScrollPositionEmitter.fire();
			this.onDidShow();
		} else {
			this._onSaveScrollPositionEmitter.fire();
		}
		this._onVisibilityChangedEmitter.fire(visible);
	}

	override focus(): void {
		super.focus();
		// The page takes focus first. The component then moves it inside, when it has somewhere to
		// put it.
		this._container.focus();
		if (this._onFocusedEmitter.hasListeners()) {
			this._onFocusedEmitter.fire();
		} else {
			this._focusWhenSubscribed = true;
		}
	}

	override layout(dimension: DOM.Dimension): void {
		DOM.size(this._container, dimension.width, dimension.height);
		this._width = dimension.width;
		this._height = dimension.height;
		this._onSizeChangedEmitter.fire({ width: dimension.width, height: dimension.height });
	}

	//#endregion EditorPane Overrides
}
