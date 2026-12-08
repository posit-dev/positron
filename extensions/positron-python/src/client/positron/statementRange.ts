/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
// eslint-disable-next-line import/no-unresolved
import * as positron from 'positron';
import * as internalScripts from '../common/process/internal/scripts';
import { IProcessServiceFactory } from '../common/process/types';
import { createDeferred } from '../common/utils/async';
import { IInterpreterService } from '../interpreter/contracts';
import { IServiceContainer } from '../ioc/types';

/*
 * This file contains an implementation of the StatementRangeProvider interface.
 * It first tries to use a Python script that parses the AST of the document.
 * If that fails, it falls back to a simple regex-based approach, adapted from
 * the MIT-licensed vscode-jupyter-python extension:
 *
 * https://github.com/kylebarron/vscode-jupyter-python
 */

/**
 * Move the given position to the start of the line
 *
 * @param position The position to move
 * @returns The position at the start of the line
 */
function movePositionToStartOfLine(position: vscode.Position): vscode.Position {
    return position.with(undefined, 0);
}

/**
 * Get the whitespace at the beginning of the line
 *
 * @param document The document to search
 * @param initialPosition The position to start searching from
 * @returns The whitespace at the beginning of the line
 */
function getInitialIndentTextAtLine(document: vscode.TextDocument, initialPosition: vscode.Position): string {
    const lineText = document.lineAt(initialPosition.line).text;
    const indent = lineText.match(/^\s+/);
    return indent ? indent[0] : '';
}

/**
 * Expand the given range downward until the end of the code block
 *
 * @param document The document to search
 * @param currentRange The range to expand
 * @param indent The indent of the current line
 * @returns The expanded range
 */
function expandRangeDownward(document: vscode.TextDocument, currentRange: vscode.Range, indent: string): vscode.Range {
    const expandCodeList = ['else', 'elif', 'except', 'finally', '\\}', '\\]', '\\)'];
    // add whitespace to the list
    const expandCode = ['\\s'].concat(expandCodeList).join('|');
    const expandRegex = new RegExp(`^(${indent}(${expandCode})|\s*#|\s*$)`);

    const whitespaceOnlyRegex = new RegExp('^\\s*$');

    let nextLineNum = currentRange.end.line + 1;

    // expand code to the bottom
    while (
        nextLineNum < document.lineCount &&
        (document.lineAt(nextLineNum).text.match(whitespaceOnlyRegex) ||
            document.lineAt(nextLineNum).text.match(expandRegex))
    ) {
        nextLineNum += 1;
    }

    const endPosition = document.lineAt(nextLineNum - 1).range.end;
    const endRange = new vscode.Range(currentRange.start, endPosition);
    return endRange;
}

/** Matches a doctest prompt line, capturing its indent and the prompt (`>>>` or `...`). */
const DOCTEST_PROMPT_REGEX = /^(?<indent>\s*)(?<prompt>>>>|\.\.\.)(?: |$)/;

/** Matches a line that opens or closes a docstring. */
const DOCSTRING_DELIMITER_REGEX = /"""|'''/;

/**
 * Get the indent and prompt of a doctest prompt line.
 *
 * @param text The line text
 * @returns The indent and prompt, or undefined if the line is not a doctest prompt line
 */
function matchDoctestPrompt(text: string): { indent: string; prompt: string } | undefined {
    const groups = text.match(DOCTEST_PROMPT_REGEX)?.groups;
    return groups ? { indent: groups.indent, prompt: groups.prompt } : undefined;
}

/**
 * Find the `>>>` line that a `...` continuation line belongs to.
 *
 * @param document The document to search
 * @param line The `...` line
 * @param indent The indent of the `...` line
 * @returns The line number of the `>>>` line, or undefined if there is none
 */
function findDoctestStartLine(document: vscode.TextDocument, line: number, indent: string): number | undefined {
    for (let lineNum = line - 1; lineNum >= 0; lineNum -= 1) {
        const previous = matchDoctestPrompt(document.lineAt(lineNum).text);
        if (previous?.indent !== indent) {
            return undefined;
        }
        if (previous.prompt === '>>>') {
            return lineNum;
        }
    }
    return undefined;
}

/**
 * Whether a line that is not part of an example follows a doctest example in the same
 * docstring, such as expected output, a blank line, or the closing quotes.
 *
 * Only `>>>` lines count, since a line of `...` can also be an Ellipsis in code.
 *
 * @param document The document to search
 * @param line The line to check
 * @returns Whether a `>>>` line comes before the line in the same docstring
 */
function followsDoctestExample(document: vscode.TextDocument, line: number): boolean {
    for (let lineNum = line - 1; lineNum >= 0; lineNum -= 1) {
        const text = document.lineAt(lineNum).text;
        if (matchDoctestPrompt(text)?.prompt === '>>>') {
            return true;
        }
        if (DOCSTRING_DELIMITER_REGEX.test(text)) {
            return false;
        }
    }
    return false;
}

/**
 * Determine the range of the doctest example at the given position, with the prompts
 * removed from the code to execute.
 *
 * On a line after an example that is not a prompt line, the range is that line alone,
 * with no code. After an example runs, the cursor then moves to the next line, and
 * steps line by line to the end of the docstring.
 *
 * @param document The document to search
 * @param position The position of the cursor
 * @returns The statement range, or undefined if the position is not in a doctest
 */
function provideDoctestStatementRange(
    document: vscode.TextDocument,
    position: vscode.Position,
): positron.StatementRange | undefined {
    const prompt = matchDoctestPrompt(document.lineAt(position.line).text);
    let startLine: number | undefined;
    if (prompt) {
        startLine =
            prompt.prompt === '>>>' ? position.line : findDoctestStartLine(document, position.line, prompt.indent);
    }

    // Not in an example. This includes a line of `...` with no `>>>` above it, such
    // as `...` in expected output.
    if (!prompt || startLine === undefined) {
        if (followsDoctestExample(document, position.line)) {
            return { code: '', range: document.lineAt(position.line).range };
        }
        return undefined;
    }

    const { indent } = prompt;

    // Extend down over the `...` lines with the same indent.
    let endLine = startLine;
    while (endLine + 1 < document.lineCount) {
        const next = matchDoctestPrompt(document.lineAt(endLine + 1).text);
        if (next?.prompt !== '...' || next.indent !== indent) {
            break;
        }
        endLine += 1;
    }

    // Remove the indent and the prompt (with the space after it, if any) from each line.
    const lines: string[] = [];
    for (let lineNum = startLine; lineNum <= endLine; lineNum += 1) {
        lines.push(document.lineAt(lineNum).text.slice(indent.length + 4));
    }
    let code = lines.join('\n');

    // Ensure that multiline statements end with a single newline.
    if (lines.length > 1) {
        code = `${code.trimEnd()}\n`;
    }

    return {
        code,
        range: new vscode.Range(new vscode.Position(startLine, indent.length), document.lineAt(endLine).range.end),
    };
}

/*
 * Determine the range of the statement at the given position, using a Python script to parse the AST.
 * Adapted from `CodeExecutionHelper.normalizeLines`.
 */
async function provideStatementRangeFromAst(
    document: vscode.TextDocument,
    position: vscode.Position,
    serviceContainer: IServiceContainer,
): Promise<positron.StatementRange> {
    const interpreterService = serviceContainer.get<IInterpreterService>(IInterpreterService);
    const processServiceFactory = serviceContainer.get<IProcessServiceFactory>(IProcessServiceFactory);

    const interpreter = await interpreterService.getActiveInterpreter();
    const processService = await processServiceFactory.create();

    const [args, parse] = internalScripts.normalizeSelection();
    const observable = processService.execObservable(interpreter?.path || 'python', args, {
        throwOnStdErr: true,
    });
    const outputPromise = createDeferred<string>();

    // Accumulate lines from stdout, and resolve the output promise when done.
    let stdout = '';
    observable.out.subscribe({
        next: (output) => {
            if (output.source === 'stdout') {
                stdout += output.out;
            }
        },
        complete: () => {
            outputPromise.resolve(stdout);
        },
        error: (error) => {
            outputPromise.reject(error);
        },
    });
    // Write the input, as JSON, to stdin.
    const input = JSON.stringify({
        wholeFileContent: document.getText(),
        startLine: position.line,
        endLine: position.line,
        // Hardcode these to true so that smart send is enabled in the script.
        emptyHighlight: true,
        smartSendExperimentEnabled: true,
        smartSendSettingsEnabled: true,
    });
    observable.proc?.stdin?.write(input);
    observable.proc?.stdin?.end();

    const outputRaw = await outputPromise.promise;
    const output = JSON.parse(outputRaw);

    // If any of the required keys are missing, something must have failed in the script.
    // NOTE: If the upstream script fails to parse the syntax tree, it should end up here,
    // but with `output.normalized` set to 'deprecated'. We don't check `output.normalized` here
    // since the user might actually be trying to execute the code 'deprecated'.
    // See https://github.com/posit-dev/positron/issues/6427.
    if (
        !('startLine' in output) ||
        !('startCharacter' in output) ||
        !('endLine' in output) ||
        !('endCharacter' in output) ||
        !('normalized' in output)
    ) {
        throw new Error('Failed to parse the Python script.');
    }

    return {
        // parse() doesn't do anything at the time of writing this, but we call it on
        // object.normalized anyway since that's how it's used upstream.
        code: parse(output.normalized),
        range: new vscode.Range(
            // The normalization script uses 1-indexed lines, vscode uses 0-indexed.
            new vscode.Position(output.startLine - 1, output.startCharacter),
            new vscode.Position(output.endLine - 1, output.endCharacter),
        ),
    };
}

/**
 * A StatementRangeProvider implementation for Python
 */
export class PythonStatementRangeProvider implements positron.StatementRangeProvider {
    /**
     * @param serviceContainer Resolves the interpreter and process services.
     * @param shouldDecline Documents to answer `undefined` for, so that Positron
     *   asks the next provider instead. The console client declines the Quarto
     *   cells that a session of their own serves.
     */
    constructor(
        private readonly serviceContainer: IServiceContainer,
        private readonly shouldDecline?: (document: vscode.TextDocument) => boolean,
    ) {}

    async provideStatementRange(
        document: vscode.TextDocument,
        position: vscode.Position,
        _token: vscode.CancellationToken,
    ): Promise<positron.StatementRange | undefined> {
        if (this.shouldDecline?.(document)) {
            return undefined;
        }
        // Run the doctest example at the position, if there is one.
        const doctestRange = provideDoctestStatementRange(document, position);
        if (doctestRange) {
            return doctestRange;
        }
        // Try to use the AST to get the statement range, fall back to a simpler regex-based approach.
        try {
            return await provideStatementRangeFromAst(document, position, this.serviceContainer);
        } catch {
            // When inferring an expanded code range, always start at the beginning of a line
            let initialPosition = movePositionToStartOfLine(position);

            // Move down to the next line that is not whitespace or a comment
            // (this isn't in the original vscode-jupyter-python implementation)
            while (
                initialPosition.line < document.lineCount - 1 &&
                (document.lineAt(initialPosition.line).text.match(/^\s*#/) ||
                    document.lineAt(initialPosition.line).text.match(/^\s*$/))
            ) {
                initialPosition = initialPosition.translate(1);
            }

            const beginRange = new vscode.Range(initialPosition, initialPosition);
            const initialIndentText = getInitialIndentTextAtLine(document, initialPosition);
            const finalRange = expandRangeDownward(document, beginRange, initialIndentText);

            let code = document.getText(finalRange);

            // Remove comment lines.
            // Regex flags:
            // - 'g' for global search, to look through the entire string
            // - 'm' for multiline search, so that '^' and '$' match the beginning and end of each line
            //   instead of the entire string
            code = code.replace(/^\s*#.*$/gm, '');

            // Ensure that multiline statements end with a single newline.
            if (code.split(/\r?\n/).length > 1) {
                code = `${code.trimEnd()}\n`;
            }

            return { code, range: finalRange };
        }
    }
}
