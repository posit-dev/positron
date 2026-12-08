/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { IServiceContainer } from '../../client/ioc/types';
import { PythonStatementRangeProvider } from '../../client/positron/statementRange';
import { mock } from './utils';

const LINE = 'x = 1';
const document = mock<vscode.TextDocument>({
    lineCount: 1,
    getText: () => LINE,
    lineAt: () => mock<vscode.TextLine>({ text: LINE, range: new vscode.Range(0, 0, 0, LINE.length) }),
});

suite('PythonStatementRangeProvider', () => {
    // Resolving a statement range starts by asking the container for the
    // interpreter, so whether the container was asked is what says whether the
    // request got past the decline guard. It throws rather than resolving, so
    // that neither test needs a real interpreter: the provider then falls back
    // to its regex path, which is not what either test is about.
    let askedForServices: boolean;
    let serviceContainer: IServiceContainer;

    setup(() => {
        askedForServices = false;
        serviceContainer = mock<IServiceContainer>({
            get: () => {
                askedForServices = true;
                throw new Error('no interpreter service in this test');
            },
        });
    });

    function provideStatementRange(shouldDecline: boolean) {
        const provider = new PythonStatementRangeProvider(serviceContainer, () => shouldDecline);
        return provider.provideStatementRange(
            document,
            new vscode.Position(0, 0),
            new vscode.CancellationTokenSource().token,
        );
    }

    test('returns undefined for a declined document, without starting the work', async () => {
        const result = await provideStatementRange(true);

        assert.deepStrictEqual({ result, askedForServices }, { result: undefined, askedForServices: false });
    });

    test('starts the work for a document its predicate accepts', async () => {
        await provideStatementRange(false);

        assert.strictEqual(askedForServices, true);
    });

    suite('doctests', () => {
        const DOCTEST_LINES = [
            'def add(a, b):', // 0
            '    """', // 1
            '    >>> add(1, 2)', // 2
            '    3', // 3
            '', // 4
            '    >>> add(', // 5
            '    ...     1,', // 6
            '    ...', // 7
            '    ...     2,', // 8
            '    ... )', // 9
            '    3', // 10
            '    """', // 11
            '    return a + b', // 12
        ];

        function mockDocument(lines: string[]) {
            return mock<vscode.TextDocument>({
                lineCount: lines.length,
                getText: () => lines.join('\n'),
                lineAt: ((line: number) =>
                    mock<vscode.TextLine>({
                        text: lines[line],
                        range: new vscode.Range(line, 0, line, lines[line].length),
                    })) as vscode.TextDocument['lineAt'],
            });
        }

        const doctestDocument = mockDocument(DOCTEST_LINES);

        async function provideDoctestRange(line: number, document = doctestDocument) {
            const provider = new PythonStatementRangeProvider(serviceContainer);
            const result = await provider.provideStatementRange(
                document,
                new vscode.Position(line, 0),
                new vscode.CancellationTokenSource().token,
            );
            return {
                code: result?.code,
                range: result && [
                    result.range.start.line,
                    result.range.start.character,
                    result.range.end.line,
                    result.range.end.character,
                ],
                askedForServices,
            };
        }

        const multilineExample = {
            code: 'add(\n    1,\n\n    2,\n)\n',
            range: [5, 4, 9, 9],
            askedForServices: false,
        };

        test('runs a single-line example without its prompt', async () => {
            assert.deepStrictEqual(await provideDoctestRange(2), {
                code: 'add(1, 2)',
                range: [2, 4, 2, 17],
                askedForServices: false,
            });
        });

        test('runs a multiline example from its first line', async () => {
            assert.deepStrictEqual(await provideDoctestRange(5), multilineExample);
        });

        test('runs a multiline example from a continuation line', async () => {
            assert.deepStrictEqual(await provideDoctestRange(8), multilineExample);
        });

        test('returns only the line, with no code, for an output line', async () => {
            assert.deepStrictEqual(await provideDoctestRange(3), {
                code: '',
                range: [3, 0, 3, 5],
                askedForServices: false,
            });
        });

        test('returns only the line, with no code, for a blank line between examples', async () => {
            assert.deepStrictEqual(await provideDoctestRange(4), {
                code: '',
                range: [4, 0, 4, 0],
                askedForServices: false,
            });
        });

        test('returns only the line, with no code, for the closing quotes after an example', async () => {
            assert.deepStrictEqual(await provideDoctestRange(11), {
                code: '',
                range: [11, 0, 11, 7],
                askedForServices: false,
            });
        });

        test('falls back to the code provider outside the docstring', async () => {
            const { askedForServices: asked } = await provideDoctestRange(12);
            assert.strictEqual(asked, true);
        });

        test('returns only the line, with no code, for a `...` line in expected output', async () => {
            const document = mockDocument([
                'def f():', // 0
                '    """', // 1
                '    >>> f()', // 2
                '    Traceback (most recent call last):', // 3
                '        ...', // 4
                '    ValueError', // 5
                '    """', // 6
            ]);
            assert.deepStrictEqual(await provideDoctestRange(4, document), {
                code: '',
                range: [4, 0, 4, 11],
                askedForServices: false,
            });
        });

        test('falls back to the code provider after an Ellipsis body', async () => {
            const document = mockDocument([
                'def f():', // 0
                '    ...', // 1
                '', // 2
                'x = 1', // 3
            ]);
            const { askedForServices: asked } = await provideDoctestRange(3, document);
            assert.strictEqual(asked, true);
        });
    });
});
