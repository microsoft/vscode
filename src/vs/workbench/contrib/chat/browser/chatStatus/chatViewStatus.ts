/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, isHTMLElement } from '../../../../../base/browser/dom.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { IAction, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IMenuEntryActionViewItemOptions, MenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuId, MenuItemAction, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ChatViewId } from '../chat.js';
import { CHAT_VIEW_STATUS_ENTRY_IDS } from './chatStatus.js';
import { ChatStatusDashboard } from './chatStatusDashboard.js';
import { IChatStatusItemService } from './chatStatusItemService.js';
import { announceAsDialog, restoreFocusOnClose } from './copilotAccountPanel.js';

/** Shows Session Sync and the Codebase Semantic Index from their button in the Chat view's title. */
export const SHOW_CHAT_VIEW_STATUS_COMMAND_ID = 'workbench.action.chat.showSessionSyncAndIndex';

/** Whether Copilot shows Session Sync or the Codebase Semantic Index, which their button in the Chat view's title waits for. */
export const ChatViewStatusAvailableContext = new RawContextKey<boolean>('chatViewStatusAvailable', false, localize('chatViewStatusAvailable', "Whether Copilot shows Session Sync or the Codebase Semantic Index"));

const copilotEntryPointKey = `config.${ChatConfiguration.CopilotEntryPoint}`;

MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
	command: {
		id: SHOW_CHAT_VIEW_STATUS_COMMAND_ID,
		title: localize('chatViewStatus.button', "Session Sync and Codebase Index"),
		icon: Codicon.cloud,
	},
	group: 'navigation',
	// Just before Customizations
	order: 5,
	when: ContextKeyExpr.and(
		ChatContextKeys.enabled,
		ContextKeyExpr.equals('view', ChatViewId),
		IsSessionsWindowContext.negate(),
		ChatViewStatusAvailableContext,
		// Only while Copilot's plan and usage live away from the status bar, whose Copilot item shows these otherwise
		ContextKeyExpr.or(ContextKeyExpr.equals(copilotEntryPointKey, 'accountsPanel'), ContextKeyExpr.equals(copilotEntryPointKey, 'activityBar')),
	),
});

// The button in the Chat view's title opens the panel itself, see ChatViewStatusActionViewItem
CommandsRegistry.registerCommand(SHOW_CHAT_VIEW_STATUS_COMMAND_ID, (accessor, anchor?: unknown, fromKeyboard?: unknown) => openChatViewStatus(accessor, anchor, fromKeyboard === true));

/**
 * Session Sync, then the Codebase Semantic Index, with their states and actions, in a panel under `anchor`, or where
 * the Command Palette opens without one. Clicking the button it opened from again closes it.
 */
export function openChatViewStatus(accessor: ServicesAccessor, anchor: unknown, fromKeyboard: boolean): void {
	const hoverService = accessor.get(IHoverService);
	const instantiationService = accessor.get(IInstantiationService);
	const layoutService = accessor.get(IWorkbenchLayoutService);

	const element = isHTMLElement(anchor) && anchor.isConnected ? anchor : undefined;
	const open = element && hoverService.getStickyHover(element);
	if (open) {
		open.dispose();
		return;
	}

	hoverService.hideHover(true);
	const store = new DisposableStore();
	let target = element;
	if (!target) {
		target = append(layoutService.activeContainer, $('div'));
		target.style.position = 'absolute';
		target.style.left = '50%';
		target.style.top = `${layoutService.activeContainerOffset.quickPickTop}px`;
		const windowAnchor = target;
		store.add(toDisposable(() => windowAnchor.remove()));
	}
	const content = $('div.chat-view-status');
	if (element) {
		element.setAttribute('aria-expanded', 'true');
		store.add(toDisposable(() => element.setAttribute('aria-expanded', 'false')));
		// Escape, or closing it while focus is in it, puts focus back on the button
		store.add(restoreFocusOnClose(element, content));
	}
	content.appendChild(ChatStatusDashboard.instantiateInContents(instantiationService, store, {
		disableUsage: true,
		disableSetup: true,
		disableInlineSuggestionsSettings: true,
		disableModelSelection: true,
		disableProviderOptions: true,
		disableCompletionsSnooze: true,
		contributedEntryFilter: entry => CHAT_VIEW_STATUS_ENTRY_IDS.includes(entry.id),
		contributedEntryOrder: CHAT_VIEW_STATUS_ENTRY_IDS,
	}));

	const hover = hoverService.showInstantHover({
		content,
		target,
		additionalClasses: ['chat-view-status-hover'],
		position: { hoverPosition: HoverPosition.BELOW },
		persistence: { sticky: true, hideOnHover: false },
		appearance: { showPointer: true, skipFadeInAnimation: true },
		trapFocus: fromKeyboard,
		onDidShow: () => announceAsDialog(content, localize('chatViewStatus.panel', "Session Sync and Codebase Index")),
		onDidHide: () => store.dispose(),
	}, true);
	if (!hover) {
		store.dispose();
	}
}

/**
 * The button of Session Sync and the Codebase Semantic Index in the Chat view's title, which opens their panel under
 * itself on click, Enter or Space.
 */
export class ChatViewStatusActionViewItem extends MenuEntryActionViewItem {

	constructor(
		action: MenuItemAction,
		options: IMenuEntryActionViewItemOptions | undefined,
		@IKeybindingService keybindingService: IKeybindingService,
		@INotificationService notificationService: INotificationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IThemeService themeService: IThemeService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IAccessibilityService accessibilityService: IAccessibilityService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(action, options, keybindingService, notificationService, contextKeyService, themeService, contextMenuService, accessibilityService);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.label?.setAttribute('aria-haspopup', 'dialog');
		this.label?.setAttribute('aria-expanded', 'false');
	}

	override async onClick(event: MouseEvent): Promise<void> {
		event.preventDefault();
		event.stopPropagation();
		this.open(false);
	}

	/** What the toolbar runs on Enter or Space. */
	override getActionToRun(): IAction {
		return toAction({ id: this.action.id, label: this.action.label, run: () => this.open(true) });
	}

	private open(fromKeyboard: boolean): void {
		const anchor = this.label ?? this.element;
		if (anchor) {
			this.instantiationService.invokeFunction(openChatViewStatus, anchor, fromKeyboard);
		}
	}
}

/** Tells the button of Session Sync and the Codebase Semantic Index in the Chat view's title whether Copilot shows them. */
export class ChatViewStatusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatViewStatus';

	constructor(
		@IChatStatusItemService chatStatusItemService: IChatStatusItemService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		const available = ChatViewStatusAvailableContext.bindTo(contextKeyService);
		const update = () => available.set([...chatStatusItemService.getEntries()].some(entry => CHAT_VIEW_STATUS_ENTRY_IDS.includes(entry.id)));
		update();
		this._register(chatStatusItemService.onDidChangeEntries(() => update()));
	}
}
