/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { IUserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { QuartoOutputCacheService } from '../../browser/quartoOutputCacheService.js';
import { CACHE_VERSION, ICachedCellOutput, ICellOutput } from '../../common/quartoExecutionTypes.js';

/**
 * Coverage for `mergeCells`, the cache-only path of `positron.notebooks.loadOutputsFromFile`: the
 * document is closed, or open only in a background tab, so no editor draws the outputs.
 */
describe('QuartoOutputCacheService -- mergeCells', () => {
	const CACHE_DIR = URI.file('/profile/globalStorage');
	const doc = URI.file('/closed.qmd');

	/** An in-memory file system: path string to content. */
	let files: Map<string, string>;
	/** While set, a write waits for it before it lands, as a slow disk write does. */
	let heldWrite: Promise<void> | undefined;

	const fileService = {
		exists: async (uri: URI) => files.has(uri.toString()) || uri.toString() === CACHE_DIR.toString() + '/quarto-inline-outputs',
		readFile: async (uri: URI) => {
			const content = files.get(uri.toString());
			if (content === undefined) {
				throw new Error(`no such file ${uri.toString()}`);
			}
			return { value: VSBuffer.fromString(content) };
		},
		createFolder: async () => { },
		writeFile: async (uri: URI, content: VSBuffer) => {
			await heldWrite;
			files.set(uri.toString(), content.toString());
		},
		del: async (uri: URI) => { files.delete(uri.toString()); },
		resolve: async () => ({ children: [] }),
	};

	const ctx = createTestContainer()
		.withContributionServices()
		.stub(IFileService, fileService)
		.stub(ILifecycleService, { onWillShutdown: Event.None })
		.stub(IUserDataProfilesService, { defaultProfile: { globalStorageHome: CACHE_DIR } })
		.stub(IWorkingCopyFileService, { onDidRunWorkingCopyFileOperation: Event.None })
		.build();

	beforeEach(() => {
		files = new Map();
		heldWrite = undefined;
	});

	const text = (data: string): ICellOutput => ({ outputId: `id-${data}`, items: [{ mime: 'text/plain', data }] });
	const pushed = (cellId: string, contentHash: string, ...outputs: string[]): ICachedCellOutput =>
		({ cellId, contentHash, label: `lbl-${cellId}`, source: `src-${cellId}`, outputs: outputs.map(text) });

	/** A service with no memory of the document, as after a window start. */
	function freshService(): QuartoOutputCacheService {
		return ctx.disposables.add(ctx.instantiationService.createInstance(QuartoOutputCacheService));
	}

	/** Write `cells` to disk through one service, so another service starts with only the file. */
	async function seedDisk(cells: ICachedCellOutput[]): Promise<void> {
		const seeder = freshService();
		for (const cell of cells) {
			for (const output of cell.outputs) {
				seeder.saveOutput(doc, cell.cellId, cell.contentHash, cell.label, output, cell.source);
			}
		}
		await seeder.flushCache(doc);
	}

	const texts = (service: QuartoOutputCacheService) =>
		Object.fromEntries([...service.getCachedOutputs(doc)].map(([id, outs]) => [id, outs.map(o => String(o.items[0].data))]));

	it('keeps the disk entries of cells the push does not mention, for a document no one loaded', async () => {
		await seedDisk([pushed('0-a', 'a', 'OLD-0'), pushed('1-b', 'b', 'OLD-1'), pushed('2-c', 'c', 'OLD-2')]);
		const service = freshService();

		await service.mergeCells(doc, [pushed('0-a', 'a', 'NEW-0')]);

		expect(texts(service)).toEqual({ '0-a': ['NEW-0'], '1-b': ['OLD-1'], '2-c': ['OLD-2'] });
	});

	it('replaces a pushed cell entry without duplicating its outputs, including a second push of the same cell', async () => {
		await seedDisk([pushed('0-a', 'a', 'OLD-0a', 'OLD-0b')]);
		const service = freshService();

		await service.mergeCells(doc, [pushed('0-a', 'a', 'NEW-0')]);
		await service.mergeCells(doc, [pushed('0-a', 'a', 'NEWER-0')]);

		expect(texts(service)).toEqual({ '0-a': ['NEWER-0'] });
	});

	it('clears the cell when it is pushed with no outputs', async () => {
		await seedDisk([pushed('0-a', 'a', 'OLD-0'), pushed('1-b', 'b', 'OLD-1')]);
		const service = freshService();

		await service.mergeCells(doc, [pushed('0-a', 'a')]);

		expect(texts(service)).toEqual({ '1-b': ['OLD-1'] });
	});

	it('saves the label and source of the pushed cell', async () => {
		const service = freshService();

		await service.mergeCells(doc, [pushed('0-a', 'a', 'NEW-0')]);
		const reloaded = await freshService().loadCache(doc);

		expect(reloaded?.cells).toMatchObject([{ cellId: '0-a', contentHash: 'a', label: 'lbl-0-a', source: 'src-0-a' }]);
	});

	it('writes a push that lands while an earlier write of the document is in flight', async () => {
		const service = freshService();
		service.saveOutput(doc, '0-a', 'a', undefined, text('FIRST'));
		let releaseWrite!: () => void;
		heldWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
		const firstWrite = service.flushCache(doc);
		heldWrite = undefined;

		const merge = service.mergeCells(doc, [pushed('1-b', 'b', 'PUSHED')]);
		releaseWrite();
		await Promise.all([firstWrite, merge]);

		const reloaded = await freshService().loadCache(doc);
		expect(reloaded?.cells.map(c => c.cellId)).toEqual(['0-a', '1-b']);
	});

	it('has written the file by the time it returns', async () => {
		const service = freshService();

		await service.mergeCells(doc, [pushed('0-a', 'a', 'NEW-0')]);

		// A different service sees only what reached the disk.
		const onDisk = await freshService().loadCache(doc);
		expect(onDisk?.cells.map(c => c.outputs.map(o => String(o.items[0].data)))).toEqual([['NEW-0']]);
	});

	it('creates the document entry when nothing was cached', async () => {
		const service = freshService();

		const result = await service.mergeCells(doc, [pushed('0-a', 'a', 'NEW-0'), pushed('1-b', 'b', 'NEW-1')]);

		expect(result).toEqual({ merged: 2, invalid: 0 });
		expect(texts(service)).toEqual({ '0-a': ['NEW-0'], '1-b': ['NEW-1'] });
	});

	it('skips an invalid cell (empty cell id or content hash) and merges the rest', async () => {
		const service = freshService();

		const result = await service.mergeCells(doc, [
			pushed('', 'a', 'BAD'),
			pushed('1-b', '', 'BAD'),
			pushed('2-c', 'c', 'GOOD'),
		]);

		expect(result).toEqual({ merged: 1, invalid: 2 });
		expect(texts(service)).toEqual({ '2-c': ['GOOD'] });
	});

	// A known limit of the cache: `saveOutput` drops an earlier entry with the same hash and a different id
	// when it creates a new one, so two cells with identical code share one entry (the later push wins).
	it('keeps one entry for two pushed cells with identical code', async () => {
		const service = freshService();

		await service.mergeCells(doc, [pushed('0-a', 'same', 'FIRST'), pushed('1-a', 'same', 'SECOND')]);

		expect(texts(service)).toEqual({ '1-a': ['SECOND'] });
	});

	it('drops the entry of an unmentioned cell with identical code when another such cell is pushed (documented limit)', async () => {
		await seedDisk([pushed('0-a', 'same', 'OLD-0'), pushed('3-b', 'other', 'OLD-3')]);
		const service = freshService();

		await service.mergeCells(doc, [pushed('5-a', 'same', 'NEW-5')]);

		expect(texts(service)).toEqual({ '3-b': ['OLD-3'], '5-a': ['NEW-5'] });
	});

	it('does not write for a push whose cells are all invalid', async () => {
		const service = freshService();

		await service.mergeCells(doc, [pushed('', '', 'BAD')]);

		expect([...files.keys()].filter(k => k.endsWith('.ipynb'))).toEqual([]);
	});
});

describe('QuartoOutputCacheService -- parseIpynb', () => {
	const ctx = createTestContainer()
		.withContributionServices()
		.stub(IFileService, {})
		.stub(ILifecycleService, { onWillShutdown: Event.None })
		.stub(IUserDataProfilesService, { defaultProfile: { globalStorageHome: URI.file('/p') } })
		.stub(IWorkingCopyFileService, { onDidRunWorkingCopyFileOperation: Event.None })
		.build();

	const service = () => ctx.disposables.add(ctx.instantiationService.createInstance(QuartoOutputCacheService));

	it('returns undefined for JSON that is not a Positron cache file', () => {
		expect(service().parseIpynb(URI.file('/d.qmd'), '{"hello": 1}')).toBeUndefined();
	});

	const file = (version: unknown) => JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: { quarto_cache_version: version }, cells: [] });

	it('parses a file with the cache version this Positron writes', () => {
		expect(service().parseIpynb(URI.file('/d.qmd'), file(CACHE_VERSION))?.cells).toEqual([]);
	});

	it('throws, naming the versions, for a file with another cache version', () => {
		expect(() => service().parseIpynb(URI.file('/d.qmd'), file(CACHE_VERSION + 1)))
			.toThrow(new RegExp(`quarto_cache_version ${CACHE_VERSION + 1}.*${CACHE_VERSION}`));
	});

	it('joins MIME data written as an array of lines, and keeps JSON data as JSON', () => {
		const text = JSON.stringify({
			nbformat: 4, nbformat_minor: 5, metadata: { quarto_cache_version: CACHE_VERSION },
			cells: [{
				cell_type: 'code', source: [], metadata: { quarto_cell_id: '0-abcd1234-unlabeled', quarto_content_hash: 'abcd1234abcd1234' },
				outputs: [{ output_type: 'display_data', metadata: {}, data: { 'text/html': ['<table>\n', '</table>'], 'application/json': ['a', 'b'] } }],
			}],
		});

		const items = service().parseIpynb(URI.file('/d.qmd'), text)?.cells[0].outputs[0].items;

		expect(items).toEqual([
			{ mime: 'text/html', data: '<table>\n</table>' },
			{ mime: 'application/json', data: '["a","b"]' },
		]);
	});

	it('throws for text that is not JSON', () => {
		expect(() => service().parseIpynb(URI.file('/d.qmd'), 'not json')).toThrow();
	});
});
