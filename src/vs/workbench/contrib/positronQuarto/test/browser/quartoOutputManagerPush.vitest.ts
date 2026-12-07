/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IModelChangedEvent } from '../../../../../editor/common/editorCommon.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { QuartoOutputContribution, IQuartoOutputManager } from '../../browser/quartoOutputManager.js';
import { IQuartoDocumentModelService } from '../../browser/quartoDocumentModelService.js';
import { IQuartoKernelManager } from '../../browser/quartoKernelManager.js';
import { CellExecutionState, IQuartoExecutionManager, IQuartoOutputCacheService, ICachedCellOutput, ICachedDocument, ICellOutput } from '../../common/quartoExecutionTypes.js';
import { IQuartoDocumentModel, QuartoCodeCell } from '../../common/quartoTypes.js';
import { QUARTO_INLINE_OUTPUT_ENABLED } from '../../common/positronQuartoConfig.js';
import { IPositronNotebookOutputWebviewService } from '../../../positronOutputWebview/browser/notebookOutputWebviewService.js';
import { IResourceUsageHistoryService } from '../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { IUntitledTextEditorService } from '../../../../services/untitled/common/untitledTextEditorService.js';

/**
 * Coverage for the push entry points of the output contribution:
 * `pushCells` (the live path of `positron.notebooks.loadOutputsFromFile`) and
 * `applyPushToStash` (the merge into the outputs an editor keeps for a document
 * it switched away from).
 *
 * The restore reads the stash and never the cache when a stash exists, so a push
 * that only updated the cache would be hidden from a document in a background tab.
 */
describe('QuartoOutputContribution -- pushed outputs', () => {
	const docA = URI.file('/a.qmd');
	const docB = URI.file('/b.qmd');

	const modelChangeEmitter = new Emitter<IModelChangedEvent>();
	const parseEmitter = new Emitter<void>();

	/** The cells of whichever document the editor currently shows. */
	let liveCells: QuartoCodeCell[] = [];
	let isParsed = true;
	let currentModel: ITextModel | undefined;
	let cachedDoc: ICachedDocument | undefined;
	/** Releases for every `loadCache` the test holds open. */
	let heldLoads: (() => void)[] = [];
	const releaseLoadCache = () => { holdLoadCache = false; heldLoads.splice(0).forEach(release => release()); };
	/** Release the held loads one at a time, oldest first, so a stale one finishes before the newer ones. */
	const releaseInOrder = async () => { while (heldLoads.length > 0) { heldLoads.shift()?.(); await settle(); } };
	let holdLoadCache = false;

	let cacheWrites: { uri: string; cellId: string; contentHash: string; text: string }[] = [];
	let clearedCells: string[] = [];

	const quartoModel = stubInterface<IQuartoDocumentModel>({
		get cells() { return liveCells; },
		get isParsed() { return isParsed; },
		whenParsed: async () => {
			if (!isParsed) {
				await Event.toPromise(parseEmitter.event);
			}
		},
		onDidParse: parseEmitter.event,
		findCellByContentHash: (hash: string, preferIndex?: number) => {
			const matches = liveCells.filter(c => c.contentHash === hash);
			return matches.find(c => c.id.startsWith(`${preferIndex}-`)) ?? matches[0];
		},
		getCellById: () => undefined,
	});

	const ctx = createTestContainer()
		.withContributionServices()
		// Like the real service, getModel reads the text model.
		.stub(IQuartoDocumentModelService, { getModel: (textModel: ITextModel) => textModel.uri && quartoModel })
		.stub(IQuartoOutputCacheService, {
			loadCache: async () => {
				if (holdLoadCache) {
					await new Promise<void>(resolve => { heldLoads.push(resolve); });
				}
				return cachedDoc;
			},
			findCacheByContentHash: async () => undefined,
			saveOutput: (uri: URI, cellId: string, contentHash: string, _label: string | undefined, output: ICellOutput) => {
				cacheWrites.push({ uri: uri.toString(), cellId, contentHash, text: String(output.items[0]?.data) });
			},
			clearCellOutputs: (_uri: URI, cellId: string) => { clearedCells.push(cellId); },
		})
		.stub(IQuartoExecutionManager, {
			onDidReceiveOutput: Event.None,
			onDidUpdateOutput: Event.None,
			onDidChangeExecutionState: Event.None,
			onWillExecute: Event.None,
		})
		.stub(IQuartoKernelManager, {
			onDidChangeKernelState: Event.None,
			getSessionForDocument: () => undefined,
		})
		.stub(IQuartoOutputManager, {
			onDidChangeOutputs: Event.None,
			onDidRequestClearDocument: Event.None,
			onDidRequestClearAll: Event.None,
		})
		.stub(IPositronNotebookOutputWebviewService, {})
		.stub(IResourceUsageHistoryService, {})
		.stub(IUntitledTextEditorService, { onDidSave: Event.None })
		.build();

	beforeEach(() => {
		liveCells = [];
		isParsed = true;
		cachedDoc = undefined;
		holdLoadCache = false;
		heldLoads = [];
		cacheWrites = [];
		clearedCells = [];
		currentModel = undefined;
	});

	const settle = () => new Promise(resolve => setTimeout(resolve, 0));

	/** A parsed cell. The id has the real shape, `{index}-{hash}-{label}`. */
	function cell(index: number, hash: string): QuartoCodeCell {
		return stubInterface<QuartoCodeCell>({
			id: `${index}-${hash}-unlabeled`,
			contentHash: hash,
			label: undefined,
			codeStartLine: 1,
			codeEndLine: 1,
		});
	}

	const text = (data: string): ICellOutput => ({ outputId: `id-${data}`, items: [{ mime: 'text/plain', data }] });

	/** A pushed cell, as the parse of a pushed file produces it. */
	function pushed(index: number, hash: string, ...outputs: string[]): ICachedCellOutput {
		return { cellId: `${index}-${hash}-unlabeled`, contentHash: hash, outputs: outputs.map(text) };
	}

	interface EditorOptions {
		/** The context key that turns inline output on; true by default. */
		featureEnabled?: boolean;
		/** Whether the editor is a side of a diff editor. */
		inDiffEditor?: boolean;
		/** The language of the document; Quarto by default. */
		language?: string;
	}

	let currentLanguage = 'quarto';

	function modelFor(uri: URI): ITextModel {
		currentModel = ctx.disposables.add(createTextModel('print("hi")', currentLanguage, undefined, uri));
		return currentModel;
	}

	/** An editor on `uri`; `showDocument` swaps its model, as a tab switch does. */
	function openEditor(uri: URI, cells: QuartoCodeCell[], options: EditorOptions = {}): { contribution: QuartoOutputContribution; showDocument: (uri: URI, cells: QuartoCodeCell[]) => void } {
		liveCells = cells;
		currentLanguage = options.language ?? 'quarto';
		modelFor(uri);
		const editor = stubInterface<ICodeEditor>({
			hasModel: (() => true) as ICodeEditor['hasModel'],
			getModel: () => currentModel ?? null,
			getOption: ((option: EditorOption) => option === EditorOption.inDiffEditor ? !!options.inDiffEditor : false) as ICodeEditor['getOption'],
			onDidChangeModel: modelChangeEmitter.event,
			onDidScrollChange: Event.None,
		});
		QUARTO_INLINE_OUTPUT_ENABLED.bindTo(ctx.get(IContextKeyService)).set(options.featureEnabled ?? true);
		const contribution = ctx.disposables.add(ctx.instantiationService.createInstance(QuartoOutputContribution, editor));
		return {
			contribution,
			showDocument: (next, nextCells) => {
				liveCells = nextCells;
				modelFor(next);
				modelChangeEmitter.fire({ oldModelUrl: null, newModelUrl: next });
			},
		};
	}

	function texts(c: QuartoOutputContribution, cellId: string): string[] {
		return c.getOutputsForCell(cellId).map(o => String(o.items[0].data));
	}

	describe('pushCells', () => {
		it('draws the pushed outputs for a cell whose hash matches and saves them to the cache', async () => {
			const { contribution } = openEditor(docA, [cell(0, 'h0'), cell(1, 'h1')]);
			await settle();

			const result = await contribution.pushCells([pushed(1, 'h1', 'NEW-1')]);

			expect(result).toEqual({ matched: 1, skipped: 0 });
			expect(texts(contribution, '1-h1-unlabeled')).toEqual(['NEW-1']);
			expect(cacheWrites).toEqual([{ uri: docA.toString(), cellId: '1-h1-unlabeled', contentHash: 'h1', text: 'NEW-1' }]);
		});

		it('skips a pushed cell whose code changed, and still applies the others', async () => {
			const { contribution } = openEditor(docA, [cell(0, 'h0'), cell(1, 'h1')]);
			await settle();

			const result = await contribution.pushCells([pushed(0, 'stale-hash', 'X'), pushed(1, 'h1', 'NEW-1')]);

			expect(result).toEqual({ matched: 1, skipped: 1 });
			expect(texts(contribution, '0-h0-unlabeled')).toEqual([]);
			expect(texts(contribution, '1-h1-unlabeled')).toEqual(['NEW-1']);
		});

		it('replaces the old outputs of a cell rather than adding to them', async () => {
			cachedDoc = { sourceUri: docA.toString(), lastUpdated: 0, cells: [pushed(0, 'h0', 'OLD-0')] };
			const { contribution } = openEditor(docA, [cell(0, 'h0')]);
			await settle();
			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['OLD-0']);

			await contribution.pushCells([pushed(0, 'h0', 'NEW-0a', 'NEW-0b')]);

			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['NEW-0a', 'NEW-0b']);
		});

		// The contribution is registered on every code editor, including the sides of a diff editor and
		// editors on other languages. Only an editor that shows inline output may draw a push.
		it('does not draw in an editor with inline output turned off, and says so', async () => {
			const { contribution } = openEditor(docA, [cell(0, 'h0')], { featureEnabled: false });
			await settle();

			expect(contribution.canShowOutputs()).toBe(false);
			expect(await contribution.pushCells([pushed(0, 'h0', 'NEW-0')])).toBeUndefined();
			expect(texts(contribution, '0-h0-unlabeled')).toEqual([]);
			expect(cacheWrites).toEqual([]);
		});

		it('does not draw in a side of a diff editor', async () => {
			const { contribution } = openEditor(docA, [cell(0, 'h0')], { inDiffEditor: true });
			await settle();

			expect(contribution.canShowOutputs()).toBe(false);
			expect(await contribution.pushCells([pushed(0, 'h0', 'NEW-0')])).toBeUndefined();
			expect(texts(contribution, '0-h0-unlabeled')).toEqual([]);
		});

		it('does not draw in an editor on a document that is not Quarto', async () => {
			const { contribution } = openEditor(URI.file('/script.py'), [cell(0, 'h0')], { language: 'python' });
			await settle();

			expect(contribution.canShowOutputs()).toBe(false);
			expect(await contribution.pushCells([pushed(0, 'h0', 'NEW-0')])).toBeUndefined();
		});

		it('can show outputs in an editor on a Quarto document with inline output on', async () => {
			const { contribution } = openEditor(docA, [cell(0, 'h0')]);
			await settle();

			expect(contribution.canShowOutputs()).toBe(true);
		});

		// A run that has started owns its cell: clearing the cell mid-run drops its view zone and
		// the first run output then wipes the pushed cache entry.
		it.each([CellExecutionState.Running, CellExecutionState.Queued])('skips a cell that is %s and still applies the others', async state => {
			const { contribution } = openEditor(docA, [cell(0, 'h0'), cell(1, 'h1')]);
			await settle();
			(contribution as unknown as { _executionInfoByCell: Map<string, { state: CellExecutionState }> })._executionInfoByCell.set('0-h0-unlabeled', { state });

			const result = await contribution.pushCells([pushed(0, 'h0', 'NEW-0'), pushed(1, 'h1', 'NEW-1')]);

			expect(result).toEqual({ matched: 1, skipped: 1 });
			expect(texts(contribution, '0-h0-unlabeled')).toEqual([]);
			expect(texts(contribution, '1-h1-unlabeled')).toEqual(['NEW-1']);
		});

		// Away and back while the push waits: the URI matches again, but the restore that started
		// first is stale and a newer one is in flight. The cached outputs must not land on top.
		it('applies after the newest restore when the tab goes away and back while the push waits', async () => {
			cachedDoc = { sourceUri: docA.toString(), lastUpdated: 0, cells: [pushed(0, 'h0', 'OLD-0')] };
			holdLoadCache = true;
			const { contribution, showDocument } = openEditor(docA, [cell(0, 'h0')]);
			await settle();

			const pending = contribution.pushCells([pushed(0, 'h0', 'NEW-0')]);
			showDocument(docB, [cell(0, 'hb')]);
			showDocument(docA, [cell(0, 'h0')]);
			await settle();
			// The first restore finishes first (it is stale), then the others.
			const released = releaseInOrder();
			const result = await pending;
			await released;

			expect(result).toEqual({ matched: 1, skipped: 0 });
			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['NEW-0']);
		});

		it('does not draw cached outputs from a restore that started before the tab went away and back', async () => {
			cachedDoc = { sourceUri: docA.toString(), lastUpdated: 0, cells: [pushed(0, 'h0', 'OLD-0')] };
			holdLoadCache = true;
			const { contribution, showDocument } = openEditor(docA, [cell(0, 'h0')]);
			await settle();
			showDocument(docB, [cell(0, 'hb')]);
			showDocument(docA, [cell(0, 'h0')]);
			await settle();

			await releaseInOrder();

			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['OLD-0']);
		});

		it('prefers the cell at the pushed index when two cells have identical code', async () => {
			const { contribution } = openEditor(docA, [cell(0, 'same'), cell(1, 'same')]);
			await settle();

			await contribution.pushCells([pushed(1, 'same', 'FOR-SECOND')]);

			expect(texts(contribution, '0-same-unlabeled')).toEqual([]);
			expect(texts(contribution, '1-same-unlabeled')).toEqual(['FOR-SECOND']);
		});

		// A push can arrive just after a document opens, before the cache restore finished. The
		// restore appends, so a push that ran first would be followed by the old outputs on top.
		it('waits for the initial cache restore, so cached outputs do not land on top of the pushed ones', async () => {
			cachedDoc = { sourceUri: docA.toString(), lastUpdated: 0, cells: [pushed(0, 'h0', 'OLD-0')] };
			holdLoadCache = true;
			const { contribution } = openEditor(docA, [cell(0, 'h0')]);
			await settle();

			const pending = contribution.pushCells([pushed(0, 'h0', 'NEW-0')]);
			await settle();
			releaseLoadCache();
			const result = await pending;

			expect(result).toEqual({ matched: 1, skipped: 0 });
			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['NEW-0']);
		});

		it('waits for the document to parse before matching cells', async () => {
			isParsed = false;
			const { contribution } = openEditor(docA, []);
			await settle();

			const pending = contribution.pushCells([pushed(0, 'h0', 'NEW-0')]);
			await settle();
			liveCells = [cell(0, 'h0')];
			isParsed = true;
			parseEmitter.fire();

			expect(await pending).toEqual({ matched: 1, skipped: 0 });
		});

		// The editor widget is reused across tabs: the tab can change while the push waits.
		it('reports that the editor left the document if the model changed while waiting', async () => {
			holdLoadCache = true;
			const { contribution, showDocument } = openEditor(docA, [cell(0, 'h0')]);
			await settle();

			const pending = contribution.pushCells([pushed(0, 'h0', 'NEW-0')]);
			showDocument(docB, [cell(0, 'hb')]);
			releaseLoadCache();

			expect(await pending).toBeUndefined();
			expect(cacheWrites).toEqual([]);
		});

		it('reports that the editor left the document if its model went away while waiting', async () => {
			holdLoadCache = true;
			const { contribution } = openEditor(docA, [cell(0, 'h0')]);
			await settle();

			const pending = contribution.pushCells([pushed(0, 'h0', 'NEW-0')]);
			currentModel = undefined;
			modelChangeEmitter.fire({ oldModelUrl: docA, newModelUrl: null });
			releaseLoadCache();

			expect(await pending).toBeUndefined();
			expect(cacheWrites).toEqual([]);
		});
	});

	describe('applyPushToStash', () => {
		/** Show docA with outputs, then switch to docB so docA's outputs are stashed. */
		async function stashDocA(): Promise<{ contribution: QuartoOutputContribution; showDocument: (uri: URI, cells: QuartoCodeCell[]) => void }> {
			cachedDoc = {
				sourceUri: docA.toString(), lastUpdated: 0,
				cells: [pushed(0, 'h0', 'OLD-0'), pushed(1, 'h1', 'OLD-1')],
			};
			const opened = openEditor(docA, [cell(0, 'h0'), cell(1, 'h1'), cell(2, 'h2')]);
			await settle();
			cachedDoc = undefined;
			opened.showDocument(docB, [cell(0, 'hb')]);
			await settle();
			return opened;
		}

		it('does nothing when the contribution holds no stash for the document', async () => {
			const { contribution } = openEditor(docA, [cell(0, 'h0')]);
			await settle();

			expect(contribution.applyPushToStash(docA, [pushed(0, 'h0', 'NEW')])).toBeUndefined();
			expect(texts(contribution, '0-h0-unlabeled')).toEqual([]);
		});

		it('replaces the outputs of the stashed cell whose hash matches', async () => {
			const { contribution, showDocument } = await stashDocA();

			const result = contribution.applyPushToStash(docA, [pushed(0, 'h0', 'MERGED-0')]);
			showDocument(docA, [cell(0, 'h0'), cell(1, 'h1'), cell(2, 'h2')]);
			await settle();

			expect(result).toEqual({ replaced: 1, inserted: 0, invalid: 0 });
			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['MERGED-0']);
			expect(texts(contribution, '1-h1-unlabeled')).toEqual(['OLD-1']);
		});

		it('inserts a pushed cell that had no output before the switch, because a restore from a stash never reads the cache', async () => {
			const { contribution, showDocument } = await stashDocA();

			const result = contribution.applyPushToStash(docA, [pushed(2, 'h2', 'NEW-2')]);
			showDocument(docA, [cell(0, 'h0'), cell(1, 'h1'), cell(2, 'h2')]);
			await settle();

			expect(result).toEqual({ replaced: 0, inserted: 1, invalid: 0 });
			expect(texts(contribution, '2-h2-unlabeled')).toEqual(['NEW-2']);
			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['OLD-0']);
		});

		it('clears the stashed outputs of a cell that is pushed with none', async () => {
			const { contribution, showDocument } = await stashDocA();

			contribution.applyPushToStash(docA, [pushed(0, 'h0')]);
			showDocument(docA, [cell(0, 'h0'), cell(1, 'h1'), cell(2, 'h2')]);
			await settle();

			expect(texts(contribution, '0-h0-unlabeled')).toEqual([]);
			expect(texts(contribution, '1-h1-unlabeled')).toEqual(['OLD-1']);
		});

		it('counts invalid cells (empty cell id or hash) and leaves the stash alone for them', async () => {
			const { contribution, showDocument } = await stashDocA();

			const result = contribution.applyPushToStash(docA, [
				{ cellId: '', contentHash: 'h0', outputs: [text('BAD')] },
				{ cellId: '0-x', contentHash: '', outputs: [text('BAD')] },
			]);
			showDocument(docA, [cell(0, 'h0'), cell(1, 'h1'), cell(2, 'h2')]);
			await settle();

			expect(result).toEqual({ replaced: 0, inserted: 0, invalid: 2 });
			expect(texts(contribution, '0-h0-unlabeled')).toEqual(['OLD-0']);
		});

		it('prefers the stashed cell at the pushed index when two stashed cells share a hash', async () => {
			cachedDoc = {
				sourceUri: docA.toString(), lastUpdated: 0,
				cells: [pushed(0, 'same', 'OLD-0'), pushed(1, 'same', 'OLD-1')],
			};
			const opened = openEditor(docA, [cell(0, 'same'), cell(1, 'same')]);
			await settle();
			cachedDoc = undefined;
			opened.showDocument(docB, [cell(0, 'hb')]);
			await settle();

			opened.contribution.applyPushToStash(docA, [pushed(1, 'same', 'NEW-1')]);
			opened.showDocument(docA, [cell(0, 'same'), cell(1, 'same')]);
			await settle();

			expect(texts(opened.contribution, '0-same-unlabeled')).toEqual(['OLD-0']);
			expect(texts(opened.contribution, '1-same-unlabeled')).toEqual(['NEW-1']);
		});

		// Two cells can share code (teaching material does). A cell is the same cell when its id is the
		// same; a different index is a different cell, so its outputs are never overwritten.
		it('inserts a pushed cell beside a stashed cell with the same code and another index, without overwriting it', async () => {
			cachedDoc = { sourceUri: docA.toString(), lastUpdated: 0, cells: [pushed(0, 'same', 'OLD-0')] };
			const opened = openEditor(docA, [cell(0, 'same'), cell(1, 'same')]);
			await settle();
			cachedDoc = undefined;
			opened.showDocument(docB, [cell(0, 'hb')]);
			await settle();

			const result = opened.contribution.applyPushToStash(docA, [pushed(1, 'same', 'NEW-1')]);
			opened.showDocument(docA, [cell(0, 'same'), cell(1, 'same')]);
			await settle();

			expect(result).toEqual({ replaced: 0, inserted: 1, invalid: 0 });
			expect(texts(opened.contribution, '0-same-unlabeled')).toEqual(['OLD-0']);
			expect(texts(opened.contribution, '1-same-unlabeled')).toEqual(['NEW-1']);
		});

		it('does not touch the stash of a different document', async () => {
			const { contribution } = await stashDocA();

			expect(contribution.applyPushToStash(URI.file('/other.qmd'), [pushed(0, 'h0', 'NEW')])).toBeUndefined();
		});

		it('is a no-op once the stash was consumed by a restore (a second push goes to the live path)', async () => {
			const { contribution, showDocument } = await stashDocA();
			showDocument(docA, [cell(0, 'h0'), cell(1, 'h1'), cell(2, 'h2')]);
			await settle();

			expect(contribution.applyPushToStash(docA, [pushed(0, 'h0', 'NEW')])).toBeUndefined();
		});
	});
});
