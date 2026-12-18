/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as Sinon from 'sinon';
import * as vscode from 'vscode';
import * as positron from 'positron';
import { RPackageManager } from '../packages';
import { RRepositoryIndex } from '../repositoryIndex';
import { RSession } from '../session';

// Button labels. vscode.l10n.t returns the source string when no bundle is
// loaded (as in tests), so these match what the manager passes to the prompt.
const INSTALL_PAK = 'Install pak';
const OPEN_SETTINGS = 'Open Settings';

/**
 * Minimal fake RSession covering only what RPackageManager touches. `execute`
 * resolves the manager's `_execute` by reporting the runtime returning to idle.
 */
class FakeRSession {
	private readonly _emitter = new vscode.EventEmitter<positron.LanguageRuntimeMessage>();
	readonly onDidReceiveRuntimeMessage = this._emitter.event;
	readonly metadata = { sessionId: 'test-session' };

	/** Value returned for the 'pak' package (null means not installed). */
	pak: { compatible: boolean } | null = null;
	/** Whether the session reports an active renv project. */
	isRenv = false;

	/** R code passed to execute(), in order. */
	readonly executed: string[] = [];
	/** R code passed to evaluate(), in order. */
	readonly evaluated: string[] = [];
	/** RPC methods passed to callMethod(), in order. */
	readonly called: string[] = [];
	/** Installed packages that pkg_list reports, as name -> version. */
	installed: Record<string, string> = {};
	invalidateCount = 0;

	async packageVersion(pkgName: string): Promise<{ compatible: boolean } | null> {
		return pkgName === 'pak' ? this.pak : null;
	}

	async evaluate(code: string): Promise<positron.EvalResult> {
		this.evaluated.push(code);
		if (code.includes('renv::project()')) {
			return { result: this.isRenv, output: '' };
		}
		return { result: { rscript: 'Rscript', env: {}, config: 'list()' }, output: '' };
	}

	async callMethod(method: string): Promise<positron.LanguageRuntimePackage[] | null> {
		this.called.push(method);
		if (method !== 'pkg_list') {
			return null;
		}
		return Object.entries(this.installed).map(([name, version]) => (
			{ id: `${name}-${version}`, name, displayName: name, version }
		));
	}

	async executeSilently(): Promise<void> { }

	execute(code: string, id: string): void {
		this.executed.push(code);
		this._emitter.fire({
			parent_id: id,
			type: positron.LanguageRuntimeMessageType.State,
			state: positron.RuntimeOnlineState.Idle,
		} as positron.LanguageRuntimeState);
	}

	invalidatePackageResourceCaches(): void {
		this.invalidateCount++;
	}
}

suite('RPackageManager pak recommendation', () => {
	let sandbox: Sinon.SinonSandbox;
	let session: FakeRSession;
	let manager: RPackageManager;
	let showInfo: Sinon.SinonStub;
	let executeCommand: Sinon.SinonStub;
	let installer: 'auto' | 'pak' | 'base';

	// The recommendation is fired fire-and-forget after the operation, so let
	// pending microtasks drain before asserting on it.
	const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

	setup(() => {
		sandbox = Sinon.createSandbox();
		session = new FakeRSession();
		manager = new RPackageManager(session as unknown as RSession);
		installer = 'auto';

		sandbox.stub(vscode.workspace, 'getConfiguration').returns({
			get: (key: string, def?: unknown) => key === 'installer' ? installer : def,
		} as unknown as vscode.WorkspaceConfiguration);
		showInfo = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);
		executeCommand = sandbox.stub(vscode.commands, 'executeCommand').resolves(undefined);
	});

	teardown(() => sandbox.restore());

	test('does not block the package operation on the notification (#14195)', async () => {
		// A blocking await on a notification that never resolves would hang the
		// operation; it must complete and only then fire the recommendation.
		showInfo.callsFake(() => new Promise<string>(() => { /* never resolves */ }));

		await manager.installPackages([{ name: 'dplyr' }]);
		await flush();

		assert.deepStrictEqual(
			{ installed: session.executed, recommended: showInfo.calledOnce },
			{ installed: ['install.packages(c("dplyr"))'], recommended: true },
		);
	});

	test('recommends pak once per session when auto and pak is absent', async () => {
		await manager.installPackages([{ name: 'dplyr' }]);
		await flush();
		await manager.updatePackages([{ name: 'dplyr' }]);
		await flush();

		assert.strictEqual(showInfo.callCount, 1);
	});

	test('does not recommend pak unless the installer is auto and pak is absent', async () => {
		// pak installs silently; base has opted out; an installed pak needs no nudge.
		const scenarios: Array<{ installer: 'auto' | 'pak' | 'base'; pak: { compatible: boolean } | null }> = [
			{ installer: 'pak', pak: null },
			{ installer: 'base', pak: null },
			{ installer: 'auto', pak: { compatible: true } },
		];

		const shown: boolean[] = [];
		for (const scenario of scenarios) {
			installer = scenario.installer;
			const sess = new FakeRSession();
			sess.pak = scenario.pak;
			const mgr = new RPackageManager(sess as unknown as RSession);
			showInfo.resetHistory();

			await mgr.installPackages([{ name: 'dplyr' }]);
			await flush();
			shown.push(showInfo.called);
		}

		assert.deepStrictEqual(shown, [false, false, false]);
	});

	test('Install pak installs pak and refreshes after the operation', async () => {
		showInfo.resolves(INSTALL_PAK);

		await manager.installPackages([{ name: 'dplyr' }]);
		await flush();

		assert.deepStrictEqual(
			{ executed: session.executed, invalidated: session.invalidateCount },
			{ executed: ['install.packages(c("dplyr"))', 'install.packages("pak")'], invalidated: 2 },
		);
	});

	test('Open Settings reveals the installer setting instead of changing it', async () => {
		showInfo.resolves(OPEN_SETTINGS);

		await manager.installPackages([{ name: 'dplyr' }]);
		await flush();

		assert.deepStrictEqual(
			executeCommand.args,
			[['workbench.action.openSettings', '@id:packages.r.installer']],
		);
	});
});

suite('RPackageManager renv detection', () => {
	let sandbox: Sinon.SinonSandbox;
	let session: FakeRSession;
	let manager: RPackageManager;

	setup(() => {
		sandbox = Sinon.createSandbox();
		session = new FakeRSession();
		manager = new RPackageManager(session as unknown as RSession);
		sandbox.stub(vscode.workspace, 'getConfiguration').returns({
			// Disable the post-install renv snapshot so `executed` holds only the
			// install command under test.
			get: (key: string, def?: unknown) => key === 'renvAutoSnapshot' ? false : def,
		} as unknown as vscode.WorkspaceConfiguration);
		sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);
	});

	teardown(() => sandbox.restore());

	test('probes renv behind requireNamespace so a missing renv never errors, and caches the result', async () => {
		// renv is not installed (isRenv stays false). Two operations that consult
		// the renv state should probe R at most once -- the result is fixed for
		// the session -- and the probe must guard on requireNamespace so an
		// absent renv yields FALSE instead of "there is no package called 'renv'".
		session.isRenv = false;

		await manager.installPackages([{ name: 'dplyr' }]);
		await manager.installPackages([{ name: 'tidyr' }]);

		assert.deepStrictEqual(
			{
				probes: session.evaluated,
				installs: session.executed,
			},
			{
				probes: ['if (requireNamespace("renv", quietly = TRUE)) !is.null(renv::project()) else FALSE'],
				installs: ['install.packages(c("dplyr"))', 'install.packages(c("tidyr"))'],
			},
		);
	});

	test('routes installs through renv when the session is an renv project', async () => {
		session.isRenv = true;

		await manager.installPackages([{ name: 'dplyr' }]);

		assert.deepStrictEqual(
			session.executed,
			['renv::install(c("dplyr"), prompt = FALSE)'],
		);
	});
});

suite('RPackageManager outdated packages', () => {
	let sandbox: Sinon.SinonSandbox;
	let session: FakeRSession;
	let manager: RPackageManager;
	let installer: 'auto' | 'pak' | 'base';
	/** What the fake helper prints, or the error it fails with. */
	let helper: { outdated: Array<[string, string]>; error?: Error };
	/** The configuration of each helper run, in order. */
	let helperRuns: string[];

	const DPLYR: Array<[string, string]> = [['dplyr', '2.0.0']];

	function makeManager(sess: FakeRSession): RPackageManager {
		const index = new RRepositoryIndex(sess, async (_rscript, _env, config) => {
			helperRuns.push(config);
			if (helper.error) {
				throw helper.error;
			}
			return [
				'positron-repo-index\t1',
				'available\tdplyr',
				'available\ttidyr',
				...helper.outdated.map(([name, version]) => `outdated\t${name}\t${version}`),
				'positron-repo-index-end',
			].join('\n');
		});
		return new RPackageManager(sess as unknown as RSession, index);
	}

	setup(() => {
		sandbox = Sinon.createSandbox();
		session = new FakeRSession();
		installer = 'auto';
		helper = { outdated: DPLYR };
		helperRuns = [];
		manager = makeManager(session);

		sandbox.stub(vscode.workspace, 'getConfiguration').returns({
			get: (key: string, def?: unknown) => key === 'installer' ? installer : key === 'renvAutoSnapshot' ? false : def,
		} as unknown as vscode.WorkspaceConfiguration);
		sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);
	});

	teardown(() => sandbox.restore());

	test('reports outdated packages from the helper and never calls pkg_outdated', async () => {
		const metadata = await manager.getPackageMetadata(['dplyr', 'tidyr']);

		assert.deepStrictEqual(
			{ metadata: [...metadata], rpc: session.called, executed: session.executed, helperRuns: helperRuns.length },
			{
				metadata: [['dplyr', { outdated: true, latestVersion: '2.0.0' }], ['tidyr', { outdated: false }]],
				rpc: [],
				executed: [],
				helperRuns: 1,
			},
		);
	});

	test('rejects, and does not report "not outdated", when the helper fails', async () => {
		helper.error = new Error('Rscript exited with code 1');

		await assert.rejects(manager.getPackageMetadata(['dplyr']), /Rscript exited with code 1/);
	});

	test('rejects right away when cancelled while the helper runs', async () => {
		const neverAnswers = new RRepositoryIndex(session, () => new Promise<string>(() => { }));
		const slowManager = new RPackageManager(session as unknown as RSession, neverAnswers);
		const metadataCts = new vscode.CancellationTokenSource();
		const updateAllCts = new vscode.CancellationTokenSource();
		session.pak = { compatible: true };

		const metadata = slowManager.getPackageMetadata(['dplyr'], metadataCts.token);
		const updateAll = slowManager.updateAllPackages(updateAllCts.token);
		setTimeout(() => { metadataCts.cancel(); updateAllCts.cancel(); }, 0);

		await assert.rejects(metadata, vscode.CancellationError);
		await assert.rejects(updateAll, vscode.CancellationError);
		assert.deepStrictEqual(session.executed, []);
	});

	test('uses the same repositories as the installer', async () => {
		const scenarios: Array<{ installer: 'auto' | 'pak' | 'base'; pak: boolean; isRenv: boolean }> = [
			{ installer: 'auto', pak: true, isRenv: false },
			{ installer: 'auto', pak: false, isRenv: false },
			{ installer: 'base', pak: true, isRenv: false },
			{ installer: 'auto', pak: true, isRenv: true },
		];

		for (const scenario of scenarios) {
			installer = scenario.installer;
			const sess = new FakeRSession();
			sess.pak = scenario.pak ? { compatible: true } : null;
			sess.isRenv = scenario.isRenv;
			await makeManager(sess).getPackageMetadata(['dplyr']);
		}

		assert.deepStrictEqual(helperRuns, [
			'c(list(), list(pak = TRUE))',
			'c(list(), list(pak = FALSE))',
			'c(list(), list(pak = FALSE))',
			'c(list(), list(pak = FALSE))',
		]);
	});

	test('uses the cached list for background checks and a new index for Refresh', async () => {
		await manager.getPackageMetadata(['dplyr']);
		await manager.getPackageMetadata(['dplyr']);
		await manager.getPackageMetadata(['dplyr'], undefined, { forceRefresh: false });
		const cachedRuns = helperRuns.length;

		helper.outdated = [];
		const refreshed = await manager.getPackageMetadata(['dplyr'], undefined, { forceRefresh: true });

		assert.deepStrictEqual(
			{ cachedRuns, runs: helperRuns.length, refreshed: [...refreshed] },
			{ cachedRuns: 1, runs: 2, refreshed: [['dplyr', { outdated: false }]] },
		);
	});

	test('clears the outdated list after install, update, update all and uninstall', async () => {
		const operations: Array<[string, () => Promise<void>]> = [
			['install', () => manager.installPackages([{ name: 'tidyr' }])],
			['update', () => manager.updatePackages([{ name: 'dplyr' }])],
			['updateAll', () => manager.updateAllPackages()],
			['uninstall', () => manager.uninstallPackages(['tidyr'])],
		];

		const runsAfter: Array<[string, number]> = [];
		await manager.getPackageMetadata(['dplyr']);
		for (const [name, operation] of operations) {
			const before = helperRuns.length;
			await operation();
			await manager.getPackageMetadata(['dplyr']);
			runsAfter.push([name, helperRuns.length - before]);
		}

		assert.deepStrictEqual(runsAfter, [['install', 1], ['update', 1], ['updateAll', 1], ['uninstall', 1]]);
	});

	test('runs the helper again when installed packages changed outside Positron', async () => {
		const helperRunsAfterRefresh = async () => {
			await manager.getPackages();
			await manager.getPackageMetadata(['dplyr']);
			return helperRuns.length;
		};

		session.installed = { dplyr: '1.0.0', tidyr: '1.3.0' };
		const first = await helperRunsAfterRefresh();
		const unchanged = await helperRunsAfterRefresh();
		// For example install.packages("dplyr") typed in the console.
		session.installed = { dplyr: '2.0.0', tidyr: '1.3.0' };
		helper.outdated = [];
		const updated = await helperRunsAfterRefresh();
		const metadata = await manager.getPackageMetadata(['dplyr']);
		session.installed = { dplyr: '2.0.0' };
		const removed = await helperRunsAfterRefresh();

		assert.deepStrictEqual(
			{ first, unchanged, updated, removed, metadata: [...metadata] },
			{ first: 1, unchanged: 1, updated: 2, removed: 3, metadata: [['dplyr', { outdated: false }]] },
		);
	});

	test('runs the helper again when the index was read before the first package list', async () => {
		session.installed = { dplyr: '1.0.0' };
		// The missing-packages check reads the index at startup.
		await manager.filterAvailable(['dplyr']);
		// install.packages("dplyr") typed in the console, before the pane lists packages.
		session.installed = { dplyr: '2.0.0' };
		helper.outdated = [];

		await manager.getPackages();
		const metadata = await manager.getPackageMetadata(['dplyr']);

		assert.deepStrictEqual(
			{ helperRuns: helperRuns.length, metadata: [...metadata] },
			{ helperRuns: 2, metadata: [['dplyr', { outdated: false }]] },
		);
	});

	test('Update All with pak installs the outdated packages of a new index and never calls pkg_outdated', async () => {
		session.pak = { compatible: true };
		await manager.getPackageMetadata(['dplyr']);
		helper.outdated = [['dplyr', '2.1.0'], ['tidyr', '1.4.0']];

		await manager.updateAllPackages();

		assert.deepStrictEqual(
			{ executed: session.executed, rpc: session.called, helperRuns },
			{
				executed: ['pak::pkg_install(c("dplyr", "tidyr"), ask = FALSE)'],
				rpc: [],
				helperRuns: ['c(list(), list(pak = TRUE))', 'c(list(), list(pak = TRUE))'],
			},
		);
	});

	test('Update All with pak installs nothing when nothing is outdated', async () => {
		session.pak = { compatible: true };
		helper.outdated = [];

		await manager.updateAllPackages();

		assert.deepStrictEqual(session.executed, []);
	});

	test('Update All with pak fails, and installs nothing, when the outdated check fails', async () => {
		session.pak = { compatible: true };
		helper.error = new Error('Rscript exited with code 1');

		await assert.rejects(manager.updateAllPackages(), /Rscript exited with code 1/);

		assert.deepStrictEqual(session.executed, []);
	});

	test('Update All with base R and with renv still updates in the console without the helper', async () => {
		await manager.updateAllPackages();
		const renvSession = new FakeRSession();
		renvSession.isRenv = true;
		await makeManager(renvSession).updateAllPackages();

		assert.deepStrictEqual(
			{ base: session.executed, renv: renvSession.executed, rpc: [...session.called, ...renvSession.called], helperRuns },
			{ base: ['update.packages(ask = FALSE)'], renv: ['renv::update(prompt = FALSE)'], rpc: [], helperRuns: [] },
		);
	});
});
