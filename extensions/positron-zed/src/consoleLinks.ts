/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A file location found in a line of text, such as `/home/u/_targets.R:12:3`.
 */
export interface FileLocation {
	/** Where the location starts in the line, in UTF-16 code units. */
	readonly startIndex: number;
	/** The length of the location's text, including the line and column. */
	readonly length: number;
	/** The absolute path. */
	readonly path: string;
	/** The 1-based line. */
	readonly line: number;
	/** The 1-based column, if the text has one. */
	readonly column: number | undefined;
}

/**
 * Matches an absolute POSIX or Windows path followed by `:line` and an optional `:column`.
 * The path must start the line or follow whitespace, a quote, or an opening parenthesis, so
 * the path part of a URL (`http://host:80/x:5`) does not match.
 */
const FILE_LOCATION = /(?<=^|[\s"'(])(?<path>(?:[A-Za-z]:\\|\/)[^\s:"')]+):(?<line>\d+)(?::(?<column>\d+))?/g;

/**
 * Finds the file locations in a line of text. This module does not import `vscode`, so it
 * can be unit tested.
 *
 * @param text The line of text.
 * @returns The file locations, in order.
 */
export function findFileLocations(text: string): FileLocation[] {
	const locations: FileLocation[] = [];
	for (const match of text.matchAll(FILE_LOCATION)) {
		const groups = match.groups!;
		locations.push({
			startIndex: match.index!,
			length: match[0].length,
			path: groups.path,
			line: Number(groups.line),
			column: groups.column === undefined ? undefined : Number(groups.column),
		});
	}
	return locations;
}
