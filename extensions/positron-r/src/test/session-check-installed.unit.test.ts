/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as Sinon from 'sinon';
import * as positron from 'positron';
import * as vscode from 'vscode';
import { RSession } from '../session';
import { RSessionManager } from '../session-manager';

suite('RSession.checkInstalled', () => {
	let sandbox: Sinon.SinonSandbox;

	setup(() => {
		sandbox = Sinon.createSandbox();
		// The RSession constructor registers itself with the session manager singleton.
		sandbox.stub(RSessionManager, 'instance').get(() => ({ setSession: () => { } }));
	});

	teardown(() => sandbox.restore());

	function createSession(acceptInstall: boolean) {
		const session = new RSession(
			{ runtimeName: 'R 4.5.2', languageVersion: '4.5.2' } as positron.LanguageRuntimeMetadata,
			{ sessionId: 'r-check-installed-test', sessionMode: positron.LanguageRuntimeSessionMode.Console } as positron.RuntimeSessionMetadata,
		);
		const resetRepositoryIndex = Sinon.stub();
		const internals = session as unknown as {
			_messageEmitter: vscode.EventEmitter<positron.LanguageRuntimeMessage>;
			_packageManager: { resetRepositoryIndex: () => void };
		};
		internals._packageManager = { resetRepositoryIndex };

		const installed = { packageName: 'dplyr', packageVersion: '1.0.0', minimumVersion: '0.0.0', compatible: true };
		sandbox.stub(session, 'packageVersion').onFirstCall().resolves(null).resolves(installed);
		sandbox.stub(positron.window, 'showSimpleModalDialogPrompt').resolves(acceptInstall);
		const execute = sandbox.stub(session, 'execute').callsFake(async (_code, id) => {
			internals._messageEmitter.fire({
				parent_id: id,
				type: positron.LanguageRuntimeMessageType.State,
				state: positron.RuntimeOnlineState.Idle,
			} as positron.LanguageRuntimeState);
		});
		return { session, resetRepositoryIndex, execute };
	}

	test('clears the repository index after it installs a package', async () => {
		const { session, resetRepositoryIndex, execute } = createSession(true);

		const result = await session.checkInstalled('dplyr');

		assert.deepStrictEqual(
			{ result, executed: execute.args.map(args => args[0]), resets: resetRepositoryIndex.callCount },
			{ result: true, executed: ['install.packages("dplyr")'], resets: 1 },
		);
	});

	test('keeps the repository index when the user declines the install', async () => {
		const { session, resetRepositoryIndex, execute } = createSession(false);

		const result = await session.checkInstalled('dplyr');

		assert.deepStrictEqual(
			{ result, executed: execute.callCount, resets: resetRepositoryIndex.callCount },
			{ result: false, executed: 0, resets: 0 },
		);
	});
});
