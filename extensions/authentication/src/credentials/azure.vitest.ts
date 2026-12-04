/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	AzureTokenError,
	AzureTokenTransport,
	DelegatedAzureTokenClient,
	isDelegatedAzureTokenAvailable,
	isSupportedWorkbenchVersion,
	parseDelegatedTokenResponse,
} from './azure';

const RESOURCE = 'https://ossrdbms-aad.database.windows.net';
const NOW = Date.parse('2026-11-23T12:00:00Z');
// Workbench percent-encodes the expiry in the cookie's second field.
const COOKIE_EXPIRY = 'Mon%2C%2023%20Nov%202026%2013%3A00%3A00%20GMT';

// The `result: false` details Workbench sends when it cannot serve delegated tokens for the session
// (`handleGetDelegatedAzureToken` in Workbench's `TokenStore.cpp`).
const NOT_ENTRA_BODY = { result: false, detail: 'Workbench is not configured to use Entra ID for sign-in.' };
const NO_OFFLINE_ACCESS_BODY = {
	result: false,
	detail: 'Workbench is not configured to request Entra ID tokens with the \'offline_access\' scope during sign-in, so delegated tokens are not available. You will need to contact an administrator to remedy this.',
};

/** A transport that answers each request with the next queued response and records the requests. */
function fakeTransport(...responses: Array<{ status: number; body: unknown } | Error>) {
	const requests: Array<{ url: string; headers: Record<string, string>; body: string; method: string }> = [];
	const transport: AzureTokenTransport = async (url, init) => {
		requests.push({ url, headers: init.headers, body: init.body, method: init.method });
		const next = responses.shift();
		if (!next) {
			throw new Error('unexpected request');
		}
		if (next instanceof Error) {
			throw next;
		}
		return { status: next.status, text: async () => typeof next.body === 'string' ? next.body : JSON.stringify(next.body) };
	};
	return { transport, requests };
}

function tokenBody(accessToken: string, expiresIn = 3600) {
	return { status: 200, body: { token: { access_token: accessToken, token_type: 'Bearer', expires_in: expiresIn } } };
}

function createClient(options: {
	transport: AzureTokenTransport;
	env?: NodeJS.ProcessEnv;
	files?: Record<string, string>;
	now?: () => number;
}) {
	return new DelegatedAzureTokenClient({
		refreshBufferMs: 60_000,
		env: options.env ?? {
			RS_SERVER_ADDRESS: 'http://127.0.0.1:8787/',
			PWB_SESSION_RUNTIME_DIR: '/run/session',
			RS_SESSION_RPC_COOKIE: `env|${COOKIE_EXPIRY}|stale`,
		},
		readFile: async filePath => options.files?.[filePath],
		now: options.now ?? (() => NOW),
		transport: options.transport,
	});
}

/** The error a token request fails with. */
async function failureOf(request: Promise<unknown>): Promise<AzureTokenError> {
	return request.then(() => {
		throw new Error('expected the request to fail');
	}, (error: AzureTokenError) => error);
}

describe('isDelegatedAzureTokenAvailable', () => {
	it('needs the server address and a cookie source', () => {
		expect([
			isDelegatedAzureTokenAvailable({ RS_SERVER_ADDRESS: 'http://x', PWB_SESSION_RUNTIME_DIR: '/run' }),
			isDelegatedAzureTokenAvailable({ RS_SERVER_ADDRESS: 'http://x', RS_SESSION_RPC_COOKIE: 'c' }),
			isDelegatedAzureTokenAvailable({ RS_SERVER_ADDRESS: 'http://x' }),
			isDelegatedAzureTokenAvailable({ PWB_SESSION_RUNTIME_DIR: '/run' }),
		]).toEqual([true, true, false, false]);
	});
});

describe('isSupportedWorkbenchVersion', () => {
	it.each([
		['2024.12.0+467.pro1', true],
		['2024.12.1-daily+5', true],
		['2025.01.0', true],
		['2024.09.1+394.pro7', false],
		['2023.12.0', false],
		['2024.12.0-dev+123', true],
		[undefined, true],
	])('%s -> %s', (version, expected) => {
		expect(isSupportedWorkbenchVersion(version)).toBe(expected);
	});
});

describe('parseDelegatedTokenResponse', () => {
	function codeOf(status: number, body: unknown): string {
		try {
			parseDelegatedTokenResponse(status, typeof body === 'string' ? body : JSON.stringify(body), NOW);
			return 'ok';
		} catch (error) {
			return error instanceof AzureTokenError ? error.code : 'not an AzureTokenError';
		}
	}

	it('returns the token and its expiry', () => {
		expect(parseDelegatedTokenResponse(200, JSON.stringify(tokenBody('abc', 120).body), NOW))
			.toEqual({ accessToken: 'abc', expiresAt: NOW + 120_000 });
	});

	it('classifies each failure shape', () => {
		expect({
			consent: codeOf(200, { oauth2_error: { error: 'invalid_grant', error_description: 'AADSTS65001: The user or administrator has not consented' } }),
			expired: codeOf(200, { oauth2_error: { error: 'invalid_grant', error_description: 'AADSTS700082: The refresh token has expired' } }),
			notEntra: codeOf(200, NOT_ENTRA_BODY),
			noOfflineAccess: codeOf(200, NO_OFFLINE_ACCESS_BODY),
			// Other OIDC providers deny the refresh; Workbench adds a hint but it is not certain.
			accessDenied: codeOf(200, { result: false, detail: 'Are you sure Workbench is using Entra ID for sign-in?', oauth2_error: { error: 'access_denied', error_description: 'denied' } }),
			// A passing failure that mentions the refresh token must not be kept for the session.
			refreshTimeout: codeOf(200, { error: 'Failed to use refresh token: request timed out' }),
			rpcCookieExpired: codeOf(401, 'RPC cookie expired'),
			errorObject: codeOf(200, { error: { message: 'Something', description: 'broke' } }),
			resultFalse: codeOf(200, { result: false, detail: 'denied' }),
			forbidden: codeOf(403, 'Forbidden'),
			forbiddenConsent: codeOf(403, 'AADSTS65001: The user or administrator has not consented'),
			serverError: codeOf(500, 'oops'),
			missingToken: codeOf(200, { token: {} }),
		}).toEqual({
			consent: 'consent-required',
			expired: 'reauthenticate',
			notEntra: 'entra-not-configured',
			noOfflineAccess: 'offline-access-missing',
			accessDenied: 'unknown',
			refreshTimeout: 'unknown',
			rpcCookieExpired: 'unknown',
			errorObject: 'unknown',
			resultFalse: 'unknown',
			forbidden: 'unknown',
			forbiddenConsent: 'consent-required',
			serverError: 'unknown',
			missingToken: 'unknown',
		});
	});

	it('keeps the reason from a Workbench JSON-RPC error and the hint from an OAuth denial', () => {
		function messageOf(body: unknown): string {
			try {
				parseDelegatedTokenResponse(200, JSON.stringify(body), NOW);
				return 'ok';
			} catch (error) {
				return (error as Error).message;
			}
		}
		// The shape Workbench returns for a malformed request (posit-dev/posit-sdk-py#447).
		expect(messageOf({
			error: {
				code: 100,
				message: 'Error occurred while executing method',
				error: { code: 71, category: 'system', message: 'system error 71 (Protocol error)' },
				properties: { description: 'Missing or invalid RPC parameters', user: 'someone' },
			},
		})).toContain('Missing or invalid RPC parameters');
		expect(messageOf({ result: false, detail: 'Are you sure Workbench is using Entra ID for sign-in?', oauth2_error: { error: 'access_denied' } }))
			.toContain('Are you sure Workbench is using Entra ID for sign-in?');
	});
});

describe('DelegatedAzureTokenClient', () => {
	it('posts the RPC request with the cookie from the runtime directory', async () => {
		const { transport, requests } = fakeTransport(tokenBody('abc'));
		const client = createClient({ transport, files: { '/run/session/rpc_cookie': `file|${COOKIE_EXPIRY}|fresh\n` } });

		await client.getToken(RESOURCE);

		expect(requests).toEqual([{
			url: 'http://127.0.0.1:8787/delegated_azure_token',
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-RS-Session-Server-RPC-Cookie': `file|${COOKIE_EXPIRY}|fresh`,
			},
			body: JSON.stringify({ method: 'delegated_azure_token', params: [RESOURCE] }),
		}]);
	});

	it('falls back to the cookie in the environment', async () => {
		const { transport, requests } = fakeTransport(tokenBody('abc'));
		await createClient({ transport }).getToken(RESOURCE);
		expect(requests[0].headers['X-RS-Session-Server-RPC-Cookie']).toBe(`env|${COOKIE_EXPIRY}|stale`);
	});

	it('caches a token until the refresh buffer, then exchanges again', async () => {
		let now = NOW;
		const { transport, requests } = fakeTransport(tokenBody('first', 3600), tokenBody('second', 3600));
		const client = createClient({ transport, now: () => now });

		const first = await client.getToken(RESOURCE);
		now += 3600_000 - 120_000;
		const cached = await client.getToken(RESOURCE);
		now += 90_000;
		const refreshed = await client.getToken(RESOURCE);

		expect([first.accessToken, cached.accessToken, refreshed.accessToken, requests.length]).toEqual(['first', 'first', 'second', 2]);
	});

	it('shares one exchange between concurrent callers and does not cache failures', async () => {
		const { transport, requests } = fakeTransport({ status: 500, body: 'down' }, tokenBody('abc'));
		const client = createClient({ transport });

		const results = await Promise.allSettled([client.getToken(RESOURCE), client.getToken(RESOURCE)]);
		const retry = await client.getToken(RESOURCE);

		expect([results.map(result => result.status), retry.accessToken, requests.length]).toEqual([['rejected', 'rejected'], 'abc', 2]);
	});

	it.each([
		['entra-not-configured', NOT_ENTRA_BODY],
		['offline-access-missing', NO_OFFLINE_ACCESS_BODY],
	])('keeps the first %s failure for the session, for every resource', async (code, body) => {
		const { transport, requests } = fakeTransport({ status: 200, body });
		const client = createClient({ transport });

		const first = await failureOf(client.getToken(RESOURCE));
		const again = await failureOf(client.getToken(RESOURCE));
		const otherResource = await failureOf(client.getToken('https://management.azure.com'));

		expect([first.code, again === first, otherResource === first, client.sessionFailure === first, requests.length])
			.toEqual([code, true, true, true, 1]);
	});

	// Signing in again fixes a refresh token that expired or was revoked, so it must not be kept for the
	// session.
	it.each([
		'The refresh token has expired',
		'refresh token expired',
		'invalid_grant',
		'AADSTS700082: The refresh token has expired due to inactivity.',
		'The refresh token was revoked',
	])('does not keep "%s" for the session', async description => {
		const { transport, requests } = fakeTransport({ status: 200, body: { error: description } }, tokenBody('abc'));
		const client = createClient({ transport });

		const failure = await failureOf(client.getToken(RESOURCE));
		const retry = await client.getToken(RESOURCE);

		expect([failure.code, client.sessionFailure, retry.accessToken, requests.length]).toEqual(['reauthenticate', undefined, 'abc', 2]);
	});

	it('reads the cookie on every exchange', async () => {
		let now = NOW;
		const files: Record<string, string> = { '/run/session/rpc_cookie': `old|${COOKIE_EXPIRY}|x` };
		const { transport, requests } = fakeTransport(tokenBody('first', 3600), tokenBody('second', 3600));
		const client = createClient({ transport, files, now: () => now });

		await client.getToken(RESOURCE);
		files['/run/session/rpc_cookie'] = `new|${COOKIE_EXPIRY}|y`;
		now += 3600_000;
		await client.getToken(RESOURCE);

		expect(requests.map(request => request.headers['X-RS-Session-Server-RPC-Cookie'])).toEqual([`old|${COOKIE_EXPIRY}|x`, `new|${COOKIE_EXPIRY}|y`]);
	});

	it('reads the cookie again and retries once when Workbench rejects it', async () => {
		const files: Record<string, string> = { '/run/session/rpc_cookie': `old|${COOKIE_EXPIRY}|x` };
		const { transport, requests } = fakeTransport({ status: 401, body: 'Unauthorized' }, tokenBody('abc'));
		// Workbench rotates the cookie file while the first request is in flight.
		const rotating: AzureTokenTransport = async (url, init) => {
			const response = await transport(url, init);
			files['/run/session/rpc_cookie'] = `new|${COOKIE_EXPIRY}|y`;
			return response;
		};

		await createClient({ transport: rotating, files }).getToken(RESOURCE);

		expect(requests.map(request => request.headers['X-RS-Session-Server-RPC-Cookie'])).toEqual([`old|${COOKIE_EXPIRY}|x`, `new|${COOKIE_EXPIRY}|y`]);
	});

	it('reports each environment problem with its own code', async () => {
		async function codeOf(client: DelegatedAzureTokenClient): Promise<string> {
			return client.getToken(RESOURCE).then(() => 'ok', (error: AzureTokenError) => error.code);
		}
		const { transport } = fakeTransport();
		expect({
			noServer: await codeOf(createClient({ transport, env: {} })),
			tooOld: await codeOf(createClient({ transport, env: { RS_SERVER_ADDRESS: 'http://x', RSTUDIO_VERSION: '2024.09.0+1.pro1', RS_SESSION_RPC_COOKIE: 'c' } })),
			noCookie: await codeOf(createClient({ transport, env: { RS_SERVER_ADDRESS: 'http://x', PWB_SESSION_RUNTIME_DIR: '/gone' } })),
			unreachable: await codeOf(createClient({ transport: fakeTransport(new TypeError('fetch failed')).transport })),
		}).toEqual({
			noServer: 'unavailable',
			tooOld: 'workbench-too-old',
			noCookie: 'no-rpc-cookie',
			unreachable: 'unreachable',
		});
	});
});
