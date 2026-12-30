/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as positron from 'positron';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { LanguageClient, State, StateChangeEvent } from 'vscode-languageclient/node';
import { IServiceContainer } from '../../client/ioc/types';
import { PythonLsp } from '../../client/positron/lsp';
import { mock } from './utils';

const TIMEOUT_MESSAGE = 'Timed out after 2 seconds waiting for client to stop.';

suite('PythonLsp deactivate', () => {
    let clock: sinon.SinonFakeTimers;
    let appendLine: sinon.SinonStub;
    let onDidChangeState: vscode.EventEmitter<StateChangeEvent>;

    setup(() => {
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        onDidChangeState = new vscode.EventEmitter();
        appendLine = sinon.stub();
    });

    teardown(() => {
        clock.restore();
        onDidChangeState.dispose();
        sinon.restore();
    });

    /** A `PythonLsp` with a running client whose `stop()` runs the given callback. */
    function runningLsp(stop: () => void): PythonLsp {
        const lsp = new PythonLsp(
            mock<IServiceContainer>({}),
            '3.14.0',
            {},
            mock<positron.RuntimeSessionMetadata>({ sessionId: 'python-1' }),
        );
        const client = mock<LanguageClient>({
            needsStop: () => true,
            error: sinon.stub(),
            onDidChangeState: onDidChangeState.event,
            stop: async () => stop(),
        });
        // The real client and channel need a language server and an extension host.
        Object.assign(lsp, {
            _client: client,
            _initializing: Promise.resolve(),
            _outputChannel: mock<vscode.LogOutputChannel>({ appendLine }),
        });
        return lsp;
    }

    test('Does not log a timeout after the client stops', async () => {
        const lsp = runningLsp(() => onDidChangeState.fire({ oldState: State.Running, newState: State.Stopped }));

        await lsp.deactivate();
        await clock.tickAsync(2000);

        sinon.assert.calledWith(appendLine, 'Client stopped');
        sinon.assert.neverCalledWith(appendLine, TIMEOUT_MESSAGE);
    });

    test('Logs a timeout and rejects when the client does not stop', async () => {
        const lsp = runningLsp(() => undefined);

        const rejects = assert.rejects(lsp.deactivate(), { message: TIMEOUT_MESSAGE });
        await clock.tickAsync(2000);
        await rejects;

        sinon.assert.calledWith(appendLine, TIMEOUT_MESSAGE);
    });
});
