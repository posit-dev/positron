/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { KeyboardEvent, useCallback, useMemo, useRef } from 'react';

/** The keys that move focus within a list, and where each one moves it. */
const FOCUS_MOVES: Record<string, (index: number, count: number) => number> = {
	ArrowDown: (index, count) => Math.min(index + 1, count - 1),
	ArrowUp: index => Math.max(index - 1, 0),
	Home: () => 0,
	End: (_index, count) => count - 1,
};

/**
 * Moves focus between the rows of a vertical list that is one Tab stop. Down
 * and Up move to the next and previous row and stop at the ends, Home and End
 * move to the first and last row. The rows choose which of them is the Tab
 * stop through their own tabIndex.
 *
 * Returns a ref callback for each row, by index, and the list's key handler.
 * The callbacks stay the same between renders while the row count does, so
 * React does not detach and reattach each row's ref on every render.
 */
export function useListArrowKeys<T extends HTMLElement>(rowCount: number) {
	const rows = useRef<(T | null)[]>([]);

	const rowRefs = useMemo(() => Array.from({ length: rowCount }, (_, index) => (element: T | null) => {
		rows.current[index] = element;
	}), [rowCount]);
	const rowRef = useCallback((index: number) => rowRefs[index], [rowRefs]);

	const onKeyDown = useCallback((event: KeyboardEvent) => {
		const move = FOCUS_MOVES[event.key];
		if (!move || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
			return;
		}
		const present = rows.current.filter((row): row is T => !!row);
		const index = present.findIndex(row => row === event.target);
		if (index < 0) {
			return;
		}
		// The list handles the key, so the workbench's keybindings do not also get it.
		event.preventDefault();
		event.stopPropagation();
		present[move(index, present.length)].focus();
	}, []);

	return { rowRef, onKeyDown };
}
