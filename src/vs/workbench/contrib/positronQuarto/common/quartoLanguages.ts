/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeStartupService } from '../../../services/runtimeStartup/common/runtimeStartupService.js';

/**
 * The console session of a language that code can still run in, if there is
 * one. An exited session is none: the console service starts or picks a live
 * one in its place, unless the code is pinned to the exited one by its ID.
 */
export function liveConsoleSession(languageId: string, runtimeSessionService: IRuntimeSessionService): ILanguageRuntimeSession | undefined {
	const session = runtimeSessionService.getConsoleSessionForLanguage(languageId);
	return session && session.getRuntimeState() !== RuntimeState.Exited ? session : undefined;
}

/**
 * Shell languages that are executed via terminal.
 */
const SHELL_LANGUAGES = new Set(['bash', 'sh', 'zsh', 'fish', 'shell', 'powershell', 'pwsh', 'cmd']);

/**
 * Check if a language should be executed via terminal.
 */
export function isShellLanguage(language: string): boolean {
	return SHELL_LANGUAGES.has(language.toLowerCase());
}

/**
 * A cell language that no runtime runs, but whose cells run as code in another
 * language, as knitr's engines do. Such a cell runs as a whole, in the session
 * of its host language, because its code can't run statement by statement.
 * Only knitr runs these cells when it renders a document, so they run only in
 * a document that Quarto renders with knitr; see `isHostedCellOutsideKnitr`.
 */
export interface IHostedCellLanguage {
	/** The language whose runtime runs the cell, e.g. `r`. */
	readonly hostLanguage: string;
	/** The comment characters that start the cell's option lines, e.g. `//`. */
	readonly optionComment: string;
	/** The host language code that runs the cell's code. */
	toHostCode(code: string): string;
}

/**
 * Wraps C++ code in a call to `Rcpp::sourceCpp()`, which compiles it and makes
 * its exported functions available in R, as knitr's Rcpp engine does.
 *
 * The code goes in an R raw string. C++ raw strings use the same `)--"` syntax,
 * so the delimiter gets as many dashes as it takes not to occur in the code.
 */
export function rcppWithSourceCpp(code: string): string {
	let dashes = '--';
	while (code.includes(`)${dashes}"`)) {
		dashes += '-';
	}
	return `Rcpp::sourceCpp(code = r"${dashes}(${code})${dashes}")`;
}

/**
 * Hosted cell languages, by lower-cased fence language.
 */
const HOSTED_CELL_LANGUAGES: ReadonlyMap<string, IHostedCellLanguage> = new Map([
	['rcpp', { hostLanguage: 'r', optionComment: '//', toHostCode: rcppWithSourceCpp }],
]);

/**
 * The fence languages of the hosted cell languages, lower-cased, e.g. `rcpp`.
 */
export function hostedCellLanguages(): string[] {
	return [...HOSTED_CELL_LANGUAGES.keys()];
}

/**
 * The hosted cell language for a cell's fence language, if it is one.
 */
export function getHostedCellLanguage(language: string): IHostedCellLanguage | undefined {
	return HOSTED_CELL_LANGUAGES.get(language.toLowerCase());
}

/**
 * The language of the runtime that runs a cell: the host language of a hosted
 * cell language (`r` for an `{Rcpp}` cell), otherwise the cell's own language.
 */
export function cellRuntimeLanguage(language: string): string {
	return getHostedCellLanguage(language)?.hostLanguage ?? language;
}

/**
 * Whether a language can host a kernel or a console session, i.e. whether an
 * extension provides runtimes for it. Extension metadata answers this, so it
 * holds before the extension activates and discovers interpreters.
 */
export function hasRuntimeProvider(language: string, runtimeStartupService: IRuntimeStartupService): boolean {
	return runtimeStartupService.hasLanguageRuntimeProvider(language.toLowerCase());
}

/**
 * Whether a cell's language can be executed: a shell language (terminal) or a
 * language that runs in a runtime (kernel or console), either its own or, for
 * a hosted cell language such as Rcpp, its host language's. Diagram and markup
 * languages such as mermaid, dot, or plantuml match neither.
 */
export function isExecutableLanguage(language: string, runtimeStartupService: IRuntimeStartupService): boolean {
	return isShellLanguage(language) || hasRuntimeProvider(cellRuntimeLanguage(language), runtimeStartupService);
}

/** The language ggsql registers its runtime under. */
export const GGSQL_LANGUAGE = 'ggsql';

/** What a cell needs to know about its document to decide which runtime runs it. */
export interface ICellRuntimeContext {
	readonly primaryLanguage: string | undefined;
	/** The engine the frontmatter declares: knitr (true), another (false), or none. */
	readonly knitrEngine: boolean | undefined;
	readonly cells: readonly { readonly language: string }[];
}

/**
 * Whether a cell's language is a hosted cell language that doesn't run in its
 * document, because Quarto doesn't render the document with knitr.
 */
export function isHostedCellOutsideKnitr(cellLanguage: string, document: ICellRuntimeContext): boolean {
	return getHostedCellLanguage(cellLanguage) !== undefined && !rendersWithKnitr(document);
}

/**
 * Whether Quarto renders the document with knitr: the engine its frontmatter
 * declares (`engine`, else a `knitr` or `jupyter` key) or, when it declares
 * none, whether it has any `{r}` cell. This is how Quarto picks the engine,
 * and how the Quarto extension's `isKnitrDocument` decides which cells it
 * can run, so the two agree on `{sql}` and `{Rcpp}` cells.
 */
export function rendersWithKnitr(document: ICellRuntimeContext): boolean {
	return document.knitrEngine
		?? document.cells.some(cell => cell.language.toLowerCase() === 'r');
}

/**
 * The language of the runtime that runs a cell, lower-cased: the cell's own
 * language, except for SQL and for a hosted cell language, which runs in its
 * host language (`r` for an `{Rcpp}` cell; see `cellRuntimeLanguage`) in a
 * document that knitr renders. Elsewhere nothing runs it, and it keeps its own.
 *
 * A `{sql}` cell runs in ggsql, as a `{ggsql}` cell does: ggsql is SQL with
 * a visualization clause on the end, and the only SQL runtime there is. Not
 * under knitr, though, which renders `{sql}` cells with DBI against the R
 * connection the chunk names; running them in ggsql would query some other
 * database than the one the document renders from.
 */
export function runtimeLanguageOf(cellLanguage: string, document: ICellRuntimeContext): string {
	const language = cellLanguage.toLowerCase();
	if (language === 'sql' && !rendersWithKnitr(document)) {
		return GGSQL_LANGUAGE;
	}
	return isHostedCellOutsideKnitr(language, document) ? language : cellRuntimeLanguage(language);
}

/**
 * Whether a cell can be run in its document: something runs its language, or
 * it is the document's primary language, whose kernel the run starts even when
 * no extension provides runtimes for it. A hosted cell language (e.g. Rcpp)
 * runs only in a document that knitr renders, as it does at render.
 */
export function isRunnableCell(
	cellLanguage: string,
	document: ICellRuntimeContext,
	runtimeStartupService: IRuntimeStartupService,
): boolean {
	if (isHostedCellOutsideKnitr(cellLanguage, document)) {
		return false;
	}
	const language = runtimeLanguageOf(cellLanguage, document);
	return isExecutableLanguage(language, runtimeStartupService)
		|| language === document.primaryLanguage?.toLowerCase();
}

/** A ggsql connection directive, matched exactly as ggsql matches it. */
const CONNECT_DIRECTIVE = /^\s*-- @connect:(.*)$/;

/**
 * Lines ggsql reads past among an execution's leading directives, as its
 * `take_leading_meta` does: blank lines and exactly `-- @uncache`. Anything
 * else, a cell option that wasn't stripped or a misspelled directive
 * included, ends them.
 */
const LEADING_NOISE = /^\s*(-- @uncache\s*)?$/;

/**
 * The `-- @connect: <uri>` line a piece of ggsql starts with, in the form ggsql
 * reports the connection back in, or undefined if it starts with none. Of
 * several, the last: ggsql applies each in turn.
 *
 * Mirrors ggsql's own reading of an execution's leading directives.
 *
 * Reads `code` as ggsql would receive it: a cell's source must have its
 * option lines stripped first (see `extractExecutableCode`).
 */
export function leadingConnectLine(code: string): string | undefined {
	const uri = leadingConnectUri(code);
	return uri ? connectLine(uri) : undefined;
}

/** The URI of {@link leadingConnectLine}. */
export function leadingConnectUri(code: string): string | undefined {
	let uri: string | undefined;
	for (const line of code.split(/\r?\n/)) {
		const match = CONNECT_DIRECTIVE.exec(line)?.[1].trim();
		if (match) {
			uri = match;
		} else if (!LEADING_NOISE.test(line)) {
			break;
		}
	}
	return uri;
}

/** The `-- @connect:` line for a URI, in the form ggsql reports the connection back in. */
export function connectLine(uri: string): string {
	return `-- @connect: ${uri}`;
}
