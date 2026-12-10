/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { IPager } from '../../../../../base/common/paging.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IQueryOptions } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';
import { ExtensionsPageModel, ExtensionsPageState } from '../../browser/extensionsPageModel.js';

function extension(displayName: string, options: { isBuiltin?: boolean; state?: ExtensionState } = {}): IExtension {
	return stubInterface<IExtension>({ displayName, isBuiltin: options.isBuiltin ?? false, state: options.state ?? ExtensionState.Installed });
}

function pager(extensions: IExtension[]): IPager<IExtension> {
	return { firstPage: extensions, total: extensions.length, pageSize: extensions.length || 1, getPage: async () => [] };
}

// The names a state shows, or its message.
function describeState(state: ExtensionsPageState): string[] | string {
	if (state.kind === 'results') {
		const names: string[] = [];
		for (let i = 0; i < state.model.length; i++) {
			names.push(state.model.get(i).displayName);
		}
		return names;
	}
	return state.kind === 'message' ? state.message : 'loading';
}

describe('ExtensionsPageModel', () => {
	const disposables = ensureNoLeakedDisposables();
	const onChange = new Emitter<IExtension | undefined>();
	let installed: IExtension[];
	let queryLocal: ReturnType<typeof vi.fn<() => Promise<IExtension[]>>>;
	let queryGallery: ReturnType<typeof vi.fn<(options: IQueryOptions, token: CancellationToken) => Promise<IPager<IExtension>>>>;

	function createModel() {
		const service = stubInterface<IExtensionsWorkbenchService>({
			onChange: onChange.event,
			queryLocal,
			queryGallery: queryGallery as unknown as IExtensionsWorkbenchService['queryGallery'],
		});
		return disposables.add(new ExtensionsPageModel(service));
	}

	beforeEach(() => {
		installed = [];
		queryLocal = vi.fn(async () => installed);
		queryGallery = vi.fn(async () => pager([]));
	});

	it('lists the installed extensions by name, leaving out built-in ones', async () => {
		installed = [extension('Ruff'), extension('Git', { isBuiltin: true }), extension('Jupyter')];
		const model = createModel();

		await model.setText('');

		expect(describeState(model.state)).toEqual(['Jupyter', 'Ruff']);
	});

	it('says so when no extension is installed', async () => {
		const model = createModel();

		await model.setText('');

		expect(describeState(model.state)).toBe('No extensions installed. Search the Marketplace to find one.');
	});

	it('searches the Marketplace for search text, and says so when nothing matches', async () => {
		queryGallery.mockResolvedValueOnce(pager([extension('Quarto')]));
		const model = createModel();

		await model.setText(' quarto ');
		const found = describeState(model.state);
		await model.setText('nothing');

		expect({ found, notFound: describeState(model.state), texts: queryGallery.mock.calls.map(([options]) => options.text) })
			.toEqual({ found: ['Quarto'], notFound: 'No extensions found for \'nothing\'.', texts: ['quarto', 'nothing'] });
	});

	it('says it cannot reach the Marketplace when the search fails', async () => {
		queryGallery.mockRejectedValueOnce(new Error('offline'));
		const model = createModel();

		await model.setText('quarto');

		expect(describeState(model.state)).toBe('Cannot reach the Marketplace.');
	});

	it('drops the result of a search that a newer one overtook', async () => {
		let finishSlow!: (result: IPager<IExtension>) => void;
		queryGallery.mockImplementationOnce(() => new Promise(resolve => { finishSlow = resolve; }));
		queryGallery.mockResolvedValueOnce(pager([extension('Quarto')]));
		const model = createModel();

		const slow = model.setText('qu');
		await model.setText('quarto');
		finishSlow(pager([extension('Old')]));
		await slow;

		expect(describeState(model.state)).toEqual(['Quarto']);
	});

	it('lists the installed extensions again after one is uninstalled, but not while searching', async () => {
		const ruff = extension('Ruff');
		installed = [ruff, extension('Jupyter')];
		const model = createModel();
		await model.setText('');

		installed = [extension('Jupyter')];
		onChange.fire(extension('Ruff', { state: ExtensionState.Uninstalled }));
		await vi.waitFor(() => expect(describeState(model.state)).toEqual(['Jupyter']));

		await model.setText('quarto');
		const searches = queryGallery.mock.calls.length;
		onChange.fire(extension('Jupyter', { state: ExtensionState.Uninstalled }));

		expect(queryGallery.mock.calls.length).toBe(searches);
	});

	it('finishes listing the installed extensions when the query itself fires a change', async () => {
		// The real service fires onChange(undefined) from inside queryLocal.
		installed = [extension('Ruff')];
		queryLocal.mockImplementation(async () => {
			onChange.fire(undefined);
			return installed;
		});
		const model = createModel();

		await model.setText('');

		expect({ state: describeState(model.state), queries: queryLocal.mock.calls.length }).toEqual({ state: ['Ruff'], queries: 1 });
	});
});
