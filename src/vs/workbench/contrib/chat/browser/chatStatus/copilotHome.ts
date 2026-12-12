/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getActiveElement, getActiveWindow, getWindow, isAncestor, isAncestorOfActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { combinedDisposable, Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { GlobalActivityBarItems, IGlobalActivityBarItem, IGlobalActivityBarItemAccessor } from '../../../../browser/parts/globalCompositeBar.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ChatEntitlement, IChatEntitlementService, isChatQuotaExceeded } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatConfiguration, OPEN_AGENTS_WINDOW_COMMAND_ID, OPEN_AGENTS_WINDOW_PRECONDITION } from '../../common/constants.js';
import { CHAT_CATEGORY, CHAT_OPEN_ACTION_ID } from '../actions/chatActions.js';
import { CHAT_VIEW_STATUS_ENTRY_IDS, CopilotEntryPoint, getCopilotEntryPoint, OPEN_COPILOT_HOME_COMMAND_ID } from './chatStatus.js';
import { ChatStatusDashboard, IChatStatusDashboardOptions } from './chatStatusDashboard.js';
import { ChatStatusEntry, IChatStatusItemService } from './chatStatusItemService.js';
import { announceAsDialog, COPILOT_ACCOUNT_PANEL_HOVER_CLASS, CopilotAccountSection, hasKeyboardFocus, ICopilotAccountAction, restoreFocusOnClose } from './copilotAccountPanel.js';
import { logCopilotEntryPointOpened } from './copilotEntryPointTelemetry.js';
import { getInlineSuggestionsStatusBarItem } from './inlineSuggestionsStatusEntry.js';

/** Copilot's item in the global activity bar, between Accounts and Manage. */
export const COPILOT_HOME_ITEM_ID = 'workbench.actions.copilot';

/** Opens where the Copilot subscription of the signed-in account is managed. */
export const MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID = 'workbench.action.chat.manageSubscription';

/** Opens Copilot's settings on GitHub, or says why it cannot. */
const MANAGE_COPILOT_SETTINGS_COMMAND_ID = 'workbench.action.chat.manageSettings';

//#region The account's actions

/**
 * The icon actions next to Copilot's account in both entry points, in groups: Open Chat and Open Agents Window,
 * then Manage Subscription. Inline Suggestions follows them while its status bar item shows.
 */
export function getCopilotAccountActions(): ICopilotAccountAction[][] {
	const surfaces: ICopilotAccountAction[] = [
		{ commandId: CHAT_OPEN_ACTION_ID, label: localize('copilotHome.openChat', "Open Chat"), icon: Codicon.chatSparkle, telemetryAction: 'openChat' },
	];
	// Only desktop has the Agents window
	if (CommandsRegistry.getCommand(OPEN_AGENTS_WINDOW_COMMAND_ID)) {
		surfaces.push({ commandId: OPEN_AGENTS_WINDOW_COMMAND_ID, label: localize('copilotHome.openAgentsWindow', "Open Agents Window"), icon: Codicon.agent, precondition: OPEN_AGENTS_WINDOW_PRECONDITION, telemetryAction: 'openAgentsWindow' });
	}
	return [surfaces, [{ commandId: MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID, label: localize('copilotHome.manageSubscription', "Manage Subscription"), icon: Codicon.linkExternal, telemetryAction: 'manageSubscription' }]];
}

/**
 * Copilot's plan and its usage without the inline suggestion settings, which have a status bar item of their own,
 * for where the plan shows next to other UI, such as its usage link in the chat welcome.
 */
export function getCopilotPlanDashboardOptions(): IChatStatusDashboardOptions {
	return {
		disableInlineSuggestionsSettings: true,
		disableModelSelection: true,
		disableProviderOptions: true,
		disableCompletionsSnooze: true,
		contributedEntryFilter: entry => !CHAT_VIEW_STATUS_ENTRY_IDS.includes(entry.id),
	};
}

/**
 * Other status of Copilot, such as Monitoring, and the row that opens Level Up while it's enabled, one row each like the
 * footer of the Agents window's panel, or `undefined` when there is none. Session Sync and the Codebase Semantic Index
 * show in the Chat view instead.
 */
export function createOtherStatusFooter(instantiationService: IInstantiationService, chatStatusItemService: IChatStatusItemService, store: DisposableStore): HTMLElement | undefined {
	const isOther = (entry: ChatStatusEntry) => !CHAT_VIEW_STATUS_ENTRY_IDS.includes(entry.id);
	// Rendered every time, so Level Up's experiment trigger logs whenever its row could show, as from the status bar
	const content = ChatStatusDashboard.instantiateInContents(instantiationService, store, {
		disableUsage: true,
		disableSetup: true,
		disableInlineSuggestionsSettings: true,
		disableModelSelection: true,
		disableProviderOptions: true,
		disableCompletionsSnooze: true,
		contributedEntryFilter: isOther,
		showLevelUp: true,
	});
	if (!content.firstElementChild?.childElementCount && ![...chatStatusItemService.getEntries()].some(isOther)) {
		return undefined;
	}
	const footer = $('section.copilot-account-panel-footer', { 'aria-label': localize('copilotHome.otherStatus', "Copilot status") });
	footer.appendChild(content);
	return footer;
}

//#endregion

//#region Anchoring

/** Opens Copilot's home on the side of `anchor` that faces away from the edge of the window it sits on. */
export function getCopilotHomePosition(anchor: HTMLElement, layoutService: IWorkbenchLayoutService): HoverPosition {
	const window = getWindow(anchor);
	if (isAncestor(anchor, layoutService.getContainer(window, Parts.ACTIVITYBAR_PART) ?? null)) {
		return layoutService.getSideBarPosition() === Position.LEFT ? HoverPosition.RIGHT : HoverPosition.LEFT;
	}
	if (isAncestor(anchor, layoutService.getContainer(window, Parts.STATUSBAR_PART) ?? null)) {
		return HoverPosition.ABOVE;
	}
	return HoverPosition.BELOW;
}

/** Where the Command Palette opens, for when no item of Copilot's is on screen, for example in Zen mode. */
function createWindowAnchor(layoutService: IWorkbenchLayoutService, store: DisposableStore): HTMLElement {
	const anchor = append(layoutService.activeContainer, $('div'));
	anchor.style.position = 'absolute';
	anchor.style.left = '50%';
	anchor.style.top = `${layoutService.activeContainerOffset.quickPickTop}px`;
	store.add(toDisposable(() => anchor.remove()));
	return anchor;
}

/**
 * Opens Copilot's home next to `anchor` when it is an element, otherwise next to Copilot's item, the
 * inline suggestions item, or where the Command Palette opens. Resolves once it closes, to whether it opened.
 * `fromKeyboard` tells whether Enter or Space on `anchor` opened it; without it, keyboard focus on `anchor` tells.
 */
export async function openCopilotHome(accessor: ServicesAccessor, anchor?: unknown, fromKeyboard?: unknown): Promise<boolean> {
	const hoverService = accessor.get(IHoverService);
	const instantiationService = accessor.get(IInstantiationService);
	const layoutService = accessor.get(IWorkbenchLayoutService);
	const chatStatusItemService = accessor.get(IChatStatusItemService);
	const telemetryService = accessor.get(ITelemetryService);

	const element = isHTMLElement(anchor) && anchor.isConnected
		? anchor
		: GlobalActivityBarItems.getElement(COPILOT_HOME_ITEM_ID) ?? getInlineSuggestionsStatusBarItem(getActiveWindow());

	// A panel opened from the keyboard (the focused item, the Command Palette or a keybinding) starts on its first action
	const opensFromKeyboard = typeof fromKeyboard === 'boolean' ? fromKeyboard : !isHTMLElement(anchor) || hasKeyboardFocus(anchor);
	const trigger = typeof fromKeyboard === 'boolean' ? (fromKeyboard ? 'keyboard' : 'mouse') : !isHTMLElement(anchor) ? 'command' : opensFromKeyboard ? 'keyboard' : 'mouse';
	if (element) {
		// Clicking what the home opened from closes it, while opening it again from the Command Palette keeps it
		const openHome = hoverService.getStickyHover(element);
		if (openHome) {
			if (element === anchor) {
				openHome.dispose();
			}
			return true;
		}

		// Escape returns focus to the item the home opened from. Opened from elsewhere, such as the chat, focus stays there.
		if (element === anchor && !isAncestorOfActiveElement(element)) {
			element.focus({ preventScroll: true });
		}
	}
	const active = getActiveElement();
	const returnFocusTo = element && element === anchor ? element : isHTMLElement(active) && active !== active.ownerDocument.body ? active : undefined;

	hoverService.hideHover(true);
	const store = new DisposableStore();
	const closed = new DeferredPromise<void>();
	store.add(toDisposable(() => closed.complete()));
	if (element?.hasAttribute('aria-haspopup')) {
		element.setAttribute('aria-expanded', 'true');
		store.add(toDisposable(() => element.setAttribute('aria-expanded', 'false')));
	}

	// The account and its plan, in the design of the Agents window's account panel, then any other status of Copilot
	let hover: IHoverWidget | undefined;
	const content = $('div.copilot-account-panel');
	if (returnFocusTo) {
		store.add(restoreFocusOnClose(returnFocusTo, content));
	}
	const target = element ?? createWindowAnchor(layoutService, store);
	const section = store.add(instantiationService.createInstance(CopilotAccountSection, {
		entryPoint: 'activityBar',
		identityActions: getCopilotAccountActions(),
		targetWindow: getWindow(target),
		close: () => hover?.dispose(),
	}));
	append(content, $('.copilot-account-panel-identities')).appendChild(section.element);
	const footer = createOtherStatusFooter(instantiationService, chatStatusItemService, store);
	if (footer) {
		content.appendChild(footer);
	}

	hover = hoverService.showInstantHover({
		content,
		target,
		additionalClasses: [COPILOT_ACCOUNT_PANEL_HOVER_CLASS],
		position: { hoverPosition: getCopilotHomePosition(target, layoutService) },
		persistence: { sticky: true, hideOnHover: false },
		// Like the Agents window's panel, it scrolls once it would take most of the window
		appearance: { showPointer: false, maxHeightRatio: 0.8, skipFadeInAnimation: true },
		trapFocus: opensFromKeyboard,
		onDidShow: () => {
			announceAsDialog(content, localize('copilotHome.dialog', "Copilot"));
			if (opensFromKeyboard) {
				section.focus();
			}
		},
		onDidHide: () => {
			hover = undefined;
			store.dispose();
		},
	}, true);
	if (!hover) {
		store.dispose();
		return false;
	}
	logCopilotEntryPointOpened(telemetryService, 'activityBar', trigger, true);
	await closed.p;
	return true;
}

//#endregion

//#region Copilot's item

/** What Copilot's item shows. It never looks unavailable just because inline suggestions are off. */
export type CopilotState = 'available' | 'paused' | 'unavailable';

/** Copilot is paused when its credits ran out with no budget to continue, and unavailable when disabled. */
export function getCopilotState(chatEntitlementService: IChatEntitlementService): CopilotState {
	const { sentiment, entitlement, quotas } = chatEntitlementService;
	if (sentiment.disabled || sentiment.untrusted) {
		return 'unavailable';
	}
	return isChatQuotaExceeded(entitlement, quotas) ? 'paused' : 'available';
}

/** What Copilot's item in the activity bar shows, or `undefined` when it is not there. */
export function getCopilotHomeItemState(entryPoint: CopilotEntryPoint, chatEntitlementService: IChatEntitlementService): CopilotState | undefined {
	if (entryPoint !== 'activityBar' || chatEntitlementService.sentiment.hidden) {
		return undefined;
	}
	return getCopilotState(chatEntitlementService);
}

function getCopilotItem(state: CopilotState, run: (element: HTMLElement, fromKeyboard: boolean) => void): IGlobalActivityBarItem {
	switch (state) {
		case 'unavailable':
			return { id: COPILOT_HOME_ITEM_ID, name: localize('copilotHome.item.unavailable', "Copilot (Disabled)"), icon: Codicon.copilotUnavailable, run };
		case 'paused':
			return { id: COPILOT_HOME_ITEM_ID, name: localize('copilotHome.item.paused', "Copilot (Limit Reached)"), icon: Codicon.copilotWarning, run };
		default:
			return { id: COPILOT_HOME_ITEM_ID, name: localize('copilotHome.item', "Copilot"), icon: Codicon.copilot, run };
	}
}

/**
 * Copilot's plan and usage away from the status bar, see {@link ChatConfiguration.CopilotEntryPoint}. With
 * `activityBar`, Copilot's home opens from an item in the activity bar between Accounts and Manage, or in the
 * title bar when the activity bar shows its global items there. Manage Copilot Subscription is a command in both
 * entry points away from the status bar, and Show Copilot Plan and Usage opens Copilot's home.
 */
export class CopilotHomeContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.copilotHome';

	private readonly commands = this._register(new MutableDisposable());
	private commandsEntryPoint: CopilotEntryPoint = 'statusBar';
	private readonly item = this._register(new MutableDisposable<IGlobalActivityBarItemAccessor>());
	private itemState: CopilotState | undefined;

	constructor(
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();

		this.update();

		this._register(Event.any(
			chatEntitlementService.onDidChangeSentiment,
			chatEntitlementService.onDidChangeEntitlement,
			chatEntitlementService.onDidChangeQuotaExceeded,
			chatEntitlementService.onDidChangeQuotaRemaining,
		)(() => this.update()));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.CopilotEntryPoint)) {
				this.update();
			}
		}));
	}

	private update(): void {
		const entryPoint = getCopilotEntryPoint(this.configurationService);
		if (entryPoint !== this.commandsEntryPoint) {
			this.commandsEntryPoint = entryPoint;
			// A command registers once at a time, so the old ones go first
			this.commands.clear();
			this.commands.value = this.registerCommands(entryPoint);
		}

		// The Agents window has no activity bar
		const state = this.environmentService.isSessionsWindow ? undefined : getCopilotHomeItemState(entryPoint, this.chatEntitlementService);
		if (state === this.itemState) {
			return;
		}

		this.itemState = state;
		if (!state) {
			this.item.clear();
			return;
		}

		const item = getCopilotItem(state, (element, fromKeyboard) => this.commandService.executeCommand(OPEN_COPILOT_HOME_COMMAND_ID, element, fromKeyboard));
		if (this.item.value) {
			this.item.value.update(item);
		} else {
			this.item.value = GlobalActivityBarItems.add(item);
		}
	}

	private registerCommands(entryPoint: CopilotEntryPoint): IDisposable | undefined {
		switch (entryPoint) {
			case 'activityBar':
				return combinedDisposable(registerAction2(OpenCopilotHomeAction), registerAction2(ManageCopilotSubscriptionAction));
			case 'accountsPanel':
				return registerAction2(ManageCopilotSubscriptionAction);
			default:
				return undefined;
		}
	}
}

//#endregion

//#region Commands

const inCommandPalette = ContextKeyExpr.and(ChatContextKeys.enabled, IsSessionsWindowContext.negate());

export class OpenCopilotHomeAction extends Action2 {

	constructor() {
		super({
			id: OPEN_COPILOT_HOME_COMMAND_ID,
			title: localize2('copilotHome.open', "Show Copilot Plan and Usage"),
			category: CHAT_CATEGORY,
			precondition: ChatContextKeys.enabled,
			menu: { id: MenuId.CommandPalette, when: inCommandPalette },
		});
	}

	run(accessor: ServicesAccessor, anchor?: unknown, fromKeyboard?: unknown): Promise<boolean> {
		return openCopilotHome(accessor, anchor, fromKeyboard);
	}
}

export class ManageCopilotSubscriptionAction extends Action2 {

	constructor() {
		super({
			id: MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID,
			title: localize2('copilotHome.manageSubscription.command', "Manage Copilot Subscription"),
			category: CHAT_CATEGORY,
			precondition: ChatContextKeys.enabled,
			menu: { id: MenuId.CommandPalette, when: inCommandPalette },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const chatEntitlementService = accessor.get(IChatEntitlementService);
		const defaultAccountService = accessor.get(IDefaultAccountService);
		const productService = accessor.get(IProductService);
		const openerService = accessor.get(IOpenerService);
		const commandService = accessor.get(ICommandService);

		// Organizations manage the seats of their members, and GitHub Enterprise accounts live on their own host
		const entitlement = chatEntitlementService.entitlement;
		const managedByOrganization = entitlement === ChatEntitlement.Business || entitlement === ChatEntitlement.Enterprise;
		const managePlanUrl = productService.defaultChatAgent?.managePlanUrl;
		if (managePlanUrl && !managedByOrganization && !defaultAccountService.currentDefaultAccount?.enterprise) {
			await openerService.open(URI.parse(managePlanUrl));
			return;
		}
		await commandService.executeCommand(MANAGE_COPILOT_SETTINGS_COMMAND_ID);
	}
}

//#endregion
