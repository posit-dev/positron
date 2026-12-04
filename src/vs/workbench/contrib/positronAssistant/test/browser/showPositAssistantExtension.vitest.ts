/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { ASSISTANT_EXTENSION_ID } from '../../common/legacyCredentialCopy.js';
import { showPositAssistantExtension } from '../../browser/showPositAssistantExtension.js';

describe('showPositAssistantExtension', () => {
	const executeCommand = vi.fn(async (_id: string, ..._args: unknown[]): Promise<unknown> => undefined);
	const commandService = stubInterface<ICommandService>({ executeCommand: executeCommand as ICommandService['executeCommand'] });

	afterEach(() => setWorkModesEnabled(false));

	it('shows Posit Assistant in the Extensions view while work modes are off', async () => {
		await showPositAssistantExtension(commandService);

		expect(executeCommand.mock.calls).toEqual([['workbench.extensions.action.showExtensionsWithIds', [ASSISTANT_EXTENSION_ID]]]);
	});

	it('opens Posit Assistant\'s details editor while work modes are on', async () => {
		setWorkModesEnabled(true);

		await showPositAssistantExtension(commandService);

		expect(executeCommand.mock.calls).toEqual([['extension.open', ASSISTANT_EXTENSION_ID]]);
	});
});
