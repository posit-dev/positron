/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { MetadataConsts, StandardTokenType } from '../../../../../editor/common/encodedTokenAttributes.js';
import { EncodedTokenizationResult, StatementRangeKind, TokenizationRegistry } from '../../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { NullState } from '../../../../../editor/common/languages/nullTokenize.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { createModelServices, instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { findFileStatements } from '../../browser/consoleFileStatements.js';

describe('findFileStatements', () => {
	const store = ensureNoLeakedDisposables();

	function setup() {
		const instantiationService = createModelServices(store.add(new DisposableStore()));
		const languageId = instantiationService.get(ILanguageService).languageIdCodec.encodeLanguageId('r');

		// Everything from a '#' to the end of the line is a comment. Before it,
		// each space starts a token.
		store.add(TokenizationRegistry.register('r', {
			getInitialState: () => NullState,
			tokenize: undefined!,
			tokenizeEncoded: (line, _hasEOL, state) => {
				const comment = line.indexOf('#');
				const code = comment === -1 ? line : line.substring(0, comment);
				const tokens = [0, ...[...code.matchAll(/ /g)].map(match => match.index).filter(index => index > 0)]
					.map(start => [start, StandardTokenType.Other]);
				if (comment !== -1) {
					tokens.push([comment, StandardTokenType.Comment]);
				}
				return new EncodedTokenizationResult(
					new Uint32Array(tokens.flatMap(([start, type]) => [start, (languageId << MetadataConsts.LANGUAGEID_OFFSET) | (type << MetadataConsts.TOKEN_TYPE_OFFSET)])),
					[],
					state
				);
			},
		}));

		// A statement runs until the next blank line, or a ';'.
		const languageFeatures = new LanguageFeaturesService();
		let requests = 0;
		store.add(languageFeatures.statementRangeProvider.register({ language: 'r' }, {
			provideStatementRange: (model, position) => {
				requests++;
				let end = position.lineNumber;
				while (end < model.getLineCount() && model.getLineContent(end + 1).trim() !== '') {
					end++;
				}
				const semicolon = model.getLineContent(end).indexOf(';');
				const endColumn = semicolon === -1 ? model.getLineMaxColumn(end) : semicolon + 1;
				return { kind: StatementRangeKind.Success, range: new Range(position.lineNumber, 1, end, endColumn) };
			},
		}));

		const createUntokenizedModel = (text: string, uri: URI, language = 'r') =>
			store.add(instantiateTextModel(instantiationService, text, language, undefined, uri));
		const createModel = (text: string, uri: URI, language = 'r') => tokenize(createUntokenizedModel(text, uri, language));
		return { languageFeatures, createModel, createUntokenizedModel, requests: () => requests };
	}

	function tokenize(model: ITextModel) {
		model.tokenization.forceTokenization(model.getLineCount());
		return model;
	}

	function find(languageFeatures: LanguageFeaturesService, models: ITextModel[], activeCursor?: { model: ITextModel; lineNumber: number }) {
		return findFileStatements(models, languageFeatures, 'r', 'plot(', 3, activeCursor, CancellationToken.None);
	}

	it('suggests unindented statements without comments, nearest the cursor first', async () => {
		const { languageFeatures, createModel } = setup();
		const script = createModel([
			'plot(x) # draw',
			'',
			'plot(a,',
			'  # comment',
			'  b)',
			'',
			'f <- function() {',
			'  plot(z)',
			'}',
			'',
			'plot(1,',
			'  2,',
			'  3,',
			'  4)',
		].join('\n'), URI.file('/a.R'));
		const active = createModel('plot(w)\n\nplot(x)', URI.file('/b.R'));
		const consoleInput = createModel('plot(q)', URI.from({ scheme: 'inmemory', path: '/repl-r-1' }));
		const python = createModel('plot(p)', URI.file('/c.py'), 'python');

		const statements = await find(languageFeatures, [script, active, consoleInput, python], { model: active, lineNumber: 3 });
		expect(statements).toEqual(['plot(x)', 'plot(w)', 'plot(a,\n  b)']);
	});

	it('suggests only the statement when another follows on its line', async () => {
		const { languageFeatures, createModel } = setup();
		const script = createModel('plot(x); plot(y) # draw', URI.file('/a.R'));
		expect(await find(languageFeatures, [script])).toEqual(['plot(x)']);
	});

	it('asks for a statement again only after the file changes', async () => {
		const { languageFeatures, createModel, requests } = setup();
		const script = createModel('plot(x)', URI.file('/a.R'));
		await find(languageFeatures, [script]);
		await find(languageFeatures, [script]);
		script.setValue('plot(y)');
		tokenize(script);
		const statements = await find(languageFeatures, [script]);
		expect({ statements, requests: requests() }).toEqual({ statements: ['plot(y)'], requests: 2 });
	});

	it('skips files that are not tokenized yet', async () => {
		const { languageFeatures, createUntokenizedModel, requests } = setup();
		const script = createUntokenizedModel('plot(x)', URI.file('/a.R'));
		const statements = await find(languageFeatures, [script]);
		expect({ statements, requests: requests() }).toEqual({ statements: [], requests: 0 });
	});
});
