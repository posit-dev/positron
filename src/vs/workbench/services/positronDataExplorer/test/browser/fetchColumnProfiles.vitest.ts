/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { createFakeDataExplorerBackend, createTestDataExplorerInstance, FakeDataExplorerBackend } from '../vitest/dataExplorerTestHelpers.js';
import { TableSummaryDataGridInstance } from '../../browser/tableSummaryDataGridInstance.js';

describe('TableSummaryDataGridInstance.fetchColumnProfiles', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IConfigurationService, new TestConfigurationService())
		.build();

	let backend: FakeDataExplorerBackend;
	let summary: TableSummaryDataGridInstance;

	beforeEach(async () => {
		// The Data Explorer instance and its grids read the PositronReactServices singleton in
		// their constructors.
		PositronReactServices.services = ctx.reactServices;
		backend = createFakeDataExplorerBackend(40);
		const instance = createTestDataExplorerInstance(backend);
		ctx.disposables.add(instance);
		summary = instance.tableSchemaDataGridInstance;

		// Let the first load finish, then forget what it asked for.
		await new Promise(resolve => setTimeout(resolve, 0));
		backend.profileRequests.length = 0;
	});

	afterAll(() => {
		PositronReactServices.services = undefined!;
	});

	/**
	 * Gets the sorted, unique column indexes the backend was asked to profile.
	 */
	function profiledColumns() {
		return [...new Set(backend.profileRequests.flat())].sort((a, b) => a - b);
	}

	it('loads profiles for the columns it is given', async () => {
		await summary.fetchColumnProfiles([12, 13, 14]);
		expect(profiledColumns()).toEqual([12, 13, 14]);
	});

	/**
	 * Shows the cards, scrolled so the given positions are in view, and forgets what that asked for.
	 * Cards are 224px apart, so 448px holds two.
	 */
	async function showCardsAt(firstPosition: number) {
		const cards = summary.showCards();
		summary.setCardsViewportWidth(448);
		summary.setCardsScrollLeft(firstPosition * 224);
		await new Promise(resolve => setTimeout(resolve, 0));
		backend.profileRequests.length = 0;
		return cards;
	}

	it('loads profiles for the cards in view on a data update, while the cards show', async () => {
		const cards = await showCardsAt(20);
		await summary.fetchData(true);
		expect(profiledColumns()).toEqual([20, 21]);
		cards.dispose();
	});

	it('retries the profiles for the cards in view, while the cards show', async () => {
		backend.failProfiles = true;
		await summary.fetchColumnProfiles([30, 31]);
		expect(summary.columnProfilesFailed).toBe(true);

		backend.failProfiles = false;
		const cards = await showCardsAt(30);
		await summary.retryColumnProfiles();
		expect(profiledColumns()).toEqual([30, 31]);
		cards.dispose();
	});

	it('loads profiles for the cards in view as the row scrolls, once for each set of cards', async () => {
		const cards = summary.showCards();
		summary.setCardsViewportWidth(448);
		summary.setCardsScrollLeft(100);
		summary.setCardsScrollLeft(101);
		await new Promise(resolve => setTimeout(resolve, 0));
		// The first load already has column 0, and the cache asks only for columns it lacks. The
		// last scroll keeps the same cards in view, so it asks for nothing.
		expect(backend.profileRequests).toEqual([[1], [2]]);
		cards.dispose();
	});

	it('loads no profiles for the cards once they go away', async () => {
		const cards = await showCardsAt(0);
		cards.dispose();
		summary.setCardsScrollLeft(10 * 224);
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(backend.profileRequests).toEqual([]);
	});

	it('moves card focus, and scrolls the card it moves to into view', () => {
		const cards = summary.showCards();
		summary.setCardsViewportWidth(448);
		const scrollOffsets: number[] = [];
		const disposable = summary.onDidMoveCardFocus(scrollLeft => scrollOffsets.push(scrollLeft));

		summary.moveCardFocus('next');
		const afterNext = summary.cardsLayout.focusPosition;
		summary.moveCardFocus('last');
		const afterLast = summary.cardsLayout;
		summary.moveCardFocus('first');
		expect({
			afterNext,
			afterLast: { focusPosition: afterLast.focusPosition, firstRendered: afterLast.firstRendered, lastRendered: afterLast.lastRendered },
			afterFirst: summary.cardsLayout.focusPosition,
			scrollOffsets,
		}).toEqual({
			afterNext: 1,
			// Card 39 ends at 39 * 224 + 216 = 8952px, so the row scrolls to 8952 - 448 = 8504px.
			afterLast: { focusPosition: 39, firstRendered: 34, lastRendered: 39 },
			afterFirst: 0,
			scrollOffsets: [0, 8504, 0],
		});
		disposable.dispose();
		cards.dispose();
	});

	it('lists columns in the summary\'s order', () => {
		expect({
			count: summary.summaryColumnCount,
			first: summary.columnIndexesAtPositions(0, 2),
			position: summary.positionOfColumnIndex(5),
			outOfRange: summary.columnIndexesAtPositions(39, 45),
		}).toEqual({ count: 40, first: [0, 1, 2], position: 5, outOfRange: [] });
	});
});
