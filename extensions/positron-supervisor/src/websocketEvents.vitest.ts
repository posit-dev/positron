/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Buffer } from 'buffer';
import { describeWebSocketClose, describeWebSocketError } from './websocketEvents';

/**
 * Mimics the `ws` event classes, which expose their fields as getters on the
 * prototype. `JSON.stringify` on these objects gives `{}`.
 */
class FakeErrorEvent {
	constructor(private readonly _message: string, private readonly _error?: unknown) { }
	get message() { return this._message; }
	get error() { return this._error; }
}

class FakeCloseEvent {
	constructor(private readonly _code: number, private readonly _reason: string | Buffer) { }
	get code() { return this._code; }
	get reason() { return this._reason; }
}

describe('describeWebSocketError', () => {
	it('uses the message of the event', () => {
		expect(describeWebSocketError(new FakeErrorEvent('Max payload size exceeded')))
			.toBe('Max payload size exceeded');
	});

	it('uses the message of the inner error when the event has no message', () => {
		expect(describeWebSocketError(new FakeErrorEvent('', new Error('socket hang up'))))
			.toBe('socket hang up');
	});

	it('uses a plain Error', () => {
		expect(describeWebSocketError(new Error('ECONNREFUSED'))).toBe('ECONNREFUSED');
	});

	it('falls back when there is no message', () => {
		expect(describeWebSocketError(new FakeErrorEvent(''))).toBe('unknown error');
		expect(describeWebSocketError(undefined)).toBe('unknown error');
	});
});

describe('describeWebSocketClose', () => {
	it('includes the code and the reason', () => {
		expect(describeWebSocketClose(new FakeCloseEvent(1009, 'Max payload size exceeded')))
			.toBe('code 1009: Max payload size exceeded');
	});

	it('converts a Buffer reason to text', () => {
		expect(describeWebSocketClose(new FakeCloseEvent(1011, Buffer.from('internal error'))))
			.toBe('code 1011: internal error');
	});

	it('includes only the code when there is no reason', () => {
		expect(describeWebSocketClose(new FakeCloseEvent(1006, ''))).toBe('code 1006');
	});

	it('falls back when there is no code', () => {
		expect(describeWebSocketClose(undefined)).toBe('no close code');
	});
});
