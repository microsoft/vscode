/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableFromEvent } from '../../../../base/common/observable.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AgentHostNextActionPredictionContribution } from '../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostNextActionPrediction.js';
import { NO_FIDELITY, providerOf } from '../../../../workbench/contrib/chat/browser/sessionObserver/chatSessionObserverService.js';
import { IChatSessionAttentionService, IChatSessionObservedInfo, IChatSessionObserverService } from '../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChat, ISession, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';

/** An Agents Window chat for the observed session list; undefined while untitled. */
export function observedInfoOf(s: ISession, chat: IChat, reader?: IReader): IChatSessionObservedInfo | undefined {
	const status = chat.status.read(reader);
	if (status === SessionStatus.Untitled) {
		return undefined;
	}
	const resource = chat.resource;
	const identity = providerOf(resource, s.providerId);
	const { provider } = identity;
	const harness = provider === 'agentHost' ? chat.harness ?? s.harness ?? identity.harness : identity.harness;
	const cloud = provider === 'cloud';
	const createdAt = chat.createdAt.getTime();
	const branch = s.branch?.read(reader);
	const folder = chat.workspace.read(reader)?.folders[0]?.root;
	return {
		resource,
		provider,
		...(harness ? { harness } : {}),
		title: chat.title.read(reader),
		status: status === SessionStatus.InProgress ? 'working' : status === SessionStatus.NeedsInput ? 'question' : status === SessionStatus.Error ? 'failed' : 'waiting',
		createdAt,
		lastActivityAt: Math.max(createdAt, chat.updatedAt.read(reader)?.getTime() ?? 0),
		readState: { isRead: chat.isRead.read(reader) },
		archived: chat.isArchived.read(reader),
		...(folder ? { workspace: { folder } } : {}),
		...(branch ? { repository: { remoteUrl: '', branch } } : {}),
		capabilities: { steering: !cloud, queueing: !cloud, inputSuggestions: true, questions: !cloud, planReview: !cloud },
		fidelity: NO_FIDELITY,
	};
}

export class SessionObserverList extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _sessions: IObservable<readonly ISession[]>;

	constructor(sessions: ISessionsManagementService) {
		super();
		this._sessions = observableFromEvent(this, sessions.onDidChangeSessions, () => [...sessions.getSessions()]);
		this._register(autorun(reader => {
			this._getSessions(reader);
			this._onDidChange.fire();
		}));
	}

	getSessions(): readonly IChatSessionObservedInfo[] {
		return this._getSessions(undefined);
	}

	private _getSessions(reader: IReader | undefined): IChatSessionObservedInfo[] {
		const result: IChatSessionObservedInfo[] = [];
		for (const session of this._sessions.read(reader)) {
			const main = session.mainChat.read(reader);
			const seen = new Set<string>();
			for (const chat of [main, ...session.chats.read(reader)]) {
				const key = chat.resource.toString();
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);
				const info = observedInfoOf(session, chat, reader);
				if (info) {
					result.push(info);
				}
			}
		}
		return result;
	}
}

/**
 * The Agents Window lists its sessions through the sessions management service, not the agent
 * sessions model the observer reads, so Next Action Prediction there would otherwise see none of
 * its older sessions (its related-session context, for one).
 */
export class SessionObserverListContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessionObserverList';

	constructor(
		@IChatSessionObserverService observer: IChatSessionObserverService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@ISessionsService sessionsService: ISessionsService,
		@IChatSessionAttentionService attention: IChatSessionAttentionService,
	) {
		super();
		this._register(observer.registerSessionList(this._register(new SessionObserverList(sessions))));
		this._register(attention.registerSessionOpener(async resource => {
			const target = sessions.getSessionForChatResource(resource);
			if (target) {
				await sessionsService.openChat(target.session, target.chat.resource, { source: 'notification' });
			} else {
				await sessionsService.openSession(resource, { source: 'notification' });
			}
		}));
	}
}

registerWorkbenchContribution2(SessionObserverListContribution.ID, SessionObserverListContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentHostNextActionPredictionContribution.ID, AgentHostNextActionPredictionContribution, WorkbenchPhase.AfterRestored);
