/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { IncomingMessage, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { existsSync } from 'fs';
import { mkdtemp, readdir, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { join, relative } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import { resolveCustomEndpointRuntimeEndpoint, type ICustomEndpointModelSettings } from '../../../common/byokCustomEndpoint.js';
import { BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, type IByokEndpoint, type IByokEndpointModel } from '../../../common/byokModelSource.js';
import { GEMINI_BYOK_ENDPOINT, OPENROUTER_ANTHROPIC_BYOK_ENDPOINT } from '../../../common/byokVendorEndpoints.js';
import { createCopilotCliEnvironment } from '../../../node/copilot/copilotCliEnvironment.js';
import { CopilotCompletionSessions } from '../../../node/copilot/copilotCompletionSessions.js';
import { getCopilotModelSourceModels, getModelSourceDefaultReasoningEffort, getModelSourcePlaceholder, omitsReasoningSummary, type ICopilotModelSourceModel } from '../../../node/copilot/copilotModelSources.js';
import { withLocalModelSessionConfig } from '../../../node/copilot/copilotSessionLauncher.js';
import { OPENAI_COMPATIBLE_MAX_TOOLS } from '../../../node/copilot/toolSearchDeferral.js';
import { anthropicMessageToSse, responsesMessageToSse } from '../e2e/harness/capiWireCodec.js';
import { createIsolatedProviderEnvironment } from '../providerTestEnvironment.js';
import { addRecordingCustomizations } from './copilotHomeCustomizationsTestUtils.js';

type WireFormat = 'chatCompletions' | 'responses' | 'messages' | 'azure' | 'gemini' | 'messagesBearer' | 'azureBearer';

/**
 * The auth a request carried: the header, and whose key it was, as fixed labels
 * so key values never enter assertion data.
 */
type ObservedAuth = `${'bearer' | 'x-api-key' | 'api-key' | 'x-goog-api-key'}:${WireFormat}` | 'none' | 'unexpected';

interface IObservedRequest {
	readonly path: string;
	readonly auth: ObservedAuth;
	readonly model: unknown;
	/** The output token cap fields the request set. */
	readonly outputCap: readonly string[];
	/** For Responses: the reasoning summary the request asked for, else `null`. */
	readonly reasoningSummary?: unknown;
	/** The extra header the user configured, when the request carried it. */
	readonly org?: unknown;
}

/** The fields of a model request these tests read. */
interface IRequestBody {
	readonly model?: unknown;
	readonly tools?: readonly { readonly function?: { readonly name?: unknown } }[];
	readonly reasoning?: { readonly summary?: unknown };
	readonly generation_config?: { readonly max_output_tokens?: unknown };
	readonly [field: string]: unknown;
}

/** A key in the runtime's environment, which no request may carry. */
const AMBIENT_KEY = 'ambient-provider-key-93d0';

const API_KEYS: Record<WireFormat, string> = {
	chatCompletions: 'direct-byok-key-chat-completions-6f1d',
	responses: 'direct-byok-key-responses-0a9c',
	messages: 'direct-byok-key-messages-b27e',
	azure: 'direct-byok-key-azure-4c58',
	gemini: 'direct-byok-key-gemini-7e31',
	messagesBearer: 'direct-byok-key-messages-bearer-5d02',
	azureBearer: 'direct-byok-token-azure-bearer-e913',
};

function observeAuth(request: IncomingMessage): ObservedAuth {
	const owner = (key: string) => (Object.keys(API_KEYS) as WireFormat[]).find(format => API_KEYS[format] === key);
	const authorization = request.headers.authorization;
	const keyHeaders = (['x-api-key', 'api-key', 'x-goog-api-key'] as const).map(name => [name, request.headers[name]] as const);
	const sent = [authorization, ...keyHeaders.map(([, value]) => value)].filter(value => value !== undefined);
	if (sent.length === 0) {
		return 'none';
	}
	if (sent.length > 1) {
		return 'unexpected';
	}
	const bearer = typeof authorization === 'string' && authorization.startsWith('Bearer ') ? owner(authorization.slice('Bearer '.length)) : undefined;
	if (bearer) {
		return `bearer:${bearer}`;
	}
	for (const [name, value] of keyHeaders) {
		const keyOwner = typeof value === 'string' ? owner(value) : undefined;
		if (keyOwner) {
			return `${name}:${keyOwner}`;
		}
	}
	return 'unexpected';
}

function writeChatCompletion(response: ServerResponse, model: string, text: string): void {
	const chunk = (delta: Record<string, unknown>, finishReason: string | null) => `data: ${JSON.stringify({ id: 'chatcmpl-direct', object: 'chat.completion.chunk', created: 0, model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
	response.writeHead(200, { 'content-type': 'text/event-stream' });
	response.write(chunk({ role: 'assistant', content: text }, null));
	response.write(chunk({}, 'stop'));
	response.write(`data: ${JSON.stringify({ id: 'chatcmpl-direct', object: 'chat.completion.chunk', created: 0, model, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
	response.end('data: [DONE]\n\n');
}

/** A finished Gemini interaction with one text step, as the Interactions API streams it. */
function writeInteraction(response: ServerResponse, model: string, text: string): void {
	const usage = { total_input_tokens: 1, total_output_tokens: 1, total_tokens: 2 };
	const events: [string, unknown][] = [
		['interaction.created', { event_type: 'interaction.created', interaction: { id: '', status: 'in_progress', model } }],
		['step.start', { event_type: 'step.start', index: 0, step: { type: 'model_output' } }],
		['step.delta', { event_type: 'step.delta', index: 0, delta: { type: 'text', text } }],
		['step.stop', { event_type: 'step.stop', index: 0 }],
		['interaction.completed', { event_type: 'interaction.completed', interaction: { id: '', status: 'completed', model, usage } }],
	];
	response.writeHead(200, { 'content-type': 'text/event-stream' });
	response.end(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('') + 'event: done\ndata: [DONE]\n\n');
}

/** A loopback model server that answers each request with `reply`. */
async function startModelServer(reply: (request: IncomingMessage, body: IRequestBody, response: ServerResponse) => void): Promise<{ readonly base: string; close(): Promise<void> }> {
	const { createServer } = await import('http');
	const server = createServer((request, response) => {
		void (async () => {
			let body = '';
			for await (const chunk of request) {
				body += chunk;
			}
			reply(request, JSON.parse(body || '{}'), response);
		})();
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return {
		base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		close: () => new Promise<void>(resolve => server.close(() => resolve())),
	};
}

/** A registered model source with one model, as the agent host builds it from a provider group. */
function createSourceModel(name: string, model: IByokEndpointModel, credential: string | undefined): ICopilotModelSourceModel {
	return getCopilotModelSourceModels({
		id: `vscode.byok/copilotcli/${name}`,
		format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT,
		definition: { models: [{ ...model, toolCalling: true }], requiresCredential: credential !== undefined },
		...(credential !== undefined ? { credential } : {}),
	})[0];
}

/** The session config the agent host gives a session on `sources`' models. */
function sessionConfig(sources: readonly ICopilotModelSourceModel[]) {
	return withLocalModelSessionConfig({}, undefined, { providers: sources.map(source => source.runtimeProvider), models: sources.map(source => source.runtimeModel) });
}

/**
 * Runs the bundled runtime in an isolated home, with provider keys in its
 * environment that no request may carry. Once it stops, the home is searched
 * for the test's keys, which the runtime must not write to session state or logs.
 *
 * @param options.workInHome Whether the runtime's working directory is the home, rather than the test's.
 */
async function withRuntime<T>(run: (client: CopilotClient, homeDirectory: string) => Promise<T>, options?: { readonly workInHome?: boolean }): Promise<{ readonly result: T; readonly keyFiles: readonly string[]; readonly sessionStates: readonly string[] }> {
	const homeDirectory = await mkdtemp(`${tmpdir()}/byok-direct-`);
	const client = new CopilotClient({
		// The agent host's main runtime client uses this mode.
		mode: 'coding-agent',
		runtime: RuntimeConnection.forSpawnedStdio({
			env: { ...createCopilotCliEnvironment(createIsolatedProviderEnvironment(homeDirectory)), OPENAI_API_KEY: AMBIENT_KEY, ANTHROPIC_API_KEY: AMBIENT_KEY, GEMINI_API_KEY: AMBIENT_KEY },
			...(options?.workInHome ? { workingDirectory: homeDirectory } : {}),
		}),
		github: { useLoggedInUser: false },
		observability: { logLevel: 'all' },
	});
	let started = false;
	try {
		await client.start();
		started = true;
		const result = await run(client, homeDirectory);
		await client.stop();
		started = false;

		const keyFiles: string[] = [];
		for (const file of (await readdir(homeDirectory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())) {
			const path = join(file.parentPath, file.name);
			const content = await readFile(path, 'utf8');
			if ([...Object.values(API_KEYS), AMBIENT_KEY].some(key => content.includes(key))) {
				keyFiles.push(relative(homeDirectory, path));
			}
		}
		const sessionStateDirectory = join(homeDirectory, '.copilot', 'session-state');
		return { result, keyFiles, sessionStates: existsSync(sessionStateDirectory) ? await readdir(sessionStateDirectory) : [] };
	} finally {
		try {
			if (started) {
				await client.stop();
			}
		} finally {
			await rm(homeDirectory, { recursive: true, force: true });
		}
	}
}

type CopilotSession = Awaited<ReturnType<CopilotClient['createSession']>>;

async function withSession<T>(client: CopilotClient, options: Parameters<CopilotClient['createSession']>[0], run: (session: CopilotSession) => Promise<T>): Promise<T> {
	const session = await client.createSession(options);
	try {
		return await run(session);
	} finally {
		await session.disconnect();
	}
}

/**
 * Checks that the bundled runtime calls registered model sources' models itself,
 * the way the agent host registers them: the endpoints from the production
 * mappings, each source's key, and the runtime ids the agent host publishes.
 */
suite('Agent Host Provider Integration - Copilot BYOK direct endpoints', function () {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the bundled runtime calls each wire format with the group key and keeps the key off disk', async function () {
		this.timeout(180_000);

		const requests: IObservedRequest[] = [];
		const server = await startModelServer((request, body, response) => {
			const path = request.url ?? '';
			const pathname = path.split('?')[0];
			const auth = observeAuth(request);
			requests.push({
				path,
				auth,
				model: body.model,
				outputCap: [
					...['max_tokens', 'max_completion_tokens', 'max_output_tokens'].filter(field => body[field] !== undefined),
					...(body.generation_config?.max_output_tokens !== undefined ? ['generation_config.max_output_tokens'] : []),
				],
				...(pathname.endsWith('/responses') ? { reasoningSummary: body.reasoning?.summary ?? null } : {}),
				...(request.headers['x-org'] !== undefined ? { org: request.headers['x-org'] } : {}),
			});
			// Each endpoint only accepts its own auth header.
			const expectedAuth = pathname.startsWith('/anthropic/') ? 'x-api-key' : pathname.startsWith('/azure/') ? 'api-key' : pathname.startsWith('/google/') ? 'x-goog-api-key' : pathname.startsWith('/keyless/') ? 'none' : 'bearer';
			if (auth.split(':')[0] !== expectedAuth) {
				response.writeHead(401, { 'content-type': 'application/json' });
				response.end(JSON.stringify({ error: { message: 'unauthorized' } }));
			} else if (pathname.endsWith('/chat/completions')) {
				writeChatCompletion(response, String(body.model), pathname.startsWith('/azure/') ? 'hello from azure' : pathname.startsWith('/entra/') ? 'hello from entra' : pathname.startsWith('/keyless/') ? 'hello from keyless' : 'hello from chat completions');
			} else if (pathname.endsWith('/responses')) {
				response.writeHead(200, { 'content-type': 'text/event-stream' });
				response.end(responsesMessageToSse({ content: [{ type: 'text', text: 'hello from responses' }], stopReason: 'stop' }));
			} else if (pathname.endsWith('/v1/messages')) {
				response.writeHead(200, { 'content-type': 'text/event-stream' });
				response.end(anthropicMessageToSse({ content: [{ type: 'text', text: pathname.startsWith('/router/') ? 'hello from openrouter' : 'hello from messages' }], stopReason: 'end_turn' }));
			} else if (pathname.endsWith('/interactions')) {
				writeInteraction(response, String(body.model), 'hello from gemini');
			} else {
				response.writeHead(404);
				response.end();
			}
		});

		try {
			// Endpoints as a user configures them, in the shapes the extension accepts.
			const settings: Record<'chatCompletions' | 'responses' | 'messages' | 'azure', ICustomEndpointModelSettings> = {
				// A header the user adds, which the runtime sends as it is.
				chatCompletions: { url: `${server.base}/openai/v1/chat/completions`, requestHeaders: { 'X-Org': 'acme' } },
				responses: { url: `${server.base}/openai/v1`, apiType: 'responses', thinking: true },
				messages: { url: `${server.base}/anthropic/v1/messages` },
				azure: { url: `${server.base}/azure/openai/deployments/gpt-4o/chat/completions?api-version=2025-01-01-preview`, requestHeaders: { 'api-key': '${apiKey}' } },
			};
			const endpoints = Object.fromEntries(Object.entries(settings).map(([format, setting]) => {
				const { endpoint } = resolveCustomEndpointRuntimeEndpoint(setting);
				assert.ok(endpoint, `${format} is not routed directly`);
				return [format, endpoint];
			})) as Record<WireFormat, IByokEndpoint>;
			// Gemini's endpoint is fixed, so only its host is replaced.
			endpoints.gemini = { ...GEMINI_BYOK_ENDPOINT, baseUrl: `${server.base}/google/v1beta` };
			// OpenRouter's Messages API, which takes the key as a bearer token.
			endpoints.messagesBearer = { ...OPENROUTER_ANTHROPIC_BYOK_ENDPOINT, baseUrl: `${server.base}/router/api` };
			// An Azure deployment a group without a key signs in to, with its Microsoft account's token.
			endpoints.azureBearer = { ...endpoints.azure, baseUrl: endpoints.azure.baseUrl.replace('/azure/', '/entra/'), auth: 'bearer' };
			// One registered model source per format, each with its own key, as the window registers a provider group.
			const sources = (Object.keys(endpoints) as WireFormat[]).map(format => createSourceModel(`customendpoint/${format}`, { id: `model-${format}`, endpoint: endpoints[format], maxOutputTokens: 512 }, API_KEYS[format]));
			// A source that needs no key, such as an Ollama server, must not pick up keys from the environment.
			sources.push(createSourceModel('ollama/Local', { id: 'model-keyless', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: `${server.base}/keyless/v1` } }, undefined));

			const sessionId = 'byok-direct-endpoints';
			const byok = sessionConfig(sources);
			const { result: turns, keyFiles, sessionStates } = await withRuntime(client => withSession(client, {
				sessionId,
				model: sources[0].id,
				inference: byok,
				github: { capi: { enabled: false } },
				events: { streaming: true },
				tools: { availableTools: [] },
			}, async session => {
				// The id the agent host publishes is the runtime's selection id, so it is used as is in both directions.
				const results: { selected: boolean; reply: string | undefined }[] = [];
				for (const source of sources) {
					// As the agent host switches models: Responses models ask for no reasoning summary.
					await session.setModel(source.id, { reasoningSummary: omitsReasoningSummary(source.id, byok) ? 'none' : 'detailed' });
					const selected = (await session.rpc.model.getCurrent()).modelId === source.id;
					const reply = await session.sendAndWait({ prompt: 'Reply with a greeting.' }, 60_000);
					results.push({ selected, reply: reply?.type === 'assistant.message' ? reply.data.content : undefined });
				}
				return results;
			}));

			assert.deepStrictEqual({
				turns,
				requests: requests.filter(request => request.path !== '/models'),
				sessionStateWritten: sessionStates.includes(sessionId),
				keyFiles,
			}, {
				turns: [
					{ selected: true, reply: 'hello from chat completions' },
					{ selected: true, reply: 'hello from responses' },
					{ selected: true, reply: 'hello from messages' },
					{ selected: true, reply: 'hello from azure' },
					{ selected: true, reply: 'hello from gemini' },
					{ selected: true, reply: 'hello from openrouter' },
					{ selected: true, reply: 'hello from entra' },
					{ selected: true, reply: 'hello from keyless' },
				],
				// Each endpoint gets its own group's key. Chat Completions gets no output cap, which reasoning models would reject as `max_tokens`.
				requests: [
					{ path: '/openai/v1/chat/completions', auth: 'bearer:chatCompletions', model: 'model-chatCompletions', outputCap: [], org: 'acme' },
					// No reasoning summary, which OpenAI only returns to verified organizations.
					{ path: '/openai/v1/responses', auth: 'bearer:responses', model: 'model-responses', outputCap: ['max_output_tokens'], reasoningSummary: null },
					{ path: '/anthropic/v1/messages', auth: 'x-api-key:messages', model: 'model-messages', outputCap: ['max_tokens'] },
					{ path: '/azure/openai/deployments/gpt-4o/chat/completions?api-version=2025-01-01-preview', auth: 'api-key:azure', model: 'model-azure', outputCap: [] },
					{ path: '/google/v1beta/interactions?alt=sse', auth: 'x-goog-api-key:gemini', model: 'model-gemini', outputCap: ['generation_config.max_output_tokens'] },
					// Only the bearer token, without `x-api-key` or `api-key`.
					{ path: '/router/api/v1/messages', auth: 'bearer:messagesBearer', model: 'model-messagesBearer', outputCap: ['max_tokens'] },
					{ path: '/entra/openai/deployments/gpt-4o/chat/completions?api-version=2025-01-01-preview', auth: 'bearer:azureBearer', model: 'model-azureBearer', outputCap: [] },
					{ path: '/keyless/v1/chat/completions', auth: 'none', model: 'model-keyless', outputCap: [] },
				],
				sessionStateWritten: true,
				keyFiles: [],
			});
		} finally {
			await server.close();
		}
	});

	test('a Messages model that thinks adaptively gets adaptive thinking at the effort VS Code\'s provider asks for', async function () {
		this.timeout(180_000);

		const requests: unknown[] = [];
		const server = await startModelServer((_request, body, response) => {
			const outputConfig = body.output_config as { readonly effort?: unknown } | undefined;
			requests.push({ model: body.model, thinking: body.thinking, effort: outputConfig?.effort });
			response.writeHead(200, { 'content-type': 'text/event-stream' });
			response.end(anthropicMessageToSse({ content: [{ type: 'text', text: 'hello' }], stopReason: 'end_turn' }));
		});

		try {
			const source = (id: string, reasoningEfforts?: string[]) => {
				const resolution = resolveCustomEndpointRuntimeEndpoint({ url: `${server.base}/v1/messages`, adaptiveThinking: true });
				assert.ok(resolution.endpoint && resolution.adaptiveThinking, `${id} is not routed directly`);
				return createSourceModel(`customendpoint/${id}`, { id, endpoint: resolution.endpoint, adaptiveThinking: true, ...(reasoningEfforts ? { reasoningEfforts } : {}) }, API_KEYS.messages);
			};
			// Ids the runtime knows: one with a fixed thinking budget, and one with a default effort of its own.
			const withEfforts = source('claude-sonnet-4-5', ['low', 'high']);
			const withoutEfforts = source('claude-opus-4-7');
			const options = { github: { capi: { enabled: false } }, events: { streaming: true }, tools: { availableTools: [] } } as const;
			await withRuntime(async client => {
				for (const [model, chosen] of [[withEfforts, 'low'], [withoutEfforts, undefined]] as const) {
					const inference = sessionConfig([model]);
					await withSession(client, { model: model.id, inference, ...options }, async session => {
						// As the agent host selects the model: with the user's effort, else the one it asks for by default.
						await session.setModel(model.id, { reasoningEffort: chosen ?? getModelSourceDefaultReasoningEffort(model.id, inference) });
						await session.sendAndWait({ prompt: 'Reply with a greeting.' }, 60_000);
					});
				}
			});

			assert.deepStrictEqual(requests, [
				{ model: 'claude-sonnet-4-5', thinking: { type: 'adaptive', display: 'summarized' }, effort: 'low' },
				// The runtime's own default effort for this id is `medium`.
				{ model: 'claude-opus-4-7', thinking: { type: 'adaptive', display: 'summarized' }, effort: 'high' },
			]);
		} finally {
			await server.close();
		}
	});

	test('tool search keeps a model source\'s requests within the tool limit of OpenAI-compatible APIs', async function () {
		this.timeout(180_000);

		const requests: { readonly tools: number; readonly toolSearch: boolean }[] = [];
		const server = await startModelServer((_request, body, response) => {
			const names = (body.tools ?? []).map(tool => tool.function?.name);
			requests.push({ tools: names.length, toolSearch: names.includes('tool_search_tool') });
			writeChatCompletion(response, String(body.model), 'hello');
		});

		try {
			const source = createSourceModel('customendpoint/tools', { id: 'model-tools', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: `${server.base}/v1` } }, API_KEYS.chatCompletions);
			// More tools than the API accepts, as a client with several MCP servers publishes.
			const definitions = Array.from({ length: OPENAI_COMPATIBLE_MAX_TOOLS }, (_, index) => ({ name: `client_tool_${index}`, description: `Client tool ${index}`, parameters: { type: 'object', properties: {} } }));
			await withRuntime(async client => {
				// As the agent host launches a session on a model source's model, and without tool search.
				for (const search of [{ enabled: false }, { enabled: true, deferThreshold: OPENAI_COMPATIBLE_MAX_TOOLS }]) {
					await withSession(client, { model: source.id, inference: sessionConfig([source]), github: { capi: { enabled: false } }, events: { streaming: true }, tools: { definitions, search } }, session => session.sendAndWait({ prompt: 'Reply with a greeting.' }, 60_000));
				}
			});

			assert.deepStrictEqual(requests.map(request => ({ withinLimit: request.tools <= OPENAI_COMPATIBLE_MAX_TOOLS, toolSearch: request.toolSearch })), [
				{ withinLimit: false, toolSearch: false },
				{ withinLimit: true, toolSearch: true },
			]);
		} finally {
			await server.close();
		}
	});

	test('a chat on a model source resumes while its source is unavailable, and continues once it is back', async function () {
		this.timeout(180_000);

		const requests: string[] = [];
		const server = await startModelServer((request, body, response) => {
			requests.push(`${request.url} ${observeAuth(request)}`);
			writeChatCompletion(response, String(body.model), 'hello');
		});

		try {
			const source = createSourceModel('customendpoint/resume', { id: 'model-resume', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: `${server.base}/v1` } }, API_KEYS.chatCompletions);
			const options = { github: { capi: { enabled: false } }, events: { streaming: true }, tools: { availableTools: [] } } as const;
			const { result, keyFiles } = await withRuntime(async client => {
				// A chat on the source, resumed as the agent host resumes it while the source isn't registered,
				// e.g. before the window registers it again after a restart.
				const resume = async <T>(sessionId: string, run: (session: CopilotSession) => Promise<T>) => {
					await withSession(client, { sessionId, model: source.id, inference: sessionConfig([source]), ...options }, session => session.sendAndWait({ prompt: 'Reply with a greeting.' }, 60_000));
					const session = await client.resumeSession(sessionId, { inference: withLocalModelSessionConfig({}, undefined, getModelSourcePlaceholder(source.id)), ...options });
					try {
						return { model: (await session.rpc.model.getCurrent()).modelId, ...await run(session) };
					} finally {
						await session.disconnect();
					}
				};
				// Still unavailable at the next turn, whose sync withdraws the placeholder.
				const unavailable = await resume('byok-direct-resume-unavailable', async session => ({ deselected: (await session.rpc.provider.sync({})).modelDeselected }));
				// Back by the next turn, whose sync replaces the placeholder.
				const returned = await resume('byok-direct-resume-returned', async session => {
					await session.rpc.provider.sync(sessionConfig([source]));
					await session.setModel(source.id);
					const reply = await session.sendAndWait({ prompt: 'Reply with a greeting.' }, 60_000);
					return { reply: reply?.type === 'assistant.message' ? reply.data.content : undefined };
				});
				return { unavailable, returned };
			});

			assert.deepStrictEqual({ ...result, requests: requests.filter(request => !request.startsWith('/models')), keyFiles }, {
				unavailable: { model: source.id, deselected: true },
				returned: { model: source.id, reply: 'hello' },
				// Each chat's first turn and the returned source's turn, none to the placeholder.
				requests: Array(3).fill('/v1/chat/completions bearer:chatCompletions'),
				keyFiles: [],
			});
		} finally {
			await server.close();
		}
	});

	test('a completion on a model source calls only its endpoint, without the home\'s MCP servers and hooks, in a session that is deleted afterwards', async function () {
		this.timeout(180_000);

		const text = (content: unknown) => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('') : '';
		const requests: unknown[] = [];
		const server = await startModelServer((request, body, response) => {
			const messages = Array.isArray(body.messages) ? body.messages as { readonly role?: unknown; readonly content?: unknown }[] : [];
			requests.push({
				path: request.url,
				auth: observeAuth(request),
				system: messages.filter(message => message.role === 'system').map(message => text(message.content)),
				promptSent: messages.some(message => message.role === 'user' && text(message.content).includes('Name this session.')),
				maxTokens: body.max_tokens,
				tools: body.tools?.length ?? 0,
			});
			writeChatCompletion(response, String(body.model), 'A title');
		});

		try {
			const source = createSourceModel('customendpoint/utility', { id: 'model-utility', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: `${server.base}/v1` } }, API_KEYS.chatCompletions);
			const { result, keyFiles, sessionStates } = await withRuntime(async (client, homeDirectory) => {
				const ran = await addRecordingCustomizations(client, join(homeDirectory, 'customizations'), join(homeDirectory, '.copilot'), homeDirectory);
				// As the Copilot agent runs a utility request on a model source's model.
				const completions = new CopilotCompletionSessions(async () => client, id => id === source.id ? source : undefined, join(homeDirectory, '.copilot'), new NullLogService());
				try {
					const settled = Event.toPromise(completions.onDidSettle);
					const reply = await completions.completeWithModelSource(source.id, { system: 'Write a short title.', prompt: 'Name this session.', maxOutputTokens: 20 }, CancellationToken.None, () => assert.fail('The endpoint accepted the key'));
					await settled;
					return { text: reply.text, remainingSessions: (await client.listSessions()).length, ran: await ran() };
				} finally {
					completions.dispose();
				}
			}, { workInHome: true });

			assert.deepStrictEqual({ result, requests, keyFiles, sessionStates: sessionStates.filter(name => !name.startsWith('.')) }, {
				result: { text: 'A title', remainingSessions: 0, ran: [] },
				// One request, with no Copilot model call, tools or session title request. Like a chat, it sends Chat
				// Completions no output cap, which reasoning models reject as `max_tokens`.
				requests: [{ path: '/v1/chat/completions', auth: 'bearer:chatCompletions', system: ['Write a short title.'], promptSent: true, maxTokens: undefined, tools: 0 }],
				keyFiles: [],
				sessionStates: [],
			});
		} finally {
			await server.close();
		}
	});
});
