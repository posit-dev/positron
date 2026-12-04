/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IRuntimeStartupService } from '../../../../services/runtimeStartup/common/runtimeStartupService.js';
import { cellRuntimeLanguage, hostedCellLanguages, ICellRuntimeContext, isExecutableLanguage, isRunnableCell, leadingConnectLine, rcppWithSourceCpp, rendersWithKnitr, runtimeLanguageOf } from '../../common/quartoLanguages.js';
import { ggsqlCellConnects } from '../../common/quartoGgsqlConnects.js';

function context(knitrEngine: boolean | undefined, ...languages: string[]): ICellRuntimeContext {
	return { primaryLanguage: languages[0], knitrEngine, cells: languages.map(language => ({ language })) };
}

describe('rendersWithKnitr', () => {
	it('follows the declared engine, else whether there is an {r} cell, as Quarto and the Quarto extension do', () => {
		expect([
			// `engine: knitr` (or a `knitr` key) with python first
			rendersWithKnitr(context(true, 'python', 'sql')),
			// `engine: jupyter` (or a `jupyter` key) with R first
			rendersWithKnitr(context(false, 'r', 'sql')),
			// nothing declared: any {r} cell, not only a first one
			rendersWithKnitr(context(undefined, 'python', 'r')),
			rendersWithKnitr(context(undefined, 'R')),
			rendersWithKnitr(context(undefined, 'python', 'sql')),
		]).toEqual([true, false, true, true, false]);
	});
});

describe('runtimeLanguageOf', () => {
	it('runs {sql} cells in ggsql, except where knitr renders them', () => {
		const jupyter = context(false, 'ggsql');
		const python = context(undefined, 'python');
		const knitr = context(undefined, 'r');
		expect([
			runtimeLanguageOf('sql', jupyter),
			runtimeLanguageOf('SQL', python),
			runtimeLanguageOf('sql', knitr),
			runtimeLanguageOf('ggsql', knitr),
			runtimeLanguageOf('python', python),
		]).toEqual(['ggsql', 'ggsql', 'sql', 'ggsql', 'python']);
	});

	it('runs a hosted cell language in its host language where knitr renders it, and nowhere else', () => {
		expect([
			runtimeLanguageOf('Rcpp', context(true, 'python')),
			runtimeLanguageOf('Rcpp', context(undefined, 'r', 'Rcpp')),
			// only knitr runs {Rcpp} cells at render
			runtimeLanguageOf('Rcpp', context(false, 'r', 'Rcpp')),
			runtimeLanguageOf('Rcpp', context(undefined, 'python', 'Rcpp')),
		]).toEqual(['r', 'r', 'rcpp', 'rcpp']);
	});
});

describe('leadingConnectLine', () => {
	it('reads the last leading @connect line, past blank lines and @uncache, as ggsql does', () => {
		expect([
			leadingConnectLine('\n-- @connect: duckdb://a.db\n-- @connect:  duckdb://b.db \nSELECT 1'),
			leadingConnectLine('SELECT 1;\n-- @connect: duckdb://a.db'),
			leadingConnectLine('--@connect: duckdb://a.db'),
			leadingConnectLine('SELECT 1'),
			leadingConnectLine('-- @uncache\n-- @connect: duckdb://a.db\nSELECT 1'),
		]).toEqual(['-- @connect: duckdb://b.db', undefined, undefined, undefined, '-- @connect: duckdb://a.db']);
	});

	it('stops where ggsql stops reading directives', () => {
		expect([
			// ggsql knows no directive besides @connect and @uncache
			leadingConnectLine('-- @typo\n-- @connect: duckdb://a.db\nSELECT 1'),
			// ggsql reads an option line left in the code as code
			leadingConnectLine('--| label: q\n-- @connect: duckdb://a.db\nSELECT 1'),
		]).toEqual([undefined, undefined]);
	});
});

describe('ggsqlCellConnects', () => {
	const doc = (cells: [string, string][], knitrEngine?: boolean): [ICellRuntimeContext, string[]] =>
		[{ primaryLanguage: undefined, knitrEngine, cells: cells.map(([language]) => ({ language })) }, cells.map(([, code]) => code)];

	it('gives each ggsql-run cell its own @connect or the nearest earlier one a render runs', () => {
		expect(ggsqlCellConnects(...doc([
			['sql', '-- @connect: duckdb://a.db\nSELECT 1'],
			// a render skips this cell, so it connects nothing for the cells after it...
			['sql', '--| eval: false  # draft\n-- @connect: duckdb://scratch.db\nSELECT 2'],
			['ggsql', 'SELECT 3'],
			['python', 'x = 1'],
			// ...and options above a cell's own line don't hide it
			['ggsql', '#| label: q\n-- @connect: duckdb://b.db\nSELECT 4'],
			['sql', 'SELECT 5'],
		]))).toEqual(['duckdb://a.db', 'duckdb://scratch.db', 'duckdb://a.db', undefined, 'duckdb://b.db', 'duckdb://b.db']);
	});

	it('names no database before any @connect, and none for {sql} cells under knitr', () => {
		expect([
			ggsqlCellConnects(...doc([['sql', 'SELECT 1'], ['sql', '-- @connect: duckdb://a.db\nSELECT 2']])),
			// knitr runs {sql} with DBI, so neither the cell nor a later {ggsql} cell takes its line
			ggsqlCellConnects(...doc([['r', 'x <- 1'], ['sql', '-- @connect: duckdb://a.db\nSELECT 1'], ['ggsql', 'SELECT 2']])),
		]).toEqual([
			['', 'duckdb://a.db'],
			[undefined, undefined, ''],
		]);
	});
});

/** A runtime startup service with runtime providers for the given languages. */
function runtimeStartupService(languageIds: string[]): IRuntimeStartupService {
	return stubInterface<IRuntimeStartupService>({
		hasLanguageRuntimeProvider: (languageId: string) => languageIds.includes(languageId),
	});
}

describe('isRunnableCell', () => {
	it('runs an {Rcpp} cell in R only in a document that knitr renders', () => {
		const r = runtimeStartupService(['r', 'python']);
		expect([
			isRunnableCell('Rcpp', context(true, 'python', 'Rcpp'), r),
			isRunnableCell('Rcpp', context(undefined, 'r', 'Rcpp'), r),
			// `engine: jupyter`, even with an R kernel
			isRunnableCell('Rcpp', context(false, 'r', 'Rcpp'), r),
			isRunnableCell('Rcpp', context(undefined, 'python', 'Rcpp'), r),
			// R's own cells run either way
			isRunnableCell('r', context(false, 'r', 'Rcpp'), r),
		]).toEqual([true, true, false, false, true]);
	});
});

describe('quartoLanguages', () => {
	describe('hostedCellLanguages', () => {
		it('lists Rcpp, lower-cased, for the Quarto extension to probe', () => {
			expect(hostedCellLanguages()).toEqual(['rcpp']);
		});
	});

	describe('rcppWithSourceCpp', () => {
		it('compiles the code with Rcpp::sourceCpp() in R', () => {
			expect(rcppWithSourceCpp('// [[Rcpp::export]]\nint one() { return 1; }'))
				.toBe('Rcpp::sourceCpp(code = r"--(// [[Rcpp::export]]\nint one() { return 1; })--")');
		});

		it('uses a raw string delimiter that does not occur in the code', () => {
			// C++ raw strings with the same delimiters as R raw strings
			const code = 'std::string s = R"--(a)--";\nstd::string t = R"---(b)---";';
			expect(rcppWithSourceCpp(code)).toBe(`Rcpp::sourceCpp(code = r"----(${code})----")`);
		});
	});

	describe('cellRuntimeLanguage', () => {
		it('runs Rcpp cells in R, whatever the case of the fence language', () => {
			expect(cellRuntimeLanguage('Rcpp')).toBe('r');
			expect(cellRuntimeLanguage('rcpp')).toBe('r');
		});

		it('runs other cells in their own language', () => {
			expect(cellRuntimeLanguage('python')).toBe('python');
		});
	});

	describe('isExecutableLanguage', () => {
		it('runs Rcpp cells when an extension provides R runtimes', () => {
			expect(isExecutableLanguage('Rcpp', runtimeStartupService(['r']))).toBe(true);
		});

		it('does not run Rcpp cells without R runtimes', () => {
			expect(isExecutableLanguage('Rcpp', runtimeStartupService(['python']))).toBe(false);
		});
	});
});
