/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { IPositronHelpService } from './positronHelpService.js';

/**
 * Whether the Help view has a help topic to show.
 *
 * Set only while work modes are on.
 */
export const POSITRON_HELP_HAS_CONTENT = new RawContextKey<boolean>(
	'positronHelp.hasContent',
	false,
	localize('positron.help.hasContentContextKey', "Whether the Help view has a help topic to show.")
);

/**
 * Keeps the `positronHelp.hasContent` context key in step with the help service.
 */
export class PositronHelpContextKeysContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronHelpContextKeys';

	constructor(
		@IPositronHelpService positronHelpService: IPositronHelpService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		// The key exists only while work modes are on.
		if (!isWorkModesEnabled()) {
			return;
		}
		const hasContent = POSITRON_HELP_HAS_CONTENT.bindTo(contextKeyService);
		const update = () => hasContent.set(!!positronHelpService.currentHelpEntry);
		update();
		this._register(positronHelpService.onDidChangeCurrentHelpEntry(update));
	}
}
