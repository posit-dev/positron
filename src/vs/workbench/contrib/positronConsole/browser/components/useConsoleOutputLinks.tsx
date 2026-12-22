/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { useEffect, useRef, useState } from 'react';

// Other dependencies.
import { ANSIOutputLine } from '../../../../../base/common/ansiOutput.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { useObservedValue } from '../../../../../base/browser/useObservedValue.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { IOutputLineLink } from '../../../../browser/positronAnsiRenderer/outputLineLinks.js';
import { IConsoleLink } from '../../../../services/positronConsole/common/consoleLinkProviderRegistry.js';
import { detectHyperlinks } from '../../common/linkDetector.js';

/**
 * The session that wrote a set of console output lines.
 */
export interface ConsoleLinkSource {
	readonly sessionId: string;
	readonly languageId: string;
}

/**
 * The links for a set of console output lines, and the handler that resolves them.
 */
export interface IConsoleOutputLinks {
	/** The links for each line, keyed by line id. */
	readonly linksByLineId: ReadonlyMap<string, readonly IOutputLineLink[]>;

	/** Resolves the links in a line when the mouse enters it or moves over it. Undefined when links are off. */
	readonly onMouseOverLine: ((outputLine: ANSIOutputLine) => void) | undefined;

	/** Tracks the mouse leaving a line. Undefined when links are off. */
	readonly onMouseLeaveLine: ((outputLine: ANSIOutputLine) => void) | undefined;
}

/**
 * The links resolved for a line, with the text they were resolved for.
 */
interface IResolvedLine {
	readonly text: string;
	readonly links: readonly IOutputLineLink[];
}

/**
 * The resolved lines, with the provider version they were resolved under.
 */
interface IResolvedLines {
	readonly version: number;
	readonly lines: ReadonlyMap<string, IResolvedLine>;
}

const NO_LINKS: ReadonlyMap<string, readonly IOutputLineLink[]> = new Map();

function lineText(outputLine: ANSIOutputLine): string {
	return outputLine.outputRuns.map(run => run.text).join('');
}

/**
 * Converts a URI to a URL string that parses back to the same URI and that a browser can open.
 * URI.toString() also encodes the delimiters in the query and fragment, such as `=` and `&`,
 * which a web server then does not see as delimiters.
 */
function toOpenableUrl(uri: URI): string {
	const query = uri.query && `?${encodeURI(uri.query).replace(/#/g, '%23')}`;
	const fragment = uri.fragment && `#${encodeURI(uri.fragment)}`;
	return `${uri.with({ query: '', fragment: '' }).toString()}${query}${fragment}`;
}

/**
 * Converts a provider's link to an output line link. The line and column replace the URI
 * fragment (`#line,col`), which the opener reads as an editor selection for editor targets
 * of any scheme, including remote ones.
 */
function toOutputLineLink(link: IConsoleLink): IOutputLineLink {
	const target = link.line === undefined
		? link.target
		: link.target.with({ fragment: link.column === undefined ? `${link.line}` : `${link.line},${link.column}` });
	return {
		startIndex: link.startIndex,
		length: link.length,
		url: toOpenableUrl(target),
		tooltip: link.tooltip,
	};
}

/**
 * Removes the links that overlap a URL the console detects on its own, so that a provider
 * cannot cut a detected URL short.
 */
function withoutDetectedUrls(text: string, links: readonly IConsoleLink[]): readonly IConsoleLink[] {
	const urls = detectHyperlinks(text);
	if (!urls.length) {
		return links;
	}
	return links.filter(link => urls.every(url =>
		link.startIndex + link.length <= url.index || url.index + url.text.length <= link.startIndex
	));
}

/**
 * Resolves the links that extensions provide for console output lines. Like the terminal's
 * link providers, a line is resolved only when the mouse enters it.
 *
 * Output lines can change in place (for example, a progress bar rewritten with `\r`), so each
 * result is kept with the text it was resolved for and used only while the line still has
 * that text. When the text of the line under the mouse changes, the line is resolved again.
 *
 * @param outputLines The output lines.
 * @param linkSource The session that wrote the lines, or undefined to resolve no links.
 * @returns The links for each line, and the handler that resolves a line's links.
 */
export function useConsoleOutputLinks(
	outputLines: readonly ANSIOutputLine[],
	linkSource: ConsoleLinkSource | undefined
): IConsoleOutputLinks {
	const services = usePositronReactServicesContext();
	const registry = services.positronConsoleService.consoleLinkProviders;

	// The provider version. Links resolved under an older version are not shown.
	const version = useObservedValue(linkSource ? registry.version : undefined, 0);

	const [resolved, setResolved] = useState<IResolvedLines>(() => ({ version, lines: new Map() }));

	// The text of each line's latest request, keyed by line id. A response for older text is
	// dropped, so an older response that arrives late cannot replace a newer one.
	const pendingRef = useRef(new Map<string, string>());

	// Cancels requests in flight on unmount and when providers change.
	const ctsRef = useRef<CancellationTokenSource | undefined>(undefined);
	useEffect(() => {
		const cts = new CancellationTokenSource();
		ctsRef.current = cts;
		const pending = pendingRef.current;
		return () => {
			cts.dispose(true);
			pending.clear();
		};
	}, [version]);

	// The id of the line under the mouse.
	const hoveredLineIdRef = useRef<string | undefined>(undefined);

	const current = resolved.version === version ? resolved.lines : undefined;

	const resolveLine = linkSource && ((outputLine: ANSIOutputLine) => {
		const cts = ctsRef.current;
		if (!cts || !registry.hasProvider(linkSource.languageId)) {
			return;
		}
		const text = lineText(outputLine);
		if (current?.get(outputLine.id)?.text === text || pendingRef.current.get(outputLine.id) === text) {
			return;
		}

		const pending = pendingRef.current;
		pending.set(outputLine.id, text);
		const requestVersion = version;
		registry.resolve({ sessionId: linkSource.sessionId, languageId: linkSource.languageId, line: text }, cts.token).then(links => {
			if (cts.token.isCancellationRequested || pending.get(outputLine.id) !== text) {
				return;
			}
			pending.delete(outputLine.id);
			setResolved(previous => {
				const lines = new Map(previous.version === requestVersion ? previous.lines : undefined);
				lines.set(outputLine.id, { text, links: withoutDetectedUrls(text, links).map(toOutputLineLink) });
				return { version: requestVersion, lines };
			});
		}, error => {
			if (pending.get(outputLine.id) === text) {
				pending.delete(outputLine.id);
			}
			services.logService.error('Failed to resolve console links.', error);
		});
	});

	// The mouse does not enter a line again when its text changes under the mouse, so resolve
	// the hovered line after each render. resolveLine does nothing while the text is the same.
	useEffect(() => {
		const hoveredLineId = hoveredLineIdRef.current;
		if (!resolveLine || hoveredLineId === undefined) {
			return;
		}
		const hoveredLine = outputLines.find(outputLine => outputLine.id === hoveredLineId);
		if (hoveredLine) {
			resolveLine(hoveredLine);
		}
	});

	if (!resolveLine) {
		return { linksByLineId: NO_LINKS, onMouseOverLine: undefined, onMouseLeaveLine: undefined };
	}

	const onMouseOverLine = (outputLine: ANSIOutputLine) => {
		hoveredLineIdRef.current = outputLine.id;
		resolveLine(outputLine);
	};
	const onMouseLeaveLine = (outputLine: ANSIOutputLine) => {
		if (hoveredLineIdRef.current === outputLine.id) {
			hoveredLineIdRef.current = undefined;
		}
	};

	if (!current?.size) {
		return { linksByLineId: NO_LINKS, onMouseOverLine, onMouseLeaveLine };
	}
	const linksByLineId = new Map<string, readonly IOutputLineLink[]>();
	for (const outputLine of outputLines) {
		const line = current.get(outputLine.id);
		if (line?.links.length && line.text === lineText(outputLine)) {
			linksByLineId.set(outputLine.id, line.links);
		}
	}
	return { linksByLineId: linksByLineId.size ? linksByLineId : NO_LINKS, onMouseOverLine, onMouseLeaveLine };
}
