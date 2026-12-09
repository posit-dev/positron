/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyChangeEvent, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPositronNewFolderService, NewFolderStartupPhase } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { ILanguageRuntimeMetadata } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { NewFolderGenerateWithAIContribution } from '../../browser/newFolderGenerateWithAI.js';
import { POSIT_HAS_CHAT_MODELS_KEY } from '../../browser/positAssistantChat.js';
import { AI_ENABLED_KEY } from '../../common/positronAIConfigurationKeys.js';

describe('NewFolderGenerateWithAIContribution', () => {
	const onDidChangePhase = new Emitter<NewFolderStartupPhase>();
	let startupPhase = NewFolderStartupPhase.Initializing;
	let prompt: string | undefined;
	const onDidChangeContext = new Emitter<IContextKeyChangeEvent>();
	let hasChatModels = true;
	const executeCommand = vi.fn(async () => undefined);
	const onDidFailStartRuntime = new Emitter<ILanguageRuntimeSession>();

	const ctx = createLightTestContainer()
		.stub(ICommandService, { executeCommand })
		.stub(IConfigurationService, new TestConfigurationService())
		.stub(ILogService, new NullLogService())
		.stub(INotificationService, new TestNotificationService())
		.stub(IContextKeyService, stubInterface<IContextKeyService>({
			getContextKeyValue: <T>(key: string) => (key === POSIT_HAS_CHAT_MODELS_KEY ? hasChatModels : undefined) as T,
			onDidChangeContext: onDidChangeContext.event,
		}))
		.stub(IPositronNewFolderService, stubInterface<IPositronNewFolderService>({
			get startupPhase() { return startupPhase; },
			onDidChangeNewFolderStartupPhase: onDidChangePhase.event,
			get newFolderGenerateWithAIPrompt() { return prompt; },
			get newFolderRuntimeMetadata() { return stubInterface<ILanguageRuntimeMetadata>({ languageId: 'r' }); },
		}))
		.stub(IRuntimeSessionService, stubInterface<IRuntimeSessionService>({
			onDidFailStartRuntime: onDidFailStartRuntime.event,
		}))
		.build();

	beforeEach(() => {
		startupPhase = NewFolderStartupPhase.Initializing;
		prompt = 'a dashboard of sales data';
		hasChatModels = true;
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		configurationService.setUserConfiguration(AI_ENABLED_KEY, true);
		configurationService.setUserConfiguration('assistant.enabled', true);
		configurationService.setUserConfiguration('interpreters.startupBehavior', 'auto');
	});

	function create() {
		ctx.disposables.add(ctx.instantiationService.createInstance(NewFolderGenerateWithAIContribution));
	}

	function completeStartup() {
		startupPhase = NewFolderStartupPhase.Complete;
		onDidChangePhase.fire(NewFolderStartupPhase.Complete);
	}

	it('opens a new Posit Assistant chat with the prompt once startup completes, and only once', () => {
		create();
		onDidChangePhase.fire(NewFolderStartupPhase.RuntimeStartup);
		expect(executeCommand).not.toHaveBeenCalled();

		completeStartup();
		completeStartup();

		expect(executeCommand.mock.calls).toMatchInlineSnapshot(`
			[
			  [
			    "posit-assistant.newChat",
			    {
			      "behavior": "submit",
			      "prompt": "Set up this new folder for this project: a dashboard of sales data",
			      "target": "new",
			    },
			  ],
			]
		`);
	});

	it('opens the chat when startup completed before the contribution was created', () => {
		startupPhase = NewFolderStartupPhase.Complete;
		create();

		expect(executeCommand).toHaveBeenCalledOnce();
	});

	it('waits for Posit Assistant to have a model before opening the chat', () => {
		hasChatModels = false;
		create();
		completeStartup();
		expect(executeCommand).not.toHaveBeenCalled();

		hasChatModels = true;
		onDidChangeContext.fire({ affectsSome: keys => keys.has(POSIT_HAS_CHAT_MODELS_KEY), allKeysContainedIn: () => false });
		onDidChangeContext.fire({ affectsSome: keys => keys.has(POSIT_HAS_CHAT_MODELS_KEY), allKeysContainedIn: () => false });

		expect(executeCommand).toHaveBeenCalledOnce();
	});

	it('opens the chat when the interpreter fails to start', () => {
		create();
		startupPhase = NewFolderStartupPhase.RuntimeStartup;
		onDidChangePhase.fire(NewFolderStartupPhase.RuntimeStartup);
		onDidFailStartRuntime.fire(stubInterface<ILanguageRuntimeSession>());

		expect(executeCommand).toHaveBeenCalledOnce();
	});

	it.each(['manual', 'disabled'])('opens the chat once startup waits for an interpreter whose startup behavior is %s', startupBehavior => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('interpreters.startupBehavior', startupBehavior);
		create();
		startupPhase = NewFolderStartupPhase.RuntimeStartup;
		onDidChangePhase.fire(NewFolderStartupPhase.RuntimeStartup);

		expect(executeCommand).toHaveBeenCalledOnce();
	});

	it('waits for the interpreter to start when its startup behavior starts it', () => {
		create();
		startupPhase = NewFolderStartupPhase.RuntimeStartup;
		onDidChangePhase.fire(NewFolderStartupPhase.RuntimeStartup);

		expect(executeCommand).not.toHaveBeenCalled();
	});

	it('does not open a chat without a prompt', () => {
		prompt = undefined;
		create();
		completeStartup();

		expect(executeCommand).not.toHaveBeenCalled();
	});

	it.each([AI_ENABLED_KEY, 'assistant.enabled'])('does not open a chat while %s is off', key => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(key, false);
		create();
		completeStartup();

		expect(executeCommand).not.toHaveBeenCalled();
	});
});
