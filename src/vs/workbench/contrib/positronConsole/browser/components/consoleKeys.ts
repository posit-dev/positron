/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The parts of a keydown event that decide whether the key drives to the console input.
 */
interface ConsoleKeyEvent {
	readonly key: string;
	readonly ctrlKey: boolean;
	readonly metaKey: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
}

/**
 * The KeyboardEvent.key values of the modifier keys in the UI Events spec, plus 'OS', which
 * Firefox before version 118 reports for the Windows or Super key.
 */
const modifierKeys = new Set([
	'Alt',
	'AltGraph',
	'CapsLock',
	'Control',
	'Fn',
	'FnLock',
	'Hyper',
	'Meta',
	'NumLock',
	'OS',
	'ScrollLock',
	'Shift',
	'Super',
	'Symbol',
	'SymbolLock',
]);

/**
 * Determines whether a keydown in the console drives to the console input. A key that drives to
 * the input scrolls the console to the bottom and focuses the input, so the user can type there.
 *
 * @param e The keydown event.
 * @returns true if the key drives to the input; otherwise, false.
 */
export function drivesKeyToInput(e: ConsoleKeyEvent): boolean {
	// A modifier key pressed alone types nothing. It is often the first key of a shortcut, for
	// example Shift+Cmd+4 for a screenshot on macOS, so it must not scroll the console (#17657).
	if (modifierKeys.has(e.key)) {
		return false;
	}

	// Shift is allowed, because it types capitals and symbols. Any other modifier makes the key
	// a shortcut.
	return !e.ctrlKey && !e.metaKey && !e.altKey;
}
