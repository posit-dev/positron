/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { dirname, join, resolve } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import product from '../../../product/common/product.js';
import { OPTIONS, parseArgs } from '../../node/argv.js';
import { NativeEnvironmentService } from '../../node/environmentService.js';
import { getUserDataPath } from '../../node/userDataPath.js';

const productService = { _serviceBrand: undefined, ...product };

// Start every test with none of the path override variables set, whatever the
// developer's shell exports.
const overrideNames = ['EXTENSIONS', 'PORTABLE', 'APPDATA'].flatMap(name => [`POSITRON_${name}`, `VSCODE_${name}`]);

beforeEach(() => {
	for (const name of overrideNames) {
		vi.stubEnv(name, undefined);
	}
});

afterEach(() => {
	vi.unstubAllEnvs();
});

function createEnvironmentService(argv: string[] = []): NativeEnvironmentService {
	return new NativeEnvironmentService(parseArgs(argv, OPTIONS), productService);
}

describe('getUserDataPath', () => {
	const portableDir = resolve('/tmp/positron-portable');
	const appDataDir = resolve('/tmp/positron-appdata');

	test('uses POSITRON_PORTABLE', () => {
		vi.stubEnv('POSITRON_PORTABLE', portableDir);

		expect(getUserDataPath(parseArgs([], OPTIONS), product.nameShort)).toBe(join(portableDir, 'user-data'));
	});

	test('ignores VSCODE_PORTABLE', () => {
		const defaultPath = getUserDataPath(parseArgs([], OPTIONS), product.nameShort);
		vi.stubEnv('VSCODE_PORTABLE', portableDir);

		expect(getUserDataPath(parseArgs([], OPTIONS), product.nameShort)).toBe(defaultPath);
	});

	test('uses POSITRON_APPDATA', () => {
		vi.stubEnv('POSITRON_APPDATA', appDataDir);

		expect(getUserDataPath(parseArgs([], OPTIONS), product.nameShort)).toBe(join(appDataDir, product.nameShort));
	});

	test('ignores VSCODE_APPDATA', () => {
		const defaultPath = getUserDataPath(parseArgs([], OPTIONS), product.nameShort);
		vi.stubEnv('VSCODE_APPDATA', appDataDir);

		expect(getUserDataPath(parseArgs([], OPTIONS), product.nameShort)).toBe(defaultPath);
	});
});

describe('NativeEnvironmentService path overrides', () => {
	const positronExtensions = resolve('/tmp/positron-extensions');
	const vscodeExtensions = resolve('/tmp/vscode-extensions');
	const portableDir = resolve('/tmp/positron-portable');

	test('extensionsPath uses POSITRON_EXTENSIONS', () => {
		vi.stubEnv('POSITRON_EXTENSIONS', positronExtensions);

		expect(createEnvironmentService().extensionsPath).toBe(positronExtensions);
	});

	test('extensionsPath ignores VSCODE_EXTENSIONS', () => {
		const defaultPath = createEnvironmentService().extensionsPath;
		vi.stubEnv('VSCODE_EXTENSIONS', vscodeExtensions);

		expect(createEnvironmentService().extensionsPath).toBe(defaultPath);
	});

	test('--extensions-dir wins over POSITRON_EXTENSIONS', () => {
		const cliDir = resolve('/tmp/cli-extensions');
		vi.stubEnv('POSITRON_EXTENSIONS', positronExtensions);

		expect(createEnvironmentService(['--extensions-dir', cliDir]).extensionsPath).toBe(cliDir);
	});

	test('POSITRON_PORTABLE places portable data under the portable dir', () => {
		vi.stubEnv('POSITRON_PORTABLE', portableDir);
		const service = createEnvironmentService(['--__enable-file-policy']);

		expect({
			extensionsPath: service.extensionsPath,
			argvResource: service.argvResource.fsPath,
			appSharedDataHome: service.appSharedDataHome.fsPath,
			policyFile: service.policyFile?.fsPath,
		}).toEqual({
			extensionsPath: join(portableDir, 'extensions'),
			// The URI-backed paths come back through fsPath, which lowercases a Windows drive letter.
			argvResource: URI.file(join(portableDir, 'argv.json')).fsPath,
			appSharedDataHome: URI.file(join(portableDir, 'shared-data')).fsPath,
			policyFile: URI.file(join(portableDir, 'policy.json')).fsPath,
		});
	});
});

describe('NativeEnvironmentService logsHome', () => {
	const portableDir = resolve('/tmp/positron-portable');
	const stateDir = resolve('/tmp/xdg-state');

	/** The logs folder without its per-launch timestamp. */
	function logsParent(service: NativeEnvironmentService): string {
		return dirname(service.logsHome.fsPath);
	}

	test('puts a portable install\'s logs inside the portable folder, even with XDG_STATE_HOME set', () => {
		vi.stubEnv('POSITRON_PORTABLE', portableDir);
		vi.stubEnv('XDG_STATE_HOME', stateDir);

		expect(logsParent(createEnvironmentService())).toBe(URI.file(join(portableDir, 'user-data', 'logs')).fsPath);
	});

	test('keeps logs under XDG_STATE_HOME when not portable', () => {
		vi.stubEnv('XDG_STATE_HOME', stateDir);

		expect(logsParent(createEnvironmentService())).toBe(URI.file(join(stateDir, product.applicationName, 'logs')).fsPath);
	});
});
