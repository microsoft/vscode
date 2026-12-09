/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { IAgent, IAgentNextActionPrediction, IAgentNextActionPredictionChange, IAgentSessionMetadata } from '../common/agent.js';
import type { IAgentHostConnectionChannel, IAgentHostConnectionChannelAction, IAgentHostConnectionChannelProvider } from '../common/agentHostConnectionChannel.js';
import { NextActionPredictionActionType, nextActionPredictionInteractionReportedValidator, nextActionPredictionPresenceChangedValidator, nextActionPredictionSuggestionRequestedValidator, parseNextActionPredictionChannel, type IAgentHostNextActionPredictionChatPresence, type IAgentHostNextActionPredictionSuggestOutcome, type IAgentHostNextActionPredictionPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionReportedSession, type IAgentHostNextActionReportedTurn } from '../common/agentHostNextActionPrediction.js';
import { JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';
import { isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript } from '../common/meta/agentMessageMeta.js';
import { isAhpChatChannel, MessageKind, readSessionGitState, ResponsePartKind, type Turn } from '../common/state/sessionState.js';
import type { INextActionSuggestionTake } from '../common/meta/agentNextActionPredictionMeta.js';
import type { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';
import type { IAgentHostProviderService } from './agentHostProviderService.js';

const REPORTED_SESSIONS_MS = 7 * 86_400_000;
const LATEST_TURNS = 3;
const REPORT_SESSIONS_DEBOUNCE_MS = 2_000;

export interface IAgentServiceNextActionPredictionSessions {
	readonly onDidChange: Event<{ readonly session: string }>;
	list(): Promise<readonly IAgentSessionMetadata[]>;
	/** The turns of the session's chat while the host holds it in memory. */
	turns(session: string): readonly Turn[] | undefined;
	/** The chat's draft in the host's state, which every client showing the chat shows. */
	draft(chat: string): string | undefined;
	/** A chat the host no longer holds, such as one of an evicted session. */
	readonly onDidUnregisterChat: Event<{ readonly chat: string }>;
}

function reportedTurns(turns: readonly Turn[]): IAgentHostNextActionReportedTurn[] {
	const result: IAgentHostNextActionReportedTurn[] = [];
	for (const { message, responseParts, startedAt } of turns) {
		if (message.origin?.kind === MessageKind.User && !isMessageHiddenFromTranscript(message) && !isMessageRequestHiddenFromTranscript(message)) {
			result.push({ at: Date.parse(startedAt ?? '') || 0, userMessage: message.text });
		}
		const last = responseParts.findLast(p => p.kind === ResponsePartKind.Markdown || p.kind === ResponsePartKind.ToolCall || p.kind === ResponsePartKind.ContentRef || p.kind === ResponsePartKind.InputRequest);
		if (last?.kind === ResponsePartKind.Markdown && last.content.trim() && result.length) {
			result[result.length - 1].assistantResponse = last.content;
		}
	}
	return result.length > LATEST_TURNS + 1 ? [result[0], ...result.slice(-LATEST_TURNS)] : result;
}

/** The host's one Next Action Prediction coordinator: it routes each chat to its agent, an evicted chat's too. */
export const IAgentServiceNextActionPrediction = createDecorator<AgentServiceNextActionPrediction>('agentServiceNextActionPrediction');

export class AgentServiceNextActionPrediction extends Disposable {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<IAgentHostNextActionPredictionSnapshot & Pick<IAgentNextActionPredictionChange, 'kept'>>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _sessionsScheduler = this._register(new RunOnceScheduler(() => this._all.forEach(nap => nap.reportSessions(this._readSessions)), REPORT_SESSIONS_DEBOUNCE_MS));
	/** What each session held when the host last had it in memory: a session is never loaded to report it. */
	private _turns = new Map<string, IAgentHostNextActionReportedTurn[]>();
	/** By client, the chats it shares its data of. */
	private readonly _sharing = new Map<string, ReadonlySet<string>>();

	constructor(
		private readonly _providerService: IAgentHostProviderService,
		private readonly _chatOwnership: IAgentHostChatOwnershipService,
		private readonly _sessions: IAgentServiceNextActionPredictionSessions,
	) {
		super();
		for (const provider of this._providerService.getProviders()) {
			this._listen(provider);
		}
		this._register(this._providerService.onDidRegisterProvider(provider => this._listen(provider)));
		this._register(this._sessions.onDidUnregisterChat(({ chat }) => this._all.forEach(nap => nap.forgetReleased?.(URI.parse(chat)))));
		this._register(this._sessions.onDidChange(({ session }) => {
			if (this._isReported(session)) {
				this._remember(session);
				this._sessionsScheduler.schedule();
			}
		}));
	}

	private _isReported(session: URI | string): boolean {
		const provider = this._providerService.getProviderForSession(session);
		return !!provider && !provider.nextActionPrediction;
	}

	private _remember(session: string): IAgentHostNextActionReportedTurn[] | undefined {
		const held = this._sessions.turns(session);
		if (held) {
			this._turns.set(session, reportedTurns(held));
		}
		return this._turns.get(session);
	}

	private readonly _readSessions = async (): Promise<IAgentHostNextActionReportedSession[]> => {
		const since = Date.now() - REPORTED_SESSIONS_MS;
		const sessions: IAgentHostNextActionReportedSession[] = [];
		const seen = new Map<string, IAgentHostNextActionReportedTurn[]>();
		for (const s of await this._sessions.list()) {
			if (s.modifiedTime < since || !this._isReported(s.session)) {
				continue;
			}
			const id = s.session.toString();
			const turns = this._remember(id) ?? [];
			seen.set(id, turns);
			const git = readSessionGitState(s._meta);
			sessions.push({
				id,
				title: s.summary ?? '',
				updatedAt: s.modifiedTime,
				...(git?.githubOwner && git.githubRepo ? { repository: `${git.githubOwner}/${git.githubRepo}` } : {}),
				...(git?.branchName ? { branch: git.branchName } : {}),
				turns,
			});
		}
		this._turns = seen;
		return sessions;
	};

	private _listen(provider: IAgent): void {
		const nap = provider.nextActionPrediction;
		if (nap) {
			nap.reportSessions(this._readSessions);
			this._register(nap.onDidChange(change => {
				const session = this._ownerOf(change.chat);
				if (session !== undefined) {
					this._onDidChange.fire({ ...change, session });
				}
			}));
		}
	}

	/**
	 * The session that owns `chat`, also when it was evicted: a provider still publishes for a released chat (it stops
	 * being served once the user turns Next Action Prediction off), and its session may no longer be resident.
	 */
	private _ownerOf(chat: string): string | undefined {
		return this._chatOwnership.getChatOwner(chat) ?? this._chatOwnership.findRetainedChatOwner(chat);
	}

	private _forChat(chat: URI): { readonly session: string; readonly nap: IAgentNextActionPrediction } | undefined {
		const chatId = chat.toString();
		const liveSession = this._chatOwnership.getChatOwner(chatId);
		const session = liveSession ?? this._chatOwnership.findRetainedChatOwner(chatId);
		const nap = liveSession !== undefined
			? this._providerService.getProviderForChat(liveSession, chat)?.nextActionPrediction
			: this._all.find(candidate => candidate.snapshots().some(snapshot => snapshot.chat === chatId));
		return session !== undefined && nap ? { session, nap } : undefined;
	}

	private get _all(): readonly IAgentNextActionPrediction[] {
		return this._providerService.getProviders().flatMap(p => p.nextActionPrediction ? [p.nextActionPrediction] : []);
	}

	snapshots(): readonly IAgentHostNextActionPredictionSnapshot[] {
		return this._all.flatMap(nap => nap.snapshots().flatMap(change => {
			const session = this._ownerOf(change.chat);
			return session !== undefined ? [{ ...change, session }] : [];
		}));
	}

	report(chat: URI, report: IAgentHostNextActionPredictionReport): void {
		this._forChat(chat)?.nap.report(chat, report);
	}

	attribute(chat: URI, turnId: string, take: INextActionSuggestionTake): void {
		this._forChat(chat)?.nap.attribute?.(turnId, take);
	}

	async suggest(chat: URI): Promise<IAgentHostNextActionPredictionSuggestOutcome> {
		return await this._forChat(chat)?.nap.suggest?.(chat) ?? { outcome: 'abstained', reason: 'ineligible' };
	}

	/** Offers a chat's kept reply again after the host restarted, read only for an agent that keeps replies. */
	async restoreKept(session: string, read: () => Promise<IAgentNextActionPredictionChange | undefined>): Promise<void> {
		const nap = this._providerService.getProviderForSession(session)?.nextActionPrediction;
		const kept = nap?.restoreKept && await read();
		if (kept) {
			nap.restoreKept?.(kept);
		}
	}

	updatePresence(clientId: string, presence: readonly IAgentHostNextActionPredictionPresence[]): void {
		for (const nap of this._all) {
			nap.updatePresence(clientId, presence);
		}
		// A client that starts sharing a chat holds the chat's draft, which the runtime then gets from the host's state.
		const shared = this._sharing.get(clientId);
		const sharing = new Set(presence.filter(p => p.shareClientData).map(p => p.chat));
		this._sharing.set(clientId, sharing);
		for (const chat of sharing) {
			const draft = shared?.has(chat) ? undefined : this._sessions.draft(chat);
			if (draft) {
				this.updateInput(URI.parse(chat), clientId, { kind: 'composer', text: draft });
			}
		}
	}

	updateInput(chat: URI, clientId: string, input: Parameters<IAgentNextActionPrediction['updateInput']>[2]): void {
		this._forChat(chat)?.nap.updateInput(chat, clientId, input);
	}

	clientDisconnected(clientId: string): void {
		this._sharing.delete(clientId);
		for (const nap of this._all) {
			nap.clientDisconnected(clientId);
		}
	}
}

/**
 * Serves each chat's suggestions on its `x-vscode-nap:` channel, and takes what each client shows of the chat and what
 * the user did with a suggestion. A client that closes its last channel, or disconnects, no longer shows any chat.
 */
export class NextActionPredictionChannelProvider implements IAgentHostConnectionChannelProvider {
	/** By client, then chat: the channels open on it, and what the client last said it shows of it. */
	private readonly _clients = new Map<string, Map<string, { channels: number; presence?: IAgentHostNextActionPredictionChatPresence }>>();

	constructor(private readonly _nap: Pick<AgentServiceNextActionPrediction, 'onDidChange' | 'snapshots' | 'report' | 'suggest' | 'updatePresence' | 'clientDisconnected'>) { }

	open(channel: string, clientId: string): IAgentHostConnectionChannel {
		const chat = parseNextActionPredictionChannel(channel);
		if (!chat || !isAhpChatChannel(chat)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'A Next Action Prediction channel names an Agent Host chat');
		}
		const chats = this._clients.get(clientId) ?? new Map();
		this._clients.set(clientId, chats);
		const entry = chats.get(chat) ?? { channels: 0 };
		chats.set(chat, entry);
		entry.channels++;
		const onDidAction = new Emitter<IAgentHostConnectionChannelAction>();
		const listener = this._nap.onDidChange(snapshot => {
			if (snapshot.chat === chat) {
				onDidAction.fire({ type: NextActionPredictionActionType.SuggestionsChanged, ...snapshot });
			}
		});
		const current = this._nap.snapshots().find(snapshot => snapshot.chat === chat);
		// The host dispatches to a channel only while it is open, and closes it once.
		return {
			resource: chat,
			state: current ?? { epoch: -1, revision: -1, suggestions: [], served: false },
			onDidAction: onDidAction.event,
			dispatch: action => this._dispatch(clientId, chats, chat, entry, action, settled => onDidAction.fire(settled)),
			dispose: () => {
				listener.dispose();
				onDidAction.dispose();
				if (--entry.channels > 0) {
					return;
				}
				chats.delete(chat);
				if (!chats.size) {
					this._clients.delete(clientId);
					this._nap.clientDisconnected(clientId);
				} else if (entry.presence) {
					this._updatePresence(clientId, chats);
				}
			},
		};
	}

	private _dispatch(clientId: string, chats: ReadonlyMap<string, { presence?: IAgentHostNextActionPredictionChatPresence }>, chat: string, entry: { presence?: IAgentHostNextActionPredictionChatPresence }, action: IAgentHostConnectionChannelAction, reply: (action: IAgentHostConnectionChannelAction) => void): void {
		switch (action.type) {
			case NextActionPredictionActionType.PresenceChanged: {
				const { content } = nextActionPredictionPresenceChangedValidator.validate(action);
				if (content) {
					entry.presence = content.presence;
					this._updatePresence(clientId, chats);
				}
				break;
			}
			case NextActionPredictionActionType.InteractionReported: {
				const { content } = nextActionPredictionInteractionReportedValidator.validate(action);
				if (content) {
					// Synchronous up to the runtime call, so an `applied` answer is registered before the client's next message.
					this._nap.report(URI.parse(chat, true), content.report);
				}
				break;
			}
			case NextActionPredictionActionType.SuggestionRequested: {
				const { content } = nextActionPredictionSuggestionRequestedValidator.validate(action);
				if (content) {
					void this._nap.suggest(URI.parse(chat, true)).then(outcome => reply({ type: NextActionPredictionActionType.SuggestionRequestSettled, id: content.id, ...outcome }));
				}
				break;
			}
		}
	}

	private _updatePresence(clientId: string, chats: ReadonlyMap<string, { presence?: IAgentHostNextActionPredictionChatPresence }>): void {
		this._nap.updatePresence(clientId, [...chats].flatMap(([chat, { presence }]) => presence ? [{ ...presence, chat }] : []));
	}
}
