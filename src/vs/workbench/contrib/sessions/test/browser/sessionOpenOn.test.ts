/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MarshalledId } from '../../../../../base/common/marshallingIds.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IMenuItem, isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IRemoteTunnelService, TunnelStates, TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IAgentSession, IMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { IChatResponseViewModel } from '../../../chat/common/model/chatViewModel.js';
import { getLocalSessionWebLink, OPEN_SESSION_ON_MOBILE_COMMAND_ID, OPEN_SESSION_ON_WEB_COMMAND_ID, resolveOpenOnTarget } from '../../browser/openOn/sessionOpenOn.contribution.js';
import { Menus, SessionHeaderMenus } from '../../browser/menus.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { getAgentsWebLink, parseAgentsWebLink } from '../../common/agentsWebLink.js';

suite('Continue on', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const taskResource = cloudSandboxTaskResource('task-1');

	test('offers Web and Mobile on every menu that shows a cloud session or, while this computer can be shared, a local one, and under the last response of its chat, while the setting is on', () => {
		const placements = [Menus.SessionItemContextMenu, ...SessionHeaderMenus, MenuId.AgentSessionsContext, MenuId.EditorTitle].map(menu => {
			const item = MenuRegistry.getMenuItems(menu).filter(isISubmenuItem).find(item => item.submenu === Menus.SessionOpenOn);
			const title = typeof item?.title === 'string' ? item.title : item?.title.value;
			return `${menu.id} ${title} ${item?.group} ${item?.order} ${item?.when?.serialize()}`;
		});
		const describe = (item: IMenuItem) => `${typeof item.command.title === 'string' ? item.command.title : item.command.title.value} ${item.group} ${item.order} ${item.when?.serialize()}`;
		const items = MenuRegistry.getMenuItems(Menus.SessionOpenOn).filter(isIMenuItem).map(describe);
		const footer = MenuRegistry.getMenuItems(MenuId.ChatMessageFooter).filter(isIMenuItem)
			.filter(item => item.command.id === OPEN_SESSION_ON_WEB_COMMAND_ID || item.command.id === OPEN_SESSION_ON_MOBILE_COMMAND_ID)
			.map(item => `${describe(item)} ${ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined}`);

		const enabled = 'chatIsEnabled && config.chat.agentHost.openOnWebAndMobile.enabled';
		// Whether the window is a web page is a constant of the platform, and a web page has no local sessions.
		const local = (more: string, session: string) => isWeb ? '' : ` || chatIsEnabled && config.chat.agentHost.githubEnvironments.enabled && config.chat.agentHost.openOnWebAndMobile.enabled && config.chat.remoteAgentHostsEnabled && githubEnvironmentsAvailable${more} && remoteName == '' && ${session}`;
		const localSession = `sessionProviderId == 'local-agent-host'`;
		const lastResponse = (more: string) => `chatIsEnabled && chatResponse && config.chat.agentHost.openOnWebAndMobile.enabled${more} && chatSessionType == 'cloud-sandbox-task' && chatItemId in 'chatLastCompleteResponseId'${isWeb ? '' : ` || chatIsEnabled && chatResponse && config.chat.agentHost.githubEnvironments.enabled && config.chat.agentHost.openOnWebAndMobile.enabled && config.chat.remoteAgentHostsEnabled && githubEnvironmentsAvailable${more} && remoteName == '' && chatSessionType =~ /^agent-host-./ && chatItemId in 'chatLastCompleteResponseId'`}`;
		assert.deepStrictEqual({ placements, items, footer }, {
			placements: [
				`SessionItemContextMenu Continue on navigation 2 ${enabled} && sessionHasWebUrl${local('', localSession)}`,
				`SessionsSessionHeaderContext Continue on secondary/4_pin 15 ${enabled} && sessionHasWebUrl && sessionIsCreated${local(' && sessionIsCreated', localSession)}`,
				`SessionsSessionBarToolbar Continue on secondary/4_pin 15 ${enabled} && sessionHasWebUrl && sessionIsCreated${local(' && sessionIsCreated', localSession)}`,
				`AgentSessionsContext Continue on navigation 4 ${enabled} && !agentSessionHasMultipleSelected && chatSessionType == 'cloud-sandbox-task'${local(' && !agentSessionHasMultipleSelected', 'chatSessionType =~ /^agent-host-./')}`,
				`EditorTitle Continue on 3_open 5 ${enabled} && activeEditor == 'workbench.editor.chatSession' && resourceScheme == 'cloud-sandbox-task'${local(` && activeEditor == 'workbench.editor.chatSession'`, 'resourceScheme =~ /^agent-host-./')}`,
			],
			items: [
				`Web navigation 1 ${!isWeb}`,
				'Mobile navigation 2 !sessionsIsPhoneLayout',
			],
			footer: [
				`Web navigation 5 ${isWeb ? 'false' : lastResponse('')} globe`,
				`Mobile navigation 6 ${lastResponse(' && !sessionsIsPhoneLayout')} device-mobile`,
			],
		});
	});

	test('targets the session that each menu passes, if it can be continued elsewhere', () => {
		const webUrl = cloudSandboxTaskWebUrl('task-1');
		const localResource = URI.parse('agent-host-copilotcli:/local');
		const session = upcastPartial<ISession>({ sessionId: 'cloud', resource: taskResource, webUrl: constObservable(webUrl) });
		const localSession = upcastPartial<ISession>({ sessionId: 'local', providerId: LOCAL_AGENT_HOST_PROVIDER_ID, resource: localResource });
		const otherProviderSession = upcastPartial<ISession>({ sessionId: 'other', providerId: 'other', resource: localResource });
		const item = upcastPartial<IAgentSession>({ resource: taskResource });
		const agentSessionsItem: IMarshalledAgentSessionContext = { $mid: MarshalledId.AgentSessionContext, session: item, sessions: [item] };
		const response = (sessionResource: URI) => upcastPartial<IChatResponseViewModel>({ sessionResource, setVote: () => { } });
		const describe = (arg: unknown) => {
			const target = resolveOpenOnTarget(arg);
			return target && `${target.kind} ${target.sessionResource}${target.kind === 'cloud' ? ` ${target.webUrl}` : ''}`;
		};

		const expected = 'cloud cloud-sandbox-task:/task-1 https://github.com/copilot/tasks/task-1';
		assert.deepStrictEqual({
			sessionsListRow: describe([session]),
			sessionHeader: describe(session),
			agentSessionsItem: describe(agentSessionsItem),
			response: describe(response(taskResource)),
			chatEditor: describe(taskResource),
			chatLink: describe(taskResource.toString()),
			multiSelection: describe([session, session]),
			localSession: describe(localSession),
			localResponse: describe(response(localResource)),
			localChatEditor: describe(localResource.with({ fragment: 'chat' })),
			otherProviderSession: describe(otherProviderSession),
			otherResponse: describe(response(URI.parse('vscode-chat-editor:/1'))),
			otherResource: describe(URI.parse('vscode-chat-editor:/1')),
		}, {
			sessionsListRow: expected,
			sessionHeader: expected,
			agentSessionsItem: expected,
			response: expected,
			chatEditor: expected,
			chatLink: expected,
			multiSelection: undefined,
			localSession: 'local agent-host-copilotcli:/local',
			localResponse: 'local agent-host-copilotcli:/local',
			localChatEditor: 'local agent-host-copilotcli:/local',
			otherProviderSession: undefined,
			otherResponse: undefined,
			otherResource: undefined,
		});
	});

	test('links cloud tasks, GitHub environments and tunnels on vscode.dev, reads the links back from the page path, and links tasks on GitHub Mobile', () => {
		const links = {
			cloud: getAgentsWebLink({ kind: 'cloud' }, 'stable'),
			cloudTask: getAgentsWebLink({ kind: 'cloud', taskId: 'task-1' }, 'insider'),
			environment: getAgentsWebLink({ kind: 'env', environmentId: 'env-1' }, 'stable'),
			environmentSession: getAgentsWebLink({ kind: 'env', environmentId: 'env-1', sessionId: 'session-1' }, 'stable'),
			tunnelSession: getAgentsWebLink({ kind: 'tunnel', tunnel: 'my-desktop', sessionId: 'session-1' }, 'stable'),
			// Tunnel names can have any letters, numbers, `_` and `-`.
			unicodeTunnel: getAgentsWebLink({ kind: 'tunnel', tunnel: 'é東京', sessionId: 'session-1' }, 'stable'),
			underscoreTunnel: getAgentsWebLink({ kind: 'tunnel', tunnel: '_desktop' }, 'stable'),
			// Hosts mint session IDs opaquely.
			opaqueSession: getAgentsWebLink({ kind: 'env', environmentId: 'env-1', sessionId: '_session~1' }, 'stable'),
		};

		assert.deepStrictEqual({
			links,
			parsed: Object.values(links).map(link => parseAgentsWebLink(new URL(link).pathname)),
			// agents.vscode.dev serves the Agents web app at its root.
			atRoot: parseAgentsWebLink('/tunnel/my-desktop/'),
			encoded: parseAgentsWebLink('/agents/env/env%2D1'),
			invalid: ['/', '/agents', '/agents/', '/agents/cloud/task-1/other', '/agents/env', '/agents/tunnel/a/b/c', '/agents/other/x', '/github/tunnel/x', '/agents/tunnel/a%2Fb', '/agents/tunnel/%E0%A4%A', '/agents/tunnel/a%20b', '/agents/env/_env', '/agents/env/env-1/..', '/agents/tunnel/a/b%2Fc', '/agents/tunnel/a/b%0Ac'].map(parseAgentsWebLink),
			mobile: cloudSandboxTaskMobileUrl(cloudSandboxTaskWebUrl('task-1')).toString(true),
			mobileEnvironmentSession: cloudSandboxTaskMobileUrl(environmentSessionTaskWebUrl({ taskId: 'task-1', sessionId: 'mc-session-1' })).toString(true),
		}, {
			links: {
				cloud: 'https://vscode.dev/agents/cloud',
				cloudTask: 'https://insiders.vscode.dev/agents/cloud/task-1',
				environment: 'https://vscode.dev/agents/env/env-1',
				environmentSession: 'https://vscode.dev/agents/env/env-1/session-1',
				tunnelSession: 'https://vscode.dev/agents/tunnel/my-desktop/session-1',
				unicodeTunnel: 'https://vscode.dev/agents/tunnel/%C3%A9%E6%9D%B1%E4%BA%AC/session-1',
				underscoreTunnel: 'https://vscode.dev/agents/tunnel/_desktop',
				opaqueSession: 'https://vscode.dev/agents/env/env-1/_session~1',
			},
			parsed: [
				{ kind: 'cloud' },
				{ kind: 'cloud', taskId: 'task-1' },
				{ kind: 'env', environmentId: 'env-1' },
				{ kind: 'env', environmentId: 'env-1', sessionId: 'session-1' },
				{ kind: 'tunnel', tunnel: 'my-desktop', sessionId: 'session-1' },
				{ kind: 'tunnel', tunnel: 'é東京', sessionId: 'session-1' },
				{ kind: 'tunnel', tunnel: '_desktop' },
				{ kind: 'env', environmentId: 'env-1', sessionId: '_session~1' },
			],
			atRoot: { kind: 'tunnel', tunnel: 'my-desktop' },
			encoded: { kind: 'env', environmentId: 'env-1' },
			invalid: [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined],
			mobile: 'https://github.com/copilot/tasks/task-1?source=vscode',
			mobileEnvironmentSession: 'https://github.com/copilot/tasks/task-1?session_id=mc-session-1&source=vscode',
		});
	});

	test('links a session of this computer through its GitHub environment or, while it is shared through a dev tunnel instead, that tunnel', async () => {
		const localResource = URI.parse('agent-host-copilotcli:/session-1');
		const link = async (sharing: 'disabled' | 'enabled', tunnel: TunnelStatus, resource = localResource) => {
			const log: string[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAgentHostConnectionsService, upcastPartial<IAgentHostConnectionsService>({
				resolveSessionResourceIdentity: candidate => candidate.scheme.startsWith('agent-host-') ? { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.from({ scheme: 'ahp-session', path: candidate.path }) } : undefined,
			}));
			instantiationService.stub(IMissionControlSharingService, upcastPartial<IMissionControlSharingService>({ state: constObservable(sharing) }));
			instantiationService.stub(IRemoteTunnelService, upcastPartial<IRemoteTunnelService>({ getTunnelStatus: async () => tunnel }));
			instantiationService.stub(IAgentHostService, upcastPartial<IAgentHostService>({ getMissionControlEnvironmentId: async () => 'env-1' }));
			instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
				executeCommand: async <R>(id: string) => {
					log.push(`run ${id}`);
					return false as R;
				},
			}));
			const target = await instantiationService.invokeFunction(accessor => getLocalSessionWebLink(accessor, resource));
			return [...log, target && getAgentsWebLink(target, 'stable')];
		};
		const hostedTunnel = TunnelStates.connected({ tunnelName: 'my-desktop', isAttached: false }, false);
		// Tunnels can share a name, so links prefer the ID where the host tells it.
		const hostedTunnelWithId = TunnelStates.connected({ tunnelName: 'my-desktop', tunnelId: 'tunnel-1', isAttached: false }, false);

		assert.deepStrictEqual({
			environment: await link('enabled', hostedTunnel),
			tunnel: await link('disabled', hostedTunnelWithId),
			tunnelWithoutId: await link('disabled', hostedTunnel),
			notShared: await link('disabled', TunnelStates.disconnected()),
			remoteSession: await link('enabled', hostedTunnel, URI.parse('remote-host-copilotcli:/session-1')),
		}, {
			environment: ['https://vscode.dev/agents/env/env-1/session-1'],
			tunnel: ['https://vscode.dev/agents/tunnel/tunnel-1/session-1'],
			tunnelWithoutId: ['https://vscode.dev/agents/tunnel/my-desktop/session-1'],
			notShared: ['run sessions.shareThisComputerAsGitHubEnvironment', undefined],
			remoteSession: [undefined],
		});
	});
});
