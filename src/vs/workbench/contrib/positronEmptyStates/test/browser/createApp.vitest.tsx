/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { CreateAppEmptyState } from '../../browser/components/createAppEmptyState.js';
import { CreateAppModel } from '../../browser/createAppModel.js';

describe('CreateAppModel', () => {
	const folder = URI.file('/projects/app');
	let folders: IWorkspaceFolder[];
	let existing: Set<string>;
	const createFile = vi.fn(async (_resource: URI, _content: VSBuffer) => undefined);
	const openEditor = vi.fn(async () => undefined);
	const error = vi.fn();

	const ctx = createLightTestContainer()
		.stub(IWorkspaceContextService, stubInterface<IWorkspaceContextService>({
			getWorkspace: () => stubInterface<IWorkspace>({ folders }),
		}))
		.stub(IFileService, stubInterface<IFileService>({
			exists: async (resource: URI) => existing.has(resource.path),
			createFile: createFile as unknown as IFileService['createFile'],
		}))
		.stub(IEditorService, stubInterface<IEditorService>({ openEditor: openEditor as unknown as IEditorService['openEditor'] }))
		.stub(INotificationService, stubInterface<INotificationService>({ error }))
		.build();

	beforeEach(() => {
		folders = [stubInterface<IWorkspaceFolder>({ uri: folder })];
		existing = new Set();
	});

	function createModel() {
		return ctx.instantiationService.createInstance(CreateAppModel);
	}

	it('creates app.py in the folder root and opens it', async () => {
		await createModel().createApp('streamlit');

		const resource = URI.joinPath(folder, 'app.py');
		expect(createFile.mock.calls[0][0].path).toBe(resource.path);
		expect(createFile.mock.calls[0][1].toString()).toContain('import streamlit as st');
		expect(openEditor).toHaveBeenCalledWith({ resource: createFile.mock.calls[0][0] });
	});

	it('numbers the file when app.py exists', async () => {
		existing.add('/projects/app/app.py');
		existing.add('/projects/app/app-1.py');

		await createModel().createApp('shiny');

		expect(createFile.mock.calls[0][0].path).toBe('/projects/app/app-2.py');
	});

	it('opens an untitled editor with no folder open', async () => {
		folders = [];

		await createModel().createApp('fastapi');

		expect(createFile).not.toHaveBeenCalled();
		expect(openEditor).toHaveBeenCalledWith(expect.objectContaining({ resource: undefined, languageId: 'python' }));
	});

	it('shows an error when the file cannot be written', async () => {
		createFile.mockRejectedValueOnce(new Error('read-only'));

		await createModel().createApp('dash');

		expect(error).toHaveBeenCalledOnce();
		expect(openEditor).not.toHaveBeenCalled();
	});
});

describe('CreateAppEmptyState', () => {
	const rtl = setupRTLRenderer();

	it('offers one card per framework, and creates the picked one', async () => {
		const user = userEvent.setup();
		const onCreateApp = vi.fn();
		rtl.render(<CreateAppEmptyState onCreateApp={onCreateApp} />);

		expect(screen.getByRole('heading', { name: 'Start an app' })).toBeInTheDocument();
		expect(screen.getAllByRole('button').map(button => button.firstChild?.textContent)).toEqual(['Shiny', 'Streamlit', 'Dash', 'FastAPI']);

		await user.click(screen.getByRole('button', { name: /Dash/ }));
		expect(onCreateApp).toHaveBeenCalledWith('dash');
	});
});
