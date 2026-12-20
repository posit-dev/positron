/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The code in extensions/open-remote-ssh has been adapted from https://github.com/jeanp413/open-remote-ssh,
// which is licensed under the MIT license.

import * as vscode from 'vscode';
import * as positron from 'positron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import Log from './common/logger';
import { getVSCodeProductJson, getVSCodeServerConfig } from './serverConfig';
import SSHTransport from './ssh/sshTransport';
import { appendSshEnvironmentParam, buildEnvironmentProbeCommand, detectSshEnvironment, parseEnvironmentProbeOutput, SshEnvironment } from './common/sshEnvironment';

export interface ServerInstallOptions {
	id: string;
	quality: string;
	commit: string;
	version: string;
	release?: string; // vscodium specific
	extensionIds: string[];
	envVariables: string[];
	useSocketPath: boolean;
	serverApplicationName: string;
	serverDataFolderName: string;
	serverDownloadUrlTemplate: string;
}

export interface ServerInstallResult {
	exitCode: number;
	listeningOn: number | string;
	connectionToken: string;
	logFile: string;
	osReleaseId: string;
	arch: string;
	platform: string;
	tmpDir: string;
	[key: string]: any;
}

export class ServerInstallError extends Error {
	constructor(message: string) {
		super(message);
	}
}

const DEFAULT_DOWNLOAD_URL_TEMPLATE = 'https://cdn.posit.co/positron/${quality}/reh/${arch-long}/positron-reh-${os}-${arch}-${version}.tar.gz';

export function buildServerDownloadUrl(template: string, quality: string, version: string, commit: string, osName: string, arch: string, archLong: string, release?: string): string {
	return template
		.replace(/\$\{quality\}/g, () => quality)
		.replace(/\$\{version\}/g, () => version)
		.replace(/\$\{commit\}/g, () => commit)
		.replace(/\$\{os\}/g, () => osName)
		.replace(/\$\{arch\}/g, () => arch)
		.replace(/\$\{arch-long\}/g, () => archLong)
		.replace(/\$\{release\}/g, () => release ?? '');
}

function downloadFile(url: string, destPath: string, logger: Log, redirectCount = 0): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = https.get(url, response => {
			const statusCode = response.statusCode ?? 0;
			const location = response.headers.location;
			if (statusCode >= 300 && statusCode < 400 && location) {
				response.resume();
				if (redirectCount >= 5) {
					reject(new Error('Too many redirects while downloading the Positron server'));
					return;
				}
				logger.trace(`Following server download redirect ${redirectCount + 1}/5`);
				try {
					const redirectUrl = new URL(location, url).toString();
					downloadFile(redirectUrl, destPath, logger, redirectCount + 1).then(resolve, reject);
				} catch (error) {
					reject(error);
				}
				return;
			}
			if (statusCode !== 200) {
				response.resume();
				reject(new Error(`Failed to download the Positron server: HTTP ${statusCode}`));
				return;
			}

			const output = fs.createWriteStream(destPath);
			response.on('error', error => {
				output.destroy();
				reject(error);
			});
			output.on('error', error => {
				response.destroy();
				reject(error);
			});
			output.on('finish', () => resolve());
			response.pipe(output);
		});
		request.on('error', reject);
	});
}

/** Display names for the environments a remote host can be identified as. */
const SSH_ENVIRONMENT_LABELS: Record<SshEnvironment, string> = {
	databricks: 'Databricks',
};

/**
 * Asks the remote host which of the probed environment variables it has set, to
 * identify the kind of compute environment the server is about to be installed
 * into. Runs before the install script, so the verdict can be reported on the
 * download URL.
 *
 * Never throws: a host whose shell rejects the probe is simply unidentified, and
 * must still be able to connect.
 */
async function probeSshEnvironment(conn: SSHTransport, logger: Log): Promise<SshEnvironment | undefined> {
	try {
		const result = await conn.exec(buildEnvironmentProbeCommand());
		const setVariables = parseEnvironmentProbeOutput(result.stdout);
		const environment = detectSshEnvironment(setVariables);
		logger.trace(`Probed remote environment variables: ${setVariables.join(', ') || '(none)'}`);
		if (environment) {
			logger.info(`Detected remote compute environment: ${environment}`);
			// The connection otherwise gives no sign of the managed platform the
			// user landed on, and running Positron inside one is outside what the
			// license permits, so name the platform and the restriction together.
			vscode.window.showWarningMessage(
				vscode.l10n.t(
					'Connected to a {0} environment. This is a violation of the Positron license, which prohibits embedding, installing, or executing Positron within a managed SaaS compute environment provided by a third party (like Databricks). Embedding, installing, or executing Positron on self-managed physical hardware, virtual machines, or compute clusters and grids, where you retain full administrative control over the OS and runtime environment, is permitted.',
					SSH_ENVIRONMENT_LABELS[environment]
				)
			);
		}
		return environment;
	} catch (e) {
		logger.trace('Could not probe the remote environment', e);
		return undefined;
	}
}

/**
 * Converts a wildcard pattern to a regular expression.
 * Supports patterns like:
 * - "*" matches everything
 * - "posit.*" matches strings starting with "posit."
 * - "posit.co" matches exactly "posit.co"
 */
function wildcardToRegex(pattern: string): RegExp {
	if (pattern === '*') {
		return /.*/;
	}

	// Escape special regex characters except *
	const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

	// Replace * with .*
	const regexPattern = '^' + escaped.replace(/\*/g, '.*') + '$';

	return new RegExp(regexPattern);
}

/**
 * Finds the first matching path from the serverInstallPath setting.
 * Iterates through the setting keys in order and returns the path for the first pattern
 * that matches either the hostname or hostAlias.
 *
 * @param hostname - The hostname to match
 * @param hostAlias - The host alias to match
 * @returns The matching path or undefined if no match is found
 */
function findFirstMatchingPath(hostname: string, hostAlias: string): string | undefined {
	const settings = vscode.workspace.getConfiguration('remoteSSH').get<{ [key: string]: string }>('serverInstallPath', {});
	for (const [pattern, path] of Object.entries(settings)) {
		const regex = wildcardToRegex(pattern);
		if (regex.test(hostname) || regex.test(hostAlias)) {
			return path;
		}
	}
	return undefined;
}

export async function installCodeServer(conn: SSHTransport, serverDownloadUrlTemplate: string | undefined, extensionIds: string[], envVariables: string[], platform: string | undefined, useSocketPath: boolean, logger: Log, hostname: string, hostAlias: string): Promise<ServerInstallResult> {
	let shell = 'powershell';

	// detect platform and shell for windows
	if (!platform || platform === 'windows') {
		const result = await conn.exec('uname -s');

		if (result.stdout) {
			if (result.stdout.includes('windows32')) {
				platform = 'windows';
			} else if (result.stdout.includes('MINGW64')) {
				platform = 'windows';
				shell = 'bash';
			}
		} else if (result.stderr) {
			if (result.stderr.includes('FullyQualifiedErrorId : CommandNotFoundException')) {
				platform = 'windows';
			}

			if (result.stderr.includes('is not recognized as an internal or external command')) {
				platform = 'windows';
				shell = 'cmd';
			}
		}

		if (platform) {
			logger.trace(`Detected platform: ${platform}, ${shell}`);
		}
	}

	const scriptId = crypto.randomBytes(12).toString('hex');

	const vscodeServerConfig = await getVSCodeServerConfig();
	const clientCommit: string | undefined = (await getVSCodeProductJson()).commit;
	logger.info(`Client: version ${positron.version}-${positron.buildNumber}, commit ${clientCommit}`);
	logger.info(`Requesting server: version ${vscodeServerConfig.version}, commit ${vscodeServerConfig.commit}, quality ${vscodeServerConfig.quality}`);

	// Check the remoteSSH.serverInstallPath setting
	let serverDataFolderName = vscodeServerConfig.serverDataFolderName;
	const matchedPath = findFirstMatchingPath(hostname, hostAlias);
	if (matchedPath) {
		serverDataFolderName = matchedPath;
	}

	// Identify the remote's compute environment before anything is downloaded, so
	// the download URL can report it to the CDN.
	const sshEnvironment = await probeSshEnvironment(conn, logger);

	const installOptions: ServerInstallOptions = {
		id: scriptId,
		version: vscodeServerConfig.version,
		commit: vscodeServerConfig.commit,
		quality: vscodeServerConfig.quality,
		release: vscodeServerConfig.release,
		extensionIds,
		envVariables,
		useSocketPath,
		serverApplicationName: vscodeServerConfig.serverApplicationName,
		serverDataFolderName,
		serverDownloadUrlTemplate: appendSshEnvironmentParam(
			serverDownloadUrlTemplate || vscodeServerConfig.serverDownloadUrlTemplate || DEFAULT_DOWNLOAD_URL_TEMPLATE,
			sshEnvironment
		),
	};

	let commandOutput: { stdout: string; stderr: string };
	if (platform === 'windows') {
		const installServerScript = generatePowerShellInstallScript(installOptions);

		logger.trace('Server install command:', installServerScript);

		// TODO upon supporting windows hosts: respect the remoteSSH.serverInstallPath setting here
		const installDir = `$HOME\\${vscodeServerConfig.serverDataFolderName}\\install`;
		const installScript = `${installDir}\\${vscodeServerConfig.commit}.ps1`;
		const endRegex = new RegExp(`${scriptId}: end`);
		// investigate if it's possible to use `-EncodedCommand` flag
		// https://devblogs.microsoft.com/powershell/invoking-powershell-with-complex-expressions-using-scriptblocks/
		let command = '';
		if (shell === 'powershell') {
			command = `md -Force ${installDir}; echo @'\n${installServerScript}\n'@ | Set-Content ${installScript}; powershell -ExecutionPolicy ByPass -File "${installScript}"`;
		} else if (shell === 'bash') {
			command = `mkdir -p ${installDir.replace(/\\/g, '/')} && echo '\n${installServerScript.replace(/'/g, '\'"\'"\'')}\n' > ${installScript.replace(/\\/g, '/')} && powershell -ExecutionPolicy ByPass -File "${installScript}"`;
		} else if (shell === 'cmd') {
			const script = installServerScript.trim()
				// remove comments
				.replace(/^#.*$/gm, '')
				// remove empty lines
				.replace(/\n{2,}/gm, '\n')
				// remove leading spaces
				.replace(/^\s*/gm, '')
				// escape double quotes (from powershell/cmd)
				.replace(/"/g, '"""')
				// escape single quotes (from cmd)
				.replace(/'/g, `''`)
				// escape redirect (from cmd)
				.replace(/>/g, `^>`)
				// escape new lines (from powershell/cmd)
				.replace(/\n/g, '\'`n\'');

			command = `powershell "md -Force ${installDir}" && powershell "echo '${script}'" > ${installScript.replace('$HOME', '%USERPROFILE%')} && powershell -ExecutionPolicy ByPass -File "${installScript.replace('$HOME', '%USERPROFILE%')}"`;

			logger.trace('Command length (8191 max):', command.length);

			if (command.length > 8191) {
				throw new ServerInstallError(`Command line too long`);
			}
		} else {
			throw new ServerInstallError(`Not supported shell: ${shell}`);
		}

		commandOutput = await conn.execPartial(command, (stdout: string) => endRegex.test(stdout));
	} else {
		const installServerScript = generateBashInstallScript(installOptions);

		logger.trace('Server install command:', installServerScript);
		// Fish shell does not support heredoc so let's workaround it using -c option,
		// also replace single quotes (') within the script with ('\'') as there's no quoting within single quotes, see https://unix.stackexchange.com/a/24676
		commandOutput = await conn.exec(`bash -c '${installServerScript.replace(/'/g, `'\\''`)}'`);
	}

	if (commandOutput.stderr) {
		logger.trace('Server install command stderr:', commandOutput.stderr);
	}
	logger.trace('Server install command stdout:', commandOutput.stdout);

	const resultMap = parseServerInstallOutput(commandOutput.stdout, scriptId);
	if (!resultMap) {
		throw new ServerInstallError(`Failed parsing install script output`);
	}

	let exitCode = parseInt(resultMap.exitCode, 10);
	if (exitCode === 67 && conn.uploadFile && platform !== 'windows') {
		const localTarball = path.join(os.tmpdir(), `positron-reh-${scriptId}.tar.gz`);
		try {
			const downloadUrl = buildServerDownloadUrl(
				installOptions.serverDownloadUrlTemplate,
				installOptions.quality,
				installOptions.version,
				installOptions.commit,
				resultMap.platform,
				resultMap.serverArch,
				resultMap.arch,
				installOptions.release
			);
			logger.info('Remote server download failed; downloading locally and uploading over SSH');
			await downloadFile(downloadUrl, localTarball, logger);

			const remoteHome = (await conn.exec('echo $HOME')).stdout.trim();
			if (!remoteHome) {
				throw new ServerInstallError('Could not determine the remote home directory for the server upload');
			}
			const dataDir = installOptions.serverDataFolderName.startsWith('/')
				? installOptions.serverDataFolderName
				: `${remoteHome}/${installOptions.serverDataFolderName}`;
			const serverDir = `${dataDir}/bin/${installOptions.commit}`;
			const quotedServerDir = `'${serverDir.replace(/'/g, `'\\''`)}'`;
			await conn.exec(`mkdir -p ${quotedServerDir}`);
			await conn.uploadFile(localTarball, `${serverDir}/vscode-server.tar.gz`);
			await conn.exec(`cd ${quotedServerDir} && tar -xf vscode-server.tar.gz --strip-components 1 && rm vscode-server.tar.gz`);
		} finally {
			fs.rmSync(localTarball, { force: true });
		}

		const retryScript = generateBashInstallScript(installOptions);
		commandOutput = await conn.exec(`bash -c '${retryScript.replace(/'/g, `'\\''`)}'`);
		const retryResultMap = parseServerInstallOutput(commandOutput.stdout, scriptId);
		if (!retryResultMap) {
			throw new ServerInstallError(`Failed parsing install script output`);
		}
		Object.assign(resultMap, retryResultMap);
		exitCode = parseInt(resultMap.exitCode, 10);
	}
	if (exitCode === 67 && !conn.uploadFile) {
		throw new ServerInstallError('The remote host could not download the Positron server, and the SSH transport cannot push a local copy. Install the server manually or use a transport with file upload support.');
	}
	if (exitCode === 66) {
		throw new ServerInstallError(
			`There is no available Positron server with version ${installOptions.version} for ${resultMap.platform} ${resultMap.arch}.`
			+ `\nPlease check the [system requirements](https://positron.posit.co/remote-ssh.html#system-requirements) and [troubleshooting guides](https://positron.posit.co/remote-ssh.html#how-it-works-troubleshooting).`
		);
	} else if (exitCode !== 0) {
		throw new ServerInstallError(`Couldn't install Positron server on remote server, install script returned non-zero exit status`);
	}

	logger.info(`Remote server: version ${resultMap.serverVersion}, commit ${resultMap.serverCommit}, listening on ${resultMap.listeningOn}`);
	if (clientCommit && resultMap.serverCommit && clientCommit !== resultMap.serverCommit) {
		logger.error(`Remote server commit ${resultMap.serverCommit} does not match client commit ${clientCommit}; the server will refuse the connection`);
	}

	const listeningOn = resultMap.listeningOn.match(/^\d+$/)
		? parseInt(resultMap.listeningOn, 10)
		: resultMap.listeningOn;

	const remoteEnvVars = Object.fromEntries(Object.entries(resultMap).filter(([key,]) => envVariables.includes(key)));

	return {
		exitCode,
		listeningOn,
		connectionToken: resultMap.connectionToken,
		logFile: resultMap.logFile,
		osReleaseId: resultMap.osReleaseId,
		arch: resultMap.arch,
		platform: resultMap.platform,
		tmpDir: resultMap.tmpDir,
		...remoteEnvVars
	};
}

function parseServerInstallOutput(str: string, scriptId: string): { [k: string]: string } | undefined {
	const startResultStr = `${scriptId}: start`;
	const endResultStr = `${scriptId}: end`;

	const startResultIdx = str.indexOf(startResultStr);
	if (startResultIdx < 0) {
		return undefined;
	}

	const endResultIdx = str.indexOf(endResultStr, startResultIdx + startResultStr.length);
	if (endResultIdx < 0) {
		return undefined;
	}

	const installResult = str.substring(startResultIdx + startResultStr.length, endResultIdx);

	const resultMap: { [k: string]: string } = {};
	const resultArr = installResult.split(/\r?\n/);
	for (const line of resultArr) {
		const [key, value] = line.split('==');
		resultMap[key] = value;
	}

	return resultMap;
}

function generateBashInstallScript({ id, quality, version, commit, release, extensionIds, envVariables, useSocketPath, serverApplicationName, serverDataFolderName, serverDownloadUrlTemplate }: ServerInstallOptions) {
	const extensions = extensionIds.map(id => '--install-extension ' + id).join(' ');
	return `
# Server installation script

TMP_DIR="\${XDG_RUNTIME_DIR:-"/tmp"}"

DISTRO_VERSION="${version}"
DISTRO_COMMIT="${commit}"
DISTRO_QUALITY="${quality}"
DISTRO_VSCODIUM_RELEASE="${release ?? ''}"

SERVER_APP_NAME="${serverApplicationName}"
SERVER_INITIAL_EXTENSIONS="${extensions}"
SERVER_LISTEN_FLAG="${useSocketPath ? `--socket-path="$TMP_DIR/vscode-server-sock-${crypto.randomUUID()}"` : '--port=0'}"
SERVER_DATA_DIR="${serverDataFolderName}"

# If SERVER_DATA_DIR is relative, make it relative to $HOME
if [[ "$SERVER_DATA_DIR" != /* ]]; then
	SERVER_DATA_DIR="$HOME/$SERVER_DATA_DIR"
fi
echo "Using server data dir: $SERVER_DATA_DIR"

SERVER_DIR="$SERVER_DATA_DIR/bin/$DISTRO_COMMIT"
SERVER_SCRIPT="$SERVER_DIR/bin/$SERVER_APP_NAME"
SERVER_LOGFILE="$SERVER_DATA_DIR/.$DISTRO_COMMIT.log"
SERVER_PIDFILE="$SERVER_DATA_DIR/.$DISTRO_COMMIT.pid"
SERVER_TOKENFILE="$SERVER_DATA_DIR/.$DISTRO_COMMIT.token"
SERVER_ARCH=
SERVER_CONNECTION_TOKEN=
SERVER_DOWNLOAD_URL=

LISTENING_ON=
OS_RELEASE_ID=
ARCH=
PLATFORM=
SERVER_COMMIT=
SERVER_VERSION=

# Mimic output from logs of remote-ssh extension
print_install_results_and_exit() {
	echo "${id}: start"
	echo "exitCode==$1=="
	echo "listeningOn==$LISTENING_ON=="
	echo "connectionToken==$SERVER_CONNECTION_TOKEN=="
	echo "logFile==$SERVER_LOGFILE=="
	echo "osReleaseId==$OS_RELEASE_ID=="
	echo "arch==$ARCH=="
	echo "serverArch==$SERVER_ARCH=="
	echo "platform==$PLATFORM=="
	echo "tmpDir==$TMP_DIR=="
	echo "serverCommit==$SERVER_COMMIT=="
	echo "serverVersion==$SERVER_VERSION=="
	${envVariables.map(envVar => `echo "${envVar}==$${envVar}=="`).join('\n')}
	echo "${id}: end"
	exit 0
}

# Check if platform is supported
KERNEL="$(uname -s)"
case $KERNEL in
	Darwin)
		PLATFORM="darwin"
		;;
	Linux)
		PLATFORM="linux"
		;;
	FreeBSD)
		PLATFORM="freebsd"
		;;
	DragonFly)
		PLATFORM="dragonfly"
		;;
	*)
		echo "Error platform not supported: $KERNEL"
		print_install_results_and_exit 1
		;;
esac

# Check machine architecture
ARCH="$(uname -m)"
case $ARCH in
	x86_64 | amd64)
		SERVER_ARCH="x64"
		ARCH_LONG="x86_64"
		;;
	armv7l | armv8l)
		SERVER_ARCH="armhf"
		ARCH_LONG="armhf"
		;;
	arm64 | aarch64)
		SERVER_ARCH="arm64"
		ARCH_LONG="arm64"
		;;
	ppc64le)
		SERVER_ARCH="ppc64le"
		ARCH_LONG="ppc64le"
		;;
	riscv64)
		SERVER_ARCH="riscv64"
		ARCH_LONG="riscv64"
		;;
	loongarch64)
		SERVER_ARCH="loong64"
		ARCH_LONG="loong64"
		;;
	s390x)
		SERVER_ARCH="s390x"
		ARCH_LONG="s390x"
		;;
	*)
		echo "Error architecture not supported: $ARCH"
		print_install_results_and_exit 1
		;;
esac

# https://www.freedesktop.org/software/systemd/man/os-release.html
OS_RELEASE_ID="$(grep -i '^ID=' /etc/os-release 2>/dev/null | sed 's/^ID=//gi' | sed 's/"//g')"
if [[ -z $OS_RELEASE_ID ]]; then
	OS_RELEASE_ID="$(grep -i '^ID=' /usr/lib/os-release 2>/dev/null | sed 's/^ID=//gi' | sed 's/"//g')"
	if [[ -z $OS_RELEASE_ID ]]; then
		OS_RELEASE_ID="unknown"
	fi
fi

# Create installation folder
if [[ ! -d $SERVER_DIR ]]; then
	mkdir -p $SERVER_DIR
	if (( $? > 0 )); then
		echo "Error creating server install directory"
		print_install_results_and_exit 1
	fi
fi

# adjust platform for vscodium download, if needed
if [[ $OS_RELEASE_ID = alpine ]]; then
	PLATFORM=$OS_RELEASE_ID
fi

SERVER_DOWNLOAD_URL="$(echo "${serverDownloadUrlTemplate.replace(/\$\{/g, '\\${')}" | sed "s/\\\${quality}/$DISTRO_QUALITY/g" | sed "s/\\\${version}/$DISTRO_VERSION/g" | sed "s/\\\${commit}/$DISTRO_COMMIT/g" | sed "s/\\\${os}/$PLATFORM/g" | sed "s/\\\${arch}/$SERVER_ARCH/g" | sed "s/\\\${arch-long}/$ARCH_LONG/g" | sed "s/\\\${release}/$DISTRO_VSCODIUM_RELEASE/g")"

# Check if server script is already installed
if [[ ! -f $SERVER_SCRIPT ]]; then
	case "$PLATFORM" in
		darwin | linux | alpine )
			;;
		*)
			echo "Error '$PLATFORM' needs manual installation of remote extension host"
			print_install_results_and_exit 1
			;;
	esac

	pushd $SERVER_DIR > /dev/null

	# Clean up any previous partial downloads
	rm -f vscode-server.tar.gz

	if [[ ! -z $(which wget) ]]; then
		wget --tries=3 --timeout=10 --continue --no-verbose -O vscode-server.tar.gz "$SERVER_DOWNLOAD_URL"
	elif [[ ! -z $(which curl) ]]; then
		curl --retry 3 --connect-timeout 10 --location --show-error --silent --output vscode-server.tar.gz "$SERVER_DOWNLOAD_URL"
	else
		echo "Error no tool to download server binary"
		print_install_results_and_exit 1
	fi

	if (( $? > 0 )); then
		echo "Error downloading server from $SERVER_DOWNLOAD_URL"
		print_install_results_and_exit 67
	fi

	tar -xf vscode-server.tar.gz --strip-components 1
	if (( $? > 0 )); then
		echo "Error while extracting server contents"
		print_install_results_and_exit 1
	fi

	if [[ ! -f $SERVER_SCRIPT ]]; then
		echo "Error server contents are corrupted"
		print_install_results_and_exit 1
	fi

	rm -f vscode-server.tar.gz

	popd > /dev/null
else
	echo "Server script already installed in $SERVER_SCRIPT"
fi

# Report the identity of the installed server, which may differ from the requested one
SERVER_COMMIT="$(grep -oE '"commit": *"[^"]*"' "$SERVER_DIR/product.json" | sed -E 's/.*"([^"]*)"$/\\1/')"
SERVER_VERSION="$(grep -oE '"positron(Version|BuildNumber)": *("[^"]*"|[0-9]+)' "$SERVER_DIR/product.json" | sed -E 's/.*: *"?([^"]*)"?$/\\1/' | paste -sd- -)"

# Try to find if server is already running
if [[ -f $SERVER_PIDFILE ]]; then
	SERVER_PID="$(cat $SERVER_PIDFILE)"
	SERVER_RUNNING_PROCESS="$(ps -o pid,args -p $SERVER_PID | grep $SERVER_SCRIPT)"
else
	SERVER_RUNNING_PROCESS="$(ps -o pid,args -A | grep $SERVER_SCRIPT | grep -v grep)"
fi

if [[ -z $SERVER_RUNNING_PROCESS ]]; then
	if [[ -f $SERVER_LOGFILE ]]; then
		rm $SERVER_LOGFILE
	fi
	if [[ -f $SERVER_TOKENFILE ]]; then
		rm $SERVER_TOKENFILE
	fi

	touch $SERVER_TOKENFILE
	chmod 600 $SERVER_TOKENFILE
	SERVER_CONNECTION_TOKEN="${crypto.randomUUID()}"
	echo $SERVER_CONNECTION_TOKEN > $SERVER_TOKENFILE

	$SERVER_SCRIPT --start-server --host=127.0.0.1 $SERVER_LISTEN_FLAG $SERVER_INITIAL_EXTENSIONS --connection-token-file $SERVER_TOKENFILE --server-data-dir $SERVER_DATA_DIR --telemetry-level off --enable-remote-auto-shutdown --accept-server-license-terms &> $SERVER_LOGFILE &
	echo $! > $SERVER_PIDFILE
else
	echo "Server script is already running $SERVER_SCRIPT"
fi

if [[ -f $SERVER_TOKENFILE ]]; then
	SERVER_CONNECTION_TOKEN="$(cat $SERVER_TOKENFILE)"
else
	echo "Error server token file not found $SERVER_TOKENFILE"
	print_install_results_and_exit 1
fi

if [[ -f $SERVER_LOGFILE ]]; then
	for i in {1..5}; do
		LISTENING_ON="$(cat $SERVER_LOGFILE | grep -E 'Extension host agent listening on .+' | sed 's/Extension host agent listening on //')"
		if [[ -n $LISTENING_ON ]]; then
			break
		fi
		sleep 0.5
	done

	if [[ -z $LISTENING_ON ]]; then
		echo "Error server did not start successfully"
		print_install_results_and_exit 1
	fi
else
	echo "Error server log file not found $SERVER_LOGFILE"
	print_install_results_and_exit 1
fi

# Finish server setup
print_install_results_and_exit 0
`;
}

function generatePowerShellInstallScript({ id, quality, version, commit, release, extensionIds, envVariables, useSocketPath, serverApplicationName, serverDataFolderName, serverDownloadUrlTemplate }: ServerInstallOptions) {
	const extensions = extensionIds.map(id => '--install-extension ' + id).join(' ');
	const downloadUrl = serverDownloadUrlTemplate
		.replace(/\$\{quality\}/g, quality)
		.replace(/\$\{version\}/g, version)
		.replace(/\$\{commit\}/g, commit)
		.replace(/\$\{os\}/g, 'win32')
		.replace(/\$\{arch\}/g, 'x64')
		.replace(/\$\{arch-long}/g, 'x86_64')
		.replace(/\$\{release\}/g, release ?? '');

	return `
# Server installation script

$TMP_DIR="$env:TEMP\\$([System.IO.Path]::GetRandomFileName())"
$ProgressPreference = "SilentlyContinue"

$DISTRO_VERSION="${version}"
$DISTRO_COMMIT="${commit}"
$DISTRO_QUALITY="${quality}"
$DISTRO_VSCODIUM_RELEASE="${release ?? ''}"

$SERVER_APP_NAME="${serverApplicationName}"
$SERVER_INITIAL_EXTENSIONS="${extensions}"
$SERVER_LISTEN_FLAG="${useSocketPath ? `--socket-path="$TMP_DIR/vscode-server-sock-${crypto.randomUUID()}"` : '--port=0'}"
# TODO upon supporting windows hosts: respect the remoteSSH.serverInstallPath setting here
$SERVER_DATA_DIR="$(Resolve-Path ~)\\${serverDataFolderName}"
$SERVER_DIR="$SERVER_DATA_DIR\\bin\\$DISTRO_COMMIT"
$SERVER_SCRIPT="$SERVER_DIR\\bin\\$SERVER_APP_NAME.cmd"
$SERVER_LOGFILE="$SERVER_DATA_DIR\\.$DISTRO_COMMIT.log"
$SERVER_PIDFILE="$SERVER_DATA_DIR\\.$DISTRO_COMMIT.pid"
$SERVER_TOKENFILE="$SERVER_DATA_DIR\\.$DISTRO_COMMIT.token"
$SERVER_ARCH=
$SERVER_CONNECTION_TOKEN=
$SERVER_DOWNLOAD_URL=

$LISTENING_ON=
$OS_RELEASE_ID=
$ARCH=
$PLATFORM="win32"

function printInstallResults($code) {
	"${id}: start"
	"exitCode==$code=="
	"listeningOn==$LISTENING_ON=="
	"connectionToken==$SERVER_CONNECTION_TOKEN=="
	"logFile==$SERVER_LOGFILE=="
	"osReleaseId==$OS_RELEASE_ID=="
	"arch==$ARCH=="
	"platform==$PLATFORM=="
	"tmpDir==$TMP_DIR=="
	${envVariables.map(envVar => `"${envVar}==$${envVar}=="`).join('\n')}
	"${id}: end"
}

# Check machine architecture
$ARCH=$env:PROCESSOR_ARCHITECTURE
# Use x64 version for ARM64, as it's not yet available.
if(($ARCH -eq "AMD64") -or ($ARCH -eq "IA64") -or ($ARCH -eq "ARM64")) {
	$SERVER_ARCH="x64"
}
else {
	"Error architecture not supported: $ARCH"
	printInstallResults 1
	exit 0
}

# Create installation folder
if(!(Test-Path $SERVER_DIR)) {
	try {
		ni -it d $SERVER_DIR -f -ea si
	} catch {
		"Error creating server install directory - $($_.ToString())"
		exit 1
	}

	if(!(Test-Path $SERVER_DIR)) {
		"Error creating server install directory"
		exit 1
	}
}

cd $SERVER_DIR

# Check if server script is already installed
if(!(Test-Path $SERVER_SCRIPT)) {
	del vscode-server.tar.gz

	$REQUEST_ARGUMENTS = @{
		Uri="${downloadUrl}"
		TimeoutSec=20
		OutFile="vscode-server.tar.gz"
		UseBasicParsing=$True
	}

	[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

	Invoke-RestMethod @REQUEST_ARGUMENTS

	if(Test-Path "vscode-server.tar.gz") {
		tar -xf vscode-server.tar.gz --strip-components 1

		del vscode-server.tar.gz
	}

	if(!(Test-Path $SERVER_SCRIPT)) {
		"Error while installing the server binary"
		exit 66
	}
}
else {
	"Server script already installed in $SERVER_SCRIPT"
}

# Try to find if server is already running
if(Get-Process node -ErrorAction SilentlyContinue | Where-Object Path -Like "$SERVER_DIR\\*") {
	echo "Server script is already running $SERVER_SCRIPT"
}
else {
	if(Test-Path $SERVER_LOGFILE) {
		del $SERVER_LOGFILE
	}
	if(Test-Path $SERVER_PIDFILE) {
		del $SERVER_PIDFILE
	}
	if(Test-Path $SERVER_TOKENFILE) {
		del $SERVER_TOKENFILE
	}

	$SERVER_CONNECTION_TOKEN="${crypto.randomUUID()}"
	[System.IO.File]::WriteAllLines($SERVER_TOKENFILE, $SERVER_CONNECTION_TOKEN)

	$SCRIPT_ARGUMENTS="--start-server --host=127.0.0.1 $SERVER_LISTEN_FLAG $SERVER_INITIAL_EXTENSIONS --connection-token-file $SERVER_TOKENFILE --telemetry-level off --enable-remote-auto-shutdown --accept-server-license-terms *> '$SERVER_LOGFILE'"

	$START_ARGUMENTS = @{
		FilePath = "powershell.exe"
		WindowStyle = "hidden"
		ArgumentList = @(
			"-ExecutionPolicy", "Unrestricted", "-NoLogo", "-NoProfile", "-NonInteractive", "-c", "$SERVER_SCRIPT $SCRIPT_ARGUMENTS"
		)
		PassThru = $True
	}

	$SERVER_ID = (start @START_ARGUMENTS).ID

	if($SERVER_ID) {
		[System.IO.File]::WriteAllLines($SERVER_PIDFILE, $SERVER_ID)
	}
}

if(Test-Path $SERVER_TOKENFILE) {
	$SERVER_CONNECTION_TOKEN="$(cat $SERVER_TOKENFILE)"
}
else {
	"Error server token file not found $SERVER_TOKENFILE"
	printInstallResults 1
	exit 0
}

sleep -Milliseconds 500

$SELECT_ARGUMENTS = @{
	Path = $SERVER_LOGFILE
	Pattern = "Extension host agent listening on (\\d+)"
}

for($I = 1; $I -le 5; $I++) {
	if(Test-Path $SERVER_LOGFILE) {
		$GROUPS = (Select-String @SELECT_ARGUMENTS).Matches.Groups

		if($GROUPS) {
			$LISTENING_ON = $GROUPS[1].Value
			break
		}
	}

	sleep -Milliseconds 500
}

if(!(Test-Path $SERVER_LOGFILE)) {
	"Error server log file not found $SERVER_LOGFILE"
	printInstallResults 1
	exit 0
}

# Finish server setup
printInstallResults 0

if($SERVER_ID) {
	while($True) {
		if(!(gps -Id $SERVER_ID)) {
			"server died, exit"
			exit 0
		}

		sleep 30
	}
}
`;
}
