/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { RequestAuthenticator } from './connectAuth.js';

/** The id of the authentication provider Posit Publisher registers for Posit Connect. */
const PUBLISHER_AUTH_PROVIDER_ID = 'posit-connect';

/** The session scope Publisher sets when the access token is an OAuth token. */
const AUTH_SCHEME_BEARER = 'auth-scheme:Bearer';

/** The prefix of the scope that says how to send the access token. */
const AUTH_SCHEME_PREFIX = 'auth-scheme:';

/** The subset of `vscode.authentication.getSession` the authenticator uses; injectable for tests. */
export type GetSessionFn = (
	providerId: string,
	scopes: readonly string[],
	options: vscode.AuthenticationGetSessionOptions,
) => Thenable<vscode.AuthenticationSession | undefined>;

/** The Authorization header for a Publisher session, chosen by its `auth-scheme:` scope. */
function sessionAuthHeader(session: vscode.AuthenticationSession): string {
	const scheme = session.scopes.includes(AUTH_SCHEME_BEARER) ? 'Bearer' : 'Key';
	return `${scheme} ${session.accessToken}`;
}

/** Compares server URLs the way Publisher does: ignoring case and trailing slashes. */
function sameServerUrl(a: string, b: string): boolean {
	const canonical = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase();
	return canonical(a) === canonical(b);
}

/** The error shown when the installed Publisher cannot share a sign-in for a server. */
function publisherTooOldError(): Error {
	return new Error(vscode.l10n.t('This version of Posit Publisher cannot share its sign-in. Update the Posit Publisher extension, then connect again.'));
}

/**
 * Checks that a session is one this driver can use for the server. Publisher versions before 2.13.36
 * ignore the server scope and return sessions for every server, without an `auth-scheme:` scope; using
 * one would send another server's key, or an empty one. A session for another server is rejected too.
 */
function checkSession(serverUrl: string, session: vscode.AuthenticationSession): vscode.AuthenticationSession {
	if (!session.scopes.some(s => s.startsWith(AUTH_SCHEME_PREFIX))) {
		throw publisherTooOldError();
	}
	if (!sameServerUrl(session.account.id, serverUrl)) {
		throw new Error(vscode.l10n.t('Posit Publisher returned a sign-in for {0}, not for {1}. Check the server URL in Posit Publisher, then connect again.', session.account.id, serverUrl));
	}
	return session;
}

/**
 * Turns a rejection from the authentication API into a clear error when Publisher is missing or too
 * old; returns other errors unchanged.
 */
function mapProviderError(err: unknown): unknown {
	const detail = err instanceof Error ? err.message : String(err);
	// VS Code rejects with one of these when no extension has registered the provider. A disabled or
	// uninstalled Publisher gets the timeout, after VS Code waits for the provider to register.
	if (/No authentication provider|Timed out waiting for authentication provider/i.test(detail)) {
		return new Error(vscode.l10n.t('Posit Publisher is not available. Install or enable the Posit Publisher extension to sign in with it.'));
	}
	// Publisher versions before 2.13.36 cannot create a session for another extension.
	if (detail === 'Not supported') {
		return publisherTooOldError();
	}
	// VS Code rejects with these when the user declines the sign-in prompt or closes the account picker.
	if (detail === 'User did not consent to login.' || (err instanceof vscode.CancellationError) || detail === 'Canceled') {
		return new Error(vscode.l10n.t('Sign in with Posit Publisher was canceled.'));
	}
	return err;
}

/**
 * Authenticates with a session from Posit Publisher's `posit-connect` authentication provider. The
 * session is an API key or an OAuth access token. Publisher refreshes an expiring OAuth token when a
 * session is requested, so {@link prepare} asks for the session again before each request instead of
 * holding on to the first one.
 */
export class PublisherSessionAuthenticator implements RequestAuthenticator {
	readonly authFailureHint = vscode.l10n.t('Your Posit Connect sign-in in Posit Publisher may have expired, or your account may not have access. To sign in again, connect again.');

	/**
	 * @param _serverUrl The normalized Connect server URL, passed to Publisher as a scope.
	 * @param _session The session from the initial request.
	 * @param _getSession Requests sessions; defaults to `vscode.authentication.getSession`.
	 */
	constructor(
		private readonly _serverUrl: string,
		private _session: vscode.AuthenticationSession,
		private readonly _getSession: GetSessionFn = vscode.authentication.getSession,
	) { }

	/** Asks Publisher for the current session without prompting, which refreshes an expiring token. */
	async prepare(): Promise<void> {
		let session: vscode.AuthenticationSession | undefined;
		try {
			session = await this._getSession(PUBLISHER_AUTH_PROVIDER_ID, [this._serverUrl], { silent: true });
		} catch (err) {
			throw mapProviderError(err);
		}
		if (!session) {
			throw new Error(vscode.l10n.t('No Posit Connect sign-in for {0} was found in Posit Publisher. Connect again to sign in.', this._serverUrl));
		}
		this._session = checkSession(this._serverUrl, session);
	}

	headers(_method?: string, _path?: string, _bodyChecksum?: string): Record<string, string> {
		return { 'Authorization': sessionAuthHeader(this._session) };
	}
}

/** A Publisher session, and whether the user just signed in to get it. */
export interface PublisherSessionResult {
	readonly session: vscode.AuthenticationSession;
	/** True when the session came from an interactive sign-in, not an existing credential. */
	readonly signedIn: boolean;
}

/**
 * Gets a Publisher session for a server: silently first, so reconnecting a saved connection does not
 * prompt, then interactively, which runs Publisher's sign-in flow when it has no credential for the
 * server. With `forceNew`, skips the silent lookup and asks Publisher to sign in again, which updates
 * the existing credential in place. Rejects with a clear error when Publisher is missing or too old,
 * or when the user cancels.
 */
export async function getPublisherSession(
	serverUrl: string,
	getSession: GetSessionFn = vscode.authentication.getSession,
	forceNew = false,
): Promise<PublisherSessionResult> {
	try {
		if (!forceNew) {
			const existing = await getSession(PUBLISHER_AUTH_PROVIDER_ID, [serverUrl], { silent: true });
			if (existing) {
				return { session: checkSession(serverUrl, existing), signedIn: false };
			}
		}
		const options: vscode.AuthenticationGetSessionOptions = forceNew ? { forceNewSession: true } : { createIfNone: true };
		const created = await getSession(PUBLISHER_AUTH_PROVIDER_ID, [serverUrl], options);
		if (!created) {
			throw new Error(vscode.l10n.t('Sign in to {0} was canceled.', serverUrl));
		}
		return { session: checkSession(serverUrl, created), signedIn: true };
	} catch (err) {
		throw mapProviderError(err);
	}
}
