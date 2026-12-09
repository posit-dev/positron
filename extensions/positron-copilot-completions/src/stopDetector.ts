/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Tells a language client that stopped for good from one that is restarting.
 *
 * vscode-languageclient reports the Stopped state in both cases. When it
 * restarts a crashed server it moves to Stopped and then, in the same tick, to
 * Starting. When it gives up (too many crashes, a connection that keeps
 * erroring) it stays Stopped, and a restart that fails ends in StartFailed,
 * which the caller treats the same. So a Stopped report
 * counts only if the client is still stopped once the current tick is over.
 *
 * Returns the function to call on each Stopped report. `onStoppedForGood` runs
 * at most once per tick, and only if `isStopped` is still true then.
 */
export function createStopDetector(isStopped: () => boolean, onStoppedForGood: () => void): () => void {
	let pending = false;
	return () => {
		if (pending) {
			return;
		}
		pending = true;
		setTimeout(() => {
			pending = false;
			if (isStopped()) {
				onStoppedForGood();
			}
		}, 0);
	};
}
