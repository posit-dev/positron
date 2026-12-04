/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IEditorGroup, IEditorGroupsService, IEditorPart } from '../../../editor/common/editorGroupsService.js';
import { setWorkModesEnabled } from '../../../positronWorkModes/common/workModesStartup.js';
import { EmptyStateMount, IEmptyStateProvider, IEmptyStateWatermark, PositronEmptyStateService } from '../../browser/positronEmptyStateService.js';

/** An editor group whose emptiness a test can change. */
class FakeGroup {
	private readonly _onDidModelChange = new Emitter<void>();
	readonly onDidModelChange = this._onDidModelChange.event;
	isEmpty = true;

	setEmpty(isEmpty: boolean): void {
		this.isEmpty = isEmpty;
		this._onDidModelChange.fire();
	}

	dispose(): void {
		this._onDidModelChange.dispose();
	}
}

/** A watermark that records whether it shows the empty state. */
class FakeWatermark implements IEmptyStateWatermark {
	mount: EmptyStateMount | undefined;
	constructor(readonly group: IEditorGroup) { }
	setEmptyState(mount: EmptyStateMount | undefined): void {
		this.mount = mount;
	}
}

describe('PositronEmptyStateService', () => {
	const disposables = ensureNoLeakedDisposables();
	let groups: FakeGroup[];
	let onDidAddGroup: Emitter<IEditorGroup>;
	let onDidRemoveGroup: Emitter<IEditorGroup>;
	let providerChange: Emitter<void>;
	let hasEmptyState: boolean;

	beforeEach(() => {
		setWorkModesEnabled(true);
		groups = [];
		onDidAddGroup = disposables.add(new Emitter<IEditorGroup>());
		onDidRemoveGroup = disposables.add(new Emitter<IEditorGroup>());
		providerChange = disposables.add(new Emitter<void>());
		hasEmptyState = true;
	});

	afterEach(() => {
		setWorkModesEnabled(false);
		groups.forEach(group => group.dispose());
	});

	function addGroup(): FakeGroup {
		const group = new FakeGroup();
		groups.push(group);
		onDidAddGroup.fire(group as unknown as IEditorGroup);
		return group;
	}

	function removeGroup(group: FakeGroup): void {
		groups.splice(groups.indexOf(group), 1);
		onDidRemoveGroup.fire(group as unknown as IEditorGroup);
	}

	function createService() {
		const mainPart = stubInterface<IEditorPart>({
			onDidAddGroup: onDidAddGroup.event,
			onDidRemoveGroup: onDidRemoveGroup.event,
		});
		Object.defineProperty(mainPart, 'groups', { get: () => groups });
		Object.defineProperty(mainPart, 'count', { get: () => groups.length });
		const service = disposables.add(new PositronEmptyStateService(stubInterface<IEditorGroupsService>({ mainPart })));

		const provider: IEmptyStateProvider = {
			get hasEmptyState() { return hasEmptyState; },
			onDidChange: providerChange.event,
			mount: () => Disposable.None,
		};
		disposables.add(service.setProvider(provider));

		const register = (group: FakeGroup) => {
			const watermark = new FakeWatermark(group as unknown as IEditorGroup);
			return { watermark, registration: disposables.add(service.registerWatermark(watermark)) };
		};

		const settled = () => Event.toPromise(service.onDidUpdate);

		return { service, register, settled };
	}

	it('shows the empty state in the only group when it is empty', async () => {
		const { register, settled } = createService();
		const group = addGroup();
		const { watermark } = register(group);

		await settled();

		expect(watermark.mount).toBeDefined();
	});

	it('hides the empty state when an editor opens, and shows it again when it closes', async () => {
		const { register, settled } = createService();
		const group = addGroup();
		const { watermark } = register(group);
		await settled();

		group.setEmpty(false);
		await settled();
		expect(watermark.mount).toBeUndefined();

		group.setEmpty(true);
		await settled();
		expect(watermark.mount).toBeDefined();
	});

	it('shows the empty state only while there is one group', async () => {
		const { register, settled } = createService();
		const first = addGroup();
		const { watermark: firstWatermark } = register(first);
		await settled();

		const second = addGroup();
		const { watermark: secondWatermark } = register(second);
		await settled();
		expect(firstWatermark.mount).toBeUndefined();
		expect(secondWatermark.mount).toBeUndefined();

		removeGroup(second);
		await settled();
		expect(firstWatermark.mount).toBeDefined();
	});

	it('moves the empty state to the remaining group after the first group closes', async () => {
		const { register, settled } = createService();
		const first = addGroup();
		const { watermark: firstWatermark, registration } = register(first);
		const second = addGroup();
		const { watermark: secondWatermark } = register(second);
		await settled();
		expect(secondWatermark.mount).toBeUndefined();

		removeGroup(first);
		registration.dispose();
		await settled();

		expect(firstWatermark.mount).toBeUndefined();
		expect(secondWatermark.mount).toBeDefined();
	});

	it('follows the provider', async () => {
		const { register, settled } = createService();
		const { watermark } = register(addGroup());
		await settled();

		hasEmptyState = false;
		providerChange.fire();
		await settled();
		expect(watermark.mount).toBeUndefined();

		hasEmptyState = true;
		providerChange.fire();
		await settled();
		expect(watermark.mount).toBeDefined();
	});

	it('ignores watermarks with work modes off', async () => {
		setWorkModesEnabled(false);
		const { register } = createService();
		const { watermark } = register(addGroup());

		await new Promise(resolve => setTimeout(resolve, 0));

		expect(watermark.mount).toBeUndefined();
	});
});
