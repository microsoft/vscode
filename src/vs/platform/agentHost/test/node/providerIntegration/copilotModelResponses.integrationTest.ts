/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import assert from 'assert';
import { mkdtemp, rm } from 'fs/promises';
import type { Server } from 'http';
import { tmpdir } from 'os';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import type { AgentModelResponseOutputAction, IAgentModelResponseRequest } from '../../../common/agent.js';
import { ModelResponseActionType } from '../../../common/state/sessionActions.js';
import { ModelInputPartKind, ModelMessageRole, ResponsePartKind, ToolResultContentType } from '../../../common/state/sessionState.js';
import { CopilotCompletionSessions } from '../../../node/copilot/copilotCompletionSessions.js';
import { getAncillaryStub } from '../e2e/harness/capiStubs.js';
import { createIsolatedProviderEnvironment } from '../providerTestEnvironment.js';

/** What the loopback Copilot API saw of a model request. */
interface IModelRequest {
	readonly model: unknown;
	readonly initiator: string | string[] | undefined;
	readonly messages: readonly unknown[];
	readonly tools: readonly unknown[] | undefined;
}

interface IChatCompletionMessage {
	readonly role: string;
	readonly content: unknown;
	readonly tool_calls?: readonly { readonly id: string; readonly function: { readonly name: string; readonly arguments: string } }[];
	readonly tool_call_id?: string;
}

const GITHUB_TOKEN = 'test-only-no-real-credential';

function text(content: unknown): unknown {
	return typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part?.text ?? '').join('') : content;
}

/**
 * Checks the recipe the Copilot agent uses for AHP model responses against the bundled runtime: the conversation is
 * imported, one turn over it makes exactly one model call with only the request's tools and the replaced system
 * prompt, and a tool call is returned without the runtime running it or calling the model again.
 */
suite('Agent Host Provider Integration - Copilot model responses', function () {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	this.timeout(60_000);

	let client: CopilotClient;
	let server: Server;
	let home: string;
	let modelRequests: IModelRequest[];
	/** Each model request takes the next reply: streamed chat completion deltas and a finish reason. */
	let replies: { readonly deltas: readonly object[]; readonly finishReason: string }[];
	let unexpectedRequests: string[];

	setup(async () => {
		home = await mkdtemp(join(tmpdir(), 'copilot-model-responses-'));
		modelRequests = [];
		replies = [];
		unexpectedRequests = [];
		let baseUrl = '';
		const { createServer } = await import('http');
		server = createServer(async (request, response) => {
			const path = new URL(request.url ?? '/', 'http://localhost').pathname;
			let body = '';
			for await (const chunk of request) {
				body += chunk;
			}
			if (path === '/chat/completions' && request.method === 'POST') {
				const completion: { model?: unknown; messages?: IChatCompletionMessage[]; tools?: { function: { name: string } }[] } = JSON.parse(body);
				modelRequests.push({
					model: completion.model,
					initiator: request.headers['x-initiator'],
					messages: (completion.messages ?? []).map(message => ({
						role: message.role,
						content: text(message.content),
						...(message.tool_calls?.length ? { toolCalls: message.tool_calls.map(call => ({ id: call.id, name: call.function.name, arguments: JSON.parse(call.function.arguments) })) } : {}),
						...(message.tool_call_id ? { toolCallId: message.tool_call_id } : {}),
					})),
					tools: completion.tools?.map(tool => tool.function.name),
				});
				const reply = replies.shift() ?? { deltas: [{ role: 'assistant', content: 'Unscripted' }], finishReason: 'stop' };
				response.writeHead(200, { 'content-type': 'text/event-stream' });
				const chunk = (delta: object, finishReason: string | null) => `data: ${JSON.stringify({ id: 'model-response', object: 'chat.completion.chunk', model: completion.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
				response.end(reply.deltas.map(delta => chunk(delta, null)).join('') + chunk({}, reply.finishReason) + 'data: [DONE]\n\n');
				return;
			}
			if (path === '/copilot_internal/managed_settings' || path === '/user') {
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(JSON.stringify(path === '/user' ? { login: 'replay-user', id: 1 } : {}));
				return;
			}
			const stub = getAncillaryStub(request.method ?? 'GET', path, body);
			if (!stub) {
				unexpectedRequests.push(`${request.method} ${path}`);
				response.writeHead(500, { 'x-should-retry': 'false' });
				response.end(`Unexpected test endpoint: ${request.method} ${path}`);
				return;
			}
			let content = stub.body.replaceAll('${capi}', baseUrl);
			if (path === '/models' || path === '/meta') {
				// The Copilot API hides utility models from the model picker.
				const document = JSON.parse(content);
				const catalog: { data: { id: string; model_picker_enabled?: boolean }[] } = path === '/meta' ? document.models : document;
				for (const model of catalog.data) {
					if (model.id === 'gpt-4o-mini') {
						model.model_picker_enabled = false;
					}
				}
				content = JSON.stringify(document);
			}
			response.writeHead(stub.status, stub.headers);
			response.end(content);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		assert.ok(address && typeof address !== 'string');
		baseUrl = `http://127.0.0.1:${address.port}`;
		client = new CopilotClient({
			mode: 'coding-agent',
			runtime: RuntimeConnection.forSpawnedStdio({
				workingDirectory: home,
				baseDirectory: join(home, 'copilot'),
				env: createIsolatedProviderEnvironment(home, {
					PATH: process.env.PATH,
					SystemRoot: process.env.SystemRoot,
					COPILOT_API_URL: baseUrl,
					COPILOT_DEBUG_GITHUB_API_URL: baseUrl,
					COPILOT_MANAGED_SETTINGS_CACHE: '0',
					COPILOT_TELEMETRY_ENABLED: 'false',
				}),
			}),
			github: { useLoggedInUser: false },
		});
		await client.start();
	});

	teardown(async () => {
		try {
			// Unlike forceStop, stop waits for the runtime process to exit.
			assert.deepStrictEqual(await client?.stop() ?? [], []);
		} finally {
			server?.closeAllConnections();
			if (server?.listening) {
				await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
			}
			if (home) {
				await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
			}
		}
	});

	const request: IAgentModelResponseRequest = {
		model: { id: 'gpt-4o-mini' },
		tools: [{ name: 'search', description: 'Searches issues', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }],
		messages: [
			{ role: ModelMessageRole.System, parts: [{ kind: ModelInputPartKind.Text, text: 'You write short titles.' }] },
			{ role: ModelMessageRole.User, parts: [{ kind: ModelInputPartKind.Text, text: 'Search for flaky tests' }] },
			{
				role: ModelMessageRole.Assistant, parts: [
					{ kind: ResponsePartKind.Markdown, id: 'm0', content: 'Searching.' },
					{ kind: ResponsePartKind.ToolCall, toolCall: { toolCallId: 'call_1', toolName: 'search', input: { query: 'flaky' } } },
				],
			},
			{
				role: ModelMessageRole.User, parts: [
					{ kind: ModelInputPartKind.ToolResult, toolCallId: 'call_1', content: [{ type: ToolResultContentType.Text, text: 'Found 2 issues' }] },
					{ kind: ModelInputPartKind.Text, text: 'Now title it.' },
				],
			},
		],
	};

	async function run(): Promise<{ lifecycle: unknown; actions: AgentModelResponseOutputAction[]; sessions: number }> {
		const completions = disposables.add(new CopilotCompletionSessions(async () => client, () => undefined, join(home, 'copilot'), new NullLogService()));
		const settled = Event.toPromise(completions.onDidSettle);
		const actions: AgentModelResponseOutputAction[] = [];
		const lifecycle = await completions.runModelResponse(GITHUB_TOKEN, request, action => actions.push(action), CancellationToken.None);
		await settled;
		return { lifecycle, actions, sessions: (await client.listSessions()).length };
	}

	test('makes exactly one model call on the imported conversation, with only the request\'s tools, and streams its text', async () => {
		replies.push({ deltas: [{ role: 'assistant', content: 'Fix ' }, { content: 'flaky tests' }], finishReason: 'stop' });
		const { lifecycle, actions, sessions } = await run();
		assert.deepStrictEqual({
			lifecycle: (lifecycle as { reason?: unknown }).reason,
			text: actions.map(action => action.type === ModelResponseActionType.Delta ? action.content : action.type === ModelResponseActionType.Part && action.part.kind === ResponsePartKind.Markdown ? action.part.content : '').join(''),
			modelRequests,
			sessions,
			unexpectedRequests,
		}, {
			lifecycle: 'endTurn',
			text: 'Fix flaky tests',
			modelRequests: [{
				model: 'gpt-4o-mini',
				// The runtime sends an empty batch as agent-initiated work (github/copilot-agent-runtime#51146).
				initiator: 'agent',
				messages: [
					{ role: 'system', content: 'You write short titles.' },
					{ role: 'user', content: 'Search for flaky tests' },
					{ role: 'assistant', content: 'Searching.', toolCalls: [{ id: 'call_1', name: 'search', arguments: { query: 'flaky' } }] },
					{ role: 'tool', content: 'Found 2 issues', toolCallId: 'call_1' },
					// No datetime stamp: the conversation reaches the model as imported.
					{ role: 'user', content: 'Now title it.' },
				],
				tools: ['search'],
			}],
			sessions: 0,
			unexpectedRequests: [],
		});
	});

	test('returns the model\'s tool calls without running them or calling the model again', async () => {
		replies.push({
			deltas: [
				{ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_9', type: 'function', function: { name: 'search', arguments: '' } }] },
				{ tool_calls: [{ index: 0, function: { arguments: '{"query":"label:bug"}' } }] },
			],
			finishReason: 'tool_calls',
		});
		const { lifecycle, actions, sessions } = await run();
		assert.deepStrictEqual({
			lifecycle: (lifecycle as { reason?: unknown }).reason,
			toolCalls: actions.flatMap(action => action.type === ModelResponseActionType.Part && action.part.kind === ResponsePartKind.ToolCall ? [action.part.toolCall] : []),
			modelCalls: modelRequests.length,
			sessions,
			unexpectedRequests,
		}, {
			lifecycle: 'toolCalls',
			toolCalls: [{ toolCallId: 'call_9', toolName: 'search', input: { query: 'label:bug' } }],
			modelCalls: 1,
			sessions: 0,
			unexpectedRequests: [],
		});
	});
});
