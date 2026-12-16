/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** The name and message of `vscode.CancellationError`. */
const CANCELED = 'Canceled';

/**
 * Messages of the errors a sign-in through the Accounts menu fails with when
 * the user backs out rather than something going wrong.
 */
const CANCELLATION_MESSAGES: ReadonlySet<string> = new Set([
	CANCELED,
	// The GitHub authentication provider, when its login flow is cancelled.
	'Cancelled',
	'User Cancelled',
	// The workbench, when the user declines the "wants to sign in" prompt.
	'User did not consent to login.',
]);

/** Whether an error means the user cancelled, so it shouldn't be reported as a failure. */
export function isCancellation(err: unknown): boolean {
	return err instanceof Error && (err.name === CANCELED || CANCELLATION_MESSAGES.has(err.message));
}

/** An error's message without the `Error:` prefix that `String(err)` adds. */
export function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
