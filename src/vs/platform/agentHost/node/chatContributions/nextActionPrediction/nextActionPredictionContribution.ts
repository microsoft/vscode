/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILogService } from '../../../../log/common/log.js';
import type { IAgent, IAgentNextActionPredictionChange } from '../../../common/agent.js';
import { agentHostNextActionPredictionStateValidator, type AgentHostNextActionPredictionInput } from '../../../common/agentHostNextActionPrediction.js';
import { createChatMementoKey, type IAgentHostChatContribution, type IAgentHostChatContributionContext, type IAppliedClientAction, type IDispatchedAction, type IHydrationContext, type IRestoredChat } from '../../../common/agentHostChatContributionsService.js';
import { IAgentHostSessionStateStore, SessionStateMirrorFlush } from '../../../common/agentHostSessionStateStore.js';
import { ISessionDataService } from '../../../common/sessionDataService.js';
import { readNextActionSuggestion } from '../../../common/meta/agentNextActionPredictionMeta.js';
import { ActionType, isChatAction } from '../../../common/state/sessionActions.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, isAhpChatChannel, PendingMessageKind, type ChatInputAnswer } from '../../../common/state/sessionState.js';
import { IAgentHostChatOwnershipService } from '../../agentHostChatOwnershipService.js';
import { IAgentHostProviderService } from '../../agentHostProviderService.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../../agentHostStateManager.js';

const QueuedTake = createChatMementoKey<boolean, [messageId: string]>('nextActionPrediction.queuedTake', () => false);
/** The chat's kept reply, in its database's metadata, so that it survives a host restart as its draft does. */
const KeptReplyMetadataKey = 'nextActionPrediction.keptReply';

/** The words typed into an answer box; a pick is a selection, not text. */
export function answerText(answer: ChatInputAnswer | undefined): string {
	if (!answer) {
		return '';
	}
	if (answer.state === ChatInputAnswerState.Skipped) {
		return answer.freeformValues?.join('\n') ?? '';
	}
	const value = answer.value;
	switch (value.kind) {
		case ChatInputAnswerValueKind.Text:
			return value.value;
		case ChatInputAnswerValueKind.Number:
			return String(value.value);
		case ChatInputAnswerValueKind.Selected:
		case ChatInputAnswerValueKind.SelectedMany:
			return value.freeformValues?.join('\n') ?? '';
		default:
			return '';
	}
}

export class NextActionPredictionContribution extends Disposable implements IAgentHostChatContribution {

	static readonly id = 'nextActionPrediction';
	readonly order = 610;

	/** The chats whose kept reply is persisted. */
	private readonly _keptReplies = new Set<string>();

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		const listen = (provider: IAgent) => provider.nextActionPrediction && this._register(provider.nextActionPrediction.onDidChange(change => this._persistKeptReply(change)));
		this._providerService.getProviders().forEach(listen);
		this._register(this._providerService.onDidRegisterProvider(listen));
	}

	/** Writes a chat's kept reply when it is set, and removes it once, when it is sent, dismissed, resumed or no longer served. */
	private _persistKeptReply(change: IAgentNextActionPredictionChange): void {
		const kept = !!change.kept && change.served && change.suggestions.length > 0;
		if (kept) {
			this._keptReplies.add(change.chat);
		} else if (!this._keptReplies.delete(change.chat)) {
			return;
		}
		const session = this._chatOwnership.getChatOwner(change.chat) ?? this._chatOwnership.findRetainedChatOwner(change.chat);
		// A session before its first message has no database and is never restored.
		if (session === undefined || this._stateManager.isIdleProvisionalSession(session)) {
			return;
		}
		const { epoch, revision, suggestions, served } = change;
		const storage = URI.parse(this._chatOwnership.resolveChatStorageResource(session, change.chat));
		this._sessionStateStore.writeMetadata(URI.parse(session), storage, { [KeptReplyMetadataKey]: kept ? JSON.stringify({ epoch, revision, suggestions, served }) : null }, SessionStateMirrorFlush.Coalesced)
			.catch(err => this._logService.warn(`[NextActionPredictionContribution] Failed to persist the kept reply of ${change.chat}`, err));
	}

	async onHydrateChat(context: IHydrationContext, restored: IRestoredChat): Promise<IRestoredChat> {
		const nextActionPrediction = this._providerService.getProviderForSession(context.session)?.nextActionPrediction;
		const ref = nextActionPrediction?.restoreKept && await this._sessionDataService.tryOpenDatabase(URI.parse(context.storageResource));
		if (!ref) {
			return restored;
		}
		try {
			const raw = await ref.object.getMetadata(KeptReplyMetadataKey);
			const kept = raw ? agentHostNextActionPredictionStateValidator.validate(JSON.parse(raw)).content : undefined;
			if (kept) {
				this._keptReplies.add(context.chat);
				nextActionPrediction.restoreKept?.({ chat: context.chat, epoch: kept.epoch, revision: kept.revision, suggestions: kept.suggestions, served: kept.served, kept: true });
			}
		} catch (err) {
			this._logService.warn(`[NextActionPredictionContribution] Failed to restore the kept reply of ${context.chat}`, err);
		} finally {
			ref.dispose();
		}
		return restored;
	}

	onDidApplyClientAction(observed: IAppliedClientAction): void {
		if (!isAhpChatChannel(observed.channel)) {
			return;
		}
		const action = observed.action;
		let input: AgentHostNextActionPredictionInput | undefined;
		switch (action.type) {
			case ActionType.ChatDraftChanged:
				input = { kind: 'composer', text: action.draft?.text ?? '' };
				break;
			case ActionType.ChatInputAnswerChanged:
				input = { kind: 'answer', requestId: action.requestId, questionId: action.questionId, text: answerText(action.answer) };
				break;
			case ActionType.ChatPendingMessageSet: {
				// The host sends a queued message once the turn ends, and the runtime withdraws what it offered for the turn
				// by then: the take is reported as the message is queued, once, and its send later doesn't report it again.
				const take = action.kind === PendingMessageKind.Queued ? readNextActionSuggestion(action.message._meta) : undefined;
				if (take) {
					const reported = this._context.memento(QueuedTake, observed.channel, action.id);
					if (!reported.get()) {
						reported.set(true, undefined);
						this._nextActionPrediction(observed)?.report(URI.parse(observed.channel), { suggestionId: take.id, action: 'accepted' });
					}
				}
				return;
			}
			default:
				return;
		}
		if (observed.clientId !== undefined) {
			this._nextActionPrediction(observed)?.updateInput(URI.parse(observed.channel), observed.clientId, input);
		}
	}

	onDidDispatchAction(dispatched: IDispatchedAction): void {
		if (dispatched.rejectionReason || !isAhpChatChannel(dispatched.channel) || !isChatAction(dispatched.action)) {
			return;
		}
		const action = dispatched.action;
		const left = action.type === ActionType.ChatPendingMessageRemoved && action.kind === PendingMessageKind.Queued ? action.id
			: action.type === ActionType.ChatTurnStarted ? action.queuedMessageId : undefined;
		if (left !== undefined) {
			this._context.deleteMemento(QueuedTake, dispatched.channel, left);
		}
	}

	private _nextActionPrediction(observed: IAppliedClientAction) {
		return this._providerService.getProviderForChat(observed.session, observed.channel)?.nextActionPrediction;
	}
}
