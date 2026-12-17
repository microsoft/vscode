/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IAssignmentService } from '../../../assignment/common/assignment.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../workspace/common/workspaceTrust.js';
// This loopback test exercises the renderer client and native host together.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import { AgentHostProtocolClient } from '../../browser/agentHostProtocolClient.js';
import type { AgentModelResponseOutputAction, IAgentModelInfo } from '../../common/agent.js';
import { AgentHostFileSystemProvider } from '../../common/agentHostFileSystemProvider.js';
import { IAgentHostResourceService } from '../../common/agentHostResourceService.js';
import type { IAgentModelResponseRun, IAgentService } from '../../common/agentService.js';
import { NullAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { withModelResponsesCapabilityMeta } from '../../common/meta/agentModelResponsesMeta.js';
import { ResponsePartKind, ToolResultContentType } from '../../common/state/protocol/channels-chat/state.js';
import { ModelResponseActionType } from '../../common/state/sessionActions.js';
import { AHP_MODEL_RESPONSE_SCHEME, ModelInputPartKind, ModelMessageRole, ModelResponseLifecycleStatus, ModelStopReason, type ModelAssistantPart, type ModelMessage, type ModelResponseState, type ModelUserPart } from '../../common/state/sessionState.js';
import { AhpErrorCodes, CREATE_MODEL_RESPONSE_METHOD, isJsonRpcResponse, JsonRpcErrorCodes, ModelRequesterKind, ModelToolMode, ProtocolError, type CreateModelResponseParams, type JsonRpcRequest, type ProtocolMessage } from '../../common/state/sessionProtocol.js';
import { parseProtocolMessage, type IProtocolTransport } from '../../common/state/sessionTransport.js';
import { NullAgentHostClientForwardingService } from '../../node/agentHostClientForwarding.js';
import { AgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { validateModelResponseParams } from '../../node/agentHostModelResponses.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { ProtocolServerHandler } from '../../node/protocolServerHandler.js';
import { MockDevContainerService } from '../common/mockDevContainerService.js';
import { createTestAgentHostProxyResolver } from './agentServiceTestUtils.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';

/** One end of an in-memory connection; JSON round trips each message as a real transport would. */
class Wire extends Disposable implements IProtocolTransport {
	private readonly _message = this._register(new Emitter<ProtocolMessage>());
	readonly onMessage = this._message.event;
	private readonly _close = this._register(new Emitter<void>());
	readonly onClose = this._close.event;
	peer!: Wire;
	private _nextId = 1000;
	readonly sent: Parameters<IProtocolTransport['send']>[0][] = [];

	request(method: string, params: unknown): Promise<unknown> {
		const request: JsonRpcRequest = { jsonrpc: '2.0', id: this._nextId++, method, params } as JsonRpcRequest;
		return new Promise((resolve, reject) => {
			const listener = this._register(this.onMessage(message => {
				if (isJsonRpcResponse(message) && message.id === request.id) {
					listener.dispose();
					if (hasKey(message, { error: true })) {
						reject(new ProtocolError(message.error.code, message.error.message));
					} else {
						resolve(message.result);
					}
				}
			}));
			this.send(request);
		});
	}

	send(message: Parameters<IProtocolTransport['send']>[0]): void {
		this.sent.push(message);
		this.peer._message.fire(parseProtocolMessage(JSON.stringify(message)));
	}

	close(): void {
		this._close.fire();
	}

	/** The methods of the messages this end sent on model response channels. */
	modelResponseMethods(): string[] {
		return this.sent.flatMap(message => hasKey(message, { method: true }) && hasKey(message, { params: true })
			&& String((message.params as { channel?: unknown } | undefined)?.channel).startsWith(`${AHP_MODEL_RESPONSE_SCHEME}:`) ? [message.method] : []);
	}
}

const model: IAgentModelInfo = { provider: 'copilot', id: 'small', name: 'Small', supportsVision: false, _meta: withModelResponsesCapabilityMeta(undefined) };

const messages: ModelMessage[] = [
	{ role: ModelMessageRole.System, parts: [{ kind: ModelInputPartKind.Text, text: 'Write a short title.' }] },
	{ role: ModelMessageRole.User, parts: [{ kind: ModelInputPartKind.Text, text: 'Refactor the config loader' }] },
];

suite('AHP model responses', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface IRunRecord {
		readonly params: CreateModelResponseParams;
		started: boolean;
		cancelled: boolean;
	}

	/**
	 * A real protocol server and VS Code client, connected in memory. The agent service validates like the host's and
	 * runs each response by streaming `output`, once `release` settles, unless `failure` is set.
	 */
	async function harness(output: readonly AgentModelResponseOutputAction[] = [], release: Promise<void> = Promise.resolve(), failure?: Error) {
		const log = new NullLogService();
		const state = store.add(new AgentHostStateManager(log));
		const runs: IRunRecord[] = [];
		const started = new DeferredPromise<void>();
		const service = new class extends mock<IAgentService>() {
			override readonly onMcpNotification = Event.None;
			override addSubscriber(): void { }
			override unsubscribe(): void { }
			override dispatchAction(): void { }
			override async subscribe(resource: URI) {
				const snapshot = state.getSnapshot(resource.toString());
				assert.ok(snapshot);
				return snapshot;
			}
			override createModelResponse(params: CreateModelResponseParams): IAgentModelResponseRun {
				if (params.provider !== 'copilot') {
					throw new ProtocolError(AhpErrorCodes.ProviderNotFound, `No agent provider registered for: ${params.provider}`);
				}
				validateModelResponseParams(params, model);
				const record: IRunRecord = { params, started: false, cancelled: false };
				runs.push(record);
				return {
					run: async (onAction, token) => {
						record.started = true;
						started.complete();
						store.add(token.onCancellationRequested(() => record.cancelled = true));
						await release;
						if (failure) {
							throw failure;
						}
						output.forEach(onAction);
						return { status: ModelResponseLifecycleStatus.Completed, reason: ModelStopReason.EndTurn, usage: { inputTokens: 12, outputTokens: 3 } };
					},
				};
			}
		}();
		const connections = store.add(new Emitter<IProtocolTransport>());
		store.add(new ProtocolServerHandler(service, state, { onConnection: connections.event, address: 'test', dispose() { } }, {},
			store.add(new AgentHostFileSystemProvider()), log, NullTelemetryService,
			store.add(new AgentHostManagedSettingsService()), store.add(new AgentHostClientConnectionService()), store.add(new MockDevContainerService()),
			NullAgentHostOTelService, createTestChatOwnershipService(state), createTestAgentHostProxyResolver(), NullAgentHostClientForwardingService));
		let wire: Wire | undefined;
		let reachable = true;
		const transport = () => {
			const local = store.add(new Wire());
			const remote = store.add(new Wire());
			local.peer = remote;
			remote.peer = local;
			if (reachable) {
				connections.fire(remote);
			}
			return local;
		};
		const createClient = () => store.add(new AgentHostProtocolClient('model-response-test', () => wire = transport(), {
			clientId: 'model-response-client', loadEstimator: { hasHighLoad: () => false },
			reconnectPolicy: { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 },
		}, log, new class extends mock<IAgentHostResourceService>() {
			override connectionClosed(): void { }
		}(), new TestConfigurationService(), NullTelemetryService,
			new class extends mock<IWorkspaceTrustEnablementService>() {
				override isWorkspaceTrustEnabled(): boolean { return false; }
			}(), new class extends mock<IWorkspaceTrustManagementService>() {
				override readonly onDidChangeTrustedFolders = Event.None;
				override readonly onDidChangeTrust = Event.None;
				override getTrustedUris(): URI[] { return []; }
			}(), new class extends mock<IWorkspaceTrustRequestService>() { }(), new class extends mock<IAssignmentService>() {
				override readonly onDidRefetchAssignments = Event.None;
				override async getCurrentExperiments(): Promise<string[] | undefined> { return undefined; }
			}()));
		const client = createClient();
		await client.connect();
		/** A raw connection, initialized, for driving the protocol directly. */
		const raw = async (clientId: string) => {
			const connection = transport();
			await connection.request('initialize', { clientId, protocolVersions: ['1.0.0'] });
			return connection;
		};
		/** Drops the client's transport; its reconnects never reach the host. */
		const disconnect = () => {
			reachable = false;
			wire!.close();
		};
		return { client, createClient, runs, raw, disconnect, started: started.p, get wire() { return wire!; } };
	}

	const streamed: AgentModelResponseOutputAction[] = [
		{ type: ModelResponseActionType.Part, part: { kind: ResponsePartKind.Markdown, id: 'p1', content: 'Read config ' } },
		{ type: ModelResponseActionType.Delta, partId: 'p1', content: 'from env vars' },
	];

	test('the VS Code client creates, streams and releases a model response, subscribing without waiting for creation', async () => {
		const h = await harness(streamed);
		const states: ModelResponseState[] = [];
		const result = await h.client.createModelResponse({ provider: 'copilot', model: { id: 'small' }, messages, requester: { kind: ModelRequesterKind.Client, id: 'chatTitles' } }, new CancellationTokenSource().token, state => states.push(state));
		const sent = h.wire.modelResponseMethods();
		assert.deepStrictEqual({ result, sent, running: states[0].lifecycle.status, requester: h.runs[0].params.requester }, {
			result: {
				parts: [{ kind: ResponsePartKind.Markdown, id: 'p1', content: 'Read config from env vars' }],
				lifecycle: { status: ModelResponseLifecycleStatus.Completed, reason: ModelStopReason.EndTurn, usage: { inputTokens: 12, outputTokens: 3 } },
			},
			// The subscribe goes right after the command; the client unsubscribes once the response is done.
			sent: [CREATE_MODEL_RESPONSE_METHOD, 'subscribe', 'unsubscribe'],
			running: ModelResponseLifecycleStatus.Running,
			requester: { kind: 'client', id: 'chatTitles' },
		});
	});

	test('a host failure reaches the client as the failed lifecycle', async () => {
		const h = await harness([], Promise.resolve(), new Error('quota'));
		const result = await h.client.createModelResponse({ provider: 'copilot', model: { id: 'small' }, messages }, new CancellationTokenSource().token);
		assert.deepStrictEqual(result.lifecycle, { status: ModelResponseLifecycleStatus.Failed, error: { errorType: 'error', message: 'quota' } });
	});

	test('the host starts the call only once the subscription is in place, and an earlier unsubscribe means it never starts', async () => {
		const h = await harness(streamed);
		const wire = await h.raw('raw-client');
		const channel = `${AHP_MODEL_RESPONSE_SCHEME}:/never-subscribed`;
		assert.deepStrictEqual(await wire.request(CREATE_MODEL_RESPONSE_METHOD, { channel, provider: 'copilot', model: { id: 'small' }, messages }), {});
		const startedBeforeSubscribe = h.runs[0].started;
		wire.send({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel } });
		const resubscribe = await wire.request('subscribe', { channel }).then(() => undefined, (error: ProtocolError) => error.code);
		await timeout(0);
		assert.deepStrictEqual({ startedBeforeSubscribe, startedAfterUnsubscribe: h.runs[0].started, resubscribe }, {
			startedBeforeSubscribe: false,
			startedAfterUnsubscribe: false,
			resubscribe: AhpErrorCodes.NotFound,
		});
	});

	test('a subscriber without windowed delivery gets the snapshot in its result, then the actions', async () => {
		const h = await harness(streamed);
		const wire = await h.raw('plain-client');
		const channel = `${AHP_MODEL_RESPONSE_SCHEME}:/plain`;
		await wire.request(CREATE_MODEL_RESPONSE_METHOD, { channel, provider: 'copilot', model: { id: 'small' }, messages });
		const subscribed = await wire.request('subscribe', { channel }) as { snapshot: { state: ModelResponseState } };
		await timeout(0);
		const actions = wire.peer.sent.flatMap(message => hasKey(message, { method: true }) && message.method === 'action' && hasKey(message, { params: true }) && (message.params as { channel?: string }).channel === channel ? [(message.params as { action: { type: string } }).action.type] : []);
		assert.deepStrictEqual({ snapshot: subscribed.snapshot.state, actions }, {
			snapshot: { parts: [], lifecycle: { status: ModelResponseLifecycleStatus.Running } },
			actions: [ModelResponseActionType.Part, ModelResponseActionType.Delta, ModelResponseActionType.LifecycleChanged],
		});
	});

	test('cancelling unsubscribes, which cancels the running call', async () => {
		const release = new DeferredPromise<void>();
		const h = await harness(streamed, release.p);
		const cts = new CancellationTokenSource();
		const response = h.client.createModelResponse({ provider: 'copilot', model: { id: 'small' }, messages }, cts.token).then(() => 'completed', error => error.name);
		await h.started;
		cts.cancel();
		const outcome = await response;
		release.complete();
		cts.dispose();
		assert.deepStrictEqual({ outcome, cancelled: h.runs[0].cancelled, sent: h.wire.modelResponseMethods() }, {
			outcome: 'Canceled',
			cancelled: true,
			sent: [CREATE_MODEL_RESPONSE_METHOD, 'subscribe', 'unsubscribe'],
		});
	});

	test('a model response is private to the connection that created it', async () => {
		const h = await harness(streamed);
		const owner = await h.raw('owner');
		const other = await h.raw('other');
		const channel = `${AHP_MODEL_RESPONSE_SCHEME}:/private`;
		const create = () => owner.request(CREATE_MODEL_RESPONSE_METHOD, { channel, provider: 'copilot', model: { id: 'small' }, messages }).then(() => 'created', (error: ProtocolError) => error.code);
		const created = await create();
		// Knowing the URI gives another connection no access, and the creating connection can't replace it.
		const foreignSubscribe = await other.request('subscribe', { channel }).then(() => 'subscribed', (error: ProtocolError) => error.code);
		const duplicate = await create();
		owner.send({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel } });
		assert.deepStrictEqual({ created, foreignSubscribe, duplicate }, {
			created: 'created',
			foreignSubscribe: AhpErrorCodes.NotFound,
			duplicate: AhpErrorCodes.AlreadyExists,
		});
	});

	test('a client that isn\'t connected sends nothing, as a model response never outlives its connection', async () => {
		const h = await harness(streamed);
		const unconnected = h.createClient();
		const outcome = await unconnected.createModelResponse({ provider: 'copilot', model: { id: 'small' }, messages }, new CancellationTokenSource().token).then(() => 'created', (error: Error) => error.message);
		assert.deepStrictEqual({ outcome, runs: h.runs.length }, { outcome: 'Agent host is not connected', runs: 0 });
	});

	test('losing the transport fails a running response without waiting for a reconnect', async () => {
		const release = new DeferredPromise<void>();
		const h = await harness(streamed, release.p);
		const response = h.client.createModelResponse({ provider: 'copilot', model: { id: 'small' }, messages }, new CancellationTokenSource().token).then(() => 'completed', (error: Error) => error.message);
		await h.started;
		h.disconnect();
		const outcome = await response;
		release.complete();
		assert.strictEqual(outcome, 'Transport lost (reconnecting): model-response-test');
	});

	test('a connection over its running limit gets rateLimited, and over its retained limit is refused before anything is reserved', async () => {
		const h = await harness();
		const wire = await h.raw('busy-client');
		const create = (name: string) => wire.request(CREATE_MODEL_RESPONSE_METHOD, { channel: `${AHP_MODEL_RESPONSE_SCHEME}:/${name}`, provider: 'copilot', model: { id: 'small' }, messages })
			.then(() => 'created', (error: ProtocolError) => error.code);
		// Unsubscribed responses wait to run, so they count as running.
		for (let i = 0; i < 16; i++) {
			await create(`waiting-${i}`);
		}
		const overRunning = `${AHP_MODEL_RESPONSE_SCHEME}:/over-running`;
		await create('over-running');
		await wire.request('subscribe', { channel: overRunning });
		await timeout(0);
		const lifecycle = wire.peer.sent.flatMap(message => hasKey(message, { method: true }) && message.method === 'action' && hasKey(message, { params: true }) && (message.params as { channel?: string }).channel === overRunning
			? [(message.params as { action: { lifecycle?: unknown } }).action.lifecycle].filter(Boolean) : []);
		for (let i = 17; i < 64; i++) {
			await create(`retained-${i}`);
		}
		const overRetained = await create('over-retained');
		wire.send({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel: overRunning } });
		const afterUnsubscribe = await create('after-unsubscribe');
		assert.deepStrictEqual({ runs: h.runs.length, lifecycle, overRetained, afterUnsubscribe }, {
			runs: 16,
			lifecycle: [{ status: ModelResponseLifecycleStatus.Failed, error: { errorType: 'rateLimited', message: 'Too many running model responses on this connection' } }],
			overRetained: JsonRpcErrorCodes.InternalError,
			afterUnsubscribe: 'created',
		});
	});

	test('refused calls reserve nothing', async () => {
		const h = await harness();
		const refuse = (params: Partial<CreateModelResponseParams>) => h.client.createModelResponse({ provider: 'copilot', model: { id: 'small' }, messages, ...params }, new CancellationTokenSource().token).then(() => undefined, (error: ProtocolError) => error.code);
		assert.deepStrictEqual({
			unknownProvider: await refuse({ provider: 'other' }),
			requiredWithoutTools: await refuse({ toolMode: ModelToolMode.Required }),
			runs: h.runs.length,
		}, {
			unknownProvider: AhpErrorCodes.ProviderNotFound,
			requiredWithoutTools: JsonRpcErrorCodes.InvalidParams,
			runs: 0,
		});
	});
});

suite('validateModelResponseParams', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function check(params: Partial<CreateModelResponseParams>, target: IAgentModelInfo = model): string {
		try {
			validateModelResponseParams({ channel: `${AHP_MODEL_RESPONSE_SCHEME}:/r`, provider: 'copilot', model: { id: target.id }, messages, ...params }, target);
			return 'valid';
		} catch (error) {
			return error instanceof ProtocolError && error.code === JsonRpcErrorCodes.InvalidParams ? error.message : String(error);
		}
	}

	const toolCall = (toolCallId: string): ModelAssistantPart => ({ kind: ResponsePartKind.ToolCall, toolCall: { toolCallId, toolName: 'search', input: { query: 'bug' } } });
	const toolResult = (toolCallId: string): ModelUserPart => ({ kind: ModelInputPartKind.ToolResult, toolCallId, content: [{ type: ToolResultContentType.Text, text: 'none' }] });
	const user = (...parts: ModelUserPart[]): ModelMessage => ({ role: ModelMessageRole.User, parts });
	const assistant = (...parts: ModelAssistantPart[]): ModelMessage => ({ role: ModelMessageRole.Assistant, parts });
	const text: ModelUserPart = { kind: ModelInputPartKind.Text, text: 'Go on' };

	test('enforces the model response channel\'s message, tool and model rules', () => {
		assert.deepStrictEqual({
			toolLoop: check({ messages: [...messages, assistant(toolCall('c1')), user(toolResult('c1'), text)] }),
			noModelResponses: check({}, { ...model, _meta: undefined }),
			systemAfterUser: check({ messages: [...messages, messages[0]] }),
			unansweredCall: check({ messages: [...messages, assistant(toolCall('c1')), user(text)] }),
			resultAfterText: check({ messages: [...messages, assistant(toolCall('c1')), user(text, toolResult('c1'))] }),
			resultForNoCall: check({ messages: [...messages, user(toolResult('c9'))] }),
			duplicateCallId: check({ messages: [...messages, assistant(toolCall('c1')), user(toolResult('c1')), assistant(toolCall('c1')), user(toolResult('c1'))] }),
			imageWithoutVision: check({ messages: [user({ kind: ModelInputPartKind.Data, data: 'aW1n', contentType: 'image/png' })] }),
			unknownConfig: check({ model: { id: 'small', config: { temperature: 0 } } }),
			configOutsideSchema: check({ model: { id: 'small', config: { thinkingLevel: 'max' } } }, { ...model, configSchema: { type: 'object', properties: { thinkingLevel: { type: 'string', title: 'Thinking', enum: ['low', 'high'] } } } }),
			duplicateTool: check({ tools: [{ name: 'search' }, { name: 'search' }] }),
			badMaxOutputTokens: check({ maxOutputTokens: 0 }),
		}, {
			toolLoop: 'valid',
			noModelResponses: 'The model small doesn\'t support model responses',
			systemAfterUser: 'System messages come before every other message',
			unansweredCall: 'messages[3] doesn\'t answer every tool call of the assistant message before it',
			resultAfterText: 'messages[3] lists a tool result after another part',
			resultForNoCall: 'messages[2] has a tool result that answers no call of the assistant message before it',
			duplicateCallId: 'Tool call ID c1 isn\'t unique',
			imageWithoutVision: 'The model small doesn\'t take images',
			unknownConfig: 'model.config.temperature isn\'t in the model\'s configSchema',
			configOutsideSchema: 'model.config.thinkingLevel doesn\'t match the model\'s configSchema',
			duplicateTool: 'Each tool needs a unique name',
			badMaxOutputTokens: 'maxOutputTokens must be a positive integer',
		});
	});
});
