/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useState } from 'react';
import { screen } from '@testing-library/react';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { MockContextKeyService } from '../../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { stubInterface } from '../../../../../../../test/vitest/stubInterface.js';
import { IContextViewService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { unthemedInboxStyles } from '../../../../../../../base/browser/ui/inputbox/inputBox.js';
import { unthemedToggleStyles } from '../../../../../../../base/browser/ui/toggle/toggle.js';
import { PositronReplaceInput } from '../../../../browser/contrib/find/PositronReplaceInput.js';

describe('PositronReplaceInput', () => {
	const rtl = setupRTLRenderer();

	it('keeps text typed before the first re-render', () => {
		const contextKeyService = new MockContextKeyService();
		const contextViewService = stubInterface<IContextViewService>();
		const replaceInputOptions = {
			label: 'Replace',
			inputBoxStyles: unthemedInboxStyles,
			toggleStyles: unthemedToggleStyles,
		};

		function Harness() {
			const [value, setValue] = useState('');

			// A parent effect runs after the widget is created and before the re-render
			useEffect(() => {
				const textbox = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Replace' });
				textbox.value = 'bar';
				textbox.dispatchEvent(new Event('input', { bubbles: true }));
			}, []);

			return <div>
				<PositronReplaceInput
					contextKeyService={contextKeyService}
					contextViewService={contextViewService}
					replaceInputOptions={replaceInputOptions}
					value={value}
					onPreserveCaseChange={() => { }}
					onValueChange={setValue}
				/>
				<output>{value}</output>
			</div>;
		}

		rtl.render(<Harness />);

		expect({
			observed: screen.getByRole('status').textContent,
			shown: screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Replace' }).value,
		}).toEqual({ observed: 'bar', shown: 'bar' });
	});
});
