/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useState } from 'react';
import { screen, waitFor } from '@testing-library/react';
import { Dimension } from '../../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { groupBesideSetupPage, openPositronSetupPage, PositronSetupPageInput, PositronSetupPageSerializer } from '../../positronSetupPage.js';
import { PositronReactSetupPagePane } from '../../positronReactSetupPagePane.js';

const TYPE_ID = 'test.setupPage';

class TestPageInput extends PositronSetupPageInput {
	constructor() {
		super('testPage');
	}

	override get typeId(): string {
		return TYPE_ID;
	}

	override getName(): string {
		return 'Test Page';
	}
}

class OtherPageInput extends PositronSetupPageInput {
	constructor() {
		super('otherPage');
	}

	override get typeId(): string {
		return 'test.otherPage';
	}
}

// Shows the size its container reports, and counts the times the container asked for focus.
const SizeReport = ({ container }: { container: IReactComponentContainer }) => {
	const [size, setSize] = useState('0x0');
	const [focusCount, setFocusCount] = useState(0);
	useEffect(() => {
		const sizeListener = container.onSizeChanged(({ width, height }) => setSize(`${width}x${height}`));
		const focusListener = container.onFocused(() => setFocusCount(count => count + 1));
		return () => {
			sizeListener.dispose();
			focusListener.dispose();
		};
	}, [container]);
	return <div>{`size ${size}, focused ${focusCount}`}</div>;
};

class TestPagePane extends PositronReactSetupPagePane {
	shownCount = 0;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super('test.setupPagePane', 'test-setup-page', group, telemetryService, themeService, storageService);
	}

	protected override renderPage() {
		return <SizeReport container={this} />;
	}

	protected override onDidShow(): void {
		this.shownCount++;
	}
}

describe('setup page input', () => {
	const ctx = createTestContainer().build();

	it('names a fixed resource, and matches any input of the same page only', () => {
		const first = ctx.disposables.add(new TestPageInput());
		const second = ctx.disposables.add(new TestPageInput());
		const other = ctx.disposables.add(new OtherPageInput());

		expect({
			resource: first.resource.toString(),
			matchesSamePage: first.matches(second),
			matchesOtherPage: first.matches(other),
		}).toEqual({ resource: 'positron-setup:/testPage', matchesSamePage: true, matchesOtherPage: false });
	});

	describe('after a reload', () => {
		afterEach(() => setNewUIEnabled(false));

		it('restores as a fresh input of the page while the New UI is on', () => {
			setNewUIEnabled(true);
			const serializer = new PositronSetupPageSerializer(TestPageInput);
			const restored = serializer.deserialize();
			if (restored) {
				ctx.disposables.add(restored);
			}

			expect({ canSerialize: serializer.canSerialize(), typeId: restored?.typeId }).toEqual({ canSerialize: true, typeId: TYPE_ID });
		});

		it('is not restored while the New UI is off', () => {
			const serializer = new PositronSetupPageSerializer(TestPageInput);

			expect(serializer.deserialize()).toBeUndefined();
		});
	});
});

describe('openPositronSetupPage', () => {
	const ctx = createTestContainer().build();

	function editorServiceWith(editors: EditorInput[]) {
		const openEditor = vi.fn(async (_input: EditorInput, _options?: IEditorOptions) => undefined);
		const editorService = stubInterface<IEditorService>({ editors, openEditor: openEditor as unknown as IEditorService['openEditor'] });
		return { editorService, openEditor };
	}

	it('opens a new page pinned, taking focus unless asked not to', async () => {
		const { editorService, openEditor } = editorServiceWith([]);
		const createInput = vi.fn(() => ctx.disposables.add(new TestPageInput()));

		await openPositronSetupPage(editorService, TYPE_ID, createInput, false);

		expect({ created: createInput.mock.calls.length, options: openEditor.mock.calls[0][1] })
			.toEqual({ created: 1, options: { pinned: true, revealIfOpened: true, preserveFocus: false } });
	});

	it('brings the open page to front instead of opening a second', async () => {
		const open = ctx.disposables.add(new TestPageInput());
		const { editorService, openEditor } = editorServiceWith([open]);
		const createInput = vi.fn(() => ctx.disposables.add(new TestPageInput()));

		await openPositronSetupPage(editorService, TYPE_ID, createInput, true);

		expect({ created: createInput.mock.calls.length, input: openEditor.mock.calls[0][0] }).toEqual({ created: 0, input: open });
	});
});

describe('groupBesideSetupPage', () => {
	const ctx = createTestContainer().build();

	it('opens beside the page while it is the active editor, and in the active group otherwise', () => {
		const page = ctx.disposables.add(new TestPageInput());
		const other = ctx.disposables.add(new OtherPageInput());

		expect({
			pageActive: groupBesideSetupPage(stubInterface<IEditorService>({ activeEditor: page }), TYPE_ID),
			otherActive: groupBesideSetupPage(stubInterface<IEditorService>({ activeEditor: other }), TYPE_ID),
			noneActive: groupBesideSetupPage(stubInterface<IEditorService>({ activeEditor: undefined }), TYPE_ID),
		}).toEqual({ pageActive: SIDE_GROUP, otherActive: ACTIVE_GROUP, noneActive: ACTIVE_GROUP });
	});
});

describe('PositronReactSetupPagePane', () => {
	const ctx = createTestContainer().withReactServices().build();

	beforeEach(() => {
		// The pane renders through its own PositronReactRenderer, which reads the services singleton
		// rather than taking the services from a test renderer.
		PositronReactServices.services = ctx.reactServices;
	});

	async function openPane() {
		const pane = ctx.disposables.add(ctx.instantiationService.createInstance(TestPagePane, stubInterface<IEditorGroup>({})));
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		ctx.disposables.add({ dispose: () => parent.remove() });
		pane.create(parent);
		await pane.setInput(ctx.disposables.add(new TestPageInput()), undefined, {}, CancellationToken.None);
		return pane;
	}

	it('renders the page, and passes the tab\'s size to it', async () => {
		const pane = await openPane();
		expect(await screen.findByText('size 0x0, focused 0')).toBeInTheDocument();

		pane.layout(new Dimension(640, 480));

		expect(await screen.findByText('size 640x480, focused 0')).toBeInTheDocument();
		expect({ width: pane.width, height: pane.height }).toEqual({ width: 640, height: 480 });
	});

	it('delivers focus asked for before the page subscribed, once it subscribes', async () => {
		const pane = ctx.disposables.add(ctx.instantiationService.createInstance(TestPagePane, stubInterface<IEditorGroup>({})));
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		ctx.disposables.add({ dispose: () => parent.remove() });
		pane.create(parent);
		// The first open focuses the tab before React has mounted the page.
		const setting = pane.setInput(ctx.disposables.add(new TestPageInput()), undefined, {}, CancellationToken.None);
		pane.focus();
		await setting;

		await waitFor(() => expect(screen.getByText(/focused 1/)).toBeInTheDocument());
	});

	it('takes focus back when the focused element inside the page is removed', async () => {
		const pane = await openPane();
		pane.setVisible(true);
		// eslint-disable-next-line no-restricted-syntax -- the page's container has no role or text of its own.
		const container = document.querySelector<HTMLElement>('.test-setup-page')!;
		const button = document.createElement('button');
		container.appendChild(button);
		button.focus();

		// Chromium fires focusout on a focused element as it is removed; jsdom does not, so the
		// test fires it the way Chromium does, while the element is still attached.
		button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
		button.remove();

		await waitFor(() => expect(container).toHaveFocus());
	});

	it('unmounts the page when its tab closes, and renders it fresh when it opens again', async () => {
		const pane = await openPane();
		pane.focus();
		await waitFor(() => expect(screen.getByText(/focused 1/)).toBeInTheDocument());

		pane.clearInput();
		expect(screen.queryByText(/focused/)).not.toBeInTheDocument();

		await pane.setInput(ctx.disposables.add(new TestPageInput()), undefined, {}, CancellationToken.None);
		expect(await screen.findByText(/focused 0/)).toBeInTheDocument();
	});

	it('tells the page when it shows, each time', async () => {
		const pane = await openPane();

		pane.setVisible(true);
		pane.setVisible(false);
		pane.setVisible(true);

		expect({ shownCount: pane.shownCount, visible: pane.containerVisible }).toEqual({ shownCount: 2, visible: true });
	});
});
