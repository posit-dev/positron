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
