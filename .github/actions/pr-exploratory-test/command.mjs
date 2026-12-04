/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { pathToFileURL } from 'node:url';

const MAX_FOCUS = 500;

/**
 * Parses the text after `/explore`: an optional time limit such as `20m`, an
 * optional OS word (`win`, `windows`, `linux`, and `window` as the last word),
 * then the focus text.
 * @param {string} rest
 * @returns {{ timeLimit: string, os: 'auto' | 'linux' | 'windows', twoOses: boolean, focus: string }}
 */
export function parseCommand(rest) {
	// Collapse CR, LF and runs of spaces so the focus fits on one output line.
	const words = String(rest ?? '').split(/\s+/).filter(Boolean);
	const last = words.length - 1;
	let timeLimit = '';
	if (words.length > 0 && /^[0-9]+m$/i.test(words[0])) {
		timeLimit = words.shift().toLowerCase();
	}
	// `window` counts only as the last word of the whole input.
	const osOf = (word, index) => {
		const w = word?.toLowerCase();
		if (w === 'win' || w === 'windows' || (w === 'window' && index === last)) {
			return 'windows';
		}
		return w === 'linux' ? 'linux' : undefined;
	};
	const offset = last + 1 - words.length;
	const os = osOf(words[0], offset);
	let twoOses = false;
	if (os) {
		words.shift();
		if (osOf(words[0], offset + 1)) {
			twoOses = true;
			words.shift();
		}
	}
	return { timeLimit, os: os ?? 'auto', twoOses, focus: words.join(' ').slice(0, MAX_FOCUS) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { timeLimit, os, twoOses, focus } = parseCommand(process.env.REST);
	console.log(`time_limit=${timeLimit}\nos=${os}\ntwo_oses=${twoOses ? 'true' : ''}\nfocus=${focus}`);
}
