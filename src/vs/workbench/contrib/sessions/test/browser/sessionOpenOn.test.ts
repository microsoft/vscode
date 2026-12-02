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
import { cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IAgentSession, IMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { IChatInputNotificationContext, resolveChatInputNotificationBody } from '../../../chat/browser/widget/input/chatInputNotificationService.js';
import { createCloudSessionReadyNotification, resolveOpenOnTarget } from '../../browser/openOn/sessionOpenOn.contribution.js';
import { Menus, SessionHeaderMenus } from '../../browser/menus.js';
import { getAgentsWebSessionLink, parseAgentsWebSessionLink } from '../../common/agentsWebLink.js';

suite('Open on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const taskResource = cloudSandboxTaskResource('task-1');

	test('offers Web and Mobile on every menu that shows a cloud session, while the setting is on', () => {
		const placements = [Menus.SessionItemContextMenu, ...SessionHeaderMenus, MenuId.AgentSessionsContext, MenuId.EditorTitle].map(menu => {
			const item = MenuRegistry.getMenuItems(menu).filter(isISubmenuItem).find(item => item.submenu === Menus.SessionOpenOn);
			return `${menu.id} ${item?.group} ${item?.order} ${item?.when?.serialize()}`;
		});
		const items = MenuRegistry.getMenuItems(Menus.SessionOpenOn).filter(isIMenuItem)
			.map(item => `${typeof item.command.title === 'string' ? item.command.title : item.command.title.value} ${item.group} ${item.order} ${item.when?.serialize()}`);

		const enabled = 'chatIsEnabled && config.chat.agentHost.cloudSandbox.openOnWebAndMobile.enabled';
		assert.deepStrictEqual({ placements, items }, {
			placements: [
				`SessionItemContextMenu navigation 2 ${enabled} && sessionHasWebUrl`,
				`SessionsSessionHeaderContext secondary/4_pin 15 ${enabled} && sessionHasWebUrl && sessionIsCreated`,
				`SessionsSessionBarToolbar secondary/4_pin 15 ${enabled} && sessionHasWebUrl && sessionIsCreated`,
				`AgentSessionsContext navigation 4 ${enabled} && chatSessionType == 'cloud-sandbox-task'`,
				`EditorTitle 3_open 5 ${enabled} && activeEditor == 'workbench.editor.chatSession' && resourceScheme == 'cloud-sandbox-task'`,
			],
			items: [
				// Whether the window is a web page is a constant of the platform.
				`Web navigation 1 ${!isWeb}`,
				'Mobile navigation 2 !sessionsIsPhoneLayout',
			],
		});
	});

	test('targets the session that each menu passes, if it can be continued elsewhere', () => {
		const webUrl = cloudSandboxTaskWebUrl('task-1');
		const session = upcastPartial<ISession>({ sessionId: 'cloud', resource: taskResource, title: constObservable('Fix it'), webUrl: constObservable(webUrl) });
		const localSession = upcastPartial<ISession>({ sessionId: 'local', resource: URI.parse('agent-host-copilotcli:/local'), title: constObservable('Local') });
		const item = upcastPartial<IAgentSession>({ resource: taskResource, label: 'Fix it' });
		const agentSessionsItem: IMarshalledAgentSessionContext = { $mid: MarshalledId.AgentSessionContext, session: item, sessions: [item] };
		const describe = (arg: unknown) => {
			const target = resolveOpenOnTarget(arg);
			return target && `${target.sessionResource} ${target.webUrl} ${target.title}`;
		};

		const expected = 'cloud-sandbox-task:/task-1 https://github.com/copilot/tasks/task-1 Fix it';
		assert.deepStrictEqual({
			sessionsListRow: describe([session]),
			sessionHeader: describe(session),
			agentSessionsItem: describe(agentSessionsItem),
			chatEditor: describe(taskResource),
			chatLink: describe(taskResource.toString()),
			multiSelection: describe([session, session]),
			localSession: describe(localSession),
			otherResource: describe(URI.parse('vscode-chat-editor:/1')),
		}, {
			sessionsListRow: expected,
			sessionHeader: expected,
			agentSessionsItem: expected,
			chatEditor: 'cloud-sandbox-task:/task-1 https://github.com/copilot/tasks/task-1 undefined',
			chatLink: 'cloud-sandbox-task:/task-1 https://github.com/copilot/tasks/task-1 undefined',
			multiSelection: undefined,
			localSession: undefined,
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

	test('notes in the transcript of a cloud session that it is also available on the web and mobile, while the setting is on', () => {
		let enabled = false;
		const resolve = (sessionResource: URI | undefined, offerWeb = true) => {
			const notification = createCloudSessionReadyNotification(() => enabled, offerWeb);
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
				return `${groups!.label} ${command.scheme}:${command.path} ${JSON.parse(decodeURIComponent(command.query)).join()}`;
			});
			return body && { placement: notification.placement, message: notification.message, links, trusted: description?.isTrusted };
		};

		const disabled = resolve(taskResource);
		enabled = true;
		assert.deepStrictEqual({
			disabled,
			cloudSession: resolve(taskResource),
			cloudSessionOnWeb: resolve(taskResource, false)?.links,
			otherSession: resolve(URI.parse('agent-host-copilotcli:/local')),
		}, {
			disabled: undefined,
			cloudSession: {
				placement: 'transcript',
				message: 'Cloud session is ready.',
				links: [
					'web command:sessions.openOnWeb cloud-sandbox-task:/task-1',
					'mobile command:sessions.openOnMobile cloud-sandbox-task:/task-1',
				],
				trusted: { enabledCommands: ['sessions.openOnWeb', 'sessions.openOnMobile'] },
			},
			cloudSessionOnWeb: ['mobile command:sessions.openOnMobile cloud-sandbox-task:/task-1'],
			otherSession: undefined,
		});
	});
});
