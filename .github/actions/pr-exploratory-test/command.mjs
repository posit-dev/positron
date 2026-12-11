/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { pathToFileURL } from 'node:url';

const MAX_FOCUS = 500;

/**
 * Parses the text after `/explore`: an optional time limit such as `20m`, an
 * optional target word (`win`, `windows`, `linux`, `web` for Positron Web, and
 * `window` as the last word or, when no time limit was taken yet, before one
 * that ends the input), then the focus text. The time limit may also follow a
 * target word. The same target named twice counts once; two different ones set `twoOses`.
 * @param {string} rest
 * @returns {{ timeLimit: string, os: 'auto' | 'linux' | 'windows' | 'web', twoOses: boolean, focus: string }}
 */
export function parseCommand(rest) {
	// Collapse CR, LF and runs of spaces so the focus fits on one output line.
	const words = String(rest ?? '').split(/\s+/).filter(Boolean);
	let timeLimit = '';
	const takeTime = () => {
		if (!timeLimit && words.length > 0 && /^[0-9]+m$/i.test(words[0])) {
			timeLimit = words.shift().toLowerCase();
		}
	};
	takeTime();
	// `window` counts only as the last word, or followed by nothing but a time limit not yet taken.
	const windowAlone = () => words.length === 1 || (!timeLimit && words.length === 2 && /^[0-9]+m$/i.test(words[1]));
	const osOf = word => {
		const w = word?.toLowerCase();
		if (w === 'win' || w === 'windows' || (w === 'window' && windowAlone())) {
			return 'windows';
		}
		return w === 'linux' || w === 'web' ? w : undefined;
	};
	const os = osOf(words[0]);
	let twoOses = false;
	if (os) {
		words.shift();
		takeTime();
		const second = osOf(words[0]);
		if (second) {
			// The same OS named twice is one OS; a different one is a conflict.
			twoOses = second !== os;
			words.shift();
			takeTime();
		}
	}
	return { timeLimit, os: os ?? 'auto', twoOses, focus: words.join(' ').slice(0, MAX_FOCUS) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { timeLimit, os, twoOses, focus } = parseCommand(process.env.REST);
	console.log(`time_limit=${timeLimit}\nos=${os}\ntwo_oses=${twoOses ? 'true' : ''}\nfocus=${focus}`);
}
