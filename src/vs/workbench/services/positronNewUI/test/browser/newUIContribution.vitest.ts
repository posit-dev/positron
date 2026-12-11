/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import type { Mock } from 'vitest';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IVisibleEditorPane } from '../../../../common/editor.js';
import { IPaneComposite } from '../../../../common/panecomposite.js';
import { IEditorGroup, IEditorGroupsService } from '../../../editor/common/editorGroupsService.js';
import { IEditorService } from '../../../editor/common/editorService.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../panecomposite/browser/panecomposite.js';
import { DEFAULT_COMMANDS_TO_SKIP_SHELL } from '../../../../contrib/terminal/common/terminal.js';
import { PositronNewUIStartupContribution, TOGGLE_RIGHT_COLUMN_COMMAND_ID, toggleRightColumn } from '../../browser/newUI.contribution.js';
import { setNewUIEnabled } from '../../common/newUIStartup.js';

describe('New UI contribution', () => {
	const ctx = createLightTestContainer().build();

	let contextKeyService: MockContextKeyService;
	let layoutRestored: DeferredPromise<void>;
	let visibleParts: Set<Parts>;
	let rightColumnMaximized: boolean;
	let setPartHidden: Mock<(hidden: boolean, part: Parts) => void>;
	let setAuxiliaryBarMaximized: Mock<(maximized: boolean) => boolean>;
	let focusEditor: Mock<() => void>;
	let focusSidebarView: Mock<() => void>;
	let focusPart: Mock<(part: Parts) => void>;
	let focusEditorGroup: Mock<() => void>;
	let activeEditor: IVisibleEditorPane | undefined;
	let partVisibilityEmitter: Emitter<IPartVisibilityChangeEvent>;
	let maximizedEmitter: Emitter<void>;
	let rightColumnElement: HTMLElement;

	beforeEach(() => {
		setNewUIEnabled(true);
		contextKeyService = new MockContextKeyService();
		layoutRestored = new DeferredPromise();
		visibleParts = new Set([Parts.EDITOR_PART, Parts.SIDEBAR_PART]);
		rightColumnMaximized = false;
		setPartHidden = vi.fn((hidden: boolean, part: Parts) => {
			if (hidden) {
				visibleParts.delete(part);
			} else {
				visibleParts.add(part);
			}
		});
		setAuxiliaryBarMaximized = vi.fn((maximized: boolean) => {
			rightColumnMaximized = maximized;
			return true;
		});
		focusEditor = vi.fn();
		focusSidebarView = vi.fn();
		focusPart = vi.fn();
		focusEditorGroup = vi.fn();
		activeEditor = undefined;
		partVisibilityEmitter = ctx.disposables.add(new Emitter<IPartVisibilityChangeEvent>());
		maximizedEmitter = ctx.disposables.add(new Emitter<void>());
		rightColumnElement = document.createElement('div');
		document.body.appendChild(rightColumnElement);

		const inst = ctx.instantiationService;
		inst.stub(IContextKeyService, contextKeyService);
		inst.stub(IEditorService, stubInterface<IEditorService>({
			get activeEditorPane() { return activeEditor; },
		}));
		inst.stub(IEditorGroupsService, stubInterface<IEditorGroupsService>({
			get activeGroup() { return stubInterface<IEditorGroup>({ focus: focusEditorGroup }); },
		}));
		inst.stub(IPaneCompositePartService, stubInterface<IPaneCompositePartService>({
			getActivePaneComposite: () => stubInterface<IPaneComposite>({ focus: focusSidebarView }),
		}));
		inst.stub(IWorkbenchLayoutService, stubInterface<IWorkbenchLayoutService>({
			get whenRestored() { return layoutRestored.p; },
			isVisible: ((part: Parts) => visibleParts.has(part)) as IWorkbenchLayoutService['isVisible'],
			setPartHidden,
			focusPart: focusPart as IWorkbenchLayoutService['focusPart'],
			isAuxiliaryBarMaximized: () => rightColumnMaximized,
			setAuxiliaryBarMaximized,
			onDidChangePartVisibility: partVisibilityEmitter.event,
			onDidChangeAuxiliaryBarMaximized: maximizedEmitter.event,
			getContainer: (() => rightColumnElement) as IWorkbenchLayoutService['getContainer'],
		}));
	});

	afterEach(() => {
		setNewUIEnabled(false);
		rightColumnElement.remove();
	});

	/** Creates the contribution and lets the layout restore. */
	async function createContribution(): Promise<PositronNewUIStartupContribution> {
		const contribution = ctx.disposables.add(ctx.instantiationService.createInstance(PositronNewUIStartupContribution));
		layoutRestored.complete();
		await timeout(0);
		return contribution;
	}

	/** Shows the bottom panel the way the layout does, as a command would. */
	function showBottomPanel(): void {
		if (rightColumnMaximized) {
			// The layout leaves the right column's maximized state first.
			rightColumnMaximized = false;
			maximizedEmitter.fire();
		}
		visibleParts.add(Parts.PANEL_PART);
		partVisibilityEmitter.fire({ partId: Parts.PANEL_PART, visible: true });
	}

	function runToggle(): void {
		ctx.instantiationService.invokeFunction(accessor => toggleRightColumn(accessor));
	}

	describe('startup', () => {
		it('with the setting off, the contribution sets nothing and listens to nothing', async () => {
			setNewUIEnabled(false);
			// A layout service that throws on any read, so the test fails if the contribution touches it.
			ctx.instantiationService.stub(IWorkbenchLayoutService, stubInterface<IWorkbenchLayoutService>());
			await createContribution();

			expect({
				enabledKey: contextKeyService.getContextKeyValue('positronNewUI.enabled'),
				listensToPanel: partVisibilityEmitter.hasListeners(),
				listensToMaximize: maximizedEmitter.hasListeners(),
			}).toEqual({ enabledKey: undefined, listensToPanel: false, listensToMaximize: false });
		});

		it('sets the context key with the New UI on', async () => {
			await createContribution();
			expect(contextKeyService.getContextKeyValue('positronNewUI.enabled')).toBe(true);
		});
	});

	describe('no bottom panel', () => {
		it('bottom panel re-hides and restores focus', async () => {
			await createContribution();
			const input = document.createElement('textarea');
			document.body.appendChild(input);
			input.focus();

			showBottomPanel();
			// Showing the panel moved focus away.
			input.blur();
			await timeout(0);

			expect({ panelVisible: visibleParts.has(Parts.PANEL_PART), focused: document.activeElement === input, remaximized: setAuxiliaryBarMaximized.mock.calls.length })
				.toEqual({ panelVisible: false, focused: true, remaximized: 0 });
			input.remove();
		});

		it('bottom panel re-hides and gives focus to nothing when the focused element went away', async () => {
			await createContribution();
			const input = document.createElement('textarea');
			document.body.appendChild(input);
			input.focus();

			showBottomPanel();
			input.remove();
			await timeout(0);

			expect({ panelVisible: visibleParts.has(Parts.PANEL_PART), focused: document.activeElement === input }).toEqual({ panelVisible: false, focused: false });
		});

		it('bottom panel re-hide keeps the right column maximized', async () => {
			rightColumnMaximized = true;
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			await createContribution();

			showBottomPanel();
			await timeout(0);

			expect({ panelVisible: visibleParts.has(Parts.PANEL_PART), maximized: rightColumnMaximized }).toEqual({ panelVisible: false, maximized: true });
		});

		it('bottom panel re-hide keeps the right column maximized when the saved layout had the panel open', async () => {
			rightColumnMaximized = true;
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			await createContribution();

			// Leaving the maximized state shows the saved panel before the layout
			// reports the change.
			rightColumnMaximized = false;
			visibleParts.add(Parts.PANEL_PART);
			partVisibilityEmitter.fire({ partId: Parts.PANEL_PART, visible: true });
			maximizedEmitter.fire();
			await timeout(0);

			expect({ panelVisible: visibleParts.has(Parts.PANEL_PART), maximized: rightColumnMaximized }).toEqual({ panelVisible: false, maximized: true });
		});

		it('leaves the right column restored when the panel is reported as shown but stays hidden', async () => {
			rightColumnMaximized = true;
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			await createContribution();

			// Leaving the maximized state shows the editor area. The grid then reports the
			// hidden bottom panel next to it as shown.
			rightColumnMaximized = false;
			partVisibilityEmitter.fire({ partId: Parts.PANEL_PART, visible: true });
			maximizedEmitter.fire();
			await timeout(0);

			expect({ maximizeCalls: setAuxiliaryBarMaximized.mock.calls, hideCalls: setPartHidden.mock.calls }).toEqual({ maximizeCalls: [], hideCalls: [] });
		});

		it('does not maximize the right column when the user restored it earlier', async () => {
			rightColumnMaximized = true;
			await createContribution();
			rightColumnMaximized = false;
			maximizedEmitter.fire();
			await timeout(0);

			showBottomPanel();
			await timeout(0);

			expect(setAuxiliaryBarMaximized).not.toHaveBeenCalled();
		});
	});

	describe('toggleRightColumn', () => {
		it('toggleRightColumn hides and moves focus out', () => {
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			activeEditor = stubInterface<IVisibleEditorPane>({ focus: focusEditor });
			const button = document.createElement('button');
			rightColumnElement.appendChild(button);
			button.focus();

			runToggle();

			expect({ visible: visibleParts.has(Parts.AUXILIARYBAR_PART), editor: focusEditor.mock.calls.length, sidebar: focusSidebarView.mock.calls.length })
				.toEqual({ visible: false, editor: 1, sidebar: 0 });
		});

		it('toggleRightColumn hides and moves focus to the left column\'s view when no editor is open', () => {
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			const button = document.createElement('button');
			rightColumnElement.appendChild(button);
			button.focus();

			runToggle();

			expect({ visible: visibleParts.has(Parts.AUXILIARYBAR_PART), sidebar: focusSidebarView.mock.calls.length }).toEqual({ visible: false, sidebar: 1 });
		});

		it('toggleRightColumn hides and moves focus to the editor group when no editor is open and the left column is closed', () => {
			visibleParts.delete(Parts.SIDEBAR_PART);
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			const button = document.createElement('button');
			rightColumnElement.appendChild(button);
			button.focus();

			runToggle();

			expect({ visible: visibleParts.has(Parts.AUXILIARYBAR_PART), sidebar: focusSidebarView.mock.calls.length, editorGroup: focusEditorGroup.mock.calls.length })
				.toEqual({ visible: false, sidebar: 0, editorGroup: 1 });
		});

		it('toggleRightColumn hides and focuses the editor', () => {
			// Focus is outside the right column. The layout's own hide focuses
			// the editor (focusPanelOrEditor), so the command must not move it.
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			activeEditor = stubInterface<IVisibleEditorPane>({ focus: focusEditor });
			const input = document.createElement('input');
			document.body.appendChild(input);
			input.focus();

			runToggle();

			expect({ hidden: setPartHidden.mock.calls, editor: focusEditor.mock.calls.length, sidebar: focusSidebarView.mock.calls.length })
				.toEqual({ hidden: [[true, Parts.AUXILIARYBAR_PART]], editor: 0, sidebar: 0 });
			input.remove();
		});

		it('toggleRightColumn shows the column and focuses it, with or without an open tab', () => {
			runToggle();

			// The layout decides what gets focus: the active view group, or the views list.
			expect({ visible: visibleParts.has(Parts.AUXILIARYBAR_PART), focused: focusPart.mock.calls }).toEqual({ visible: true, focused: [[Parts.AUXILIARYBAR_PART]] });
		});

		it('toggleRightColumn does nothing with the setting off, whether the column shows or not', () => {
			setNewUIEnabled(false);

			runToggle();
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			runToggle();

			expect({ visible: visibleParts.has(Parts.AUXILIARYBAR_PART), hidden: setPartHidden.mock.calls, focused: focusPart.mock.calls })
				.toEqual({ visible: true, hidden: [], focused: [] });
		});

		it('runs from the terminal, which does not send the key to the shell', () => {
			expect(DEFAULT_COMMANDS_TO_SKIP_SHELL).toContain(TOGGLE_RIGHT_COLUMN_COMMAND_ID);
		});
	});
});
