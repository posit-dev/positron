/* eslint-disable @typescript-eslint/no-empty-function */
/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { interfaces } from 'inversify';
// eslint-disable-next-line import/no-unresolved
import * as positron from 'positron';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { IProcessService, IProcessServiceFactory } from '../../client/common/process/types';
import { ITerminalService, ITerminalServiceFactory } from '../../client/common/terminal/types';
import { IComponentAdapter, ICondaService } from '../../client/interpreter/contracts';
import { IServiceContainer } from '../../client/ioc/types';
import * as logging from '../../client/logging';
import { CondaPackageManager } from '../../client/positron/packages/condaPackageManager';
import { MessageEmitter, PackageSession } from '../../client/positron/packages/types';
import { mock } from './utils';

const BUNDLE = '/ext/python_files/lib/ipykernel/py3';
const SITE = '/env/lib/python3.12/site-packages';

suite('Conda Package Manager', () => {
    let condaPackageManager: CondaPackageManager;
    let serviceContainer: IServiceContainer;
    let condaService: ICondaService;
    let componentAdapter: IComponentAdapter;
    let terminalService: ITerminalService;
    let messageEmitter: MessageEmitter;
    let session: PackageSession;
    let sendCommandStub: sinon.SinonStub;
    let cancellationToken: vscode.CancellationToken;

    const pythonPath = '/path/to/conda/envs/myenv/bin/python';
    const condaEnvPath = '/path/to/conda/envs/myenv';
    const condaFile = '/path/to/conda';

    setup(() => {
        cancellationToken = new vscode.CancellationTokenSource().token;
        sendCommandStub = sinon.stub().resolves();

        terminalService = mock<ITerminalService>({
            show: () => Promise.resolve(),
            sendCommand: sendCommandStub,
        });

        const terminalServiceFactory = mock<ITerminalServiceFactory>({
            getTerminalService: () => terminalService,
        });

        condaService = mock<ICondaService>({
            isCondaAvailable: () => Promise.resolve(true),
            getCondaFile: () => Promise.resolve(condaFile),
        });

        componentAdapter = mock<IComponentAdapter>({
            getCondaEnvironment: () => Promise.resolve({ name: 'myenv', path: condaEnvPath }),
        });

        serviceContainer = mock<IServiceContainer>({
            get: <T>(serviceIdentifier: interfaces.ServiceIdentifier<T>) => {
                switch (serviceIdentifier) {
                    case ICondaService:
                        return condaService as T;
                    case IComponentAdapter:
                        return componentAdapter as T;
                    case ITerminalServiceFactory:
                        return terminalServiceFactory as T;
                    default:
                        return undefined as T;
                }
            },
        });

        messageEmitter = mock<MessageEmitter>({
            fire: () => {},
        });

        session = mock<PackageSession>({
            callMethod: () => Promise.resolve([]),
        });

        condaPackageManager = new CondaPackageManager(pythonPath, messageEmitter, serviceContainer, session);
    });

    teardown(() => {
        sinon.restore();
    });

    test('getPackages classifies bundled packages and drops kernel-only fields', async () => {
        (session as { bundledIpykernelPaths?: string[] }).bundledIpykernelPaths = [BUNDLE];
        session.callMethod = sinon
            .stub()
            .withArgs('getPackagesInstalled')
            .resolves([
                { id: 'pandas-2.2.0', name: 'pandas', displayName: 'pandas', version: '2.2.0', location: SITE },
                {
                    id: 'tornado-6.5.7',
                    name: 'tornado',
                    displayName: 'tornado',
                    version: '6.5.7',
                    location: BUNDLE,
                    shadowed: [{ version: '6.4.0', location: SITE }],
                },
            ]);

        const packages = await condaPackageManager.getPackages();

        assert.deepStrictEqual(packages, [
            { id: 'pandas-2.2.0', name: 'pandas', displayName: 'pandas', version: '2.2.0' },
            {
                id: 'tornado-6.5.7',
                name: 'tornado',
                displayName: 'tornado',
                version: '6.5.7',
                bundled: true,
                environmentVersion: '6.4.0',
            },
        ]);
    });

    suite('installPackages', () => {
        test('installs single package with conda install', async () => {
            const packages: positron.PackageSpec[] = [{ name: 'numpy' }];

            await condaPackageManager.installPackages(packages, cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [executable, args] = sendCommandStub.firstCall.args;
            assert.strictEqual(executable, condaFile);
            assert.deepStrictEqual(args, ['install', '--prefix', condaEnvPath, '-y', 'numpy']);
        });

        test('installs multiple packages', async () => {
            const packages: positron.PackageSpec[] = [{ name: 'numpy' }, { name: 'pandas' }];

            await condaPackageManager.installPackages(packages, cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [, args] = sendCommandStub.firstCall.args;
            assert.deepStrictEqual(args, ['install', '--prefix', condaEnvPath, '-y', 'numpy', 'pandas']);
        });

        test('installs package with specific version', async () => {
            const packages: positron.PackageSpec[] = [{ name: 'numpy', version: '1.24.0' }];

            await condaPackageManager.installPackages(packages, cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [, args] = sendCommandStub.firstCall.args;
            assert.deepStrictEqual(args, ['install', '--prefix', condaEnvPath, '-y', 'numpy==1.24.0']);
        });

        test('does nothing for empty package list', async () => {
            await condaPackageManager.installPackages([], cancellationToken);

            sinon.assert.notCalled(sendCommandStub);
        });
    });

    suite('uninstallPackages', () => {
        test('uninstalls single package with conda remove', async () => {
            await condaPackageManager.uninstallPackages(['numpy'], cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [executable, args] = sendCommandStub.firstCall.args;
            assert.strictEqual(executable, condaFile);
            assert.deepStrictEqual(args, ['remove', '--prefix', condaEnvPath, '-y', 'numpy']);
        });

        test('uninstalls multiple packages', async () => {
            await condaPackageManager.uninstallPackages(['numpy', 'pandas'], cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [, args] = sendCommandStub.firstCall.args;
            assert.deepStrictEqual(args, ['remove', '--prefix', condaEnvPath, '-y', 'numpy', 'pandas']);
        });

        test('does nothing for empty package list', async () => {
            await condaPackageManager.uninstallPackages([], cancellationToken);

            sinon.assert.notCalled(sendCommandStub);
        });
    });

    suite('updatePackages', () => {
        test('updates single package with conda update', async () => {
            const packages: positron.PackageSpec[] = [{ name: 'numpy' }];

            await condaPackageManager.updatePackages(packages, cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [executable, args] = sendCommandStub.firstCall.args;
            assert.strictEqual(executable, condaFile);
            assert.deepStrictEqual(args, ['install', '--prefix', condaEnvPath, '-y', 'numpy']);
        });

        test('updates multiple packages', async () => {
            const packages: positron.PackageSpec[] = [{ name: 'numpy' }, { name: 'pandas' }];

            await condaPackageManager.updatePackages(packages, cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [, args] = sendCommandStub.firstCall.args;
            assert.deepStrictEqual(args, ['install', '--prefix', condaEnvPath, '-y', 'numpy', 'pandas']);
        });

        test('does nothing for empty package list', async () => {
            await condaPackageManager.updatePackages([], cancellationToken);

            sinon.assert.notCalled(sendCommandStub);
        });
    });

    suite('updateAllPackages', () => {
        test('updates all packages with conda update --all', async () => {
            await condaPackageManager.updateAllPackages(cancellationToken);

            sinon.assert.calledOnce(sendCommandStub);
            const [executable, args] = sendCommandStub.firstCall.args;
            assert.strictEqual(executable, condaFile);
            assert.deepStrictEqual(args, ['update', '--prefix', condaEnvPath, '--all', '-y']);
        });
    });

    suite('search', () => {
        let execStub: sinon.SinonStub;
        let traceWarnStub: sinon.SinonStub;

        setup(() => {
            execStub = sinon.stub();
            traceWarnStub = sinon.stub(logging, 'traceWarn');
            const processServiceFactory = mock<IProcessServiceFactory>({
                create: () => Promise.resolve(mock<IProcessService>({ exec: execStub })),
            });
            const baseContainer = serviceContainer;
            serviceContainer = mock<IServiceContainer>({
                get: <T>(serviceIdentifier: interfaces.ServiceIdentifier<T>) =>
                    serviceIdentifier === IProcessServiceFactory
                        ? (processServiceFactory as T)
                        : baseContainer.get<T>(serviceIdentifier),
            });
            condaPackageManager = new CondaPackageManager(pythonPath, messageEmitter, serviceContainer, session);
        });

        // Old conda-forge builds have no timestamp.
        const searchOutput = JSON.stringify({
            numpy: [
                { version: '1.9.3', build: 'old' },
                { version: '2.1.0', timestamp: 2000 },
                { version: '2.0.0', timestamp: 1000 },
            ],
        });

        test('searchPackages accepts builds without a timestamp', async () => {
            execStub.resolves({ stdout: searchOutput });

            const packages = await condaPackageManager.searchPackages('numpy', cancellationToken);

            assert.deepStrictEqual(packages, [{ id: 'numpy', name: 'numpy', displayName: 'numpy', version: '2.1.0' }]);
        });

        test('searchPackageVersions sorts builds without a timestamp last', async () => {
            execStub.resolves({ stdout: searchOutput });

            const versions = await condaPackageManager.searchPackageVersions('numpy', cancellationToken);

            assert.deepStrictEqual(versions, ['2.1.0', '2.0.0', '1.9.3']);
        });

        // conda 26.3.0 and later use the second name.
        ['PackagesNotFoundError', 'PackagesNotFoundInChannelsError'].forEach((exceptionName) => {
            test(`a search with no matches (${exceptionName}) is empty and logs no warning`, async () => {
                execStub.resolves({
                    stdout: JSON.stringify({
                        error: `${exceptionName}: The following packages are not available`,
                        exception_name: exceptionName,
                    }),
                });

                const packages = await condaPackageManager.searchPackages('nothing', cancellationToken);
                const versions = await condaPackageManager.searchPackageVersions('nothing', cancellationToken);

                assert.deepStrictEqual({ packages, versions }, { packages: [], versions: [] });
                sinon.assert.notCalled(traceWarnStub);
            });
        });

        const searchMethods = ['searchPackages', 'searchPackageVersions'] as const;
        searchMethods.forEach((method) => {
            test(`${method} logs and throws a conda error`, async () => {
                execStub.resolves({
                    stdout: JSON.stringify({
                        error: 'CondaHTTPError: HTTP 000 CONNECTION FAILED',
                        exception_name: 'CondaHTTPError',
                    }),
                });

                await assert.rejects(
                    () => condaPackageManager[method]('numpy', cancellationToken),
                    /HTTP 000 CONNECTION FAILED/,
                );
                sinon.assert.calledOnce(traceWarnStub);
            });

            test(`${method} logs and throws for invalid output`, async () => {
                execStub.resolves({ stdout: JSON.stringify({ numpy: [{ version: '1.0', timestamp: 'bad' }] }) });

                await assert.rejects(
                    () => condaPackageManager[method]('numpy', cancellationToken),
                    /Expected timestamp at numpy\[0\] to be a number/,
                );
                sinon.assert.calledOnce(traceWarnStub);
            });

            test(`${method} logs no warning when canceled while conda runs`, async () => {
                const source = new vscode.CancellationTokenSource();
                // Cancellation kills conda, and exec resolves with the output so far.
                execStub.callsFake(async () => {
                    source.cancel();
                    return { stdout: '' };
                });

                await assert.rejects(
                    () => condaPackageManager[method]('numpy', source.token),
                    (e) => e instanceof vscode.CancellationError,
                );
                sinon.assert.notCalled(traceWarnStub);
            });
        });
    });

    suite('error handling', () => {
        test('throws error when conda is not available', async () => {
            condaService = mock<ICondaService>({
                isCondaAvailable: () => Promise.resolve(false),
                getCondaFile: () => Promise.resolve(condaFile),
            });

            serviceContainer = mock<IServiceContainer>({
                get: <T>(serviceIdentifier: interfaces.ServiceIdentifier<T>) => {
                    switch (serviceIdentifier) {
                        case ICondaService:
                            return condaService as T;
                        case IComponentAdapter:
                            return componentAdapter as T;
                        case ITerminalServiceFactory:
                            return mock<ITerminalServiceFactory>({
                                getTerminalService: () => terminalService,
                            }) as T;
                        default:
                            return undefined as T;
                    }
                },
            });

            condaPackageManager = new CondaPackageManager(pythonPath, messageEmitter, serviceContainer, session);

            await assert.rejects(
                () => condaPackageManager.installPackages([{ name: 'numpy' }], cancellationToken),
                /conda is not available/,
            );
        });

        test('throws error when environment prefix cannot be determined', async () => {
            componentAdapter = mock<IComponentAdapter>({
                getCondaEnvironment: () => Promise.resolve(undefined),
            });

            serviceContainer = mock<IServiceContainer>({
                get: <T>(serviceIdentifier: interfaces.ServiceIdentifier<T>) => {
                    switch (serviceIdentifier) {
                        case ICondaService:
                            return condaService as T;
                        case IComponentAdapter:
                            return componentAdapter as T;
                        case ITerminalServiceFactory:
                            return mock<ITerminalServiceFactory>({
                                getTerminalService: () => terminalService,
                            }) as T;
                        default:
                            return undefined as T;
                    }
                },
            });

            condaPackageManager = new CondaPackageManager(pythonPath, messageEmitter, serviceContainer, session);

            await assert.rejects(
                () => condaPackageManager.installPackages([{ name: 'numpy' }], cancellationToken),
                /Could not determine conda environment path/,
            );
        });
    });
});
