/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import React, { useRef } from 'react';
import { isMacintosh } from '../common/platform.js';

/**
 * Describes a request to open a context menu.
 */
export interface IContextMenuTriggerEvent<T extends HTMLElement> {
	/** The element the trigger props are on. */
	readonly element: T;

	/** The element the event started on. It is the element itself or one of its descendants. */
	readonly target: EventTarget;

	/** True when Shift+F10 or the Menu key asked for the menu, false for the mouse. */
	readonly fromKeyboard: boolean;

	/** Where to open the menu: at the pointer for the mouse, and at the element for the keyboard. */
	readonly anchor: { readonly x: number; readonly y: number };
}

/**
 * Opens a context menu. Return false when there is nothing to show; the event is then left alone.
 * A function that returns false on some paths returns true on the others.
 */
export type ContextMenuTriggerOpen<T extends HTMLElement> = (event: IContextMenuTriggerEvent<T>) => boolean | void;

/**
 * Options for useContextMenuTrigger.
 */
export interface IContextMenuTriggerOptions {
	/**
	 * Only open the menu for events on the element itself, not on its descendants. Use it when
	 * children have their own menus or keys, such as tabs in a tab list or an input in a tab.
	 */
	readonly onlyWhenTargetIsElement?: boolean;

	/**
	 * The element opens its mouse menu itself, for example on mouse down, so the hook opens only
	 * keyboard menus. The keys are then handled in onKeyDown on every platform, and onContextMenu
	 * does nothing.
	 */
	readonly keyboardOnly?: boolean;

	/**
	 * Where a keyboard menu opens: 'below' the element (the default), or 'inside' it at its top
	 * left corner. Use 'inside' for a large element, such as a pane or a region, whose bottom may be
	 * far away or out of view.
	 */
	readonly keyboardAnchor?: 'below' | 'inside';
}

/**
 * The props that wire an element to its context menu.
 */
export interface IContextMenuTriggerProps<T extends HTMLElement> {
	readonly onContextMenu: (e: React.MouseEvent<T>) => void;
	readonly onKeyDown: (e: React.KeyboardEvent<T>) => void;
}

/**
 * Returns true for the keys that open a context menu: Shift+F10 and the Menu key.
 * @param e The keyboard event.
 */
function isContextMenuKey(e: { readonly key: string; readonly shiftKey: boolean }): boolean {
	return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
}

/**
 * Wires an element's context menu to the mouse and the keyboard. Spread the result on the element,
 * and call its onKeyDown first from any onKeyDown of your own.
 *
 * Shift+F10 and the Menu key open the menu on every platform. macOS fires no contextmenu event for
 * them, so onKeyDown opens the menu there. Windows and Linux fire contextmenu after the key, so
 * onKeyDown only notes the key and onContextMenu opens the menu, once.
 *
 * @param open Opens the menu.
 * @param options The options.
 * @returns The onContextMenu and onKeyDown props for the element.
 */
export function useContextMenuTrigger<T extends HTMLElement>(
	open: ContextMenuTriggerOpen<T>,
	options: IContextMenuTriggerOptions = {}
): IContextMenuTriggerProps<T> {
	// Set when a menu key goes down on a platform that follows it with a contextmenu event, so that
	// event can be told apart from a right-click.
	const keyPending = useRef(false);

	const ignoresTarget = (e: React.SyntheticEvent<T>) =>
		options.onlyWhenTargetIsElement === true && e.target !== e.currentTarget;

	const openMenu = (e: React.SyntheticEvent<T>, fromKeyboard: boolean, anchor: { x: number; y: number }) => {
		const opened = open({ element: e.currentTarget, target: e.target, fromKeyboard, anchor });
		if (opened !== false) {
			e.preventDefault();
			e.stopPropagation();
		}
	};

	const keyboardAnchor = (element: T) => {
		const rect = element.getBoundingClientRect();
		return { x: rect.left, y: options.keyboardAnchor === 'inside' ? rect.top : rect.bottom };
	};

	const onKeyDown = (e: React.KeyboardEvent<T>) => {
		if (!isContextMenuKey(e)) {
			keyPending.current = false;
			return;
		}
		if (ignoresTarget(e)) {
			return;
		}
		if (isMacintosh || options.keyboardOnly === true) {
			openMenu(e, true, keyboardAnchor(e.currentTarget));
		} else {
			keyPending.current = true;
		}
	};

	const onContextMenu = (e: React.MouseEvent<T>) => {
		const fromKeyboard = keyPending.current;
		keyPending.current = false;
		if (options.keyboardOnly === true || ignoresTarget(e)) {
			return;
		}
		openMenu(e, fromKeyboard, fromKeyboard ? keyboardAnchor(e.currentTarget) : { x: e.clientX, y: e.clientY });
	};

	return { onContextMenu, onKeyDown };
}
