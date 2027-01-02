/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICopilotHomeService } from '../../../../services/environment/common/copilotHomeService.js';
import { ISession, SessionStatus } from '../../../../services/sessions/common/session.js';
import { buildHostLocalEventsPath, COPILOT_CLI_EH_SCHEME } from '../../../chat/browser/copilotCliEventsUri.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

/**
 * The agent host a chat or session runs on, or `undefined` when it does not run
 * on an agent host the window knows, such as a Copilot Cloud chat.
 */
function getAgentHost(resource: URI, connectionsService: IAgentHostConnectionsService): string | undefined {
	// Legacy extension-host Copilot CLI sessions are not agent host sessions, but keep their event logs on this machine.
	return connectionsService.resolveSessionResourceIdentity(resource)?.connectionAuthority
		?? (resource.scheme === COPILOT_CLI_EH_SCHEME ? AMBIENT_AGENT_HOST_AUTHORITY : undefined);
}

/**
 * Whether a chat in `currentSession` can reference other sessions. Only Agent Host
 * chats, local or remote and with any harness, turn a session reference into an
 * event log the agent can read; other chats, such as Copilot Cloud chats, cannot
 * read logs on this machine or on a remote agent host.
 */
export function canReferenceSessions(currentSession: URI | undefined, connectionsService: IAgentHostConnectionsService): currentSession is URI {
	return !!currentSession && !!connectionsService.resolveSessionResourceIdentity(currentSession);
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
	connectionsService: IAgentHostConnectionsService,
	copilotHomeService: ICopilotHomeService,
	remoteAgentHostService: IRemoteAgentHostService,
): ISession[] {
	if (!canReferenceSessions(currentSession, connectionsService)) {
		return [];
	}
	const currentHost = connectionsService.resolveSessionResourceIdentity(currentSession)?.connectionAuthority;
	const connections = remoteAgentHostService.connections.filter(connection => RemoteAgentHostConnectionStatus.isConnected(connection.status));
	const inFlight = sessionsManagementService.getInFlightNewSessionRequests();
	return sessionsManagementService.getSessions()
		.filter(session =>
			// A session still sending its first message has no event log yet.
			session.status.get() !== SessionStatus.Untitled
			&& !inFlight.some(pending => isEqual(pending.resource, session.resource))
			&& getAgentHost(session.resource, connectionsService) === currentHost
			// A remote host's event logs can only be read while it is connected.
			&& !!buildHostLocalEventsPath(
				session.resource,
				copilotHomeService.home,
				authority => connections.find(connection => agentHostAuthority(connection.address) === authority),
			))
		.sort((a, b) => b.updatedAt.get().getTime() - a.updatedAt.get().getTime());
}
