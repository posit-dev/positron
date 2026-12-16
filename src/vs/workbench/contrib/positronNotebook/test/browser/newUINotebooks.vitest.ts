/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../../platform/files/common/files.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { ILanguageRuntimeService, RuntimeStartupPhase } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronNotebookInstance, NotebookKernelStatus } from '../../browser/IPositronNotebookInstance.js';
import { newUINotebookStatus, PositronNewUINotebooksService } from '../../browser/newUINotebooks.js';
import { IPositronNotebookService } from '../../browser/positronNotebookService.js';

interface FakeInstance {
	readonly uri: URI;
	readonly kernelStatus: ISettableObservable<NotebookKernelStatus>;
	readonly kernel: ISettableObservable<{ runtime: { runtimeName: string } } | undefined>;
}

function fakeInstance(path: string, kernelName?: string): FakeInstance {
	return {
		uri: URI.file(path),
		kernelStatus: observableValue('kernelStatus', NotebookKernelStatus.Unselected),
		kernel: observableValue('kernel', kernelName ? { runtime: { runtimeName: kernelName } } : undefined),
	};
}

describe('newUINotebookStatus', () => {
	it('picks the words the kernel badge would show', () => {
		expect([
			newUINotebookStatus(NotebookKernelStatus.Connected, true, true),
			newUINotebookStatus(NotebookKernelStatus.Discovering, false, false),
			newUINotebookStatus(NotebookKernelStatus.Switching, true, false),
			newUINotebookStatus(NotebookKernelStatus.Exited, true, false),
			newUINotebookStatus(NotebookKernelStatus.Unselected, true, false),
			newUINotebookStatus(NotebookKernelStatus.Unselected, false, false),
		]).toEqual(['awaitingTrust', 'discovering', 'switching', 'exited', 'notStarted', 'unselected']);
	});
});

describe('PositronNewUINotebooksService', () => {
	let instances: FakeInstance[];
	let startupPhase: RuntimeStartupPhase;
	let readonlySchemes: string[];
	const onDidAddNotebookInstance = new Emitter<IPositronNotebookInstance>();
	const onDidRemoveNotebookInstance = new Emitter<IPositronNotebookInstance>();
	const onDidChangeRuntimeStartupPhase = new Emitter<RuntimeStartupPhase>();

	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IPositronNotebookService, {
			listInstances: () => instances as unknown as IPositronNotebookInstance[],
			onDidAddNotebookInstance: onDidAddNotebookInstance.event,
			onDidRemoveNotebookInstance: onDidRemoveNotebookInstance.event,
		} as Partial<IPositronNotebookService>)
		.stub(ILanguageRuntimeService, {
			get startupPhase() { return startupPhase; },
			onDidChangeRuntimeStartupPhase: onDidChangeRuntimeStartupPhase.event,
		} as Partial<ILanguageRuntimeService>)
		.stub(IFileService, {
			hasCapability: (uri: URI, capability: FileSystemProviderCapabilities) => capability === FileSystemProviderCapabilities.Readonly && readonlySchemes.includes(uri.scheme),
		} as Partial<IFileService>)
		.build();

	beforeEach(() => {
		instances = [];
		startupPhase = RuntimeStartupPhase.Complete;
		readonlySchemes = [];
	});

	function createService(): PositronNewUINotebooksService {
		return ctx.disposables.add(ctx.instantiationService.createInstance(PositronNewUINotebooksService));
	}

	function summary(service: PositronNewUINotebooksService) {
		return service.getOpenNotebooks().map(notebook => [notebook.uri.path, notebook.status, notebook.kernelName]);
	}

	it('lists each open notebook once, with its kernel, and leaves out notebooks on a read-only file system', () => {
		const analysis = fakeInstance('/work/analysis.ipynb', 'Python 3.12');
		instances = [analysis, fakeInstance('/work/analysis.ipynb', 'Python 3.12'), fakeInstance('/work/report.ipynb')];
		instances.push({ ...fakeInstance('/work/remote.ipynb'), uri: URI.from({ scheme: 'readonly-fs', path: '/remote.ipynb' }) });
		readonlySchemes = ['readonly-fs'];

		expect(summary(createService())).toEqual([
			['/work/analysis.ipynb', 'notStarted', 'Python 3.12'],
			['/work/report.ipynb', 'unselected', undefined],
		]);
	});

	it('reports Awaiting Trust while sessions wait for the workspace to be trusted', () => {
		instances = [fakeInstance('/work/analysis.ipynb', 'Python 3.12')];
		startupPhase = RuntimeStartupPhase.AwaitingTrust;

		expect(summary(createService())).toEqual([['/work/analysis.ipynb', 'awaitingTrust', 'Python 3.12']]);
	});

	it('fires a change when a notebook opens or closes, its kernel status or kernel changes, or the startup phase changes', () => {
		const analysis = fakeInstance('/work/analysis.ipynb');
		instances = [analysis];
		const service = createService();
		const fired: string[] = [];
		ctx.disposables.add(service.onDidChange(() => fired.push('change')));

		analysis.kernelStatus.set(NotebookKernelStatus.Switching, undefined);
		analysis.kernel.set({ runtime: { runtimeName: 'R 4.4' } }, undefined);
		const report = fakeInstance('/work/report.ipynb');
		instances.push(report);
		onDidAddNotebookInstance.fire(report as unknown as IPositronNotebookInstance);
		report.kernelStatus.set(NotebookKernelStatus.Exited, undefined);
		instances = [analysis];
		onDidRemoveNotebookInstance.fire(report as unknown as IPositronNotebookInstance);
		// A closed notebook's changes no longer fire.
		report.kernelStatus.set(NotebookKernelStatus.Discovering, undefined);
		onDidChangeRuntimeStartupPhase.fire(RuntimeStartupPhase.Complete);

		expect({ fired: fired.length, notebooks: summary(service) }).toEqual({
			fired: 6,
			notebooks: [['/work/analysis.ipynb', 'switching', 'R 4.4']],
		});
	});
});
