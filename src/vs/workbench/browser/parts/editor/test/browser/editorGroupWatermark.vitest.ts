/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../../test/vitest/stubInterface.js';
import { IPositronDocsService } from '../../../../../services/positronDocs/browser/positronDocsService.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEmptyStateWatermark, IPositronEmptyStateService, PositronEmptyStateService } from '../../../../../services/positronEmptyState/browser/positronEmptyStateService.js';
import { EditorGroupWatermark } from '../../editorGroupWatermark.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { setWorkModesEnabled } from '../../../../../services/positronWorkModes/common/workModesStartup.js';

const DOCS_BASE_URL = 'https://positron.posit.co/docs';
const TIPS_ENABLED = 'workbench.tips.enabled';
const SHOW_RELEASE_NOTES_COMMAND = 'update.showCurrentReleaseNotes';

describe('EditorGroupWatermark', () => {
	const open = vi.fn(async (_resource: URI | string) => true);
	const executeCommand = vi.fn(async (_id: string) => undefined);
	let registeredWatermark: IEmptyStateWatermark | undefined;
	// Read through a function, so a test that clears it can still check it.
	const registered = () => registeredWatermark;

	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IOpenerService, stubInterface<IOpenerService>({ open }))
		.stub(ICommandService, stubInterface<ICommandService>({
			executeCommand: executeCommand as ICommandService['executeCommand'],
		}))
		.stub(IPositronDocsService, stubInterface<IPositronDocsService>({
			baseUrl: DOCS_BASE_URL,
			getUrl: (path?: string) => path ? `${DOCS_BASE_URL}/${path}` : DOCS_BASE_URL,
		}))
		.stub(IPositronEmptyStateService, stubInterface<IPositronEmptyStateService>({
			registerWatermark: (watermark: IEmptyStateWatermark) => {
				registeredWatermark = watermark;
				return Disposable.None;
			},
		}))
		.build();

	function renderWatermark(tipsEnabled: boolean, group?: IEditorGroup) {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		configurationService.setUserConfiguration(TIPS_ENABLED, tipsEnabled);

		const container = document.createElement('div');
		ctx.disposables.add(ctx.instantiationService.createInstance(EditorGroupWatermark, container, group));

		const setTipsEnabled = (enabled: boolean) => {
			configurationService.setUserConfiguration(TIPS_ENABLED, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire(
				stubInterface<IConfigurationChangeEvent>({ affectsConfiguration: () => true }));
		};

		// The watermark is a plain DOM class that renders into a detached container,
		// so there is no document-scoped `screen` for Testing Library to query.
		// eslint-disable-next-line no-restricted-syntax -- see comment above
		const actionButtons = () => Array.from(container.querySelectorAll<HTMLElement>('.watermark-action'));

		const buttonLabels = () => actionButtons().map(button => button.textContent);

		const clickButton = (label: string) => {
			const button = actionButtons().find(candidate => candidate.textContent === label);
			if (!button) {
				throw new Error(`No watermark action button labelled "${label}"`);
			}
			button.click();
		};

		// eslint-disable-next-line no-restricted-syntax -- see comment above
		const emptyState = () => container.querySelector<HTMLElement>('.positron-empty-state-container');

		return { setTipsEnabled, buttonLabels, clickButton, emptyState };
	}

	describe('action buttons', () => {
		it('renders the buttons when tips are enabled', () => {
			const { buttonLabels } = renderWatermark(true);

			expect(buttonLabels()).toEqual(['View Documentation', 'Release Notes']);
		});

		it('renders no buttons when tips are disabled', () => {
			const { buttonLabels } = renderWatermark(false);

			expect(buttonLabels()).toEqual([]);
		});

		it('renders each button once after tips are turned off and back on', () => {
			const { setTipsEnabled, buttonLabels } = renderWatermark(true);

			setTipsEnabled(false);
			setTipsEnabled(true);

			expect(buttonLabels()).toEqual(['View Documentation', 'Release Notes']);
		});
	});

	describe('View Documentation', () => {
		it('opens the documentation site', async () => {
			const { clickButton } = renderWatermark(true);

			clickButton('View Documentation');

			await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
			expect(open.mock.calls[0][0].toString()).toBe(DOCS_BASE_URL);
		});
	});

	describe('Release Notes', () => {
		it('runs the release notes command', async () => {
			const { clickButton } = renderWatermark(true);

			clickButton('Release Notes');

			await vi.waitFor(() => expect(executeCommand).toHaveBeenCalledWith(SHOW_RELEASE_NOTES_COMMAND));
			expect(open).not.toHaveBeenCalled();
		});

		it('opens the hosted release notes page when the command fails', async () => {
			// The command is missing on builds without a releaseNotesUrl, and throws
			// when the notes for this version cannot be fetched.
			executeCommand.mockRejectedValueOnce(new Error('no release notes available'));
			const { clickButton } = renderWatermark(true);

			clickButton('Release Notes');

			await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
			expect(open.mock.calls[0][0].toString()).toBe(`${DOCS_BASE_URL}/release-notes.html`);
		});
	});

	describe('work modes empty state', () => {
		const group = stubInterface<IEditorGroup>({});
		const mount = vi.fn((container: HTMLElement) => {
			container.textContent = 'Empty state';
			return toDisposable(() => container.textContent = '');
		});

		beforeEach(() => setWorkModesEnabled(true));
		afterEach(() => setWorkModesEnabled(false));

		it('does not register with work modes off', () => {
			setWorkModesEnabled(false);
			registeredWatermark = undefined;
			renderWatermark(true, group);

			expect(registered()).toBeUndefined();
		});

		it('registers with its group', () => {
			registeredWatermark = undefined;
			renderWatermark(true, group);

			expect(registered()?.group).toBe(group);
		});

		it('does not register without a group', () => {
			registeredWatermark = undefined;
			renderWatermark(true);

			expect(registered()).toBeUndefined();
		});

		it('draws the empty state and the buttons, even with tips off', () => {
			const { buttonLabels, emptyState } = renderWatermark(false, group);

			registeredWatermark!.setEmptyState(mount);

			expect(emptyState()).toHaveTextContent('Empty state');
			expect(buttonLabels()).toEqual(['View Documentation', 'Release Notes']);
		});

		it('keeps the drawn empty state when the watermark renders again', () => {
			const { setTipsEnabled, emptyState } = renderWatermark(true, group);
			registeredWatermark!.setEmptyState(mount);

			setTipsEnabled(false);
			registeredWatermark!.setEmptyState(mount);

			expect(mount).toHaveBeenCalledOnce();
			expect(emptyState()).toHaveTextContent('Empty state');
		});

		it('goes back to the hints when the empty state is removed', () => {
			const { buttonLabels, emptyState } = renderWatermark(false, group);

			registeredWatermark!.setEmptyState(mount);
			registeredWatermark!.setEmptyState(undefined);

			expect(emptyState()).toHaveTextContent('');
			expect(buttonLabels()).toEqual([]);
		});
	});
});

describe('EditorGroupWatermark with work modes off', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IPositronDocsService, stubInterface<IPositronDocsService>({
			baseUrl: DOCS_BASE_URL,
			getUrl: (path?: string) => path ? `${DOCS_BASE_URL}/${path}` : DOCS_BASE_URL,
		}))
		.build();

	it('shows the hints and never turns on the empty state', async () => {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(TIPS_ENABLED, true);
		const emptyStateService = ctx.disposables.add(ctx.instantiationService.createInstance(PositronEmptyStateService));
		ctx.instantiationService.stub(IPositronEmptyStateService, emptyStateService);
		// Reading anything from the group throws, so the test fails if the
		// service watches it.
		const group = stubInterface<IEditorGroup>({});

		const container = document.body.appendChild(document.createElement('div'));
		ctx.disposables.add(toDisposable(() => container.remove()));
		ctx.disposables.add(ctx.instantiationService.createInstance(EditorGroupWatermark, container, group));

		// The watermark is a plain DOM class with no roles or names to query by.
		// eslint-disable-next-line no-restricted-syntax -- see comment above
		const wrapper = container.querySelector('.editor-group-watermark-wrapper');
		// eslint-disable-next-line no-restricted-syntax -- see comment above
		const buttonLabels = Array.from(container.querySelectorAll('.watermark-action')).map(button => button.textContent);
		expect(buttonLabels).toEqual(['View Documentation', 'Release Notes']);
		// eslint-disable-next-line no-restricted-syntax -- see comment above
		expect(container.querySelector('.shortcuts .watermark-box')).toBeInTheDocument();
		expect(wrapper).not.toHaveClass('positron-empty-state-active');
	});
});
