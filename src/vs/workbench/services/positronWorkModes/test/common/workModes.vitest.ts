/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { getWorkMode, isWorkModeId, resolveStartupMode, WORK_MODES, workModeAnnouncement } from '../../common/workModes.js';

describe('WORK_MODES', () => {
	it('lists the four modes in mode list order, with their left and right column content', () => {
		expect(WORK_MODES.map(mode => ({
			id: mode.id,
			label: mode.label.value,
			sidebarContainer: mode.sidebarContainer,
			rightColumnViews: mode.rightColumnViews,
			hasOnEnter: !!mode.onEnter,
		}))).toEqual([
			{
				id: 'chat',
				label: 'Chat with Agent',
				sidebarContainer: 'workbench.view.explorer',
				rightColumnViews: ['workbench.panel.positronPlots', 'workbench.panel.positronPreview', 'workbench.panel.positronHelp'],
				hasOnEnter: true,
			},
			{
				id: 'exploreData',
				label: 'Explore Data',
				sidebarContainer: 'workbench.view.explorer',
				rightColumnViews: ['workbench.panel.positronPlots', 'workbench.panel.positronHelp', 'workbench.panel.positronConsole', 'workbench.panel.positronVariables'],
				hasOnEnter: false,
			},
			{
				id: 'reviewChanges',
				label: 'Review Changes',
				sidebarContainer: 'workbench.view.scm',
				rightColumnViews: [],
				hasOnEnter: false,
			},
			{
				id: 'createApp',
				label: 'Create App',
				sidebarContainer: 'workbench.view.explorer',
				rightColumnViews: ['workbench.panel.positronPreview', 'terminal'],
				hasOnEnter: false,
			},
		]);
	});
});

describe('resolveStartupMode', () => {
	it('starts a window with no folder in Chat with Agent, even with a saved mode', () => {
		expect(resolveStartupMode(WorkbenchState.EMPTY, 'reviewChanges')).toBe('chat');
	});

	it('starts a folder opened for the first time in Chat with Agent', () => {
		expect(resolveStartupMode(WorkbenchState.FOLDER, undefined)).toBe('chat');
	});

	it('starts a folder that was open before in its saved mode', () => {
		expect(resolveStartupMode(WorkbenchState.FOLDER, 'exploreData')).toBe('exploreData');
		expect(resolveStartupMode(WorkbenchState.WORKSPACE, 'createApp')).toBe('createApp');
	});

	it('ignores a saved value that is not a mode', () => {
		expect(resolveStartupMode(WorkbenchState.FOLDER, 'layoutFromAnOlderBuild')).toBe('chat');
	});
});

describe('isWorkModeId and getWorkMode', () => {
	it('accepts only the four mode ids', () => {
		expect(WORK_MODES.every(mode => isWorkModeId(mode.id))).toBe(true);
		expect(isWorkModeId('stacked')).toBe(false);
		expect(isWorkModeId(undefined)).toBe(false);
	});

	it('returns the definition for an id', () => {
		expect(getWorkMode('reviewChanges').label.value).toBe('Review Changes');
	});
});

describe('workModeAnnouncement', () => {
	it('names the mode for screen readers', () => {
		expect(workModeAnnouncement(getWorkMode('exploreData'))).toBe('Explore Data mode');
	});
});
