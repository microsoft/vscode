/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import type { IAgent, IAgentNextActionPrediction, IAgentSessionMetadata } from '../common/agent.js';
import type { IAgentHostNextActionPredictionPresence, IAgentHostNextActionPredictionReport, IAgentHostNextActionPredictionSnapshot, IAgentHostNextActionReportedSession, IAgentHostNextActionReportedTurn } from '../common/agentHostNextActionPrediction.js';
import type { IAgentServiceNextActionPrediction } from '../common/agentService.js';
import { isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript } from '../common/meta/agentMessageMeta.js';
import { MessageKind, readSessionGitState, ResponsePartKind, type Turn } from '../common/state/sessionState.js';
import type { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';
import type { IAgentHostProviderService } from './agentHostProviderService.js';

const REPORTED_SESSIONS_MS = 7 * 86_400_000;
const LATEST_TURNS = 3;
const REPORT_SESSIONS_DEBOUNCE_MS = 2_000;

export interface IAgentServiceNextActionPredictionSessions {
	readonly onDidChange: Event<{ readonly session: string }>;
	list(): Promise<readonly IAgentSessionMetadata[]>;
	readTurns(session: URI): Promise<readonly Turn[]>;
}

export function reportedTurns(turns: readonly Turn[]): IAgentHostNextActionReportedTurn[] {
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

/**
 * Routes Next Action Prediction between the host's clients and its providers by chat, and adds each chat's owning
 * session to the providers' snapshots. Presence and disconnects go to every provider that serves it.
 */
export class AgentServiceNextActionPrediction extends Disposable implements IAgentServiceNextActionPrediction {
	private readonly _onDidChange = this._register(new Emitter<IAgentHostNextActionPredictionSnapshot>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _sessionsScheduler = this._register(new RunOnceScheduler(() => this._all.forEach(nap => nap.reportSessions(this._readSessions)), REPORT_SESSIONS_DEBOUNCE_MS));
	private _turns = new Map<string, { readonly updatedAt: number; readonly turns: IAgentHostNextActionReportedTurn[] }>();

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
		this._register(this._sessions.onDidChange(({ session }) => {
			if (this._isReported(session)) {
				this._sessionsScheduler.schedule();
			}
		}));
	}

	private _isReported(session: URI | string): boolean {
		const provider = this._providerService.getProviderForSession(session);
		return !!provider && !provider.nextActionPrediction;
	}

	private readonly _readSessions = async (): Promise<IAgentHostNextActionReportedSession[]> => {
		const since = Date.now() - REPORTED_SESSIONS_MS;
		const sessions: IAgentHostNextActionReportedSession[] = [];
		const read = new Map<string, { readonly updatedAt: number; readonly turns: IAgentHostNextActionReportedTurn[] }>();
		for (const s of await this._sessions.list()) {
			if (s.modifiedTime < since || !this._isReported(s.session)) {
				continue;
			}
			const id = s.session.toString();
			const cached = this._turns.get(id);
			const known = cached?.updatedAt === s.modifiedTime ? cached : await this._sessions.readTurns(s.session).then(turns => ({ updatedAt: s.modifiedTime, turns: reportedTurns(turns) }), () => undefined);
			if (known) {
				read.set(id, known);
			}
			const git = readSessionGitState(s._meta);
			sessions.push({
				id,
				title: s.summary ?? '',
				updatedAt: s.modifiedTime,
				...(git?.githubOwner && git.githubRepo ? { repository: `${git.githubOwner}/${git.githubRepo}` } : {}),
				...(git?.branchName ? { branch: git.branchName } : {}),
				turns: known?.turns ?? [],
			});
		}
		this._turns = read;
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

	async get(chat: URI): Promise<IAgentHostNextActionPredictionSnapshot | undefined> {
		const target = this._forChat(chat);
		const snapshot = await target?.nap.get(chat);
		return target && snapshot ? { ...snapshot, session: target.session } : undefined;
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

	updatePresence(clientId: string, presence: readonly IAgentHostNextActionPredictionPresence[]): void {
		for (const nap of this._all) {
			nap.updatePresence(clientId, presence);
		}
	}

	updateInput(chat: URI, clientId: string, input: Parameters<IAgentNextActionPrediction['updateInput']>[2]): void {
		this._forChat(chat)?.nap.updateInput(chat, clientId, input);
	}

	clientDisconnected(clientId: string): void {
		for (const nap of this._all) {
			nap.clientDisconnected(clientId);
		}
	}
}
