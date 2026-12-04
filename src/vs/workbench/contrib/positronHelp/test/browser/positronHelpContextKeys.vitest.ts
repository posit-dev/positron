/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { ContextKeyValue, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IHelpEntry } from '../../browser/helpEntry.js';
import { POSITRON_HELP_HAS_CONTENT, PositronHelpContextKeysContribution } from '../../browser/positronHelpContextKeys.js';
import { IPositronHelpService } from '../../browser/positronHelpService.js';

describe('PositronHelpContextKeysContribution', () => {
	let currentHelpEntry: IHelpEntry | undefined;

	const onDidChangeCurrentHelpEntry = new Emitter<IHelpEntry | undefined>();
	const helpEntry = stubInterface<IHelpEntry>();

	let contextKeyService: MockContextKeyService;

	const ctx = createLightTestContainer()
		.stub(IContextKeyService, {
			createKey: <T extends ContextKeyValue>(key: string, defaultValue: T | undefined) => contextKeyService.createKey(key, defaultValue),
		})
		.stub(IPositronHelpService, {
			get currentHelpEntry() { return currentHelpEntry; },
			onDidChangeCurrentHelpEntry: onDidChangeCurrentHelpEntry.event,
		})
		.build();

	beforeEach(() => {
		contextKeyService = new MockContextKeyService();
		setWorkModesEnabled(true);
		currentHelpEntry = undefined;
	});

	afterEach(() => {
		setWorkModesEnabled(false);
	});

	function create(): void {
		ctx.disposables.add(ctx.instantiationService.createInstance(PositronHelpContextKeysContribution));
	}

	function hasContent(): boolean | undefined {
		return contextKeyService.getContextKeyValue(POSITRON_HELP_HAS_CONTENT.key);
	}

	it('is false with no help topic', () => {
		create();
		expect(hasContent()).toBe(false);
	});

	it('reads a help topic that exists before it starts', () => {
		currentHelpEntry = helpEntry;
		create();
		expect(hasContent()).toBe(true);
	});

	it('follows the current help topic', () => {
		create();
		currentHelpEntry = helpEntry;
		onDidChangeCurrentHelpEntry.fire(helpEntry);
		expect(hasContent()).toBe(true);

		currentHelpEntry = undefined;
		onDidChangeCurrentHelpEntry.fire(undefined);
		expect(hasContent()).toBe(false);
	});

	it('does nothing while work modes are off', () => {
		setWorkModesEnabled(false);
		currentHelpEntry = helpEntry;
		create();
		onDidChangeCurrentHelpEntry.fire(helpEntry);
		expect(hasContent()).toBeUndefined();
		expect(onDidChangeCurrentHelpEntry.hasListeners()).toBe(false);
	});
});
