/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../../base/common/themables.js';
import { RuntimeItemStandard } from './runtimeItemStandard.js';

/**
 * An action offered by a suspend runtime item: a command run with the session ID.
 */
export interface RuntimeItemSuspendAction {
	readonly label: string;
	readonly commandId: string;
	readonly icon?: ThemeIcon;
	readonly destructive?: boolean;
}

/**
 * RuntimeItemSuspend class. Shows a session that is suspending or suspended,
 * with the actions that apply.
 */
export class RuntimeItemSuspend extends RuntimeItemStandard {
	/**
	 * @param inProgress Whether the session is still suspending.
	 */
	constructor(id: string, message: string, readonly sessionId: string, readonly actions: readonly RuntimeItemSuspendAction[], readonly inProgress = false) {
		super(id, message);
	}
}
