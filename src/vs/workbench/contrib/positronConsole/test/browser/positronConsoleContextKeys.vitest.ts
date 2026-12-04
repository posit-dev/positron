/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPositronConsoleInstance, IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { POSITRON_CONSOLE_HAS_INSTANCES, PositronConsoleContextKeysContribution } from '../../browser/positronConsoleContextKeys.js';

describe('PositronConsoleContextKeysContribution', () => {
	let instances: IPositronConsoleInstance[];

	const onDidStartPositronConsoleInstance = new Emitter<IPositronConsoleInstance>();
	const onDidDeletePositronConsoleInstance = new Emitter<IPositronConsoleInstance>();
	const instance = stubInterface<IPositronConsoleInstance>();

	const contextKeyService = new MockContextKeyService();

	const ctx = createLightTestContainer()
		.stub(IContextKeyService, contextKeyService)
		.stub(IPositronConsoleService, {
			get positronConsoleInstances() { return instances; },
			onDidStartPositronConsoleInstance: onDidStartPositronConsoleInstance.event,
			onDidDeletePositronConsoleInstance: onDidDeletePositronConsoleInstance.event,
		})
		.build();

	beforeEach(() => {
		instances = [];
	});

	function create(): void {
		ctx.disposables.add(ctx.instantiationService.createInstance(PositronConsoleContextKeysContribution));
	}

	function hasInstances(): boolean | undefined {
		return contextKeyService.getContextKeyValue(POSITRON_CONSOLE_HAS_INSTANCES.key);
	}

	it('is false with no consoles', () => {
		create();
		expect(hasInstances()).toBe(false);
	});

	it('reads consoles that exist before it starts', () => {
		instances = [instance];
		create();
		expect(hasInstances()).toBe(true);
	});

	it('turns true when a console starts and false when the last one is deleted', () => {
		create();
		instances = [instance];
		onDidStartPositronConsoleInstance.fire(instance);
		expect(hasInstances()).toBe(true);

		instances = [];
		onDidDeletePositronConsoleInstance.fire(instance);
		expect(hasInstances()).toBe(false);
	});
});
