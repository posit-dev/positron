/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
// vs/test/vitest/** is allow-listed for test files (eslint.config.js), but the rule does not
// recognize src/vs/workbench/browser/<feature>/test/ as a test path, so it flags the import.
// eslint-disable-next-line local/code-import-patterns
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { FolderTemplate } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { PositronNewFolderFromTemplateAction } from '../../positronActions.js';

const { showNewFolderFlowModalDialog } = vi.hoisted(() => ({ showNewFolderFlowModalDialog: vi.fn(async () => undefined) }));
vi.mock('../../../positronNewFolderFlow/newFolderFlowModalDialog.js', () => ({ showNewFolderFlowModalDialog }));

describe('PositronNewFolderFromTemplateAction', () => {
	const accessor = stubInterface<ServicesAccessor>({});

	it('starts with no template when run with no argument', async () => {
		await new PositronNewFolderFromTemplateAction().run(accessor);

		expect(showNewFolderFlowModalDialog).toHaveBeenCalledWith(undefined);
	});

	it('starts with no template when the argument is not a template', async () => {
		// A menu can pass its own argument, such as the resource it was opened on.
		await new PositronNewFolderFromTemplateAction().run(accessor, URI.file('/projects/sales'));

		expect(showNewFolderFlowModalDialog).toHaveBeenCalledWith(undefined);
	});

	it('starts with the template it is given', async () => {
		await new PositronNewFolderFromTemplateAction().run(accessor, FolderTemplate.RProject);

		expect(showNewFolderFlowModalDialog).toHaveBeenCalledWith(FolderTemplate.RProject);
	});
});
