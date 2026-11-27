/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { parse as parseYaml } from '../../../../base/common/yaml.js';
import { parseCellExecutionOptions } from './quartoExecutionOptions.js';

/**
 * Configuration key for running a document's parameters cell ahead of its
 * other cells. The setting is contributed by the Quarto extension, which does
 * the same for cells that run in the console; it is on unless set to false.
 */
export const QUARTO_AUTO_LOAD_PARAMETERS_KEY = 'quarto.cells.autoLoadParameters';

/** The tag that marks a cell as the one holding a document's parameters. */
const PARAMETERS_TAG = 'parameters';

/** Matches the YAML front matter block at the start of a document. */
const FRONT_MATTER_REGEX = /^---\r?\n(?<content>[\s\S]*?)\r?\n---/;

/**
 * Whether a cell is tagged `parameters` (`#| tags: [parameters]`), as
 * papermill and `quarto render -P` read it.
 *
 * @param code The cell's code, including its option lines
 */
export function isParametersCell(code: string): boolean {
	const tags = parseCellExecutionOptions(code).metadata['tags'];
	return Array.isArray(tags) ? tags.includes(PARAMETERS_TAG) : tags === PARAMETERS_TAG;
}

/**
 * Whether a document is rendered by knitr rather than Jupyter, by the rules
 * the Quarto extension uses: an `engine` in the front matter decides, then a
 * `knitr` or `jupyter` key, then whether the document has R cells.
 *
 * @param documentText The text of the document, or at least its front matter
 * @param cellLanguages The languages of the document's code cells
 */
export function isKnitrDocument(documentText: string, cellLanguages: readonly string[]): boolean {
	const keys = new Map<string, string | undefined>();
	const frontMatter = documentText.match(FRONT_MATTER_REGEX)?.groups?.content;
	if (frontMatter !== undefined) {
		const root = parseYaml(frontMatter);
		if (root?.type === 'map') {
			for (const property of root.properties) {
				keys.set(property.key.value, property.value.type === 'scalar' ? property.value.value : undefined);
			}
		}
	}

	if (keys.has('engine')) {
		return keys.get('engine') === 'knitr';
	}
	if (keys.has('knitr')) {
		return true;
	}
	if (keys.has('jupyter')) {
		return false;
	}
	return cellLanguages.some(language => language.toLowerCase() === 'r');
}

/** The lines of a document's front matter, without the `---` around them. */
function frontMatterLines(documentText: string): string[] | undefined {
	return documentText.match(FRONT_MATTER_REGEX)?.groups?.content.split(/\r?\n/);
}

const isParamsKey = (line: string) => /^params\s*:/.test(line);
const isBlankOrComment = (line: string) => /^\s*(#.*)?$/.test(line);
// Top level keys start in the first column: what is nested under a key is
// indented.
const isTopLevelKey = (line: string) => !isBlankOrComment(line) && !/^\s/.test(line);

/**
 * The lines of front matter that declare a knitr document's `params`: the
 * `params` key and all that is nested under it, as written, so that tags such
 * as `!expr` are kept for knitr to read.
 *
 * For example, for the front matter `title: Report\nparams:\n  alpha: 0.1\n
 * day: !expr Sys.Date()\nengine: knitr`:
 *
 * ```
 * ["params:", "  alpha: 0.1", "  day: !expr Sys.Date()"]
 * ```
 *
 * @param lines The lines of the front matter
 */
export function frontMatterParametersLines(lines: readonly string[]): string[] | undefined {
	const paramsIndex = lines.findIndex(isParamsKey);
	if (paramsIndex === -1) {
		return undefined;
	}
	const paramsLine = lines[paramsIndex];

	// The lines under `params:`, up to the next top level key.
	const linesAfterParams = lines.slice(paramsIndex + 1);
	const nextKeyIndex = linesAfterParams.findIndex(isTopLevelKey);
	const nestedLines = nextKeyIndex === -1 ? linesAfterParams : linesAfterParams.slice(0, nextKeyIndex);

	// Blank lines and comments at the end belong to what follows.
	while (nestedLines.length > 0 && isBlankOrComment(nestedLines[nestedLines.length - 1])) {
		nestedLines.pop();
	}

	// A value written on the `params:` line itself, as in `params: {alpha: 0.1}`.
	const valueOnParamsLine = paramsLine.replace(/^params\s*:/, '').replace(/#.*$/, '').trim();
	if (nestedLines.length === 0 && valueOnParamsLine.length === 0) {
		return undefined;
	}
	return [paramsLine, ...nestedLines];
}

/**
 * R code that defines `params` as rendering a knitr document does, for a
 * document that declares `params` in its front matter: knitr reads the values
 * out of the front matter, evaluating any that are R expressions. Unlike at
 * render, `params` is not locked, so that it can be loaded again once the
 * front matter is edited. In a session without knitr, the code says to install
 * it and leaves `params` as it is.
 *
 * This is the code the Quarto extension runs ahead of cells that run in the
 * console.
 *
 * For example, for a document whose front matter has `params:\n  alpha: 0.1`:
 *
 * ```r
 * if (requireNamespace("knitr", quietly = TRUE)) params <- lapply(knitr::knit_params(c("---", "params:", "  alpha: 0.1", "---")), function(param) param$value) else message("Install the knitr package to load this document's params.")
 * ```
 *
 * @param documentText The text of the document, or at least its front matter
 * @returns The code, or undefined when the front matter declares no `params`
 */
export function knitrParametersCode(documentText: string): string | undefined {
	const lines = frontMatterLines(documentText);
	const parametersLines = lines && frontMatterParametersLines(lines);
	if (!parametersLines) {
		return undefined;
	}

	// JSON string escapes are ones that R reads too.
	const yaml = ['---', ...parametersLines, '---'].map(line => JSON.stringify(line)).join(', ');
	const loadParams = `params <- lapply(knitr::knit_params(c(${yaml})), function(param) param$value)`;
	const explainNoKnitr = `message("Install the knitr package to load this document's params.")`;
	// On one line, so that it is a single statement.
	return `if (requireNamespace("knitr", quietly = TRUE)) ${loadParams} else ${explainNoKnitr}`;
}
