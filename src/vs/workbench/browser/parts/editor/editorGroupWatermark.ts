/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, h } from '../../../../base/browser/dom.js';
import { KeybindingLabel } from '../../../../base/browser/ui/keybindingLabel/keybindingLabel.js';
import { coalesce, shuffle } from '../../../../base/common/arrays.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { isMacintosh, isWeb, OS } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../platform/storage/common/storage.js';
import { defaultKeybindingLabelStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
// --- Start Positron ---
// eslint-disable-next-line no-duplicate-imports
import { addDisposableListener } from '../../../../base/browser/dom.js';
// eslint-disable-next-line no-duplicate-imports
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { URI } from '../../../../base/common/uri.js';
import { IPositronDocsService } from '../../../services/positronDocs/browser/positronDocsService.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
// eslint-disable-next-line no-duplicate-imports
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { EmptyStateMount, IPositronEmptyStateService } from '../../../services/positronEmptyState/browser/positronEmptyStateService.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
// --- End Positron ---

interface WatermarkEntry {
	readonly id: string;
	readonly text: string;
	readonly when?: {
		native?: ContextKeyExpression;
		web?: ContextKeyExpression;
	};
}

// --- Start Positron ---
// Do not show the upstream Copilot chat entry on the empty editor screen.
// const showChatContextKey = ContextKeyExpr.and(ContextKeyExpr.equals('chatSetupHidden', false), ContextKeyExpr.equals('chatSetupDisabledInWorkspace', false));
// const openChat: WatermarkEntry = { text: localize('watermark.openChat', "Open Chat"), id: 'workbench.action.chat.open', when: { native: showChatContextKey, web: showChatContextKey } };
// --- End Positron ---
const showCommands: WatermarkEntry = { text: localize('watermark.showCommands', "Show All Commands"), id: 'workbench.action.showCommands' };
const gotoFile: WatermarkEntry = { text: localize('watermark.quickAccess', "Go to File"), id: 'workbench.action.quickOpen' };
const openFile: WatermarkEntry = { text: localize('watermark.openFile', "Open File"), id: 'workbench.action.files.openFile' };
const openFolder: WatermarkEntry = { text: localize('watermark.openFolder', "Open Folder"), id: 'workbench.action.files.openFolder' };
const openFileOrFolder: WatermarkEntry = { text: localize('watermark.openFileFolder', "Open File or Folder"), id: 'workbench.action.files.openFileFolder' };
const openRecent: WatermarkEntry = { text: localize('watermark.openRecent', "Open Recent"), id: 'workbench.action.openRecent' };
const newUntitledFile: WatermarkEntry = { text: localize('watermark.newUntitledFile', "New Untitled Text File"), id: 'workbench.action.files.newUntitledFile' };
const findInFiles: WatermarkEntry = { text: localize('watermark.findInFiles', "Find in Files"), id: 'workbench.action.findInFiles' };
// --- Start Positron ---
// Show the "Focus Console" entry instead of the upstream "Toggle Terminal" entry, since that is more relevant to Positron users.
// const toggleTerminal: WatermarkEntry = { text: localize({ key: 'watermark.toggleTerminal', comment: ['toggle is a verb here'] }, "Toggle Terminal"), id: 'workbench.action.terminal.toggleTerminal', when: { web: ContextKeyExpr.equals('terminalProcessSupported', true) } };
const focusConsole: WatermarkEntry = { text: localize('positron.watermark.focusConsole', "Focus Console"), id: 'workbench.action.positronConsole.focusConsole' };
// --- End Positron ---
const startDebugging: WatermarkEntry = { text: localize('watermark.startDebugging', "Start Debugging"), id: 'workbench.action.debug.start', when: { web: ContextKeyExpr.equals('terminalProcessSupported', true) } };
const openSettings: WatermarkEntry = { text: localize('watermark.openSettings', "Open Settings"), id: 'workbench.action.openSettings' };

const baseEntries: WatermarkEntry[] = [
	// --- Start Positron ---
	// Do not show the upstream Copilot chat entry on the empty editor screen.
	// openChat,
	// --- End Positron ---
	showCommands,
];

const emptyWindowEntries: WatermarkEntry[] = coalesce([
	...baseEntries,
	openRecent,
	...(isMacintosh && !isWeb ? [openFileOrFolder] : [openFile, openFolder]),
	isMacintosh && !isWeb ? newUntitledFile : undefined, // fill in one more on macOS to get to 5 entries
]);

const workspaceEntries: WatermarkEntry[] = [
	...baseEntries,
];

const otherEntries: WatermarkEntry[] = [
	gotoFile,
	findInFiles,
	startDebugging,
	// --- Start Positron ---
	// toggleTerminal,
	focusConsole,
	// --- End Positron ---
	openSettings,
];

export class EditorGroupWatermark extends Disposable {

	private static readonly CACHED_WHEN = 'editorGroupWatermark.whenConditions';
	private static readonly SETTINGS_KEY = 'workbench.tips.enabled';
	private static readonly MINIMUM_ENTRIES = 3;

	private readonly cachedWhen: { [when: string]: boolean };

	private readonly shortcuts: HTMLElement;
	private readonly toolbarContainer: HTMLElement;
	// --- Start Positron ---
	private readonly watermarkActions: HTMLElement;
	private readonly wrapper: HTMLElement;
	private readonly emptyStateContainer: HTMLElement;
	/** Draws the work modes empty state, while this watermark shows it. */
	private emptyStateMount: EmptyStateMount | undefined;
	/** The mount drawn now, so a render with the same mount keeps it and its focus. */
	private drawnEmptyStateMount: EmptyStateMount | undefined;
	private emptyStateDisposable: IDisposable | undefined;
	// --- End Positron ---
	private readonly transientDisposables = this._register(new DisposableStore());
	private readonly keybindingLabels = this._register(new DisposableStore());

	private enabled = false;
	private workbenchState: WorkbenchState;

	constructor(
		container: HTMLElement,
		// --- Start Positron ---
		// The group this watermark belongs to. Undefined in tests that make a
		// watermark on its own.
		group: IEditorGroup | undefined,
		// --- End Positron ---
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		// --- Start Positron ---
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IPositronDocsService private readonly docsService: IPositronDocsService,
		@IPositronEmptyStateService emptyStateService: IPositronEmptyStateService,
		// --- End Positron ---
	) {
		super();

		this.cachedWhen = this.storageService.getObject(EditorGroupWatermark.CACHED_WHEN, StorageScope.PROFILE, Object.create(null));
		this.workbenchState = this.contextService.getWorkbenchState();

		const elements = h('.editor-group-watermark-wrapper', [
			h('.editor-group-watermark-toolbar-container@toolbarContainer'),
			h('.editor-group-watermark', [
				h('.watermark-container', [
					h('.letterpress'),
					// --- Start Positron ---
					h('.positron-empty-state-container@emptyStateContainer'),
					h('.watermark-actions@watermarkActions'),
					// --- End Positron ---
					h('.shortcuts@shortcuts'),
				])
			])
		]);

		append(container, elements.root);
		this.shortcuts = elements.shortcuts;
		this.toolbarContainer = elements.toolbarContainer;
		// --- Start Positron ---
		this.watermarkActions = elements.watermarkActions;
		this.wrapper = elements.root;
		this.emptyStateContainer = elements.emptyStateContainer;
		this._register({ dispose: () => this.clearEmptyState() });
		// With work modes off, the service is never needed, and tests that
		// build an editor part may not provide it.
		if (group && isWorkModesEnabled()) {
			this._register(emptyStateService.registerWatermark({
				group,
				setEmptyState: mount => {
					this.emptyStateMount = mount;
					this.render();
				}
			}));
		}
		// --- End Positron ---

		this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, this.toolbarContainer, MenuId.EditorGroupWatermarkToolbar, {
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			highlightToggledItems: true,
			menuOptions: { shouldForwardArgs: true }
		}));

		this.registerListeners();

		this.render();
	}

	private registerListeners(): void {
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (
				e.affectsConfiguration(EditorGroupWatermark.SETTINGS_KEY) &&
				this.enabled !== this.configurationService.getValue<boolean>(EditorGroupWatermark.SETTINGS_KEY)
			) {
				this.render();
			}
		}));

		this._register(this.contextService.onDidChangeWorkbenchState(workbenchState => {
			if (this.workbenchState !== workbenchState) {
				this.workbenchState = workbenchState;
				this.render();
			}
		}));

		this._register(this.storageService.onWillSaveState(e => {
			if (e.reason === WillSaveStateReason.SHUTDOWN) {
				const entries = [...emptyWindowEntries, ...workspaceEntries, ...otherEntries];
				for (const entry of entries) {
					const when = isWeb ? entry.when?.web : entry.when?.native;
					if (when) {
						this.cachedWhen[entry.id] = this.contextKeyService.contextMatchesRules(when);
					}
				}

				this.storageService.store(EditorGroupWatermark.CACHED_WHEN, JSON.stringify(this.cachedWhen), StorageScope.PROFILE, StorageTarget.MACHINE);
			}
		}));
	}

	// --- Start Positron ---
	/**
	 * Renders the Positron action buttons shown above the keyboard shortcuts.
	 */
	private renderPositronActions(): void {
		const viewDocsButton = this.createActionButton(Codicon.linkExternal, localize('positron.watermark.viewDocumentation', "View Documentation"));
		this.transientDisposables.add(addDisposableListener(viewDocsButton, 'click', async () => {
			await this.openerService.open(URI.parse(this.docsService.baseUrl));
		}));

		const releaseNotesButton = this.createActionButton(Codicon.megaphone, localize('positron.watermark.releaseNotes', "Release Notes"));
		this.transientDisposables.add(addDisposableListener(releaseNotesButton, 'click', async () => {
			try {
				// Command id kept as a literal because workbench/browser code cannot
				// import from workbench/contrib; matches ShowCurrentReleaseNotesActionId
				// in vs/workbench/contrib/update/common/update.ts.
				await this.commandService.executeCommand('update.showCurrentReleaseNotes');
			} catch {
				// The command fetches the notes for this version and throws if
				// that fails, and it is not registered at all on builds without
				// a releaseNotesUrl. Open the hosted page instead.
				await this.openerService.open(URI.parse(this.docsService.getUrl('release-notes.html')));
			}
		}));
	}

	/** Removes the work modes empty state, if it is drawn. */
	private clearEmptyState(): void {
		this.emptyStateDisposable?.dispose();
		this.emptyStateDisposable = undefined;
		this.drawnEmptyStateMount = undefined;
		this.wrapper.classList.remove('positron-empty-state-active');
	}

	/**
	 * Draws the work modes empty state in place of the hints, along with the
	 * documentation and release notes buttons. Runs whatever
	 * `workbench.tips.enabled` says, because the empty state is how a mode
	 * starts, not a tip.
	 */
	private renderEmptyState(mount: EmptyStateMount): void {
		this.wrapper.classList.add('positron-empty-state-active');
		this.drawnEmptyStateMount = mount;
		this.emptyStateDisposable = mount(this.emptyStateContainer);
		this.renderPositronActions();
	}

	private createActionButton(icon: ThemeIcon, label: string): HTMLElement {
		const button = append(this.watermarkActions, $('button.watermark-action'));
		append(button, $(`span.watermark-action-icon${ThemeIcon.asCSSSelector(icon)}`));
		const labelElement = append(button, $('span.watermark-action-label'));
		labelElement.textContent = label;
		return button;
	}
	// --- End Positron ---

	private render(): void {
		this.enabled = this.configurationService.getValue<boolean>(EditorGroupWatermark.SETTINGS_KEY);

		// --- Start Positron ---
		// The empty state ignores the tips setting and the workbench state,
		// so keep it as drawn rather than rebuild it and lose focus.
		if (this.emptyStateMount && this.emptyStateMount === this.drawnEmptyStateMount) {
			return;
		}
		// --- End Positron ---

		clearNode(this.shortcuts);
		// --- Start Positron ---
		clearNode(this.watermarkActions);
		// --- End Positron ---
		this.transientDisposables.clear();

		// --- Start Positron ---
		this.clearEmptyState();
		if (this.emptyStateMount) {
			this.renderEmptyState(this.emptyStateMount);
			return;
		}
		// --- End Positron ---

		if (!this.enabled) {
			return;
		}

		// --- Start Positron ---
		this.renderPositronActions();
		// --- End Positron ---

		const entries = this.filterEntries(this.workbenchState !== WorkbenchState.EMPTY ? workspaceEntries : emptyWindowEntries);
		if (entries.length < EditorGroupWatermark.MINIMUM_ENTRIES) {
			const additionalEntries = this.filterEntries(otherEntries);
			shuffle(additionalEntries);
			entries.push(...additionalEntries.slice(0, EditorGroupWatermark.MINIMUM_ENTRIES - entries.length));
		}

		const box = append(this.shortcuts, $('.watermark-box'));

		const update = () => {
			clearNode(box);
			this.keybindingLabels.clear();

			for (const entry of entries) {
				const keys = this.keybindingService.lookupKeybinding(entry.id);
				if (!keys) {
					continue;
				}

				const dl = append(box, $('dl'));
				const dt = append(dl, $('dt'));
				dt.textContent = entry.text;

				const dd = append(dl, $('dd'));

				const label = this.keybindingLabels.add(new KeybindingLabel(dd, OS, { renderUnboundKeybindings: true, ...defaultKeybindingLabelStyles }));
				label.set(keys);
			}
		};

		update();
		this.transientDisposables.add(this.keybindingService.onDidUpdateKeybindings(update));
	}

	private filterEntries(entries: WatermarkEntry[]): WatermarkEntry[] {
		const filteredEntries = entries
			.filter(entry => {
				if (this.cachedWhen[entry.id]) {
					return true; // cached from previous session
				}

				const contextKey = isWeb ? entry.when?.web : entry.when?.native;
				return !contextKey /* works without context */ || this.contextKeyService.contextMatchesRules(contextKey);
			})
			.filter(entry => !!CommandsRegistry.getCommand(entry.id))
			.filter(entry => !!this.keybindingService.lookupKeybinding(entry.id));

		return filteredEntries;
	}
}
