/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../base/common/network.js';
import { dirname, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileDialogService, ISaveDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import type { SavePlotDialogOptions } from '../../browser/modalDialogs/savePlotModalDialog.js';
import { CopyKeepAspectRatioStorageKey, PositronPlotsService, SaveKeepAspectRatioStorageKey } from '../../browser/positronPlotsService.js';

const { showSavePlotModalDialog } = vi.hoisted(() => ({ showSavePlotModalDialog: vi.fn<(options: SavePlotDialogOptions) => void>() }));
// The dialog itself is covered by its own tests; here only its options matter.
vi.mock('../../browser/modalDialogs/savePlotModalDialog.js', () => ({ showSavePlotModalDialog }));

describe('PositronPlotsService - save plot folder', () => {
	const home = URI.file('/home');
	const figures = URI.file('/ws/figures');
	const pngDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
	const showSaveDialog = vi.fn<(options: ISaveDialogOptions) => Promise<URI | undefined>>();

	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IFileDialogService, { defaultFilePath: async () => home, showSaveDialog })
		.build();
	let plotsService: PositronPlotsService;

	beforeEach(async () => {
		// A real file service, so the saved folder can be checked for existence.
		const fileService = ctx.disposables.add(new FileService(new NullLogService()));
		ctx.disposables.add(fileService.registerProvider(Schemas.file, ctx.disposables.add(new InMemoryFileSystemProvider())));
		await fileService.createFolder(figures);
		ctx.instantiationService.stub(IFileService, fileService);
		plotsService = ctx.disposables.add(ctx.instantiationService.createInstance(PositronPlotsService));
	});

	/** Saves a static plot to `target` (undefined cancels) and returns the folder the dialog suggested. */
	async function save(target: URI | undefined): Promise<string> {
		let suggested = '';
		showSaveDialog.mockImplementationOnce(async options => {
			suggested = dirname(options.defaultUri!).toString();
			return target;
		});
		await plotsService.showSavePlotDialog(pngDataUrl);
		return suggested;
	}

	it('suggests the folder of the last successful save', async () => {
		expect(await save(joinPath(figures, 'plot.png'))).toBe(home.toString());
		expect(await save(undefined)).toBe(figures.toString());
	});

	it('keeps the remembered folder when a save fails to write', async () => {
		await save(joinPath(figures, 'plot.png'));
		await save(URI.file('/ws/missing/plot.png'));
		expect(await save(undefined)).toBe(figures.toString());
	});
});

describe('PositronPlotsService - save keep ratio', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IFileDialogService, { defaultFilePath: async () => URI.file('/home') })
		.build();
	let plotsService: PositronPlotsService;

	beforeEach(() => {
		const storage = ctx.get(IStorageService);
		storage.remove(SaveKeepAspectRatioStorageKey, StorageScope.PROFILE);
		storage.remove(CopyKeepAspectRatioStorageKey, StorageScope.PROFILE);
		showSavePlotModalDialog.mockClear();
		plotsService = ctx.disposables.add(ctx.instantiationService.createInstance(PositronPlotsService));
	});

	/** Opens the Save dialog for a dynamic plot and returns the options it received. */
	async function openSaveDialog(): Promise<SavePlotDialogOptions> {
		showSavePlotModalDialog.mockClear();
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Bracket access keeps the private field type-checked, so a rename fails check-ts.
		plotsService['_editorPlots'].set('p1', Object.create(PlotClientInstance.prototype));
		plotsService.saveEditorPlot('p1');
		await vi.waitFor(() => expect(showSavePlotModalDialog).toHaveBeenCalled());
		return showSavePlotModalDialog.mock.lastCall![0];
	}

	it('starts with keep-ratio on when nothing is stored', async () => {
		expect((await openSaveDialog()).keepRatio).toBe(true);
	});

	it('stores the Save choice under its own key', async () => {
		const storage = ctx.get(IStorageService);
		(await openSaveDialog()).onKeepRatioChange(false);

		expect(storage.getBoolean(SaveKeepAspectRatioStorageKey, StorageScope.PROFILE)).toBe(false);
		expect(storage.getBoolean(CopyKeepAspectRatioStorageKey, StorageScope.PROFILE)).toBeUndefined();
		expect((await openSaveDialog()).keepRatio).toBe(false);
	});
});
