/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/arrays.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { isWorkModesEnabled } from '../../positronWorkModes/common/workModesStartup.js';
import { IPositronTabFilterService, pickShownViewContainer } from './positronTabFilter.js';

/** Holds the right column's shown view groups for this window. */
export class PositronTabFilterService extends Disposable implements IPositronTabFilterService {
	declare readonly _serviceBrand: undefined;

	readonly enabled: boolean;

	private _shown: readonly string[] = [];

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	constructor() {
		super();
		this.enabled = isWorkModesEnabled();
	}

	get shown(): readonly string[] {
		return this._shown;
	}

	isHidden(viewContainerId: string): boolean {
		return this.enabled && !this._shown.includes(viewContainerId);
	}

	pickViewContainer(candidate: string | undefined): string | undefined {
		return this.enabled ? pickShownViewContainer(candidate, this._shown) : candidate;
	}

	setShown(viewContainerIds: readonly string[]): void {
		if (!this.enabled || equals(this._shown, viewContainerIds)) {
			return;
		}
		this._shown = [...viewContainerIds];
		this._onDidChange.fire();
	}
}

registerSingleton(IPositronTabFilterService, PositronTabFilterService, InstantiationType.Delayed);
