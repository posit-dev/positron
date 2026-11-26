/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Tells the user when a statement is waiting for a SQL warehouse to start.
//
// A SQL warehouse stops itself after a spell of idleness, and the next statement sent to it starts it
// again and waits -- several minutes for a classic or pro warehouse. Nothing in that wait says what
// is happening: the Data Connections pane shows a spinner on the row being expanded, and a user who
// has never seen a warehouse cold-start reasonably concludes that Positron is stuck.
//
// So an operation that is still running after a couple of seconds triggers one look at the
// warehouse's state through the REST API. If the warehouse is starting (or still stopped, about to
// start), the caller is told, and it shows a notification until the operation settles. A fast
// operation never pays for the check, and a slow one against a running warehouse -- a big query --
// shows nothing.
//
// This module has no `vscode` import so it can be unit tested; databricksConnection.ts supplies the
// notification.

import { defaultHttpRequest, HttpRequest } from './databricksOAuth.js';

/** How long an operation may run before the warehouse's state is checked. */
const DEFAULT_DELAY_MS = 2_000;

/** A warehouse's display name and its state, as the SQL Warehouses API reports them. */
export interface WarehouseStatus {
	name: string;
	// One of STARTING, RUNNING, STOPPING, STOPPED, DELETING, DELETED.
	state: string;
}

/**
 * The warehouse id in a SQL warehouse's HTTP path (`/sql/1.0/warehouses/<id>`, or the older
 * `/sql/1.0/endpoints/<id>`). Undefined for any other compute -- an all-purpose cluster's path has
 * no warehouse to check.
 * @param httpPath The connection's HTTP path.
 */
export function warehouseIdFromHttpPath(httpPath: string): string | undefined {
	const match = /^\/?sql\/[^/]+\/(?:warehouses|endpoints)\/(?<id>[^/?#]+)/.exec(httpPath);
	return match?.groups?.id;
}

/**
 * Whether a warehouse in this state makes a statement wait for it to start. STOPPING counts: a
 * statement sent while it stops is held until the warehouse has stopped and started again.
 * @param state The warehouse state.
 */
export function isWarehouseStarting(state: string): boolean {
	return state === 'STARTING' || state === 'STOPPED' || state === 'STOPPING';
}

/**
 * Reads a warehouse's name and state. Undefined when the API does not answer with them -- the token
 * may not be allowed to read warehouse details -- since the notice is a courtesy, not a requirement.
 * @param host The workspace hostname, without a scheme.
 * @param warehouseId The warehouse id.
 * @param token A bearer token for the workspace.
 * @param request The HTTP client; injectable for tests.
 */
export async function fetchWarehouseStatus(
	host: string,
	warehouseId: string,
	token: string,
	request: HttpRequest = defaultHttpRequest,
): Promise<WarehouseStatus | undefined> {
	const response = await request(`https://${host}/api/2.0/sql/warehouses/${encodeURIComponent(warehouseId)}`, {
		method: 'GET',
		headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
	});
	if (response.status !== 200) {
		return undefined;
	}
	let body: { name?: unknown; state?: unknown };
	try {
		body = JSON.parse(response.body);
	} catch {
		return undefined;
	}
	if (typeof body.state !== 'string') {
		return undefined;
	}
	return { name: typeof body.name === 'string' && body.name ? body.name : warehouseId, state: body.state };
}

/**
 * Watches operations, and calls `show` when one is still running after the delay and the warehouse
 * turns out to be starting. Only one notice shows at a time: operations that pile up behind the same
 * startup all finish when it does, so the first one stands for them all.
 */
export class WarehouseStartupWatcher {
	// True while a notice is showing, so concurrent slow operations don't each add one.
	private _showing = false;

	/**
	 * @param _check Reads the warehouse's status; undefined when it cannot be read.
	 * @param _show Shows a notice for the given warehouse until `until` settles. Resolves when the
	 * notice is gone.
	 * @param _delayMs How long an operation may run before the warehouse is checked.
	 */
	constructor(
		private readonly _check: () => Promise<WarehouseStatus | undefined>,
		private readonly _show: (status: WarehouseStatus, until: Promise<void>) => Promise<void>,
		private readonly _delayMs = DEFAULT_DELAY_MS,
	) { }

	/**
	 * Watches one operation. Returns at once; the operation's own result is untouched.
	 * @param work The operation.
	 */
	watch(work: Promise<unknown>): void {
		let settled = false;
		const done = work.then(() => { settled = true; }, () => { settled = true; });

		const timer = setTimeout(async () => {
			if (settled || this._showing) {
				return;
			}
			let status: WarehouseStatus | undefined;
			try {
				status = await this._check();
			} catch {
				// A failed check only means no notice.
				return;
			}
			// The operation may have finished while the check ran.
			if (settled || this._showing || !status || !isWarehouseStarting(status.state)) {
				return;
			}
			this._showing = true;
			try {
				await this._show(status, done);
			} finally {
				this._showing = false;
			}
		}, this._delayMs);

		void done.then(() => clearTimeout(timer));
	}
}
