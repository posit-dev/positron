/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './outputRun.css';

// React.
import { CSSProperties, FocusEvent, MouseEvent, useEffect, useRef } from 'react';

// Other dependencies.
import { localize } from '../../../nls.js';
import { URI } from '../../../base/common/uri.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import * as platform from '../../../base/common/platform.js';
import { toLocalResource } from '../../../base/common/resources.js';
import { ANSIFormat, ANSIOutputRun } from '../../../base/common/ansiOutput.js';
import { ansiCSSPropertiesToCamelCase, computeAnsiStyles, resolveAnsiColor } from '../../../base/common/ansiStyles.js';
import { OutputRunWithLinks } from '../../contrib/positronConsole/browser/components/outputRunWithLinks.js';
import { usePositronReactServicesContext } from '../../../base/browser/positronReactRendererContext.js';

/**
 * Constants.
 */
const numberRegex = /^\d+$/;
const fileURLThatNeedsASlash = /^(file:\/\/)([a-zA-Z]:)/;
const fileURLWithLine = /^(file:\/\/\/.+):(\d+)$/;
const fileURLWithLineAndColumn = /^(file:\/\/\/.+):(\d+):(\d+)$/;

/**
 * Computes the CSS properties for an output run's format.
 * @param format The format, or undefined for none.
 * @returns The CSS properties.
 */
export function computeOutputRunStyle(format: ANSIFormat | undefined): CSSProperties {
	if (!format) {
		return {};
	}
	const css: CSSProperties = {};

	// Apply styles.
	if (format.styles) {
		Object.assign(css, ansiCSSPropertiesToCamelCase(computeAnsiStyles(format.styles)));
	}

	// Apply foreground color.
	if (format.foregroundColor) {
		css.color = resolveAnsiColor(format.foregroundColor);
	}

	// Apply background color.
	if (format.backgroundColor) {
		css.background = resolveAnsiColor(format.backgroundColor);
	}

	return css;
}

// OutputRunProps interface.
export interface OutputRunProps {
	readonly outputRun: ANSIOutputRun;
}

/**
 * OutputRun component.
 * @param props A OutputRunProps that contains the component properties.
 * @returns The rendered component.
 */
export const OutputRun = (props: OutputRunProps) => {
	// Context hooks.
	const services = usePositronReactServicesContext();

	// Show the hyperlink's tooltip, if it has one, as a hover.
	const hyperlinkRef = useRef<HTMLAnchorElement>(null);
	const focusHoverRef = useRef<IDisposable | undefined>(undefined);
	const tooltip = props.outputRun.hyperlink?.tooltip;
	useEffect(() => {
		if (!tooltip || !hyperlinkRef.current) {
			return;
		}
		const hover = services.hoverService.setupDelayedHover(hyperlinkRef.current, { content: tooltip });
		return () => {
			hover.dispose();
			hideFocusHover();
		};
	}, [services.hoverService, tooltip]);

	// The hover service hides a hover when the mouse moves away, but not when focus does, so
	// the hover that focus shows is hidden here.
	const showFocusHover = (e: FocusEvent<HTMLElement>) => {
		if (tooltip) {
			focusHoverRef.current = services.hoverService.showDelayedHover({ content: tooltip, target: e.currentTarget }, {});
		}
	};
	const hideFocusHover = () => {
		focusHoverRef.current?.dispose();
		focusHoverRef.current = undefined;
	};

	/**
	 * Builds the hyperlink URL for the output run.
	 * @returns The hyperlink URL for the output run. Returns undefined if the output run's
	 * hyperlink is undefined.
	 */
	const buildHyperlinkURL = () => {
		if (!props.outputRun.hyperlink) {
			return undefined;
		}

		let url = props.outputRun.hyperlink.url;
		let uri: URI;
		try {
			uri = URI.parse(url);
		} catch (e) {
			console.error('Failed to parse URL:', e);
			return url;
		}

		if (uri.scheme !== Schemas.file) {
			return url;
		}

		// anticipate file URLs produced by, e.g., some versions of the cli R package
		// BEFORE example:
		// file://D:\\Users\\jenny\\source\\repos\\glue\\tests\\testthat\\test-glue.R
		// AFTER example:
		// file:///D:/Users/jenny/source/repos/glue/tests/testthat/test-glue.R
		if (platform.isWindows) {
			url = url
				.replace(/\\/g, '/')
				.replace(fileURLThatNeedsASlash, '$1/$2');
		}

		// For web environments, we need to rewrite file URLs
		// BEFORE example:
		// file:///Users/jenny/rrr/positron-learning/testfun/DESCRIPTION
		// AFTER example:
		// vscode-remote://localhost:8080/Users/jenny/rrr/positron-learning/testfun/DESCRIPTION
		if (platform.isWeb) {
			uri = toLocalResource(
				uri,
				services.workbenchEnvironmentService.remoteAuthority,
				services.pathService.defaultUriScheme
			);
			url = uri.toString();
		}

		// Get the line parameter. If it's not present, return the URL.
		const line = props.outputRun.hyperlink.params?.get('line') || undefined;
		if (!line) {
			// See if the URL has line / column information in :line:col format.
			{
				const match = url.match(fileURLWithLineAndColumn);
				if (match && match.length === 4) {
					return `${match[1]}#${match[2]},${match[3]}`;
				}
			}

			// See if the URL has line information in :line format.
			{
				const match = url.match(fileURLWithLine);
				if (match && match.length === 3) {
					return `${match[1]}#${match[2]},1`;
				}
			}

			// Just return the URL without line / column information.
			return url;
		}
		const lineMatch = line.match(numberRegex);
		if (!lineMatch) {
			return url;
		}

		// Append the line number to the URL.
		url += `#${lineMatch[0]}`;

		// Get the column parameter. If it's not present, return the URL.
		const col = props.outputRun.hyperlink.params?.get('col') || undefined;
		if (!col) {
			return url;
		}
		const colMatch = col.match(numberRegex);
		if (!colMatch) {
			return url;
		}

		// Append the column number to the URL.
		url += `,${colMatch[0]}`;

		// Return the URL.
		return url;
	};

	/**
	 * Hyperlink click handler.
	 * @param e A MouseEvent<HTMLElement> that describes a user interaction with the mouse.
	 */
	const hyperlinkClickHandler = (e: MouseEvent<HTMLElement>) => {
		// Consume the event.
		e.preventDefault();
		e.stopPropagation();

		// A drag that selects the link's text ends with a click. Keep the selection and do not
		// open the link.
		const anchor = e.currentTarget;
		const selection = anchor.ownerDocument.getSelection();
		if (selection && !selection.isCollapsed) {
			for (let i = 0; i < selection.rangeCount; i++) {
				if (selection.getRangeAt(i).intersectsNode(anchor)) {
					return;
				}
			}
		}

		// Build the hyperlink URL. If there is one, open it.
		const url = buildHyperlinkURL();
		if (url) {
			services.openerService.open(url);
		} else {
			// Can't happen.
			services.notificationService.error(localize(
				'positron.unableToOpenHyperlink',
				"The hyperlink could not be opened."
			));
		}
	};

	// Render.
	if (!props.outputRun.hyperlink) {
		// No OSC 8 hyperlink. Do a cheap scan for http.
		if (props.outputRun.text.indexOf('http') === -1) {
			// There's no link in this text; we can render it directly.
			return (
				<span className='output-run' style={computeOutputRunStyle(props.outputRun.format)}>
					{props.outputRun.text}
				</span>
			);
		} else {
			// Use a component that scans for hyperlink(s). This is a little
			// more expensive (currently uses a regex), so we only do it if the
			// text contains http.
			return (
				<span className='output-run' style={computeOutputRunStyle(props.outputRun.format)}>
					<OutputRunWithLinks text={props.outputRun.text} />
				</span>
			);
		}
	} else {
		return (
			<a
				ref={hyperlinkRef}
				aria-description={tooltip}
				className={props.outputRun.hyperlink.keepsTextStyle ? 'output-run-hyperlink output-run-hyperlink-subtle' : 'output-run-hyperlink'}
				// A drag selects the link's text instead of dragging the link.
				draggable={false}
				href='#'
				onBlur={hideFocusHover}
				onClick={hyperlinkClickHandler}
				onFocus={showFocusHover}
			>
				<span className='output-run' style={computeOutputRunStyle(props.outputRun.format)}>
					{props.outputRun.text}
				</span>
			</a>
		);
	}
};
