/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AssistantMessageEvent, CopilotClient, CopilotSession, CreateSessionOptions, MessageOptions, SessionEvent } from '@microsoft/copilot-sdk';
import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { equals } from '../../../../base/common/objects.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentCompletionRequestError, AgentModelSourceUnavailableError, AgentUtilityModelUnavailableError, type AgentModelResponseOutputAction, type IAgentCompletionRequest, type IAgentCompletionResult, type IAgentModelResponseRequest, type IAgentUtilityModelCompletionResult } from '../../common/agent.js';
import type { ModelResponseCompletedLifecycleState } from '../../common/state/sessionState.js';
import type { ToolDefinition } from '../../common/state/protocol/channels-session/state.js';
import type { ModelSelection } from '../../common/state/protocol/channels-root/state.js';
import { AGENT_HOST_COPILOT_CLIENT_NAME } from './copilotManagedSettings.js';
import { CopilotModelResponseStream, getOfferedModelResponseTools, toCopilotModelResponseConversation, toModelResponseToolDefinitions } from './copilotModelResponses.js';
import { omitsReasoningSummary, type ICopilotModelSourceModel } from './copilotModelSources.js';
import { getCopilotReasoningEffort } from './copilotSessionLauncher.js';

/** What a completion uses of a runtime session. */
interface ICompletionSession extends Pick<CopilotSession, 'on' | 'abort' | 'disconnect'> {
	sendAndWait(options: MessageOptions, timeout?: number): Promise<AssistantMessageEvent | undefined>;
	readonly rpc: {
		readonly history: Pick<CopilotSession['rpc']['history'], 'importConversation'>;
		readonly sendMessages: CopilotSession['rpc']['sendMessages'];
	};
}

/** What a completion uses of the runtime client. */
interface ICompletionClient {
	createSession(config: CreateSessionOptions): Promise<ICompletionSession>;
	deleteSession(sessionId: string): Promise<void>;
	readonly rpc: {
		readonly models: Pick<CopilotClient['rpc']['models'], 'list'>;
		readonly mcp: Pick<CopilotClient['rpc']['mcp'], 'discover'>;
	};
}

type UsageEventData = Extract<SessionEvent, { readonly type: 'assistant.usage' }>['data'];
type ErrorEventData = Extract<SessionEvent, { readonly type: 'session.error' }>['data'];

/** Longest a completion waits for its response, unless its caller cancels it sooner. */
const COMPLETION_TIMEOUT_MS = 5 * 60_000;

/** How many accounts' utility models are remembered per client. */
const UTILITY_MODEL_CACHE_SIZE = 8;

interface IRunningCompletion {
	readonly sessionId: string;
	/** The model source's model the completion runs on; unset on a Copilot utility model. */
	readonly modelSourceModel?: string;
}

interface ICompletionSessionStart<T> {
	/** Creates the completion's session on `client`. */
	createSession(client: ICompletionClient, sessionId: string): Promise<ICompletionSession>;
	/** Checks that the session can still be used, after it was created. */
	didCreateSession?(): void;
	/** Runs the completion's turn in the session. */
	send(session: ICompletionSession): Promise<T>;
	/** Receives the main agent's events of the session. */
	onEvent(event: SessionEvent): void;
	/** Runs once the prompt's run ended, before the session is deleted. */
	didSend?(): void;
}

/**
 * Runs tool-free completions outside any chat, each in a short-lived runtime
 * session with a replaced system prompt and nothing else loaded: no tools and
 * no customizations. The session is deleted once its response arrives.
 *
 * A completion runs either on a registered model source's model, with only
 * that model's provider and no Copilot models, or on the Copilot account's
 * preferred utility model, whose requests the runtime sends as background work.
 */
export class CopilotCompletionSessions extends Disposable {

	/** Completions whose session isn't deleted yet. */
	private readonly _running = new Set<IRunningCompletion>();

	/** Each client's preferred utility model per account, keyed by the account's GitHub token, or '' for the client's own. */
	private readonly _utilityModels = new WeakMap<ICompletionClient, LRUCache<string, Promise<string | undefined>>>();

	private readonly _onDidSettle = this._register(new Emitter<void>());
	/** Fires when a completion's session has been deleted. */
	readonly onDidSettle = this._onDidSettle.event;

	/**
	 * @param _resolveModel The current registration of a model source's model, while its source can serve it: a
	 * completion re-reads it so it never sends a credential its source no longer has.
	 */
	constructor(
		private readonly _getClient: () => Promise<ICompletionClient>,
		private readonly _resolveModel: (id: string) => ICopilotModelSourceModel | undefined,
		private readonly _configDirectory: string,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	/** Whether `sessionId` is a completion's session, which no chat owns. */
	isCompletionSession(sessionId: string): boolean {
		return [...this._running].some(completion => completion.sessionId === sessionId);
	}

	/** Whether a completion that isn't finished uses one of the model sources' `models`. */
	usesModel(models: ReadonlySet<string>): boolean {
		return [...this._running].some(completion => completion.modelSourceModel !== undefined && models.has(completion.modelSourceModel));
	}

	/**
	 * Runs `request` on the model source's model `modelId`. Calls `onCredentialRejected` when the model's endpoint
	 * rejected the source's credential.
	 *
	 * @throws {@link AgentModelSourceUnavailableError} when the model's source withdrew it, or replaced its
	 * registration, before the prompt was sent.
	 */
	async completeWithModelSource(modelId: string, request: IAgentCompletionRequest, token: CancellationToken, onCredentialRejected: () => void): Promise<IAgentCompletionResult> {
		let model: ICopilotModelSourceModel | undefined;
		let rejected = false;
		let usage: IAgentCompletionResult['usage'];
		const response = await this._run({ sessionId: generateUuid(), modelSourceModel: modelId }, token, {
			createSession: (client, sessionId) => {
				model = this._currentModel(modelId);
				return this._createSession(client, getModelSourceSessionConfig(sessionId, model, request, this._configDirectory));
			},
			// The source may have withdrawn the model or replaced its credential while the session was created.
			didCreateSession: () => {
				if (!equals(this._currentModel(modelId).runtimeProvider, model?.runtimeProvider)) {
					throw this._unavailable(modelId);
				}
			},
			send: session => session.sendAndWait({ prompt: request.prompt }, COMPLETION_TIMEOUT_MS),
			onEvent: event => {
				if (event.type === 'session.error') {
					const { errorType, statusCode, serviceRequestId, providerCallId } = event.data;
					// Copilot's errors carry its request IDs; the source's endpoint answers without them.
					rejected ||= (errorType === 'authentication' || errorType === 'authorization') && statusCode === 401 && !serviceRequestId && !providerCallId;
				} else if (event.type === 'assistant.usage') {
					usage = { inputTokens: event.data.inputTokens, outputTokens: event.data.outputTokens, reasoningTokens: event.data.reasoningTokens };
				}
			},
			didSend: () => {
				if (rejected) {
					onCredentialRejected();
				}
			},
		});
		return { text: response?.data.content ?? '', ...(usage ? { usage } : {}) };
	}

	/**
	 * Runs `request` on the first utility model the Copilot account lists, with `githubToken`, or the client's own
	 * account when `undefined`.
	 *
	 * @throws {@link AgentUtilityModelUnavailableError} when the account lists no utility model.
	 * @throws {@link AgentCompletionRequestError} when the utility model's session or request fails.
	 */
	async completeWithUtilityModel(githubToken: string | undefined, request: IAgentCompletionRequest, token: CancellationToken): Promise<IAgentUtilityModelCompletionResult> {
		const state: { client?: ICompletionClient; model?: string; usage?: UsageEventData; error?: ErrorEventData } = {};
		try {
			const response = await this._run({ sessionId: generateUuid() }, token, {
				createSession: async (client, sessionId) => {
					state.client = client;
					const model = state.model = await raceCancellationError(this._getUtilityModel(client, githubToken), token);
					if (!model) {
						throw new AgentUtilityModelUnavailableError(localize('copilot.noUtilityModel', "The Copilot account has no utility model."));
					}
					return this._createSession(client, getUtilityModelSessionConfig(sessionId, model, githubToken, request, this._configDirectory));
				},
				send: session => session.sendAndWait({ prompt: request.prompt }, COMPLETION_TIMEOUT_MS),
				onEvent: event => {
					if (event.type === 'session.error') {
						state.error = event.data;
					} else if (event.type === 'assistant.usage') {
						state.usage = event.data;
					}
				},
			});
			const { model, usage, error } = state;
			if (!model || (!response && error)) {
				throw new Error(error?.message ?? 'The utility model returned no response');
			}
			return {
				text: response?.data.content ?? '',
				model,
				...(usage ? {
					modelInvoked: usage.responseModel ?? usage.model,
					finishReason: usage.finishReason,
					serviceRequestId: usage.serviceRequestId,
					gitHubRequestId: usage.providerCallId,
					usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, reasoningTokens: usage.reasoningTokens, cacheReadTokens: usage.cacheReadTokens },
				} : {}),
			};
		} catch (err) {
			const { client, model, error } = state;
			if (!model || isCancellationError(err)) {
				throw err;
			}
			// The account may no longer offer the model; look it up again next time.
			if (client) {
				this._utilityModels.get(client)?.delete(githubToken ?? '');
			}
			throw new AgentCompletionRequestError(error?.message ?? (err instanceof Error ? err.message : String(err)), model, error?.statusCode, error?.serviceRequestId, error?.providerCallId);
		}
	}

	/**
	 * Runs one model call on the Copilot model `request.model.id` outside any chat (AHP `createModelResponse`), with
	 * `githubToken`'s account, or the client's own when `undefined`. The conversation is imported into a short-lived
	 * session that offers only the request's tools, without handlers, and one turn runs over it: exactly one model
	 * call. When the model calls tools, the calls are returned and the run is aborted before the runtime asks for
	 * their results.
	 *
	 * @throws {@link AgentModelResponseInvalidError} when the runtime can't take the conversation.
	 * @throws {@link AgentModelResponseError} when the model fails or calls a tool it wasn't offered.
	 */
	async runModelResponse(githubToken: string | undefined, request: IAgentModelResponseRequest, onAction: (action: AgentModelResponseOutputAction) => void, token: CancellationToken): Promise<ModelResponseCompletedLifecycleState> {
		const started = Date.now();
		const timing: Record<string, number> = {};
		const mark = (phase: string) => timing[phase] ??= Date.now() - started;
		const conversation = toCopilotModelResponseConversation(request.messages);
		const tools = getOfferedModelResponseTools(request.tools, request.toolMode);
		const stream = new CopilotModelResponseStream(new Set(tools.map(tool => tool.name)), action => {
			mark('firstOutput');
			onAction(action);
		});
		try {
			await this._run({ sessionId: generateUuid() }, token, {
				createSession: async (client, sessionId) => {
					const session = await this._createSession(client, getModelResponseSessionConfig(sessionId, request.model, githubToken, conversation.system, tools, this._configDirectory));
					mark('session');
					return session;
				},
				onEvent: event => {
					if (event.type === 'assistant.turn_start') {
						mark('turnStart');
					}
					stream.handle(event);
				},
				send: async session => {
					await session.rpc.history.importConversation({ events: conversation.events });
					mark('imported');
					// Cancellation while importing has already ended the run: send no model call after it.
					if (token.isCancellationRequested) {
						throw new CancellationError();
					}
					stream.arm();
					// The runtime waits for the results of external tool calls: stop the turn once the model asked for them.
					void stream.toolCallsRequested.then(() => session.abort()).catch(error => this._logService.trace(`[Copilot] Failed to stop a model response at its tool calls: ${error instanceof Error ? error.message : String(error)}`));
					try {
						await session.rpc.sendMessages({ messages: [], wait: true });
					} catch (error) {
						// Aborting at the tool calls ends the turn as interrupted, which isn't a failure here.
						if (!stream.hasToolCalls) {
							// The runtime's error event says what failed, such as a rate limit; the rejection doesn't.
							throw stream.failure ?? error;
						}
					}
				},
			});
		} finally {
			mark('done');
			this._logService.trace(`[Copilot] Model response on ${request.model.id}, ms since start: ${Object.entries(timing).map(([phase, ms]) => `${phase}=${ms}`).join(' ')}`);
		}
		return stream.complete();
	}

	/**
	 * Creates a completion's session without any of the MCP servers the Copilot home configures, its plugins'
	 * included: a completion offers the model no tools, and the runtime holds back the first turn until every
	 * server it starts has loaded, which takes seconds with stdio servers.
	 */
	private async _createSession(client: ICompletionClient, config: CreateSessionOptions): Promise<ICompletionSession> {
		const { servers } = await client.rpc.mcp.discover({ includeEffectiveSource: false });
		const disabledServers = [...new Set([...config.mcp?.disabledServers ?? [], ...servers.map(server => server.name)])];
		return client.createSession({ ...config, mcp: { ...config.mcp, disabledServers } });
	}

	/** The first utility model the account lists, remembered until a completion on it fails. */
	private _getUtilityModel(client: ICompletionClient, githubToken: string | undefined): Promise<string | undefined> {
		let models = this._utilityModels.get(client);
		if (!models) {
			models = new LRUCache(UTILITY_MODEL_CACHE_SIZE);
			this._utilityModels.set(client, models);
		}
		const key = githubToken ?? '';
		const cached = models.get(key);
		if (cached) {
			return cached;
		}
		const lookup = client.rpc.models.list({ ...(githubToken !== undefined ? { gitHubToken: githubToken } : {}), includeUtilityModels: true })
			.then(({ models }) => getPreferredUtilityModelId(models));
		models.set(key, lookup);
		// Only a found model is remembered: the account may get one later.
		const forget = () => {
			if (models.get(key) === lookup) {
				models.delete(key);
			}
		};
		lookup.then(id => {
			if (!id) {
				forget();
			}
		}, forget);
		return lookup;
	}

	/** Runs a completion's session, from acquiring the client until the session is deleted. */
	private async _run<T>(completion: IRunningCompletion, token: CancellationToken, start: ICompletionSessionStart<T>): Promise<T> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		// Running from the start: the session is hidden from the agent's chats before it exists, and a model
		// source isn't removed while the client starts.
		this._running.add(completion);
		let client: ICompletionClient | undefined;
		let session: ICompletionSession | undefined;
		const store = new DisposableStore();
		try {
			client = await raceCancellationError(this._getClient(), token);
			session = await start.createSession(client, completion.sessionId);
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			start.didCreateSession?.();
			const created = session;
			store.add(toDisposable(created.on(event => {
				if (!event.agentId) {
					start.onEvent(event);
				}
			})));
			store.add(token.onCancellationRequested(() => {
				created.abort().catch(error => this._logService.trace(`[Copilot] Failed to abort a completion: ${error instanceof Error ? error.message : String(error)}`));
			}));
			try {
				return await raceCancellationError(start.send(created), token);
			} finally {
				start.didSend?.();
			}
		} finally {
			store.dispose();
			this._release(client, completion, session);
		}
	}

	private _currentModel(modelId: string): ICopilotModelSourceModel {
		const model = this._resolveModel(modelId);
		if (!model) {
			throw this._unavailable(modelId);
		}
		return model;
	}

	private _unavailable(modelId: string): AgentModelSourceUnavailableError {
		return new AgentModelSourceUnavailableError(localize('copilot.modelSourceCompletionWithdrawn', "The model {0} is no longer available.", modelId));
	}

	/**
	 * Deletes a completion's session without delaying its response. A client restart ends a running completion, so
	 * its session is then deleted with the client that replaced it; until then it stays hidden from the agent's chats.
	 */
	private _release(client: ICompletionClient | undefined, completion: IRunningCompletion, session: ICompletionSession | undefined): void {
		void (async () => {
			if (!client || !session) {
				return;
			}
			try {
				await session.disconnect();
				await client.deleteSession(completion.sessionId);
			} catch (error) {
				const current = await this._getClient();
				if (current === client) {
					throw error;
				}
				await current.deleteSession(completion.sessionId);
			}
		})().catch(error => {
			this._logService.warn(`[Copilot] Failed to delete a completion's session: ${error instanceof Error ? error.message : String(error)}`);
		}).finally(() => {
			this._running.delete(completion);
			this._onDidSettle.fire();
		});
	}
}

/**
 * The utility model the host's own utility completions run on, from an account's model listing with its utility
 * models: the first one it lists.
 */
export function getPreferredUtilityModelId(models: readonly { readonly id: string; readonly utility?: boolean }[]): string | undefined {
	return models.find(candidate => candidate.utility)?.id;
}

/** What every completion session loads: like the account service's login session, nothing beyond its prompt. */
function getBaseSessionConfig(sessionId: string, request: IAgentCompletionRequest, configDirectory: string): CreateSessionOptions {
	return {
		sessionId,
		clientName: AGENT_HOST_COPILOT_CLIENT_NAME,
		configDirectory,
		systemMessage: { mode: 'replace', content: request.system },
		// As in a chat: the endpoint streams its response.
		events: { streaming: true },
		enableConfigDiscovery: false,
		state: {
			enableCrossSessionStore: false,
			infiniteSessions: { enabled: false },
			memory: { enabled: false },
		},
		tools: {
			availableTools: [],
		},
		skills: {
			enabled: false,
		},
		instructions: {
			skipCustomInstructions: true,
		},
		mcp: {
			disabledServers: ['github-mcp-server'],
		},
		// Hooks run commands on every call and can add to the prompt. A completion has no repository of its own:
		// any repository hooks would come from the runtime's working directory.
		hooks: {
			enableHostHooks: false,
			enableRepositoryHooks: false,
		},
		extensions: {
			enabled: false,
		},
		canvases: {
			requestRenderer: false,
		},
		git: {
			enableHostGitOperations: false,
		},
		experiments: {
			flags: { TGREP: false },
		},
	};
}

/**
 * A session that can only call `model`, at its source's endpoint with its credential, as the session launcher
 * registers it, with no Copilot models.
 */
function getModelSourceSessionConfig(sessionId: string, model: ICopilotModelSourceModel, request: IAgentCompletionRequest, configDirectory: string): CreateSessionOptions {
	const providers = [model.runtimeProvider];
	// On Chat Completions the runtime sends the cap as `max_tokens`, which reasoning models reject, so a model
	// source's Chat Completions model gets none there, as in its chats.
	const chatCompletions = (model.runtimeProvider.type === 'openai' || model.runtimeProvider.type === 'azure') && model.runtimeProvider.wireApi !== 'responses';
	const models = [request.maxOutputTokens !== undefined && !chatCompletions ? { ...model.runtimeModel, maxOutputTokens: request.maxOutputTokens } : model.runtimeModel];
	return {
		...getBaseSessionConfig(sessionId, request, configDirectory),
		model: model.id,
		inference: {
			providers,
			models,
			...(omitsReasoningSummary(model.id, { providers, models }) ? { reasoningSummary: 'none' as const } : {}),
		},
		github: {
			capi: { enabled: false },
			telemetryEnabled: false,
		},
	};
}

/**
 * A session on the Copilot utility model `model`, with `githubToken`'s account. The runtime has no output cap for
 * Copilot models, so `request.maxOutputTokens` doesn't apply.
 */
function getUtilityModelSessionConfig(sessionId: string, model: string, githubToken: string | undefined, request: IAgentCompletionRequest, configDirectory: string): CreateSessionOptions {
	return {
		...getBaseSessionConfig(sessionId, request, configDirectory),
		model,
		github: {
			...(githubToken !== undefined ? { token: githubToken } : {}),
			telemetryEnabled: false,
		},
	};
}

/**
 * A session for a model response on the Copilot model `model`, with its thinking level and `githubToken`'s account:
 * the system messages replace the system prompt, and the request's tools are the only tools. The runtime has no
 * output cap for Copilot models, nor a per-request tool choice or temperature.
 */
function getModelResponseSessionConfig(sessionId: string, model: ModelSelection, githubToken: string | undefined, system: string, tools: readonly ToolDefinition[], configDirectory: string): CreateSessionOptions {
	const reasoningEffort = getCopilotReasoningEffort(model);
	return {
		...getBaseSessionConfig(sessionId, { system, prompt: '' }, configDirectory),
		model: model.id,
		...(reasoningEffort ? { inference: { reasoningEffort } } : {}),
		github: {
			...(githubToken !== undefined ? { token: githubToken } : {}),
			telemetryEnabled: false,
		},
		tools: {
			definitions: toModelResponseToolDefinitions(tools),
			availableTools: tools.map(tool => tool.name),
		},
	};
}
