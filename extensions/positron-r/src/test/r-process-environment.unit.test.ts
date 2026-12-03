/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ModuleMetadata, RMetadataExtra } from '../r-installation';
import { getRTerminalEnvironmentMutations, getRuntimeModuleEnvMutations, resolveMutatedValues, EnvVarMutation, RuntimeModuleEnvSources } from '../r-process-environment';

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

suite('getRuntimeModuleEnvMutations', () => {

	const moduleMetadata: ModuleMetadata = {
		type: 'module',
		environmentName: 'r-4.5',
		modules: ['gcc/13', 'R/4.5.1'],
		startupCommand: 'module load gcc/13 R/4.5.1',
	};

	/**
	 * Sources that record the module lists they are asked to capture.
	 */
	function makeSources(): RuntimeModuleEnvSources & { captured: string[][] } {
		const captured: string[][] = [];
		return {
			captured,
			getDefinitionEnv: async () => ({ LD_LIBRARY_PATH: '/apps/libiconv/lib:/usr/lib', R_LIBS_SITE: '/apps/site' }),
			captureModuleEnv: async modules => {
				captured.push(modules);
				return [{ name: 'LD_LIBRARY_PATH', value: '/apps/libiconv/lib:', action: 'prepend' }];
			},
		};
	}

	test('replaces with the values an interpreter definition sets', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeModuleEnvMutations({
			interpreterDefinition: 'R 4.5 (modules)',
			extraRuntimeData: makeMetadataExtra({ packagerMetadata: moduleMetadata }),
		}, sources, 'linux');

		assert.deepStrictEqual({ mutations, captured: sources.captured }, {
			mutations: [
				{ name: 'LD_LIBRARY_PATH', value: '/apps/libiconv/lib:/usr/lib', action: 'replace' },
				{ name: 'R_LIBS_SITE', value: '/apps/site', action: 'replace' },
			],
			captured: [],
		});
	});

	test('captures the modules of an R discovered in a module', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeModuleEnvMutations({
			extraRuntimeData: makeMetadataExtra({ packagerMetadata: moduleMetadata }),
		}, sources, 'linux');

		assert.deepStrictEqual({ mutations, captured: sources.captured }, {
			mutations: [{ name: 'LD_LIBRARY_PATH', value: '/apps/libiconv/lib:', action: 'prepend' }],
			captured: [['gcc/13', 'R/4.5.1']],
		});
	});

	test('captures the module of an r-versions entry', async () => {
		const sources = makeSources();
		await getRuntimeModuleEnvMutations({
			extraRuntimeData: makeMetadataExtra({ packagerMetadata: { type: 'rversions', module: 'R/4.5.1' } }),
		}, sources, 'linux');

		assert.deepStrictEqual(sources.captured, [['R/4.5.1']]);
	});

	test('ignores discovered modules off Linux', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeModuleEnvMutations({
			extraRuntimeData: makeMetadataExtra({ packagerMetadata: moduleMetadata }),
		}, sources, 'darwin');

		assert.deepStrictEqual({ mutations, captured: sources.captured }, { mutations: [], captured: [] });
	});

	test('is empty for an R without modules', async () => {
		const sources = makeSources();
		const mutations = await getRuntimeModuleEnvMutations({
			extraRuntimeData: makeMetadataExtra(),
		}, sources, 'linux');

		assert.deepStrictEqual({ mutations, captured: sources.captured }, { mutations: [], captured: [] });
	});
});

suite('resolveMutatedValues', () => {

	test('gives the final value of each mutated variable only', () => {
		const values = resolveMutatedValues([
			{ name: 'LD_LIBRARY_PATH', value: '/apps/libiconv/lib:', action: 'prepend' },
			{ name: 'MANPATH', value: ':/apps/man', action: 'append' },
			{ name: 'R_LIBS_SITE', value: '/apps/site', action: 'replace' },
		], { LD_LIBRARY_PATH: '/usr/lib', MANPATH: '/usr/share/man', HOME: '/home/user' });

		assert.deepStrictEqual(values, {
			LD_LIBRARY_PATH: '/apps/libiconv/lib:/usr/lib',
			MANPATH: '/usr/share/man:/apps/man',
			R_LIBS_SITE: '/apps/site',
		});
	});
});
