/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Other dependencies.
import * as DOM from '../../../../base/browser/dom.js';
import { IReactComponentContainer, ISize, PositronReactRenderer } from '../../../../base/browser/positronReactRenderer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { EditorActivation, IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { PositronPlotsContextProvider } from '../../positronPlots/browser/positronPlotsContext.js';
import { EditorPlotsContainer } from './editorPlotsContainer.js';
import { PositronPlotsEditorInput } from './positronPlotsEditorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { createSuggestedFileNameForPlot, IPositronPlotClient, IPositronPlotsService, isZoomablePlotClient, ZoomLevel } from '../../../services/positronPlots/common/positronPlots.js';
import { PlotClientInstance } from '../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { DEFAULT_PLOT_SCALE } from '../../../services/positronPlots/common/plotScale.js';

/** True when the plot editor shows a plot the kernel can redraw at a new size. */
export const POSITRON_PLOTS_EDITOR_DYNAMIC_PLOT = new RawContextKey<boolean>('positronPlotsEditorDynamicPlot', false);

/** The scale of the plot in the plot editor, for its Scale menu. */
export const POSITRON_PLOTS_EDITOR_SCALE = new RawContextKey<number>('positronPlotsEditorScale', DEFAULT_PLOT_SCALE);

/** True when the scale applies to the plot in the plot editor: it doesn't at the intrinsic size. */
export const POSITRON_PLOTS_EDITOR_SCALE_APPLIES = new RawContextKey<boolean>('positronPlotsEditorScaleApplies', false);

export interface IPositronPlotsEditorOptions extends IEditorOptions {
}

export interface IPositronPlotsEditor {
	get identifier(): string | undefined;
}

export class PositronPlotsEditor extends EditorPane implements IPositronPlotsEditor, IReactComponentContainer {
	private readonly _container: HTMLElement;

	private _reactRenderer?: PositronReactRenderer;

	private _width = 0;

	private _height = 0;

	private _identifier?: string;

	private readonly _onSizeChangedEmitter = this._register(new Emitter<ISize>());

	private readonly _onVisibilityChangedEmitter = this._register(new Emitter<boolean>());

	private readonly _onSaveScrollPositionEmitter = this._register(new Emitter<void>());

	private readonly _onRestoreScrollPositionEmitter = this._register(new Emitter<void>());

	private readonly _onFocusedEmitter = this._register(new Emitter<void>());
	private _plotClient: IPositronPlotClient | undefined;
	private _zoomContextKey: IContextKey<string>;
	private _dynamicPlotContextKey: IContextKey<boolean>;
	private _scaleContextKey: IContextKey<number>;
	private _scaleAppliesContextKey: IContextKey<boolean>;
	// Keeps the scale context keys in step with the current input's plot.
	private readonly _scaleListeners = this._register(new MutableDisposable<DisposableStore>());

	get identifier(): string | undefined {
		return this._identifier;
	}

	get width() {
		return this._width;
	}

	get height() {
		return this._height;
	}

	get containerVisible() {
		return this.isVisible();
	}

	takeFocus(): void {
		if (this.input) {
			this._group.openEditor(this.input, { activation: EditorActivation.ACTIVATE });
		}
		this.focus();
	}

	readonly onSizeChanged = this._onSizeChangedEmitter.event;

	readonly onVisibilityChanged: Event<boolean> = this._onVisibilityChangedEmitter.event;

	readonly onSaveScrollPosition: Event<void> = this._onSaveScrollPositionEmitter.event;

	readonly onRestoreScrollPosition: Event<void> = this._onRestoreScrollPositionEmitter.event;

	readonly onFocused: Event<void> = this._onFocusedEmitter.event;

	constructor(
		readonly _group: IEditorGroup,
		@IPositronPlotsService private readonly _positronPlotsService: IPositronPlotsService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IStorageService private readonly storageService: IStorageService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
	) {
		super(
			PositronPlotsEditorInput.EditorID,
			_group,
			telemetryService,
			themeService,
			storageService
		);

		this._container = DOM.$('.positron-plots-editor-container');
		this._container.onclick = () => this.takeFocus();
		this._zoomContextKey = this._contextKeyService.createKey('positronPlotsEditorZoomLevel', '');
		this._dynamicPlotContextKey = POSITRON_PLOTS_EDITOR_DYNAMIC_PLOT.bindTo(this._contextKeyService);
		this._scaleContextKey = POSITRON_PLOTS_EDITOR_SCALE.bindTo(this._contextKeyService);
		this._scaleAppliesContextKey = POSITRON_PLOTS_EDITOR_SCALE_APPLIES.bindTo(this._contextKeyService);
	}

	/**
	 * Keeps the scale context keys in step with a dynamic plot, for the editor's Scale menu.
	 */
	private trackScale(plotClient: IPositronPlotClient): void {
		if (!(plotClient instanceof PlotClientInstance)) {
			this._scaleListeners.clear();
			this._scaleContextKey.reset();
			this._scaleAppliesContextKey.reset();
			return;
		}
		const update = () => {
			this._scaleContextKey.set(plotClient.scale);
			this._scaleAppliesContextKey.set(plotClient.scaleApplies);
		};
		const listeners = new DisposableStore();
		listeners.add(plotClient.onDidChangeScale(update));
		listeners.add(plotClient.onDidChangeSizingPolicy(update));
		listeners.add(plotClient.onDidSetIntrinsicSize(update));
		this._scaleListeners.value = listeners;
		update();
	}

	private renderContainer(plotClient: IPositronPlotClient): void {
		if (!this._reactRenderer) {
			this._reactRenderer = new PositronReactRenderer(this._container);
		}

		this._reactRenderer.render(
			<PositronPlotsContextProvider>
				<EditorPlotsContainer
					height={this._height}
					plotClient={plotClient}
					positronPlotsService={this._positronPlotsService}
					width={this._width}
				/>
			</PositronPlotsContextProvider>
		);
	}

	private disposeReactRenderer(): void {
		this._reactRenderer?.dispose();
		this._reactRenderer = undefined;
	}

	protected override createEditor(parent: HTMLElement): void {
		parent.appendChild(this._container);
	}

	override async setInput(
		input: PositronPlotsEditorInput,
		options: IPositronPlotsEditorOptions,
		context: IEditorOpenContext,
		token: CancellationToken
	): Promise<void> {
		this._plotClient = this._positronPlotsService.getEditorInstance(input.resource.path);
		if (!this._plotClient) {
			throw new Error('Plot client not found');
		}

		await super.setInput(input, options, context, token);

		this._dynamicPlotContextKey.set(this._plotClient instanceof PlotClientInstance);
		this.trackScale(this._plotClient);

		input.setName(this._plotClient.metadata.name ?? this._plotClient.metadata.suggested_file_name ?? createSuggestedFileNameForPlot(this.storageService));

		if (isZoomablePlotClient(this._plotClient)) {
			this._register(this._plotClient.onDidChangeZoomLevel((zoomLevel: ZoomLevel) => {
				this._zoomContextKey.set(zoomLevel.toString());
			}));
			this._zoomContextKey.set(this._plotClient.metadata.zoom_level?.toString() ?? '');
		}

		this.renderContainer(this._plotClient);
		this._register(this.onSizeChanged((event: ISize) => {
			this._height = event.height;
			this._width = event.width;

			if (this._plotClient) {
				this.renderContainer(this._plotClient);
			}
		}));
	}

	override layout(dimension: DOM.Dimension): void {
		DOM.size(this._container, dimension.width, dimension.height);

		this._width = dimension.width;
		this._height = dimension.height;

		this._onSizeChangedEmitter.fire({
			width: this._width,
			height: this._height
		});
	}

	override dispose(): void {
		this.disposeReactRenderer();
		super.dispose();
	}

	override focus(): void {
		super.focus();
		this._container.focus();
	}
}

