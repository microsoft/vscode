/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { searchChatMessages } from '../../../../platform/agentHost/common/chatMessageSearch.js';
import { RemoteAgentHostConnectionStatus } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ChatMessageSearchResult, SearchCompletionReason, SearchLifecycleStatus, SearchResultKind } from '../../../../platform/agentHost/common/state/protocol/channels-search/state.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { isRequestVM, isResponseVM } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { whenChatWidgetForSession } from '../../../../workbench/contrib/sessions/browser/chat/chatWidgetUtils.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IAgentHostSessionsProvider, isAgentHostProvider } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession } from '../../../../workbench/services/sessions/common/session.js';

interface IChatSearchTarget {
	readonly session: ISession;
	readonly chat: URI;
	readonly backendChat: URI;
}

export interface ISessionsChatMatch {
	readonly connection: IAgentConnection;
	readonly host: string;
	readonly target: IChatSearchTarget;
	readonly result: ChatMessageSearchResult;
}

export interface ISessionsChatSearchResults {
	readonly matches: readonly ISessionsChatMatch[];
	readonly summary: string;
}

const maxResults = 100;
const chatsPerRequest = 32;

function connectedHost(provider: IAgentHostSessionsProvider): IAgentConnection | undefined {
	return !provider.connectionStatus || RemoteAgentHostConnectionStatus.isConnected(provider.connectionStatus.get())
		? provider.getAgentConnection?.() : undefined;
}

function isListedChat(chat: IChat): boolean {
	return chat.interactivity.get() !== ChatInteractivity.Hidden && chat.origin?.kind !== ChatOriginKind.Tool;
}

/** Search only the chat URIs that visible session providers can map back to an exact chat in this window. */
export class SessionsChatSearch {
	private openSequence = 0;

	constructor(
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IChatWidgetService private readonly widgets: IChatWidgetService,
	) { }

	async search(text: string, token: CancellationToken): Promise<ISessionsChatSearchResults> {
		CancellationToken.throwIfCanceled(token);
		const hosts = new Map<IAgentConnection, { label: string; targets: Map<string, IChatSearchTarget> }>();
		const disconnected = new Set<string>();
		const unsupported = new Set<string>();
		const unlisted = new Set<string>();
		const failed = new Set<string>();
		const hostFor = (provider: IAgentHostSessionsProvider) => {
			const connection = connectedHost(provider);
			if (!connection) {
				disconnected.add(provider.label);
			} else if (!connection.openChatMessageSearch) {
				unsupported.add(provider.label);
			} else {
				let host = hosts.get(connection);
				if (!host) {
					host = { label: provider.label, targets: new Map() };
					hosts.set(connection, host);
				}
				if (provider.sessionListVersion?.get() === 0) {
					unlisted.add(provider.label);
				}
				return host;
			}
			return undefined;
		};
		for (const provider of this.providers.getProviders({ includeSessionBackends: true })) {
			if (isAgentHostProvider(provider)) {
				hostFor(provider);
			}
		}
		for (const session of this.management.getSessions()) {
			const provider = this.providers.getProvider(session.providerId, session.sessionId);
			if (!provider) {
				continue;
			}
			if (!isAgentHostProvider(provider)) {
				unsupported.add(provider.label);
				continue;
			}
			const host = hostFor(provider);
			if (!host) {
				continue;
			}
			for (const chat of session.chats.get()) {
				if (!isListedChat(chat)) {
					continue;
				}
				const backendChat = provider.getBackendChatResource(chat.resource);
				if (backendChat) {
					host.targets.set(backendChat.toString(), { session, chat: chat.resource, backendChat });
				} else {
					unlisted.add(host.label);
				}
			}
		}

		let limited = false;
		const groups = await Promise.all([...hosts].map(async ([connection, { label, targets }]) => {
			const matches: ISessionsChatMatch[] = [];
			const chats = [...targets.values()].map(item => item.backendChat);
			for (let start = 0; start < chats.length; start += chatsPerRequest) {
				CancellationToken.throwIfCanceled(token);
				if (matches.length >= maxResults) {
					limited = true;
					break;
				}
				try {
					const openSearch = connection.openChatMessageSearch;
					if (!openSearch) {
						disconnected.add(label);
						break;
					}
					const state = await searchChatMessages(openSearch, chats.slice(start, start + chatsPerRequest), { text, maxResults: maxResults - matches.length }, token);
					if (state.lifecycle.status === SearchLifecycleStatus.Failed) {
						failed.add(label);
					} else if (state.lifecycle.status === SearchLifecycleStatus.Completed && state.lifecycle.reason === SearchCompletionReason.LimitReached) {
						limited = true;
					}
					// Scores are comparable within one search, not across requests or hosts.
					for (const result of [...state.results].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))) {
						const target = targets.get(result.resource);
						if (result.kind === SearchResultKind.ChatMessage && target) {
							matches.push({ result, target, connection, host: label });
						}
					}
				} catch {
					CancellationToken.throwIfCanceled(token);
					failed.add(label);
				}
			}
			return matches;
		}));
		CancellationToken.throwIfCanceled(token);
		const all = groups.flat();
		const matches = all.slice(0, maxResults);
		const searched = [...hosts.values()].some(host => host.targets.size);
		const message = !searched ? localize('chatSearch.unavailable', "No searchable chats are available.")
			: limited || all.length > matches.length ? localize('chatSearch.limited', "Matches shown: {0}. More may exist.", matches.length)
				: matches.length === 1 ? localize('chatSearch.one', "1 match in searched chats.")
					: localize('chatSearch.matches', "{0} matches in searched chats.", matches.length);
		const summary = [
			message,
			disconnected.size && localize('chatSearch.disconnected', "Not connected: {0}.", [...disconnected].join(', ')),
			unsupported.size && localize('chatSearch.unsupported', "Chat search is not supported by: {0}.", [...unsupported].join(', ')),
			unlisted.size && localize('chatSearch.unlisted', "Some chats have not been listed by: {0}.", [...unlisted].join(', ')),
			failed.size && localize('chatSearch.failed', "Search did not finish on: {0}.", [...failed].join(', ')),
		].filter(Boolean).join(' ');
		return { matches, summary };
	}

	async open(match: ISessionsChatMatch): Promise<void> {
		const sequence = ++this.openSequence;
		const { session: previous, chat, backendChat } = match.target;
		const session = this.management.getSessions().find(candidate => candidate.sessionId === previous.sessionId && isEqual(candidate.resource, previous.resource));
		const provider = session && this.providers.getProvider(session.providerId, session.sessionId);
		if (!session || !provider || !isAgentHostProvider(provider) || connectedHost(provider) !== match.connection
			|| !session.chats.get().some(item => isEqual(item.resource, chat) && isListedChat(item)) || !isEqual(provider.getBackendChatResource(chat), backendChat)) {
			throw new Error(localize('chatSearch.chatGone', "This chat is no longer available. Run the search again."));
		}
		await this.sessions.openChat(session, chat, { source: 'link' });
		const widget = await whenChatWidgetForSession(this.widgets, chat, { supportsInputRequests: true, visibleOnly: true });
		if (sequence !== this.openSequence) {
			throw new CancellationError();
		}
		const view = widget?.viewModel;
		const missing = () => new Error(localize('chatSearch.turnGone', "The matching turn could not be loaded in this chat."));
		if (!widget || !view || !isEqual(view.sessionResource, chat)) {
			throw missing();
		}
		const checkTarget = () => {
			if (sequence !== this.openSequence || !widget.visible || widget.viewModel !== view) {
				throw new CancellationError();
			}
		};
		checkTarget();
		const id = match.result.turnId;
		const { model } = view;
		const findTurn = () => view.getItems().find(item => isRequestVM(item) && item.id === id || isResponseVM(item) && item.requestId === id);
		const visited = new Set<string>();
		while (!findTurn() && !model.deferredResponseIds?.get().has(id)) {
			const cursor = model.olderHistoryCursor?.get();
			if (!model.loadOlderHistory || !cursor || model.olderHistoryUnavailable?.get() || visited.has(cursor)) {
				throw missing();
			}
			visited.add(cursor);
			await model.loadOlderHistory();
			checkTarget();
		}
		if (model.deferredResponseIds?.get().has(id)) {
			await model.loadDeferredResponse?.(id);
			checkTarget();
		}
		const item = findTurn();
		if (!item || model.deferredResponseIds?.get().has(id)) {
			throw missing();
		}
		widget.reveal(item);
		widget.focus(item);
	}
}
