/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, test } from 'vitest';
import { WorkbenchVersion } from './workbench-version.js';

describe('WorkbenchVersion', () => {
	test.each([
		['2026.05.0+218.pro2', '2026.05.0'],
		['2026.04', '2026.04.0'],
		['2026.11.1', '2026.11.1'],
	])('parses %s', (input, expected) => {
		expect(WorkbenchVersion.parse(input).toString()).toBe(expected);
	});

	test.each(['2026', 'not-a-version', '2026.x.1'])('rejects %s', input => {
		expect(() => WorkbenchVersion.parse(input)).toThrow();
	});

	test.each([
		['2026.05.0+218.pro2 Workbench (Golden Wattle) for Ubuntu Jammy', '2026.05.0'],
		['2026.06.0-daily+90.pro5 Workbench (Blue Plumbago) for Ubuntu Jammy\n', '2026.06.0'],
	])('reads the version from `rstudio-server version` output: %s', (output, expected) => {
		expect(WorkbenchVersion.fromVersionOutput(output).toString()).toBe(expected);
	});

	test('rejects output with no version', () => {
		expect(() => WorkbenchVersion.fromVersionOutput('rstudio-server: command not found')).toThrow();
	});

	// A two-part version means patch 0, so 2026.04.0 is not greater than '2026.04'.
	test.each([
		['2026.04.0', '2026.04', { gt: false, gte: true, lt: false, lte: true, eq: true }],
		['2026.04.1', '2026.04', { gt: true, gte: true, lt: false, lte: false, eq: false }],
		['2026.05.0', '2026.04.9', { gt: true, gte: true, lt: false, lte: false, eq: false }],
		['2026.11.1', '2027.01.0', { gt: false, gte: false, lt: true, lte: true, eq: false }],
		['2025.12.3', '2026.01', { gt: false, gte: false, lt: true, lte: true, eq: false }],
	])('compares %s with %s', (left, right, expected) => {
		const version = WorkbenchVersion.parse(left);
		expect({
			gt: version.isGreaterThan(right),
			gte: version.isGreaterThanOrEqualTo(right),
			lt: version.isLessThan(right),
			lte: version.isLessThanOrEqualTo(right),
			eq: version.equals(right),
		}).toEqual(expected);
	});

	test('compares with another WorkbenchVersion', () => {
		expect(WorkbenchVersion.parse('2026.10.1').isGreaterThan(WorkbenchVersion.parse('2026.9.0'))).toBe(true);
	});
});
