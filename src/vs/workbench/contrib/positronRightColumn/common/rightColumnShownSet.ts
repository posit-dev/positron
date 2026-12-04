/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** A view group the current mode allows in the right column. */
export interface IAllowedViewGroup {
	readonly id: string;
	/**
	 * Whether the view group has something to show. Undefined for a view group
	 * with no content signal, like Terminal, which always shows when allowed.
	 */
	readonly hasContent: boolean | undefined;
}

/** Something that changes which right column tabs show. */
export type ShownSetEvent =
	/** The window entered a mode, or reloaded in one. */
	| { readonly type: 'enterMode'; readonly allowed: readonly IAllowedViewGroup[] }
	/** The user or a feature opened a view group. */
	| { readonly type: 'opened'; readonly id: string }
	/** A view group's content key turned true. */
	| { readonly type: 'contentAdded'; readonly id: string; readonly allowed: boolean }
	/** A new plot, help topic, or preview arrived, in any mode. */
	| { readonly type: 'newContent'; readonly id: string }
	/** A view group's content key turned false. */
	| { readonly type: 'contentRemoved'; readonly id: string; readonly inFront: boolean }
	/** The user hid the view group with Hide View. */
	| { readonly type: 'hidden'; readonly id: string };

/**
 * Returns the view groups whose right column tabs show after an event.
 * Returns the same set when nothing changes.
 */
export function nextShownSet(shown: ReadonlySet<string>, event: ShownSetEvent): ReadonlySet<string> {
	switch (event.type) {
		case 'enterMode':
			return new Set(event.allowed
				.filter(viewGroup => viewGroup.hasContent !== false)
				.map(viewGroup => viewGroup.id));
		case 'opened':
		case 'newContent':
			return withId(shown, event.id);
		case 'contentAdded':
			return event.allowed ? withId(shown, event.id) : shown;
		case 'contentRemoved':
			return event.inFront ? shown : withoutId(shown, event.id);
		case 'hidden':
			return withoutId(shown, event.id);
	}
}

function withId(shown: ReadonlySet<string>, id: string): ReadonlySet<string> {
	if (shown.has(id)) {
		return shown;
	}
	return new Set([...shown, id]);
}

function withoutId(shown: ReadonlySet<string>, id: string): ReadonlySet<string> {
	if (!shown.has(id)) {
		return shown;
	}
	const next = new Set(shown);
	next.delete(id);
	return next;
}

/**
 * Picks the tab that comes to front when the front tab hides: the next shown
 * tab after it in tab order, else the one before it.
 *
 * @param front The view group in front.
 * @param shownInOrder The shown view groups, in tab order. May include `front`.
 */
export function nextFrontViewGroup(front: string, shownInOrder: readonly string[]): string | undefined {
	const index = shownInOrder.indexOf(front);
	const others = shownInOrder.filter(id => id !== front);
	if (index === -1) {
		return others[0];
	}
	return shownInOrder.slice(index + 1).find(id => id !== front) ?? others[others.length - 1];
}
