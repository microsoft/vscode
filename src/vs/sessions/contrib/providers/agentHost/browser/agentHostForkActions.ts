/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ForkConversationAction, IForkConversationOptions } from '../../../../../workbench/contrib/chat/browser/actions/chatForkActions.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatSessionForkError, IChatSessionRequestHistoryItem } from '../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { ChatAgentLocation } from '../../../../../workbench/contrib/chat/common/constants.js';
import { isAgentHostProviderId } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IFocusedSessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { IForkChatOptions } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';

registerAction2(class extends ForkConversationAction {
	protected override _captureForkNavigation(accessor: ServicesAccessor): () => boolean {
		const sessionsService = accessor.get(ISessionsService);
		const focusedSessionHostService = accessor.get(IFocusedSessionHostService);
		const navigationRequest = sessionsService.navigationRequest.get();
		const focusedHost = focusedSessionHostService.focusedHost.get();
		const activeSession = focusedHost.session.get();
		const activeChat = focusedHost.chat.get();
		// Opens the fork only while the focused host still shows the session and chat it was forked from.
		return () => sessionsService.navigationRequest.get() === navigationRequest
			&& focusedSessionHostService.focusedHost.get() === focusedHost
			&& focusedHost.session.get() === activeSession
			&& focusedHost.chat.get() === activeChat;
	}

	protected override async _tryForkAsChat(instantiationService: IInstantiationService, sourceSessionResource: URI, request: IChatSessionRequestHistoryItem | undefined, options?: IForkConversationOptions, canOpenFork: () => boolean = () => true): Promise<boolean> {
		return instantiationService.invokeFunction(async accessor => {
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			const sessionsService = accessor.get(ISessionsService);
			const chatService = accessor.get(IChatService);
			const logService = accessor.get(ILogService);

			const session = sessionsManagementService.getSession(sourceSessionResource)
				?? sessionsManagementService.getSessionForChatResource(sourceSessionResource)?.session;
			if (!session?.capabilities.get().supportsMultipleChats || !isAgentHostProviderId(session.providerId)) {
				return false;
			}

			// A chat forked from the Sessions list may not be loaded; its history decides where the fork starts.
			const reference = chatService.getSession(sourceSessionResource) ? undefined : await chatService.acquireOrLoadSession(sourceSessionResource, ChatAgentLocation.Chat, CancellationToken.None, 'AgentHostForkActions');
			const requests = chatService.getSession(sourceSessionResource)?.getRequests();
			reference?.dispose();
			let turnId: string | undefined;
			if (request) {
				const requestIdx = requests?.findIndex(r => r.id === request.id) ?? -1;
				if (requestIdx <= 0) {
					return false;
				}
				turnId = requests![requestIdx - 1].id;
			} else {
				turnId = requests?.at(-1)?.id;
			}
			if (!turnId) {
				return false;
			}

			const forkOptions: IForkChatOptions | undefined = options?.title !== undefined || options?.initialMessage !== undefined
				? { ...(options.title !== undefined ? { title: options.title } : {}), ...(options.initialMessage !== undefined ? { initialMessage: options.initialMessage } : {}) }
				: undefined;
			const newChat = await sessionsManagementService.forkChatInSession(session, sourceSessionResource, turnId, forkOptions);
			try {
				if (canOpenFork()) {
					if (options?.toSide) {
						await sessionsService.openChatToSide(session, newChat.resource, { referenceChatResource: sourceSessionResource });
					} else {
						await sessionsService.openChat(session, newChat.resource, { referenceChatResource: sourceSessionResource });
					}
				}
			} catch (error) {
				if (options?.initialMessage) {
					throw new ChatSessionForkError(newChat.resource, error);
				}
				throw error;
			}
			logService.trace(`[AgentHostSessions] Forked conversation into new chat ${newChat.resource.toString()} in session ${session.sessionId}`);
			return true;
		});
	}

	protected override _openForkedSession(instantiationService: IInstantiationService, parentSessionResource: URI, forkedSessionResource: URI, options?: IForkConversationOptions, canOpenFork: () => boolean = () => true): Promise<void> {
		return instantiationService.invokeFunction(async accessor => {
			if (!canOpenFork()) {
				return;
			}
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			const sessionsService = accessor.get(ISessionsService);
			const logService = accessor.get(ILogService);

			const parentSession = sessionsManagementService.getSession(parentSessionResource)
				?? sessionsManagementService.getSessionForChatResource(parentSessionResource)?.session;
			if (!parentSession) {
				logService.error(`Parent session ${parentSessionResource.toString()} not found when forking conversation`);
				return super._openForkedSession(instantiationService, parentSessionResource, forkedSessionResource, options, canOpenFork);
			}

			// Inspect a prompt fork's peer directly instead of waiting for a top-level session row.
			const forkedChat = options?.initialMessage
				? sessionsManagementService.getSessionForChatResource(forkedSessionResource)
				: undefined;
			if (forkedChat?.session === parentSession) {
				if (options?.toSide) {
					await sessionsService.openChatToSide(parentSession, forkedSessionResource, { referenceChatResource: parentSessionResource });
				} else {
					await sessionsService.openChat(parentSession, forkedSessionResource, { referenceChatResource: parentSessionResource });
				}
				return;
			}

			if (!sessionsManagementService.getSession(forkedSessionResource)) {
				let listener: IDisposable | undefined;
				const appeared = await raceTimeout(new Promise<boolean>(resolve => {
					listener = sessionsManagementService.onDidChangeSessions(() => {
						if (sessionsManagementService.getSession(forkedSessionResource)) {
							resolve(true);
						}
					});
				}), 30_000);
				listener?.dispose();

				if (!appeared) {
					logService.error(`Forked session ${forkedSessionResource.toString()} did not appear within timeout`);
					throw new Error(localize('chat.fork.targetDidNotAppear', "The forked chat did not appear, so it was most likely never created."));
				}
			}
			if (!canOpenFork()) {
				return;
			}
			if (options?.toSide) {
				const forkedSession = sessionsManagementService.getSession(forkedSessionResource);
				if (!forkedSession) {
					throw new Error(`Forked session ${forkedSessionResource.toString()} is no longer available`);
				}
				await sessionsService.openSessionToSide(forkedSession, { source: 'fork', referenceSessionId: parentSession.sessionId });
			} else {
				await sessionsService.openSession(forkedSessionResource, { source: 'fork' });
			}
		});
	}
});
