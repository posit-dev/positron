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
import { listMissingPythonPackages } from '../../client/positron/missingPackages';
import { resetCondaLookupCacheForTests } from '../../client/positron/packages/condaPackageLookup';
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

            test(`${method} logs and throws when conda is not available`, async () => {
                condaService.isCondaAvailable = () => Promise.resolve(false);

                await assert.rejects(
                    () => condaPackageManager[method]('numpy', cancellationToken),
                    /conda is not available/,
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

    suite('resolvePackageName', () => {
        const condaInfo = { channels: ['https://conda.anaconda.org/conda-forge/noarch'] };
        let fetchStub: sinon.SinonStub;
        let getCondaInfoStub: sinon.SinonStub;

        const notFound = { ok: false, status: 404 } as Response;
        const found = {
            ok: true,
            status: 200,
            json: () => Promise.resolve({ distributions: [{ attrs: { subdir: 'noarch' }, labels: ['main'] }] }),
        } as Response;

        setup(() => {
            resetCondaLookupCacheForTests();
            fetchStub = sinon.stub(global, 'fetch');
            getCondaInfoStub = sinon.stub().resolves(condaInfo);
            condaService.getCondaInfo = getCondaInfoStub;
        });

        teardown(() => {
            resetCondaLookupCacheForTests();
        });

        test('returns the lowercase conda name when the package exists', async () => {
            fetchStub.resolves(found);

            assert.strictEqual(await condaPackageManager.resolvePackageName('PyYAML'), 'pyyaml');
        });

        test('returns undefined when the package does not exist', async () => {
            fetchStub.resolves(notFound);

            assert.strictEqual(await condaPackageManager.resolvePackageName('scripts-morph'), undefined);
        });

        test('repeated lookups never run conda search and reuse one answer', async () => {
            fetchStub.resolves(notFound);
            const getSpy = sinon.spy(serviceContainer, 'get');

            await condaPackageManager.resolvePackageName('scripts-morph');
            await condaPackageManager.resolvePackageName('scripts-morph');
            await condaPackageManager.resolvePackageName('scripts-morph');

            assert.deepStrictEqual(
                {
                    condaInfoCalls: getCondaInfoStub.callCount,
                    requests: fetchStub.callCount,
                    startedProcess: getSpy.calledWith(IProcessServiceFactory),
                },
                // One request for each spelling: scripts-morph and scripts_morph.
                { condaInfoCalls: 1, requests: 2, startedProcess: false },
            );
        });

        test('returns the underscore spelling when only that one exists', async () => {
            fetchStub.callsFake((url: string) => Promise.resolve(url.includes('jupyter_client') ? found : notFound));

            assert.strictEqual(await condaPackageManager.resolvePackageName('jupyter-client'), 'jupyter_client');
        });

        test('offers the Python package when conda uses the import name for something else', async () => {
            // Every name exists, as `git` and `graphviz` do on conda-forge.
            fetchStub.resolves(found);
            const missingSession = {
                metadata: { sessionId: 'python-1' },
                callMethod: sinon.stub().resolves(['git', 'graphviz', 'torch', 'cv2']),
            };

            const missing = await listMissingPythonPackages(missingSession, condaPackageManager, {
                code: 'import git, graphviz, torch, cv2',
            });

            assert.deepStrictEqual(
                missing.map((pkg) => pkg.name),
                ['gitpython', 'python-graphviz', 'pytorch', 'py-opencv'],
            );
        });

        test('finds the underscore spelling when a private channel cannot be checked', async () => {
            getCondaInfoStub.resolves({
                channels: [...condaInfo.channels, 'https://artifactory.example.com/conda/noarch'],
            });
            fetchStub.callsFake((url: string) => Promise.resolve(url.includes('line_profiler') ? found : notFound));

            assert.strictEqual(await condaPackageManager.resolvePackageName('line-profiler'), 'line_profiler');
        });

        test('rejects a miss when a private channel cannot be checked', async () => {
            getCondaInfoStub.resolves({
                channels: [...condaInfo.channels, 'https://artifactory.example.com/conda/noarch'],
            });
            fetchStub.resolves(notFound);

            await assert.rejects(condaPackageManager.resolvePackageName('line-profiler'), /cannot be checked/);
        });

        test('stops waiting when cancelled, without logging a failure or losing the answer', async () => {
            const warnStub = sinon.stub(logging, 'traceWarn');
            let respond!: (response: Response) => void;
            fetchStub.returns(
                new Promise<Response>((resolve) => {
                    respond = resolve;
                }),
            );
            const source = new vscode.CancellationTokenSource();

            const cancelled = condaPackageManager.resolvePackageName('numpy', source.token);
            const other = condaPackageManager.resolvePackageName('numpy');
            source.cancel();

            // The request is still pending here, so this can only settle through the token.
            await assert.rejects(cancelled, (error) => error instanceof vscode.CancellationError);
            respond(found);
            assert.strictEqual(await other, 'numpy');
            assert.deepStrictEqual(
                { requests: fetchStub.callCount, warnings: warnStub.callCount },
                { requests: 1, warnings: 0 },
            );
        }).timeout(2000);

        test('logs a failed lookup only once', async () => {
            const warnStub = sinon.stub(logging, 'traceWarn');
            fetchStub.rejects(new TypeError('fetch failed'));

            await assert.rejects(condaPackageManager.resolvePackageName('numpy'), /fetch failed/);
            await assert.rejects(condaPackageManager.resolvePackageName('polars'), /fetch failed/);

            assert.strictEqual(warnStub.callCount, 1);
        });

        test('concurrent lookups read the channels once', async () => {
            fetchStub.resolves(found);

            await Promise.all(['numpy', 'polars'].map((name) => condaPackageManager.resolvePackageName(name)));

            assert.strictEqual(getCondaInfoStub.callCount, 1);
        });

        test('reads the channels again after 5 minutes', async () => {
            const clock = sinon.useFakeTimers();
            fetchStub.resolves(found);

            await condaPackageManager.resolvePackageName('numpy');
            clock.tick(5 * 60 * 1000 + 1);
            await condaPackageManager.resolvePackageName('numpy');

            assert.strictEqual(getCondaInfoStub.callCount, 2);
        });

        test('rejects when conda reports no channel information, and retries', async () => {
            fetchStub.resolves(found);
            getCondaInfoStub.onFirstCall().resolves(undefined);

            await assert.rejects(condaPackageManager.resolvePackageName('numpy'), /channels/);
            assert.strictEqual(await condaPackageManager.resolvePackageName('numpy'), 'numpy');
        });

        test('throws CancellationError for a cancelled token', async () => {
            const source = new vscode.CancellationTokenSource();
            source.cancel();

            await assert.rejects(
                condaPackageManager.resolvePackageName('numpy', source.token),
                (error) => error instanceof vscode.CancellationError,
            );
            assert.strictEqual(fetchStub.callCount, 0);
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
