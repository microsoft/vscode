/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MarshalledId } from '../../../../../base/common/marshallingIds.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IAgentSession, IMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { IChatInputNotificationContext, resolveChatInputNotificationBody } from '../../../chat/browser/widget/input/chatInputNotificationService.js';
import { createOpenOnNotification, resolveOpenOnTarget } from '../../browser/openOn/sessionOpenOn.contribution.js';
import { Menus, SessionHeaderMenus } from '../../browser/menus.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { getAgentsWebSessionLink, parseAgentsWebSessionLink } from '../../common/agentsWebLink.js';

suite('Continue on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const taskResource = cloudSandboxTaskResource('task-1');

	test('offers Web and Mobile on every menu that shows a cloud session or, while this computer can be shared, a local one, while the setting is on', () => {
		const placements = [Menus.SessionItemContextMenu, ...SessionHeaderMenus, MenuId.AgentSessionsContext, MenuId.EditorTitle].map(menu => {
			const item = MenuRegistry.getMenuItems(menu).filter(isISubmenuItem).find(item => item.submenu === Menus.SessionOpenOn);
			const title = typeof item?.title === 'string' ? item.title : item?.title.value;
			return `${menu.id} ${title} ${item?.group} ${item?.order} ${item?.when?.serialize()}`;
		});
		const items = MenuRegistry.getMenuItems(Menus.SessionOpenOn).filter(isIMenuItem)
			.map(item => `${typeof item.command.title === 'string' ? item.command.title : item.command.title.value} ${item.group} ${item.order} ${item.when?.serialize()}`);

		const enabled = 'chatIsEnabled && config.chat.agentHost.openOnWebAndMobile.enabled';
		// Whether the window is a web page is a constant of the platform, and a web page has no local sessions.
		const local = (more: string, session: string) => isWeb ? '' : ` || chatIsEnabled && config.chat.agentHost.githubEnvironments.enabled && config.chat.agentHost.openOnWebAndMobile.enabled && config.chat.remoteAgentHostsEnabled && githubEnvironmentsAvailable${more} && remoteName == '' && ${session}`;
		const localSession = `sessionProviderId == 'local-agent-host'`;
		assert.deepStrictEqual({ placements, items }, {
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
		const describe = (arg: unknown) => {
			const target = resolveOpenOnTarget(arg);
			return target && `${target.kind} ${target.sessionResource}${target.kind === 'cloud' ? ` ${target.webUrl}` : ''}`;
		};

		const expected = 'cloud cloud-sandbox-task:/task-1 https://github.com/copilot/tasks/task-1';
		assert.deepStrictEqual({
			sessionsListRow: describe([session]),
			sessionHeader: describe(session),
			agentSessionsItem: describe(agentSessionsItem),
			chatEditor: describe(taskResource),
			chatLink: describe(taskResource.toString()),
			multiSelection: describe([session, session]),
			localSession: describe(localSession),
			localChatEditor: describe(localResource.with({ fragment: 'chat' })),
			otherProviderSession: describe(otherProviderSession),
			otherResource: describe(URI.parse('vscode-chat-editor:/1')),
		}, {
			sessionsListRow: expected,
			sessionHeader: expected,
			agentSessionsItem: expected,
			chatEditor: expected,
			chatLink: expected,
			multiSelection: undefined,
			localSession: 'local agent-host-copilotcli:/local',
			localChatEditor: 'local agent-host-copilotcli:/local',
			otherProviderSession: undefined,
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

	test('notes in the transcript of a cloud session or, while this computer can be shared, a local one, as a plain line, that it is also available on the web and mobile, while the setting is on', () => {
		let enabled = false;
		let localSessions: 'unavailable' | 'notShared' | 'shared' = 'unavailable';
		const localResource = URI.parse('agent-host-copilotcli:/local');
		const resolve = (sessionResource: URI | undefined, offerWeb = true) => {
			const notification = createOpenOnNotification({ isEnabled: () => enabled, localSessions: () => localSessions, offerWeb });
			const context: IChatInputNotificationContext = {
				sessionType: undefined,
				sessionResource,
				deferredNotificationsEnabled: true,
				isTransientChat: false,
				sessionStarted: true,
				modelState: { currentModel: undefined, models: [] },
			};
			const body = resolveChatInputNotificationBody(notification, context, error => { throw error; });
			const description = typeof body?.description === 'string' ? undefined : body?.description;
			// Each link as its label, command and arguments, the way the opener runs it.
			const links = [...description?.value.matchAll(/\[(?<label>[^\]]+)\]\((?<href>[^)]+)\)/g) ?? []].map(({ groups }) => {
				const command = URI.parse(groups!.href);
				return `${groups!.label} ${command.scheme}:${command.path} ${command.query ? JSON.parse(decodeURIComponent(command.query)).join() : ''}`.trimEnd();
			});
			return body && { placement: notification.placement, plain: notification.plain, message: notification.message, text: description?.value.replace(/\]\([^)]+\)/g, ']'), links, trusted: description?.isTrusted };
		};

		const disabled = resolve(taskResource);
		enabled = true;
		const onWeb = resolve(taskResource, false);
		const localUnavailable = resolve(localResource);
		localSessions = 'notShared';
		const localNotShared = resolve(localResource);
		localSessions = 'shared';
		const localShared = resolve(localResource);
		assert.deepStrictEqual({
			disabled,
			cloudSession: resolve(taskResource),
			cloudSessionOnWeb: onWeb && { message: onWeb.message, links: onWeb.links },
			localUnavailable,
			localNotShared: localNotShared && { text: localNotShared.text, links: localNotShared.links, trusted: localNotShared.trusted },
			localShared: localShared && { text: localShared.text, links: localShared.links },
			otherSession: resolve(URI.parse('vscode-chat-editor:/1')),
		}, {
			disabled: undefined,
			cloudSession: {
				placement: 'transcript',
				plain: true,
				message: 'Also available on web and mobile.',
				text: 'Also available on [web] and [mobile].',
				links: [
					'web command:sessions.openOnWeb cloud-sandbox-task:/task-1',
					'mobile command:sessions.openOnMobile cloud-sandbox-task:/task-1',
				],
				trusted: { enabledCommands: ['sessions.openOnWeb', 'sessions.openOnMobile'] },
			},
			cloudSessionOnWeb: { message: 'Also available on mobile.', links: ['mobile command:sessions.openOnMobile cloud-sandbox-task:/task-1'] },
			localUnavailable: undefined,
			localNotShared: {
				text: '[Share this computer] to also continue on [web] and [mobile].',
				links: [
					'Share this computer command:sessions.shareThisComputerAsGitHubEnvironment',
					'web command:sessions.openOnWeb agent-host-copilotcli:/local',
					'mobile command:sessions.openOnMobile agent-host-copilotcli:/local',
				],
				trusted: { enabledCommands: ['sessions.shareThisComputerAsGitHubEnvironment', 'sessions.openOnWeb', 'sessions.openOnMobile'] },
			},
			localShared: {
				text: 'Also available on [web] and [mobile].',
				links: [
					'web command:sessions.openOnWeb agent-host-copilotcli:/local',
					'mobile command:sessions.openOnMobile agent-host-copilotcli:/local',
				],
			},
			otherSession: undefined,
		});
	});
});
