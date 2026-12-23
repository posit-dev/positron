/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './bootstrap-server.js'; // this MUST come before other imports as it changes global state
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as readline from 'node:readline';
import { performance } from 'node:perf_hooks';
import minimist from 'minimist';
import { devInjectNodeModuleLookupPath, removeGlobalNodeJsModuleLookupPaths } from './bootstrap-node.js';
import { bootstrapESM } from './bootstrap-esm.js';
import { resolveNLSConfiguration } from './vs/base/node/nls.js';
import { product } from './bootstrap-meta.js';
import * as perf from './vs/base/common/performance.js';
import { INLSConfiguration } from './vs/nls.js';
import { IServerAPI } from './vs/server/node/remoteExtensionHostAgentServer.js';

// --- Start PWB ---
import * as https from 'https';
// --- End PWB ---

// --- Start Positron ---
import { ChildProcess, spawn } from 'child_process';
import { getUserDataPath } from './vs/platform/environment/node/userDataPath.js';
import { FileAccess } from './vs/base/common/network.js';
import { SupervisorHandshakeBroker } from './server-supervisor-handshake.js';

/**
 * How long the server waits for the kernel supervisor (kcserver) to connect to
 * the handshake broker and report its connection details before giving up on
 * the pre-warm. Mirrors the extension's default `kernelSupervisor.startupTimeout`
 * (10s); the server has no access to workspace configuration here.
 */
const SUPERVISOR_HANDSHAKE_TIMEOUT_MS = 10_000;
// --- End Positron ---

perf.mark('code/server/start');
(globalThis as { vscodeServerStartTime?: number }).vscodeServerStartTime = performance.now();

// Do a quick parse to determine if a server or the cli needs to be started
const parsedArgs = minimist(process.argv.slice(2), {
	boolean: ['start-server', 'list-extensions', 'print-ip-address', 'help', 'version', 'accept-server-license-terms', 'update-extensions', 'agent-host-ca-confirm'],
	// --- Start PWB ---
	// PWB: adding cert and cert-key options to string arg list
	string: ['install-extension', 'install-builtin-extension', 'uninstall-extension', 'locate-extension', 'socket-path', 'host', 'port', 'compatibility', 'agent-host-port', 'agent-host-path', 'agent-host-ca', 'cert-key', 'cert'],
	// --- End PWB ---
	alias: { help: 'h', version: 'v' }
});
['host', 'port', 'accept-server-license-terms'].forEach(e => {
	if (!parsedArgs[e]) {
		const envValue = process.env[`VSCODE_SERVER_${e.toUpperCase().replace('-', '_')}`];
		if (envValue) {
			parsedArgs[e] = envValue;
		}
	}
});

// --- Start PWB ---
// Set while the graceful SIGTERM/SIGINT shutdown (installed in the server
// branch below) owns the process exit; the exit-diagnostics signal listener
// checks it so the two handlers do not both call process.exit.
let shuttingDownGracefully = false;
// --- End PWB ---

// --- Start Positron ---
// The kernel supervisor started for Posit Workbench, once it has reported in.
let kernelSupervisor: { process: ChildProcess; broker: SupervisorHandshakeBroker } | undefined;
// --- End Positron ---

const extensionLookupArgs = ['list-extensions', 'locate-extension'];
const extensionInstallArgs = ['install-extension', 'install-builtin-extension', 'uninstall-extension', 'update-extensions'];

const shouldSpawnCli = parsedArgs.help || parsedArgs.version || extensionLookupArgs.some(a => !!parsedArgs[a]) || (extensionInstallArgs.some(a => !!parsedArgs[a]) && !parsedArgs['start-server']);

const nlsConfiguration = await resolveNLSConfiguration({ userLocale: 'en', osLocale: 'en', commit: product.commit, nlsMetadataHash: product.nlsMetadataHash, userDataPath: '', nlsMetadataPath: import.meta.dirname });

if (parsedArgs['agent-host-ca'] !== undefined) {
	try {
		await bootstrapCode(nlsConfiguration);
		const { runAgentHostCertificateCommand } = await import('./vs/platform/agentHost/node/copilot/copilotSandboxCertificateCli.js');
		process.exitCode = await runAgentHostCertificateCommand(parsedArgs['agent-host-ca'], parsedArgs['agent-host-ca-confirm'] === true);
	} catch (error) {
		console.error(error);
		process.exitCode = 1;
	}
} else if (shouldSpawnCli) {
	loadCode(nlsConfiguration).then((mod) => {
		mod.spawnCli();
	});
} else {
	installServerProcessExitDiagnostics();

	let _remoteExtensionHostAgentServer: IServerAPI | null = null;
	let _remoteExtensionHostAgentServerPromise: Promise<IServerAPI> | null = null;
	const getRemoteExtensionHostAgentServer = () => {
		if (!_remoteExtensionHostAgentServerPromise) {
			_remoteExtensionHostAgentServerPromise = loadCode(nlsConfiguration).then(async (mod) => {
				const server = await mod.createServer(address);
				_remoteExtensionHostAgentServer = server;
				return server;
			});
		}
		return _remoteExtensionHostAgentServerPromise;
	};


	if (Array.isArray(product.serverLicense) && product.serverLicense.length) {
		console.log(product.serverLicense.join('\n'));
		if (product.serverLicensePrompt && parsedArgs['accept-server-license-terms'] !== true) {
			if (hasStdinWithoutTty()) {
				console.log('To accept the license terms, start the server with --accept-server-license-terms');
				process.exit(1);
			}
			try {
				const accept = await prompt(product.serverLicensePrompt);
				if (!accept) {
					process.exit(1);
				}
			} catch (e) {
				console.log(e);
				process.exit(1);
			}
		}
	}

	let firstRequest = true;
	let firstWebSocket = true;

	let address: string | AddressInfo | null = null;
	// --- Start PWB ---
	const useSSL = (parsedArgs['cert-key'] && parsedArgs['cert']) ? true : false;
	// @ts-ignore: https/http type conditionals confuse TS
	const server = (useSSL ? https : http).createServer(useSSL ? {
		key: fs.readFileSync(parsedArgs['cert-key']),
		cert: fs.readFileSync(parsedArgs['cert']),
		// @ts-ignore req/res types not inferred
	} : {}, async (req, res) => {
		if (firstRequest) {
			firstRequest = false;
			perf.mark('code/server/firstRequest');
		}
		const remoteExtensionHostAgentServer = await getRemoteExtensionHostAgentServer();
		// --- Start Positron ---
		// Posit Workbench asks the session to suspend (rserver sends this path bare)
		if (req.method === 'POST' && req.url?.startsWith('/suspend-session')) {
			if (!remoteExtensionHostAgentServer.hasValidConnectionToken?.(req)) {
				res.writeHead(403, { 'Content-Type': 'text/plain' });
				return void res.end('Forbidden');
			}
			return suspendSession(res, new URL(req.url, 'http://localhost').searchParams.get('force') === '1');
		}
		// --- End Positron ---
		return remoteExtensionHostAgentServer.handleRequest(req, res);
	});
	// PWB Modify Start: Add upgradedHead parameter to handleUpgrade for server proxy support
	// @ts-ignore argument types not inferred
	server.on('upgrade', async (req, socket, upgradeHead) => {
		// PWB Modify End
		if (firstWebSocket) {
			firstWebSocket = false;
			perf.mark('code/server/firstWebSocket');
		}
		const remoteExtensionHostAgentServer = await getRemoteExtensionHostAgentServer();
		// PWB Modify Start: Add upgradedHead parameter to handleUpgrade for server proxy support
		// @ts-ignore
		return remoteExtensionHostAgentServer.handleUpgrade(req, socket, upgradeHead);
		// PWB Modify End
	});
	// @ts-ignore argument types not inferred
	server.on('error', async (err) => {
		const remoteExtensionHostAgentServer = await getRemoteExtensionHostAgentServer();
		return remoteExtensionHostAgentServer.handleServerError(err);
	});
	// --- End PWB ---

	const host = sanitizeStringArg(parsedArgs['host']) || (parsedArgs['compatibility'] !== '1.63' ? 'localhost' : undefined);
	const nodeListenOptions = (
		parsedArgs['socket-path']
			? { path: sanitizeStringArg(parsedArgs['socket-path']) }
			: { host, port: await parsePort(host, sanitizeStringArg(parsedArgs['port'])) }
	);
	server.listen(nodeListenOptions, async () => {
		let output = Array.isArray(product.serverGreeting) && product.serverGreeting.length ? `\n\n${product.serverGreeting.join('\n')}\n\n` : ``;

		if (typeof nodeListenOptions.port === 'number' && parsedArgs['print-ip-address']) {
			const ifaces = os.networkInterfaces();
			Object.keys(ifaces).forEach(function (ifname) {
				ifaces[ifname]?.forEach(function (iface) {
					if (!iface.internal && iface.family === 'IPv4') {
						output += `IP Address: ${iface.address}\n`;
					}
				});
			});
		}

		address = server.address();
		if (address === null) {
			throw new Error('Unexpected server address');
		}

		output += `Server bound to ${typeof address === 'string' ? address : `${address.address}:${address.port} (${address.family})`}\n`;
		// Do not change this line. VS Code looks for this in the output.
		output += `Extension host agent listening on ${typeof address === 'string' ? address : address.port}\n`;
		console.log(output);

		perf.mark('code/server/started');
		(globalThis as { vscodeServerListenTime?: number }).vscodeServerListenTime = performance.now();

		await getRemoteExtensionHostAgentServer();

		// --- Start Positron ---
		// Start the kernel supervisor only after the license check in
		// getRemoteExtensionHostAgentServer() passes.
		//
		// In web mode (used in Posit Workbench), start the Positron Kernel
		// Supervisor process that will manage all the kernels for all the windows
		// that connect to this server.
		//
		// If hasWebUi is false, then this is a headless REH server (probably remote
		// SSH) and we'll let it manage its own kernels.
		const hasWebUi =
			fs.existsSync(FileAccess.asFileUri('vs/code/browser/workbench/workbench.html').fsPath);
		if (_remoteExtensionHostAgentServer?.unlicensed) {
			// The license check failed and the server is only serving the license
			// page. Starting the supervisor would leave kernels running behind it.
			console.error('Not starting the Positron Kernel Supervisor: no valid Positron license.');
		} else if (hasWebUi) {
			await startKernelSupervisor();
		} else {
			console.info('Skipping Kernel Supervisor startup for headless REH server.');
		}
		// --- End Positron ---
	});

	process.on('exit', () => {
		server.close();
		if (_remoteExtensionHostAgentServer) {
			_remoteExtensionHostAgentServer.dispose();
		}
	});

	// --- Start PWB ---
	// Shut down cleanly on SIGTERM/SIGINT so that terminating a session (for
	// example quitting it from the Posit Workbench home page, which arrives as
	// SIGTERM on Kubernetes and Slurm) reports exit code 0 instead of
	// 128+signal. A non-zero exit marks the Kubernetes session pod Error and
	// its Job Failed (posit-dev/positron#13719). Setting
	// RSTUDIO_FORCE_NON_ZERO_EXIT_CODE=1 restores the 128+signal exit codes,
	// matching the escape hatch rsession honors. prependListener + a deferred
	// exit lets the exit-diagnostics signal listener (registered earlier,
	// smoke tests only) still log the signal without double-exiting.
	for (const shutdownSignal of ['SIGTERM', 'SIGINT'] as NodeJS.Signals[]) {
		process.prependListener(shutdownSignal, () => {
			if (shuttingDownGracefully) {
				return;
			}
			shuttingDownGracefully = true;
			const signalNumber = (os.constants.signals as Record<string, number>)[shutdownSignal];
			const exitCode = process.env['RSTUDIO_FORCE_NON_ZERO_EXIT_CODE'] === '1' && typeof signalNumber === 'number'
				? 128 + signalNumber
				: 0;
			console.log(`Received ${shutdownSignal}; shutting down (exit code ${exitCode}).`);
			try {
				server.close();
				_remoteExtensionHostAgentServer?.dispose();
			} catch (err) {
				// Keep the shutdown path self-contained. `DisposableStore` rethrows
				// errors from its children, and without this the throw would escape
				// into the global `uncaughtException` handler that `ErrorTelemetry`
				// installs, which reports a clean shutdown as an unexpected server
				// error. The exit code is unaffected either way.
				console.error(`Error during graceful shutdown; exiting ${exitCode} anyway.`, err);
			} finally {
				setImmediate(() => process.exit(exitCode));
			}
		});
	}
	// --- End PWB ---
}

function sanitizeStringArg(val: unknown): string | undefined {
	if (Array.isArray(val)) { // if an argument is passed multiple times, minimist creates an array
		val = val.pop(); // take the last item
	}
	return typeof val === 'string' ? val : undefined;
}

/**
 * Records why/when the remote server process exits, to help debug unexpected
 * server exits in the remote smoke tests (which surface to the client as
 * `Unknown reconnection token` reconnection failures). The handlers tell apart a
 * self-exit (`beforeExit`), an external kill (`signal`) and a crash
 * (`uncaughtExceptionMonitor`). Gated behind the `VSCODE_SERVER_EXIT_DIAGNOSTICS`
 * env var (set by the smoke tests) so it adds no product noise. Lines are
 * appended synchronously to a `server-exit-diagnostics.log` file in the server's
 * `--logsPath` directory (falling back to `os.tmpdir()` when `--logsPath` is not
 * provided) so they survive process teardown (an async stdio write from an
 * `exit` handler does not).
 */
function installServerProcessExitDiagnostics(): void {
	if (!process.env['VSCODE_SERVER_EXIT_DIAGNOSTICS']) {
		return;
	}

	const startTime = Date.now();

	// Append diagnostics synchronously to a file rather than relying on
	// `console.error`: a process `exit` handler cannot flush an async pipe write
	// (the server's stdio is piped through the test resolver, and on Windows
	// additionally through a `cmd.exe`/batch wrapper) before the process dies,
	// so the exit-time lines we care about most were being dropped. A synchronous
	// `fs.appendFileSync` survives teardown. We target the server's `--logsPath`
	// directory because it is captured as a smoke test artifact.
	const logsPath = sanitizeStringArg(parsedArgs['logsPath']) || os.tmpdir();
	const diagnosticsFile = path.join(logsPath, 'server-exit-diagnostics.log');
	try {
		fs.mkdirSync(logsPath, { recursive: true });
	} catch {
		// best effort: the directory is normally created by the server already
	}

	// The file write is authoritative: it is synchronous (so it survives process
	// teardown) and goes to a captured smoke artifact. We additionally mirror to
	// stderr for live visibility in the test resolver's output channel, but that
	// mirror is dangerous precisely because these diagnostics fire when the
	// server's stdio pipe is dying: a write to a broken pipe throws `EPIPE`
	// synchronously and/or emits an async `error` event, either of which Node
	// promotes to an uncaught exception — which re-enters the
	// `uncaughtExceptionMonitor` handler below and loops (one CI run produced a
	// 386MB log this way). We therefore make the mirror best-effort and latch it
	// off after the first failure, and attach an `error` handler so async pipe
	// errors are swallowed rather than crashing the process.
	let mirrorToStderr = true;
	try {
		process.stderr.on('error', () => { mirrorToStderr = false; });
	} catch {
		mirrorToStderr = false;
	}

	const log = (message: string) => {
		const line = `[server-exit-diagnostics][${new Date().toISOString()}][pid:${process.pid}][+${Date.now() - startTime}ms] ${message}`;
		try {
			fs.appendFileSync(diagnosticsFile, `${line}\n`);
		} catch {
			// ignore logging failures while the process is tearing down
		}
		if (mirrorToStderr) {
			try {
				process.stderr.write(`${line}\n`);
			} catch {
				// Broken pipe during teardown: stop mirroring so we can never
				// throw (and thus loop) on subsequent diagnostics.
				mirrorToStderr = false;
			}
		}
	};

	const describeState = (): string => {
		try {
			const processWithResources = process as NodeJS.Process & { getActiveResourcesInfo?(): string[] };
			const activeResources = processWithResources.getActiveResourcesInfo?.() ?? [];
			const memory = process.memoryUsage();
			return `uptime=${process.uptime().toFixed(3)}s rss=${Math.round(memory.rss / 1024 / 1024)}MB activeResources=[${activeResources.join(', ')}]`;
		} catch (err) {
			return `(failed to collect process state: ${err})`;
		}
	};

	log(`installed. ppid=${process.ppid} platform=${process.platform} node=${process.version} argv=${JSON.stringify(process.argv.slice(2))}`);

	process.on('beforeExit', code => log(`'beforeExit' (code: ${code}) — event loop drained, process will exit on its own. ${describeState()}`));
	process.on('exit', code => log(`'exit' (code: ${code}). ${describeState()}`));

	// `uncaughtExceptionMonitor` is observational: it runs before the process
	// crashes but does NOT prevent the default crash, so the real failure mode
	// is preserved. It also fires for unhandled rejections that get promoted to
	// uncaught exceptions by Node's default policy. Guard against re-entrancy:
	// if logging an exception were to itself throw (and get promoted to another
	// uncaught exception), we must not recurse into this handler forever.
	let handlingUncaughtException = false;
	process.on('uncaughtExceptionMonitor', (err, origin) => {
		if (handlingUncaughtException) {
			return;
		}
		handlingUncaughtException = true;
		try {
			log(`'uncaughtExceptionMonitor' (origin: ${origin}): ${err?.stack || err}`);
		} finally {
			handlingUncaughtException = false;
		}
	});

	const signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGBREAK', 'SIGQUIT'];
	for (const signal of signals) {
		try {
			process.on(signal, () => {
				log(`received signal '${signal}' — terminating. ${describeState()}`);
				// --- Start PWB ---
				if (shuttingDownGracefully) {
					// The graceful shutdown handler owns the exit; we only log.
					return;
				}
				// --- End PWB ---
				// Preserve default termination semantics after logging.
				const signalNumber = (os.constants.signals as Record<string, number>)[signal];
				process.exit(typeof signalNumber === 'number' ? 128 + signalNumber : 1);
			});
		} catch {
			// Not all signals can be listened to on all platforms (e.g. SIGBREAK).
		}
	}
}

/**
 * If `--port` is specified and describes a single port, connect to that port.
 *
 * If `--port`describes a port range
 * then find a free port in that range. Throw error if no
 * free port available in range.
 *
 * In absence of specified ports, connect to port 8000.
 */
async function parsePort(host: string | undefined, strPort: string | undefined): Promise<number> {
	if (strPort) {
		let range: { start: number; end: number } | undefined;
		if (strPort.match(/^\d+$/)) {
			return parseInt(strPort, 10);
		} else if (range = parseRange(strPort)) {
			const port = await findFreePort(host, range.start, range.end);
			if (port !== undefined) {
				return port;
			}
			// Remote-SSH extension relies on this exact port error message, treat as an API
			console.warn(`--port: Could not find free port in range: ${range.start} - ${range.end} (inclusive).`);
			process.exit(1);

		} else {
			console.warn(`--port "${strPort}" is not a valid number or range. Ranges must be in the form 'from-to' with 'from' an integer larger than 0 and not larger than 'end'.`);
			process.exit(1);
		}
	}
	return 8000;
}

function parseRange(strRange: string): { start: number; end: number } | undefined {
	const match = strRange.match(/^(\d+)-(\d+)$/);
	if (match) {
		const start = parseInt(match[1], 10), end = parseInt(match[2], 10);
		if (start > 0 && start <= end && end <= 65535) {
			return { start, end };
		}
	}
	return undefined;
}

/**
 * Starting at the `start` port, look for a free port incrementing
 * by 1 until `end` inclusive. If no free port is found, undefined is returned.
 */
async function findFreePort(host: string | undefined, start: number, end: number): Promise<number | undefined> {
	const testPort = (port: number) => {
		return new Promise((resolve) => {
			const server = http.createServer();
			server.listen(port, host, () => {
				server.close();
				resolve(true);
			}).on('error', () => {
				resolve(false);
			});
		});
	};
	for (let port = start; port <= end; port++) {
		if (await testPort(port)) {
			return port;
		}
	}
	return undefined;
}

async function loadCode(nlsConfiguration: INLSConfiguration) {
	await bootstrapCode(nlsConfiguration);
	return import('./vs/server/node/server.main.js');
}

async function bootstrapCode(nlsConfiguration: INLSConfiguration) {
	// required for `bootstrap-esm` to pick up NLS messages
	process.env['VSCODE_NLS_CONFIG'] = JSON.stringify(nlsConfiguration);

	// See https://github.com/microsoft/vscode-remote-release/issues/6543
	// We would normally install a SIGPIPE listener in bootstrap-node.js
	// But in certain situations, the console itself can be in a broken pipe state
	// so logging SIGPIPE to the console will cause an infinite async loop
	process.env['VSCODE_HANDLES_SIGPIPE'] = 'true';

	if (process.env['VSCODE_DEV']) {
		// When running out of sources, we need to load node modules from remote/node_modules,
		// which are compiled against nodejs, not electron
		process.env['VSCODE_DEV_INJECT_NODE_MODULE_LOOKUP_PATH'] = process.env['VSCODE_DEV_INJECT_NODE_MODULE_LOOKUP_PATH'] || path.join(import.meta.dirname, '..', 'remote', 'node_modules');
		devInjectNodeModuleLookupPath(process.env['VSCODE_DEV_INJECT_NODE_MODULE_LOOKUP_PATH']);
	} else {
		delete process.env['VSCODE_DEV_INJECT_NODE_MODULE_LOOKUP_PATH'];
	}

	// Remove global paths from the node module lookup (node.js only)
	removeGlobalNodeJsModuleLookupPaths();

	// Bootstrap ESM
	await bootstrapESM();
}

function hasStdinWithoutTty(): boolean {
	try {
		return !process.stdin.isTTY; // Via https://twitter.com/MylesBorins/status/782009479382626304
	} catch (error) {
		// Windows workaround for https://github.com/nodejs/node/issues/11656
	}
	return false;
}

function prompt(question: string): Promise<boolean> {
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout
	});
	return new Promise((resolve, reject) => {
		rl.question(question + ' ', async function (data) {
			rl.close();
			const str = data.toString().trim().toLowerCase();
			if (str === '' || str === 'y' || str === 'yes') {
				resolve(true);
			} else if (str === 'n' || str === 'no') {
				resolve(false);
			} else {
				process.stdout.write('\nInvalid Response. Answer either yes (y, yes) or no (n, no)\n');
				resolve(await prompt(question));
			}
		});
	});
}

// --- Start Positron ---
/**
 * Start a Positron Kernel Supervisor process. This process is shared among all
 * the windows that connect to this server. We start it here so that it'll be warm
 * when the first window connects.
 */
async function startKernelSupervisor() {
	// Create the log file path. We put this in the user data path rather than
	// the temporary directory since some environments clean up the temporary
	// directory aggressively.
	const userDataPath = getUserDataPath(parsedArgs, product.nameShort || 'positron');
	const logFile = path.join(userDataPath, `positron-supervisor-${process.pid}.log`);

	// Unlikely, but if the log file already exists, delete it; it is stale.
	if (fs.existsSync(logFile)) {
		fs.unlinkSync(logFile);
	}

	// Create the user data dir
	const userDataDir = path.dirname(logFile);
	if (!fs.existsSync(userDataDir)) {
		try {
			fs.mkdirSync(userDataDir, { recursive: true });
		} catch (err) {
			console.error(`Failed to create user data directory for supervisor files: ${userDataDir}`, err);
		}
	}

	// Search local paths for the supervisor
	const supervisorPaths = [
		// Dev build of the supervisor in the kallichore repository (debug version)
		path.join(import.meta.dirname, '..', '..',
			'kallichore', 'target', 'debug', 'kcserver'),
		// Dev build of the supervisor in the kallichore repository (release version)
		path.join(import.meta.dirname, '..', '..',
			'kallichore', 'target', 'release', 'kcserver'),
		// Release build of the supervisor, or a dev build in the extensions folder
		path.join(import.meta.dirname, '..',
			'extensions', 'positron-supervisor', 'resources', 'kallichore', 'kcserver'),
	];

	// Find the first of these paths that exists.
	const supervisorPath = supervisorPaths.find((p) => fs.existsSync(p));
	if (!supervisorPath) {
		process.stderr.write('The Positron Kernel Supervisor was not found and will not be started.\n');
		return;
	}

	// Host an in-memory handshake broker. kcserver connects to this socket once
	// at startup and reports its connection details (transport, address, bearer
	// token, etc.); we cache them in memory and re-serve them to each window's
	// extension host over the same socket. The token never touches disk and
	// never enters an environment variable -- only the socket path does. If the
	// socket setup fails, we do not fall back to a file: we skip the pre-warm and
	// let the per-window (desktop-style) launch path take over instead.
	let broker: SupervisorHandshakeBroker;
	try {
		broker = await SupervisorHandshakeBroker.create(`positron-supervisor-${process.pid}`);
	} catch (err) {
		process.stderr.write(`Failed to create the Positron Kernel Supervisor handshake socket; ` +
			`the supervisor will be started per-window instead. Error: ${err}\n`);
		return;
	}

	// Use a platform-appropriate IPC (domain socket) transport by default rather
	// than kcserver's TCP default, mirroring the desktop extension's `ipc`
	// default (see `kernelSupervisor.transport`). Domain sockets keep the
	// supervisor off a listening TCP port and confine it to the same-user trust
	// boundary. Windows has no Unix domain sockets, so use a named pipe there.
	const transport = os.platform() === 'win32' ? 'named-pipe' : 'socket';

	// Start the supervisor process.
	process.stdout.write(`\nStarting Positron Kernel Supervisor (${supervisorPath})...\n`);
	const supervisorProcess = spawn(supervisorPath, [
		'--handshake-socket', broker.socketPath,
		'--transport', transport,
		'--log-file', logFile,
		'--resource-sample-interval', '0',
		...suspendArgs(userDataPath)]);
	supervisorProcess.stdout.on('data', (data) => {
		process.stdout.write(data);
	});
	supervisorProcess.stderr.on('data', (data) => {
		process.stderr.write(data);
	});
	supervisorProcess.on('error', (err) => {
		process.stderr.write(`Failed to start the Positron Kernel Supervisor: ${err}\n`);
		broker.dispose();
	});

	// Wait for kcserver to report its connection details before publishing the
	// socket path. Windows inherit this environment variable only when their
	// extension host is spawned (after server startup), so by publishing it only
	// once the broker has the cached payload, a window that later connects always
	// finds the details ready to read.
	//
	// This variable is a contract with code outside this repo. The Posit
	// Workbench extension's session agent (rstudio/rstudio-workbench-vscode-ext)
	// reads it, connects to the broker like a window does, and uses the
	// connection details to poll kcserver for kernel activity so Workbench can
	// apply its idle session timeout. Coordinate any change to the variable
	// name or the payload with that extension; see
	// https://github.com/rstudio/rstudio-workbench-vscode-ext/issues/536.
	try {
		await broker.ready(SUPERVISOR_HANDSHAKE_TIMEOUT_MS);
		process.env['POSITRON_SUPERVISOR_HANDSHAKE_SOCKET'] = broker.socketPath;
		process.stdout.write(`Positron Kernel Supervisor handshake complete.\n`);
		kernelSupervisor = { process: supervisorProcess, broker };
		// The supervisor stops the kernels when the server exits
		process.on('exit', () => supervisorProcess.kill());
	} catch (err) {
		// The pre-warm failed; tear down the broker and let each window launch
		// its own supervisor via the desktop-style path.
		process.stderr.write(`The Positron Kernel Supervisor did not report its connection ` +
			`details; the supervisor will be started per-window instead. Error: ${err}\n`);
		broker.dispose();
	}
}

/**
 * The kernel supervisor's suspend arguments. The supervisor never exits on its
 * own, since nothing would restart it.
 *
 * Posit Workbench names the session (POSITRON_SUSPEND_INSTANCE_ID) and decides
 * itself when sessions suspend. Otherwise the supervisor suspends each session
 * that has been idle and disconnected for POSITRON_SUSPEND_IDLE_HOURS (0 means
 * never), and all of them when the server exits. POSITRON_SUSPEND_BLOCKED says
 * whether to `keep` or `stop` idle sessions that can't be suspended.
 */
function suspendArgs(userDataPath: string): string[] {
	const args = [
		'--suspend-dir', process.env['POSITRON_SUSPEND_DIR'] || path.join(userDataPath, 'suspended-sessions'),
		'--no-client-grace', '0'];
	const maxSizeMb = Number(process.env['POSITRON_SUSPEND_MAX_SIZE_MB']);
	if (maxSizeMb > 0) {
		args.push('--suspend-max-size', String(maxSizeMb * 1024 * 1024));
	}
	const instanceId = process.env['POSITRON_SUSPEND_INSTANCE_ID'];
	if (instanceId) {
		args.push('--instance-id', instanceId);
	} else {
		const hours = Number(process.env['POSITRON_SUSPEND_IDLE_HOURS'] || 4);
		args.push(
			'--shutdown-action', 'suspend',
			'--idle-suspend-seconds', String(hours >= 0 ? Math.round(hours * 3600) : 0),
			'--idle-suspend-blocked', process.env['POSITRON_SUSPEND_BLOCKED'] === 'stop' ? 'stop' : 'keep');
	}
	return args;
}

interface SupervisorSuspendResult {
	results: { status: string; blockers?: { message: string }[]; error?: string }[];
	cancelled?: boolean;
	exiting?: boolean;
}

/** Sends a request to the kernel supervisor and reads its JSON response. */
function postToSupervisor(payload: string, urlPath: string, body: object): Promise<SupervisorSuspendResult> {
	const connection = JSON.parse(payload);
	const data = JSON.stringify(body);
	return new Promise((resolve, reject) => {
		const req = http.request({
			...(connection.socket_path ? { socketPath: connection.socket_path } : { host: '127.0.0.1', port: connection.port }),
			path: urlPath,
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'Content-Length': Buffer.byteLength(data),
				...(connection.bearer_token ? { Authorization: `Bearer ${connection.bearer_token}` } : {}),
			},
		}, res => {
			let text = '';
			res.setEncoding('utf8');
			res.on('data', chunk => text += chunk);
			res.on('end', () => {
				try {
					resolve(JSON.parse(text));
				} catch {
					reject(new Error(`${res.statusCode}: ${text}`));
				}
			});
		});
		req.on('error', reject);
		req.end(data);
	});
}

/**
 * Suspends every kernel session and exits with code 0, which Posit Workbench
 * records as a suspended session. Answers 200 when the server is about to
 * exit, and 409 with what is blocking the suspend otherwise.
 */
async function suspendSession(res: http.ServerResponse, force: boolean): Promise<void> {
	const respond = (status: number, text: string) => new Promise<void>(resolve => {
		res.writeHead(status, { 'Content-Type': 'text/plain' });
		res.end(text, () => resolve());
	});

	if (!process.env['POSITRON_SUSPEND_INSTANCE_ID']) {
		return respond(409, 'Session suspend is not enabled.');
	}
	const supervisor = kernelSupervisor;
	if (!supervisor?.broker.payload) {
		return respond(409, 'The kernel supervisor is not running.');
	}

	let result: SupervisorSuspendResult;
	try {
		result = await postToSupervisor(supervisor.broker.payload, '/suspend',
			{ mode: force ? 'best_effort' : 'strict', reason: 'host', shutdown: true });
	} catch (err) {
		return respond(409, `The kernel supervisor did not respond: ${err}`);
	}
	if (!result.exiting) {
		const reasons = new Set(result.results.filter(r => r.status !== 'suspended').flatMap(r =>
			r.blockers?.length ? r.blockers.map(b => b.message) : [r.error || r.status]));
		return respond(409, result.cancelled ? 'The session was reopened.' : [...reasons].join('; '));
	}

	await respond(200, 'Suspended');
	await new Promise(resolve => {
		if (supervisor.process.exitCode !== null) {
			resolve(undefined);
		}
		supervisor.process.once('exit', resolve);
		setTimeout(resolve, 30_000);
	});
	console.log('Sessions suspended; exiting.');
	process.exit(0);
}
// --- End Positron ---
