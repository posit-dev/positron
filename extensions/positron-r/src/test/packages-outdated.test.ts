/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './mocha-setup';

import * as assert from 'assert';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import * as vscode from 'vscode';
import * as testKit from './kit';
import { RSession } from '../session';

/**
 * Builds two libraries and two `file://` repositories under the directory
 * given as its argument. Each `install()` / `offer()` pair is one case.
 */
const FIXTURE_SCRIPT = `
root <- commandArgs(trailingOnly = TRUE)[[1]]
src <- function(name, version) {
	dir <- file.path(root, "src", paste0(name, "_", version), name)
	dir.create(dir, recursive = TRUE, showWarnings = FALSE)
	writeLines(c(
		paste("Package:", name), paste("Version:", version), "Title: Test Package",
		"Description: A package for tests.", "License: MIT", "Author: Test", "Maintainer: Test <test@example.com>"
	), file.path(dir, "DESCRIPTION"))
	writeLines("", file.path(dir, "NAMESPACE"))
	dir
}
offer <- function(repo, name, version) {
	contrib <- file.path(root, repo, "src", "contrib")
	dir.create(contrib, recursive = TRUE, showWarnings = FALSE)
	old <- setwd(dirname(src(name, version)))
	on.exit(setwd(old))
	utils::tar(file.path(contrib, paste0(name, "_", version, ".tar.gz")), files = name, compression = "gzip", tar = "internal")
	tools::write_PACKAGES(contrib, type = "source")
}
install <- function(lib, name, version) {
	dir.create(file.path(root, lib), showWarnings = FALSE)
	utils::install.packages(src(name, version), lib = file.path(root, lib), repos = NULL, type = "source", quiet = TRUE)
}
install("lib1", "pkgnewer", "1.0.0");    offer("repoA", "pkgnewer", "2.0.0")
install("lib1", "pkgsame", "1.0.0");     offer("repoA", "pkgsame", "1.0.0")
install("lib1", "pkgolder", "1.0.0");    offer("repoA", "pkgolder", "0.9.0")
install("lib1", "pkgnotinrepo", "1.0.0")
install("lib1", "pkgdash", "1.0.9");     offer("repoA", "pkgdash", "1.0-10")
install("lib1", "pkgdashrev", "1.0-10"); offer("repoA", "pkgdashrev", "1.0.9")
install("lib1", "pkgtwolibs", "2.0.0");  offer("repoA", "pkgtwolibs", "2.0.0")
install("lib2", "pkgtwolibs", "1.0.0")
install("lib1", "pkgtworepos", "1.0.0"); offer("repoA", "pkgtworepos", "1.5.0"); offer("repoB", "pkgtworepos", "3.0.0")
`;

const FIXTURE_PACKAGES = [
	'pkgnewer', 'pkgsame', 'pkgolder', 'pkgnotinrepo', 'pkgdash', 'pkgdashrev', 'pkgtwolibs', 'pkgtworepos',
];

/** Asks for a new index, as Refresh in the Packages pane does, and returns name -> latest version. */
async function outdatedVersions(session: RSession, names: string[]): Promise<Record<string, string | undefined>> {
	const metadata = await session.getPackageManager().getPackageMetadata!(names, undefined, { forceRefresh: true });
	return Object.fromEntries(names.map(name => {
		const entry = metadata.get(name.toLowerCase());
		return [name, entry?.outdated ? entry.latestVersion : undefined];
	}));
}

suite('Outdated packages', () => {
	let session: RSession;
	let root: string;
	const disposables: vscode.Disposable[] = [];

	suiteSetup(async function () {
		this.timeout(120000);

		// With pak the helper also reads CRAN and Bioconductor; keep the tests off the network.
		const config = vscode.workspace.getConfiguration('packages.r');
		await config.update('installer', 'base', vscode.ConfigurationTarget.Global);
		disposables.push(testKit.toDisposable(async () => {
			await config.update('installer', undefined, vscode.ConfigurationTarget.Global);
		}));

		const [tempDir, tempDirDisposable] = testKit.makeTempDir('packages-outdated');
		disposables.push(tempDirDisposable);
		root = fs.realpathSync(tempDir);

		const [startedSession, sessionDisposable] = await testKit.startR();
		session = startedSession;
		disposables.push(sessionDisposable);

		const rscript = (await session.evaluate('file.path(R.home("bin"), "Rscript")')).result as string;
		const script = path.join(root, 'fixture.R');
		fs.writeFileSync(script, FIXTURE_SCRIPT);
		await promisify(execFile)(rscript, ['--no-init-file', script, root]);
	});

	suiteTeardown(async () => {
		await testKit.disposeAll(disposables.reverse());
	});

	async function useFixture(repos: string[], libs: string[]) {
		const reposVector = repos.map(repo => `${repo} = ${JSON.stringify(pathToFileURL(path.join(root, repo)).href)}`);
		const libsVector = libs.map(lib => JSON.stringify(path.join(root, lib).replace(/\\/g, '/')));
		await session.evaluate(`local({
			if (!exists(".test_lib_paths", envir = globalenv())) assign(".test_lib_paths", .libPaths(), envir = globalenv())
			options(repos = c(${reposVector.join(', ')}), pkgType = "source")
			.libPaths(c(${libsVector.join(', ')}, get(".test_lib_paths", envir = globalenv())))
			TRUE
		})`);
	}

	test('the helper reports what R reports for each kind of installed package', async () => {
		await useFixture(['repoA', 'repoB'], ['lib1', 'lib2']);

		assert.deepStrictEqual(await outdatedVersions(session, FIXTURE_PACKAGES), {
			// A newer version in the repository.
			pkgnewer: '2.0.0',
			// The same version, an older version, and no version in the repository.
			pkgsame: undefined,
			pkgolder: undefined,
			pkgnotinrepo: undefined,
			// 1.0-10 is newer than 1.0.9, in both directions.
			pkgdash: '1.0-10',
			pkgdashrev: undefined,
			// Current in the first library, old in the second: R reports the old copy.
			pkgtwolibs: '2.0.0',
			// Two repositories: the newest version wins.
			pkgtworepos: '3.0.0',
		});
	});

	test('the helper and old.packages() in the session agree', async () => {
		await useFixture(['repoA'], ['lib1']);

		// Ark's pkg_outdated is old.packages() with Ark's filter; file:// repositories keep it off the network.
		const fromSession = await session.callMethod('pkg_outdated') as Array<{ name: string; latestVersion: string }>;
		const sessionVersions = new Map(fromSession.map(({ name, latestVersion }) => [name, latestVersion]));
		const expected = Object.fromEntries(FIXTURE_PACKAGES.map(name => [name, sessionVersions.get(name)]));

		const fromHelper = await outdatedVersions(session, FIXTURE_PACKAGES);

		assert.deepStrictEqual(
			{ fromHelper, sessionFoundOutdated: fromSession.length > 0 },
			{ fromHelper: expected, sessionFoundOutdated: true },
		);
	});

	test('the console stays free while a repository does not answer', async function () {
		this.timeout(120000);

		// Accepts connections and sends nothing, until released.
		const sockets = new Set<net.Socket>();
		let released = false;
		let connected: () => void;
		const firstConnection = new Promise<void>(resolve => { connected = resolve; });
		const server = net.createServer(socket => {
			if (released) {
				socket.destroy();
				return;
			}
			sockets.add(socket);
			socket.on('error', () => { });
			connected();
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const release = () => {
			released = true;
			sockets.forEach(socket => socket.destroy());
		};

		try {
			const port = (server.address() as net.AddressInfo).port;
			await session.evaluate(`{ options(repos = c(CRAN = "http://127.0.0.1:${port}")); TRUE }`);

			let settled = false;
			const outdated = outdatedVersions(session, ['pkgnewer']).finally(() => { settled = true; });
			await firstConnection;

			const consoleReturned = await Promise.race([
				session.evaluate('1 + 1').then(result => result.result),
				new Promise<string>(resolve => setTimeout(() => resolve('console blocked'), 10000)),
			]);
			const helperStillWaiting = !settled;
			release();

			// An unreachable repository is a failed check, not "nothing is outdated".
			const outcome = await outdated.then(() => 'answered', () => 'failed');

			assert.deepStrictEqual(
				{ consoleReturned, helperStillWaiting, outcome },
				{ consoleReturned: 2, helperStillWaiting: true, outcome: 'failed' },
			);
		} finally {
			release();
			await new Promise(resolve => server.close(resolve));
		}
	});
});
