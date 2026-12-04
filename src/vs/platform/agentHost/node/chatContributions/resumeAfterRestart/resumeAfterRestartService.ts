/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableSignalFromEvent, observableValue, type IReader } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { createDecorator } from '../../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../../log/common/log.js';
import { AgentHostResumeSessionsAfterRestartConfigKey, AgentHostResumeSessionsMode, platformRootSchema, resumesSessionsAfterShutdown } from '../../../common/agentHostSchema.js';
import { isModelRouterModelId, withRoutedModel } from '../../../common/modelRouter.js';
import { ActionType, type ActionEnvelope, type ChatAction } from '../../../common/state/sessionActions.js';
import { chatSummaryFromState, getErrorResponsePart, SessionStatus, TurnState, type ModelSelection, type URI as ProtocolURI } from '../../../common/state/sessionState.js';
import { IAgentConfigurationService } from '../../agentConfigurationService.js';
import { IAgentHostProviderService } from '../../agentHostProviderService.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../../agentHostStateManager.js';
import { IAgentHostStorageService } from '../../agentHostStorageService.js';
import { IAgentHostSystemWakeService } from '../../agentHostSystemWakeService.js';

/** The host storage key of the chats that were working when the host last shut down gracefully. */
export const RESUME_AFTER_RESTART_STORAGE_KEY = 'resumeAfterRestart';

/** The client the host subscribes and resumes chats as, so a resume takes the same path as a client's. */
export const RESUME_AFTER_RESTART_CLIENT_ID = 'agent-host-resume-after-restart';

/** The error a provider restores a turn with when the host stopped before the turn finished. */
const INTERRUPTED_TURN_ERROR_TYPE = 'executionInterrupted';

const RESUME_ACKNOWLEDGEMENT_TIMEOUT_MS = 30_000;

/** A chat that was working when the host shut down. */
export interface IResumeAfterRestartChat {
	readonly session: ProtocolURI;
	readonly chat: ProtocolURI;
	readonly provider: string;
	/** The model the chat ran on, so the resume waits until the provider can run it. */
	readonly model?: ModelSelection;
}

export interface IStoredResumeAfterRestartChats {
	readonly version: 1;
	readonly chats: readonly IResumeAfterRestartChat[];
}

export const IAgentHostResumeAfterRestart = createDecorator<IAgentHostResumeAfterRestart>('agentHostResumeAfterRestart');

/**
 * Continues chats that were working when the host shut down gracefully, such as when VS Code restarts to install an
 * update, once the host has started again and their provider can run them.
 *
 * A chat waiting for the user, for a confirmation or an answer, is not continued: the runtime ends the pending tool
 * call as interrupted, so the agent would carry on without what it asked for.
 */
export interface IAgentHostResumeAfterRestart {
	readonly _serviceBrand: undefined;
	/**
	 * Remembers the chats working as the host begins a graceful shutdown, and the ones still waiting to be resumed, so
	 * the next host resumes them. Does nothing unless the setting continues sessions after this kind of shutdown.
	 *
	 * @param restart Whether the host starts again right away, e.g. because VS Code restarts to install an update.
	 */
	recordWorkingChats(restart: boolean): void;
	/**
	 * Whether a graceful shutdown now would leave no working chat interrupted, as the next host continues all of them,
	 * so it needs no confirmation. Always false unless the setting continues sessions after this kind of shutdown.
	 *
	 * @param turnIds The turns clients started and still consider running. A turn that has not reached the host yet
	 * would be lost, so each must be the turn of a working chat.
	 * @param restart Whether the host starts again right away, e.g. because VS Code restarts to install an update.
	 */
	willResumeWorkingChats(turnIds: readonly string[], restart: boolean): boolean;
}

/** The host operations a client resumes a chat with. */
export interface IAgentHostResumeAfterRestartHost {
	/** Loads the chat for {@link clientId}, as a client subscribing to it does; disposing the result unsubscribes. */
	acquireChat(chat: URI, clientId: string): Promise<IDisposable>;
	dispatchAction(chat: ProtocolURI, action: ChatAction, clientId: string, clientSeq: number): void | Promise<void>;
	/** The model the chat's provider runs it on, when the provider reports one. */
	getChatModel(session: ProtocolURI, chat: ProtocolURI): ModelSelection | undefined;
}

export class AgentHostResumeAfterRestart extends Disposable implements IAgentHostResumeAfterRestart {

	declare readonly _serviceBrand: undefined;

	/** The chats the previous host recorded that were not resumed yet, including the ones being resumed, by chat. */
	private readonly _pending = new Map<ProtocolURI, IResumeAfterRestartChat>();
	private readonly _resuming = new Set<ProtocolURI>();
	/** Whether the record the chats were taken from is gone from disk, so a resume that brings the host down is not repeated. */
	private readonly _recordRemoved = observableValue(this, false);
	private _clientSeq = 0;

	constructor(
		private readonly _host: IAgentHostResumeAfterRestartHost,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@IAgentHostSystemWakeService private readonly _systemWake: IAgentHostSystemWakeService,
		@IAgentHostStorageService private readonly _storageService: IAgentHostStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		for (const chat of this._takeRecordedChats()) {
			this._pending.set(chat.chat, chat);
		}
		if (this._pending.size > 0) {
			this._logService.info(`[AgentHostResumeAfterRestart] ${this._pending.size} chat(s) were working when the host last shut down`);
			void this._storageService.whenIdle().then(
				() => this._recordRemoved.set(true, undefined),
				error => {
					this._logService.warn(`[AgentHostResumeAfterRestart] Not resuming chats whose record could not be removed from storage: ${toErrorMessage(error)}`);
					this._pending.clear();
				});
			const rootConfigChanged = observableSignalFromEvent(this, this._configurationService.onDidRootConfigChange);
			this._register(autorun(reader => {
				rootConfigChanged.read(reader);
				this._resumeReadyChats(reader);
			}));
		}
	}

	recordWorkingChats(restart: boolean): void {
		if (!resumesSessionsAfterShutdown(this._getMode(), restart)) {
			return;
		}
		const chats = new Map(this._pending);
		const waitingForInput = this._getChatsWaitingForInput();
		for (const { session, chat } of this._getWorkingChats()) {
			const resumable = this._getResumableChat(session, chat, waitingForInput);
			if (resumable) {
				chats.set(chat, resumable);
			}
		}
		if (waitingForInput.size > 0) {
			this._logService.info(`[AgentHostResumeAfterRestart] Not recording ${waitingForInput.size} chat(s) waiting for input`);
		}
		if (chats.size === 0) {
			return;
		}
		try {
			this._storageService.set<IStoredResumeAfterRestartChats>(RESUME_AFTER_RESTART_STORAGE_KEY, { version: 1, chats: [...chats.values()] });
			this._logService.info(`[AgentHostResumeAfterRestart] Recorded ${chats.size} working chat(s) to resume after the restart`);
		} catch (error) {
			this._logService.warn(`[AgentHostResumeAfterRestart] Failed to record the working chats: ${toErrorMessage(error)}`);
		}
	}

	willResumeWorkingChats(turnIds: readonly string[], restart: boolean): boolean {
		if (!resumesSessionsAfterShutdown(this._getMode(), restart)) {
			return false;
		}
		const waitingForInput = this._getChatsWaitingForInput();
		const workingTurns = new Set<string>();
		for (const { session, chat } of this._stateManager.getChatsWithActiveTurn()) {
			if (this._stateManager.isEphemeralSession(session)) {
				continue;
			}
			// A subagent's turn continues with the turn of the chat that spawned it, so that chat must be working.
			const parent = this._stateManager.getChatParent(chat);
			if (parent !== undefined ? !this._stateManager.getChatState(parent)?.activeTurn : !this._getResumableChat(session, chat, waitingForInput)) {
				return false;
			}
			const turnId = this._stateManager.getChatState(chat)?.activeTurn?.id;
			if (turnId !== undefined) {
				workingTurns.add(turnId);
			}
		}
		return turnIds.every(turnId => workingTurns.has(turnId));
	}

	/** Undefined on hosts the setting is not synced to, such as remote ones, which then never continue sessions. */
	private _getMode(): AgentHostResumeSessionsMode | undefined {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostResumeSessionsAfterRestartConfigKey);
	}

	private _isEnabled(): boolean {
		const mode = this._getMode();
		return mode === AgentHostResumeSessionsMode.AfterRestart || mode === AgentHostResumeSessionsMode.AfterShutdown;
	}

	/** The top-level chats waiting for the user, for a confirmation or an answer, themselves or in a subagent. */
	private _getChatsWaitingForInput(): Set<ProtocolURI> {
		const waiting = new Set<ProtocolURI>();
		for (const { chat } of this._stateManager.getChatsWithActiveTurn()) {
			const state = this._stateManager.getChatState(chat);
			if (state && (chatSummaryFromState(state).status & SessionStatus.InputNeeded) === SessionStatus.InputNeeded) {
				waiting.add(this._getTopLevelChat(chat));
			}
		}
		return waiting;
	}

	private _getTopLevelChat(chat: ProtocolURI): ProtocolURI {
		const seen = new Set<ProtocolURI>();
		for (let parent = this._stateManager.getChatParent(chat); parent !== undefined && !seen.has(parent); parent = this._stateManager.getChatParent(chat)) {
			seen.add(chat);
			chat = parent;
		}
		return chat;
	}

	/** The chats working on a turn of their own: a subagent's turn continues with the turn of the chat that spawned it. */
	private _getWorkingChats(): { readonly session: ProtocolURI; readonly chat: ProtocolURI }[] {
		return this._stateManager.getChatsWithActiveTurn().filter(({ session, chat }) => !this._stateManager.isEphemeralSession(session) && this._stateManager.getChatParent(chat) === undefined);
	}

	/** How to resume the chat after a restart, if its provider can resume it and run it unattended now. */
	private _getResumableChat(session: ProtocolURI, chat: ProtocolURI, waitingForInput: ReadonlySet<ProtocolURI>): IResumeAfterRestartChat | undefined {
		// The runtime ends a tool call waiting for the user as interrupted when it resumes, instead of asking again.
		if (waitingForInput.has(chat)) {
			return undefined;
		}
		const provider = this._stateManager.getChatProvider(chat);
		const agent = provider !== undefined ? this._providerService.getProvider(provider) : undefined;
		if (provider === undefined || !agent?.chats.resumeTurn) {
			return undefined;
		}
		const model = this._getChatModel(session, chat);
		// A chat its provider cannot run unattended, such as one for an account it does not automate, would never resume.
		if (agent.isReadyForAutomation?.(model) === false) {
			return undefined;
		}
		return { session, chat, provider, ...(model ? { model } : {}) };
	}

	/** The model the working chat runs on: its turn's, or else its provider's, since a model router is not a model. */
	private _getChatModel(session: ProtocolURI, chat: ProtocolURI): ModelSelection | undefined {
		const state = this._stateManager.getChatState(chat);
		const requested = state?.activeTurn?.message.model;
		if (requested && !isModelRouterModelId(requested.id)) {
			return requested;
		}
		let providerModel: ModelSelection | undefined;
		try {
			providerModel = this._host.getChatModel(session, chat);
		} catch (error) {
			this._logService.warn(`[AgentHostResumeAfterRestart] Failed to read the model of ${chat}: ${toErrorMessage(error)}`);
		}
		return providerModel ?? (state && withRoutedModel(state, requested));
	}

	private _takeRecordedChats(): readonly IResumeAfterRestartChat[] {
		const stored = this._storageService.get<IStoredResumeAfterRestartChats>(RESUME_AFTER_RESTART_STORAGE_KEY);
		if (stored === undefined) {
			return [];
		}
		try {
			// Taken once, so a resume that brings the host down is not repeated by every later start.
			this._storageService.delete(RESUME_AFTER_RESTART_STORAGE_KEY);
		} catch (error) {
			this._logService.warn(`[AgentHostResumeAfterRestart] Not resuming chats whose record could not be removed from storage: ${toErrorMessage(error)}`);
			return [];
		}
		if (stored?.version !== 1 || !Array.isArray(stored.chats)) {
			return [];
		}
		return stored.chats.filter(chat => typeof chat?.session === 'string' && typeof chat.chat === 'string' && typeof chat.provider === 'string');
	}

	private _resumeReadyChats(reader: IReader): void {
		if (!this._recordRemoved.read(reader) || this._pending.size === 0 || !this._isEnabled() || !this._systemWake.isReadyForScheduledWork.read(reader)) {
			return;
		}
		const agents = this._providerService.agents.read(reader);
		for (const pending of this._pending.values()) {
			const agent = agents.find(candidate => candidate.id === pending.provider);
			if (this._resuming.has(pending.chat) || !agent || agent.isReadyForAutomation?.(pending.model, reader) === false) {
				continue;
			}
			this._resuming.add(pending.chat);
			void this._resume(pending);
		}
	}

	private async _resume(pending: IResumeAfterRestartChat): Promise<void> {
		let subscription: IDisposable | undefined;
		try {
			subscription = await this._host.acquireChat(URI.parse(pending.chat), RESUME_AFTER_RESTART_CLIENT_ID);
			const state = this._stateManager.getChatState(pending.chat);
			const turn = state?.turns.at(-1);
			const error = getErrorResponsePart(turn);
			// Anything else means someone already continued the chat, or it ended differently than the restart left it.
			if (!turn || state?.activeTurn || turn.state !== TurnState.Error || error?.resumable !== true || error.error.errorType !== INTERRUPTED_TURN_ERROR_TYPE) {
				this._logService.info(`[AgentHostResumeAfterRestart] No interrupted turn to resume in ${pending.chat}`);
				return;
			}
			await this._dispatch(pending.chat, { type: ActionType.ChatTurnResume, turnId: turn.id });
			this._logService.info(`[AgentHostResumeAfterRestart] Resumed the interrupted turn ${turn.id} of ${pending.chat}`);
		} catch (error) {
			this._logService.warn(`[AgentHostResumeAfterRestart] Failed to resume ${pending.chat}: ${toErrorMessage(error)}`);
		} finally {
			// Kept until here, so a shutdown while the chat is being restored records it again.
			this._pending.delete(pending.chat);
			this._resuming.delete(pending.chat);
			subscription?.dispose();
		}
	}

	/** Dispatches the action as a client does and settles once the host accepted or refused it. */
	private async _dispatch(chat: ProtocolURI, action: ChatAction): Promise<void> {
		const clientSeq = ++this._clientSeq;
		const isOwn = (envelope: ActionEnvelope) => envelope.origin?.clientId === RESUME_AFTER_RESTART_CLIENT_ID && envelope.origin.clientSeq === clientSeq;
		const store = new DisposableStore();
		try {
			let outcome: { readonly rejectionReason?: string } | undefined;
			const settled = new Promise<void>(resolve => {
				store.add(this._stateManager.onDidEmitEnvelope(envelope => {
					if (isOwn(envelope)) {
						outcome = {};
						resolve();
					}
				}));
				store.add(this._stateManager.onDidRejectClientAction(envelope => {
					if (isOwn(envelope)) {
						outcome = { rejectionReason: envelope.rejectionReason ?? 'The host refused to resume the turn.' };
						resolve();
					}
				}));
			});
			await this._host.dispatchAction(chat, action, RESUME_AFTER_RESTART_CLIENT_ID, clientSeq);
			await raceTimeout(settled, RESUME_ACKNOWLEDGEMENT_TIMEOUT_MS);
			if (!outcome) {
				throw new Error('The host did not acknowledge the resume.');
			}
			if (outcome.rejectionReason !== undefined) {
				throw new Error(outcome.rejectionReason);
			}
		} finally {
			store.dispose();
		}
	}
}
