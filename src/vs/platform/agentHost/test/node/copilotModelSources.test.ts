/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { AssistantMessageEvent, CopilotClient, CreateSessionOptions, MessageOptions, SessionEvent, SessionEventHandler } from '@microsoft/copilot-sdk';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, type IByokEndpointsDefinition } from '../../common/byokModelSource.js';
import { AgentCompletionRequestError, type IAgentModelSource } from '../../common/agent.js';
import { AGENT_HOST_COPILOT_CLIENT_NAME } from '../../node/copilot/copilotManagedSettings.js';
import { CopilotCompletionSessions } from '../../node/copilot/copilotCompletionSessions.js';
import { MODEL_ROUTER_MODEL_SOURCE_FORMAT } from '../../common/modelRouter.js';
import { describeCopilotModelSource, getCopilotModelSourceModels } from '../../node/copilot/copilotModelSources.js';

suite('Copilot model sources', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const definition: IByokEndpointsDefinition = {
		requiresCredential: true,
		models: [
			{ id: 'gpt-x', name: 'GPT X', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1' }, toolCalling: true, maxInputTokens: 100, reasoningEfforts: ['low', 'high'] },
			{ id: 'claude', endpoint: { type: 'anthropic', baseUrl: 'https://anthropic.example.test' }, vision: true, adaptiveThinking: true },
			{ id: 'azure', endpoint: { type: 'azure', wireApi: 'responses', baseUrl: 'https://res.openai.azure.com/openai/v1', auth: 'bearer', headers: { 'X-Org': 'acme' } } },
		],
	};
	const source: IAgentModelSource = { id: 'vscode.byok/copilotcli/customendpoint/Example', format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, definition, credential: 'key-1' };

	test('maps each model to a runtime provider that calls its endpoint with the source\'s key', () => {
		const [gpt, claude, azure] = getCopilotModelSourceModels(source);
		assert.deepStrictEqual({
			description: describeCopilotModelSource(source),
			gpt: { idIsSelectionId: gpt.id === `${gpt.runtimeProvider.name}/gpt-x`, servable: gpt.servable, provider: { ...gpt.runtimeProvider, name: undefined }, model: { ...gpt.runtimeModel, provider: undefined } },
			claude: { provider: { ...claude.runtimeProvider, name: undefined }, model: { ...claude.runtimeModel, provider: undefined } },
			azure: { ...azure.runtimeProvider, name: undefined },
		}, {
			description: { credentialResource: { resource: 'https://models.example.test/v1' } },
			gpt: {
				idIsSelectionId: true,
				servable: true,
				provider: { name: undefined, type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1', apiKey: 'key-1' },
				// Vision is unknown, so it stays unset rather than `false`.
				model: { id: 'gpt-x', provider: undefined, modelId: 'gpt-x', name: 'GPT X', maxPromptTokens: 100, capabilities: { supports: { toolCalls: true, reasoningEffort: true } } },
			},
			claude: {
				provider: { name: undefined, type: 'anthropic', baseUrl: 'https://anthropic.example.test', apiKey: 'key-1' },
				// Adaptive thinking even for an id the runtime knows with a fixed thinking budget.
				model: { id: 'claude', provider: undefined, modelId: 'claude', capabilities: { supports: { vision: true, adaptive_thinking: 'required' } } },
			},
			// A sign-in token goes in `Authorization: Bearer` instead of the provider's key header.
			azure: { name: undefined, type: 'azure', wireApi: 'responses', baseUrl: 'https://res.openai.azure.com/openai/v1', headers: { 'X-Org': 'acme' }, bearerToken: 'key-1' },
		});
	});

	test('a model whose source needs a key it doesn\'t have is not servable', () => {
		const keyless: IByokEndpointsDefinition = { requiresCredential: false, models: [definition.models[0]] };
		assert.deepStrictEqual({
			awaitingKey: getCopilotModelSourceModels({ ...source, credential: undefined }).map(model => ({ servable: model.servable, apiKey: model.runtimeProvider.apiKey })),
			keyless: getCopilotModelSourceModels({ ...source, definition: keyless, credential: undefined }).map(model => model.servable),
		}, {
			awaitingKey: [{ servable: false, apiKey: undefined }, { servable: false, apiKey: undefined }, { servable: false, apiKey: undefined }],
			keyless: [true],
		});
	});

	test('binds each model id to its registration, endpoint, and upstream model', () => {
		const ids = (candidate: IAgentModelSource) => getCopilotModelSourceModels(candidate).map(model => model.id);
		const original = ids(source);
		const moved: IByokEndpointsDefinition = { ...definition, models: [{ ...definition.models[0], endpoint: { ...definition.models[0].endpoint, baseUrl: 'https://moved.example.test/v1' } }, ...definition.models.slice(1)] };
		const renamed: IByokEndpointsDefinition = { ...definition, models: [{ ...definition.models[0], name: 'Renamed' }, ...definition.models.slice(1)] };
		assert.deepStrictEqual({
			newKey: ids({ ...source, credential: 'key-2' }),
			renamedModel: ids({ ...source, definition: renamed }),
			movedEndpoint: ids({ ...source, definition: moved }).map((id, index) => id === original[index]),
			otherRegistration: ids({ ...source, id: 'vscode.byok/copilotcli/customendpoint/Other' }).map((id, index) => id === original[index]),
		}, {
			newKey: original,
			renamedModel: original,
			movedEndpoint: [false, true, true],
			otherRegistration: [false, false, false],
		});
	});

	test('reads a model router, which takes no credential, and declines one it cannot route with', () => {
		const describe = (fileName: unknown, content: unknown) => {
			try {
				return describeCopilotModelSource({ id: 'routers/daily', format: MODEL_ROUTER_MODEL_SOURCE_FORMAT, definition: { fileName, content } });
			} catch (error) {
				return (error as Error).message;
			}
		};
		const content = 'version: 1\ndescription: Daily.\nroutes:\n  - model: a\n    when: A.\n  - model: b\n    when: B.\n';
		assert.deepStrictEqual([
			describe('daily.model-router.yaml', content),
			describe('daily.model-router.yaml', 'version: 2\n'),
			describe('daily.yaml', content),
			describe('daily.model-router.yaml', undefined),
			describe('../daily.model-router.yaml', content),
		], [
			{},
			'daily.model-router.yaml has errors: Unsupported version `2`. This version of VS Code reads version 1.',
			'The model router definition is not valid.',
			'The model router definition is not valid.',
			'The model router definition is not valid.',
		]);
		// Every client of the host reads a definition, so it carries a router file and nothing else.
		assert.throws(() => describeCopilotModelSource({ id: 'routers/daily', format: MODEL_ROUTER_MODEL_SOURCE_FORMAT, definition: { fileName: 'daily.model-router.yaml', content, notes: 'private' } }), /not valid/);
	});
});

type ModelsListRequest = Parameters<CopilotClient['rpc']['models']['list']>[0];
type ModelsListResult = Awaited<ReturnType<CopilotClient['rpc']['models']['list']>>;

suite('CopilotCompletionSessions', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const definition: IByokEndpointsDefinition = {
		requiresCredential: true,
		models: [{ id: 'gpt-x', name: 'GPT X', endpoint: { type: 'openai', wireApi: 'responses', baseUrl: 'https://models.example.test/v1' } }],
	};
	const [model] = getCopilotModelSourceModels({ id: 'vscode.byok/copilotcli/openai/Example', format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, definition, credential: 'key-1' });

	interface IRun {
		/** Events the session emits while it serves the prompt. */
		readonly events?: readonly Partial<SessionEvent>[];
		readonly error?: Error;
		/** Waits until the run is aborted. */
		readonly hang?: boolean;
		/** The model's current registrations, one per lookup, the last repeating; defaults to the model. */
		readonly registrations?: readonly (typeof model | undefined)[];
		/** Resolves the client when it completes; defaults to at once. */
		readonly clientStarted?: Promise<void>;
		/** The models the Copilot account lists with its utility models. */
		readonly accountModels?: readonly { readonly id: string; readonly utility?: boolean }[];
		/** The MCP servers the Copilot home configures, its plugins' included. */
		readonly mcpServers?: readonly string[];
		/** Whether the client restarts while the session serves the prompt, which ends its runtime. */
		readonly restartDuringRun?: boolean;
	}

	function setup(run: IRun) {
		const calls: string[] = [];
		let config: CreateSessionOptions | undefined;
		let restarted = false;
		const handlers = new Set<SessionEventHandler>();
		const sent = new DeferredPromise<void>();
		const aborted = new DeferredPromise<void>();
		const session = {
			on(handler: SessionEventHandler) {
				handlers.add(handler);
				return () => { handlers.delete(handler); };
			},
			async sendAndWait(options: MessageOptions) {
				calls.push(`send: ${options.prompt}`);
				sent.complete();
				for (const event of run.events ?? []) {
					handlers.forEach(handler => handler(event as SessionEvent));
				}
				if (run.restartDuringRun) {
					restarted = true;
					throw new Error('Connection closed');
				}
				if (run.hang) {
					await aborted.p;
					throw new Error('The requested run was aborted before completion.');
				}
				if (run.error) {
					throw run.error;
				}
				return { data: { content: 'reply' } } as AssistantMessageEvent;
			},
			async abort() {
				calls.push('abort');
				aborted.complete();
			},
			async disconnect() {
				if (restarted) {
					throw new Error('Connection closed');
				}
				calls.push('disconnect');
			},
		};
		const client = {
			async createSession(options: CreateSessionOptions) {
				config = options;
				calls.push('create');
				return session;
			},
			async deleteSession(sessionId: string) {
				if (restarted) {
					throw new Error('Connection closed');
				}
				calls.push(`delete ${sessionId === config?.sessionId ? 'the session' : sessionId}`);
			},
			rpc: {
				models: {
					async list(request: ModelsListRequest) {
						calls.push(`list ${request.gitHubToken ?? 'the client account'}${request.includeUtilityModels ? ' with utility models' : ''}`);
						return { models: (run.accountModels ?? []) as ModelsListResult['models'] };
					},
				},
				mcp: {
					async discover() {
						return { servers: (run.mcpServers ?? []).map(name => ({ name, source: 'plugin' as const, enabled: true })) };
					},
				},
			},
		};
		const registrations = [...run.registrations ?? [model]];
		const resolveModel = (id: string) => {
			const registration = registrations.length > 1 ? registrations.shift() : registrations[0];
			return registration?.id === id ? registration : undefined;
		};
		const replacement = {
			...client,
			async deleteSession(sessionId: string) {
				calls.push(`delete ${sessionId === config?.sessionId ? 'the session' : sessionId} with the replacement client`);
			},
		};
		const completions = disposables.add(new CopilotCompletionSessions(async () => { await run.clientStarted; return restarted ? replacement : client; }, resolveModel, '/copilot-home', new NullLogService()));
		const settled = Event.toPromise(completions.onDidSettle);
		return { completions, calls, settled, sent: sent.p, config: () => config };
	}

	test('runs a completion in a session that can only call the model, hidden until it is deleted', async () => {
		// The Copilot home's MCP servers, a plugin's included, would hold back the first turn until they loaded.
		const { completions, calls, settled, config } = setup({ mcpServers: ['plugin-server'], events: [{ type: 'assistant.usage', data: { model: 'gpt-x', inputTokens: 20, outputTokens: 5, reasoningTokens: 2 } } as Partial<SessionEvent>] });
		const result = await completions.completeWithModelSource(model.id, { system: 'rules', prompt: 'request', maxOutputTokens: 32 }, new CancellationTokenSource().token, () => calls.push('rejected'));
		const { sessionId, ...options } = config()!;
		const hiddenWhileAlive = completions.isCompletionSession(sessionId!) && completions.usesModel(new Set([model.id]));
		await settled;
		assert.deepStrictEqual({ result, options, hiddenWhileAlive, calls, hiddenAfterDeletion: completions.isCompletionSession(sessionId!) }, {
			result: { text: 'reply', usage: { inputTokens: 20, outputTokens: 5, reasoningTokens: 2 } },
			options: {
				clientName: AGENT_HOST_COPILOT_CLIENT_NAME,
				configDirectory: '/copilot-home',
				model: model.id,
				inference: {
					providers: [model.runtimeProvider],
					models: [{ ...model.runtimeModel, maxOutputTokens: 32 }],
					// As in a chat on the model: VS Code's BYOK providers don't ask for reasoning summaries.
					reasoningSummary: 'none',
				},
				systemMessage: { mode: 'replace', content: 'rules' },
				events: { streaming: true },
				enableConfigDiscovery: false,
				state: { enableCrossSessionStore: false, infiniteSessions: { enabled: false }, memory: { enabled: false } },
				github: { capi: { enabled: false }, telemetryEnabled: false },
				tools: { availableTools: [] },
				skills: { enabled: false },
				instructions: { skipCustomInstructions: true },
				mcp: { disabledServers: ['github-mcp-server', 'plugin-server'] },
				hooks: { enableHostHooks: false, enableRepositoryHooks: false },
				extensions: { enabled: false },
				canvases: { requestRenderer: false },
				git: { enableHostGitOperations: false },
				experiments: { flags: { TGREP: false } },
			},
			hiddenWhileAlive: true,
			calls: ['create', 'send: request', 'disconnect', 'delete the session'],
			hiddenAfterDeletion: false,
		});
	});

	test('reports a credential rejection only when the source\'s endpoint rejected it', async () => {
		const outcomes: Record<string, unknown> = {};
		const cases: Record<string, { readonly errorType: string; readonly statusCode: number; readonly message: string; readonly serviceRequestId?: string }> = {
			endpoint: { errorType: 'authentication', statusCode: 401, message: 'Unauthorized' },
			// Copilot's own errors carry its request IDs.
			copilot: { errorType: 'authentication', statusCode: 401, message: 'Unauthorized', serviceRequestId: 'request-1' },
			rateLimited: { errorType: 'rate_limit', statusCode: 429, message: 'Too many requests' },
		};
		for (const [name, data] of Object.entries(cases)) {
			const { completions, calls, settled } = setup({ events: [{ type: 'session.error', data } as Partial<SessionEvent>], error: new Error('failed') });
			const error = await completions.completeWithModelSource(model.id, { system: '', prompt: 'request' }, new CancellationTokenSource().token, () => calls.push('rejected')).then(() => undefined, err => err.message);
			await settled;
			outcomes[name] = { error, calls };
		}
		assert.deepStrictEqual(outcomes, {
			endpoint: { error: 'failed', calls: ['create', 'send: request', 'rejected', 'disconnect', 'delete the session'] },
			copilot: { error: 'failed', calls: ['create', 'send: request', 'disconnect', 'delete the session'] },
			rateLimited: { error: 'failed', calls: ['create', 'send: request', 'disconnect', 'delete the session'] },
		});
	});

	test('cancellation aborts the run and still deletes its session', async () => {
		const { completions, calls, settled, sent } = setup({ hang: true });
		const cts = new CancellationTokenSource();
		const completion = completions.completeWithModelSource(model.id, { system: '', prompt: 'request' }, cts.token, () => calls.push('rejected')).then(() => 'completed', err => err.name);
		await sent;
		cts.cancel();
		const outcome = await completion;
		await settled;
		cts.dispose();
		assert.deepStrictEqual({ outcome, calls }, {
			outcome: 'Canceled',
			calls: ['create', 'send: request', 'abort', 'disconnect', 'delete the session'],
		});
	});

	test('a client restart ends a running completion, whose session is deleted with the client that replaced it', async () => {
		const { completions, calls, settled, config } = setup({ restartDuringRun: true });
		const error = await completions.completeWithModelSource(model.id, { system: '', prompt: 'request' }, new CancellationTokenSource().token, () => calls.push('rejected')).then(() => undefined, err => err.message);
		const sessionId = config()!.sessionId!;
		const hiddenUntilDeleted = completions.isCompletionSession(sessionId);
		await settled;
		assert.deepStrictEqual({ error, calls, hiddenUntilDeleted, hiddenAfterDeletion: completions.isCompletionSession(sessionId) }, {
			error: 'Connection closed',
			calls: ['create', 'send: request', 'delete the session with the replacement client'],
			hiddenUntilDeleted: true,
			hiddenAfterDeletion: false,
		});
	});

	test('counts as running while the client starts, and sends nothing once its source withdrew or replaced the model', async () => {
		const [replaced] = getCopilotModelSourceModels({ id: 'vscode.byok/copilotcli/openai/Example', format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, definition, credential: 'key-2' });
		const cases: Record<string, readonly (typeof model | undefined)[]> = {
			withdrawnWhileClientStarts: [undefined],
			withdrawnWhileSessionIsCreated: [model, undefined],
			keyReplacedWhileSessionIsCreated: [model, replaced],
		};
		const outcomes: Record<string, unknown> = {};
		for (const [name, registrations] of Object.entries(cases)) {
			const clientStarted = new DeferredPromise<void>();
			const { completions, calls, settled } = setup({ registrations, clientStarted: clientStarted.p });
			const completion = completions.completeWithModelSource(model.id, { system: '', prompt: 'request' }, new CancellationTokenSource().token, () => calls.push('rejected'));
			const runningWhileClientStarts = completions.usesModel(new Set([model.id]));
			clientStarted.complete();
			const error = await completion.then(() => undefined, err => err.code);
			await settled;
			outcomes[name] = { runningWhileClientStarts, error, calls };
		}
		assert.deepStrictEqual(outcomes, {
			withdrawnWhileClientStarts: { runningWhileClientStarts: true, error: 'modelSourceUnavailable', calls: [] },
			withdrawnWhileSessionIsCreated: { runningWhileClientStarts: true, error: 'modelSourceUnavailable', calls: ['create', 'disconnect', 'delete the session'] },
			keyReplacedWhileSessionIsCreated: { runningWhileClientStarts: true, error: 'modelSourceUnavailable', calls: ['create', 'disconnect', 'delete the session'] },
		});
	});

	test('sends no output cap to a Chat Completions model, as in its chats', async () => {
		const [chatCompletions] = getCopilotModelSourceModels({ id: 'vscode.byok/copilotcli/customendpoint/Example', format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, definition: { requiresCredential: true, models: [{ id: 'o-reasoning', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1' }, maxOutputTokens: 4096 }] }, credential: 'key-1' });
		const { completions, settled, config } = setup({ registrations: [chatCompletions] });
		await completions.completeWithModelSource(chatCompletions.id, { system: '', prompt: 'request', maxOutputTokens: 32 }, new CancellationTokenSource().token, () => { });
		await settled;
		assert.deepStrictEqual(config()!.inference, { providers: [chatCompletions.runtimeProvider], models: [chatCompletions.runtimeModel] });
	});

	const accountModels = [{ id: 'gpt-5.6-sol' }, { id: 'gpt-4o-mini', utility: true }, { id: 'gpt-5.4-nano', utility: true }];

	test('runs a utility completion on the account\'s first utility model, with the caller\'s account, and remembers the model', async () => {
		const usage = { type: 'assistant.usage', data: { model: 'gpt-4o-mini', responseModel: 'gpt-4o-mini-2024-07-18', finishReason: 'stop', serviceRequestId: 'service-1', providerCallId: 'github-1', inputTokens: 20, outputTokens: 5, cacheReadTokens: 4 } } as Partial<SessionEvent>;
		const { completions, calls, settled, config } = setup({ accountModels, mcpServers: ['docs'], events: [usage] });
		const result = await completions.completeWithUtilityModel('gh-token', { system: 'rules', prompt: 'request', maxOutputTokens: 32 }, new CancellationTokenSource().token);
		const { sessionId, ...options } = config()!;
		const hiddenWhileAlive = completions.isCompletionSession(sessionId!) && !completions.usesModel(new Set(['gpt-4o-mini']));
		await settled;
		const settledAgain = Event.toPromise(completions.onDidSettle);
		await completions.completeWithUtilityModel('gh-token', { system: 'rules', prompt: 'again' }, new CancellationTokenSource().token);
		await settledAgain;
		assert.deepStrictEqual({ result, options, hiddenWhileAlive, calls }, {
			result: { text: 'reply', model: 'gpt-4o-mini', modelInvoked: 'gpt-4o-mini-2024-07-18', finishReason: 'stop', serviceRequestId: 'service-1', gitHubRequestId: 'github-1', usage: { inputTokens: 20, outputTokens: 5, reasoningTokens: undefined, cacheReadTokens: 4 } },
			options: {
				clientName: AGENT_HOST_COPILOT_CLIENT_NAME,
				configDirectory: '/copilot-home',
				// No output cap: the runtime has none for Copilot models.
				model: 'gpt-4o-mini',
				systemMessage: { mode: 'replace', content: 'rules' },
				events: { streaming: true },
				enableConfigDiscovery: false,
				state: { enableCrossSessionStore: false, infiniteSessions: { enabled: false }, memory: { enabled: false } },
				github: { token: 'gh-token', telemetryEnabled: false },
				tools: { availableTools: [] },
				skills: { enabled: false },
				instructions: { skipCustomInstructions: true },
				mcp: { disabledServers: ['github-mcp-server', 'docs'] },
				hooks: { enableHostHooks: false, enableRepositoryHooks: false },
				extensions: { enabled: false },
				canvases: { requestRenderer: false },
				git: { enableHostGitOperations: false },
				experiments: { flags: { TGREP: false } },
			},
			hiddenWhileAlive: true,
			calls: ['list gh-token with utility models', 'create', 'send: request', 'disconnect', 'delete the session', 'create', 'send: again', 'disconnect', 'delete the session'],
		});
	});

	test('runs a utility completion with the client\'s own account', async () => {
		const { completions, calls, settled, config } = setup({ accountModels });
		await completions.completeWithUtilityModel(undefined, { system: '', prompt: 'request' }, new CancellationTokenSource().token);
		await settled;
		assert.deepStrictEqual({ github: config()!.github, calls }, {
			github: { telemetryEnabled: false },
			calls: ['list the client account with utility models', 'create', 'send: request', 'disconnect', 'delete the session'],
		});
	});

	test('fails without a session when the account lists no utility model, and looks again next time', async () => {
		const { completions, calls } = setup({ accountModels: [{ id: 'gpt-5.6-sol' }] });
		const errors: unknown[] = [];
		for (let i = 0; i < 2; i++) {
			errors.push(await completions.completeWithUtilityModel('gh-token', { system: '', prompt: 'request' }, new CancellationTokenSource().token).then(() => undefined, err => err.code));
		}
		assert.deepStrictEqual({ errors, calls }, {
			errors: ['utilityModelUnavailable', 'utilityModelUnavailable'],
			calls: ['list gh-token with utility models', 'list gh-token with utility models'],
		});
	});

	test('reports a failed utility request with its status and request IDs, and looks the model up again', async () => {
		const failure = { type: 'session.error', data: { errorType: 'authorization', statusCode: 403, message: 'Forbidden', serviceRequestId: 'service-1', providerCallId: 'github-1' } } as Partial<SessionEvent>;
		const { completions, calls, settled } = setup({ accountModels, events: [failure], error: new Error('failed') });
		const error = await completions.completeWithUtilityModel('gh-token', { system: '', prompt: 'request' }, new CancellationTokenSource().token).then(() => undefined, err => err);
		await settled;
		const settledAgain = Event.toPromise(completions.onDidSettle);
		await completions.completeWithUtilityModel('gh-token', { system: '', prompt: 'request' }, new CancellationTokenSource().token).catch(() => { });
		await settledAgain;
		assert.deepStrictEqual({
			error: error instanceof AgentCompletionRequestError ? { message: error.message, model: error.model, statusCode: error.statusCode, serviceRequestId: error.serviceRequestId, gitHubRequestId: error.gitHubRequestId } : error,
			lookups: calls.filter(call => call.startsWith('list')).length,
		}, {
			error: { message: 'Forbidden', model: 'gpt-4o-mini', statusCode: 403, serviceRequestId: 'service-1', gitHubRequestId: 'github-1' },
			lookups: 2,
		});
	});
});
