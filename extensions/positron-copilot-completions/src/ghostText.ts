/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** A zero-based line and character, as in the language server protocol. */
interface Position {
	line: number;
	character: number;
}

/** A range between two {@link Position}s, as in the language server protocol. */
interface Range {
	start: Position;
	end: Position;
}

/**
 * Whether an edit only inserts text at the cursor, so it can be shown as ghost
 * text instead of an inline edit.
 *
 * The range must lie on the cursor's line and end at the cursor. It may start
 * before the cursor when the text it replaces, `replacedText`, is kept as the
 * start of `text`: the editor shows only what follows it.
 */
export function isInsertionAtCursor(range: Range, cursor: Position, replacedText: string, text: string): boolean {
	return range.start.line === cursor.line
		&& range.end.line === cursor.line
		&& range.end.character === cursor.character
		&& text.startsWith(replacedText);
}
