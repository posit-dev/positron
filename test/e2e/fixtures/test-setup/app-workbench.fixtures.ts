/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import { join } from 'path';
import { Application, createApp } from '../../infra';
import { provisionTestFiles } from '../../infra/test-runner';
import { AppFixtureOptions } from './app.fixtures';
import { AWS_MANAGED_ROLE_NAME } from '../../pages/workbench/dashboard.page';
import { WORKBENCH_OPENID_USER } from '../../pages/workbench/auth.page';
import { runDockerCommand, copyUserSettingsToContainer, copyKeyBindingsToContainer, dockerSettingsOverrides, enablePositAIProviderInContainer, restorePositAIProviderInContainer, RunResult } from './docker-utils';

export { RunResult };

const CONTAINER_NAME = 'test';
const OPENID_USER = WORKBENCH_OPENID_USER;
// Written by the build swap in setup-workbench-docker and `npm run pwb -- --positron-build`.
const SWAPPED_BUILD_COMMIT_FILE = '/var/lib/positron-swapped-build-commit';
const WORKBENCH_EXTENSION_ID = 'rstudio.rstudio-workbench';
// Written by `npm run pwb -- --launcher=k8s`, which also creates this cluster node and namespace.
const LAUNCHER_MODE_FILE = '/var/lib/wb-local-launcher';
const K8S_NODE_CONTAINER = 'k3d-wb-k8s-server-0';
const K8S_SESSION_NAMESPACE = 'positron-sessions';
const AWS_MANAGED_ROLE_ARN = `arn:aws:iam::749683154838:role/${AWS_MANAGED_ROLE_NAME}`;

/**
 * Workbench Positron session (Docker on port 8787)
 * Projects: e2e-workbench
 */

export async function WorkbenchApp(
	fixtureOptions: AppFixtureOptions
): Promise<{ app: Application; start: () => Promise<void>; stop: () => Promise<void> }> {
	const { options, managedCredentials, useLegacyNotebookEditor, enableDataConnections, enableFoundryAssistant, enablePositAIProvider, extraSettings } = fixtureOptions;
	const { workspacePath } = await setupWorkbenchEnvironment(managedCredentials, useLegacyNotebookEditor, enableDataConnections, enableFoundryAssistant, extraSettings);

	// Seed the provider catalog before the session starts so the server reads it on
	// startup, rather than racing the file watcher's debounce or forcing a reload.
	if (enablePositAIProvider) {
		await enablePositAIProviderInContainer(CONTAINER_NAME);
	}

	const app = createApp({ ...options, workspacePath });
	// AWS managed credentials need OpenID sign-in, so that shard shares the Azure identity.
	const signsInWithOpenId = managedCredentials === 'azure' || managedCredentials === 'aws';

	const start = async () => {
		await app.connectToExternalServer();

		// Workbench: Login to Posit Workbench. The Azure shard signs in via OIDC against the
		// Positron service account in Azure AD; everything else uses local user1 creds.
		if (signsInWithOpenId) {
			await app.positWorkbench.auth.signInWithAzure();
		} else {
			await app.positWorkbench.auth.signIn();
		}
		await app.positWorkbench.dashboard.expectHeaderToBeVisible();

		if (managedCredentials === 'aws') {
			// The role can only be assigned once the first sign-in has registered the user.
			await runDockerCommand(
				`docker exec ${CONTAINER_NAME} sudo rstudio-server set-aws-role-arns ${OPENID_USER} ${AWS_MANAGED_ROLE_ARN}`,
				'Assign the AWS role to the OpenID user'
			);
			// The dashboard loaded before the assignment and does not list the role until reloaded.
			await app.code.driver.currentPage.reload();
			await app.positWorkbench.dashboard.expectHeaderToBeVisible();
		}

		if (signsInWithOpenId) {
			await resetOpenIdUserSettings(dockerSettingsOverrides({ useLegacyNotebookEditor, enableDataConnections, enableFoundryAssistant, extraSettings }));
		}

		// Get the browser context for OAuth flows
		const context = app.code.driver.currentPage.context();
		const newProjectCreated = await app.positWorkbench.dashboard.openSession('test-files', context, managedCredentials);

		// Wait for Positron to be ready
		await app.code.driver.currentPage.waitForSelector('.monaco-workbench', { timeout: 60000 });
		await expectSessionRunsSwappedBuild(signsInWithOpenId ? OPENID_USER : 'user1');
		await expectClientMatchesKubernetesSession(app);

		if (managedCredentials === 'aws') {
			// The Redshift driver fails if it connects before Workbench writes the token.
			await expect.poll(async () => {
				const result = await runDockerCommand(
					`docker exec ${CONTAINER_NAME} bash -c "sudo test -s /tmp/${OPENID_USER}/posit-workbench/id_token && echo ready || echo missing"`,
					'Check for the AWS web identity token'
				);
				return result.stdout.trim();
			}, { timeout: 30000 }).toBe('ready');
		}

		if (signsInWithOpenId) {
			// The Azure session runs as the JIT user positron.service, which reads
			// settings from its own home dir (created by PAM on session launch), not
			// user1's. Provision the same settings there so the workspace opens trusted
			// (security.workspace.trust.enabled=false) and provider settings like the
			// Foundry endpoint reach the session.
			await provisionUserSettings(
				`/home/${OPENID_USER}/.positron-server/`,
				`${OPENID_USER}:`,
				dockerSettingsOverrides({ useLegacyNotebookEditor, enableDataConnections, enableFoundryAssistant, extraSettings })
			);
			// createNewProject skipped the Open Folder step: the JIT user has no test-files
			// at launch time. Copy it in now that PAM created the home dir and open it like
			// the other shards do (the reload also applies the settings written above).
			// A relaunched project (e.g. on a retry) already opens in the folder, so the
			// Explorer's "Open Folder" button does not exist on that path.
			if (newProjectCreated) {
				await runDockerCommand(
					`docker exec ${CONTAINER_NAME} bash -c "mkdir -p /home/${OPENID_USER}/test-files && cp -r /home/user1/test-files/. /home/${OPENID_USER}/test-files/ && chown -R ${OPENID_USER}: /home/${OPENID_USER}/test-files"`,
					`Copy test-files into ${OPENID_USER} home (Azure JIT user)`
				);
				await app.positWorkbench.dashboard.openWorkspaceFolder('test-files');
			}
		}
		// The Azure shard runs as a freshly-provisioned JIT user (positron.service)
		// whose interpreter discovery / runtime startup does not settle the way
		// user1's warm environment does -- it sits on "Discovering interpreters"
		// well past the 90s gate. These credential/assistant tests don't use a
		// Python/R runtime session, so skip the session-readiness gate for this
		// shard rather than block the fixture on a signal we never consume.
		if (!signsInWithOpenId) {
			// Give startup messaging a chance to appear before asserting it's gone,
			// so we don't pass instantly when this check runs ahead of the UI.
			await app.code.driver.currentPage.waitForTimeout(5000);
			await app.workbench.sessions.expectNoStartUpMessaging();
			await app.workbench.sessions.deleteAll();
		}

		await app.workbench.hotKeys.closeAllEditors();
	};

	const stop = async () => {
		// Exit Posit Workbench session
		try {
			await app.positWorkbench.dashboard.goTo();
			await app.positWorkbench.dashboard.quitSession('test-files');
		} catch (error) {
			console.warn('Failed to quit workbench session:', error);
		}

		if (managedCredentials === 'aws') {
			// The Azure suites share this user, and a session with the role starts Bedrock in Posit Assistant.
			try {
				await runDockerCommand(
					`docker exec ${CONTAINER_NAME} sudo rstudio-server unset-aws-role-arns ${OPENID_USER}`,
					'Remove the AWS role from the OpenID user'
				);
			} catch (error) {
				console.error('Failed to remove the AWS role; later suites in this container start with AWS credentials:', error);
			}
		}

		// Put the catalog back for the other suites sharing this container.
		//
		// Deliberately not rethrown. The app fixture awaits stop() from a `finally`
		// that is unwinding from the test's own error, so throwing here would replace
		// that error and hide the actual failure. Logged as an error rather than a
		// warning because the consequence outlives this worker: the container is
		// shared, so a missed restore leaves Posit AI enabled for later suites. It
		// does not become permanent -- the backup is left in place for the next
		// session's setup to restore from (see enablePositAIProviderInContainer).
		if (enablePositAIProvider) {
			try {
				await restorePositAIProviderInContainer(CONTAINER_NAME);
			} catch (error) {
				console.error(
					'Failed to restore the provider catalog; Posit AI may be left enabled for later suites in this container:',
					error
				);
			}
		}

		await app.stopExternalServer();
	}

	return { app, start, stop };
}

/**
 * Setup the complete Workbench environment: Docker container, configuration, and permissions.
 *
 * `managedCredentials` indicates which credential (if any) was provisioned in the container by
 * the CI install step. The actual credential setup happens in install-workbench.sh; the fixture
 * just records it here so tests/fixtures can make conditional decisions if needed.
 */
async function setupWorkbenchEnvironment(managedCredentials?: 'snowflake' | 'databricks' | 'azure' | 'aws', useLegacyNotebookEditor?: boolean, enableDataConnections?: boolean, enableFoundryAssistant?: boolean, extraSettings?: Record<string, unknown>): Promise<{ workspacePath: string; userDataDir: string }> {
	if (managedCredentials) {
		console.log(`Workbench fixture: expecting managed credential "${managedCredentials}" to be provisioned in the container`);
	}
	const TEST_DATA_PATH = join(os.tmpdir(), 'vscsmoke');
	const DEFAULT_WORKSPACE_PATH = join(TEST_DATA_PATH, 'test-files');
	const WORKBENCH_WORKSPACE_PATH = '/home/user1/test-files/'
	const WORKBENCH_USER_SERVER_DIR = '/home/user1/.positron-server/';
	const WORKBENCH_USER_DATA_DIR = `${WORKBENCH_USER_SERVER_DIR}User/`;

	// Create workspace directory (the settings directory is created by provisionUserSettings).
	await runDockerCommand(`docker exec ${CONTAINER_NAME} mkdir -p ${WORKBENCH_WORKSPACE_PATH}`, 'Create workspace directory');

	// The Playwright VS Code extension's "play" button does not run globalSetup, which is what
	// normally provisions test-files into the temp workspace. When that step was skipped the
	// tar below fails with "could not chdir to <workspace>". Stage it on demand from the local
	// test-files directory so single-test runs from the extension behave like the CLI.
	if (!fs.existsSync(DEFAULT_WORKSPACE_PATH)) {
		provisionTestFiles(DEFAULT_WORKSPACE_PATH);
	}

	const src = DEFAULT_WORKSPACE_PATH;
	const dst = WORKBENCH_WORKSPACE_PATH;

	const isMac = process.platform === 'darwin';
	const tarFromHost =
		isMac
			// macOS (bsdtar): skip AppleDouble/attrs + .git, .DS_Store
			? `export COPYFILE_DISABLE=1; tar -C "${src}" -cf - --exclude=".git" --exclude=".DS_Store" --exclude="._*" .`
			// Linux (GNU tar): just exclude .git
			: `tar -C "${src}" -cf - --exclude=".git" .`;

	await runDockerCommand(
		[
			`docker exec ${CONTAINER_NAME} mkdir -p "${dst}"`,
			`${tarFromHost} | docker exec -i ${CONTAINER_NAME} tar -C "${dst}" -xpf -`
		].join(' && '),
		'Copy workspace to container (excluding .git)'
	);


	// Provision user1's Positron server settings + keybindings.
	await provisionUserSettings(
		WORKBENCH_USER_SERVER_DIR,
		'user1:user1g',
		dockerSettingsOverrides({ useLegacyNotebookEditor, enableDataConnections, enableFoundryAssistant, extraSettings })
	);

	// Fix workspace permissions
	await runDockerCommand(`docker exec ${CONTAINER_NAME} chown -R user1 ${WORKBENCH_WORKSPACE_PATH}`, 'Set ownership of workspace directory');
	await runDockerCommand(`docker exec ${CONTAINER_NAME} chmod -R 755 ${WORKBENCH_WORKSPACE_PATH}`, 'Set permissions of workspace directory');

	return { workspacePath: WORKBENCH_WORKSPACE_PATH, userDataDir: WORKBENCH_USER_DATA_DIR };
}

interface PositronProductJson {
	commit?: string;
	positronVersion?: string;
	positronBuildNumber?: string;
	builtInExtensions?: { name: string; version: string }[];
}

/**
 * Logs which Positron build the running sessions use. When a build was swapped in, fails
 * unless every session runs that build with its own packaged Workbench extension.
 *
 * Workbench picks a build (`positron-server/new` or `bundled`) when each session starts,
 * so this can only be checked once a session is up.
 */
async function expectSessionRunsSwappedBuild(sessionUser: string): Promise<void> {
	const expectedCommit = (await runDockerCommand(
		`docker exec ${CONTAINER_NAME} bash -c "cat ${SWAPPED_BUILD_COMMIT_FILE} 2>/dev/null || true"`,
		'Read the commit of the swapped-in Positron build'
	)).stdout.trim();

	if (expectedCommit) {
		await checkRunningBuilds(sessionUser, expectedCommit);
		return;
	}

	// Nothing was swapped in (e.g. the nightly), so only log and never fail the suite.
	try {
		await checkRunningBuilds(sessionUser, undefined);
	} catch (error) {
		console.warn(`Could not tell which Positron build the Workbench session runs: ${error}`);
	}
}

interface KubernetesPodList {
	items: { metadata: { name: string; deletionTimestamp?: string } }[];
}

async function usesKubernetesLauncher(): Promise<boolean> {
	const mode = (await runDockerCommand(
		`docker exec ${CONTAINER_NAME} bash -c "cat ${LAUNCHER_MODE_FILE} 2>/dev/null || true"`,
		'Read the launcher mode of the Workbench container'
	)).stdout.trim();
	return mode === 'k8s';
}

/**
 * Command prefixes that run a command where the sessions run: the Workbench container,
 * or each running session pod when Workbench uses the Kubernetes launcher.
 */
async function sessionExecPrefixes(): Promise<string[]> {
	if (!await usesKubernetesLauncher()) {
		return [`docker exec ${CONTAINER_NAME}`];
	}
	const kubectl = `docker exec ${K8S_NODE_CONTAINER} kubectl -n ${K8S_SESSION_NAMESPACE}`;
	const podList: KubernetesPodList = JSON.parse((await runDockerCommand(
		`${kubectl} get pods --field-selector=status.phase=Running -o json`,
		'List the running session pods'
	)).stdout);
	// A pod that is shutting down stays in the Running phase for its grace period.
	const pods = podList.items
		.filter(pod => !pod.metadata.deletionTimestamp)
		.map(pod => `pod/${pod.metadata.name}`);
	if (pods.length === 0) {
		throw new Error(`No running session pod in the ${K8S_SESSION_NAMESPACE} namespace.`);
	}
	return pods.map(pod => `${kubectl} exec ${pod} --`);
}

/**
 * Finds the Positron builds that run as server processes, with a command prefix that reaches each one.
 */
async function findRunningBuildDirs(): Promise<Map<string, string>> {
	const buildDirs = new Map<string, string>();
	const listings: string[] = [];
	for (const prefix of await sessionExecPrefixes()) {
		// The launch script resolves its own path, so the server runs as `<build>/out/server-main.js`.
		let processes: string;
		try {
			processes = (await runDockerCommand(`${prefix} ps -ww -eo args`, 'List the session processes')).stdout;
		} catch (error) {
			// A pod can exit between the list and the exec. It has no server.
			listings.push(`${prefix}: ${error}`);
			continue;
		}
		listings.push(processes);
		for (const match of processes.matchAll(/(?<dir>\/\S+)\/out\/server-main\.js/g)) {
			buildDirs.set(match.groups!.dir, prefix);
		}
	}
	if (buildDirs.size === 0) {
		throw new Error(`No Positron server process found where the Workbench sessions run. Processes:\n${listings.join('\n')}`);
	}
	return buildDirs;
}

/**
 * With the Kubernetes launcher the browser client comes from the Workbench container and the
 * server runs in a pod. Fails unless both have the same commit.
 */
async function expectClientMatchesKubernetesSession(app: Application): Promise<void> {
	if (!await usesKubernetesLauncher()) {
		return;
	}
	const processesOnServer = (await runDockerCommand(
		`docker exec ${CONTAINER_NAME} ps -ww -eo args`,
		'List the Workbench container processes'
	)).stdout;
	if (/\/out\/server-main\.js/.test(processesOnServer)) {
		throw new Error(`A Positron server runs in the Workbench container, not in a session pod:\n${processesOnServer}`);
	}
	// The client loads its files from a path that has its commit in it.
	const resources: string[] = await app.code.driver.currentPage.evaluate(
		() => performance.getEntriesByType('resource').map(entry => entry.name)
	);
	const clientCommits = new Set<string>();
	for (const resource of resources) {
		const commit = resource.match(/(?<commit>[0-9a-f]{40})\/static\//)?.groups?.commit;
		if (commit) {
			clientCommits.add(commit);
		}
	}
	if (clientCommits.size === 0) {
		throw new Error('Could not find the commit of the browser client in the resources that it loaded.');
	}
	for (const [dir, prefix] of await findRunningBuildDirs()) {
		const product: PositronProductJson = JSON.parse((await runDockerCommand(
			`${prefix} cat ${dir}/product.json`,
			'Read product.json in the session pod'
		)).stdout);
		console.log(`Session pod runs Positron commit ${product.commit} from ${dir}; browser client commit ${[...clientCommits].join(', ')}`);
		if (clientCommits.size !== 1 || !clientCommits.has(product.commit ?? '')) {
			throw new Error(`The session pod runs commit ${product.commit}, but the browser client has commit ${[...clientCommits].join(', ')}`);
		}
	}
}

/**
 * Logs the build each running session uses and, given `expectedCommit`, throws unless they all match it.
 */
async function checkRunningBuilds(sessionUser: string, expectedCommit: string | undefined): Promise<void> {
	const buildDirs = await findRunningBuildDirs();

	const problems: string[] = [];
	const packagedVersions: string[] = [];
	for (const [dir, prefix] of buildDirs) {
		const product: PositronProductJson = JSON.parse((await runDockerCommand(
			`${prefix} cat ${dir}/product.json`,
			'Read product.json of the running Positron build'
		)).stdout);
		const packaged = (await runDockerCommand(
			`${prefix} bash -c "cat ${dir}/extensions/${WORKBENCH_EXTENSION_ID}/package.json 2>/dev/null || true"`,
			'Read the packaged Workbench extension'
		)).stdout.trim();
		const packagedVersion: string | undefined = packaged ? JSON.parse(packaged).version : undefined;
		const listedVersion = product.builtInExtensions?.find(e => e.name === WORKBENCH_EXTENSION_ID)?.version;

		console.log(`Workbench session runs Positron ${product.positronVersion}-${product.positronBuildNumber} (commit ${product.commit}) from ${dir}, ${WORKBENCH_EXTENSION_ID} ${packagedVersion ?? 'not packaged'}`);

		if (!expectedCommit) {
			continue;
		}
		if (product.commit !== expectedCommit) {
			problems.push(`a session runs commit ${product.commit} from ${dir}, not the swapped-in build (commit ${expectedCommit})`);
		}
		if (!listedVersion || !packagedVersion) {
			problems.push(`${dir} does not include ${WORKBENCH_EXTENSION_ID} (product.json lists ${listedVersion ?? 'none'}, packaged ${packagedVersion ?? 'none'})`);
		} else if (packagedVersion !== listedVersion) {
			problems.push(`${dir} packages ${WORKBENCH_EXTENSION_ID} ${packagedVersion}, but its product.json lists ${listedVersion}`);
		} else {
			packagedVersions.push(packagedVersion);
		}
	}

	if (!expectedCommit) {
		return;
	}

	// A user-installed copy replaces the built-in one only when it is newer (see dedupExtensions).
	// The profile's extensions.json lists what is installed; leftover folders are not.
	const installedJson = (await runDockerCommand(
		`docker exec ${CONTAINER_NAME} bash -c "cat /home/${sessionUser}/.positron-server/extensions/extensions.json 2>/dev/null || true"`,
		'Read the user-installed extensions'
	)).stdout.trim();
	const installed: { identifier: { id: string }; version: string }[] = installedJson ? JSON.parse(installedJson) : [];
	for (const extension of installed) {
		if (extension.identifier.id.toLowerCase() === WORKBENCH_EXTENSION_ID && packagedVersions.some(version => isNewerVersion(extension.version, version))) {
			problems.push(`a user-installed ${WORKBENCH_EXTENSION_ID} ${extension.version} replaces the packaged one`);
		}
	}

	if (problems.length > 0) {
		throw new Error(`Workbench is not running the swapped-in Positron build:\n- ${problems.join('\n- ')}`);
	}
}

/**
 * True if major.minor.patch version `a` is newer than `b`.
 */
function isNewerVersion(a: string, b: string): boolean {
	const [aParts, bParts] = [a, b].map(v => v.split('-')[0].split('.').map(Number));
	for (let i = 0; i < 3; i++) {
		if ((aParts[i] ?? 0) !== (bParts[i] ?? 0)) {
			return (aParts[i] ?? 0) > (bParts[i] ?? 0);
		}
	}
	return false;
}

// Positron migrates provider settings to providers.json once, so a relaunch must not start on the previous suite's.
async function resetOpenIdUserSettings(settingsOverrides?: object): Promise<void> {
	const home = `/home/${OPENID_USER}`;
	const result = await runDockerCommand(
		`docker exec ${CONTAINER_NAME} bash -c "test -d ${home} && echo exists || echo missing"`,
		'Check for the OpenID user home directory'
	);
	// PAM creates the home directory at the first session launch; creating it here would break that.
	if (result.stdout.trim() !== 'exists') {
		return;
	}
	await runDockerCommand(
		`docker exec ${CONTAINER_NAME} rm -f ${home}/.posit/ai/providers.json`,
		'Remove the provider file of the previous suite'
	);
	await provisionUserSettings(`${home}/.positron-server/`, `${OPENID_USER}:`, settingsOverrides);
}

/**
 * Provision a user's Positron server settings directory: write the merged
 * settings (base fixtures + Docker overrides) and keybindings, then fix
 * ownership/permissions so the session user can read them.
 *
 * Used for the standard `user1` account and, on the Azure shard, for the JIT
 * user (`positron.service`) whose home dir only exists after PAM creates it on
 * session launch. The Azure session reads settings from the JIT user's home, so
 * the workspace-trust disablers and provider settings (e.g. the Foundry
 * endpoint) must be copied there too -- otherwise the session opens in
 * restricted mode with an unconfigured provider.
 *
 * @param serverDir The `.positron-server/` directory, with trailing slash.
 * @param owner The chown target (e.g. `user1:user1g` or `positron.service:`).
 * @param settingsOverrides Test-driven settings merged last over the fixtures.
 */
async function provisionUserSettings(serverDir: string, owner: string, settingsOverrides?: object): Promise<void> {
	const userDataDir = `${serverDir}User/`;
	await runDockerCommand(`docker exec ${CONTAINER_NAME} mkdir -p ${userDataDir}`, 'Create user settings directory');
	// The settings page object edits this file, which is the one the server reads.
	process.env.PLAYWRIGHT_CONTAINER_USER_SETTINGS = `${CONTAINER_NAME}:${userDataDir}settings.json`;
	await copyUserSettingsToContainer(
		CONTAINER_NAME,
		userDataDir,
		['settings.json', 'settingsDocker.json', 'settingsWorkbench.json'],
		settingsOverrides
	);
	await copyKeyBindingsToContainer(CONTAINER_NAME, userDataDir);
	// Not recursive: a running session creates and deletes files here, which fails a recursive walk.
	const written = `${serverDir} ${userDataDir} ${userDataDir}settings.json ${userDataDir}keybindings.json`;
	await runDockerCommand(`docker exec ${CONTAINER_NAME} chown ${owner} ${written}`, 'Set ownership of the settings files');
	await runDockerCommand(`docker exec ${CONTAINER_NAME} chmod 755 ${written}`, 'Set permissions of the settings files');
}

