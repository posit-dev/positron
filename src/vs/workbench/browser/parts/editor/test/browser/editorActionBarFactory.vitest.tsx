/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ModifierKeyEmitter } from '../../../../../../base/browser/dom.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { CommandCenter } from '../../../../../../platform/commandCenter/common/commandCenter.js';
import { IMenu, IMenuActionOptions, IMenuService, MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../../test/vitest/stubInterface.js';
import { PositronActionBarContextProvider } from '../../../../../../platform/positronActionBar/browser/positronActionBarContext.js';
import { GroupModelChangeKind } from '../../../../../common/editor.js';
import { IGroupModelChangeEvent } from '../../../../../common/editor/editorGroupModel.js';
import { DiffEditorInput } from '../../../../../common/editor/diffEditorInput.js';
import { TestEditorInput } from '../../../../../test/browser/workbenchTestServices.js';
import { IEditorGroupView } from '../../editor.js';
import { EditorActionBar } from '../../editorActionBar.js';
import { EditorActionBarFactory } from '../../editorActionBarFactory.js';

describe('EditorActionBarFactory', () => {
	const ctx = createTestContainer().withWorkbenchServices().build();

	it('forwards the modified-side URI as the menu action argument for diff editors', () => {
		// The save-conflict editor is a DiffEditorInput, whose `resource` getter returns
		// undefined when the two sides differ. The factory must resolve the primary
		// (modified) side's URI instead, otherwise EditorTitle commands like
		// acceptLocalChanges receive undefined and silently no-op. See discussion #14397.
		const original = ctx.disposables.add(new TestEditorInput(URI.file('/conflict-resolution/file.ts'), 'test.original'));
		const modified = ctx.disposables.add(new TestEditorInput(URI.file('/workspace/file.ts'), 'test.modified'));
		const diffInput = ctx.disposables.add(
			ctx.instantiationService.createInstance(DiffEditorInput, undefined, undefined, original, modified, undefined)
		);

		// A diff editor exposes no single resource: this is the trap that broke the buttons.
		expect(diffInput.resource).toBeUndefined();

		// Capture the options the factory passes when it reads the EditorTitle menu actions.
		const capturedArgs: Array<unknown> = [];
		const menu = stubInterface<IMenu>({
			onDidChange: Event.None,
			getActions: (options?: IMenuActionOptions) => {
				capturedArgs.push(options?.args?.[0]);
				return [];
			},
			dispose: () => { },
		});
		const menuService = stubInterface<IMenuService>({ createMenu: () => menu });

		const group = stubInterface<IEditorGroupView>({
			id: 1,
			activeEditor: diffInput,
			activeEditorPane: undefined,
			getIndexOfEditor: () => 0,
			scopedContextKeyService: ctx.get(IContextKeyService),
			onDidActiveEditorChange: Event.None,
			onDidModelChange: Event.None,
		});

		const factory = ctx.disposables.add(new EditorActionBarFactory(
			group,
			ctx.get(IContextKeyService),
			ctx.get(IKeybindingService),
			menuService,
		));
		factory.create();

		// Every menu read forwards the modified-side URI first, never undefined.
		expect(capturedArgs.length).toBeGreaterThan(0);
		expect(capturedArgs.every(arg => arg === modified.resource)).toBe(true);
	});
});

describe('EditorActionBarFactory split-button dedup', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	// ActionBarActionButton lazily creates the process-global ModifierKeyEmitter
	// singleton on first render; dispose it so the leak tracker stays clean.
	afterEach(() => ModifierKeyEmitter.disposeInstance());

	// A MenuItemAction for a command id/title. No icon, so the factory renders a
	// text label (matching how the Quarto Preview primary is registered).
	const menuItem = (id: string, title: string) =>
		ctx.instantiationService.createInstance(MenuItemAction, { id, title }, undefined, undefined, undefined, undefined);

	// Render the factory output the way production does: inside the action bar
	// context provider, with React services from the RTL renderer.
	const renderActionBar = (actionsByMenu: Map<MenuId, [string, IAction[]][]>) => {
		const menuService = stubInterface<IMenuService>({
			createMenu: (id: MenuId) => stubInterface<IMenu>({
				onDidChange: Event.None,
				getActions: () => (actionsByMenu.get(id) ?? []) as ReturnType<IMenu['getActions']>,
				dispose: () => { },
			}),
		});
		const group = stubInterface<IEditorGroupView>({
			id: 1,
			activeEditor: ctx.disposables.add(new TestEditorInput(URI.file('/workspace/report.qmd'), 'test.qmd')),
			activeEditorPane: undefined,
			getIndexOfEditor: () => 0,
			scopedContextKeyService: ctx.get(IContextKeyService),
			onDidActiveEditorChange: Event.None,
			onDidModelChange: Event.None,
		});
		const factory = ctx.disposables.add(new EditorActionBarFactory(
			group, ctx.get(IContextKeyService), ctx.get(IKeybindingService), menuService,
		));
		return rtl.render(
			<PositronActionBarContextProvider>
				{factory.create()}
			</PositronActionBarContextProvider>
		);
	};

	// Project the Preview action-bar buttons the same way the DevTools diagnostic
	// does in the running app: split buttons are a wrapping DIV with a primary +
	// chevron; plain buttons are a single BUTTON. Filtered to Preview controls so
	// unrelated buttons (e.g. the always-present "Move into new window") can't
	// affect the assertion.
	const previewButtons = (container: HTMLElement) =>
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- structural split-vs-plain shape has no role/testid; mirrors the app DevTools projection
		[...container.querySelectorAll('.action-bar-button')].map(el => ({
			kind: el.tagName === 'DIV' ? 'split' : 'plain',
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- see above
			primary: (el.querySelector('.action-bar-button-action-button') ?? el).getAttribute('aria-label'),
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- see above
			chevron: el.querySelector('.action-bar-button-drop-down-button')?.getAttribute('aria-label') ?? undefined,
		})).filter(b => /preview/i.test(b.primary ?? '') || /preview/i.test(b.chevron ?? ''));

	// The Quarto extension contributes `quarto.preview` to editor/title/run
	// (MenuId.EditorTitleRun), where the factory renders it as a plain button.
	const extensionPreview = () => new SubmenuItemAction(
		{ submenu: MenuId.EditorTitleRun, title: 'Run or Debug...', isSplitButton: { togglePrimaryAction: true } },
		undefined,
		[menuItem('quarto.preview', 'Preview')],
	);

	// Positron core contributes a `quarto.preview` + `quarto.previewFormat` split
	// button to EditorActionsLeft.
	const corePreviewSplit = () => new SubmenuItemAction(
		{ submenu: MenuId.PositronQuartoPreviewMenu, title: 'Preview', isSplitButton: true },
		undefined,
		[menuItem('quarto.preview', 'Preview'), menuItem('quarto.previewFormat', 'Preview Format...')],
	);

	it('renders the extension preview alone as a plain button', () => {
		// Control: with only the extension's editor/title/run contribution and no
		// core split button, the factory renders a single plain Preview button.
		const { container } = renderActionBar(new Map<MenuId, [string, IAction[]][]>([
			[MenuId.EditorTitle, [['navigation', [extensionPreview()]]]],
		]));

		expect(previewButtons(container)).toMatchInlineSnapshot(`
			[
			  {
			    "chevron": undefined,
			    "kind": "plain",
			    "primary": "Preview",
			  },
			]
		`);
	});

	it('collapses the extension and core quarto.preview into a single split button', () => {
		// On a document where both contribute the factory dedups by command id,
		// so the result is one split button (the core one, with the format dropdown),
		// not a duplicate plain "Preview" and not a standalone "Preview Format..."
		// button. This is the behavior Positron relies on.
		const { container } = renderActionBar(new Map<MenuId, [string, IAction[]][]>([
			[MenuId.EditorTitle, [['navigation', [extensionPreview()]]]],
			[MenuId.EditorActionsLeft, [['navigation', [corePreviewSplit()]]]],
		]));

		expect(previewButtons(container)).toMatchInlineSnapshot(`
			[
			  {
			    "chevron": "Preview",
			    "kind": "split",
			    "primary": "Preview",
			  },
			]
		`);
	});
});

describe('EditorActionBarFactory "Move into new window" button', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	afterEach(() => ModifierKeyEmitter.disposeInstance());

	it('moves the active editor of its own group, not the active group', async () => {
		// Action bar buttons don't take focus, so in a split the active group can be a different
		// one. The button has to tell the command which group it belongs to.
		// The button stays disabled unless its command is known.
		CommandCenter.addCommandInfo({ id: 'workbench.action.moveEditorToNewWindow', title: 'Move Editor into New Window' });
		const editor = ctx.disposables.add(new TestEditorInput(URI.file('/workspace/b.R'), 'test.R'));
		const menuService = stubInterface<IMenuService>({
			createMenu: () => stubInterface<IMenu>({
				onDidChange: Event.None,
				getActions: () => [],
				dispose: () => { },
			}),
		});
		const group = stubInterface<IEditorGroupView>({
			id: 7,
			activeEditor: editor,
			activeEditorPane: undefined,
			getIndexOfEditor: candidate => candidate === editor ? 2 : -1,
			scopedContextKeyService: ctx.get(IContextKeyService),
			onDidActiveEditorChange: Event.None,
			onDidModelChange: Event.None,
		});
		const factory = ctx.disposables.add(new EditorActionBarFactory(
			group, ctx.get(IContextKeyService), ctx.get(IKeybindingService), menuService,
		));
		const executeCommand = vi.spyOn(ctx.get(ICommandService), 'executeCommand').mockResolvedValue(undefined);
		rtl.render(
			<PositronActionBarContextProvider>
				{factory.create()}
			</PositronActionBarContextProvider>
		);

		const user = userEvent.setup();
		await user.click(screen.getByRole('button', { name: 'Move into new window' }));

		expect(executeCommand).toHaveBeenCalledWith('workbench.action.moveEditorToNewWindow', { groupId: 7, editorIndex: 2 });
	});
});

describe('EditorActionBarFactory menu actions', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);
	let onDidModelChange: Emitter<IGroupModelChangeEvent>;

	beforeEach(() => {
		onDidModelChange = ctx.disposables.add(new Emitter<IGroupModelChangeEvent>());
	});
	afterEach(() => ModifierKeyEmitter.disposeInstance());

	// With `workbench.editor.showTabs` set to `single` or `none`, the Close button of an
	// editor moves into the action bar. The Close command finds its editor from the
	// command arguments. A diff's URI alone matches a plain editor for the same file (or
	// nothing), so the action bar must also say which group and editor it belongs to.
	// See https://github.com/posit-dev/positron/issues/17990.
	const renderDiffActionBar = () => {
		const original = ctx.disposables.add(new TestEditorInput(URI.file('/workspace/a.txt.orig'), 'test.original'));
		const modified = ctx.disposables.add(new TestEditorInput(URI.file('/workspace/a.txt'), 'test.modified'));
		const diffInput = ctx.disposables.add(
			ctx.instantiationService.createInstance(DiffEditorInput, undefined, undefined, original, modified, undefined)
		);
		let diffIndex = 1;
		const menuService = stubInterface<IMenuService>({
			createMenu: (id: MenuId) => stubInterface<IMenu>({
				onDidChange: Event.None,
				// Build the Close action the way the menu service does: with the options
				// that the factory passes.
				getActions: (options?: IMenuActionOptions) => id === MenuId.EditorTitle ?
					[['navigation', [ctx.instantiationService.createInstance(
						MenuItemAction,
						{ id: 'workbench.action.closeActiveEditor', title: 'Close' },
						undefined,
						options,
						undefined,
						undefined,
					)]]] :
					[],
				dispose: () => { },
			}),
		});
		const group = stubInterface<IEditorGroupView>({
			id: 7,
			activeEditor: diffInput,
			activeEditorPane: undefined,
			getIndexOfEditor: candidate => candidate === diffInput ? diffIndex : -1,
			scopedContextKeyService: ctx.get(IContextKeyService),
			onDidActiveEditorChange: Event.None,
			onDidModelChange: onDidModelChange.event,
		});
		const factory = ctx.disposables.add(new EditorActionBarFactory(
			group, ctx.get(IContextKeyService), ctx.get(IKeybindingService), menuService,
		));
		const executeCommand = vi.spyOn(ctx.get(ICommandService), 'executeCommand').mockResolvedValue(undefined);
		// EditorActionBar re-renders when the factory reports that its actions changed.
		rtl.render(<EditorActionBar editorActionBarFactory={factory} />);
		return {
			modified,
			executeCommand,
			setDiffIndex: (index: number) => { diffIndex = index; },
		};
	};

	it('passes its own group and editor to the Close command of a diff editor', async () => {
		const { modified, executeCommand } = renderDiffActionBar();

		const user = userEvent.setup();
		await user.click(screen.getByRole('button', { name: 'Close' }));

		expect(executeCommand).toHaveBeenCalledWith(
			'workbench.action.closeActiveEditor',
			modified.resource,
			{ groupId: 7, editorIndex: 1 },
		);
	});

	it('passes the new editor index after an editor opens before the diff', async () => {
		const { modified, executeCommand, setDiffIndex } = renderDiffActionBar();

		// An editor opens in the background at index 0, so the diff moves to index 2
		// without a change of the active editor.
		setDiffIndex(2);
		act(() => onDidModelChange.fire({ kind: GroupModelChangeKind.EDITOR_OPEN, editorIndex: 0 }));

		const user = userEvent.setup();
		await user.click(screen.getByRole('button', { name: 'Close' }));

		expect(executeCommand).toHaveBeenCalledWith(
			'workbench.action.closeActiveEditor',
			modified.resource,
			{ groupId: 7, editorIndex: 2 },
		);
	});
});
