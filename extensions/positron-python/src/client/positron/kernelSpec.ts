/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as portfinder from 'portfinder';
// eslint-disable-next-line import/no-unresolved
import * as positron from 'positron';
import * as path from 'path';
import * as os from 'os';
import { IServiceContainer } from '../ioc/types';
import { traceInfo } from '../logging';
import { IConfigurationService } from '../common/types';
import { EXTENSION_ROOT_DIR } from '../common/constants';
import { JupyterKernelSpec } from '../positron-supervisor.d';
import { IEnvironmentVariablesProvider } from '../common/variables/types';
import { isCondaEnvironment } from '../pythonEnvironments/common/environmentManagers/conda';
import { PythonRuntimeExtraData } from './runtime';

/**
 * Creates the Jupyter kernel spec that launches a Python session.
 */
export async function createPythonKernelSpec(
    serviceContainer: IServiceContainer,
    runtimeMetadata: positron.LanguageRuntimeMetadata,
    sessionMetadata: positron.RuntimeSessionMetadata,
): Promise<JupyterKernelSpec> {
    const configService = serviceContainer.get<IConfigurationService>(IConfigurationService);
    const environmentVariablesProvider =
        serviceContainer.get<IEnvironmentVariablesProvider>(IEnvironmentVariablesProvider);
    const extraData = runtimeMetadata.extraRuntimeData as PythonRuntimeExtraData;

    // Check Python kernel debug and log level settings
    // NOTE: We may need to pass a resource to getSettings to support multi-root workspaces
    traceInfo('createPythonSession: getting extension runtime settings');

    const settings = configService.getSettings();
    const debug = settings.languageServerDebug;
    const logLevel = settings.languageServerLogLevel;
    const { quietMode } = settings;

    // If required, also locate an available port for the debugger
    traceInfo('createPythonSession: locating available debug port');
    let debugPort;
    if (debug) {
        if (debugPort === undefined) {
            debugPort = 5678; // Default port for debugpy
        }
        debugPort = await portfinder.getPortPromise({ port: debugPort });
    }

    const command = extraData.pythonPath;
    const lsScriptPath = path.join(EXTENSION_ROOT_DIR, 'python_files', 'posit', 'positron_language_server.py');
    const args = [
        command,
        lsScriptPath,
        '-f',
        '{connection_file}',
        '--logfile',
        '{log_file}',
        `--loglevel=${logLevel}`,
        `--session-mode=${sessionMetadata.sessionMode}`,
    ];
    if (debugPort) {
        args.push(`--debugport=${debugPort}`);
    }
    if (quietMode) {
        args.push('--quiet');
    }

    const env = await environmentVariablesProvider.getEnvironmentVariables();

    // On Windows, conda environments need additional library paths (Library/bin, etc.)
    // for DLL loading. Without these, Python could crash with STATUS_FATAL_USER_CALLBACK_EXCEPTION
    // when importing packages with native dependencies like numpy, matplotlib, etc.
    // See: https://github.com/posit-dev/positron/issues/9740
    if (os.platform() === 'win32' && (await isCondaEnvironment(extraData.pythonPath))) {
        const root = path.dirname(extraData.pythonPath);
        const condaPaths = [
            path.join(root, 'Library', 'bin'),
            path.join(root, 'Library', 'mingw-w64', 'bin'),
            path.join(root, 'Library', 'usr', 'bin'),
            path.join(root, 'bin'),
            path.join(root, 'Scripts'),
        ].join(path.delimiter);
        env.PATH = env.PATH ? condaPaths + path.delimiter + env.PATH : condaPaths;
    }
    if (sessionMetadata.sessionMode === positron.LanguageRuntimeSessionMode.Console) {
        // Workaround to use Plotly's browser renderer. Ensures the plot is
        // displayed to fill the webview.
        env.PLOTLY_RENDERER = 'browser';
    }
    // For debugging notebook cells: https://github.com/microsoft/debugpy/issues/869
    env.PYDEVD_IPYTHON_COMPATIBLE_DEBUGGING = '1';
    const kernelSpec: JupyterKernelSpec = {
        argv: args,
        display_name: `${runtimeMetadata.runtimeName}`,
        language: 'Python',
        // On Windows, we need to use the 'signal' interrupt mode since 'message' is
        // not supported.
        interrupt_mode: os.platform() === 'win32' ? 'signal' : 'message',
        // In the future this may need to be updated to reflect the exact version of
        // the protocol supported by ipykernel. For now, use 5.3 as a lowest
        // common denominator.
        kernel_protocol_version: '5.3',
        env,
    };

    // If this Python is from a module environment, set the startup command
    // to load the required modules before starting the kernel
    if (extraData.moduleMetadata?.startupCommand) {
        kernelSpec.startup_command = extraData.moduleMetadata.startupCommand;
        traceInfo(`createPythonSession: using module startup command: ${kernelSpec.startup_command}`);
    }

    return kernelSpec;
}
