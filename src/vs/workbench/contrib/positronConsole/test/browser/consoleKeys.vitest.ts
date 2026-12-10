/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { drivesKeyToInput } from '../../browser/components/consoleKeys.js';

/**
 * Makes a keydown event with no modifiers held, then applies the overrides.
 */
function keyDown(key: string, modifiers: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) {
	return { key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...modifiers };
}

describe('drivesKeyToInput', () => {
	test('a character key without modifiers drives to the input', () => {
		expect(drivesKeyToInput(keyDown('a'))).toBe(true);
	});

	test('a character key with Shift drives to the input', () => {
		expect(drivesKeyToInput(keyDown('A', { shiftKey: true }))).toBe(true);
	});

	test('a character key with Cmd or Ctrl does not drive to the input', () => {
		expect(drivesKeyToInput(keyDown('4', { metaKey: true, shiftKey: true }))).toBe(false);
		expect(drivesKeyToInput(keyDown('4', { ctrlKey: true, shiftKey: true }))).toBe(false);
	});

	// A bare Shift keydown, for example the first key of Shift+Cmd+4 on macOS, must not scroll
	// the console to the bottom (#17657).
	test('a modifier key pressed alone does not drive to the input (#17657)', () => {
		expect([
			drivesKeyToInput(keyDown('Shift', { shiftKey: true })),
			drivesKeyToInput(keyDown('Control', { ctrlKey: true })),
			drivesKeyToInput(keyDown('Meta', { metaKey: true })),
			drivesKeyToInput(keyDown('Alt', { altKey: true })),
			drivesKeyToInput(keyDown('AltGraph')),
			drivesKeyToInput(keyDown('CapsLock')),
		]).toEqual([false, false, false, false, false, false]);
	});

	// Lock and function keys set no modifier flags, so only the key value tells them apart from
	// a typing key.
	test('a lock or function key pressed alone does not drive to the input', () => {
		const keys = ['Fn', 'FnLock', 'Hyper', 'NumLock', 'OS', 'ScrollLock', 'Super', 'Symbol', 'SymbolLock'];
		expect(keys.filter(key => drivesKeyToInput(keyDown(key)))).toEqual([]);
	});
});
