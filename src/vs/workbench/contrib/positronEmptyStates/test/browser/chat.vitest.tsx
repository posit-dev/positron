/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IExtensionService, IExtensionsStatus } from '../../../../services/extensions/common/extensions.js';
import { ChatEmptyState } from '../../browser/components/chatEmptyState.js';
import { ChatModel, ChatState } from '../../browser/chatModel.js';

const AI_ENABLED = 'ai.enabled';
const ASSISTANT_ENABLED = 'assistant.enabled';
const ASSISTANT_ID = 'posit.assistant';

type Layer = 'policy' | 'folder' | 'workspace' | 'user';

/**
 * Settings with the layers `ai.enabled` reads from. A folder value beats a
 * workspace value, which beats a user value. Settings default to true.
 */
class LayeredSettings {
	readonly onDidChangeConfigurationEmitter = new Emitter<IConfigurationChangeEvent>();
	values = new Map<string, Partial<Record<Layer, boolean>>>();
	defaults = new Map<string, boolean>();
	failWrites = false;

	set(key: string, layer: Layer, value: boolean | undefined): void {
		const layers = this.values.get(key) ?? {};
		layers[layer] = value;
		this.values.set(key, layers);
	}

	private resolve(key: string): boolean {
		const layers = this.values.get(key) ?? {};
		return layers.policy ?? layers.folder ?? layers.workspace ?? layers.user ?? this.defaults.get(key) ?? true;
	}

	readonly service = stubInterface<IConfigurationService>({
		onDidChangeConfiguration: this.onDidChangeConfigurationEmitter.event,
		getValue: ((key: string) => this.resolve(key)) as IConfigurationService['getValue'],
		inspect: <T,>(key: string) => {
			const layers = this.values.get(key) ?? {};
			const value: IConfigurationValue<boolean> = {
				value: this.resolve(key),
				defaultValue: true,
				policyValue: layers.policy,
				workspaceFolderValue: layers.folder,
				workspaceValue: layers.workspace,
				userValue: layers.user,
			};
			return value as IConfigurationValue<T>;
		},
		updateValue: (async (key: string, value: unknown, arg3?: IConfigurationOverrides | ConfigurationTarget, arg4?: ConfigurationTarget) => {
			if (this.failWrites) {
				throw new Error('settings.json has errors');
			}
			const target = typeof arg3 === 'number' ? arg3 : arg4;
			const layer: Layer = target === ConfigurationTarget.WORKSPACE_FOLDER ? 'folder'
				: target === ConfigurationTarget.WORKSPACE ? 'workspace' : 'user';
			this.set(key, layer, value as boolean | undefined);
			this.onDidChangeConfigurationEmitter.fire(stubInterface<IConfigurationChangeEvent>({ affectsConfiguration: (changed: string) => changed === key }));
		}) as IConfigurationService['updateValue'],
	});

	layer(key: string, layer: Layer): boolean | undefined {
		return this.values.get(key)?.[layer];
	}
}

describe('ChatModel', () => {
	const settings = new LayeredSettings();
	const onDidChangeExtensions = new Emitter<{ added: readonly IExtensionDescription[]; removed: readonly IExtensionDescription[] }>();
	const onDidChangeExtensionsStatus = new Emitter<ExtensionIdentifier[]>();
	const executeCommand = vi.fn(async () => undefined);
	const error = vi.fn();
	let extensions: IExtensionDescription[];
	let activated: boolean;
	let resolveRegistered: () => void;

	const ctx = createLightTestContainer()
		.stub(IConfigurationService, settings.service)
		.stub(IExtensionService, stubInterface<IExtensionService>({
			onDidChangeExtensions: onDidChangeExtensions.event,
			onDidChangeExtensionsStatus: onDidChangeExtensionsStatus.event,
			whenInstalledExtensionsRegistered: () => new Promise<boolean>(resolve => { resolveRegistered = () => resolve(true); }),
			get extensions() { return extensions; },
			getExtensionsStatus: (): Record<string, IExtensionsStatus> => activated
				? { [ASSISTANT_ID]: stubInterface<IExtensionsStatus>({ id: new ExtensionIdentifier(ASSISTANT_ID), activationTimes: { codeLoadingTime: 0, activateCallTime: 0, activateResolvedTime: 0, activationReason: { startup: true, extensionId: new ExtensionIdentifier(ASSISTANT_ID), activationEvent: 'onStartupFinished' } } }) }
				: {},
			getExtension: async () => undefined,
		}))
		.stub(ICommandService, stubInterface<ICommandService>({ executeCommand }))
		.stub(INotificationService, stubInterface<INotificationService>({ error }))
		.stub(IWorkspaceContextService, stubInterface<IWorkspaceContextService>({
			getWorkspace: () => stubInterface<IWorkspace>({ folders: [stubInterface<IWorkspaceFolder>({ uri: URI.file('/projects/a') })] }),
		}))
		.build();

	beforeEach(() => {
		settings.values = new Map();
		settings.defaults = new Map();
		settings.failWrites = false;
		extensions = [stubInterface<IExtensionDescription>({ identifier: new ExtensionIdentifier(ASSISTANT_ID) })];
		activated = true;
	});

	async function createModel(): Promise<ChatModel> {
		const model = ctx.disposables.add(ctx.instantiationService.createInstance(ChatModel));
		resolveRegistered();
		await new Promise(resolve => setTimeout(resolve, 0));
		return model;
	}

	describe('state', () => {
		it('is running with everything on', async () => {
			expect((await createModel()).state).toBe('running');
		});

		it('says an administrator turned AI off when it is enforced', async () => {
			settings.set(AI_ENABLED, 'policy', false);
			expect((await createModel()).state).toBe('aiEnforcedOff');
		});

		it('shows the AI state when both settings are off', async () => {
			settings.set(AI_ENABLED, 'user', false);
			settings.set(ASSISTANT_ENABLED, 'user', false);
			expect((await createModel()).state).toBe('aiOff');
		});

		it('says an administrator turned Posit Assistant off when it is enforced', async () => {
			settings.set(ASSISTANT_ENABLED, 'policy', false);
			expect((await createModel()).state).toBe('assistantEnforcedOff');
		});

		it('shows the Posit Assistant state when only it is off', async () => {
			settings.set(ASSISTANT_ENABLED, 'user', false);
			expect((await createModel()).state).toBe('assistantOff');
		});

		it('says starting until the extension list is known', () => {
			extensions = [];
			const model = ctx.disposables.add(ctx.instantiationService.createInstance(ChatModel));
			expect(model.state).toBe('starting');
		});

		it('says not available when Posit Assistant is not installed, then running once it is', async () => {
			extensions = [];
			activated = false;
			const model = await createModel();
			expect(model.state).toBe('notAvailable');

			extensions = [stubInterface<IExtensionDescription>({ identifier: new ExtensionIdentifier(ASSISTANT_ID) })];
			onDidChangeExtensions.fire({ added: extensions, removed: [] });
			expect(model.state).toBe('starting');

			activated = true;
			onDidChangeExtensionsStatus.fire([new ExtensionIdentifier(ASSISTANT_ID)]);
			expect(model.state).toBe('running');
		});
	});

	describe('turnOn', () => {
		it('leaves an enforced Posit Assistant setting alone', async () => {
			settings.set(AI_ENABLED, 'user', false);
			settings.set(ASSISTANT_ENABLED, 'policy', false);
			const model = await createModel();

			await model.turnOn();

			expect(settings.layer(AI_ENABLED, 'user')).toBeUndefined();
			expect(settings.layer(ASSISTANT_ENABLED, 'user')).toBeUndefined();
			expect(model.state).toBe('assistantEnforcedOff');
		});

		it('removes a workspace false that beats a user true', async () => {
			settings.set(AI_ENABLED, 'user', true);
			settings.set(AI_ENABLED, 'workspace', false);
			const model = await createModel();
			expect(model.state).toBe('aiOff');

			await model.turnOn();

			expect(settings.layer(AI_ENABLED, 'workspace')).toBeUndefined();
			expect(model.state).toBe('running');
		});

		it('turns on both settings from the AI state', async () => {
			settings.set(AI_ENABLED, 'user', false);
			settings.set(ASSISTANT_ENABLED, 'folder', false);
			const model = await createModel();

			await model.turnOn();

			expect(settings.layer(ASSISTANT_ENABLED, 'folder')).toBeUndefined();
			expect(model.state).toBe('running');
		});

		it('writes true to user settings when removing values is not enough', async () => {
			settings.defaults.set(ASSISTANT_ENABLED, false);
			const model = await createModel();
			expect(model.state).toBe('assistantOff');

			await model.turnOn();

			expect(settings.layer(ASSISTANT_ENABLED, 'user')).toBe(true);
			expect(model.state).toBe('running');
		});

		it('shows an error and keeps the button when the write fails', async () => {
			settings.set(AI_ENABLED, 'user', false);
			const model = await createModel();
			settings.failWrites = true;

			await model.turnOn();

			expect(error).toHaveBeenCalledOnce();
			expect(model.state).toBe('aiOff');
		});
	});

	it('opens the Posit Assistant tab', async () => {
		await (await createModel()).openAssistant();
		expect(executeCommand).toHaveBeenCalledWith('posit-assistant.moveToEditorPanel');
	});

	it('shows the extension page for Install or Enable', async () => {
		await (await createModel()).showAssistantExtension();
		expect(executeCommand).toHaveBeenCalledWith('extension.open', ASSISTANT_ID);
	});
});

describe('ChatEmptyState', () => {
	const rtl = setupRTLRenderer();
	const onOpenAssistant = vi.fn();
	const onShowAssistantExtension = vi.fn();
	const onTurnOn = vi.fn();

	function renderState(state: ChatState) {
		return rtl.render(
			<ChatEmptyState
				state={state}
				onOpenAssistant={onOpenAssistant}
				onShowAssistantExtension={onShowAssistantExtension}
				onTurnOn={onTurnOn}
			/>
		);
	}

	it('has no button when an administrator turned AI off', () => {
		renderState('aiEnforcedOff');
		expect(screen.getByRole('heading', { name: 'Your administrator turned off AI features.' })).toBeInTheDocument();
		expect(screen.queryByRole('button')).not.toBeInTheDocument();
	});

	it('turns on AI features', async () => {
		const user = userEvent.setup();
		renderState('aiOff');
		await user.click(screen.getByRole('button', { name: 'Turn On AI Features' }));
		expect(onTurnOn).toHaveBeenCalledOnce();
	});

	it('turns on Posit Assistant', async () => {
		const user = userEvent.setup();
		renderState('assistantOff');
		await user.click(screen.getByRole('button', { name: 'Turn On Posit Assistant' }));
		expect(onTurnOn).toHaveBeenCalledOnce();
	});

	it('has no button when an administrator turned Posit Assistant off', () => {
		renderState('assistantEnforcedOff');
		expect(screen.getByRole('heading', { name: 'Your administrator turned off Posit Assistant.' })).toBeInTheDocument();
		expect(screen.queryByRole('button')).not.toBeInTheDocument();
	});

	it('shows the extension when Posit Assistant is not available', async () => {
		const user = userEvent.setup();
		renderState('notAvailable');
		await user.click(screen.getByRole('button', { name: 'View Posit Assistant Extension' }));
		expect(onShowAssistantExtension).toHaveBeenCalledOnce();
	});

	it('offers Open Posit Assistant after the user closed its tab, without opening it', async () => {
		const user = userEvent.setup();
		renderState('running');
		expect(onOpenAssistant).not.toHaveBeenCalled();

		await user.click(screen.getByRole('button', { name: 'Open Posit Assistant' }));
		expect(onOpenAssistant).toHaveBeenCalledOnce();
	});

	it('offers Open Posit Assistant while it is starting', async () => {
		const user = userEvent.setup();
		renderState('starting');

		await user.click(screen.getByRole('button', { name: 'Open Posit Assistant' }));
		expect(onOpenAssistant).toHaveBeenCalledOnce();
	});

	it('opens the tab once Posit Assistant becomes active', () => {
		const { rerender } = renderState('starting');
		expect(onOpenAssistant).not.toHaveBeenCalled();

		rerender(
			<ChatEmptyState
				state='running'
				onOpenAssistant={onOpenAssistant}
				onShowAssistantExtension={onShowAssistantExtension}
				onTurnOn={onTurnOn}
			/>
		);

		expect(onOpenAssistant).toHaveBeenCalledOnce();
	});
});
