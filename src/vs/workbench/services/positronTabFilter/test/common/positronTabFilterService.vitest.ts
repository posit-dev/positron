/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { setWorkModesEnabled } from '../../../positronWorkModes/common/workModesStartup.js';
import { PositronTabFilterService } from '../../common/positronTabFilterService.js';

function createService(enabled: boolean): PositronTabFilterService {
	setWorkModesEnabled(enabled);
	return new PositronTabFilterService();
}

describe('PositronTabFilterService', () => {
	const store = new DisposableStore();
	afterEach(() => {
		store.clear();
		setWorkModesEnabled(false);
	});

	it.each<[string, string[], string | undefined, string | undefined]>([
		['returns a candidate that shows', ['plots', 'help'], 'help', 'help'],
		['returns the first shown view group for a hidden candidate', ['plots', 'help'], 'terminal', 'plots'],
		['returns the first shown view group with no candidate', ['plots', 'help'], undefined, 'plots'],
		['returns undefined when nothing shows', [], 'terminal', undefined],
	])('pickViewContainer %s', (_name, shown, candidate, expected) => {
		const service = store.add(createService(true));
		service.setShown(shown);
		expect(service.pickViewContainer(candidate)).toBe(expected);
	});

	it('hides the view groups that are not shown, and fires once per change', () => {
		const service = store.add(createService(true));
		const onDidChange = vi.fn();
		store.add(service.onDidChange(onDidChange));
		service.setShown(['plots']);
		service.setShown(['plots']);
		expect({ plots: service.isHidden('plots'), help: service.isHidden('help'), changes: onDidChange.mock.calls.length })
			.toEqual({ plots: false, help: true, changes: 1 });
	});

	it('does nothing with work modes off', () => {
		const service = store.add(createService(false));
		service.setShown(['plots']);
		expect({ help: service.isHidden('help'), pick: service.pickViewContainer('terminal'), shown: service.shown })
			.toEqual({ help: false, pick: 'terminal', shown: [] });
	});
});
