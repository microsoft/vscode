/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { ICommandEvent, ICommandService, CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { NullWorkbenchAssignmentService } from '../../../../services/assignment/test/common/nullAssignmentService.js';
import { IChatWidget, IChatWidgetService } from '../../browser/chat.js';
import { ChatTipService, CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND, CREATE_AGENT_TRACKING_COMMAND, CREATE_PROMPT_TRACKING_COMMAND, CREATE_SKILL_TRACKING_COMMAND, FORK_CONVERSATION_TRACKING_COMMAND, IChatTip, IChatTipProvider, ITipDefinition, selectWelcomeTip, TipEligibilityTracker, TipTrackingCommands } from '../../browser/chatTipService.js';
import { IChatMode, IChatModes } from '../../common/chatModes.js';
import { AgentInstructionFileType, IPromptPath, IPromptsService, IAgentInstructionFile, PromptsStorage } from '../../common/promptSyntax/service/promptsService.js';
import { URI } from '../../../../../base/common/uri.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { storeSelectedModel } from '../../common/chatSelectedModel.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, OPEN_AGENTS_WINDOW_COMMAND_ID } from '../../common/constants.js';
import { PromptsType } from '../../common/promptSyntax/promptTypes.js';
import { ILanguageModelToolsService } from '../../common/tools/languageModelToolsService.js';
import { MockLanguageModelToolsService } from '../common/tools/mockLanguageModelToolsService.js';
import { ChatTipExperiment, ChatTipTier, TIP_CATALOG, extractCommandIds } from '../../browser/chatTipCatalog.js';
import { AgentsWindowOpenSource, isAgentsWindowOpenSource } from '../../../../../platform/window/common/window.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { TestChatEntitlementService } from '../../../../test/common/workbenchTestServices.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { MockChatService } from '../common/chatService/mockChatService.js';
import { CreateSlashCommandsUsageTracker } from '../../browser/createSlashCommandsUsageTracker.js';
import { ChatRequestDynamicVariablePart, ChatRequestSlashCommandPart, IParsedChatRequest } from '../../common/requestParser/chatParserTypes.js';
import { OffsetRange } from '../../../../../editor/common/core/ranges/offsetRange.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { localChatSessionType } from '../../common/chatSessionsService.js';
import { GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID, GENERATE_PROMPT_COMMAND_ID } from '../../browser/actions/chatActions.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ResolvedKeybinding } from '../../../../../base/common/keybindings.js';
import { SEND_IN_BACKGROUND_COMMAND_ID } from '../../../sessions/common/sessionCommands.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../sessions/common/sessionConfig.js';
import { ChatInputCanScheduleContext } from '../../../sessions/common/contextkeys.js';
import { ChatAutomationsEnabledContext } from '../../common/automations/automationsEnabled.js';
import { COPILOT_CLI_LOCAL_AH_SCHEME } from '../../browser/copilotCliEventsUri.js';

class MockContextKeyServiceWithRulesMatching extends MockContextKeyService {
	override contextMatchesRules(rules: ContextKeyExpression): boolean {
		return rules.evaluate({ getValue: (key: string) => this.getContextKeyValue(key) });
	}
}

class TrackingConfigurationService extends TestConfigurationService {
	public lastUpdateTarget: ConfigurationTarget | undefined;
	public lastUpdateKey: string | undefined;
	public lastUpdateValue: unknown;

	override updateValue(key: string, value: unknown, arg3?: unknown): Promise<void> {
		this.lastUpdateKey = key;
		this.lastUpdateValue = value;
		this.lastUpdateTarget = arg3 as ConfigurationTarget | undefined;
		return Promise.resolve(undefined);
	}
}

suite('ChatTipService', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let contextKeyService: MockContextKeyServiceWithRulesMatching;
	let configurationService: TestConfigurationService;
	let commandExecutedEmitter: Emitter<ICommandEvent>;
	let storageService: InMemoryStorageService;
	let mockInstructionFiles: IAgentInstructionFile[];
	let mockPromptInstructionFiles: IPromptPath[];
	let chatEntitlementService: TestChatEntitlementService;
	let currentChatModes: IChatModes;
	let catalogCommandRegistrations: Map<string, IDisposable>;

	/**
	 * Registers every `command:` link referenced by the real {@link TIP_CATALOG} so that tips are
	 * considered eligible, simulating a running workbench where these commands exist. Returns a map
	 * keyed by command id so individual registrations can be disposed to simulate a missing command.
	 */
	function registerCatalogCommands(): Map<string, IDisposable> {
		const registrations = new Map<string, IDisposable>();
		for (const tip of TIP_CATALOG) {
			const message = tip.buildMessage({
				keybindingService: { lookupKeybinding: () => undefined } as Partial<IKeybindingService> as IKeybindingService,
				experimentalTipMessages: new Map(),
			}).value;
			for (const commandId of extractCommandIds(message)) {
				if (registrations.has(commandId) || CommandsRegistry.getCommand(commandId)) {
					continue;
				}
				const registration = CommandsRegistry.registerCommand(commandId, () => { });
				registrations.set(commandId, registration);
				testDisposables.add(registration);
			}
		}
		return registrations;
	}

	function createProductService(hasCopilot: boolean): IProductService {
		return {
			_serviceBrand: undefined,
			defaultChatAgent: hasCopilot ? { chatExtensionId: 'github.copilot-chat' } : undefined,
		} as IProductService;
	}

	function createService(hasCopilot: boolean = true, tipsEnabled: boolean = true): ChatTipService {
		instantiationService.stub(IProductService, createProductService(hasCopilot));
		configurationService.setUserConfiguration('chat.tips.enabled', tipsEnabled);
		return testDisposables.add(instantiationService.createInstance(ChatTipService));
	}

	/**
	 * Creates a mock ITipDefinition with a buildMessage function.
	 * Tests can provide any ITipDefinition properties except buildMessage.
	 */
	function createMockTip(overrides: Omit<Partial<ITipDefinition>, 'buildMessage'> & Pick<ITipDefinition, 'id'> & { message?: string }): ITipDefinition {
		const { message, ...rest } = overrides;
		return {
			tier: ChatTipTier.Qol,
			...rest,
			buildMessage: () => new MarkdownString(message ?? 'test'),
		};
	}

	function createMockMode(overrides: Omit<Partial<IChatMode>, 'name' | 'label' | 'icon' | 'description'> & { id: string; name?: string }): IChatMode {
		const { name = overrides.id, ...rest } = overrides;
		return {
			name: constObservable(name),
			label: constObservable(name),
			icon: constObservable(undefined),
			description: constObservable(undefined),
			isBuiltin: rest.isBuiltin ?? false,
			...rest,
		} as IChatMode;
	}

	function createMockChatModes(builtin: readonly IChatMode[], custom: readonly IChatMode[]): IChatModes {
		return {
			onDidChange: Event.None,
			builtin,
			custom,
			findModeById: id => builtin.find(mode => mode.id === id) ?? custom.find(mode => mode.id === id),
			findModeByName: name => builtin.find(mode => mode.name.get() === name) ?? custom.find(mode => mode.name.get() === name),
			waitForPendingUpdates: async () => { },
		};
	}

	setup(() => {
		instantiationService = testDisposables.add(new TestInstantiationService());
		contextKeyService = new MockContextKeyServiceWithRulesMatching();
		contextKeyService.createKey(ChatContextKeys.foregroundSessionCount.key, 1);
		configurationService = new TestConfigurationService();
		commandExecutedEmitter = testDisposables.add(new Emitter<ICommandEvent>());
		storageService = testDisposables.add(new InMemoryStorageService());
		mockInstructionFiles = [];
		mockPromptInstructionFiles = [];
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ICommandService, {
			onDidExecuteCommand: commandExecutedEmitter.event,
			onWillExecuteCommand: testDisposables.add(new Emitter<ICommandEvent>()).event,
		} as Partial<ICommandService> as ICommandService);
		instantiationService.stub(IPromptsService, {
			listAgentInstructions: async () => mockInstructionFiles,
			listPromptFiles: async () => mockPromptInstructionFiles,
			onDidChangeCustomAgents: Event.None,
		} as Partial<IPromptsService> as IPromptsService);
		instantiationService.stub(ILanguageModelToolsService, testDisposables.add(new MockLanguageModelToolsService()));
		chatEntitlementService = new TestChatEntitlementService();
		chatEntitlementService.entitlement = ChatEntitlement.Available;
		instantiationService.stub(IChatEntitlementService, chatEntitlementService);
		instantiationService.stub(IChatService, new MockChatService());
		currentChatModes = createMockChatModes([], [createMockMode({ id: 'plan', name: 'Plan' })]);
		const widget = {
			scopedContextKeyService: contextKeyService,
			input: {
				currentChatModesObs: {
					get: () => currentChatModes,
				},
			},
		} as unknown as IChatWidget;
		instantiationService.stub(IChatWidgetService, {
			_serviceBrand: undefined,
			lastFocusedWidget: undefined,
			onDidAddWidget: Event.None,
			onDidChangeWidgetVisibility: Event.None,
			onDidBackgroundSession: Event.None,
			onDidChangeFocusedWidget: Event.None,
			onDidChangeFocusedSession: Event.None,
			reveal: async () => true,
			revealWidget: async () => undefined,
			getAllWidgets: () => [widget],
			getWidgetByInputUri: () => undefined,
			getWidgetBySessionResource: () => undefined,
			getWidgetsByLocations: () => [],
			openSession: async () => undefined,
			register: () => Disposable.None,
		} as unknown as IChatWidgetService);
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IKeybindingService, {
			lookupKeybinding: () => undefined,
		} as Partial<IKeybindingService> as IKeybindingService);
		instantiationService.stub(IWorkbenchAssignmentService, new NullWorkbenchAssignmentService());
		catalogCommandRegistrations = registerCatalogCommands();
	});

	test('returns a welcome tip', () => {
		const service = createService();

		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip, 'Should return a welcome tip');
		assert.ok(tip.id.startsWith('tip.'), 'Tip should have a valid ID');
		assert.ok(tip.content.value.length > 0, 'Tip should have content');
	});

	test('prefers a contextual provider tip over the catalog tip', () => {
		const service = createService();
		const contextualTip: IChatTip = { id: 'connectorRecommendation.linear', content: new MarkdownString('Linear') };
		testDisposables.add(service.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => contextualTip,
			dismissTip: () => { },
		}));

		assert.strictEqual(service.getWelcomeTip(contextKeyService), contextualTip);
	});

	test('logs telemetry for contextual provider tip interactions', async () => {
		const events: { eventName: string; data: Record<string, unknown> }[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown>) {
				events.push({ eventName, data });
			},
		} as Partial<ITelemetryService> as ITelemetryService);

		const firstTip: IChatTip = { id: 'contextual.first', content: new MarkdownString('First') };
		const secondTip: IChatTip = {
			id: 'contextual.second',
			content: new MarkdownString('Second'),
			enabledCommands: ['contextual.command'],
		};
		let currentTip = firstTip;
		const dismissedTipIds: string[] = [];
		const service = createService();
		testDisposables.add(service.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => currentTip,
			dismissTip: id => dismissedTipIds.push(id),
			navigateTip: () => currentTip = secondTip,
		}));

		assert.strictEqual(service.getWelcomeTip(contextKeyService), firstTip);
		assert.strictEqual(service.getWelcomeTip(contextKeyService), firstTip);
		assert.strictEqual(service.navigateToNextTip(), secondTip);
		commandExecutedEmitter.fire({ commandId: 'contextual.command', args: [] });
		const dismissedAfterCommand = [...dismissedTipIds];
		service.dismissTip();

		const hiddenTip: IChatTip = { id: 'contextual.hidden', content: new MarkdownString('Hidden') };
		const hiddenService = createService();
		testDisposables.add(hiddenService.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => hiddenTip,
			dismissTip: () => { },
		}));
		hiddenService.getWelcomeTip(contextKeyService);
		hiddenService.hideTip();

		const disabledTip: IChatTip = { id: 'contextual.disabled', content: new MarkdownString('Disabled') };
		const disabledService = createService();
		testDisposables.add(disabledService.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => disabledTip,
			dismissTip: () => { },
		}));
		disabledService.getWelcomeTip(contextKeyService);
		await disabledService.disableTips();

		assert.deepStrictEqual({
			dismissedAfterCommand,
			dismissedTipIds,
			events: events.map(event => ({
				eventName: event.eventName,
				tipId: event.data.tipId,
				action: event.data.action,
				commandId: event.data.commandId ?? null,
			})),
		}, {
			dismissedAfterCommand: [],
			dismissedTipIds: ['contextual.second'],
			events: [
				{ eventName: 'chatTip', tipId: 'contextual.first', action: 'shown', commandId: null },
				{ eventName: 'chatTip', tipId: 'contextual.first', action: 'navigateNext', commandId: null },
				{ eventName: 'chatTip', tipId: 'contextual.second', action: 'shown', commandId: null },
				{ eventName: 'chatTip', tipId: 'contextual.second', action: 'commandClicked', commandId: 'contextual.command' },
				{ eventName: 'chatTip', tipId: 'contextual.second', action: 'dismissed', commandId: null },
				{ eventName: 'chatTip', tipId: 'contextual.hidden', action: 'shown', commandId: null },
				{ eventName: 'chatTip', tipId: 'contextual.hidden', action: 'hidden', commandId: null },
				{ eventName: 'chatTip', tipId: 'contextual.disabled', action: 'shown', commandId: null },
				{ eventName: 'chatTip', tipId: 'contextual.disabled', action: 'disabled', commandId: null },
			],
		});
	});

	test('applies standard tip visibility gates to contextual provider tips', () => {
		const disabledService = createService(true, false);
		testDisposables.add(disabledService.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => ({ id: 'connectorRecommendation.linear', content: new MarkdownString('Linear') }),
			dismissTip: () => { },
		}));
		const disabledTip = disabledService.getWelcomeTip(contextKeyService);

		const hiddenService = createService();
		testDisposables.add(hiddenService.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => ({ id: 'connectorRecommendation.notion', content: new MarkdownString('Notion') }),
			dismissTip: () => { },
		}));
		hiddenService.hideTipsForSession();
		const hiddenTip = hiddenService.getWelcomeTip(contextKeyService);

		assert.deepStrictEqual({ disabledTip, hiddenTip }, { disabledTip: undefined, hiddenTip: undefined });
	});

	test('dismisses contextual tips through their provider', () => {
		const service = createService();
		const dismissed: string[] = [];
		const provider: IChatTipProvider = {
			onDidChange: Event.None,
			provideTip: () => ({ id: 'connectorRecommendation.linear', content: new MarkdownString('Linear') }),
			dismissTip: id => dismissed.push(id),
		};
		testDisposables.add(service.registerTipProvider(provider));
		service.getWelcomeTip(contextKeyService);

		service.dismissTip();

		assert.deepStrictEqual(dismissed, ['connectorRecommendation.linear']);
	});

	test('clears dismissed tips through contextual providers', () => {
		const service = createService();
		let clearCount = 0;
		testDisposables.add(service.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => undefined,
			dismissTip: () => { },
			clearDismissedTips: () => clearCount++,
		}));

		service.clearDismissedTips();

		assert.strictEqual(clearCount, 1);
	});

	test('resets contextual providers with the chat session', () => {
		const service = createService();
		let resetCount = 0;
		testDisposables.add(service.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => undefined,
			dismissTip: () => { },
			resetSession: () => resetCount++,
		}));

		service.resetSession();

		assert.strictEqual(resetCount, 1);
	});

	test('contextual provider changes notify tip presenters', () => {
		const service = createService();
		const onDidChange = testDisposables.add(new Emitter<void>());
		let changes = 0;
		testDisposables.add(service.onDidChangeTip(() => changes++));
		testDisposables.add(service.registerTipProvider({
			onDidChange: onDidChange.event,
			provideTip: () => undefined,
			dismissTip: () => { },
		}));

		onDidChange.fire();

		assert.strictEqual(changes, 1);
	});

	test('navigates contextual provider tips', () => {
		const service = createService();
		const tips = [
			{ id: 'connectorRecommendation.linear', content: new MarkdownString('Linear') },
			{ id: 'connectorRecommendation.notion', content: new MarkdownString('Notion') },
		];
		let index = 0;
		const navigated: string[] = [];
		testDisposables.add(service.onDidNavigateTip(tip => navigated.push(tip.id)));
		testDisposables.add(service.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => tips[index],
			dismissTip: () => { },
			hasMultipleTips: () => true,
			navigateTip: direction => {
				index = (index + direction + tips.length) % tips.length;
				return tips[index];
			},
		}));
		service.getWelcomeTip(contextKeyService);

		const next = service.navigateToNextTip();
		const previous = service.navigateToPreviousTip();

		assert.deepStrictEqual({
			hasMultipleTips: service.hasMultipleTips(),
			next: next?.id,
			previous: previous?.id,
			navigated,
		}, {
			hasMultipleTips: true,
			next: 'connectorRecommendation.notion',
			previous: 'connectorRecommendation.linear',
			navigated: ['connectorRecommendation.notion', 'connectorRecommendation.linear'],
		});
	});

	test('navigates between a standalone provider tip and catalog tips without losing the selection on rerender', () => {
		const service = createService();
		const contextualTip: IChatTip = { id: 'contextual.shortcut', content: new MarkdownString('Enable shortcut') };
		testDisposables.add(service.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => contextualTip,
			dismissTip: () => { },
		}));
		service.getWelcomeTip(contextKeyService);
		const enabled = service.hasMultipleTips();
		const next = service.navigateToNextTip();
		const rerendered = service.getWelcomeTip(contextKeyService);
		const previous = service.navigateToPreviousTip();
		const wrapped = service.navigateToPreviousTip();
		const wrappedRerender = service.getWelcomeTip(contextKeyService);
		const returned = service.navigateToNextTip();

		assert.deepStrictEqual({
			enabled,
			nextIsCatalog: next?.id.startsWith('tip.'),
			rerenderKeepsSelection: rerendered?.id === next?.id,
			previous: previous?.id,
			wrappedIsCatalog: wrapped?.id.startsWith('tip.'),
			wrappedRerenderKeepsSelection: wrappedRerender?.id === wrapped?.id,
			returned: returned?.id,
		}, {
			enabled: true,
			nextIsCatalog: true,
			rerenderKeepsSelection: true,
			previous: contextualTip.id,
			wrappedIsCatalog: true,
			wrappedRerenderKeepsSelection: true,
			returned: contextualTip.id,
		});
	});

	test('disables navigation when a standalone provider tip is the only eligible tip', () => {
		const service = createService();
		const contextualTip: IChatTip = { id: 'contextual.only', content: new MarkdownString('Only tip') };
		storageService.store('chat.tip.dismissed', JSON.stringify(TIP_CATALOG.map(tip => tip.id)), StorageScope.APPLICATION, StorageTarget.MACHINE);
		testDisposables.add(service.registerTipProvider({
			onDidChange: Event.None,
			provideTip: () => contextualTip,
			dismissTip: () => { },
		}));
		service.getWelcomeTip(contextKeyService);

		assert.deepStrictEqual({
			enabled: service.hasMultipleTips(),
			next: service.navigateToNextTip(),
			previous: service.navigateToPreviousTip(),
		}, { enabled: false, next: undefined, previous: undefined });
	});

	test('preserves navigation to a second standalone provider on rerender', () => {
		const service = createService();
		for (const id of ['contextual.first', 'contextual.second']) {
			testDisposables.add(service.registerTipProvider({
				onDidChange: Event.None,
				provideTip: () => ({ id, content: new MarkdownString(id) }),
				dismissTip: () => { },
			}));
		}
		service.getWelcomeTip(contextKeyService);

		assert.deepStrictEqual([
			service.navigateToNextTip()?.id,
			service.getWelcomeTip(contextKeyService)?.id,
			service.navigateToPreviousTip()?.id,
		], ['contextual.second', 'contextual.second', 'contextual.first']);
	});

	test('restores contextual tip priority when the provider changes or the session resets', () => {
		const service = createService();
		const onDidChange = testDisposables.add(new Emitter<void>());
		const contextualTip: IChatTip = { id: 'contextual.shortcut', content: new MarkdownString('Enable shortcut') };
		testDisposables.add(service.registerTipProvider({
			onDidChange: onDidChange.event,
			provideTip: () => contextualTip,
			dismissTip: () => { },
		}));
		service.getWelcomeTip(contextKeyService);
		service.navigateToNextTip();
		onDidChange.fire();
		const afterChange = service.getWelcomeTip(contextKeyService);
		service.navigateToNextTip();
		service.resetSession();
		const afterReset = service.getWelcomeTip(contextKeyService);

		assert.deepStrictEqual({ afterChange: afterChange?.id, afterReset: afterReset?.id }, {
			afterChange: contextualTip.id,
			afterReset: contextualTip.id,
		});
	});

	test('uses descriptive titles for tip command links', () => {
		for (const tip of TIP_CATALOG) {
			const markdown = tip.buildMessage({
				keybindingService: {
					lookupKeybinding: () => undefined,
				} as Partial<IKeybindingService> as IKeybindingService,
				experimentalTipMessages: new Map(),
			}).value;

			const commandLinkRegex = /\[[^\]]+\]\((command:[^)]+)\)/g;
			let match: RegExpExecArray | null;
			while ((match = commandLinkRegex.exec(markdown)) !== null) {
				assert.ok(/\s"[^"]+"$/.test(match[1]), `Expected command link in ${tip.id} to include a descriptive title: ${match[0]}`);
			}
		}
	});

	test('agents window tip passes chatTip as its open source', () => {
		const tip = TIP_CATALOG.find(candidate => candidate.id === 'tip.agentsWindow');
		assert.ok(tip);
		const keybindingService = upcastPartial<IKeybindingService>({ lookupKeybinding: () => undefined });
		const defaultMessage = tip.buildMessage({
			keybindingService,
			experimentalTipMessages: new Map(),
		}).value;
		const experimentalMessage = tip.buildMessage({
			keybindingService,
			experimentalTipMessages: new Map([[ChatTipExperiment.OpenAgentsWindowTip, 'Try the [Agents window](command:{0} "Open Agents Window").']]),
		}).value;
		const expectedTarget = `${OPEN_AGENTS_WINDOW_COMMAND_ID}?${encodeURIComponent(JSON.stringify([{ source: AgentsWindowOpenSource.ChatTip }]))}`;

		assert.deepStrictEqual({
			acceptedSource: isAgentsWindowOpenSource(AgentsWindowOpenSource.ChatTip),
			defaultMessage,
			experimentalMessage,
			extractedCommands: extractCommandIds(defaultMessage),
		}, {
			acceptedSource: true,
			defaultMessage: `Work across multiple projects at once in the [Agents window](command:${expectedTarget} "Open Agents Window").`,
			experimentalMessage: `Try the [Agents window](command:${expectedTarget} "Open Agents Window").`,
			extractedCommands: [OPEN_AGENTS_WINDOW_COMMAND_ID],
		});
	});

	test('background send tip is experimental and limited to new sessions with AI enabled in the Agents window', () => {
		const tip = TIP_CATALOG.find(tip => tip.id === 'tip.sendInBackground');
		assert.ok(tip?.when);
		const enabled = contextKeyService.createKey<boolean>(`config.${ChatConfiguration.SendInBackgroundTipEnabled}`, false);
		const agentsWindow = contextKeyService.createKey<boolean>(IsSessionsWindowContext.key, true);
		const aiEnabled = contextKeyService.createKey<boolean>(ChatContextKeys.enabled.key, true);
		const created = contextKeyService.createKey<boolean>('sessionIsCreated', false);
		const eligibility = [contextKeyService.contextMatchesRules(tip.when)];
		enabled.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		agentsWindow.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		agentsWindow.set(true);
		created.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		created.set(false);
		aiEnabled.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		assert.deepStrictEqual(eligibility, [false, true, false, false, false]);
	});

	test('background send tip resolves the configured shortcut and remains useful when unbound', () => {
		const tip = TIP_CATALOG.find(tip => tip.id === 'tip.sendInBackground');
		assert.ok(tip);
		const messages = ['Ctrl+Enter', undefined].map(label => tip.buildMessage({
			keybindingService: upcastPartial<IKeybindingService>({
				lookupKeybinding: commandId => commandId === SEND_IN_BACKGROUND_COMMAND_ID && label
					? upcastPartial<ResolvedKeybinding>({ getLabel: () => label })
					: undefined,
			}),
			experimentalTipMessages: new Map(),
		}).value);
		const link = `command:workbench.action.openGlobalKeybindings?${encodeURIComponent(JSON.stringify([SEND_IN_BACKGROUND_COMMAND_ID]))}`;
		assert.deepStrictEqual(messages, [
			`Use Send in Background (Ctrl+Enter) to start a new session without opening it. [Customize the shortcut](${link} "Open Keyboard Shortcuts").`,
			`Use Send in Background to start a new session without opening it. [Customize the shortcut](${link} "Open Keyboard Shortcuts").`,
		]);
	});

	test('removes the background send tip after the command is used', () => {
		testDisposables.add(CommandsRegistry.registerCommand(SEND_IN_BACKGROUND_COMMAND_ID, () => { }));
		contextKeyService.createKey(`config.${ChatConfiguration.SendInBackgroundTipEnabled}`, true);
		contextKeyService.createKey(IsSessionsWindowContext.key, true);
		contextKeyService.createKey(ChatContextKeys.enabled.key, true);
		contextKeyService.createKey('sessionIsCreated', false);
		const service = createService();
		assert.ok(findTipById(service, 'tip.sendInBackground'));
		commandExecutedEmitter.fire({ commandId: SEND_IN_BACKGROUND_COMMAND_ID, args: [] });
		assertTipNeverShown(service, 'tip.sendInBackground');
	});

	test('btw tip is controlled by its experiment setting and limited to active side-chat sessions in the Agents window', () => {
		const tip = TIP_CATALOG.find(tip => tip.id === 'tip.btw');
		assert.ok(tip?.when);

		const isEnabled = contextKeyService.createKey<boolean>(`config.${ChatConfiguration.BtwTipEnabled}`, false);
		const isSessionsWindow = contextKeyService.createKey<boolean>(IsSessionsWindowContext.key, true);
		const isCreated = contextKeyService.createKey<boolean>('sessionIsCreated', true);
		const isArchived = contextKeyService.createKey<boolean>('sessionIsArchived', false);
		const supportsSideChat = contextKeyService.createKey<boolean>('sessionSupportsSideChat', true);
		const eligibility = [contextKeyService.contextMatchesRules(tip.when)];

		isEnabled.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isSessionsWindow.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isSessionsWindow.set(true);
		isCreated.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isCreated.set(true);
		isArchived.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isArchived.set(false);
		supportsSideChat.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));

		assert.deepStrictEqual(
			eligibility,
			[false, true, false, false, false, false],
		);
		assert.strictEqual(
			tip.buildMessage({
				keybindingService: { lookupKeybinding: () => undefined } as Partial<IKeybindingService> as IKeybindingService,
				experimentalTipMessages: new Map(),
			}).value,
			'Use `/btw <question>` to ask a side question without adding it to the current conversation.',
		);
	});

	test('automate tip is controlled by its experiment setting and limited to the Agents window with chat and automations enabled', () => {
		const tip = TIP_CATALOG.find(tip => tip.id === 'tip.automate');
		assert.ok(tip?.when);

		const isEnabled = contextKeyService.createKey<boolean>(`config.${ChatConfiguration.AutomateTipEnabled}`, true);
		const isSessionsWindow = contextKeyService.createKey<boolean>(IsSessionsWindowContext.key, false);
		const isChatEnabled = contextKeyService.createKey<boolean>(ChatContextKeys.enabled.key, false);
		const isAutomationsEnabled = contextKeyService.createKey<boolean>('chatAutomationsEnabled', false);
		const eligibility = [contextKeyService.contextMatchesRules(tip.when)];

		isSessionsWindow.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isChatEnabled.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isAutomationsEnabled.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isEnabled.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isEnabled.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isSessionsWindow.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isSessionsWindow.set(true);
		isChatEnabled.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));

		assert.deepStrictEqual(eligibility, [false, false, false, true, false, true, false, false]);
		assert.strictEqual(
			tip.buildMessage({
				keybindingService: { lookupKeybinding: () => undefined } as Partial<IKeybindingService> as IKeybindingService,
				experimentalTipMessages: new Map(),
			}).value,
			'Use `/automate` to have the agent walk you through turning a task into a recurring automation.',
		);
	});

	test('send later tip requires the setting and a supported Agents window chat with AI and automations enabled', () => {
		const tip = TIP_CATALOG.find(tip => tip.id === 'tip.sendLater');
		assert.ok(tip?.when);

		const isEnabled = contextKeyService.createKey<boolean | undefined>(`config.${SESSIONS_SEND_LATER_ENABLED_SETTING}`, undefined);
		const isSessionsWindow = contextKeyService.createKey<boolean>(IsSessionsWindowContext.key, true);
		const isChatEnabled = contextKeyService.createKey<boolean>(ChatContextKeys.enabled.key, true);
		const isAutomationsEnabled = contextKeyService.createKey<boolean>(ChatAutomationsEnabledContext.key, true);
		const canSchedule = contextKeyService.createKey<boolean>(ChatInputCanScheduleContext.key, true);
		const eligibility = [contextKeyService.contextMatchesRules(tip.when)];

		isEnabled.set(false);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		isEnabled.set(true);
		eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		for (const key of [isSessionsWindow, isChatEnabled, isAutomationsEnabled, canSchedule]) {
			key.set(false);
			eligibility.push(contextKeyService.contextMatchesRules(tip.when));
			key.set(true);
			eligibility.push(contextKeyService.contextMatchesRules(tip.when));
		}

		assert.deepStrictEqual(eligibility, [false, false, true, false, true, false, true, false, true, false, true]);
	});

	test('Computer Use tip is limited to local Copilot agent host chats with AI features whose host reports Computer Use off', () => {
		const tip = TIP_CATALOG.find(tip => tip.id === 'tip.computerUse');
		assert.ok(tip?.when);
		const when = tip.when;
		const sessionType = contextKeyService.createKey<string>(ChatContextKeys.chatSessionType.key, COPILOT_CLI_LOCAL_AH_SCHEME);
		const availability = contextKeyService.createKey<string>(ChatContextKeys.computerUseAvailability.key, 'off');
		const aiEnabled = contextKeyService.createKey<boolean>(ChatContextKeys.enabled.key, true);
		const eligibility: Record<string, boolean> = { off: contextKeyService.contextMatchesRules(when) };
		for (const state of ['on', 'blocked', 'notInstalled', '']) {
			availability.set(state);
			eligibility[`availability '${state}'`] = contextKeyService.contextMatchesRules(when);
		}
		availability.set('off');
		for (const type of ['remote-myhost-copilotcli', 'copilotcli', localChatSessionType, 'agent-host-claude', '']) {
			sessionType.set(type);
			eligibility[`session '${type}'`] = contextKeyService.contextMatchesRules(when);
		}
		sessionType.set(COPILOT_CLI_LOCAL_AH_SCHEME);
		aiEnabled.set(false);
		eligibility['AI features disabled'] = contextKeyService.contextMatchesRules(when);

		assert.deepStrictEqual({
			eligibility,
			message: tip.buildMessage({ keybindingService: upcastPartial<IKeybindingService>({ lookupKeybinding: () => undefined }), experimentalTipMessages: new Map() }).value,
		}, {
			eligibility: {
				off: true,
				[`availability 'on'`]: false,
				[`availability 'blocked'`]: false,
				[`availability 'notInstalled'`]: false,
				[`availability ''`]: false,
				[`session 'remote-myhost-copilotcli'`]: false,
				[`session 'copilotcli'`]: false,
				[`session 'local'`]: false,
				[`session 'agent-host-claude'`]: false,
				[`session ''`]: false,
				'AI features disabled': false,
			},
			message: 'Working with an app that has no CLI or API? [Turn on Computer Use](command:workbench.action.chat.turnOnComputerUse "Turn On Computer Use") so Copilot can click and type in it.',
		});
	});

	suite('Computer Use tip experiment', () => {
		const treatment = `config.${ChatConfiguration.ComputerUseTipEnabled}`;

		/** Shows the welcome tip of a local Copilot agent host chat in an arm, with every other tip but `keep` dismissed. */
		async function pick(enabled: boolean, options?: { readonly availability?: string; readonly dismissed?: boolean; readonly keep?: string }) {
			configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
					const inspected = super.inspect<T>(key, overrides);
					return key === ChatConfiguration.ComputerUseTipEnabled ? { ...inspected, userValue: undefined, userLocalValue: undefined } : inspected;
				}
			}({ [ChatConfiguration.ComputerUseTipEnabled]: enabled });
			instantiationService.stub(IConfigurationService, configurationService);
			const telemetry = new TestExperimentTriggerTelemetryService();
			instantiationService.stub(ITelemetryService, telemetry);
			const dismissed = TIP_CATALOG.filter(tip => tip.id === 'tip.computerUse' ? options?.dismissed : tip.id !== options?.keep).map(tip => tip.id);
			storageService.store('chat.tip.dismissed', JSON.stringify(dismissed), StorageScope.APPLICATION, StorageTarget.MACHINE);
			contextKeyService.createKey(ChatContextKeys.chatSessionType.key, COPILOT_CLI_LOCAL_AH_SCHEME);
			contextKeyService.createKey(ChatContextKeys.enabled.key, true);
			const availability = contextKeyService.createKey<string>(ChatContextKeys.computerUseAvailability.key, options?.availability ?? 'off');
			const service = createService();
			// The tip is not eligible until the first read of its copy treatment finished.
			await timeout(0);
			const shown = service.getWelcomeTip(contextKeyService);
			return { service, availability, telemetry, tip: shown?.id, message: shown?.content.value };
		}

		/** Resolves the copy treatment to `copy`, and leaves every other treatment unassigned. */
		function stubCopyTreatment(copy: Promise<string | undefined>): void {
			instantiationService.stub(IWorkbenchAssignmentService, new class extends NullWorkbenchAssignmentService {
				override async getTreatment<T extends string | number | boolean>(name: string): Promise<T | undefined> {
					return name === 'chatComputerUseTipCopy' ? await copy as T | undefined : undefined;
				}
			});
		}

		test('logs the trigger in both arms when the welcome pick lands on the tip, and only treatment shows it', async () => {
			const originalRandom = Math.random;
			testDisposables.add(toDisposable(() => Math.random = originalRandom));
			// Lands on the last of the remaining tips, which is the Computer Use tip while it is eligible.
			Math.random = () => 0.9999;
			const result = async (enabled: boolean, options?: Parameters<typeof pick>[1]) => {
				const { tip, telemetry } = await pick(enabled, options);
				return { tip, triggers: telemetry.triggers };
			};

			assert.deepStrictEqual({
				treatment: await result(true),
				control: await result(false),
				treatmentAfterDismissal: await result(true, { dismissed: true }),
				controlWithAnotherTip: await result(false, { keep: 'tip.attachFiles' }),
				treatmentWhileOn: await result(true, { availability: 'on', keep: 'tip.attachFiles' }),
				controlWhileOn: await result(false, { availability: 'on', keep: 'tip.attachFiles' }),
			}, {
				treatment: { tip: 'tip.computerUse', triggers: [treatment] },
				control: { tip: undefined, triggers: [treatment] },
				treatmentAfterDismissal: { tip: undefined, triggers: [treatment] },
				controlWithAnotherTip: { tip: 'tip.attachFiles', triggers: [treatment] },
				treatmentWhileOn: { tip: 'tip.attachFiles', triggers: [] },
				controlWhileOn: { tip: 'tip.attachFiles', triggers: [] },
			});
		});

		test('never reaches the tip through navigation in either arm', async () => {
			const navigation = async (enabled: boolean) => {
				const { service, availability, telemetry, tip } = await pick(enabled, { availability: 'on', keep: 'tip.attachFiles' });
				availability.set('off');
				return { tip, hasMultipleTips: service.hasMultipleTips(), next: service.navigateToNextTip()?.id, previous: service.navigateToPreviousTip()?.id, triggers: telemetry.triggers };
			};

			const expected = { tip: 'tip.attachFiles', hasMultipleTips: false, next: undefined, previous: undefined, triggers: [] };
			assert.deepStrictEqual({ treatment: await navigation(true), control: await navigation(false) }, { treatment: expected, control: expected });
		});

		test('shows the copy that the treatment selects', async () => {
			const messages: Record<string, string | undefined> = {};
			for (const copy of [undefined, 'technical', 'plain', 'unknown']) {
				stubCopyTreatment(Promise.resolve(copy));
				messages[String(copy)] = (await pick(true)).message;
			}

			const technical = '**Tip:** Working with an app that has no CLI or API? [Turn on Computer Use](command:workbench.action.chat.turnOnComputerUse "Turn On Computer Use") so Copilot can click and type in it.';
			assert.deepStrictEqual(messages, {
				undefined: technical,
				technical,
				plain: '**Tip:** [Turn on Computer Use](command:workbench.action.chat.turnOnComputerUse "Turn On Computer Use") so Copilot can use other apps like you do: take screenshots, click, and type.',
				unknown: technical,
			});
		});

		test('never picks the tip or logs the trigger in either arm until the copy treatment is read', async () => {
			const arm = async (enabled: boolean) => {
				const copy = new DeferredPromise<string | undefined>();
				stubCopyTreatment(copy.p);
				const { service, telemetry, tip } = await pick(enabled);
				const pending = { tip, triggers: [...telemetry.triggers] };
				await copy.complete(undefined);
				await timeout(0);
				return { pending, resolved: { tip: service.getWelcomeTip(contextKeyService)?.id, triggers: telemetry.triggers } };
			};

			assert.deepStrictEqual({ treatment: await arm(true), control: await arm(false) }, {
				treatment: { pending: { tip: undefined, triggers: [] }, resolved: { tip: 'tip.computerUse', triggers: [treatment] } },
				control: { pending: { tip: undefined, triggers: [] }, resolved: { tip: undefined, triggers: [treatment] } },
			});
		});
	});

	test('records # file reference usage for attach files tip eligibility', () => {
		const submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		instantiationService.stub(IChatService, {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: () => undefined,
		} as Partial<IChatService> as IChatService);

		createService();

		submitRequestEmitter.fire({
			chatSessionResource: URI.parse('chat:session-attach-file'),
			message: {
				text: 'what does #file:README.md say',
				parts: [new ChatRequestDynamicVariablePart(
					new OffsetRange(10, 26),
					new Range(1, 11, 1, 27),
					'#file:README.md',
					'file',
					undefined,
					URI.file('/workspace/README.md'),
					undefined,
					undefined,
					true,
					false,
				)],
			},
		});

		const executedCommands = JSON.parse(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION) ?? '[]') as string[];
		assert.ok(executedCommands.includes('chat.tips.attachFiles.referenceUsed'));
	});

	test('records only matching create tip usage for submitted create command', () => {
		const submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		instantiationService.stub(IChatService, {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: () => undefined,
		} as Partial<IChatService> as IChatService);

		createService();

		submitRequestEmitter.fire({
			chatSessionResource: URI.parse('chat:session-create-prompt'),
			message: {
				text: '/create-prompt scaffold a reusable prompt',
				parts: [],
			},
		});

		const executedCommands = JSON.parse(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION) ?? '[]') as string[];
		assert.ok(executedCommands.includes(CREATE_PROMPT_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_AGENT_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_SKILL_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(FORK_CONVERSATION_TRACKING_COMMAND));
	});

	test('records init tip usage for submitted /init command', () => {
		const submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		instantiationService.stub(IChatService, {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: () => undefined,
		} as Partial<IChatService> as IChatService);

		createService();

		submitRequestEmitter.fire({
			chatSessionResource: URI.parse('chat:session-init'),
			message: {
				text: '/init',
				parts: [],
			},
		});

		const executedCommands = JSON.parse(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION) ?? '[]') as string[];
		assert.ok(executedCommands.includes(CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_PROMPT_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_AGENT_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_SKILL_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(FORK_CONVERSATION_TRACKING_COMMAND));
	});


	test('hides shown slash tip after submitted slash command without clicking tip link', () => {
		const submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		instantiationService.stub(IChatService, {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: () => undefined,
		} as Partial<IChatService> as IChatService);

		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);

		let tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		for (let i = 0; i < TIP_CATALOG.length && tip?.id !== 'tip.init'; i++) {
			tip = service.navigateToNextTip();
		}

		assert.ok(tip);
		assert.strictEqual(tip.id, 'tip.init', 'Expected to navigate to the init tip before submitting /init');

		let didHide = false;
		testDisposables.add(service.onDidHideTip(() => didHide = true));

		submitRequestEmitter.fire({
			chatSessionResource: URI.parse('chat:session-advance-init'),
			message: {
				text: '/init',
				parts: [],
			},
		});

		assert.ok(didHide, 'Expected slash tip to hide after submitting /init');
		assert.notStrictEqual(service.getWelcomeTip(contextKeyService)?.id, 'tip.init', 'Expected init tip to stay excluded after slash usage');
	});

	test('removes slash tip from rotation after submitted slash command via eligibility tracking', () => {
		const submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		instantiationService.stub(IChatService, {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: () => undefined,
		} as Partial<IChatService> as IChatService);

		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);

		let tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		for (let i = 0; i < TIP_CATALOG.length && tip?.id !== 'tip.init'; i++) {
			tip = service.navigateToNextTip();
		}

		assert.ok(tip);
		assert.strictEqual(tip.id, 'tip.init');

		submitRequestEmitter.fire({
			chatSessionResource: URI.parse('chat:session-rotate-init'),
			message: {
				text: '/init',
				parts: [],
			},
		});

		for (let i = 0; i < TIP_CATALOG.length; i++) {
			tip = service.navigateToNextTip();
			if (!tip) {
				break;
			}
			assert.notStrictEqual(tip.id, 'tip.init', 'Expected init tip to be removed from tip rotation');
		}

		const executedCommands = JSON.parse(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION) ?? '[]') as string[];
		assert.ok(executedCommands.includes(CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND), 'Expected slash usage to be tracked in executed command exclusions');
	});

	test('removes slash tip from rotation when slash usage is recorded before input transformation', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);

		let tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		for (let i = 0; i < TIP_CATALOG.length && tip?.id !== 'tip.init'; i++) {
			tip = service.navigateToNextTip();
		}

		assert.ok(tip);
		assert.strictEqual(tip.id, 'tip.init');

		service.recordSlashCommandUsage('init');

		for (let i = 0; i < TIP_CATALOG.length; i++) {
			tip = service.navigateToNextTip();
			if (!tip) {
				break;
			}
			assert.notStrictEqual(tip.id, 'tip.init', 'Expected init tip to be removed from tip rotation');
		}

		const executedCommands = JSON.parse(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION) ?? '[]') as string[];
		assert.ok(executedCommands.includes(CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND), 'Expected slash usage to be tracked in executed command exclusions');
	});

	test('removes btw tip from rotation after the slash command is used', () => {
		const service = createService();
		contextKeyService.createKey<boolean>(`config.${ChatConfiguration.BtwTipEnabled}`, true);
		contextKeyService.createKey<boolean>(IsSessionsWindowContext.key, true);
		contextKeyService.createKey<boolean>('sessionIsCreated', true);
		contextKeyService.createKey<boolean>('sessionIsArchived', false);
		contextKeyService.createKey<boolean>('sessionSupportsSideChat', true);

		assert.ok(findTipById(service, 'tip.btw'));

		service.recordSlashCommandUsage('btw');

		assertTipNeverShown(service, 'tip.btw');
		const executedCommands = JSON.parse(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION) ?? '[]') as string[];
		assert.ok(executedCommands.includes(TipTrackingCommands.BtwUsed));
	});

	test('records fork tip usage for submitted /fork command', () => {
		const submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		instantiationService.stub(IChatService, {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: () => undefined,
		} as Partial<IChatService> as IChatService);

		createService();

		submitRequestEmitter.fire({
			chatSessionResource: URI.parse('chat:session-fork'),
			message: {
				text: '/fork',
				parts: [],
			},
		});

		const executedCommands = JSON.parse(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION) ?? '[]') as string[];
		assert.ok(executedCommands.includes(FORK_CONVERSATION_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_PROMPT_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_AGENT_TRACKING_COMMAND));
		assert.ok(!executedCommands.includes(CREATE_SKILL_TRACKING_COMMAND));
	});

	test('returns Auto switch tip when current model is gpt-4.1', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'gpt-4.1');

		const tip = service.getWelcomeTip(contextKeyService);

		assert.ok(tip);
		assert.strictEqual(tip.id, 'tip.switchToAuto');
		assert.ok(tip.content.value.includes('GPT-4.1'));
	});

	test('does not return Auto switch tip when current model is not gpt-4.1', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const tip = service.getWelcomeTip(contextKeyService);

		assert.ok(tip);
		assert.notStrictEqual(tip.id, 'tip.switchToAuto');
	});

	test('does not return Auto switch tip when current model context key is empty and no fallback is available', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, '');

		const tip = service.getWelcomeTip(contextKeyService);

		assert.ok(tip);
		assert.notStrictEqual(tip.id, 'tip.switchToAuto');
	});

	test('returns Auto switch tip when current model is persisted and context key is empty', () => {
		storeSelectedModel(storageService, ChatAgentLocation.Chat, undefined, 'copilot/gpt-4.1-2025-04-14');
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, '');

		const tip = service.getWelcomeTip(contextKeyService);

		assert.ok(tip);
		assert.strictEqual(tip.id, 'tip.switchToAuto');
	});

	test('returns Auto switch tip when current model is versioned gpt-4.1', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'gpt-4.1-2025-04-14');

		const tip = service.getWelcomeTip(contextKeyService);

		assert.ok(tip);
		assert.strictEqual(tip.id, 'tip.switchToAuto');
	});

	test('switching models advances away from gpt-4.1 tip', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'gpt-4.1');

		const firstTip = service.getWelcomeTip(contextKeyService);
		assert.ok(firstTip);
		assert.strictEqual(firstTip.id, 'tip.switchToAuto');

		const switchedContextKeyService = new MockContextKeyServiceWithRulesMatching();
		switchedContextKeyService.createKey(ChatContextKeys.foregroundSessionCount.key, 1);
		switchedContextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');
		const nextTip = service.getWelcomeTip(switchedContextKeyService);

		assert.ok(nextTip);
		assert.notStrictEqual(nextTip.id, 'tip.switchToAuto');
	});

	test('returns same welcome tip on rerender', () => {
		const service = createService();

		const tip1 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip1);

		const tip2 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip2);
		assert.strictEqual(tip1.id, tip2.id, 'Should return same tip for stable rerender');
		assert.strictEqual(tip1.content.value, tip2.content.value);
	});

	test('returns undefined when Copilot is not enabled', () => {
		const service = createService(/* hasCopilot */ false);

		const tip = service.getWelcomeTip(contextKeyService);
		assert.strictEqual(tip, undefined, 'Should not return a tip when Copilot is not enabled');
	});

	test('returns undefined when user is signed out', () => {
		chatEntitlementService.entitlement = ChatEntitlement.Unknown;
		const service = createService();

		const tip = service.getWelcomeTip(contextKeyService);
		assert.strictEqual(tip, undefined, 'Should not return a tip when the user is signed out');
	});

	test('returns undefined when tips setting is disabled', () => {
		const service = createService(/* hasCopilot */ true, /* tipsEnabled */ false);

		const tip = service.getWelcomeTip(contextKeyService);
		assert.strictEqual(tip, undefined, 'Should not return a tip when tips setting is disabled');
	});

	test('returns undefined when location is terminal', () => {
		const service = createService();

		const terminalContextKeyService = new MockContextKeyServiceWithRulesMatching();
		terminalContextKeyService.createKey(ChatContextKeys.location.key, ChatAgentLocation.Terminal);

		const tip = service.getWelcomeTip(terminalContextKeyService);
		assert.strictEqual(tip, undefined, 'Should not return a tip in terminal inline chat');
	});

	test('returns undefined when location is editor inline', () => {
		const service = createService();

		const editorContextKeyService = new MockContextKeyServiceWithRulesMatching();
		editorContextKeyService.createKey(ChatContextKeys.location.key, ChatAgentLocation.EditorInline);

		const tip = service.getWelcomeTip(editorContextKeyService);
		assert.strictEqual(tip, undefined, 'Should not return a tip in editor inline chat');
	});

	test('returns a tip when foreground session count is exactly one', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.foregroundSessionCount.key, 1);

		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip, 'Should return a tip when exactly one foreground chat session is visible');
	});

	test('returns undefined when foreground session count is zero', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.foregroundSessionCount.key, 0);

		const tip = service.getWelcomeTip(contextKeyService);
		assert.strictEqual(tip, undefined, 'Should not return a tip when no foreground chat sessions are visible');
	});

	test('returns a tip for the Agents new-session composer when foreground session count is zero', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.foregroundSessionCount.key, 0);
		contextKeyService.createKey(IsSessionsWindowContext.key, true);

		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip, 'Should return a tip for the Agents new-session composer');
	});

	test('returns undefined when foreground session count is greater than one', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.foregroundSessionCount.key, 2);

		const tip = service.getWelcomeTip(contextKeyService);
		assert.strictEqual(tip, undefined, 'Should not return a tip when multiple foreground chat sessions are visible');
	});

	test('dismissTip excludes the dismissed tip and allows a new one', () => {
		const service = createService();

		const tip1 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip1);

		service.dismissTip();

		const tip2 = service.getWelcomeTip(contextKeyService);
		if (tip2) {
			assert.notStrictEqual(tip1.id, tip2.id, 'Dismissed tip should not be shown again');
		}
	});

	test('dismissTip keeps navigation context for next tip traversal', () => {
		const service = createService();

		const tip1 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip1);

		service.dismissTip();

		const tip2 = service.navigateToNextTip();
		if (tip2) {
			assert.notStrictEqual(tip1.id, tip2.id, 'Dismissed tip should not be returned by next navigation');
		}
	});

	test('dismissTipForSession hides tips until resetSession', () => {
		const service = createService();

		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		service.dismissTipForSession();

		assert.strictEqual(service.getWelcomeTip(contextKeyService), undefined, 'Tips should stay hidden for the current session after dismissing');

		service.resetSession();
		assert.ok(service.getWelcomeTip(contextKeyService), 'Tips should reappear after resetting the session');
	});

	test('navigateToNextTip keeps foundational tips before QoL tips', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const firstTip = service.getWelcomeTip(contextKeyService);
		assert.ok(firstTip);
		assert.strictEqual(firstTip.id, 'tip.planMode');

		const secondTip = service.navigateToNextTip();
		assert.ok(secondTip);
		assert.strictEqual(secondTip.id, 'tip.createAgent', 'Expected next tip to remain in foundational tips before QoL tips');
	});

	test('navigateToPreviousTip follows reverse of preferred order', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const firstTip = service.getWelcomeTip(contextKeyService);
		assert.ok(firstTip);
		assert.strictEqual(firstTip.id, 'tip.planMode');

		const secondTip = service.navigateToNextTip();
		assert.ok(secondTip);
		assert.strictEqual(secondTip.id, 'tip.createAgent');

		const previousTip = service.navigateToPreviousTip();
		assert.ok(previousTip);
		assert.strictEqual(previousTip.id, 'tip.planMode', 'Expected previous tip to reverse the preferred ordering');
	});

	test('excludes a tip whose command is not registered', () => {
		catalogCommandRegistrations.get('workbench.action.chat.open')!.dispose();

		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		assertTipNeverShown(service, 'tip.planMode');
	});

	test('getNextEligibleTip returns next tip even when only one remains', async () => {
		const service = createService();

		// Flush microtask queue so async file-check exclusions resolve
		await new Promise<void>(r => queueMicrotask(r));

		// Get the initial tip
		const tip1 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip1, 'Should have an initial tip');

		// Navigate to next tip
		const tip2 = service.navigateToNextTip();
		assert.ok(tip2, 'Should have a second tip');
		assert.notStrictEqual(tip1.id, tip2.id, 'Second tip should be different');

		// Dismiss all tips except tip1 by dismissing current tip and using getNextEligibleTip
		const dismissedIds = new Set<string>();
		dismissedIds.add(tip2.id);
		service.dismissTip();

		// Keep dismissing until we can't get any more tips
		let nextTip = service.getNextEligibleTip();
		while (nextTip && !dismissedIds.has(nextTip.id)) {
			if (nextTip.id === tip1.id) {
				// We found tip1 again - this is the expected behavior (bug fix verification)
				break;
			}
			dismissedIds.add(nextTip.id);
			service.dismissTip();
			nextTip = service.getNextEligibleTip();
		}

		// The key assertion: getNextEligibleTip should return tip1 even if it's the only one left
		assert.ok(nextTip, 'getNextEligibleTip should return the last remaining eligible tip');
	});

	test('getNextEligibleTip returns undefined when all tips are dismissed', async () => {
		const service = createService();

		// Flush microtask queue so async file-check exclusions resolve
		await new Promise<void>(r => queueMicrotask(r));

		// Dismiss all tips
		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(contextKeyService);
			if (!tip) {
				break;
			}
			service.dismissTip();
		}

		// After dismissing all, getNextEligibleTip should return undefined
		const nextTip = service.getNextEligibleTip();
		assert.strictEqual(nextTip, undefined, 'getNextEligibleTip should return undefined when all tips are dismissed');
	});

	test('getNextEligibleTip keeps preferred onboarding order after dismissing plan tip', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const firstTip = service.getWelcomeTip(contextKeyService);
		assert.ok(firstTip);
		assert.strictEqual(firstTip.id, 'tip.planMode');

		service.dismissTip();
		const secondTip = service.getNextEligibleTip();
		assert.ok(secondTip);
		assert.strictEqual(secondTip.id, 'tip.createAgent', 'Expected next tip to follow preferred onboarding order before QoL tips');
	});

	test('getNextEligibleTip picks next relative to current tip after dismissing from middle of order', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const firstTip = service.getWelcomeTip(contextKeyService);
		assert.ok(firstTip);

		const secondTip = service.navigateToNextTip();
		assert.ok(secondTip);

		const expectedNextAfterSecond = service.navigateToNextTip();
		assert.ok(expectedNextAfterSecond, 'Expected at least three tips to validate relative ordering');

		const backToSecond = service.navigateToPreviousTip();
		assert.ok(backToSecond);
		assert.strictEqual(backToSecond.id, secondTip.id);

		service.dismissTip();
		const actualNext = service.getNextEligibleTip();
		assert.ok(actualNext);
		assert.strictEqual(actualNext.id, expectedNextAfterSecond.id, 'Expected getNextEligibleTip to advance relative to current tip rather than restart from top priority tip');
	});

	test('dismissTip fires onDidDismissTip event', () => {
		const service = createService();

		service.getWelcomeTip(contextKeyService);

		let fired = false;
		testDisposables.add(service.onDidDismissTip(() => { fired = true; }));
		service.dismissTip();

		assert.ok(fired, 'onDidDismissTip should fire');
	});

	test('disableTips fires onDidDisableTips event', async () => {
		const service = createService();

		service.getWelcomeTip(contextKeyService);

		let fired = false;
		testDisposables.add(service.onDidDisableTips(() => { fired = true; }));
		await service.disableTips();

		assert.ok(fired, 'onDidDisableTips should fire');
	});

	test('disableTips writes to application settings target', async () => {
		const trackingConfigurationService = new TrackingConfigurationService();
		configurationService = trackingConfigurationService;
		instantiationService.stub(IConfigurationService, configurationService);

		const service = createService();

		await service.disableTips();

		assert.strictEqual(trackingConfigurationService.lastUpdateKey, 'chat.tips.enabled');
		assert.strictEqual(trackingConfigurationService.lastUpdateValue, false);
		assert.strictEqual(trackingConfigurationService.lastUpdateTarget, ConfigurationTarget.APPLICATION);
	});

	test('disableTips resets state so re-enabling works', async () => {
		const service = createService();

		const tip1 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip1);

		await service.disableTips();

		configurationService.setUserConfiguration('chat.tips.enabled', true);

		const tip2 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip2, 'Should return a tip after disabling and re-enabling');
	});

	test('dismissed tips stay dismissed after disabling and re-enabling tips', async () => {
		const service = createService();

		// Flush microtask queue so async file-check exclusions resolve before
		// we start dismissing tips (otherwise excludeUntilChecked tips are
		// temporarily excluded and never get dismissed in the loop below).
		await new Promise<void>(r => queueMicrotask(r));

		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(contextKeyService);
			if (!tip) {
				break;
			}

			service.dismissTip();
		}

		assert.strictEqual(service.getWelcomeTip(contextKeyService), undefined, 'No tip should remain once all tips are dismissed');

		await service.disableTips();
		configurationService.setUserConfiguration('chat.tips.enabled', true);

		assert.strictEqual(service.getWelcomeTip(contextKeyService), undefined, 'Dismissed tips should remain dismissed after re-enabling tips');
	});

	test('clearDismissedTips restores tip visibility', () => {
		const service = createService();

		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(contextKeyService);
			if (!tip) {
				break;
			}

			service.dismissTip();
		}

		assert.strictEqual(service.getWelcomeTip(contextKeyService), undefined, 'No tip should remain once all tips are dismissed');

		service.clearDismissedTips();

		assert.ok(service.getWelcomeTip(contextKeyService), 'A tip should be visible again after clearing dismissed tips');
	});

	test('migrates dismissed tips from profile to application storage', () => {
		storageService.store('chat.tip.dismissed', JSON.stringify(['tip.switchToAuto']), StorageScope.PROFILE, StorageTarget.MACHINE);
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'gpt-4.1');

		const tip = service.getWelcomeTip(contextKeyService);

		assert.ok(tip);
		assert.notStrictEqual(tip.id, 'tip.switchToAuto', 'Should honor profile-stored dismissed tip id');
		assert.ok(storageService.get('chat.tip.dismissed', StorageScope.APPLICATION), 'Expected dismissed tips to migrate to application storage');
	});

	test('tip.undoChanges describes where to find restore checkpoint', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);

		const tip = findTipById(service, 'tip.undoChanges');

		assert.ok(tip);
		assert.ok(tip.content.value.includes('Hover a previous request'));
		assert.ok(tip.content.value.includes('Restore Checkpoint'));
	});

	test('tip.mermaid uses sentence punctuation in display text', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);

		const tip = findTipById(service, 'tip.mermaid');

		assert.ok(tip);
		assert.ok(tip.content.value.includes('flow chart. It can render Mermaid diagrams directly in chat.'));
		assert.ok(!tip.content.value.includes('flow chart; it can render Mermaid diagrams directly in chat.'));
	});

	function createMockPromptsService(
		agentInstructions: IAgentInstructionFile[] = [],
		promptInstructions: IPromptPath[] = [],
		options?: { onDidChangeCustomAgents?: Event<void>; listPromptFiles?: (_type: PromptsType) => Promise<readonly IPromptPath[]> },
	): Partial<IPromptsService> {
		return {
			listAgentInstructions: async () => agentInstructions,
			listPromptFiles: options?.listPromptFiles ?? (async (_type: PromptsType) => promptInstructions),
			onDidChangeCustomAgents: options?.onDidChangeCustomAgents ?? Event.None,
		};
	}

	function createMockToolsService(): MockLanguageModelToolsService {
		return testDisposables.add(new MockLanguageModelToolsService());
	}

	test('excludes tip.undoChanges when restore checkpoint command has been executed', () => {
		const tip = createMockTip({
			id: 'tip.undoChanges',
			excludeWhenCommandsExecuted: ['workbench.action.chat.restoreCheckpoint'],
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: commandExecutedEmitter.event, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded before command is executed');

		commandExecutedEmitter.fire({ commandId: 'workbench.action.chat.restoreCheckpoint', args: [] });

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after command is executed');
	});

	test('persists executed command exclusions in application storage', () => {
		const tip = createMockTip({
			id: 'tip.undoChanges',
			excludeWhenCommandsExecuted: ['workbench.action.chat.restoreCheckpoint'],
		});

		testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: commandExecutedEmitter.event, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		commandExecutedEmitter.fire({ commandId: 'workbench.action.chat.restoreCheckpoint', args: [] });

		assert.ok(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION), 'Expected executed command exclusions in application storage');
		assert.strictEqual(storageService.get('chat.tips.executedCommands', StorageScope.PROFILE), undefined, 'Did not expect executed command exclusions in profile storage');
		assert.strictEqual(storageService.get('chat.tips.executedCommands', StorageScope.WORKSPACE), undefined, 'Did not expect executed command exclusions in workspace storage');
	});

	test('migrates executed command exclusions from profile to application storage', () => {
		const tip = createMockTip({
			id: 'tip.undoChanges',
			excludeWhenCommandsExecuted: ['workbench.action.chat.restoreCheckpoint'],
		});

		storageService.store('chat.tips.executedCommands', JSON.stringify(['workbench.action.chat.restoreCheckpoint']), StorageScope.PROFILE, StorageTarget.MACHINE);

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: commandExecutedEmitter.event, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should honor profile-stored exclusions');
		assert.ok(storageService.get('chat.tips.executedCommands', StorageScope.APPLICATION), 'Expected migrated exclusion data in application storage');
	});

	test('excludes tip.customInstructions when copilot-instructions.md exists in workspace', async () => {
		const tip = createMockTip({
			id: 'tip.customInstructions',
			excludeWhenPromptFilesExist: { promptType: PromptsType.instructions, agentFileType: AgentInstructionFileType.copilotInstructionsMd, excludeUntilChecked: true },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService([{ uri: { path: '/.github/copilot-instructions.md' }, realPath: undefined, type: AgentInstructionFileType.copilotInstructionsMd } as IAgentInstructionFile]) as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		// Wait for the async file check to complete
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded when copilot-instructions.md exists');
	});

	test('does not exclude tip.customInstructions when only AGENTS.md exists', async () => {
		const tip = createMockTip({
			id: 'tip.customInstructions',
			excludeWhenPromptFilesExist: { promptType: PromptsType.instructions, agentFileType: AgentInstructionFileType.copilotInstructionsMd, excludeUntilChecked: true },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService([{ uri: { path: '/AGENTS.md' }, realPath: undefined, type: AgentInstructionFileType.agentsMd } as IAgentInstructionFile]) as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		// Wait for the async file check to complete
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded when only AGENTS.md exists');
	});

	test('excludes tip.customInstructions when .instructions.md files exist in workspace', async () => {
		const tip = createMockTip({
			id: 'tip.customInstructions',
			excludeWhenPromptFilesExist: { promptType: PromptsType.instructions, agentFileType: AgentInstructionFileType.copilotInstructionsMd, excludeUntilChecked: true },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService([], [{ uri: URI.file('/.github/instructions/coding.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions }]) as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		// Wait for the async file check to complete
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded when .instructions.md files exist');
	});

	test('does not exclude tip.customInstructions when no instruction files exist', async () => {
		const tip = createMockTip({
			id: 'tip.customInstructions',
			excludeWhenPromptFilesExist: { promptType: PromptsType.instructions, agentFileType: AgentInstructionFileType.copilotInstructionsMd, excludeUntilChecked: true },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		// Wait for the async file check to complete
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded when no instruction files exist');
	});

	test('excludes tip.customInstructions when generate instructions command has been executed', () => {
		const tip = createMockTip({
			id: 'tip.customInstructions',
			excludeWhenCommandsExecuted: [GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID],
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: commandExecutedEmitter.event, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded before command is executed');

		commandExecutedEmitter.fire({ commandId: GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID, args: [] });

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after generate instructions command is executed');
	});

	test('excludes tip.agentMode when agent mode has been used in workspace', () => {
		const tip = createMockTip({
			id: 'tip.agentMode',
			excludeWhenModesUsed: [ChatModeKind.Agent],
		});

		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded before mode is recorded');

		tracker.recordCurrentMode(contextKeyService);

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after agent mode has been recorded');
	});

	test('excludes tip.planMode when Plan mode has been used in workspace', () => {
		const tip = createMockTip({
			id: 'tip.planMode',
			excludeWhenModesUsed: ['Plan'],
		});

		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Plan');

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded before mode is recorded');

		tracker.recordCurrentMode(contextKeyService);

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after Plan mode has been recorded');
	});

	test('excludes tip.planMode when open plan command has been executed', () => {
		const tip = createMockTip({
			id: 'tip.planMode',
			excludeWhenCommandsExecuted: ['workbench.action.chat.openPlan'],
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: commandExecutedEmitter.event, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded before command is executed');

		commandExecutedEmitter.fire({ commandId: 'workbench.action.chat.openPlan', args: [] });

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after open plan command is executed');
	});

	test('persists command exclusions to workspace storage across tracker instances', () => {
		const tip = createMockTip({
			id: 'tip.undoChanges',
			excludeWhenCommandsExecuted: ['workbench.action.chat.restoreCheckpoint'],
		});

		const tracker1 = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: commandExecutedEmitter.event, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		commandExecutedEmitter.fire({ commandId: 'workbench.action.chat.restoreCheckpoint', args: [] });
		assert.strictEqual(tracker1.isExcluded(tip), true);

		// Second tracker reads from storage — should be excluded immediately
		const tracker2 = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker2.isExcluded(tip), true, 'New tracker should read persisted exclusion from workspace storage');
	});

	test('persists mode exclusions to workspace storage across tracker instances', () => {
		const tip = createMockTip({
			id: 'tip.agentMode',
			excludeWhenModesUsed: [ChatModeKind.Agent],
		});

		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');

		const tracker1 = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		tracker1.recordCurrentMode(contextKeyService);
		assert.strictEqual(tracker1.isExcluded(tip), true);

		// Second tracker reads from storage — should be excluded immediately
		const tracker2 = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker2.isExcluded(tip), true, 'New tracker should read persisted mode exclusion from workspace storage');
	});

	test('prioritizes foundational tips over QoL tips when both are eligible', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');

		const tip = service.getWelcomeTip(contextKeyService);

		assert.ok(tip);
		assert.strictEqual(tip.id, 'tip.planMode', 'Expected foundational tip to be prioritized before eligible QoL tips');
	});

	test('excludes tip.planMode when Plan mode is not available in the current widget', () => {
		currentChatModes = createMockChatModes([], []);
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');

		assertTipNeverShown(service, 'tip.planMode');
	});

	test('tip.planMode uses the stable open chat command', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');

		const tip = findTipById(service, 'tip.planMode');

		assert.ok(tip);
		assert.ok(tip.enabledCommands?.includes('workbench.action.chat.open'));
		assert.ok(!tip.enabledCommands?.includes('workbench.action.chat.openPlan'));
	});

	test('prioritizes preferred onboarding tips in requested order', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		contextKeyService.createKey(ChatContextKeys.chatModeName.key, 'Agent');
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const seen: string[] = [];
		for (let i = 0; i < 3; i++) {
			const tip = service.getWelcomeTip(contextKeyService);
			assert.ok(tip);
			seen.push(tip.id);
			service.dismissTip();
		}

		assert.deepStrictEqual(seen, ['tip.planMode', 'tip.createAgent', 'tip.createSkill']);
	});

	test('randomizes QoL tips when no foundational tips are eligible', () => {
		const service = createService();
		const modeKindKey = contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		const modeNameKey = contextKeyService.createKey<string>(ChatContextKeys.chatModeName.key, 'Plan');
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, 'cloud');
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const originalRandom = Math.random;
		testDisposables.add(toDisposable(() => {
			Math.random = originalRandom;
			modeKindKey.set(ChatModeKind.Agent);
			modeNameKey.set('Plan');
		}));
		Math.random = () => 0;
		const firstTip = service.getWelcomeTip(contextKeyService);

		service.resetSession();

		Math.random = () => 0.9999;
		const secondTip = service.getWelcomeTip(contextKeyService);

		assert.ok(firstTip);
		assert.ok(secondTip);
		assert.notStrictEqual(firstTip.id, secondTip.id, 'Expected different QoL tips for different random values');
		assert.notStrictEqual(firstTip.id, 'tip.planMode');
		assert.notStrictEqual(secondTip.id, 'tip.planMode');
	});

	test('resetSession reevaluates foundational tips for the next chat session', () => {
		const service = createService();
		const modeKindKey = contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		const modeNameKey = contextKeyService.createKey<string>(ChatContextKeys.chatModeName.key, 'Plan');
		const sessionTypeKey = contextKeyService.createKey<string>(ChatContextKeys.chatSessionType.key, 'cloud');
		contextKeyService.createKey(ChatContextKeys.chatModelId.key, 'auto');

		const originalRandom = Math.random;
		testDisposables.add(toDisposable(() => {
			Math.random = originalRandom;
			modeKindKey.set(ChatModeKind.Agent);
		}));
		Math.random = () => 0.9999;
		const qolTip = service.getWelcomeTip(contextKeyService);
		assert.ok(qolTip);
		assert.notStrictEqual(qolTip.id, 'tip.planMode');

		service.resetSession();
		modeNameKey.set('Agent');
		sessionTypeKey.set(localChatSessionType);

		const foundationalTip = service.getWelcomeTip(contextKeyService);
		assert.ok(foundationalTip);
		assert.strictEqual(foundationalTip.id, 'tip.createAgent', 'Expected foundational ordering to restart on new chat session');
	});

	test('resetSession allows a new welcome tip', () => {
		const service = createService();

		const tip1 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip1, 'Should get a welcome tip');

		service.resetSession();

		const tip2 = service.getWelcomeTip(contextKeyService);
		assert.ok(tip2, 'Should get a welcome tip after resetSession');
	});

	test('Plan tip is excluded after switching to Plan mode during stable rerender', () => {
		const service = createService();
		// Start in Agent mode — Plan tip should be eligible
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
		const modeNameKey = contextKeyService.createKey<string>(ChatContextKeys.chatModeName.key, 'Agent');

		assert.ok(findTipById(service, 'tip.planMode'), 'Plan tip should be shown when in Agent mode');

		// Simulate user switching to Plan mode (context keys update, widget rerenders)
		modeNameKey.set('Plan');

		// Stable rerender — getWelcomeTip is called again without resetSession
		const rerenderTip = service.getWelcomeTip(contextKeyService);
		assert.ok(!rerenderTip || rerenderTip.id !== 'tip.planMode', 'Plan tip should not be shown after switching to Plan mode');

		// New session in Agent mode — Plan tip must NOT reappear
		service.resetSession();
		modeNameKey.set('Agent');

		assertTipNeverShown(service, 'tip.planMode');
	});

	test('excludes tip when tracked tool has been invoked', () => {
		const mockToolsService = createMockToolsService();
		const tip = createMockTip({
			id: 'tip.mermaid',
			excludeWhenToolsInvoked: ['renderMermaidDiagram'],
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			mockToolsService,
			new NullLogService(),
		));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded before tool is invoked');

		mockToolsService.fireOnDidInvokeTool({ toolId: 'renderMermaidDiagram', sessionResource: undefined, requestId: undefined, subagentInvocationId: undefined });

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after tool is invoked');
	});

	test('persists tool exclusions to workspace storage across tracker instances', () => {
		const mockToolsService = createMockToolsService();
		const tip = createMockTip({
			id: 'tip.subagents',
			excludeWhenToolsInvoked: ['runSubagent'],
		});

		const tracker1 = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			mockToolsService,
			new NullLogService(),
		));

		mockToolsService.fireOnDidInvokeTool({ toolId: 'runSubagent', sessionResource: undefined, requestId: undefined, subagentInvocationId: undefined });
		assert.strictEqual(tracker1.isExcluded(tip), true);

		// Second tracker reads from storage — should be excluded immediately
		const tracker2 = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		assert.strictEqual(tracker2.isExcluded(tip), true, 'New tracker should read persisted tool exclusion from workspace storage');
	});

	test('excludes tip.skill when skill files exist in workspace', async () => {
		const tip = createMockTip({
			id: 'tip.skill',
			excludeWhenPromptFilesExist: { promptType: PromptsType.skill },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService([], [{ uri: URI.file('/.github/skills/my-skill.skill.md'), storage: PromptsStorage.local, type: PromptsType.skill }]) as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		// Wait for the async file check to complete
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded when skill files exist');
	});

	test('does not exclude tip.skill when no skill files exist', async () => {
		const tip = createMockTip({
			id: 'tip.skill',
			excludeWhenPromptFilesExist: { promptType: PromptsType.skill },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService() as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		// Wait for the async file check to complete
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded when no skill files exist');
	});

	test('shows all create slash command tips in local chat sessions', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);

		const expectedCreateTips = new Set(['tip.init', 'tip.createPrompt', 'tip.createAgent', 'tip.createSkill']);
		const seenCreateTips = new Set<string>();
		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(contextKeyService);
			if (!tip) {
				break;
			}
			if (expectedCreateTips.has(tip.id)) {
				seenCreateTips.add(tip.id);
				if (seenCreateTips.size === expectedCreateTips.size) {
					break;
				}
			}
			service.dismissTip();
		}

		assert.deepStrictEqual([...seenCreateTips].sort(), [...expectedCreateTips].sort());
	});

	test('does not show create slash command tips in non-local chat sessions', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, 'cloud');
		const createTipIds = new Set(['tip.init', 'tip.createPrompt', 'tip.createAgent', 'tip.createSkill']);

		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(contextKeyService);
			if (!tip) {
				break;
			}
			assert.ok(!createTipIds.has(tip.id), 'Should not show create slash command tips in non-local sessions');
			service.dismissTip();
		}
	});

	test('does not show create prompt tip when create prompt was already used', () => {
		storageService.store('chat.tips.executedCommands', JSON.stringify([CREATE_PROMPT_TRACKING_COMMAND]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);

		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(contextKeyService);
			if (!tip) {
				break;
			}
			assert.notStrictEqual(tip.id, 'tip.createPrompt', 'Should not show tip.createPrompt when create-prompt was used');
			service.dismissTip();
		}
	});


	function findTipById(service: ChatTipService, tipId: string, ckService: MockContextKeyServiceWithRulesMatching = contextKeyService): IChatTip | undefined {
		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(ckService);
			if (!tip) {
				return undefined;
			}
			if (tip.id === tipId) {
				return tip;
			}
			service.dismissTip();
		}
		return undefined;
	}

	function assertTipNeverShown(service: ChatTipService, tipId: string, ckService: MockContextKeyServiceWithRulesMatching = contextKeyService): void {
		for (let i = 0; i < 100; i++) {
			const tip = service.getWelcomeTip(ckService);
			if (!tip) {
				break;
			}
			assert.notStrictEqual(tip.id, tipId, `${tipId} should not be shown`);
			service.dismissTip();
		}
	}

	for (const { tipId, settingKey } of [
		{ tipId: 'tip.thinkingPhrases', settingKey: 'chat.agent.thinking.phrases' },
	]) {
		test(`shows ${tipId} with correct setting link when setting is at default`, async () => {
			const service = createService();
			contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
			await new Promise<void>(r => queueMicrotask(r));

			const tip = findTipById(service, tipId);
			assert.ok(tip, `Should show ${tipId} when setting is at default`);
			assert.ok(tip.content.value.includes(settingKey), `Tip should reference ${settingKey}`);
			assert.ok(tip.enabledCommands?.includes('workbench.action.openSettings'), 'Tip should enable the openSettings command');
		});

		test(`excludes ${tipId} when setting has been changed from default`, async () => {
			configurationService.setUserConfiguration(settingKey, 'changed');
			const service = createService();
			contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
			await new Promise<void>(r => queueMicrotask(r));

			assertTipNeverShown(service, tipId);
		});
	}

	for (const tipId of [
		'tip.thinkingPhrases',
	]) {
		test(`dismisses ${tipId} after clicking its settings link`, async () => {
			const service = createService();
			contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
			await new Promise<void>(r => queueMicrotask(r));

			const tip = findTipById(service, tipId);
			assert.ok(tip, `Should show ${tipId} before command click`);

			let dismissed = false;
			testDisposables.add(service.onDidDismissTip(() => {
				dismissed = true;
			}));

			commandExecutedEmitter.fire({ commandId: 'workbench.action.openSettings', args: [] });

			assert.strictEqual(dismissed, true, `${tipId} should dismiss when its settings command is clicked`);
			assert.notStrictEqual(service.getWelcomeTip(contextKeyService)?.id, tipId, `${tipId} should not be shown again after actioning its command link`);

			const nextService = createService();
			assertTipNeverShown(nextService, tipId);
		});
	}

	for (const tipId of [
		'tip.autoAcceptDelay',
		'tip.codeActions',
	]) {
		test(`excludes ${tipId} in the Agents window`, async () => {
			const service = createService();
			contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
			contextKeyService.createKey(IsSessionsWindowContext.key, true);
			await new Promise<void>(r => queueMicrotask(r));

			assertTipNeverShown(service, tipId);
		});

		test(`shows ${tipId} outside the Agents window`, async () => {
			const service = createService();
			contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);
			contextKeyService.createKey(IsSessionsWindowContext.key, false);
			await new Promise<void>(r => queueMicrotask(r));

			const tip = findTipById(service, tipId);
			assert.ok(tip, `Should show ${tipId} outside the Agents window`);
		});
	}

	test('dismisses createPrompt tip after clicking its command link', () => {
		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatSessionType.key, localChatSessionType);

		const tip = findTipById(service, 'tip.createPrompt');
		assert.ok(tip, 'Should show tip.createPrompt before command click');
		assert.ok(tip.enabledCommands?.includes(GENERATE_PROMPT_COMMAND_ID), 'Tip should enable the create prompt command');

		commandExecutedEmitter.fire({ commandId: GENERATE_PROMPT_COMMAND_ID, args: [] });

		assert.notStrictEqual(service.getWelcomeTip(contextKeyService)?.id, 'tip.createPrompt', 'tip.createPrompt should not be shown again after actioning its command link');

		const nextService = createService();
		assertTipNeverShown(nextService, 'tip.createPrompt');
	});

	test('logs telemetry when tip is shown', () => {
		const events: { eventName: string; data: Record<string, unknown> }[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown>) {
				events.push({ eventName, data });
			},
		} as Partial<ITelemetryService> as ITelemetryService);

		const service = createService();
		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		const shownEvents = events.filter(e => e.data.action === 'shown');
		assert.strictEqual(shownEvents.length, 1, 'Should log exactly one shown event');
		assert.strictEqual(shownEvents[0].eventName, 'chatTip');
		assert.strictEqual(shownEvents[0].data.tipId, tip.id);
	});

	test('logs telemetry when tip is dismissed', () => {
		const events: { eventName: string; data: Record<string, unknown> }[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown>) {
				events.push({ eventName, data });
			},
		} as Partial<ITelemetryService> as ITelemetryService);

		const service = createService();
		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		service.dismissTip();

		const dismissEvents = events.filter(e => e.data.action === 'dismissed');
		assert.strictEqual(dismissEvents.length, 1, 'Should log exactly one dismissed event');
		assert.strictEqual(dismissEvents[0].data.tipId, tip.id);
	});

	test('logs telemetry when navigating tips', () => {
		const events: { eventName: string; data: Record<string, unknown> }[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown>) {
				events.push({ eventName, data });
			},
		} as Partial<ITelemetryService> as ITelemetryService);

		const service = createService();
		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		const nextTip = service.navigateToNextTip();
		assert.ok(nextTip);

		const navigateEvents = events.filter(e => e.data.action === 'navigateNext');
		assert.strictEqual(navigateEvents.length, 1, 'Should log one navigateNext event');
		assert.strictEqual(navigateEvents[0].data.tipId, tip.id, 'navigateNext should log the tip being navigated away from');

		const shownEvents = events.filter(e => e.data.action === 'shown');
		assert.strictEqual(shownEvents.length, 2, 'Should log shown for initial and navigated tip');
		assert.strictEqual(shownEvents[1].data.tipId, nextTip.id);
	});

	test('logs telemetry when tip command is clicked', () => {
		const events: { eventName: string; data: Record<string, unknown> }[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown>) {
				events.push({ eventName, data });
			},
		} as Partial<ITelemetryService> as ITelemetryService);

		const service = createService();
		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		if (tip.enabledCommands?.length) {
			commandExecutedEmitter.fire({ commandId: tip.enabledCommands[0], args: [] });

			const clickEvents = events.filter(e => e.data.action === 'commandClicked');
			assert.strictEqual(clickEvents.length, 1, 'Should log one commandClicked event');
			assert.strictEqual(clickEvents[0].data.tipId, tip.id);
			assert.strictEqual(clickEvents[0].data.commandId, tip.enabledCommands[0]);
		} else {
			assert.fail('Tip has no enabled commands; cannot test command click telemetry');
		}
	});

	test('logs telemetry when tip is hidden', () => {
		const events: { eventName: string; data: Record<string, unknown> }[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown>) {
				events.push({ eventName, data });
			},
		} as Partial<ITelemetryService> as ITelemetryService);

		const service = createService();
		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		service.hideTip();

		const hiddenEvents = events.filter(e => e.data.action === 'hidden');
		assert.strictEqual(hiddenEvents.length, 1, 'Should log one hidden event');
		assert.strictEqual(hiddenEvents[0].data.tipId, tip.id);
	});

	test('logs telemetry when tips are disabled', async () => {
		const events: { eventName: string; data: Record<string, unknown> }[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data: Record<string, unknown>) {
				events.push({ eventName, data });
			},
		} as Partial<ITelemetryService> as ITelemetryService);

		const service = createService();
		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		await service.disableTips();

		const disabledEvents = events.filter(e => e.data.action === 'disabled');
		assert.strictEqual(disabledEvents.length, 1, 'Should log one disabled event');
		assert.strictEqual(disabledEvents[0].data.tipId, tip.id);
	});

	test('thinking phrases ever-modified seed checks workspaceValue', () => {
		const workspaceConfigService = new TestConfigurationService();
		const originalInspect = workspaceConfigService.inspect.bind(workspaceConfigService);
		workspaceConfigService.inspect = <T>(key: string, overrides?: any) => {
			if (key === 'chat.agent.thinking.phrases') {
				return { ...originalInspect(key, overrides), userValue: undefined, userLocalValue: undefined, workspaceValue: 'compact' } as unknown as T;
			}
			return originalInspect(key, overrides);
		};
		configurationService = workspaceConfigService;
		instantiationService.stub(IConfigurationService, configurationService);

		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);

		assertTipNeverShown(service, 'tip.thinkingPhrases');
	});

	test('does not show tip.thinkingPhrases when previous modification is persisted', () => {
		storageService.store('chat.tip.thinkingPhrasesEverModified', true, StorageScope.APPLICATION, StorageTarget.MACHINE);

		const service = createService();
		contextKeyService.createKey(ChatContextKeys.chatModeKind.key, ChatModeKind.Agent);

		assertTipNeverShown(service, 'tip.thinkingPhrases');
	});

	test('re-checks agent file exclusion when onDidChangeCustomAgents fires', async () => {
		const agentChangeEmitter = testDisposables.add(new Emitter<void>());
		let agentFiles: IPromptPath[] = [];

		const tip = createMockTip({
			id: 'tip.customAgent',
			excludeWhenPromptFilesExist: { promptType: PromptsType.agent, excludeUntilChecked: true },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService([], [], {
				onDidChangeCustomAgents: agentChangeEmitter.event,
				listPromptFiles: async () => agentFiles,
			}) as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		// Initial check: no agent files, but excludeUntilChecked means excluded first
		await new Promise(r => setTimeout(r, 0));
		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded after initial check finds no files');

		// Simulate agent files appearing
		agentFiles = [{ uri: URI.file('/.github/agents/my-agent.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent }];
		agentChangeEmitter.fire();
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after onDidChangeCustomAgents fires and agent files exist');
	});

	test('refreshPromptFileExclusions re-checks instruction files after startup', async () => {
		let instructionFiles: IPromptPath[] = [];

		const tip = createMockTip({
			id: 'tip.customInstructions',
			excludeWhenPromptFilesExist: { promptType: PromptsType.instructions, agentFileType: AgentInstructionFileType.copilotInstructionsMd, excludeUntilChecked: true },
		});

		const tracker = testDisposables.add(new TipEligibilityTracker(
			[tip],
			{ onDidExecuteCommand: Event.None, onWillExecuteCommand: Event.None } as Partial<ICommandService> as ICommandService,
			storageService,
			createMockPromptsService([], [], {
				listPromptFiles: async () => instructionFiles,
			}) as IPromptsService,
			createMockToolsService(),
			new NullLogService(),
		));

		await new Promise(r => setTimeout(r, 0));
		assert.strictEqual(tracker.isExcluded(tip), false, 'Should not be excluded after initial check finds no files');

		instructionFiles = [{ uri: URI.file('/.github/instructions/coding.instructions.md'), storage: PromptsStorage.local, type: PromptsType.instructions }];
		tracker.refreshPromptFileExclusions();
		await new Promise(r => setTimeout(r, 0));

		assert.strictEqual(tracker.isExcluded(tip), true, 'Should be excluded after refresh finds instruction files');
	});

	test('does not throw when submitted while stored context key service has been disposed', () => {
		const submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		instantiationService.stub(IChatService, {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: () => undefined,
		} as Partial<IChatService> as IChatService);

		const service = createService();

		// Acquire a tip so the service stashes the (scoped) context key service.
		const tip = service.getWelcomeTip(contextKeyService);
		assert.ok(tip);

		// Simulate the owning chat widget being torn down, which disposes its
		// scoped context key service. Subsequent contextMatchesRules calls then
		// throw "AbstractContextKeyService has been disposed".
		const originalContextMatchesRules = contextKeyService.contextMatchesRules.bind(contextKeyService);
		contextKeyService.contextMatchesRules = () => {
			throw new Error('AbstractContextKeyService has been disposed');
		};

		testDisposables.add(toDisposable(() => { contextKeyService.contextMatchesRules = originalContextMatchesRules; }));
		assert.doesNotThrow(() => submitRequestEmitter.fire({
			chatSessionResource: URI.parse('chat:session-disposed'),
			message: { text: 'hello', parts: [] },
		}));
	});

});

suite('selectWelcomeTip', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const setting = 'chat.testTip.enabled';
	const experimentTip: ITipDefinition = { id: 'tip.experiment', tier: ChatTipTier.Qol, experimentSetting: setting, buildMessage: () => new MarkdownString('Experiment') };
	const ordinaryTip: ITipDefinition = { id: 'tip.ordinary', tier: ChatTipTier.Qol, buildMessage: () => new MarkdownString('Ordinary') };

	/** Holds the value an experiment arm assigns to the setting, or that the user set. */
	class ArmConfigurationService extends TestConfigurationService {
		constructor(value: boolean, private readonly _userSet: boolean) {
			super({ [setting]: value });
		}

		override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
			const inspected = super.inspect<T>(key, overrides);
			return key === setting && !this._userSet ? { ...inspected, userValue: undefined, userLocalValue: undefined } : inspected;
		}
	}

	function select(arm: { readonly enabled: boolean; readonly userSet?: boolean }, candidates: readonly ITipDefinition[], dismissed: readonly string[] = []) {
		const telemetry = new TestExperimentTriggerTelemetryService();
		const tip = selectWelcomeTip(candidates, new Set(dismissed), tips => tips[0], new ArmConfigurationService(arm.enabled, !!arm.userSet), telemetry);
		return { tip: tip?.id, triggers: telemetry.triggers };
	}

	test('logs the trigger in every arm when the selection lands on an experiment tip, and only treatment keeps it', () => {
		const triggers = [`config.${setting}`];
		assert.deepStrictEqual({
			treatment: select({ enabled: true }, [experimentTip, ordinaryTip]),
			control: select({ enabled: false }, [experimentTip, ordinaryTip]),
			controlWithoutOtherTips: select({ enabled: false }, [experimentTip]),
			treatmentAfterDismissal: select({ enabled: true }, [experimentTip, ordinaryTip], [experimentTip.id]),
			selectedElsewhere: select({ enabled: true }, [ordinaryTip, experimentTip]),
			userEnabled: select({ enabled: true, userSet: true }, [experimentTip, ordinaryTip]),
			userDisabled: select({ enabled: false, userSet: true }, [experimentTip, ordinaryTip]),
		}, {
			treatment: { tip: 'tip.experiment', triggers },
			control: { tip: 'tip.ordinary', triggers },
			controlWithoutOtherTips: { tip: undefined, triggers },
			treatmentAfterDismissal: { tip: 'tip.ordinary', triggers },
			selectedElsewhere: { tip: 'tip.ordinary', triggers: [] },
			userEnabled: { tip: 'tip.experiment', triggers: [] },
			userDisabled: { tip: 'tip.ordinary', triggers: [] },
		});
	});
});

suite('CreateSlashCommandsUsageTracker', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	let storageService: InMemoryStorageService;
	let contextKeyService: MockContextKeyService;
	let submitRequestEmitter: Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>;
	let sessions: Map<string, { lastRequest: { message: { text: string; parts: readonly { kind: string }[] } } | undefined }>;

	setup(() => {
		storageService = testDisposables.add(new InMemoryStorageService());
		contextKeyService = new MockContextKeyService();
		submitRequestEmitter = testDisposables.add(new Emitter<{ readonly chatSessionResource: URI; readonly message?: IParsedChatRequest }>());
		sessions = new Map();
	});

	function createMockChatServiceForTracker(): IChatService {
		return {
			onDidSubmitRequest: submitRequestEmitter.event,
			getSession: (resource: URI) => sessions.get(resource.toString()),
		} as Partial<IChatService> as IChatService;
	}

	function createTracker(chatService?: IChatService): CreateSlashCommandsUsageTracker {
		return testDisposables.add(new CreateSlashCommandsUsageTracker(
			chatService ?? createMockChatServiceForTracker(),
			storageService,
			() => contextKeyService,
		));
	}

	test('syncContextKey sets context key to false when storage is empty', () => {
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		const value = contextKeyService.getContextKeyValue(ChatContextKeys.hasUsedCreateSlashCommands.key);
		assert.strictEqual(value, false, 'Context key should be false when no create commands have been used');
	});

	test('syncContextKey sets context key to true when storage has recorded usage', () => {
		storageService.store('chat.tips.usedCreateSlashCommands', true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		const value = contextKeyService.getContextKeyValue(ChatContextKeys.hasUsedCreateSlashCommands.key);
		assert.strictEqual(value, true, 'Context key should be true when create commands have been used');
	});

	test('detects create-instructions slash command via text fallback', () => {
		const sessionResource = URI.parse('chat:session1');
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		sessions.set(sessionResource.toString(), {
			lastRequest: {
				message: {
					text: '/create-instructions test',
					parts: [],
				},
			},
		});

		submitRequestEmitter.fire({ chatSessionResource: sessionResource });

		const value = contextKeyService.getContextKeyValue(ChatContextKeys.hasUsedCreateSlashCommands.key);
		assert.strictEqual(value, true, 'Context key should be true after /create-instructions is used');
		assert.strictEqual(
			storageService.getBoolean('chat.tips.usedCreateSlashCommands', StorageScope.APPLICATION, false),
			true,
			'Storage should persist the create slash command usage',
		);
	});

	test('detects create-prompt slash command via text fallback', () => {
		const sessionResource = URI.parse('chat:session2');
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		sessions.set(sessionResource.toString(), {
			lastRequest: {
				message: {
					text: '/create-prompt my-prompt',
					parts: [],
				},
			},
		});

		submitRequestEmitter.fire({ chatSessionResource: sessionResource });

		assert.strictEqual(
			storageService.getBoolean('chat.tips.usedCreateSlashCommands', StorageScope.APPLICATION, false),
			true,
			'Storage should persist the create-prompt usage',
		);
	});

	test('detects create-agent slash command via parsed part', () => {
		const sessionResource = URI.parse('chat:session3');
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		sessions.set(sessionResource.toString(), {
			lastRequest: {
				message: {
					text: '/create-agent test',
					parts: [
						new ChatRequestSlashCommandPart(
							new OffsetRange(0, 13),
							new Range(1, 1, 1, 14),
							{ command: 'create-agent', detail: '', locations: [] },
						),
					],
				},
			},
		});

		submitRequestEmitter.fire({ chatSessionResource: sessionResource });

		assert.strictEqual(
			storageService.getBoolean('chat.tips.usedCreateSlashCommands', StorageScope.APPLICATION, false),
			true,
			'Storage should persist when create-agent slash command part is detected',
		);
	});

	test('detects create command from submitted message payload when session has no last request', () => {
		const sessionResource = URI.parse('chat:session-payload');
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		submitRequestEmitter.fire({
			chatSessionResource: sessionResource,
			message: {
				text: '/create-prompt payload-test',
				parts: [],
			},
		});

		assert.strictEqual(
			storageService.getBoolean('chat.tips.usedCreateSlashCommands', StorageScope.APPLICATION, false),
			true,
			'Storage should persist usage detected from submitted message payload',
		);
	});

	test('does not mark used for non-create slash commands', () => {
		const sessionResource = URI.parse('chat:session4');
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		sessions.set(sessionResource.toString(), {
			lastRequest: {
				message: {
					text: '/help test',
					parts: [],
				},
			},
		});

		submitRequestEmitter.fire({ chatSessionResource: sessionResource });

		const value = contextKeyService.getContextKeyValue(ChatContextKeys.hasUsedCreateSlashCommands.key);
		assert.strictEqual(value, false, 'Context key should remain false for non-create slash commands');
	});

	test('does not mark used when session has no last request', () => {
		const sessionResource = URI.parse('chat:session5');
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		sessions.set(sessionResource.toString(), { lastRequest: undefined });

		submitRequestEmitter.fire({ chatSessionResource: sessionResource });

		assert.strictEqual(
			storageService.getBoolean('chat.tips.usedCreateSlashCommands', StorageScope.APPLICATION, false),
			false,
			'Should not mark used when there is no last request',
		);
	});

	test('only marks used once even with multiple create commands', () => {
		const sessionResource = URI.parse('chat:session6');
		const tracker = createTracker();
		tracker.syncContextKey(contextKeyService);

		sessions.set(sessionResource.toString(), {
			lastRequest: {
				message: { text: '/create-skill test', parts: [] },
			},
		});

		submitRequestEmitter.fire({ chatSessionResource: sessionResource });
		assert.strictEqual(storageService.getBoolean('chat.tips.usedCreateSlashCommands', StorageScope.APPLICATION, false), true);

		// Fire again — should be a no-op
		sessions.set(sessionResource.toString(), {
			lastRequest: {
				message: { text: '/create-prompt test', parts: [] },
			},
		});

		submitRequestEmitter.fire({ chatSessionResource: sessionResource });
		assert.strictEqual(storageService.getBoolean('chat.tips.usedCreateSlashCommands', StorageScope.APPLICATION, false), true);
	});
});
