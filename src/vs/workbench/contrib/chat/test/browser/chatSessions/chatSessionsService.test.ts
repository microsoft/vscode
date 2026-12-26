/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { LanguageFeaturesService } from '../../../../../../editor/common/services/languageFeaturesService.js';
import { USUAL_WORD_SEPARATORS } from '../../../../../../editor/common/core/wordHelper.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, IContextKey, RawContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { applyCodexAgentHostPreference, ChatSessionsService } from '../../../browser/chatSessions/chatSessions.contribution.js';
import { commitChatSession } from '../../../browser/chatSessions/chatSessionCommit.js';
import { ChatSessionOptionsMap, ChatSessionRefreshReason, ChatSessionStatus, ChatSessionsExtensions, IAsyncChatSessionActivationRegistry, IChatSession, IChatSessionHistoryItem, IChatSessionItem, IChatSessionItemController, IChatSessionItemsDelta, IChatSessionOptionsChangeEvent, IChatSessionsExtensionPoint, IChatSessionsService, ReadonlyChatSessionOptionsMap, SessionType } from '../../../common/chatSessionsService.js';
import { IChatSideChatOrigin } from '../../../common/chatSideChatService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { AGENT_HOST_ENABLED_CONTEXT_KEY, IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { AgentHostClaudeAgentEnabledSettingId, AgentHostCodexAgentEnabledSettingId, CodexPreferAgentHostEditorSettingId, GITHUB_COPILOT_PROTECTED_RESOURCE, GITHUB_REPO_PROTECTED_RESOURCE, IAgentHostService, protectedResourcesRequireGitHubCopilotSignIn } from '../../../../../../platform/agentHost/common/agentService.js';
import { ProtectedResourceMetadata } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { RootStateSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { buildDefaultChatUri } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostSavedChat } from '../../../../../../platform/agentHost/common/agentHostSavedChat.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { ICloudSandboxApiService } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { IChatViewHostService } from '../../../browser/chatViewHost.js';
import { IChatDebugService } from '../../../common/chatDebugService.js';
import { IChatEditingSession } from '../../../common/editing/chatEditingService.js';
import { IChatModel, IInputModel, ISerializableChatModelInputState } from '../../../common/model/chatModel.js';
import { IChatArtifacts, IChatArtifactsService } from '../../../common/tools/chatArtifactsService.js';
import { IChatTodoListService } from '../../../common/tools/chatTodoListService.js';
import { CloudSandboxSessionHandler } from '../../../browser/remoteAgentHost/cloudSandboxSessionHandler.js';
import { ReadOnlyChatSession } from '../../../browser/remoteAgentHost/cloudSandboxReadOnlySessionHandler.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { PolicyUnavailableAgentHostContentProvider } from '../../../browser/agentSessions/agentHost/agentHostPolicyUnavailableSession.js';
import { AgentHostInputCompletions } from '../../../browser/widget/input/editor/agentHostInputCompletions.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { MockChatWidgetService } from '../widget/mockChatWidget.js';
import { LocalAgentHostActivationContribution } from '../../../browser/agentSessions/agentHost/agentHostChatContribution.js';
import { LegacyCopilotSandboxMigration } from '../../../browser/chatSessions/legacyCopilotSandboxMigration.js';
import { TestDialogService } from '../../../../../../platform/dialogs/test/common/testDialogService.js';
import { COPILOT_SANDBOX_ENABLED_KEY, NullManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { OperatingSystem } from '../../../../../../base/common/platform.js';
import { AccountPolicyGateState } from '../../../../../services/policies/common/accountPolicyService.js';
import { IRemoteAgentService } from '../../../../../services/remote/common/remoteAgentService.js';
import { IRemoteAgentEnvironment } from '../../../../../../platform/remote/common/remoteAgentEnvironment.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';

suite('Legacy Copilot CLI sandbox migration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const legacyKey = 'github.copilot.chat.cli.sandbox.enabled';
	const currentKey = AgentSandboxSettingId.AgentSandboxEnabled;

	function setupMigration(legacy: string, choice?: 'on' | 'off', os = OperatingSystem.Linux, configuration = new TestConfigurationService()) {
		void configuration.setUserConfiguration(legacyKey, legacy);
		const managed = new class extends NullManagedSettingsService {
			enforced = false;
			override getManagedSettingValue(key: string) { return key === COPILOT_SANDBOX_ENABLED_KEY && this.enforced ? true : undefined; }
		}();
		const migration = new LegacyCopilotSandboxMigration(configuration, managed, {
			_serviceBrand: undefined, gateInfo: { state: AccountPolicyGateState.Inactive }, onDidChangeGateInfo: Event.None, whenInitialized: async () => { },
		}, new TestDialogService(undefined, { result: choice }), upcastPartial<IRemoteAgentService>({
			getConnection: () => upcastPartial({}),
			getRawEnvironment: async () => upcastPartial<IRemoteAgentEnvironment>({ os }),
		}), store.add(new InMemoryStorageService()));
		return { migration, configuration, managed };
	}

	test('shares one decision across concurrent sends and remembers either explicit choice', async () => {
		for (const choice of ['on', 'off'] as const) {
			const { migration, configuration } = setupMigration('allowNetwork', choice, OperatingSystem.Macintosh, new class extends TestConfigurationService {
				override updateValue(key: string, value: string) { return this.setUserConfiguration(key, value); }
			}());
			const first = migration.checkBeforeSend();
			assert.strictEqual(first, migration.checkBeforeSend());
			assert.deepStrictEqual([await first, configuration.getValue(currentKey), migration.checkBeforeSend()], [true, choice, undefined]);
			await configuration.setUserConfiguration(currentKey, undefined);
			assert.strictEqual(migration.checkBeforeSend(), undefined, 'resetting the newer setting does not re-open migration');
		}
	});

	test('a policy-provided off is a decision, not an unset default', () => {
		const configuration = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				return key === currentKey ? { policyValue: super.getValue<T>('test.policy') } : super.inspect(key);
			}
		}({ 'test.policy': 'off' });
		assert.strictEqual(setupMigration('on', 'on', OperatingSystem.Linux, configuration).migration.checkBeforeSend(), undefined);
	});

	test('cancel blocks this send without deciding for the next one', async () => {
		const { migration, configuration } = setupMigration('on');
		assert.deepStrictEqual([await migration.checkBeforeSend(), await migration.checkBeforeSend(), configuration.getValue(currentKey)], [false, false, undefined]);
	});

	test('an explicit newer setting or a managed sandbox floor wins, including during migration', async () => {
		const { migration, configuration, managed } = setupMigration('on', 'on');
		const pending = migration.checkBeforeSend();
		managed.enforced = true;
		assert.deepStrictEqual([await pending, migration.checkBeforeSend(), configuration.getValue(currentKey)], [true, undefined, undefined]);
		managed.enforced = false;
		await configuration.setUserConfiguration(currentKey, 'off');
		assert.strictEqual(migration.checkBeforeSend(), undefined);
	});

	test('does not migrate a legacy opt-out or a Windows host', async () => {
		const windows = setupMigration('on', 'on', OperatingSystem.Windows);
		assert.deepStrictEqual([setupMigration('off').migration.checkBeforeSend(), await windows.migration.checkBeforeSend(), windows.configuration.getValue(currentKey)], [undefined, true, undefined]);
	});
});

suite('Codex Agent Host preference', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function isCodexExtensionHostAvailable(options: {
		agentHostEnabled: boolean;
		codexAgentEnabled: boolean;
		isSessionsWindow: boolean;
		preferAgentHost: boolean;
	}): boolean {
		const configurationService = new TestConfigurationService({
			[AgentHostCodexAgentEnabledSettingId]: options.codexAgentEnabled,
			[CodexPreferAgentHostEditorSettingId]: options.preferAgentHost,
		});
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		AGENT_HOST_ENABLED_CONTEXT_KEY.bindTo(contextKeyService).set(options.agentHostEnabled);
		IsSessionsWindowContext.bindTo(contextKeyService).set(options.isSessionsWindow);

		const contribution = applyCodexAgentHostPreference({
			type: SessionType.Codex,
			name: 'codex',
			displayName: 'Codex',
			description: '',
		});
		const when = ContextKeyExpr.deserialize(contribution.when);
		return !!when && contextKeyService.contextMatchesRules(when);
	}

	test('never surfaces extension-host Codex in the Agents window and replaces it when preferred in the editor', () => {
		assert.deepStrictEqual({
			agentsWindowPreferred: isCodexExtensionHostAvailable({ agentHostEnabled: true, codexAgentEnabled: true, isSessionsWindow: true, preferAgentHost: true }),
			agentsWindowNotPreferred: isCodexExtensionHostAvailable({ agentHostEnabled: true, codexAgentEnabled: true, isSessionsWindow: true, preferAgentHost: false }),
			agentsWindowAgentHostDisabled: isCodexExtensionHostAvailable({ agentHostEnabled: false, codexAgentEnabled: false, isSessionsWindow: true, preferAgentHost: false }),
			editorWindowPreferred: isCodexExtensionHostAvailable({ agentHostEnabled: true, codexAgentEnabled: true, isSessionsWindow: false, preferAgentHost: true }),
			editorWindowNotPreferred: isCodexExtensionHostAvailable({ agentHostEnabled: true, codexAgentEnabled: true, isSessionsWindow: false, preferAgentHost: false }),
			agentHostDisabled: isCodexExtensionHostAvailable({ agentHostEnabled: false, codexAgentEnabled: true, isSessionsWindow: false, preferAgentHost: true }),
			codexAgentDisabled: isCodexExtensionHostAvailable({ agentHostEnabled: true, codexAgentEnabled: false, isSessionsWindow: false, preferAgentHost: true }),
		}, {
			agentsWindowPreferred: false,
			agentsWindowNotPreferred: false,
			agentsWindowAgentHostDisabled: false,
			editorWindowPreferred: false,
			editorWindowNotPreferred: true,
			agentHostDisabled: true,
			codexAgentDisabled: true,
		});
	});
});

suite.skip('ChatSessionsService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let chatSessionsService: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		chatSessionsService = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	suite('extractFileNameFromLink', () => {

		function callExtractFileNameFromLink(filePath: string): string {
			// Access the private method using bracket notation with proper typing
			type ServiceWithPrivateMethod = Record<'extractFileNameFromLink', (filePath: string) => string>;
			return (chatSessionsService as unknown as ServiceWithPrivateMethod)['extractFileNameFromLink'](filePath);
		}

		test('should extract filename from markdown link with link text', () => {
			const input = 'Read [README](file:///path/to/README.md) for more info';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Read README for more info');
		});

		test('should extract filename from markdown link without link text', () => {
			const input = 'Read [](file:///index.js) for instructions';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Read index.js for instructions');
		});

		test('should extract filename from markdown link with empty link text', () => {
			const input = 'Check [  ](file:///config.json) settings';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Check config.json settings');
		});

		test('should handle multiple file links in same string', () => {
			const input = 'See [main](file:///main.js) and [utils](file:///utils/helper.ts)';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'See main and utils');
		});

		test('should handle file path without extension', () => {
			const input = 'Open [](file:///src/components/Button)';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Open Button');
		});

		test('should handle deep file paths', () => {
			const input = 'Edit [](file:///very/deep/nested/path/to/file.tsx)';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Edit file.tsx');
		});

		test('should handle file path that is just a filename', () => {
			const input = 'View [script](file:///script.py)';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'View script');
		});

		test('should handle link text with special characters', () => {
			const input = 'See [App.js (main)](file:///App.js)';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'See App.js (main)');
		});

		test('should return original string if no file links present', () => {
			const input = 'This is just regular text with no links';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'This is just regular text with no links');
		});

		test('should handle mixed content with file links and regular text', () => {
			const input = 'Check [config](file:///config.yml) and visit https://example.com';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Check config and visit https://example.com');
		});

		test('should handle file path with query parameters or fragments', () => {
			const input = 'Open [](file:///index.html?param=value#section)';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Open index.html?param=value#section');
		});

		test('should handle Windows-style paths', () => {
			const input = 'Edit [](file:///C:/Users/user/Documents/file.txt)';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, 'Edit file.txt');
		});

		test('should preserve whitespace around replacements', () => {
			const input = '   Check [](file:///test.js)   ';
			const result = callExtractFileNameFromLink(input);
			assert.strictEqual(result, '   Check test.js   ');
		});
	});
});

suite('ChatSessionsService - input completion triggers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('refreshes task-scheme completion registration without replacing content and ignores stale trigger loads', async () => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		const service = store.add(instantiationService.createInstance(ChatSessionsService));
		const changed = store.add(new Emitter<void>());
		const languageFeatures = new LanguageFeaturesService();
		const model = store.add(createTextModel('@', null, undefined, URI.from({ scheme: Schemas.vscodeChatInput, path: '/task' })));
		let characters: readonly string[] = [];
		let pending: Promise<readonly string[]> | undefined;
		const registration = store.add(service.registerChatSessionContentProvider('cloud-sandbox-task', {
			provideChatSessionContent: async () => { throw new Error('Completion registration must not open a conversation.'); },
			provideChatInputCompletionTriggerCharacters: () => pending ?? Promise.resolve(characters),
			onDidChangeChatInputCompletionTriggerCharacters: changed.event,
		}));
		store.add(new AgentHostInputCompletions(languageFeatures, new MockChatWidgetService(), service, new TestConfigurationService(),
			upcastPartial<IAgentHostConnectionsService>({ resolveSessionResource: () => undefined }),
			upcastPartial<IAgentHostUntitledProvisionalSessionService>({ get: () => undefined })));
		const triggers = () => languageFeatures.completionProvider.ordered(model).map(provider => provider.triggerCharacters);
		await timeout(0);
		const initial = triggers();
		characters = ['@'];
		changed.fire();
		await timeout(0);
		const acquired = triggers();
		const obsolete = new DeferredPromise<readonly string[]>();
		pending = obsolete.p;
		changed.fire();
		pending = undefined;
		characters = ['#', '/'];
		changed.fire();
		await timeout(0);
		await obsolete.complete(['$']);
		await timeout(0);
		const replaced = triggers();
		registration.dispose();
		changed.fire();
		await timeout(0);
		// Besides the characters the host announces, the provider triggers on the characters that end a word.
		const registered = (...announced: string[]) => [...new Set([...announced, ...USUAL_WORD_SEPARATORS])];
		assert.deepStrictEqual({ initial, acquired, replaced, removed: triggers() }, {
			initial: [], acquired: [registered('@')], replaced: [registered('#', '/')], removed: [],
		});
	});
});

suite('ChatSessionsService - async activation', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const sessionType = 'test-activation-order';
	const registry = Registry.as<IAsyncChatSessionActivationRegistry>(ChatSessionsExtensions.AsyncActivation);
	let service: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	function registerProvider(type = sessionType): IDisposable {
		const provider = service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => { throw new Error('Content is not requested during activation'); },
		});
		return store.add(toDisposable(() => provider.dispose()));
	}

	test('does not wait after an opted-in activation lifetime ends before activation resolves', async () => {
		const lifetime = store.add(new CancellationTokenSource());
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			getActivationToken: () => lifetime.token,
			waitForActivation: async () => {
				const provider = registerProvider();
				provider.dispose();
				lifetime.cancel();
				return true;
			},
		}));
		assert.strictEqual(await service.canResolveChatSession(sessionType), false);
	});

	test('an opted-in lifetime releases a pending activation without waiting for its background work', async () => {
		const lifetime = store.add(new CancellationTokenSource());
		const started = new DeferredPromise<IDisposable>();
		const activation = new DeferredPromise<boolean>();
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			getActivationToken: () => lifetime.token,
			waitForActivation: () => {
				void started.complete(registerProvider());
				return activation.p;
			},
		}));
		const pending = service.canResolveChatSession(sessionType);
		(await started.p).dispose();
		lifetime.cancel();
		const resolved = await pending;
		await activation.complete(true);
		assert.strictEqual(resolved, false);
	});

	test('captures the activation lifetime before a replacement owner is registered', async () => {
		const first = store.add(new CancellationTokenSource());
		const second = store.add(new CancellationTokenSource());
		let current = first;
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			getActivationToken: () => current.token,
			waitForActivation: async () => {
				first.cancel();
				current = second;
				registerProvider();
				return true;
			},
		}));
		assert.strictEqual(await service.canResolveChatSession(sessionType), false);
	});

	test('an opted-in lifetime releases the provider-registration wait after successful activation', async () => {
		const lifetime = store.add(new CancellationTokenSource());
		const started = new DeferredPromise<void>();
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			getActivationToken: () => lifetime.token,
			waitForActivation: async () => { void started.complete(); return true; },
		}));
		const pending = service.canResolveChatSession(sessionType);
		await started.p;
		await timeout(0);
		lifetime.cancel();
		assert.strictEqual(await pending, false);
	});

	test('does not activate an already cancelled owner', async () => {
		let activated = false;
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			getActivationToken: () => CancellationToken.Cancelled,
			waitForActivation: async () => { activated = true; return true; },
		}));
		assert.deepStrictEqual({ resolved: await service.canResolveChatSession(sessionType), activated }, { resolved: false, activated: false });
	});

	test('still waits for asynchronous registration and ignores unrelated provider removal', async () => {
		const started = new DeferredPromise<void>();
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			waitForActivation: async () => { void started.complete(); return true; },
		}));
		const pending = service.canResolveChatSession(sessionType);
		await started.p;
		registerProvider('unrelated-activation').dispose();
		registerProvider();
		assert.strictEqual(await pending, true);
	});

	test('accepts a replacement already registered when the original provider is removed during activation', async () => {
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			waitForActivation: async () => {
				registerProvider().dispose();
				registerProvider();
				return true;
			},
		}));
		assert.strictEqual(await service.canResolveChatSession(sessionType), true);
	});

	test('ordinary activation waits for delayed replacement after a registration is retired before consumption', async () => {
		const started = new DeferredPromise<void>();
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			waitForActivation: async () => { void started.complete(); return true; },
		}));
		let resolved = false;
		const pending = service.canResolveChatSession(sessionType).then(value => { resolved = true; return value; });
		await started.p;
		await timeout(0);
		registerProvider().dispose();
		await timeout(0);
		const afterRemoval = resolved;
		registerProvider();
		assert.deepStrictEqual({ afterRemoval, result: await pending }, { afterRemoval: false, result: true });
	});

	test('ordinary activation waits for a replacement when a provider is removed during activation', async () => {
		const activation = new DeferredPromise<boolean>();
		const started = new DeferredPromise<IDisposable>();
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			waitForActivation: () => {
				void started.complete(registerProvider());
				return activation.p;
			},
		}));
		let resolved = false;
		const pending = service.canResolveChatSession(sessionType).then(value => { resolved = true; return value; });
		(await started.p).dispose();
		await timeout(0);
		const duringActivation = resolved;
		await activation.complete(true);
		await timeout(0);
		const awaitingReplacement = resolved;
		registerProvider();
		assert.deepStrictEqual({ duringActivation, awaitingReplacement, result: await pending }, {
			duringActivation: false, awaitingReplacement: false, result: true,
		});
	});

	test('preserves registration order for default and equal priorities, ignoring unmatched and disposed activators', async () => {
		const calls: string[] = [];
		const activate = async (name: string) => {
			calls.push(name);
			return false;
		};
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			waitForActivation: () => activate('first'),
		}));
		store.add(registry.register({
			priority: 0,
			matchSessionType: type => type === sessionType,
			waitForActivation: () => activate('second'),
		}));
		store.add(registry.register({
			priority: 1,
			matchSessionType: () => false,
			waitForActivation: () => activate('unmatched'),
		}));
		const removed = store.add(registry.register({
			priority: 2,
			matchSessionType: type => type === sessionType,
			waitForActivation: () => activate('removed'),
		}));
		removed.dispose();

		assert.deepStrictEqual({ resolved: await service.canResolveChatSession(sessionType), calls }, {
			resolved: false, calls: ['first', 'second'],
		});
	});

	test('tries a higher-priority activator first and falls back when it declines', async () => {
		const calls: string[] = [];
		store.add(registry.register({
			matchSessionType: type => type === sessionType,
			waitForActivation: async () => {
				calls.push('fallback');
				store.add(service.registerChatSessionContentProvider(sessionType, {
					provideChatSessionContent: async () => { throw new Error('Content is not requested during activation'); },
				}));
				return true;
			},
		}));
		store.add(registry.register({
			priority: 1,
			matchSessionType: type => type === sessionType,
			waitForActivation: async () => {
				calls.push('specialized');
				return false;
			},
		}));

		assert.deepStrictEqual({ resolved: await service.canResolveChatSession(sessionType), calls }, {
			resolved: true, calls: ['specialized', 'fallback'],
		});
	});
});

suite('ChatSessionsService - policy history activation', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(provider: 'claude' | 'codex', options: { policy?: boolean; hostEnabled?: boolean; preferAgentHost?: boolean; isSessionsWindow?: boolean } = {}) {
		const setting = provider === 'claude' ? AgentHostClaudeAgentEnabledSettingId : AgentHostCodexAgentEnabledSettingId;
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const value = super.inspect<T>(key);
				return { ...value, policyValue: options.policy !== false && key === setting ? value.value : undefined };
			}
		}({ [setting]: false, [CodexPreferAgentHostEditorSettingId]: options.preferAgentHost !== false });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const subscription = store.add(new RootStateSubscription('policy-history-activation', () => { }));
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IAgentHostEnablementService, { enabled: constObservable(options.hostEnabled !== false) });
		instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: options.isSessionsWindow ?? false });
		const backend = URI.from({ scheme: provider, path: '/saved' });
		instantiationService.stub(IAgentHostService, new class extends mock<IAgentHostService>() {
			override readonly rootState = subscription;
			override readonly onAgentHostExit = Event.None;
			override async listSessions() { return [{ session: backend, provider, startTime: 1, modifiedTime: 1 }]; }
			override async readSavedChat(): Promise<IAgentHostSavedChat> {
				return { session: backend, chat: URI.parse(buildDefaultChatUri(backend)), provider, identity: 'saved-read', availability: { kind: 'available' }, title: '', turns: [], workspace: { kind: 'none' } };
			}
		}());
		instantiationService.stub(IAgentHostConnectionsService, new class extends mock<IAgentHostConnectionsService>() {
			override registerSessionResource(resource: URI): URI { return resource.with({ scheme: `agent-host-${provider}` }); }
		}());
		// As the window starts: what waits for a local agent host's provider before the service resolves its chats
		store.add(instantiationService.createInstance(LocalAgentHostActivationContribution));
		const service = store.add(instantiationService.createInstance(ChatSessionsService));
		return { service, subscription, sessionType: `agent-host-${provider}`, contentProvider: instantiationService.createInstance(PolicyUnavailableAgentHostContentProvider) };
	}

	for (const provider of ['claude', 'codex'] as const) {
		for (const root of ['valid', 'Error', 'undefined']) {
			test(`waits for ${provider} policy history registration with a ${root} root snapshot`, async () => {
				const { service, subscription, sessionType, contentProvider } = createService(provider);
				if (root === 'valid') {
					subscription.handleSnapshot({ agents: [], activeSessions: 0 }, 0);
				} else if (root === 'Error') {
					subscription.setError(new Error('Root snapshot failed'));
				}
				let resolution: boolean | undefined;
				const activation = service.canResolveChatSession(sessionType).then(value => { resolution = value; return value; });
				try {
					await timeout(0);
					const beforeRegistration = resolution;
					store.add(service.registerChatSessionContentProvider(sessionType, contentProvider));
					await timeout(0);
					const session = resolution === true ? store.add(await service.getOrCreateChatSession(URI.from({ scheme: sessionType, path: '/saved' }), CancellationToken.None)) : undefined;
					assert.deepStrictEqual({
						beforeRegistration: beforeRegistration ?? 'pending',
						afterRegistration: resolution ?? 'pending',
						session: session && { history: session.history, readOnly: session.isReadOnly?.get(), canSend: !!session.requestHandler },
						contributions: service.getAllChatSessionContributions().map(contribution => contribution.type),
					}, {
						beforeRegistration: 'pending',
						afterRegistration: true,
						session: { history: [], readOnly: true, canSend: false },
						contributions: [],
					});
				} finally {
					subscription.handleSnapshot({ agents: [], activeSessions: 0 }, 1);
					await activation;
				}
			});
		}

		for (const reason of ['manual disablement', 'global Agent Host disablement']) {
			test(`does not wait for ${provider} history after ${reason}`, async () => {
				const { service, subscription, sessionType } = createService(provider, { policy: reason !== 'manual disablement', hostEnabled: reason !== 'global Agent Host disablement' });
				subscription.handleSnapshot({ agents: [{ provider, displayName: provider, description: 'test', models: [] }], activeSessions: 0 }, 0);
				assert.strictEqual(await service.canResolveChatSession(sessionType), false);
			});
		}
	}

	test('does not wait for Codex policy history when the editor prefers the extension', async () => {
		const { service, subscription, sessionType } = createService('codex', { preferAgentHost: false });
		subscription.handleSnapshot({ agents: [], activeSessions: 0 }, 0);
		assert.strictEqual(await service.canResolveChatSession(sessionType), false);
	});

	test('the Agents window waits for Codex policy history independently of the editor preference', async () => {
		const { service, subscription, sessionType, contentProvider } = createService('codex', { preferAgentHost: false, isSessionsWindow: true });
		subscription.handleSnapshot({ agents: [], activeSessions: 0 }, 0);
		const activation = service.canResolveChatSession(sessionType);
		await timeout(0);
		store.add(service.registerChatSessionContentProvider(sessionType, contentProvider));
		assert.strictEqual(await activation, true);
	});
});

suite('ChatSessionsService - refresh reasons', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('distinguishes initial, automatic and manual controller refreshes', async () => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		const service = store.add(instantiationService.createInstance(ChatSessionsService));
		const reasons: (ChatSessionRefreshReason | undefined)[] = [];
		const sessionType = 'test-refresh-reasons';
		store.add(service.registerChatSessionItemController(sessionType, {
			onDidChangeChatSessionItems: Event.None,
			items: [],
			async refresh(_token, reason) {
				reasons.push(reason);
			},
		}));

		await service.refreshChatSessionItems([sessionType], CancellationToken.None, undefined, 'automatic');
		await service.refreshChatSessionItems([sessionType], CancellationToken.None);

		assert.deepStrictEqual(reasons, ['initial', 'automatic', 'manual']);
	});
});

suite('ChatSessionsService - getChatSessionItems availability', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const GATED_TYPE = 'gated-type';
	const UNGATED_TYPE = 'ungated-type';
	const gatedKey = new RawContextKey<boolean>('test.gatedTypeEnabled', false);

	let service: ChatSessionsService;
	let contextKeyService: ContextKeyService;
	let gatedEnabled: IContextKey<boolean>;

	/**
	 * A minimal item controller that immediately exposes a single session item.
	 * This stands in for an extension-host-registered controller, which is
	 * registered independently of the contribution's `when` clause.
	 */
	class FakeItemController implements IChatSessionItemController {
		private readonly _onDidChange = store.add(new Emitter<IChatSessionItemsDelta>());
		readonly onDidChangeChatSessionItems: Event<IChatSessionItemsDelta> = this._onDidChange.event;

		constructor(private readonly _type: string) { }

		get items(): readonly IChatSessionItem[] {
			return [{
				resource: URI.from({ scheme: this._type, path: `/session-1` }),
				label: `${this._type} session`,
				timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined },
			}];
		}

		async refresh(): Promise<void> { }
	}

	function registerType(type: string, when: string | undefined): void {
		const contribution: IChatSessionsExtensionPoint = { type, name: type, displayName: type, description: '', when };
		store.add(service.registerChatSessionContribution(contribution));
		store.add(service.registerChatSessionItemController(type, new FakeItemController(type)));
	}

	async function resolvedTypes(): Promise<string[]> {
		const types: string[] = [];
		for await (const { chatSessionType, items } of service.getChatSessionItems(undefined, CancellationToken.None)) {
			if (items.length > 0) {
				types.push(chatSessionType);
			}
		}
		return types.sort();
	}

	setup(() => {
		const configurationService = new TestConfigurationService();
		contextKeyService = store.add(new ContextKeyService(configurationService));
		gatedEnabled = gatedKey.bindTo(contextKeyService);

		const instantiationService = store.add(workbenchInstantiationService({
			contextKeyService: () => contextKeyService,
			configurationService: () => configurationService,
		}, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));

		registerType(GATED_TYPE, `${gatedKey.key}`);
		registerType(UNGATED_TYPE, undefined);
	});

	test('excludes a type whose contribution `when` is false', async () => {
		gatedEnabled.set(false);
		assert.deepStrictEqual(await resolvedTypes(), [UNGATED_TYPE]);
	});

	test('includes a type whose contribution `when` is true', async () => {
		gatedEnabled.set(true);
		assert.deepStrictEqual(await resolvedTypes(), [GATED_TYPE, UNGATED_TYPE]);
	});

	test('reflects a runtime `when` flip without re-registration', async () => {
		gatedEnabled.set(true);
		assert.deepStrictEqual(await resolvedTypes(), [GATED_TYPE, UNGATED_TYPE]);

		gatedEnabled.set(false);
		assert.deepStrictEqual(await resolvedTypes(), [UNGATED_TYPE]);
	});
});

suite('ChatSessionsService - retryable initialization', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const type = 'retry-provider';
	const item: IChatSessionItem = {
		resource: URI.from({ scheme: type, path: '/session-1' }),
		label: 'Recovered session',
		timing: { created: 0, lastRequestStarted: undefined, lastRequestEnded: undefined },
	};
	let service: ChatSessionsService;
	let initial: DeferredPromise<void>;
	let refresh: (token: CancellationToken) => Promise<void>;
	let refreshCalls: number;
	let created: number;
	let deleted: number;
	let changed: Emitter<IChatSessionItemsDelta>;
	let registration: IDisposable;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		initial = new DeferredPromise<void>();
		refresh = async () => { };
		refreshCalls = created = deleted = 0;
		changed = store.add(new Emitter<IChatSessionItemsDelta>());
		registration = store.add(service.registerChatSessionItemController(type, {
			onDidChangeChatSessionItems: changed.event,
			items: [item],
			refresh: token => ++refreshCalls === 1 ? initial.p : refresh(token),
			async newChatSessionItem() { created++; return item; },
			async deleteChatSessionItem() { deleted++; },
		}));
	});

	async function list(token = CancellationToken.None, onError?: (error: unknown) => void): Promise<IChatSessionItem[]> {
		const result: IChatSessionItem[] = [];
		for await (const { items } of service.getChatSessionItems([type], token, onError)) {
			result.push(...items);
		}
		return result;
	}

	async function failInitialRefresh(): Promise<void> {
		const errors: unknown[] = [];
		const pending = list(CancellationToken.None, error => errors.push(error));
		await timeout(0);
		const failure = new Error('authentication unavailable');
		await initial.error(failure);
		assert.deepStrictEqual(await pending, []);
		assert.deepStrictEqual(errors, [failure]);
	}

	test('retries a failed startup refresh when listing sessions', async () => {
		await failInitialRefresh();
		assert.deepStrictEqual(await list(), [item]);
		assert.deepStrictEqual(await list(), [item]);
		assert.strictEqual(refreshCalls, 2);
	});

	test('explicit refresh recovers a failed startup refresh', async () => {
		await failInitialRefresh();
		await service.refreshChatSessionItems([type], CancellationToken.None);
		assert.deepStrictEqual(await list(), [item]);
		assert.strictEqual(refreshCalls, 2);
	});

	test('a provider-originated update can recover through initialization', async () => {
		await failInitialRefresh();
		changed.fire({ addedOrUpdated: [item] });
		assert.deepStrictEqual(await list(), [item]);
		assert.strictEqual(refreshCalls, 2);
	});

	test('listing, creation and deletion share one pending retry', async () => {
		await failInitialRefresh();
		const retry = new DeferredPromise<void>();
		refresh = () => retry.p;
		const listing = list();
		const creation = service.createNewChatSessionItem(type, { prompt: 'hello' }, CancellationToken.None);
		const deletion = service.deleteChatSessionItem(item.resource, CancellationToken.None);
		await timeout(0);
		assert.deepStrictEqual({ refreshCalls, created, deleted }, { refreshCalls: 2, created: 0, deleted: 0 });
		await retry.complete();
		assert.deepStrictEqual(await listing, [item]);
		assert.strictEqual(await creation, item);
		await deletion;
		assert.deepStrictEqual({ refreshCalls, created, deleted }, { refreshCalls: 2, created: 1, deleted: 1 });
	});

	test('reports each failed retry without retrying indefinitely', async () => {
		await failInitialRefresh();
		const failure = new Error('still unavailable');
		refresh = async () => { throw failure; };
		const errors: unknown[] = [];
		assert.deepStrictEqual(await list(CancellationToken.None, error => errors.push(error)), []);
		await assert.rejects(service.createNewChatSessionItem(type, { prompt: 'hello' }, CancellationToken.None), failure);
		await assert.rejects(service.deleteChatSessionItem(item.resource, CancellationToken.None), failure);
		assert.deepStrictEqual(errors, [failure]);
		assert.deepStrictEqual({ refreshCalls, created, deleted }, { refreshCalls: 4, created: 0, deleted: 0 });
	});

	test('cancelling one caller does not cancel a shared initialization retry', async () => {
		await failInitialRefresh();
		const retry = new DeferredPromise<void>();
		refresh = () => retry.p;
		const cts = store.add(new CancellationTokenSource());
		const cancelled = assert.rejects(service.createNewChatSessionItem(type, { prompt: 'hello' }, cts.token), isCancellationError);
		const listing = list();
		await timeout(0);
		cts.cancel();
		await cancelled;
		await retry.complete();
		assert.deepStrictEqual(await listing, [item]);
		assert.deepStrictEqual({ refreshCalls, created }, { refreshCalls: 2, created: 0 });
	});

	test('disposing a registration cancels its pending retry', async () => {
		await failInitialRefresh();
		const retry = new DeferredPromise<void>();
		let retryToken = CancellationToken.None;
		refresh = token => { retryToken = token; return retry.p; };
		const deletion = assert.rejects(service.deleteChatSessionItem(item.resource, CancellationToken.None), isCancellationError);
		registration.dispose();
		await deletion;
		await retry.complete();
		assert.strictEqual(retryToken.isCancellationRequested, true);
		assert.strictEqual(deleted, 0);
	});

	test('a replaced controller cannot complete a pending creation', async () => {
		await failInitialRefresh();
		const retry = new DeferredPromise<void>();
		refresh = () => retry.p;
		const creation = assert.rejects(service.createNewChatSessionItem(type, { prompt: 'hello' }, CancellationToken.None), isCancellationError);
		const replacementItem = { ...item, label: 'Replacement session' };
		store.add(service.registerChatSessionItemController(type, {
			onDidChangeChatSessionItems: Event.None,
			items: [replacementItem],
			async refresh() { },
		}));
		await retry.complete();
		await creation;
		registration.dispose();
		assert.deepStrictEqual(await list(), [replacementItem]);
		assert.strictEqual(created, 0);
	});

	test('a late startup failure does not undo a successful explicit refresh', async () => {
		const errors: unknown[] = [];
		const pending = list(CancellationToken.None, error => errors.push(error));
		await timeout(0);
		await service.refreshChatSessionItems([type], CancellationToken.None);
		const failure = new Error('stale startup failure');
		await initial.error(failure);
		await pending;
		assert.deepStrictEqual(errors, [failure]);
		assert.deepStrictEqual(await list(), [item]);
		assert.strictEqual(refreshCalls, 2);
	});
});

suite('ChatSessionsService - in-progress lifecycle', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes in-progress state when its controller is disposed', async () => {
		const changed = store.add(new Emitter<IChatSessionItemsDelta>());
		const sessionType = 'test-provider';
		const controller: IChatSessionItemController = {
			onDidChangeChatSessionItems: changed.event,
			items: [{
				resource: URI.from({ scheme: sessionType, path: '/session-1' }),
				label: 'In-progress session',
				status: ChatSessionStatus.InProgress,
				timing: { created: 0, lastRequestStarted: 0, lastRequestEnded: undefined },
			}],
			async refresh(): Promise<void> { },
		};
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		const service = store.add(instantiationService.createInstance(ChatSessionsService));
		const registration = service.registerChatSessionItemController(sessionType, controller);

		const progressAdded = Event.toPromise(service.onDidChangeInProgress);
		changed.fire({ addedOrUpdated: controller.items });
		await progressAdded;

		const progressRemoved = Event.toPromise(service.onDidChangeInProgress);
		registration.dispose();
		await progressRemoved;

		assert.deepStrictEqual(service.getInProgress(), []);
	});

	test('does not dispose a replacement controller or publish stale progress', async () => {
		const firstRefresh = new DeferredPromise<void>();
		const sessionType = 'test-provider';
		const firstController: IChatSessionItemController = {
			onDidChangeChatSessionItems: Event.None,
			items: [{
				resource: URI.from({ scheme: sessionType, path: '/session-1' }),
				label: 'In-progress session',
				status: ChatSessionStatus.InProgress,
				timing: { created: 0, lastRequestStarted: 0, lastRequestEnded: undefined },
			}],
			refresh: () => firstRefresh.p,
		};
		const replacementController: IChatSessionItemController = {
			onDidChangeChatSessionItems: Event.None,
			items: [],
			async refresh(): Promise<void> { },
		};
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		const service = store.add(instantiationService.createInstance(ChatSessionsService));
		const firstRegistration = service.registerChatSessionItemController(sessionType, firstController);

		type ServiceWithUpdateInProgressStatus = {
			updateInProgressStatus(chatSessionType: string): Promise<void>;
		};
		const staleUpdate = (service as unknown as ServiceWithUpdateInProgressStatus).updateInProgressStatus(sessionType);
		store.add(service.registerChatSessionItemController(sessionType, replacementController));
		firstRegistration.dispose();
		await firstRefresh.complete();
		await staleUpdate;

		assert.deepStrictEqual({
			registeredProviders: service.getRegisteredChatSessionItemProviders(),
			inProgress: service.getInProgress(),
		}, {
			registeredProviders: [sessionType],
			inProgress: [],
		});
	});

	test('coalesces a burst of item changes into one notification and one re-read', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const changed = store.add(new Emitter<IChatSessionItemsDelta>());
			const sessionType = 'test-provider';
			const items: IChatSessionItem[] = Array.from({ length: 50 }, (_, i) => ({
				resource: URI.from({ scheme: sessionType, path: `/session-${i}` }),
				label: `Session ${i}`,
				status: i === 0 ? ChatSessionStatus.InProgress : ChatSessionStatus.Completed,
				timing: { created: 0, lastRequestStarted: 0, lastRequestEnded: undefined },
			}));
			let itemReads = 0;
			const controller: IChatSessionItemController = {
				onDidChangeChatSessionItems: changed.event,
				get items() {
					itemReads++;
					return items;
				},
				async refresh(): Promise<void> { },
			};
			const instantiationService = store.add(workbenchInstantiationService(undefined, store));
			const service = store.add(instantiationService.createInstance(ChatSessionsService));
			store.add(service.registerChatSessionItemController(sessionType, controller));

			const notified: IChatSessionItemsDelta[] = [];
			store.add(service.onDidChangeSessionItems(e => notified.push(e)));

			for (let i = 0; i < 100; i++) {
				changed.fire({ addedOrUpdated: [items[i % items.length]] });
			}
			await timeout(1000);

			assert.deepStrictEqual({
				notifications: notified.length,
				updatedResources: notified.flatMap(e => e.addedOrUpdated ?? []).length,
				itemReads,
				inProgress: service.getInProgress(),
			}, {
				notifications: 1,
				updatedResources: 50,
				itemReads: 1,
				inProgress: [{ chatSessionType: sessionType, count: 1 }],
			});
		});
	});

	test('merges conflicting deltas for the same resource within one interval', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const changed = store.add(new Emitter<IChatSessionItemsDelta>());
			const sessionType = 'test-provider';
			const makeItem = (name: string): IChatSessionItem => ({
				resource: URI.from({ scheme: sessionType, path: `/${name}` }),
				label: name,
				status: ChatSessionStatus.Completed,
				timing: { created: 0, lastRequestStarted: 0, lastRequestEnded: undefined },
			});
			const readded = makeItem('readded');
			const removed = makeItem('removed');
			let itemReads = 0;
			const controller: IChatSessionItemController = {
				onDidChangeChatSessionItems: changed.event,
				get items() {
					itemReads++;
					return [];
				},
				async refresh(): Promise<void> { },
			};
			const instantiationService = store.add(workbenchInstantiationService(undefined, store));
			const service = store.add(instantiationService.createInstance(ChatSessionsService));
			store.add(service.registerChatSessionItemController(sessionType, controller));

			const notified: IChatSessionItemsDelta[] = [];
			store.add(service.onDidChangeSessionItems(e => notified.push(e)));
			const readsBefore = itemReads;

			changed.fire({ removed: [readded.resource] });
			changed.fire({ addedOrUpdated: [readded] });
			changed.fire({ addedOrUpdated: [removed] });
			changed.fire({ removed: [removed.resource] });
			await timeout(1000);

			assert.deepStrictEqual({
				deltas: notified.map(e => ({
					addedOrUpdated: e.addedOrUpdated?.map(i => i.label),
					removed: e.removed?.map(r => r.path),
				})),
				itemReads: itemReads - readsBefore,
			}, {
				deltas: [{ addedOrUpdated: ['readded'], removed: ['/removed'] }],
				itemReads: 1,
			});
		});
	});
});

suite('ChatSessionsService - deletion lifecycle', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let service: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	test('disposes cached content only after controller deletion succeeds', async () => {
		const sessionType = 'delete-provider';
		const resource = URI.from({ scheme: sessionType, path: '/session-1' });
		const counters = { deleted: 0, provided: 0, disposed: 0 };
		let deletionError: Error | undefined = new Error('delete failed');

		store.add(service.registerChatSessionContribution({
			type: sessionType,
			name: sessionType,
			displayName: sessionType,
			description: '',
		}));
		store.add(service.registerChatSessionItemController(sessionType, {
			onDidChangeChatSessionItems: Event.None,
			items: [],
			async refresh(): Promise<void> { },
			async deleteChatSessionItem(): Promise<void> {
				counters.deleted++;
				if (deletionError) {
					throw deletionError;
				}
			},
		}));
		store.add(service.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: async sessionResource => {
				counters.provided++;
				const disposable = store.add(toDisposable(() => {
					counters.disposed++;
				}));
				return {
					sessionResource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => disposable.dispose(),
				};
			},
		}));

		const initialSession = await service.getOrCreateChatSession(resource, CancellationToken.None);
		await assert.rejects(service.deleteChatSessionItem(resource, CancellationToken.None), deletionError);
		const sessionAfterFailure = await service.getOrCreateChatSession(resource, CancellationToken.None);

		deletionError = undefined;
		await service.deleteChatSessionItem(resource, CancellationToken.None);
		const sessionAfterSuccess = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({
			counters,
			cachedAfterFailure: sessionAfterFailure === initialSession,
			recreatedAfterSuccess: sessionAfterSuccess !== initialSession,
		}, {
			counters: { deleted: 2, provided: 2, disposed: 1 },
			cachedAfterFailure: true,
			recreatedAfterSuccess: true,
		});
	});

	test('disposes cached content when the controller removes a session', async () => {
		const sessionType = 'remove-provider';
		const resource = URI.from({ scheme: sessionType, path: '/session-1' });
		const changed = store.add(new Emitter<IChatSessionItemsDelta>());
		const counters = { provided: 0, disposed: 0 };

		store.add(service.registerChatSessionContribution({
			type: sessionType,
			name: sessionType,
			displayName: sessionType,
			description: '',
		}));
		store.add(service.registerChatSessionItemController(sessionType, {
			onDidChangeChatSessionItems: changed.event,
			items: [],
			async refresh(): Promise<void> { },
		}));
		store.add(service.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: async sessionResource => {
				counters.provided++;
				const disposable = store.add(toDisposable(() => {
					counters.disposed++;
				}));
				return {
					sessionResource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => disposable.dispose(),
				};
			},
		}));

		const initialSession = await service.getOrCreateChatSession(resource, CancellationToken.None);
		changed.fire({ removed: [resource] });
		const sessionAfterRemoval = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({
			counters,
			recreatedAfterRemoval: sessionAfterRemoval !== initialSession,
		}, {
			counters: { provided: 2, disposed: 1 },
			recreatedAfterRemoval: true,
		});
	});

	test('cancels pending content resolution when the controller removes a session', async () => {
		const sessionType = 'remove-provider';
		const resource = URI.from({ scheme: sessionType, path: '/session-1' });
		const changed = store.add(new Emitter<IChatSessionItemsDelta>());
		const providerStarted = new DeferredPromise<void>();
		const firstResult = new DeferredPromise<IChatSession>();
		const counters = { provided: 0, disposed: 0 };
		const createSession = (): IChatSession => {
			const disposable = store.add(toDisposable(() => {
				counters.disposed++;
			}));
			return {
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => disposable.dispose(),
			};
		};

		store.add(service.registerChatSessionContribution({
			type: sessionType,
			name: sessionType,
			displayName: sessionType,
			description: '',
		}));
		store.add(service.registerChatSessionItemController(sessionType, {
			onDidChangeChatSessionItems: changed.event,
			items: [],
			async refresh(): Promise<void> { },
		}));
		store.add(service.registerChatSessionContentProvider(sessionType, {
			provideChatSessionContent: async () => {
				counters.provided++;
				if (counters.provided === 1) {
					providerStarted.complete();
					return firstResult.p;
				}
				return createSession();
			},
		}));

		const pendingSession = service.getOrCreateChatSession(resource, CancellationToken.None);
		await providerStarted.p;
		changed.fire({ removed: [resource] });
		await assert.rejects(pendingSession);

		const abandonedSession = createSession();
		firstResult.complete(abandonedSession);
		await firstResult.p;
		const sessionAfterRemoval = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({
			counters,
			recreatedAfterRemoval: sessionAfterRemoval !== abandonedSession,
		}, {
			counters: { provided: 2, disposed: 1 },
			recreatedAfterRemoval: true,
		});
	});
});

suite('ChatSessionsService - side chats', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const type = 'side-chat-origins';
	const resource = URI.from({ scheme: type, path: '/session', fragment: 'side' });
	const origin: IChatSideChatOrigin = {
		sourceSessionResource: resource.with({ fragment: '' }),
		sourceTurnId: 'source-turn',
		sourceTitle: 'Source',
		selection: { text: 'Selected transcript' },
	};
	let service: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
	});

	test('reports unsupported side chats without exposing the session resource', async () => {
		await assert.rejects(service.createSideChat(resource, origin.sourceTurnId, CancellationToken.None), {
			message: 'This conversation does not support side chats.',
		});
	});

	test('preserves the source-context choice when creating side chats through the loaded session', async () => {
		const calls: Parameters<NonNullable<IChatSession['createSideChat']>>[] = [];
		const target = { resource: resource.with({ fragment: 'new-side' }), label: 'Side Chat', timing: { created: 0, lastRequestStarted: 0, lastRequestEnded: 0 } };
		const createSideChat: NonNullable<IChatSession['createSideChat']> = async (...args) => {
			calls.push(args);
			return target;
		};
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => ({
				sessionResource, history: [], createSideChat, onWillDispose: Event.None, dispose: () => { },
			}),
		}));
		await service.getOrCreateChatSession(resource, CancellationToken.None);

		await service.createSideChat(resource, origin.sourceTurnId, CancellationToken.None, origin.selection);
		await service.createSideChat(resource, origin.sourceTurnId, CancellationToken.None, undefined, false);

		assert.deepStrictEqual(calls, [
			[origin.sourceTurnId, CancellationToken.None, origin.selection, undefined],
			[origin.sourceTurnId, CancellationToken.None, undefined, false],
		]);
	});

	test('observes late loading, title hydration, disposal, reloading and provider removal', async () => {
		const metadata = observableValue<IChatSideChatOrigin | undefined>('origin', { ...origin, sourceTitle: undefined });
		const provider = store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => {
				const onWillDispose = store.add(new Emitter<void>());
				const disposable = store.add(toDisposable(() => onWillDispose.fire()));
				return { sessionResource, history: [], sideChatOrigin: metadata, onWillDispose: onWillDispose.event, dispose: () => disposable.dispose() };
			},
		}));
		const observed = service.observeSideChatOrigin(resource);
		const origins: (IChatSideChatOrigin | undefined)[] = [];
		store.add(autorun(reader => origins.push(observed.read(reader))));
		const session = await service.getOrCreateChatSession(resource, CancellationToken.None);
		metadata.set(origin, undefined);
		session.dispose();
		await service.getOrCreateChatSession(resource, CancellationToken.None);
		provider.dispose();
		metadata.set({ ...origin, sourceTitle: 'After removal' }, undefined);

		assert.deepStrictEqual(origins, [undefined, { ...origin, sourceTitle: undefined }, origin, undefined, origin, undefined]);
	});

	test('resolves a late materialized-resource alias without loading another session', async () => {
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => ({
				sessionResource, history: [], sideChatOrigin: constObservable(origin), onWillDispose: Event.None, dispose: () => { },
			}),
		}));
		const alias = resource.with({ path: '/materialized' });
		const observed = service.observeSideChatOrigin(alias);
		const origins: (IChatSideChatOrigin | undefined)[] = [];
		store.add(autorun(reader => origins.push(observed.read(reader))));
		await service.getOrCreateChatSession(resource, CancellationToken.None);
		service.registerSessionResourceAlias(resource, alias);
		assert.deepStrictEqual(origins, [undefined, origin]);
	});

	test('does not invent an origin for a loaded provider without side-chat metadata', async () => {
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => ({
				sessionResource, history: [], onWillDispose: Event.None, dispose: () => { },
			}),
		}));
		await service.getOrCreateChatSession(resource, CancellationToken.None);
		assert.strictEqual(service.observeSideChatOrigin(resource).get(), undefined);
	});
});

suite('ChatSessionsService - session resolution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let service: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	test('deduplicates concurrent session content resolution', async () => {
		const type = 'deduplicated-resolution';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const providerStarted = new DeferredPromise<void>();
		const completeProvider = new DeferredPromise<void>();
		let provideCalls = 0;
		const session = {
			sessionResource: resource,
			history: [],
			onWillDispose: Event.None,
			dispose: () => { },
		};
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => {
				provideCalls++;
				providerStarted.complete();
				await completeProvider.p;
				return session;
			},
		}));

		const first = service.getOrCreateChatSession(resource, CancellationToken.None);
		const second = service.getOrCreateChatSession(resource, CancellationToken.None);
		await providerStarted.p;
		await completeProvider.complete();
		const [firstSession, secondSession] = await Promise.all([first, second]);

		assert.deepStrictEqual({
			provideCalls,
			sameSession: firstSession === secondSession,
		}, {
			provideCalls: 1,
			sameSession: true,
		});
	});

	test('retries after a failed session content resolution', async () => {
		const type = 'retryable-resolution';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		let provideCalls = 0;
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => {
				provideCalls++;
				if (provideCalls === 1) {
					throw new Error('temporary failure');
				}
				return {
					sessionResource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => { },
				};
			},
		}));

		await assert.rejects(service.getOrCreateChatSession(resource, CancellationToken.None), /temporary failure/);
		const session = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({
			provideCalls,
			resource: session.sessionResource.toString(),
		}, {
			provideCalls: 2,
			resource: resource.toString(),
		});
	});

	test('keeps original callers through repeated provider replacement and disposes late content', async () => {
		const type = 'replaced-pending-content';
		const resource = URI.from({ scheme: type, path: '/saved' });
		const firstStarted = new DeferredPromise<void>();
		const secondStarted = new DeferredPromise<void>();
		const firstContent = new DeferredPromise<IChatSession>();
		const secondContent = new DeferredPromise<IChatSession>();
		const callerCancellation = store.add(new CancellationTokenSource());
		const calls: string[] = [];
		const disposed: string[] = [];
		const firstRegistration = store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: () => {
				calls.push('first');
				firstStarted.complete();
				return firstContent.p;
			},
		}));
		const originalCallers = Promise.all([
			service.getOrCreateChatSession(resource, callerCancellation.token),
			service.getOrCreateChatSession(resource, CancellationToken.None),
		]);
		await firstStarted.p;
		firstRegistration.dispose();
		const secondRegistration = store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: () => {
				calls.push('second');
				secondStarted.complete();
				return secondContent.p;
			},
		}));
		// Surface a rejected original caller rather than timing out waiting for the replacement.
		await Promise.race([secondStarted.p, originalCallers]);
		const joinedDuringReplacement = service.getOrCreateChatSession(resource, CancellationToken.None);
		secondRegistration.dispose();
		const replacementSession: IChatSession = {
			sessionResource: resource, history: [], isReadOnly: constObservable(true),
			options: new Map([['model', 'replacement-model']]), onWillDispose: Event.None, dispose: () => { },
		};
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => {
				calls.push('third');
				return replacementSession;
			},
		}));
		const [sessions, joinedSession] = await Promise.all([originalCallers, joinedDuringReplacement]);
		await firstContent.complete({ sessionResource: resource, history: [], options: new Map([['model', 'first-model']]), onWillDispose: Event.None, dispose: () => { disposed.push('first'); } });
		await secondContent.complete({ sessionResource: resource, history: [], options: new Map([['model', 'second-model']]), onWillDispose: Event.None, dispose: () => { disposed.push('second'); } });
		const cached = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({
			calls, disposed, callerCancelled: callerCancellation.token.isCancellationRequested,
			originalCallersReceivedReplacement: sessions.map(session => session === replacementSession),
			joinedCallerReceivedReplacement: joinedSession === replacementSession,
			cachedReplacement: cached === replacementSession,
			model: service.getSessionOption(resource, 'model'),
		}, {
			calls: ['first', 'second', 'third'], disposed: ['first', 'second'], callerCancelled: false,
			originalCallersReceivedReplacement: [true, true], joinedCallerReceivedReplacement: true, cachedReplacement: true, model: 'replacement-model',
		});
	});

	test('disposes content resolved just before provider replacement without publishing its options', async () => {
		const type = 'resolved-before-replacement';
		const resource = URI.from({ scheme: type, path: '/saved' });
		const started = new DeferredPromise<void>();
		const content = new DeferredPromise<IChatSession>();
		const publishedOptions: IChatSessionOptionsChangeEvent['updates'][] = [];
		const calls: string[] = [];
		let retiredContentDisposed = 0;
		store.add(service.onDidChangeSessionOptions(event => publishedOptions.push(event.updates)));
		const registration = store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: () => {
				calls.push('retired');
				started.complete();
				return content.p;
			},
		}));
		const replacementSession: IChatSession = {
			sessionResource: resource, history: [], options: new Map([['model', 'replacement-model']]),
			onWillDispose: Event.None, dispose: () => { },
		};
		const pending = service.getOrCreateChatSession(resource, CancellationToken.None);
		await started.p;
		// Retire after the content promise resolves but before its awaiting continuation runs.
		const replaced = content.p.then(() => {
			registration.dispose();
			store.add(service.registerChatSessionContentProvider(type, {
				provideChatSessionContent: async () => {
					calls.push('replacement');
					return replacementSession;
				},
			}));
		});
		await content.complete({
			sessionResource: resource, history: [], options: new Map([['model', 'retired-model']]),
			onWillDispose: Event.None, dispose: () => { retiredContentDisposed++; },
		});
		await replaced;
		const session = await pending;
		const cached = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({ calls, retiredContentDisposed, publishedOptions, receivedReplacement: session === replacementSession, cachedReplacement: cached === replacementSession }, {
			calls: ['retired', 'replacement'], retiredContentDisposed: 1, publishedOptions: [replacementSession.options], receivedReplacement: true, cachedReplacement: true,
		});
	});

	test('replaces cached content retired before the shared resolution returns', async () => {
		const type = 'replaced-cached-content';
		const resource = URI.from({ scheme: type, path: '/saved' });
		const joined = new DeferredPromise<IChatSession>();
		const calls: string[] = [];
		const retiredWillDispose = store.add(new Emitter<void>());
		let retiredContentDisposed = 0;
		let cachedModelAtRetirement: ReturnType<ChatSessionsService['getSessionOption']>;
		const retiredContent = store.add(toDisposable(() => { retiredContentDisposed++; retiredWillDispose.fire(); }));
		const retiredSession: IChatSession = {
			sessionResource: resource, history: [], options: new Map([['model', 'retired-model']]),
			onWillDispose: retiredWillDispose.event, dispose: () => retiredContent.dispose(),
		};
		const replacementSession: IChatSession = {
			sessionResource: resource, history: [], options: new Map([['model', 'replacement-model']]),
			onWillDispose: Event.None, dispose: () => { },
		};
		const registration = store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => { calls.push('retired'); return retiredSession; },
		}));
		store.add(service.onDidChangeSessionOptions(event => {
			if (event.updates === retiredSession.options) {
				// The cache exists now; this runs before the outer resolution's await resumes.
				queueMicrotask(() => {
					cachedModelAtRetirement = service.getSessionOption(resource, 'model');
					registration.dispose();
					store.add(service.registerChatSessionContentProvider(type, {
						provideChatSessionContent: async () => { calls.push('replacement'); return replacementSession; },
					}));
					void joined.settleWith(service.getOrCreateChatSession(resource, CancellationToken.None));
				});
			}
		}));
		const originalCallers = Promise.all([
			service.getOrCreateChatSession(resource, CancellationToken.None),
			service.getOrCreateChatSession(resource, CancellationToken.None),
		]);
		const [sessions, joinedSession] = await Promise.all([originalCallers, joined.p]);
		const cachedModelAfterResolution = service.getSessionOption(resource, 'model');
		const cached = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({
			calls, cachedModelAtRetirement, retiredContentDisposed, cachedModelAfterResolution,
			originalCallersReceivedReplacement: sessions.map(session => session === replacementSession),
			joinedCallerReceivedReplacement: joinedSession === replacementSession,
			cachedReplacement: cached === replacementSession,
		}, {
			calls: ['retired', 'replacement'], cachedModelAtRetirement: 'retired-model', retiredContentDisposed: 1, cachedModelAfterResolution: 'replacement-model',
			originalCallersReceivedReplacement: [true, true], joinedCallerReceivedReplacement: true, cachedReplacement: true,
		});
	});

	test('keeps cached content alive for a joining caller when the original caller cancels', async () => {
		const type = 'joined-cached-content';
		const resource = URI.from({ scheme: type, path: '/saved' });
		const cancellation = store.add(new CancellationTokenSource());
		const joined = new DeferredPromise<IChatSession>();
		const willDispose = store.add(new Emitter<void>());
		let disposed = 0;
		let provideCalls = 0;
		const content = store.add(toDisposable(() => { disposed++; willDispose.fire(); }));
		const session: IChatSession = {
			sessionResource: resource, history: [], options: new Map([['model', 'live-model']]),
			onWillDispose: willDispose.event, dispose: () => content.dispose(),
		};
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => { provideCalls++; return session; },
		}));
		store.add(Event.once(service.onDidChangeSessionOptions)(() => {
			queueMicrotask(() => {
				void joined.settleWith(service.getOrCreateChatSession(resource, CancellationToken.None));
				cancellation.cancel();
			});
		}));
		const cancelled = assert.rejects(service.getOrCreateChatSession(resource, cancellation.token), isCancellationError);
		const joinedSession = await joined.p;
		await cancelled;

		assert.deepStrictEqual({
			provideCalls, disposed, joinedSameSession: joinedSession === session, cachedModel: service.getSessionOption(resource, 'model'),
		}, {
			provideCalls: 1, disposed: 0, joinedSameSession: true, cachedModel: 'live-model',
		});
	});

	test('acquires fresh content when a new caller arrives after cached resolution was cancelled', async () => {
		const type = 'reacquired-cached-content';
		const resource = URI.from({ scheme: type, path: '/saved' });
		const cancellation = store.add(new CancellationTokenSource());
		const joined = new DeferredPromise<IChatSession>();
		const willDispose = store.add(new Emitter<void>());
		let disposed = 0;
		let provideCalls = 0;
		const content = store.add(toDisposable(() => { disposed++; willDispose.fire(); }));
		const cancelledSession: IChatSession = {
			sessionResource: resource, history: [], options: new Map([['model', 'cancelled-model']]),
			onWillDispose: willDispose.event, dispose: () => content.dispose(),
		};
		const currentSession: IChatSession = {
			sessionResource: resource, history: [], options: new Map([['model', 'current-model']]),
			onWillDispose: Event.None, dispose: () => { },
		};
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => ++provideCalls === 1 ? cancelledSession : currentSession,
		}));
		store.add(Event.once(service.onDidChangeSessionOptions)(() => {
			queueMicrotask(() => {
				cancellation.cancel();
				void joined.settleWith(service.getOrCreateChatSession(resource, CancellationToken.None));
			});
		}));
		const cancelled = assert.rejects(service.getOrCreateChatSession(resource, cancellation.token), isCancellationError);
		const joinedSession = await joined.p;
		await cancelled;

		assert.deepStrictEqual({
			provideCalls, disposed, joinedCurrentSession: joinedSession === currentSession, cachedModel: service.getSessionOption(resource, 'model'),
		}, {
			provideCalls: 2, disposed: 1, joinedCurrentSession: true, cachedModel: 'current-model',
		});
	});

	test('a cancelled newcomer does not acquire content while the previous resolution settles', async () => {
		const type = 'cancelled-newcomer';
		const resource = URI.from({ scheme: type, path: '/saved' });
		const cancellation = store.add(new CancellationTokenSource());
		const joined = new DeferredPromise<IChatSession>();
		const willDispose = store.add(new Emitter<void>());
		let disposed = 0;
		let provideCalls = 0;
		const content = store.add(toDisposable(() => { disposed++; willDispose.fire(); }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => {
				provideCalls++;
				return {
					sessionResource: resource, history: [], options: new Map([['model', 'cancelled-model']]),
					onWillDispose: willDispose.event, dispose: () => content.dispose(),
				};
			},
		}));
		store.add(Event.once(service.onDidChangeSessionOptions)(() => {
			queueMicrotask(() => {
				cancellation.cancel();
				void joined.settleWith(service.getOrCreateChatSession(resource, CancellationToken.Cancelled));
			});
		}));
		await Promise.all([
			assert.rejects(service.getOrCreateChatSession(resource, cancellation.token), isCancellationError),
			assert.rejects(joined.p, isCancellationError),
		]);

		assert.deepStrictEqual({ provideCalls, disposed, cachedModel: service.getSessionOption(resource, 'model') }, {
			provideCalls: 1, disposed: 1, cachedModel: undefined,
		});
	});

	test('reacquires an untitled session while cancelled input-state resolution is still pending', async () => {
		const type = 'cancelled-untitled-options';
		const resource = URI.from({ scheme: type, path: '/untitled-saved' });
		const cancellation = store.add(new CancellationTokenSource());
		const started = new DeferredPromise<void>();
		const stalled = new DeferredPromise<undefined>();
		let optionCalls = 0;
		store.add(service.registerChatSessionItemController(type, {
			onDidChangeChatSessionItems: Event.None, items: [], refresh: async () => { },
			getNewChatSessionInputState: async () => {
				if (++optionCalls === 1) {
					started.complete();
					return stalled.p;
				}
				return [{ id: 'model', name: 'Model', items: [{ id: 'current-model', name: 'Current model' }] }];
			},
		}));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => ({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { } }),
		}));
		const cancelled = assert.rejects(service.getOrCreateChatSession(resource, cancellation.token), isCancellationError);
		await started.p;
		cancellation.cancel();
		await cancelled;
		try {
			const current = await service.getOrCreateChatSession(resource, CancellationToken.None);
			assert.deepStrictEqual({ optionCalls, oldOptionsSettled: stalled.isSettled, model: current.options?.get('model') }, {
				optionCalls: 2, oldOptionsSettled: false, model: { id: 'current-model', name: 'Current model' },
			});
		} finally {
			await stalled.complete(undefined);
		}
	});

	for (const terminalAction of ['provider removal', 'session deletion', 'all callers cancelling'] as const) {
		test(`${terminalAction} after caching terminates the shared resolution and disposes content once`, async () => {
			const type = 'cancelled-cached-content';
			const resource = URI.from({ scheme: type, path: '/saved' });
			const changed = store.add(new Emitter<IChatSessionItemsDelta>());
			const willDispose = store.add(new Emitter<void>());
			const cancellation = store.add(new CancellationTokenSource());
			let disposed = 0;
			let provideCalls = 0;
			let cachedModelBeforeCancellation: ReturnType<ChatSessionsService['getSessionOption']>;
			const content = store.add(toDisposable(() => { disposed++; willDispose.fire(); }));
			store.add(service.registerChatSessionItemController(type, {
				onDidChangeChatSessionItems: changed.event, items: [], refresh: async () => { },
			}));
			const registration = store.add(service.registerChatSessionContentProvider(type, {
				provideChatSessionContent: async () => {
					provideCalls++;
					return {
						sessionResource: resource, history: [], options: new Map([['model', 'cancelled-model']]),
						onWillDispose: willDispose.event, dispose: () => content.dispose(),
					};
				},
			}));
			store.add(service.onDidChangeSessionOptions(() => {
				queueMicrotask(() => {
					cachedModelBeforeCancellation = service.getSessionOption(resource, 'model');
					if (terminalAction === 'provider removal') {
						registration.dispose();
					} else if (terminalAction === 'session deletion') {
						changed.fire({ removed: [resource] });
					} else {
						cancellation.cancel();
					}
				});
			}));
			const callers = await Promise.allSettled([
				service.getOrCreateChatSession(resource, cancellation.token),
				service.getOrCreateChatSession(resource, cancellation.token),
			]);

			assert.deepStrictEqual({
				provideCalls, disposed, cachedModelBeforeCancellation,
				cancelled: callers.map(result => result.status === 'rejected' && isCancellationError(result.reason)),
				cachedModel: service.getSessionOption(resource, 'model'),
			}, {
				provideCalls: 1, disposed: 1, cachedModelBeforeCancellation: 'cancelled-model', cancelled: [true, true], cachedModel: undefined,
			});
		});
	}

	for (const terminalAction of ['session deletion', 'all callers cancelling'] as const) {
		test(`${terminalAction} during provider replacement terminates the shared resolution`, async () => {
			const type = 'terminated-replacement';
			const resource = URI.from({ scheme: type, path: '/saved' });
			const changed = store.add(new Emitter<IChatSessionItemsDelta>());
			const started = new DeferredPromise<void>();
			const delayed = new DeferredPromise<IChatSession>();
			const firstCancellation = store.add(new CancellationTokenSource());
			const secondCancellation = store.add(new CancellationTokenSource());
			let replacementCalls = 0;
			let lateDisposed = 0;
			store.add(service.registerChatSessionItemController(type, {
				onDidChangeChatSessionItems: changed.event, items: [], refresh: async () => { },
			}));
			const registration = store.add(service.registerChatSessionContentProvider(type, {
				provideChatSessionContent: () => { started.complete(); return delayed.p; },
			}));
			const callers = Promise.all([
				assert.rejects(service.getOrCreateChatSession(resource, firstCancellation.token), isCancellationError),
				assert.rejects(service.getOrCreateChatSession(resource, secondCancellation.token), isCancellationError),
			]);
			await started.p;
			registration.dispose();
			store.add(service.registerChatSessionContentProvider(type, {
				provideChatSessionContent: async () => {
					replacementCalls++;
					return { sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { } };
				},
			}));
			if (terminalAction === 'session deletion') {
				changed.fire({ removed: [resource] });
			} else {
				firstCancellation.cancel();
				secondCancellation.cancel();
			}
			await callers;
			await delayed.complete({ sessionResource: resource, history: [], options: new Map([['model', 'retired-model']]), onWillDispose: Event.None, dispose: () => { lateDisposed++; } });

			assert.deepStrictEqual({ replacementCalls, lateDisposed, model: service.getSessionOption(resource, 'model') }, {
				replacementCalls: 0, lateDisposed: 1, model: undefined,
			});
		});
	}

	test('provider removal without replacement cancels shared pending content', async () => {
		const type = 'removed-pending-content';
		const resource = URI.from({ scheme: type, path: '/saved' });
		const started = new DeferredPromise<void>();
		const delayed = new DeferredPromise<IChatSession>();
		let lateDisposed = 0;
		const registration = store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: () => { started.complete(); return delayed.p; },
		}));
		const callers = Promise.all([
			assert.rejects(service.getOrCreateChatSession(resource, CancellationToken.None), isCancellationError),
			assert.rejects(service.getOrCreateChatSession(resource, CancellationToken.None), isCancellationError),
		]);
		await started.p;
		registration.dispose();
		await callers;
		await delayed.complete({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { lateDisposed++; } });
		assert.strictEqual(lateDisposed, 1);
	});

	test('provider cancellation without retirement fails once and permits a later explicit acquire', async () => {
		const type = 'provider-cancelled-content';
		const resource = URI.from({ scheme: type, path: '/saved' });
		let provideCalls = 0;
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async () => {
				provideCalls++;
				if (provideCalls === 1) {
					throw new CancellationError();
				}
				return { sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => { } };
			},
		}));

		await assert.rejects(service.getOrCreateChatSession(resource, CancellationToken.None), isCancellationError);
		const callsBeforeExplicitAcquire = provideCalls;
		const session = await service.getOrCreateChatSession(resource, CancellationToken.None);
		assert.deepStrictEqual({ callsBeforeExplicitAcquire, provideCalls, resource: session.sessionResource }, {
			callsBeforeExplicitAcquire: 1, provideCalls: 2, resource,
		});
	});

	test('does not let one caller cancellation cancel the shared resolution', async () => {
		const type = 'independent-cancellation';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const providerStarted = new DeferredPromise<void>();
		const completeProvider = new DeferredPromise<void>();
		const cancellationTokenSource = store.add(new CancellationTokenSource());
		let provideCalls = 0;
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => {
				provideCalls++;
				providerStarted.complete();
				await completeProvider.p;
				return {
					sessionResource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => { },
				};
			},
		}));

		const cancelled = service.getOrCreateChatSession(resource, cancellationTokenSource.token);
		const retained = service.getOrCreateChatSession(resource, CancellationToken.None);
		await providerStarted.p;
		cancellationTokenSource.cancel();
		await assert.rejects(cancelled);
		await completeProvider.complete();
		const session = await retained;

		assert.deepStrictEqual({
			provideCalls,
			resource: session.sessionResource.toString(),
		}, {
			provideCalls: 1,
			resource: resource.toString(),
		});
	});

	test('cancels resolution when every caller has cancelled', async () => {
		const type = 'all-callers-cancelled';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const providerStarted = new DeferredPromise<void>();
		const cancellationObserved = new DeferredPromise<void>();
		const cancellationTokenSource = store.add(new CancellationTokenSource());
		let provideCalls = 0;
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async (_sessionResource, token) => {
				provideCalls++;
				if (provideCalls === 1) {
					providerStarted.complete();
					const cancellationListener = token.onCancellationRequested(() => cancellationObserved.complete());
					await cancellationObserved.p;
					cancellationListener.dispose();
					throw new Error('cancelled');
				}
				return {
					sessionResource: resource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => { },
				};
			},
		}));

		const cancelled = service.getOrCreateChatSession(resource, cancellationTokenSource.token);
		await providerStarted.p;
		cancellationTokenSource.cancel();
		await cancellationObserved.p;
		await assert.rejects(cancelled);
		const retried = await service.getOrCreateChatSession(resource, CancellationToken.None);

		assert.deepStrictEqual({
			provideCalls,
			retriedResource: retried.sessionResource.toString(),
		}, {
			provideCalls: 2,
			retriedResource: resource.toString(),
		});
	});

	test('disposes a session returned after every caller has cancelled', async () => {
		const type = 'uncooperative-cancellation';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const providerStarted = new DeferredPromise<void>();
		const completeProvider = new DeferredPromise<void>();
		const sessionDisposed = new DeferredPromise<void>();
		const cancellationTokenSource = store.add(new CancellationTokenSource());
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => {
				providerStarted.complete();
				await completeProvider.p;
				return {
					sessionResource,
					history: [],
					onWillDispose: Event.None,
					dispose: () => sessionDisposed.complete(),
				};
			},
		}));

		const cancelled = service.getOrCreateChatSession(resource, cancellationTokenSource.token);
		await providerStarted.p;
		cancellationTokenSource.cancel();
		await assert.rejects(cancelled);
		await completeProvider.complete();
		await sessionDisposed.p;

		assert.deepStrictEqual({ disposed: sessionDisposed.isSettled }, { disposed: true });
	});
});

suite('ChatSessionsService - requiresCopilotSignInForSessionType', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let service: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	function register(type: string, extra: Partial<IChatSessionsExtensionPoint>): void {
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '', ...extra }));
	}

	test('evaluates a functional requiresCopilotSignIn, and reads a static flag otherwise', () => {
		// Declarative (extension) types supply a static boolean, read directly.
		register('static-required', { requiresCopilotSignIn: true });
		register('static-not-required', { requiresCopilotSignIn: false });

		// Programmatic types (e.g. agent host) own a function deriving the
		// requirement from their agent's advertised protected resources — an agent
		// that marks the Copilot resource `required: false` (Claude native, Codex on
		// OpenAI) is usable without signing in; an unresolved agent falls back to
		// "required".
		const resourcesByProvider: Record<string, readonly ProtectedResourceMetadata[] | undefined> = {
			proxy: [GITHUB_COPILOT_PROTECTED_RESOURCE, GITHUB_REPO_PROTECTED_RESOURCE],
			native: [{ ...GITHUB_COPILOT_PROTECTED_RESOURCE, required: false }, GITHUB_REPO_PROTECTED_RESOURCE],
			'codex-openai': [{ ...GITHUB_COPILOT_PROTECTED_RESOURCE, required: false }],
			unresolved: undefined,
		};
		const derive = (provider: string) => () => {
			const resources = resourcesByProvider[provider];
			return resources !== undefined ? protectedResourcesRequireGitHubCopilotSignIn(resources) : true;
		};
		register('ah-proxy', { agentHostProviderId: 'proxy', requiresCopilotSignIn: derive('proxy') });
		register('ah-native', { agentHostProviderId: 'native', requiresCopilotSignIn: derive('native') });
		register('ah-codex-openai', { agentHostProviderId: 'codex-openai', requiresCopilotSignIn: derive('codex-openai') });
		register('ah-unresolved', { agentHostProviderId: 'unresolved', requiresCopilotSignIn: derive('unresolved') });

		assert.deepStrictEqual({
			staticRequired: service.requiresCopilotSignInForSessionType('static-required'),
			staticNotRequired: service.requiresCopilotSignInForSessionType('static-not-required'),
			ahProxy: service.requiresCopilotSignInForSessionType('ah-proxy'),
			ahNative: service.requiresCopilotSignInForSessionType('ah-native'),
			ahCodexOpenai: service.requiresCopilotSignInForSessionType('ah-codex-openai'),
			ahUnresolved: service.requiresCopilotSignInForSessionType('ah-unresolved'),
			unknownType: service.requiresCopilotSignInForSessionType('never-registered'),
		}, {
			staticRequired: true,
			staticNotRequired: false,
			ahProxy: true,
			ahNative: false,
			ahCodexOpenai: false,
			ahUnresolved: true,
			unknownType: false,
		});
	});

	test('a contribution change event re-fires onDidChangeAvailability until it is unregistered', () => {
		const changed = store.add(new Emitter<void>());
		let availabilityFires = 0;
		store.add(service.onDidChangeAvailability(() => availabilityFires++));

		// Registering the contribution fires availability once (a type appeared);
		// its onDidChangeRequiresCopilotSignIn is wired generically.
		const registration = store.add(service.registerChatSessionContribution({
			type: 'dyn', name: 'dyn', displayName: 'dyn', description: '',
			requiresCopilotSignIn: () => true,
			onDidChangeRequiresCopilotSignIn: changed.event,
		}));
		const afterRegister = availabilityFires;

		changed.fire();
		const afterChange = availabilityFires;

		// Unregistering disposes the subscription (and fires once for the removal),
		// so a later change no longer drives availability.
		registration.dispose();
		const afterDispose = availabilityFires;
		changed.fire();
		const afterChangePostDispose = availabilityFires;

		assert.deepStrictEqual(
			{ afterRegister, afterChange, afterDispose, afterChangePostDispose },
			{ afterRegister: 1, afterChange: 2, afterDispose: 3, afterChangePostDispose: 3 },
		);
	});

	test('creation availability changes preserve the registered type and stop notifying after disposal', () => {
		const changed = store.add(new Emitter<void>());
		let hidden = false;
		const availability: (boolean | undefined)[] = [];
		const registration = store.add(service.registerChatSessionContribution({
			type: 'dyn', name: 'dyn', displayName: 'dyn', description: '',
			get hideFromSessionTypePicker() { return hidden; },
			onDidChangeAvailability: changed.event,
		}));
		store.add(service.onDidChangeAvailability(() => {
			availability.push(service.getChatSessionContribution('dyn')?.hideFromSessionTypePicker);
		}));

		hidden = true;
		changed.fire();
		hidden = false;
		changed.fire();
		registration.dispose();
		changed.fire();

		assert.deepStrictEqual(availability, [true, false, undefined]);
	});
});

suite('ChatSessionsService - archive capability', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestItemController implements IChatSessionItemController {
		readonly onDidChangeChatSessionItems = Event.None;

		constructor(
			readonly setChatSessionItemArchived?: (resource: URI, archived: boolean) => void,
		) { }

		readonly items: readonly IChatSessionItem[] = [];

		async refresh(): Promise<void> { }
	}

	let service: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	test('archive discovery is opt-in and demand is shared across surfaces and provider lifetimes', () => {
		const calls: { provider: string; requested: boolean }[] = [];
		const state = observableValue<'idle' | 'loading' | 'loaded' | 'error'>('archive', 'idle');
		const registration = store.add(service.registerChatSessionItemArchiveProvider({
			state, setRequested: requested => calls.push({ provider: 'first', requested }),
		}));
		const before = [...calls];
		const first = store.add(service.acquireArchivedSessionItems());
		const second = store.add(service.acquireArchivedSessionItems());
		state.set('loading', undefined);
		const loading = service.archivedSessionItems.get();
		first.dispose();
		registration.dispose();
		store.add(service.registerChatSessionItemArchiveProvider({
			state: constObservable('loaded'),
			setRequested: requested => calls.push({ provider: 'replacement', requested }),
		}));
		second.dispose();
		assert.deepStrictEqual({ before, loading, calls }, {
			before: [], loading: { available: true, state: 'loading' },
			calls: [
				{ provider: 'first', requested: true }, { provider: 'first', requested: false },
				{ provider: 'replacement', requested: true }, { provider: 'replacement', requested: false },
			],
		});
	});

	test('delegates to the registered controller', () => {
		const sessionType = 'supported-type';
		const updates: { resource: string; archived: boolean }[] = [];
		const controller = new TestItemController((resource, archived) => updates.push({ resource: resource.toString(), archived }));
		store.add(service.registerChatSessionContribution({
			type: sessionType,
			name: sessionType,
			displayName: sessionType,
			description: '',
		}));
		store.add(service.registerChatSessionItemController(sessionType, controller));

		const resource = URI.from({ scheme: sessionType, path: '/session-1' });
		service.setChatSessionItemArchived(resource, true);

		assert.deepStrictEqual({
			canSetArchived: service.canSetChatSessionItemArchived(resource),
			updates,
		}, {
			canSetArchived: true,
			updates: [{ resource: resource.toString(), archived: true }],
		});
	});

	test('reports and rejects an unsupported controller', () => {
		const sessionType = 'unsupported-type';
		store.add(service.registerChatSessionContribution({
			type: sessionType,
			name: sessionType,
			displayName: sessionType,
			description: '',
		}));
		store.add(service.registerChatSessionItemController(sessionType, new TestItemController()));

		const resource = URI.from({ scheme: sessionType, path: '/session-1' });
		assert.strictEqual(service.canSetChatSessionItemArchived(resource), false);
		assert.throws(() => service.setChatSessionItemArchived(resource, true), /does not support archiving/);
	});
});

suite('ChatSessionsService - read capability', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestItemController implements IChatSessionItemController {
		readonly onDidChangeChatSessionItems = Event.None;

		constructor(
			readonly setChatSessionItemRead?: (resource: URI, isRead: boolean) => void,
		) { }

		readonly items: readonly IChatSessionItem[] = [];

		async refresh(): Promise<void> { }
	}

	let service: ChatSessionsService;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	test('delegates to the registered controller', () => {
		const sessionType = 'read-supported-type';
		const updates: { resource: string; isRead: boolean }[] = [];
		const controller = new TestItemController((resource, isRead) => updates.push({ resource: resource.toString(), isRead }));
		store.add(service.registerChatSessionContribution({
			type: sessionType,
			name: sessionType,
			displayName: sessionType,
			description: '',
		}));
		store.add(service.registerChatSessionItemController(sessionType, controller));

		const resource = URI.from({ scheme: sessionType, path: '/session-1' });
		service.setChatSessionItemRead(resource, true);
		service.setChatSessionItemRead(resource, false);

		assert.deepStrictEqual({
			canSetRead: service.canSetChatSessionItemRead(resource),
			updates,
		}, {
			canSetRead: true,
			updates: [
				{ resource: resource.toString(), isRead: true },
				{ resource: resource.toString(), isRead: false },
			],
		});
	});

	test('reports and rejects an unsupported controller', () => {
		const sessionType = 'read-unsupported-type';
		store.add(service.registerChatSessionContribution({
			type: sessionType,
			name: sessionType,
			displayName: sessionType,
			description: '',
		}));
		store.add(service.registerChatSessionItemController(sessionType, new TestItemController()));

		const resource = URI.from({ scheme: sessionType, path: '/session-1' });
		assert.strictEqual(service.canSetChatSessionItemRead(resource), false);
		assert.throws(() => service.setChatSessionItemRead(resource, true), /does not own read state/);
	});
});

suite('commitChatSession', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a chat view commits its draft without writing to getter-only provider content', async () => {
		const services = workbenchInstantiationService(undefined, store);
		const original = URI.parse('test-chat:/untitled-draft');
		const committed = URI.parse('test-chat:/committed');
		const provided: IChatSession = {
			sessionResource: committed, history: [], onWillDispose: Event.None, dispose: () => { },
			get transferredState() { return undefined; },
		};
		const editingSession = upcastPartial<IChatEditingSession>({});
		const inputState = upcastPartial<ISerializableChatModelInputState>({ inputText: 'unsent follow-up' });
		const model = upcastPartial<IChatModel>({ editingSession, inputModel: upcastPartial<IInputModel>({ toJSON: () => inputState }) });
		const widget = upcastPartial<IChatWidget>({ viewContext: { viewId: 'test-view' } });
		let transfer: Parameters<IChatService['setSessionCommitState']> | undefined;
		let opened: URI | undefined;
		services.stub(IChatSessionsService, { getAllChatSessionContributions: () => [], getOrCreateChatSession: async () => provided, fireSessionCommitted: () => { } });
		services.stub(IChatService, {
			acquireExistingSession: () => ({ object: model, dispose: () => { } }),
			setSessionCommitState: (...args) => { transfer = args; },
			migrateRequests: () => { },
		});
		services.stub(IChatWidgetService, { getWidgetBySessionResource: () => widget });
		services.stub(IChatViewHostService, { openSession: async resource => { opened = resource; return widget; } });
		services.stub(IChatTodoListService, { migrateTodos: () => { } });
		services.stub(IChatArtifactsService, { getArtifacts: () => upcastPartial<IChatArtifacts>({ migrate: () => { } }) });
		services.stub(IChatDebugService, {});

		await services.invokeFunction(commitChatSession, original.scheme, original, committed);
		assert.deepStrictEqual({ transfer, opened }, { transfer: [provided, { editingSession, inputState }], opened: committed });
	});
});

suite('ChatSessionsService - untitled↔real session aliases', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let service: ChatSessionsService;

	const untitled = URI.from({ scheme: 'remoteProvider', path: '/untitled-abc' });
	const real = URI.from({ scheme: 'remoteProvider', path: '/real-abc' });

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	test('setMaterializedSessionResource publishes the forward untitled→real mapping', () => {
		assert.strictEqual(service.getMaterializedSessionResource(untitled), undefined, 'no mapping before publish');
		// The inverse alias alone must not publish the forward mapping (it is only
		// published once the real session has loaded).
		service.registerSessionResourceAlias(untitled, real);
		assert.strictEqual(service.getMaterializedSessionResource(untitled), undefined, 'registerSessionResourceAlias alone does not publish the forward mapping');
		service.setMaterializedSessionResource(untitled, real);
		assert.strictEqual(service.getMaterializedSessionResource(untitled)?.toString(), real.toString());
	});

	test('clearMaterializedSessionResource clears the forward mapping when called with the untitled key', () => {
		service.registerSessionResourceAlias(untitled, real);
		service.setMaterializedSessionResource(untitled, real);
		service.clearMaterializedSessionResource(untitled);
		assert.strictEqual(service.getMaterializedSessionResource(untitled), undefined);
	});

	test('clearMaterializedSessionResource clears the forward mapping when called with the real value', () => {
		service.registerSessionResourceAlias(untitled, real);
		service.setMaterializedSessionResource(untitled, real);
		service.clearMaterializedSessionResource(real);
		assert.strictEqual(service.getMaterializedSessionResource(untitled), undefined);
	});

	test('options selected before first send survive disposal of the untitled session', async () => {
		const type = untitled.scheme;
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: (resource: URI) => Promise.resolve({
				sessionResource: resource,
				history: [],
				onWillDispose: Event.None,
				dispose: () => { },
			}),
		}));

		// Create the untitled session entry and record a user option selection on it.
		await service.getOrCreateChatSession(untitled, CancellationToken.None);
		service.setSessionOption(untitled, 'model', 'sonnet');

		// Materialize: register the inverse alias, load the real session, publish
		// the forward mapping.
		service.registerSessionResourceAlias(untitled, real);
		await service.getOrCreateChatSession(real, CancellationToken.None);
		service.setMaterializedSessionResource(untitled, real);

		// The real session resolves the option through the inverse alias.
		assert.strictEqual(service.getSessionOption(real, 'model'), 'sonnet');

		// Disposing the untitled model clears only the forward mapping; the inverse
		// alias is intentionally kept, so the real session keeps resolving the
		// option to the untitled entry.
		service.clearMaterializedSessionResource(untitled);
		assert.strictEqual(service.getSessionOption(real, 'model'), 'sonnet');
	});
});

suite('ChatSessionsService - lightweight history reads', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let service: ChatSessionsService;
	let instantiationService: ReturnType<typeof workbenchInstantiationService>;

	setup(() => {
		instantiationService = store.add(workbenchInstantiationService(undefined, store));
		service = store.add(instantiationService.createInstance(ChatSessionsService));
	});

	function registerHistoryProvider(type: string, history: readonly IChatSessionHistoryItem[], counters: { provided: number; disposed: number }): void {
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async resource => {
				counters.provided++;
				return {
					sessionResource: resource,
					history,
					onWillDispose: Event.None,
					dispose: () => counters.disposed++,
				};
			},
		}));
	}

	test('loads and disposes uncached sessions without retaining them', async () => {
		const type = 'history-preview';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const history: readonly IChatSessionHistoryItem[] = [{ type: 'request', prompt: 'Summarize the changes', participant: 'test' }];
		const counters = { provided: 0, disposed: 0 };
		registerHistoryProvider(type, history, counters);

		const first = await service.getChatSessionHistory(resource, CancellationToken.None);
		const second = await service.getChatSessionHistory(resource, CancellationToken.None);

		assert.deepStrictEqual({ first, second, counters }, {
			first: history,
			second: history,
			counters: { provided: 2, disposed: 2 },
		});
	});

	test('a concurrent sandbox history preview cannot dispose the conversation being retained for an editor', async () => {
		const type = 'history-sandbox';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const historyReady = new DeferredPromise<void>();
		const bothReaders = new DeferredPromise<void>();
		let historyReads = 0;
		let provided = 0;
		instantiationService.stub(IChatService, new class extends mock<IChatService>() {
			override readonly onDidSubmitRequest = Event.None;
			override setSessionTitle(): void { }
		}());
		instantiationService.stub(ICloudSandboxApiService, new class extends mock<ICloudSandboxApiService>() {
			override async getSessionHistory() { historyReads++; await historyReady.p; return undefined; }
			override invalidateSessionHistory(): void { }
		}());
		const handler = store.add(instantiationService.createInstance(CloudSandboxSessionHandler, {
			taskId: 'task', agentId: 'test', connectionAuthority: 'test',
		}));
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: (resource, token) => {
				if (++provided === 2) {
					void bothReaders.complete();
				}
				return handler.provideChatSessionContent(resource, token);
			},
		}));
		const preview = service.getChatSessionHistory(resource, CancellationToken.None);
		const opening = service.getOrCreateChatSession(resource, CancellationToken.None);
		await bothReaders.p;
		await historyReady.complete();
		const [history, session] = await Promise.all([preview, opening]);
		let disposed = false;
		store.add(session.onWillDispose(() => disposed = true));
		const live = store.add(new ReadOnlyChatSession(resource, [
			{ type: 'request', id: 'live', prompt: 'Live history', participant: 'test' },
		], 'Live title', constObservable(false)));
		let liveDisposed = false;
		store.add(live.onWillDispose(() => liveDisposed = true));
		handler.setLiveProvider({ provideChatSessionContent: async () => live });
		await timeout(0);
		const promoted = {
			history: session.history, readOnly: session.isReadOnly?.get(), disposed, liveDisposed,
			retained: session === await service.getOrCreateChatSession(resource, CancellationToken.None),
		};
		session.dispose();
		assert.deepStrictEqual({ history, historyReads, provided, promoted, disposed, liveDisposed }, {
			history: [], historyReads: 1, provided: 2,
			promoted: { history: live.history, readOnly: false, disposed: false, liveDisposed: false, retained: true },
			disposed: true, liveDisposed: true,
		});
	});

	test('disposes a late history session when its reader cancels before the provider returns', async () => {
		const type = 'history-cancelled';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const started = new DeferredPromise<void>();
		const response = new DeferredPromise<IChatSession>();
		const cancellation = store.add(new CancellationTokenSource());
		let disposed = 0;
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: () => { void started.complete(); return response.p; },
		}));
		const history = service.getChatSessionHistory(resource, cancellation.token);
		await started.p;
		const cancelled = assert.rejects(history, isCancellationError);
		cancellation.cancel();
		await cancelled;
		await response.complete({ sessionResource: resource, history: [], onWillDispose: Event.None, dispose: () => disposed++ });
		await timeout(0);
		assert.strictEqual(disposed, 1);
	});

	test('reads an already retained session without resolving it again', async () => {
		const type = 'history-cached';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const history: readonly IChatSessionHistoryItem[] = [{ type: 'request', prompt: 'Continue the review', participant: 'test' }];
		const counters = { provided: 0, disposed: 0 };
		registerHistoryProvider(type, history, counters);

		await service.getOrCreateChatSession(resource, CancellationToken.None);
		const result = await service.getChatSessionHistory(resource, CancellationToken.None);

		assert.deepStrictEqual({ result, counters }, {
			result: history,
			counters: { provided: 1, disposed: 0 },
		});
	});

	test('reads an aliased retained session without resolving it again', async () => {
		const type = 'history-cached-alias';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		const alias = URI.from({ scheme: type, path: '/session-1-materialized' });
		const history: readonly IChatSessionHistoryItem[] = [{ type: 'request', prompt: 'Continue the aliased session', participant: 'test' }];
		const counters = { provided: 0, disposed: 0 };
		registerHistoryProvider(type, history, counters);

		await service.getOrCreateChatSession(resource, CancellationToken.None);
		service.registerSessionResourceAlias(resource, alias);
		const result = await service.getChatSessionHistory(alias, CancellationToken.None);

		assert.deepStrictEqual({ result, counters }, {
			result: history,
			counters: { provided: 1, disposed: 0 },
		});
	});

	test('resolves alternative session types through their primary provider', async () => {
		const type = 'history-primary';
		const alternativeType = 'history-alternative';
		const resource = URI.from({ scheme: alternativeType, path: '/session-1' });
		const history: readonly IChatSessionHistoryItem[] = [{ type: 'request', prompt: 'Read through the primary provider', participant: 'test' }];
		const counters = { provided: 0, disposed: 0 };
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '', alternativeIds: [alternativeType] }));
		store.add(service.registerChatSessionContentProvider(type, {
			provideChatSessionContent: async sessionResource => {
				counters.provided++;
				return {
					sessionResource,
					history,
					onWillDispose: Event.None,
					dispose: () => counters.disposed++,
				};
			},
		}));

		const result = await service.getChatSessionHistory(resource, CancellationToken.None);

		assert.deepStrictEqual({ result, counters }, {
			result: history,
			counters: { provided: 1, disposed: 1 },
		});
	});

	test('returns empty history for an unretained untitled session', async () => {
		const resource = URI.from({ scheme: 'history-untitled', path: '/untitled-session-1' });

		assert.deepStrictEqual(await service.getChatSessionHistory(resource, CancellationToken.None), []);
	});

	test('throws when a retained-session provider cannot be resolved', async () => {
		const type = 'history-unresolvable';
		const resource = URI.from({ scheme: type, path: '/session-1' });
		store.add(service.registerChatSessionContribution({ type, name: type, displayName: type, description: '' }));

		await assert.rejects(service.getChatSessionHistory(resource, CancellationToken.None), new Error(`Cannot find provider '${type}'`));
	});
});

suite('ChatSessionOptionsMap', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('toStrValueArray', () => {

		test('should return undefined for undefined input', () => {
			assert.strictEqual(ChatSessionOptionsMap.toStrValueArray(undefined), undefined);
		});

		test('should convert a Map to an array of {optionId, value}', () => {
			const map = new Map([['models', 'gpt-4'], ['repo', 'my-repo']]);
			assert.deepStrictEqual(ChatSessionOptionsMap.toStrValueArray(map), [
				{ optionId: 'models', value: 'gpt-4' },
				{ optionId: 'repo', value: 'my-repo' },
			]);
		});

		test('should extract .id from IChatSessionProviderOptionItem values', () => {
			const map: ReadonlyChatSessionOptionsMap = new Map([
				['agent', { id: 'copilot', name: 'Copilot' }],
			]);
			assert.deepStrictEqual(ChatSessionOptionsMap.toStrValueArray(map), [
				{ optionId: 'agent', value: 'copilot' },
			]);
		});

		test('should handle a plain object as if it were a record (defensive fallback)', () => {
			// Simulates a Map that lost its prototype during serialization
			const plainObject = { models: 'gpt-4', repo: 'my-repo' } as unknown as ReadonlyChatSessionOptionsMap;
			assert.deepStrictEqual(ChatSessionOptionsMap.toStrValueArray(plainObject), [
				{ optionId: 'models', value: 'gpt-4' },
				{ optionId: 'repo', value: 'my-repo' },
			]);
		});
	});

	suite('toRecord', () => {

		test('should convert a Map to a record', () => {
			const map = new Map([['models', 'gpt-4']]);
			const record = ChatSessionOptionsMap.toRecord(map);
			assert.strictEqual(record['models'], 'gpt-4');
		});

		test('should handle a plain object as if it were a record (defensive fallback)', () => {
			const plainObject = { models: 'gpt-4' } as unknown as ReadonlyChatSessionOptionsMap;
			const record = ChatSessionOptionsMap.toRecord(plainObject);
			assert.strictEqual(record['models'], 'gpt-4');
		});
	});

	suite('fromRecord', () => {

		test('should convert a record to a Map', () => {
			const map = ChatSessionOptionsMap.fromRecord({ models: 'gpt-4', repo: 'my-repo' });
			assert.strictEqual(map.get('models'), 'gpt-4');
			assert.strictEqual(map.get('repo'), 'my-repo');
			assert.strictEqual(map.size, 2);
		});
	});
});
