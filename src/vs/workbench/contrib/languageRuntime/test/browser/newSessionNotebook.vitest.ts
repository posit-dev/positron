/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { QueryBuilder } from '../../../../services/search/common/queryBuilder.js';
import { IFileQuery, ISearchComplete, ISearchService } from '../../../../services/search/common/search.js';
import { INotebookKernel, INotebookKernelService } from '../../../notebook/common/notebookKernelService.js';
import { IRuntimeNotebookKernelService } from '../../../runtimeNotebookKernel/common/interfaces/runtimeNotebookKernelService.js';
import { findNotebooks, NewSessionNotebookServices, startNotebookFromForm } from '../../browser/newSessionNotebook.js';

const NOTEBOOK = URI.file('/work/a/analysis.ipynb');
const KERNEL = stubInterface<INotebookKernel>({ id: 'positron.runtime-notebook-kernels/python-1' });

describe('startNotebookFromForm', () => {
	// The calls, in order, so the tests can check what happens first.
	let calls: string[];
	let trusted: boolean;
	let opened: boolean;

	function services(): NewSessionNotebookServices {
		return {
			editorService: stubInterface<IEditorService>({
				openEditor: vi.fn(async (input: unknown) => {
					calls.push(`open ${JSON.stringify(input)}`);
					return opened ? stubInterface() : undefined;
				}) as unknown as IEditorService['openEditor'],
			}),
			notebookKernelService: stubInterface<INotebookKernelService>({
				getMatchingKernel: () => ({ all: [KERNEL], selected: undefined, suggestions: [], hidden: [] }),
				selectKernelForNotebook: (kernel, notebook) => { calls.push(`select ${kernel?.id} ${notebook.uri.path} ${notebook.notebookType}`); },
			}),
			notificationService: stubInterface<INotificationService>({ error: message => { calls.push(`notify ${message}`); return stubInterface(); } }),
			runtimeNotebookKernelService: stubInterface<IRuntimeNotebookKernelService>({
				ensureSessionStarted: vi.fn(async (uri: URI) => { calls.push(`ensure ${uri.path}`); return stubInterface(); }),
			}),
			uriIdentityService: stubInterface<IUriIdentityService>({ asCanonicalUri: uri => uri.with({ path: uri.path.toLowerCase() }) }),
			workspaceTrustManagementService: stubInterface<IWorkspaceTrustManagementService>({ isWorkspaceTrusted: () => trusted }),
		};
	}

	beforeEach(() => {
		calls = [];
		trusted = true;
		opened = true;
	});

	it('closes the form, chooses the kernel on the canonical URI, opens the notebook pinned, then makes sure a session runs', async () => {
		await startNotebookFromForm(services(), 'python-1', URI.file('/work/a/Analysis.ipynb'), () => calls.push('close'));

		expect(calls).toEqual([
			'close',
			'select positron.runtime-notebook-kernels/python-1 /work/a/analysis.ipynb jupyter-notebook',
			`open ${JSON.stringify({ resource: NOTEBOOK, options: { pinned: true, revealIfOpened: true } })}`,
			'ensure /work/a/analysis.ipynb',
		]);
	});

	it('in an untrusted workspace, throws with the form open and chooses nothing', async () => {
		trusted = false;

		await expect(startNotebookFromForm(services(), 'python-1', NOTEBOOK, () => calls.push('close'))).rejects.toThrow('Notebook sessions cannot start until the workspace is trusted.');
		expect(calls).toEqual([]);
	});

	it('with no kernel for the interpreter, throws with the form open', async () => {
		await expect(startNotebookFromForm(services(), 'r-1', NOTEBOOK, () => calls.push('close'))).rejects.toThrow('No notebook kernel was found for this interpreter.');
		expect(calls).toEqual([]);
	});

	it('when the notebook does not open, leaves the error to the editor and starts nothing', async () => {
		opened = false;

		await startNotebookFromForm(services(), 'python-1', NOTEBOOK, () => calls.push('close'));

		expect(calls.filter(call => call.startsWith('ensure') || call.startsWith('notify'))).toEqual([]);
	});
});

describe('findNotebooks', () => {
	const queryBuilder = stubInterface<QueryBuilder>({
		file: (folders, options) => stubInterface<IFileQuery>({ folderQueries: folders.map(folder => ({ folder: URI.isUri(folder) ? folder : folder.uri })), includePattern: { [String(options?.includePattern)]: true }, maxResults: options?.maxResults }),
	});

	it('lists the .ipynb files the file search finds, and whether it stopped at the limit', async () => {
		const fileSearch = vi.fn(async (_query: IFileQuery) => stubInterface<ISearchComplete>({ results: [{ resource: NOTEBOOK }], limitHit: true }));
		const searchService = stubInterface<ISearchService>({ fileSearch, schemeHasFileSearchProvider: () => false });

		const found = await findNotebooks(searchService, queryBuilder, URI.file('/work/a'), CancellationToken.None);

		expect({
			found,
			query: { include: fileSearch.mock.calls[0][0].includePattern, max: fileSearch.mock.calls[0][0].maxResults },
		}).toEqual({
			found: { notebooks: [NOTEBOOK], limitHit: true },
			query: { include: { '**/*.ipynb': true }, max: 200 },
		});
	});

	it('finds nothing, without searching, in a folder whose scheme has no file search', async () => {
		const fileSearch = vi.fn();
		const searchService = stubInterface<ISearchService>({ fileSearch, schemeHasFileSearchProvider: () => false });

		const found = await findNotebooks(searchService, queryBuilder, URI.from({ scheme: 'memfs', path: '/work' }), CancellationToken.None);

		expect({ found, searched: fileSearch.mock.calls.length }).toEqual({ found: { notebooks: [], limitHit: false }, searched: 0 });
	});
});
