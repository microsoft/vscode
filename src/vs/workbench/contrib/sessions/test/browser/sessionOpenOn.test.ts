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
import { cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMenuItem, isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IAgentSession, IMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { IChatResponseViewModel } from '../../../chat/common/model/chatViewModel.js';
import { OPEN_SESSION_ON_MOBILE_COMMAND_ID, OPEN_SESSION_ON_WEB_COMMAND_ID, resolveOpenOnTarget } from '../../browser/openOn/sessionOpenOn.contribution.js';
import { Menus, SessionHeaderMenus } from '../../browser/menus.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { getAgentsWebSessionLink, parseAgentsWebSessionLink } from '../../common/agentsWebLink.js';

suite('Continue on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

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

	test('links a cloud task on vscode.dev and on GitHub Mobile, and reads the vscode.dev link back', () => {
		const stable = getAgentsWebSessionLink(taskResource, 'stable');
		const insider = getAgentsWebSessionLink(taskResource, 'insider');
		const link = (session: string) => `?session=${encodeURIComponent(session)}`;

		assert.deepStrictEqual({
			stable,
			insider,
			mobile: cloudSandboxTaskMobileUrl(cloudSandboxTaskWebUrl('task-1')).toString(true),
			parsed: parseAgentsWebSessionLink(new URL(stable).search)?.toString(),
			withQuery: parseAgentsWebSessionLink(link('cloud-sandbox-task:/task-1?x=1#chat'))?.toString(),
			otherScheme: parseAgentsWebSessionLink(link('file:///etc/passwd')),
			nestedPath: parseAgentsWebSessionLink(link('cloud-sandbox-task:/task-1/other')),
			invalid: parseAgentsWebSessionLink(link('not a uri')),
			missing: parseAgentsWebSessionLink('?other=1'),
		}, {
			stable: 'https://vscode.dev/agents?session=cloud-sandbox-task%3A%2Ftask-1',
			insider: 'https://insiders.vscode.dev/agents?session=cloud-sandbox-task%3A%2Ftask-1',
			mobile: 'https://github.com/copilot/tasks/task-1?source=vscode',
			parsed: 'cloud-sandbox-task:/task-1',
			withQuery: 'cloud-sandbox-task:/task-1',
			otherScheme: undefined,
			nestedPath: undefined,
			invalid: undefined,
			missing: undefined,
		});
	});

	test('links a session of this computer on vscode.dev through its GitHub environment, and on GitHub Mobile through its task', () => {
		const localResource = URI.parse('agent-host-copilotcli:/session-1');
		const web = getAgentsWebSessionLink(localResource, 'stable', 'env-1');
		const link = (session: string, environment: string) => `?session=${encodeURIComponent(session)}&environment=${encodeURIComponent(environment)}`;

		assert.deepStrictEqual({
			web,
			mobile: cloudSandboxTaskMobileUrl(environmentSessionTaskWebUrl({ taskId: 'task-1', sessionId: 'mc-session-1' })).toString(true),
			// The session as the web app's connection to the environment lists it.
			parsed: parseAgentsWebSessionLink(new URL(web).search)?.toString(),
			remoteSession: parseAgentsWebSessionLink(link('remote-host-copilotcli:/session-1', 'env-1')),
			cloudTask: parseAgentsWebSessionLink(link('cloud-sandbox-task:/task-1', 'env-1')),
			nestedPath: parseAgentsWebSessionLink(link('agent-host-copilotcli:/session-1/other', 'env-1')),
			withFragment: parseAgentsWebSessionLink(link('agent-host-copilotcli:/session-1#chat', 'env-1')),
			invalidEnvironment: parseAgentsWebSessionLink(link('agent-host-copilotcli:/session-1', 'env/1')),
		}, {
			web: 'https://vscode.dev/agents?session=agent-host-copilotcli%3A%2Fsession-1&environment=env-1',
			mobile: 'https://github.com/copilot/tasks/task-1?session_id=mc-session-1&source=vscode',
			parsed: 'remote-cloudsandbox__env-1-copilotcli:/session-1',
			remoteSession: undefined,
			cloudTask: undefined,
			nestedPath: undefined,
			withFragment: undefined,
			invalidEnvironment: undefined,
		});
	});
});
