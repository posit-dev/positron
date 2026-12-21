/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ANSIColor, ANSIOutputLine, ANSIOutputRun } from '../../../../base/common/ansiOutput.js';
import { applyOutputLineLinks, IOutputLineLink } from '../outputLineLinks.js';

const TARGETS_URL = 'file:///p/_targets.R';

function line(...runs: ANSIOutputRun[]): ANSIOutputLine {
	return { id: 'line1', outputRuns: runs };
}

function link(startIndex: number, length: number, extra: Partial<IOutputLineLink> = {}): IOutputLineLink {
	return { startIndex, length, url: TARGETS_URL, ...extra };
}

describe('applyOutputLineLinks', () => {
	it('returns the input line when there are no links', () => {
		const input = line({ id: 'r1', text: 'tar_target(alpha)' });
		expect(applyOutputLineLinks(input, [])).toBe(input);
	});

	it('links a range inside one run', () => {
		const input = line({ id: 'r1', text: 'tar_target(alpha)' });
		const result = applyOutputLineLinks(input, [link(11, 5, { params: new Map([['line', '12']]) })]);

		expect(result.outputRuns.map(run => run.text)).toEqual(['tar_target(', 'alpha', ')']);
		expect(result.outputRuns.map(run => run.hyperlink?.url)).toEqual([undefined, TARGETS_URL, undefined]);
		expect(result.outputRuns[1].hyperlink?.params?.get('line')).toBe('12');
	});

	it('splits a link across two styled runs', () => {
		const input = line(
			{ id: 'r1', text: 'ab', format: { foregroundColor: ANSIColor.Red } },
			{ id: 'r2', text: 'cd', format: { foregroundColor: ANSIColor.Blue } },
		);
		const result = applyOutputLineLinks(input, [link(1, 2)]);

		expect(result.outputRuns.map(run => [run.text, run.format?.foregroundColor, !!run.hyperlink])).toEqual([
			['a', ANSIColor.Red, false],
			['b', ANSIColor.Red, true],
			['c', ANSIColor.Blue, true],
			['d', ANSIColor.Blue, false],
		]);
	});

	it('leaves an OSC 8 run untouched', () => {
		const osc8 = { url: 'https://example.com' };
		const input = line(
			{ id: 'r1', text: 'see ' },
			{ id: 'r2', text: 'docs', hyperlink: osc8 },
		);
		const result = applyOutputLineLinks(input, [link(0, 8)]);

		expect(result.outputRuns.map(run => [run.text, run.hyperlink?.url])).toEqual([
			['see ', TARGETS_URL],
			['docs', 'https://example.com'],
		]);
	});

	it('keeps run ids unique', () => {
		const input = line(
			{ id: 'r1', text: 'alpha beta' },
			{ id: 'r2', text: ' gamma' },
		);
		const result = applyOutputLineLinks(input, [link(0, 5), link(6, 4), link(11, 5)]);
		const ids = result.outputRuns.map(run => run.id);

		expect(new Set(ids).size).toBe(ids.length);
	});

	it('marks applied links to keep the text style', () => {
		const input = line({ id: 'r1', text: 'alpha' });
		const result = applyOutputLineLinks(input, [link(0, 5)]);

		expect(result.outputRuns[0].hyperlink?.keepsTextStyle).toBe(true);
	});

	it('carries the tooltip', () => {
		const input = line({ id: 'r1', text: 'alpha' });
		const result = applyOutputLineLinks(input, [link(0, 5, { tooltip: 'Go to alpha' })]);

		expect(result.outputRuns[0].hyperlink?.tooltip).toBe('Go to alpha');
	});
});
