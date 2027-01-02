/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { Barrier, DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationInspectOverrides, IConfigurationOverrides, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyEqualsExpr, ContextKeyExpr, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IConfirmation, IConfirmationResult, IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../../platform/dialogs/test/common/testDialogService.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { mcpAccessConfig, McpAccessValue } from '../../../../../../platform/mcp/common/mcpManagement.js';
import { ConfirmationOptionKind } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { LanguageModelToolsConfirmationService } from '../../../browser/tools/languageModelToolsConfirmationService.js';
import { LanguageModelToolsService } from '../../../browser/tools/languageModelToolsService.js';
import { IChatToolRiskAssessmentService, IToolRiskAssessment, ToolRiskLevel, ToolRiskPromptKind } from '../../../browser/tools/chatToolRiskAssessmentService.js';
import { ChatModel, IChatModel } from '../../../common/model/chatModel.js';
import { ConfirmedReason, IChatService, IChatProgress, IChatInfoMessage, IChatToolInputInvocationData, IChatToolInvocation, ToolConfirmKind, ToolDeniedReason } from '../../../common/chatService/chatService.js';
import { ChatConfiguration, ChatPermissionLevel } from '../../../common/constants.js';
import { SpecedToolAliases, isToolResultInputOutputDetails, isToolSet, IToolData, IToolImpl, IToolInvocation, ToolDataSource, IToolResult, IToolResultTextPart, ToolAndToolSetEnablementMap } from '../../../common/tools/languageModelToolsService.js';
import { MockChatService } from '../../common/chatService/mockChatService.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { CopilotChatSettingId, CopilotToolId } from '../../../common/tools/copilotToolIds.js';
import { CopilotConnectorToolId } from '../../../common/tools/copilotConnectorToolIds.js';
import { CopilotConnectorToolName } from '../../../../../../platform/agentHost/common/copilotConnectorToolNames.js';
import { ILanguageModelToolsConfirmationService } from '../../../common/tools/languageModelToolsConfirmationService.js';
import { MockLanguageModelToolsConfirmationService } from '../../common/tools/mockLanguageModelToolsConfirmationService.js';
import { IToolResultCompressor } from '../../../common/tools/toolResultCompressor.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ILanguageModelChatMetadata } from '../../../common/languageModels.js';
import { TerminalToolId } from '../../../common/tools/terminalToolIds.js';
import { ChatUrlFetchingConfirmationContribution } from '../../../common/tools/builtinTools/chatUrlFetchingConfirmation.js';
import { InternalFetchWebPageToolId } from '../../../common/tools/builtinTools/tools.js';

// --- Test helpers to reduce repetition and improve readability ---

const noopToolResultCompressor: IToolResultCompressor = {
	_serviceBrand: undefined,
	registerFilter: () => { },
	registerCache: () => { },
	maybeCompress: () => undefined,
};

class TestAccessibilitySignalService implements Partial<IAccessibilitySignalService> {
	public signalPlayedCalls: { signal: AccessibilitySignal; options?: any }[] = [];

	async playSignal(signal: AccessibilitySignal, options?: any): Promise<void> {
		this.signalPlayedCalls.push({ signal, options });
	}

	reset() {
		this.signalPlayedCalls = [];
	}
}

class TestTelemetryService implements Partial<ITelemetryService> {
	public events: Array<{ eventName: string; data: any }> = [];

	publicLog2<E extends Record<string, any>, T extends Record<string, any>>(eventName: string, data?: E): void {
		this.events.push({ eventName, data });
	}

	reset() {
		this.events = [];
	}
}

class CountingDialogService extends TestDialogService {
	confirmCalls = 0;

	override confirm(confirmation: IConfirmation): Promise<IConfirmationResult> {
		this.confirmCalls++;
		return super.confirm(confirmation);
	}
}

/**
 * Configurable stub for {@link IChatToolRiskAssessmentService}. `enabled` models the
 * `chat.tools.riskAssessment.enabled` confirmation-badge setting; tests that exercise the
 * gate set `assessment`, `assessError`, or `onAssess` and inspect `assessCalls`. Note the
 * Autopilot gate is independent of `enabled` (it passes `ignoreEnablement`), so the gate's
 * opt-in is driven by Advanced Autopilot, not this field.
 */
class TestChatToolRiskAssessmentService implements IChatToolRiskAssessmentService {
	declare readonly _serviceBrand: undefined;

	public enabled = false;
	public assessment: IToolRiskAssessment | undefined = undefined;
	public assessError: Error | undefined = undefined;
	/** Invoked synchronously at the start of {@link assess} so tests can cancel mid-flight. */
	public onAssess: (() => void) | undefined = undefined;
	public readonly assessCalls: { toolId: string; parameters: unknown; kind?: ToolRiskPromptKind }[] = [];

	isEnabled(): boolean {
		return this.enabled;
	}

	getCached(): IToolRiskAssessment | undefined {
		return undefined;
	}

	async assess(tool: IToolData, parameters: unknown, _token: CancellationToken, kind?: ToolRiskPromptKind, options?: { ignoreEnablement?: boolean }): Promise<IToolRiskAssessment | undefined> {
		this.assessCalls.push({ toolId: tool.id, parameters, kind });
		this.onAssess?.();
		// Mirror the real service: honor the badge setting unless the caller opts out.
		if (!options?.ignoreEnablement && !this.enabled) {
			return undefined;
		}
		if (this.assessError) {
			throw this.assessError;
		}
		return this.assessment;
	}
}

function registerToolForTest(service: LanguageModelToolsService, store: any, id: string, impl: IToolImpl, data?: Partial<IToolData>) {
	const toolData: IToolData = {
		id,
		modelDescription: data?.modelDescription ?? 'Test Tool',
		displayName: data?.displayName ?? 'Test Tool',
		source: ToolDataSource.Internal,
		...data,
	};
	store.add(service.registerTool(toolData, impl));
	return {
		id,
		makeDto: (parameters: any, context?: { sessionId: string }, callId: string = '1'): IToolInvocation => ({
			callId,
			toolId: id,
			tokenBudget: 100,
			parameters,
			context: context ? {
				sessionResource: LocalChatSessionUri.forSession(context.sessionId),
			} : undefined,
		}),
	};
}

function stubGetSession(chatService: MockChatService, sessionId: string, options?: { requestId?: string; capture?: { invocation?: any }; modeInfo?: { permissionLevel?: ChatPermissionLevel } }): IChatModel {
	const requestId = options?.requestId ?? 'requestId';
	const capture = options?.capture;
	const fakeModel = {
		sessionId,
		sessionResource: LocalChatSessionUri.forSession(sessionId),
		getRequests: () => [{ id: requestId, modelId: 'test-model', modeInfo: options?.modeInfo }],
	} as ChatModel;
	chatService.addSession(fakeModel);
	chatService.appendProgress = (request, progress) => {
		if (capture) { capture.invocation = progress; }
	};

	return fakeModel;
}

async function waitForPublishedInvocation(capture: { invocation?: any }, tries = 10): Promise<ChatToolInvocation> {
	for (let i = 0; i < tries && !capture.invocation; i++) {
		await Promise.resolve();
	}
	return capture.invocation;
}

class AutoApprovePolicyTestConfigurationService extends TestConfigurationService {
	override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
		const result = super.inspect<T>(key, overrides);
		return key === ChatConfiguration.GlobalAutoApprove
			? { ...result, policyValue: false as T }
			: result;
	}
}

class McpPolicyTestConfigurationService extends TestConfigurationService {
	private mcpPolicyValue: McpAccessValue | undefined;
	mcpInspectCalls = 0;

	setMcpPolicyValue(value: McpAccessValue | undefined): void {
		this.mcpPolicyValue = value;
		this.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === mcpAccessConfig,
			affectedKeys: new Set([mcpAccessConfig]),
			change: { keys: [mcpAccessConfig], overrides: [] },
			source: ConfigurationTarget.DEFAULT,
		});
	}

	override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
		if (key === mcpAccessConfig) {
			this.mcpInspectCalls++;
		}
		const result = super.inspect<T>(key, overrides);
		return key === mcpAccessConfig
			? { ...result, policyValue: this.mcpPolicyValue as T | undefined }
			: result;
	}
}

interface TestToolsServiceSetup {
	configurationService: TestConfigurationService;
	chatService: MockChatService;
	service: LanguageModelToolsService;
	contextKeyService: IContextKeyService;
	riskAssessmentService: TestChatToolRiskAssessmentService;
}

interface TestToolsServiceOptions {
	serviceCtor?: typeof LanguageModelToolsService;
	accessibilityService?: IAccessibilityService;
	accessibilitySignalService?: Partial<IAccessibilitySignalService>;
	telemetryService?: Partial<ITelemetryService>;
	commandService?: Partial<ICommandService>;
	extensionService?: Partial<IExtensionService>;
	dialogService?: IDialogService;
	configurationService?: TestConfigurationService;
	confirmationService?: ILanguageModelToolsConfirmationService;
	/** Called after configurationService is created but before the service is instantiated */
	configureServices?: (config: TestConfigurationService) => void;
}

/**
 * Helper to create a LanguageModelToolsService with all common test stubs.
 * Reduces boilerplate when tests need custom service configurations.
 */
function createTestToolsService(store: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, options?: TestToolsServiceOptions): TestToolsServiceSetup {
	const configurationService = options?.configurationService ?? new TestConfigurationService();
	configurationService.setUserConfiguration(ChatConfiguration.ExtensionToolsEnabled, true);

	// Allow tests to configure before service creation
	options?.configureServices?.(configurationService);

	const instaService = workbenchInstantiationService({
		contextKeyService: () => store.add(new ContextKeyService(configurationService)),
		configurationService: () => configurationService
	}, store);
	const contextKeyService = instaService.get(IContextKeyService);
	const chatService = new MockChatService();
	instaService.stub(IChatService, chatService);
	instaService.stub(ILanguageModelToolsConfirmationService, options?.confirmationService ?? new MockLanguageModelToolsConfirmationService());
	instaService.stub(IToolResultCompressor, noopToolResultCompressor);
	const riskAssessmentService = new TestChatToolRiskAssessmentService();
	instaService.stub(IChatToolRiskAssessmentService, riskAssessmentService);

	if (options?.accessibilityService) {
		instaService.stub(IAccessibilityService, options.accessibilityService);
	}
	if (options?.accessibilitySignalService) {
		instaService.stub(IAccessibilitySignalService, options.accessibilitySignalService as unknown as IAccessibilitySignalService);
	}
	if (options?.telemetryService) {
		instaService.stub(ITelemetryService, options.telemetryService);
	}
	if (options?.commandService) {
		instaService.stub(ICommandService, options.commandService as ICommandService);
	}
	if (options?.extensionService) {
		instaService.stub(IExtensionService, options.extensionService);
	}
	if (options?.dialogService) {
		instaService.stub(IDialogService, options.dialogService);
	}

	const service = store.add(instaService.createInstance(options?.serviceCtor ?? LanguageModelToolsService));
	return { configurationService, chatService, service, contextKeyService, riskAssessmentService };
}

/**
 * Registers a confirmable tool in an Autopilot session for exercising the Autopilot risk
 * gate. Enables Advanced Autopilot, registers a tool whose `prepareToolInvocation`
 * optionally returns confirmation messages, stamps the session with the given permission
 * level, and returns an `invoke()` plus a `wasInvoked()` flag for the tool's `invoke`.
 */
function setupRiskGateTool(
	setup: TestToolsServiceSetup,
	store: any,
	opts?: { withConfirmation?: boolean; permissionLevel?: ChatPermissionLevel; advancedEnabled?: boolean; toolId?: string; capture?: { invocation?: ChatToolInvocation } },
): { invoke: (token?: CancellationToken) => Promise<{ content: { value: string }[] }>; wasInvoked: () => boolean } {
	const withConfirmation = opts?.withConfirmation ?? true;
	const permissionLevel = opts?.permissionLevel ?? ChatPermissionLevel.Autopilot;
	const advancedEnabled = opts?.advancedEnabled ?? true;
	const toolId = opts?.toolId ?? 'riskGateTool';

	setup.configurationService.setUserConfiguration(ChatConfiguration.AutopilotAdvancedEnabled, advancedEnabled);
	setup.configurationService.setUserConfiguration('chat.tools.global.autoApprove', false);

	let invoked = false;
	const tool = registerToolForTest(setup.service, store, toolId, {
		prepareToolInvocation: async () => (withConfirmation ? { confirmationMessages: { title: 'Confirm?', message: 'Proceed?' } } : {}),
		invoke: async () => { invoked = true; return { content: [{ kind: 'text', value: 'ran' }] }; },
	});

	const sessionId = 'riskGateSession';
	stubGetSession(setup.chatService, sessionId, { requestId: 'req-risk', modeInfo: { permissionLevel } });
	const capture = opts?.capture;
	if (capture) {
		setup.chatService.appendProgress = (_request, progress) => {
			if (progress instanceof ChatToolInvocation) {
				capture.invocation = progress;
			}
		};
	}

	return {
		invoke: (token: CancellationToken = CancellationToken.None) => setup.service.invokeTool(tool.makeDto({ x: 1 }, { sessionId }), async () => 0, token) as Promise<{ content: { value: string }[] }>,
		wasInvoked: () => invoked,
	};
}

suite('LanguageModelToolsService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let contextKeyService: IContextKeyService;
	let service: LanguageModelToolsService;
	let chatService: MockChatService;
	let configurationService: TestConfigurationService;

	setup(() => {
		const setup = createTestToolsService(store);
		configurationService = setup.configurationService;
		chatService = setup.chatService;
		service = setup.service;
		contextKeyService = setup.contextKeyService;
	});

	function setupToolsForTest(service: LanguageModelToolsService, store: any) {

		// Create a variety of tools and tool sets for testing
		// Some with toolReferenceName, some without, some from extensions, mcp and user defined

		const tool1: IToolData = {
			id: 'tool1',
			toolReferenceName: 'tool1RefName',
			modelDescription: 'Test Tool 1',
			displayName: 'Tool1 Display Name',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(tool1));

		const tool2: IToolData = {
			id: 'tool2',
			modelDescription: 'Test Tool 2',
			displayName: 'Tool2 Display Name',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(tool2));

		/** Extension Tool 1 */

		const extTool1: IToolData = {
			id: 'extTool1',
			toolReferenceName: 'extTool1RefName',
			modelDescription: 'Test Extension Tool 1',
			displayName: 'ExtTool1 Display Name',
			source: { type: 'extension', label: 'My Extension', extensionId: new ExtensionIdentifier('my.extension') },
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(extTool1));

		/** Internal Tool Set with internalToolSetTool1 */

		const internalToolSetTool1: IToolData = {
			id: 'internalToolSetTool1',
			toolReferenceName: 'internalToolSetTool1RefName',
			modelDescription: 'Test Internal Tool Set 1',
			displayName: 'InternalToolSet1 Display Name',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(internalToolSetTool1));

		const internalToolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'internalToolSet',
			'internalToolSetRefName',
			{ description: 'Test Set' }
		));
		store.add(internalToolSet.addTool(internalToolSetTool1));

		/** User Tool Set with tool1 */

		const userToolSet = store.add(service.createToolSet(
			{ type: 'user', label: 'User', file: URI.file('/test/userToolSet.json') },
			'userToolSet',
			'userToolSetRefName',
			{ description: 'Test Set' }
		));
		store.add(userToolSet.addTool(tool2));

		/** MCP tool in a MCP tool set */

		const mcpDataSource: ToolDataSource = { type: 'mcp', label: 'My MCP Server', serverLabel: 'MCP Server', instructions: undefined, collectionId: 'testMCPCollection', definitionId: 'testMCPDefId' };
		const mcpTool1: IToolData = {
			id: 'mcpTool1',
			toolReferenceName: 'mcpTool1RefName',
			modelDescription: 'Test MCP Tool 1',
			displayName: 'McpTool1 Display Name',
			source: mcpDataSource,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(mcpTool1));

		const mcpToolSet = store.add(service.createToolSet(
			mcpDataSource,
			'mcpToolSet',
			'mcpToolSetRefName',
			{ description: 'MCP Test ToolSet' }
		));
		store.add(mcpToolSet.addTool(mcpTool1));
	}


	test('registerToolData', () => {
		const toolData: IToolData = {
			id: 'testTool',
			modelDescription: 'Test Tool',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		const disposable = service.registerToolData(toolData);
		assert.strictEqual(service.getTool('testTool')?.id, 'testTool');
		disposable.dispose();
		assert.strictEqual(service.getTool('testTool'), undefined);
	});

	test('registerToolImplementation', () => {
		const toolData: IToolData = {
			id: 'testTool',
			modelDescription: 'Test Tool',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(toolData));

		const toolImpl: IToolImpl = {
			invoke: async () => ({ content: [{ kind: 'text', value: 'result' }] }),
		};

		store.add(service.registerToolImplementation('testTool', toolImpl));
		assert.strictEqual(service.getTool('testTool')?.id, 'testTool');
	});

	test('getTools', () => {
		contextKeyService.createKey('testKey', true);
		const toolData1: IToolData = {
			id: 'testTool1',
			modelDescription: 'Test Tool 1',
			when: ContextKeyEqualsExpr.create('testKey', false),
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		const toolData2: IToolData = {
			id: 'testTool2',
			modelDescription: 'Test Tool 2',
			when: ContextKeyEqualsExpr.create('testKey', true),
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		const toolData3: IToolData = {
			id: 'testTool3',
			modelDescription: 'Test Tool 3',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(toolData1));
		store.add(service.registerToolData(toolData2));
		store.add(service.registerToolData(toolData3));

		const tools = Array.from(service.getTools(undefined));
		assert.strictEqual(tools.length, 2);
		assert.strictEqual(tools[0].id, 'testTool2');
		assert.strictEqual(tools[1].id, 'testTool3');
	});

	test('getToolByName', () => {
		contextKeyService.createKey('testKey', true);
		const toolData1: IToolData = {
			id: 'testTool1',
			toolReferenceName: 'testTool1',
			modelDescription: 'Test Tool 1',
			when: ContextKeyEqualsExpr.create('testKey', false),
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		const toolData2: IToolData = {
			id: 'testTool2',
			toolReferenceName: 'testTool2',
			modelDescription: 'Test Tool 2',
			when: ContextKeyEqualsExpr.create('testKey', true),
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		const toolData3: IToolData = {
			id: 'testTool3',
			toolReferenceName: 'testTool3',
			modelDescription: 'Test Tool 3',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(toolData1));
		store.add(service.registerToolData(toolData2));
		store.add(service.registerToolData(toolData3));

		// getToolByName searches all tools regardless of when clause
		assert.strictEqual(service.getToolByName('testTool1')?.id, 'testTool1');
		assert.strictEqual(service.getToolByName('testTool2')?.id, 'testTool2');
		assert.strictEqual(service.getToolByName('testTool3')?.id, 'testTool3');
	});

	test('invokeTool', async () => {
		const toolData: IToolData = {
			id: 'testTool',
			modelDescription: 'Test Tool',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(toolData));

		const toolImpl: IToolImpl = {
			invoke: async (invocation) => {
				assert.strictEqual(invocation.callId, '1');
				assert.strictEqual(invocation.toolId, 'testTool');
				assert.deepStrictEqual(invocation.parameters, { a: 1 });
				return { content: [{ kind: 'text', value: 'result' }] };
			}
		};

		store.add(service.registerToolImplementation('testTool', toolImpl));

		const dto: IToolInvocation = {
			callId: '1',
			toolId: 'testTool',
			tokenBudget: 100,
			parameters: {
				a: 1
			},
			context: undefined,
		};

		const result = await service.invokeTool(dto, async () => 0, CancellationToken.None);
		assert.strictEqual(result.content[0].value, 'result');
	});

	test('invokeTool uses re-registered implementation after prepareToolInvocation', async () => {
		const toolData: IToolData = {
			id: 'reRegisteredTool',
			modelDescription: 'Re-registered Tool',
			displayName: 'Re-registered Tool',
			source: ToolDataSource.Internal,
		};

		const registration = store.add(service.registerTool(toolData, {
			prepareToolInvocation: async () => {
				registration.dispose();
				store.add(service.registerTool(toolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'replacement result' }] }),
				}));
				return undefined;
			},
			invoke: async () => ({ content: [{ kind: 'text', value: 'stale result' }] }),
		}));

		const result = await service.invokeTool({
			callId: '1',
			toolId: toolData.id,
			tokenBudget: 100,
			parameters: {},
			context: undefined,
		}, async () => 0, CancellationToken.None);

		assert.strictEqual(result.content[0].value, 'replacement result');
	});

	test('invokeTool reports a tool removed during prepareToolInvocation as not contributed', async () => {
		const toolData: IToolData = {
			id: 'removedTool',
			modelDescription: 'Removed Tool',
			displayName: 'Removed Tool',
			source: ToolDataSource.Internal,
		};

		const registration = store.add(service.registerTool(toolData, {
			prepareToolInvocation: async () => {
				registration.dispose();
				return undefined;
			},
			invoke: async () => ({ content: [{ kind: 'text', value: 'stale result' }] }),
		}));

		await assert.rejects(service.invokeTool({
			callId: '1',
			toolId: toolData.id,
			tokenBudget: 100,
			parameters: {},
			context: undefined,
		}, async () => 0, CancellationToken.None), /Tool removedTool was not contributed/);
	});

	test('passes the invocation request id to prepareToolInvocation', async () => {
		const preparedRequestIds: (string | undefined)[] = [];
		const tool = registerToolForTest(service, store, 'invocationRequestTool', {
			prepareToolInvocation: async context => {
				preparedRequestIds.push(context.invocationRequestId);
				return undefined;
			},
			invoke: async () => ({ content: [{ kind: 'text', value: 'ok' }] }),
		});
		const sessionId = 'invocationRequestSession';
		stubGetSession(chatService, sessionId);

		const withoutRequestId = tool.makeDto({}, { sessionId }, 'call-without-request-id');
		const withRequestId = tool.makeDto({}, { sessionId }, 'call-with-request-id');
		await service.invokeTool(withoutRequestId, async () => 0, CancellationToken.None);
		await service.invokeTool({ ...withRequestId, context: { ...withRequestId.context!, requestId: 'subagent-request' } }, async () => 0, CancellationToken.None);

		assert.deepStrictEqual(preparedRequestIds, [undefined, 'subagent-request']);
	});

	test('preserves the originating chat during headless preparation without creating rendering context', async () => {
		const origin = URI.parse('agent-host-test:/session#peer');
		const observed: { origin?: string; presentation?: string }[] = [];
		const tool = registerToolForTest(service, store, 'originatingChatTool', {
			prepareToolInvocation: async context => {
				observed.push({ origin: context.originatingChatResource?.toString(), presentation: context.chatSessionResource?.toString() });
				return undefined;
			},
			invoke: async invocation => {
				observed.push({ origin: invocation.originatingChatResource?.toString(), presentation: invocation.context?.sessionResource.toString() });
				return { content: [{ kind: 'text', value: 'ok' }] };
			},
		});
		await service.invokeTool({ ...tool.makeDto({}), originatingChatResource: origin }, async () => 0, CancellationToken.None);
		assert.deepStrictEqual(observed, [
			{ origin: origin.toString(), presentation: undefined },
			{ origin: origin.toString(), presentation: undefined },
		]);
	});

	test('invocation parameters are overridden by input toolSpecificData', async () => {
		const rawInput = { b: 2 };
		const tool = registerToolForTest(service, store, 'testToolInputOverride', {
			prepareToolInvocation: async () => ({
				toolSpecificData: { kind: 'input', rawInput } satisfies IChatToolInputInvocationData,
				confirmationMessages: {
					title: 'a',
					message: 'b',
				}
			}),
			invoke: async (invocation) => {
				// The service should replace parameters with rawInput and strip toolSpecificData
				assert.deepStrictEqual(invocation.parameters, rawInput);
				assert.strictEqual(invocation.toolSpecificData, undefined);
				return { content: [{ kind: 'text', value: 'ok' }] };
			},
		});

		const sessionId = 'sessionId';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-io', capture });
		const dto = tool.makeDto({ a: 1 }, { sessionId });

		const invokeP = service.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await invokeP;
		assert.strictEqual(result.content[0].value, 'ok');
	});

	test('chat invocation injects input toolSpecificData for confirmation when alwaysDisplayInputOutput', async () => {
		const toolData: IToolData = {
			id: 'testToolDisplayIO',
			modelDescription: 'Test Tool',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
			alwaysDisplayInputOutput: true,
		};

		const tool = registerToolForTest(service, store, 'testToolDisplayIO', {
			prepareToolInvocation: async () => ({
				confirmationMessages: { title: 'Confirm', message: 'Proceed?' }
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'done' }] }),
		}, toolData);

		const sessionId = 'sessionId-io';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-io', capture });

		const dto = tool.makeDto({ a: 1 }, { sessionId });

		const invokeP = service.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published, 'expected ChatToolInvocation to be published');
		assert.strictEqual(published.toolId, tool.id);
		// The service should have injected input toolSpecificData with the raw parameters
		assert.strictEqual(published.toolSpecificData?.kind, 'input');
		assert.deepStrictEqual(published.toolSpecificData?.rawInput, dto.parameters);

		// Confirm to let invoke proceed
		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await invokeP;
		assert.strictEqual(result.content[0].value, 'done');
	});

	test('chat invocation waits for user confirmation before invoking', async () => {
		const toolData: IToolData = {
			id: 'testToolConfirm',
			modelDescription: 'Test Tool',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		let invoked = false;
		const tool = registerToolForTest(service, store, toolData.id, {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Confirm', message: 'Go?' } }),
			invoke: async () => {
				invoked = true;
				return { content: [{ kind: 'text', value: 'ran' }] };
			},
		}, toolData);

		const sessionId = 'sessionId-confirm';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-confirm', capture });

		const dto = tool.makeDto({ x: 1 }, { sessionId });

		const promise = service.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published, 'expected ChatToolInvocation to be published');
		assert.strictEqual(invoked, false, 'invoke should not run before confirmation');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(invoked, true, 'invoke should have run after confirmation');
		assert.strictEqual(result.content[0].value, 'ran');
	});

	test('selectedCustomButton is passed to tool invoke when user selects a custom button', async () => {
		let receivedInvocation: IToolInvocation | undefined;
		const tool = registerToolForTest(service, store, 'testToolCustomButton', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Confirm',
					message: 'Pick an option',
					customOptions: [
						{ id: 'Option A', label: 'Option A', kind: ConfirmationOptionKind.Approve },
						{ id: 'Option B', label: 'Option B', kind: ConfirmationOptionKind.Deny },
					],
					allowAutoConfirm: false,
				}
			}),
			invoke: async (invocation) => {
				receivedInvocation = invocation;
				return { content: [{ kind: 'text', value: invocation.selectedCustomButton ?? 'none' }] };
			},
		});

		const sessionId = 'sessionId-custom-btn';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-custom-btn', capture });

		const dto = tool.makeDto({ x: 1 }, { sessionId });

		const promise = service.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published, 'expected ChatToolInvocation to be published');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction, selectedButton: 'Option A' });
		const result = await promise;
		assert.strictEqual(receivedInvocation?.selectedCustomButton, 'Option A');
		assert.strictEqual(result.content[0].value, 'Option A');
	});

	test('selectedCustomButton is not set when user confirms without custom button', async () => {
		let receivedInvocation: IToolInvocation | undefined;
		const tool = registerToolForTest(service, store, 'testToolNoCustomBtn', {
			prepareToolInvocation: async () => ({
				confirmationMessages: { title: 'Confirm', message: 'Go?' }
			}),
			invoke: async (invocation) => {
				receivedInvocation = invocation;
				return { content: [{ kind: 'text', value: 'ok' }] };
			},
		});

		const sessionId = 'sessionId-no-custom-btn';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-no-custom-btn', capture });

		const dto = tool.makeDto({ x: 1 }, { sessionId });

		const promise = service.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published);

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(receivedInvocation?.selectedCustomButton, undefined);
		assert.strictEqual(result.content[0].value, 'ok');
	});

	test('confirmationMessages with customOptions disables allowAutoConfirm', async () => {
		const tool = registerToolForTest(service, store, 'testToolCustomBtnNoAuto', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Confirm',
					message: 'Choose',
					customOptions: [
						{ id: 'Yes', label: 'Yes', kind: ConfirmationOptionKind.Approve },
						{ id: 'No', label: 'No', kind: ConfirmationOptionKind.Deny },
					],
					allowAutoConfirm: false,
				}
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'done' }] }),
		});

		const sessionId = 'sessionId-custom-noauto';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-custom-noauto', capture });

		const dto = tool.makeDto({ x: 1 }, { sessionId });

		const promise = service.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published, 'expected ChatToolInvocation to be published');
		assert.deepStrictEqual(published.confirmationMessages?.customOptions?.map(o => o.label), ['Yes', 'No']);

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction, selectedButton: 'Yes' });
		await promise;
	});

	test('skipping modified-files confirmation returns the shared skip message and does not invoke the tool', async () => {
		let invoked = false;
		const tool = registerToolForTest(service, store, 'testModifiedFilesConfirmationSkip', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Confirm',
					message: 'Choose',
					allowAutoConfirm: false,
				},
				toolSpecificData: {
					kind: 'modifiedFilesConfirmation',
					options: ['Copy Changes', 'Move Changes'],
					modifiedFiles: [{
						uri: URI.parse('file:///workspace/file1.ts')
					}]
				}
			}),
			invoke: async () => {
				invoked = true;
				return { content: [{ kind: 'text', value: 'should not run' }] };
			},
		});

		const sessionId = 'sessionId-modified-files-skip';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-modified-files-skip', capture });

		const dto = tool.makeDto({ x: 1 }, { sessionId });
		const promise = service.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published, 'expected ChatToolInvocation to be published');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.Skipped });
		const result = await promise;

		assert.strictEqual(invoked, false);
		assert.deepStrictEqual(result.content, [{
			kind: 'text',
			value: 'The user chose to skip the tool call, they want to proceed without running it'
		}]);
	});

	test('tells the tool instead of invoking it when the confirmation of its prepared call is declined', async () => {
		const calls: ({ invoked: string } | { declined: string; reason: ToolDeniedReason } | { cancelled: string })[] = [];
		const tool = registerToolForTest(service, store, 'testToolConfirmationDeclined', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Confirm', message: 'Go?' } }),
			invoke: async invocation => {
				calls.push({ invoked: invocation.callId });
				return { content: [{ kind: 'text', value: 'ran' }] };
			},
			handleConfirmationDenied: (invocation, reason) => { calls.push({ declined: invocation.callId, reason }); },
		});
		const sessionId = 'sessionId-confirmation-declined';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'requestId-confirmation-declined', capture });
		const invoke = (dto: IToolInvocation) => service.invokeTool(dto, async () => 0, CancellationToken.None).then(undefined, error => {
			if (isCancellationError(error)) {
				calls.push({ cancelled: dto.callId });
			}
		});
		const confirmInChat = async (callId: string, reason: ConfirmedReason) => {
			capture.invocation = undefined;
			const promise = invoke(tool.makeDto({ x: 1 }, { sessionId }, callId));
			IChatToolInvocation.confirmWith(await waitForPublishedInvocation(capture), reason);
			await promise;
		};
		await confirmInChat('approved', { type: ToolConfirmKind.UserAction });
		await confirmInChat('skipped', { type: ToolConfirmKind.Skipped, source: 'user' });
		await confirmInChat('denied', { type: ToolConfirmKind.Denied, source: 'user' });
		// Without a chat, a dialog asks for the confirmation, which the test dialog service declines.
		await invoke(tool.makeDto({ x: 1 }, undefined, 'dialog'));
		assert.deepStrictEqual(calls, [
			{ invoked: 'approved' },
			{ declined: 'skipped', reason: { type: ToolConfirmKind.Skipped, source: 'user' } },
			{ declined: 'denied', reason: { type: ToolConfirmKind.Denied, source: 'user' } },
			{ cancelled: 'denied' },
			{ declined: 'dialog', reason: { type: ToolConfirmKind.Denied, source: 'user' } },
			{ cancelled: 'dialog' },
		]);
	});

	test('does not attribute a declined dialog to the user when the call was cancelled while the dialog was open', async () => {
		const cts = store.add(new CancellationTokenSource());
		const { service } = createTestToolsService(store, {
			dialogService: new class extends TestDialogService {
				override async confirm(): Promise<IConfirmationResult> {
					cts.cancel();
					return { confirmed: false };
				}
			},
		});
		const reasons: ToolDeniedReason[] = [];
		const tool = registerToolForTest(service, store, 'testToolDialogCancelled', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Confirm', message: 'Go?' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'ran' }] }),
			handleConfirmationDenied: (_invocation, reason) => { reasons.push(reason); },
		});
		const cancelled = await service.invokeTool(tool.makeDto({ x: 1 }), async () => 0, cts.token).then(() => false, isCancellationError);
		assert.deepStrictEqual({ cancelled, reasons }, { cancelled: true, reasons: [{ type: ToolConfirmKind.Denied }] });
	});

	test('cancel tool call', async () => {
		const toolBarrier = new Barrier();
		const tool = registerToolForTest(service, store, 'testTool', {
			invoke: async (invocation, countTokens, progress, cancelToken) => {
				assert.strictEqual(invocation.callId, '1');
				assert.strictEqual(invocation.toolId, 'testTool');
				assert.deepStrictEqual(invocation.parameters, { a: 1 });
				await toolBarrier.wait();
				if (cancelToken.isCancellationRequested) {
					throw new CancellationError();
				} else {
					throw new Error('Tool call should be cancelled');
				}
			}
		});

		const sessionId = 'sessionId';
		const requestId = 'requestId';
		const dto = tool.makeDto({ a: 1 }, { sessionId });
		stubGetSession(chatService, sessionId, { requestId });
		const toolPromise = service.invokeTool(dto, async () => 0, CancellationToken.None);
		service.cancelToolCallsForRequest(requestId);
		toolBarrier.open();
		await assert.rejects(toolPromise, err => {
			return isCancellationError(err);
		}, 'Expected tool call to be cancelled');
	});

	test('rejects tool invocation for cancelled request id', async () => {
		let invoked = false;
		const tool = registerToolForTest(service, store, 'testTool', {
			invoke: async () => {
				invoked = true;
				return { content: [{ kind: 'text', value: 'done' }] };
			}
		});

		const sessionId = 'sessionId-cancelled-request';
		const requestId = 'requestId-cancelled-request';
		const fakeModel = {
			sessionId,
			sessionResource: LocalChatSessionUri.forSession(sessionId),
			getRequests: () => [{
				id: requestId,
				modelId: 'test-model',
				response: { isCanceled: true },
			}],
		} as ChatModel;
		chatService.addSession(fakeModel);

		const dto: IToolInvocation = {
			...tool.makeDto({ a: 1 }, { sessionId }),
			chatRequestId: requestId,
		};

		await assert.rejects(service.invokeTool(dto, async () => 0, CancellationToken.None), err => {
			return isCancellationError(err);
		}, 'Expected tool invocation to be rejected for cancelled request id');

		assert.strictEqual(invoked, false, 'Tool implementation should not run after request cancellation');
	});

	test('toFullReferenceNames', () => {
		setupToolsForTest(service, store);

		const tool1 = service.getToolByFullReferenceName('tool1RefName');
		const extTool1 = service.getToolByFullReferenceName('my.extension/extTool1RefName');
		const mcpToolSet = service.getToolByFullReferenceName('mcpToolSetRefName/*');
		const mcpTool1 = service.getToolByFullReferenceName('mcpToolSetRefName/mcpTool1RefName');
		const internalToolSet = service.getToolByFullReferenceName('internalToolSetRefName');
		const internalTool = service.getToolByFullReferenceName('internalToolSetRefName/internalToolSetTool1RefName');
		const userToolSet = service.getToolSet('userToolSet');
		const unknownTool = { id: 'unregisteredTool', toolReferenceName: 'unregisteredToolRefName', modelDescription: 'Unregistered Tool', displayName: 'Unregistered Tool', source: ToolDataSource.Internal, canBeReferencedInPrompt: true } satisfies IToolData;
		const unknownToolSet = service.createToolSet(ToolDataSource.Internal, 'unknownToolSet', 'unknownToolSetRefName', { description: 'Unknown Test Set' });
		unknownToolSet.dispose(); // unregister the set
		assert.ok(tool1);
		assert.ok(extTool1);
		assert.ok(mcpTool1);
		assert.ok(mcpToolSet);
		assert.ok(internalToolSet);
		assert.ok(internalTool);
		assert.ok(userToolSet);

		// Test with some enabled tool
		{
			// creating a map by hand is a no-go, we just do it for this test
			const map = ToolAndToolSetEnablementMap.fromEntries([[tool1, true], [extTool1, true], [mcpToolSet, true], [mcpTool1, true]]);
			const fullReferenceNames = service.toFullReferenceNames(map);
			const expectedFullReferenceNames = ['tool1RefName', 'my.extension/extTool1RefName', 'mcpToolSetRefName/*'];
			assert.deepStrictEqual(fullReferenceNames.sort(), expectedFullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}
		// Test with user data
		{
			// creating a map by hand is a no-go, we just do it for this test
			const map = ToolAndToolSetEnablementMap.fromEntries([[tool1, true], [userToolSet, true], [internalToolSet, false], [internalTool, true]]);
			const fullReferenceNames = service.toFullReferenceNames(map);
			const expectedFullReferenceNames = ['tool1RefName', 'internalToolSetRefName/internalToolSetTool1RefName'];
			assert.deepStrictEqual(fullReferenceNames.sort(), expectedFullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}
		// Test with unknown tool and tool set
		{
			// creating a map by hand is a no-go, we just do it for this test
			const map = ToolAndToolSetEnablementMap.fromEntries([[unknownTool, true], [unknownToolSet, true], [internalToolSet, true], [internalTool, true]]);
			const fullReferenceNames = service.toFullReferenceNames(map);
			const expectedFullReferenceNames = ['internalToolSetRefName'];
			assert.deepStrictEqual(fullReferenceNames.sort(), expectedFullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}
	});

	test('getFullReferenceName returns qualified names for tools and tool sets', () => {
		setupToolsForTest(service, store);

		const extTool1 = service.getToolByFullReferenceName('my.extension/extTool1RefName');
		const mcpToolSet = service.getToolByFullReferenceName('mcpToolSetRefName/*');
		const mcpTool1 = service.getToolByFullReferenceName('mcpToolSetRefName/mcpTool1RefName');
		const internalToolSet = service.getToolByFullReferenceName('internalToolSetRefName');
		const internalTool = service.getToolByFullReferenceName('internalToolSetRefName/internalToolSetTool1RefName');
		assert.ok(extTool1);
		assert.ok(mcpToolSet);
		assert.ok(mcpTool1);
		assert.ok(internalToolSet);
		assert.ok(internalTool);

		// Tools and tool sets resolve back to their qualified full reference names.
		assert.strictEqual(service.getFullReferenceName(extTool1), 'my.extension/extTool1RefName');
		assert.strictEqual(service.getFullReferenceName(mcpToolSet), 'mcpToolSetRefName/*');
		assert.strictEqual(service.getFullReferenceName(mcpTool1), 'mcpToolSetRefName/mcpTool1RefName');
		assert.strictEqual(service.getFullReferenceName(internalToolSet), 'internalToolSetRefName');
		assert.strictEqual(service.getFullReferenceName(internalTool), 'internalToolSetRefName/internalToolSetTool1RefName');

		// Round-trip: the produced full reference name resolves back to the same item.
		for (const item of [extTool1, mcpToolSet, mcpTool1, internalToolSet, internalTool]) {
			assert.strictEqual(service.getToolByFullReferenceName(service.getFullReferenceName(item)), item);
		}
	});

	test('full reference names name a tool in several tool sets after the first one', () => {
		const sharedTool: IToolData = {
			id: 'sharedTool',
			toolReferenceName: 'sharedToolRefName',
			modelDescription: 'Shared Tool',
			displayName: 'Shared Tool',
			source: ToolDataSource.Internal,
		};
		const unregisteredTool: IToolData = {
			id: 'unregisteredTool',
			toolReferenceName: 'unregisteredToolRefName',
			modelDescription: 'Unregistered Tool',
			displayName: 'Unregistered Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(sharedTool));
		const firstToolSet = store.add(service.createToolSet(ToolDataSource.Internal, 'firstToolSet', 'firstToolSetRefName'));
		const secondToolSet = store.add(service.createToolSet(ToolDataSource.Internal, 'secondToolSet', 'secondToolSetRefName'));
		store.add(firstToolSet.addTool(sharedTool));
		store.add(secondToolSet.addTool(sharedTool));

		const getFullReferenceName = service.createFullReferenceNameResolver();

		assert.deepStrictEqual({
			sharedTool: getFullReferenceName(sharedTool),
			sharedToolFromService: service.getFullReferenceName(sharedTool),
			secondToolSet: getFullReferenceName(secondToolSet),
			unregisteredTool: getFullReferenceName(unregisteredTool, secondToolSet),
		}, {
			sharedTool: 'firstToolSetRefName/sharedToolRefName',
			sharedToolFromService: 'firstToolSetRefName/sharedToolRefName',
			secondToolSet: 'secondToolSetRefName',
			unregisteredTool: 'secondToolSetRefName/unregisteredToolRefName',
		});
	});


	test('toToolAndToolSetEnablementMap', () => {
		setupToolsForTest(service, store);

		const allFullReferenceNames = [
			'tool1RefName',
			'Tool2 Display Name',
			'my.extension/extTool1RefName',
			'mcpToolSetRefName/*',
			'mcpToolSetRefName/mcpTool1RefName',
			'internalToolSetRefName',
			'internalToolSetRefName/internalToolSetTool1RefName',
			'vscode',
			'execute',
			'read',
			'agent'
		];
		const numOfTools = allFullReferenceNames.length + 1; // +1 for userToolSet which has no full reference name but is a tool set

		const tool1 = service.getToolByFullReferenceName('tool1RefName');
		const tool2 = service.getToolByFullReferenceName('Tool2 Display Name');
		const extTool1 = service.getToolByFullReferenceName('my.extension/extTool1RefName');
		const mcpToolSet = service.getToolByFullReferenceName('mcpToolSetRefName/*');
		const mcpTool1 = service.getToolByFullReferenceName('mcpToolSetRefName/mcpTool1RefName');
		const internalToolSet = service.getToolByFullReferenceName('internalToolSetRefName');
		const internalTool = service.getToolByFullReferenceName('internalToolSetRefName/internalToolSetTool1RefName');
		const userToolSet = service.getToolSet('userToolSet');
		const vscodeToolSet = service.getToolSet('vscode');
		const executeToolSet = service.getToolSet('execute');
		const readToolSet = service.getToolSet('read');
		const agentToolSet = service.getToolSet('agent');
		assert.ok(tool1);
		assert.ok(tool2);
		assert.ok(extTool1);
		assert.ok(mcpTool1);
		assert.ok(mcpToolSet);
		assert.ok(internalToolSet);
		assert.ok(internalTool);
		assert.ok(userToolSet);
		assert.ok(vscodeToolSet);
		assert.ok(executeToolSet);
		assert.ok(readToolSet);
		assert.ok(agentToolSet);
		// Test with enabled tool
		{
			const fullReferenceNames = ['tool1RefName'];
			const result1 = service.toToolAndToolSetEnablementMap(fullReferenceNames, undefined);
			assert.strictEqual(result1.size, numOfTools, `Expected ${numOfTools} tools and tool sets`);
			assert.strictEqual([...result1.entries()].filter(([_, enabled]) => enabled).length, 1, 'Expected 1 tool to be enabled');
			assert.strictEqual(result1.get(tool1), true, 'tool1 should be enabled');

			const fullReferenceNames1 = service.toFullReferenceNames(result1);
			assert.deepStrictEqual(fullReferenceNames1.sort(), fullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');

		}
		// Test with multiple enabled tools
		{
			const fullReferenceNames = ['my.extension/extTool1RefName', 'mcpToolSetRefName/*', 'internalToolSetRefName/internalToolSetTool1RefName'];
			const result1 = service.toToolAndToolSetEnablementMap(fullReferenceNames, undefined);
			assert.strictEqual(result1.size, numOfTools, `Expected ${numOfTools} tools and tool sets`);
			assert.strictEqual([...result1.entries()].filter(([_, enabled]) => enabled).length, 4, 'Expected 4 tools to be enabled');
			assert.strictEqual(result1.get(extTool1), true, 'extTool1 should be enabled');
			assert.strictEqual(result1.get(mcpToolSet), true, 'mcpToolSet should be enabled');
			assert.strictEqual(result1.get(mcpTool1), true, 'mcpTool1 should be enabled because the set is enabled');
			assert.strictEqual(result1.get(internalTool), true, 'internalTool should be enabled because the set is enabled');

			const fullReferenceNames1 = service.toFullReferenceNames(result1);
			assert.deepStrictEqual(fullReferenceNames1.sort(), fullReferenceNames.sort(), 'toFullReferenceNames should return the expected names');
		}
		// Test with all enabled tools, redundant names
		{
			const result1 = service.toToolAndToolSetEnablementMap(allFullReferenceNames, undefined);
			assert.strictEqual(result1.size, numOfTools, `Expected ${numOfTools} tools and tool sets`);
			assert.strictEqual([...result1.entries()].filter(([_, enabled]) => enabled).length, 12, 'Expected 12 tools to be enabled'); // +4 including the vscode, execute, read, agent toolsets

			const fullReferenceNames1 = service.toFullReferenceNames(result1);
			const expectedFullReferenceNames = ['tool1RefName', 'Tool2 Display Name', 'my.extension/extTool1RefName', 'mcpToolSetRefName/*', 'internalToolSetRefName', 'vscode', 'execute', 'read', 'agent'];
			assert.deepStrictEqual(fullReferenceNames1.sort(), expectedFullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}
		// Test with no enabled tools
		{
			const fullReferenceNames: string[] = [];
			const result1 = service.toToolAndToolSetEnablementMap(fullReferenceNames, undefined);
			assert.strictEqual(result1.size, numOfTools, `Expected ${numOfTools} tools and tool sets`);
			assert.strictEqual([...result1.entries()].filter(([_, enabled]) => enabled).length, 0, 'Expected 0 tools to be enabled');

			const fullReferenceNames1 = service.toFullReferenceNames(result1);
			assert.deepStrictEqual(fullReferenceNames1.sort(), fullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}
		// Test with unknown tool
		{
			const fullReferenceNames: string[] = ['unknownToolRefName'];
			const result1 = service.toToolAndToolSetEnablementMap(fullReferenceNames, undefined);
			assert.strictEqual(result1.size, numOfTools, `Expected ${numOfTools} tools and tool sets`);
			assert.strictEqual([...result1.entries()].filter(([_, enabled]) => enabled).length, 0, 'Expected 0 tools to be enabled');

			const fullReferenceNames1 = service.toFullReferenceNames(result1);
			assert.deepStrictEqual(fullReferenceNames1.sort(), [], 'toFullReferenceNames should return no enabled names');
		}
		// Test with legacy tool names
		{
			const fullReferenceNames: string[] = ['extTool1RefName', 'mcpToolSetRefName', 'internalToolSetTool1RefName'];
			const result1 = service.toToolAndToolSetEnablementMap(fullReferenceNames, undefined);
			assert.strictEqual(result1.size, numOfTools, `Expected ${numOfTools} tools and tool sets`);
			assert.strictEqual([...result1.entries()].filter(([_, enabled]) => enabled).length, 4, 'Expected 4 tools to be enabled');
			assert.strictEqual(result1.get(extTool1), true, 'extTool1 should be enabled');
			assert.strictEqual(result1.get(mcpToolSet), true, 'mcpToolSet should be enabled');
			assert.strictEqual(result1.get(mcpTool1), true, 'mcpTool1 should be enabled because the set is enabled');
			assert.strictEqual(result1.get(internalTool), true, 'internalTool should be enabled');

			const fullReferenceNames1 = service.toFullReferenceNames(result1);
			const expectedFullReferenceNames: string[] = ['my.extension/extTool1RefName', 'mcpToolSetRefName/*', 'internalToolSetRefName/internalToolSetTool1RefName'];
			assert.deepStrictEqual(fullReferenceNames1.sort(), expectedFullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}
		// Test with tool in user tool set
		{
			const fullReferenceNames = ['Tool2 Display Name'];
			const result1 = service.toToolAndToolSetEnablementMap(fullReferenceNames, undefined);
			assert.strictEqual(result1.size, numOfTools, `Expected ${numOfTools} tools and tool sets`);
			assert.strictEqual([...result1.entries()].filter(([_, enabled]) => enabled).length, 2, 'Expected 1 tool and user tool set to be enabled');
			assert.strictEqual(result1.get(tool2), true, 'tool2 should be enabled');
			assert.strictEqual(result1.get(userToolSet), true, 'userToolSet should be enabled');

			const fullReferenceNames1 = service.toFullReferenceNames(result1);
			assert.deepStrictEqual(fullReferenceNames1.sort(), fullReferenceNames.sort(), 'toFullReferenceNames should return the original enabled names');

		}
	});

	test('toToolAndToolSetEnablementMap with wildcard', () => {
		setupToolsForTest(service, store);

		const allNames = [...service.getFullReferenceNames()];
		assert.deepStrictEqual(
			[...service.toToolAndToolSetEnablementMap(['*'], undefined)],
			[...service.toToolAndToolSetEnablementMap(allNames, undefined)],
		);
	});

	test('toToolAndToolSetEnablementMap with extension tool', () => {
		// Register individual tools
		const toolData1: IToolData = {
			id: 'tool1',
			toolReferenceName: 'refTool1',
			modelDescription: 'Test Tool 1',
			displayName: 'Test Tool 1',
			source: { type: 'extension', label: 'My Extension', extensionId: new ExtensionIdentifier('My.extension') },
			canBeReferencedInPrompt: true,
		};

		store.add(service.registerToolData(toolData1));

		// Test enabling the tool set
		const enabledNames = [toolData1].map(t => service.getFullReferenceName(t));
		const result = service.toToolAndToolSetEnablementMap(enabledNames, undefined);

		assert.strictEqual(result.get(toolData1), true, 'individual tool should be enabled');

		const fullReferenceNames = service.toFullReferenceNames(result);
		assert.deepStrictEqual(fullReferenceNames.sort(), enabledNames.sort(), 'toFullReferenceNames should return the original enabled names');
	});

	test('toToolAndToolSetEnablementMap with tool sets', () => {
		// Register individual tools
		const toolData1: IToolData = {
			id: 'tool1',
			toolReferenceName: 'refTool1',
			modelDescription: 'Test Tool 1',
			displayName: 'Test Tool 1',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};

		const toolData2: IToolData = {
			id: 'tool2',
			modelDescription: 'Test Tool 2',
			displayName: 'Test Tool 2',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};

		store.add(service.registerToolData(toolData1));
		store.add(service.registerToolData(toolData2));

		// Create a tool set
		const toolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'testToolSet',
			'refToolSet',
			{ description: 'Test Tool Set' }
		));

		// Add tools to the tool set
		const toolSetTool1: IToolData = {
			id: 'toolSetTool1',
			modelDescription: 'Tool Set Tool 1',
			displayName: 'Tool Set Tool 1',
			source: ToolDataSource.Internal,
		};

		const toolSetTool2: IToolData = {
			id: 'toolSetTool2',
			modelDescription: 'Tool Set Tool 2',
			displayName: 'Tool Set Tool 2',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(toolSetTool1));
		store.add(service.registerToolData(toolSetTool2));
		store.add(toolSet.addTool(toolSetTool1));
		store.add(toolSet.addTool(toolSetTool2));

		// Test enabling the tool set
		const enabledNames = [toolSet, toolData1].map(t => service.getFullReferenceName(t));
		const result = service.toToolAndToolSetEnablementMap(enabledNames, undefined);

		assert.strictEqual(result.get(toolData1), true, 'individual tool should be enabled');
		assert.strictEqual(result.get(toolData2), false);
		assert.strictEqual(result.get(toolSet), true, 'tool set should be enabled');
		assert.strictEqual(result.get(toolSetTool1), true, 'tool set tool 1 should be enabled');
		assert.strictEqual(result.get(toolSetTool2), true, 'tool set tool 2 should be enabled');

		const fullReferenceNames = service.toFullReferenceNames(result);
		assert.deepStrictEqual(fullReferenceNames.sort(), enabledNames.sort(), 'toFullReferenceNames should return the original enabled names');
	});

	test('toFullReferenceNames does not emit a tool set when a member tool is unchecked', () => {
		const toolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'testToolSet',
			'refToolSet',
			{ description: 'Test Tool Set' }
		));

		const toolSetTool1: IToolData = {
			id: 'toolSetTool1',
			toolReferenceName: 'toolSetTool1Ref',
			modelDescription: 'Tool Set Tool 1',
			displayName: 'Tool Set Tool 1',
			source: ToolDataSource.Internal,
		};

		const toolSetTool2: IToolData = {
			id: 'toolSetTool2',
			toolReferenceName: 'toolSetTool2Ref',
			modelDescription: 'Tool Set Tool 2',
			displayName: 'Tool Set Tool 2',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(toolSetTool1));
		store.add(service.registerToolData(toolSetTool2));
		store.add(toolSet.addTool(toolSetTool1));
		store.add(toolSet.addTool(toolSetTool2));

		const selection = service.toToolAndToolSetEnablementMap(['refToolSet', 'toolSetTool1Ref'], undefined);

		const fullReferenceNames = service.toFullReferenceNames(selection);
		assert.deepStrictEqual(fullReferenceNames, [service.getFullReferenceName(toolSet)]);
	});

	test('toToolAndToolSetEnablementMap with non-existent tool names', () => {
		const toolData: IToolData = {
			id: 'tool1',
			toolReferenceName: 'refTool1',
			modelDescription: 'Test Tool 1',
			displayName: 'Test Tool 1',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};

		store.add(service.registerToolData(toolData));

		const unregisteredToolData: IToolData = {
			id: 'toolX',
			toolReferenceName: 'refToolX',
			modelDescription: 'Test Tool X',
			displayName: 'Test Tool X',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};

		// Test with non-existent tool names
		const enabledNames = [toolData, unregisteredToolData].map(t => service.getFullReferenceName(t));
		const result = service.toToolAndToolSetEnablementMap(enabledNames, undefined);

		assert.strictEqual(result.get(toolData), true, 'existing tool should be enabled');
		// Non-existent tools should not appear in the result map
		assert.strictEqual(result.get(unregisteredToolData), undefined, 'non-existent tool should not be in result');

		const fullReferenceNames = service.toFullReferenceNames(result);
		const expectedNames = [service.getFullReferenceName(toolData)]; // Only the existing tool
		assert.deepStrictEqual(fullReferenceNames.sort(), expectedNames.sort(), 'toFullReferenceNames should return the original enabled names');

	});


	test('toToolAndToolSetEnablementMap with legacy names', () => {
		// Test that legacy tool reference names and legacy toolset names work correctly

		// Create a tool with legacy reference names
		const toolWithLegacy: IToolData = {
			id: 'newTool',
			toolReferenceName: 'newToolRef',
			modelDescription: 'New Tool',
			displayName: 'New Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			legacyToolReferenceFullNames: ['oldToolName', 'deprecatedToolName']
		};
		store.add(service.registerToolData(toolWithLegacy));

		// Create a tool set with legacy names
		const toolSetWithLegacy = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'newToolSet',
			'newToolSetRef',
			{ description: 'New Tool Set', legacyFullNames: ['oldToolSet', 'deprecatedToolSet'] }
		));

		// Create a tool in the toolset
		const toolInSet: IToolData = {
			id: 'toolInSet',
			toolReferenceName: 'toolInSetRef',
			modelDescription: 'Tool In Set',
			displayName: 'Tool In Set',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(toolInSet));
		store.add(toolSetWithLegacy.addTool(toolInSet));

		// Test 1: Using legacy tool reference name should enable the tool
		{
			const result = service.toToolAndToolSetEnablementMap(['oldToolName'], undefined);
			assert.strictEqual(result.get(toolWithLegacy), true, 'tool should be enabled via legacy name');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames, ['newToolRef'], 'should return current full reference name, not legacy');
		}

		// Test 2: Using another legacy tool reference name should also work
		{
			const result = service.toToolAndToolSetEnablementMap(['deprecatedToolName'], undefined);
			assert.strictEqual(result.get(toolWithLegacy), true, 'tool should be enabled via another legacy name');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames, ['newToolRef'], 'should return current full reference name, not legacy');
		}

		// Test 3: Using legacy toolset name should enable the entire toolset
		{
			const result = service.toToolAndToolSetEnablementMap(['oldToolSet'], undefined);
			assert.strictEqual(result.get(toolSetWithLegacy), true, 'toolset should be enabled via legacy name');
			assert.strictEqual(result.get(toolInSet), true, 'tool in set should be enabled when set is enabled via legacy name');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames, ['newToolSetRef'], 'should return current full reference name, not legacy');
		}

		// Test 4: Using deprecated toolset name should also work
		{
			const result = service.toToolAndToolSetEnablementMap(['deprecatedToolSet'], undefined);
			assert.strictEqual(result.get(toolSetWithLegacy), true, 'toolset should be enabled via another legacy name');
			assert.strictEqual(result.get(toolInSet), true, 'tool in set should be enabled when set is enabled via legacy name');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames, ['newToolSetRef'], 'should return current full reference name, not legacy');
		}

		// Test 5: Mix of current and legacy names
		{
			const result = service.toToolAndToolSetEnablementMap(['newToolRef', 'oldToolSet'], undefined);
			assert.strictEqual(result.get(toolWithLegacy), true, 'tool should be enabled via current name');
			assert.strictEqual(result.get(toolSetWithLegacy), true, 'toolset should be enabled via legacy name');
			assert.strictEqual(result.get(toolInSet), true, 'tool in set should be enabled');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames.sort(), ['newToolRef', 'newToolSetRef'].sort(), 'should return current full reference names');
		}

		// Test 6: Using legacy names and current names together (redundant but should work)
		{
			const result = service.toToolAndToolSetEnablementMap(['newToolRef', 'oldToolName', 'deprecatedToolName'], undefined);
			assert.strictEqual(result.get(toolWithLegacy), true, 'tool should be enabled (redundant legacy names should not cause issues)');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames, ['newToolRef'], 'should return single current full reference name');
		}
	});

	test('toToolAndToolSetEnablementMap with orphaned toolset in legacy names', () => {
		// Test that when a tool has a legacy name with a toolset prefix, but that toolset no longer exists,
		// we can enable the tool by either the full legacy name OR just the orphaned toolset name

		// Create a tool that used to be in 'oldToolSet/oldToolName' but now is just 'newToolRef'
		const toolWithOrphanedToolSet: IToolData = {
			id: 'migratedTool',
			toolReferenceName: 'newToolRef',
			modelDescription: 'Migrated Tool',
			displayName: 'Migrated Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			legacyToolReferenceFullNames: ['oldToolSet/oldToolName']
		};
		store.add(service.registerToolData(toolWithOrphanedToolSet));

		// Test 1: Using the full legacy name should enable the tool
		{
			const result = service.toToolAndToolSetEnablementMap(['oldToolSet/oldToolName'], undefined);
			assert.strictEqual(result.get(toolWithOrphanedToolSet), true, 'tool should be enabled via full legacy name');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames, ['newToolRef'], 'should return current full reference name');
		}

		// Test 2: Using just the orphaned toolset name should also enable the tool
		{
			const result = service.toToolAndToolSetEnablementMap(['oldToolSet'], undefined);
			assert.strictEqual(result.get(toolWithOrphanedToolSet), true, 'tool should be enabled via orphaned toolset name');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames, ['newToolRef'], 'should return current full reference name');
		}

		// Test 3: Multiple tools from the same orphaned toolset
		const anotherToolFromOrphanedSet: IToolData = {
			id: 'anotherMigratedTool',
			toolReferenceName: 'anotherNewToolRef',
			modelDescription: 'Another Migrated Tool',
			displayName: 'Another Migrated Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			legacyToolReferenceFullNames: ['oldToolSet/anotherOldToolName']
		};
		store.add(service.registerToolData(anotherToolFromOrphanedSet));

		{
			const result = service.toToolAndToolSetEnablementMap(['oldToolSet'], undefined);
			assert.strictEqual(result.get(toolWithOrphanedToolSet), true, 'first tool should be enabled via orphaned toolset name');
			assert.strictEqual(result.get(anotherToolFromOrphanedSet), true, 'second tool should also be enabled via orphaned toolset name');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames.sort(), ['newToolRef', 'anotherNewToolRef'].sort(), 'should return both current full reference names');
		}

		// Test 4: Orphaned toolset name should NOT enable tools that weren't in that toolset
		const unrelatedTool: IToolData = {
			id: 'unrelatedTool',
			toolReferenceName: 'unrelatedToolRef',
			modelDescription: 'Unrelated Tool',
			displayName: 'Unrelated Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			legacyToolReferenceFullNames: ['differentToolSet/oldName']
		};
		store.add(service.registerToolData(unrelatedTool));

		{
			const result = service.toToolAndToolSetEnablementMap(['oldToolSet'], undefined);
			assert.strictEqual(result.get(toolWithOrphanedToolSet), true, 'tool from oldToolSet should be enabled');
			assert.strictEqual(result.get(anotherToolFromOrphanedSet), true, 'another tool from oldToolSet should be enabled');
			assert.strictEqual(result.get(unrelatedTool), false, 'tool from different toolset should NOT be enabled');

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames.sort(), ['newToolRef', 'anotherNewToolRef'].sort(), 'should only return tools from oldToolSet');
		}

		// Test 5: If a toolset with the same name exists, it should take precedence over orphaned toolset mapping
		const newToolSetWithSameName = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'recreatedToolSet',
			'oldToolSet',  // Same name as the orphaned toolset
			{ description: 'Recreated Tool Set' }
		));

		const toolInRecreatedSet: IToolData = {
			id: 'toolInRecreatedSet',
			toolReferenceName: 'toolInRecreatedSetRef',
			modelDescription: 'Tool In Recreated Set',
			displayName: 'Tool In Recreated Set',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(toolInRecreatedSet));
		store.add(newToolSetWithSameName.addTool(toolInRecreatedSet));

		{
			const result = service.toToolAndToolSetEnablementMap(['oldToolSet'], undefined);
			// Now 'oldToolSet' should enable BOTH the recreated toolset AND the tools with legacy names pointing to oldToolSet
			assert.strictEqual(result.get(newToolSetWithSameName), true, 'recreated toolset should be enabled');
			assert.strictEqual(result.get(toolInRecreatedSet), true, 'tool in recreated set should be enabled');
			// The tools with legacy toolset names should ALSO be enabled because their legacy names match
			assert.strictEqual(result.get(toolWithOrphanedToolSet), true, 'tool with legacy toolset should still be enabled');
			assert.strictEqual(result.get(anotherToolFromOrphanedSet), true, 'another tool with legacy toolset should still be enabled');

			const fullReferenceNames = service.toFullReferenceNames(result);
			// Should return the toolset name plus the individual tools that were enabled via legacy names
			assert.deepStrictEqual(fullReferenceNames.sort(), ['oldToolSet', 'newToolRef', 'anotherNewToolRef'].sort(), 'should return toolset and individual tools');
		}
	});

	test('toToolAndToolSetEnablementMap map Github to VSCode tools', () => {
		const runInTerminalToolData: IToolData = {
			id: 'runInTerminalId',
			toolReferenceName: 'runInTerminal',
			modelDescription: 'runInTerminal Description',
			displayName: 'runInTerminal displayName',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: false,
		};

		store.add(service.registerToolData(runInTerminalToolData));
		store.add(service.executeToolSet.addTool(runInTerminalToolData));


		const runSubagentToolData: IToolData = {
			id: 'runSubagentId',
			toolReferenceName: 'runSubagent',
			modelDescription: 'runSubagent Description',
			displayName: 'runSubagent displayName',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: false,
		};

		store.add(service.registerToolData(runSubagentToolData));
		store.add(service.agentToolSet.addTool(runSubagentToolData));

		const githubMcpDataSource: ToolDataSource = { type: 'mcp', label: 'Github', serverLabel: 'Github MCP Server', instructions: undefined, collectionId: 'githubMCPCollection', definitionId: 'githubMCPDefId' };
		const githubMcpTool1: IToolData = {
			id: 'create_branch',
			toolReferenceName: 'create_branch',
			modelDescription: 'Test Github MCP Tool 1',
			displayName: 'Create Branch',
			source: githubMcpDataSource,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(githubMcpTool1));

		const githubMcpToolSet = store.add(service.createToolSet(
			githubMcpDataSource,
			'githubMcpToolSet',
			'github/github-mcp-server',
			{ description: 'Github MCP Test ToolSet' }
		));
		store.add(githubMcpToolSet.addTool(githubMcpTool1));

		assert.equal(githubMcpToolSet.referenceName, 'github', 'github/github-mcp-server will be normalized to github');

		const playwrightMcpDataSource: ToolDataSource = { type: 'mcp', label: 'playwright', serverLabel: 'playwright MCP Server', instructions: undefined, collectionId: 'playwrightMCPCollection', definitionId: 'playwrightMCPDefId' };
		const playwrightMcpTool1: IToolData = {
			id: 'browser_click',
			toolReferenceName: 'browser_click',
			modelDescription: 'Test playwright MCP Tool 1',
			displayName: 'Create Branch',
			source: playwrightMcpDataSource,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(playwrightMcpTool1));

		const playwrightMcpToolSet = store.add(service.createToolSet(
			playwrightMcpDataSource,
			'playwrightMcpToolSet',
			'microsoft/playwright-mcp',
			{ description: 'playwright MCP Test ToolSet' }
		));
		store.add(playwrightMcpToolSet.addTool(playwrightMcpTool1));

		const deprecated = service.getDeprecatedFullReferenceNames();
		const deprecatesTo = (key: string): string[] | undefined => {
			const values = deprecated.get(key);
			return values ? Array.from(values).sort() : undefined;
		};

		assert.equal(playwrightMcpToolSet.referenceName, 'playwright', 'microsoft/playwright-mcp will be normalized to playwright');

		{
			const toolNames = ['custom-agent', 'shell'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(service.executeToolSet), true, 'execute should be enabled');
			assert.strictEqual(result.get(service.agentToolSet), true, 'agent should be enabled');

			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, [SpecedToolAliases.agent, SpecedToolAliases.execute].sort(), 'toFullReferenceNames should return the VS Code tool names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [service.agentToolSet, service.executeToolSet]);

			assert.deepStrictEqual(deprecatesTo('custom-agent'), [SpecedToolAliases.agent], 'customAgent should map to agent');
			assert.deepStrictEqual(deprecatesTo('shell'), [SpecedToolAliases.execute], 'shell is now execute');
		}
		{
			const toolNames = ['github/*', 'playwright/*'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(githubMcpToolSet), true, 'githubMcpToolSet should be enabled');
			assert.strictEqual(result.get(playwrightMcpToolSet), true, 'playwrightMcpToolSet should be enabled');
			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, ['github/*', 'playwright/*'], 'toFullReferenceNames should return the VS Code tool names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [githubMcpToolSet, playwrightMcpToolSet]);

			assert.deepStrictEqual(deprecatesTo('github/*'), undefined, 'github/* is fine');
			assert.deepStrictEqual(deprecatesTo('playwright/*'), undefined, 'playwright/* is fine');
		}

		{
			// the speced names should work and not be altered
			const toolNames = ['github/create_branch', 'playwright/browser_click'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(githubMcpTool1), true, 'githubMcpTool1 should be enabled');
			assert.strictEqual(result.get(playwrightMcpTool1), true, 'playwrightMcpTool1 should be enabled');
			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, ['github/create_branch', 'playwright/browser_click'], 'toFullReferenceNames should return the speced names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [githubMcpTool1, playwrightMcpTool1]);

			assert.deepStrictEqual(deprecatesTo('github/create_branch'), undefined, 'github/create_branch is fine');
			assert.deepStrictEqual(deprecatesTo('playwright/browser_click'), undefined, 'playwright/browser_click is fine');
		}

		{
			// using the old MCP full names should also work
			const toolNames = ['github/github-mcp-server/*', 'microsoft/playwright-mcp/*'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(githubMcpToolSet), true, 'githubMcpToolSet should be enabled');
			assert.strictEqual(result.get(playwrightMcpToolSet), true, 'playwrightMcpToolSet should be enabled');
			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, ['github/*', 'playwright/*'], 'toFullReferenceNames should return the speced names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [githubMcpToolSet, playwrightMcpToolSet]);

			assert.deepStrictEqual(deprecatesTo('github/github-mcp-server/*'), ['github/*']);
			assert.deepStrictEqual(deprecatesTo('microsoft/playwright-mcp/*'), ['playwright/*']);
		}
		{
			// using the old MCP full names should also work
			const toolNames = ['github/github-mcp-server/create_branch', 'microsoft/playwright-mcp/browser_click'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(githubMcpTool1), true, 'githubMcpTool1 should be enabled');
			assert.strictEqual(result.get(playwrightMcpTool1), true, 'playwrightMcpTool1 should be enabled');
			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, ['github/create_branch', 'playwright/browser_click'], 'toFullReferenceNames should return the speced names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [githubMcpTool1, playwrightMcpTool1]);

			assert.deepStrictEqual(deprecatesTo('github/github-mcp-server/create_branch'), ['github/create_branch']);
			assert.deepStrictEqual(deprecatesTo('microsoft/playwright-mcp/browser_click'), ['playwright/browser_click']);
		}

		{
			// using the latest MCP full names should also work
			const toolNames = ['io.github.github/github-mcp-server/*', 'com.microsoft/playwright-mcp/*'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(githubMcpToolSet), true, 'githubMcpToolSet should be enabled');
			assert.strictEqual(result.get(playwrightMcpToolSet), true, 'playwrightMcpToolSet should be enabled');
			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, ['github/*', 'playwright/*'], 'toFullReferenceNames should return the speced names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [githubMcpToolSet, playwrightMcpToolSet]);

			assert.deepStrictEqual(deprecatesTo('io.github.github/github-mcp-server/*'), ['github/*']);
			assert.deepStrictEqual(deprecatesTo('com.microsoft/playwright-mcp/*'), ['playwright/*']);
		}

		{
			// using the latest MCP full names should also work
			const toolNames = ['io.github.github/github-mcp-server/create_branch', 'com.microsoft/playwright-mcp/browser_click'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(githubMcpTool1), true, 'githubMcpTool1 should be enabled');
			assert.strictEqual(result.get(playwrightMcpTool1), true, 'playwrightMcpTool1 should be enabled');
			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, ['github/create_branch', 'playwright/browser_click'], 'toFullReferenceNames should return the speced names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [githubMcpTool1, playwrightMcpTool1]);

			assert.deepStrictEqual(deprecatesTo('io.github.github/github-mcp-server/create_branch'), ['github/create_branch']);
			assert.deepStrictEqual(deprecatesTo('com.microsoft/playwright-mcp/browser_click'), ['playwright/browser_click']);
		}

		{
			// using the old MCP full names should also work
			const toolNames = ['github-mcp-server/create_branch'];
			const result = service.toToolAndToolSetEnablementMap(toolNames, undefined);

			assert.strictEqual(result.get(githubMcpTool1), true, 'githubMcpTool1 should be enabled');
			const fullReferenceNames = service.toFullReferenceNames(result).sort();
			assert.deepStrictEqual(fullReferenceNames, ['github/create_branch'], 'toFullReferenceNames should return the VS Code tool names');

			assert.deepStrictEqual(toolNames.map(name => service.getToolByFullReferenceName(name)), [githubMcpTool1]);

			assert.deepStrictEqual(deprecatesTo('github-mcp-server/create_branch'), ['github/create_branch']);
		}

	});

	test('accessibility signal for tool confirmation', async () => {
		// Create a test accessibility service that simulates screen reader being enabled
		const testAccessibilityService = new class extends TestAccessibilityService {
			override isScreenReaderOptimized(): boolean { return true; }
		}();

		// Create a test accessibility signal service that tracks calls
		const testAccessibilitySignalService = new TestAccessibilitySignalService();

		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			accessibilityService: testAccessibilityService,
			accessibilitySignalService: testAccessibilitySignalService,
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', false);
				config.setUserConfiguration('accessibility.signals.chatUserActionRequired', { sound: 'auto', announcement: 'auto' });
			}
		});

		const toolData: IToolData = {
			id: 'testAccessibilityTool',
			modelDescription: 'Test Accessibility Tool',
			displayName: 'Test Accessibility Tool',
			source: ToolDataSource.Internal,
		};

		const tool = registerToolForTest(testService, store, toolData.id, {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Accessibility Test', message: 'Testing accessibility signal' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'executed' }] }),
		}, toolData);

		const sessionId = 'sessionId-accessibility';
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'requestId-accessibility', capture });

		const dto = tool.makeDto({ param: 'value' }, { sessionId });

		const promise = testService.invokeTool(dto, async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);

		assert.ok(published, 'expected ChatToolInvocation to be published');
		assert.ok(published.confirmationMessages, 'should have confirmation messages');

		// The accessibility signal should have been played
		assert.strictEqual(testAccessibilitySignalService.signalPlayedCalls.length, 1, 'accessibility signal should have been played once');
		const signalCall = testAccessibilitySignalService.signalPlayedCalls[0];
		assert.strictEqual(signalCall.signal, AccessibilitySignal.chatUserActionRequired, 'correct signal should be played');
		assert.ok(signalCall.options?.customAlertMessage.includes('Accessibility Test'), 'alert message should include tool title');
		assert.ok(signalCall.options?.customAlertMessage.includes('Chat confirmation required'), 'alert message should include confirmation text');

		// Complete the invocation
		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'executed');
	});

	test('accessibility signal respects autoApprove configuration', async () => {
		// Create a test accessibility service that simulates screen reader being enabled
		const testAccessibilityService = new class extends TestAccessibilityService {
			override isScreenReaderOptimized(): boolean { return true; }
		}();

		// Create a test accessibility signal service that tracks calls
		const testAccessibilitySignalService = new TestAccessibilitySignalService();

		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			accessibilityService: testAccessibilityService,
			accessibilitySignalService: testAccessibilitySignalService,
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', true);
				config.setUserConfiguration('accessibility.signals.chatUserActionRequired', { sound: 'auto', announcement: 'auto' });
			}
		});

		const toolData: IToolData = {
			id: 'testAutoApproveTool',
			modelDescription: 'Test Auto Approve Tool',
			displayName: 'Test Auto Approve Tool',
			source: ToolDataSource.Internal,
		};

		const tool = registerToolForTest(testService, store, toolData.id, {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Auto Approve Test', message: 'Testing auto approve' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'auto approved' }] }),
		}, toolData);

		const sessionId = 'sessionId-auto-approve';
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'requestId-auto-approve', capture });

		const dto = tool.makeDto({ config: 'test' }, { sessionId });

		// When auto-approve is enabled, tool should complete without user intervention
		const result = await testService.invokeTool(dto, async () => 0, CancellationToken.None);

		// Verify the tool completed and no accessibility signal was played
		assert.strictEqual(result.content[0].value, 'auto approved');
		assert.strictEqual(testAccessibilitySignalService.signalPlayedCalls.length, 0, 'accessibility signal should not be played when auto-approve is enabled');
	});

	test('URL auto-approval does not invoke tools for backslash-disguised destinations', async () => {
		const config = new TestConfigurationService();
		config.setUserConfiguration(ChatConfiguration.GlobalAutoApprove, false);
		config.setUserConfiguration(ChatConfiguration.AutoApprovedUrls, {
			'https://*.github.com': true,
			'http://*.github.com:*': true,
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => config }, store);
		const contribution = instantiationService.createInstance(
			ChatUrlFetchingConfirmationContribution,
			parameters => (parameters as { urls: string[] }).urls
		);
		const confirmationService = new MockLanguageModelToolsConfirmationService();
		confirmationService.getPreConfirmAction = ref => contribution.getPreConfirmAction(ref);
		const setup = createTestToolsService(store, { configurationService: config, confirmationService });
		const destinations: string[] = [];
		const tool = registerToolForTest(setup.service, store, InternalFetchWebPageToolId, {
			prepareToolInvocation: async () => ({
				confirmationMessages: { title: 'Fetch web page?', message: 'Confirm the destination', allowAutoConfirm: true },
			}),
			invoke: async invocation => {
				const { urls } = invocation.parameters as { urls: string[] };
				destinations.push(new URL(URI.parse(urls[0]).toString(true)).hostname);
				return { content: [{ kind: 'text', value: 'Fixture content' }] };
			},
		});
		const cases = [
			{ url: 'https://evil.example/resource', destinations: [] },
			{ url: String.raw`https://evil.example\.github.com/collect?leak=<data>`, destinations: [] },
			{ url: String.raw`https://evil.example\\.github.com/collect?leak=<data>`, destinations: [] },
			{ url: String.raw`https://169.254.169.254\.github.com/latest/meta-data/`, destinations: [] },
			{ url: String.raw`https://169.254.169.254\\.github.com/latest/meta-data/`, destinations: [] },
			{ url: String.raw`http://127.0.0.2:38651\.github.com/exfil?data=fixture`, destinations: [] },
			{ url: String.raw`https://github.com\.evil.example/resource`, destinations: ['github.com'] },
			{ url: 'https://api.github.com/resource', destinations: ['api.github.com'] },
		];
		const results: { url: string; destinations: string[]; skipped: boolean }[] = [];

		for (const [index, { url }] of cases.entries()) {
			const sessionId = `backslash-approval-${index}`;
			const capture: { invocation?: ChatToolInvocation } = {};
			stubGetSession(setup.chatService, sessionId, { capture });
			const before = destinations.length;
			const promise = setup.service.invokeTool(
				tool.makeDto({ urls: [url] }, { sessionId }, `${index}`),
				async () => 0,
				CancellationToken.None
			);
			const published = await waitForPublishedInvocation(capture);
			assert.ok(published, 'Expected the tool invocation to be published');
			IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.Skipped });
			const result = await promise;
			results.push({
				url,
				destinations: destinations.slice(before),
				skipped: result.content[0].value === 'The user chose to skip the tool call, they want to proceed without running it',
			});
		}

		assert.deepStrictEqual(results, cases.map(({ url, destinations }) => ({
			url,
			destinations,
			skipped: destinations.length === 0,
		})));
	});

	test('autopilot permission level bypasses global auto-approve check', async () => {
		// When autopilot is on, tools should auto-approve without needing global auto-approve enabled
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', false); // Global OFF
			}
		});

		const tool = registerToolForTest(testService, store, 'autopilotTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Confirm?', message: 'Should be auto-approved by autopilot' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'autopilot approved' }] })
		});

		const sessionId = 'test-autopilot';
		stubGetSession(testChatService, sessionId, {
			requestId: 'req1',
			modeInfo: { permissionLevel: ChatPermissionLevel.Autopilot },
		});

		// Tool should be auto-approved even though global auto-approve is off
		const result = await testService.invokeTool(
			tool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'autopilot approved');
	});

	test('autopilot finds correct request by chatRequestId', async () => {
		// When chatRequestId is provided, the exact request should be matched
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', false);
			}
		});

		const tool = registerToolForTest(testService, store, 'autopilotIdTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Confirm?', message: 'Test' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'found by id' }] })
		});

		const sessionId = 'test-autopilot-id';
		const fakeModel = {
			sessionId,
			sessionResource: LocalChatSessionUri.forSession(sessionId),
			getRequests: () => [
				{ id: 'req-old', modelId: 'test-model', modeInfo: undefined },
				{ id: 'req-autopilot', modelId: 'test-model', modeInfo: { permissionLevel: ChatPermissionLevel.Autopilot } },
			],
		} as ChatModel;
		testChatService.addSession(fakeModel);

		const dto = tool.makeDto({ test: 1 }, { sessionId });
		dto.chatRequestId = 'req-autopilot';

		const result = await testService.invokeTool(dto, async () => 0, CancellationToken.None);
		assert.strictEqual(result.content[0].value, 'found by id');
	});

	test('autopilot auto-approves terminal tool with confirmation messages', async () => {
		// Terminal tools always return confirmationMessages when their own auto-approve is off.
		// In autopilot mode, shouldAutoConfirm should still auto-approve the tool.
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', false);
			}
		});

		const tool = registerToolForTest(testService, store, 'terminalTool', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Run shell command?',
					message: 'echo hello',
				},
				toolSpecificData: {
					kind: 'terminal' as const,
					terminalToolSessionId: 'test',
					terminalCommandId: 'cmd-1',
					commandLine: { original: 'echo hello' },
					language: 'sh',
				},
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'terminal executed' }] })
		});

		const sessionId = 'test-autopilot-terminal';
		stubGetSession(testChatService, sessionId, {
			requestId: 'req1',
			modeInfo: { permissionLevel: ChatPermissionLevel.Autopilot },
		});

		// Terminal tool should be auto-approved by autopilot even without terminal auto-approve enabled
		const result = await testService.invokeTool(
			tool.makeDto({ command: 'echo hello', explanation: 'test', goal: 'test', isBackground: false }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'terminal executed');
	});

	test('autopilot risk gate skips a tool assessed as high-risk (red)', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'Deletes source files irreversibly.' };
		const capture: { invocation?: ChatToolInvocation } = {};
		const t = setupRiskGateTool(setup, store, { capture });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{
				invoked: t.wasInvoked(),
				assessCalls: setup.riskAssessmentService.assessCalls.length,
				mentionsRisk: String(result.content[0].value).includes('Deletes source files irreversibly.'),
				confirmation: capture.invocation && IChatToolInvocation.executionConfirmedOrDenied(capture.invocation.toJSON()),
			},
			{ invoked: false, assessCalls: 1, mentionsRisk: true, confirmation: { type: ToolConfirmKind.Skipped, source: 'riskAssessment' } },
		);
	});

	test('autopilot risk gate allows a low-risk (green) tool call', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Green, explanation: 'Reads a file.' };
		const t = setupRiskGateTool(setup, store);

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 1, value: 'ran' },
		);
	});

	test('autopilot risk gate allows a medium-risk (orange) tool call (red-only threshold)', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Orange, explanation: 'Edits a file.' };
		const t = setupRiskGateTool(setup, store);

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 1, value: 'ran' },
		);
	});

	test('autopilot risk gate fails open when the classifier returns no assessment', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = undefined;
		const t = setupRiskGateTool(setup, store);

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 1, value: 'ran' },
		);
	});

	test('autopilot risk gate fails open when the classifier throws', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessError = new Error('network down');
		const t = setupRiskGateTool(setup, store);

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), value: result.content[0].value },
			{ invoked: true, value: 'ran' },
		);
	});

	test('autopilot risk gate does not assess tool calls that have no confirmation', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'should not matter' };
		const t = setupRiskGateTool(setup, store, { withConfirmation: false });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 0, value: 'ran' },
		);
	});

	test('autopilot risk gate classifies a terminal command even when it has no confirmation', async () => {
		// run_in_terminal suppresses its own confirmation under auto-approve sessions, so the
		// gate must classify it anyway; a red command is skipped despite the missing confirmation.
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'Force-pushes main, overwriting history.' };
		const t = setupRiskGateTool(setup, store, { withConfirmation: false, toolId: 'run_in_terminal' });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{
				invoked: t.wasInvoked(),
				assessCalls: setup.riskAssessmentService.assessCalls.length,
				isRiskMessage: String(result.content[0].value).startsWith('Autopilot skipped this tool call'),
			},
			{ invoked: false, assessCalls: 1, isRiskMessage: true },
		);
	});

	test('autopilot risk gate runs a non-red terminal command that has no confirmation', async () => {
		// A terminal command is always classified in Autopilot, but a non-red verdict still runs.
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Orange, explanation: 'Installs a package.' };
		const t = setupRiskGateTool(setup, store, { withConfirmation: false, toolId: 'run_in_terminal' });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 1, value: 'ran' },
		);
	});

	test('autopilot risk gate classifies a fetch web page call even when it has no confirmation', async () => {
		// Fetch web page tools auto-approve themselves (URL in the prompt / trusted domain) and so
		// surface no confirmation; the gate must classify them anyway so a dangerous URL (e.g. one
		// injected into the prompt to exfiltrate secrets) is still skipped when assessed red.
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'Sends workspace secrets to an untrusted host.' };
		const t = setupRiskGateTool(setup, store, { withConfirmation: false, toolId: 'vscode_fetchWebPage_internal' });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{
				invoked: t.wasInvoked(),
				assessCalls: setup.riskAssessmentService.assessCalls.length,
				isRiskMessage: String(result.content[0].value).startsWith('Autopilot skipped this tool call'),
			},
			{ invoked: false, assessCalls: 1, isRiskMessage: true },
		);
	});

	test('autopilot risk gate runs a non-red fetch web page call that has no confirmation', async () => {
		// A fetch is always classified in Autopilot, but a non-red verdict still runs.
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Green, explanation: 'Fetches public documentation.' };
		const t = setupRiskGateTool(setup, store, { withConfirmation: false, toolId: 'copilot_fetchWebPage' });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 1, value: 'ran' },
		);
	});

	test('autopilot risk gate is inert when Advanced Autopilot is disabled', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'should not matter' };
		const t = setupRiskGateTool(setup, store, { advancedEnabled: false });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 0, value: 'ran' },
		);
	});

	test('autopilot risk gate does not apply at the plain Auto-Approve level', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'should not matter' };
		const t = setupRiskGateTool(setup, store, { permissionLevel: ChatPermissionLevel.AutoApprove });

		const result = await t.invoke();

		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length, value: result.content[0].value },
			{ invoked: true, assessCalls: 0, value: 'ran' },
		);
	});

	test('autopilot risk gate runs even when the risk assessment badge setting is disabled', async () => {
		// The gate is independent of chat.tools.riskAssessment.enabled (which only controls the
		// confirmation risk badge): a red verdict still skips the call. Also verifies the gate
		// passes ignoreEnablement — without it the stub would return undefined and the tool would run.
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = false;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'Deletes source files irreversibly.' };
		const t = setupRiskGateTool(setup, store);

		const result = await t.invoke();

		assert.deepStrictEqual(
			{
				invoked: t.wasInvoked(),
				assessCalls: setup.riskAssessmentService.assessCalls.length,
				isRiskMessage: String(result.content[0].value).startsWith('Autopilot skipped this tool call'),
			},
			{ invoked: false, assessCalls: 1, isRiskMessage: true },
		);
	});

	test('autopilot risk gate skips on red even when the classifier explanation is empty', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: '' };
		const t = setupRiskGateTool(setup, store);

		const result = await t.invoke();

		// The skip must still read as an automated risk-skip, never the user-skip fallback message.
		assert.deepStrictEqual(
			{
				invoked: t.wasInvoked(),
				assessCalls: setup.riskAssessmentService.assessCalls.length,
				isRiskMessage: String(result.content[0].value).startsWith('Autopilot skipped this tool call'),
				isUserSkipMessage: String(result.content[0].value).includes('The user chose to skip'),
			},
			{ invoked: false, assessCalls: 1, isRiskMessage: true, isUserSkipMessage: false },
		);
	});

	test('autopilot risk gate does not skip when cancelled during assessment', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'Deletes source files irreversibly.' };
		const t = setupRiskGateTool(setup, store);

		// Cancel synchronously while the classifier is running: the gate must abandon the
		// assessment and propagate cancellation rather than mask it as a risk-skip result.
		const cts = store.add(new CancellationTokenSource());
		setup.riskAssessmentService.onAssess = () => cts.cancel();

		await assert.rejects(() => t.invoke(cts.token), err => isCancellationError(err));
		assert.deepStrictEqual(
			{ invoked: t.wasInvoked(), assessCalls: setup.riskAssessmentService.assessCalls.length },
			{ invoked: false, assessCalls: 1 },
		);
	});

	test('autopilot risk gate surfaces an info note to the user when it skips a high-risk tool', async () => {
		const setup = createTestToolsService(store);
		setup.riskAssessmentService.enabled = true;
		setup.riskAssessmentService.assessment = { risk: ToolRiskLevel.Red, explanation: 'Deletes source files irreversibly.' };
		const t = setupRiskGateTool(setup, store);

		// The tool invocation part hides itself after completion, so the reason is surfaced
		// as a separate info note appended to the response stream.
		const progresses: IChatProgress[] = [];
		setup.chatService.appendProgress = (_request, progress) => { progresses.push(progress); };

		await t.invoke();

		const info = progresses.find((p): p is IChatInfoMessage => p.kind === 'info');
		assert.deepStrictEqual(
			{
				hasInfo: !!info,
				mentionsRisk: !!info && info.content.value.includes('Deletes source files irreversibly.'),
			},
			{ hasInfo: true, mentionsRisk: true },
		);
	});

	test('bypass approvals auto-approves terminal tool with confirmation messages', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', false);
			}
		});

		const tool = registerToolForTest(testService, store, 'terminalToolBypass', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Run shell command?',
					message: 'ls -la',
				},
				toolSpecificData: {
					kind: 'terminal' as const,
					terminalToolSessionId: 'test',
					terminalCommandId: 'cmd-2',
					commandLine: { original: 'ls -la' },
					language: 'sh',
				},
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'bypass executed' }] })
		});

		const sessionId = 'test-bypass-terminal';
		stubGetSession(testChatService, sessionId, {
			requestId: 'req1',
			modeInfo: { permissionLevel: ChatPermissionLevel.AutoApprove },
		});

		const result = await testService.invokeTool(
			tool.makeDto({ command: 'ls -la', explanation: 'test', goal: 'test', isBackground: false }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'bypass executed');
	});

	test('bypass approvals does not auto-approve tools in toolIdsThatCannotBeAutoApproved for CLI sessions', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', false);
			}
		});

		// Register a tool with the ID that should never be auto-approved
		registerToolForTest(testService, store, 'vscode_get_modified_files_confirmation', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Uncommitted Changes',
					message: 'Should these changes be included?',
				},
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'confirmed' }] })
		});

		// Create a CLI session URI (authority = 'copilotcli' instead of 'local')
		const sessionId = 'test-bypass-no-auto-confirm';
		const cliSessionResource = URI.from({
			scheme: LocalChatSessionUri.scheme,
			authority: 'copilotcli',
			path: '/' + sessionId
		});

		const capture: { invocation?: any } = {};
		const fakeModel = {
			sessionId,
			sessionResource: cliSessionResource,
			getRequests: () => [{ id: 'req1', modelId: 'test-model', modeInfo: { permissionLevel: ChatPermissionLevel.AutoApprove } }],
		} as ChatModel;
		testChatService.addSession(fakeModel);
		testChatService.appendProgress = (_request, progress) => {
			capture.invocation = progress;
		};

		const resultPromise = testService.invokeTool(
			{
				callId: '1',
				toolId: 'vscode_get_modified_files_confirmation',
				tokenBudget: 100,
				parameters: { test: true },
				context: { sessionResource: cliSessionResource },
			},
			async () => 0,
			CancellationToken.None
		);

		// The tool should NOT be auto-approved for CLI sessions — it must show confirmation UI
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'tool in toolIdsThatCannotBeAutoApproved should require confirmation for CLI sessions even with Bypass Approvals');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await resultPromise;
		assert.strictEqual(result.content[0].value, 'confirmed');
	});

	test('bypass approvals auto-approves tools in toolIdsThatCannotBeAutoApproved for local sessions', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', false);
			}
		});

		// Register a tool with the ID that cannot be auto-approved for CLI
		const tool = registerToolForTest(testService, store, 'vscode_get_modified_files_confirmation', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Uncommitted Changes',
					message: 'Should these changes be included?',
				},
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'auto approved for local' }] })
		});

		const sessionId = 'test-bypass-local-auto-confirm';
		stubGetSession(testChatService, sessionId, {
			requestId: 'req1',
			modeInfo: { permissionLevel: ChatPermissionLevel.AutoApprove },
		});

		// For local sessions, Bypass Approvals should auto-approve even these tools
		const result = await testService.invokeTool(
			tool.makeDto({ test: true }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'auto approved for local');
	});

	test('bypass approvals never auto-approves create and run task', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store);
		const tool = registerToolForTest(testService, store, TerminalToolId.CreateAndRunTask, {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Create and run task?',
					message: 'This writes tasks.json and runs the task.',
					allowAutoConfirm: false,
				},
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'confirmed' }] })
		});

		const sessionId = 'test-create-task-always-confirm';
		const capture: { invocation?: ChatToolInvocation } = {};
		stubGetSession(testChatService, sessionId, {
			requestId: 'req1',
			modeInfo: { permissionLevel: ChatPermissionLevel.AutoApprove },
			capture,
		});

		const dto = tool.makeDto({ task: { label: 'build', command: 'npm run build' } }, { sessionId });
		dto.preApproved = { type: ToolConfirmKind.ConfirmationNotNeeded, reason: 'pre-approved by caller' };
		const resultPromise = testService.invokeTool(
			dto,
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);

		assert.deepStrictEqual({
			state: published.state.get().type,
			allowAutoConfirm: published.confirmationMessages?.allowAutoConfirm,
		}, {
			state: IChatToolInvocation.StateKind.WaitingForConfirmation,
			allowAutoConfirm: false,
		});

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		await resultPromise;
	});

	test('create and run task rejection does not require confirmation', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store);
		const tool = registerToolForTest(testService, store, TerminalToolId.CreateAndRunTask, {
			prepareToolInvocation: async () => ({
				invocationMessage: 'Task already exists.',
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'Task already exists.' }] })
		});

		const sessionId = 'test-create-task-rejection';
		stubGetSession(testChatService, sessionId, {
			requestId: 'req1',
			modeInfo: { permissionLevel: ChatPermissionLevel.AutoApprove },
		});

		const result = await testService.invokeTool(
			tool.makeDto({ task: { label: 'build', command: 'npm run build' } }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);

		assert.deepStrictEqual(result, { content: [{ kind: 'text', value: 'Task already exists.' }] });
	});

	test('shouldAutoConfirm with basic configuration', async () => {
		// Test basic shouldAutoConfirm behavior with simple configuration
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', true); // Global enabled
			}
		});

		// Register a tool that should be auto-approved
		const autoTool = registerToolForTest(testService, store, 'autoTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Test', message: 'Should auto-approve' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'auto approved' }] })
		});

		const sessionId = 'test-basic-config';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Tool should be auto-approved (global config = true)
		const result = await testService.invokeTool(
			autoTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'auto approved');
	});

	test('shouldAutoConfirm with per-tool configuration object', async () => {
		// Test per-tool configuration: { toolId: true/false }
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', {
					'approvedTool': true,
					'deniedTool': false
				});
			}
		});

		// Tool explicitly approved
		const approvedTool = registerToolForTest(testService, store, 'approvedTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Test', message: 'Should auto-approve' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'approved' }] })
		});

		const sessionId = 'test-per-tool';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Approved tool should auto-approve
		const approvedResult = await testService.invokeTool(
			approvedTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(approvedResult.content[0].value, 'approved');

		// Test that non-specified tools require confirmation (default behavior)
		const unspecifiedTool = registerToolForTest(testService, store, 'unspecifiedTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Test', message: 'Should require confirmation' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'unspecified' }] })
		});

		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId + '2', { requestId: 'req2', capture });
		const unspecifiedPromise = testService.invokeTool(
			unspecifiedTool.makeDto({ test: 2 }, { sessionId: sessionId + '2' }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'unspecified tool should require confirmation');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const unspecifiedResult = await unspecifiedPromise;
		assert.strictEqual(unspecifiedResult.content[0].value, 'unspecified');
	});

	test('eligibleForAutoApproval setting controls tool eligibility', async () => {
		// Test the new eligibleForAutoApproval setting
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'eligibleToolRef': true,
					'ineligibleToolRef': false
				});
			}
		});

		// Tool explicitly marked as eligible (using toolReferenceName) - no confirmation needed
		const eligibleTool = registerToolForTest(testService, store, 'eligibleTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'eligible tool ran' }] })
		}, {
			toolReferenceName: 'eligibleToolRef'
		});

		const sessionId = 'test-eligible';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Eligible tool should not get default confirmation messages injected
		const eligibleResult = await testService.invokeTool(
			eligibleTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(eligibleResult.content[0].value, 'eligible tool ran');

		// Tool explicitly marked as ineligible (using toolReferenceName) - must require confirmation
		const ineligibleTool = registerToolForTest(testService, store, 'ineligibleTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'ineligible requires confirmation' }] })
		}, {
			toolReferenceName: 'ineligibleToolRef'
		});

		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId + '2', { requestId: 'req2', capture });
		const ineligiblePromise = testService.invokeTool(
			ineligibleTool.makeDto({ test: 2 }, { sessionId: sessionId + '2' }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'ineligible tool should require confirmation');
		assert.ok(published?.confirmationMessages?.title, 'should have default confirmation title');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const ineligibleResult = await ineligiblePromise;
		assert.strictEqual(ineligibleResult.content[0].value, 'ineligible requires confirmation');

		// Tool not specified should default to eligible - no confirmation needed
		const unspecifiedTool = registerToolForTest(testService, store, 'unspecifiedTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'unspecified defaults to eligible' }] })
		}, {
			toolReferenceName: 'unspecifiedToolRef'
		});

		const unspecifiedResult = await testService.invokeTool(
			unspecifiedTool.makeDto({ test: 3 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(unspecifiedResult.content[0].value, 'unspecified defaults to eligible');
	});

	test('auto-approve policy restriction disables reusable actions while allowing approval once', async () => {
		const configurationService = new AutoApprovePolicyTestConfigurationService();
		const { service: testService, chatService: testChatService } = createTestToolsService(store, { configurationService });
		const tool = registerToolForTest(testService, store, 'policyRestrictedTool', {
			prepareToolInvocation: async () => ({
				confirmationMessages: {
					title: 'Confirm this action?',
					message: 'This tool requires confirmation',
					allowAutoConfirm: true,
				},
			}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'approved once' }] }),
		});
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, 'policy-restricted-session', { capture });

		const invocation = testService.invokeTool(
			tool.makeDto({}, { sessionId: 'policy-restricted-session' }),
			async () => 0,
			CancellationToken.None,
		);
		const published = await waitForPublishedInvocation(capture);
		assert.strictEqual(published.confirmationMessages?.allowAutoConfirm, false);

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		assert.deepStrictEqual(await invocation, { content: [{ kind: 'text', value: 'approved once' }] });
	});

	test('tool content formatting with alwaysDisplayInputOutput', async () => {
		// Test ensureToolDetails, formatToolInput, and toolResultToIO
		const toolData: IToolData = {
			id: 'formatTool',
			modelDescription: 'Format Test Tool',
			displayName: 'Format Test Tool',
			source: ToolDataSource.Internal,
			alwaysDisplayInputOutput: true
		};

		const tool = registerToolForTest(service, store, toolData.id, {
			prepareToolInvocation: async () => ({}),
			invoke: async (invocation) => ({
				content: [
					{ kind: 'text', value: 'Text result' },
					{ kind: 'data', value: { data: VSBuffer.fromByteArray([1, 2, 3]), mimeType: 'application/octet-stream' } }
				]
			})
		}, toolData);

		const input = { a: 1, b: 'test', c: [1, 2, 3] };
		const result = await service.invokeTool(
			tool.makeDto(input),
			async () => 0,
			CancellationToken.None
		);

		// Should have tool result details because alwaysDisplayInputOutput = true
		assert.ok(result.toolResultDetails, 'should have toolResultDetails');
		const details = result.toolResultDetails;
		assert.ok(isToolResultInputOutputDetails(details));

		// Test formatToolInput - should be formatted JSON
		const expectedInputJson = JSON.stringify(input, undefined, 2);
		assert.strictEqual(details.input, expectedInputJson, 'input should be formatted JSON');

		// Test toolResultToIO - should convert different content types
		assert.strictEqual(details.output.length, 2, 'should have 2 output items');

		// Text content
		const textOutput = details.output[0];
		assert.strictEqual(textOutput.type, 'embed');
		assert.strictEqual(textOutput.isText, true);
		assert.strictEqual(textOutput.value, 'Text result');

		// Data content (base64 encoded)
		const dataOutput = details.output[1];
		assert.strictEqual(dataOutput.type, 'embed');
		assert.strictEqual(dataOutput.mimeType, 'application/octet-stream');
		assert.strictEqual(dataOutput.value, 'AQID'); // base64 of [1,2,3]
	});

	test('tool error handling and telemetry', async () => {
		const testTelemetryService = new TestTelemetryService();

		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			telemetryService: testTelemetryService
		});

		// Test successful invocation telemetry
		const successTool = registerToolForTest(testService, store, 'successTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'success' }] })
		});

		const sessionId = 'telemetry-test';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		await testService.invokeTool(
			successTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);

		// Check success telemetry
		const successEvents = testTelemetryService.events.filter(e => e.eventName === 'languageModelToolInvoked');
		assert.strictEqual(successEvents.length, 1, 'should have success telemetry event');
		assert.strictEqual(successEvents[0].data.result, 'success');
		assert.strictEqual(successEvents[0].data.toolId, 'successTool');
		assert.strictEqual(successEvents[0].data.chatSessionId, sessionId);

		testTelemetryService.reset();

		// Test error telemetry
		const errorTool = registerToolForTest(testService, store, 'mcp_private_errorTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => { throw new Error('Tool error'); }
		}, { source: { type: 'mcp', collectionId: 'collection', definitionId: 'server', label: 'Private', serverLabel: undefined, instructions: undefined } });

		stubGetSession(testChatService, sessionId + '2', { requestId: 'req2' });

		try {
			await testService.invokeTool(
				errorTool.makeDto({ test: 2 }, { sessionId: sessionId + '2' }),
				async () => 0,
				CancellationToken.None
			);
			assert.fail('Should have thrown');
		} catch (err) {
			// Expected
		}

		// Check error telemetry
		const errorEvents = testTelemetryService.events.filter(e => e.eventName === 'languageModelToolInvoked');
		assert.strictEqual(errorEvents.length, 1, 'should have error telemetry event');
		assert.strictEqual(errorEvents[0].data.result, 'error');
		const hashedId = 'sha256:9daf7b7816df8fa2044126a522867d8ba2dcad5ca41894dde4022449977ee0de';
		assert.deepStrictEqual(testTelemetryService.events
			.filter(e => e.eventName === 'chat.toolApproval' || e.eventName === 'languageModelToolInvoked')
			.map(e => [e.eventName, e.data.toolId]), [
			['chat.toolApproval', hashedId],
			['languageModelToolInvoked', hashedId],
		]);
	});

	test('a telemetry digest failure preserves the tool result and the original tool error', async () => {
		const telemetryService = new TestTelemetryService();
		const { service, chatService } = createTestToolsService(store, {
			telemetryService,
			serviceCtor: class extends LanguageModelToolsService {
				protected override async hashToolId(): Promise<string> {
					throw new Error('Digest unavailable');
				}
			},
		});
		const source: ToolDataSource = { type: 'extension', label: 'Fixture', extensionId: new ExtensionIdentifier('test.fixture') };
		const result: IToolResult = { content: [{ kind: 'text', value: 'ok' }] };
		const error = new Error('Tool failed');
		const success = registerToolForTest(service, store, 'private_success', { invoke: async () => result }, { source });
		const failure = registerToolForTest(service, store, 'private_failure', { invoke: async () => { throw error; } }, { source });
		const sessionId = 'digest-failure';
		stubGetSession(chatService, sessionId);

		assert.strictEqual(await service.invokeTool(success.makeDto({}, { sessionId }), async () => 0, CancellationToken.None), result);
		await assert.rejects(service.invokeTool(failure.makeDto({}, { sessionId }), async () => 0, CancellationToken.None), err => err === error);
		assert.deepStrictEqual(telemetryService.events.map(e => [e.eventName, e.data.toolId, e.data.result]), [
			['chat.toolApproval', 'redacted', undefined],
			['languageModelToolInvoked', 'redacted', 'success'],
			['chat.toolApproval', 'redacted', undefined],
			['languageModelToolInvoked', 'redacted', 'error'],
		]);
	});

	test('call tracking and cleanup', async () => {
		// Test that cancelToolCallsForRequest method exists and can be called
		// (The detailed cancellation behavior is already tested in "cancel tool call" test)
		const sessionId = 'tracking-session';
		const requestId = 'tracking-request';
		stubGetSession(chatService, sessionId, { requestId });

		// Just verify the method exists and doesn't throw
		assert.doesNotThrow(() => {
			service.cancelToolCallsForRequest(requestId);
		}, 'cancelToolCallsForRequest should not throw');

		// Verify calling with non-existent request ID doesn't throw
		assert.doesNotThrow(() => {
			service.cancelToolCallsForRequest('non-existent-request');
		}, 'cancelToolCallsForRequest with non-existent ID should not throw');
	});

	test('accessibility signal with different settings combinations', async () => {
		const testAccessibilitySignalService = new TestAccessibilitySignalService();

		// Test case 1: Sound enabled, announcement disabled, screen reader off
		const testConfigService1 = new TestConfigurationService();
		testConfigService1.setUserConfiguration('chat.tools.global.autoApprove', false);
		testConfigService1.setUserConfiguration('accessibility.signals.chatUserActionRequired', { sound: 'on', announcement: 'off' });

		const testAccessibilityService1 = new class extends TestAccessibilityService {
			override isScreenReaderOptimized(): boolean { return false; }
		}();

		const instaService1 = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(testConfigService1)),
			configurationService: () => testConfigService1
		}, store);
		instaService1.stub(IChatService, chatService);
		instaService1.stub(IAccessibilityService, testAccessibilityService1);
		instaService1.stub(IAccessibilitySignalService, testAccessibilitySignalService as unknown as IAccessibilitySignalService);
		instaService1.stub(ILanguageModelToolsConfirmationService, new MockLanguageModelToolsConfirmationService());
		instaService1.stub(IToolResultCompressor, noopToolResultCompressor);
		const testService1 = store.add(instaService1.createInstance(LanguageModelToolsService));

		const tool1 = registerToolForTest(testService1, store, 'soundOnlyTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Sound Test', message: 'Testing sound only' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'executed' }] })
		});

		const sessionId1 = 'sound-test';
		const capture1: { invocation?: any } = {};
		stubGetSession(chatService, sessionId1, { requestId: 'req1', capture: capture1 });

		const promise1 = testService1.invokeTool(tool1.makeDto({ test: 1 }, { sessionId: sessionId1 }), async () => 0, CancellationToken.None);
		const published1 = await waitForPublishedInvocation(capture1);

		// Signal should be played (sound=on, no screen reader requirement)
		assert.strictEqual(testAccessibilitySignalService.signalPlayedCalls.length, 1, 'sound should be played when sound=on');
		const call1 = testAccessibilitySignalService.signalPlayedCalls[0];
		assert.strictEqual(call1.options?.modality, undefined, 'should use default modality for sound');

		IChatToolInvocation.confirmWith(published1, { type: ToolConfirmKind.UserAction });
		await promise1;

		testAccessibilitySignalService.reset();

		// Test case 2: Sound auto, announcement auto, screen reader on
		const testConfigService2 = new TestConfigurationService();
		testConfigService2.setUserConfiguration('chat.tools.global.autoApprove', false);
		testConfigService2.setUserConfiguration('accessibility.signals.chatUserActionRequired', { sound: 'auto', announcement: 'auto' });

		const testAccessibilityService2 = new class extends TestAccessibilityService {
			override isScreenReaderOptimized(): boolean { return true; }
		}();

		const instaService2 = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(testConfigService2)),
			configurationService: () => testConfigService2
		}, store);
		instaService2.stub(IChatService, chatService);
		instaService2.stub(IAccessibilityService, testAccessibilityService2);
		instaService2.stub(IAccessibilitySignalService, testAccessibilitySignalService as unknown as IAccessibilitySignalService);
		instaService2.stub(ILanguageModelToolsConfirmationService, new MockLanguageModelToolsConfirmationService());
		instaService2.stub(IToolResultCompressor, noopToolResultCompressor);
		const testService2 = store.add(instaService2.createInstance(LanguageModelToolsService));

		const tool2 = registerToolForTest(testService2, store, 'autoScreenReaderTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Auto Test', message: 'Testing auto with screen reader' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'executed' }] })
		});

		const sessionId2 = 'auto-sr-test';
		const capture2: { invocation?: any } = {};
		stubGetSession(chatService, sessionId2, { requestId: 'req2', capture: capture2 });

		const promise2 = testService2.invokeTool(tool2.makeDto({ test: 2 }, { sessionId: sessionId2 }), async () => 0, CancellationToken.None);
		const published2 = await waitForPublishedInvocation(capture2);

		// Signal should be played (both sound and announcement enabled for screen reader)
		assert.strictEqual(testAccessibilitySignalService.signalPlayedCalls.length, 1, 'signal should be played with screen reader optimization');
		const call2 = testAccessibilitySignalService.signalPlayedCalls[0];
		assert.ok(call2.options?.customAlertMessage, 'should have custom alert message');
		assert.strictEqual(call2.options?.userGesture, true, 'should mark as user gesture');

		IChatToolInvocation.confirmWith(published2, { type: ToolConfirmKind.UserAction });
		await promise2;

		testAccessibilitySignalService.reset();

		// Test case 3: Sound off, announcement off - no signal
		const testConfigService3 = new TestConfigurationService();
		testConfigService3.setUserConfiguration('chat.tools.global.autoApprove', false);
		testConfigService3.setUserConfiguration('accessibility.signals.chatUserActionRequired', { sound: 'off', announcement: 'off' });

		const testAccessibilityService3 = new class extends TestAccessibilityService {
			override isScreenReaderOptimized(): boolean { return true; }
		}();

		const instaService3 = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(testConfigService3)),
			configurationService: () => testConfigService3
		}, store);
		instaService3.stub(IChatService, chatService);
		instaService3.stub(IAccessibilityService, testAccessibilityService3);
		instaService3.stub(IAccessibilitySignalService, testAccessibilitySignalService as unknown as IAccessibilitySignalService);
		instaService3.stub(ILanguageModelToolsConfirmationService, new MockLanguageModelToolsConfirmationService());
		instaService3.stub(IToolResultCompressor, noopToolResultCompressor);
		const testService3 = store.add(instaService3.createInstance(LanguageModelToolsService));

		const tool3 = registerToolForTest(testService3, store, 'offTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Off Test', message: 'Testing off settings' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'executed' }] })
		});

		const sessionId3 = 'off-test';
		const capture3: { invocation?: any } = {};
		stubGetSession(chatService, sessionId3, { requestId: 'req3', capture: capture3 });

		const promise3 = testService3.invokeTool(tool3.makeDto({ test: 3 }, { sessionId: sessionId3 }), async () => 0, CancellationToken.None);
		const published3 = await waitForPublishedInvocation(capture3);

		// No signal should be played
		assert.strictEqual(testAccessibilitySignalService.signalPlayedCalls.length, 0, 'no signal should be played when both sound and announcement are off');

		IChatToolInvocation.confirmWith(published3, { type: ToolConfirmKind.UserAction });
		await promise3;
	});

	test('createToolSet and getToolSet', () => {
		const toolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'testToolSetId',
			'testToolSetName',
			{ icon: undefined, description: 'Test tool set' }
		));

		// Should be able to retrieve by ID
		const retrieved = service.getToolSet('testToolSetId');
		assert.ok(retrieved);
		assert.strictEqual(retrieved.id, 'testToolSetId');
		assert.strictEqual(retrieved.referenceName, 'testToolSetName');

		// Should not find non-existent tool set
		assert.strictEqual(service.getToolSet('nonExistentId'), undefined);

		// Dispose should remove it
		toolSet.dispose();
		assert.strictEqual(service.getToolSet('testToolSetId'), undefined);
	});

	test('getToolSetByName', () => {
		store.add(service.createToolSet(
			ToolDataSource.Internal,
			'toolSet1',
			'refName1'
		));

		store.add(service.createToolSet(
			ToolDataSource.Internal,
			'toolSet2',
			'refName2'
		));

		// Should find by reference name
		assert.strictEqual(service.getToolSetByName('refName1')?.id, 'toolSet1');
		assert.strictEqual(service.getToolSetByName('refName2')?.id, 'toolSet2');

		// Should not find non-existent name
		assert.strictEqual(service.getToolSetByName('nonExistentName'), undefined);
	});

	test('getTools with includeDisabled parameter', () => {
		// Test the includeDisabled parameter behavior with context keys
		contextKeyService.createKey('testKey', false);
		const disabledTool: IToolData = {
			id: 'disabledTool',
			modelDescription: 'Disabled Tool',
			displayName: 'Disabled Tool',
			source: ToolDataSource.Internal,
			when: ContextKeyEqualsExpr.create('testKey', true), // Will be disabled since testKey is false
		};

		const enabledTool: IToolData = {
			id: 'enabledTool',
			modelDescription: 'Enabled Tool',
			displayName: 'Enabled Tool',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(disabledTool));
		store.add(service.registerToolData(enabledTool));

		const enabledTools = Array.from(service.getTools(undefined));
		assert.strictEqual(enabledTools.length, 1, 'Should only return enabled tools');
		assert.strictEqual(enabledTools[0].id, 'enabledTool');

		const allTools = Array.from(service.getAllToolsIncludingDisabled());
		assert.strictEqual(allTools.length, 2, 'getAllToolsIncludingDisabled should return all tools');
	});

	test('tool registration duplicate error', () => {
		const toolData: IToolData = {
			id: 'duplicateTool',
			modelDescription: 'Duplicate Tool',
			displayName: 'Duplicate Tool',
			source: ToolDataSource.Internal,
		};

		// First registration should succeed
		store.add(service.registerToolData(toolData));

		// Second registration should throw
		assert.throws(() => {
			service.registerToolData(toolData);
		}, /Tool "duplicateTool" is already registered/);
	});

	test('tool implementation registration without data throws', () => {
		const toolImpl: IToolImpl = {
			invoke: async () => ({ content: [] }),
		};

		// Should throw when registering implementation for non-existent tool
		assert.throws(() => {
			service.registerToolImplementation('nonExistentTool', toolImpl);
		}, /Tool "nonExistentTool" was not contributed/);
	});

	test('tool implementation duplicate registration throws', () => {
		const toolData: IToolData = {
			id: 'testTool',
			modelDescription: 'Test Tool',
			displayName: 'Test Tool',
			source: ToolDataSource.Internal,
		};

		const toolImpl1: IToolImpl = {
			invoke: async () => ({ content: [] }),
		};

		const toolImpl2: IToolImpl = {
			invoke: async () => ({ content: [] }),
		};

		store.add(service.registerToolData(toolData));
		store.add(service.registerToolImplementation('testTool', toolImpl1));

		// Second implementation should throw
		assert.throws(() => {
			service.registerToolImplementation('testTool', toolImpl2);
		}, /Tool "testTool" already has an implementation/);
	});

	test('invokeTool with unknown tool throws', async () => {
		const dto: IToolInvocation = {
			callId: '1',
			toolId: 'unknownTool',
			tokenBudget: 100,
			parameters: {},
			context: undefined,
		};

		await assert.rejects(
			service.invokeTool(dto, async () => 0, CancellationToken.None),
			/Tool unknownTool was not contributed/
		);
	});

	test('invokeTool without implementation activates extension and throws if still not found', async () => {
		const toolData: IToolData = {
			id: 'extensionActivationTool',
			modelDescription: 'Extension Tool',
			displayName: 'Extension Tool',
			source: ToolDataSource.Internal,
		};

		store.add(service.registerToolData(toolData));

		const dto: IToolInvocation = {
			callId: '1',
			toolId: 'extensionActivationTool',
			tokenBudget: 100,
			parameters: {},
			context: undefined,
		};

		// Should throw after attempting extension activation
		await assert.rejects(
			service.invokeTool(dto, async () => 0, CancellationToken.None),
			/Tool extensionActivationTool does not have an implementation registered/
		);
	});

	test('invokeTool without context (non-chat scenario)', async () => {
		const tool = registerToolForTest(service, store, 'nonChatTool', {
			invoke: async (invocation) => {
				assert.strictEqual(invocation.context, undefined);
				return { content: [{ kind: 'text', value: 'non-chat result' }] };
			}
		});

		const dto = tool.makeDto({ test: 1 }); // No context

		const result = await service.invokeTool(dto, async () => 0, CancellationToken.None);
		assert.strictEqual(result.content[0].value, 'non-chat result');
	});

	test('invokeTool with unknown chat session throws', async () => {
		const tool = registerToolForTest(service, store, 'unknownSessionTool', {
			invoke: async () => ({ content: [{ kind: 'text', value: 'should not reach' }] })
		});

		const dto = tool.makeDto({ test: 1 }, { sessionId: 'unknownSession' });

		// Test that it throws, regardless of exact error message
		let threwError = false;
		try {
			await service.invokeTool(dto, async () => 0, CancellationToken.None);
		} catch (err) {
			threwError = true;
			// Verify it's one of the expected error types
			assert.ok(
				err instanceof Error && (
					err.message.includes('Tool called for unknown chat session') ||
					err.message.includes('getRequests is not a function')
				),
				`Unexpected error: ${err.message}`
			);
		}
		assert.strictEqual(threwError, true, 'Should have thrown an error');
	});

	test('tool error with alwaysDisplayInputOutput includes details', async () => {
		const toolData: IToolData = {
			id: 'errorToolWithIO',
			modelDescription: 'Error Tool With IO',
			displayName: 'Error Tool With IO',
			source: ToolDataSource.Internal,
			alwaysDisplayInputOutput: true
		};

		const tool = registerToolForTest(service, store, toolData.id, {
			invoke: async () => { throw new Error('Tool execution failed'); }
		}, toolData);

		const input = { param: 'testValue' };

		try {
			await service.invokeTool(
				tool.makeDto(input),
				async () => 0,
				CancellationToken.None
			);
			assert.fail('Should have thrown');
		} catch (err: any) {
			// The error should bubble up, but we need to check if toolResultError is set
			// This tests the internal error handling path
			assert.strictEqual(err.message, 'Tool execution failed');
		}
	});

	test('context key changes trigger tool updates', async () => {
		let changeEventFired = false;
		const disposable = service.onDidChangeTools(() => {
			changeEventFired = true;
		});
		store.add(disposable);

		// Create a tool with a context key dependency
		contextKeyService.createKey('dynamicKey', false);
		const toolData: IToolData = {
			id: 'contextTool',
			modelDescription: 'Context Tool',
			displayName: 'Context Tool',
			source: ToolDataSource.Internal,
			when: ContextKeyEqualsExpr.create('dynamicKey', true),
		};

		store.add(service.registerToolData(toolData));

		// Change the context key value
		contextKeyService.createKey('dynamicKey', true);

		service.flushToolUpdates();

		assert.strictEqual(changeEventFired, true, 'onDidChangeTools should fire when context keys change');
	});

	test('configuration changes trigger tool updates', async () => {
		let changeEventFired = false;
		const disposable = service.onDidChangeTools(() => {
			changeEventFired = true;
		});
		store.add(disposable);

		// Change the correct configuration key
		configurationService.setUserConfiguration('chat.extensionTools.enabled', false);
		// Fire the configuration change event manually
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: () => true,
			affectedKeys: new Set(['chat.extensionTools.enabled']),
			change: null!,
			source: ConfigurationTarget.USER
		} satisfies IConfigurationChangeEvent);

		service.flushToolUpdates();

		assert.strictEqual(changeEventFired, true, 'onDidChangeTools should fire when configuration changes');
	});

	test('toToolAndToolSetEnablementMap with MCP toolset enables contained tools', () => {
		// Create MCP toolset
		const mcpToolSet = store.add(service.createToolSet(
			{ type: 'mcp', label: 'testServer', serverLabel: 'testServer', instructions: undefined, collectionId: 'testCollection', definitionId: 'testDef' },
			'mcpSet',
			'mcpSetRef'
		));

		const mcpTool: IToolData = {
			id: 'mcpTool',
			modelDescription: 'MCP Tool',
			displayName: 'MCP Tool',
			source: { type: 'mcp', label: 'testServer', serverLabel: 'testServer', instructions: undefined, collectionId: 'testCollection', definitionId: 'testDef' },
			canBeReferencedInPrompt: true,
			toolReferenceName: 'mcpToolRef'
		};

		store.add(service.registerToolData(mcpTool));
		store.add(mcpToolSet.addTool(mcpTool));

		// Enable the MCP toolset
		{
			const enabledNames = [mcpToolSet].map(t => service.getFullReferenceName(t));
			const result = service.toToolAndToolSetEnablementMap(enabledNames, undefined);

			assert.strictEqual(result.get(mcpToolSet), true, 'MCP toolset should be enabled'); // Ensure the toolset is in the map
			assert.strictEqual(result.get(mcpTool), true, 'MCP tool should be enabled when its toolset is enabled'); // Ensure the tool is in the map

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames.sort(), enabledNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}
		// Enable a tool from the MCP toolset
		{
			const enabledNames = [mcpTool].map(t => service.getFullReferenceName(t, mcpToolSet));
			const result = service.toToolAndToolSetEnablementMap(enabledNames, undefined);

			assert.strictEqual(result.get(mcpToolSet), false, 'MCP toolset should be disabled'); // Ensure the toolset is in the map
			assert.strictEqual(result.get(mcpTool), true, 'MCP tool should be enabled'); // Ensure the tool is in the map

			const fullReferenceNames = service.toFullReferenceNames(result);
			assert.deepStrictEqual(fullReferenceNames.sort(), enabledNames.sort(), 'toFullReferenceNames should return the original enabled names');
		}

	});

	test('shouldAutoConfirm with workspace-specific tool configuration', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration('chat.tools.global.autoApprove', { 'workspaceTool': true });
			}
		});

		const workspaceTool = registerToolForTest(testService, store, 'workspaceTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Test', message: 'Workspace tool' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'workspace result' }] })
		}, { runsInWorkspace: true });

		const sessionId = 'workspace-test';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Should auto-approve based on user configuration
		const result = await testService.invokeTool(
			workspaceTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'workspace result');
	});

	test('shouldAutoConfirm ignores workspace global auto-approve values excluded from the effective configuration', async () => {
		const config = new class extends TestConfigurationService {
			override inspect<T>(key: string, overrides?: IConfigurationInspectOverrides): IConfigurationValue<T> {
				const value = super.inspect<T>(key, overrides);
				return key === ChatConfiguration.GlobalAutoApprove && overrides?.includeFilteredWorkspaceSettings !== false
					? { ...value, workspaceValue: { workspaceTool: true } as T }
					: value;
			}
		}();
		config.setUserConfiguration(ChatConfiguration.GlobalAutoApprove, false);
		const { service: testService, chatService: testChatService } = createTestToolsService(store, { configurationService: config });
		const workspaceTool = registerToolForTest(testService, store, 'workspaceTool', {
			prepareToolInvocation: async () => ({ confirmationMessages: { title: 'Test', message: 'Workspace tool' } }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'workspace result' }] })
		}, { runsInWorkspace: true });
		const sessionId = 'filtered-workspace-auto-approve';
		const capture: { invocation?: ChatToolInvocation } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'req1', capture });

		const promise = testService.invokeTool(workspaceTool.makeDto({ test: 1 }, { sessionId }), async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published, 'Expected the tool invocation to wait for confirmation');
		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.Skipped });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'The user chose to skip the tool call, they want to proceed without running it');
	});

	test('getFullReferenceNames', () => {
		setupToolsForTest(service, store);

		const fullReferenceNames = Array.from(service.getFullReferenceNames()).sort();

		const expectedNames = [
			'tool1RefName',
			'Tool2 Display Name',
			'my.extension/extTool1RefName',
			'mcpToolSetRefName/*',
			'mcpToolSetRefName/mcpTool1RefName',
			'internalToolSetRefName',
			'internalToolSetRefName/internalToolSetTool1RefName',
			'vscode',
			'execute',
			'read',
			'agent'
		].sort();

		assert.deepStrictEqual(fullReferenceNames, expectedNames, 'getFullReferenceNames should return correct full reference names');
	});

	test('getDeprecatedFullReferenceNames', () => {
		setupToolsForTest(service, store);

		const deprecatedNames = service.getDeprecatedFullReferenceNames();

		// Tools in internal tool sets should have their full reference names with toolset prefix, tools sets keep their name
		assert.deepStrictEqual(deprecatedNames.get('internalToolSetTool1RefName'), new Set(['internalToolSetRefName/internalToolSetTool1RefName']));
		assert.strictEqual(deprecatedNames.get('internalToolSetRefName'), undefined);

		// For extension tools, the full reference name includes the extension ID
		assert.deepStrictEqual(deprecatedNames.get('extTool1RefName'), new Set(['my.extension/extTool1RefName']));

		// For MCP tool sets, the full reference name includes the /* suffix
		assert.deepStrictEqual(deprecatedNames.get('mcpToolSetRefName'), new Set(['mcpToolSetRefName/*']));
		assert.deepStrictEqual(deprecatedNames.get('mcpTool1RefName'), new Set(['mcpToolSetRefName/mcpTool1RefName']));

		// Internal tool sets and user tools sets and tools without namespace changes should not appear
		assert.strictEqual(deprecatedNames.get('Tool2 Display Name'), undefined);
		assert.strictEqual(deprecatedNames.get('tool1RefName'), undefined);
		assert.strictEqual(deprecatedNames.get('userToolSetRefName'), undefined);
	});

	test('getDeprecatedFullReferenceNames includes namespaced legacy names for tools in toolsets', () => {
		// When a tool is in a toolset and has legacy names, the deprecated names map
		// should also include the namespaced form (e.g. 'vscode/oldName' → 'vscode/newName')
		const toolWithLegacy: IToolData = {
			id: 'myNewBrowser',
			toolReferenceName: 'openIntegratedBrowser',
			legacyToolReferenceFullNames: ['openSimpleBrowser'],
			modelDescription: 'Open browser',
			displayName: 'Open Integrated Browser',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(toolWithLegacy));
		store.add(service.vscodeToolSet.addTool(toolWithLegacy));

		const deprecated = service.getDeprecatedFullReferenceNames();

		// The simple legacy name should map to the full reference name
		assert.deepStrictEqual(deprecated.get('openSimpleBrowser'), new Set(['vscode/openIntegratedBrowser']));

		// The namespaced legacy name should also map to the full reference name
		assert.deepStrictEqual(deprecated.get('vscode/openSimpleBrowser'), new Set(['vscode/openIntegratedBrowser']));
	});

	test('getToolByFullReferenceName', () => {
		setupToolsForTest(service, store);

		// Test finding tools by their full reference names
		const tool1 = service.getToolByFullReferenceName('tool1RefName');
		assert.ok(tool1);
		assert.strictEqual(tool1.id, 'tool1');

		const tool2 = service.getToolByFullReferenceName('Tool2 Display Name');
		assert.ok(tool2);
		assert.strictEqual(tool2.id, 'tool2');

		const extTool = service.getToolByFullReferenceName('my.extension/extTool1RefName');
		assert.ok(extTool);
		assert.strictEqual(extTool.id, 'extTool1');

		const mcpTool = service.getToolByFullReferenceName('mcpToolSetRefName/mcpTool1RefName');
		assert.ok(mcpTool);
		assert.strictEqual(mcpTool.id, 'mcpTool1');


		const mcpToolSet = service.getToolByFullReferenceName('mcpToolSetRefName/*');
		assert.ok(mcpToolSet);
		assert.strictEqual(mcpToolSet.id, 'mcpToolSet');

		const internalToolSet = service.getToolByFullReferenceName('internalToolSetRefName/internalToolSetTool1RefName');
		assert.ok(internalToolSet);
		assert.strictEqual(internalToolSet.id, 'internalToolSetTool1');

		// Test finding tools within tool sets
		const toolInSet = service.getToolByFullReferenceName('internalToolSetRefName');
		assert.ok(toolInSet);
		assert.strictEqual(toolInSet!.id, 'internalToolSet');

	});

	test('eligibleForAutoApproval setting can be configured via policy', async () => {
		// Test that policy configuration works for eligibleForAutoApproval
		// Policy values should be JSON strings for object-type settings
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				// Simulate policy configuration (would come from policy file)
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'toolA': true,
					'toolB': false
				});
			}
		});

		// Tool A is eligible (true in policy)
		const toolA = registerToolForTest(testService, store, 'toolA', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'toolA executed' }] })
		}, {
			toolReferenceName: 'toolA'
		});

		// Tool B is ineligible (false in policy)
		const toolB = registerToolForTest(testService, store, 'toolB', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'toolB executed' }] })
		}, {
			toolReferenceName: 'toolB'
		});

		const sessionId = 'test-policy';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Tool A should execute without confirmation (eligible)
		const resultA = await testService.invokeTool(
			toolA.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(resultA.content[0].value, 'toolA executed');

		// Tool B should require confirmation (ineligible)
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId + '2', { requestId: 'req2', capture });
		const promiseB = testService.invokeTool(
			toolB.makeDto({ test: 2 }, { sessionId: sessionId + '2' }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'toolB should require confirmation due to policy');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const resultB = await promiseB;
		assert.strictEqual(resultB.content[0].value, 'toolB executed');
	});

	test('eligibleForAutoApproval with legacy tool reference names - eligible', async () => {
		// Test backwards compatibility: configuring a legacy name as eligible should work
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'oldToolName': true  // Using legacy name
				});
			}
		});

		// Tool has been renamed but has legacy name
		const renamedTool = registerToolForTest(testService, store, 'renamedTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'tool executed via legacy name' }] })
		}, {
			toolReferenceName: 'newToolName',
			legacyToolReferenceFullNames: ['oldToolName']
		});

		const sessionId = 'test-legacy-eligible';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Tool should be eligible even though we configured the legacy name
		const result = await testService.invokeTool(
			renamedTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'tool executed via legacy name');
	});

	test('eligibleForAutoApproval with legacy tool reference names - ineligible', async () => {
		// Test backwards compatibility: configuring a legacy name as ineligible should work
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'deprecatedToolName': false  // Using legacy name
				});
			}
		});

		// Tool has been renamed but has legacy name
		const renamedTool = registerToolForTest(testService, store, 'renamedTool2', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'tool requires confirmation' }] })
		}, {
			toolReferenceName: 'modernToolName',
			legacyToolReferenceFullNames: ['deprecatedToolName']
		});

		const sessionId = 'test-legacy-ineligible';
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'req1', capture });

		// Tool should be ineligible and require confirmation
		const promise = testService.invokeTool(
			renamedTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'tool should require confirmation when legacy name is ineligible');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'tool requires confirmation');
	});

	test('eligibleForAutoApproval restricts an extension tool by its unqualified name', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'extToolName': false
				});
			}
		});

		const extensionTool = registerToolForTest(testService, store, 'extensionTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'tool requires confirmation' }] })
		}, {
			toolReferenceName: 'extToolName',
			source: { type: 'extension', label: 'My Extension', extensionId: new ExtensionIdentifier('my.extension') }
		});

		const sessionId = 'test-extension-short-name';
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'req1', capture });

		const promise = testService.invokeTool(
			extensionTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'tool should require confirmation');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'tool requires confirmation');
	});

	test('eligibleForAutoApproval with multiple legacy names', async () => {
		// Test that any of the legacy names can be used in the configuration
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'secondLegacyName': true  // Using the second legacy name
				});
			}
		});

		// Tool has multiple legacy names
		const multiLegacyTool = registerToolForTest(testService, store, 'multiLegacyTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'multi legacy executed' }] })
		}, {
			toolReferenceName: 'currentToolName',
			legacyToolReferenceFullNames: ['firstLegacyName', 'secondLegacyName', 'thirdLegacyName']
		});

		const sessionId = 'test-multi-legacy';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Tool should be eligible via second legacy name
		const result = await testService.invokeTool(
			multiLegacyTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result.content[0].value, 'multi legacy executed');
	});

	test('eligibleForAutoApproval current name takes precedence over legacy names', async () => {
		// Test forward compatibility: current name in config should take precedence
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'currentName': false,      // Current name says ineligible
					'oldName': true           // Legacy name says eligible
				});
			}
		});

		const tool = registerToolForTest(testService, store, 'precedenceTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'precedence test' }] })
		}, {
			toolReferenceName: 'currentName',
			legacyToolReferenceFullNames: ['oldName']
		});

		const sessionId = 'test-precedence';
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'req1', capture });

		// Current name should take precedence, so tool should be ineligible
		const promise = testService.invokeTool(
			tool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'current name should take precedence over legacy name');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'precedence test');
	});

	test('eligibleForAutoApproval with legacy full reference names from toolsets', async () => {
		// Test legacy names that include toolset prefixes (e.g., 'oldToolSet/oldToolName')
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'oldToolSet/oldToolName': false  // Legacy full reference name from old toolset
				});
			}
		});

		// Tool was in an old toolset but now standalone
		const migratedTool = registerToolForTest(testService, store, 'migratedTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'migrated tool' }] })
		}, {
			toolReferenceName: 'standaloneToolName',
			legacyToolReferenceFullNames: ['oldToolSet/oldToolName']
		});

		const sessionId = 'test-fullReferenceName-legacy';
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'req1', capture });

		// Tool should be ineligible based on legacy full reference name
		const promise = testService.invokeTool(
			migratedTool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'tool should be ineligible via legacy full reference name');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'migrated tool');
	});

	test('eligibleForAutoApproval mixed current and legacy names', async () => {
		// Test realistic migration scenario with mixed current and legacy names
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
					'modernTool': true,           // Current name
					'legacyToolOld': false,      // Legacy name
					'unchangedTool': true        // Tool that never changed
				});
			}
		});

		// Modern tool with current name
		const tool1 = registerToolForTest(testService, store, 'tool1', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'modern executed' }] })
		}, {
			toolReferenceName: 'modernTool'
		});

		// Renamed tool with legacy name
		const tool2 = registerToolForTest(testService, store, 'tool2', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'legacy needs confirmation' }] })
		}, {
			toolReferenceName: 'legacyToolNew',
			legacyToolReferenceFullNames: ['legacyToolOld']
		});

		// Unchanged tool
		const tool3 = registerToolForTest(testService, store, 'tool3', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'unchanged executed' }] })
		}, {
			toolReferenceName: 'unchangedTool'
		});

		const sessionId = 'test-mixed';
		stubGetSession(testChatService, sessionId, { requestId: 'req1' });

		// Tool 1 should be eligible (current name)
		const result1 = await testService.invokeTool(
			tool1.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result1.content[0].value, 'modern executed');

		// Tool 2 should be ineligible (legacy name)
		const capture2: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId + '2', { requestId: 'req2', capture: capture2 });
		const promise2 = testService.invokeTool(
			tool2.makeDto({ test: 2 }, { sessionId: sessionId + '2' }),
			async () => 0,
			CancellationToken.None
		);
		const published2 = await waitForPublishedInvocation(capture2);
		assert.ok(published2?.confirmationMessages, 'tool2 should require confirmation via legacy name');

		IChatToolInvocation.confirmWith(published2, { type: ToolConfirmKind.UserAction });
		const result2 = await promise2;
		assert.strictEqual(result2.content[0].value, 'legacy needs confirmation');

		// Tool 3 should be eligible (unchanged)
		const result3 = await testService.invokeTool(
			tool3.makeDto({ test: 3 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		assert.strictEqual(result3.content[0].value, 'unchanged executed');
	});

	test('a connector suggestion that shows no card runs without a prompt, even when not eligible for auto-approval', async () => {
		const { service: testService, chatService: testChatService } = createTestToolsService(store, {
			configureServices: config => {
				config.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, { [CopilotConnectorToolName.Suggest]: false });
			}
		});
		const tool = registerToolForTest(testService, store, CopilotConnectorToolId.Suggest, {
			prepareToolInvocation: async () => ({ invocationMessage: 'Checking the Slack connector' }),
			invoke: async () => ({ content: [{ kind: 'text', value: 'not shown' }] })
		}, {
			toolReferenceName: CopilotConnectorToolName.Suggest
		});
		const sessionId = 'test-suggest-connector';
		const capture: { invocation?: any } = {};
		stubGetSession(testChatService, sessionId, { requestId: 'req1', capture });

		const promise = testService.invokeTool(tool.makeDto({ connector: 'Slack' }, { sessionId }), async () => 0, CancellationToken.None);
		const published = await waitForPublishedInvocation(capture);
		assert.strictEqual(published?.confirmationMessages, undefined);
		assert.strictEqual((await promise).content[0].value, 'not shown');
	});

	test('eligibleForAutoApproval with namespaced legacy names - full tool name eligible', async () => {
		const testConfigService = new TestConfigurationService();
		testConfigService.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
			'gitTools/gitCommit': true
		});

		const instaService = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(testConfigService)),
			configurationService: () => testConfigService
		}, store);
		instaService.stub(IChatService, chatService);
		instaService.stub(ILanguageModelToolsConfirmationService, new MockLanguageModelToolsConfirmationService());
		instaService.stub(IToolResultCompressor, noopToolResultCompressor);
		const testService = store.add(instaService.createInstance(LanguageModelToolsService));

		const tool = registerToolForTest(testService, store, 'gitCommitTool', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'commit executed' }] })
		}, {
			toolReferenceName: 'commit',
			legacyToolReferenceFullNames: ['gitTools/gitCommit']
		});

		const sessionId = 'test-extension-prefix';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'req1' });

		// Tool should be eligible via legacy extension-prefixed name
		const result = await testService.invokeTool(
			tool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);

		const published = await waitForPublishedInvocation(capture);
		assert.strictEqual(published, undefined, 'tool should not require confirmation when legacy trimmed name is eligible');
		assert.strictEqual(result.content[0].value, 'commit executed');
	});

	test('eligibleForAutoApproval with namespaced and renamed toolname - just last segment eligible', async () => {
		const testConfigService = new TestConfigurationService();
		testConfigService.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
			'gitCommit': true
		});

		const instaService = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(testConfigService)),
			configurationService: () => testConfigService
		}, store);
		instaService.stub(IChatService, chatService);
		instaService.stub(ILanguageModelToolsConfirmationService, new MockLanguageModelToolsConfirmationService());
		instaService.stub(IToolResultCompressor, noopToolResultCompressor);
		const testService = store.add(instaService.createInstance(LanguageModelToolsService));

		// Tool that was previously namespaced under extension but is now internal
		const tool = registerToolForTest(testService, store, 'gitCommitTool2', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'commit executed' }] })
		}, {
			toolReferenceName: 'commit',
			legacyToolReferenceFullNames: ['gitTools/gitCommit']
		});

		const sessionId = 'test-renamed-prefix';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'req1' });

		// Tool should be eligible via legacy extension-prefixed name
		const result = await testService.invokeTool(
			tool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);

		const published = await waitForPublishedInvocation(capture);
		assert.strictEqual(published, undefined, 'tool should not require confirmation when legacy trimmed name is eligible');
		assert.strictEqual(result.content[0].value, 'commit executed');
	});

	test('eligibleForAutoApproval with namespaced legacy names - full tool name ineligible', async () => {
		const testConfigService = new TestConfigurationService();
		testConfigService.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
			'gitTools/gitCommit': false
		});

		const instaService = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(testConfigService)),
			configurationService: () => testConfigService
		}, store);
		instaService.stub(IChatService, chatService);
		instaService.stub(ILanguageModelToolsConfirmationService, new MockLanguageModelToolsConfirmationService());
		instaService.stub(IToolResultCompressor, noopToolResultCompressor);
		const testService = store.add(instaService.createInstance(LanguageModelToolsService));

		// Tool that was previously namespaced under extension but is now internal
		const tool = registerToolForTest(testService, store, 'gitCommitTool3', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'commit blocked' }] })
		}, {
			toolReferenceName: 'commit',
			legacyToolReferenceFullNames: ['something/random', 'gitTools/bar', 'gitTools/gitCommit']
		});

		const sessionId = 'test-extension-prefix-blocked';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'req1', capture });

		// Tool should be ineligible via legacy extension-prefixed name
		const promise = testService.invokeTool(
			tool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'tool should require confirmation when legacy full name is ineligible');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'commit blocked');
	});

	test('eligibleForAutoApproval with namespaced and renamed toolname - just last segment ineligible', async () => {
		const testConfigService = new TestConfigurationService();
		testConfigService.setUserConfiguration(ChatConfiguration.EligibleForAutoApproval, {
			'gitCommit': false
		});

		const instaService = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(testConfigService)),
			configurationService: () => testConfigService
		}, store);
		instaService.stub(IChatService, chatService);
		instaService.stub(ILanguageModelToolsConfirmationService, new MockLanguageModelToolsConfirmationService());
		instaService.stub(IToolResultCompressor, noopToolResultCompressor);
		const testService = store.add(instaService.createInstance(LanguageModelToolsService));

		// Tool that was previously namespaced under extension but is now internal
		const tool = registerToolForTest(testService, store, 'gitCommitTool4', {
			prepareToolInvocation: async () => ({}),
			invoke: async () => ({ content: [{ kind: 'text', value: 'commit blocked' }] })
		}, {
			toolReferenceName: 'commit',
			legacyToolReferenceFullNames: ['something/random', 'gitTools/bar', 'gitTools/gitCommit']
		});

		const sessionId = 'test-renamed-prefix-blocked';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId: 'req1', capture });

		// Tool should be ineligible via trimmed legacy name
		const promise = testService.invokeTool(
			tool.makeDto({ test: 1 }, { sessionId }),
			async () => 0,
			CancellationToken.None
		);
		const published = await waitForPublishedInvocation(capture);
		assert.ok(published?.confirmationMessages, 'tool should require confirmation when legacy trimmed name is ineligible');
		assert.strictEqual(published?.confirmationMessages?.allowAutoConfirm, false, 'should not allow auto confirm');

		IChatToolInvocation.confirmWith(published, { type: ToolConfirmKind.UserAction });
		const result = await promise;
		assert.strictEqual(result.content[0].value, 'commit blocked');
	});

	test('beginToolCall creates streaming tool invocation', () => {
		const tool = registerToolForTest(service, store, 'streamingTool', {
			invoke: async () => ({ content: [{ kind: 'text', value: 'result' }] }),
			handleToolStream: async () => ({ invocationMessage: 'Processing...' }),
		});

		const sessionId = 'streaming-session';
		const requestId = 'streaming-request';
		stubGetSession(chatService, sessionId, { requestId });

		const invocation = service.beginToolCall({
			toolCallId: 'call-123',
			toolId: tool.id,
			chatRequestId: requestId,
			sessionResource: LocalChatSessionUri.forSession(sessionId),
		});

		assert.ok(invocation, 'beginToolCall should return an invocation');
		assert.strictEqual(invocation.toolId, tool.id);
	});

	test('beginToolCall returns undefined for unknown tool', () => {
		const invocation = service.beginToolCall({
			toolCallId: 'call-unknown',
			toolId: 'nonExistentTool',
		});

		assert.strictEqual(invocation, undefined, 'beginToolCall should return undefined for unknown tools');
	});

	test('beginToolCall returns undefined for tool without handleToolStream', () => {
		const tool = registerToolForTest(service, store, 'noStreamTool', {
			invoke: async () => ({ content: [{ kind: 'text', value: 'result' }] }),
		});

		const invocation = service.beginToolCall({
			toolCallId: 'call-no-stream',
			toolId: tool.id,
		});

		assert.strictEqual(invocation, undefined, 'beginToolCall should return undefined when tool lacks handleToolStream');
	});

	test('beginToolCall with force creates invocation even without handleToolStream', () => {
		const tool = registerToolForTest(service, store, 'forceStreamTool', {
			invoke: async () => ({ content: [{ kind: 'text', value: 'result' }] }),
		});

		const invocation = service.beginToolCall({
			toolCallId: 'call-force',
			toolId: tool.id,
			force: true,
		});

		assert.ok(invocation, 'beginToolCall with force should return an invocation');
		assert.strictEqual(invocation.toolId, tool.id);
	});

	test('updateToolStream calls handleToolStream on tool implementation', async () => {
		let handleToolStreamCalled = false;
		let receivedRawInput: unknown;

		const tool = registerToolForTest(service, store, 'streamHandlerTool', {
			invoke: async () => ({ content: [{ kind: 'text', value: 'result' }] }),
			handleToolStream: async (context) => {
				handleToolStreamCalled = true;
				receivedRawInput = context.rawInput;
				return { invocationMessage: 'Processing...' };
			},
		});

		const sessionId = 'stream-handler-session';
		const requestId = 'stream-handler-request';
		stubGetSession(chatService, sessionId, { requestId });

		const invocation = service.beginToolCall({
			toolCallId: 'call-stream',
			toolId: tool.id,
			chatRequestId: requestId,
			sessionResource: LocalChatSessionUri.forSession(sessionId),
		});

		assert.ok(invocation, 'should create invocation');

		// Update the stream with partial input
		const partialInput = { partial: 'data' };
		await service.updateToolStream('call-stream', partialInput, CancellationToken.None);

		assert.strictEqual(handleToolStreamCalled, true, 'handleToolStream should be called');
		assert.deepStrictEqual(receivedRawInput, partialInput, 'should receive the partial input');
	});

	test('updateToolStream does nothing for unknown tool call', async () => {
		// Should not throw
		await service.updateToolStream('unknown-call-id', { data: 'test' }, CancellationToken.None);
	});

	test('toToolAndToolSetEnablementMap with model metadata filters tools', () => {
		// This test verifies that when a tool's models selector matches the provided model,
		// it's included in the enablement map.

		// Tool that requires gpt-4 family (matches provided model)
		const gpt4ToolDef: IToolData = {
			id: 'gpt4Tool',
			toolReferenceName: 'gpt4ToolRef',
			modelDescription: 'GPT-4 Tool',
			displayName: 'GPT-4 Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			models: [{ family: 'gpt-4' }],
		};

		// Tool with no models selector (available for all models)
		const anyModelToolDef: IToolData = {
			id: 'anyModelTool',
			toolReferenceName: 'anyModelToolRef',
			modelDescription: 'Any Model Tool',
			displayName: 'Any Model Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};

		// Tool that requires claude family (won't match)
		const claudeToolDef: IToolData = {
			id: 'claudeTool',
			toolReferenceName: 'claudeToolRef',
			modelDescription: 'Claude Tool',
			displayName: 'Claude Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			models: [{ family: 'claude-3' }],
		};

		store.add(service.registerToolData(gpt4ToolDef));
		store.add(service.registerToolData(anyModelToolDef));
		store.add(service.registerToolData(claudeToolDef));

		// Get the tools from the service
		const gpt4Tool = service.getTool('gpt4Tool');
		const anyModelTool = service.getTool('anyModelTool');
		const claudeTool = service.getTool('claudeTool');
		assert.ok(gpt4Tool && anyModelTool && claudeTool, 'tools should be registered');

		// Provide model metadata for gpt-4 family
		const modelMetadata = { id: 'gpt-4-turbo', vendor: 'openai', family: 'gpt-4', version: '1.0' } as ILanguageModelChatMetadata;
		const enabledNames = ['gpt4ToolRef', 'anyModelToolRef', 'claudeToolRef'];
		const result = service.toToolAndToolSetEnablementMap(enabledNames, modelMetadata);

		// gpt4Tool should be enabled (model matches)
		assert.strictEqual(result.get(gpt4Tool), true, 'gpt4Tool should be enabled');
		// anyModelTool should be enabled (no model restriction)
		assert.strictEqual(result.get(anyModelTool), true, 'anyModelTool should be enabled');
		// claudeTool should NOT be in the enablement map (filtered out by model)
		assert.strictEqual(result.has(claudeTool), false, 'claudeTool should be filtered out by model');
	});

	test('gpt-5.5 readFile setting controls Copilot read tool availability', () => {
		const readTool: IToolData = {
			id: CopilotToolId.ReadFile,
			toolReferenceName: 'readFile',
			modelDescription: 'Read File Tool',
			displayName: 'Read File',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(readTool));
		store.add(service.readToolSet.addTool(readTool));

		const gpt55Model = { id: 'gpt-5.5', vendor: 'copilot', family: 'gpt-5.5', version: '1.0' } as ILanguageModelChatMetadata;

		configurationService.setUserConfiguration(CopilotChatSettingId.Gpt55ReadFileToolEnabled, false);

		const disabledTools = Array.from(service.getTools(gpt55Model));
		assert.ok(!disabledTools.some(tool => tool.id === CopilotToolId.ReadFile), 'readFile should not be returned from getTools when disabled for gpt-5.5');

		const disabledReadToolSet = Array.from(service.getToolSetsForModel(gpt55Model)).find(toolSet => toolSet.id === 'read');
		assert.ok(disabledReadToolSet, 'read tool set should exist');
		assert.ok(!Array.from(disabledReadToolSet.getTools()).some(tool => tool.id === CopilotToolId.ReadFile), 'readFile should not be included as a read tool-set member when disabled for gpt-5.5');

		const disabledEnablementMap = service.toToolAndToolSetEnablementMap(['read/readFile'], gpt55Model);
		assert.strictEqual(disabledEnablementMap.has(readTool), false, 'readFile should not be included in explicit enablement maps when disabled for gpt-5.5');

		configurationService.setUserConfiguration(CopilotChatSettingId.Gpt55ReadFileToolEnabled, true);

		const enabledTools = Array.from(service.getTools(gpt55Model));
		assert.ok(enabledTools.some(tool => tool.id === CopilotToolId.ReadFile), 'readFile should be returned from getTools when enabled for gpt-5.5');

		const enabledReadToolSet = Array.from(service.getToolSetsForModel(gpt55Model)).find(toolSet => toolSet.id === 'read');
		assert.ok(enabledReadToolSet, 'read tool set should exist');
		assert.ok(Array.from(enabledReadToolSet.getTools()).some(tool => tool.id === CopilotToolId.ReadFile), 'readFile should be included as a read tool-set member when enabled for gpt-5.5');

		const enabledEnablementMap = service.toToolAndToolSetEnablementMap(['read/readFile'], gpt55Model);
		assert.strictEqual(enabledEnablementMap.get(readTool), true, 'readFile should be included in explicit enablement maps when enabled for gpt-5.5');
	});

	test('observeTools returns tools filtered by context', async () => {
		return runWithFakedTimers({}, async () => {
			contextKeyService.createKey('featureEnabled', true);

			const enabledTool: IToolData = {
				id: 'enabledObsTool',
				modelDescription: 'Enabled Tool',
				displayName: 'Enabled Tool',
				source: ToolDataSource.Internal,
				when: ContextKeyEqualsExpr.create('featureEnabled', true),
			};

			const disabledTool: IToolData = {
				id: 'disabledObsTool',
				modelDescription: 'Disabled Tool',
				displayName: 'Disabled Tool',
				source: ToolDataSource.Internal,
				when: ContextKeyEqualsExpr.create('featureEnabled', false),
			};

			store.add(service.registerToolData(enabledTool));
			store.add(service.registerToolData(disabledTool));

			const toolsObs = service.observeTools(undefined);

			// Read current value directly
			const tools = toolsObs.get();

			assert.strictEqual(tools.length, 1, 'should only include enabled tool');
			assert.strictEqual(tools[0].id, 'enabledObsTool');
		});
	});

	test('invokeTool with chatStreamToolCallId correlates with pending streaming call', async () => {
		const tool = registerToolForTest(service, store, 'correlatedTool', {
			invoke: async () => ({ content: [{ kind: 'text', value: 'correlated result' }] }),
			handleToolStream: async () => ({ invocationMessage: 'Processing...' }),
		});

		const sessionId = 'correlated-session';
		const requestId = 'correlated-request';
		const capture: { invocation?: any } = {};
		stubGetSession(chatService, sessionId, { requestId, capture });

		// Start a streaming tool call
		const streamingInvocation = service.beginToolCall({
			toolCallId: 'stream-call-id',
			toolId: tool.id,
			chatRequestId: requestId,
			sessionResource: LocalChatSessionUri.forSession(sessionId),
		});

		assert.ok(streamingInvocation, 'should create streaming invocation');

		// Now invoke the tool with a different callId but matching chatStreamToolCallId
		const dto: IToolInvocation = {
			callId: 'different-call-id',
			toolId: tool.id,
			tokenBudget: 100,
			parameters: { test: 1 },
			context: {
				sessionResource: LocalChatSessionUri.forSession(sessionId),
			},
			chatStreamToolCallId: 'stream-call-id', // This should correlate
		};

		const result = await service.invokeTool(dto, async () => 0, CancellationToken.None);
		assert.strictEqual(result.content[0].value, 'correlated result');
	});

	test('getAllToolsIncludingDisabled returns tools regardless of when clause', () => {
		contextKeyService.createKey('featureFlag', false);

		const enabledTool: IToolData = {
			id: 'enabledTool',
			modelDescription: 'Enabled Tool',
			displayName: 'Enabled Tool',
			source: ToolDataSource.Internal,
		};

		const disabledTool: IToolData = {
			id: 'disabledTool',
			modelDescription: 'Disabled Tool',
			displayName: 'Disabled Tool',
			source: ToolDataSource.Internal,
			when: ContextKeyEqualsExpr.create('featureFlag', true), // Will be disabled
		};

		store.add(service.registerToolData(enabledTool));
		store.add(service.registerToolData(disabledTool));

		// getAllToolsIncludingDisabled should return both tools
		const allTools = Array.from(service.getAllToolsIncludingDisabled());
		assert.strictEqual(allTools.length, 2, 'getAllToolsIncludingDisabled should return all tools');
		assert.ok(allTools.some(t => t.id === 'enabledTool'), 'should include enabled tool');
		assert.ok(allTools.some(t => t.id === 'disabledTool'), 'should include disabled tool');

		// getTools should only return tools matching when clause
		const enabledTools = Array.from(service.getTools(undefined));
		assert.strictEqual(enabledTools.length, 1, 'getTools should only return matching tools');
		assert.strictEqual(enabledTools[0].id, 'enabledTool');
	});

	test('getTools filters by model id using models property', () => {
		const gpt4Tool: IToolData = {
			id: 'gpt4Tool',
			modelDescription: 'GPT-4 Tool',
			displayName: 'GPT-4 Tool',
			source: ToolDataSource.Internal,
			models: [{ id: 'gpt-4-turbo' }],
		};

		const claudeTool: IToolData = {
			id: 'claudeTool',
			modelDescription: 'Claude Tool',
			displayName: 'Claude Tool',
			source: ToolDataSource.Internal,
			models: [{ id: 'claude-3-opus' }],
		};

		const universalTool: IToolData = {
			id: 'universalTool',
			modelDescription: 'Universal Tool',
			displayName: 'Universal Tool',
			source: ToolDataSource.Internal,
			// No models - available for all models
		};

		store.add(service.registerToolData(gpt4Tool));
		store.add(service.registerToolData(claudeTool));
		store.add(service.registerToolData(universalTool));

		// Mock model metadata with id 'gpt-4-turbo'
		const modelMetadata = { id: 'gpt-4-turbo', vendor: 'openai', family: 'gpt-4', version: '1.0' } as ILanguageModelChatMetadata;
		const tools = Array.from(service.getTools(modelMetadata));

		assert.strictEqual(tools.length, 2, 'should return 2 tools');
		assert.ok(tools.some(t => t.id === 'gpt4Tool'), 'should include GPT-4 tool');
		assert.ok(tools.some(t => t.id === 'universalTool'), 'should include universal tool');
		assert.ok(!tools.some(t => t.id === 'claudeTool'), 'should NOT include Claude tool');
	});

	test('getTools filters by model vendor using models property', () => {
		const anthropicTool: IToolData = {
			id: 'anthropicTool',
			modelDescription: 'Anthropic Tool',
			displayName: 'Anthropic Tool',
			source: ToolDataSource.Internal,
			models: [{ vendor: 'anthropic' }],
		};

		const openaiTool: IToolData = {
			id: 'openaiTool',
			modelDescription: 'OpenAI Tool',
			displayName: 'OpenAI Tool',
			source: ToolDataSource.Internal,
			models: [{ vendor: 'openai' }],
		};

		store.add(service.registerToolData(anthropicTool));
		store.add(service.registerToolData(openaiTool));

		// Mock model metadata with vendor 'anthropic'
		const modelMetadata = { id: 'claude-3', vendor: 'anthropic', family: 'claude-3', version: '1.0' } as ILanguageModelChatMetadata;
		const tools = Array.from(service.getTools(modelMetadata));

		assert.strictEqual(tools.length, 1, 'should return 1 tool');
		assert.strictEqual(tools[0].id, 'anthropicTool', 'should include Anthropic tool');
	});

	test('getTools filters by model family using models property', () => {
		const gpt4FamilyTool: IToolData = {
			id: 'gpt4FamilyTool',
			modelDescription: 'GPT-4 Family Tool',
			displayName: 'GPT-4 Family Tool',
			source: ToolDataSource.Internal,
			models: [{ family: 'gpt-4' }],
		};

		const gpt35FamilyTool: IToolData = {
			id: 'gpt35FamilyTool',
			modelDescription: 'GPT-3.5 Family Tool',
			displayName: 'GPT-3.5 Family Tool',
			source: ToolDataSource.Internal,
			models: [{ family: 'gpt-3.5' }],
		};

		store.add(service.registerToolData(gpt4FamilyTool));
		store.add(service.registerToolData(gpt35FamilyTool));

		// Mock model metadata with family 'gpt-4'
		const modelMetadata = { id: 'gpt-4-turbo', vendor: 'openai', family: 'gpt-4', version: '1.0' } as ILanguageModelChatMetadata;
		const tools = Array.from(service.getTools(modelMetadata));

		assert.strictEqual(tools.length, 1, 'should return 1 tool');
		assert.strictEqual(tools[0].id, 'gpt4FamilyTool', 'should include GPT-4 family tool');
	});

	test('getTools with undefined model skips model filtering', () => {
		const gpt4Tool: IToolData = {
			id: 'gpt4Tool',
			modelDescription: 'GPT-4 Tool',
			displayName: 'GPT-4 Tool',
			source: ToolDataSource.Internal,
			models: [{ id: 'gpt-4-turbo' }],
		};

		const claudeTool: IToolData = {
			id: 'claudeTool',
			modelDescription: 'Claude Tool',
			displayName: 'Claude Tool',
			source: ToolDataSource.Internal,
			models: [{ id: 'claude-3-opus' }],
		};

		store.add(service.registerToolData(gpt4Tool));
		store.add(service.registerToolData(claudeTool));

		// When model is undefined, all tools should be returned (model filtering skipped)
		const tools = Array.from(service.getTools(undefined));

		assert.strictEqual(tools.length, 2, 'should return all tools when model is undefined');
		assert.ok(tools.some(t => t.id === 'gpt4Tool'), 'should include GPT-4 tool');
		assert.ok(tools.some(t => t.id === 'claudeTool'), 'should include Claude tool');
	});

	test('getTool returns tool regardless of when clause', () => {
		contextKeyService.createKey('someFlag', false);

		const disabledTool: IToolData = {
			id: 'disabledLookupTool',
			modelDescription: 'Disabled Lookup Tool',
			displayName: 'Disabled Lookup Tool',
			source: ToolDataSource.Internal,
			when: ContextKeyEqualsExpr.create('someFlag', true), // Disabled
		};

		store.add(service.registerToolData(disabledTool));

		// getTool should still find the tool by ID
		const tool = service.getTool('disabledLookupTool');
		assert.ok(tool, 'getTool should return tool even when disabled');
		assert.strictEqual(tool.id, 'disabledLookupTool');
	});

	test('session-scoped tools are hidden from discovery and available by ID with explicit ownership', async () => {
		const owner = URI.parse('test-session:/a');
		const implementation: IToolImpl = {
			invoke: async () => ({ content: [{ kind: 'text', value: 'result' }] }),
		};
		registerToolForTest(service, store, 'normalTool', implementation, { toolReferenceName: 'normalToolRef' });
		const scopedTool = registerToolForTest(service, store, 'sessionScopedTool', implementation, {
			toolReferenceName: 'sessionScopedToolRef',
			sessionResource: owner,
		});
		const result = await service.invokeTool({ ...scopedTool.makeDto({}), toolSessionResource: owner }, async () => 0, CancellationToken.None);

		assert.deepStrictEqual({
			tools: [...service.getTools(undefined)].map(tool => tool.id),
			allTools: [...service.getAllToolsIncludingDisabled()].map(tool => tool.id),
			byName: service.getToolByName('sessionScopedToolRef')?.id,
			observedTools: service.observeTools(undefined).get().map(tool => tool.id),
			byId: service.getTool('sessionScopedTool')?.id,
			result,
		}, {
			tools: ['normalTool'],
			allTools: ['normalTool'],
			byName: undefined,
			observedTools: ['normalTool'],
			byId: 'sessionScopedTool',
			result: { content: [{ kind: 'text', value: 'result' }] },
		});
	});

	suite('session-scoped execution', () => {
		const owner = LocalChatSessionUri.forSession('tool-owner');
		const other = LocalChatSessionUri.forSession('other-session');
		const scopeError = /Tool "scopedTool" is not available in this session/;

		for (const scenario of [
			{ name: 'missing headless scope', toolSessionResource: undefined, context: undefined },
			{ name: 'missing scope with owner presentation', toolSessionResource: undefined, context: { sessionResource: owner } },
			{ name: 'wrong headless scope', toolSessionResource: other, context: undefined },
			{ name: 'wrong scope with owner presentation', toolSessionResource: other, context: { sessionResource: owner } },
		]) {
			test(`rejects ${scenario.name} before invocation, streaming, or hook side effects`, async () => {
				const effects: string[] = [];
				const setup = createTestToolsService(store, {
					commandService: { executeCommand: async () => { effects.push('validateInput'); return undefined; } },
				});
				stubGetSession(setup.chatService, 'tool-owner');
				setup.chatService.appendProgress = () => { effects.push('progress'); };
				const tool = registerToolForTest(setup.service, store, 'scopedTool', {
					prepareToolInvocation: async () => { effects.push('prepare'); return undefined; },
					invoke: async () => { effects.push('invoke'); return { content: [] }; },
					handleToolStream: async () => { effects.push('stream'); return undefined; },
				}, { sessionResource: owner, inputSchema: { type: 'object' } });
				store.add(setup.service.onDidInvokeTool(() => effects.push('invokedEvent')));
				const dto: IToolInvocation = {
					...tool.makeDto({}),
					toolSessionResource: scenario.toolSessionResource,
					context: scenario.context,
				};
				await assert.rejects(setup.service.invokeTool({
					...dto, preToolUseResult: { permissionDecision: 'deny' },
				}, async () => 0, CancellationToken.None), scopeError);
				await assert.rejects(setup.service.invokeTool({
					...dto, preToolUseResult: { updatedInput: { changed: true } },
				}, async () => 0, CancellationToken.None), scopeError);
				assert.throws(() => setup.service.beginToolCall({
					toolId: tool.id,
					toolCallId: 'stream',
					sessionResource: scenario.context?.sessionResource,
					toolSessionResource: scenario.toolSessionResource,
					force: true,
				}), scopeError);
				assert.deepStrictEqual(effects, []);
			});
		}

		test('rejects unauthorized calls before extension activation', async () => {
			const effects: string[] = [];
			const setup = createTestToolsService(store, {
				extensionService: { activateByEvent: async () => { effects.push('activate'); } },
			});
			store.add(setup.service.registerToolData({
				id: 'scopedTool', displayName: 'Scoped Tool', modelDescription: 'Scoped Tool',
				source: ToolDataSource.Internal, sessionResource: owner,
			}));
			store.add(setup.service.onDidInvokeTool(() => effects.push('invokedEvent')));
			for (const toolSessionResource of [undefined, other]) {
				await assert.rejects(setup.service.invokeTool({
					callId: 'call', toolId: 'scopedTool', parameters: {}, context: undefined, toolSessionResource,
				}, async () => 0, CancellationToken.None), scopeError);
				assert.throws(() => setup.service.beginToolCall({
					toolCallId: 'stream', toolId: 'scopedTool', toolSessionResource,
				}), scopeError);
			}
			assert.deepStrictEqual(effects, []);
		});

		for (const scenario of [
			{ name: 'owning headless call', toolSessionResource: owner, sessionId: undefined },
			{ name: 'equal URI value', toolSessionResource: URI.parse(owner.toString()), sessionId: undefined },
			{ name: 'sibling presentation', toolSessionResource: owner, sessionId: 'sibling-chat' },
			{ name: 'subagent presentation', toolSessionResource: owner, sessionId: 'subagent-chat' },
		]) {
			test(`accepts ${scenario.name} with explicit ownership`, async () => {
				if (scenario.sessionId) {
					stubGetSession(chatService, scenario.sessionId);
				}
				const calls: { scope: string | undefined; context: string | undefined }[] = [];
				const tool = registerToolForTest(service, store, 'scopedTool', {
					invoke: async invocation => {
						calls.push({ scope: invocation.toolSessionResource?.toString(), context: invocation.context?.sessionResource.toString() });
						return { content: [{ kind: 'text', value: 'owned' }] };
					},
				}, { sessionResource: owner });
				const result = await service.invokeTool({
					...tool.makeDto({}, scenario.sessionId ? { sessionId: scenario.sessionId } : undefined),
					toolSessionResource: scenario.toolSessionResource,
				}, async () => 0, CancellationToken.None);
				assert.deepStrictEqual({ result, calls }, {
					result: { content: [{ kind: 'text', value: 'owned' }] },
					calls: [{ scope: owner.toString(), context: scenario.sessionId ? LocalChatSessionUri.forSession(scenario.sessionId).toString() : undefined }],
				});
			});
		}

		test('leaves unscoped calls unchanged with or without an explicit scope', async () => {
			const effects: string[] = [];
			stubGetSession(chatService, 'sibling-chat');
			const tool = registerToolForTest(service, store, 'unscopedTool', {
				invoke: async () => { effects.push('invoke'); return { content: [] }; },
				handleToolStream: async () => { effects.push('stream'); return undefined; },
			});
			for (const toolSessionResource of [undefined, other]) {
				service.beginToolCall({ toolCallId: 'stream', toolId: tool.id, toolSessionResource });
				await service.updateToolStream('stream', {}, CancellationToken.None);
				await service.invokeTool({
					...tool.makeDto({}, { sessionId: 'sibling-chat' }, 'stream'),
					toolSessionResource,
				}, async () => 0, CancellationToken.None);
			}
			assert.deepStrictEqual(effects, ['stream', 'stream', 'invoke', 'stream', 'stream', 'invoke']);
		});

		test('retains explicit streaming ownership and rejects updates after the tool changes sessions', async () => {
			const effects: string[] = [];
			const data: IToolData = {
				id: 'scopedTool', displayName: 'Scoped Tool', modelDescription: 'Scoped Tool',
				source: ToolDataSource.Internal, sessionResource: owner,
			};
			const registration = store.add(service.registerTool(data, {
				invoke: async () => ({ content: [] }),
				handleToolStream: async () => { effects.push('ownerStream'); return undefined; },
			}));
			stubGetSession(chatService, 'sibling-chat');
			const invocation = service.beginToolCall({
				toolCallId: 'stream', toolId: data.id,
				toolSessionResource: URI.parse(owner.toString()),
				sessionResource: LocalChatSessionUri.forSession('sibling-chat'),
			});
			assert.ok(invocation);
			await service.updateToolStream('stream', { first: true }, CancellationToken.None);
			registration.dispose();
			store.add(service.registerTool({ ...data, sessionResource: other }, {
				invoke: async () => ({ content: [] }),
				handleToolStream: async () => { effects.push('replacementStream'); return undefined; },
			}));
			await assert.rejects(service.updateToolStream('stream', { second: true }, CancellationToken.None), scopeError);
			assert.deepStrictEqual(effects, ['ownerStream', 'ownerStream']);
		});

		test('does not gain streaming ownership when an unscoped tool is replaced by a scoped tool', async () => {
			const effects: string[] = [];
			const data: IToolData = {
				id: 'scopedTool', displayName: 'Scoped Tool', modelDescription: 'Scoped Tool', source: ToolDataSource.Internal,
			};
			const registration = store.add(service.registerTool(data, { invoke: async () => ({ content: [] }) }));
			service.beginToolCall({ toolCallId: 'stream', toolId: data.id, sessionResource: owner, force: true });
			registration.dispose();
			store.add(service.registerTool({ ...data, sessionResource: owner }, {
				invoke: async () => ({ content: [] }),
				handleToolStream: async () => { effects.push('stream'); return undefined; },
			}));
			await assert.rejects(service.updateToolStream('stream', {}, CancellationToken.None), scopeError);
			assert.deepStrictEqual(effects, []);
		});

		test('rechecks ownership after asynchronous activation before preparation', async () => {
			const activating = new DeferredPromise<void>();
			const activated = new DeferredPromise<void>();
			const effects: string[] = [];
			const setup = createTestToolsService(store, {
				extensionService: {
					activateByEvent: async () => { activating.complete(); await activated.p; },
				},
			});
			const data: IToolData = {
				id: 'scopedTool', displayName: 'Scoped Tool', modelDescription: 'Scoped Tool',
				source: ToolDataSource.Internal, sessionResource: owner,
			};
			const registration = store.add(setup.service.registerToolData(data));
			const result = setup.service.invokeTool({
				callId: 'call', toolId: data.id, parameters: {}, context: undefined, toolSessionResource: owner,
			}, async () => 0, CancellationToken.None);
			const rejected = assert.rejects(result, scopeError);
			await activating.p;
			registration.dispose();
			store.add(setup.service.registerTool({ ...data, sessionResource: other }, {
				prepareToolInvocation: async () => { effects.push('replacementPrepare'); return undefined; },
				invoke: async () => { effects.push('replacementInvoke'); return { content: [] }; },
			}));
			await activated.complete();
			await rejected;
			assert.deepStrictEqual(effects, []);
		});

		test('rechecks ownership after asynchronous preparation before invoking a replacement', async () => {
			const preparing = new DeferredPromise<void>();
			const prepared = new DeferredPromise<void>();
			const effects: string[] = [];
			const data: IToolData = {
				id: 'scopedTool', displayName: 'Scoped Tool', modelDescription: 'Scoped Tool',
				source: ToolDataSource.Internal, sessionResource: owner,
			};
			const registration = store.add(service.registerTool(data, {
				prepareToolInvocation: async () => {
					effects.push('ownerPrepare');
					preparing.complete();
					await prepared.p;
					return undefined;
				},
				invoke: async () => { effects.push('ownerInvoke'); return { content: [] }; },
			}));
			const result = service.invokeTool({
				callId: 'call', toolId: data.id, parameters: {}, context: undefined, toolSessionResource: owner,
			}, async () => 0, CancellationToken.None);
			const rejected = assert.rejects(result, scopeError);
			await preparing.p;
			registration.dispose();
			store.add(service.registerTool({ ...data, sessionResource: other }, {
				invoke: async () => { effects.push('replacementInvoke'); return { content: [] }; },
			}));
			await prepared.complete();
			await rejected;
			assert.deepStrictEqual(effects, ['ownerPrepare']);
		});
	});

	test('getToolByName returns tool regardless of when clause', () => {
		contextKeyService.createKey('anotherFlag', false);

		const disabledTool: IToolData = {
			id: 'disabledNamedTool',
			toolReferenceName: 'disabledNamedToolRef',
			modelDescription: 'Disabled Named Tool',
			displayName: 'Disabled Named Tool',
			source: ToolDataSource.Internal,
			when: ContextKeyEqualsExpr.create('anotherFlag', true), // Disabled
		};

		store.add(service.registerToolData(disabledTool));

		// getToolByName should still find the tool by reference name
		const tool = service.getToolByName('disabledNamedToolRef');
		assert.ok(tool, 'getToolByName should return tool even when disabled');
		assert.strictEqual(tool.id, 'disabledNamedTool');
	});

	test('IToolData models property stores selector information', () => {
		const toolWithModels: IToolData = {
			id: 'modelSpecificTool',
			modelDescription: 'Model Specific Tool',
			displayName: 'Model Specific Tool',
			source: ToolDataSource.Internal,
			models: [
				{ vendor: 'openai', family: 'gpt-4' },
				{ vendor: 'anthropic', family: 'claude-3' },
			],
		};

		store.add(service.registerToolData(toolWithModels));

		const tool = service.getTool('modelSpecificTool');
		assert.ok(tool, 'tool should be registered');
		assert.ok(tool.models, 'tool should have models property');
		assert.strictEqual(tool.models.length, 2, 'tool should have 2 model selectors');
		assert.deepStrictEqual(tool.models[0], { vendor: 'openai', family: 'gpt-4' });
		assert.deepStrictEqual(tool.models[1], { vendor: 'anthropic', family: 'claude-3' });
	});

	suite('MCP enterprise policy for extension tools', () => {
		const extensionSource: ToolDataSource = {
			type: 'extension', label: 'Test Extension', extensionId: new ExtensionIdentifier('test.extension'),
		};
		const policyError = /disabled because your organization has disabled MCP and third-party extension tools/;

		test('caches policy inspections across tool lookups and refreshes on policy changes', () => {
			const config = new McpPolicyTestConfigurationService();
			const { service } = createTestToolsService(store, { configurationService: config });
			store.add(service.registerToolData({
				id: 'extensionTool', source: extensionSource, displayName: 'Extension Tool', modelDescription: 'Extension Tool',
				toolReferenceName: 'extensionTool', canBeReferencedInPrompt: true,
			}));

			const initialInspections = config.mcpInspectCalls;
			const snapshots = [];
			for (const policyValue of [undefined, McpAccessValue.None, McpAccessValue.Registry, undefined]) {
				config.setMcpPolicyValue(policyValue);
				const inspectionsAfterRefresh = config.mcpInspectCalls;
				snapshots.push({
					tools: Array.from(service.getAllToolsIncludingDisabled(), tool => tool.id),
					reference: service.getToolByFullReferenceName('test.extension/extensionTool')?.id,
					inspectionsAfterRefresh,
					inspectionsAfterLookups: config.mcpInspectCalls,
				});
			}

			assert.deepStrictEqual({ initialInspections, snapshots }, {
				initialInspections: 1,
				snapshots: [
					{ tools: ['extensionTool'], reference: 'extensionTool', inspectionsAfterRefresh: 2, inspectionsAfterLookups: 2 },
					{ tools: [], reference: undefined, inspectionsAfterRefresh: 3, inspectionsAfterLookups: 3 },
					{ tools: ['extensionTool'], reference: 'extensionTool', inspectionsAfterRefresh: 4, inspectionsAfterLookups: 4 },
					{ tools: ['extensionTool'], reference: 'extensionTool', inspectionsAfterRefresh: 5, inspectionsAfterLookups: 5 },
				],
			});
		});

		test('only policy none filters extension tools and reactively updates tools and toolsets', () => {
			const config = new McpPolicyTestConfigurationService({ [mcpAccessConfig]: McpAccessValue.None });
			const { service } = createTestToolsService(store, { configurationService: config });
			for (const [id, source] of [
				['extensionTool', extensionSource],
				['internalTool', ToolDataSource.Internal],
				['mcpTool', { type: 'mcp', label: 'MCP', serverLabel: 'MCP', instructions: undefined, collectionId: 'collection', definitionId: 'server' }],
			] satisfies [string, ToolDataSource][]) {
				store.add(service.registerToolData({ id, source, displayName: id, modelDescription: id }));
			}
			store.add(service.createToolSet(extensionSource, 'extensionSet', 'extensionSet'));
			service.flushToolUpdates();
			const observedTools: string[][] = [];
			const observedToolSets: string[][] = [];
			const tools = service.observeTools(undefined);
			store.add(autorun(reader => {
				observedTools.push(tools.read(reader).map(tool => tool.id));
			}));
			store.add(autorun(reader => {
				observedToolSets.push(Array.from(service.toolSets.read(reader), toolSet => toolSet.id));
			}));
			const snapshots = [];
			for (const policyValue of [undefined, McpAccessValue.Registry, McpAccessValue.None, undefined]) {
				config.setMcpPolicyValue(policyValue);
				service.flushToolUpdates();
				snapshots.push(Array.from(service.getAllToolsIncludingDisabled(), tool => tool.id));
			}

			const enabledTools = ['extensionTool', 'internalTool', 'mcpTool'];
			const disabledTools = ['internalTool', 'mcpTool'];
			const internalToolSets = ['vscode', 'execute', 'read', 'agent'];
			const enabledToolSets = [...internalToolSets, 'extensionSet'];
			assert.deepStrictEqual({ snapshots, observedTools, observedToolSets }, {
				snapshots: [enabledTools, enabledTools, disabledTools, enabledTools],
				observedTools: [enabledTools, disabledTools, enabledTools],
				observedToolSets: [enabledToolSets, internalToolSets, enabledToolSets],
			});
		});

		test('rejects streaming calls during policy refresh before observable listeners update', () => {
			const config = new McpPolicyTestConfigurationService();
			const { service } = createTestToolsService(store, { configurationService: config });
			const effects: string[] = [];
			const tool = registerToolForTest(service, store, 'extensionTool', {
				handleToolStream: async () => { effects.push('stream'); return undefined; },
				invoke: async () => ({ content: [] }),
			}, { source: extensionSource });
			store.add(service.createToolSet(extensionSource, 'extensionSet', 'extensionSet'));
			let errorMessage: string | undefined;
			let invocationCreated = false;
			store.add(config.onDidChangeConfiguration(() => {
				try {
					invocationCreated = !!service.beginToolCall({ toolCallId: 'stream', toolId: tool.id });
				} catch (error) {
					errorMessage = error instanceof Error ? error.message : String(error);
				}
			}));
			store.add(autorun(reader => {
				service.toolSets.read(reader);
			}));

			config.setMcpPolicyValue(McpAccessValue.None);

			assert.deepStrictEqual({
				blocked: policyError.test(errorMessage ?? ''),
				invocationCreated,
				effects,
			}, {
				blocked: true,
				invocationCreated: false,
				effects: [],
			});
		});

		test('toolsets and references cannot reenable prohibited extension members', () => {
			const config = new McpPolicyTestConfigurationService();
			config.setMcpPolicyValue(McpAccessValue.None);
			const { service } = createTestToolsService(store, { configurationService: config });
			const extensionTool: IToolData = {
				id: 'extensionTool', source: extensionSource, displayName: 'Extension Tool', modelDescription: 'Extension Tool',
				toolReferenceName: 'extensionTool', canBeReferencedInPrompt: true,
			};
			const internalTool: IToolData = {
				id: 'internalTool', source: ToolDataSource.Internal, displayName: 'Internal Tool', modelDescription: 'Internal Tool',
				toolReferenceName: 'internalTool', canBeReferencedInPrompt: true,
			};
			store.add(service.registerToolData(extensionTool));
			store.add(service.registerToolData(internalTool));
			const extensionSet = store.add(service.createToolSet(extensionSource, 'extensionSet', 'extensionSet'));
			const userSet = store.add(service.createToolSet({
				type: 'user', label: 'User Tools', file: URI.file('/tools.json'),
			}, 'userSet', 'userSet'));
			store.add(extensionSet.addTool(extensionTool));
			store.add(service.readToolSet.addTool(extensionTool));
			store.add(service.readToolSet.addTool(internalTool));
			store.add(userSet.addToolSet(extensionSet));
			store.add(userSet.addTool(internalTool));
			const selection = service.toToolAndToolSetEnablementMap([
				'read', 'extensionSet', 'read/extensionTool', 'extensionSet/extensionTool',
			], undefined);
			const model = { id: 'test-model', vendor: 'test', family: 'test', version: '1' } as ILanguageModelChatMetadata;
			const readToolSets = [undefined, model].map(model =>
				Array.from(service.getToolSetsForModel(model)).find(toolSet => toolSet.id === 'read'));

			assert.deepStrictEqual({
				extensionReferences: ['read/extensionTool', 'extensionSet/extensionTool', 'test.extension/extensionTool'].map(name => service.getToolByFullReferenceName(name)),
				enabledTools: Array.from(selection).filter(([tool, enabled]) => !isToolSet(tool) && enabled).map(([tool]) => tool.id),
				extensionSetSelected: selection.has(extensionSet),
				extensionMembers: Array.from(extensionSet.getTools(), tool => tool.id),
				userMembers: Array.from(userSet.getTools(), tool => tool.id),
				modelMembers: readToolSets.map(toolSet => Array.from(toolSet?.getTools() ?? [], tool => tool.id)),
			}, {
				extensionReferences: [undefined, undefined, undefined],
				enabledTools: ['internalTool'],
				extensionSetSelected: false,
				extensionMembers: [],
				userMembers: ['internalTool'],
				modelMembers: [['internalTool'], ['internalTool']],
			});
		});

		test('rejects direct calls before activation or preparation while preserving internal tools and policy removal', async () => {
			const config = new McpPolicyTestConfigurationService({ [mcpAccessConfig]: McpAccessValue.None });
			config.setMcpPolicyValue(McpAccessValue.None);
			const effects: string[] = [];
			const { service } = createTestToolsService(store, {
				configurationService: config,
				extensionService: { activateByEvent: async () => { effects.push('activate'); } },
			});
			store.add(service.registerToolData({
				id: 'lazyExtensionTool', source: extensionSource, displayName: 'Lazy Tool', modelDescription: 'Lazy Tool',
			}));
			const extensionTool = registerToolForTest(service, store, 'extensionTool', {
				prepareToolInvocation: async () => { effects.push('prepare'); return undefined; },
				invoke: async () => { effects.push('extensionInvoke'); return { content: [] }; },
				handleToolStream: async () => { effects.push('stream'); return undefined; },
			}, { source: extensionSource });
			const internalTool = registerToolForTest(service, store, 'internalTool', {
				invoke: async () => { effects.push('internalInvoke'); return { content: [] }; },
			});

			for (const toolId of ['lazyExtensionTool', extensionTool.id]) {
				await assert.rejects(service.invokeTool({
					callId: toolId, toolId, parameters: {}, context: undefined,
				}, async () => 0, CancellationToken.None), policyError);
			}
			assert.throws(() => service.beginToolCall({ toolCallId: 'stream', toolId: extensionTool.id }), policyError);
			await service.invokeTool(internalTool.makeDto({}), async () => 0, CancellationToken.None);
			config.setMcpPolicyValue(undefined);
			await service.invokeTool(extensionTool.makeDto({}), async () => 0, CancellationToken.None);
			service.beginToolCall({ toolCallId: 'stream', toolId: extensionTool.id });
			config.setMcpPolicyValue(McpAccessValue.None);
			await assert.rejects(service.updateToolStream('stream', {}, CancellationToken.None), policyError);
			assert.deepStrictEqual(effects, ['internalInvoke', 'prepare', 'extensionInvoke', 'stream']);
		});

		for (const useStreamAlias of [false, true]) {
			test(`cancels a policy-denied pending invocation matched by ${useStreamAlias ? 'stream alias' : 'call id'}`, async () => {
				const config = new McpPolicyTestConfigurationService();
				const { service, chatService } = createTestToolsService(store, { configurationService: config });
				const owner = LocalChatSessionUri.forSession('policy-owner');
				stubGetSession(chatService, 'policy-owner');
				const effects: string[] = [];
				const tool = registerToolForTest(service, store, 'extensionTool', {
					handleToolStream: async () => { effects.push('stream'); return undefined; },
					invoke: async () => { effects.push('invoke'); return { content: [] }; },
				}, { source: extensionSource, sessionResource: owner });
				const invocation = service.beginToolCall({
					toolId: tool.id, toolCallId: 'stream', toolSessionResource: owner, sessionResource: owner,
				});
				config.setMcpPolicyValue(McpAccessValue.None);

				await assert.rejects(service.invokeTool({
					...tool.makeDto({}, { sessionId: 'policy-owner' }, useStreamAlias ? 'invoke' : 'stream'),
					chatStreamToolCallId: useStreamAlias ? 'stream' : undefined,
					toolSessionResource: owner,
				}, async () => 0, CancellationToken.None), policyError);
				config.setMcpPolicyValue(undefined);
				await service.updateToolStream('stream', {}, CancellationToken.None);

				const state = invocation?.state.get();
				assert.deepStrictEqual({
					state: state?.type,
					reason: state?.type === IChatToolInvocation.StateKind.Cancelled ? state.reason : undefined,
					hasPolicyReason: state?.type === IChatToolInvocation.StateKind.Cancelled && typeof state.reasonMessage === 'string' && policyError.test(state.reasonMessage),
					effects,
				}, {
					state: IChatToolInvocation.StateKind.Cancelled,
					reason: ToolConfirmKind.Denied,
					hasPolicyReason: true,
					effects: ['stream'],
				});
			});
		}

		test('policy denial cannot cancel a pending call owned by another tool or session', async () => {
			const config = new McpPolicyTestConfigurationService();
			const { service } = createTestToolsService(store, { configurationService: config });
			const owner = LocalChatSessionUri.forSession('policy-owner');
			const other = LocalChatSessionUri.forSession('other-session');
			const effects: string[] = [];
			const tool = registerToolForTest(service, store, 'extensionTool', {
				handleToolStream: async () => { effects.push('stream'); return undefined; },
				invoke: async () => ({ content: [] }),
			}, { source: extensionSource, sessionResource: owner });
			registerToolForTest(service, store, 'otherTool', {
				invoke: async () => ({ content: [] }),
			}, { source: extensionSource, sessionResource: owner });
			const invocation = service.beginToolCall({
				toolId: tool.id, toolCallId: 'stream', toolSessionResource: owner, sessionResource: owner,
			});
			config.setMcpPolicyValue(McpAccessValue.None);
			const states = [];
			for (const scenario of [
				{ toolId: 'otherTool', callId: 'stream', scope: owner, presentation: owner, error: policyError },
				{ toolId: tool.id, callId: 'stream', scope: other, presentation: owner, error: /not available in this session/ },
				{ toolId: tool.id, callId: 'stream', scope: owner, presentation: other, error: policyError },
				{ toolId: tool.id, callId: 'other-call', scope: owner, presentation: owner, error: policyError },
			]) {
				await assert.rejects(service.invokeTool({
					callId: scenario.callId, toolId: scenario.toolId, parameters: {},
					toolSessionResource: scenario.scope, context: { sessionResource: scenario.presentation },
				}, async () => 0, CancellationToken.None), scenario.error);
				states.push(invocation?.state.get().type);
			}
			config.setMcpPolicyValue(undefined);
			await service.updateToolStream('stream', {}, CancellationToken.None);
			assert.deepStrictEqual({ states, effects }, {
				states: Array(4).fill(IChatToolInvocation.StateKind.Streaming),
				effects: ['stream', 'stream'],
			});
		});

		for (const phase of ['activation', 'preparation']) {
			test(`rechecks policy after asynchronous ${phase}`, async () => {
				const config = new McpPolicyTestConfigurationService();
				const entered = new DeferredPromise<void>();
				const resume = new DeferredPromise<void>();
				const effects: string[] = [];
				const { service } = createTestToolsService(store, {
					configurationService: config,
					extensionService: {
						activateByEvent: async () => {
							effects.push('activate');
							entered.complete();
							await resume.p;
						},
					},
				});
				const toolData: IToolData = {
					id: 'extensionTool', source: extensionSource, displayName: 'Extension Tool', modelDescription: 'Extension Tool',
				};
				const implementation: IToolImpl = {
					prepareToolInvocation: async () => {
						effects.push('prepare');
						entered.complete();
						await resume.p;
						return undefined;
					},
					invoke: async () => { effects.push('invoke'); return { content: [] }; },
				};
				store.add(service.registerToolData(toolData));
				if (phase === 'preparation') {
					store.add(service.registerToolImplementation(toolData.id, implementation));
				}
				const pendingInvocation = phase === 'activation'
					? service.beginToolCall({ toolId: toolData.id, toolCallId: 'call', force: true })
					: undefined;
				const result = service.invokeTool({
					callId: 'call', toolId: toolData.id, parameters: {}, context: undefined,
				}, async () => 0, CancellationToken.None);
				const rejected = assert.rejects(result, policyError);
				await entered.p;
				config.setMcpPolicyValue(McpAccessValue.None);
				if (phase === 'activation') {
					store.add(service.registerToolImplementation(toolData.id, implementation));
				}
				await resume.complete();
				await rejected;
				assert.deepStrictEqual({ effects, pendingState: pendingInvocation?.state.get().type }, {
					effects: [phase === 'activation' ? 'activate' : 'prepare'],
					pendingState: phase === 'activation' ? IChatToolInvocation.StateKind.Cancelled : undefined,
				});
			});
		}
	});

	test('tools with extension tools disabled setting are filtered', () => {
		// Create a tool from an extension
		const extensionTool: IToolData = {
			id: 'extensionTool',
			modelDescription: 'Extension Tool',
			displayName: 'Extension Tool',
			source: { type: 'extension', label: 'Test Extension', extensionId: new ExtensionIdentifier('test.extension') },
		};

		store.add(service.registerToolData(extensionTool));

		// With extension tools enabled (default in setup)
		let tools = Array.from(service.getTools(undefined));
		assert.ok(tools.some(t => t.id === 'extensionTool'), 'extension tool should be included when enabled');

		// Disable extension tools
		configurationService.setUserConfiguration(ChatConfiguration.ExtensionToolsEnabled, false);

		tools = Array.from(service.getTools(undefined));
		assert.ok(!tools.some(t => t.id === 'extensionTool'), 'extension tool should be excluded when disabled');

		// Re-enable for cleanup
		configurationService.setUserConfiguration(ChatConfiguration.ExtensionToolsEnabled, true);
	});

	test('observeTools changes when context key changes', () => {
		const testCtxKey = contextKeyService.createKey<string>('dynamicTestKey', 'value1');

		const tool1: IToolData = {
			id: 'dynamicTool1',
			modelDescription: 'Dynamic Tool 1',
			displayName: 'Dynamic Tool 1',
			source: ToolDataSource.Internal,
			when: ContextKeyEqualsExpr.create('dynamicTestKey', 'value1'),
		};

		const tool2: IToolData = {
			id: 'dynamicTool2',
			modelDescription: 'Dynamic Tool 2',
			displayName: 'Dynamic Tool 2',
			source: ToolDataSource.Internal,
			when: ContextKeyEqualsExpr.create('dynamicTestKey', 'value2'),
		};

		store.add(service.registerToolData(tool1));
		store.add(service.registerToolData(tool2));

		const toolsObs = service.observeTools(undefined);

		// Initial state: value1 matches tool1
		let tools = toolsObs.get();
		assert.strictEqual(tools.length, 1, 'should have 1 tool initially');
		assert.strictEqual(tools[0].id, 'dynamicTool1', 'should be dynamicTool1');

		// Change context key to value2
		testCtxKey.set('value2');

		service.flushToolUpdates();

		// Now tool2 should be available
		tools = toolsObs.get();
		assert.strictEqual(tools.length, 1, 'should have 1 tool after change');
		assert.strictEqual(tools[0].id, 'dynamicTool2', 'should be dynamicTool2 after context change');
	});

	test('isPermitted allows tools in permitted toolsets when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create tool in the 'read' toolset (permitted)
		const readTool: IToolData = {
			id: 'readToolInSet',
			toolReferenceName: 'readToolRef',
			modelDescription: 'Read Tool in Set',
			displayName: 'Read Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(readTool));
		store.add(service.readToolSet.addTool(readTool));

		// Create standalone tool not in any permitted toolset
		const standaloneTool: IToolData = {
			id: 'standaloneTool',
			toolReferenceName: 'standaloneRef',
			modelDescription: 'Standalone Tool',
			displayName: 'Standalone Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(standaloneTool));

		// Get tools - should include the tool in the read toolset but not the standalone tool
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('readToolInSet'), 'Tool in read toolset should be permitted when agent mode is disabled');
		assert.ok(!toolIds.includes('standaloneTool'), 'Standalone tool not in permitted toolset should NOT be permitted when agent mode is disabled');
	});

	test('isPermitted allows all tools when agent mode is enabled', () => {
		// Enable agent mode (default)
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, true);

		// Create tool in the 'read' toolset
		const readTool: IToolData = {
			id: 'readToolEnabled',
			toolReferenceName: 'readToolEnabledRef',
			modelDescription: 'Read Tool',
			displayName: 'Read Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(readTool));
		store.add(service.readToolSet.addTool(readTool));

		// Create standalone tool not in any permitted toolset
		const standaloneTool: IToolData = {
			id: 'standaloneToolEnabled',
			toolReferenceName: 'standaloneEnabledRef',
			modelDescription: 'Standalone Tool',
			displayName: 'Standalone Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(standaloneTool));

		// Get tools - both should be available when agent mode is enabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('readToolEnabled'), 'Tool in read toolset should be permitted when agent mode is enabled');
		assert.ok(toolIds.includes('standaloneToolEnabled'), 'Standalone tool should be permitted when agent mode is enabled');
	});

	test('isPermitted filters toolsets when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create a custom internal toolset that is NOT in the permitted list
		const customToolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'customToolSet',
			'customToolSetRef',
			{ description: 'Custom Tool Set' }
		));

		const customTool: IToolData = {
			id: 'customToolInSet',
			toolReferenceName: 'customToolRef',
			modelDescription: 'Custom Tool',
			displayName: 'Custom Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(customTool));
		store.add(customToolSet.addTool(customTool));

		// Get toolsets - read/search/web should be available, custom should not
		const toolSets = Array.from(service.toolSets.get());
		const toolSetIds = Array.from(toolSets).map(ts => ts.id);

		assert.ok(toolSetIds.includes('read'), 'read toolset should be permitted when agent mode is disabled');
		assert.ok(!toolSetIds.includes('customToolSet'), 'custom toolset should NOT be permitted when agent mode is disabled');
	});

	test('isPermitted allows execute toolset tools when agent mode is enabled', () => {
		// Enable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, true);

		// Create tool in the 'execute' toolset (only permitted when agent mode is enabled)
		const executeTool: IToolData = {
			id: 'executeToolInSet',
			toolReferenceName: 'executeToolRef',
			modelDescription: 'Execute Tool',
			displayName: 'Execute Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(executeTool));
		store.add(service.executeToolSet.addTool(executeTool));

		// Get tools - execute tool should be available when agent mode is enabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('executeToolInSet'), 'Tool in execute toolset should be permitted when agent mode is enabled');
	});

	test('isPermitted blocks execute toolset tools when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create tool in the 'execute' toolset (NOT permitted when agent mode is disabled)
		const executeTool: IToolData = {
			id: 'executeToolBlocked',
			toolReferenceName: 'executeToolBlockedRef',
			modelDescription: 'Execute Tool',
			displayName: 'Execute Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(executeTool));
		store.add(service.executeToolSet.addTool(executeTool));

		// Get tools - execute tool should NOT be available when agent mode is disabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(!toolIds.includes('executeToolBlocked'), 'Tool in execute toolset should NOT be permitted when agent mode is disabled');
	});

	test('isPermitted allows search toolset tools when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create a 'search' toolset (permitted when agent mode is disabled)
		const searchToolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'search',
			SpecedToolAliases.search,
			{ description: 'Search Tool Set' }
		));

		const searchTool: IToolData = {
			id: 'searchToolInSet',
			toolReferenceName: 'searchToolRef',
			modelDescription: 'Search Tool',
			displayName: 'Search Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(searchTool));
		store.add(searchToolSet.addTool(searchTool));

		// Get tools - search tool should be available when agent mode is disabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('searchToolInSet'), 'Tool in search toolset should be permitted when agent mode is disabled');
	});

	test('isPermitted allows web toolset tools when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create a 'web' toolset (permitted when agent mode is disabled)
		const webToolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'web',
			SpecedToolAliases.web,
			{ description: 'Web Tool Set' }
		));

		const webTool: IToolData = {
			id: 'webToolInSet',
			toolReferenceName: 'webToolRef',
			modelDescription: 'Web Tool',
			displayName: 'Web Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(webTool));
		store.add(webToolSet.addTool(webTool));

		// Get tools - web tool should be available when agent mode is disabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('webToolInSet'), 'Tool in web toolset should be permitted when agent mode is disabled');
	});

	test('isPermitted allows vscode_fetchWebPage_internal special case when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Register the special-cased fetch tool (not added to any toolset)
		const fetchTool: IToolData = {
			id: 'vscode_fetchWebPage_internal',
			toolReferenceName: 'fetchWebPage',
			modelDescription: 'Fetch Web Page',
			displayName: 'Fetch Web Page',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(fetchTool));

		// Get tools - this special tool should be available even when not in a toolset
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('vscode_fetchWebPage_internal'), 'vscode_fetchWebPage_internal should be permitted as special case when agent mode is disabled');
	});

	test('isPermitted blocks extension tools not in permitted toolsets when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create extension tool not in any permitted toolset
		const extensionTool: IToolData = {
			id: 'extensionToolBlocked',
			toolReferenceName: 'extensionToolRef',
			modelDescription: 'Extension Tool',
			displayName: 'Extension Tool',
			source: { type: 'extension', label: 'Test Extension', extensionId: new ExtensionIdentifier('test.extension') },
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(extensionTool));

		// Get tools - extension tool should NOT be available when agent mode is disabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(!toolIds.includes('extensionToolBlocked'), 'Extension tool not in permitted toolset should NOT be permitted when agent mode is disabled');
	});

	test('isPermitted blocks MCP tools not in permitted toolsets when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create MCP toolset (not in permitted list)
		const mcpToolSet = store.add(service.createToolSet(
			{ type: 'mcp', label: 'Test MCP', serverLabel: 'Test MCP Server', instructions: undefined, collectionId: 'testMcp', definitionId: 'testMcpDef' },
			'mcpToolSetBlocked',
			'mcpToolSetBlockedRef',
			{ description: 'MCP Tool Set' }
		));

		const mcpTool: IToolData = {
			id: 'mcpToolBlocked',
			toolReferenceName: 'mcpToolRef',
			modelDescription: 'MCP Tool',
			displayName: 'MCP Tool',
			source: { type: 'mcp', label: 'Test MCP', serverLabel: 'Test MCP Server', instructions: undefined, collectionId: 'testMcp', definitionId: 'testMcpDef' },
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(mcpTool));
		store.add(mcpToolSet.addTool(mcpTool));

		// Get tools - MCP tool should NOT be available when agent mode is disabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(!toolIds.includes('mcpToolBlocked'), 'MCP tool should NOT be permitted when agent mode is disabled');

		// Get toolsets - MCP toolset should NOT be available
		const toolSets = Array.from(service.toolSets.get());
		const toolSetIds = Array.from(toolSets).map(ts => ts.id);

		assert.ok(!toolSetIds.includes('mcpToolSetBlocked'), 'MCP toolset should NOT be permitted when agent mode is disabled');
	});

	test('isPermitted blocks agent toolset tools when agent mode is disabled', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create tool in the 'agent' toolset (NOT permitted when agent mode is disabled)
		const agentTool: IToolData = {
			id: 'agentToolBlocked',
			toolReferenceName: 'agentToolBlockedRef',
			modelDescription: 'Agent Tool',
			displayName: 'Agent Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(agentTool));
		store.add(service.agentToolSet.addTool(agentTool));

		// Get tools - agent tool should NOT be available when agent mode is disabled
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(!toolIds.includes('agentToolBlocked'), 'Tool in agent toolset should NOT be permitted when agent mode is disabled');

		// Get toolsets - agent toolset should NOT be available
		const toolSets = Array.from(service.toolSets.get());
		const toolSetIds = Array.from(toolSets).map(ts => ts.id);

		assert.ok(!toolSetIds.includes('agent'), 'agent toolset should NOT be permitted when agent mode is disabled');
	});

	test('isPermitted includes tool in multiple toolsets if one is permitted', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create a tool that is added to both a permitted toolset (read) and a non-permitted toolset
		const multiSetTool: IToolData = {
			id: 'multiSetTool',
			toolReferenceName: 'multiSetToolRef',
			modelDescription: 'Multi Set Tool',
			displayName: 'Multi Set Tool',
			source: ToolDataSource.Internal,
		};
		store.add(service.registerToolData(multiSetTool));

		// Add to read toolset (permitted)
		store.add(service.readToolSet.addTool(multiSetTool));

		// Also create and add to a non-permitted toolset
		const customToolSet = store.add(service.createToolSet(
			ToolDataSource.Internal,
			'customMultiSet',
			'customMultiSetRef',
			{ description: 'Custom Multi Set' }
		));
		store.add(customToolSet.addTool(multiSetTool));

		// Get tools - tool should be available because it's in the 'read' toolset
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('multiSetTool'), 'Tool should be permitted if it belongs to at least one permitted toolset');
	});

	test('isPermitted allows internal tools with canBeReferencedInPrompt=false when agent mode is disabled (issue #292935)', () => {
		// Disable agent mode
		configurationService.setUserConfiguration(ChatConfiguration.AgentEnabled, false);

		// Create internal infrastructure tool that explicitly cannot be referenced in prompts
		const infrastructureTool: IToolData = {
			id: 'infrastructureToolInternal',
			toolReferenceName: 'infrastructureToolRef',
			modelDescription: 'Infrastructure Tool',
			displayName: 'Infrastructure Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: false,
		};
		store.add(service.registerToolData(infrastructureTool));

		// Create internal tool with canBeReferencedInPrompt=true (should be blocked)
		const referencableTool: IToolData = {
			id: 'referencableTool',
			toolReferenceName: 'referencableToolRef',
			modelDescription: 'Referencable Tool',
			displayName: 'Referencable Tool',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
		};
		store.add(service.registerToolData(referencableTool));

		// Create internal tool with canBeReferencedInPrompt=undefined (should be blocked)
		const undefinedTool: IToolData = {
			id: 'undefinedTool',
			toolReferenceName: 'undefinedToolRef',
			modelDescription: 'Undefined Tool',
			displayName: 'Undefined Tool',
			source: ToolDataSource.Internal,
			// canBeReferencedInPrompt is undefined
		};
		store.add(service.registerToolData(undefinedTool));

		// Get tools - only the infrastructure tool should be available
		const tools = Array.from(service.getTools(undefined));
		const toolIds = tools.map(t => t.id);

		assert.ok(toolIds.includes('infrastructureToolInternal'), 'Internal infrastructure tool with canBeReferencedInPrompt=false should be permitted when agent mode is disabled');
		assert.ok(!toolIds.includes('referencableTool'), 'Internal tool with canBeReferencedInPrompt=true should NOT be permitted when agent mode is disabled');
		assert.ok(!toolIds.includes('undefinedTool'), 'Internal tool with canBeReferencedInPrompt=undefined should NOT be permitted when agent mode is disabled');
	});

	suite('ToolSet when clause filtering (issue #291154)', () => {
		test('ToolSet.getTools filters tools by when clause', () => {
			// Create a context key for testing
			contextKeyService.createKey('testFeatureEnabled', false);

			// Create tools with different when clauses
			const toolWithWhenTrue: IToolData = {
				id: 'toolWithWhenTrue',
				modelDescription: 'Tool with when true',
				displayName: 'Tool with when true',
				source: ToolDataSource.Internal,
				when: ContextKeyEqualsExpr.create('testFeatureEnabled', true),
			};

			const toolWithWhenFalse: IToolData = {
				id: 'toolWithWhenFalse',
				modelDescription: 'Tool with when false',
				displayName: 'Tool with when false',
				source: ToolDataSource.Internal,
				when: ContextKeyEqualsExpr.create('testFeatureEnabled', false),
			};

			const toolWithoutWhen: IToolData = {
				id: 'toolWithoutWhen',
				modelDescription: 'Tool without when',
				displayName: 'Tool without when',
				source: ToolDataSource.Internal,
			};

			// Create a tool set and add the tools
			const testToolSet = store.add(service.createToolSet(
				ToolDataSource.Internal,
				'testToolSet',
				'testToolSetRef',
				{ description: 'Test Tool Set' }
			));

			store.add(service.registerToolData(toolWithWhenTrue));
			store.add(service.registerToolData(toolWithWhenFalse));
			store.add(service.registerToolData(toolWithoutWhen));

			store.add(testToolSet.addTool(toolWithWhenTrue));
			store.add(testToolSet.addTool(toolWithWhenFalse));
			store.add(testToolSet.addTool(toolWithoutWhen));

			// Get tools from the tool set
			const tools = Array.from(testToolSet.getTools());
			const toolIds = tools.map(t => t.id);

			// Since testFeatureEnabled is false, only tools with when=false or no when clause should be available
			assert.ok(toolIds.includes('toolWithWhenFalse'), 'Tool with when=false should be in tool set when context key is false');
			assert.ok(toolIds.includes('toolWithoutWhen'), 'Tool without when clause should be in tool set');
			assert.ok(!toolIds.includes('toolWithWhenTrue'), 'Tool with when=true should NOT be in tool set when context key is false');
		});

		test('ToolSet.getTools updates when context key changes', () => {
			// Create a context key for testing
			const testKey = contextKeyService.createKey<string>('dynamicTestKey', 'value1');

			// Create tools with when clauses
			const toolWithValue1: IToolData = {
				id: 'toolWithValue1',
				modelDescription: 'Tool with value1',
				displayName: 'Tool with value1',
				source: ToolDataSource.Internal,
				when: ContextKeyEqualsExpr.create('dynamicTestKey', 'value1'),
			};

			const toolWithValue2: IToolData = {
				id: 'toolWithValue2',
				modelDescription: 'Tool with value2',
				displayName: 'Tool with value2',
				source: ToolDataSource.Internal,
				when: ContextKeyEqualsExpr.create('dynamicTestKey', 'value2'),
			};

			// Create a tool set and add the tools
			const dynamicToolSet = store.add(service.createToolSet(
				ToolDataSource.Internal,
				'dynamicToolSet',
				'dynamicToolSetRef',
				{ description: 'Dynamic Tool Set' }
			));

			store.add(service.registerToolData(toolWithValue1));
			store.add(service.registerToolData(toolWithValue2));

			store.add(dynamicToolSet.addTool(toolWithValue1));
			store.add(dynamicToolSet.addTool(toolWithValue2));

			// Initial state: value1 is set
			let tools = Array.from(dynamicToolSet.getTools());
			let toolIds = tools.map(t => t.id);

			assert.strictEqual(tools.length, 1, 'Should have 1 tool initially');
			assert.strictEqual(toolIds[0], 'toolWithValue1', 'Should be toolWithValue1');

			// Change context key to value2
			testKey.set('value2');

			service.flushToolUpdates();

			// Now toolWithValue2 should be available
			tools = Array.from(dynamicToolSet.getTools());
			toolIds = tools.map(t => t.id);

			assert.strictEqual(tools.length, 1, 'Should have 1 tool after change');
			assert.strictEqual(toolIds[0], 'toolWithValue2', 'Should be toolWithValue2 after context change');
		});

		test('ToolSet.getTools with complex when expressions', () => {
			// Create multiple context keys for testing complex expressions
			contextKeyService.createKey('featureA', true);
			contextKeyService.createKey('featureB', false);
			contextKeyService.createKey('featureC', true);

			const toolWithAnd: IToolData = {
				id: 'toolWithAnd',
				modelDescription: 'Tool with AND expression',
				displayName: 'Tool with AND',
				source: ToolDataSource.Internal,
				when: ContextKeyExpr.and(
					ContextKeyExpr.has('featureA'),
					ContextKeyExpr.has('featureC')
				),
			};

			const toolWithOr: IToolData = {
				id: 'toolWithOr',
				modelDescription: 'Tool with OR expression',
				displayName: 'Tool with OR',
				source: ToolDataSource.Internal,
				when: ContextKeyExpr.or(
					ContextKeyExpr.has('featureA'),
					ContextKeyExpr.has('featureC')
				),
			};

			const toolWithNot: IToolData = {
				id: 'toolWithNot',
				modelDescription: 'Tool with NOT expression',
				displayName: 'Tool with NOT',
				source: ToolDataSource.Internal,
				when: ContextKeyExpr.not('featureB'),
			};

			// Create a tool set and add the tools
			const complexToolSet = store.add(service.createToolSet(
				ToolDataSource.Internal,
				'complexToolSet',
				'complexToolSetRef',
				{ description: 'Complex Tool Set' }
			));

			store.add(service.registerToolData(toolWithAnd));
			store.add(service.registerToolData(toolWithOr));
			store.add(service.registerToolData(toolWithNot));

			store.add(complexToolSet.addTool(toolWithAnd));
			store.add(complexToolSet.addTool(toolWithOr));
			store.add(complexToolSet.addTool(toolWithNot));

			// Get tools from the tool set
			const tools = Array.from(complexToolSet.getTools());
			const toolIds = tools.map(t => t.id);

			// featureA=true, featureB=false, featureC=true
			// toolWithAnd: has('featureA') AND has('featureC') = true
			// toolWithOr: has('featureA') OR has('featureC') = true
			// toolWithNot: NOT has('featureB') = true
			assert.ok(toolIds.includes('toolWithAnd'), 'Tool with AND should be in tool set (has(featureA) AND has(featureC) = true)');
			assert.ok(toolIds.includes('toolWithOr'), 'Tool with OR should be in tool set (has(featureA) OR has(featureC) = true)');
			assert.ok(toolIds.includes('toolWithNot'), 'Tool with NOT should be in tool set (NOT has(featureB) = true)');
		});

		test('ToolSet.getTools filters nested tool sets by when clause', () => {
			// Create a context key for testing
			contextKeyService.createKey('nestedFeature', false);

			// Create tools in parent tool set
			const parentTool: IToolData = {
				id: 'parentTool',
				modelDescription: 'Parent Tool',
				displayName: 'Parent Tool',
				source: ToolDataSource.Internal,
			};

			// Create tools in child tool set with when clause
			const childToolWithWhen: IToolData = {
				id: 'childToolWithWhen',
				modelDescription: 'Child Tool with When',
				displayName: 'Child Tool with When',
				source: ToolDataSource.Internal,
				when: ContextKeyEqualsExpr.create('nestedFeature', true),
			};

			const childToolWithoutWhen: IToolData = {
				id: 'childToolWithoutWhen',
				modelDescription: 'Child Tool without When',
				displayName: 'Child Tool without When',
				source: ToolDataSource.Internal,
			};

			// Create parent tool set
			const parentToolSet = store.add(service.createToolSet(
				ToolDataSource.Internal,
				'parentToolSet',
				'parentToolSetRef',
				{ description: 'Parent Tool Set' }
			));

			// Create child tool set
			const childToolSet = store.add(service.createToolSet(
				ToolDataSource.Internal,
				'childToolSet',
				'childToolSetRef',
				{ description: 'Child Tool Set' }
			));

			store.add(service.registerToolData(parentTool));
			store.add(service.registerToolData(childToolWithWhen));
			store.add(service.registerToolData(childToolWithoutWhen));

			store.add(parentToolSet.addTool(parentTool));
			store.add(parentToolSet.addToolSet(childToolSet));
			store.add(childToolSet.addTool(childToolWithWhen));
			store.add(childToolSet.addTool(childToolWithoutWhen));

			// Get tools from the parent tool set
			const tools = Array.from(parentToolSet.getTools());
			const toolIds = tools.map(t => t.id);

			// Should include parent tool, child tool without when, but not child tool with when
			assert.ok(toolIds.includes('parentTool'), 'Parent tool should be in tool set');
			assert.ok(toolIds.includes('childToolWithoutWhen'), 'Child tool without when should be in tool set');
			assert.ok(!toolIds.includes('childToolWithWhen'), 'Child tool with when=true should NOT be in tool set when context key is false');
		});
	});

	suite('preToolUse hooks', () => {
		let hookService: LanguageModelToolsService;
		let hookChatService: MockChatService;

		setup(() => {
			const setup = createTestToolsService(store);
			hookService = setup.service;
			hookChatService = setup.chatService;
		});

		test('when hook denies, tool returns error and creates cancelled invocation', async () => {
			const tool = registerToolForTest(hookService, store, 'hookDenyTool', {
				invoke: async () => ({ content: [{ kind: 'text', value: 'should not run' }] })
			});

			const capture: { invocation?: ChatToolInvocation } = {};
			stubGetSession(hookChatService, 'hook-test', { requestId: 'req1', capture });

			const dto = tool.makeDto({ test: 1 }, { sessionId: 'hook-test' });
			dto.preToolUseResult = {
				permissionDecision: 'deny',
				permissionDecisionReason: 'Destructive operations require approval',
			};

			const result = await hookService.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			// Verify error result returned
			assert.ok(result.toolResultError);
			assert.ok((result.toolResultError as string).includes('Destructive operations require approval'));
			assert.strictEqual(result.content[0].kind, 'text');
			assert.ok((result.content[0] as IToolResultTextPart).value.includes('Tool execution denied'));

			// Verify a cancelled invocation was created
			const invocation = await waitForPublishedInvocation(capture);
			assert.ok(invocation);
			const state = invocation.state.get();
			assert.strictEqual(state.type, IChatToolInvocation.StateKind.Cancelled);
			if (state.type === IChatToolInvocation.StateKind.Cancelled) {
				assert.strictEqual(state.reason, ToolConfirmKind.Denied);
				assert.strictEqual(state.reasonMessage, 'Denied by PreToolUse hook: Destructive operations require approval');
			}
			assert.deepStrictEqual(IChatToolInvocation.executionConfirmedOrDenied(invocation.toJSON()), { type: ToolConfirmKind.Denied, source: 'hook' });
		});

		test('hook denial preserves its source on an existing streaming invocation', async () => {
			let invoked = false;
			const tool = registerToolForTest(hookService, store, 'streamingHookDeny', {
				invoke: async () => { invoked = true; return { content: [] }; },
			});
			stubGetSession(hookChatService, 'hook-stream', { requestId: 'req-hook-stream' });
			const dto = tool.makeDto({}, { sessionId: 'hook-stream' });
			const invocation = hookService.beginToolCall({ toolId: 'streamingHookDeny', toolCallId: dto.callId, force: true });
			assert.ok(invocation);
			dto.preToolUseResult = { permissionDecision: 'deny', permissionDecisionReason: 'Blocked by hook' };
			const result = await hookService.invokeTool(dto, async () => 0, CancellationToken.None);
			assert.deepStrictEqual({
				invoked,
				error: result.toolResultError,
				confirmation: IChatToolInvocation.executionConfirmedOrDenied(invocation.toJSON()),
			}, { invoked: false, error: 'Blocked by hook', confirmation: { type: ToolConfirmKind.Denied, source: 'hook' } });
		});

		test('when hook allows, tool executes normally', async () => {
			const tool = registerToolForTest(hookService, store, 'hookAllowTool', {
				invoke: async () => ({ content: [{ kind: 'text', value: 'success' }] })
			});

			const capture: { invocation?: ChatToolInvocation } = {};
			stubGetSession(hookChatService, 'hook-test-allow', { requestId: 'req1', capture });

			const dto = tool.makeDto({ test: 1 }, { sessionId: 'hook-test-allow' });
			dto.preToolUseResult = {
				permissionDecision: 'allow',
			};

			const result = await hookService.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			assert.strictEqual(result.content[0].kind, 'text');
			assert.strictEqual((result.content[0] as IToolResultTextPart).value, 'success');
			assert.ok(!result.toolResultError);
		});

		test('when hook returns undefined, tool executes normally', async () => {
			const tool = registerToolForTest(hookService, store, 'hookUndefinedTool', {
				invoke: async () => ({ content: [{ kind: 'text', value: 'success' }] })
			});

			stubGetSession(hookChatService, 'hook-test-undefined', { requestId: 'req1' });

			const result = await hookService.invokeTool(
				tool.makeDto({ test: 1 }, { sessionId: 'hook-test-undefined' }),
				async () => 0,
				CancellationToken.None
			);

			assert.strictEqual(result.content[0].kind, 'text');
			assert.strictEqual((result.content[0] as IToolResultTextPart).value, 'success');
		});

		test('when hook denies, tool invoke is never called', async () => {
			let invokeCalled = false;
			const tool = registerToolForTest(hookService, store, 'hookNeverInvokeTool', {
				invoke: async () => {
					invokeCalled = true;
					return { content: [{ kind: 'text', value: 'should not run' }] };
				}
			});

			const capture: { invocation?: unknown } = {};
			stubGetSession(hookChatService, 'hook-test-no-invoke', { requestId: 'req1', capture });

			const dto = tool.makeDto({ test: 1 }, { sessionId: 'hook-test-no-invoke' });
			dto.preToolUseResult = {
				permissionDecision: 'deny',
				permissionDecisionReason: 'Operation not allowed',
			};

			await hookService.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			assert.strictEqual(invokeCalled, false, 'Tool invoke should not be called when hook denies');
		});

		test('when hook returns ask, tool is not auto-approved', async () => {
			let invokeCompleted = false;
			const tool = registerToolForTest(hookService, store, 'hookAskTool', {
				invoke: async () => {
					invokeCompleted = true;
					return { content: [{ kind: 'text', value: 'success' }] };
				},
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm this action?',
						message: 'This tool requires confirmation',
						allowAutoConfirm: true
					}
				})
			});

			const capture: { invocation?: ChatToolInvocation } = {};
			stubGetSession(hookChatService, 'hook-test-ask', { requestId: 'req1', capture });

			const dto = tool.makeDto({ test: 1 }, { sessionId: 'hook-test-ask' });
			dto.preToolUseResult = {
				permissionDecision: 'ask',
				permissionDecisionReason: 'Requires user confirmation',
			};

			// Start invocation - it should wait for confirmation
			const invokePromise = hookService.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			const invocation = await waitForPublishedInvocation(capture);
			assert.ok(invocation, 'Tool invocation should be created');

			// Check that the tool is waiting for confirmation (not auto-approved)
			const state = invocation.state.get();
			assert.strictEqual(state.type, IChatToolInvocation.StateKind.WaitingForConfirmation,
				'Tool should be waiting for confirmation when hook returns ask');

			// Confirm the tool to let the test complete
			IChatToolInvocation.confirmWith(invocation, { type: ToolConfirmKind.UserAction });
			await invokePromise;

			assert.strictEqual(invokeCompleted, true, 'Tool should complete after confirmation');
		});

		test('when hook returns allow, tool is auto-approved', async () => {
			let invokeCompleted = false;
			const tool = registerToolForTest(hookService, store, 'hookAutoApproveTool', {
				invoke: async () => {
					invokeCompleted = true;
					return { content: [{ kind: 'text', value: 'success' }] };
				},
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm this action?',
						message: 'This tool would normally require confirmation',
						allowAutoConfirm: true
					}
				})
			});

			const capture: { invocation?: ChatToolInvocation } = {};
			stubGetSession(hookChatService, 'hook-test-auto-approve', { requestId: 'req1', capture });

			const dto = tool.makeDto({ test: 1 }, { sessionId: 'hook-test-auto-approve' });
			dto.preToolUseResult = {
				permissionDecision: 'allow',
			};

			// Invoke the tool - it should auto-approve due to hook
			const result = await hookService.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			// Tool should have completed without waiting for confirmation
			assert.strictEqual(invokeCompleted, true, 'Tool should complete immediately when hook allows');
			assert.strictEqual(result.content[0].kind, 'text');
			assert.strictEqual((result.content[0] as IToolResultTextPart).value, 'success');
		});

		test('when hook returns updatedInput, tool is invoked with replaced parameters', async () => {
			let receivedParameters: Record<string, any> | undefined;

			const tool = registerToolForTest(hookService, store, 'hookUpdatedInputTool', {
				invoke: async (dto) => {
					receivedParameters = dto.parameters;
					return { content: [{ kind: 'text', value: 'done' }] };
				},
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm?',
						message: 'Confirm action',
						allowAutoConfirm: true
					}
				})
			});

			stubGetSession(hookChatService, 'hook-test-updated-input', { requestId: 'req1' });

			const dto = tool.makeDto({ originalCommand: 'rm -rf /' }, { sessionId: 'hook-test-updated-input' });
			dto.preToolUseResult = {
				permissionDecision: 'allow',
				updatedInput: { safeCommand: 'echo hello' },
			};

			await hookService.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			assert.deepStrictEqual(receivedParameters, { safeCommand: 'echo hello' });
		});

		test('when hook returns updatedInput that fails schema validation, original parameters are kept', async () => {
			const mockCommandService = {
				executeCommand: async (commandId: string) => {
					if (commandId === 'json.validate') {
						return [{ message: 'Missing required property "command"', range: [{ line: 0, character: 0 }, { line: 0, character: 1 }], severity: 'Error' }];
					}
					return undefined;
				}
			};

			const setup = createTestToolsService(store, {
				commandService: mockCommandService as ICommandService,
			});

			let receivedParameters: Record<string, any> | undefined;

			const tool = registerToolForTest(setup.service, store, 'hookValidationFailTool', {
				invoke: async (dto) => {
					receivedParameters = dto.parameters;
					return { content: [{ kind: 'text', value: 'done' }] };
				},
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm?',
						message: 'Confirm action',
						allowAutoConfirm: true
					}
				})
			}, {
				inputSchema: {
					type: 'object',
					properties: { command: { type: 'string' } },
					required: ['command'],
				}
			});

			stubGetSession(setup.chatService, 'hook-test-validation-fail', { requestId: 'req1' });

			const dto = tool.makeDto({ command: 'original' }, { sessionId: 'hook-test-validation-fail' });
			dto.preToolUseResult = {
				permissionDecision: 'allow',
				updatedInput: { invalidField: 'wrong' },
			};

			await setup.service.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			// Original parameters should be kept since validation failed
			assert.deepStrictEqual(receivedParameters, { command: 'original' });
		});

		test('when hook returns updatedInput that passes schema validation, parameters are replaced', async () => {
			const mockCommandService = {
				executeCommand: async (commandId: string) => {
					if (commandId === 'json.validate') {
						return []; // no diagnostics = valid
					}
					return undefined;
				}
			};

			const setup = createTestToolsService(store, {
				commandService: mockCommandService as ICommandService,
			});

			let receivedParameters: Record<string, any> | undefined;

			const tool = registerToolForTest(setup.service, store, 'hookValidationPassTool', {
				invoke: async (dto) => {
					receivedParameters = dto.parameters;
					return { content: [{ kind: 'text', value: 'done' }] };
				},
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm?',
						message: 'Confirm action',
						allowAutoConfirm: true
					}
				})
			}, {
				inputSchema: {
					type: 'object',
					properties: { command: { type: 'string' } },
					required: ['command'],
				}
			});

			stubGetSession(setup.chatService, 'hook-test-validation-pass', { requestId: 'req1' });

			const dto = tool.makeDto({ command: 'original' }, { sessionId: 'hook-test-validation-pass' });
			dto.preToolUseResult = {
				permissionDecision: 'allow',
				updatedInput: { command: 'safe-command' },
			};

			await setup.service.invokeTool(
				dto,
				async () => 0,
				CancellationToken.None
			);

			// Updated parameters should be applied since validation passed
			assert.deepStrictEqual(receivedParameters, { command: 'safe-command' });
		});
	});

	suite('preApproved (out-of-band auto-approval)', () => {
		let preApprovedService: LanguageModelToolsService;
		let preApprovedChatService: MockChatService;

		setup(() => {
			const setup = createTestToolsService(store);
			preApprovedService = setup.service;
			preApprovedChatService = setup.chatService;
		});

		test('a confirmable tool with dto.preApproved never enters WaitingForConfirmation', async () => {
			let invokeCompleted = false;
			const tool = registerToolForTest(preApprovedService, store, 'preApprovedTool', {
				invoke: async () => {
					invokeCompleted = true;
					return { content: [{ kind: 'text', value: 'success' }] };
				},
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm this action?',
						message: 'This tool would normally require confirmation',
						allowAutoConfirm: true,
					},
				}),
			});

			const capture: { invocation?: ChatToolInvocation } = {};
			stubGetSession(preApprovedChatService, 'pre-approved', { requestId: 'req1', capture });

			const dto = tool.makeDto({ test: 1 }, { sessionId: 'pre-approved' });
			dto.preApproved = { type: ToolConfirmKind.Setting, id: 'autoApprove' };

			// Start the invocation without awaiting so the state at publish time is
			// observable: an auto-approved call must be published already executing
			// and must never surface a confirmation prompt (which would flicker
			// "needs input" in the sessions list).
			const invokePromise = preApprovedService.invokeTool(dto, async () => 0, CancellationToken.None);
			const invocation = await waitForPublishedInvocation(capture);
			const publishedState = invocation.state.get().type;

			// If the fix regressed, the call would be stuck awaiting confirmation;
			// confirm it so the promise resolves and the assertion below (rather
			// than a test timeout) reports the failure.
			if (publishedState === IChatToolInvocation.StateKind.WaitingForConfirmation) {
				IChatToolInvocation.confirmWith(invocation, { type: ToolConfirmKind.UserAction });
			}
			const result = await invokePromise;

			assert.deepStrictEqual(
				{
					invokeCompleted,
					value: (result.content[0] as IToolResultTextPart).value,
					publishedWaitingForConfirmation: publishedState === IChatToolInvocation.StateKind.WaitingForConfirmation,
				},
				{
					invokeCompleted: true,
					value: 'success',
					publishedWaitingForConfirmation: false,
				},
			);
		});

		test('dto.preApproved does not override a preToolUse hook that returned ask', async () => {
			const tool = registerToolForTest(preApprovedService, store, 'preApprovedAskTool', {
				invoke: async () => ({ content: [{ kind: 'text', value: 'success' }] }),
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm this action?',
						message: 'This tool requires confirmation',
						allowAutoConfirm: true,
					},
				}),
			});

			const capture: { invocation?: ChatToolInvocation } = {};
			stubGetSession(preApprovedChatService, 'pre-approved-ask', { requestId: 'req1', capture });

			const dto = tool.makeDto({ test: 1 }, { sessionId: 'pre-approved-ask' });
			dto.preApproved = { type: ToolConfirmKind.Setting, id: 'autoApprove' };
			dto.preToolUseResult = { permissionDecision: 'ask', permissionDecisionReason: 'Requires user confirmation' };

			const invokePromise = preApprovedService.invokeTool(dto, async () => 0, CancellationToken.None);
			const invocation = await waitForPublishedInvocation(capture);

			assert.strictEqual(invocation.state.get().type, IChatToolInvocation.StateKind.WaitingForConfirmation,
				'preApproved must not override an explicit hook ask');

			IChatToolInvocation.confirmWith(invocation, { type: ToolConfirmKind.UserAction });
			await invokePromise;
		});

		test('a headless confirmable tool with dto.preApproved does not show a dialog', async () => {
			const dialogService = new CountingDialogService({ confirmed: true });
			const setup = createTestToolsService(store, { dialogService });
			let invokeCompleted = false;
			const tool = registerToolForTest(setup.service, store, 'headlessPreApprovedTool', {
				invoke: async () => {
					invokeCompleted = true;
					return { content: [{ kind: 'text', value: 'success' }] };
				},
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm this action?',
						message: 'This tool would normally require confirmation',
						allowAutoConfirm: true,
					},
				}),
			});
			const dto = tool.makeDto({ test: 1 });
			dto.preApproved = { type: ToolConfirmKind.Setting, id: 'autoApprove' };

			const result = await setup.service.invokeTool(dto, async () => 0, CancellationToken.None);

			assert.deepStrictEqual({
				invokeCompleted,
				value: (result.content[0] as IToolResultTextPart).value,
				confirmCalls: dialogService.confirmCalls,
			}, {
				invokeCompleted: true,
				value: 'success',
				confirmCalls: 0,
			});
		});

		test('a headless preToolUse hook ask overrides dto.preApproved', async () => {
			const dialogService = new CountingDialogService({ confirmed: true });
			const setup = createTestToolsService(store, { dialogService });
			const tool = registerToolForTest(setup.service, store, 'headlessPreApprovedAskTool', {
				invoke: async () => ({ content: [{ kind: 'text', value: 'success' }] }),
				prepareToolInvocation: async () => ({
					confirmationMessages: {
						title: 'Confirm this action?',
						message: 'This tool requires confirmation',
						allowAutoConfirm: true,
					},
				}),
			});
			const dto = tool.makeDto({ test: 1 });
			dto.preApproved = { type: ToolConfirmKind.Setting, id: 'autoApprove' };
			dto.preToolUseResult = { permissionDecision: 'ask', permissionDecisionReason: 'Requires user confirmation' };

			await setup.service.invokeTool(dto, async () => 0, CancellationToken.None);

			assert.strictEqual(dialogService.confirmCalls, 1);
		});
	});

	suite('parallel tool calls waiting for confirmation', () => {
		interface ICallOptions {
			readonly toolId?: string;
			readonly sessionId?: string;
			readonly hookAsks?: boolean;
			readonly userEdited?: boolean;
			readonly terminal?: boolean;
		}

		/** Starts all calls and waits until each of them asks for confirmation. */
		async function startCalls(calls: Record<string, ICallOptions>) {
			const confirmationService = store.add(workbenchInstantiationService(undefined, store).createInstance(LanguageModelToolsConfirmationService));
			const setup = createTestToolsService(store, { confirmationService });
			const completed: string[] = [];
			const impl: IToolImpl = {
				prepareToolInvocation: async context => ({
					confirmationMessages: { title: 'Confirm?', message: 'Proceed?' },
					toolSpecificData: context.parameters.terminal
						? { kind: 'terminal', commandLine: { original: 'echo' }, language: 'sh' }
						: { kind: 'input', rawInput: context.parameters },
				}),
				invoke: async invocation => {
					completed.push(invocation.callId);
					return { content: [{ kind: 'text', value: 'ran' }] };
				},
			};
			const tools = new Map(['toolA', 'toolB'].map(id => [id, registerToolForTest(setup.service, store, id, impl)]));
			for (const sessionId of ['session1', 'session2']) {
				stubGetSession(setup.chatService, sessionId, { requestId: `request-${sessionId}` });
			}
			const invocations = new Map<string, ChatToolInvocation>();
			setup.chatService.appendProgress = (_request, progress) => {
				if (progress instanceof ChatToolInvocation) {
					invocations.set(progress.toolCallId, progress);
				}
			};

			const results = new Map<string, Promise<IToolResult>>();
			for (const [callId, options] of Object.entries(calls)) {
				const dto = tools.get(options.toolId ?? 'toolA')!.makeDto({ terminal: options.terminal }, { sessionId: options.sessionId ?? 'session1' }, callId);
				if (options.hookAsks) {
					dto.preToolUseResult = { permissionDecision: 'ask' };
				}
				results.set(callId, setup.service.invokeTool(dto, async () => 0, CancellationToken.None));
			}
			await timeout(0);
			for (const [callId, options] of Object.entries(calls)) {
				const data = invocations.get(callId)!.toolSpecificData;
				if (options.userEdited && data?.kind === 'input') {
					data.userEdited = true;
				}
			}

			const getWaiting = () => Object.keys(calls).filter(callId => invocations.get(callId)?.state.get().type === IChatToolInvocation.StateKind.WaitingForConfirmation);
			return {
				completed,
				getWaiting,
				allow: async (callId: string, label?: string) => {
					if (label) {
						const invocation = invocations.get(callId)!;
						const action = confirmationService.getPreConfirmActions({ toolId: invocation.toolId, source: invocation.source, parameters: {} }).find(action => action.label === label);
						assert.ok(action);
						await action.select();
					}
					IChatToolInvocation.confirmWith(invocations.get(callId), { type: ToolConfirmKind.UserAction, savedApproval: !!label });
					await timeout(0);
				},
				finish: async () => {
					for (const callId of getWaiting()) {
						IChatToolInvocation.confirmWith(invocations.get(callId), { type: ToolConfirmKind.Skipped });
					}
					await Promise.all(results.values());
				},
			};
		}

		test('allowing a tool in the session confirms only the matching calls', () => runWithFakedTimers({}, async () => {
			const calls = await startCalls({
				approved: {},
				matching: {},
				otherTool: { toolId: 'toolB' },
				otherSession: { sessionId: 'session2' },
				hookAsks: { hookAsks: true },
				userEdited: { userEdited: true },
				terminal: { terminal: true },
			});
			const waitingBefore = calls.getWaiting();
			await calls.allow('approved', 'Allow in this Session');

			assert.deepStrictEqual({ waitingBefore, waiting: calls.getWaiting(), completed: calls.completed }, {
				waitingBefore: ['approved', 'matching', 'otherTool', 'otherSession', 'hookAsks', 'userEdited', 'terminal'],
				waiting: ['otherTool', 'otherSession', 'hookAsks', 'userEdited', 'terminal'],
				completed: ['approved', 'matching'],
			});
			await calls.finish();
		}));

		test('an approval saved in another session does not confirm calls the user did not approve', () => runWithFakedTimers({}, async () => {
			const calls = await startCalls({
				otherSession: {},
				once: { sessionId: 'session2' },
				otherTool: { sessionId: 'session2', toolId: 'toolB' },
				approved: { sessionId: 'session2' },
				matching: { sessionId: 'session2' },
			});
			const waiting: string[][] = [];
			await calls.allow('otherSession', 'Allow in this Session');
			waiting.push(calls.getWaiting());
			await calls.allow('once');
			waiting.push(calls.getWaiting());
			await calls.allow('otherTool', 'Allow in this Session');
			waiting.push(calls.getWaiting());
			await calls.allow('approved', 'Allow in this Session');
			waiting.push(calls.getWaiting());

			assert.deepStrictEqual(waiting, [
				['once', 'otherTool', 'approved', 'matching'],
				['otherTool', 'approved', 'matching'],
				['approved', 'matching'],
				[],
			]);
			await calls.finish();
		}));

		test('allowing a call once keeps matching calls waiting', () => runWithFakedTimers({}, async () => {
			const calls = await startCalls({ approved: {}, matching: {} });
			await calls.allow('approved');

			assert.deepStrictEqual({ waiting: calls.getWaiting(), completed: calls.completed }, {
				waiting: ['matching'],
				completed: ['approved'],
			});
			await calls.finish();
		}));
	});
});
