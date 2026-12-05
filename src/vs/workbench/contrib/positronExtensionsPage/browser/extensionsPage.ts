/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './extensionsPage.css';

// Other dependencies.
import * as DOM from '../../../../base/browser/dom.js';
import { localize, localize2 } from '../../../../nls.js';
import { Delayer } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ActionRunner, IAction, Separator } from '../../../../base/common/actions.js';
import { DisposableStore, isDisposable } from '../../../../base/common/lifecycle.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { IListContextMenuEvent } from '../../../../base/browser/ui/list/list.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronWorkModesEnabledContext } from '../../../services/positronWorkModes/common/workModesContextKeys.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { WorkbenchPagedList } from '../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { areSameExtensions } from '../../../../platform/extensionManagement/common/extensionManagementUtil.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorOpenContext } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { IEditorService, SIDE_GROUP } from '../../../services/editor/common/editorService.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { openPositronSetupPage, PositronSetupPageInput, PositronSetupPageSerializer } from '../../../browser/positronSetupPage/positronSetupPage.js';
import { IExtension, IExtensionsViewState, IExtensionsWorkbenchService } from '../../extensions/common/extensions.js';
import { ExtensionsInput } from '../../extensions/common/extensionsInput.js';
import { Delegate, Renderer } from '../../extensions/browser/extensionsList.js';
import { ExtensionAction, getContextMenuActions, ManageExtensionAction } from '../../extensions/browser/extensionsActions.js';
import { ExtensionsPageModel, ExtensionsPageState } from './extensionsPageModel.js';

/**
 * The id of the command that opens the Extensions page. The Setup list in the left column runs it.
 */
export const POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID = 'positron.extensions.openPage';

/**
 * How long the search waits after the last keystroke before it queries the Marketplace.
 */
const SEARCH_DELAY_MS = 300;

/**
 * ExtensionsPageInput class.
 * The input for the Extensions page, the editor tab that lists extensions.
 */
export class ExtensionsPageInput extends PositronSetupPageInput {
	static readonly TypeID: string = 'workbench.input.positronExtensionsPage';
	static readonly EditorID: string = 'workbench.editor.positronExtensionsPage';

	constructor() {
		super('extensions');
	}

	override get typeId(): string {
		return ExtensionsPageInput.TypeID;
	}

	override get editorId(): string {
		return ExtensionsPageInput.EditorID;
	}

	override getName(): string {
		return localize('positron.extensionsPage.title', "Extensions");
	}

	override getIcon(): ThemeIcon {
		return Codicon.extensions;
	}
}

/**
 * Tells the row renderer which row has focus, so a row can show its focused state. The upstream
 * Extensions view keeps the same state.
 */
class ExtensionsPageViewState implements IExtensionsViewState {
	private readonly _onFocus = new Emitter<IExtension>();
	private readonly _onBlur = new Emitter<IExtension>();
	private _focused: IExtension[] = [];

	readonly onFocus: Event<IExtension> = this._onFocus.event;
	readonly onBlur: Event<IExtension> = this._onBlur.event;
	filters: { featureId?: string } = {};

	onFocusChange(extensions: IExtension[]): void {
		this._focused.forEach(extension => this._onBlur.fire(extension));
		this._focused = extensions;
		this._focused.forEach(extension => this._onFocus.fire(extension));
	}

	dispose(): void {
		this._onFocus.dispose();
		this._onBlur.dispose();
	}
}

/**
 * ExtensionsPage class.
 * The editor pane for the Extensions page: a heading, a search box, and a list of extensions. With
 * an empty search box the list shows the installed extensions; with search text, the Marketplace's
 * results. Opening a row opens the extension's details in the editor group beside the page.
 */
export class ExtensionsPage extends EditorPane {
	private readonly _model: ExtensionsPageModel;
	private readonly _viewState = this._register(new ExtensionsPageViewState());
	private readonly _searchDelayer = this._register(new Delayer<void>(SEARCH_DELAY_MS));
	private readonly _contextMenuActionRunner = this._register(new ActionRunner());

	private _header!: HTMLElement;
	private _listContainer!: HTMLElement;
	private _message!: HTMLElement;
	private _searchBox!: InputBox;
	private _list!: WorkbenchPagedList<IExtension>;
	private _dimension?: DOM.Dimension;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IExtensionsWorkbenchService private readonly _extensionsWorkbenchService: IExtensionsWorkbenchService,
		@IEditorService private readonly _editorService: IEditorService,
		@IContextMenuService private readonly _contextMenuService: IContextMenuService,
		@IContextViewService private readonly _contextViewService: IContextViewService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@INotificationService notificationService: INotificationService,
	) {
		super(ExtensionsPageInput.EditorID, group, telemetryService, themeService, storageService);
		this._model = this._register(new ExtensionsPageModel(this._extensionsWorkbenchService));
		this._register(this._contextMenuActionRunner.onDidRun(({ error }) => error && notificationService.error(error)));
	}

	protected override createEditor(parent: HTMLElement): void {
		const root = DOM.append(parent, DOM.$('.positron-extensions-page'));

		// The heading and the search box.
		this._header = DOM.append(root, DOM.$('.positron-extensions-page-header'));
		const heading = DOM.append(this._header, DOM.$('h1.positron-extensions-page-title'));
		heading.textContent = localize('positron.extensionsPage.title', "Extensions");
		const searchLabel = localize('positron.extensionsPage.search', "Search Extensions in Marketplace");
		this._searchBox = this._register(new InputBox(DOM.append(this._header, DOM.$('.positron-extensions-page-search')), this._contextViewService, {
			placeholder: searchLabel,
			ariaLabel: searchLabel,
			inputBoxStyles: defaultInputBoxStyles,
		}));
		this._register(this._searchBox.onDidChange(text => {
			void this._searchDelayer.trigger(() => this._model.setText(text));
		}));

		// The message shown in place of the list: loading, nothing found, or a failed query. A
		// status region, so a screen reader hears it without moving focus.
		this._message = DOM.append(root, DOM.$('.positron-extensions-page-message'));
		this._message.setAttribute('role', 'status');

		// The list. It is built here rather than with the upstream ExtensionsList, because that list
		// always opens a row's details through the workbench service, in the active group or as a
		// modal, and this page opens them beside itself.
		this._listContainer = DOM.append(root, DOM.$('.positron-extensions-page-list'));
		const renderer = this._instantiationService.createInstance(Renderer, this._viewState, {
			hoverOptions: { position: () => HoverPosition.RIGHT }
		});
		this._list = this._register(this._instantiationService.createInstance(
			WorkbenchPagedList,
			'positron.extensionsPage',
			this._listContainer,
			new Delegate(),
			[renderer],
			{
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				openOnSingleClick: true,
				accessibilityProvider: {
					getAriaLabel: (extension: IExtension | null) => extension
						? localize('positron.extensionsPage.rowLabel', "{0}, {1}, {2}", extension.displayName, extension.version, extension.publisherDisplayName)
						: '',
					getWidgetAriaLabel: () => localize('positron.extensionsPage.listLabel', "Extensions"),
				},
			}
		) as WorkbenchPagedList<IExtension>);
		this._register(this._list.onDidChangeFocus(e => this._viewState.onFocusChange(e.elements.filter((element): element is IExtension => !!element))));
		this._register(this._list.onDidOpen(e => {
			if (e.element) {
				void this._openExtension(e.element, e.editorOptions);
			}
		}));
		this._register(this._list.onContextMenu(e => this._onContextMenu(e)));

		this._register(this._model.onDidChange(state => this._render(state)));
		this._render(this._model.state);
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);

		// The page's input holds no state, so the first input starts the first query and a later one
		// keeps what the user searched for.
		if (this._model.state.kind === 'loading') {
			void this._model.setText(this._searchBox.value);
		}
	}

	override focus(): void {
		super.focus();
		this._searchBox.focus();
	}

	override layout(dimension: DOM.Dimension): void {
		this._dimension = dimension;
		this._layoutList();
	}

	/**
	 * Shows a new state in the list half. When the list had focus, focus stays on the same row
	 * number, so after an uninstall it lands on the row that moved up into that place, else on the
	 * last row, else on the search box.
	 */
	private _render(state: ExtensionsPageState): void {
		const listHadFocus = DOM.isAncestorOfActiveElement(this._listContainer);
		const focusedIndex = this._list.getFocus()[0];

		if (state.kind === 'results') {
			this._list.model = state.model;
			this._message.textContent = '';
			this._message.style.display = 'none';
			this._listContainer.style.display = '';
			this._layoutList();
			if (focusedIndex !== undefined && state.model.length > 0) {
				this._list.setFocus([Math.min(focusedIndex, state.model.length - 1)]);
			}
		} else {
			this._message.textContent = state.kind === 'loading'
				? localize('positron.extensionsPage.loading', "Loading extensions...")
				: state.message;
			this._message.style.display = '';
			this._listContainer.style.display = 'none';
		}

		if (listHadFocus && state.kind !== 'results') {
			this._searchBox.focus();
		}
	}

	private _layoutList(): void {
		if (!this._dimension) {
			return;
		}
		const listHeight = Math.max(0, this._dimension.height - this._header.offsetHeight);
		this._list.layout(listHeight, this._dimension.width);
	}

	/**
	 * Opens an extension's details in the editor group beside the page, reusing that group for the
	 * next row. A single click leaves focus on the row; Enter moves it to the details.
	 */
	private async _openExtension(extension: IExtension, options: IEditorOptions | undefined): Promise<void> {
		const local = this._extensionsWorkbenchService.local.find(e => areSameExtensions(e.identifier, extension.identifier));
		await this._editorService.openEditor(
			new ExtensionsInput(local ?? extension),
			{ pinned: options?.pinned, preserveFocus: options?.preserveFocus },
			SIDE_GROUP
		);
	}

	/**
	 * Shows a row's context menu: Disable, Uninstall, and the rest. The same actions the upstream
	 * Extensions list shows.
	 */
	private async _onContextMenu(e: IListContextMenuEvent<IExtension>): Promise<void> {
		if (!e.element) {
			return;
		}
		const element = e.element;
		const disposables = new DisposableStore();
		const extension = this._extensionsWorkbenchService.local.find(local =>
			areSameExtensions(local.identifier, element.identifier) && (!element.server || element.server === local.server)
		) ?? element;

		const manageExtensionAction = disposables.add(this._instantiationService.createInstance(ManageExtensionAction));
		manageExtensionAction.extension = extension;
		let groups: IAction[][];
		if (manageExtensionAction.enabled) {
			groups = await manageExtensionAction.getActionGroups();
		} else {
			groups = await getContextMenuActions(extension, this._contextKeyService, this._instantiationService);
			groups.forEach(group => group.forEach(action => {
				if (action instanceof ExtensionAction) {
					action.extension = extension;
				}
			}));
		}

		const actions: IAction[] = [];
		for (const group of groups) {
			for (const action of group) {
				actions.push(action);
				if (isDisposable(action)) {
					disposables.add(action);
				}
			}
			actions.push(new Separator());
		}
		actions.pop();

		this._contextMenuService.showContextMenu({
			getAnchor: () => e.anchor,
			getActions: () => actions,
			actionRunner: this._contextMenuActionRunner,
			onHide: () => disposables.dispose(),
		});
	}
}

/**
 * Arguments of the command that opens the Extensions page.
 */
interface IOpenExtensionsPageArgs {
	// Whether to leave keyboard focus where it is. By default the search box takes focus.
	readonly preserveFocus?: boolean;
}

/**
 * The command that opens the Extensions page, or brings it to front when it is open.
 */
export class OpenExtensionsPageAction extends Action2 {
	constructor() {
		super({
			id: POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID,
			title: localize2('positron.extensionsPage.open', "Open Extensions Page"),
			f1: true,
			precondition: PositronWorkModesEnabledContext,
		});
	}

	override async run(accessor: ServicesAccessor, args?: IOpenExtensionsPageArgs): Promise<void> {
		// The precondition keeps the command out of the Command Palette, but executeCommand does not
		// check it.
		if (!isWorkModesEnabled()) {
			return;
		}
		await openPositronSetupPage(
			accessor.get(IEditorService),
			ExtensionsPageInput.TypeID,
			() => new ExtensionsPageInput(),
			args?.preserveFocus ?? false,
		);
	}
}

/**
 * Registers the Extensions page: its editor pane, the serializer that restores it after a window
 * reload, and the command that opens it.
 */
export function registerExtensionsPage(): void {
	Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
		EditorPaneDescriptor.create(
			ExtensionsPage,
			ExtensionsPageInput.EditorID,
			localize('positron.extensionsPage.editorName', "Extensions Page")
		),
		[new SyncDescriptor(ExtensionsPageInput)]
	);
	Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
		ExtensionsPageInput.TypeID,
		class extends PositronSetupPageSerializer<ExtensionsPageInput> {
			constructor() {
				super(ExtensionsPageInput);
			}
		}
	);
	registerAction2(OpenExtensionsPageAction);
}
