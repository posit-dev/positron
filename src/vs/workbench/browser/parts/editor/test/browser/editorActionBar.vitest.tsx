/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../../base/browser/window.js';
import { Event } from '../../../../../../base/common/event.js';
import { stubInterface } from '../../../../../../test/vitest/stubInterface.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { setNewUIEnabled } from '../../../../../services/positronNewUI/common/newUIStartup.js';
import { EditorActionBar } from '../../editorActionBar.js';
import { EditorActionBarFactory } from '../../editorActionBarFactory.js';
import { EditorGroupContext } from '../../editorGroupContext.js';

describe('EditorActionBar', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);
	const create = vi.fn<EditorActionBarFactory['create']>(() => <div />);
	const factory = stubInterface<EditorActionBarFactory>({ onDidActionsChange: Event.None, create });

	beforeEach(() => create.mockClear());
	afterEach(() => setNewUIEnabled(false));

	/** Renders the action bar for an editor group in a separate window. */
	function renderInSeparateWindow(): void {
		const editorGroup = stubInterface<IEditorGroup>({ windowId: mainWindow.vscodeWindowId + 1 });
		rtl.render(
			<EditorGroupContext.Provider value={editorGroup}>
				<EditorActionBar editorActionBarFactory={factory} />
			</EditorGroupContext.Provider>
		);
	}

	it('setting off: the first render cannot tell which window it is in', () => {
		renderInSeparateWindow();

		expect(create.mock.calls).toEqual([[undefined]]);
	});

	it('setting on: the first render knows it is in a separate window', () => {
		setNewUIEnabled(true);

		renderInSeparateWindow();

		expect(create.mock.calls).toEqual([[true]]);
	});

	it('setting on: an editor group in the main window is not in a separate window', () => {
		setNewUIEnabled(true);

		rtl.render(
			<EditorGroupContext.Provider value={stubInterface<IEditorGroup>({ windowId: mainWindow.vscodeWindowId })}>
				<EditorActionBar editorActionBarFactory={factory} />
			</EditorGroupContext.Provider>
		);

		expect(create.mock.calls).toEqual([[false]]);
	});
});
