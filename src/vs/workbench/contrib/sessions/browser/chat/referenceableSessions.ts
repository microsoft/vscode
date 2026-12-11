/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { AMBIENT_AGENT_HOST_AUTHORITY } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { findRemoteAgentHostSessionTypeAuthority, isRemoteAgentHostSessionType } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICopilotHomeService } from '../../../../services/environment/common/copilotHomeService.js';
import { ISession, SessionStatus } from '../../../../services/sessions/common/session.js';
import { buildHostLocalEventsPath } from '../../../chat/browser/copilotCliEventsUri.js';
import { isLocalAgentHostTarget } from '../../../chat/common/chatSessionsService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

/**
 * Whether a chat in `currentSession` can reference other sessions. Only Agent Host
 * chats, local or remote and with any harness, turn a session reference into an
 * event log the agent can read; other chats, such as Copilot Cloud chats, cannot
 * read logs on this machine or on a remote agent host.
 */
export function canReferenceSessions(currentSession: URI | undefined): currentSession is URI {
	return !!currentSession && (isLocalAgentHostTarget(currentSession.scheme) || isRemoteAgentHostSessionType(currentSession.scheme));
}

/**
 * Lists, newest first, the sessions a chat in `currentSession` can reference:
 * Copilot CLI sessions on the same host whose event log exists.
 *
 * A session reference reaches the agent as the path of the referenced session's
 * event log on that session's host, so the agent can only read references to
 * sessions on the host it runs on. Shared by `#session` completions and the
 * Agents window's "Sessions..." picker so that both offer the same sessions.
 */
export function getReferenceableSessions(
	currentSession: URI | undefined,
	sessionsManagementService: ISessionsManagementService,
	copilotHomeService: ICopilotHomeService,
	remoteAgentHostService: IRemoteAgentHostService,
): ISession[] {
	if (!canReferenceSessions(currentSession)) {
		return [];
	}
	const connections = remoteAgentHostService.connections;
	// Only Copilot CLI sessions pass the event log check below, and the local ones keep their logs on this machine.
	const getHost = (resource: URI) => isRemoteAgentHostSessionType(resource.scheme)
		? findRemoteAgentHostSessionTypeAuthority(resource.scheme, connections.map(connection => agentHostAuthority(connection.address)))
		: AMBIENT_AGENT_HOST_AUTHORITY;
	const currentHost = getHost(currentSession);
	if (!currentHost) {
		// A remote chat whose host is not connected cannot read any event log.
		return [];
	}
	const inFlight = sessionsManagementService.getInFlightNewSessionRequests();
	return sessionsManagementService.getSessions()
		.filter(session =>
			// A session still sending its first message has no event log yet.
			session.status.get() !== SessionStatus.Untitled
			&& !inFlight.some(pending => isEqual(pending.resource, session.resource))
			&& getHost(session.resource) === currentHost
			&& !!buildHostLocalEventsPath(
				session.resource,
				copilotHomeService.home,
				authority => connections.find(connection => agentHostAuthority(connection.address) === authority),
			))
		.sort((a, b) => b.updatedAt.get().getTime() - a.updatedAt.get().getTime());
}
