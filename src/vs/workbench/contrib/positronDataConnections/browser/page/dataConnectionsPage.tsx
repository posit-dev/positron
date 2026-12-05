/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './dataConnectionsPage.css';

// Other dependencies.
import { localize, localize2 } from '../../../../../nls.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { PositronDataConnections } from '../positronDataConnections.js';
import { PositronDataConnectionsEnabledContext, POSITRON_DATA_CONNECTIONS_VIEW_ID } from '../positronDataConnectionsConfiguration.js';
import { openPositronSetupPage, PositronSetupPageInput, PositronSetupPageSerializer } from '../../../../browser/positronSetupPage/positronSetupPage.js';
import { PositronReactSetupPagePane } from '../../../../browser/positronSetupPage/positronReactSetupPagePane.js';
import { PositronWorkModesEnabledContext } from '../../../../services/positronWorkModes/common/workModesContextKeys.js';
import { isWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID, POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID } from '../../../../services/positronDataConnections/common/interfaces/positronDataConnectionsService.js';

/**
 * Arguments of the command that opens the Data Connections page.
 */
export interface IOpenDataConnectionsPageArgs {
	// Whether to leave keyboard focus where it is. By default the page's tree takes focus.
	readonly preserveFocus?: boolean;
}

/**
 * DataConnectionsPageInput class.
 * The input for the Data Connections page, the editor tab that holds the Data Connections tree.
 */
export class DataConnectionsPageInput extends PositronSetupPageInput {
	/**
	 * Gets the type ID.
	 */
	static readonly TypeID: string = POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID;

	/**
	 * Gets the editor ID.
	 */
	static readonly EditorID: string = 'workbench.editor.positronDataConnectionsPage';

	constructor() {
		super('dataConnections');
	}

	override get typeId(): string {
		return DataConnectionsPageInput.TypeID;
	}

	override get editorId(): string {
		return DataConnectionsPageInput.EditorID;
	}

	override getName(): string {
		return localize('positron.dataConnections.page.title', "Data Connections");
	}

	override getIcon(): ThemeIcon {
		return Codicon.positronDataConnections;
	}
}

/**
 * DataConnectionsPage class.
 * The editor pane for the Data Connections page. Hosts the same panel as the side bar view.
 */
export class DataConnectionsPage extends PositronReactSetupPagePane {
	/**
	 * Constructor.
	 * @param group The editor group this pane belongs to.
	 * @param storageService The storage service.
	 * @param telemetryService The telemetry service.
	 * @param themeService The theme service.
	 * @param _extensionService The extension service.
	 */
	constructor(
		group: IEditorGroup,
		@IStorageService storageService: IStorageService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IExtensionService private readonly _extensionService: IExtensionService,
	) {
		super(DataConnectionsPageInput.EditorID, 'data-connections-page', group, telemetryService, themeService, storageService);
	}

	protected override renderPage() {
		return (
			<div className='data-connections-page-content'>
				<h1 className='data-connections-page-title'>
					{localize('positron.dataConnections.page.title', "Data Connections")}
				</h1>
				<PositronDataConnections reactComponentContainer={this} />
			</div>
		);
	}

	protected override onDidShow(): void {
		// Driver extensions load on the side bar view's activation event, so the page fires the same
		// event. The extension service runs each event once, so firing it on every show is cheap.
		void this._extensionService.activateByEvent(`onView:${POSITRON_DATA_CONNECTIONS_VIEW_ID}`);
	}
}

/**
 * The command that opens the Data Connections page, or brings it to front when it is open. The
 * Setup list in the left column runs it.
 */
export class OpenDataConnectionsPageAction extends Action2 {
	constructor() {
		super({
			id: POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID,
			title: localize2('positron.dataConnections.openPage', "Open Data Connections"),
			f1: true,
			precondition: ContextKeyExpr.and(PositronDataConnectionsEnabledContext, PositronWorkModesEnabledContext),
		});
	}

	override async run(accessor: ServicesAccessor, args?: IOpenDataConnectionsPageArgs): Promise<void> {
		// The precondition keeps the command out of the Command Palette, but executeCommand does not
		// check it.
		if (!isWorkModesEnabled() || accessor.get(IContextKeyService).getContextKeyValue(PositronDataConnectionsEnabledContext.key) !== true) {
			return;
		}
		const editorService = accessor.get(IEditorService);
		await openPositronSetupPage(
			editorService,
			DataConnectionsPageInput.TypeID,
			() => new DataConnectionsPageInput(),
			args?.preserveFocus ?? false,
		);
	}
}

/**
 * Registers the Data Connections page: its editor pane, the serializer that restores it after a
 * window reload, and the command that opens it.
 */
export function registerDataConnectionsPage(): void {
	Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
		EditorPaneDescriptor.create(
			DataConnectionsPage,
			DataConnectionsPageInput.EditorID,
			localize('positron.dataConnections.page.editorName', "Data Connections Page")
		),
		[new SyncDescriptor(DataConnectionsPageInput)]
	);
	Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
		DataConnectionsPageInput.TypeID,
		class extends PositronSetupPageSerializer<DataConnectionsPageInput> {
			constructor() {
				super(DataConnectionsPageInput);
			}
		}
	);
	registerAction2(OpenDataConnectionsPageAction);
}
