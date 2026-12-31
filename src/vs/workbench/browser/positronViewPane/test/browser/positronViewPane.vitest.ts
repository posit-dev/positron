/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DEFAULT_PANE_HEADER_SIZE, setGlobalPaneHeaderSize } from '../../../../../base/browser/ui/splitview/paneview.js';
import { Event } from '../../../../../base/common/event.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { PositronViewPane } from '../../positronViewPane.js';

/** A view pane with nothing in its body. */
class TestViewPane extends PositronViewPane { }

/**
 * Lays a pane out, collapses it and expands it again.
 * @returns The largest size the pane asks for as it expands.
 */
function reopenSize(pane: PositronViewPane, size: number): number {
	pane.render();
	pane.layout(size);
	pane.setExpanded(false);
	const sizes: number[] = [];
	const listener = pane.onDidChange(() => sizes.push(pane.minimumSize));
	pane.setExpanded(true);
	listener.dispose();
	return Math.max(...sizes);
}

describe('PositronViewPane', () => {
	// The pane's location sets its orientation: side by side in the panel, stacked elsewhere.
	let location = ViewContainerLocation.AuxiliaryBar;
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IViewDescriptorService, {
			getViewLocationById: () => location,
			getViewDescriptorById: () => null,
			getViewContainerByViewId: () => null,
			getDefaultContainerById: () => null,
			getViewContainerModel: () => stubInterface<IViewContainerModel>({ title: 'Test', onDidChangeContainerInfo: Event.None }),
			onDidChangeLocation: Event.None,
		})
		.build();

	afterEach(() => {
		location = ViewContainerLocation.AuxiliaryBar;
		setGlobalPaneHeaderSize(DEFAULT_PANE_HEADER_SIZE);
	});

	function createPane(): PositronViewPane {
		const pane = ctx.instantiationService.createInstance(TestViewPane, {
			id: 'test.positronViewPane',
			title: 'Test',
			expanded: true,
			openFromCollapsedSize: 50,
		});
		ctx.disposables.add(pane);
		return pane;
	}

	it.each([DEFAULT_PANE_HEADER_SIZE, 28])('reopens at the size it had before it collapsed, with a %ipx header', headerSize => {
		setGlobalPaneHeaderSize(headerSize);
		const pane = createPane();

		expect(reopenSize(pane, 300)).toBe(300);
	});

	it('reopens at the width it had before it collapsed, in a row of panes side by side', () => {
		setGlobalPaneHeaderSize(28);
		location = ViewContainerLocation.Panel;
		const pane = createPane();
		pane.orthogonalSize = 200;

		expect(reopenSize(pane, 300)).toBe(300);
	});
});
