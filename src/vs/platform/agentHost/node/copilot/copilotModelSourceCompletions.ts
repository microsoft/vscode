/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AssistantMessageEvent, CopilotSession, CreateSessionOptions, MessageOptions } from '@microsoft/copilot-sdk';
import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentModelSourceUnavailableError, type IAgentModelSourceCompletionRequest, type IAgentModelSourceCompletionResult } from '../../common/agent.js';
import { AGENT_HOST_COPILOT_CLIENT_NAME } from './copilotManagedSettings.js';
import { omitsReasoningSummary, type ICopilotModelSourceModel } from './copilotModelSources.js';

/** What a completion uses of a runtime session. */
interface ICompletionSession extends Pick<CopilotSession, 'on' | 'abort' | 'disconnect'> {
	sendAndWait(options: MessageOptions, timeout?: number): Promise<AssistantMessageEvent | undefined>;
}

/** What a completion uses of the runtime client. */
interface ICompletionClient {
	createSession(config: CreateSessionOptions): Promise<ICompletionSession>;
	deleteSession(sessionId: string): Promise<void>;
}

/** Longest a completion waits for its response, unless its caller cancels it sooner. */
const COMPLETION_TIMEOUT_MS = 5 * 60_000;

interface IRunningCompletion {
	readonly sessionId: string;
	readonly model: string;
}

/**
 * Runs completions on registered model sources' models outside any chat, each in a
 * short-lived runtime session with only that model's provider: no tools, no
 * customizations, no Copilot models, and a replaced system prompt. The session is
 * deleted once its response arrives.
 */
export class CopilotModelSourceCompletions extends Disposable {

	/** Completions whose session isn't deleted yet. */
	private readonly _running = new Set<IRunningCompletion>();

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

	/** Whether a completion's session isn't deleted yet. */
	get isBusy(): boolean {
		return this._running.size > 0;
	}

	/** Whether `sessionId` is a completion's session, which no chat owns. */
	isCompletionSession(sessionId: string): boolean {
		return [...this._running].some(completion => completion.sessionId === sessionId);
	}

	/** Whether a completion that isn't finished uses one of `models`. */
	usesModel(models: ReadonlySet<string>): boolean {
		return [...this._running].some(completion => models.has(completion.model));
	}

	/**
	 * Runs `request` on the model source's model `modelId`. Calls `onCredentialRejected` when the model's endpoint
	 * rejected the source's credential.
	 *
	 * @throws {@link AgentModelSourceUnavailableError} when the model's source withdrew it, or replaced its
	 * registration, before the prompt was sent.
	 */
	async complete(modelId: string, request: IAgentModelSourceCompletionRequest, token: CancellationToken, onCredentialRejected: () => void): Promise<IAgentModelSourceCompletionResult> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		// Running from the start: the session is hidden from the agent's chats before it exists, and the source
		// isn't removed while the client starts.
		const completion: IRunningCompletion = { sessionId: generateUuid(), model: modelId };
		this._running.add(completion);
		let client: ICompletionClient | undefined;
		let session: ICompletionSession | undefined;
		const store = new DisposableStore();
		try {
			client = await raceCancellationError(this._getClient(), token);
			const model = this._currentModel(modelId);
			session = await client.createSession(getCompletionSessionConfig(completion.sessionId, model, request, this._configDirectory));
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			// The source may have withdrawn the model or replaced its credential while the session was created.
			if (!equals(this._currentModel(modelId).runtimeProvider, model.runtimeProvider)) {
				throw this._unavailable(modelId);
			}
			const created = session;
			let rejected = false;
			let usage: IAgentModelSourceCompletionResult['usage'];
			store.add(toDisposable(created.on(event => {
				if (event.agentId) {
					return;
				}
				if (event.type === 'session.error') {
					const { errorType, statusCode, serviceRequestId, providerCallId } = event.data;
					// Copilot's errors carry its request IDs; the source's endpoint answers without them.
					rejected ||= (errorType === 'authentication' || errorType === 'authorization') && statusCode === 401 && !serviceRequestId && !providerCallId;
				} else if (event.type === 'assistant.usage') {
					usage = { inputTokens: event.data.inputTokens, outputTokens: event.data.outputTokens, reasoningTokens: event.data.reasoningTokens };
				}
			})));
			store.add(token.onCancellationRequested(() => {
				created.abort().catch(error => this._logService.trace(`[Copilot] Failed to abort a model source completion: ${error instanceof Error ? error.message : String(error)}`));
			}));
			try {
				const response = await raceCancellationError(created.sendAndWait({ prompt: request.prompt }, COMPLETION_TIMEOUT_MS), token);
				return { text: response?.data.content ?? '', ...(usage ? { usage } : {}) };
			} finally {
				if (rejected) {
					onCredentialRejected();
				}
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

	/** Deletes a completion's session without delaying its response. */
	private _release(client: ICompletionClient | undefined, completion: IRunningCompletion, session: ICompletionSession | undefined): void {
		void (async () => {
			if (!client || !session) {
				return;
			}
			try {
				await session.disconnect();
			} finally {
				await client.deleteSession(completion.sessionId);
			}
		})().catch(error => {
			this._logService.warn(`[Copilot] Failed to delete a model source completion's session: ${error instanceof Error ? error.message : String(error)}`);
		}).finally(() => {
			this._running.delete(completion);
			this._onDidSettle.fire();
		});
	}
}

/**
 * A session that can only call `model`, at its source's endpoint with its credential, as the session launcher
 * registers it, and loads nothing else: like the account service's login session, plus no Copilot models.
 */
function getCompletionSessionConfig(sessionId: string, model: ICopilotModelSourceModel, request: IAgentModelSourceCompletionRequest, configDirectory: string): CreateSessionOptions {
	const providers = [model.runtimeProvider];
	// On Chat Completions the runtime sends the cap as `max_tokens`, which reasoning models reject, so a model
	// source's Chat Completions model gets none there, as in its chats.
	const chatCompletions = (model.runtimeProvider.type === 'openai' || model.runtimeProvider.type === 'azure') && model.runtimeProvider.wireApi !== 'responses';
	const models = [request.maxOutputTokens !== undefined && !chatCompletions ? { ...model.runtimeModel, maxOutputTokens: request.maxOutputTokens } : model.runtimeModel];
	return {
		sessionId,
		clientName: AGENT_HOST_COPILOT_CLIENT_NAME,
		configDirectory,
		model: model.id,
		inference: {
			providers,
			models,
			...(omitsReasoningSummary(model.id, { providers, models }) ? { reasoningSummary: 'none' as const } : {}),
		},
		systemMessage: { mode: 'replace', content: request.system },
		// As in a chat: the endpoint streams its response.
		events: { streaming: true },
		enableConfigDiscovery: false,
		state: {
			enableCrossSessionStore: false,
			infiniteSessions: { enabled: false },
			memory: { enabled: false },
		},
		github: {
			capi: { enabled: false },
			telemetryEnabled: false,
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
