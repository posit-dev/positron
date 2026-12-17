/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILanguageRuntimeMetadata } from '../../../../services/languageRuntime/common/languageRuntimeService.js';

/**
 * Parses the numbers at the start of a version, such as 4.3.3 from "4.3.3".
 */
function parseVersion(version: string): number[] | undefined {
	const match = /^\s*(?<numbers>\d+(?:\.\d+)*)/.exec(version);
	return match?.groups?.numbers.split('.').map(Number);
}

function compareVersions(a: number[], b: number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) {
			return diff;
		}
	}
	return 0;
}

/**
 * Whether two interpreters have the same major and minor language version.
 */
export function isSameMinorVersion(a: ILanguageRuntimeMetadata, b: ILanguageRuntimeMetadata): boolean {
	const va = parseVersion(a.languageVersion);
	const vb = parseVersion(b.languageVersion);
	return !!va && !!vb && va[0] === vb[0] && (va[1] ?? 0) === (vb[1] ?? 0);
}

/**
 * Recommends an interpreter to resume a session with in place of the one it
 * was suspended with: one with the same major and minor version if there is
 * one, else the nearest one that isn't older, else the newest one.
 *
 * @param saved The interpreter the session was suspended with.
 * @param candidates The interpreters of the same language.
 */
export function recommendReplacement(saved: ILanguageRuntimeMetadata, candidates: readonly ILanguageRuntimeMetadata[]): ILanguageRuntimeMetadata | undefined {
	const savedVersion = parseVersion(saved.languageVersion);
	const versioned = candidates
		.map(runtime => ({ runtime, version: parseVersion(runtime.languageVersion) }))
		.filter((c): c is { runtime: ILanguageRuntimeMetadata; version: number[] } => !!c.version)
		.sort((a, b) => compareVersions(a.version, b.version));
	if (!savedVersion || !versioned.length) {
		return candidates[0];
	}
	const sameMinor = versioned.filter(c => isSameMinorVersion(c.runtime, saved));
	const pool = sameMinor.length ? sameMinor : versioned;
	return (pool.find(c => compareVersions(c.version, savedVersion) >= 0) ?? pool[pool.length - 1]).runtime;
}
