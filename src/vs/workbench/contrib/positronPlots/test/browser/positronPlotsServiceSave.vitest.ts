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
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService, IPromptChoice } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import type { SavePlotDialogOptions } from '../../browser/modalDialogs/savePlotModalDialog.js';
import { CopyKeepAspectRatioStorageKey, PositronPlotsService, SaveKeepAspectRatioStorageKey } from '../../browser/positronPlotsService.js';

const { showSavePlotModalDialog } = vi.hoisted(() => ({ showSavePlotModalDialog: vi.fn<(options: SavePlotDialogOptions) => void>() }));
// The dialog itself is covered by its own tests; here only its options matter.
vi.mock('../../browser/modalDialogs/savePlotModalDialog.js', () => ({ showSavePlotModalDialog }));

/** Opens the Save dialog for a dynamic plot and returns the options it received. */
async function openSaveDialog(plotsService: PositronPlotsService): Promise<SavePlotDialogOptions> {
	showSavePlotModalDialog.mockClear();
	// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Bracket access keeps the private field type-checked, so a rename fails check-ts.
	plotsService['_editorPlots'].set('p1', Object.create(PlotClientInstance.prototype));
	plotsService.saveEditorPlot('p1');
	await vi.waitFor(() => expect(showSavePlotModalDialog).toHaveBeenCalled());
	return showSavePlotModalDialog.mock.lastCall![0];
}

describe('PositronPlotsService - save plot folder', () => {
	const home = URI.file('/home');
	const figures = URI.file('/ws/figures');
	const pngDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
	const showSaveDialog = vi.fn<(options: ISaveDialogOptions) => Promise<URI | undefined>>();
	const info = vi.fn();
	const error = vi.fn();
	const prompt = vi.fn();
	const executeCommand = vi.fn();

	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IFileDialogService, { defaultFilePath: async () => home, showSaveDialog })
		.stub(INotificationService, { info, error, prompt })
		.stub(ICommandService, { executeCommand })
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
	async function save(target: URI | undefined, dataUrl = pngDataUrl): Promise<string> {
		let suggested = '';
		showSaveDialog.mockImplementationOnce(async options => {
			suggested = dirname(options.defaultUri!).toString();
			return target;
		});
		await plotsService.showSavePlotDialog(dataUrl);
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

	it('says where the plot was saved', async () => {
		await save(joinPath(figures, 'plot.png'));
		expect(info).toHaveBeenCalledWith(expect.stringMatching(/^Plot saved to .*plot\.png\.$/));
		expect(error).not.toHaveBeenCalled();
	});

	it('offers to reveal the saved plot where the OS file manager can show it', async () => {
		// The reveal command is registered only on desktop.
		ctx.disposables.add(CommandsRegistry.registerCommand('revealFileInOS', () => { }));
		const path = joinPath(figures, 'plot.png');
		await save(path);
		expect(info).not.toHaveBeenCalled();
		expect(prompt).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/^Plot saved to .*plot\.png\.$/), [expect.anything()]);
		const [reveal] = prompt.mock.lastCall![2] as IPromptChoice[];
		// A failed reveal is logged, not left as an unhandled rejection.
		const logError = vi.spyOn(ctx.get(ILogService), 'error');
		executeCommand.mockRejectedValueOnce(new Error('no file manager'));
		reveal.run();
		expect(executeCommand).toHaveBeenCalledWith('revealFileInOS', path);
		await vi.waitFor(() => expect(logError).toHaveBeenCalledWith(expect.stringContaining('no file manager')));
	});

	it('reports a failed write instead of saying it saved', async () => {
		await save(URI.file('/ws/missing/plot.png'));
		expect(error).toHaveBeenCalledWith(expect.stringMatching(/^Error saving plot/));
		expect(info).not.toHaveBeenCalled();
		expect(prompt).not.toHaveBeenCalled();
	});

	it('reports a plot image that cannot be read', async () => {
		await save(joinPath(figures, 'plot.png'), 'data:image/png;base64,!!!');
		expect(error).toHaveBeenCalledWith(expect.stringMatching(/^Error saving plot/));
		expect(info).not.toHaveBeenCalled();
		expect(prompt).not.toHaveBeenCalled();
	});

	it('rejects a failed write from the dialog, which reports it and stays open', async () => {
		const options = await openSaveDialog(plotsService);
		const path = URI.file('/ws/missing/plot.png');
		await expect(options.onSave({ uri: pngDataUrl, path, format: PlotRenderFormat.Png, resolution: 1, resolutionPicked: false })).rejects.toThrow();
		expect(error).not.toHaveBeenCalled();
		expect(info).not.toHaveBeenCalled();
		expect(prompt).not.toHaveBeenCalled();
	});

	it.each([
		{ picked: true, remembered: 2 },
		{ picked: false, remembered: undefined },
	])('remembers the resolution only when picked: $picked', async ({ picked, remembered }) => {
		const path = joinPath(figures, 'plot.png');
		await (await openSaveDialog(plotsService)).onSave({ uri: pngDataUrl, path, format: PlotRenderFormat.Png, resolution: 2, resolutionPicked: picked });
		expect((await openSaveDialog(plotsService)).suggestedResolution).toBe(remembered);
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

	it('starts with keep-ratio on when nothing is stored', async () => {
		expect((await openSaveDialog(plotsService)).keepRatio).toBe(true);
	});

	it('stores the Save choice under its own key', async () => {
		const storage = ctx.get(IStorageService);
		(await openSaveDialog(plotsService)).onKeepRatioChange(false);

		expect(storage.getBoolean(SaveKeepAspectRatioStorageKey, StorageScope.PROFILE)).toBe(false);
		expect(storage.getBoolean(CopyKeepAspectRatioStorageKey, StorageScope.PROFILE)).toBeUndefined();
		expect((await openSaveDialog(plotsService)).keepRatio).toBe(false);
	});
});
