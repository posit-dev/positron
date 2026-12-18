/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IDialogService, IPrompt, IPromptResult, IPromptResultWithCancel, IPromptWithCustomCancel, IPromptWithDefaultCancel } from '../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../platform/dialogs/test/common/testDialogService.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { MainThreadAuthentication } from '../../browser/mainThreadAuthentication.js';
import { ExtHostAuthenticationShape, ExtHostContext, MainContext } from '../../common/extHost.protocol.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { IActivityService } from '../../../services/activity/common/activity.js';
import { AuthenticationService } from '../../../services/authentication/browser/authenticationService.js';
import { IAuthenticationExtensionsService, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import { TestRPCProtocol } from '../common/testRPCProtocol.js';
import { TestEnvironmentService, TestHostService, TestQuickInputService, TestRemoteAgentService } from '../../../test/browser/workbenchTestServices.js';
import { TestActivityService, TestExtensionService, TestProductService, TestStorageService } from '../../../test/common/workbenchTestServices.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { AuthenticationAccessService, IAuthenticationAccessService } from '../../../services/authentication/browser/authenticationAccessService.js';
import { IAccountUsage, IAuthenticationUsageService } from '../../../services/authentication/browser/authenticationUsageService.js';
import { AuthenticationExtensionsService } from '../../../services/authentication/browser/authenticationExtensionsService.js';
import { ILogService, NullLogService } from '../../../../platform/log/common/log.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IUserActivityService, UserActivityService } from '../../../services/userActivity/common/userActivityService.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IDynamicAuthenticationProviderStorageService } from '../../../services/authentication/common/dynamicAuthenticationProviderStorage.js';
import { DynamicAuthenticationProviderStorageService } from '../../../services/authentication/browser/dynamicAuthenticationProviderStorageService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
// --- Start Positron ---
import { AuthenticationGetSessionOptions } from '../../common/extHost.protocol.js';
// --- End Positron ---

class TestAuthUsageService implements IAuthenticationUsageService {
	_serviceBrand: undefined;
	initializeExtensionUsageCache(): Promise<void> { return Promise.resolve(); }
	extensionUsesAuth(extensionId: string): Promise<boolean> { return Promise.resolve(false); }
	readAccountUsages(providerId: string, accountName: string): IAccountUsage[] { return []; }
	removeAccountUsage(providerId: string, accountName: string): void { }
	addAccountUsage(providerId: string, accountName: string, scopes: ReadonlyArray<string>, extensionId: string, extensionName: string): void { }
}

// --- Start Positron ---
/** Records whether the login-consent dialog was ever shown, always allowing it. */
class RecordingDialogService extends TestDialogService {
	promptCallCount = 0;
	override prompt<T>(prompt: IPromptWithCustomCancel<T>): Promise<IPromptResultWithCancel<T>>;
	override prompt<T>(prompt: IPromptWithDefaultCancel<T>): Promise<IPromptResult<T>>;
	override prompt<T>(prompt: IPrompt<T>): Promise<IPromptResult<T>>;
	override async prompt<T>(prompt: IPrompt<T> | IPromptWithCustomCancel<T>): Promise<IPromptResult<T> | IPromptResultWithCancel<T>> {
		this.promptCallCount++;
		return super.prompt(prompt as IPrompt<T>);
	}
}

/**
 * Builds an isolated {@link MainThreadAuthentication} instance. Extracted from the suite's
 * `setup()` so a test can override `dialogService`/`productService` and get its own instance
 * with fresh DI wiring -- services are resolved at construction time, so stubbing them on an
 * already-built instance's collection has no effect on it.
 */
function createMainThreadAuthentication(
	disposables: Pick<DisposableStore, 'add'>,
	overrides?: { dialogService?: IDialogService; productService?: IProductService },
): { mainThreadAuthentication: MainThreadAuthentication; instantiationService: TestInstantiationService; rpcProtocol: TestRPCProtocol } {
	// --- End Positron ---
	// services
	const services = new ServiceCollection();
	services.set(ILogService, new SyncDescriptor(NullLogService));
	services.set(IDialogService, new SyncDescriptor(TestDialogService, [{ confirmed: true }]));
	services.set(IStorageService, new SyncDescriptor(TestStorageService));
	services.set(ISecretStorageService, new SyncDescriptor(TestSecretStorageService));
	services.set(IDynamicAuthenticationProviderStorageService, new SyncDescriptor(DynamicAuthenticationProviderStorageService));
	services.set(IQuickInputService, new SyncDescriptor(TestQuickInputService));
	services.set(IExtensionService, new SyncDescriptor(TestExtensionService));
	services.set(IActivityService, new SyncDescriptor(TestActivityService));
	services.set(IRemoteAgentService, new SyncDescriptor(TestRemoteAgentService));
	services.set(INotificationService, new SyncDescriptor(TestNotificationService));
	services.set(IHostService, new SyncDescriptor(TestHostService));
	services.set(IUserActivityService, new SyncDescriptor(UserActivityService));
	services.set(IAuthenticationAccessService, new SyncDescriptor(AuthenticationAccessService));
	services.set(IAuthenticationService, new SyncDescriptor(AuthenticationService));
	services.set(IAuthenticationUsageService, new SyncDescriptor(TestAuthUsageService));
	services.set(IAuthenticationExtensionsService, new SyncDescriptor(AuthenticationExtensionsService));
	const instantiationService = disposables.add(new TestInstantiationService(services, undefined, undefined, true));

	// stubs
	// eslint-disable-next-line local/code-no-dangerous-type-assertions
	instantiationService.stub(IOpenerService, {} as Partial<IOpenerService>);
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	instantiationService.stub(IBrowserWorkbenchEnvironmentService, TestEnvironmentService);
	instantiationService.stub(IProductService, overrides?.productService ?? TestProductService);
	// --- Start Positron ---
	if (overrides?.dialogService) {
		instantiationService.stub(IDialogService, overrides.dialogService);
	}
	// --- End Positron ---

	const rpcProtocol = disposables.add(new TestRPCProtocol());
	const mainThreadAuthentication = disposables.add(instantiationService.createInstance(MainThreadAuthentication, rpcProtocol));
	rpcProtocol.set(MainContext.MainThreadAuthentication, mainThreadAuthentication);
	return { mainThreadAuthentication, instantiationService, rpcProtocol };
}

suite('MainThreadAuthentication', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let mainThreadAuthentication: MainThreadAuthentication;
	let rpcProtocol: TestRPCProtocol;
	// --- Start Positron ---
	// Upstream's tests read the suite's instantiationService, which Positron's
	// createMainThreadAuthentication returns.
	let instantiationService: TestInstantiationService;

	setup(async () => {
		// ({ mainThreadAuthentication, rpcProtocol } = createMainThreadAuthentication(disposables));
		({ mainThreadAuthentication, rpcProtocol, instantiationService } = createMainThreadAuthentication(disposables));
	});
	// --- End Positron ---

	test('provider registration completes without errors', async () => {
		// Test basic registration - this should complete without throwing
		await mainThreadAuthentication.$registerAuthenticationProvider({
			id: 'test-provider',
			label: 'Test Provider',
			supportsMultipleAccounts: false
		});

		// Test unregistration - this should also complete without throwing
		await mainThreadAuthentication.$unregisterAuthenticationProvider('test-provider');

		// Success if we reach here without timeout
		assert.ok(true, 'Registration and unregistration completed successfully');
	});

	test('uses an explicit dynamic provider ID for registration and persisted tokens', async () => {
		const authorizationServer = URI.parse('https://auth.example.com');
		const resource = { resource: 'https://resource.example.com/mcp' };
		const providerId = 'https://auth.example.com/ https://resource.example.com/mcp client:configured-client';
		const tokens = [{ access_token: 'stored-token', token_type: 'Bearer', created_at: 0 }];
		const registrations: Parameters<ExtHostAuthenticationShape['$registerDynamicAuthProvider']>[] = [];
		rpcProtocol.set(ExtHostContext.ExtHostAuthentication, upcastPartial<ExtHostAuthenticationShape>({
			$registerDynamicAuthProvider: async (...args) => {
				registrations.push(args);
				const id = args[6] ?? 'unexpected-legacy-id';
				await mainThreadAuthentication.$registerAuthenticationProvider({ id, label: 'Test', supportsMultipleAccounts: false });
				return id;
			},
			$onDidChangeDynamicAuthProviderTokens: async () => { },
		}));
		const storage = instantiationService.get(IDynamicAuthenticationProviderStorageService);
		await storage.storeClientRegistration(providerId, authorizationServer.toString(true), 'configured-client', 'configured-secret');
		await storage.setSessionsForDynamicAuthProvider(providerId, 'configured-client', tokens);
		const metadata = { issuer: authorizationServer.toString(true), response_types_supported: ['code'] };

		const provider = await instantiationService.get(IAuthenticationService).createDynamicAuthenticationProvider(authorizationServer, metadata, resource, undefined, undefined, providerId);
		await mainThreadAuthentication.$unregisterAuthenticationProvider(providerId);
		await rpcProtocol.sync();

		assert.deepStrictEqual({ providerId: provider?.id, registrations }, {
			providerId,
			registrations: [[authorizationServer.toJSON(), metadata, resource, 'configured-client', 'configured-secret', tokens, providerId]],
		});
	});

	test('event suppression during explicit unregistration', async () => {
		let unregisterEventFired = false;
		let eventProviderId: string | undefined;

		// Mock the ext host to capture unregister events
		const mockExtHost = {
			$onDidUnregisterAuthenticationProvider: (id: string) => {
				unregisterEventFired = true;
				eventProviderId = id;
				return Promise.resolve();
			},
			$getSessions: () => Promise.resolve([]),
			// eslint-disable-next-line local/code-no-any-casts
			$createSession: () => Promise.resolve({} as any),
			$removeSession: () => Promise.resolve(),
			$onDidChangeAuthenticationSessions: () => Promise.resolve(),
			$registerDynamicAuthProvider: () => Promise.resolve('test'),
			$registerXaaAuthProvider: () => Promise.resolve('test'),
			$onDidChangeDynamicAuthProviderTokens: () => Promise.resolve(),
			$getSessionsFromChallenges: () => Promise.resolve([]),
			// eslint-disable-next-line local/code-no-any-casts
			$createSessionFromChallenges: () => Promise.resolve({} as any),
		};
		rpcProtocol.set(ExtHostContext.ExtHostAuthentication, mockExtHost);

		// Register a provider
		await mainThreadAuthentication.$registerAuthenticationProvider({
			id: 'test-suppress',
			label: 'Test Suppress',
			supportsMultipleAccounts: false
		});

		// Reset the flag
		unregisterEventFired = false;
		eventProviderId = undefined;

		// Unregister the provider - this should NOT fire the event due to suppression
		await mainThreadAuthentication.$unregisterAuthenticationProvider('test-suppress');

		// Verify the event was suppressed
		assert.strictEqual(unregisterEventFired, false, 'Unregister event should be suppressed during explicit unregistration');
		assert.strictEqual(eventProviderId, undefined, 'No provider ID should be captured from suppressed event');
	});

	test('concurrent provider registrations complete without errors', async () => {
		// Register multiple providers simultaneously
		const registrationPromises = [
			mainThreadAuthentication.$registerAuthenticationProvider({
				id: 'concurrent-1',
				label: 'Concurrent 1',
				supportsMultipleAccounts: false
			}),
			mainThreadAuthentication.$registerAuthenticationProvider({
				id: 'concurrent-2',
				label: 'Concurrent 2',
				supportsMultipleAccounts: false
			}),
			mainThreadAuthentication.$registerAuthenticationProvider({
				id: 'concurrent-3',
				label: 'Concurrent 3',
				supportsMultipleAccounts: false
			})
		];

		await Promise.all(registrationPromises);

		// Unregister all providers
		const unregistrationPromises = [
			mainThreadAuthentication.$unregisterAuthenticationProvider('concurrent-1'),
			mainThreadAuthentication.$unregisterAuthenticationProvider('concurrent-2'),
			mainThreadAuthentication.$unregisterAuthenticationProvider('concurrent-3')
		];

		await Promise.all(unregistrationPromises);

		// Success if we reach here without timeout
		assert.ok(true, 'Concurrent registrations and unregistrations completed successfully');
	});

	test('never lets an extension send workbench-only session options to a provider', async () => {
		const received: unknown[] = [];
		rpcProtocol.set(ExtHostContext.ExtHostAuthentication, upcastPartial<ExtHostAuthenticationShape>({
			$getSessions: (_id, _scopes, options) => {
				received.push(options);
				return Promise.resolve([]);
			},
		}));
		await mainThreadAuthentication.$registerAuthenticationProvider({ id: 'test-reserved', label: 'Test Reserved', supportsMultipleAccounts: false });

		await mainThreadAuthentication.$getSession('test-reserved', ['scope'], 'publisher.extension', 'Extension', {
			silent: true,
			clientId: 'client',
			_workbenchIncludeUnapprovedAccounts: true,
			_workbenchEntraExchangeProbe: { subjectTokens: ['token'] }
		});
		await mainThreadAuthentication.$unregisterAuthenticationProvider('test-reserved');

		// Undefined options do not survive the trip to the extension host.
		assert.deepStrictEqual(received, [{ clientId: 'client', silent: true }]);
	});
});

// --- Start Positron ---
// A sibling suite, not nested in 'MainThreadAuthentication': that suite's setup() already
// builds one MainThreadAuthentication/AuthenticationService per test, and AuthenticationService
// registers a process-wide singleton handler for the 'authentication' extension point, so a
// second instance built inside one of its tests collides ("Handler already set"). Each test here
// builds its own single instance instead.
suite('MainThreadAuthentication createIfNone trust', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const providerId = 'trust-test-provider';
	const extensionId = 'test.extension';

	function mockExtHostFor(rpc: TestRPCProtocol) {
		const mockExtHost = {
			$onDidUnregisterAuthenticationProvider: () => Promise.resolve(),
			$getSessions: () => Promise.resolve([]),
			$createSession: () => Promise.resolve({
				id: 'session-1',
				accessToken: 'token',
				account: { id: 'account-1', label: 'Account 1' },
				scopes: [],
			}),
			$removeSession: () => Promise.resolve(),
			$onDidChangeAuthenticationSessions: () => Promise.resolve(),
			$registerDynamicAuthProvider: () => Promise.resolve('test'),
			$registerXaaAuthProvider: () => Promise.resolve('test'),
			$onDidChangeDynamicAuthProviderTokens: () => Promise.resolve(),
			$getSessionsFromChallenges: () => Promise.resolve([]),
			// eslint-disable-next-line local/code-no-any-casts
			$createSessionFromChallenges: () => Promise.resolve({} as any),
		};
		rpc.set(ExtHostContext.ExtHostAuthentication, mockExtHost);
	}

	test('shows the consent dialog for an untrusted extension creating a new session', async () => {
		const dialogService = new RecordingDialogService({ confirmed: true });
		const { mainThreadAuthentication: mta, rpcProtocol: rpc } = createMainThreadAuthentication(disposables, { dialogService });
		mockExtHostFor(rpc);

		await mta.$registerAuthenticationProvider({ id: providerId, label: 'Trust Test Provider', supportsMultipleAccounts: false });
		await mta.$getSession(providerId, [], extensionId, 'Test Extension', { createIfNone: true });

		assert.strictEqual(dialogService.promptCallCount, 1, 'expected the consent dialog to be shown once');
	});

	test('skips the consent dialog when product.json trusts the extension for this provider', async () => {
		const dialogService = new RecordingDialogService({ confirmed: true });
		const productService = { ...TestProductService, trustedExtensionAuthAccess: { [providerId]: [extensionId] } };
		const { mainThreadAuthentication: mta, rpcProtocol: rpc } = createMainThreadAuthentication(disposables, { dialogService, productService });
		mockExtHostFor(rpc);

		await mta.$registerAuthenticationProvider({ id: providerId, label: 'Trust Test Provider', supportsMultipleAccounts: false });
		await mta.$getSession(providerId, [], extensionId, 'Test Extension', { createIfNone: true });

		assert.strictEqual(dialogService.promptCallCount, 0, 'expected the consent dialog to be skipped for a trusted extension');
	});
});

suite('MainThreadAuthentication Copilot grant', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const assistantId = 'posit.assistant';
	const account = { id: 'account-1', label: 'Account 1' };
	const session = { id: 'session-1', accessToken: 'token', account, scopes: ['read:user'] };

	/** Builds an instance with GitHub registered and Assistant trusted for it, as in product.json. */
	async function setup({ existingSession = false } = {}) {
		const dialogService = new RecordingDialogService({ confirmed: true });
		const productService = { ...TestProductService, trustedExtensionAuthAccess: { github: [assistantId] } };
		const { mainThreadAuthentication: mta, instantiationService, rpcProtocol: rpc } = createMainThreadAuthentication(disposables, { dialogService, productService });
		rpc.set(ExtHostContext.ExtHostAuthentication, {
			$onDidUnregisterAuthenticationProvider: () => Promise.resolve(),
			$getSessions: () => Promise.resolve(existingSession ? [session] : []),
			$createSession: () => Promise.resolve(session),
			$removeSession: () => Promise.resolve(),
			$onDidChangeAuthenticationSessions: () => Promise.resolve(),
			$registerDynamicAuthProvider: () => Promise.resolve('test'),
			$registerXaaAuthProvider: () => Promise.resolve('test'),
			$onDidChangeDynamicAuthProviderTokens: () => Promise.resolve(),
			$getSessionsFromChallenges: () => Promise.resolve([]),
			// eslint-disable-next-line local/code-no-any-casts
			$createSessionFromChallenges: () => Promise.resolve({} as any),
		});
		await mta.$registerAuthenticationProvider({ id: 'github', label: 'GitHub', supportsMultipleAccounts: false });
		const accessService = instantiationService.get(IAuthenticationAccessService);
		return {
			getSession: (extensionId: string, options: AuthenticationGetSessionOptions) =>
				mta.$getSession('github', ['read:user'], extensionId, extensionId, options),
			copilotAllowed: () => accessService.isAccessAllowed('github', account.label, 'GitHub.copilot-chat') === true,
			promptCount: () => dialogService.promptCallCount,
		};
	}

	test('grants Copilot Chat without a consent prompt when Assistant signs in to GitHub', async () => {
		const { getSession, copilotAllowed, promptCount } = await setup();
		assert.ok(await getSession(assistantId, { createIfNone: true }), 'expected a new session');
		assert.deepStrictEqual({ copilot: copilotAllowed(), prompts: promptCount() }, { copilot: true, prompts: 0 });
	});

	test('grants Copilot Chat without a consent prompt when Assistant interactively reuses an existing session', async () => {
		const { getSession, copilotAllowed, promptCount } = await setup({ existingSession: true });
		assert.ok(await getSession(assistantId, { createIfNone: true }), 'expected the existing session');
		assert.deepStrictEqual({ copilot: copilotAllowed(), prompts: promptCount() }, { copilot: true, prompts: 0 });
	});

	test('does not grant Copilot Chat for a silent lookup', async () => {
		const { getSession, copilotAllowed } = await setup({ existingSession: true });
		assert.ok(await getSession(assistantId, { silent: true }), 'expected the silent lookup to return the session');
		assert.strictEqual(copilotAllowed(), false);
	});

	test('does not grant Copilot Chat when another extension signs in', async () => {
		const { getSession, copilotAllowed } = await setup();
		await getSession('test.extension', { createIfNone: true });
		assert.strictEqual(copilotAllowed(), false);
	});
});
// --- End Positron ---
