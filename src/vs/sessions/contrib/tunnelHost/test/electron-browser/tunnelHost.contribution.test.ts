/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IActionViewItemService, NullActionViewItemService, type IActionViewItemFactory } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { MenuWorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { IMenuService, isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService, type ContextKeyExpression, type ContextKeyValue } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { AgentHostRemoteConnectionsSettingId, IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, type TunnelMode, type TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext, RemoteNameContext } from '../../../../../workbench/common/contextkeys.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { RemoteTunnelCommandIds } from '../../../../../workbench/contrib/remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { TOGGLE_SHARING_ID, TUNNEL_HOST_SHARING_KEY } from '../../../../../workbench/contrib/chat/electron-browser/tunnelHost.contribution.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { SessionsTunnelHostTitlebarContribution, TOGGLE_SHARING_FROM_AGENTS_ID } from '../../electron-browser/tunnelHost.contribution.js';

class TestRemoteTunnelService extends mock<IRemoteTunnelService>() {
	override async stopTunnel(): Promise<void> { }
	override getMode(): Promise<TunnelMode> {
		return Promise.resolve(INACTIVE_TUNNEL_MODE);
	}

	override getTunnelStatus(): Promise<TunnelStatus> {
		return Promise.resolve({ type: 'disconnected' });
	}
}

class TestCommandService extends mock<ICommandService>() {
	readonly calls: Array<{ id: string; args: unknown[] }> = [];

	override executeCommand<R = unknown>(id: string, ...args: unknown[]): Promise<R | undefined> {
		this.calls.push({ id, args });
		return Promise.resolve(undefined);
	}
}

suite('Sessions - Tunnel Host Contribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('registers the remote connections toggle with the titlebar contribution', () => {
		const findToggle = (menu: MenuId, id: string) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.find(item => item.command.id === id);

		assert.strictEqual(findToggle(AgentsWindowMenus.TitleBarRightLayout, TOGGLE_SHARING_FROM_AGENTS_ID), undefined);
		assert.strictEqual(CommandsRegistry.getCommand(TOGGLE_SHARING_FROM_AGENTS_ID), undefined);

		const titlebarConfiguration = new TestConfigurationService();
		store.add(titlebarConfiguration.onDidChangeConfigurationEmitter);
		const contribution = new SessionsTunnelHostTitlebarContribution(new NullActionViewItemService(), titlebarConfiguration, new TestCommandService());

		const summarize = (menu: MenuId, id: string) => {
			const item = findToggle(menu, id);
			return item && {
				group: item.group,
				order: item.order,
				icon: ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined,
			};
		};

		try {
			assert.deepStrictEqual({
				titlebar: summarize(AgentsWindowMenus.TitleBarRightLayout, TOGGLE_SHARING_FROM_AGENTS_ID),
				chatInput: summarize(MenuId.ChatInputSecondary, TOGGLE_SHARING_ID),
			}, {
				titlebar: { group: 'navigation', order: 90, icon: Codicon.radioTower.id },
				chatInput: { group: 'navigation', order: 10, icon: Codicon.radioTower.id },
			});

			const titlebarToggle = findToggle(AgentsWindowMenus.TitleBarRightLayout, TOGGLE_SHARING_FROM_AGENTS_ID);
			const chatInputToggle = findToggle(MenuId.ChatInputSecondary, TOGGLE_SHARING_ID);
			if (!titlebarToggle?.when || !chatInputToggle?.when) {
				assert.fail('remote connections menu items should have when clauses');
			}

			const evalWhen = (when: ContextKeyExpression, values: Record<string, ContextKeyValue>) => {
				return when.evaluate({ getValue: <T extends ContextKeyValue = ContextKeyValue>(key: string) => values[key] as T });
			};
			const agentHostChat = {
				[ChatContextKeys.enabled.key]: true,
				[ChatContextKeys.chatIsAgentHostSession.key]: true,
				[IsAuxiliaryWindowContext.key]: false,
				[RemoteNameContext.key]: '',
			};

			assert.deepStrictEqual({
				agentsTitlebar: evalWhen(titlebarToggle.when, { ...agentHostChat, [IsSessionsWindowContext.key]: true }),
				editorTitlebar: evalWhen(titlebarToggle.when, { ...agentHostChat, [IsSessionsWindowContext.key]: false }),
				agentsChatInput: evalWhen(chatInputToggle.when, { ...agentHostChat, [IsSessionsWindowContext.key]: true }),
				editorChatInput: evalWhen(chatInputToggle.when, { ...agentHostChat, [IsSessionsWindowContext.key]: false }),
				remoteEditorChatInput: evalWhen(chatInputToggle.when, { ...agentHostChat, [IsSessionsWindowContext.key]: false, [RemoteNameContext.key]: 'ssh-remote' }),
			}, {
				agentsTitlebar: true,
				editorTitlebar: false,
				agentsChatInput: false,
				editorChatInput: true,
				remoteEditorChatInput: false,
			});
		} finally {
			contribution.dispose();
		}

		assert.strictEqual(findToggle(AgentsWindowMenus.TitleBarRightLayout, TOGGLE_SHARING_FROM_AGENTS_ID), undefined);
		assert.strictEqual(CommandsRegistry.getCommand(TOGGLE_SHARING_FROM_AGENTS_ID), undefined);
	});

	test('keeps the title bar\'s view item, and so its open menu, as sharing starts and stops', async () => {
		const instantiation = workbenchInstantiationService(undefined, store);
		const context = store.add(instantiation.createInstance(ContextKeyService));
		instantiation.stub(IContextKeyService, context);
		instantiation.stub(IMenuService, store.add(instantiation.createInstance(MenuService)));
		const created: string[] = [];
		instantiation.stub(IActionViewItemService, new class extends NullActionViewItemService {
			override lookUp(menu: MenuId, commandId: string | MenuId): IActionViewItemFactory | undefined {
				return menu === AgentsWindowMenus.TitleBarRightLayout && commandId === TOGGLE_SHARING_FROM_AGENTS_ID
					? (action, options) => { created.push(action.id); return new ActionViewItem(undefined, action, options); }
					: undefined;
			}
		}());
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		store.add(new SessionsTunnelHostTitlebarContribution(new NullActionViewItemService(), configuration, new TestCommandService()));
		context.createKey(ChatContextKeys.enabled.key, true);
		context.createKey(IsSessionsWindowContext.key, true);
		context.createKey(IsAuxiliaryWindowContext.key, false);
		const sharing = context.createKey<boolean>(TUNNEL_HOST_SHARING_KEY, false);
		store.add(instantiation.createInstance(MenuWorkbenchToolBar, $('div'), AgentsWindowMenus.TitleBarRightLayout, { eventDebounceDelay: 0 }));
		const shown = [...created];
		sharing.set(true);
		await timeout(0);
		sharing.set(false);
		await timeout(0);
		assert.deepStrictEqual({ shown, afterSharing: created }, { shown: [TOGGLE_SHARING_FROM_AGENTS_ID], afterSharing: [TOGGLE_SHARING_FROM_AGENTS_ID] });
	});

	test('Agents turn-on forces GitHub without offering service installation', async () => {
		const instantiationService = new TestInstantiationService();
		const commandService = new TestCommandService();
		instantiationService.stub(IRemoteTunnelService, new TestRemoteTunnelService());
		instantiationService.stub(ICommandService, commandService);
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configuration);
		store.add(new SessionsTunnelHostTitlebarContribution(new NullActionViewItemService(), configuration, commandService));

		const command = CommandsRegistry.getCommand(TOGGLE_SHARING_FROM_AGENTS_ID);
		assert.ok(command);

		await instantiationService.invokeFunction(command.handler);

		assert.deepStrictEqual(commandService.calls, [{
			id: RemoteTunnelCommandIds.turnOn,
			args: [{ authenticationProviderId: 'github', showServiceOption: false, showSuccessNotification: false }],
		}]);
	});

	test('Agents sharing toggle uses Mission Control when selected', async () => {
		const instantiation = store.add(new TestInstantiationService());
		const configuration = new TestConfigurationService({ [AgentHostRemoteConnectionsSettingId]: 'missionControl' });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const commandService = new TestCommandService();
		const calls: boolean[] = [];
		instantiation.stub(IRemoteTunnelService, new TestRemoteTunnelService());
		instantiation.stub(ICommandService, commandService);
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(ILogService, store.add(new NullLogService()));
		instantiation.stub(INotificationService, new TestNotificationService());
		instantiation.stub(IMissionControlSharingService, new class extends mock<IMissionControlSharingService>() {
			override readonly state = observableValue<'disabled' | 'connecting' | 'enabled'>(this, 'disabled');
			override readonly nextToDevTunnel = observableValue<boolean>(this, false);
			override async setEnabled(enabled: boolean) { calls.push(enabled); }
		}());
		store.add(new SessionsTunnelHostTitlebarContribution(new NullActionViewItemService(), configuration, commandService));
		const command = CommandsRegistry.getCommand(TOGGLE_SHARING_FROM_AGENTS_ID);
		assert.ok(command);
		await instantiation.invokeFunction(command.handler);
		assert.deepStrictEqual({ calls, commands: commandService.calls }, { calls: [true], commands: [] });
	});
});
