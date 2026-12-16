/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as path from 'path';
import * as semver from 'semver';
import * as sinon from 'sinon';
import './mocha-setup';
import {
	archesMismatch,
	assembleItems,
	discoverInstallations,
	logErrorTo,
	HealthItem,
	HealthItemId,
	probeDiscovery,
	probeEnvironmentReady,
	probeNoUsableTarget,
	probeRInstalled,
	probeRigProject,
	resolveLibRPath,
	RInstallationLike,
	RInstallationRankable,
	selectTargetInstallation,
} from '../environmentHealth';
import { ReasonRejected } from '../r-installation';

suite('environment health: libR path resolution', () => {
	// Mirrors harp::find_r_shared_library_folder. Windows arm64 is deliberately
	// flat; see crates/harp/src/sys/windows/library.rs:107-117.
	const cases: Array<{
		name: string;
		platform: NodeJS.Platform;
		arkArch: 'arm64' | 'x64' | undefined;
		expected: string[];
	}> = [
			{ name: 'macOS', platform: 'darwin', arkArch: 'arm64', expected: ['lib', 'libR.dylib'] },
			{ name: 'Linux', platform: 'linux', arkArch: 'x64', expected: ['lib', 'libR.so'] },
			{ name: 'Windows x64', platform: 'win32', arkArch: 'x64', expected: ['bin', 'x64', 'R.dll'] },
			{ name: 'Windows arm64', platform: 'win32', arkArch: 'arm64', expected: ['bin', 'R.dll'] },
		];

	for (const c of cases) {
		test(`${c.name} resolves the ark-compatible libR path`, () => {
			const rHome = path.join('/opt', 'R', '4.4.1');
			assert.strictEqual(
				resolveLibRPath(rHome, c.platform, c.arkArch),
				path.join(rHome, ...c.expected)
			);
		});
	}

	test('Windows with unknown ark arch falls back to the x64 layout', () => {
		// x64 is the overwhelmingly common Windows R install, so an unknown ark
		// arch should not send us looking in the rarer flat arm64 location.
		const rHome = path.join('C:', 'R', 'R-4.4.1');
		assert.strictEqual(
			resolveLibRPath(rHome, 'win32', undefined),
			path.join(rHome, 'bin', 'x64', 'R.dll')
		);
	});
});

suite('environment health: architecture comparison', () => {
	test('reports a mismatch when R and ark differ', () => {
		assert.strictEqual(archesMismatch('x86_64', 'arm64'), true);
	});

	test('normalizes x64 and x86_64 as the same architecture', () => {
		// The two sniffers use different vocabularies: sniffWindowsBinaryArchitecture
		// returns 'x64', RInstallation.arch records 'x86_64'.
		assert.strictEqual(archesMismatch('x86_64', 'x64'), false);
	});

	test('treats arm64 on both sides as matching', () => {
		assert.strictEqual(archesMismatch('arm64', 'arm64'), false);
	});

	test('reports no mismatch when either side is unknown', () => {
		// A failed sniff is missing information, not evidence of a problem.
		assert.strictEqual(archesMismatch(undefined, 'arm64'), false);
		assert.strictEqual(archesMismatch('arm64', undefined), false);
		assert.strictEqual(archesMismatch('', undefined), false);
	});
});

function installation(over: Partial<RInstallationLike> = {}): RInstallationLike {
	return {
		binpath: '/opt/R/4.4.1/bin/R',
		usable: true,
		version: '4.4.1',
		reasonRejected: null,
		...over,
	};
}

const READY_OK = {
	usable: true,
	rejectedReason: null,
	versionSupported: true,
	version: '4.4.1',
	arkFound: true,
	libRPath: '/opt/R/4.4.1/lib/libR.dylib',
	libRExists: true,
	archMismatch: false,
	rArch: 'arm64',
	arkArch: 'arm64' as const,
};

suite('environment health: probeDiscovery', () => {
	test('passes when binaries were found', () => {
		assert.strictEqual(probeDiscovery({ binaryCount: 2 }).status, 'pass');
	});

	test('fails with a diagnostics fix when no binaries were found', () => {
		const item = probeDiscovery({ binaryCount: 0 });
		assert.strictEqual(item.status, 'fail');
		assert.strictEqual(item.fix?.commandId, 'positron.startupDiagnostics.show');
	});

	test('fails without exposing the cause when discovery threw', () => {
		const item = probeDiscovery({ binaryCount: 0, discoveryFailed: true });
		assert.strictEqual(item.status, 'fail');
		assert.ok(item.detail);
		assert.strictEqual(item.fix?.commandId, 'positron.startupDiagnostics.show');
		// Both discovery failure modes point at the same docs.
		assert.strictEqual(item.learnMoreUrl, 'https://positron.posit.co/r-installations');
	});
});

suite('environment health: logErrorTo', () => {
	test('an Error is logged as its stack, not its message', () => {
		// warn() renders an Error to its message alone, so the stack has to be passed
		// as the argument. The stack is what says which line threw.
		const warn = sinon.stub();
		const thrown = new Error('kaboom');
		logErrorTo({ warn })('Discovery failed', thrown);
		assert.deepStrictEqual(warn.firstCall.args, ['Discovery failed', thrown.stack]);
	});

	test('an Error with no stack falls back to its message', () => {
		const warn = sinon.stub();
		const thrown = new Error('kaboom');
		thrown.stack = undefined;
		logErrorTo({ warn })('Discovery failed', thrown);
		assert.deepStrictEqual(warn.firstCall.args, ['Discovery failed', 'kaboom']);
	});

	test('a thrown non-Error is passed through', () => {
		const warn = sinon.stub();
		logErrorTo({ warn })('Discovery failed', 'a bare string');
		assert.deepStrictEqual(warn.firstCall.args, ['Discovery failed', 'a bare string']);
	});

	test('no error logs the message alone, with no trailing undefined', () => {
		const warn = sinon.stub();
		logErrorTo({ warn })('Discovery failed');
		assert.deepStrictEqual(warn.firstCall.args, ['Discovery failed']);
	});
});

suite('environment health: discoverInstallations', () => {
	test('passes the discovered installations through on success', async () => {
		const logError = sinon.stub();
		const result = await discoverInstallations(async () => ['r-4.4.1', 'r-4.3.2'], logError);
		assert.deepStrictEqual(result, { installations: ['r-4.4.1', 'r-4.3.2'], discoveryFailed: false });
		assert.ok(logError.notCalled);
	});

	test('a thrown error is logged and becomes an empty list plus the flag', async () => {
		const logError = sinon.stub();
		const thrown = new Error('no such directory');
		const result = await discoverInstallations<string>(async () => {
			throw thrown;
		}, logError);
		assert.deepStrictEqual(result, { installations: [], discoveryFailed: true });
		// The error object reaches the logger intact rather than flattened into the message;
		// logErrorTo is what turns it into a stack. probeDiscovery never sees it.
		assert.deepStrictEqual(logError.firstCall.args, ['R installation discovery failed', thrown]);
	});
});

suite('environment health: probeRInstalled', () => {
	test('passes when a usable supported install exists', () => {
		assert.strictEqual(probeRInstalled({ installations: [installation()] }).status, 'pass');
	});

	test('fails when every install is unusable, naming the reason in prose', () => {
		const item = probeRInstalled({
			installations: [installation({
				usable: false, reasonRejected: ReasonRejected.nonOrthogonal,
			})],
		});
		assert.strictEqual(item.status, 'fail');
		// The enum token is a developer string; the report gets the sentence.
		assert.ok(!item.detail?.includes('nonOrthogonal'));
		assert.ok(item.detail?.includes('is not the current one'));
	});

	test('fails when the only install is below the minimum version', () => {
		// RInstallation always sets usable=false and reasonRejected='unsupported'
		// for an old R (r-installation.ts:320-340), so this is what real data
		// looks like. The version must still surface, not a generic reason.
		const item = probeRInstalled({
			installations: [installation({
				usable: false, version: '4.0.5', reasonRejected: ReasonRejected.unsupported,
			})],
		});
		assert.strictEqual(item.status, 'fail');
		assert.ok(item.detail?.includes('4.0.5'));
	});

	test('a broken install is not reported as an old version', () => {
		// A missing R_HOME, DESCRIPTION, or Built field rejects as `invalid`
		// before a version is ever parsed (r-installation.ts:274-307), so the
		// version sentence would read "is version , below the minimum".
		const item = probeRInstalled({
			installations: [installation({
				usable: false, version: '', reasonRejected: ReasonRejected.invalid,
			})],
		});
		assert.strictEqual(item.status, 'fail');
		assert.ok(!item.detail?.includes('is version'));
		assert.ok(item.detail?.includes('The installation is incomplete or damaged.'));
	});

	test('offers no fix but does link to the discovery docs', () => {
		// There is no install-R command in the repo, unlike python.installPythonViaUv.
		const item = probeRInstalled({ installations: [] });
		assert.strictEqual(item.fix, undefined);
		assert.strictEqual(item.learnMoreUrl, 'https://positron.posit.co/r-installations');
	});
});

suite('environment health: probeEnvironmentReady', () => {
	test('passes when every gate is satisfied', () => {
		assert.strictEqual(probeEnvironmentReady(READY_OK).status, 'pass');
	});

	test('the summary matches the status', () => {
		const items = [
			probeEnvironmentReady(READY_OK),
			probeEnvironmentReady({ ...READY_OK, archMismatch: true }),
			probeEnvironmentReady({ ...READY_OK, arkFound: false }),
		];
		assert.deepStrictEqual(
			items.map((i) => [i.status, i.summary]),
			[
				['pass', 'The R installation is ready to use with Positron'],
				['warn', 'The R installation may not work reliably with Positron'],
				['fail', 'The R installation is not ready to use with Positron'],
			]);
	});

	test('fails when the installation is not usable, reporting the reason in prose', () => {
		const item = probeEnvironmentReady({
			...READY_OK, usable: false, rejectedReason: ReasonRejected.nonOrthogonal,
		});
		assert.strictEqual(item.status, 'fail');
		assert.ok(!item.detail?.includes('nonOrthogonal'));
		assert.ok(item.detail?.includes('is not the current one'));
	});

	test('fails on an unsupported version', () => {
		const item = probeEnvironmentReady({
			...READY_OK, versionSupported: false, version: '4.0.5',
		});
		assert.strictEqual(item.status, 'fail');
		assert.ok(item.detail?.includes('4.0.5'));
	});

	test('fails when the ark kernel cannot be located', () => {
		const item = probeEnvironmentReady({ ...READY_OK, arkFound: false });
		assert.strictEqual(item.status, 'fail');
	});

	test('fails when libR is missing, naming the path and R-shlib', () => {
		const item = probeEnvironmentReady({ ...READY_OK, libRExists: false });
		assert.strictEqual(item.status, 'fail');
		assert.ok(item.detail?.includes('/opt/R/4.4.1/lib/libR.dylib'));
		assert.ok(item.detail?.includes('--enable-R-shlib'));
	});

	test('checks ark before libR, because libR resolution needs ark arch', () => {
		const item = probeEnvironmentReady({ ...READY_OK, arkFound: false, libRExists: false });
		assert.ok(!item.detail?.includes('--enable-R-shlib'));
	});

	test('checks arch before libR, because ark arch decides the libR path', () => {
		// An arm64 ark against x64 R resolves R_HOME\\bin\\R.dll, which x64 R
		// keeps at bin\\x64. Reporting --enable-R-shlib would name the wrong cause.
		const item = probeEnvironmentReady({
			...READY_OK, archMismatch: true, libRExists: false, rArch: 'x86_64', arkArch: 'arm64',
		});
		assert.strictEqual(item.status, 'warn');
		assert.ok(!item.detail?.includes('--enable-R-shlib'));
	});

	test('warns without failing on an architecture mismatch', () => {
		const item = probeEnvironmentReady({
			...READY_OK, archMismatch: true, rArch: 'x86_64', arkArch: 'arm64',
		});
		assert.strictEqual(item.status, 'warn');
		assert.ok(item.detail?.includes('x86_64'));
		assert.ok(item.detail?.includes('arm64'));
	});
});

suite('environment health: target selection', () => {
	function rankable(over: Partial<RInstallationRankable> = {}): RInstallationRankable {
		const version = over.semVersion ?? new semver.SemVer('4.4.1');
		return {
			binpath: `/opt/R/${version.format()}/bin/R`,
			usable: true,
			current: false,
			arch: 'x86_64',
			...over,
			semVersion: version,
		};
	}

	test('prefers the installation matching the preferred runtime path', () => {
		const older = rankable({ semVersion: new semver.SemVer('4.2.0') });
		const newer = rankable({ semVersion: new semver.SemVer('4.4.1') });
		assert.strictEqual(selectTargetInstallation([newer, older], older.binpath), older);
	});

	test('falls back to the current installation when nothing is registered yet', () => {
		// The health check can run before startup discovery registers a runtime,
		// which must not be reported as a broken environment.
		const newer = rankable({ semVersion: new semver.SemVer('4.4.1') });
		const current = rankable({ semVersion: new semver.SemVer('4.2.0'), current: true });
		assert.strictEqual(selectTargetInstallation([newer, current], undefined), current);
	});

	test('falls back to the highest version when none is marked current', () => {
		const older = rankable({ semVersion: new semver.SemVer('4.2.0') });
		const newer = rankable({ semVersion: new semver.SemVer('4.4.1') });
		assert.strictEqual(selectTargetInstallation([older, newer], undefined), newer);
	});

	test('falls back when the preferred path matches nothing', () => {
		// A settings change between registry read and discovery leaves a
		// preferred path that is no longer in the discovered list.
		const only = rankable();
		assert.strictEqual(selectTargetInstallation([only], '/nowhere/bin/R'), only);
	});

	test('never falls back to an unusable installation', () => {
		const broken = rankable({ usable: false, current: true });
		assert.strictEqual(selectTargetInstallation([broken], undefined), undefined);
	});

	test('the no-target verdict is a localized fail, not a developer string', () => {
		const item = probeNoUsableTarget();
		assert.strictEqual(item.id, 'environmentReady');
		assert.strictEqual(item.status, 'fail');
		assert.strictEqual(item.summary, 'The R installation is not ready to use with Positron');
		assert.ok(!item.detail?.includes('Health check failed'));
		assert.strictEqual(item.fix?.commandId, 'positron.startupDiagnostics.show');
	});
});

suite('environment health: assembleItems cascade', () => {
	const pass = (id: HealthItemId): HealthItem => ({ id, status: 'pass', summary: id });
	const fail = (id: HealthItemId): HealthItem => ({ id, status: 'fail', summary: id });
	const warn = (id: HealthItemId): HealthItem => ({ id, status: 'warn', summary: id });

	const allPass = {
		discovery: () => pass('discovery'),
		rInstalled: () => pass('rInstalled'),
		ready: () => pass('environmentReady'),
	};

	test('reports ok with three items when everything passes', async () => {
		const result = await assembleItems(allPass);
		assert.strictEqual(result.ok, true);
		assert.deepStrictEqual(result.items.map((i) => i.id),
			['discovery', 'rInstalled', 'environmentReady']);
	});

	test('a discovery failure skips the other two', async () => {
		const result = await assembleItems({ ...allPass, discovery: () => fail('discovery') });
		assert.strictEqual(result.ok, false);
		assert.deepStrictEqual(result.items.map((i) => i.status),
			['fail', 'skipped', 'skipped']);
	});

	test('skipped items carry the check summary, not a status word', async () => {
		const result = await assembleItems({ ...allPass, discovery: () => fail('discovery') });
		assert.deepStrictEqual(
			result.items.slice(1).map((i) => [i.id, i.summary]),
			[
				['rInstalled', 'Supported R version'],
				['environmentReady', 'R installation compatibility'],
			]);
	});

	test('an rInstalled failure skips environmentReady', async () => {
		const result = await assembleItems({ ...allPass, rInstalled: () => fail('rInstalled') });
		assert.deepStrictEqual(result.items.map((i) => i.status),
			['pass', 'fail', 'skipped']);
	});

	test('a warn does not flip ok', async () => {
		const result = await assembleItems({ ...allPass, ready: () => warn('environmentReady') });
		assert.strictEqual(result.ok, true);
	});

	test('a rig project adds its row last, and skips it when an earlier check failed', async () => {
		const withRig = { ...allPass, rigProject: () => warn('rigProject') };
		const passed = await assembleItems(withRig);
		const failed = await assembleItems({ ...withRig, rInstalled: () => fail('rInstalled') });
		assert.deepStrictEqual(
			[passed.items.map((i) => [i.id, i.status]), failed.items.map((i) => [i.id, i.status])],
			[
				[['discovery', 'pass'], ['rInstalled', 'pass'], ['environmentReady', 'pass'], ['rigProject', 'warn']],
				[['discovery', 'pass'], ['rInstalled', 'fail'], ['environmentReady', 'skipped'], ['rigProject', 'skipped']],
			]);
	});

	test('a throwing producer becomes a fail item rather than rejecting', async () => {
		const logError = sinon.stub();
		const thrown = new Error('kaboom');
		const result = await assembleItems(
			{
				...allPass,
				ready: () => { throw thrown; },
			},
			logError,
		);
		assert.strictEqual(result.items[2].status, 'fail');
		assert.strictEqual(result.items[2].summary, 'The R installation is not ready to use with Positron');
		// The error goes to the log, not to the user, and reaches the logger intact
		// rather than flattened into the message.
		assert.ok(!result.items[2].detail?.includes('kaboom'));
		assert.ok(logError.calledOnce);
		assert.deepStrictEqual(logError.firstCall.args, [
			`Environment health check 'environmentReady' failed`, thrown,
		]);
	});
});

suite('environment health: rig project', () => {
	const isSameFile = (a: string, b: string) => a === b;
	const r46 = { version: '4.6.0', binpath: '/opt/R/4.6/bin/R' };
	const r45 = { version: '4.5.2', binpath: '/opt/R/4.5/bin/R' };

	test('an unsynced project offers to sync, or to install rig', () => {
		const withRig = probeRigProject({ synced: false, trusted: true, rigFound: true, isSameFile });
		const withoutRig = probeRigProject({ synced: false, trusted: true, rigFound: false, isSameFile });
		assert.deepStrictEqual(
			[[withRig.status, withRig.fix?.commandId], [withoutRig.status, withoutRig.fix, withoutRig.learnMoreUrl]],
			[['warn', 'r.rigProjectSync'], ['warn', undefined, 'https://github.com/r-lib/rig#installation']]);
	});

	test('an unsynced project in an untrusted workspace asks for trust, not a sync', () => {
		const item = probeRigProject({ synced: false, trusted: false, rigFound: true, isSameFile });
		assert.deepStrictEqual(
			[item.status, item.detail, item.fix?.commandId],
			['warn', 'Trust this workspace to set up its rig project environment.', 'workbench.trust.manage']);
	});

	test('a synced project without its R offers to sync when that R is missing, and diagnostics when it is rejected', () => {
		const missing = { rMinor: '4.6', rBinary: r46.binpath, exists: false };
		const rejected = { ...missing, exists: true };
		const items = [
			probeRigProject({ synced: true, trusted: true, rigFound: true, cfgR: missing, selectedR: r45, isSameFile }),
			probeRigProject({ synced: true, trusted: false, rigFound: true, cfgR: missing, selectedR: r45, isSameFile }),
			probeRigProject({ synced: true, trusted: true, rigFound: true, cfgR: rejected, selectedR: r45, isSameFile }),
		];
		assert.deepStrictEqual(items.map(item => [item.status, item.detail, item.fix?.commandId]), [
			['warn', 'The project needs R 4.6, which is not installed.', 'r.rigProjectSync'],
			['warn', 'Trust this workspace to set up its rig project environment.', 'workbench.trust.manage'],
			['warn', 'The project needs R 4.6, but Positron can\'t use the R at /opt/R/4.6/bin/R.', 'positron.startupDiagnostics.show'],
		]);
	});

	test('a synced project warns when another R is selected', () => {
		const other = probeRigProject({ synced: true, trusted: true, rigFound: true, projectR: r46, selectedR: r45, isSameFile });
		const same = probeRigProject({ synced: true, trusted: true, rigFound: true, projectR: r46, selectedR: r46, isSameFile });
		assert.deepStrictEqual(
			[[other.status, other.detail, other.fix?.commandId], [same.status, same.fix]],
			[['warn', 'The project needs R 4.6.0, but R 4.5.2 is selected.', 'r.selectRigProjectR'], ['pass', undefined]]);
	});
});
