/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { Raw, RenderPromptResult } from '@vscode/prompt-tsx';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, suite, test, vi } from 'vitest';
import type { ChatLanguageModelToolReference, ChatPromptReference, ChatRequest, ExtendedChatResponsePart, LanguageModelChat, LanguageModelToolInformation } from 'vscode';
import { IChatMLFetcher } from '../../../../platform/chat/common/chatMLFetcher';
import { toTextPart } from '../../../../platform/chat/common/globalStringUtils';
import { StaticChatMLFetcher } from '../../../../platform/chat/test/common/staticChatMLFetcher';
import { MockEndpoint } from '../../../../platform/endpoint/test/node/mockEndpoint';
import { IResponseDelta } from '../../../../platform/networking/common/fetch';
import { IChatEndpoint } from '../../../../platform/networking/common/networking';
import { IChatWebSocketManager } from '../../../../platform/networking/node/chatWebSocketManager';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry';
import { SpyingTelemetryService } from '../../../../platform/telemetry/node/spyingTelemetryService';
import { ITestingServicesAccessor } from '../../../../platform/test/node/services';
import { NullWorkspaceFileIndex } from '../../../../platform/workspaceChunkSearch/node/nullWorkspaceFileIndex';
import { IWorkspaceFileIndex } from '../../../../platform/workspaceChunkSearch/node/workspaceFileIndex';
import { ChatResponseStreamImpl } from '../../../../util/common/chatResponseStreamImpl';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { isObject, isUndefinedOrNull } from '../../../../util/vs/base/common/types';
import { generateUuid } from '../../../../util/vs/base/common/uuid';
import { SyncDescriptor } from '../../../../util/vs/platform/instantiation/common/descriptors';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { ChatLocation, ChatResponseConfirmationPart, ChatResponseMarkdownPart, ChatResponseVoiceProgressPart, LanguageModelTextPart, LanguageModelToolResult, Uri } from '../../../../vscodeTypes';
import { Intent } from '../../../common/constants';
import { ToolCallingLoop } from '../../../intents/node/toolCallingLoop';
import { ToolResultMetadata } from '../../../prompts/node/panel/toolCalling';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { ToolName } from '../../../tools/common/toolNames';
import { Conversation, IResultMetadata, Turn, TurnStatus } from '../../common/conversation';
import { IBuildPromptContext } from '../../common/intents';
import { ToolCallRound } from '../../common/toolCallRound';
import { ChatTelemetryBuilder } from '../chatParticipantTelemetry';
import { DefaultIntentRequestHandler } from '../defaultIntentRequestHandler';
import { IIntent, IIntentInvocation, nullRenderPromptResult, promptResultMetadata } from '../intents';

suite('defaultIntentRequestHandler', () => {
	let accessor: ITestingServicesAccessor;
	let response: ExtendedChatResponsePart[];
	let chatResponse: (string | IResponseDelta[])[] = [];
	let promptResult: RenderPromptResult | RenderPromptResult[];
	let telemetry: SpyingTelemetryService;
	let fetcher: StaticChatMLFetcher;
	let endpoint: IChatEndpoint;
	let turnIdCounter = 0;
	let builtPrompts: IBuildPromptContext[] = [];
	let availableTools: LanguageModelToolInformation[] = [];
	const sessionId = 'some-session-id';

	const getTurnId = () => `turn-id-${turnIdCounter}`;

	beforeEach(async () => {
		const services = createExtensionUnitTestingServices();
		telemetry = new SpyingTelemetryService();
		chatResponse = [];
		fetcher = new StaticChatMLFetcher(chatResponse);
		services.define(ITelemetryService, telemetry);
		services.define(IChatMLFetcher, fetcher);
		services.define(IWorkspaceFileIndex, new SyncDescriptor(NullWorkspaceFileIndex));

		accessor = services.createTestingAccessor();
		endpoint = accessor.get(IInstantiationService).createInstance(MockEndpoint, undefined);
		builtPrompts = [];
		availableTools = [];
		response = [];
		promptResult = nullRenderPromptResult();
		turnIdCounter = 0;
		(ToolCallingLoop as any).NextToolCallId = 0;
		(ToolCallRound as any).generateID = () => 'static-id';
		vi.spyOn(Date, 'now').mockReturnValue(0);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		accessor.dispose();
	});

	const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

	function getDerandomizedTelemetry() {
		const evts = telemetry.getEvents();
		return cloneAndChangeWithKey(evts, (e, key) => {
			if (typeof e === 'string' && uuidRegex.test(e)) {
				return 'some-uuid';
			} else if (typeof e === 'number' && typeof key === 'string' && key.startsWith('timeTo')) {
				return '<duration>';
			}
		});
	}

	class TestIntent implements IIntent {
		constructor(readonly id: string = 'test') { }
		description = 'test intent';
		locations = [ChatLocation.Panel];
		invoke(): Promise<IIntentInvocation> {
			return Promise.resolve(new TestIntentInvocation(this, this.locations[0], endpoint));
		}
	}

	class TestIntentInvocation implements IIntentInvocation {
		public readonly context: IBuildPromptContext[] = [];

		constructor(
			readonly intent: IIntent,
			readonly location: ChatLocation,
			readonly endpoint: IChatEndpoint,
		) { }

		async buildPrompt(context: IBuildPromptContext): Promise<RenderPromptResult> {
			builtPrompts.push(context);
			if (Array.isArray(promptResult)) {
				const next = promptResult.shift();
				if (!next) {
					throw new Error('ran out of prompts');
				}
				return next;
			}

			return promptResult;
		}

		async getAvailableTools(): Promise<LanguageModelToolInformation[]> {
			return availableTools;
		}
	}

	class TestChatRequest implements ChatRequest {
		toolInvocationToken!: never;
		acceptedConfirmationData?: any[] | undefined;
		rejectedConfirmationData?: any[] | undefined;
		attempt = 1;
		enableCommandDetection = false;
		isParticipantDetected = false;
		isVoiceModeInput?: boolean;
		location = ChatLocation.Panel;
		location2 = undefined;
		prompt = 'hello world!';
		command: string | undefined;
		references: readonly ChatPromptReference[] = [];
		toolReferences: readonly ChatLanguageModelToolReference[] = [];
		model: LanguageModelChat = { family: '' } as any;
		tools = new Map();
		id = generateUuid();
		sessionId = generateUuid();
		sessionResource = Uri.parse(`test://session/${this.sessionId}`);
		hasHooksEnabled = false;
	}

	const responseStream = new ChatResponseStreamImpl(p => response.push(p), () => { }, undefined, undefined, undefined, () => Promise.resolve(undefined));
	const maxToolCallIterations = 3;

	const makeHandler = ({
		request = new TestChatRequest(),
		turns = [],
		intent = new TestIntent(),
	}: { request?: ChatRequest; turns?: Turn[]; intent?: IIntent } = {}) => {
		turns.push(new Turn(
			getTurnId(),
			{ type: 'user', message: request.prompt },
			undefined,
		));

		const instaService = accessor.get(IInstantiationService);
		return instaService.createInstance(
			DefaultIntentRequestHandler,
			intent,
			new Conversation(sessionId, turns),
			request,
			responseStream,
			CancellationToken.None,
			undefined,
			ChatLocation.Panel,
			instaService.createInstance(ChatTelemetryBuilder, Date.now(), sessionId, undefined, turns.length > 1, request, undefined),
			{ maxToolCallIterations },
			undefined,
		);
	};

	test('avoids requests when handler return is null', async () => {
		const handler = makeHandler();
		const result = await handler.getResult();
		expect(result).to.deep.equal({});
		expect(getDerandomizedTelemetry()).toMatchSnapshot();
	});

	test('makes a successful request with a single turn', async () => {
		const handler = makeHandler();
		chatResponse[0] = 'some response here :)';
		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
		};

		const result = await handler.getResult();
		expect(result).toMatchSnapshot();
		// Wait for event loop to finish as we often fire off telemetry without properly awaiting it as it doesn't matter when it is sent
		await new Promise(setImmediate);
		expect(getDerandomizedTelemetry()).toMatchSnapshot();
	});

	test('isolates and closes a subagent WebSocket connection', async () => {
		const request = new TestChatRequest();
		Object.assign(request, { subAgentInvocationId: 'subagent-1', subAgentName: 'Reviewer' });
		const requestSpy = vi.spyOn(endpoint, 'makeChatRequest2');
		const closeConnectionSpy = vi.spyOn(accessor.get(IChatWebSocketManager), 'closeConnection');
		const handler = makeHandler({ request });
		chatResponse[0] = 'some response here :)';
		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
		};

		await handler.getResult();

		expect(requestSpy.mock.calls[0][0].webSocketConnectionId).toBe('subagent-1');
		expect(closeConnectionSpy).toHaveBeenCalledWith(sessionId, 'subagent-1');
	});

	test('propagates resolvedModel into result metadata from a successful response', async () => {
		fetcher.resolvedModel = 'gpt-4o-resolved';
		const handler = makeHandler();
		chatResponse[0] = 'some response here :)';
		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
		};

		const result = await handler.getResult();
		expect(result.metadata?.resolvedModel).toBe('gpt-4o-resolved');
	});

	test('ignores stateful marker when mode instructions changed on responses api requests', async () => {
		const request = new TestChatRequest();
		(request as any).modeInstructions2 = { name: 'Agent', content: 'agent instructions', isBuiltin: true };
		(endpoint as any).apiType = 'responses';
		const requestSpy = vi.spyOn(endpoint, 'makeChatRequest2');
		const previousTurn = new Turn(generateUuid(), { message: 'previous', type: 'user' }, undefined, [], undefined, undefined, false, { name: 'Plan', content: 'plan instructions', isBuiltin: true } as any);
		const handler = makeHandler({ request, turns: [previousTurn] });
		chatResponse[0] = 'some response here :)';
		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
		};

		await handler.getResult();

		expect(requestSpy).toHaveBeenCalledOnce();
		expect(requestSpy.mock.calls[0][0].modeChanged).toBe(true);
		expect(requestSpy.mock.calls[0][0].ignoreStatefulMarker).toBeUndefined();
	});

	test('preserves default stateful marker behavior when mode instructions are unchanged on responses api requests', async () => {
		const request = new TestChatRequest();
		(request as any).modeInstructions2 = { name: 'Agent', content: 'agent instructions', isBuiltin: true };
		(endpoint as any).apiType = 'responses';
		const requestSpy = vi.spyOn(endpoint, 'makeChatRequest2');
		const previousTurn = new Turn(generateUuid(), { message: 'previous', type: 'user' }, undefined, [], undefined, undefined, false, { name: 'Agent', content: 'agent instructions', isBuiltin: true } as any);
		const handler = makeHandler({ request, turns: [previousTurn] });
		chatResponse[0] = 'some response here :)';
		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
		};

		await handler.getResult();

		expect(requestSpy).toHaveBeenCalledOnce();
		expect(requestSpy.mock.calls[0][0].modeChanged).toBe(false);
		expect(requestSpy.mock.calls[0][0].ignoreStatefulMarker).toBeUndefined();
	});

	test('makes a tool call turn', async () => {
		const handler = makeHandler();
		chatResponse[0] = [{
			text: 'some response here :)',
			copilotToolCalls: [{
				arguments: 'some args here',
				name: 'my_func',
				id: 'tool_call_id',
			}],
		}];
		chatResponse[1] = 'response to tool call';

		const toolResult = new LanguageModelToolResult([new LanguageModelTextPart('tool-result')]);

		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
			metadata: promptResultMetadata([new ToolResultMetadata('tool_call_id__vscode-0', toolResult)])
		};

		const result = await handler.getResult();
		expect(result).toMatchSnapshot();
		// Wait for event loop to finish as we often fire off telemetry without properly awaiting it as it doesn't matter when it is sent
		await new Promise(setImmediate);
		expect(getDerandomizedTelemetry()).toMatchSnapshot();

		expect(builtPrompts).toHaveLength(2);
		expect(builtPrompts[1].toolCallResults).toEqual({ 'tool_call_id__vscode-0': toolResult });
		expect(builtPrompts[1].toolCallRounds).toMatchObject([
			{
				toolCalls: [{ arguments: 'some args here', name: 'my_func', id: 'tool_call_id__vscode-0' }],
				toolInputRetry: 0,
				response: 'some response here :)',
			},
			{
				toolCalls: [],
				toolInputRetry: 0,
				response: 'response to tool call',
			},
		]);
	});

	test('toolCallDetails keeps task_complete readable and hashes only the standard custom counts', () => {
		const request = new TestChatRequest();
		const turn = new Turn(getTurnId(), { type: 'user', message: request.prompt }, undefined);
		const builder = accessor.get(IInstantiationService).createInstance(ChatTelemetryBuilder, Date.now(), sessionId, undefined, true, request, undefined);
		const reporter = builder.makeRequest(new TestIntent(), ChatLocation.Panel, new Conversation(sessionId, [turn]), [], 0, [], endpoint, 2, 0);
		const names = ['task_complete', 'private_tool', 'private_tool'];
		const round = new ToolCallRound('', names.map((name, i) => ({ name, id: String(i), arguments: '{}' })), 0);
		const tools = [...new Set(names)].map(name => ({ name, description: name, inputSchema: {}, tags: [], source: undefined }));
		const standard = vi.spyOn(telemetry, 'sendMSFTTelemetryEvent');
		const internal = vi.spyOn(telemetry, 'sendInternalMSFTTelemetryEvent');
		const enhanced = vi.spyOn(telemetry, 'sendEnhancedGHTelemetryEvent');

		reporter.sendToolCallingTelemetry([round], tools, 'maxToolCalls');

		const raw = { task_complete: 1, private_tool: 2 };
		const hashedName = `sha256:${createHash('sha256').update('private_tool').digest('hex')}`;
		for (const [spy, event, counts] of [
			[standard, 'toolCallDetails', { task_complete: 1, [hashedName]: 2 }],
			[internal, 'toolCallDetailsInternal', raw],
			[enhanced, 'toolCallDetailsExternal', raw],
		] as const) {
			expect(spy).toHaveBeenCalledWith(event, expect.objectContaining({ toolCounts: JSON.stringify(counts) }), expect.objectContaining({ totalToolCalls: 3 }));
		}
	});

	test('voice editAgent emits investigating fallback through the actual handler', async () => {
		const request = new TestChatRequest();
		request.isVoiceModeInput = true;
		availableTools = [{
			name: ToolName.ReadFile,
			description: 'Read a file.',
			inputSchema: { type: 'object' },
			tags: [],
			source: undefined,
		}];
		const requestSpy = vi.spyOn(endpoint, 'makeChatRequest2');
		const handler = makeHandler({ request, intent: new TestIntent(Intent.Agent) });
		chatResponse[0] = [{
			text: '',
			copilotToolCalls: [{
				arguments: '{}',
				name: ToolName.ReadFile,
				id: 'read_call',
			}],
		}];
		chatResponse[1] = 'done';
		const toolResult = new LanguageModelToolResult([new LanguageModelTextPart('read result')]);
		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
			metadata: promptResultMetadata([new ToolResultMetadata('read_call__vscode-0', toolResult)]),
		};

		await handler.getResult();

		expect({
			availableTools: requestSpy.mock.calls.at(0)?.[0]?.requestOptions?.tools?.map(tool => tool.function.name),
			voiceProgress: response
				.filter(part => part instanceof ChatResponseVoiceProgressPart)
				.map(part => ({ id: part.id, value: part.value })),
		}).toEqual({
			availableTools: [ToolName.ReadFile, 'report_voice_progress'],
			voiceProgress: [expect.objectContaining({ id: 'investigating' })],
		});
	});

	function fillWithToolCalls(insertN = 20) {
		promptResult = [];
		for (let i = 0; i < insertN; i++) {
			chatResponse[i] = [{
				text: `response number ${i}`,
				copilotToolCalls: [{
					arguments: 'some args here',
					name: 'my_func',
					id: `tool_call_id_${i}`,
				}],
			}];
			const toolResult = new LanguageModelToolResult([new LanguageModelTextPart(`tool-result-${i}`)]);
			promptResult[i] = {
				...nullRenderPromptResult(),
				messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
				metadata: promptResultMetadata([new ToolResultMetadata(`tool_call_id_${i}__vscode-${i}`, toolResult)])
			};
		}
	}

	function setupMultiturnToolCalls(turns: number, roundsPerTurn: number) {
		// Matches the counter in ToolCallingLoop
		let toolCallCounter = 0;
		promptResult = [];
		const setupOneRound = (startIdx: number) => {
			const endIdx = startIdx + roundsPerTurn;
			for (let i = startIdx; i < endIdx; i++) {
				const isLast = i === endIdx - 1;
				chatResponse[i] = [{
					text: `response number ${i}`,
					copilotToolCalls: isLast ?
						undefined :
						[{
							arguments: 'some args here',
							name: 'my_func',
							id: `tool_call_id_${toolCallCounter++}`,
						}],
				}];

				// ToolResultMetadata is reported by the prompt for all tool calls, in history or called this round
				const promptMetadata: ToolResultMetadata[] = [];
				for (let toolResultIdx = 0; toolResultIdx <= toolCallCounter; toolResultIdx++) {
					// For each request in a round, all the previous and current ToolResultMetadata are reported
					const toolResult = new LanguageModelToolResult([new LanguageModelTextPart(`tool-result-${toolResultIdx}`)]);
					promptMetadata.push(new ToolResultMetadata(`tool_call_id_${toolResultIdx}__vscode-${toolResultIdx}`, toolResult));
				}
				(promptResult as RenderPromptResult[])[i] = {
					...nullRenderPromptResult(),
					messages: [{ role: Raw.ChatRole.User, content: [toTextPart('hello world!')] }],
					metadata: promptResultMetadata(promptMetadata)
				};
			}
		};

		for (let i = 0; i < turns; i++) {
			setupOneRound(i * roundsPerTurn);
		}
	}

	test('confirms on max tool call iterations, and continues to iterate', async () => {
		const handler = makeHandler();
		fillWithToolCalls();
		const result1 = await handler.getResult();
		expect(result1).toMatchSnapshot();

		const last = response.at(-1);
		expect(last).toBeInstanceOf(ChatResponseConfirmationPart);

		const request = new TestChatRequest();
		request.acceptedConfirmationData = [(last as ChatResponseConfirmationPart).data];
		const handler2 = makeHandler({ request });
		expect(await handler2.getResult()).toMatchSnapshot();

		expect(response).toMatchSnapshot();
		// Wait for event loop to finish as we often fire off telemetry without properly awaiting it as it doesn't matter when it is sent
		await new Promise(setImmediate);
		expect(getDerandomizedTelemetry()).toMatchSnapshot();
	});

	test.each([
		{ name: 'after continuing', filtered: false, exceeded: true },
		{ name: 'across a prompt-filtered turn', filtered: true, exceeded: true },
		{ name: 'without hitting the limit', filtered: false, exceeded: false },
	])('persists only results deferred by the tool limit $name', async ({ filtered, exceeded }) => {
		const call = (id: string) => ({ id, name: 'my_func', arguments: '{}' });
		const toolResult = (id: string) => new LanguageModelToolResult([new LanguageModelTextPart(id)]);
		const metadata: Partial<IResultMetadata> = {
			maxToolCallsExceeded: exceeded,
			toolCallRounds: [
				new ToolCallRound('', [call('older')], 0),
				new ToolCallRound('', [call('a'), call('b'), call('missing'), call('saved')], 0),
			],
			toolCallResults: { saved: toolResult('original') },
		};
		const previous = new Turn('prior', { type: 'user', message: 'task' });
		previous.setResponse(TurnStatus.Success, undefined, undefined, { metadata });
		const turns = [previous];
		if (filtered) {
			const skipped = new Turn('skipped', { type: 'user', message: 'filtered' });
			skipped.setResponse(TurnStatus.PromptFiltered, undefined, undefined, {});
			turns.push(skipped);
		}

		// The renderer reports results from history as well as the calls just executed.
		chatResponse[0] = 'done';
		promptResult = {
			...nullRenderPromptResult(),
			messages: [{ role: Raw.ChatRole.User, content: [toTextPart('continue')] }],
			metadata: promptResultMetadata(['older', 'a', 'b', 'saved', 'unrelated'].map(id => new ToolResultMetadata(id, toolResult(id)))),
		};

		const result = await makeHandler({ turns }).getResult();
		expect({
			response: result.errorDetails,
			persisted: result.metadata?.toolCallResults,
			previous: previous.resultMetadata?.toolCallResults,
		}).toEqual({
			response: undefined,
			persisted: exceeded ? { a: toolResult('a'), b: toolResult('b') } : undefined,
			previous: { saved: toolResult('original') },
		});
	});

	test('ChatResult metadata after multiple turns only has tool results from current turn', async () => {
		const request = new TestChatRequest();
		const handler = makeHandler();
		setupMultiturnToolCalls(2, maxToolCallIterations);
		const result1 = await handler.getResult();
		expect(result1.metadata).toMatchSnapshot();

		const turn1 = new Turn(generateUuid(), { message: request.prompt, type: 'user' }, undefined);
		const handler2 = makeHandler({ request, turns: [turn1] });
		const result2 = await handler2.getResult();
		expect(result2.metadata).toMatchSnapshot();
	});

	test('aborts on max tool call iterations', async () => {
		fillWithToolCalls();
		const handler = makeHandler();
		await handler.getResult();

		const last = response.at(-1);
		expect(last).toBeInstanceOf(ChatResponseConfirmationPart);

		const request = new TestChatRequest();
		request.rejectedConfirmationData = [(last as ChatResponseConfirmationPart).data];
		request.prompt = (last as ChatResponseConfirmationPart).buttons![1];
		const handler2 = makeHandler({ request });
		await handler2.getResult();

		const last2 = response.at(-1);
		expect(last2).toBeInstanceOf(ChatResponseMarkdownPart);
		expect((last2 as ChatResponseMarkdownPart).value.value).toMatchInlineSnapshot(`"Let me know if there's anything else I can help with!"`);
	});
});


function cloneAndChangeWithKey(obj: any, changer: (orig: any, key?: string | number) => any): any {
	return _cloneAndChangeWithKey(obj, changer, new Set(), undefined);
}

function _cloneAndChangeWithKey(obj: any, changer: (orig: any, key?: string | number) => any, seen: Set<any>, key: string | number | undefined): any {
	if (isUndefinedOrNull(obj)) {
		return obj;
	}

	const changed = changer(obj, key);
	if (typeof changed !== 'undefined') {
		return changed;
	}

	if (Array.isArray(obj)) {
		const r1: any[] = [];
		for (const [i, e] of obj.entries()) {
			r1.push(_cloneAndChangeWithKey(e, changer, seen, i));
		}
		return r1;
	}

	if (isObject(obj)) {
		if (seen.has(obj)) {
			throw new Error('Cannot clone recursive data-structure');
		}
		seen.add(obj);
		const r2 = {};
		for (const i2 in obj) {
			if (Object.prototype.hasOwnProperty.call(obj, i2)) {
				(r2 as any)[i2] = _cloneAndChangeWithKey(obj[i2], changer, seen, i2);
			}
		}
		seen.delete(obj);
		return r2;
	}

	return obj;
}
