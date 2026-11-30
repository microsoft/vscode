/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { Menu } from '../../../../../base/browser/ui/menu/menu.js';
import { MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ProductQualityContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { defaultMenuStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ChatPartEnabledContext, RemoteNameContext } from '../../../../common/contextkeys.js';
import { AgentsModeActive } from '../../../../contrib/chat/browser/agentSessions/agentsModeActions.js';
import { ChatViewId } from '../../../../contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../contrib/chat/common/actions/chatContextKeys.js';
import { ChatConfiguration, ChatViewSessionsOpenChatIn } from '../../../../contrib/chat/common/constants.js';
import '../../../../contrib/sessions/browser/chatView/chatViewOpenInChatPart.contribution.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup } from '../fixtureUtils.js';

function renderShowChatIn({ container, disposableStore, theme }: ComponentFixtureContext, { stacked = false, agentsMode = false } = {}): void {
	const configuration = new TestConfigurationService({
		[ChatConfiguration.AgentEnabled]: true,
		[ChatConfiguration.ChatViewSessionsOpenChatIn]: stacked || agentsMode ? ChatViewSessionsOpenChatIn.ChatArea : ChatViewSessionsOpenChatIn.ChatPanel,
		[ChatConfiguration.ChatViewSessionsOrientation]: stacked || agentsMode ? 'stacked' : 'sideBySide',
	});
	const context = disposableStore.add(new ContextKeyService(configuration));
	context.createKey('view', ChatViewId);
	RemoteNameContext.bindTo(context).set('');
	ProductQualityContext.bindTo(context).set('insider');
	ChatContextKeys.enabled.bindTo(context).set(true);
	ChatPartEnabledContext.bindTo(context).set(true);
	AgentsModeActive.bindTo(context).set(agentsMode);

	const instantiationService = createEditorServices(disposableStore, { colorTheme: theme });
	const menuService = disposableStore.add(instantiationService.createInstance(MenuService));
	const submenu = menuService.getMenuActions(MenuId.ViewTitle, context).flatMap(([, actions]) => actions)
		.find((action): action is SubmenuItemAction => action instanceof SubmenuItemAction && action.item.submenu === MenuId.ChatViewShowChatIn);
	const checked = agentsMode ? 1 : 0;
	if (!submenu || submenu.actions.length !== 3 || !(submenu.actions[checked] instanceof MenuItemAction) || !submenu.actions[checked].checked
		|| submenu.actions[1].enabled === stacked) {
		throw new Error('Expected Chat Panel checked and Chat Area enabled only in the side-by-side layout, and Chat Area checked and enabled in Agents mode');
	}

	container.classList.add('monaco-workbench');
	container.style.width = '420px';
	container.style.height = '140px';
	container.style.padding = '24px';
	container.style.boxSizing = 'border-box';
	container.style.background = 'var(--vscode-sideBar-background)';
	const host = append(container, $('.context-view.monaco-menu-container'));
	host.style.width = '180px';
	const menu = disposableStore.add(new Menu(host, [submenu], {}, defaultMenuStyles));
	menu.trigger(menu.indexOfAction(submenu));
	if (host.querySelectorAll('.monaco-submenu [role="menuitemcheckbox"]').length !== 3) {
		throw new Error('The Show Chat In submenu did not render all three checked-state menu items');
	}
}

export default defineThemedFixtureGroup({ path: 'chat/' }, {
	ShowChatIn: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		render: context => renderShowChatIn(context),
	}),
	ShowChatInStacked: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		render: context => renderShowChatIn(context, { stacked: true }),
	}),
	ShowChatInAgentsMode: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		render: context => renderShowChatIn(context, { agentsMode: true }),
	}),
});
