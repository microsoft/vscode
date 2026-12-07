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
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl, ICloudSandboxApiService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IMenuItem, isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyValue, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IRemoteTunnelService, TunnelStates, TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IAgentSession, IMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { IChatResponseViewModel } from '../../../chat/common/model/chatViewModel.js';
import { getAgentHostSessionTaskWebUrl, getAgentHostSessionWebLink, OPEN_SESSION_ON_MOBILE_COMMAND_ID, OPEN_SESSION_ON_WEB_COMMAND_ID, resolveOpenOnTarget } from '../../browser/openOn/sessionOpenOn.contribution.js';
import { Menus, SessionHeaderMenus } from '../../browser/menus.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { getAgentsWebLink, parseAgentsWebLink } from '../../common/agentsWebLink.js';

suite('Continue on', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const taskResource = cloudSandboxTaskResource('task-1');

	const localResource = URI.parse('agent-host-copilotcli:/session-1');
	// The addresses this computer connects to other computers through.
	const remoteAddresses: Record<string, string> = {
		'remote-cloudsandbox__env-2-copilotcli': 'cloudsandbox:env-2',
		'remote-tunnel__tunnel-2-copilotcli': 'tunnel:tunnel-2',
		'remote-my-host-copilotcli': 'my-host:8080',
	};
	const connectionsService = upcastPartial<IAgentHostConnectionsService>({
		resolveSessionResourceIdentity: candidate => {
			const backendSession = URI.from({ scheme: 'ahp-session', path: candidate.path });
			if (candidate.scheme.startsWith('agent-host-')) {
				return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession };
			}
			const connectionAddress = remoteAddresses[candidate.scheme];
			return connectionAddress !== undefined ? { connectionAuthority: agentHostAuthority(connectionAddress), connectionAddress, backendSession } : undefined;
		},
	});

	test('offers Continue on for cloud sessions, sessions of computers shared as GitHub environments and, while this computer can be shared, its local sessions, and Continue on Web for sessions of computers shared through dev tunnels, while the setting is on', () => {
		const menus = [Menus.SessionItemContextMenu, ...SessionHeaderMenus, MenuId.AgentSessionsContext, MenuId.EditorTitle, MenuId.ChatMessageFooter];
		const toContext = (values: Record<string, ContextKeyValue>): IContext => ({ getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined });
		const shown = (values: Record<string, ContextKeyValue>) => {
			const context = toContext(values);
			return menus.flatMap(menu => MenuRegistry.getMenuItems(menu)
				.filter(item => isISubmenuItem(item) ? item.submenu === Menus.SessionOpenOn || item.submenu === Menus.ChatResponseOpenOn : item.command.id === OPEN_SESSION_ON_WEB_COMMAND_ID || item.command.id === OPEN_SESSION_ON_MOBILE_COMMAND_ID)
				.filter(item => item.when?.evaluate(context) ?? true)
				.map(item => {
					const title = isISubmenuItem(item) ? item.title : item.command.title;
					const icon = isISubmenuItem(item) ? item.icon : item.command.icon;
					return `${menu.id} ${typeof title === 'string' ? title : title.value} ${item.group} ${item.order}${ThemeIcon.isThemeIcon(icon) ? ` ${icon.id}` : ''}`;
				}));
		};
		// What the dropdown in the toolbar of the last response offers. A single one shows as a button instead.
		const choices = (values: Record<string, ContextKeyValue>) => MenuRegistry.getMenuItems(Menus.ChatResponseOpenOn).filter(isIMenuItem)
			.filter(item => item.when?.evaluate(toContext(values)) ?? true)
			.map(item => `${typeof item.command.title === 'string' ? item.command.title : item.command.title.value} ${ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : ''}`);
		const describe = (item: IMenuItem) => `${typeof item.command.title === 'string' ? item.command.title : item.command.title.value} ${item.group} ${item.order} ${item.when?.serialize()}`;

		// A row, header, chat or editor of the session, and its last response.
		const available: Record<string, ContextKeyValue> = {
			chatIsEnabled: true,
			'config.chat.agentHost.openOnWebAndMobile.enabled': true,
			'config.chat.agentHost.githubEnvironments.enabled': true,
			'config.chat.remoteAgentHostsEnabled': true,
			githubEnvironmentsAvailable: true,
			remoteName: '',
			sessionIsCreated: true,
			activeEditor: 'workbench.editor.chatSession',
			chatResponse: true,
			chatItemId: 'response-2',
			chatLastCompleteResponseId: ['response-2'],
		};
		// A session that isn't created yet, a multi-selection, another editor, and an earlier response.
		const elsewhere: Record<string, ContextKeyValue> = { sessionIsCreated: false, agentSessionHasMultipleSelected: true, activeEditor: 'other', chatItemId: 'response-1' };
		const sessionContext = (providerId: string, scheme: string, more?: Record<string, ContextKeyValue>) => ({ ...available, sessionProviderId: providerId, chatSessionType: scheme, resourceScheme: scheme, ...more });
		const cloudContext = (more?: Record<string, ContextKeyValue>) => sessionContext('agenthost-cloud-tasks', 'cloud-sandbox-task', { sessionHasWebUrl: true, ...more });
		const tunnelContext = (more?: Record<string, ContextKeyValue>) => sessionContext('agenthost-tunnel__my-desktop', 'remote-tunnel__my-desktop-copilotcli', more);
		const session = (providerId: string, scheme: string, more?: Record<string, ContextKeyValue>) => shown(sessionContext(providerId, scheme, more));
		const cloud = (more?: Record<string, ContextKeyValue>) => shown(cloudContext(more));
		const tunnel = (more?: Record<string, ContextKeyValue>) => shown(tunnelContext(more));

		// Whether the window is a web page is a constant of the platform. The web app already shows the session, and has no local sessions.
		const everywhere = [
			'SessionItemContextMenu Continue on navigation 2',
			'SessionsSessionHeaderContext Continue on secondary/4_pin 15',
			'SessionsSessionBarToolbar Continue on secondary/4_pin 15',
			'AgentSessionsContext Continue on navigation 4',
			'EditorTitle Continue on 3_open 5',
			'ChatMessageFooter Continue on navigation 5 share',
		];
		const webOnly = isWeb ? [] : [
			'SessionItemContextMenu Continue on Web navigation 2',
			'SessionsSessionHeaderContext Continue on Web secondary/4_pin 15',
			'SessionsSessionBarToolbar Continue on Web secondary/4_pin 15',
			'AgentSessionsContext Continue on Web navigation 4',
			'EditorTitle Continue on Web 3_open 5',
			'ChatMessageFooter Continue on navigation 5 share',
		];
		const web = isWeb ? [] : ['Web share'];
		assert.deepStrictEqual({
			cloud: cloud(),
			local: session('local-agent-host', 'agent-host-copilotcli'),
			localNotShareable: session('local-agent-host', 'agent-host-copilotcli', { githubEnvironmentsAvailable: false }),
			environment: session('agenthost-cloudsandbox__env-1', 'remote-cloudsandbox__env-1-copilotcli'),
			tunnel: tunnel(),
			otherComputer: session('agenthost-my-host', 'remote-my-host-copilotcli'),
			cloudElsewhere: cloud(elsewhere),
			tunnelElsewhere: tunnel(elsewhere),
			cloudSettingOff: cloud({ 'config.chat.agentHost.openOnWebAndMobile.enabled': false }),
			tunnelSettingOff: tunnel({ 'config.chat.agentHost.openOnWebAndMobile.enabled': false }),
			responseChoices: {
				cloud: choices(cloudContext()),
				cloudOnPhone: choices(cloudContext({ sessionsIsPhoneLayout: true })),
				tunnel: choices(tunnelContext()),
			},
			items: MenuRegistry.getMenuItems(Menus.SessionOpenOn).filter(isIMenuItem).map(describe),
		}, {
			cloud: everywhere,
			local: isWeb ? [] : everywhere,
			localNotShareable: [],
			environment: everywhere,
			tunnel: webOnly,
			otherComputer: [],
			// A row of the sessions list shows any session.
			cloudElsewhere: everywhere.slice(0, 1),
			tunnelElsewhere: webOnly.slice(0, 1),
			cloudSettingOff: [],
			tunnelSettingOff: [],
			responseChoices: {
				cloud: [...web, 'Mobile share'],
				cloudOnPhone: web,
				tunnel: web,
			},
			items: [
				`Web navigation 1 ${!isWeb}`,
				'Mobile navigation 2 !sessionsIsPhoneLayout',
			],
		});
	});

	test('targets the session that each menu passes, if it can be continued elsewhere', () => {
		const webUrl = cloudSandboxTaskWebUrl('task-1');
		const localResource = URI.parse('agent-host-copilotcli:/local');
		const environmentResource = URI.parse('remote-cloudsandbox__env-1-copilotcli:/environment');
		const tunnelResource = URI.parse('remote-tunnel__my-desktop-copilotcli:/tunnel');
		const otherComputerResource = URI.parse('remote-my-host-copilotcli:/other');
		const session = upcastPartial<ISession>({ sessionId: 'cloud', resource: taskResource, webUrl: constObservable(webUrl) });
		const localSession = upcastPartial<ISession>({ sessionId: 'local', providerId: LOCAL_AGENT_HOST_PROVIDER_ID, resource: localResource });
		const environmentSession = upcastPartial<ISession>({ sessionId: 'environment', providerId: 'agenthost-cloudsandbox__env-1', resource: environmentResource });
		const tunnelSession = upcastPartial<ISession>({ sessionId: 'tunnel', providerId: 'agenthost-tunnel__my-desktop', resource: tunnelResource });
		const otherComputerSession = upcastPartial<ISession>({ sessionId: 'other', providerId: 'agenthost-my-host', resource: otherComputerResource });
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
			environmentSession: describe(environmentSession),
			environmentResponse: describe(response(environmentResource)),
			tunnelSession: describe(tunnelSession),
			tunnelChatEditor: describe(tunnelResource),
			otherComputerSession: describe(otherComputerSession),
			otherComputerResponse: describe(response(otherComputerResource)),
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
			environmentSession: 'remote remote-cloudsandbox__env-1-copilotcli:/environment',
			environmentResponse: 'remote remote-cloudsandbox__env-1-copilotcli:/environment',
			tunnelSession: 'remote remote-tunnel__my-desktop-copilotcli:/tunnel',
			tunnelChatEditor: 'remote remote-tunnel__my-desktop-copilotcli:/tunnel',
			otherComputerSession: undefined,
			otherComputerResponse: undefined,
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

	test('links a session of this computer through its GitHub environment or, while it is shared through a dev tunnel instead, that tunnel, and a session of another computer through the GitHub environment or dev tunnel it is shared through', async () => {
		const link = async (sharing: 'disabled' | 'enabled', tunnel: TunnelStatus, resource = localResource) => {
			const log: string[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAgentHostConnectionsService, connectionsService);
			instantiationService.stub(IMissionControlSharingService, upcastPartial<IMissionControlSharingService>({ state: constObservable(sharing) }));
			instantiationService.stub(IRemoteTunnelService, upcastPartial<IRemoteTunnelService>({ getTunnelStatus: async () => tunnel }));
			instantiationService.stub(IAgentHostService, upcastPartial<IAgentHostService>({ getMissionControlEnvironmentId: async () => 'env-1' }));
			instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
				executeCommand: async <R>(id: string) => {
					log.push(`run ${id}`);
					return false as R;
				},
			}));
			const target = await instantiationService.invokeFunction(accessor => getAgentHostSessionWebLink(accessor, resource));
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
			// Sessions of other computers don't depend on how this computer is shared.
			environmentSession: await link('disabled', TunnelStates.disconnected(), URI.parse('remote-cloudsandbox__env-2-copilotcli:/session-2')),
			tunnelSession: await link('disabled', TunnelStates.disconnected(), URI.parse('remote-tunnel__tunnel-2-copilotcli:/session-2')),
			otherComputerSession: await link('enabled', hostedTunnel, URI.parse('remote-my-host-copilotcli:/session-2')),
			disconnectedSession: await link('enabled', hostedTunnel, URI.parse('remote-host-copilotcli:/session-1')),
		}, {
			environment: ['https://vscode.dev/agents/env/env-1/session-1'],
			tunnel: ['https://vscode.dev/agents/tunnel/tunnel-1/session-1'],
			tunnelWithoutId: ['https://vscode.dev/agents/tunnel/my-desktop/session-1'],
			notShared: ['run sessions.shareThisComputerAsGitHubEnvironment', undefined],
			environmentSession: ['https://vscode.dev/agents/env/env-2/session-2'],
			tunnelSession: ['https://vscode.dev/agents/tunnel/tunnel-2/session-2'],
			otherComputerSession: [undefined],
			disconnectedSession: [undefined],
		});
	});

	test('finds the GitHub task of a session of this computer in its GitHub environment, after asking to share it, and of a session of another computer in the GitHub environment it is shared as, but not of one shared through a dev tunnel', async () => {
		const task = { taskId: 'task-1', sessionId: 'mission-control-session-1' };
		const findTask = async (sharing: 'disabled' | 'enabled', resource: URI, onGitHub = true) => {
			const log: string[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAgentHostConnectionsService, connectionsService);
			instantiationService.stub(IMissionControlSharingService, upcastPartial<IMissionControlSharingService>({ state: constObservable(sharing) }));
			instantiationService.stub(IAgentHostService, upcastPartial<IAgentHostService>({ getMissionControlEnvironmentId: async () => 'env-1' }));
			instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
				executeCommand: async <R>(id: string) => {
					log.push(`run ${id}`);
					return false as R;
				},
			}));
			instantiationService.stub(ICloudSandboxApiService, upcastPartial<ICloudSandboxApiService>({
				findEnvironmentSessionTask: async (environmentId, backendSession) => {
					log.push(`find ${backendSession} in ${environmentId}`);
					return onGitHub ? task : undefined;
				},
			}));
			instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ info: message => log.push(`info ${message}`) }));
			const webUrl = await instantiationService.invokeFunction(accessor => getAgentHostSessionTaskWebUrl(accessor, resource));
			return [...log, webUrl?.toString()];
		};
		const taskWebUrl = environmentSessionTaskWebUrl(task).toString();

		assert.deepStrictEqual({
			environment: await findTask('enabled', localResource),
			notShared: await findTask('disabled', localResource),
			// Sessions of other computers don't depend on how this computer is shared.
			environmentSession: await findTask('disabled', URI.parse('remote-cloudsandbox__env-2-copilotcli:/session-2')),
			environmentSessionNotOnGitHub: await findTask('enabled', URI.parse('remote-cloudsandbox__env-2-copilotcli:/session-2'), false),
			tunnelSession: await findTask('enabled', URI.parse('remote-tunnel__tunnel-2-copilotcli:/session-2')),
			otherComputerSession: await findTask('enabled', URI.parse('remote-my-host-copilotcli:/session-2')),
		}, {
			environment: ['find ahp-session:/session-1 in env-1', taskWebUrl],
			notShared: ['run sessions.shareThisComputerAsGitHubEnvironment', undefined],
			environmentSession: ['find ahp-session:/session-2 in env-2', taskWebUrl],
			environmentSessionNotOnGitHub: ['find ahp-session:/session-2 in env-2', 'info This session isn\'t on GitHub yet. Try again after its next message.', undefined],
			tunnelSession: [undefined],
			otherComputerSession: [undefined],
		});
	});
});
