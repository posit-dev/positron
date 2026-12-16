/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { UiClientInstance } from '../../common/languageRuntimeUiClient.js';
import { ShowUrlEvent } from '../../common/positronUiComm.js';
import { TestUiClientInstance } from './testUiClientInstance.js';

describe('Positron - UiClientInstance', () => {
	const disposables = ensureNoLeakedDisposables();

	it('passes a ShowUrl event on with the URL that the runtime sent', () => {
		const resolveExternalUri = vi.fn();
		const client = new TestUiClientInstance('ui-1');
		const uiClient = disposables.add(new UiClientInstance(
			client,
			stubInterface<ICommandService>(),
			stubInterface<ILogService>(),
			stubInterface<IOpenerService>({ resolveExternalUri }),
			stubInterface<IConfigurationService>(),
			stubInterface<IWorkbenchEnvironmentService>({ remoteAuthority: 'server.example.com' }),
		));
		const shown: ShowUrlEvent[] = [];
		disposables.add(uiClient.onDidShowUrl(e => shown.push(e)));

		client.receiveData({ data: { jsonrpc: '2.0', method: 'show_url', params: { url: 'http://127.0.0.1:5306/gadget' } } });

		expect({ shown, resolved: resolveExternalUri.mock.calls.length })
			.toEqual({ shown: [{ url: 'http://127.0.0.1:5306/gadget' }], resolved: 0 });
	});
});
