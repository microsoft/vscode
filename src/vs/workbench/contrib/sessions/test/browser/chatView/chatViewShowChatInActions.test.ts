/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { isICommandActionToggleInfo } from '../../../../../../platform/action/common/action.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationOverrides, IConfigurationService, IConfigurationUpdateOverrides, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { Extensions, IConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { ProductQualityContext } from '../../../../../../platform/contextkey/common/contextkeys.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { ChatPartEnabledContext, RemoteNameContext } from '../../../../../common/contextkeys.js';
import { AgentsModeActive } from '../../../../chat/browser/agentSessions/agentsModeActions.js';
import { ChatViewId } from '../../../../chat/browser/chat.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration, ChatViewSessionsOpenChatIn } from '../../../../chat/common/constants.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import '../../../browser/chatView/chatViewOpenInChatPart.contribution.js';

suite('Show Chat In', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const locationSetting = ChatConfiguration.ChatViewSessionsOpenChatIn;
	const orientationSetting = ChatConfiguration.ChatViewSessionsOrientation;

	function setup(location?: ChatViewSessionsOpenChatIn, orientation = 'sideBySide', workspaceKeys: readonly ChatConfiguration[] = [], agentsMode = false) {
		const updates: { key: string; value: unknown; target: ConfigurationTarget | undefined }[] = [];
		const configuration = new class extends TestConfigurationService {
			override async updateValue(key: string, value: unknown, target?: ConfigurationTarget | IConfigurationOverrides | IConfigurationUpdateOverrides): Promise<void> {
				updates.push({ key, value, target: typeof target === 'number' ? target : undefined });
			}

			override inspect<T>(key: string): IConfigurationValue<T> {
				const inspected = super.inspect<T>(key);
				return workspaceKeys.some(workspaceKey => workspaceKey === key) ? { ...inspected, workspaceValue: inspected.value } : inspected;
			}
		}({
			[locationSetting]: location ?? Registry.as<IConfigurationRegistry>(Extensions.Configuration).getConfigurationProperties()[locationSetting].default,
			[orientationSetting]: orientation,
			[ChatConfiguration.AgentEnabled]: true,
		});
		store.add(configuration.onDidChangeConfigurationEmitter);
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(IAgentsModeService, upcastPartial<IAgentsModeService>({ isActive: agentsMode }));
		const context = store.add(new ContextKeyService(configuration));
		AgentsModeActive.bindTo(context).set(agentsMode);
		return {
			configuration,
			updates,
			context,
			pick: async (target: ChatViewSessionsOpenChatIn) => {
				const command = CommandsRegistry.getCommand(`workbench.action.chat.showChatIn.${target}`);
				assert.ok(command);
				await command.handler(instantiation);
			},
		};
	}

	test('puts the three choices in the Chat view configure group and gates the menu and palette', async () => {
		const { configuration, context } = setup();
		const view = context.createKey<string>('view', ChatViewId);
		RemoteNameContext.bindTo(context).set('');
		const quality = ProductQualityContext.bindTo(context);
		const enabled = ChatContextKeys.enabled.bindTo(context);
		const chatPart = ChatPartEnabledContext.bindTo(context);
		const agentsMode = AgentsModeActive.bindTo(context);
		quality.set('insider');
		enabled.set(true);
		chatPart.set(true);
		const submenu = MenuRegistry.getMenuItems(MenuId.ViewTitle).filter(isISubmenuItem).find(item => item.submenu === MenuId.ChatViewShowChatIn);
		assert.ok(submenu);
		const choices = MenuRegistry.getMenuItems(MenuId.ChatViewShowChatIn).filter(isIMenuItem);
		const palette = MenuRegistry.getMenuItems(MenuId.CommandPalette).filter(isIMenuItem).filter(item => item.command.id.startsWith('workbench.action.chat.showChatIn.'));
		const gates = () => ({
			submenu: context.contextMatchesRules(submenu.when),
			choices: choices.map(item => context.contextMatchesRules(item.when) && context.contextMatchesRules(item.command.precondition)),
			palette: palette.map(item => context.contextMatchesRules(item.when) && context.contextMatchesRules(item.command.precondition)),
		});
		const insiders = gates();
		view.set('otherView');
		const otherView = gates();
		view.set(ChatViewId);
		quality.set('stable');
		const stable = gates();
		quality.set('insider');
		enabled.set(false);
		const aiOff = gates();
		enabled.set(true);
		chatPart.set(false);
		const noChatPart = gates();
		chatPart.set(true);
		agentsMode.set(true);
		const inAgentsMode = gates();
		agentsMode.set(false);
		await configuration.setUserConfiguration(ChatConfiguration.AgentEnabled, false);
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
			affectedKeys: new Set([ChatConfiguration.AgentEnabled]),
			affectsConfiguration: key => key === ChatConfiguration.AgentEnabled,
		}));
		const agentsOff = gates();

		const all = (show: boolean) => ({ submenu: show, choices: [show, show, show], palette: [show, show, show] });
		assert.deepStrictEqual({
			submenu: [typeof submenu.title === 'string' ? submenu.title : submenu.title.value, submenu.group, submenu.order],
			choices: choices.map(item => [typeof item.command.title === 'string' ? item.command.title : item.command.title.value, item.group, item.order]),
			palette: palette.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value),
			insiders, otherView, stable, aiOff, noChatPart, inAgentsMode, agentsOff,
		}, {
			submenu: ['Show Chat In', '3_configure', 13],
			choices: ['Chat Panel', 'Chat Area', 'Editor Area'].map((title, order) => [title, 'navigation', order]),
			palette: ['Show Chat in Chat Panel', 'Show Chat in Chat Area', 'Show Chat in Editor Area'],
			insiders: all(true),
			otherView: { ...all(true), submenu: false },
			stable: all(false),
			aiOff: all(false),
			noChatPart: all(false),
			inAgentsMode: all(true),
			agentsOff: all(false),
		});
	});

	test('checks exactly the effective location, including the default', () => {
		const choices = MenuRegistry.getMenuItems(MenuId.ChatViewShowChatIn).filter(isIMenuItem);
		const checked = (location?: ChatViewSessionsOpenChatIn) => {
			const { context } = setup(location);
			return choices.map(item => {
				const toggled = item.command.toggled;
				return context.contextMatchesRules(isICommandActionToggleInfo(toggled) ? toggled.condition : toggled);
			});
		};
		assert.deepStrictEqual([
			checked(),
			checked(ChatViewSessionsOpenChatIn.ChatPanel),
			checked(ChatViewSessionsOpenChatIn.ChatArea),
			checked(ChatViewSessionsOpenChatIn.EditorArea),
		], [
			[true, false, false],
			[true, false, false],
			[false, true, false],
			[false, false, true],
		]);
	});

	test('checks Chat Panel when the layout stacks, and rechecks Chat Area when side by side returns', async () => {
		const { configuration, context, pick, updates } = setup(ChatViewSessionsOpenChatIn.ChatArea);
		const choices = MenuRegistry.getMenuItems(MenuId.ChatViewShowChatIn).filter(isIMenuItem);
		RemoteNameContext.bindTo(context).set('');
		ProductQualityContext.bindTo(context).set('insider');
		ChatContextKeys.enabled.bindTo(context).set(true);
		ChatPartEnabledContext.bindTo(context).set(true);
		const state = () => choices.map(item => {
			const toggled = item.command.toggled;
			return {
				checked: context.contextMatchesRules(isICommandActionToggleInfo(toggled) ? toggled.condition : toggled),
				enabled: context.contextMatchesRules(item.command.precondition),
			};
		});
		const setOrientation = async (value: string) => {
			await configuration.setUserConfiguration(orientationSetting, value);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
				affectedKeys: new Set([orientationSetting]),
				affectsConfiguration: key => key === orientationSetting,
			}));
		};
		const sideBySide = state();
		await setOrientation('stacked');
		const stacked = state();
		await pick(ChatViewSessionsOpenChatIn.ChatArea);
		await pick(ChatViewSessionsOpenChatIn.ChatPanel);
		await setOrientation('sideBySide');
		const selected = { checked: true, enabled: true };
		const unselected = { checked: false, enabled: true };
		assert.deepStrictEqual({ sideBySide, stacked, restored: state(), updates }, {
			sideBySide: [unselected, selected, unselected],
			stacked: [selected, { checked: false, enabled: false }, unselected],
			restored: [unselected, selected, unselected],
			updates: [],
		});
	});

	test('in Agents mode, ignores a stacked orientation, which the chat area does not apply there', async () => {
		const choices = MenuRegistry.getMenuItems(MenuId.ChatViewShowChatIn).filter(isIMenuItem);
		const state = (location: ChatViewSessionsOpenChatIn) => {
			const { context } = setup(location, 'stacked', [], true);
			RemoteNameContext.bindTo(context).set('');
			ProductQualityContext.bindTo(context).set('insider');
			ChatContextKeys.enabled.bindTo(context).set(true);
			ChatPartEnabledContext.bindTo(context).set(true);
			return choices.map(item => {
				const toggled = item.command.toggled;
				return {
					checked: context.contextMatchesRules(isICommandActionToggleInfo(toggled) ? toggled.condition : toggled),
					enabled: context.contextMatchesRules(item.command.precondition),
				};
			});
		};
		const chatAreaPicked = setup(ChatViewSessionsOpenChatIn.ChatPanel, 'stacked', [], true);
		await chatAreaPicked.pick(ChatViewSessionsOpenChatIn.ChatArea);
		const chatPanelPicked = setup(ChatViewSessionsOpenChatIn.ChatArea, 'stacked', [], true);
		await chatPanelPicked.pick(ChatViewSessionsOpenChatIn.ChatPanel);
		const selected = { checked: true, enabled: true };
		const unselected = { checked: false, enabled: true };
		assert.deepStrictEqual({
			chatArea: state(ChatViewSessionsOpenChatIn.ChatArea),
			chatPanel: state(ChatViewSessionsOpenChatIn.ChatPanel),
			chatAreaPicked: chatAreaPicked.updates,
			chatPanelPicked: chatPanelPicked.updates,
		}, {
			chatArea: [unselected, selected, unselected],
			chatPanel: [selected, unselected, unselected],
			chatAreaPicked: [{ key: locationSetting, value: 'chatArea', target: ConfigurationTarget.USER }],
			chatPanelPicked: [{ key: locationSetting, value: 'chatPanel', target: ConfigurationTarget.USER }],
		});
	});

	test('writes only changed preferences at their effective targets without changing layout', async () => {
		const user = setup();
		const workspace = setup(ChatViewSessionsOpenChatIn.ChatPanel, 'sideBySide', [locationSetting]);
		const stacked = setup(ChatViewSessionsOpenChatIn.ChatPanel, 'stacked');
		const unchanged = setup();
		await user.pick(ChatViewSessionsOpenChatIn.EditorArea);
		await workspace.pick(ChatViewSessionsOpenChatIn.ChatArea);
		await stacked.pick(ChatViewSessionsOpenChatIn.ChatArea);
		await unchanged.pick(ChatViewSessionsOpenChatIn.ChatPanel);
		assert.deepStrictEqual({ user: user.updates, workspace: workspace.updates, stacked: stacked.updates, unchanged: unchanged.updates }, {
			user: [{ key: locationSetting, value: 'editorArea', target: ConfigurationTarget.USER }],
			workspace: [{ key: locationSetting, value: 'chatArea', target: ConfigurationTarget.WORKSPACE }],
			stacked: [],
			unchanged: [],
		});
	});
});
