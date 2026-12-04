/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Event } from '../../../../base/common/event.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ILocalizedString, localize, localize2 } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { ASSISTANT_ENABLED_KEY, openPositAssistantEditorPanel } from '../../../contrib/positronAssistant/common/positAssistantEditorPanel.js';
import { AI_ENABLED_KEY } from '../../../contrib/positronAssistant/common/positronAIConfigurationKeys.js';
import { IExtensionService } from '../../extensions/common/extensions.js';

/** The four kinds of work a window can be organized around. */
export type WorkModeId = 'chat' | 'exploreData' | 'reviewChanges' | 'createApp';

/** The mode a window starts in when it has no saved mode. */
export const DEFAULT_WORK_MODE: WorkModeId = 'chat';

/** A mode, defined in code. Users cannot change the modes. */
export interface WorkModeDefinition {
	readonly id: WorkModeId;
	/** The name shown in the mode list and the Command Palette. */
	readonly label: ILocalizedString;
	readonly icon: ThemeIcon;
	/** The view group the left column shows in this mode. */
	readonly sidebarContainer: string;
	/** The ids of the views whose tabs this mode allows in the right column. */
	readonly rightColumnViews: readonly string[];
	/** Runs only when the user picks the mode, not when a window restores it. */
	onEnter?(accessor: ServicesAccessor): Promise<void>;
}

const EXPLORER_CONTAINER_ID = 'workbench.view.explorer';
const SCM_CONTAINER_ID = 'workbench.view.scm';

const PLOTS_VIEW_ID = 'workbench.panel.positronPlots';
const VIEWER_VIEW_ID = 'workbench.panel.positronPreview';
const HELP_VIEW_ID = 'workbench.panel.positronHelp';
const CONSOLE_VIEW_ID = 'workbench.panel.positronConsole';
const VARIABLES_VIEW_ID = 'workbench.panel.positronVariables';
const TERMINAL_VIEW_ID = 'terminal';

/**
 * Whether Positron's AI features and Posit Assistant's chat are both on. Read
 * live: both settings change without a reload.
 */
export function isChatAvailable(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(AI_ENABLED_KEY) === true
		&& configurationService.getValue<boolean>(ASSISTANT_ENABLED_KEY) === true;
}

/** The modes, in the order the mode list shows them. */
export const WORK_MODES: readonly WorkModeDefinition[] = [
	{
		id: 'chat',
		label: localize2('positron.workModes.chat', "Chat with Agent"),
		icon: Codicon.commentDiscussion,
		sidebarContainer: EXPLORER_CONTAINER_ID,
		rightColumnViews: [PLOTS_VIEW_ID, VIEWER_VIEW_ID, HELP_VIEW_ID],
		onEnter: async accessor => {
			// Chat with Agent stays a mode when AI features are off; it just
			// does not open Posit Assistant. Its empty state covers that case.
			if (!isChatAvailable(accessor.get(IConfigurationService))) {
				return;
			}
			await openPositAssistantEditorPanel(accessor.get(IExtensionService), accessor.get(ICommandService));
		},
	},
	{
		id: 'exploreData',
		label: localize2('positron.workModes.exploreData', "Explore Data"),
		icon: Codicon.graph,
		sidebarContainer: EXPLORER_CONTAINER_ID,
		rightColumnViews: [PLOTS_VIEW_ID, HELP_VIEW_ID, CONSOLE_VIEW_ID, VARIABLES_VIEW_ID],
	},
	{
		id: 'reviewChanges',
		label: localize2('positron.workModes.reviewChanges', "Review Changes"),
		icon: Codicon.gitPullRequest,
		sidebarContainer: SCM_CONTAINER_ID,
		rightColumnViews: [],
	},
	{
		id: 'createApp',
		label: localize2('positron.workModes.createApp', "Create App"),
		icon: Codicon.rocket,
		sidebarContainer: EXPLORER_CONTAINER_ID,
		rightColumnViews: [VIEWER_VIEW_ID, TERMINAL_VIEW_ID],
	},
];

/** Whether a value is one of the mode ids. */
export function isWorkModeId(value: unknown): value is WorkModeId {
	return WORK_MODES.some(mode => mode.id === value);
}

/** Returns the definition of a mode. */
export function getWorkMode(id: WorkModeId): WorkModeDefinition {
	const mode = WORK_MODES.find(mode => mode.id === id);
	if (!mode) {
		throw new Error(`Unknown work mode: ${id}`);
	}
	return mode;
}

/**
 * Picks the mode a window starts in. A folder or workspace that was open
 * before starts in the mode it had last. A window with no folder, and a folder
 * opened for the first time, start in Chat with Agent.
 */
export function resolveStartupMode(workbenchState: WorkbenchState, savedMode: string | undefined): WorkModeId {
	if (workbenchState === WorkbenchState.EMPTY) {
		return DEFAULT_WORK_MODE;
	}
	return isWorkModeId(savedMode) ? savedMode : DEFAULT_WORK_MODE;
}

/** The text a screen reader announces when the mode changes, like "Explore Data mode". */
export function workModeAnnouncement(mode: WorkModeDefinition): string {
	return localize('positron.workModes.announce', "{0} mode", mode.label.value);
}

/** The current mode of this window. Set only while work modes are on. */
export const PositronWorkModeContext = new RawContextKey<WorkModeId | undefined>('positronWorkMode', undefined, localize('positron.workModes.currentContext', "The current work mode of the window."));

/**
 * Whether work modes are on in this window. Set once at startup from the
 * setting, so a `when` clause does not change until the window reloads.
 */
export const PositronWorkModesEnabledContext = new RawContextKey<boolean>('positronWorkModes.enabled', false, localize('positron.workModes.enabledContext', "Whether work modes are on in this window."));

export const IPositronWorkModeService = createDecorator<IPositronWorkModeService>('positronWorkModeService');

/** Owns the current work mode of this window. */
export interface IPositronWorkModeService {
	readonly _serviceBrand: undefined;

	/** Whether work modes are on, read from the setting at startup. */
	readonly enabled: boolean;

	/** The modes, in the order the mode list shows them. */
	readonly modes: readonly WorkModeDefinition[];

	/** The current mode of this window. */
	readonly current: WorkModeId;

	/** Fires when the current mode changes. */
	readonly onDidChangeMode: Event<WorkModeId>;

	/**
	 * Makes a mode current and shows its content in the left column.
	 *
	 * @param id The mode to switch to. Picking the current mode shows its
	 * content again, for example after a keybinding opened Search.
	 * @param options.source `user` when the user picked the mode. Only a user
	 * pick runs the mode's `onEnter`. Defaults to `user`.
	 */
	setMode(id: WorkModeId, options?: { source: 'user' | 'restore' }): Promise<void>;
}
