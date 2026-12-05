/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Raw } from '@vscode/prompt-tsx';
import { describe, expect, test, vi } from 'vitest';
import type * as vscode from 'vscode';
import {
	IChatHookService,
	type IPostToolUseHookResult,
	type IPreToolUseHookResult,
} from '../../../../../platform/chat/common/chatHookService';
import { ConfigKey, IConfigurationService } from '../../../../../platform/configuration/common/configurationService';
import { IEndpointProvider } from '../../../../../platform/endpoint/common/endpointProvider';
import type { IChatEndpoint } from '../../../../../platform/networking/common/networking';
import { DeferredPromise } from '../../../../../util/vs/base/common/async';
import { CancellationToken } from '../../../../../util/vs/base/common/cancellation';
import { Event } from '../../../../../util/vs/base/common/event';
import { constObservable } from '../../../../../util/vs/base/common/observable';
import { IInstantiationService } from '../../../../../util/vs/platform/instantiation/common/instantiation';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry';
import { SpyingTelemetryService } from '../../../../../platform/telemetry/node/spyingTelemetryService';
import { LanguageModelDataPart, LanguageModelTextPart, LanguageModelToolResult } from '../../../../../vscodeTypes';
import { ChatVariablesCollection } from '../../../../prompt/common/chatVariablesCollection';
import type { Conversation } from '../../../../prompt/common/conversation';
import type { IBuildPromptContext, IToolCallRound } from '../../../../prompt/common/intents';
import { createExtensionUnitTestingServices } from '../../../../test/node/services';
import { ToolName } from '../../../../tools/common/toolNames';
import { IToolsService, type IToolValidationResult } from '../../../../tools/common/toolsService';
import { renderPromptElement } from '../../base/promptRenderer';
import { ChatToolCalls, getInvalidImagePlaceholder } from '../toolCalling';
import { ChatImageMimeType } from '../../../../conversation/common/languageModelChatMessageHelpers';
import { nonImages, realImages } from '../../../../../util/common/test/imageFixtures';
import { URI } from '../../../../../util/vs/base/common/uri';

class CapturingChatHookService implements IChatHookService {
	declare readonly _serviceBrand: undefined;

	public lastPreToolUseCall: {
		readonly toolName: string;
		readonly toolInput: unknown;
		readonly toolCallId: string;
		readonly hooks: vscode.ChatRequestHooks | undefined;
		readonly sessionId: string | undefined;
		readonly token: vscode.CancellationToken | undefined;
	} | undefined;

	public postToolUseCalled = false;
	public readonly postToolUseStarted = new DeferredPromise<void>();

	constructor(
		private readonly hookResult: IPreToolUseHookResult | undefined,
		private readonly postHookResult: Promise<IPostToolUseHookResult | undefined> = Promise.resolve(undefined),
	) { }

	logConfiguredHooks(): void { }

	async executeHook(): Promise<never[]> {
		return [];
	}

	async executePreToolUseHook(
		toolName: string,
		toolInput: unknown,
		toolCallId: string,
		hooks: vscode.ChatRequestHooks | undefined,
		sessionId?: string,
		token?: vscode.CancellationToken,
	): Promise<IPreToolUseHookResult | undefined> {
		this.lastPreToolUseCall = { toolName, toolInput, toolCallId, hooks, sessionId, token };
		return this.hookResult;
	}

	async executePostToolUseHook(): Promise<IPostToolUseHookResult | undefined> {
		this.postToolUseCalled = true;
		this.postToolUseStarted.complete();
		return this.postHookResult;
	}
}

class CapturingToolsService implements IToolsService {
	declare readonly _serviceBrand: undefined;

	onWillInvokeTool = Event.None;

	readonly tools: ReadonlyArray<vscode.LanguageModelToolInformation>;
	readonly copilotTools = new Map();
	readonly modelSpecificTools = constObservable([]);

	public lastInvocation: {
		readonly name: string;
		readonly options: vscode.LanguageModelToolInvocationOptions<unknown>;
		readonly endpointModel: string | undefined;
		readonly token: vscode.CancellationToken;
	} | undefined;

	public lastToolResult: vscode.LanguageModelToolResult2 | undefined;

	constructor(tool: vscode.LanguageModelToolInformation) {
		this.tools = [tool];
	}

	getCopilotTool(): undefined {
		return undefined;
	}

	invokeTool(): Thenable<vscode.LanguageModelToolResult2> {
		throw new Error('Not implemented in test');
	}

	async invokeToolWithEndpoint(
		name: string,
		options: vscode.LanguageModelToolInvocationOptions<unknown>,
		endpoint: { model: string } | undefined,
		token: vscode.CancellationToken,
	): Promise<vscode.LanguageModelToolResult2> {
		this.lastInvocation = { name, options, endpointModel: endpoint?.model, token };
		const result = new LanguageModelToolResult([new LanguageModelTextPart('tool-ok')]);
		this.lastToolResult = result;
		return result;
	}

	getTool(name: string): vscode.LanguageModelToolInformation | undefined {
		return this.tools.find(t => t.name === name);
	}

	getToolByToolReferenceName(): undefined {
		return undefined;
	}

	validateToolInput(_name: string, input: string): IToolValidationResult {
		return { inputObj: JSON.parse(input) };
	}

	validateToolName(): undefined {
		return undefined;
	}

	getEnabledTools(): vscode.LanguageModelToolInformation[] {
		return [];
	}
}

class ParallelAwareToolsService implements IToolsService {
	declare readonly _serviceBrand: undefined;

	onWillInvokeTool = Event.None;

	readonly tools: ReadonlyArray<vscode.LanguageModelToolInformation>;
	readonly copilotTools = new Map();
	readonly modelSpecificTools = constObservable([]);

	public readonly startedCallIds: string[] = [];
	private readonly pendingCalls = new Map<string, DeferredPromise<vscode.LanguageModelToolResult2>>();
	private readonly startedWaiters: Array<{ expectedCount: number; deferred: DeferredPromise<void> }> = [];

	constructor(tool: vscode.LanguageModelToolInformation) {
		this.tools = [tool];
	}

	getCopilotTool(): undefined {
		return undefined;
	}

	invokeTool(): Thenable<vscode.LanguageModelToolResult2> {
		throw new Error('Not implemented in test');
	}

	invokeToolWithEndpoint(
		_name: string,
		options: vscode.LanguageModelToolInvocationOptions<unknown>,
		_endpoint: { model: string } | undefined,
		_token: vscode.CancellationToken,
	): Promise<vscode.LanguageModelToolResult2> {
		const callId = options.chatStreamToolCallId ?? `missing-${this.startedCallIds.length}`;
		this.startedCallIds.push(callId);
		this.resolveStartedWaiters();
		const deferred = new DeferredPromise<vscode.LanguageModelToolResult2>();
		this.pendingCalls.set(callId, deferred);
		return deferred.p;
	}

	waitForStartedCalls(expectedCount: number): Promise<void> {
		if (this.startedCallIds.length >= expectedCount) {
			return Promise.resolve();
		}

		const deferred = new DeferredPromise<void>();
		this.startedWaiters.push({ expectedCount, deferred });
		return deferred.p;
	}

	private resolveStartedWaiters(): void {
		for (let index = this.startedWaiters.length - 1; index >= 0; index--) {
			const waiter = this.startedWaiters[index];
			if (this.startedCallIds.length >= waiter.expectedCount) {
				void waiter.deferred.complete();
				this.startedWaiters.splice(index, 1);
			}
		}
	}

	resolveCall(callId: string, value = 'tool-ok'): void {
		const pending = this.pendingCalls.get(callId);
		if (!pending) {
			throw new Error(`Missing pending call: ${callId}`);
		}

		void pending.complete(new LanguageModelToolResult([new LanguageModelTextPart(value)]));
		this.pendingCalls.delete(callId);
	}

	getTool(name: string): vscode.LanguageModelToolInformation | undefined {
		return this.tools.find(t => t.name === name);
	}

	getToolByToolReferenceName(): undefined {
		return undefined;
	}

	validateToolInput(_name: string, input: string): IToolValidationResult {
		return { inputObj: JSON.parse(input) };
	}

	validateToolName(): undefined {
		return undefined;
	}

	getEnabledTools(): vscode.LanguageModelToolInformation[] {
		return [];
	}
}

describe('ChatToolCalls (toolCalling.tsx)', () => {
	test('starts multiple sub-agent tool calls in parallel', async () => {
		const toolName = ToolName.CoreRunSubagent;
		const firstCallId = 'subagent-call-1';
		const secondCallId = 'subagent-call-2';

		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'sub-agent tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};

		const testingServiceCollection = createExtensionUnitTestingServices();
		const toolsService = new ParallelAwareToolsService(toolInfo);
		testingServiceCollection.define(IToolsService, toolsService);

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');

		const round: IToolCallRound = {
			id: 'round-1',
			response: 'calling sub-agents',
			toolInputRetry: 0,
			toolCalls: [
				{ name: toolName, arguments: JSON.stringify({ query: 'one' }), id: firstCallId },
				{ name: toolName, arguments: JSON.stringify({ query: 'two' }), id: secondCallId },
			],
		};

		const promptContext: IBuildPromptContext = {
			query: 'test',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation: { sessionId: 'session-123' } as unknown as Conversation,
			request: {} as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
			},
		};

		const renderPromise = renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults: undefined,
		});

		await toolsService.waitForStartedCalls(2);

		expect(toolsService.startedCallIds).toEqual([firstCallId, secondCallId]);

		toolsService.resolveCall(firstCallId);
		toolsService.resolveCall(secondCallId);

		await renderPromise;
	});

	test('calls preToolUse hook with validated input and respects hook output', async () => {
		const toolName = 'myTool';
		const toolArgs = JSON.stringify({ x: 1 });
		const toolCallId = 'call-1';
		const hookContext = 'extra policy context';

		const updatedInput = { x: 2, safe: true };
		const hooks: vscode.ChatRequestHooks = { PreToolUse: [] };

		const hookResult: IPreToolUseHookResult = {
			permissionDecision: 'ask',
			permissionDecisionReason: 'Needs confirmation',
			updatedInput,
			additionalContext: [hookContext],
		};

		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'test tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};

		const testingServiceCollection = createExtensionUnitTestingServices();
		const toolsService = new CapturingToolsService(toolInfo);
		const hookService = new CapturingChatHookService(hookResult);
		testingServiceCollection.define(IToolsService, toolsService);
		testingServiceCollection.define(IChatHookService, hookService);

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');

		const round: IToolCallRound = {
			id: 'round-1',
			response: 'calling tool',
			toolInputRetry: 0,
			toolCalls: [{ name: toolName, arguments: toolArgs, id: toolCallId }],
		};

		const conversation = { sessionId: 'session-123' } as unknown as Conversation;
		const sessionResource = URI.parse('vscode-chat://session/session-123');
		const promptContext: IBuildPromptContext = {
			query: 'test',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation,
			request: { hooks, sessionResource } as unknown as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
				subAgentInvocationId: 'execution-parent-call',
			},
		};

		await renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults: undefined,
		});

		// Hook called with validated (original) input
		expect(hookService.lastPreToolUseCall).toEqual({
			toolName,
			toolInput: { x: 1 },
			toolCallId,
			hooks,
			sessionId: 'session-123',
			token: CancellationToken.None,
		});

		// Tool invoked with updatedInput from hook
		expect(toolsService.lastInvocation?.name).toBe(toolName);
		expect(toolsService.lastInvocation?.options.input).toEqual(updatedInput);
		expect(toolsService.lastInvocation?.options.chatSessionResource?.toString()).toBe(sessionResource.toString());
		expect(toolsService.lastInvocation?.options.subAgentInvocationId).toBe('execution-parent-call');
		expect(toolsService.lastInvocation?.options.preToolUseResult).toEqual({
			permissionDecision: 'ask',
			permissionDecisionReason: 'Needs confirmation',
			updatedInput,
		});

		// Hook additionalContext is appended to the tool result content
		const contentText = (toolsService.lastToolResult?.content ?? [])
			.filter((p): p is LanguageModelTextPart => p instanceof LanguageModelTextPart)
			.map(p => p.value)
			.join('\n');
		expect(contentText).toContain('<PreToolUse-context>');
		expect(contentText).toContain(hookContext);
	});

	test('waits for postToolUse additionalContext before completing the rendered tool result', async () => {
		const toolName = 'myTool';
		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'test tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};
		const postHookResult = new DeferredPromise<IPostToolUseHookResult | undefined>();
		const testingServiceCollection = createExtensionUnitTestingServices();
		const toolsService = new CapturingToolsService(toolInfo);
		const hookService = new CapturingChatHookService(undefined, postHookResult.p);
		testingServiceCollection.define(IToolsService, toolsService);
		testingServiceCollection.define(IChatHookService, hookService);

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');
		const promptContext: IBuildPromptContext = {
			query: 'test',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation: { sessionId: 'session-post' } as unknown as Conversation,
			request: { hooks: { PostToolUse: [] } } as unknown as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
			},
		};
		const round: IToolCallRound = {
			id: 'round-1',
			response: 'calling tool',
			toolInputRetry: 0,
			toolCalls: [{ name: toolName, arguments: JSON.stringify({ x: 1 }), id: 'call-post' }],
		};

		let renderSettled = false;
		const renderPromise = renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults: undefined,
		}).then(result => {
			renderSettled = true;
			return result;
		});
		await hookService.postToolUseStarted.p;
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(renderSettled).toBe(false);

		postHookResult.complete({ additionalContext: ['post-tool context'] });
		await renderPromise;
		const contentText = (toolsService.lastToolResult?.content ?? [])
			.filter((part): part is LanguageModelTextPart => part instanceof LanguageModelTextPart)
			.map(part => part.value)
			.join('\n');
		expect(contentText).toContain('<PostToolUse-context>');
		expect(contentText).toContain('post-tool context');
	});

	test('skips postToolUse hook when preToolUse denies the tool but still appends preToolUse context', async () => {
		const toolName = 'blockedTool';
		const toolArgs = JSON.stringify({ cmd: 'dangerous' });
		const toolCallId = 'call-denied';
		const denyContext = 'This tool was blocked by policy';

		const hookResult: IPreToolUseHookResult = {
			permissionDecision: 'deny',
			permissionDecisionReason: 'Blocked by security policy',
			additionalContext: [denyContext],
		};

		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'blocked tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};

		const testingServiceCollection = createExtensionUnitTestingServices();
		const toolsService = new CapturingToolsService(toolInfo);
		const hookService = new CapturingChatHookService(hookResult);
		testingServiceCollection.define(IToolsService, toolsService);
		testingServiceCollection.define(IChatHookService, hookService);

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');

		const round: IToolCallRound = {
			id: 'round-1',
			response: 'calling tool',
			toolInputRetry: 0,
			toolCalls: [{ name: toolName, arguments: toolArgs, id: toolCallId }],
		};

		const hooks: vscode.ChatRequestHooks = { PreToolUse: [] };
		const promptContext: IBuildPromptContext = {
			query: 'test',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation: { sessionId: 'session-deny' } as unknown as Conversation,
			request: { hooks } as unknown as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
			},
		};

		await renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults: undefined,
		});

		// PreToolUse hook was called
		expect(hookService.lastPreToolUseCall).toBeDefined();

		// PostToolUse hook should NOT have been called since PreToolUse denied the tool
		expect(hookService.postToolUseCalled).toBe(false);

		// The tool is still invoked with the deny preToolUseResult passed through
		expect(toolsService.lastInvocation).toBeDefined();
		expect(toolsService.lastInvocation?.name).toBe('blockedTool');
		expect(toolsService.lastInvocation?.options.preToolUseResult).toEqual({
			permissionDecision: 'deny',
			permissionDecisionReason: 'Blocked by security policy',
			updatedInput: undefined,
		});
		// PreToolUse context should still be appended to the tool result
		const contentText = (toolsService.lastToolResult?.content ?? [])
			.filter((p): p is LanguageModelTextPart => p instanceof LanguageModelTextPart)
			.map(p => p.value)
			.join('\n');
		expect(contentText).toContain('<PreToolUse-context>');
		expect(contentText).toContain(denyContext);
		expect(contentText).not.toContain('<PostToolUse-context>');
	});

	test('synthesizes missing historical tool results for stateful Responses rounds', async () => {
		const toolName = 'testTool';
		const completedCallId = 'call-completed';
		const missingCallIds = ['call-missing-1', 'call-missing-2'];
		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'test tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};

		const testingServiceCollection = createExtensionUnitTestingServices();
		testingServiceCollection.define(IToolsService, new CapturingToolsService(toolInfo));

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');
		const responsesEndpoint = Object.create(endpoint) as IChatEndpoint;
		Object.defineProperty(responsesEndpoint, 'apiType', { value: 'responses' });

		const round: IToolCallRound = {
			id: 'round-stateful',
			response: 'calling tools',
			toolInputRetry: 0,
			statefulMarker: 'resp-stateful',
			toolCalls: [completedCallId, ...missingCallIds].map(id => ({ name: toolName, arguments: '{}', id })),
		};
		const toolCallResults: Record<string, vscode.LanguageModelToolResult> = {
			[completedCallId]: new LanguageModelToolResult([new LanguageModelTextPart('completed output')]),
		};
		const promptContext: IBuildPromptContext = {
			query: 'continue',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation: { sessionId: 'session-stateful' } as unknown as Conversation,
			request: {} as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
			},
		};

		const { messages } = await renderPromptElement(instantiationService, responsesEndpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults,
			isHistorical: true,
		});
		const assistantMessage = messages.find((message): message is Raw.AssistantChatMessage => message.role === Raw.ChatRole.Assistant);
		const toolMessages = messages.filter((message): message is Raw.ToolChatMessage => message.role === Raw.ChatRole.Tool);
		const toolOutputs = toolMessages.map(message => ({
			id: message.toolCallId,
			text: message.content
				.filter((part): part is Raw.ChatCompletionContentPartText => part.type === Raw.ChatCompletionContentPartKind.Text)
				.map(part => part.text)
				.join(''),
		}));

		const { messages: nonResponsesMessages } = await renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults,
			isHistorical: true,
		});
		const nonResponsesAssistantMessage = nonResponsesMessages.find((message): message is Raw.AssistantChatMessage => message.role === Raw.ChatRole.Assistant);
		const { messages: markerlessResponsesMessages } = await renderPromptElement(instantiationService, responsesEndpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [{ ...round, statefulMarker: undefined }],
			toolCallResults,
			isHistorical: true,
		});
		const markerlessResponsesAssistantMessage = markerlessResponsesMessages.find((message): message is Raw.AssistantChatMessage => message.role === Raw.ChatRole.Assistant);

		expect({
			assistantToolCallIds: assistantMessage?.toolCalls?.map(call => call.id),
			toolOutputs,
			nonResponsesToolCallIds: nonResponsesAssistantMessage?.toolCalls?.map(call => call.id),
			markerlessResponsesToolCallIds: markerlessResponsesAssistantMessage?.toolCalls?.map(call => call.id),
		}).toEqual({
			assistantToolCallIds: [completedCallId, ...missingCallIds],
			toolOutputs: [
				{ id: completedCallId, text: 'completed output' },
				...missingCallIds.map(id => ({
					id,
					text: JSON.stringify({
						status: 'outcome_unknown',
						message: 'No tool output was recorded. Verify the current state before retrying this tool if its result is still needed.',
					}),
				})),
			],
			nonResponsesToolCallIds: [completedCallId],
			markerlessResponsesToolCallIds: [completedCallId],
		});
	});

	test('replaces images with placeholders for historical turns', async () => {
		const toolName = 'viewImage';
		const toolCallId = 'call-img-1';

		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'view image tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};

		const testingServiceCollection = createExtensionUnitTestingServices();
		const toolsService = new CapturingToolsService(toolInfo);
		testingServiceCollection.define(IToolsService, toolsService);

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');

		const imageData = new Uint8Array(1024);
		const toolCallResults: Record<string, vscode.LanguageModelToolResult> = {
			[toolCallId]: new LanguageModelToolResult([
				new LanguageModelTextPart('some text result'),
				LanguageModelDataPart.image(imageData, 'image/png'),
			]),
		};

		const round: IToolCallRound = {
			id: 'round-1',
			response: 'viewing image',
			toolInputRetry: 0,
			toolCalls: [{ name: toolName, arguments: '{}', id: toolCallId }],
		};

		const promptContext: IBuildPromptContext = {
			query: 'test',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation: { sessionId: 'session-img' } as unknown as Conversation,
			request: {} as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
			},
		};

		const { messages } = await renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults,
			isHistorical: true,
		});

		const serialized = JSON.stringify(messages);
		expect(serialized).toContain('Image was previously shown to you');
		expect(serialized).toContain('some text result');
		// Should not contain base64 image data
		expect(serialized).not.toContain('image_url');
	});

	test('enforces shared image budget across tool results', async () => {
		const toolName = 'viewImage';
		const firstCallId = 'call-big-1';
		const secondCallId = 'call-big-2';

		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'view image tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};

		const testingServiceCollection = createExtensionUnitTestingServices();
		const toolsService = new CapturingToolsService(toolInfo);
		testingServiceCollection.define(IToolsService, toolsService);

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');

		// Disable image uploads so images go through the base64 path where the budget applies
		const configService = accessor.get(IConfigurationService);
		await configService.setConfig(ConfigKey.EnableChatImageUpload, false);

		// Each image is 3MB — individually exceeds the 2.5MB shared budget (half of 5MB CAPI limit)
		const bigImage = new Uint8Array(3 * 1024 * 1024);
		const toolCallResults: Record<string, vscode.LanguageModelToolResult> = {
			[firstCallId]: new LanguageModelToolResult([
				LanguageModelDataPart.image(bigImage, 'image/png'),
			]),
			[secondCallId]: new LanguageModelToolResult([
				LanguageModelDataPart.image(bigImage, 'image/png'),
			]),
		};

		const round: IToolCallRound = {
			id: 'round-1',
			response: 'viewing images',
			toolInputRetry: 0,
			toolCalls: [
				{ name: toolName, arguments: '{}', id: firstCallId },
				{ name: toolName, arguments: '{}', id: secondCallId },
			],
		};

		const promptContext: IBuildPromptContext = {
			query: 'test',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation: { sessionId: 'session-budget' } as unknown as Conversation,
			request: {} as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
			},
		};

		const { messages } = await renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults,
		});

		const serialized = JSON.stringify(messages);
		// Both images exceed the 2.5MB shared budget and should be replaced with placeholders
		expect(serialized).toContain('context image budget exceeded');
		expect(serialized).not.toContain('image_url');
	});

	test('labels tool result images by their bytes and omits data that is not an image', async () => {
		const toolName = 'viewImage';
		const toolInfo: vscode.LanguageModelToolInformation = {
			name: toolName,
			description: 'view image tool',
			source: undefined,
			inputSchema: undefined,
			tags: [],
		};

		const testingServiceCollection = createExtensionUnitTestingServices();
		testingServiceCollection.define(IToolsService, new CapturingToolsService(toolInfo));

		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpoint = await accessor.get(IEndpointProvider).getChatEndpoint('copilot-utility');
		await accessor.get(IConfigurationService).setConfig(ConfigKey.EnableChatImageUpload, false);

		// Every real image declared as every image type (correctly or not), plus every
		// non-image file declared as each image type.
		const declaredMimeTypes = Object.values(ChatImageMimeType);
		const cases = [
			...Object.entries(realImages).flatMap(([actualMimeType, data]) => declaredMimeTypes.map(declaredMimeType => ({ name: actualMimeType, data, declaredMimeType, actualMimeType }))),
			...Object.entries(nonImages).flatMap(([name, data]) => declaredMimeTypes.map(declaredMimeType => ({ name, data, declaredMimeType, actualMimeType: undefined }))),
		].map((c, index) => ({ ...c, callId: `call-${index}` }));

		const toolCallResults: Record<string, vscode.LanguageModelToolResult> = Object.fromEntries(
			cases.map(c => [c.callId, new LanguageModelToolResult([LanguageModelDataPart.image(c.data, c.declaredMimeType)])])
		);
		const round: IToolCallRound = {
			id: 'round-1',
			response: 'viewing images',
			toolInputRetry: 0,
			toolCalls: cases.map(c => ({ name: toolName, arguments: '{}', id: c.callId })),
		};
		const promptContext: IBuildPromptContext = {
			query: 'test',
			history: [],
			chatVariables: new ChatVariablesCollection(),
			conversation: { sessionId: 'session-sniff' } as unknown as Conversation,
			request: {} as vscode.ChatRequest,
			tools: {
				toolReferences: [],
				toolInvocationToken: {} as vscode.ChatParticipantToolToken,
				availableTools: [toolInfo],
			},
		};

		const { messages } = await renderPromptElement(instantiationService, endpoint, ChatToolCalls, {
			promptContext,
			toolCallRounds: [round],
			toolCallResults,
		});

		const describeToolResult = (callId: string) => {
			const message = messages.find(m => m.role === Raw.ChatRole.Tool && m.toolCallId === callId);
			return message?.content.map(part => part.type === Raw.ChatCompletionContentPartKind.Image
				? { image: part.imageUrl.url, mediaType: part.imageUrl.mediaType }
				: part.type === Raw.ChatCompletionContentPartKind.Text ? { text: part.text } : { other: part.type });
		};

		const actual = cases.map(c => ({ name: c.name, declaredMimeType: c.declaredMimeType, content: describeToolResult(c.callId) }));
		const expected = cases.map(c => ({
			name: c.name,
			declaredMimeType: c.declaredMimeType,
			content: c.actualMimeType
				? [{ image: `data:${c.actualMimeType};base64,${Buffer.from(c.data).toString('base64')}`, mediaType: c.actualMimeType }]
				: [{ text: getInvalidImagePlaceholder(c.declaredMimeType) }],
		}));
		expect(actual).toEqual(expected);
	});

	test('sendInvokedToolTelemetry handles tool results with images without crashing', async () => {
		// Regression test for issue #312813: ensure sendInvokedToolTelemetry uses DI to instantiate
		// PrimitiveToolResult so that @IPromptEndpoint is properly injected when rendering images.
		// Previously, it used raw BasePromptRenderer which bypassed DI, causing 'Cannot read properties
		// of undefined (reading "supportsVision")' when a tool result contained an image.

		const testingServiceCollection = createExtensionUnitTestingServices();
		const spyingTelemetryService = new SpyingTelemetryService();
		testingServiceCollection.define(ITelemetryService, spyingTelemetryService);
		const accessor = testingServiceCollection.createTestingAccessor();
		const instantiationService = accessor.get(IInstantiationService);
		const endpointProvider = accessor.get(IEndpointProvider);
		const endpoint = await endpointProvider.getChatEndpoint('copilot-utility');
		const telemetryService = accessor.get(ITelemetryService);
		const configService = accessor.get(IConfigurationService);

		// Disable image uploads in test environment to avoid auth requirement
		await configService.setConfig(ConfigKey.EnableChatImageUpload, false);

		// Import the function we're testing
		const { sendInvokedToolTelemetry } = await import('../toolCalling');

		// Create a tool result with an image
		const imageData = new Uint8Array(1024);
		const toolResult = new LanguageModelToolResult([
			new LanguageModelTextPart('Tool executed successfully'),
			LanguageModelDataPart.image(imageData, 'image/png'),
		]);

		// This should not throw — the endpoint and all services must be properly injected so that
		// onImage() can read this.endpoint.supportsVision without crashing.
		// The function is fire-and-forget (returns undefined), so we just verify it doesn't throw.
		expect(() => {
			sendInvokedToolTelemetry(
				instantiationService,
				endpoint as IChatEndpoint,
				telemetryService,
				'testTool',
				toolResult,
				{ conversationId: 'conversation-id', requestId: 'request-id' },
			);
		}).not.toThrow();

		await vi.waitFor(() => {
			const telemetryEvent = spyingTelemetryService.getEvents().telemetryServiceEvents.find(event => event.eventName === 'agent.tool.responseLength');
			expect(telemetryEvent).toMatchObject({
				properties: {
					conversationId: 'conversation-id',
					requestId: 'request-id',
					model: endpoint.model,
					toolName: 'sha256:d74733881f91036fcf8deed09485f16fe48e5dc5e7d2e94f14493662b75b274f',
				},
				measurements: {
					tokenCount: expect.any(Number),
				},
			});
		});

		sendInvokedToolTelemetry(
			instantiationService,
			endpoint as IChatEndpoint,
			telemetryService,
			ToolName.ReadFile,
			new LanguageModelToolResult([new LanguageModelTextPart('ok')]),
			{ conversationId: 'conversation-id', requestId: 'request-id' },
		);

		await vi.waitFor(() => {
			const events = spyingTelemetryService.getEvents().telemetryServiceEvents.filter(event => event.eventName === 'agent.tool.responseLength');
			expect(events).toHaveLength(2);
			expect(events[1]).toMatchObject({
				properties: {
					toolName: ToolName.ReadFile,
				},
			});
		});
	});
});
