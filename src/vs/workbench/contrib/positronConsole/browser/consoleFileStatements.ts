/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Schemas } from '../../../../base/common/network.js';
import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { Position } from '../../../../editor/common/core/position.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { StatementRangeKind } from '../../../../editor/common/languages.js';
import { StandardTokenType } from '../../../../editor/common/encodedTokenAttributes.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';

/**
 * The schemes of models that hold the user's code: files and notebook cells.
 */
const FILE_SCHEMES = new Set<string>([Schemas.file, Schemas.untitled, Schemas.vscodeRemote, Schemas.vscodeNotebookCell]);

/**
 * The most lines that start with the prefix to look up statements for.
 */
const MAXIMUM_CANDIDATES = 5;

/**
 * The statements found in a model, by the line they start on, for the version
 * of the model they were found in. Undefined means no statement starts there.
 */
const statementCache = new WeakMap<ITextModel, { versionId: number; statements: Map<number, string | undefined> }>();

/**
 * The cursor in the editor the user is working in, if any.
 */
export interface IActiveCursor {
	readonly model: ITextModel;
	readonly lineNumber: number;
}

/**
 * Finds statements in open files that start with the given prefix at the start
 * of a line. Comments are removed. Lines not yet tokenized are skipped, since
 * removing comments needs tokens and tokenizing on demand can block the UI.
 *
 * @param models The open models; those holding the user's code are searched.
 * @param languageFeaturesService The language features service, whose
 * statement range providers find where statements end.
 * @param languageId The language of the statements to find.
 * @param prefix The text typed so far, on one line.
 * @param maxLines The most lines a statement can have to be returned.
 * @param activeCursor The cursor in the editor the user is working in; the
 * statements nearest it come first.
 * @param token Cancels the search.
 * @returns The statements that complete the prefix, best first.
 */
export async function findFileStatements(
	models: readonly ITextModel[],
	languageFeaturesService: ILanguageFeaturesService,
	languageId: string,
	prefix: string,
	maxLines: number,
	activeCursor: IActiveCursor | undefined,
	token: CancellationToken
): Promise<string[]> {
	const searchString = '^' + escapeRegExpCharacters(prefix);
	const candidates: { model: ITextModel; lineNumber: number; distance: number }[] = [];
	for (const model of models) {
		if (!FILE_SCHEMES.has(model.uri.scheme) || model.getLanguageId() !== languageId) {
			continue;
		}
		for (const match of model.findMatches(searchString, false, true, true, null, false)) {
			const lineNumber = match.range.startLineNumber;
			if (!model.tokenization.hasAccurateTokensForLine(lineNumber)) {
				continue;
			}
			const distance = model === activeCursor?.model ?
				Math.abs(lineNumber - activeCursor.lineNumber) :
				Number.MAX_SAFE_INTEGER;
			candidates.push({ model, lineNumber, distance });
		}
	}

	// Sorting is stable, so lines in other files stay in file and line order.
	candidates.sort((a, b) => a.distance - b.distance);
	const found = await Promise.all(candidates.slice(0, MAXIMUM_CANDIDATES).map(({ model, lineNumber }) =>
		findStatementAt(languageFeaturesService, model, lineNumber, token)
	));
	if (token.isCancellationRequested) {
		return [];
	}
	const statements = new Set<string>();
	for (const statement of found) {
		if (statement && statement.length > prefix.length && statement.startsWith(prefix) && statement.split('\n').length <= maxLines) {
			statements.add(statement);
		}
	}
	return [...statements];
}

/**
 * Finds the statement that starts on a line, without its comments.
 *
 * @returns The statement, or undefined if none starts on the line or the
 * provider fails.
 */
async function findStatementAt(
	languageFeaturesService: ILanguageFeaturesService,
	model: ITextModel,
	lineNumber: number,
	token: CancellationToken
): Promise<string | undefined> {
	const versionId = model.getVersionId();
	let cached = statementCache.get(model);
	if (cached?.versionId !== versionId) {
		cached = { versionId, statements: new Map() };
		statementCache.set(model, cached);
	}
	if (cached.statements.has(lineNumber)) {
		return cached.statements.get(lineNumber);
	}

	// Python's statement range provider starts a process for each request, so
	// a line that is a whole statement on its own is taken without asking it.
	if (model.getLanguageId() === 'python' && isWholePythonLine(model, lineNumber)) {
		return removeComments(model, { startLineNumber: lineNumber, startColumn: 1, endLineNumber: lineNumber, endColumn: model.getLineMaxColumn(lineNumber) });
	}

	const [provider] = languageFeaturesService.statementRangeProvider.ordered(model);
	if (!provider) {
		return undefined;
	}
	let result;
	try {
		result = await provider.provideStatementRange(model, new Position(lineNumber, 1), token);
	} catch {
		return undefined;
	}
	if (token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== versionId) {
		return undefined;
	}
	if (result?.kind === StatementRangeKind.Success && !model.tokenization.hasAccurateTokensForLine(result.range.endLineNumber)) {
		return undefined;
	}
	const statement = result?.kind === StatementRangeKind.Success && result.range.startLineNumber === lineNumber ?
		removeComments(model, result.range) :
		undefined;
	cached.statements.set(lineNumber, statement);
	return statement;
}

/**
 * Whether a tokenized line of Python is a whole statement: it doesn't start
 * inside a string, its brackets balance, it isn't a decorator, it doesn't end
 * with a backslash, and the next line that isn't blank is neither indented nor
 * inside a string.
 */
function isWholePythonLine(model: ITextModel, lineNumber: number): boolean {
	const tokens = model.tokenization.getLineTokens(lineNumber);
	if (tokens.getStandardTokenType(0) === StandardTokenType.String) {
		return false;
	}
	let depth = 0;
	let code = '';
	for (let i = 0; i < tokens.getCount(); i++) {
		const type = tokens.getStandardTokenType(i);
		if (type === StandardTokenType.Comment) {
			continue;
		}
		const text = tokens.getLineContent().substring(tokens.getStartOffset(i), tokens.getEndOffset(i));
		code += text;
		if (type !== StandardTokenType.Other) {
			continue;
		}
		for (const character of text) {
			if ('([{'.includes(character)) {
				depth++;
			} else if (')]}'.includes(character) && --depth < 0) {
				return false;
			}
		}
	}
	if (depth !== 0 || code.trimEnd().endsWith('\\') || code.trimStart().startsWith('@')) {
		return false;
	}
	for (let next = lineNumber + 1; next <= model.getLineCount(); next++) {
		const column = model.getLineFirstNonWhitespaceColumn(next);
		if (column === 0) {
			continue;
		}
		return column === 1 &&
			model.tokenization.hasAccurateTokensForLine(next) &&
			model.tokenization.getLineTokens(next).getStandardTokenType(0) !== StandardTokenType.String;
	}
	return true;
}

/**
 * Gets the code in a range, without comments, trailing whitespace, or lines
 * left empty. The range must be tokenized.
 */
function removeComments(model: ITextModel, range: IRange): string {
	const lines: string[] = [];
	for (let lineNumber = range.startLineNumber; lineNumber <= range.endLineNumber; lineNumber++) {
		const tokens = model.tokenization.getLineTokens(lineNumber);
		const content = tokens.getLineContent();
		const start = lineNumber === range.startLineNumber ? range.startColumn - 1 : 0;
		const end = lineNumber === range.endLineNumber ? range.endColumn - 1 : content.length;
		let line = '';
		for (let i = 0; i < tokens.getCount(); i++) {
			const tokenStart = Math.max(start, tokens.getStartOffset(i));
			const tokenEnd = Math.min(end, tokens.getEndOffset(i));
			if (tokenStart < tokenEnd && tokens.getStandardTokenType(i) !== StandardTokenType.Comment) {
				line += content.substring(tokenStart, tokenEnd);
			}
		}
		line = line.trimEnd();
		if (line.length > 0) {
			lines.push(line);
		}
	}
	return lines.join('\n');
}
