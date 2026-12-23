/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Extensions, IConfigurationNode, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { RemoteShutdownTimeoutContribution } from '../../browser/remoteShutdownTimeout.js';

describe('RemoteShutdownTimeoutContribution', () => {
	const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
	const key = 'kernelSupervisor.shutdownTimeout';
	let node: IConfigurationNode;

	beforeEach(() => {
		node = { id: 'test', properties: { [key]: { type: 'string', default: 'immediately' } } };
	});

	afterEach(() => {
		registry.deregisterConfigurations([node]);
		registry.deregisterDefaultConfigurations([{ overrides: { [key]: '4' } }]);
	});

	it.each([
		{ remoteAuthority: 'ssh-remote+host', expected: '4' },
		{ remoteAuthority: 'dev-container+abc', expected: 'immediately' },
		{ remoteAuthority: undefined, expected: 'immediately' },
	])('defaults to $expected with the remote $remoteAuthority', ({ remoteAuthority, expected }) => {
		new RemoteShutdownTimeoutContribution(stubInterface<IWorkbenchEnvironmentService>({ remoteAuthority }));
		// The supervisor extension registers the setting later.
		registry.registerConfiguration(node);

		expect(registry.getConfigurationProperties()[key].default).toBe(expected);
	});
});
