/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import type { IByokLmChatRequest, IByokLmStreamDelta } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKey, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { AgentHostByokLmHandler } from '../../../browser/agentSessions/agentHost/agentHostByokLmHandler.js';
import { AgentHostModelSourceStatusService } from '../../../browser/agentSessions/agentHost/agentHostModelSourceStatusService.js';
import { SessionType } from '../../../common/chatSessionsService.js';
import { ChatMessageRole, IChatMessage, IChatResponsePart, ILanguageModelChatMetadata, ILanguageModelChatRequestOptions, ILanguageModelChatResponse, ILanguageModelsService } from '../../../common/languageModels.js';

interface ICapturedRequest {
	modelId: string;
	messages: IChatMessage[];
	options: ILanguageModelChatRequestOptions;
}

/**
 * Fake LM API service: resolves a small fixed model set and replays a
 * scripted response stream, capturing what the handler forwarded. Stands in
 * for the renderer's real `ILanguageModelsService` so the bridge handler can be
 * exercised without any extension or model provider.
 */
class TestLanguageModelsService extends mock<ILanguageModelsService>() {

	captured: ICapturedRequest | undefined;

	override readonly onDidChangeLanguageModels = Event.None;
	override readonly onDidChangeModelVisibility: Event<void>;

	constructor(
		private readonly _models: ReadonlyMap<string, ILanguageModelChatMetadata>,
		private readonly _respond: (request: ICapturedRequest) => ILanguageModelChatResponse,
		onDidChangeModelVisibility = Event.None,
		private readonly _isModelHidden: (identifier: string) => boolean = () => false,
	) {
		super();
		this.onDidChangeModelVisibility = onDidChangeModelVisibility;
	}

	override getLanguageModelIds(): string[] {
		return [...this._models.keys()];
	}

	override lookupLanguageModel(modelId: string): ILanguageModelChatMetadata | undefined {
		return this._models.get(modelId);
	}

	override isModelHidden(identifier: string): boolean {
		return this._isModelHidden(identifier);
	}

	override async sendChatRequest(modelId: string, _from: ExtensionIdentifier | undefined, messages: IChatMessage[], options: ILanguageModelChatRequestOptions, _token: CancellationToken): Promise<ILanguageModelChatResponse> {
		this.captured = { modelId, messages, options };
		return this._respond(this.captured);
	}
}

class TestChatEntitlementService extends mock<IChatEntitlementService>() {
	constructor(private readonly _contextKeyService: IContextKeyService) {
		super();
	}

	override get clientByokEnabled(): boolean {
		return this._contextKeyService.getContextKeyValue<boolean>(ChatEntitlementContextKeys.clientByokEnabled.key) === true;
	}
}

function byokModel(vendor: string, id: string, capabilities?: ILanguageModelChatMetadata['capabilities']): ILanguageModelChatMetadata {
	return {
		extension: new ExtensionIdentifier('test.byok'),
		name: `${vendor} ${id}`,
		id,
		vendor,
		version: '1.0.0',
		family: 'test',
		maxInputTokens: 1000,
		maxOutputTokens: 1000,
		isDefaultForLocation: {},
		isBYOK: true,
		capabilities,
	};
}

function responseOf(parts: IChatResponsePart[]): ILanguageModelChatResponse {
	return {
		stream: (async function* () {
			for (const part of parts) {
				yield part;
			}
		})(),
		result: Promise.resolve(undefined),
	};
}

suite('AgentHostByokLmHandler', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createPolicyContext(enabled: boolean): { contextKeyService: IContextKeyService; clientByokEnabled: IContextKey<boolean> } {
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		const clientByokEnabled = ChatEntitlementContextKeys.clientByokEnabled.bindTo(contextKeyService);
		clientByokEnabled.set(enabled);
		return { contextKeyService, clientByokEnabled };
	}

	function createHandler(service: ILanguageModelsService): AgentHostByokLmHandler {
		const { contextKeyService } = createPolicyContext(true);
		return store.add(new AgentHostByokLmHandler(service, new NullLogService(), new TestChatEntitlementService(contextKeyService), contextKeyService, store.add(new AgentHostModelSourceStatusService())));
	}

	test('updates model discovery and blocks requests when BYOK policy changes', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id-acme', byokModel('acme', 'claude')]]),
			() => responseOf([]),
		);
		const { contextKeyService, clientByokEnabled } = createPolicyContext(true);
		const handler = store.add(new AgentHostByokLmHandler(service, new NullLogService(), new TestChatEntitlementService(contextKeyService), contextKeyService, store.add(new AgentHostModelSourceStatusService())));
		let modelChangeCount = 0;
		store.add(handler.onDidChangeModels(() => modelChangeCount++));

		clientByokEnabled.set(false);
		const disabledModels = await handler.listModels(CancellationToken.None);
		const disabledResult = await handler.chat({
			vendor: 'acme',
			modelId: 'claude',
			input: [],
		}, CancellationToken.None);
		clientByokEnabled.set(true);
		const enabledModels = await handler.listModels(CancellationToken.None);

		assert.deepStrictEqual({
			modelChangeCount,
			disabledModels,
			disabledResult,
			enabledModels,
			requestSent: service.captured !== undefined,
		}, {
			modelChangeCount: 2,
			disabledModels: [],
			disabledResult: { output: [], error: 'BYOK models are disabled by policy.' },
			enabledModels: [
				{ vendor: 'acme', id: 'claude', name: 'acme claude', modelIdentifier: 'id-acme', maxContextWindowTokens: 2000, maxPromptTokens: 1000, maxOutputTokens: 1000, supportsVision: false },
			],
			requestSent: false,
		});
	});

	test('listModels enumerates renderer BYOK models and excludes agent-host copies', async () => {
		const service = new TestLanguageModelsService(
			new Map<string, ILanguageModelChatMetadata>([
				['id-acme', { ...byokModel('acme', 'claude', { vision: true }), maxInputTokens: 100_000, maxOutputTokens: 20_000, maxContextWindowTokens: 100_000 }],
				['id-copy', { ...byokModel('acme', 'claude'), targetChatSessionType: 'copilotcli' }],
				['id-capi', { ...byokModel('copilot', 'gpt-4'), isBYOK: false }],
			]),
			() => responseOf([]),
		);
		const handler = createHandler(service);

		const models = await handler.listModels(CancellationToken.None);

		assert.deepStrictEqual(models, [
			{ vendor: 'acme', id: 'claude', name: 'acme claude', modelIdentifier: 'id-acme', maxContextWindowTokens: 100_000, maxPromptTokens: 100_000, maxOutputTokens: 20_000, supportsVision: true },
		]);
	});

	test('listModels leaves out the models the local agent host serves from this window\'s model sources', async () => {
		const service = new TestLanguageModelsService(
			new Map<string, ILanguageModelChatMetadata>([
				['customendpoint/Example/gpt-x', byokModel('customendpoint', 'gpt-x')],
				['acme/claude', byokModel('acme', 'claude')],
			]),
			() => responseOf([]),
		);
		const { contextKeyService } = createPolicyContext(true);
		const status = store.add(new AgentHostModelSourceStatusService());
		const handler = store.add(new AgentHostByokLmHandler(service, new NullLogService(), new TestChatEntitlementService(contextKeyService), contextKeyService, status));
		let modelChangeCount = 0;
		store.add(handler.onDidChangeModels(() => modelChangeCount++));
		const listed = async () => (await handler.listModels(CancellationToken.None)).map(model => model.modelIdentifier);

		const before = await listed();
		status.setServedModels(new Set(['customendpoint/Example/gpt-x']), new Set(), new Set());
		assert.deepStrictEqual({ before, served: await listed(), modelChangeCount }, {
			before: ['customendpoint/Example/gpt-x', 'acme/claude'],
			served: ['acme/claude'],
			modelChangeCount: 1,
		});
	});

	test('listModels carries the LM service identifier (the Manage Models visibility key)', async () => {
		// A grouped BYOK model is registered under `<vendor>/<group>/<id>` — exactly the id the
		// Manage Models view keys visibility by. The handler carries that identifier verbatim so
		// the picker can honour the toggle for the model's agent-host copy.
		const groupedId = 'openrouter/OpenRouter 2/ai21/jamba-large-1.7';
		const service = new TestLanguageModelsService(
			new Map<string, ILanguageModelChatMetadata>([
				[groupedId, byokModel('openrouter', 'ai21/jamba-large-1.7')],
				['openrouter/gpt-4', byokModel('openrouter', 'gpt-4')],
			]),
			() => responseOf([]),
		);
		const handler = createHandler(service);

		const models = await handler.listModels(CancellationToken.None);

		assert.deepStrictEqual(models, [
			{ vendor: 'openrouter', id: 'ai21/jamba-large-1.7', name: 'openrouter ai21/jamba-large-1.7', modelIdentifier: groupedId, maxContextWindowTokens: 2000, maxPromptTokens: 1000, maxOutputTokens: 1000, supportsVision: false },
			{ vendor: 'openrouter', id: 'gpt-4', name: 'openrouter gpt-4', modelIdentifier: 'openrouter/gpt-4', maxContextWindowTokens: 2000, maxPromptTokens: 1000, maxOutputTokens: 1000, supportsVision: false },
		]);
	});

	test('listModels excludes hidden BYOK sources and Agent Host copies', async () => {
		const sourceIdentifier = 'openrouter/OpenRouter 2/ai21/jamba-large-1.7';
		const agentHostIdentifier = `${SessionType.AgentHostCopilot}:openrouter/OpenRouter 2/ai21/jamba-large-1.7`;
		const hidden = new Set<string>();
		const visibilityChanges = store.add(new Emitter<void>());
		const service = new TestLanguageModelsService(
			new Map([[sourceIdentifier, byokModel('openrouter', 'ai21/jamba-large-1.7')]]),
			() => responseOf([]),
			visibilityChanges.event,
			identifier => hidden.has(identifier),
		);
		const handler = createHandler(service);
		let modelChangeCount = 0;
		store.add(handler.onDidChangeModels(() => modelChangeCount++));

		const visibleModels = await handler.listModels(CancellationToken.None);
		hidden.add(sourceIdentifier);
		visibilityChanges.fire();
		const sourceHiddenModels = await handler.listModels(CancellationToken.None);
		hidden.delete(sourceIdentifier);
		hidden.add(agentHostIdentifier);
		visibilityChanges.fire();
		const copyHiddenModels = await handler.listModels(CancellationToken.None);
		hidden.clear();
		visibilityChanges.fire();
		const restoredModels = await handler.listModels(CancellationToken.None);

		assert.deepStrictEqual({
			modelChangeCount,
			visibleModels,
			sourceHiddenModels,
			copyHiddenModels,
			restoredModels,
		}, {
			modelChangeCount: 3,
			visibleModels: [{
				vendor: 'openrouter',
				id: 'ai21/jamba-large-1.7',
				name: 'openrouter ai21/jamba-large-1.7',
				modelIdentifier: sourceIdentifier,
				maxContextWindowTokens: 2000,
				maxPromptTokens: 1000,
				maxOutputTokens: 1000,
				supportsVision: false,
			}],
			sourceHiddenModels: [],
			copyHiddenModels: [],
			restoredModels: [{
				vendor: 'openrouter',
				id: 'ai21/jamba-large-1.7',
				name: 'openrouter ai21/jamba-large-1.7',
				modelIdentifier: sourceIdentifier,
				maxContextWindowTokens: 2000,
				maxPromptTokens: 1000,
				maxOutputTokens: 1000,
				supportsVision: false,
			}],
		});
	});

	test('listModels carries string reasoning effort metadata from renderer BYOK schemas', async () => {
		const service = new TestLanguageModelsService(
			new Map<string, ILanguageModelChatMetadata>([
				['id-reasoning', {
					...byokModel('acme', 'reasoning'),
					configurationSchema: {
						properties: {
							reasoningEffort: {
								type: 'string',
								enum: ['minimal', 'low', 1, 'high'],
								default: 'high',
							},
						},
					},
				}],
				['id-malformed', {
					...byokModel('acme', 'malformed'),
					configurationSchema: {
						properties: {
							reasoningEffort: {
								type: 'string',
								enum: [1, false],
								default: 1,
							},
						},
					},
				}],
				['id-plain', byokModel('acme', 'plain')],
			]),
			() => responseOf([]),
		);
		const handler = createHandler(service);

		const models = await handler.listModels(CancellationToken.None);

		assert.deepStrictEqual(models, [
			{
				vendor: 'acme',
				id: 'reasoning',
				name: 'acme reasoning',
				modelIdentifier: 'id-reasoning',
				maxContextWindowTokens: 2000,
				maxPromptTokens: 1000,
				maxOutputTokens: 1000,
				supportsVision: false,
				supportedReasoningEfforts: ['minimal', 'low', 'high'],
				defaultReasoningEffort: 'high',
			},
			{ vendor: 'acme', id: 'malformed', name: 'acme malformed', modelIdentifier: 'id-malformed', maxContextWindowTokens: 2000, maxPromptTokens: 1000, maxOutputTokens: 1000, supportsVision: false },
			{ vendor: 'acme', id: 'plain', name: 'acme plain', modelIdentifier: 'id-plain', maxContextWindowTokens: 2000, maxPromptTokens: 1000, maxOutputTokens: 1000, supportsVision: false },
		]);
	});

	test('chat resolves the configured provider group when models share a vendor and id', async () => {
		const workIdentifier = 'google/Gemini Work/gemini-2.5-pro';
		const service = new TestLanguageModelsService(
			new Map([
				['google/Gemini Personal/gemini-2.5-pro', byokModel('google', 'gemini-2.5-pro')],
				[workIdentifier, byokModel('google', 'gemini-2.5-pro')],
			]),
			() => responseOf([]),
		);
		const handler = createHandler(service);

		await handler.chat({
			vendor: 'google',
			modelId: 'Gemini Work/gemini-2.5-pro',
			input: [],
		}, CancellationToken.None);

		assert.strictEqual(service.captured?.modelId, workIdentifier);
	});

	test('buffers ordered thinking, text, tool calls, continuation and usage', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id-acme-claude', byokModel('acme', 'claude')]]),
			() => responseOf([
				{ type: 'thinking', value: 'considered ', id: 'rs_1' },
				{ type: 'thinking', value: ['options'], id: 'rs_1', metadata: { encrypted_content: 'opaque' } },
				{ type: 'thinking', value: '', id: 'thinking_2', metadata: { signature: 'sig', _completeThinking: 'full thought' } },
				{ type: 'text', value: 'hello ' },
				{ type: 'text', value: 'world' },
				{ type: 'tool_use', name: 'getWeather', toolCallId: 't1', parameters: { city: 'NYC' } },
				{ type: 'tool_use', name: 'apply_patch', toolCallId: 't2', parameters: { input: 'patch' } },
				{ type: 'data', mimeType: 'stateful_marker', data: VSBuffer.fromString('claude\\resp_provider') },
				{ type: 'data', mimeType: 'usage', data: VSBuffer.fromString('{"prompt_tokens":10,"prompt_tokens_details":{"cached_tokens":7},"completion_tokens":5,"completion_tokens_details":{"reasoning_tokens":2}}') },
			]),
		);
		const handler = createHandler(service);

		const result = await handler.chat(
			{
				vendor: 'acme',
				modelId: 'claude',
				input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
				tools: [
					{ type: 'function', name: 'getWeather' },
					{ type: 'custom', name: 'apply_patch' },
				],
			},
			CancellationToken.None,
		);

		assert.strictEqual(service.captured?.modelId, 'id-acme-claude');
		assert.deepStrictEqual(result, {
			output: [
				{ type: 'reasoning', id: 'rs_1', summary: ['considered ', 'options'], encryptedContent: 'opaque', metadata: { encrypted_content: 'opaque' } },
				{ type: 'reasoning', id: 'thinking_2', summary: [''], encryptedContent: 'vscode-reasoning-metadata:{"signature":"sig","_completeThinking":"full thought"}', metadata: { signature: 'sig', _completeThinking: 'full thought' } },
				{ type: 'message', content: [{ type: 'text', text: 'hello world' }] },
				{ type: 'function_call', callId: 't1', name: 'getWeather', argumentsJson: '{"city":"NYC"}' },
				{ type: 'custom_tool_call', callId: 't2', name: 'apply_patch', input: 'patch' },
			],
			responseId: 'resp_provider',
			usage: { inputTokens: 10, cachedTokens: 7, outputTokens: 5, reasoningTokens: 2 },
		});
	});

	test('ignores missing or invalid cached token details', async () => {
		const usages = [
			'{"prompt_tokens":10}',
			'{"prompt_tokens":10,"prompt_tokens_details":null}',
			'{"prompt_tokens":10,"prompt_tokens_details":{"cached_tokens":"7"}}',
			'{"prompt_tokens":10,"prompt_tokens_details":{"cached_tokens":0}}',
		];
		const results = [];
		for (const usage of usages) {
			const service = new TestLanguageModelsService(
				new Map([['id-acme-claude', byokModel('acme', 'claude')]]),
				() => responseOf([{ type: 'data', mimeType: 'usage', data: VSBuffer.fromString(usage) }]),
			);
			const handler = createHandler(service);
			results.push((await handler.chat({ vendor: 'acme', modelId: 'claude', input: [] }, CancellationToken.None)).usage);
		}
		assert.deepStrictEqual(results.map(usage => usage?.cachedTokens), [undefined, undefined, undefined, 0]);
	});

	test('streams a delta for every part it folds into the result, in fold order', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id-acme-claude', byokModel('acme', 'claude')]]),
			() => responseOf([
				{ type: 'thinking', value: 'considered ', id: 'rs_1' },
				{ type: 'thinking', value: ['options'], id: 'rs_1', metadata: { encrypted_content: 'opaque' } },
				{ type: 'thinking', value: '', id: 'thinking_2', metadata: { signature: 'sig', _completeThinking: 'full thought' } },
				{ type: 'text', value: 'hello ' },
				{ type: 'text', value: 'world' },
				{ type: 'tool_use', name: 'getWeather', toolCallId: 't1', parameters: { city: 'NYC' } },
				{ type: 'tool_use', name: 'apply_patch', toolCallId: 't2', parameters: { input: 'patch' } },
				{ type: 'data', mimeType: 'stateful_marker', data: VSBuffer.fromString('claude\\resp_provider') },
			]),
		);
		const handler = createHandler(service);
		const deltas: IByokLmStreamDelta[] = [];
		store.add(handler.onDidDelta(delta => deltas.push(delta)));

		const result = await handler.chat(
			{
				requestId: 'req-1',
				vendor: 'acme',
				modelId: 'claude',
				input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
				tools: [
					{ type: 'function', name: 'getWeather' },
					{ type: 'custom', name: 'apply_patch' },
				],
			},
			CancellationToken.None,
		);

		assert.deepStrictEqual({
			deltas,
			output: result.output,
		}, {
			deltas: [
				{ requestId: 'req-1', kind: 'reasoning', id: 'rs_1', delta: 'considered ', newSummaryPart: true },
				{ requestId: 'req-1', kind: 'reasoning', id: 'rs_1', delta: 'options', newSummaryPart: true, encryptedContent: 'opaque' },
				{ requestId: 'req-1', kind: 'reasoning', id: 'thinking_2', delta: '', newSummaryPart: true, encryptedContent: 'vscode-reasoning-metadata:{"signature":"sig","_completeThinking":"full thought"}' },
				{ requestId: 'req-1', kind: 'text', delta: 'hello ' },
				{ requestId: 'req-1', kind: 'text', delta: 'world' },
				{ requestId: 'req-1', kind: 'toolCall', callId: 't1', name: 'getWeather', isCustom: false, value: '{"city":"NYC"}' },
				{ requestId: 'req-1', kind: 'toolCall', callId: 't2', name: 'apply_patch', isCustom: true, value: 'patch' },
			],
			// The deltas above describe exactly these items, in this order.
			output: [
				{ type: 'reasoning', id: 'rs_1', summary: ['considered ', 'options'], encryptedContent: 'opaque', metadata: { encrypted_content: 'opaque' } },
				{ type: 'reasoning', id: 'thinking_2', summary: [''], encryptedContent: 'vscode-reasoning-metadata:{"signature":"sig","_completeThinking":"full thought"}', metadata: { signature: 'sig', _completeThinking: 'full thought' } },
				{ type: 'message', content: [{ type: 'text', text: 'hello world' }] },
				{ type: 'function_call', callId: 't1', name: 'getWeather', argumentsJson: '{"city":"NYC"}' },
				{ type: 'custom_tool_call', callId: 't2', name: 'apply_patch', input: 'patch' },
			],
		});
	});

	test('emits no deltas for a request that does not ask to be streamed', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id-acme-claude', byokModel('acme', 'claude')]]),
			() => responseOf([{ type: 'text', value: 'ok' }]),
		);
		const handler = createHandler(service);
		const deltas: IByokLmStreamDelta[] = [];
		store.add(handler.onDidDelta(delta => deltas.push(delta)));

		const result = await handler.chat({ vendor: 'acme', modelId: 'claude', input: [] }, CancellationToken.None);

		assert.deepStrictEqual({ deltas, output: result.output }, {
			deltas: [],
			output: [{ type: 'message', content: [{ type: 'text', text: 'ok' }] }],
		});
	});

	test('combines streamed thinking chunks into one summary entry', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id-deepseek', byokModel('customendpoint', 'deepseek')]]),
			() => responseOf([
				{ type: 'thinking', value: 'Analy' },
				{ type: 'thinking', value: 'zing' },
			]),
		);
		const handler = createHandler(service);

		const result = await handler.chat({
			vendor: 'customendpoint',
			modelId: 'deepseek',
			input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
		}, CancellationToken.None);

		assert.deepStrictEqual(result.output, [{
			type: 'reasoning',
			id: undefined,
			summary: ['Analyzing'],
			encryptedContent: undefined,
			metadata: undefined,
		}]);
	});

	test('round-trips arbitrary provider thinking metadata, not only the Anthropic continuation keys', async () => {
		const providerMetadata = { presentFields: ['reasoning_content'] };
		const encoded = 'vscode-reasoning-metadata:{"presentFields":["reasoning_content"]}';

		// out: the provider's thinking part metadata is carried in the reasoning item's encrypted content,
		// and VS Code's own `vscode_*` markers are left out
		const outService = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'provider')]]),
			() => responseOf([{ type: 'thinking', value: 'hmm', id: '', metadata: { ...providerMetadata, vscode_reasoning_done: false } }]),
		);
		const result = await createHandler(outService).chat({
			vendor: 'acme',
			modelId: 'provider',
			input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
		}, CancellationToken.None);
		assert.strictEqual(result.output[0].type === 'reasoning' ? result.output[0].encryptedContent : undefined, encoded);

		// in: the same string comes back as the provider's thinking metadata on the next turn
		const inService = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'provider')]]),
			() => responseOf([{ type: 'text', value: 'ok' }]),
		);
		await createHandler(inService).chat({
			vendor: 'acme',
			modelId: 'provider',
			input: [
				{ type: 'reasoning', id: 'rs_byok_1', summary: ['hmm'], encryptedContent: encoded },
				{ type: 'message', role: 'user', content: [{ type: 'text', text: 'again' }] },
			],
		}, CancellationToken.None);
		const thinking = inService.captured?.messages[0].content[0];
		assert.deepStrictEqual(thinking?.type === 'thinking' ? thinking.metadata : undefined, providerMetadata);
	});

	test('keeps provider metadata from an earlier part when a later part of the same thinking item carries only a marker', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'provider')]]),
			() => responseOf([
				{ type: 'thinking', value: 'hmm', id: 'rs_1', metadata: { reasoningSourceField: 'reasoning_content' } },
				{ type: 'thinking', value: '', id: 'rs_1', metadata: { toolId: 'call_1' } },
			]),
		);
		const result = await createHandler(service).chat({
			vendor: 'acme',
			modelId: 'provider',
			input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
		}, CancellationToken.None);
		const item = result.output[0];
		assert.strictEqual(item.type === 'reasoning' ? item.encryptedContent : undefined, 'vscode-reasoning-metadata:{"reasoningSourceField":"reasoning_content","toolId":"call_1"}');
	});

	test('streams the merged provider metadata when a marker part and a tool call follow the reasoning', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'provider')]]),
			() => responseOf([
				{ type: 'thinking', value: 'hmm', id: 'rs_1', metadata: { reasoningSourceField: 'reasoning_content' } },
				{ type: 'thinking', value: '', id: 'rs_1', metadata: { toolId: 'call_1' } },
				{ type: 'tool_use', name: 'getWeather', toolCallId: 't1', parameters: { city: 'NYC' } },
			]),
		);
		const handler = createHandler(service);
		const deltas: IByokLmStreamDelta[] = [];
		store.add(handler.onDidDelta(delta => deltas.push(delta)));

		const result = await handler.chat({
			requestId: 'req-1',
			vendor: 'acme',
			modelId: 'provider',
			input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
			tools: [{ type: 'function', name: 'getWeather' }],
		}, CancellationToken.None);

		const merged = 'vscode-reasoning-metadata:{"reasoningSourceField":"reasoning_content","toolId":"call_1"}';
		const reasoningDeltas = deltas.filter(d => d.kind === 'reasoning');
		const item = result.output[0];
		// The streamed state after the marker part must be the merged value, the same as the buffered item,
		// otherwise a consumer that follows the stream loses the field the earlier part recorded.
		assert.strictEqual(reasoningDeltas.at(-1)?.kind === 'reasoning' ? reasoningDeltas.at(-1)?.encryptedContent : undefined, merged);
		assert.strictEqual(item.type === 'reasoning' ? item.encryptedContent : undefined, merged);
	});

	test('preserves streamed reasoning summary part boundaries', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id', byokModel('customendpoint', 'reasoning')]]),
			() => responseOf([
				{ type: 'thinking', value: 'fir', id: 'rs_1' },
				{ type: 'thinking', value: 'st', id: 'rs_1' },
				{ type: 'thinking', value: '', id: 'rs_1', metadata: { vscode_reasoning_summary_part_done: true } },
				{ type: 'thinking', value: 'sec', id: 'rs_1' },
				{ type: 'thinking', value: 'ond', id: 'rs_1' },
				{ type: 'thinking', value: '', id: 'rs_1', metadata: { vscode_reasoning_summary_part_done: true } },
				{ type: 'thinking', value: '', id: 'rs_1', metadata: { encrypted_content: 'opaque' } },
			]),
		);
		const handler = createHandler(service);

		const result = await handler.chat({
			vendor: 'customendpoint',
			modelId: 'reasoning',
			input: [],
		}, CancellationToken.None);

		assert.deepStrictEqual(result.output, [{
			type: 'reasoning',
			id: 'rs_1',
			summary: ['first', 'second'],
			encryptedContent: 'opaque',
			metadata: { encrypted_content: 'opaque' },
		}]);
	});

	test('maps ordered Responses input and options to LM API chat messages', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'claude')]]),
			() => responseOf([{ type: 'text', value: 'ok' }]),
		);
		const handler = createHandler(service);

		await handler.chat(
			{
				vendor: 'acme',
				modelId: 'claude',
				instructions: 'be helpful',
				previousResponseId: 'resp_previous',
				reasoningEffort: 'high',
				modelOptions: { temperature: 0.5, _conversationId: 'sess-1' },
				tools: [
					{ type: 'function', name: 'getWeather', parametersSchema: { type: 'object' } },
					{ type: 'custom', name: 'apply_patch' },
				],
				input: [
					{ type: 'reasoning', id: 'rs_1', summary: ['thought'], encryptedContent: 'opaque' },
					{ type: 'reasoning', id: 'rs_2', summary: ['other thought'], encryptedContent: 'vscode-reasoning-metadata:{"signature":"sig-2","_completeThinking":"other complete thought"}' },
					{ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'check' }, { type: 'text', text: 'ing' }] },
					{ type: 'function_call', callId: 't1', name: 'getWeather', argumentsJson: '{"city":"NYC"}' },
					{ type: 'custom_tool_call', callId: 't2', name: 'apply_patch', input: 'patch' },
					{ type: 'function_call_output', callId: 't1', output: 'sunny' },
					{ type: 'custom_tool_call_output', callId: 't2', output: 'Done!' },
					{
						type: 'message',
						role: 'user',
						content: [
							{ type: 'text', text: 'hi' },
							{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
						],
					},
				],
			},
			CancellationToken.None,
		);

		const messages = service.captured?.messages.map(message => ({
			role: message.role,
			content: message.content.map(part => part.type === 'data' ? { ...part, data: part.data.toString() } : part),
		}));
		assert.deepStrictEqual({
			messages,
			options: service.captured?.options,
		}, {
			messages: [
				{ role: ChatMessageRole.Assistant, content: [{ type: 'data', mimeType: 'stateful_marker', data: 'claude\\resp_previous' }] },
				{ role: ChatMessageRole.System, content: [{ type: 'text', value: 'be helpful' }] },
				{
					role: ChatMessageRole.Assistant,
					content: [
						{ type: 'thinking', value: ['thought'], id: 'rs_1', metadata: { encrypted_content: 'opaque' } },
						{ type: 'thinking', value: ['other thought'], id: 'rs_2', metadata: { signature: 'sig-2', _completeThinking: 'other complete thought' } },
						{ type: 'text', value: 'checking' },
						{ type: 'tool_use', name: 'getWeather', toolCallId: 't1', parameters: { city: 'NYC' } },
						{ type: 'tool_use', name: 'apply_patch', toolCallId: 't2', parameters: { input: 'patch' } },
					],
				},
				{ role: ChatMessageRole.User, content: [{ type: 'tool_result', toolCallId: 't1', value: [{ type: 'text', value: 'sunny' }] }] },
				{ role: ChatMessageRole.User, content: [{ type: 'tool_result', toolCallId: 't2', value: [{ type: 'text', value: 'Done!' }] }] },
				{
					role: ChatMessageRole.User,
					content: [
						{ type: 'text', value: 'hi' },
						{ type: 'image_url', value: { mimeType: 'image/png', data: VSBuffer.fromString('image') } },
					],
				},
			],
			options: {
				modelOptions: { temperature: 0.5, _conversationId: 'sess-1' },
				includeEncryptedThinking: true,
				configuration: { reasoningEffort: 'high' },
				tools: [
					{ name: 'getWeather', description: '', inputSchema: { type: 'object' } },
					{ name: 'apply_patch', description: '', inputSchema: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] } },
				],
			},
		});
	});

	test('forwards tool-result images as ordered data parts of the tool result', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'claude')]]),
			() => responseOf([{ type: 'text', value: 'ok' }]),
		);
		const handler = createHandler(service);

		await handler.chat({
			vendor: 'acme',
			modelId: 'claude',
			input: [
				{ type: 'function_call', callId: 't1', name: 'view', argumentsJson: '{"path":"/work/a.png"}' },
				{
					type: 'function_call_output', callId: 't1', output: 'caption Acaption B', content: [
						{ type: 'text', text: 'caption A' },
						{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2VB' },
						{ type: 'text', text: 'caption B' },
						{ type: 'image', mimeType: 'image/jpeg', data: 'aW1hZ2VC' },
					]
				},
			],
		}, CancellationToken.None);

		const toolResult = service.captured?.messages.at(-1)?.content[0];
		assert.deepStrictEqual(toolResult?.type === 'tool_result' && toolResult.value.map(part => part.type === 'data' ? { ...part, data: part.data.toString() } : part), [
			{ type: 'text', value: 'caption A' },
			{ type: 'data', mimeType: 'image/png', data: 'imageA' },
			{ type: 'text', value: 'caption B' },
			{ type: 'data', mimeType: 'image/jpeg', data: 'imageB' },
		]);
	});

	test('keeps omitted-file notes distinct when merging adjacent text parts', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'claude')]]),
			() => responseOf([{ type: 'text', value: 'ok' }]),
		);
		const handler = createHandler(service);

		// Mirrors what the node proxy produces for a prompt with two PDF attachments.
		await handler.chat({
			vendor: 'acme',
			modelId: 'claude',
			input: [{
				type: 'message', role: 'user', content: [
					{ type: 'text', text: 'summarize these' },
					{ type: 'text', text: 'Document file "a.pdf" at path "/work/a.pdf"' },
					{ type: 'text', text: '\n[a.pdf (application/pdf) omitted: this model does not accept file inputs]\n' },
					{ type: 'text', text: 'Document file "b.pdf" at path "/work/b.pdf"' },
					{ type: 'text', text: '\n[b.pdf (application/pdf) omitted: this model does not accept file inputs]\n' },
				]
			}],
		}, CancellationToken.None);

		assert.deepStrictEqual(service.captured?.messages, [{
			role: ChatMessageRole.User,
			content: [{
				type: 'text',
				value: 'summarize theseDocument file "a.pdf" at path "/work/a.pdf"\n[a.pdf (application/pdf) omitted: this model does not accept file inputs]\nDocument file "b.pdf" at path "/work/b.pdf"\n[b.pdf (application/pdf) omitted: this model does not accept file inputs]\n',
			}],
		}]);
	});

	test('returns an error result when no BYOK model matches', async () => {
		const service = new TestLanguageModelsService(new Map(), () => responseOf([]));
		const handler = createHandler(service);

		const result = await handler.chat(
			{ vendor: 'acme', modelId: 'missing', input: [] } satisfies IByokLmChatRequest,
			CancellationToken.None,
		);

		assert.deepStrictEqual(result.output, []);
		assert.ok(result.error?.includes('acme/missing'), `expected error to name the model: ${result.error}`);
	});

	test('returns an error result when the LM request throws', async () => {
		const service = new TestLanguageModelsService(
			new Map([['id', byokModel('acme', 'claude')]]),
			() => { throw new Error('provider exploded'); },
		);
		const handler = createHandler(service);

		const result = await handler.chat(
			{ vendor: 'acme', modelId: 'claude', input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'hi' }] }] },
			CancellationToken.None,
		);

		assert.deepStrictEqual(result, { output: [], error: 'provider exploded' });
	});
});
