/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ProductQualityContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatPartEnabledContext } from '../../../../common/contextkeys.js';
import { CHAT_CATEGORY } from '../../../chat/browser/actions/chatActions.js';
import { AgentsModeActive } from '../../../chat/browser/agentSessions/agentsModeActions.js';
import { ChatViewId } from '../../../chat/browser/chat.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration, ChatViewSessionsOpenChatIn } from '../../../chat/common/constants.js';
import { AgentsViewAvailable } from '../agentsView/agentsChatPartContext.js';

export function registerChatViewShowChatInActions(): IDisposable {
	const store = new DisposableStore();
	const available = ContextKeyExpr.and(
		ChatContextKeys.enabled,
		AgentsViewAvailable,
		ProductQualityContext.notEqualsTo('stable'),
		ChatPartEnabledContext,
		AgentsModeActive.negate(),
		ChatContextKeys.agentsViewActive.negate(),
	);
	const locationSetting = ChatConfiguration.ChatViewSessionsOpenChatIn;
	const orientationSetting = ChatConfiguration.ChatViewSessionsOrientation;

	for (const [order, { location, title, menuTitle }] of [
		{ location: ChatViewSessionsOpenChatIn.ChatPanel, title: localize2('chat.showChatIn.chatPanel.command', "Show Chat in Chat Panel"), menuTitle: localize2('chat.showChatIn.chatPanel', "Chat Panel") },
		{ location: ChatViewSessionsOpenChatIn.ChatArea, title: localize2('chat.showChatIn.chatArea.command', "Show Chat in Chat Area"), menuTitle: localize2('chat.showChatIn.chatArea', "Chat Area") },
		{ location: ChatViewSessionsOpenChatIn.EditorArea, title: localize2('chat.showChatIn.editorArea.command', "Show Chat in Editor Area"), menuTitle: localize2('chat.showChatIn.editorArea', "Editor Area") },
	].entries()) {
		const command = {
			id: `workbench.action.chat.showChatIn.${location}`,
			title,
			category: CHAT_CATEGORY,
			precondition: available,
			toggled: ContextKeyExpr.equals(`config.${locationSetting}`, location),
		};
		store.add(registerAction2(class extends Action2 {
			constructor() {
				super({ ...command, f1: true });
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				const configurationService = accessor.get(IConfigurationService);
				if (configurationService.getValue(locationSetting) === location) {
					return;
				}

				const updatePreference = (key: ChatConfiguration, value: string) => configurationService.updateValue(key, value,
					configurationService.inspect(key).workspaceValue === undefined ? ConfigurationTarget.USER : ConfigurationTarget.WORKSPACE);
				if (location === ChatViewSessionsOpenChatIn.ChatArea && configurationService.getValue(orientationSetting) === 'stacked') {
					await updatePreference(orientationSetting, 'sideBySide');
				}
				await updatePreference(locationSetting, location);
			}
		}));
		store.add(MenuRegistry.appendMenuItem(MenuId.ChatViewShowChatIn, {
			command: { ...command, title: menuTitle },
			group: 'navigation',
			order,
			when: available,
		}));
	}

	store.add(MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
		submenu: MenuId.ChatViewShowChatIn,
		title: localize2('chat.showChatIn', "Show Chat In"),
		group: '3_configure',
		order: 13,
		when: ContextKeyExpr.and(available, ContextKeyExpr.equals('view', ChatViewId)),
	}));
	return store;
}
