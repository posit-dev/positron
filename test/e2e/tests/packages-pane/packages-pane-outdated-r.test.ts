/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test as base, tags } from '../_test.setup';

const test = base.extend<{}, {}>({
	beforeApp: [
		async ({ settingsFile }, use) => {
			await settingsFile.append({ 'packages.enabled': true });
			await use();
		},
		{ scope: 'worker' }
	],
});

test.use({
	suiteId: __filename
});

// Outside the session's own temp directory, which a restart deletes.
const ROOT = 'file.path(dirname(tempdir()), "positron-outdated-e2e")';

// Installs pkgoutdated 1.0.0 in a new library, offers 2.0.0 from a file:// repository,
// and writes a .Rprofile so the next R start uses both.
const CREATE_FIXTURE = `local({
	root <- ${ROOT};
	unlink(root, recursive = TRUE);
	src <- function(version) {
		dir <- file.path(root, "src", version, "pkgoutdated");
		dir.create(dir, recursive = TRUE);
		writeLines(c("Package: pkgoutdated", paste("Version:", version), "Title: Test Package", "Description: A package for tests.", "License: MIT", "Author: Test", "Maintainer: Test <test@example.com>"), file.path(dir, "DESCRIPTION"));
		writeLines("", file.path(dir, "NAMESPACE"));
		dir
	};
	lib <- file.path(root, "lib");
	contrib <- file.path(root, "repo", "src", "contrib");
	dir.create(lib, recursive = TRUE);
	dir.create(contrib, recursive = TRUE);
	utils::install.packages(src("1.0.0"), lib = lib, repos = NULL, type = "source", quiet = TRUE);
	old <- setwd(dirname(src("2.0.0")));
	utils::tar(file.path(contrib, "pkgoutdated_2.0.0.tar.gz"), files = "pkgoutdated", compression = "gzip", tar = "internal");
	setwd(old);
	tools::write_PACKAGES(contrib, type = "source");
	repo <- paste0(if (.Platform$OS.type == "windows") "file:///" else "file://", normalizePath(file.path(root, "repo"), winslash = "/"));
	writeLines(c(
		paste0("options(repos = c(TEST = ", deparse(repo), "))"),
		paste0(".libPaths(c(", deparse(normalizePath(lib, winslash = "/")), ", .libPaths()))")
	), ".Rprofile");
	cat("fixture", "ready")
})`.replace(/\n\t*/g, ' ');

const REMOVE_FIXTURE = `{ unlink(".Rprofile"); unlink(${ROOT}, recursive = TRUE); cat("fixture", "removed") }`;

test.describe('Packages Pane: outdated R packages', {
	tag: [tags.PACKAGES_PANE, tags.ARK, tags.WIN]
}, () => {

	test.afterAll(async function ({ app }) {
		const { console, packages } = app.workbench;
		await packages.clearFilter();
		await console.executeCode('R', REMOVE_FIXTURE);
		await console.waitForConsoleContents('fixture removed');
	});

	test('R - Shows an update from a local repository and keeps the console free at startup', async function ({ app, sessions, r: _r }) {
		const { console, packages } = app.workbench;

		await test.step('Create a library, a repository and a .Rprofile that uses them', async () => {
			await console.executeCode('R', CREATE_FIXTURE);
			await console.waitForConsoleContents('fixture ready', { timeout: 60000 });
		});

		await test.step('Restart R: the console accepts input right away', async () => {
			await sessions.restart(await sessions.getCurrentSessionId());
			await console.executeCode('R', 'cat("console", "free")');
			await console.waitForConsoleContents('console free');
		});

		await test.step('The startup check finds the update without a Refresh', async () => {
			await packages.searchPackages('pkgoutdated');
			await packages.expectPackageVersion('pkgoutdated', '1.0.0');
			await packages.expectUpdateAvailable('pkgoutdated');
		});
	});
});
