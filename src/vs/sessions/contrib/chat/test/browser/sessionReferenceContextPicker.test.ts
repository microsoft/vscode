/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService, IAgentHostSessionIdentity } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { findRemoteAgentHostSessionTypeAuthority, remoteAgentHostSessionTypeId } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { isChatContextPickerPickItem } from '../../../../../workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { IChatWidget } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatAgentLocation } from '../../../../../workbench/contrib/chat/common/constants.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ICopilotHomeService } from '../../../../../workbench/services/environment/common/copilotHomeService.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionReferenceContextPickerPick } from '../../browser/sessionReferenceContextPicker.js';

suite('SessionReferenceContextPicker', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const remoteAddress = 'vscode-remote://wsl+Ubuntu';
	const remoteAuthority = agentHostAuthority(remoteAddress);
	const reconnectingAddress = 'vscode-remote://wsl+Debian';
	const reconnectingAuthority = agentHostAuthority(reconnectingAddress);

	function session(resource: string, title: string, updatedAt: number, status = SessionStatus.Completed): ISession {
		return upcastPartial<ISession>({
			resource: URI.parse(resource),
			title: observableValue('test', title),
			updatedAt: observableValue('test', new Date(updatedAt)),
			status: observableValue('test', status),
			icon: Codicon.comment,
		});
	}

	const localCurrent = session('agent-host-copilotcli:/local-current', 'Local Current', 3);
	const inFlight = session('agent-host-copilotcli:/in-flight', 'Sending', 8, SessionStatus.InProgress);
	const sessions = [
		session('agent-host-copilotcli:/older', 'Local Older', 1),
		localCurrent,
		session('copilotcli:/newest', 'Local Newest', 4),
		// No Copilot CLI event log.
		session('agent-host-claude:/claude', 'Local Claude', 5),
		// Not sent yet, or still sending its first message: no event log yet.
		session('agent-host-copilotcli:/draft', '', 7, SessionStatus.Untitled),
		inFlight,
		session(`${remoteAgentHostSessionTypeId(remoteAuthority, 'copilotcli')}:/remote`, 'Remote Copilot', 2),
		session(`${remoteAgentHostSessionTypeId(reconnectingAuthority, 'copilotcli')}:/remote`, 'Reconnecting Copilot', 2),
		session(`${remoteAgentHostSessionTypeId('disconnected', 'copilotcli')}:/remote`, 'Disconnected Copilot', 2),
	];
	const picker = new SessionReferenceContextPickerPick(
		upcastPartial<ISessionsManagementService>({
			getSessions: () => sessions,
			getInFlightNewSessionRequests: () => [inFlight],
			// A peer chat's resource is its owning session's resource with a chat id fragment.
			getSessionForChatResource: resource => {
				const owner = sessions.find(candidate => isEqual(candidate.resource, resource.with({ fragment: '' })));
				return owner && { session: owner, chat: upcastPartial<IChat>({ resource }) };
			},
		}),
		upcastPartial<IAgentHostConnectionsService>({
			// The host knows its local sessions, and remote sessions on hosts it has a connection or resolution policy for.
			resolveSessionResourceIdentity: resource => {
				const authority = resource.scheme.startsWith('agent-host-') ? AMBIENT_AGENT_HOST_AUTHORITY : findRemoteAgentHostSessionTypeAuthority(resource.scheme, [remoteAuthority, reconnectingAuthority, 'disconnected']);
				return authority ? upcastPartial<IAgentHostSessionIdentity>({ connectionAuthority: authority }) : undefined;
			},
		}),
		upcastPartial<ICopilotHomeService>({ home: URI.file('/copilot') }),
		upcastPartial<IRemoteAgentHostService>({
			connections: [
				upcastPartial<IRemoteAgentHostConnectionInfo>({ address: remoteAddress, defaultDirectory: '/home/user', status: RemoteAgentHostConnectionStatus.connected }),
				upcastPartial<IRemoteAgentHostConnectionInfo>({ address: reconnectingAddress, defaultDirectory: '/home/user', status: RemoteAgentHostConnectionStatus.reconnecting }),
			],
		}),
	);

	function widgetFor(chatResource: URI) {
		return upcastPartial<IChatWidget>({
			location: ChatAgentLocation.Chat,
			viewModel: { sessionResource: chatResource } as IChatWidget['viewModel'],
		});
	}

	async function getPicks(chatResource: URI) {
		const picks = (await picker.asPicker(widgetFor(chatResource)).picks) as unknown[];
		return picks.filter(isChatContextPickerPickItem);
	}

	test('lists the sessions on the chat\'s host that have an event log, newest first, without the current session', async () => {
		const localPicks = await getPicks(localCurrent.resource);
		const label = async (chatResource: URI) => (await getPicks(chatResource)).map(pick => pick.label);

		assert.deepStrictEqual({
			localChat: localPicks.map(pick => pick.label),
			peerChat: await label(localCurrent.resource.with({ fragment: 'peer-chat' })),
			remoteClaudeChat: await label(URI.parse(`${remoteAgentHostSessionTypeId(remoteAuthority, 'claude')}:/claude`)),
			reconnectingHostChat: await label(URI.parse(`${remoteAgentHostSessionTypeId(reconnectingAuthority, 'copilotcli')}:/session`)),
			disconnectedHostChat: await label(URI.parse(`${remoteAgentHostSessionTypeId('disconnected', 'copilotcli')}:/session`)),
			cloudChat: await label(URI.parse('copilot-cloud-agent:/cloud')),
			attachment: JSON.parse(JSON.stringify(await localPicks[0].asAttachment())),
		}, {
			localChat: ['Local Newest', 'Local Older'],
			peerChat: ['Local Newest', 'Local Older'],
			remoteClaudeChat: ['Remote Copilot'],
			reconnectingHostChat: [],
			disconnectedHostChat: [],
			cloudChat: [],
			attachment: {
				kind: 'sessionReference',
				id: 'copilotcli:/newest',
				name: 'Local Newest',
				value: { $mid: 1, scheme: 'copilotcli', path: '/newest', external: 'copilotcli:/newest' },
				icon: { id: 'comment' },
			},
		});
	});

	test('only offers the picker in Agent Host chats', () => {
		assert.deepStrictEqual({
			agentHostChat: picker.isEnabled(widgetFor(localCurrent.resource)),
			cloudChat: picker.isEnabled(widgetFor(URI.parse('copilot-cloud-agent:/cloud'))),
		}, {
			agentHostChat: true,
			cloudChat: false,
		});
	});
});
