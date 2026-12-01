/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import type { IAgent, IAgentNextActionPrediction } from '../common/agent.js';
import type { AgentHostNextActionPredictionCommandRequest, AgentHostNextActionPredictionCommandResult, AgentHostNextActionPredictionEditDecision, IAgentHostNextActionActivityEvent, IAgentHostNextActionPredictionPresence, IAgentHostNextActionPredictionReport, IAgentHostNextActionPredictionSessionsRequest, IAgentHostNextActionPredictionSessionsResult, IAgentHostNextActionPredictionSnapshot, IAgentHostNextActionPredictionSuggestRequest, IAgentHostNextActionPredictionSuggestResult } from '../common/agentHostNextActionPrediction.js';
import type { IAgentServiceNextActionPrediction } from '../common/agentService.js';
import type { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';
import type { IAgentHostProviderService } from './agentHostProviderService.js';

/**
 * Routes Next Action Prediction between the host's clients and its providers by chat, and adds each chat's owning
 * session to the providers' snapshots. Presence, activity and disconnects go to every provider that serves it.
 */
export class AgentServiceNextActionPrediction extends Disposable implements IAgentServiceNextActionPrediction {
	private readonly _onDidChange = this._register(new Emitter<IAgentHostNextActionPredictionSnapshot>());
	readonly onDidChange = this._onDidChange.event;

	constructor(
		private readonly _providerService: IAgentHostProviderService,
		private readonly _chatOwnership: IAgentHostChatOwnershipService,
	) {
		super();
		for (const provider of this._providerService.getProviders()) {
			this._listen(provider);
		}
		this._register(this._providerService.onDidRegisterProvider(provider => this._listen(provider)));
	}

	private _listen(provider: IAgent): void {
		const nap = provider.nextActionPrediction;
		if (nap) {
			this._register(nap.onDidChange(change => {
				const session = this._chatOwnership.getChatOwner(change.chat);
				if (session !== undefined) {
					this._onDidChange.fire({ ...change, session });
				}
			}));
		}
	}

	private _forChat(chat: URI): { readonly session: string; readonly nap: IAgentNextActionPrediction } | undefined {
		const session = this._chatOwnership.getChatOwner(chat.toString());
		const nap = session !== undefined ? this._providerService.getProviderForChat(session, chat)?.nextActionPrediction : undefined;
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
			const session = this._chatOwnership.getChatOwner(change.chat);
			return session !== undefined ? [{ ...change, session }] : [];
		}));
	}

	async suggest(chat: URI, request: IAgentHostNextActionPredictionSuggestRequest): Promise<IAgentHostNextActionPredictionSuggestResult | undefined> {
		return this._forChat(chat)?.nap.suggest(chat, request);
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

	reportEditDecision(chat: URI, uris: readonly string[], decision: AgentHostNextActionPredictionEditDecision): void {
		this._forChat(chat)?.nap.reportEditDecision(chat, uris, decision);
	}

	reportArchived(chat: URI, archived: boolean): void {
		this._forChat(chat)?.nap.reportArchived(chat, archived);
	}

	reportActivity(events: readonly IAgentHostNextActionActivityEvent[]): void {
		for (const nap of this._all) {
			nap.reportActivity(events);
		}
	}

	async reportSessions(chat: URI, request: IAgentHostNextActionPredictionSessionsRequest): Promise<IAgentHostNextActionPredictionSessionsResult> {
		return this._forChat(chat)?.nap.reportSessions(chat, request) ?? { wanted: [] };
	}

	async command<R extends AgentHostNextActionPredictionCommandRequest>(chat: URI, request: R): Promise<AgentHostNextActionPredictionCommandResult<R> | undefined> {
		return this._forChat(chat)?.nap.command(chat, request);
	}

	clientDisconnected(clientId: string): void {
		for (const nap of this._all) {
			nap.clientDisconnected(clientId);
		}
	}
}
