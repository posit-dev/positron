/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorGroup, IEditorGroupsService } from '../../editor/common/editorGroupsService.js';
import { isWorkModesEnabled } from '../../positronWorkModes/common/workModesStartup.js';

export const IPositronEmptyStateService = createDecorator<IPositronEmptyStateService>('positronEmptyStateService');

/** Draws an empty state into a container. Disposing the result removes it. */
export type EmptyStateMount = (container: HTMLElement) => IDisposable;

/** An editor group's watermark, as the empty state service sees it. */
export interface IEmptyStateWatermark {
	/** The editor group the watermark belongs to. */
	readonly group: IEditorGroup;

	/**
	 * Shows an empty state in place of the watermark's hints, or goes back to
	 * the hints when `mount` is undefined.
	 */
	setEmptyState(mount: EmptyStateMount | undefined): void;
}

/** Decides what the empty state shows, for the current work mode. */
export interface IEmptyStateProvider {
	/** Whether the current mode has an empty state to show right now. */
	readonly hasEmptyState: boolean;

	/** Fires when `hasEmptyState` may have changed. */
	readonly onDidChange: Event<void>;

	/** Draws the empty state into a container. */
	mount(container: HTMLElement): IDisposable;
}

/**
 * Picks which editor group watermark shows the work mode empty state. With
 * work modes on, the empty state shows only when the main window's editor
 * area has exactly one group, and that group is empty. Every other watermark
 * shows its normal hints.
 */
export interface IPositronEmptyStateService {
	readonly _serviceBrand: undefined;

	/** Adds a watermark. Disposing the result removes it. */
	registerWatermark(watermark: IEmptyStateWatermark): IDisposable;

	/** Sets what the empty state shows. Disposing the result removes it. */
	setProvider(provider: IEmptyStateProvider): IDisposable;
}

export class PositronEmptyStateService extends Disposable implements IPositronEmptyStateService {
	declare readonly _serviceBrand: undefined;

	private readonly _watermarks = new Map<IEmptyStateWatermark, IDisposable>();
	private readonly _providerListener = this._register(new DisposableStore());
	private _provider: IEmptyStateProvider | undefined;

	/** The watermark that shows the empty state now, if any. */
	private _chosen: IEmptyStateWatermark | undefined;

	/**
	 * Updates run on a short delay. A watermark registers while its group is
	 * still being built, before the editor part knows about the group.
	 */
	private readonly _updateScheduler = this._register(new RunOnceScheduler(() => this._update(), 0));

	private readonly _onDidUpdate = this._register(new Emitter<void>());
	/** Fires after the service picks a watermark again. For tests. */
	readonly onDidUpdate = this._onDidUpdate.event;

	constructor(
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
	) {
		super();

		if (!isWorkModesEnabled()) {
			return;
		}

		const mainPart = this._editorGroupsService.mainPart;
		this._register(mainPart.onDidAddGroup(() => this._scheduleUpdate()));
		this._register(mainPart.onDidRemoveGroup(() => this._scheduleUpdate()));
	}

	registerWatermark(watermark: IEmptyStateWatermark): IDisposable {
		if (!isWorkModesEnabled()) {
			return Disposable.None;
		}

		this._watermarks.set(watermark, watermark.group.onDidModelChange(() => this._scheduleUpdate()));
		this._scheduleUpdate();

		return toDisposable(() => {
			this._watermarks.get(watermark)?.dispose();
			this._watermarks.delete(watermark);
			if (this._chosen === watermark) {
				this._chosen = undefined;
			}
			this._scheduleUpdate();
		});
	}

	setProvider(provider: IEmptyStateProvider): IDisposable {
		this._providerListener.clear();
		this._provider = provider;
		this._providerListener.add(provider.onDidChange(() => this._scheduleUpdate()));
		this._scheduleUpdate();

		return toDisposable(() => {
			if (this._provider === provider) {
				this._providerListener.clear();
				this._provider = undefined;
				this._scheduleUpdate();
			}
		});
	}

	override dispose(): void {
		for (const listener of this._watermarks.values()) {
			listener.dispose();
		}
		this._watermarks.clear();
		super.dispose();
	}

	private _scheduleUpdate(): void {
		if (!this._updateScheduler.isScheduled()) {
			this._updateScheduler.schedule();
		}
	}

	/** Returns the watermark that should show the empty state, if any. */
	private _pick(): IEmptyStateWatermark | undefined {
		if (!this._provider?.hasEmptyState) {
			return undefined;
		}

		// The same check the editor part uses for an empty editor area.
		const mainPart = this._editorGroupsService.mainPart;
		if (mainPart.count !== 1) {
			return undefined;
		}
		const group = mainPart.groups[0];
		if (!group.isEmpty) {
			return undefined;
		}

		for (const watermark of this._watermarks.keys()) {
			if (watermark.group === group) {
				return watermark;
			}
		}
		return undefined;
	}

	private _update(): void {
		const chosen = this._pick();
		if (chosen !== this._chosen) {
			const previous = this._chosen;
			this._chosen = chosen;
			if (previous && this._watermarks.has(previous)) {
				previous.setEmptyState(undefined);
			}
			if (chosen && this._provider) {
				const provider = this._provider;
				chosen.setEmptyState(container => provider.mount(container));
			}
		}
		this._onDidUpdate.fire();
	}
}

registerSingleton(IPositronEmptyStateService, PositronEmptyStateService, InstantiationType.Delayed);
