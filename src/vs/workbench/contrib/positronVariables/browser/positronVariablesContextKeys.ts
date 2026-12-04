/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';

/**
 * Whether there is a foreground runtime session for the Variables view to show.
 *
 * This does not say whether the session has any variables. The variables service only keeps
 * variables while the Variables view is visible, and disposes them when the view hides, so a key
 * built from them would turn false whenever the view is not in front. The runtime session
 * service keeps the foreground session either way.
 *
 * Set only while work modes are on.
 */
export const POSITRON_VARIABLES_HAS_SESSION = new RawContextKey<boolean>(
	'positronVariables.hasSession',
	false,
	localize('positron.variables.hasSessionContextKey', "Whether there is a foreground interpreter session for the Variables view to show.")
);

/**
 * Keeps the `positronVariables.hasSession` context key in step with the runtime session service.
 */
export class PositronVariablesContextKeysContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronVariablesContextKeys';

	constructor(
		@IRuntimeSessionService runtimeSessionService: IRuntimeSessionService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		// The key exists only while work modes are on.
		if (!isWorkModesEnabled()) {
			return;
		}
		const hasSession = POSITRON_VARIABLES_HAS_SESSION.bindTo(contextKeyService);
		const update = () => hasSession.set(!!runtimeSessionService.foregroundSession);
		update();
		this._register(runtimeSessionService.onDidChangeForegroundSession(update));
	}
}
