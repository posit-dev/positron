/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IPositronTabFilterService = createDecorator<IPositronTabFilterService>('positronTabFilterService');

/**
 * Decides which view groups show a tab in the right column while work modes
 * are on. It only holds the list of shown view groups; the right column
 * controller decides what goes in it. Hiding a tab leaves its view group
 * registered and active, so its commands and state keep working.
 *
 * With work modes off, nothing is hidden and `pickViewContainer` returns its
 * input, so the right column behaves as it does without this service.
 */
export interface IPositronTabFilterService {
	readonly _serviceBrand: undefined;

	/** Whether the filter applies in this window. Read once, at startup. */
	readonly enabled: boolean;

	/** The ids of the view groups whose tabs show, in tab order. */
	readonly shown: readonly string[];

	/** Fires when `shown` changes. */
	readonly onDidChange: Event<void>;

	/** Whether the tab of a right column view group is hidden. */
	isHidden(viewContainerId: string): boolean;

	/**
	 * Picks the view group the right column opens when main would open one by
	 * itself, for example at startup or when the column opens with nothing in
	 * front.
	 *
	 * @param candidate The view group main would open.
	 * @returns The candidate if its tab shows, else the first shown view
	 * group, else undefined.
	 */
	pickViewContainer(candidate: string | undefined): string | undefined;

	/** Replaces the list of shown view groups. */
	setShown(viewContainerIds: readonly string[]): void;
}

/**
 * Returns the candidate if it is in `shown`, else the first entry of `shown`,
 * else undefined.
 */
export function pickShownViewContainer(candidate: string | undefined, shown: readonly string[]): string | undefined {
	if (candidate !== undefined && shown.includes(candidate)) {
		return candidate;
	}
	return shown[0];
}
