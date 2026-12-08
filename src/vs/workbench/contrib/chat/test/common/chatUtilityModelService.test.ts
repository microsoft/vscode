/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IAgentHostService, type IAgentModelResponseParams } from '../../../../../platform/agentHost/common/agentService.js';
import type { IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ModelRequesterKind } from '../../../../../platform/agentHost/common/state/protocol/channels-model-response/commands.js';
import { ModelInputPartKind, ModelMessageRole, ModelResponseLifecycleStatus, ModelStopReason, ResponsePartKind, type ModelResponseState, type RootState, type SessionModelInfo } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { AGENT_HOST_UTILITY_MODEL_ID } from '../../common/agentHostUtilityModelResponses.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ChatUtilityModelService, IChatUtilityModelRequest } from '../../common/chatUtilityModelService.js';
import { ChatImageMimeType, ChatMessageRole, IChatMessage, ILanguageModelChatRequestOptions, ILanguageModelChatResponse, ILanguageModelsService } from '../../common/languageModels.js';

suite('ChatUtilityModelService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let sent: { prompt: string; options: ILanguageModelChatRequestOptions }[];
	let running: number;
	let maxRunning: number;
	/** Requests whose prompt has an entry here wait for it before answering. */
	let held: Map<string, DeferredPromise<void>>;
	let service: ChatUtilityModelService;

	function request(prompt: string, overrides: Partial<IChatUtilityModelRequest> = {}): IChatUtilityModelRequest {
		return { purpose: 'thinkingTitle', model: 'copilot/utility', messages: [{ role: ChatMessageRole.User, content: [{ type: 'text', value: prompt }] }], ...overrides };
	}

	function createService(configuration = new TestConfigurationService(), agentHost: IAgentHostService = new class extends mock<IAgentHostService>() { }()): ChatUtilityModelService {
		return store.add(new ChatUtilityModelService(new class extends mock<ILanguageModelsService>() {
			override async sendChatRequest(_model: string, _from: ExtensionIdentifier | undefined, messages: IChatMessage[], options: ILanguageModelChatRequestOptions): Promise<ILanguageModelChatResponse> {
				const prompt = messages[0].content[0].type === 'text' ? messages[0].content[0].value : '';
				sent.push({ prompt, options });
				maxRunning = Math.max(maxRunning, ++running);
				return {
					stream: (async function* () {
						try {
							await (held.get(prompt)?.p ?? timeout(1));
							if (prompt.startsWith('rate-limited')) {
								const retryAfter = prompt.split(':')[1];
								throw Object.assign(new Error('Too many requests'), { name: 'LanguageModelError', code: 'RateLimited', retryAfter: retryAfter ? Number(retryAfter) : undefined });
							}
							yield { type: 'text' as const, value: `Answer to ${prompt}` };
						} finally {
							running--;
						}
					})(),
					result: Promise.resolve({}),
				};
			}
		}, new NullLogService(), configuration, agentHost));
	}

	setup(() => {
		sent = [];
		running = 0;
		maxRunning = 0;
		held = new Map();
		service = createService();
	});

	test('shares keyed requests, limits background concurrency, and names the purpose', async () => {
		const results = await Promise.all([
			...['b1', 'b2', 'b3', 'b4'].map(prompt => service.sendRequest(request(prompt, { background: true, key: prompt }), CancellationToken.None)),
			service.sendRequest(request('b1', { background: true, key: 'b1' }), CancellationToken.None),
			service.sendRequest(request('interactive', { purpose: 'goalSummary' }), CancellationToken.None),
		]);

		assert.deepStrictEqual({ results, maxRunning, sent: sent.map(s => [s.prompt, s.options.modelOptions?._requestPurpose]) }, {
			results: ['Answer to b1', 'Answer to b2', 'Answer to b3', 'Answer to b4', 'Answer to b1', 'Answer to interactive'],
			maxRunning: 4,
			sent: [['b1', 'thinkingTitle'], ['b2', 'thinkingTitle'], ['b3', 'thinkingTitle'], ['interactive', 'goalSummary'], ['b4', 'thinkingTitle']],
		});
	});

	test('drops queued background requests nobody waits for, but finishes started ones', async () => {
		for (const prompt of ['b1', 'b2', 'b3']) {
			held.set(prompt, new DeferredPromise());
		}
		const startedCts = store.add(new CancellationTokenSource());
		const queuedCts = store.add(new CancellationTokenSource());
		const started = service.sendRequest(request('b1', { background: true }), startedCts.token);
		const others = ['b2', 'b3'].map(prompt => service.sendRequest(request(prompt, { background: true }), CancellationToken.None));
		const queued = service.sendRequest(request('queued', { background: true }), queuedCts.token);
		await timeout(0);
		startedCts.cancel();
		queuedCts.cancel();
		for (const deferred of held.values()) {
			deferred.complete();
		}

		assert.deepStrictEqual({ started: await started, queued: await queued, others: await Promise.all(others), sent: sent.map(s => s.prompt) }, {
			started: 'Answer to b1',
			queued: undefined,
			others: ['Answer to b2', 'Answer to b3'],
			sent: ['b1', 'b2', 'b3'],
		});
	});

	test('holds back a rate limited model for its retry guidance (even zero), 60 seconds by default, and at most 15 minutes', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date'] });
		store.add(toDisposable(() => clock.restore()));
		const send = (prompt: string) => service.sendRequest(request(prompt), CancellationToken.None).then(() => 'ok', () => 'failed');
		const outcomes = [await send('rate-limited:90000'), await send('held back')];
		clock.tick(90_000);
		outcomes.push(await send('rate-limited'));
		clock.tick(59_999);
		outcomes.push(await send('held back'));
		clock.tick(1);
		outcomes.push(await send('rate-limited:86400000'));
		clock.tick(15 * 60_000);
		outcomes.push(await send('recovered'), await send('rate-limited:0'), await send('retried immediately'));

		assert.deepStrictEqual({ outcomes, sent: sent.map(s => s.prompt) }, {
			outcomes: ['failed', 'failed', 'failed', 'failed', 'failed', 'ok', 'failed', 'ok'],
			sent: ['rate-limited:90000', 'rate-limited', 'rate-limited:86400000', 'recovered', 'rate-limited:0', 'retried immediately'],
		});
	});

	test('rechecks title relevance after waiting behind the background limiter', async () => {
		for (const prompt of ['b1', 'b2', 'b3']) {
			held.set(prompt, new DeferredPromise());
		}
		const started = ['b1', 'b2', 'b3'].map(prompt => service.sendRequest(request(prompt, { background: true }), CancellationToken.None));
		let visible = true;
		const queued = service.sendRequest(request('offscreen title', { background: true, isRelevant: () => visible }), CancellationToken.None);
		visible = false;
		for (const deferred of held.values()) {
			deferred.complete();
		}
		await Promise.all(started);
		assert.deepStrictEqual({ result: await queued, sent: sent.map(request => request.prompt) }, { result: undefined, sent: ['b1', 'b2', 'b3'] });
	});

	test('cancels a started visibility-limited title when its last caller leaves', async () => {
		const completion = new DeferredPromise<void>();
		held.set('title', completion);
		const cancellation = store.add(new CancellationTokenSource());
		const result = service.sendRequest(request('title', { background: true, isRelevant: () => true }), cancellation.token);
		await timeout(0);
		cancellation.cancel();
		const cancelled = await result;
		completion.complete();
		assert.deepStrictEqual({ cancelled, sent: sent.map(request => request.prompt) }, { cancelled: undefined, sent: ['title'] });
	});

	test('a second visible caller keeps a shared queued title relevant', async () => {
		for (const prompt of ['b1', 'b2', 'b3']) {
			held.set(prompt, new DeferredPromise());
		}
		const started = ['b1', 'b2', 'b3'].map(prompt => service.sendRequest(request(prompt, { background: true }), CancellationToken.None));
		const cancellation = store.add(new CancellationTokenSource());
		const first = service.sendRequest(request('shared title', { background: true, key: 'title', isRelevant: () => false }), cancellation.token);
		const second = service.sendRequest(request('shared title', { background: true, key: 'title', isRelevant: () => true }), CancellationToken.None);
		cancellation.cancel();
		for (const deferred of held.values()) {
			deferred.complete();
		}
		await Promise.all(started);
		assert.deepStrictEqual({ results: await Promise.all([first, second]), sent: sent.map(request => request.prompt) }, {
			results: ['Answer to shared title', 'Answer to shared title'], sent: ['b1', 'b2', 'b3', 'shared title'],
		});
	});

	test('runs on the agent host as a model response when enabled and one of its agents offers the utility model', async () => {
		const hostRequests: IAgentModelResponseParams[] = [];
		const host = (models: SessionModelInfo[]) => new class extends mock<IAgentHostService>() {
			override readonly rootState = new class extends mock<IAgentSubscription<RootState>>() {
				override readonly value: RootState = { agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models }], activeSessions: 0, terminals: [] };
			}();
			override async createModelResponse(params: IAgentModelResponseParams): Promise<ModelResponseState> {
				hostRequests.push(params);
				return {
					parts: [{ kind: ResponsePartKind.Markdown, id: 'p1', content: 'Host ' }, { kind: ResponsePartKind.Markdown, id: 'p2', content: 'answer' }],
					lifecycle: { status: ModelResponseLifecycleStatus.Completed, reason: ModelStopReason.EndTurn },
				};
			}
		}();
		const utilityModel: SessionModelInfo = { id: AGENT_HOST_UTILITY_MODEL_ID, provider: 'copilotcli', name: 'GPT-4o mini', supportsVision: false, modelResponses: {} };
		const enabled = new TestConfigurationService({ [ChatConfiguration.AgentHostUtilityRequestsEnabled]: true });
		const routed = createService(enabled, host([utilityModel]));
		const titleRequest = request('Title this', { messages: [{ role: ChatMessageRole.System, content: [{ type: 'text', value: 'Be brief.' }] }, { role: ChatMessageRole.User, content: [{ type: 'text', value: 'Title this' }] }] });
		const results = {
			routed: await routed.sendRequest(titleRequest, CancellationToken.None),
			// Only text requests go to the host; anything else, a host without the model, or the setting off keeps the current path.
			withImage: await routed.sendRequest(request('with image', { messages: [{ role: ChatMessageRole.User, content: [{ type: 'text', value: 'with image' }, { type: 'image_url', value: { mimeType: ChatImageMimeType.PNG, data: VSBuffer.fromString('png') } }] }] }), CancellationToken.None),
			unlisted: await createService(enabled, host([{ ...utilityModel, modelResponses: undefined }])).sendRequest(request('unlisted'), CancellationToken.None),
			disabled: await createService(new TestConfigurationService(), host([utilityModel])).sendRequest(request('disabled'), CancellationToken.None),
		};
		assert.deepStrictEqual({ results, hostRequests, sent: sent.map(entry => entry.prompt) }, {
			results: { routed: 'Host answer', withImage: 'Answer to with image', unlisted: 'Answer to unlisted', disabled: 'Answer to disabled' },
			hostRequests: [{
				provider: 'copilotcli',
				model: { id: AGENT_HOST_UTILITY_MODEL_ID },
				messages: [
					{ role: ModelMessageRole.System, parts: [{ kind: ModelInputPartKind.Text, text: 'Be brief.' }] },
					{ role: ModelMessageRole.User, parts: [{ kind: ModelInputPartKind.Text, text: 'Title this' }] },
				],
				requester: { kind: ModelRequesterKind.Client, id: 'thinkingTitle' },
			}],
			sent: ['with image', 'unlisted', 'disabled'],
		});
	});

	test('a rate limited model response holds back the model like a rate limited language model', async () => {
		const host = new class extends mock<IAgentHostService>() {
			override readonly rootState = new class extends mock<IAgentSubscription<RootState>>() {
				override readonly value: RootState = { agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [{ id: AGENT_HOST_UTILITY_MODEL_ID, provider: 'copilotcli', name: 'GPT-4o mini', supportsVision: false, modelResponses: {} }] }], activeSessions: 0, terminals: [] };
			}();
			override async createModelResponse(): Promise<ModelResponseState> {
				return { parts: [], lifecycle: { status: ModelResponseLifecycleStatus.Failed, error: { errorType: 'rateLimited', message: 'Slow down' } } };
			}
		}();
		const routed = createService(new TestConfigurationService({ [ChatConfiguration.AgentHostUtilityRequestsEnabled]: true }), host);
		const outcome = (prompt: string) => routed.sendRequest(request(prompt), CancellationToken.None).then(text => text, (error: Error) => /rate limited for another/.test(error.message) ? 'held back' : error.message);
		assert.deepStrictEqual([await outcome('first'), await outcome('second')], ['Slow down', 'held back']);
	});
});
