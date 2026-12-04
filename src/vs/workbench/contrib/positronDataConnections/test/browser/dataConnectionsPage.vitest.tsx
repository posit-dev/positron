/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { DataConnectionsPage, DataConnectionsPageInput, OpenDataConnectionsPageAction } from '../../browser/page/dataConnectionsPage.js';
import { POSITRON_DATA_CONNECTIONS_VIEW_ID } from '../../browser/positronDataConnectionsConfiguration.js';

describe('DataConnectionsPage', () => {
	const activateByEvent = vi.fn(async (_event: string) => { });
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IExtensionService, { activateByEvent })
		.build();

	it('loads the driver extensions each time the page shows, as the side bar view does', () => {
		const page = ctx.disposables.add(ctx.instantiationService.createInstance(DataConnectionsPage, stubInterface<IEditorGroup>({})));
		page.create(document.createElement('div'));

		page.setVisible(true);
		page.setVisible(false);
		page.setVisible(true);

		expect(activateByEvent.mock.calls).toEqual([
			[`onView:${POSITRON_DATA_CONNECTIONS_VIEW_ID}`],
			[`onView:${POSITRON_DATA_CONNECTIONS_VIEW_ID}`],
		]);
	});

	it('is one page: a second input matches the first', () => {
		const first = ctx.disposables.add(new DataConnectionsPageInput());
		const second = ctx.disposables.add(new DataConnectionsPageInput());

		expect({ matches: first.matches(second), resource: first.resource.toString(), name: first.getName() })
			.toEqual({ matches: true, resource: 'positron-setup:/dataConnections', name: 'Data Connections' });
	});

	it('is in the Command Palette, and runs, only while both data connections and work modes are on', () => {
		const { desc } = new OpenDataConnectionsPageAction();
		const enabledWhen = (dataConnections: boolean, workModes: boolean) => {
			const values = new Map<string, boolean>([['positronDataConnections.enabled', dataConnections], ['positronWorkModes.enabled', workModes]]);
			return desc.precondition?.evaluate({ getValue: <T,>(key: string) => values.get(key) as T });
		};

		expect({
			id: desc.id,
			f1: desc.f1,
			precondition: desc.precondition?.serialize(),
			bothOn: enabledWhen(true, true),
			dataConnectionsOff: enabledWhen(false, true),
			workModesOff: enabledWhen(true, false),
		}).toMatchInlineSnapshot(`
			{
			  "bothOn": true,
			  "dataConnectionsOff": false,
			  "f1": true,
			  "id": "positron.dataConnections.openPage",
			  "precondition": "positronDataConnections.enabled && positronWorkModes.enabled",
			  "workModesOff": false,
			}
		`);
	});
});
