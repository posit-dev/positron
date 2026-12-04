/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './positronDataExplorerEditor.css';

// Other dependencies.
import * as DOM from '../../../../base/browser/dom.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { EditorActivation, IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { PositronDataExplorer } from '../../../browser/positronDataExplorer/positronDataExplorer.js';
import { IReactComponentContainer, ISize, PositronReactRenderer } from '../../../../base/browser/positronReactRenderer.js';
import { PositronDataExplorerUri } from '../../../services/positronDataExplorer/common/positronDataExplorerUri.js';
import { IPositronDataExplorerService, PositronDataExplorerLayout } from '../../../services/positronDataExplorer/browser/interfaces/positronDataExplorerService.js';
import { PositronDataExplorerEditorInput } from './positronDataExplorerEditorInput.js';
import { PositronDataExplorerClosed, PositronDataExplorerClosedStatus } from '../../../browser/positronDataExplorer/components/dataExplorerClosed/positronDataExplorerClosed.js';
import { POSITRON_DATA_EXPLORER_FILE_HAS_HEADER_ROW, POSITRON_DATA_EXPLORER_HAS_IMPORTER, POSITRON_DATA_EXPLORER_IS_COLUMN_SORTING, POSITRON_DATA_EXPLORER_IS_CONVERT_TO_CODE_ENABLED, POSITRON_DATA_EXPLORER_IS_FILE_BACKED, POSITRON_DATA_EXPLORER_IS_PLAINTEXT, POSITRON_DATA_EXPLORER_IS_ROW_FILTERING, POSITRON_DATA_EXPLORER_IS_SEARCHING, POSITRON_DATA_EXPLORER_SUPPORTS_SEARCH, POSITRON_DATA_EXPLORER_IS_REFRESHING, POSITRON_DATA_EXPLORER_IS_XLSX, POSITRON_DATA_EXPLORER_LAYOUT, POSITRON_DATA_EXPLORER_SUPPORTS_REFRESH, POSITRON_DATA_EXPLORER_WIDTH_CLASS, POSITRON_DATA_EXPLORER_IS_DATA_GRID_SHOWN, POSITRON_DATA_EXPLORER_SUMMARY_CARDS_FOCUSED } from './positronDataExplorerContextKeys.js';
import { BackendState, SupportStatus } from '../../../services/languageRuntime/common/positronDataExplorerComm.js';
import { isGlobalSearchSupported, splitRowFilters } from '../../../services/positronDataExplorer/common/dataExplorerSearch.js';
import { PositronDataExplorerFocused } from '../../../common/contextkeys.js';
import { IPositronDataImporterRegistry } from '../../../services/positronDataExplorer/common/positronDataImporterRegistry.js';
import { isSessionVisibleFile } from '../../../services/positronDataExplorer/common/importDataFileUri.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { extname } from '../../../../base/common/resources.js';
import { DataExplorerWidthClass } from '../../../services/positronDataExplorer/common/dataExplorerWidthClass.js';

/**
 * IPositronDataExplorerEditorOptions interface.
 */
export interface IPositronDataExplorerEditorOptions extends IEditorOptions {
}

/**
 * IPositronDataExplorerEditor interface.
 */
export interface IPositronDataExplorerEditor {
	/**
	 * Gets the identifier.
	 */
	get identifier(): string | undefined;
}

/**
 * PositronDataExplorerEditor class.
 */
export class PositronDataExplorerEditor extends EditorPane implements IPositronDataExplorerEditor, IReactComponentContainer {
	//#region Private Properties

	/**
	 * Gets the container element.
	 */
	private readonly _positronDataExplorerContainer: HTMLElement;

	/**
	 * Gets or sets the PositronReactRenderer for the PositronDataExplorer component.
	 */
	private _positronReactRenderer?: PositronReactRenderer;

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
	 * Gets or sets the identifier.
	 */
	private _identifier?: string;

	/**
	 * Tracks whether this editor has marked its data explorer instance visible.
	 * Used to balance visibility calls when an instance is shared by multiple editors.
	 */
	private _hasMarkedInstanceVisible = false;

	/**
	 * Tracks whether setEditorVisible(false) has temporarily decremented the
	 * ref-count. Prevents double-decrement when clearInput also fires.
	 */
	private _editorHiddenByVisibility = false;

	/**
	 * Gets the is focused context key.
	 */
	private readonly _isFocusedContextKey: IContextKey<boolean>;

	/**
	 * Gets the layout context key.
	 */
	private readonly _layoutContextKey: IContextKey<PositronDataExplorerLayout>;

	/**
	 * Gets the width class context key.
	 */
	private readonly _widthClassContextKey: IContextKey<DataExplorerWidthClass>;

	/**
	 * Gets the is data grid shown context key.
	 */
	private readonly _isDataGridShownContextKey: IContextKey<boolean>;

	/**
	 * Gets the summary cards focused context key.
	 */
	private readonly _summaryCardsFocusedContextKey: IContextKey<boolean>;

	/**
	 * Gets the is column sorting context key.
	 */
	private readonly _isColumnSortingContextKey: IContextKey<boolean>;

	/**
	 * Gets the is plaintext editable context key.
	 */
	private readonly _isPlaintextContextKey: IContextKey<boolean>;

	/**
	 * Gets the is xlsx context key.
	 */
	private readonly _isXlsxContextKey: IContextKey<boolean>;

	/**
	 * Gets the is convert to code enabled context key.
	 */
	private readonly _isConvertToCodeEnabledContextKey: IContextKey<boolean>;

	/**
	 * Gets the is row filtering context key.
	 */
	private readonly _isRowFilteringContextKey: IContextKey<boolean>;

	/**
	 * Gets the is searching context key.
	 */
	private readonly _isSearchingContextKey: IContextKey<boolean>;

	/**
	 * Gets the supports search context key.
	 */
	private readonly _supportsSearchContextKey: IContextKey<boolean>;

	/**
	 * Gets the file has header row context key.
	 */
	private readonly _fileHasHeaderRowContextKey: IContextKey<boolean>;

	/**
	 * Gets the is file backed context key.
	 */
	private readonly _isFileBackedContextKey: IContextKey<boolean>;

	/**
	 * Gets the has importer context key.
	 */
	private readonly _hasImporterContextKey: IContextKey<boolean>;

	/**
	 * Gets the supports refresh context key.
	 */
	private readonly _supportsRefreshContextKey: IContextKey<boolean>;

	/**
	 * Gets the is refreshing context key.
	 */
	private readonly _isRefreshingContextKey: IContextKey<boolean>;

	/**
	 * The onSizeChanged event emitter.
	 */
	private readonly _onSizeChangedEmitter = this._register(new Emitter<ISize>());

	/**
	 * The onVisibilityChanged event emitter.
	 */
	private readonly _onVisibilityChangedEmitter = this._register(new Emitter<boolean>());

	/**
	 * The onSaveScrollPosition event emitter.
	 */
	private readonly _onSaveScrollPositionEmitter = this._register(new Emitter<void>());

	/**
	 * The onRestoreScrollPosition event emitter.
	 */
	private readonly _onRestoreScrollPositionEmitter = this._register(new Emitter<void>());

	/**
	 * The onFocused event emitter.
	 */
	private readonly _onFocusedEmitter = this._register(new Emitter<void>());

	//#endregion Private Properties

	//#region IPositronDataExplorerEditor

	/**
	 * Gets the identifier.
	 */
	get identifier(): string | undefined {
		return this._identifier;
	}

	//#endregion IPositronDataExplorerEditor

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
		return this.isVisible();
	}

	/**
	 * Directs the React component container to take focus.
	 */
	takeFocus() {
		this.focus();
	}

	/**
	 * Notifies the React component container when focus changes.
	 */
	focusChanged(focused: boolean) {
		this._isFocusedContextKey.set(focused);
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
	 * @param _group The editor group.
	 */
	constructor(
		readonly _group: IEditorGroup,
		@IPositronDataExplorerService private readonly _positronDataExplorerService: IPositronDataExplorerService,
		@IPositronDataImporterRegistry private readonly _importerRegistry: IPositronDataImporterRegistry,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IStorageService storageService: IStorageService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
	) {
		// Call the base class's constructor.
		super(
			PositronDataExplorerEditorInput.EditorID,
			_group,
			telemetryService,
			themeService,
			storageService
		);

		// Create the Positron data explorer container.
		this._positronDataExplorerContainer = DOM.$('.positron-data-explorer-container');

		// Create the context keys.
		this._isFocusedContextKey = PositronDataExplorerFocused.bindTo(
			this._group.scopedContextKeyService
		);
		this._layoutContextKey = POSITRON_DATA_EXPLORER_LAYOUT.bindTo(
			this._group.scopedContextKeyService
		);
		this._widthClassContextKey = POSITRON_DATA_EXPLORER_WIDTH_CLASS.bindTo(
			this._group.scopedContextKeyService
		);
		this._isDataGridShownContextKey = POSITRON_DATA_EXPLORER_IS_DATA_GRID_SHOWN.bindTo(
			this._group.scopedContextKeyService
		);
		this._summaryCardsFocusedContextKey = POSITRON_DATA_EXPLORER_SUMMARY_CARDS_FOCUSED.bindTo(
			this._group.scopedContextKeyService
		);
		this._isColumnSortingContextKey = POSITRON_DATA_EXPLORER_IS_COLUMN_SORTING.bindTo(
			this._group.scopedContextKeyService
		);
		this._isPlaintextContextKey = POSITRON_DATA_EXPLORER_IS_PLAINTEXT.bindTo(
			this._group.scopedContextKeyService
		);
		this._isXlsxContextKey = POSITRON_DATA_EXPLORER_IS_XLSX.bindTo(
			this._group.scopedContextKeyService
		);
		this._isConvertToCodeEnabledContextKey = POSITRON_DATA_EXPLORER_IS_CONVERT_TO_CODE_ENABLED.bindTo(
			this._group.scopedContextKeyService
		);
		this._isRowFilteringContextKey = POSITRON_DATA_EXPLORER_IS_ROW_FILTERING.bindTo(
			this._group.scopedContextKeyService
		);
		this._isSearchingContextKey = POSITRON_DATA_EXPLORER_IS_SEARCHING.bindTo(
			this._group.scopedContextKeyService
		);
		this._supportsSearchContextKey = POSITRON_DATA_EXPLORER_SUPPORTS_SEARCH.bindTo(
			this._group.scopedContextKeyService
		);
		this._fileHasHeaderRowContextKey = POSITRON_DATA_EXPLORER_FILE_HAS_HEADER_ROW.bindTo(
			this._group.scopedContextKeyService
		);
		this._isFileBackedContextKey = POSITRON_DATA_EXPLORER_IS_FILE_BACKED.bindTo(
			this._group.scopedContextKeyService
		);
		this._hasImporterContextKey = POSITRON_DATA_EXPLORER_HAS_IMPORTER.bindTo(
			this._group.scopedContextKeyService
		);
		this._supportsRefreshContextKey = POSITRON_DATA_EXPLORER_SUPPORTS_REFRESH.bindTo(
			this._group.scopedContextKeyService
		);
		this._isRefreshingContextKey = POSITRON_DATA_EXPLORER_IS_REFRESHING.bindTo(
			this._group.scopedContextKeyService
		);

		// Create a focus tracker that updates the positronDataExplorerFocused context key.
		const focusTracker = this._register(DOM.trackFocus(this._positronDataExplorerContainer));
		this._register(focusTracker.onDidFocus(() => this.focusChanged(true)));
		this._register(focusTracker.onDidBlur(() => this.focusChanged(false)));
	}

	/**
	 * dispose override method.
	 */
	public override dispose(): void {
		// Dispose the PositronReactRenderer for the PositronDataExplorer.
		this.disposePositronReactRenderer();

		// Call the base class's dispose method.
		super.dispose();
	}

	//#endregion Constructor & Dispose

	//#region EditorPane Overrides

	/**
	 * Creates the editor.
	 * @param parent The parent HTML element.
	 */
	protected override createEditor(parent: HTMLElement): void {
		// Append the Positron data explorer container.
		parent.appendChild(this._positronDataExplorerContainer);
	}

	/**
	 * Sets the editor input.
	 * @param input The Positron data explorer editor input.
	 * @param options The Positron data explorer editor options.
	 * @param context The editor open context.
	 * @param token The cancellation token.
	 */
	override async setInput(
		input: PositronDataExplorerEditorInput,
		options: IPositronDataExplorerEditorOptions,
		context: IEditorOpenContext,
		token: CancellationToken
	): Promise<void> {
		// Parse the Positron data explorer URI and set the identifier.
		this._identifier = PositronDataExplorerUri.parse(input.resource);

		// Render the component, if necessary.
		if (this._identifier && !this._positronReactRenderer) {
			// Get the Positron data explorer instance, waiting for it if needed.
			// This handles the race where the editor opens before the instance
			// is registered (e.g., when opening from an inline notebook view).
			const positronDataExplorerInstance = await this._positronDataExplorerService.getInstanceAsync(
				this._identifier
			);

			// Check for cancellation or disposal after the async wait.
			if (token.isCancellationRequested || this._store.isDisposed) {
				return;
			}

			// Create the PositronReactRenderer.
			this._positronReactRenderer = new PositronReactRenderer(this._positronDataExplorerContainer);

			// If the Positron data explorer instance was found, render the PositronDataExplorer
			// component. Otherwise, render the PositronDataExplorerClosed component.
			if (positronDataExplorerInstance) {
				const client = positronDataExplorerInstance.dataExplorerClientInstance;

				client.getBackendState().then((backendState) => {
					if (input !== undefined && backendState.display_name !== undefined) {
						// We truncate the `display_name` to a reasonable length as
						// the editor tab title has limited space.
						const maxTabSize = 30;
						let display_name = backendState.display_name;
						if (backendState.display_name.length > maxTabSize) {
							display_name = backendState.display_name.substring(0, maxTabSize - 3) + '...';
						}

						input.setName?.(`Data: ${display_name}`);
					}
					// Convert to Code needs both the feature and a syntax to convert into.
					const convertToCode = backendState.supported_features.convert_to_code;

					this._isConvertToCodeEnabledContextKey.set(
						convertToCode.support_status === SupportStatus.Supported &&
						(convertToCode.code_syntaxes?.length ?? 0) > 0
					);
				});

				this._isFileBackedContextKey.set(positronDataExplorerInstance.isFileBacked);
				this._supportsRefreshContextKey.set(positronDataExplorerInstance.supportsRefresh);
				this._isRefreshingContextKey.set(positronDataExplorerInstance.isRefreshing);

				// Set the context keys.
				this._layoutContextKey.set(
					positronDataExplorerInstance.layout
				);
				this._widthClassContextKey.set(positronDataExplorerInstance.widthClass);
				this._isDataGridShownContextKey.set(positronDataExplorerInstance.isDataGridShown);
				this._summaryCardsFocusedContextKey.set(positronDataExplorerInstance.isSummaryCardsFocused);
				this._isColumnSortingContextKey.set(
					positronDataExplorerInstance.tableDataDataGridInstance.isColumnSorting
				);
				this.setRowFilterContextKeys(
					positronDataExplorerInstance.dataExplorerClientInstance?.cachedBackendState
				);

				const uri = PositronDataExplorerUri.backingUri(input.resource);
				if (uri) {
					// Match extensions case-insensitively: the editor resolver routes
					// files like REPORT.XLSX here, so the toolbar actions must too.
					const path = uri.path.toLowerCase();
					this._isPlaintextContextKey.set(PLAINTEXT_EXTS.some(ext => path.endsWith(ext)));
					this._isXlsxContextKey.set(path.endsWith('.xlsx'));
					// Show Import Data only when clicking it would offer an importer.
					const updateHasImporter = () => this._hasImporterContextKey.set(
						isSessionVisibleFile(uri, this._environmentService.remoteAuthority) &&
						this._importerRegistry.hasImporter(extname(uri))
					);
					updateHasImporter();
					this._positronReactRenderer.register(this._importerRegistry.onDidChangeImporters(updateHasImporter));
				} else {
					this._isPlaintextContextKey.reset();
					this._isXlsxContextKey.reset();
					this._hasImporterContextKey.reset();
				}


				// Render the PositronDataExplorer.
				this._positronReactRenderer.render(
					<PositronDataExplorer
						instance={positronDataExplorerInstance}
						onClose={() => this._group.closeEditor(this.input)}
					/>
				);

				// Add the onDidChangeLayout event handler.
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidChangeLayout(positronDataExplorerLayout =>
						this._layoutContextKey.set(positronDataExplorerLayout)
					)
				);

				// Add the onDidChangeWidthClass and onDidChangeNarrowShowsData event handlers.
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidChangeWidthClass(widthClass => {
						this._widthClassContextKey.set(widthClass);
						this._isDataGridShownContextKey.set(positronDataExplorerInstance.isDataGridShown);
					})
				);
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidChangeNarrowShowsData(() =>
						this._isDataGridShownContextKey.set(positronDataExplorerInstance.isDataGridShown)
					)
				);
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidChangeSummaryCardsFocused(focused =>
						this._summaryCardsFocusedContextKey.set(focused)
					)
				);

				// Add the onDidRequestFocus event handler.
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidRequestFocus(() =>
						this._group.openEditor(input, { activation: EditorActivation.ACTIVATE })
					)
				);

				// Add the onDidChangeColumnSorting event handler.
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidChangeColumnSorting(isColumnSorting =>
						this._isColumnSortingContextKey.set(isColumnSorting)
					)
				);

				// Add the onDidUpdateBackendState event handler to track row filters.
				this._positronReactRenderer.register(
					positronDataExplorerInstance.dataExplorerClientInstance.onDidUpdateBackendState(state =>
						this.setRowFilterContextKeys(state)
					)
				);

				// Add the onDidChangeRefreshing event handler.
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidChangeRefreshing(isRefreshing =>
						this._isRefreshingContextKey.set(isRefreshing)
					)
				);

				// Set initial file has header row state and add change handler.
				this._fileHasHeaderRowContextKey.set(positronDataExplorerInstance.fileHasHeaderRow);
				this._positronReactRenderer.register(
					positronDataExplorerInstance.onDidChangeFileHasHeaderRow(hasHeaderRow =>
						this._fileHasHeaderRowContextKey.set(hasHeaderRow)
					)
				);

				// Mark the instance as visible now that the editor is active.
				// This will trigger any deferred refresh operations.
				if (!this._hasMarkedInstanceVisible) {
					positronDataExplorerInstance.setVisible(true);
					this._hasMarkedInstanceVisible = true;
				}
			} else {
				// A closed Data Explorer has nothing to refresh.
				this._supportsRefreshContextKey.reset();
				this._isRefreshingContextKey.reset();

				this._positronReactRenderer.render(
					<PositronDataExplorerClosed
						closedReason={PositronDataExplorerClosedStatus.UNAVAILABLE}
						onClose={() => this._group.closeEditor(this.input)}
					/>
				);
			}
		}

		// Call the base class's method.
		await super.setInput(input, options, context, token);
	}

	/**
	 * Clears the input.
	 */
	override clearInput(): void {
		// Mark the instance as not visible before disposing.
		// Skip decrement if setEditorVisible(false) already did it.
		if (this._identifier && this._hasMarkedInstanceVisible) {
			const instance = this._positronDataExplorerService.getInstance(this._identifier);
			if (instance && !this._editorHiddenByVisibility) {
				instance.setVisible(false);
			}
		}
		this._hasMarkedInstanceVisible = false;
		this._editorHiddenByVisibility = false;

		// Dispose the PositronReactRenderer.
		this.disposePositronReactRenderer();

		// Call the base class's method.
		super.clearInput();
	}

	/**
	 * Sets editor visibility.
	 * @param visible A value which indicates whether the editor should be visible.
	 */
	protected override setEditorVisible(visible: boolean): void {
		// Call the base class's method.
		super.setEditorVisible(visible);

		if (!this._identifier || !this._hasMarkedInstanceVisible) {
			return;
		}
		const instance = this._positronDataExplorerService.getInstance(this._identifier);
		if (!instance) {
			return;
		}
		if (!visible && !this._editorHiddenByVisibility) {
			instance.setVisible(false);
			this._editorHiddenByVisibility = true;
		} else if (visible && this._editorHiddenByVisibility) {
			instance.setVisible(true);
			this._editorHiddenByVisibility = false;
		}
	}

	//#endregion EditorPane Overrides

	//#region Composite Overrides

	/**
	 * Returns the underlying composite control or `undefined` if it is not accessible.
	 */
	override getControl(): IPositronDataExplorerEditor {
		return this;
	}

	/**
	 * Called when this composite should receive keyboard focus.
	 */
	override focus(): void {
		// Call the base class's method.
		super.focus();

		// Drive focus into the Positron data explorer instance.
		this._positronDataExplorerContainer?.focus();
	}

	/**
	 * Lays out the editor.
	 * @param dimension The layout dimension.
	 */
	override layout(dimension: DOM.Dimension): void {
		// Size the container.
		DOM.size(this._positronDataExplorerContainer, dimension.width, dimension.height);

		// Save the width and height.
		this._width = dimension.width;
		this._height = dimension.height;

		// Fire the _onSizeChanged event.
		this._onSizeChangedEmitter.fire({
			width: this._width,
			height: this._height
		});
	}

	//#endregion Composite Overrides

	//#region Private Methods

	/**
	 * Sets the context keys that describe the row filters. Convert to Code applies only to column
	 * filters, so the global search is tracked separately.
	 * @param state The backend state.
	 */
	private setRowFilterContextKeys(state: BackendState | undefined) {
		const { columnFilters, globalSearch } = splitRowFilters(state?.row_filters ?? []);
		this._isRowFilteringContextKey.set(columnFilters.length > 0);
		this._isSearchingContextKey.set(globalSearch !== undefined);
		this._supportsSearchContextKey.set(isGlobalSearchSupported(state?.supported_features.set_row_filters));
	}

	/**
	 * Disposes of the PositronReactRenderer for the PositronDataExplorer.
	 */
	private disposePositronReactRenderer() {
		// If the PositronReactRenderer for the PositronDataExplorer is exists, dispose it. This
		// removes the PositronDataExplorer from the DOM.
		if (this._positronReactRenderer) {
			// Dispose of the PositronReactRenderer for the PositronDataExplorer.
			this._positronReactRenderer.dispose();
			this._positronReactRenderer = undefined;
		}
	}

	//#endregion Private Methods
}

// File extensions whose data explorer exposes file import options (the "File
// Options" toolbar action). Despite the "plaintext" name, this includes Excel
// workbooks, which expose a sheet selector in addition to the header-row option.
const PLAINTEXT_EXTS = [
	'.csv',
	'.tsv',
	'.xlsx'
];
