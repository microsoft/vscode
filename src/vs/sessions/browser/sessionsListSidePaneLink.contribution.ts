/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionsListSidePaneLink.css';
import { $, append } from '../../base/browser/dom.js';
import { Codicon } from '../../base/common/codicons.js';
import { Disposable } from '../../base/common/lifecycle.js';
import { ThemeIcon } from '../../base/common/themables.js';
import { localize } from '../../nls.js';
import { IAccessibilityService } from '../../platform/accessibility/common/accessibility.js';
import { IActionViewItemService } from '../../platform/actions/browser/actionViewItemService.js';
import { IMenuEntryActionViewItemOptions, MenuEntryActionViewItem } from '../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuId, MenuItemAction } from '../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../platform/notification/common/notification.js';
import { registerIcon } from '../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../platform/theme/common/themeService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../workbench/common/contributions.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../workbench/contrib/sessions/common/sessionCommands.js';
import { SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, SessionsListAutoHide, toSessionsListAutoHide } from '../../workbench/contrib/sessions/common/sessionConfig.js';
import { AgentsWindowMenus } from './agentsWindowMenus.js';
import { TOGGLE_SESSIONS_LIST_COMMAND_ID } from './layoutActions.js';

const linkedIcon = registerIcon('sessions-layout-linked', Codicon.link, localize('sessionsLayoutLinkedIcon', "Icon on the Sessions list and side panel toggles while opening the side panel hides the Sessions list."));

/** What the link does in each mode that links the Sessions list and the side panel. */
type LinkDescriptions = { readonly [mode in Exclude<SessionsListAutoHide, 'never'>]: string };

/**
 * A layout toggle of the title bar that shows a link badge, and says in its tooltip and accessible name what the link
 * does, while opening the side panel and showing the Sessions list make room for each other.
 */
export class LinkedLayoutToggleActionViewItem extends MenuEntryActionViewItem {

	private badge: HTMLElement | undefined;

	constructor(
		action: MenuItemAction,
		options: IMenuEntryActionViewItemOptions | undefined,
		private readonly linkDescriptions: LinkDescriptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@INotificationService notificationService: INotificationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IThemeService themeService: IThemeService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IAccessibilityService accessibilityService: IAccessibilityService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super(action, options, keybindingService, notificationService, contextKeyService, themeService, contextMenuService, accessibilityService);

		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING)) {
				this.updateLink();
			}
		}));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('sessions-layout-link-toggle');
		this.badge = append(container, $('span.sessions-layout-link-badge'));
		this.badge.classList.add(...ThemeIcon.asClassNameArray(linkedIcon));
		this.badge.setAttribute('aria-hidden', 'true');
		this.updateLink();
	}

	protected override getTooltip(): string {
		const tooltip = super.getTooltip();
		const mode = this.getMode();
		return mode !== 'never' ? localize('linkedLayoutToggleTooltip', "{0}\n{1}", tooltip, this.linkDescriptions[mode]) : tooltip;
	}

	private getMode(): SessionsListAutoHide {
		return toSessionsListAutoHide(this.configurationService.getValue(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING));
	}

	private updateLink(): void {
		this.badge?.classList.toggle('linked', this.getMode() !== 'never');
		this.updateTooltip();
	}
}

class SessionsListSidePaneLinkContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.sessionsListSidePaneLink';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
	) {
		super();

		const register = (menu: MenuId, commandId: string, linkDescriptions: LinkDescriptions) => this._register(actionViewItemService.register(menu, commandId, (action, options, instantiationService) =>
			action instanceof MenuItemAction ? instantiationService.createInstance(LinkedLayoutToggleActionViewItem, action, options, linkDescriptions) : undefined));

		register(AgentsWindowMenus.TitleBarLeftLayout, TOGGLE_SESSIONS_LIST_COMMAND_ID, {
			adaptive: localize('sessionsListLinkedToSidePanelAdaptive', "Linked to the side panel: showing the Sessions list narrows or closes the side panel where the chat needs the width."),
			always: localize('sessionsListLinkedToSidePanel', "Linked to the side panel: showing the Sessions list closes the side panel."),
		});
		register(AgentsWindowMenus.TitleBarSessionMenu, TOGGLE_SIDE_PANEL_COMMAND_ID, {
			adaptive: localize('sidePanelLinkedToSessionsListAdaptive', "Linked to the Sessions list: opening the side panel hides the Sessions list where the chat or the editor needs the width."),
			always: localize('sidePanelLinkedToSessionsList', "Linked to the Sessions list: opening the side panel hides the Sessions list."),
		});
	}
}

registerWorkbenchContribution2(SessionsListSidePaneLinkContribution.ID, SessionsListSidePaneLinkContribution, WorkbenchPhase.BlockRestore);
