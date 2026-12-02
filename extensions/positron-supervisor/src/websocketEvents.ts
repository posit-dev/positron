/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// This module intentionally does not import 'vscode', so that it can be unit
// tested with Vitest.

/**
 * The fields of a `ws` ErrorEvent that we use. The `ws` event classes expose
 * these as getters on the prototype, so `JSON.stringify` on an event gives
 * `{}`; read the fields directly instead.
 */
interface WebSocketErrorLike {
	readonly message?: unknown;
	readonly error?: unknown;
}

/**
 * The fields of a `ws` CloseEvent that we use.
 */
interface WebSocketCloseLike {
	readonly code?: unknown;
	readonly reason?: unknown;
}

/**
 * Describes a websocket error event as human-readable text.
 *
 * @param err The error event (or Error) from the websocket's `onerror` handler.
 * @returns The error message, or 'unknown error' if the event has no message.
 */
export function describeWebSocketError(err: unknown): string {
	if (err && typeof err === 'object') {
		const evt = err as WebSocketErrorLike;
		if (typeof evt.message === 'string' && evt.message) {
			return evt.message;
		}
		if (evt.error instanceof Error && evt.error.message) {
			return evt.error.message;
		}
	} else if (typeof err === 'string' && err) {
		return err;
	}
	return 'unknown error';
}

/**
 * Describes a websocket close event as human-readable text, for example
 * `code 1009: Max payload size exceeded`.
 *
 * @param evt The close event from the websocket's `onclose` handler.
 * @returns The close code and, if present, the close reason.
 */
export function describeWebSocketClose(evt: unknown): string {
	if (!evt || typeof evt !== 'object') {
		return 'no close code';
	}
	const close = evt as WebSocketCloseLike;
	// The reason can be a string or a Buffer, depending on the source.
	const reason = close.reason === undefined || close.reason === null ?
		'' : String(close.reason).trim();
	const code = typeof close.code === 'number' ? `code ${close.code}` : 'no close code';
	return reason ? `${code}: ${reason}` : code;
}
