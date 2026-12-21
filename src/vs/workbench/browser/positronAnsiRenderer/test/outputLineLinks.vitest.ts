/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ANSIColor, ANSIOutput, ANSIOutputLine, ANSIOutputRun, ANSIStyle } from '../../../../base/common/ansiOutput.js';
import { applyOutputLineLinks, ILinkedOutputRun, IOutputLineLink } from '../outputLineLinks.js';

const TARGETS_URL = 'file:///p/_targets.R';

function line(...runs: ANSIOutputRun[]): ANSIOutputLine {
	return { id: 'line1', outputRuns: runs };
}

function link(startIndex: number, length: number, extra: Partial<IOutputLineLink> = {}): IOutputLineLink {
	return { startIndex, length, url: TARGETS_URL, ...extra };
}

/** The text of each run's pieces, or of the run itself when it was not split. */
function pieceTexts(linkedRuns: readonly ILinkedOutputRun[]) {
	return linkedRuns.map(({ outputRun, pieces }) => pieces ? pieces.map(piece => piece.text) : outputRun.text);
}

function allPieces(linkedRuns: readonly ILinkedOutputRun[]) {
	return linkedRuns.flatMap(({ pieces }) => pieces ?? []);
}

describe('applyOutputLineLinks', () => {
	it('does not split runs when there are no links', () => {
		const run = { id: 'r1', text: 'tar_target(alpha)' };
		expect(applyOutputLineLinks(line(run), [])).toEqual([{ outputRun: run }]);
	});

	it('links a range inside one run', () => {
		const input = line({ id: 'r1', text: 'tar_target(alpha)' });
		const result = applyOutputLineLinks(input, [link(11, 5, { params: new Map([['line', '12']]) })]);

		expect(pieceTexts(result)).toEqual([['tar_target(', 'alpha', ')']]);
		expect(allPieces(result).map(piece => piece.hyperlink?.url)).toEqual([undefined, TARGETS_URL, undefined]);
		expect(allPieces(result)[1].hyperlink?.params?.get('line')).toBe('12');
	});

	it('splits a link across two styled runs and keeps each run with its format', () => {
		const input = line(
			{ id: 'r1', text: 'ab', format: { foregroundColor: ANSIColor.Red } },
			{ id: 'r2', text: 'cd', format: { foregroundColor: ANSIColor.Blue } },
		);
		const result = applyOutputLineLinks(input, [link(1, 2)]);

		expect(result.map(({ outputRun, pieces }) => [
			outputRun.format?.foregroundColor,
			pieces?.map(piece => [piece.text, !!piece.hyperlink]),
		])).toEqual([
			[ANSIColor.Red, [['a', false], ['b', true]]],
			[ANSIColor.Blue, [['c', true], ['d', false]]],
		]);
	});

	it('keeps the format of runs that ANSIOutput builds', () => {
		const [input] = ANSIOutput.processOutput('\x1b[31mERROR\x1b[0m in \x1b[1mCOLORTEST\x1b[0m at /p/_targets.R:8');
		const path = '/p/_targets.R:8';
		const result = applyOutputLineLinks(input, [link('ERROR in COLORTEST at '.length, path.length)]);

		expect(result.map(({ outputRun, pieces }) => [
			outputRun.text,
			outputRun.format?.foregroundColor,
			outputRun.format?.styles,
			pieces?.map(piece => piece.text),
		])).toEqual([
			['ERROR', ANSIColor.Red, undefined, undefined],
			[' in ', undefined, undefined, undefined],
			['COLORTEST', undefined, [ANSIStyle.Bold], undefined],
			[' at /p/_targets.R:8', undefined, undefined, [' at ', path]],
		]);
	});

	it('leaves an OSC 8 run untouched', () => {
		const osc8Run = { id: 'r2', text: 'docs', hyperlink: { url: 'https://example.com' } };
		const input = line({ id: 'r1', text: 'see ' }, osc8Run);
		const result = applyOutputLineLinks(input, [link(0, 8)]);

		expect(allPieces(result).map(piece => [piece.text, piece.hyperlink?.url])).toEqual([['see ', TARGETS_URL]]);
		expect(result[1]).toEqual({ outputRun: osc8Run });
	});

	it('keeps piece ids unique', () => {
		const input = line(
			{ id: 'r1', text: 'alpha beta' },
			{ id: 'r2', text: ' gamma' },
		);
		const result = applyOutputLineLinks(input, [link(0, 5), link(6, 4), link(11, 5)]);
		const ids = allPieces(result).map(piece => piece.id);

		expect(new Set(ids).size).toBe(ids.length);
	});

	it('marks applied links to keep the text style', () => {
		const input = line({ id: 'r1', text: 'alpha' });
		const result = applyOutputLineLinks(input, [link(0, 5)]);

		expect(allPieces(result)[0].hyperlink?.keepsTextStyle).toBe(true);
	});

	it('carries the tooltip', () => {
		const input = line({ id: 'r1', text: 'alpha' });
		const result = applyOutputLineLinks(input, [link(0, 5, { tooltip: 'Go to alpha' })]);

		expect(allPieces(result)[0].hyperlink?.tooltip).toBe('Go to alpha');
	});
});
