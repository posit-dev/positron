/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { IExtHostContext } from '../../../../services/extensions/common/extHostCustomers.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { EditorsOrder, IVisibleEditorPane } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IPositronNotebookService } from '../../../../contrib/positronNotebook/browser/positronNotebookService.js';
import { IPositronNotebookInstance } from '../../../../contrib/positronNotebook/browser/IPositronNotebookInstance.js';
import { IPositronNotebookCodeCell, NotebookCellOutputs } from '../../../../contrib/positronNotebook/browser/PositronNotebookCells/IPositronNotebookCell.js';
import { SelectionState, SelectionStateMachine } from '../../../../contrib/positronNotebook/browser/selectionMachine.js';
import { UNSUPPORTED_NOTEBOOK_EDITOR_MESSAGE } from '../../../../contrib/positronNotebook/browser/notebookUtils.js';
import { POSITRON_NOTEBOOK_EDITOR_INPUT_ID } from '../../../../contrib/positronNotebook/common/positronNotebookCommon.js';
import { NOTEBOOK_EDITOR_ID } from '../../../../contrib/notebook/common/notebookCommon.js';
import { MainThreadNotebookFeatures } from '../../../browser/positron/mainThreadNotebookFeatures.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { QuartoNotebook, QuartoNotebooks } from '../../../../contrib/positronQuarto/browser/quartoNotebook.js';
import { IQuartoOutputCacheService } from '../../../../contrib/positronQuarto/common/quartoExecutionTypes.js';

const { mockRasterizeSvgToPng } = vi.hoisted(() => ({ mockRasterizeSvgToPng: vi.fn() }));
vi.mock('../../../../contrib/positronNotebook/browser/svgToPng.js', () => ({
	rasterizeSvgToPng: mockRasterizeSvgToPng,
}));

const NOTEBOOK_URI = 'file:///test/notebook.ipynb';
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><circle r="50" /></svg>';
const PNG_BASE64 = 'bW9jay1wbmctZGF0YQ==';

/**
 * An instantiation service that supplies the Quarto documents usable as
 * notebooks: the given ones, with the first one active if `active` is set.
 */
function quartoInstantiationService(quartoNotebooks: QuartoNotebook[] = [], active = false): IInstantiationService {
	const notebooks = stubInterface<QuartoNotebooks>({
		get: (uri: URI) => quartoNotebooks.find(notebook => isEqual(notebook.uri, uri)),
		getActive: () => active ? quartoNotebooks[0] : undefined,
	});
	return stubInterface<IInstantiationService>({
		createInstance: (() => notebooks) as IInstantiationService['createInstance'],
	});
}

/**
 * Builds a MainThreadNotebookFeatures whose single notebook has one code cell
 * with the given output items.
 */
function createFeatures(outputItems: { mime: string; data: VSBuffer }[]): MainThreadNotebookFeatures {
	const cellOutputs: NotebookCellOutputs[] = [stubInterface<NotebookCellOutputs>({
		outputId: 'output-1',
		outputs: outputItems,
	})];
	const cell = stubInterface<IPositronNotebookCodeCell>({
		// 'this is' type predicates can't be expressed in an object literal; cast the stub method.
		isCodeCell: (() => true) as IPositronNotebookCodeCell['isCodeCell'],
		outputs: constObservable(cellOutputs),
	});
	const instance = stubInterface<IPositronNotebookInstance>({
		cells: constObservable([cell]),
	});
	const notebookService = stubInterface<IPositronNotebookService>({
		listInstances: () => [instance],
	});
	return new MainThreadNotebookFeatures(
		stubInterface<IExtHostContext>(),
		stubInterface<IEditorService>(),
		notebookService,
		stubInterface<ILogService>({ warn: vi.fn() }),
		stubInterface<IConfigurationService>(),
		stubInterface<IRuntimeSessionService>(),
		quartoInstantiationService(),
		stubInterface<IQuartoOutputCacheService>(),
	);
}

describe('MainThreadNotebookFeatures $getCellOutputs SVG handling', () => {
	createLightTestContainer().build();

	it('rasterizes image/svg+xml outputs to a base64 png DTO', async () => {
		mockRasterizeSvgToPng.mockResolvedValue(PNG_BASE64);
		const features = createFeatures([{ mime: 'image/svg+xml', data: VSBuffer.fromString(SVG_TEXT) }]);

		const outputs = await features.$getCellOutputs(NOTEBOOK_URI, 0);

		expect(mockRasterizeSvgToPng).toHaveBeenCalledWith(SVG_TEXT);
		expect(outputs).toEqual([{ mimeType: 'image/png', data: PNG_BASE64 }]);
		features.dispose();
	});

	it('rasterizes SVG outputs whose MIME type carries parameters', async () => {
		mockRasterizeSvgToPng.mockResolvedValue(PNG_BASE64);
		const features = createFeatures([{ mime: 'image/svg+xml; charset=utf-8', data: VSBuffer.fromString(SVG_TEXT) }]);

		const outputs = await features.$getCellOutputs(NOTEBOOK_URI, 0);

		expect(outputs).toEqual([{ mimeType: 'image/png', data: PNG_BASE64 }]);
		features.dispose();
	});

	it('does not rasterize an SVG that has a raster image sibling in the same output', async () => {
		// Both items represent the same plot; rasterizing the SVG too would send
		// the model two identical images.
		const features = createFeatures([
			{ mime: 'image/png', data: VSBuffer.fromString('rawpngbytes') },
			{ mime: 'image/svg+xml', data: VSBuffer.fromString(SVG_TEXT) },
		]);

		const outputs = await features.$getCellOutputs(NOTEBOOK_URI, 0);

		expect(mockRasterizeSvgToPng).not.toHaveBeenCalled();
		expect(outputs).toEqual([
			{ mimeType: 'image/png', data: encodeBase64(VSBuffer.fromString('rawpngbytes')) },
			{ mimeType: 'image/svg+xml', data: SVG_TEXT },
		]);
		features.dispose();
	});

	it('falls back to raw SVG text when rasterization fails', async () => {
		mockRasterizeSvgToPng.mockResolvedValue(undefined);
		const features = createFeatures([{ mime: 'image/svg+xml', data: VSBuffer.fromString(SVG_TEXT) }]);

		const outputs = await features.$getCellOutputs(NOTEBOOK_URI, 0);

		expect(outputs).toEqual([{ mimeType: 'image/svg+xml', data: SVG_TEXT }]);
		features.dispose();
	});
});

describe('MainThreadNotebookFeatures $getActiveNotebookContext', () => {
	createLightTestContainer().build();

	const TEXT_FILE_EDITOR_PANE_ID = 'workbench.editors.files.textFileEditor';
	const TEXT_FILE_EDITOR_INPUT_ID = 'workbench.editors.files.fileEditorInput';

	/** A notebook instance stub with no cells, no kernel, and no selection. */
	function createNotebookInstance(uriString: string): IPositronNotebookInstance {
		return stubInterface<IPositronNotebookInstance>({
			uri: URI.parse(uriString),
			cells: constObservable([]),
			kernel: constObservable(undefined),
			selectionStateMachine: stubInterface<SelectionStateMachine>({
				state: constObservable({ type: SelectionState.NoCells }),
			}),
		});
	}

	/** An editor input stub as it appears in the editor service's MRU list. */
	function createEditorInput(typeId: string, uriString: string): EditorInput {
		return stubInterface<EditorInput>({
			typeId,
			resource: URI.parse(uriString),
		});
	}

	/** A foreground session stub attached to the given notebook. */
	function createForegroundNotebookSession(uriString: string): ILanguageRuntimeSession {
		return stubInterface<ILanguageRuntimeSession>({
			metadata: stubInterface<IRuntimeSessionMetadata>({
				notebookUri: URI.parse(uriString),
			}),
		});
	}

	/**
	 * Builds a MainThreadNotebookFeatures against a stubbed editor state: the
	 * given active pane, editors in most-recently-active order, the open
	 * Positron notebook instances, and optionally the foreground session.
	 */
	function createContextFeatures(options: {
		activeEditorPane: IVisibleEditorPane | undefined;
		mruEditors: EditorInput[];
		instances: IPositronNotebookInstance[];
		foregroundSession?: ILanguageRuntimeSession;
		quartoNotebooks?: QuartoNotebook[];
		activeQuartoNotebook?: boolean;
	}): MainThreadNotebookFeatures {
		const editorService = stubInterface<IEditorService>({
			activeEditorPane: options.activeEditorPane,
			// Order-sensitive: only the most-recently-active query sees the
			// editors, so a regression to another EditorsOrder fails here.
			getEditors: (order: EditorsOrder) => order === EditorsOrder.MOST_RECENTLY_ACTIVE
				? options.mruEditors.map((editor, groupId) => ({ groupId, editor }))
				: [],
		});
		const notebookService = stubInterface<IPositronNotebookService>({
			listInstances: (uri?: URI) => options.instances.filter(instance => !uri || isEqual(instance.uri, uri)),
		});
		return new MainThreadNotebookFeatures(
			stubInterface<IExtHostContext>(),
			editorService,
			notebookService,
			stubInterface<ILogService>(),
			stubInterface<IConfigurationService>(),
			stubInterface<IRuntimeSessionService>({
				getNotebookSessionForNotebookUri: () => undefined,
				foregroundSession: options.foregroundSession,
			}),
			quartoInstantiationService(options.quartoNotebooks, options.activeQuartoNotebook),
			stubInterface<IQuartoOutputCacheService>(),
		);
	}

	/** A Quarto notebook stub whose context reports only its URI. */
	function createQuartoNotebook(uriString: string): QuartoNotebook {
		return stubInterface<QuartoNotebook>({
			uri: URI.parse(uriString),
			getContext: () => ({ uri: uriString, cellCount: 0, selectedCells: [] }),
			getCells: () => [],
		});
	}

	it('resolves the Quarto document in the active editor pane', async () => {
		const quartoUri = 'file:///test/report.qmd';
		const notebookUri = 'file:///test/notebook.ipynb';
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => TEXT_FILE_EDITOR_PANE_ID }),
			mruEditors: [createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, notebookUri)],
			instances: [createNotebookInstance(notebookUri)],
			foregroundSession: createForegroundNotebookSession(notebookUri),
			quartoNotebooks: [createQuartoNotebook(quartoUri)],
			activeQuartoNotebook: true,
		});

		expect((await features.$getActiveNotebookContext())?.uri).toBe(quartoUri);
		features.dispose();
	});

	it('prefers the foreground session\'s Quarto document over a more recently active notebook editor', async () => {
		const quartoUri = 'file:///test/report.qmd';
		const notebookUri = 'file:///test/notebook.ipynb';
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => TEXT_FILE_EDITOR_PANE_ID }),
			mruEditors: [createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, notebookUri)],
			instances: [createNotebookInstance(notebookUri)],
			foregroundSession: createForegroundNotebookSession(quartoUri),
			quartoNotebooks: [createQuartoNotebook(quartoUri)],
		});

		expect((await features.$getActiveNotebookContext())?.uri).toBe(quartoUri);
		features.dispose();
	});

	it('routes operations on a Quarto document\'s URI to the Quarto document', async () => {
		const quartoUri = 'file:///test/report.qmd';
		const quartoNotebook = createQuartoNotebook(quartoUri);
		const getCells = vi.spyOn(quartoNotebook, 'getCells');
		const features = createContextFeatures({
			activeEditorPane: undefined,
			mruEditors: [],
			instances: [],
			quartoNotebooks: [quartoNotebook],
		});

		await features.$getCells(quartoUri);

		expect(getCells).toHaveBeenCalled();
		features.dispose();
	});

	it('resolves an open Positron notebook when it is not the active editor pane (#14762)', async () => {
		const notebookUri = 'file:///test/notebook.ipynb';
		const notebook = createNotebookInstance(notebookUri);
		// Focus is elsewhere: the user is typing in another editor (chat
		// editor, split group, another file tab) while the notebook stays
		// open in its own tab.
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => TEXT_FILE_EDITOR_PANE_ID }),
			mruEditors: [
				createEditorInput(TEXT_FILE_EDITOR_INPUT_ID, 'file:///test/script.py'),
				createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, notebookUri),
			],
			instances: [notebook],
		});

		const context = await features.$getActiveNotebookContext();

		expect(context?.uri).toBe(notebookUri);
		features.dispose();
	});

	it('resolves the most recently active notebook when multiple are open and none is active', async () => {
		const olderUri = 'file:///test/older.ipynb';
		const recentUri = 'file:///test/recent.ipynb';
		// Registration order (older first) deliberately differs from MRU
		// order (recent first): the fallback must follow the editor
		// service's most-recently-active order, not instance registration.
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => TEXT_FILE_EDITOR_PANE_ID }),
			mruEditors: [
				createEditorInput(TEXT_FILE_EDITOR_INPUT_ID, 'file:///test/script.py'),
				createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, recentUri),
				createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, olderUri),
			],
			instances: [createNotebookInstance(olderUri), createNotebookInstance(recentUri)],
		});

		const context = await features.$getActiveNotebookContext();

		expect(context?.uri).toBe(recentUri);
		features.dispose();
	});

	it('prefers the foreground session\'s notebook over a more recently active notebook editor', async () => {
		const attachedUri = 'file:///test/attached.ipynb';
		const recentUri = 'file:///test/recent.ipynb';
		// The user's session (what the interpreter picker shows, and what the
		// assistant's notebook mode is keyed on) is attached to one notebook
		// while another notebook's editor was touched more recently: the
		// attached notebook wins.
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => TEXT_FILE_EDITOR_PANE_ID }),
			mruEditors: [
				createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, recentUri),
				createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, attachedUri),
			],
			instances: [createNotebookInstance(attachedUri), createNotebookInstance(recentUri)],
			foregroundSession: createForegroundNotebookSession(attachedUri),
		});

		const context = await features.$getActiveNotebookContext();

		expect(context?.uri).toBe(attachedUri);
		features.dispose();
	});

	it('falls back to the most recently active notebook editor when the foreground notebook is closed', async () => {
		const closedUri = 'file:///test/closed.ipynb';
		const openUri = 'file:///test/open.ipynb';
		// The foreground session's notebook editor was closed (its session may
		// still be running); resolution must not target a closed notebook.
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => TEXT_FILE_EDITOR_PANE_ID }),
			mruEditors: [createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, openUri)],
			instances: [createNotebookInstance(openUri)],
			foregroundSession: createForegroundNotebookSession(closedUri),
		});

		const context = await features.$getActiveNotebookContext();

		expect(context?.uri).toBe(openUri);
		features.dispose();
	});

	it('resolves undefined when no Positron notebook is open anywhere', async () => {
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => TEXT_FILE_EDITOR_PANE_ID }),
			mruEditors: [createEditorInput(TEXT_FILE_EDITOR_INPUT_ID, 'file:///test/script.py')],
			instances: [],
		});

		expect(await features.$getActiveNotebookContext()).toBeUndefined();
		features.dispose();
	});

	it('surfaces the unsupported-editor error when the built-in notebook editor is active, even if a Positron notebook is open elsewhere', async () => {
		// The user is looking at a notebook in the built-in editor; falling
		// back to a different open Positron notebook would make assistant
		// tools operate on the wrong notebook.
		const notebookUri = 'file:///test/notebook.ipynb';
		const features = createContextFeatures({
			activeEditorPane: stubInterface<IVisibleEditorPane>({ getId: () => NOTEBOOK_EDITOR_ID }),
			mruEditors: [createEditorInput(POSITRON_NOTEBOOK_EDITOR_INPUT_ID, notebookUri)],
			instances: [createNotebookInstance(notebookUri)],
		});

		await expect(features.$getActiveNotebookContext()).rejects.toThrow(UNSUPPORTED_NOTEBOOK_EDITOR_MESSAGE);
		features.dispose();
	});
});

describe('MainThreadNotebookFeatures output cache', () => {
	createLightTestContainer().build();

	// The renderer sees the cache under the user-data scheme, as it does on desktop.
	const CACHE_DIR = URI.file('/global-storage/quarto-inline-outputs').with({ scheme: 'vscode-userdata' });

	/**
	 * Builds the features against a cache service that reports the given directory, for an extension
	 * host that is local (no remote authority) or remote.
	 */
	function createCacheFeatures(remoteAuthority: string | null = null): { features: MainThreadNotebookFeatures } {
		const cacheService = stubInterface<IQuartoOutputCacheService>({ cacheDirectory: CACHE_DIR });
		const features = new MainThreadNotebookFeatures(
			stubInterface<IExtHostContext>({ remoteAuthority }),
			stubInterface<IEditorService>(),
			stubInterface<IPositronNotebookService>(),
			stubInterface<ILogService>(),
			stubInterface<IConfigurationService>(),
			stubInterface<IRuntimeSessionService>(),
			quartoInstantiationService(),
			cacheService,
		);
		return { features };
	}

	it('$getOutputCache reports the cache directory under file: for a local extension host, with the layout version', async () => {
		const { features } = createCacheFeatures();

		const cache = await features.$getOutputCache();

		expect(cache).toBeDefined();
		expect(URI.revive(cache!.uri).toString()).toBe('file:///global-storage/quarto-inline-outputs');
		expect(cache!.schema).toBe(1);
		features.dispose();
	});

	it('$getOutputCache keeps the user-data scheme for a remote extension host, where the directory is not on its filesystem', async () => {
		const { features } = createCacheFeatures('ssh-remote+host');

		const cache = await features.$getOutputCache();

		expect(URI.revive(cache!.uri).scheme).toBe('vscode-userdata');
		features.dispose();
	});
});
