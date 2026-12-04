/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';

/**
 * Whether any console exists in the window. Unlike `positronConsoleInstanceCount`, which the
 * Console view binds in its own scope, this key is set at the workbench level, so it is
 * available before the Console view is created.
 *
 * Set only while work modes are on.
 */
export const POSITRON_CONSOLE_HAS_INSTANCES = new RawContextKey<boolean>(
	'positronConsole.hasInstances',
	false,
	localize('positron.console.hasInstancesContextKey', "Whether any console exists.")
);

/**
 * Keeps the `positronConsole.hasInstances` context key in step with the console service.
 */
export class PositronConsoleContextKeysContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronConsoleContextKeys';

	constructor(
		@IPositronConsoleService positronConsoleService: IPositronConsoleService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		// The key exists only while work modes are on.
		if (!isWorkModesEnabled()) {
			return;
		}
		const hasInstances = POSITRON_CONSOLE_HAS_INSTANCES.bindTo(contextKeyService);
		const update = () => hasInstances.set(positronConsoleService.positronConsoleInstances.length > 0);
		update();
		this._register(positronConsoleService.onDidStartPositronConsoleInstance(update));
		this._register(positronConsoleService.onDidDeletePositronConsoleInstance(update));
	}
}
