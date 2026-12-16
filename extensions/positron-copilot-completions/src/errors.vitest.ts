/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { errorMessage, isCancellation } from './errors.js';

/** An error as it arrives from the workbench: a plain Error with the original name. */
function remoteError(name: string, message: string): Error {
	const error = new Error(message);
	error.name = name;
	return error;
}

describe('isCancellation', () => {
	it.each([
		['vscode.CancellationError', remoteError('Canceled', 'Canceled')],
		['declined "wants to sign in" prompt', new Error('User did not consent to login.')],
		['cancelled GitHub login flow', new Error('Cancelled')],
		['cancelled GitHub login by the user', new Error('User Cancelled')],
	])('treats a %s as a cancellation', (_label, err) => {
		expect(isCancellation(err)).toBe(true);
	});

	it.each([
		['network failure', new Error('getaddrinfo ENOTFOUND github.com')],
		['missing provider', new Error(`No authentication provider 'github' is currently registered.`)],
		['non-Error value', 'Cancelled'],
		['undefined', undefined],
	])('does not treat a %s as a cancellation', (_label, err) => {
		expect(isCancellation(err)).toBe(false);
	});
});

describe('errorMessage', () => {
	it('drops the "Error:" prefix of Error values and stringifies anything else', () => {
		expect([errorMessage(new Error('boom')), errorMessage('plain'), errorMessage(42)]).toEqual(['boom', 'plain', '42']);
	});
});
