/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IExtension, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { ASSISTANT_EXTENSION_ID } from '../../common/legacyCredentialCopy.js';
import { showPositAssistantExtension } from '../../browser/showPositAssistantExtension.js';

describe('showPositAssistantExtension', () => {
	const assistant = stubInterface<IExtension>({ identifier: { id: ASSISTANT_EXTENSION_ID } });
	const executeCommand = vi.fn(async (_id: string, ..._args: unknown[]): Promise<unknown> => undefined);
	const open = vi.fn(async (_extension: IExtension | string) => { });
	const info = vi.fn((_message: string) => undefined);
	let found: IExtension[];

	function show() {
		return showPositAssistantExtension(
			stubInterface<ICommandService>({ executeCommand: executeCommand as ICommandService['executeCommand'] }),
			stubInterface<IExtensionsWorkbenchService>({
				getExtensions: (async () => found) as IExtensionsWorkbenchService['getExtensions'],
				open: open as IExtensionsWorkbenchService['open'],
			}),
			stubInterface<INotificationService>({ info: info as INotificationService['info'] }),
		);
	}

	beforeEach(() => {
		found = [assistant];
	});
	afterEach(() => setWorkModesEnabled(false));

	it('shows Posit Assistant in the Extensions view while work modes are off', async () => {
		await show();

		expect({ commands: executeCommand.mock.calls, opened: open.mock.calls.length })
			.toEqual({ commands: [['workbench.extensions.action.showExtensionsWithIds', [ASSISTANT_EXTENSION_ID]]], opened: 0 });
	});

	it('opens Posit Assistant\'s details editor while work modes are on', async () => {
		setWorkModesEnabled(true);

		await show();

		expect({ opened: open.mock.calls.map(([extension]) => extension), commands: executeCommand.mock.calls.length, messages: info.mock.calls.length })
			.toEqual({ opened: [assistant], commands: 0, messages: 0 });
	});

	it('says so when the Marketplace does not have Posit Assistant, instead of showing the side bar', async () => {
		setWorkModesEnabled(true);
		found = [];

		await show();

		expect({ messages: info.mock.calls.map(([message]) => message), commands: executeCommand.mock.calls.length, opened: open.mock.calls.length })
			.toEqual({ messages: ['Posit Assistant was not found in the Marketplace.'], commands: 0, opened: 0 });
	});
});
