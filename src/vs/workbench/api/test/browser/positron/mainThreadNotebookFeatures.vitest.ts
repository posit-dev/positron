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
import { ExtensionHostKind } from '../../../../services/extensions/common/extensionHostKind.js';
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
import { ICachedCellOutput, ICachedDocument, IQuartoOutputCacheService } from '../../../../contrib/positronQuarto/common/quartoExecutionTypes.js';
import { QuartoOutputContribution } from '../../../../contrib/positronQuarto/browser/quartoOutputManager.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { IFileService } from '../../../../../platform/files/common/files.js';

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
		stubInterface<ICodeEditorService>(),
		stubInterface<IFileService>(),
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
			stubInterface<ICodeEditorService>(),
			stubInterface<IFileService>(),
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
	 * host of the given kind.
	 */
	function createCacheFeatures(extensionHostKind = ExtensionHostKind.LocalProcess): { features: MainThreadNotebookFeatures } {
		const cacheService = stubInterface<IQuartoOutputCacheService>({ cacheDirectory: CACHE_DIR });
		const features = new MainThreadNotebookFeatures(
			stubInterface<IExtHostContext>({ extensionHostKind }),
			stubInterface<IEditorService>(),
			stubInterface<IPositronNotebookService>(),
			stubInterface<ILogService>(),
			stubInterface<IConfigurationService>(),
			stubInterface<IRuntimeSessionService>(),
			quartoInstantiationService(),
			cacheService,
			stubInterface<ICodeEditorService>(),
			stubInterface<IFileService>(),
		);
		return { features };
	}

	it('$getOutputCache reports the cache directory under file: for a local Node.js extension host, with the layout version', async () => {
		const { features } = createCacheFeatures();

		const cache = await features.$getOutputCache();

		expect(cache).toBeDefined();
		expect(URI.revive(cache!.uri).toString()).toBe('file:///global-storage/quarto-inline-outputs');
		expect(cache!.schema).toBe(1);
		features.dispose();
	});

	it('$getOutputCache keeps the user-data scheme for a remote extension host, where the directory is not on its filesystem', async () => {
		const { features } = createCacheFeatures(ExtensionHostKind.Remote);

		const cache = await features.$getOutputCache();

		expect(URI.revive(cache!.uri).scheme).toBe('vscode-userdata');
		features.dispose();
	});

	it('$getOutputCache keeps the user-data scheme for a web worker extension host, which has no filesystem', async () => {
		const { features } = createCacheFeatures(ExtensionHostKind.LocalWebWorker);

		const cache = await features.$getOutputCache();

		expect(URI.revive(cache!.uri).scheme).toBe('vscode-userdata');
		features.dispose();
	});
});

describe('MainThreadNotebookFeatures $loadOutputsFromFile', () => {
	createLightTestContainer().build();

	const DOC = URI.file('/work/doc.qmd');
	const FILE = URI.file('/tmp/outputs.ipynb');
	const text = (data: string) => ({ outputId: `id-${data}`, items: [{ mime: 'text/plain', data }] });
	const cell = (index: number, hash: string, data = 'x'): ICachedCellOutput => ({ cellId: `${index}-${hash}`, contentHash: hash, outputs: [text(data)] });

	interface Harness {
		features: MainThreadNotebookFeatures;
		readFile: ReturnType<typeof vi.fn>;
		parseIpynb: ReturnType<typeof vi.fn>;
		mergeCells: ReturnType<typeof vi.fn>;
		flushCache: ReturnType<typeof vi.fn>;
		editors: ICodeEditor[];
		/** Runs when `mergeCells` is awaited, to model the world changing mid-await. */
		duringMerge: { run?: () => void };
	}

	/** A code editor whose model is `uri`, with `contribution` (or none, as in a peek or diff side). */
	function editorOn(uri: URI | undefined, contribution?: Partial<QuartoOutputContribution>): ICodeEditor {
		return stubInterface<ICodeEditor>({
			getModel: () => uri ? stubInterface<ITextModel>({ uri }) : null,
			getContribution: ((id: string) => id === QuartoOutputContribution.ID ? contribution ?? null : null) as ICodeEditor['getContribution'],
		});
	}

	function contributionStub(overrides: Partial<{ pushCells: (cells: readonly ICachedCellOutput[]) => unknown; applyPushToStash: unknown; canShowOutputs: boolean }> = {}) {
		return {
			pushCells: vi.fn(overrides.pushCells ?? (async (cells: readonly ICachedCellOutput[]) => ({ matched: cells.length, skipped: 0 }))),
			applyPushToStash: vi.fn(overrides.applyPushToStash as never ?? (() => undefined)),
			canShowOutputs: vi.fn(() => overrides.canShowOutputs ?? true),
		};
	}

	function build(options: { cells?: ICachedCellOutput[]; parsed?: ICachedDocument | null | 'throw'; editors?: ICodeEditor[] } = {}): Harness {
		const cells = options.cells ?? [cell(0, 'h0')];
		const editors = options.editors ?? [];
		const duringMerge: Harness['duringMerge'] = {};
		const readFile = vi.fn(async () => ({ value: VSBuffer.fromString('FILE-TEXT') }));
		const parseIpynb = vi.fn((_uri: URI, _text: string) => {
			if (options.parsed === 'throw') {
				throw new SyntaxError('Unexpected token');
			}
			return options.parsed === null ? undefined : options.parsed ?? { sourceUri: DOC.toString(), lastUpdated: 0, cells };
		});
		const mergeCells = vi.fn(async (_uri: URI, merged: readonly ICachedCellOutput[]) => {
			duringMerge.run?.();
			return { merged: merged.length, invalid: 0 };
		});
		const flushCache = vi.fn(async () => { });
		const features = new MainThreadNotebookFeatures(
			stubInterface<IExtHostContext>(),
			stubInterface<IEditorService>(),
			stubInterface<IPositronNotebookService>(),
			stubInterface<ILogService>({ warn: vi.fn(), info: vi.fn() }),
			stubInterface<IConfigurationService>(),
			stubInterface<IRuntimeSessionService>(),
			quartoInstantiationService(),
			stubInterface<IQuartoOutputCacheService>({ parseIpynb, mergeCells, flushCache }),
			stubInterface<ICodeEditorService>({ listCodeEditors: () => editors }),
			stubInterface<IFileService>({ readFile: readFile as never }),
		);
		return { features, readFile, parseIpynb, mergeCells, flushCache, editors, duringMerge };
	}

	describe('with an editor showing the document', () => {
		it('pushes through the editor, flushes the cache, and reports live', async () => {
			const contribution = contributionStub();
			const h = build({ editors: [editorOn(DOC, contribution as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result).toEqual({ matched: 1, skipped: 0, live: true });
			expect(contribution.pushCells).toHaveBeenCalledWith([cell(0, 'h0')]);
			expect(h.flushCache).toHaveBeenCalledWith(expect.objectContaining({ path: DOC.path }));
			expect(h.mergeCells).not.toHaveBeenCalled();
			h.features.dispose();
		});

		it('reads the file through the file service at the given URI, whatever its scheme', async () => {
			const remote = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/tmp/outputs.ipynb' });
			const h = build({ editors: [editorOn(DOC, contributionStub() as never)] });

			await h.features.$loadOutputsFromFile(DOC, remote);

			expect(h.readFile).toHaveBeenCalledWith(expect.objectContaining({ scheme: 'vscode-remote', authority: 'ssh-remote+box' }));
			expect(h.parseIpynb).toHaveBeenCalledWith(expect.objectContaining({ path: DOC.path }), 'FILE-TEXT');
			h.features.dispose();
		});

		it('does not use an embedded editor on the same model that has no output contribution', async () => {
			const peek = editorOn(DOC);
			const real = contributionStub();
			const h = build({ editors: [peek, editorOn(DOC, real as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result.live).toBe(true);
			expect(real.pushCells).toHaveBeenCalledTimes(1);
			h.features.dispose();
		});

		// The contribution is registered on every code editor, so having one proves nothing: a diff
		// editor side, an editor with inline output off, and an editor on a Python file all have it.
		it('treats an editor whose contribution cannot show outputs as no editor', async () => {
			const diffSide = contributionStub({ canShowOutputs: false });
			const h = build({ editors: [editorOn(DOC, diffSide as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result.live).toBe(false);
			expect(diffSide.pushCells).not.toHaveBeenCalled();
			expect(h.mergeCells).toHaveBeenCalled();
			h.features.dispose();
		});

		it('pushes only to the editors that can show outputs when two show the document', async () => {
			const diffSide = contributionStub({ canShowOutputs: false });
			const real = contributionStub();
			const h = build({ editors: [editorOn(DOC, diffSide as never), editorOn(DOC, real as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result.live).toBe(true);
			expect(diffSide.pushCells).not.toHaveBeenCalled();
			expect(real.pushCells).toHaveBeenCalledTimes(1);
			h.features.dispose();
		});

		it('rejects an open document that is not Quarto, although its editor has a contribution', async () => {
			const py = URI.file('/work/script.py');
			const h = build({ editors: [editorOn(py, contributionStub({ canShowOutputs: false }) as never)] });

			await expect(h.features.$loadOutputsFromFile(py, FILE)).rejects.toThrow(/Quarto|R Markdown/);
			expect(h.readFile).not.toHaveBeenCalled();
			h.features.dispose();
		});

		it('pushes to every editor that shows the document, so two visible groups do not disagree', async () => {
			const first = contributionStub();
			const second = contributionStub({ pushCells: async () => ({ matched: 1, skipped: 0 }) });
			const h = build({ editors: [editorOn(DOC, first as never), editorOn(DOC, second as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(first.pushCells).toHaveBeenCalledTimes(1);
			expect(second.pushCells).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ matched: 1, skipped: 0, live: true });
			expect(h.flushCache).toHaveBeenCalledTimes(1);
			h.features.dispose();
		});

		it('still reports live when one of two editors left the document while its push waited', async () => {
			const staying = contributionStub();
			const leaving = contributionStub({ pushCells: async () => undefined });
			const h = build({ editors: [editorOn(DOC, leaving as never), editorOn(DOC, staying as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result).toEqual({ matched: 1, skipped: 0, live: true });
			expect(h.mergeCells).not.toHaveBeenCalled();
			h.features.dispose();
		});

		it('resolves a URI with an encoded character to the editor model with the same URI', async () => {
			const spaced = URI.file('/work/my doc #1.qmd');
			const contribution = contributionStub();
			const h = build({ editors: [editorOn(spaced, contribution as never)] });

			const result = await h.features.$loadOutputsFromFile(spaced, FILE);

			expect(result.live).toBe(true);
			expect(contribution.pushCells).toHaveBeenCalled();
			h.features.dispose();
		});

		it('merges the pushed cells into the stash of every other editor, so a second group does not restore stale outputs', async () => {
			const live = contributionStub();
			const otherGroup = contributionStub();
			const unrelated = contributionStub();
			const h = build({ editors: [editorOn(DOC, live as never), editorOn(URI.file('/work/plain.txt'), otherGroup as never), editorOn(undefined, unrelated as never)] });

			await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(otherGroup.applyPushToStash).toHaveBeenCalledWith(expect.objectContaining({ path: DOC.path }), [cell(0, 'h0')]);
			expect(unrelated.applyPushToStash).toHaveBeenCalled();
			h.features.dispose();
		});

		it('counts cells with an empty id or hash as skipped and does not push them', async () => {
			const bad = { cellId: '', contentHash: 'h', outputs: [text('x')] };
			const contribution = contributionStub();
			const h = build({ cells: [cell(0, 'h0'), bad], editors: [editorOn(DOC, contribution as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result).toEqual({ matched: 1, skipped: 1, live: true });
			expect(contribution.pushCells).toHaveBeenCalledWith([cell(0, 'h0')]);
			h.features.dispose();
		});

		it('adds the cells the editor skipped (changed code) to the skipped count', async () => {
			const contribution = contributionStub({ pushCells: async () => ({ matched: 1, skipped: 2 }) });
			const h = build({ cells: [cell(0, 'a'), cell(1, 'b'), cell(2, 'c')], editors: [editorOn(DOC, contribution as never)] });

			expect(await h.features.$loadOutputsFromFile(DOC, FILE)).toEqual({ matched: 1, skipped: 2, live: true });
			h.features.dispose();
		});
	});

	describe('with no editor showing the document', () => {
		it('merges into the cache, reports not live, and does not throw', async () => {
			const h = build({ cells: [cell(0, 'a'), cell(1, 'b')] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result).toEqual({ matched: 2, skipped: 0, live: false });
			expect(h.mergeCells).toHaveBeenCalledWith(expect.objectContaining({ path: DOC.path }), [cell(0, 'a'), cell(1, 'b')]);
			h.features.dispose();
		});

		it('merges into the stash of a background tab: an editor that now shows another document', async () => {
			const background = contributionStub();
			const h = build({ editors: [editorOn(URI.file('/work/other.qmd'), background as never)] });

			await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(background.applyPushToStash).toHaveBeenCalledWith(expect.objectContaining({ path: DOC.path }), [cell(0, 'h0')]);
			h.features.dispose();
		});

		it.each(['/work/a.qmd', '/work/A.QMD', '/work/a.Rmd'])('accepts %s', async path => {
			const h = build();

			expect((await h.features.$loadOutputsFromFile(URI.file(path), FILE)).live).toBe(false);
			h.features.dispose();
		});

		it.each(['/work/a.ipynb', '/work/a.md', '/work/a', '/work/a.qmd.bak'])('rejects %s and names the cause', async path => {
			const h = build();

			await expect(h.features.$loadOutputsFromFile(URI.file(path), FILE)).rejects.toThrow(/Quarto|R Markdown/);
			expect(h.mergeCells).not.toHaveBeenCalled();
			expect(h.readFile).not.toHaveBeenCalled();
			h.features.dispose();
		});

		it('treats an embedded editor on the document that has no contribution as no editor', async () => {
			const h = build({ editors: [editorOn(DOC)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result.live).toBe(false);
			expect(h.mergeCells).toHaveBeenCalled();
			h.features.dispose();
		});
	});

	describe('races with the editors', () => {
		// The file read and the cache merge both await, and a tab can switch during either one.
		it('looks for the editor after reading the file, not before', async () => {
			const contribution = contributionStub();
			const editors: ICodeEditor[] = [];
			const h = build({ editors });
			h.readFile.mockImplementation(async () => {
				editors.push(editorOn(DOC, contribution as never)); // the tab becomes active while the file is read
				return { value: VSBuffer.fromString('FILE-TEXT') };
			});

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(result.live).toBe(true);
			expect(h.mergeCells).not.toHaveBeenCalled();
			h.features.dispose();
		});

		it('pushes live as well when the document becomes visible while the cache merge runs', async () => {
			// An editor that restored from the cache before the merge wrote would otherwise show stale outputs.
			const contribution = contributionStub();
			const editors: ICodeEditor[] = [];
			const h = build({ editors });
			h.duringMerge.run = () => { editors.push(editorOn(DOC, contribution as never)); };

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(h.mergeCells).toHaveBeenCalled();
			expect(contribution.pushCells).toHaveBeenCalledWith([cell(0, 'h0')]);
			expect(result.live).toBe(true);
			h.features.dispose();
		});

		it('falls back to the cache when the editor leaves the document while its push waits', async () => {
			const leaving = contributionStub({ pushCells: async () => undefined });
			const h = build({ editors: [editorOn(DOC, leaving as never)] });

			const result = await h.features.$loadOutputsFromFile(DOC, FILE);

			expect(h.mergeCells).toHaveBeenCalled();
			expect(result).toEqual({ matched: 1, skipped: 0, live: false });
			h.features.dispose();
		});

		it('handles several pushes at once for one document without losing any', async () => {
			const contribution = contributionStub();
			const h = build({ editors: [editorOn(DOC, contribution as never)] });

			const results = await Promise.all([1, 2, 3].map(() => h.features.$loadOutputsFromFile(DOC, FILE)));

			expect(results.every(r => r.live && r.matched === 1)).toBe(true);
			expect(contribution.pushCells).toHaveBeenCalledTimes(3);
			h.features.dispose();
		});
	});

	describe('concurrent loads of one document', () => {
		// Two loads that interleave can write the cache out of order, leaving the file with the earlier
		// push while the editor shows the later one. Loads of a document therefore run one at a time.
		it('runs one load to completion before the next one starts', async () => {
			const events: string[] = [];
			let releaseFirst!: () => void;
			const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
			let calls = 0;
			const contribution = contributionStub({
				pushCells: async (cells: readonly ICachedCellOutput[]) => {
					const n = ++calls;
					events.push(`start ${n}`);
					if (n === 1) {
						await firstGate;
					}
					events.push(`end ${n}`);
					return { matched: cells.length, skipped: 0 };
				},
			});
			const h = build({ editors: [editorOn(DOC, contribution as never)] });

			const first = h.features.$loadOutputsFromFile(DOC, FILE);
			const second = h.features.$loadOutputsFromFile(DOC, FILE);
			await new Promise(resolve => setTimeout(resolve, 0));
			releaseFirst();
			await Promise.all([first, second]);

			expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
			h.features.dispose();
		});

		it('does not hold up a different document', async () => {
			let releaseFirst!: () => void;
			const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
			const slow = contributionStub({ pushCells: async () => { await gate; return { matched: 1, skipped: 0 }; } });
			const other = URI.file('/work/other.qmd');
			const quick = contributionStub();
			const h = build({ editors: [editorOn(DOC, slow as never), editorOn(other, quick as never)] });

			const first = h.features.$loadOutputsFromFile(DOC, FILE);
			const result = await h.features.$loadOutputsFromFile(other, FILE);
			releaseFirst();
			await first;

			expect(result.live).toBe(true);
			h.features.dispose();
		});

		it('runs the next load after one that failed', async () => {
			const h = build({ editors: [editorOn(DOC, contributionStub() as never)] });
			h.readFile.mockRejectedValueOnce(new Error('ENOENT'));

			const failed = h.features.$loadOutputsFromFile(DOC, FILE);
			const next = h.features.$loadOutputsFromFile(DOC, FILE);

			await expect(failed).rejects.toThrow(/ENOENT/);
			expect((await next).live).toBe(true);
			h.features.dispose();
		});
	});

	describe('bad input', () => {
		it('throws and names the cause when the file is not a Positron cache file', async () => {
			const h = build({ parsed: null, editors: [editorOn(DOC, contributionStub() as never)] });

			await expect(h.features.$loadOutputsFromFile(DOC, FILE)).rejects.toThrow(/not a Positron output cache file/);
			h.features.dispose();
		});

		it('throws and names the cause when the file is not JSON', async () => {
			const h = build({ parsed: 'throw' });

			await expect(h.features.$loadOutputsFromFile(DOC, FILE)).rejects.toThrow(/outputs\.ipynb.*Unexpected token/s);
			h.features.dispose();
		});

		it('throws and names the cause when the file cannot be read', async () => {
			const h = build();
			h.readFile.mockRejectedValue(new Error('ENOENT'));

			await expect(h.features.$loadOutputsFromFile(DOC, FILE)).rejects.toThrow(/Could not read.*ENOENT/s);
			expect(h.mergeCells).not.toHaveBeenCalled();
			h.features.dispose();
		});

		it('does not touch any editor or the cache when the file is invalid', async () => {
			const contribution = contributionStub();
			const h = build({ parsed: null, editors: [editorOn(DOC, contribution as never)] });

			await h.features.$loadOutputsFromFile(DOC, FILE).catch(() => undefined);

			expect(contribution.pushCells).not.toHaveBeenCalled();
			expect(contribution.applyPushToStash).not.toHaveBeenCalled();
			expect(h.flushCache).not.toHaveBeenCalled();
			h.features.dispose();
		});

		it('accepts a file with no cells and changes nothing', async () => {
			const h = build({ cells: [] });

			expect(await h.features.$loadOutputsFromFile(DOC, FILE)).toEqual({ matched: 0, skipped: 0, live: false });
			h.features.dispose();
		});
	});
});
