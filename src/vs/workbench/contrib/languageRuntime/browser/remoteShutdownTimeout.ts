/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { getRemoteName } from '../../../../platform/remote/common/remoteHosts.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';

/**
 * Keeps sessions on an SSH host running for a while after the window closes or
 * loses its connection, by default.
 */
export class RemoteShutdownTimeoutContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronRemoteShutdownTimeout';

	constructor(@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService) {
		if (getRemoteName(environmentService.remoteAuthority) === 'ssh-remote') {
			Registry.as<IConfigurationRegistry>(Extensions.Configuration)
				.registerDefaultConfigurations([{ overrides: { 'kernelSupervisor.shutdownTimeout': '4' } }]);
		}
	}
}
