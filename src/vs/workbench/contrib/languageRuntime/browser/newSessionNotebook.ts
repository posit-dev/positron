/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js';
import { ISearchService } from '../../../services/search/common/search.js';
import { INotebookKernelService } from '../../notebook/common/notebookKernelService.js';
import { IRuntimeNotebookKernelService } from '../../runtimeNotebookKernel/common/interfaces/runtimeNotebookKernelService.js';
import { POSITRON_RUNTIME_NOTEBOOK_KERNELS_EXTENSION_ID } from '../../runtimeNotebookKernel/common/runtimeNotebookKernelConfig.js';

/** The notebook type of `.ipynb` files, which the runtime kernels serve. */
const IPYNB_NOTEBOOK_TYPE = 'jupyter-notebook';

/** The most notebooks the form lists for one folder. */
export const MAX_LISTED_NOTEBOOKS = 200;

/** The notebooks found in a folder. */
export interface NewSessionNotebooks {
	readonly notebooks: readonly URI[];
	/** Whether there were more notebooks than the form lists. */
	readonly limitHit: boolean;
}

/** What the form needs to offer the Notebook choice. */
export interface NewSessionNotebookActions {
	/** Lists the notebooks under a folder. Rejects with a cancellation error when the token is cancelled. */
	find(folder: URI, token: CancellationToken): Promise<NewSessionNotebooks>;
	/**
	 * Opens a notebook with an interpreter. Throws, without closing the form,
	 * when it cannot start. Otherwise it closes the form, and a later failure
	 * shows as a notification.
	 */
	start(runtimeId: string, notebook: URI, closeForm: () => void): Promise<void>;
}

/**
 * Lists the `.ipynb` files under a folder with the workbench file search, so
 * the search honors the exclude settings and ignore files the Search view
 * honors. A folder whose scheme has no file search finds nothing, since its
 * search would never finish.
 */
export async function findNotebooks(
	searchService: ISearchService,
	queryBuilder: QueryBuilder,
	folder: URI,
	token: CancellationToken,
): Promise<NewSessionNotebooks> {
	if (folder.scheme !== Schemas.file && !searchService.schemeHasFileSearchProvider(folder.scheme)) {
		return { notebooks: [], limitHit: false };
	}
	const query = queryBuilder.file([folder], {
		_reason: 'positronNewSessionForm',
		includePattern: '**/*.ipynb',
		maxResults: MAX_LISTED_NOTEBOOKS,
	});
	const result = await searchService.fileSearch(query, token);
	return { notebooks: result.results.map(match => match.resource), limitHit: !!result.limitHit };
}

/** The services `startNotebookFromForm` uses. */
export interface NewSessionNotebookServices {
	readonly editorService: IEditorService;
	readonly notebookKernelService: INotebookKernelService;
	readonly notificationService: INotificationService;
	readonly runtimeNotebookKernelService: IRuntimeNotebookKernelService;
	readonly uriIdentityService: IUriIdentityService;
	readonly workspaceTrustManagementService: IWorkspaceTrustManagementService;
}

/**
 * Opens a notebook with an interpreter, choosing the interpreter before the
 * notebook opens so the automatic choice never starts another one. It uses
 * the same kernel choice as "Change Kernel...".
 *
 * It throws, with the form still open, when the folder is not trusted or the
 * interpreter has no notebook kernel. Otherwise it closes the form before
 * opening, so focus goes to the notebook and not back to the side bar row.
 */
export async function startNotebookFromForm(
	services: NewSessionNotebookServices,
	runtimeId: string,
	notebook: URI,
	closeForm: () => void,
): Promise<void> {
	if (!services.workspaceTrustManagementService.isWorkspaceTrusted()) {
		throw new Error(localize('positron.newSession.notebookUntrusted', "Notebook sessions cannot start until the workspace is trusted."));
	}
	// The saved kernel choice is keyed by the URI the notebook opens with.
	const uri = services.uriIdentityService.asCanonicalUri(notebook);
	const target = { uri, notebookType: IPYNB_NOTEBOOK_TYPE };
	const kernelId = `${POSITRON_RUNTIME_NOTEBOOK_KERNELS_EXTENSION_ID}/${runtimeId}`;
	const kernel = services.notebookKernelService.getMatchingKernel(target).all.find(candidate => candidate.id === kernelId);
	if (!kernel) {
		throw new Error(localize('positron.newSession.noNotebookKernel', "No notebook kernel was found for this interpreter."));
	}

	closeForm();
	services.notebookKernelService.selectKernelForNotebook(kernel, target);
	try {
		const editor = await services.editorService.openEditor({ resource: uri, options: { pinned: true, revealIfOpened: true } });
		if (!editor) {
			// The editor shows its own error.
			return;
		}
		// A notebook already open with this interpreter but no running
		// session (after Shutdown Kernel, say) starts one here, because
		// choosing the same kernel again does nothing.
		await services.runtimeNotebookKernelService.ensureSessionStarted(uri, { id: SessionStartReasonId.NotebookKernelSelected });
	} catch (err) {
		services.notificationService.error(localize('positron.newSession.startFailed', "The session did not start: {0}", err instanceof Error ? err.message : String(err)));
	}
}
