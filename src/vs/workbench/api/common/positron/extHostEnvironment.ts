/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { EnvironmentContributionFilter, EnvironmentVariableAction, ResolveTerminalEnvironmentOptions } from 'positron';
import * as extHostProtocol from './extHost.positron.protocol.js';
import { OS } from '../../../../base/common/platform.js';

export class ExtHostEnvironment implements extHostProtocol.ExtHostEnvironmentShape {

	private readonly _proxy: extHostProtocol.MainThreadEnvironmentShape;

	constructor(
		mainContext: extHostProtocol.IMainPositronContext
	) {
		this._proxy = mainContext.getProxy(extHostProtocol.MainPositronContext.MainThreadEnvironment);
	}

	public async getEnvironmentContributions(filter?: EnvironmentContributionFilter): Promise<Record<string, EnvironmentVariableAction[]>> {
		const contributions = await this._proxy.$getEnvironmentContributions(filter);
		return contributions;
	}

	public async resolveTerminalEnvironment(options: ResolveTerminalEnvironmentOptions): Promise<{ [key: string]: string }> {
		const env = await this._proxy.$resolveTerminalEnvironment(options.baseEnv, options.workspaceFolder, options.excludeExtensions ?? [], OS);
		return env as { [key: string]: string };
	}
}
