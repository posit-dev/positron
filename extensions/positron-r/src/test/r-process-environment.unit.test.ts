/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ModuleMetadata, RMetadataExtra } from '../r-installation';
import { getRTerminalEnvironmentMutations, getPackagerEnvironmentSetup, getRuntimeEnvMutations, resolveMutatedValues, valuesToMutations, EnvVarMutation, REnvironmentSetup, RuntimeEnvSources } from '../r-process-environment';

/**
 * Build an RMetadataExtra with sensible defaults for the paths under test.
 */
function makeMetadataExtra(overrides: Partial<RMetadataExtra> = {}): RMetadataExtra {
	return {
		homepath: '/opt/R/4.4.0/lib/R',
		binpath: '/opt/R/4.4.0/bin/R',
		scriptpath: '/opt/R/4.4.0/bin/Rscript',
		current: false,
		reasonDiscovered: null,
		...overrides,
	};
}

/**
 * Find the mutation for a given variable, or undefined if none exists.
 */
function find(mutations: EnvVarMutation[], variable: string): EnvVarMutation | undefined {
	return mutations.find(m => m.name === variable);
}

suite('getRTerminalEnvironmentMutations', () => {

	test('prepends the R binary directory to PATH (posix separator)', () => {
		const mutations = getRTerminalEnvironmentMutations(makeMetadataExtra(), false, 'darwin');
		const path = find(mutations, 'PATH');

		assert.ok(path, 'expected a PATH mutation');
		assert.strictEqual(path!.action, 'prepend');
		assert.strictEqual(path!.value, '/opt/R/4.4.0/bin:');
	});

	test('prepends the R binary directory to PATH (windows separator)', () => {
		const mutations = getRTerminalEnvironmentMutations(
			makeMetadataExtra({ binpath: 'C:\\R\\R-4.4.0\\bin\\x64\\R.exe' }),
			false,
			'win32'
		);
		const path = find(mutations, 'PATH');

		assert.ok(path, 'expected a PATH mutation');
		assert.strictEqual(path!.action, 'prepend');
		assert.strictEqual(path!.value, 'C:\\R\\R-4.4.0\\bin\\x64;');
	});

	test('omits PATH when R on PATH is already the selected R', () => {
		const mutations = getRTerminalEnvironmentMutations(makeMetadataExtra(), true, 'linux');

		assert.strictEqual(find(mutations, 'PATH'), undefined);
		assert.ok(find(mutations, 'QUARTO_R'));
	});

	test('does not set R_HOME (R launcher scripts derive it themselves)', () => {
		const mutations = getRTerminalEnvironmentMutations(makeMetadataExtra(), false, 'darwin');

		assert.strictEqual(find(mutations, 'R_HOME'), undefined);
	});

	test('sets QUARTO_R to the directory containing Rscript, not Rscript itself', () => {
		const mutations = getRTerminalEnvironmentMutations(makeMetadataExtra(), false, 'darwin');
		const quartoR = find(mutations, 'QUARTO_R');

		assert.ok(quartoR, 'expected a QUARTO_R mutation');
		assert.strictEqual(quartoR!.action, 'replace');
		assert.strictEqual(quartoR!.value, '/opt/R/4.4.0/bin');
	});

	test('does not set library-path variables on macOS', () => {
		const mutations = getRTerminalEnvironmentMutations(makeMetadataExtra(), false, 'darwin');

		assert.strictEqual(find(mutations, 'DYLD_LIBRARY_PATH'), undefined);
		assert.strictEqual(find(mutations, 'LD_LIBRARY_PATH'), undefined);
	});

	test('does not set library-path variables on Linux', () => {
		const mutations = getRTerminalEnvironmentMutations(makeMetadataExtra(), false, 'linux');

		assert.strictEqual(find(mutations, 'LD_LIBRARY_PATH'), undefined);
		assert.strictEqual(find(mutations, 'DYLD_LIBRARY_PATH'), undefined);
	});

	test('omits PATH when there is no binary path', () => {
		const mutations = getRTerminalEnvironmentMutations(
			makeMetadataExtra({ binpath: '' }),
			false,
			'darwin'
		);

		assert.strictEqual(find(mutations, 'PATH'), undefined);
		// The other variables are still contributed.
		assert.ok(find(mutations, 'QUARTO_R'));
	});

	test('omits QUARTO_R when there is no script path', () => {
		const mutations = getRTerminalEnvironmentMutations(
			makeMetadataExtra({ scriptpath: '' }),
			false,
			'darwin'
		);

		assert.strictEqual(find(mutations, 'QUARTO_R'), undefined);
		assert.ok(find(mutations, 'PATH'));
	});

	test('contributes only the expected variables', () => {
		const mutations = getRTerminalEnvironmentMutations(makeMetadataExtra(), false, 'darwin');
		const variables = mutations.map(m => m.name).sort();

		assert.deepStrictEqual(variables, ['PATH', 'QUARTO_R']);
	});
});

suite('getPackagerEnvironmentSetup', () => {

	const moduleMetadata: ModuleMetadata = {
		type: 'module',
		environmentName: 'r-4.5',
		modules: ['gcc/13', 'R/4.5.1'],
		startupCommand: 'module load gcc/13 R/4.5.1',
	};

	test('loads the modules of an R discovered in a module, on Linux only', () => {
		assert.deepStrictEqual({
			linux: getPackagerEnvironmentSetup(moduleMetadata, 'linux'),
			darwin: getPackagerEnvironmentSetup(moduleMetadata, 'darwin'),
			win32: getPackagerEnvironmentSetup(moduleMetadata, 'win32'),
		}, {
			linux: { modules: ['gcc/13', 'R/4.5.1'] },
			darwin: undefined,
			win32: undefined,
		});
	});

	test('covers the module, script, and library of an r-versions entry', () => {
		assert.deepStrictEqual({
			all: getPackagerEnvironmentSetup({ type: 'rversions', module: 'R/4.4', script: '/opt/R/4.4/env.sh', library: '/opt/R/4.4/site' }, 'linux'),
			scriptOnly: getPackagerEnvironmentSetup({ type: 'rversions', script: '/opt/R/4.4/env.sh' }, 'linux'),
			nothing: getPackagerEnvironmentSetup({ type: 'rversions', label: 'R 4.4' }, 'linux'),
		}, {
			all: { modules: ['R/4.4'], startupScript: '/opt/R/4.4/env.sh', env: { R_LIBS: '/opt/R/4.4/site' } },
			scriptOnly: { startupScript: '/opt/R/4.4/env.sh' },
			nothing: undefined,
		});
	});

	test('is undefined for an R without packager metadata', () => {
		assert.strictEqual(getPackagerEnvironmentSetup(undefined, 'linux'), undefined);
	});
});

suite('getRuntimeEnvMutations', () => {

	const moduleMetadata: ModuleMetadata = {
		type: 'module',
		environmentName: 'r-4.5',
		modules: ['gcc/13', 'R/4.5.1'],
		startupCommand: 'module load gcc/13 R/4.5.1',
	};

	const base = { LD_LIBRARY_PATH: '/usr/lib', PATH: '/usr/bin' };

	/**
	 * Sources that record the setups they are asked to resolve.
	 */
	function makeSources(): RuntimeEnvSources & { setups: REnvironmentSetup[] } {
		const setups: REnvironmentSetup[] = [];
		return {
			setups,
			getDefinitionEnv: async () => ({ PATH: '/apps/tools/bin:/usr/bin', R_LIBS_SITE: '/apps/site' }),
			resolveSetup: async setup => {
				setups.push(setup);
				return { LD_LIBRARY_PATH: '/apps/libiconv/lib:/usr/lib' };
			},
		};
	}

	test('applies the definition of a runtime without packager metadata', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeEnvMutations({
			interpreterDefinition: 'R 4.5 (modules)',
			extraRuntimeData: makeMetadataExtra(),
		}, sources, base, 'linux');

		assert.deepStrictEqual({ mutations, setups: sources.setups }, {
			mutations: [
				{ name: 'PATH', value: '/apps/tools/bin:', action: 'prepend' },
				{ name: 'R_LIBS_SITE', value: '/apps/site', action: 'replace' },
			],
			setups: [],
		});
	});

	test('applies the modules of an R discovered in a module', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeEnvMutations({
			extraRuntimeData: makeMetadataExtra({ packagerMetadata: moduleMetadata }),
		}, sources, base, 'linux');

		assert.deepStrictEqual({ mutations, setups: sources.setups }, {
			mutations: [{ name: 'LD_LIBRARY_PATH', value: '/apps/libiconv/lib:', action: 'prepend' }],
			setups: [{ modules: ['gcc/13', 'R/4.5.1'] }],
		});
	});

	test('applies both the discovered modules and the definition of a definition variant', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeEnvMutations({
			interpreterDefinition: 'R 4.5 (site library)',
			extraRuntimeData: makeMetadataExtra({ packagerMetadata: moduleMetadata }),
		}, sources, base, 'linux');

		assert.deepStrictEqual({ mutations, setups: sources.setups }, {
			mutations: [
				{ name: 'LD_LIBRARY_PATH', value: '/apps/libiconv/lib:', action: 'prepend' },
				{ name: 'PATH', value: '/apps/tools/bin:', action: 'prepend' },
				{ name: 'R_LIBS_SITE', value: '/apps/site', action: 'replace' },
			],
			setups: [{ modules: ['gcc/13', 'R/4.5.1'] }],
		});
	});

	test('is empty for an R without packager metadata or a definition', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeEnvMutations({
			extraRuntimeData: makeMetadataExtra(),
		}, sources, base, 'linux');

		assert.deepStrictEqual({ mutations, setups: sources.setups }, { mutations: [], setups: [] });
	});
});

suite('valuesToMutations', () => {

	test('turns additions to the start or end of a value into prepends and appends', () => {
		const mutations = valuesToMutations({
			PATH: '/apps/bin:/usr/bin',
			MANPATH: '/usr/share/man:/apps/man',
			R_LIBS: '/apps/site',
			HOME: '/elsewhere',
		}, { PATH: '/usr/bin', MANPATH: '/usr/share/man', HOME: '/home/user' }, 'linux');

		assert.deepStrictEqual(mutations, [
			{ name: 'PATH', value: '/apps/bin:', action: 'prepend' },
			{ name: 'MANPATH', value: ':/apps/man', action: 'append' },
			{ name: 'R_LIBS', value: '/apps/site', action: 'replace' },
			{ name: 'HOME', value: '/elsewhere', action: 'replace' },
		]);
	});

	test('compares against the base value in any case on Windows', () => {
		const mutations = valuesToMutations({ PATH: 'C:\\tools;C:\\Windows' }, { Path: 'C:\\Windows' }, 'win32');

		assert.deepStrictEqual(mutations, [{ name: 'PATH', value: 'C:\\tools;', action: 'prepend' }]);
	});
});

suite('resolveMutatedValues', () => {

	test('gives the final value of each mutated variable only', () => {
		const values = resolveMutatedValues([
			{ name: 'LD_LIBRARY_PATH', value: '/apps/libiconv/lib:', action: 'prepend' },
			{ name: 'MANPATH', value: ':/apps/man', action: 'append' },
			{ name: 'R_LIBS_SITE', value: '/apps/site', action: 'replace' },
		], { LD_LIBRARY_PATH: '/usr/lib', MANPATH: '/usr/share/man', HOME: '/home/user' }, 'linux');

		assert.deepStrictEqual(values, {
			LD_LIBRARY_PATH: '/apps/libiconv/lib:/usr/lib',
			MANPATH: '/usr/share/man:/apps/man',
			R_LIBS_SITE: '/apps/site',
		});
	});

	test('keeps the existing value of a variable named in another case on Windows', () => {
		const values = resolveMutatedValues([
			{ name: 'PATH', value: 'C:\\tools;', action: 'prepend' },
		], { Path: 'C:\\Windows' }, 'win32');

		assert.deepStrictEqual(values, { Path: 'C:\\tools;C:\\Windows' });
	});
});
