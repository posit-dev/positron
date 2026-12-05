/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILocalizedString } from '../../../../../nls.js';
import { MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { ServiceIdentifier, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPositronWorkModeService, WORK_MODES } from '../../common/workModes.js';
import '../../browser/workModes.contribution.js';

function text(value: string | ILocalizedString | undefined): string | undefined {
	return typeof value === 'string' ? value : value?.value;
}

describe('work modes command names', () => {
	it('shows each mode command as "category: title" in the palette', () => {
		const names = [...MenuRegistry.getCommands().values()]
			.filter(command => command.id.startsWith('positron.workModes.'))
			.map(command => `${text(command.category)}: ${text(command.title)}`)
			.sort();
		expect(names).toEqual([
			'Mode: Chat with Agent',
			'Mode: Create App',
			'Mode: Explore Data',
			'Mode: Review Changes',
			'Mode: Switch To...',
		]);
	});

	it('shows each mode\'s name in the Switch To list, with a check icon beside the current one', async () => {
		const pick = vi.fn(async () => undefined);
		const services = new Map<unknown, unknown>([
			[IPositronWorkModeService, stubInterface<IPositronWorkModeService>({ modes: WORK_MODES, current: 'exploreData' })],
			[IQuickInputService, stubInterface<IQuickInputService>({ pick })],
		]);
		const accessor = stubInterface<ServicesAccessor>({ get: <T>(id: ServiceIdentifier<T>): T => services.get(id) as T });
		await CommandsRegistry.getCommand('positron.workModes.switch')!.handler(accessor);
		const items = (pick.mock.calls[0] as unknown[])[0] as IQuickPickItem[];
		expect(items.map(item => ({ label: item.label, iconClass: item.iconClass, iconClasses: item.iconClasses }))).toEqual([
			{ label: 'Chat with Agent', iconClass: 'codicon codicon-blank', iconClasses: undefined },
			{ label: 'Explore Data', iconClass: 'codicon codicon-check', iconClasses: undefined },
			{ label: 'Review Changes', iconClass: 'codicon codicon-blank', iconClasses: undefined },
			{ label: 'Create App', iconClass: 'codicon codicon-blank', iconClasses: undefined },
		]);
	});
});
