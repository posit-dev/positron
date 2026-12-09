/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputHideEvent, IQuickInputService, IQuickPick, IQuickPickDidAcceptEvent, IQuickPickItem, QuickInputHideReason, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IExtensionManagementServerService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';
import { IActiveNotebookEditor } from '../../browser/notebookBrowser.js';
import { KernelPickerMRUStrategy } from '../../browser/viewParts/notebookKernelQuickPickStrategy.js';
import { NotebookTextModel } from '../../common/model/notebookTextModel.js';
import { INotebookKernel, INotebookKernelHistoryService, INotebookKernelService } from '../../common/notebookKernelService.js';

const MARIMO_EXTENSION_ID = 'marimo-team.vscode-marimo';

/**
 * A quick pick that a test can answer: it records its items when shown and
 * lets the test accept an item or dismiss it.
 */
interface FakeQuickPick {
	readonly items: readonly QuickPickInput<IQuickPickItem>[];
	accept(item: IQuickPickItem): void;
	dismiss(): void;
}

function makeKernel(id: string, label: string): INotebookKernel {
	return stubInterface<INotebookKernel>({
		id: `${MARIMO_EXTENSION_ID}/${id}`,
		label,
		description: `/envs/${id}/bin/python`,
		detail: undefined,
		extension: new ExtensionIdentifier(MARIMO_EXTENSION_ID),
	});
}

describe('KernelPickerMRUStrategy', () => {
	const notebook = stubInterface<NotebookTextModel>({
		uri: URI.file('/workspace/nb.py'),
		viewType: 'marimo-notebook',
	});
	const editor = stubInterface<IActiveNotebookEditor>({
		textModel: notebook,
		scopedContextKeyService: stubInterface<IContextKeyService>({}),
	});
	const kernels = [makeKernel('env-a', 'env-a'), makeKernel('env-b', 'env-b')];
	const selectKernelForNotebook = vi.fn();

	// Each quick pick the strategy shows, in order.
	let shownPicks: FakeQuickPick[] = [];
	let nextShown = new DeferredPromise<FakeQuickPick>();

	function createQuickPick(): IQuickPick<IQuickPickItem> {
		const onDidAccept = new Emitter<IQuickPickDidAcceptEvent>();
		const onDidHide = new Emitter<IQuickInputHideEvent>();
		const quickPick = stubInterface<IQuickPick<IQuickPickItem>>({
			items: [],
			selectedItems: [],
			activeItems: [],
			onDidAccept: onDidAccept.event,
			onDidHide: onDidHide.event,
			onDidTriggerButton: Event.None,
			onDidTriggerItemButton: Event.None,
			show: () => {
				const fake: FakeQuickPick = {
					items: quickPick.items,
					accept: item => {
						quickPick.selectedItems = [item];
						onDidAccept.fire({ inBackground: false });
					},
					dismiss: () => quickPick.hide(),
				};
				shownPicks.push(fake);
				nextShown.complete(fake);
				nextShown = new DeferredPromise<FakeQuickPick>();
			},
			hide: () => onDidHide.fire({ reason: QuickInputHideReason.Other }),
			dispose: () => {
				onDidAccept.dispose();
				onDidHide.dispose();
			},
		});
		return quickPick;
	}

	const ctx = createLightTestContainer()
		.stub(INotebookKernelService, {
			getMatchingKernel: () => ({ all: kernels, selected: undefined, suggestions: [], hidden: [] }),
			getSourceActions: () => [],
			getKernelSourceActions2: async () => [],
			getKernelDetectionTasks: () => [],
			onDidChangeKernelDetectionTasks: Event.None,
			onDidChangeSourceActions: Event.None,
			onDidAddKernel: Event.None,
			onDidRemoveKernel: Event.None,
			onDidChangeNotebookAffinity: Event.None,
			selectKernelForNotebook,
		})
		.stub(INotebookKernelHistoryService, {
			getKernels: () => ({ selected: undefined, all: [] }),
			addMostRecentKernel: vi.fn(),
		})
		.stub(IExtensionService, {
			extensions: [stubInterface<IExtensionDescription>({
				identifier: new ExtensionIdentifier(MARIMO_EXTENSION_ID),
				displayName: 'marimo',
			})],
		})
		.stub(IQuickInputService, { createQuickPick })
		.stub(ILabelService, { getUriLabel: (uri: URI) => uri.path })
		.stub(ILogService, new NullLogService())
		.stub(IProductService, {})
		.stub(IExtensionsWorkbenchService, {})
		.stub(IExtensionManagementServerService, {})
		.stub(ICommandService, {})
		.stub(IOpenerService, {})
		.build();

	beforeEach(() => {
		shownPicks = [];
		nextShown = new DeferredPromise<FakeQuickPick>();
	});

	function labels(pick: FakeQuickPick): (string | undefined)[] {
		return pick.items.map(item => item.label);
	}

	/**
	 * Waits for the next quick pick, failing if the picker finishes without showing one.
	 */
	async function nextPick(result: Promise<boolean>): Promise<FakeQuickPick> {
		const pick = await Promise.race([nextShown.p, result.then(() => undefined)]);
		if (!pick) {
			throw new Error('the kernel picker finished without opening another quick pick');
		}
		return pick;
	}

	it('opens an extension\'s kernel group and selects the kernel picked from it', async () => {
		const strategy = ctx.instantiationService.createInstance(KernelPickerMRUStrategy);

		let settled = false;
		const result = strategy.showQuickPick(editor).finally(() => { settled = true; });

		const kernelPick = await nextPick(result);
		expect(labels(kernelPick)).toEqual(['marimo']);
		kernelPick.accept(kernelPick.items[0] as IQuickPickItem);

		const groupPick = await nextPick(result);
		expect(labels(groupPick)).toEqual(['env-a', 'env-b']);
		expect(settled).toBe(false);
		groupPick.accept(groupPick.items[1] as IQuickPickItem);

		expect(await result).toBe(true);
		expect(selectKernelForNotebook).toHaveBeenCalledExactlyOnceWith(kernels[1], notebook);
	});

	it('selects no kernel when the group\'s quick pick is dismissed', async () => {
		const strategy = ctx.instantiationService.createInstance(KernelPickerMRUStrategy);
		const result = strategy.showQuickPick(editor);

		const kernelPick = await nextPick(result);
		kernelPick.accept(kernelPick.items[0] as IQuickPickItem);
		const groupPick = await nextPick(result);
		groupPick.dismiss();

		await result;
		expect(shownPicks).toHaveLength(2);
		expect(selectKernelForNotebook).not.toHaveBeenCalled();
	});
});
