/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IEmptyStateProvider } from '../../../services/positronEmptyState/browser/positronEmptyStateService.js';
import { IPositronWorkModeService, WorkModeId } from '../../../services/positronWorkModes/common/workModes.js';
import { ChatModel } from './chatModel.js';
import { CreateAppModel } from './createAppModel.js';
import { ExploreDataModel } from './exploreDataModel.js';
import { ReviewChangesModel } from './reviewChangesModel.js';

/** Draws the empty state into a container, for a controller. */
export type EmptyStateRenderer = (container: HTMLElement, controller: EmptyStateController) => IDisposable;

/**
 * Decides whether the current work mode has an empty state to show, and holds
 * the state each mode's empty state draws from.
 */
export class EmptyStateController extends Disposable implements IEmptyStateProvider {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	readonly chat: ChatModel;
	readonly exploreData: ExploreDataModel;
	readonly reviewChanges: ReviewChangesModel;
	readonly createApp: CreateAppModel;

	constructor(
		private readonly _renderer: EmptyStateRenderer,
		@IPositronWorkModeService private readonly _workModeService: IPositronWorkModeService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		this.chat = this._register(instantiationService.createInstance(ChatModel));
		this.exploreData = this._register(instantiationService.createInstance(ExploreDataModel));
		this.reviewChanges = this._register(instantiationService.createInstance(ReviewChangesModel));
		this.createApp = instantiationService.createInstance(CreateAppModel);

		const fire = () => this._onDidChange.fire();
		this._register(this._workModeService.onDidChangeMode(fire));
		this._register(this.chat.onDidChange(fire));
		this._register(this.exploreData.onDidChange(fire));
		this._register(this.reviewChanges.onDidChange(fire));
	}

	/** The current work mode. */
	get mode(): WorkModeId {
		return this._workModeService.current;
	}

	/** Fires when the work mode changes. */
	get onDidChangeMode(): Event<WorkModeId> {
		return this._workModeService.onDidChangeMode;
	}

	get hasEmptyState(): boolean {
		switch (this.mode) {
			case 'chat':
				// The service shows the empty state only while no editor is
				// open, so the Posit Assistant tab is closed.
				return true;
			case 'exploreData':
				return this.exploreData.hasEmptyState;
			case 'reviewChanges':
				return this.reviewChanges.state.kind === 'clean';
			case 'createApp':
				// The service shows the empty state only while no editor is open.
				return true;
		}
	}

	mount(container: HTMLElement): IDisposable {
		return this._renderer(container, this);
	}
}
