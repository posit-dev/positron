/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { launchPpmRepo, PpmRepoInputs, resolvePpmRepo, setPpmRepoCode } from './ppm-repo';

const PPM_REPO = 'https://solo.packagemanager.posit.co/all/latest';

function inputs(overrides: Partial<PpmRepoInputs> = {}): PpmRepoInputs {
	return {
		packageManagerRepository: PPM_REPO,
		defaultRepositories: 'auto',
		hasRVersionsRepo: false,
		hasReposConf: false,
		...overrides,
	};
}

describe('resolvePpmRepo', () => {
	it('uses the setting when defaultRepositories is auto', () => {
		expect(resolvePpmRepo(inputs())).toBe(PPM_REPO);
	});

	it('strips a trailing slash', () => {
		expect(resolvePpmRepo(inputs({ packageManagerRepository: `${PPM_REPO}/` }))).toBe(PPM_REPO);
	});

	it('treats an unset defaultRepositories as auto', () => {
		expect(resolvePpmRepo(inputs({ defaultRepositories: undefined }))).toBe(PPM_REPO);
	});

	it('does not apply when the setting is empty', () => {
		expect(resolvePpmRepo(inputs({ packageManagerRepository: '' }))).toBeUndefined();
		expect(resolvePpmRepo(inputs({ packageManagerRepository: undefined }))).toBeUndefined();
	});

	it('does not apply when another source has precedence', () => {
		expect(resolvePpmRepo(inputs({ hasRVersionsRepo: true }))).toBeUndefined();
		expect(resolvePpmRepo(inputs({ hasReposConf: true }))).toBeUndefined();
		expect(resolvePpmRepo(inputs({ defaultRepositories: 'posit-ppm' }))).toBeUndefined();
	});
});

describe('launchPpmRepo', () => {
	it('reads the --default-ppm-repo argument', () => {
		expect(launchPpmRepo(['ark', '--default-ppm-repo', PPM_REPO, '--', '--interactive'])).toBe(PPM_REPO);
	});

	it('returns undefined when the argument is missing', () => {
		expect(launchPpmRepo(['ark', '--', '--interactive'])).toBeUndefined();
		expect(launchPpmRepo(['ark', '--default-ppm-repo'])).toBeUndefined();
		expect(launchPpmRepo(undefined)).toBeUndefined();
	});
});

describe('setPpmRepoCode', () => {
	it('builds a call to .ps.set_ppm_repo()', () => {
		expect(setPpmRepoCode(PPM_REPO)).toBe(`.ps.set_ppm_repo("${PPM_REPO}")`);
	});

	it('escapes quotes and backslashes', () => {
		expect(setPpmRepoCode('https://a"b\\c')).toBe('.ps.set_ppm_repo("https://a\\"b\\\\c")');
	});
});
