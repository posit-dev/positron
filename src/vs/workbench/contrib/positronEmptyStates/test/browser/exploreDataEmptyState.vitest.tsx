/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { FolderTemplate } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { WorkModeId } from '../../../../services/positronWorkModes/common/workModes.js';
import { ExploreDataEmptyState } from '../../browser/components/exploreDataEmptyState.js';
import { PositronEmptyState } from '../../browser/components/positronEmptyState.js';
import { EmptyStateController } from '../../browser/emptyStateController.js';
import { ExploreDataModel, RecentFolderItem } from '../../browser/exploreDataModel.js';
import { ReviewChangesModel } from '../../browser/reviewChangesModel.js';

const ALL_TEMPLATES = [FolderTemplate.PythonProject, FolderTemplate.RProject, FolderTemplate.JupyterNotebook];

describe('ExploreDataEmptyState', () => {
	const rtl = setupRTLRenderer();
	const onNewFolder = vi.fn();
	const onOpenFolder = vi.fn();
	const onClone = vi.fn();
	const onOpenRecent = vi.fn();

	function renderEmptyState(options: { templates?: readonly FolderTemplate[]; canClone?: boolean; recentFolders?: readonly RecentFolderItem[] } = {}) {
		return rtl.render(
			<ExploreDataEmptyState
				canClone={options.canClone ?? true}
				recentFolders={options.recentFolders ?? []}
				templates={options.templates ?? ALL_TEMPLATES}
				onClone={onClone}
				onNewFolder={onNewFolder}
				onOpenFolder={onOpenFolder}
				onOpenRecent={onOpenRecent}
			/>
		);
	}

	it('has a heading', () => {
		renderEmptyState();
		expect(screen.getByRole('heading', { name: 'Start with a project folder' })).toBeInTheDocument();
	});

	it('starts the New Folder flow with the card\'s template', async () => {
		const user = userEvent.setup();
		renderEmptyState();

		await user.click(screen.getByRole('button', { name: /R Project/ }));

		expect(onNewFolder).toHaveBeenCalledWith(FolderTemplate.RProject);
	});

	it('names each card with its description', () => {
		renderEmptyState();
		expect(screen.getByRole('button', { name: 'Python Project Creates a .venv environment with your packages listed' })).toBeInTheDocument();
	});

	it('makes the card row one Tab stop, with arrow keys between cards', async () => {
		const user = userEvent.setup();
		renderEmptyState();

		await user.tab();
		expect(screen.getByRole('button', { name: /Python Project/ })).toHaveFocus();

		await user.keyboard('{ArrowRight}');
		expect(screen.getByRole('button', { name: /R Project/ })).toHaveFocus();

		await user.keyboard('{ArrowLeft}{ArrowLeft}');
		expect(screen.getByRole('button', { name: /Jupyter Notebook/ })).toHaveFocus();

		await user.keyboard('{Home}');
		expect(screen.getByRole('button', { name: /Python Project/ })).toHaveFocus();

		// Tab leaves the row for the next control.
		await user.tab();
		expect(screen.getByRole('button', { name: 'Open Folder...' })).toHaveFocus();
	});

	it('shows only Open Folder when New Folder cannot run', () => {
		renderEmptyState({ templates: [], canClone: false });

		expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Clone a Git Repository...' })).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Open Folder...' })).toBeInTheDocument();
	});

	it('runs Open Folder and Clone', async () => {
		const user = userEvent.setup();
		renderEmptyState();

		await user.click(screen.getByRole('button', { name: 'Open Folder...' }));
		await user.click(screen.getByRole('button', { name: 'Clone a Git Repository...' }));

		expect(onOpenFolder).toHaveBeenCalledOnce();
		expect(onClone).toHaveBeenCalledOnce();
	});

	it('hides Recent when there are no recent folders', () => {
		renderEmptyState();
		expect(screen.queryByRole('heading', { name: 'Recent' })).not.toBeInTheDocument();
	});

	it('opens a recent folder', async () => {
		const user = userEvent.setup();
		const uri = URI.file('/projects/sales');
		renderEmptyState({ recentFolders: [{ uri, name: 'sales', path: '/projects/sales' }] });

		expect(screen.getByRole('list', { name: 'Recent' })).toBeInTheDocument();
		await user.click(screen.getByRole('button', { name: /sales/ }));

		expect(onOpenRecent).toHaveBeenCalledWith(uri);
	});
});

describe('PositronEmptyState', () => {
	const rtl = setupRTLRenderer();
	const onDidChangeMode = new Emitter<WorkModeId>();
	const onDidChange = new Emitter<void>();
	let mode: WorkModeId;

	function createController() {
		const controller = stubInterface<EmptyStateController>({
			onDidChangeMode: onDidChangeMode.event,
			onDidChange: onDidChange.event,
			exploreData: stubInterface<ExploreDataModel>({ templates: ALL_TEMPLATES, canClone: true, recentFolders: [] }),
			reviewChanges: stubInterface<ReviewChangesModel>({ state: { kind: 'clean', branch: 'main', trackedOnly: false, hasUpstream: true } }),
		});
		Object.defineProperty(controller, 'mode', { get: () => mode });
		return controller;
	}

	function switchMode(next: WorkModeId) {
		act(() => {
			// The service fires its mode event, then the controller's change event.
			onDidChangeMode.fire(next);
			mode = next;
			onDidChange.fire();
		});
	}

	it('moves focus to the new mode\'s first control when focus was in the old one', async () => {
		const user = userEvent.setup();
		mode = 'exploreData';
		rtl.render(<PositronEmptyState controller={createController()} />);
		await user.tab();
		expect(screen.getByRole('button', { name: /Python Project/ })).toHaveFocus();

		switchMode('reviewChanges');

		expect(screen.getByRole('button', { name: 'Pull' })).toHaveFocus();
	});

	it('leaves focus alone when it was somewhere else', () => {
		mode = 'exploreData';
		rtl.render(<PositronEmptyState controller={createController()} />);

		switchMode('reviewChanges');

		expect(screen.getByRole('button', { name: 'Pull' })).not.toHaveFocus();
	});
});
