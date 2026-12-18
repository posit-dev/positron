/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { PositronNewUIEnabledContext } from '../../../services/positronNewUI/common/newUIContextKeys.js';
import { positronRightColumnGroups } from '../../../services/positronNewUI/browser/newUIRightColumnGroups.js';

/** Moves the shown tab of the last focused right column group into a new group below it. */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'positron.newUI.splitRightColumnGroupDown',
			title: localize2('positron.newUI.splitRightColumnGroupDown', "Split Right Column Group Down"),
			category: Categories.View,
			precondition: PositronNewUIEnabledContext,
			f1: true,
		});
	}

	run(_accessor: ServicesAccessor): void {
		positronRightColumnGroups.host?.split('down');
	}
});

/** Moves the shown tab of the last focused right column group into a new group to its right. */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'positron.newUI.splitRightColumnGroupRight',
			title: localize2('positron.newUI.splitRightColumnGroupRight', "Split Right Column Group Right"),
			category: Categories.View,
			precondition: PositronNewUIEnabledContext,
			f1: true,
		});
	}

	run(_accessor: ServicesAccessor): void {
		positronRightColumnGroups.host?.split('right');
	}
});

/** Puts every tab of the right column in one group. */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'positron.newUI.joinRightColumnGroups',
			title: localize2('positron.newUI.joinRightColumnGroups', "Join All Right Column Groups"),
			category: Categories.View,
			precondition: PositronNewUIEnabledContext,
			f1: true,
		});
	}

	run(_accessor: ServicesAccessor): void {
		positronRightColumnGroups.host?.joinAll();
	}
});
