/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Emitter } from '../../../../../../../base/common/event.js';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { IPositronWorkModeService, WORK_MODES, WorkModeId } from '../../../../../../services/positronWorkModes/common/workModes.js';
import { WORK_MODES_CONTENT_ID, WorkModeList, workModeListHeight } from '../../workModeList.js';

type ModeListService = Pick<IPositronWorkModeService, 'modes' | 'current' | 'onDidChangeMode' | 'setMode'>;

describe('WorkModeList', () => {
	const rtl = setupRTLRenderer();
	const modeEmitter = new Emitter<WorkModeId>();

	let current: WorkModeId;
	let setMode: ReturnType<typeof vi.fn<ModeListService['setMode']>>;
	let service: ModeListService;

	beforeEach(() => {
		current = 'chat';
		setMode = vi.fn<ModeListService['setMode']>(async id => {
			current = id;
			modeEmitter.fire(id);
		});
		service = {
			modes: WORK_MODES,
			get current() { return current; },
			onDidChangeMode: modeEmitter.event,
			setMode,
		};
	});

	function tabStates() {
		return screen.getAllByRole('tab').map(tab => ({
			name: tab.textContent,
			selected: tab.getAttribute('aria-selected'),
			tabIndex: tab.tabIndex,
		}));
	}

	it('shows one tab per mode, with the current mode selected and the only Tab stop', () => {
		rtl.render(<WorkModeList workModeService={service} />);

		expect(screen.getByRole('tablist', { name: 'Mode' })).toHaveAttribute('aria-orientation', 'vertical');
		expect(screen.getByRole('tab', { name: 'Chat with Agent' })).toHaveAttribute('aria-controls', WORK_MODES_CONTENT_ID);
		expect(tabStates()).toEqual([
			{ name: 'Chat with Agent', selected: 'true', tabIndex: 0 },
			{ name: 'Explore Data', selected: 'false', tabIndex: -1 },
			{ name: 'Review Changes', selected: 'false', tabIndex: -1 },
			{ name: 'Create App', selected: 'false', tabIndex: -1 },
		]);
	});

	it('switches mode on click, and keeps focus on the row', async () => {
		const user = userEvent.setup();
		rtl.render(<WorkModeList workModeService={service} />);

		await user.click(screen.getByRole('tab', { name: 'Review Changes' }));

		expect(setMode).toHaveBeenCalledWith('reviewChanges', { source: 'user' });
		expect(screen.getByRole('tab', { name: 'Review Changes' })).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByRole('tab', { name: 'Review Changes' })).toHaveFocus();
	});

	it('switches mode with Enter and Space', async () => {
		const user = userEvent.setup();
		rtl.render(<WorkModeList workModeService={service} />);

		screen.getByRole('tab', { name: 'Explore Data' }).focus();
		await user.keyboard('{Enter}');
		screen.getByRole('tab', { name: 'Create App' }).focus();
		await user.keyboard(' ');

		expect(setMode.mock.calls).toEqual([
			['exploreData', { source: 'user' }],
			['createApp', { source: 'user' }],
		]);
	});

	it('picks the current mode again to bring back its content', async () => {
		const user = userEvent.setup();
		rtl.render(<WorkModeList workModeService={service} />);

		await user.click(screen.getByRole('tab', { name: 'Chat with Agent' }));

		expect(setMode).toHaveBeenCalledWith('chat', { source: 'user' });
	});

	it('moves focus between rows with the arrow keys, without switching', async () => {
		const user = userEvent.setup();
		rtl.render(<WorkModeList workModeService={service} />);
		const chat = screen.getByRole('tab', { name: 'Chat with Agent' });
		chat.focus();

		await user.keyboard('{ArrowDown}');
		const afterDown = document.activeElement?.textContent;
		await user.keyboard('{End}');
		const afterEnd = document.activeElement?.textContent;
		await user.keyboard('{ArrowDown}');
		const pastLast = document.activeElement?.textContent;
		await user.keyboard('{ArrowUp}');
		const afterUp = document.activeElement?.textContent;
		await user.keyboard('{Home}');

		expect({ afterDown, afterEnd, pastLast, afterUp }).toEqual({
			afterDown: 'Explore Data',
			afterEnd: 'Create App',
			pastLast: 'Create App',
			afterUp: 'Review Changes',
		});
		expect(chat).toHaveFocus();
		expect(setMode).not.toHaveBeenCalled();
	});

	it('follows a mode change from elsewhere, such as the Command Palette', () => {
		rtl.render(<WorkModeList workModeService={service} />);

		act(() => {
			current = 'exploreData';
			modeEmitter.fire('exploreData');
		});

		expect(screen.getByRole('tab', { name: 'Explore Data' })).toHaveAttribute('aria-selected', 'true');
	});

	it('keeps all four modes when AI features are off', () => {
		// The mode list does not read ai.enabled: Chat always shows (decision Q4).
		rtl.render(<WorkModeList workModeService={service} />);

		expect(screen.getAllByRole('tab')).toHaveLength(4);
	});

	it('computes its height from the number of modes', () => {
		expect(workModeListHeight(4)).toBe(8 * 2 + 1 * 2 + 4 * 2 + 4 * 28);
	});
});
