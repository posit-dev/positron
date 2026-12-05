/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ISCMHistoryItemRef, ISCMHistoryProvider } from '../../../scm/common/history.js';
import { ISCMProvider, ISCMRepository, ISCMResource, ISCMResourceGroup, ISCMViewService } from '../../../scm/common/scm.js';
import { GIT_UNTRACKED_CHANGES_KEY, ReviewChangesModel } from '../../browser/reviewChangesModel.js';

/** A source control provider whose state a test can change. */
class FakeProvider {
	readonly onDidChangeResourcesEmitter = new Emitter<void>();
	readonly historyItemRef = observableValue<ISCMHistoryItemRef | undefined>('historyItemRef', undefined);
	readonly historyItemRemoteRef = observableValue<ISCMHistoryItemRef | undefined>('historyItemRemoteRef', undefined);
	readonly historyProvider = observableValue<ISCMHistoryProvider | undefined>('historyProvider', undefined);
	readonly contextValue = observableValue<string | undefined>('contextValue', 'git');
	readonly group = { resources: [] as ISCMResource[] };
	readonly provider: ISCMProvider;

	constructor(withHistory: boolean) {
		this.provider = stubInterface<ISCMProvider>({
			groups: [this.group as unknown as ISCMResourceGroup],
			onDidChangeResources: this.onDidChangeResourcesEmitter.event,
			historyProvider: this.historyProvider,
			contextValue: this.contextValue,
			rootUri: undefined,
		});
		if (withHistory) {
			this.historyProvider.set(stubInterface<ISCMHistoryProvider>({ historyItemRef: this.historyItemRef, historyItemRemoteRef: this.historyItemRemoteRef }), undefined);
		}
	}

	/** Reports the branch, as Git does once it knows HEAD. */
	setBranch(name: string): void {
		this.historyItemRef.set(stubInterface<ISCMHistoryItemRef>({ id: `refs/heads/${name}`, name }), undefined);
	}

	/** Reports an upstream branch, as Git does when the branch tracks one. */
	setUpstream(name: string): void {
		this.historyItemRemoteRef.set(stubInterface<ISCMHistoryItemRef>({ id: `refs/remotes/origin/${name}`, name: `origin/${name}` }), undefined);
	}

	setChangeCount(count: number): void {
		this.group.resources = Array.from({ length: count }, () => stubInterface<ISCMResource>({}));
		this.onDidChangeResourcesEmitter.fire();
	}

	get repository(): ISCMRepository {
		return stubInterface<ISCMRepository>({ provider: this.provider });
	}

	dispose(): void {
		this.onDidChangeResourcesEmitter.dispose();
	}
}

describe('ReviewChangesModel', () => {
	const activeRepository = observableValue<{ repository: ISCMRepository; pinned: boolean } | undefined>('activeRepository', undefined);
	const executeCommand = vi.fn(async () => undefined);
	const openView = vi.fn(async () => null);
	const providers: FakeProvider[] = [];
	const configurationService = new TestConfigurationService();

	const ctx = createLightTestContainer()
		.stub(ISCMViewService, stubInterface<ISCMViewService>({ activeRepository }))
		.stub(ICommandService, stubInterface<ICommandService>({ executeCommand }))
		.stub(IViewsService, stubInterface<IViewsService>({ openView }))
		.stub(IConfigurationService, configurationService)
		.build();

	beforeEach(() => {
		activeRepository.set(undefined, undefined);
		configurationService.setUserConfiguration(GIT_UNTRACKED_CHANGES_KEY, undefined);
	});
	afterEach(() => providers.splice(0).forEach(provider => provider.dispose()));

	function createModel() {
		return ctx.disposables.add(ctx.instantiationService.createInstance(ReviewChangesModel));
	}

	function activate(withHistory = true): FakeProvider {
		const provider = new FakeProvider(withHistory);
		providers.push(provider);
		activeRepository.set({ repository: provider.repository, pinned: false }, undefined);
		return provider;
	}

	it('is not ready without a repository', () => {
		const model = createModel();
		expect(model.state).toEqual({ kind: 'notReady' });
	});

	it('waits for historyItemRef before saying there are no changes', () => {
		const model = createModel();
		const provider = activate();
		expect(model.state).toEqual({ kind: 'notReady' });

		provider.setBranch('main');
		expect(model.state).toEqual({ kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: false });
	});

	it('says there are no changes in a clean repository that sends no resource changes', () => {
		const model = createModel();
		const provider = activate();
		const onDidChange = vi.fn();
		ctx.disposables.add(model.onDidChange(onDidChange));

		provider.setBranch('main');

		expect(model.state.kind).toBe('clean');
		expect(onDidChange).toHaveBeenCalledOnce();
	});

	it('hides and shows with the change count', () => {
		const model = createModel();
		const provider = activate();
		provider.setBranch('main');

		provider.setChangeCount(1);
		expect(model.state).toEqual({ kind: 'changes' });

		provider.setChangeCount(0);
		expect(model.state.kind).toBe('clean');
	});

	it('follows the active repository', () => {
		const model = createModel();
		const first = activate();
		first.setBranch('main');
		first.setChangeCount(2);
		expect(model.state.kind).toBe('changes');

		const second = activate();
		second.setBranch('feature');
		expect(model.state).toEqual({ kind: 'clean', branch: 'feature', trackedOnly: false, hasUpstream: false });

		// The old repository no longer counts.
		first.setChangeCount(0);
		second.setChangeCount(3);
		expect(model.state.kind).toBe('changes');
	});

	it('is ready at once for a provider that is not Git and has no history provider', () => {
		const model = createModel();
		const provider = activate(false);
		provider.contextValue.set('other', undefined);

		expect(model.state).toEqual({ kind: 'clean', branch: undefined, trackedOnly: false, hasUpstream: false });
	});

	it('waits for Git to set its history provider', () => {
		const model = createModel();
		activate(false);

		expect(model.state).toEqual({ kind: 'notReady' });
	});

	it('says tracked changes when untracked files are hidden', () => {
		configurationService.setUserConfiguration(GIT_UNTRACKED_CHANGES_KEY, 'hidden');
		const model = createModel();
		activate().setBranch('main');
		expect(model.state).toEqual({ kind: 'clean', branch: 'main', trackedOnly: true, hasUpstream: false });

		configurationService.setUserConfiguration(GIT_UNTRACKED_CHANGES_KEY, 'mixed');
		configurationService.onDidChangeConfigurationEmitter.fire(
			stubInterface<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === GIT_UNTRACKED_CHANGES_KEY }));
		expect(model.state).toEqual({ kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: false });
	});

	it('knows when the branch has an upstream', () => {
		const model = createModel();
		const provider = activate();
		provider.setBranch('main');
		expect(model.state).toEqual({ kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: false });

		provider.setUpstream('main');
		expect(model.state).toEqual({ kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: true });
	});

	it('pulls the active repository without a picker', async () => {
		const model = createModel();
		const provider = activate();

		await model.pull();

		expect(executeCommand).toHaveBeenCalledWith('git.pull', provider.provider);
	});

	it('opens the Graph view for View History', async () => {
		const model = createModel();

		await model.viewHistory();

		expect(openView).toHaveBeenCalledWith('workbench.scm.history', true);
	});
});
