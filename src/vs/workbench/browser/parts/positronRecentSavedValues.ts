/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Remembers the values this window saved to a storage key a moment ago.
 *
 * Profile storage is shared by all windows. The main process tells every window about each
 * change, including the window that made it, and it does so a little late. When this window
 * saves twice in a row, the news of its first save can arrive after the second save. A listener
 * that treats that news as another window's change would undo the second save. This class lets
 * the listener tell that the value is one of its own.
 */
export class PositronRecentSavedValues {
	private _saved: { value: string; time: number }[] = [];

	/**
	 * @param _maxAgeMs How long a saved value counts as recent, in milliseconds. The news of a
	 * save arrives within a few hundred milliseconds.
	 * @param _now Gets the current time, in milliseconds.
	 */
	constructor(
		private readonly _maxAgeMs = 2000,
		private readonly _now: () => number = Date.now,
	) { }

	/** Records a value this window just saved. */
	add(value: string): void {
		this._saved = [...this.recent(), { value, time: this._now() }];
	}

	/** Whether this window saved the value a moment ago. */
	has(value: string): boolean {
		return this.recent().some(saved => saved.value === value);
	}

	private recent(): { value: string; time: number }[] {
		const oldest = this._now() - this._maxAgeMs;
		return this._saved.filter(saved => saved.time >= oldest);
	}
}
