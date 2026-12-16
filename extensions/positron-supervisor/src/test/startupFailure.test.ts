/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { AxiosError, AxiosResponse } from 'axios';
import { StartupError } from '../kcclient/api';
import { summarizeStartupFailure } from '../util';

/**
 * A failed start must reject with the supervisor's message, not the generic
 * HTTP error text, so that callers that show the rejection can show the cause.
 *
 * See https://github.com/posit-dev/positron/issues/15570.
 */
suite('summarizeStartupFailure', () => {
	const handshakeMessage = 'JEP 66 handshake failed for session r-test-0001: Timeout waiting for handshake';

	function startFailedError(startupError: StartupError): AxiosError {
		const err = new AxiosError('Request failed with status code 500');
		err.status = 500;
		// A real response also has headers, a config, and a status text,
		// which summarizeStartupFailure does not read.
		err.response = { status: 500, data: startupError } as AxiosResponse;
		return err;
	}

	test('rejects with the supervisor message when the server reports a startup error', () => {
		const failure = summarizeStartupFailure(startFailedError({
			error: { code: 'KS-17', message: handshakeMessage },
		}));

		assert.deepStrictEqual(
			{ message: failure.message, exitCode: failure.exitCode, errorMessage: (failure.error as Error).message },
			{ message: handshakeMessage, exitCode: 0, errorMessage: handshakeMessage });
	});

	test('includes the kernel output and exit code in the startup error', () => {
		const failure = summarizeStartupFailure(startFailedError({
			exit_code: 1,
			output: 'Error: R_HOME is not set',
			error: { code: 'KS-17', message: handshakeMessage },
		}));

		const expected = `${handshakeMessage}\nError: R_HOME is not set`;
		assert.deepStrictEqual(
			{ message: failure.message, exitCode: failure.exitCode, errorMessage: (failure.error as Error).message },
			{ message: expected, exitCode: 1, errorMessage: expected });
	});

	test('rejects with the original error when the failure is on the client side', () => {
		const err = new Error('Timed out waiting for session r-test-0001 to be established after 15000ms');

		const failure = summarizeStartupFailure(err);

		assert.deepStrictEqual(
			{ message: failure.message, exitCode: failure.exitCode, sameError: failure.error === err },
			{ message: err.message, exitCode: 0, sameError: true });
	});
});
