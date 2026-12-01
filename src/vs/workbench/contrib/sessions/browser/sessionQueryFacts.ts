/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IReader } from '../../../../base/common/observable.js';
import { getGitHubPullRequestRefs, ISession, sessionHasChanges, SessionStatus } from '../../../services/sessions/common/session.js';
import { ISessionQueryFacts, SessionQueryStatus } from '../common/sessionQuery.js';
import { ISessionTagsEntry } from './sessionTagsService.js';
import { getSessionNeedsYou } from '../common/sessionNeedsYou.js';

function toQueryStatus(status: SessionStatus): SessionQueryStatus {
	switch (status) {
		case SessionStatus.InProgress: return 'working';
		case SessionStatus.NeedsInput: return 'needs-input';
		case SessionStatus.Error: return 'error';
		case SessionStatus.Untitled: return 'draft';
		default: return 'done';
	}
}

/** The facts a {@link ISessionQuery} asks about `session`. */
export function getSessionQueryFacts(session: ISession, entry: ISessionTagsEntry | undefined, pinned: boolean, groupName: string | undefined, reader: IReader | undefined): ISessionQueryFacts {
	const workspace = session.workspace.read(reader);
	const gitHubInfo = workspace?.folders[0]?.gitRepository?.gitHubInfo?.read(reader);
	return {
		title: session.title.read(reader),
		tags: entry?.tags ?? [],
		priority: entry?.priority,
		workspace: workspace?.label.toLowerCase(),
		repository: gitHubInfo ? `${gitHubInfo.owner}/${gitHubInfo.repo}`.toLowerCase() : undefined,
		status: toQueryStatus(session.status.read(reader)),
		unread: !session.isRead.read(reader),
		needsYou: !!getSessionNeedsYou(session, reader),
		pinned,
		archived: session.isArchived.read(reader),
		quickChat: session.isQuickChat?.read(reader) ?? false,
		pullRequestStates: getGitHubPullRequestRefs(gitHubInfo).map(ref => (ref.liveState ?? ref.state ?? 'open').toLowerCase()),
		hasChanges: sessionHasChanges(session, reader),
		harness: session.harness,
		environment: session.environment,
		group: groupName?.toLowerCase(),
		createdAt: session.createdAt.getTime(),
		updatedAt: session.updatedAt.read(reader).getTime(),
	};
}
