/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILanguageRuntimeMetadata } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { isSameMinorVersion, recommendReplacement } from '../../browser/suspendedSessions/replacementInterpreter.js';

const r = (languageVersion: string) => stubInterface<ILanguageRuntimeMetadata>({ runtimeId: `r-${languageVersion}`, languageVersion });

describe('recommendReplacement', () => {
	const recommend = (saved: string, candidates: string[]) =>
		recommendReplacement(r(saved), candidates.map(r))?.languageVersion;

	it('prefers the same major and minor version', () => {
		expect(recommend('4.3.1', ['4.5.0', '4.3.3', '4.4.0'])).toBe('4.3.3');
	});

	it('prefers the nearest patch that is not older within the minor version', () => {
		expect(recommend('4.3.2', ['4.3.1', '4.3.5', '4.3.3'])).toBe('4.3.3');
		expect(recommend('4.3.2', ['4.3.0', '4.3.1'])).toBe('4.3.1');
	});

	it('picks the nearest newer version without a minor version match', () => {
		expect(recommend('4.3.3', ['4.6.0', '4.2.1', '4.4.2', '4.5.0'])).toBe('4.4.2');
	});

	it('picks the newest version when all are older', () => {
		expect(recommend('3.12.1', ['3.9.0', '3.11.4', '3.10.2'])).toBe('3.11.4');
	});

	it('compares versions numerically', () => {
		expect(recommend('3.9.1', ['3.10.0', '3.11.0'])).toBe('3.10.0');
	});

	it('recommends nothing without candidates', () => {
		expect(recommend('4.3.3', [])).toBeUndefined();
	});
});

describe('isSameMinorVersion', () => {
	it('compares the major and minor versions only', () => {
		expect([
			isSameMinorVersion(r('4.3.1'), r('4.3.3')),
			isSameMinorVersion(r('4.3.1'), r('4.4.1')),
			isSameMinorVersion(r('3.1.0'), r('4.1.0')),
		]).toEqual([true, false, false]);
	});
});
