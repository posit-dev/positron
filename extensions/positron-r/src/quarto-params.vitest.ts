/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { quartoParams } from './quarto-params';

const doc = (...frontMatter: string[]) => ['---', ...frontMatter, '---', '', '```{r}', 'params', '```'].join('\n');

describe('quartoParams', () => {
	it('passes the front matter to knitr', () => {
		expect(quartoParams(doc('title: "Report"', 'params:', '  alpha: 0.1', '  day: !expr Sys.Date()'))?.code).toBe([
			'if (!requireNamespace("knitr", quietly = TRUE)) stop("The knitr package is required.")',
			'params <- lapply(knitr::knit_params(c("---", "title: \\"Report\\"", "params:", "  alpha: 0.1", "  day: !expr Sys.Date()", "---")), function(param) param$value)',
		].join('\n'));
	});

	it('keys the params by their values and expressions alone', () => {
		const key = (...frontMatter: string[]) => quartoParams(doc(...frontMatter))?.key;
		const params = ['params:', '  alpha: 0.1', '  day: !expr Sys.Date()'];

		expect(key(...params)).toBe(key('title: "Other"', ...params, '  # a comment'));
		expect(key(...params)).not.toBe(key('params:', '  alpha: 0.2', '  day: !expr Sys.Date()'));
		expect(key(...params)).not.toBe(key('params:', '  alpha: 0.1', '  day: !expr Sys.Date() - 1'));
	});

	it.each([
		['no front matter', '```{r}\n1\n```'],
		['no params', doc('title: "Report"')],
		['params that are not a map', doc('params: 1')],
		['invalid YAML', doc('params:', '  alpha: [1')],
		['the jupyter engine', doc('engine: jupyter', 'params:', '  alpha: 0.1')],
		['a jupyter kernel', doc('jupyter: ir', 'params:', '  alpha: 0.1')],
	])('ignores a document with %s', (_, text) => {
		expect(quartoParams(text)).toBeUndefined();
	});

	it('accepts the knitr engine, CRLF line endings and a "..." end marker', () => {
		expect(quartoParams('---\r\nengine: knitr\r\njupyter: ir\r\nparams:\r\n  alpha: 0.1\r\n...\r\n')?.key).toBe('{"alpha":0.1}');
	});
});
