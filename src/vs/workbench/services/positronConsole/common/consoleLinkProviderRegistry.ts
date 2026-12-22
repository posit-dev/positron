/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';

/**
 * Lines longer than this are never sent to console link providers. Long lines are usually
 * data (minified JSON, wide tables), not locations, and the limit bounds the size of each
 * request and the time a provider's pattern matching can take on one line.
 */
export const MAX_CONSOLE_LINK_LINE_LENGTH = 4096;

/**
 * The line a console link provider is asked about.
 */
export interface IConsoleLinkContext {
	readonly sessionId: string;
	readonly languageId: string;
	/** The line's text, without ANSI escapes. */
	readonly line: string;
}

/**
 * A link in a console line. `startIndex` and `length` count UTF-16 code units in the
 * line's text; `line` and `column` are 1-based positions in `target`.
 */
export interface IConsoleLink {
	readonly startIndex: number;
	readonly length: number;
	readonly target: URI;
	readonly line?: number;
	readonly column?: number;
	readonly tooltip?: string;
}

/**
 * Returns the links in a console line.
 */
export type ConsoleLinkProviderFn = (context: IConsoleLinkContext, token: CancellationToken) => Promise<readonly IConsoleLink[]>;

interface IRegisteredProvider {
	readonly languageId: string;
	readonly provide: ConsoleLinkProviderFn;
}

/**
 * Clamps links to the line, drops invalid ones, and removes overlaps. When two links
 * overlap, the one that starts first wins; at the same start, the longer one wins.
 *
 * @param lineLength The length of the line's text.
 * @param links The links a provider returned.
 * @returns The links, sorted by start and not overlapping.
 */
export function normalizeConsoleLinks(lineLength: number, links: readonly IConsoleLink[]): readonly IConsoleLink[] {
	const valid = links
		.filter(link => Number.isInteger(link.startIndex) && Number.isInteger(link.length) && link.startIndex >= 0 && link.length > 0 && link.startIndex < lineLength)
		.map(link => ({ ...link, length: Math.min(link.length, lineLength - link.startIndex) }))
		.sort((a, b) => a.startIndex - b.startIndex || b.length - a.length);

	const result: IConsoleLink[] = [];
	let end = 0;
	for (const link of valid) {
		if (link.startIndex >= end) {
			result.push(link);
			end = link.startIndex + link.length;
		}
	}
	return result;
}

/**
 * Holds the console link providers that extensions register, and resolves the links in a
 * console line with them.
 */
export class ConsoleLinkProviderRegistry extends Disposable {
	private readonly _providers = new Set<IRegisteredProvider>();

	private readonly _version = observableValue<number>(this, 0);

	/**
	 * Changes each time a provider is registered or removed. Links resolved before a change
	 * may be out of date.
	 */
	readonly version: IObservable<number> = this._version;

	/**
	 * Registers a provider for a runtime language.
	 *
	 * @param languageId The runtime language id, for example `r`.
	 * @param provide The provider.
	 * @returns A disposable that removes the provider.
	 */
	register(languageId: string, provide: ConsoleLinkProviderFn): IDisposable {
		const entry: IRegisteredProvider = { languageId, provide };
		this._providers.add(entry);
		this._changed();
		return toDisposable(() => {
			if (this._providers.delete(entry)) {
				this._changed();
			}
		});
	}

	/**
	 * Whether any provider is registered for a runtime language.
	 */
	hasProvider(languageId: string): boolean {
		for (const entry of this._providers) {
			if (entry.languageId === languageId) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Resolves the links in a console line with every provider for its language.
	 * A provider that fails contributes no links.
	 */
	async resolve(context: IConsoleLinkContext, token: CancellationToken): Promise<readonly IConsoleLink[]> {
		const providers = [...this._providers].filter(entry => entry.languageId === context.languageId);
		if (!providers.length || !context.line.length || context.line.length > MAX_CONSOLE_LINK_LINE_LENGTH) {
			return [];
		}

		const settled = await Promise.allSettled(providers.map(entry => entry.provide(context, token)));
		const links = settled.flatMap(outcome => outcome.status === 'fulfilled' ? outcome.value : []);
		return normalizeConsoleLinks(context.line.length, links);
	}

	private _changed(): void {
		this._version.set(this._version.get() + 1, undefined);
	}
}
