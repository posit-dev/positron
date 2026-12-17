/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import './positronDataConnectionsCommands.js';
import './positronDataConnectionsInspectActions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { PositronDataViewPane } from './positronDataConnectionsView.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { registerDatabaseFileEditor } from './editor/databaseFileEditor.contribution.js';
import { registerDataConnectionNodeDetailsEditor } from './editor/dataConnectionNodeDetailsEditor.js';
import { registerDataConnectionsPage } from './page/dataConnectionsPage.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronDataConnectionsEnabledContext, POSITRON_DATA_CONNECTIONS_ENABLED_KEY, POSITRON_DATA_CONNECTIONS_TREE_INDENT_KEY, POSITRON_DATA_CONNECTIONS_TREE_SHOW_SINGLE_SCHEMA_KEY, POSITRON_DATA_CONNECTIONS_VIEW_ID } from './positronDataConnectionsConfiguration.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ViewContainer, IViewContainersRegistry, ViewContainerLocation, Extensions as ViewContainerExtensions, IViewsRegistry } from '../../../common/views.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';

// Register the configuration setting.
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'positron',
	order: 7,
	title: localize('positronConfigurationTitle', "Positron"),
	type: 'object',
	properties: {
		[POSITRON_DATA_CONNECTIONS_ENABLED_KEY]: {
			type: 'boolean',
			default: true,
			markdownDescription: localize(
				'positron.dataConnections.enabled',
				"Controls which connections experience is used. When enabled, the Data Connections pane connects to databases directly, without a Python or R session. When disabled, the older Connections pane is used instead, which shows connections opened from code in a Python or R session. Requires a reload to take effect. Can be set per workspace."
			),
			scope: ConfigurationScope.WINDOW,
			included: true,
		},
		[POSITRON_DATA_CONNECTIONS_TREE_INDENT_KEY]: {
			type: 'number',
			// Zero inherits workbench.tree.indent, following editor.suggestFontSize, which uses the
			// same sentinel to fall back to editor.fontSize. Inheriting by default matters here:
			// someone who finds this tree too wide reaches for the workbench setting first, because
			// that is the one the Settings editor surfaces for "tree indent", and a view that
			// quietly ignored it would read as a bug.
			default: 0,
			minimum: 0,
			maximum: 40,
			markdownDescription: localize(
				'positron.dataConnections.tree.indent',
				"Controls tree indentation in the Data Connections view, in pixels. When set to `0`, the value of `#workbench.tree.indent#` is used."
			),
			scope: ConfigurationScope.WINDOW,
			included: true,
		},
		[POSITRON_DATA_CONNECTIONS_TREE_SHOW_SINGLE_SCHEMA_KEY]: {
			type: 'boolean',
			// Off by default: for the many databases that have exactly one schema, the tier is a
			// level and a click that tell the user nothing they could have chosen differently. The
			// setting is here for people who want it named anyway -- someone who works across
			// databases where the schema is sometimes `public` and sometimes not wants to see which
			// one they are in, even when there is only the one.
			default: false,
			markdownDescription: localize(
				'positron.dataConnections.tree.showSingleSchema',
				"Show a connection's schema even when it is the only one, folded together with its group on a single row (for example `Schemas · public`). When disabled, a lone schema is hidden and its tables and views are shown directly under the connection."
			),
			scope: ConfigurationScope.WINDOW,
			included: true,
		},
	},
});

// Workbench contribution that conditionally registers the Data Connections
// view container and view when the feature flag is enabled. Toggling the
// setting requires a reload.
class PositronDataConnectionsContribution implements IWorkbenchContribution {
	// Contribution ID used for telemetry and debugging.
	static readonly ID = 'workbench.contrib.positronDataConnections';

	/**
	 * Constructor that registers the Data Connections view container and view if the feature flag
	 * is enabled.
	 */
	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		// Check if the Positron Data Connections feature is enabled before registering the view
		// container and view. Return early if the feature is disabled.
		if (configurationService.getValue<boolean>(POSITRON_DATA_CONNECTIONS_ENABLED_KEY) !== true) {
			return;
		}

		// Tell the Data Connections page's command, and the Setup row that runs it, that the feature
		// is on in this window.
		PositronDataConnectionsEnabledContext.bindTo(contextKeyService).set(true);

		// Register the icon for the Positron Data Connections view.
		const positronDataConnectionsViewIcon = registerIcon(
			'positron-data-connections-view-icon',
			Codicon.positronDataConnections,
			localize('positronDataConnectionsViewIcon', 'View icon of the Data Connections view.')
		);

		// Register the Positron data connections view container.
		const VIEW_CONTAINER: ViewContainer = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry).registerViewContainer(
			{
				id: POSITRON_DATA_CONNECTIONS_VIEW_ID,
				title: {
					value: localize('positron.dataConnections', "Data Connections"),
					original: 'Data Connections'
				},
				icon: positronDataConnectionsViewIcon,
				// Between Run and Debug (3) and Remote Explorer / Extensions (4).
				order: 3.5,
				ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [POSITRON_DATA_CONNECTIONS_VIEW_ID, { mergeViewWithContainerWhenSingleView: true }]),
				storageId: POSITRON_DATA_CONNECTIONS_VIEW_ID,
				hideIfEmpty: false,
			},
			ViewContainerLocation.Sidebar,
			{
				// The view registers its own open command, so the container must not.
				doNotRegisterOpenCommand: true,
				isDefault: false
			}
		);

		// Register the Positron data connections view.
		Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry).registerViews([{
			id: POSITRON_DATA_CONNECTIONS_VIEW_ID,
			name: {
				value: localize('positron.dataConnections', "Data Connections"),
				original: 'Data Connections'
			},
			containerIcon: positronDataConnectionsViewIcon,
			canMoveView: true,
			canToggleVisibility: false,
			ctorDescriptor: new SyncDescriptor(PositronDataViewPane),
			positronAlwaysOpenView: true,
			openCommandActionDescriptor: {
				id: 'workbench.action.positron.toggleDataConnections',
				mnemonicTitle: localize({ key: 'miToggleDataConnections', comment: ['&& denotes a mnemonic'] }, "&&Data"),
				keybindings: {},
				order: 3,
			}
		}], VIEW_CONTAINER);
	}
}

// Register the workbench contribution.
registerWorkbenchContribution2(
	PositronDataConnectionsContribution.ID,
	PositronDataConnectionsContribution,
	WorkbenchPhase.BlockStartup,
);

// Register the database file editor, which opens a database file (e.g. `.duckdb`, `.sqlite`) to a
// page offering to create a data connection to it. Gated on the same feature flag, from inside.
registerDatabaseFileEditor();

// Register the details editor the Data Connections tree opens when a node that has details is
// clicked.
registerDataConnectionNodeDetailsEditor();

// Register the Data Connections page, the editor tab that holds the tree while the New UI is on.
registerDataConnectionsPage();
