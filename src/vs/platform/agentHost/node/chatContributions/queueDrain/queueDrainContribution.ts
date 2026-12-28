/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isThenable } from '../../../../../base/common/async.js';
import { Disposable, DisposableMap, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IInstantiationService } from '../../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../../log/common/log.js';
import { resolveAgentMessageProvenance } from '../../../common/agentMessageProvenance.js';
import { getPendingSteeringMessages } from '../../../common/agentSessionMessage.js';
import { AgentHostClientType } from '../../../common/agentHostClientInfo.js';
import { createUnknownAgentHostClientTelemetryContext } from '../../../common/agentHostTelemetry.js';
import { IAgentHostChatContributions, createChatMementoKey, type IAgentHostChatContribution, type IAgentHostChatContributionContext, type IAgentHostChatContributionHost, type IAppliedClientAction, type IDispatchedAction, type IQueuedMessageSender, type ITurnEnd } from '../../../common/agentHostChatContributionsService.js';
import { captureCredentialSource, isAuthRequiredError, type IAgentHostQueuedCredentialSource } from '../../../common/agentHostCredentials.js';
import { ActionType, isChatAction, type ChatAction, type ChatPendingMessageSetAction } from '../../../common/state/sessionActions.js';
import { getErrorResponsePart, isAhpChatChannel, MessageKind, PendingMessageKind, TurnState, type Message, type URI as ProtocolURI } from '../../../common/state/sessionState.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../../agentHostStateManager.js';
import { IAgentHostProviderService } from '../../agentHostProviderService.js';
import { AgentHostTurnTracker, IAgentHostTurnTracker } from '../../agentHostTurnTracker.js';
import { startTurn } from '../../agentHostTurnStarter.js';
import { ISessionWorkspaceConversionService } from '../sessionWorkspaceConversion/sessionWorkspaceConversionService.js';
import { IAgentHostChatOwnershipService } from '../../agentHostChatOwnershipService.js';

interface IPendingMessageSender extends IQueuedMessageSender {
	readonly queuedCredentials?: IAgentHostQueuedCredentialSource;
	waitingForCredentials?: boolean;
}

const PendingSender = createChatMementoKey<IPendingMessageSender | undefined, [messageId: string]>('queueDrain.sender', () => undefined);
const SubmittedSteering = createChatMementoKey<ReadonlySet<string>>('queueDrain.submittedSteering', () => new Set());

/** Owns pending-message synchronization and decides when a queued turn can be admitted. */
export class QueueDrainContribution extends Disposable implements IAgentHostChatContribution {

	static readonly id = 'queueDrain';
	readonly order = 200;
	private readonly _credentialListeners = this._register(new DisposableMap<ProtocolURI, DisposableMap<string, IDisposable>>());

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentHostChatContributions private readonly _chatContributions: IAgentHostChatContributions,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@IAgentHostTurnTracker private readonly _turnTracker: AgentHostTurnTracker,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ISessionWorkspaceConversionService private readonly _conversionService: ISessionWorkspaceConversionService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
	) {
		super();
		// A moved chat's queued turn starts once the move is done, in the chat's new session.
		this._register(this._stateManager.onDidReleaseChatAdmission(chats => {
			for (const chat of chats) {
				this._tryConsumeNextQueuedMessage(chat);
			}
		}));
		this._register(this._stateManager.onDidUnregisterChat(({ chat }) => this._credentialListeners.deleteAndDispose(chat)));
	}

	onTurnEnd(turn: ITurnEnd): void {
		if (turn.reason.kind !== 'success' && turn.reason.kind !== 'localCommand') {
			const state = this._stateManager.getChatState(turn.channel);
			for (const message of [...(state?.queuedMessages ?? []), ...(state ? getPendingSteeringMessages(state) : [])]) {
				const sender = this._context.memento(PendingSender, turn.channel, message.id).get();
				if (sender) {
					sender.waitingForCredentials = false;
				}
			}
		}
		if (turn.reason.kind === 'cancelled') {
			const state = this._stateManager.getChatState(turn.channel);
			if (state) {
				for (const message of getPendingSteeringMessages(state)) {
					this._forgetPendingSender(turn.channel, message.id);
					this._stateManager.dispatchServerAction(turn.channel, { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Steering, id: message.id });
				}
			}
			this._context.deleteMemento(SubmittedSteering, turn.channel);
		}
		if (turn.reason.kind === 'success' || turn.reason.kind === 'localCommand') {
			this._tryConsumeNextQueuedMessage(turn.channel);
		}
	}

	onDidApplyClientAction(observed: IAppliedClientAction): void {
		if (!isAhpChatChannel(observed.channel) || !isChatAction(observed.action)) {
			return;
		}

		const action = observed.action;
		if (action.type === ActionType.ChatPendingMessageSet && this._stateManager.getChatState(observed.channel)?.queuedMessages?.some(message => message.id === action.id)) {
			this._rememberPendingSender(observed.channel, action.id, {
				clientId: observed.clientId,
				clientContext: observed.clientContext,
				...(observed.credentials ? { credentials: observed.credentials } : {}),
			});
		}
		if (action.type === ActionType.ChatPendingMessageRemoved && action.kind === PendingMessageKind.Steering) {
			this._withdrawSubmittedSteering(observed.channel, action.id);
		}
		if (this._handlePendingMessageAction(observed.channel, action)) {
			this._tryConsumeNextQueuedMessage(observed.channel);
		}
	}

	onDidDispatchAction(dispatched: IDispatchedAction): void {
		if (dispatched.origin || dispatched.rejectionReason || !isAhpChatChannel(dispatched.channel) || !isChatAction(dispatched.action)) {
			return;
		}
		const action = dispatched.action;
		if (action.type === ActionType.ChatPendingMessageSet) {
			// Handoffs carry tool provenance but still inherit the initiating client of the calling turn.
			const kind = action.message.origin.kind;
			const activeTurnId = action.kind === PendingMessageKind.Queued && (kind === MessageKind.User || kind === MessageKind.Tool)
				? this._stateManager.getActiveTurnId(dispatched.channel) : undefined;
			if ((activeTurnId || dispatched.credentials) && (this._isAcceptedQueuedMessage(dispatched.channel, action) || this._isAcceptedSteeringMessage(dispatched.channel, action))) {
				const clientContext = activeTurnId ? this._turnTracker.getClientTelemetryContext(dispatched.channel, activeTurnId) : undefined;
				const fallbackContext = createUnknownAgentHostClientTelemetryContext(AgentHostClientType.Unknown);
				const host = this._chatContributions.getHost();
				this._rememberPendingSender(dispatched.channel, action.id, {
					clientId: activeTurnId ? this._turnTracker.getInitiatorClientId(dispatched.channel, activeTurnId) : undefined,
					clientContext: clientContext ?? (host ? { ...fallbackContext, hostLaunchKind: host.hostLaunchKind } : fallbackContext),
					...(dispatched.credentials ? { credentials: dispatched.credentials } : {}),
				});
			}
		}
		if (!this._handlePendingMessageAction(dispatched.channel, action)) {
			const state = this._stateManager.getChatState(dispatched.channel);
			if (state?.activeTurn) {
				const submitted = this._context.memento(SubmittedSteering, dispatched.channel).get();
				if (getPendingSteeringMessages(state).some(message => !submitted.has(message.id))) {
					this._syncPendingMessages(dispatched.channel);
				}
			}
		}
		if (action.type === ActionType.ChatPendingMessageSet && this._isAcceptedQueuedMessage(dispatched.channel, action)) {
			this._tryConsumeNextQueuedMessage(dispatched.channel);
		}
	}

	private _handlePendingMessageAction(channel: ProtocolURI, action: ChatAction): boolean {
		switch (action.type) {
			case ActionType.ChatTurnStarted:
				if (action.queuedMessageId !== undefined) {
					this._forgetPendingSender(channel, action.queuedMessageId);
				}
				this._syncPendingMessages(channel);
				return true;
			case ActionType.ChatPendingMessageSet:
				if (this._isAcceptedSteeringMessage(channel, action)) {
					const turnId = this._stateManager.getActiveTurnId(channel);
					if (turnId) {
						this._turnTracker.markSteering(channel, turnId, 'received');
					}
				}
				this._syncPendingMessages(channel);
				return true;
			case ActionType.ChatPendingMessageRemoved:
				if (!this._stateManager.getChatState(channel)?.queuedMessages?.some(message => message.id === action.id)) {
					this._forgetPendingSender(channel, action.id);
				}
				this._syncPendingMessages(channel);
				return true;
			case ActionType.ChatQueuedMessagesReordered:
				this._syncPendingMessages(channel);
				return true;
			default:
				return false;
		}
	}

	private _rememberPendingSender(channel: ProtocolURI, id: string, sender: IQueuedMessageSender): void {
		const queuedCredentials = sender.credentials?.createQueuedCredentialSource?.(channel);
		this._forgetPendingSender(channel, id);
		this._context.memento(PendingSender, channel, id).set({ ...sender, queuedCredentials }, undefined);
		if (queuedCredentials) {
			let listeners = this._credentialListeners.get(channel);
			if (!listeners) {
				listeners = new DisposableMap();
				this._credentialListeners.set(channel, listeners);
			}
			listeners.set(id, queuedCredentials.onDidChange(() => this._tryConsumeNextQueuedMessage(channel, id)));
		}
	}

	private _forgetPendingSender(channel: ProtocolURI, id: string): void {
		this._context.deleteMemento(PendingSender, channel, id);
		const listeners = this._credentialListeners.get(channel);
		listeners?.deleteAndDispose(id);
		if (listeners?.size === 0) {
			this._credentialListeners.deleteAndDispose(channel);
		}
	}

	private _isAcceptedQueuedMessage(channel: ProtocolURI, action: ChatPendingMessageSetAction): boolean {
		return action.kind === PendingMessageKind.Queued
			&& this._stateManager.getChatState(channel)?.queuedMessages?.some(message => message.id === action.id && message.kind !== PendingMessageKind.Steering) === true;
	}

	private _isAcceptedSteeringMessage(channel: ProtocolURI, action: ChatPendingMessageSetAction): boolean {
		const state = this._stateManager.getChatState(channel);
		return action.kind === PendingMessageKind.Steering && !!state
			&& getPendingSteeringMessages(state).some(message => message.id === action.id);
	}

	/** A client removed steering that was already handed to the provider, which would otherwise still deliver it. */
	private _withdrawSubmittedSteering(channel: ProtocolURI, id: string): void {
		if (!this._context.memento(SubmittedSteering, channel).get().has(id)) {
			return;
		}
		const session = this._chatOwnership.getChatOwner(channel);
		const provider = session !== undefined ? this._providerService.getProviderForChat(session, channel) : undefined;
		provider?.withdrawSteeringMessage?.(URI.parse(channel), id);
	}

	private _syncPendingMessages(channel: ProtocolURI): void {
		const state = this._stateManager.getSessionState(channel);
		if (!state) {
			return;
		}
		const host = this._getHost();
		if (!host) {
			return;
		}
		const session = this._chatOwnership.getChatOwner(channel);
		if (session === undefined) {
			return;
		}
		const provider = this._providerService.getProviderForChat(session, channel);
		const pending = getPendingSteeringMessages(state);
		const submitted = this._context.memento(SubmittedSteering, channel);
		const pendingIds = new Set(pending.map(message => message.id));
		submitted.set(new Set([...submitted.get()].filter(id => pendingIds.has(id))), undefined);
		if (!provider?.sendSteeringMessage || !state.activeTurn) {
			return;
		}
		for (const message of pending) {
			const currentState = this._stateManager.getChatState(channel);
			if (submitted.get().has(message.id) || !currentState?.activeTurn || !getPendingSteeringMessages(currentState).some(pending => pending.id === message.id)) {
				continue;
			}
			submitted.set(new Set([...submitted.get(), message.id]), undefined);
			const sender = this._context.memento(PendingSender, channel, message.id).get();
			const handoff = provider.sendSteeringMessage(URI.parse(channel), message, sender, resolveAgentMessageProvenance(message.message, state.origin));
			if (handoff === false) {
				submitted.set(new Set([...submitted.get()].filter(id => id !== message.id)), undefined);
			} else if (isThenable(handoff)) {
				handoff.then(sent => {
					if (!sent) {
						this._onSteeringHandedBack(channel, message.id);
					} else {
						this._onSteeringHandoffSettled(channel);
					}
				}, error => this._logService.error('[QueueDrainContribution] Steering handoff failed', error));
			}
		}
	}

	/**
	 * The provider finished with a steering message: it sent it, or dropped it because sending failed.
	 * Handed-back steering waits while any handoff is still held, so in an idle chat this may be the last one.
	 */
	private _onSteeringHandoffSettled(channel: ProtocolURI): void {
		const state = this._store.isDisposed ? undefined : this._stateManager.getChatState(channel);
		// Cancellation clears pending steering, so this never starts queued work after a cancel.
		if (state && !state.activeTurn && getPendingSteeringMessages(state).length > 0) {
			this._tryConsumeNextQueuedMessage(channel);
		}
	}

	/** The provider returned steering unsent because the turn it targeted ended; steer the current turn or run it next. */
	private _onSteeringHandedBack(channel: ProtocolURI, id: string): void {
		const state = this._store.isDisposed ? undefined : this._stateManager.getChatState(channel);
		if (!state || !getPendingSteeringMessages(state).some(message => message.id === id)) {
			return;
		}
		const submitted = this._context.memento(SubmittedSteering, channel);
		submitted.set(new Set([...submitted.get()].filter(submittedId => submittedId !== id)), undefined);
		if (state.activeTurn) {
			this._syncPendingMessages(channel);
		} else {
			this._tryConsumeNextQueuedMessage(channel);
		}
	}

	private _tryConsumeNextQueuedMessage(channel: ProtocolURI, retryMessageId?: string): void {
		if (this._conversionService.isPending(channel) || this._stateManager.isChatAdmissionHeld(channel)) {
			return;
		}
		if (this._stateManager.getActiveTurnId(channel)) {
			return;
		}
		const state = this._stateManager.getSessionState(channel);
		if (!state) {
			return;
		}
		// Steering the provider still holds starts its own turn once delivered; queued work waits for it.
		const steering = getPendingSteeringMessages(state);
		const submitted = this._context.memento(SubmittedSteering, channel).get();
		if (steering.some(message => submitted.has(message.id))) {
			return;
		}
		const latestTurn = state.turns.at(-1);
		if (latestTurn?.state === TurnState.Error && getErrorResponsePart(latestTurn)?.resumable) {
			return;
		}
		// Steering that arrived too late to steer a turn runs next, ahead of queued messages.
		const message = steering[0] ?? state.queuedMessages?.find(message => message.kind !== PendingMessageKind.Steering);
		if (!message || (retryMessageId !== undefined && message.id !== retryMessageId)) {
			return;
		}
		const host = this._getHost();
		if (!host) {
			return;
		}
		const sender: IPendingMessageSender = this._context.memento(PendingSender, channel, message.id).get() ?? {
			clientId: undefined,
			clientContext: {
				...createUnknownAgentHostClientTelemetryContext(AgentHostClientType.Unknown),
				hostLaunchKind: host.hostLaunchKind,
			},
		};
		if (retryMessageId !== undefined && !sender.waitingForCredentials) {
			return;
		}
		let credentials = sender.credentials;
		if (sender.queuedCredentials) {
			try {
				credentials = sender.queuedCredentials.resolve();
				if (!credentials) {
					this._waitForCredentials(channel, sender);
					return;
				}
				const session = this._chatOwnership.requireChatOwner(channel);
				const provider = this._providerService.getProviderForChat(session, channel);
				if (provider) {
					const resources = provider.getProtectedResources().map(resource => resource.resource === credentials?.principal?.apiOrigin
						? { ...resource, required: true }
						: resource);
					credentials = captureCredentialSource(credentials, resources);
				}
			} catch (error) {
				if (!isAuthRequiredError(error)) {
					throw error;
				}
				this._waitForCredentials(channel, sender);
				return;
			}
		}
		// Drop the entry rather than blanking it: the memento is keyed by message
		// id, so a long-lived chat would otherwise retain one per message queued.
		this._forgetPendingSender(channel, message.id);
		this._admitQueuedTurn(host, channel, message.message, message.id, { ...sender, credentials });
	}

	private _waitForCredentials(channel: ProtocolURI, sender: IPendingMessageSender): void {
		if (!sender.waitingForCredentials) {
			sender.waitingForCredentials = true;
			this._logService.info(`[QueueDrainContribution] Keeping queued message pending until its sponsor authenticates for chat ${channel}`);
		}
	}

	private _admitQueuedTurn(host: IAgentHostChatContributionHost, channel: ProtocolURI, message: Message, messageId: string, sender: IQueuedMessageSender): void {
		const sessionChannel = this._chatOwnership.requireChatOwner(channel);
		const turnId = generateUuid();
		this._stateManager.dispatchServerAction(channel, {
			type: ActionType.ChatTurnStarted,
			turnId,
			startedAt: new Date().toISOString(),
			message,
			queuedMessageId: messageId,
		});
		const turnStopWatch = StopWatch.create(false);
		const started = this._instantiationService.invokeFunction(startTurn, {
			session: sessionChannel,
			chat: channel,
			turnChannel: channel,
			turnId,
			message,
			source: 'queued',
			clientId: sender.clientId,
			clientContext: sender.clientContext,
			turnStopWatch,
			...(sender.credentials ? { credentials: sender.credentials } : {}),
		});
		if (!started) {
			return;
		}
		host.sendTurnMessage({
			agent: started.agent,
			sessionChannel,
			turnChannel: channel,
			chat: channel,
			message,
			turnId,
			senderClientId: sender.clientId,
			clientContext: sender.clientContext,
			turnStopWatch,
			...(sender.credentials ? { credentials: sender.credentials } : {}),
		});
	}

	private _getHost() {
		const host = this._chatContributions.getHost();
		if (!host) {
			this._logService.warn('[QueueDrainContribution] Chat contribution host is not registered');
		}
		return host;
	}
}
