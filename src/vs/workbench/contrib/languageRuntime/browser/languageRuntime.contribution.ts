/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerLanguageRuntimeActions } from './languageRuntimeActions.js';
import { registerLanguageRuntimeActionsForSmokeTests } from './languageRuntimeActionsForSmokeTests.js';
import { LanguageOrderContribution } from './languageOrderContribution.js';
import { AutoSuspendContribution } from './autoSuspend.js';
import { RemoteShutdownTimeoutContribution } from './remoteShutdownTimeout.js';
import { PositronRuntimeLanguagesContextKeyContribution } from './languageRuntimeContextKeys.js';
import { IWorkbenchContributionsRegistry, Extensions as WorkbenchExtensions, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import './languageRuntimeActions.css';
import './suspendActions.js';
// Shows `interpreters.languageOrder` in Settings as a reorder-only list.
import '../../preferences/browser/positronReorderListRenderer.js';

// Register commands
registerLanguageRuntimeActions();

// Register commands that are only available when the E2E smoke-test driver is enabled
registerLanguageRuntimeActionsForSmokeTests();

// Register the contribution that tracks language IDs with a registered
// Positron runtime, so menus/actions can scope to "this editor's language
// has a runtime" via `resourceLangId in positron.runtimeLanguageIds`.
Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(
		PositronRuntimeLanguagesContextKeyContribution,
		LifecyclePhase.Restored,
	);

// Keep the allowed values of `interpreters.languageOrder` in step with the
// installed languages.
Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(
		LanguageOrderContribution,
		LifecyclePhase.Restored,
	);

// Before extensions start, so that they see the default.
registerWorkbenchContribution2(RemoteShutdownTimeoutContribution.ID, RemoteShutdownTimeoutContribution, WorkbenchPhase.BlockStartup);

// Suspend sessions that have been idle and out of sight for a while.
Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(
		AutoSuspendContribution,
		LifecyclePhase.Restored,
	);
