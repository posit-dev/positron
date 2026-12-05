/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { HISTORY_VIEW_PANE_ID, ISCMProvider, ISCMViewService } from '../../scm/common/scm.js';

/** The Git setting that can keep untracked files out of every group. */
export const GIT_UNTRACKED_CHANGES_KEY = 'git.untrackedChanges';

/** What Review Changes knows about the active repository. */
export type ReviewChangesState =
	/** No repository, or the repository has not reported its first status yet. */
	| { readonly kind: 'notReady' }
	/** The repository has changes to review. */
	| { readonly kind: 'changes' }
	/** The repository has no changes. */
	| {
		readonly kind: 'clean';
		/** The current branch, if the provider knows it. */
		readonly branch: string | undefined;
		/** Whether untracked files are left out of the count. */
		readonly trackedOnly: boolean;
		/** Whether the branch has an upstream branch to pull from. */
		readonly hasUpstream: boolean;
	};

function sameState(a: ReviewChangesState, b: ReviewChangesState): boolean {
	if (a.kind === 'clean' && b.kind === 'clean') {
		return a.branch === b.branch && a.trackedOnly === b.trackedOnly && a.hasUpstream === b.hasUpstream;
	}
	return a.kind === b.kind;
}

/**
 * Follows the active source control repository, for the Review Changes empty
 * state. The empty state shows only once the repository is ready and has no
 * changes, so "No changes" never shows before Git's first status.
 */
export class ReviewChangesModel extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _state: ReviewChangesState = { kind: 'notReady' };
	private _provider: ISCMProvider | undefined;
	private _ready = false;
	private _branch: string | undefined;
	private _hasUpstream = false;

	constructor(
		@ISCMViewService scmViewService: ISCMViewService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ICommandService private readonly _commandService: ICommandService,
		@IViewsService private readonly _viewsService: IViewsService,
	) {
		super();

		this._register(autorun(reader => {
			const provider = scmViewService.activeRepository.read(reader)?.repository.provider;
			this._provider = provider;
			if (!provider) {
				this._ready = false;
				this._branch = undefined;
				this._hasUpstream = false;
				this._update();
				return;
			}

			// Git knows HEAD once `historyItemRef` is set. A clean repository
			// sends no resource changes, so this is the signal that it is
			// ready. A provider with no history provider is ready at once,
			// unless it is Git, which sets its history provider on activation.
			const historyProvider = provider.historyProvider.read(reader);
			const historyItemRef = historyProvider?.historyItemRef.read(reader);
			const isGit = provider.contextValue.read(reader) === 'git';
			this._ready = historyProvider ? historyItemRef !== undefined : !isGit;
			this._branch = historyItemRef?.name;
			this._hasUpstream = historyProvider?.historyItemRemoteRef.read(reader) !== undefined;

			reader.store.add(provider.onDidChangeResources(() => this._update()));
			this._update();
		}));

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(GIT_UNTRACKED_CHANGES_KEY)) {
				this._update();
			}
		}));
	}

	/** What the active repository shows now. */
	get state(): ReviewChangesState {
		return this._state;
	}

	/** Pulls into the active repository, without asking which one. */
	async pull(): Promise<void> {
		if (this._provider) {
			// Git resolves the provider to its own repository.
			await this._commandService.executeCommand('git.pull', this._provider);
		}
	}

	/** Opens Source Control's Graph view. */
	async viewHistory(): Promise<void> {
		await this._viewsService.openView(HISTORY_VIEW_PANE_ID, true);
	}

	private _computeState(): ReviewChangesState {
		const provider = this._provider;
		if (!provider || !this._ready) {
			return { kind: 'notReady' };
		}

		// Count each group's resources. The provider's own count can be forced
		// to 0 by `git.countBadge`.
		const hasChanges = provider.groups.some(group => group.resources.length > 0);
		if (hasChanges) {
			return { kind: 'changes' };
		}

		const untrackedChanges = this._configurationService.getValue<string>(GIT_UNTRACKED_CHANGES_KEY, { resource: provider.rootUri });
		return {
			kind: 'clean',
			branch: this._branch,
			trackedOnly: untrackedChanges === 'hidden',
			hasUpstream: this._hasUpstream,
		};
	}

	private _update(): void {
		const state = this._computeState();
		if (!sameState(state, this._state)) {
			this._state = state;
			this._onDidChange.fire();
		}
	}
}
