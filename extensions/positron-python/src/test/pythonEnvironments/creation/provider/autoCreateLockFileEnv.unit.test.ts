/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { assert } from 'chai';
import * as path from 'path';
import * as sinon from 'sinon';
import { Observable } from 'rxjs';
import { Uri } from 'vscode';
import * as rawProcessApis from '../../../../client/common/process/rawProcessApis';
import * as windowApis from '../../../../client/common/vscodeApis/windowApis';
import * as browserApis from '../../../../client/common/vscodeApis/browserApis';
import * as commonUtils from '../../../../client/pythonEnvironments/creation/common/commonUtils';
import * as uvPythonInstaller from '../../../../client/pythonEnvironments/common/environmentManagers/uvPythonInstaller';
import * as pixiModule from '../../../../client/pythonEnvironments/common/environmentManagers/pixi';
import * as uvApis from '../../../../client/pythonEnvironments/common/environmentManagers/uv';
import * as platformApis from '../../../../client/common/utils/platform';
import { Output } from '../../../../client/common/process/types';
import { EXTENSION_ROOT_DIR_FOR_TESTS } from '../../../constants';
import {
    autoSyncUvEnv,
    syncUvEnv,
    autoInstallPixiEnv,
    showPixiNotInstalledWarning,
} from '../../../../client/pythonEnvironments/creation/provider/autoCreateLockFileEnv';
import { IPythonRuntimeManager } from '../../../../client/positron/manager';
import { isCreatingEnvironment } from '../../../../client/pythonEnvironments/creation/createEnvApi';
import { Common, Interpreters } from '../../../../client/common/utils/localize';

suite('Auto Create Lock File Env', () => {
    const workspace = {
        uri: Uri.file(path.join(EXTENSION_ROOT_DIR_FOR_TESTS, 'src', 'testMultiRootWkspc', 'workspace1')),
        name: 'workspace1',
        index: 0,
    };

    let execObservableStub: sinon.SinonStub;
    let withProgressStub: sinon.SinonStub;
    let showWarningMessageStub: sinon.SinonStub;
    let launchStub: sinon.SinonStub;
    let selectLanguageRuntimeFromPathStub: sinon.SinonStub;
    let runtimeManager: IPythonRuntimeManager;

    function execResult(exitCode: number, line: string) {
        const out = new Observable<Output<string>>((subscriber) => {
            subscriber.next({ source: 'stdout', out: line });
            subscriber.complete();
        });
        return { proc: { exitCode }, out, dispose: sinon.stub() };
    }

    function stubSuccessfulExec(): void {
        execObservableStub.returns(execResult(0, 'ok\n'));
    }

    function stubFailingExec(): void {
        execObservableStub.returns(execResult(1, 'boom\n'));
    }

    /**
     * Records whether the creation flag is up while the command runs and while the runtime is
     * selected, so a test can check that the new-environment prompt stays quiet throughout.
     */
    function recordCreationFlag(exitCode: number): { duringCommand?: boolean; duringSelect?: boolean } {
        const recorded: { duringCommand?: boolean; duringSelect?: boolean } = {};
        execObservableStub.callsFake(() => {
            recorded.duringCommand = isCreatingEnvironment();
            return execResult(exitCode, exitCode === 0 ? 'ok\n' : 'boom\n');
        });
        selectLanguageRuntimeFromPathStub.callsFake(async () => {
            recorded.duringSelect = isCreatingEnvironment();
        });
        return recorded;
    }

    setup(() => {
        execObservableStub = sinon.stub(rawProcessApis, 'execObservable');
        sinon
            .stub(uvApis, 'execObservableLocatedUv')
            .callsFake(async (args, options) => rawProcessApis.execObservable('uv', args, options));
        withProgressStub = sinon.stub(windowApis, 'withProgress');
        withProgressStub.callsFake(async (_options, task) => task({ report: sinon.stub() }, undefined));
        showWarningMessageStub = sinon.stub(windowApis, 'showWarningMessage');
        launchStub = sinon.stub(browserApis, 'launch');
        selectLanguageRuntimeFromPathStub = sinon.stub();
        runtimeManager = {
            selectLanguageRuntimeFromPath: selectLanguageRuntimeFromPathStub,
        } as unknown as IPythonRuntimeManager;
    });

    teardown(() => {
        sinon.restore();
        // A leaked hold would silence the prompt in every later test, so fail where it starts.
        assert.isFalse(isCreatingEnvironment(), 'a test leaked the creation hold');
    });

    suite('autoSyncUvEnv', () => {
        let ensureUvInstalledStub: sinon.SinonStub;

        setup(() => {
            ensureUvInstalledStub = sinon.stub(uvPythonInstaller, 'ensureUvInstalled');
        });

        test('uv missing and user declines install: does not run uv sync', async () => {
            ensureUvInstalledStub.resolves({ ok: false });

            await autoSyncUvEnv(workspace, runtimeManager);

            sinon.assert.notCalled(execObservableStub);
            sinon.assert.notCalled(selectLanguageRuntimeFromPathStub);
        });

        test('uv installed: runs uv sync in workspace root and selects the resulting venv', async () => {
            ensureUvInstalledStub.resolves({ ok: true });
            stubSuccessfulExec();

            await autoSyncUvEnv(workspace, runtimeManager);

            sinon.assert.calledOnce(execObservableStub);
            const [command, args, options] = execObservableStub.firstCall.args;
            assert.strictEqual(command, 'uv');
            assert.deepStrictEqual(args, ['sync']);
            assert.strictEqual(options.cwd, workspace.uri.fsPath);

            sinon.assert.calledOnceWithExactly(
                selectLanguageRuntimeFromPathStub,
                commonUtils.getVenvExecutable(workspace),
                true,
            );
        });

        test('holds the creation flag while uv sync runs and the console starts', async () => {
            ensureUvInstalledStub.resolves({ ok: true });
            const recorded = recordCreationFlag(0);

            await autoSyncUvEnv(workspace, runtimeManager);

            assert.deepStrictEqual(
                { ...recorded, after: isCreatingEnvironment() },
                { duringCommand: true, duringSelect: true, after: false },
            );
        });

        test('uv sync fails: the creation flag drops', async () => {
            ensureUvInstalledStub.resolves({ ok: true });
            const recorded = recordCreationFlag(1);

            await autoSyncUvEnv(workspace, runtimeManager);

            assert.deepStrictEqual(
                { duringCommand: recorded.duringCommand, after: isCreatingEnvironment() },
                { duringCommand: true, after: false },
            );
        });

        test('uv sync: selects the UV_PROJECT_ENVIRONMENT env, resolved against the workspace root', async () => {
            sinon.stub(process, 'env').value({ ...process.env, UV_PROJECT_ENVIRONMENT: 'envs/project' });
            sinon.stub(platformApis, 'isWindows').returns(false);
            stubSuccessfulExec();
            selectLanguageRuntimeFromPathStub.resolves('runtime-id');

            await syncUvEnv(workspace, runtimeManager);

            sinon.assert.calledOnceWithExactly(
                selectLanguageRuntimeFromPathStub,
                path.join(workspace.uri.fsPath, 'envs', 'project', 'bin', 'python'),
                true,
            );
        });

        test('uv sync: shows an error when the new venv cannot be selected, and still reports success', async () => {
            stubSuccessfulExec();
            selectLanguageRuntimeFromPathStub.resolves(undefined);
            const showErrorStub = sinon.stub(commonUtils, 'showPositronErrorMessageWithLogs').resolves();
            const venvPython = commonUtils.getVenvExecutable(workspace);

            const succeeded = await syncUvEnv(workspace, runtimeManager);

            assert.deepStrictEqual(
                { succeeded, errors: showErrorStub.args },
                { succeeded: true, errors: [[Interpreters.environmentSessionStartFailed(venvPython)]] },
            );
        });

        test('uv sync fails: does not select a runtime', async () => {
            ensureUvInstalledStub.resolves({ ok: true });
            stubFailingExec();

            await autoSyncUvEnv(workspace, runtimeManager);

            sinon.assert.notCalled(selectLanguageRuntimeFromPathStub);
        });
    });

    suite('showPixiNotInstalledWarning', () => {
        test('clicking Learn More opens the install docs', async () => {
            showWarningMessageStub.resolves(Common.learnMore);

            await showPixiNotInstalledWarning();

            sinon.assert.calledOnce(launchStub);
        });

        test('dismissing does not open the install docs', async () => {
            showWarningMessageStub.resolves(undefined);

            await showPixiNotInstalledWarning();

            sinon.assert.notCalled(launchStub);
        });
    });

    suite('autoInstallPixiEnv', () => {
        test('pixi installed: runs pixi install and selects the default environment interpreter', async () => {
            sinon.stub(platformApis, 'isWindows').returns(false);
            const pixi = {
                command: 'pixi',
                getPixiInfo: sinon.stub().resolves({
                    environments_info: [{ name: 'default', prefix: '/proj/.pixi/envs/default' }],
                }),
            };
            stubSuccessfulExec();

            await autoInstallPixiEnv(workspace, pixi as unknown as pixiModule.Pixi, runtimeManager);

            sinon.assert.calledOnce(execObservableStub);
            const [command, args, options] = execObservableStub.firstCall.args;
            assert.strictEqual(command, 'pixi');
            assert.deepStrictEqual(args, ['install']);
            assert.strictEqual(options.cwd, workspace.uri.fsPath);

            sinon.assert.calledOnceWithExactly(
                selectLanguageRuntimeFromPathStub,
                path.join('/proj/.pixi/envs/default', 'bin', 'python'),
                true,
            );
        });

        test('holds the creation flag while pixi install runs and the console starts', async () => {
            const pixi = {
                command: 'pixi',
                getPixiInfo: sinon.stub().resolves({
                    environments_info: [{ name: 'default', prefix: '/proj/.pixi/envs/default' }],
                }),
            };
            const recorded = recordCreationFlag(0);

            await autoInstallPixiEnv(workspace, pixi as unknown as pixiModule.Pixi, runtimeManager);

            assert.deepStrictEqual(
                { ...recorded, after: isCreatingEnvironment() },
                { duringCommand: true, duringSelect: true, after: false },
            );
        });

        test('pixi install: shows an error when the new environment cannot be selected', async () => {
            sinon.stub(platformApis, 'isWindows').returns(false);
            const pixi = {
                command: 'pixi',
                getPixiInfo: sinon.stub().resolves({
                    environments_info: [{ name: 'default', prefix: '/proj/.pixi/envs/default' }],
                }),
            };
            stubSuccessfulExec();
            selectLanguageRuntimeFromPathStub.resolves(undefined);
            const showErrorStub = sinon.stub(commonUtils, 'showPositronErrorMessageWithLogs').resolves();

            await autoInstallPixiEnv(workspace, pixi as unknown as pixiModule.Pixi, runtimeManager);

            assert.deepStrictEqual(showErrorStub.args, [
                [Interpreters.environmentSessionStartFailed(path.join('/proj/.pixi/envs/default', 'bin', 'python'))],
            ]);
        });

        test('pixi install fails: does not select a runtime', async () => {
            const pixi = {
                command: 'pixi',
                getPixiInfo: sinon.stub().resolves({
                    environments_info: [{ name: 'default', prefix: '/proj/.pixi/envs/default' }],
                }),
            };
            stubFailingExec();

            await autoInstallPixiEnv(workspace, pixi as unknown as pixiModule.Pixi, runtimeManager);

            sinon.assert.notCalled(selectLanguageRuntimeFromPathStub);
        });

        test('no default environment found after install: does not select a runtime', async () => {
            const pixi = {
                command: 'pixi',
                getPixiInfo: sinon.stub().resolves({ environments_info: [] }),
            };
            stubSuccessfulExec();

            await autoInstallPixiEnv(workspace, pixi as unknown as pixiModule.Pixi, runtimeManager);

            sinon.assert.notCalled(selectLanguageRuntimeFromPathStub);
        });
    });
});
