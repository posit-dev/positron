/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as yaml from 'js-yaml';

/**
 * Tags whose values are R expressions. Their values are kept as written, as
 * `{ "!expr": "Sys.Date()" }`, so that they compare by their code.
 */
const R_EXPRESSION_TAGS = ['!r', '!expr'].map(tag => new yaml.Type(tag, {
	kind: 'scalar',
	construct: (code: string) => ({ [tag]: code }),
}));

const SCHEMA = yaml.DEFAULT_SCHEMA.extend(R_EXPRESSION_TAGS);

/** Matches the YAML front matter at the start of a document. */
const FRONT_MATTER_REGEX = /^---\r?\n(?<yaml>[\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** The params a knitr document declares in its front matter. */
export interface QuartoParams {
	/** The params as declared, to tell when they change. */
	readonly key: string;

	/** R code that defines `params` as knitr does when it renders the document. */
	readonly code: string;
}

/**
 * The params declared in the front matter of a document whose R cells run in
 * an R session, when Quarto renders it with knitr.
 *
 * Knitr reads the values, evaluating any that are R expressions, so they
 * match those of a render. Unlike at render, `params` is not locked, so that
 * it can be loaded again when the params change.
 *
 * @param documentText The text of the document
 * @returns The params, or undefined when the document declares none, is not
 *   rendered with knitr, or its front matter is not valid YAML
 */
export function quartoParams(documentText: string): QuartoParams | undefined {
	const frontMatterText = documentText.match(FRONT_MATTER_REGEX)?.groups?.yaml;
	if (frontMatterText === undefined) {
		return undefined;
	}

	let frontMatter: unknown;
	try {
		frontMatter = yaml.load(frontMatterText, { schema: SCHEMA });
	} catch {
		return undefined;
	}
	if (!isRecord(frontMatter) || !isRecord(frontMatter.params) || !rendersWithKnitr(frontMatter)) {
		return undefined;
	}

	// JSON string escapes are ones that R reads too.
	const lines = ['---', ...frontMatterText.split(/\r?\n/), '---'].map(line => JSON.stringify(line));
	const code = [
		'if (!requireNamespace("knitr", quietly = TRUE)) stop("The knitr package is required.")',
		`params <- lapply(knitr::knit_params(c(${lines.join(', ')})), function(param) param$value)`,
	].join('\n');
	return { key: JSON.stringify(frontMatter.params), code };
}

/**
 * Whether Quarto renders a document with knitr. The document has R cells, so
 * it does unless its front matter declares another engine.
 */
function rendersWithKnitr(frontMatter: Record<string, unknown>): boolean {
	if (frontMatter.engine !== undefined) {
		return frontMatter.engine === 'knitr';
	}
	return frontMatter.jupyter === undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
