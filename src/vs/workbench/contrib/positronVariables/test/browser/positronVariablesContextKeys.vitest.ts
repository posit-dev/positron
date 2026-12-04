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
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { POSITRON_VARIABLES_HAS_SESSION, PositronVariablesContextKeysContribution } from '../../browser/positronVariablesContextKeys.js';

describe('PositronVariablesContextKeysContribution', () => {
	let foregroundSession: ILanguageRuntimeSession | undefined;

	const onDidChangeForegroundSession = new Emitter<ILanguageRuntimeSession | undefined>();
	const session = stubInterface<ILanguageRuntimeSession>();

	let contextKeyService: MockContextKeyService;

	const ctx = createLightTestContainer()
		.stub(IContextKeyService, {
			createKey: <T extends ContextKeyValue>(key: string, defaultValue: T | undefined) => contextKeyService.createKey(key, defaultValue),
		})
		.stub(IRuntimeSessionService, {
			get foregroundSession() { return foregroundSession; },
			onDidChangeForegroundSession: onDidChangeForegroundSession.event,
		})
		.build();

	beforeEach(() => {
		contextKeyService = new MockContextKeyService();
		setWorkModesEnabled(true);
		foregroundSession = undefined;
	});

	afterEach(() => {
		setWorkModesEnabled(false);
	});

	function create(): void {
		ctx.disposables.add(ctx.instantiationService.createInstance(PositronVariablesContextKeysContribution));
	}

	function hasSession(): boolean | undefined {
		return contextKeyService.getContextKeyValue(POSITRON_VARIABLES_HAS_SESSION.key);
	}

	it('is false with no foreground session', () => {
		create();
		expect(hasSession()).toBe(false);
	});

	it('reads a foreground session that exists before it starts', () => {
		foregroundSession = session;
		create();
		expect(hasSession()).toBe(true);
	});

	it('follows the foreground session', () => {
		create();
		foregroundSession = session;
		onDidChangeForegroundSession.fire(session);
		expect(hasSession()).toBe(true);

		foregroundSession = undefined;
		onDidChangeForegroundSession.fire(undefined);
		expect(hasSession()).toBe(false);
	});

	it('does nothing while work modes are off', () => {
		setWorkModesEnabled(false);
		foregroundSession = session;
		create();
		onDidChangeForegroundSession.fire(session);
		expect(hasSession()).toBeUndefined();
		expect(onDidChangeForegroundSession.hasListeners()).toBe(false);
	});
});
