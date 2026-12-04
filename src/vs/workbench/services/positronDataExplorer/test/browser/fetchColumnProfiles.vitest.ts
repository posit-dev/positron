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

	it('loads profiles for the cards in view on a data update, while the cards show', async () => {
		summary.setVisibleColumnIndexesProvider(() => [20, 21]);
		await summary.fetchData(true);
		expect(profiledColumns()).toEqual([20, 21]);
	});

	it('retries the profiles for the cards in view, while the cards show', async () => {
		backend.failProfiles = true;
		await summary.fetchColumnProfiles([30, 31]);
		expect(summary.columnProfilesFailed).toBe(true);

		backend.failProfiles = false;
		backend.profileRequests.length = 0;
		summary.setVisibleColumnIndexesProvider(() => [30, 31]);
		await summary.retryColumnProfiles();
		expect(profiledColumns()).toEqual([30, 31]);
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
