/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow, isAncestor, isAncestorOfActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { combinedDisposable, Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { GlobalActivityBarItems, IGlobalActivityBarItem, IGlobalActivityBarItemAccessor } from '../../../../browser/parts/globalCompositeBar.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ChatEntitlement, IChatEntitlementService, isChatQuotaExceeded } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatConfiguration, OPEN_AGENTS_WINDOW_COMMAND_ID, OPEN_AGENTS_WINDOW_PRECONDITION } from '../../common/constants.js';
import { CHAT_CATEGORY, CHAT_OPEN_ACTION_ID } from '../actions/chatActions.js';
import { CopilotHomeMode, getCopilotHomeMode, INLINE_SUGGESTIONS_STATUS_ENTRY_IDS, OPEN_COPILOT_HOME_COMMAND_ID } from './chatStatus.js';
import { ChatStatusDashboard, hasChatStatusUsage, IChatStatusDashboardHeaderAction, IChatStatusDashboardOptions } from './chatStatusDashboard.js';
import { getInlineSuggestionsStatusBarItem } from './inlineSuggestionsStatusEntry.js';

/** Copilot's item in the global activity bar, between Accounts and Manage. */
export const COPILOT_HOME_ITEM_ID = 'workbench.actions.copilot';

export const MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID = 'workbench.action.chat.manageSubscription';

/** Opens Copilot's settings on GitHub, or says why it cannot. */
const MANAGE_COPILOT_SETTINGS_COMMAND_ID = 'workbench.action.chat.manageSettings';

//#region Dashboard

/** The actions in the header of Copilot's home: Open Chat, Open Agents Window and Manage Subscription. */
export function getCopilotHomeHeaderActions(): IChatStatusDashboardHeaderAction[] {
	const actions: IChatStatusDashboardHeaderAction[] = [
		{ commandId: CHAT_OPEN_ACTION_ID, label: localize('copilotHome.openChat', "Open Chat"), icon: Codicon.chatSparkle },
	];
	// Only desktop has the Agents window
	if (CommandsRegistry.getCommand(OPEN_AGENTS_WINDOW_COMMAND_ID)) {
		actions.push({ commandId: OPEN_AGENTS_WINDOW_COMMAND_ID, label: localize('copilotHome.openAgentsWindow', "Open Agents Window"), icon: Codicon.agent, precondition: OPEN_AGENTS_WINDOW_PRECONDITION });
	}
	actions.push({ commandId: MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID, label: localize('copilotHome.manageSubscription', "Manage Subscription"), icon: Codicon.linkExternal });
	return actions;
}

/** Copilot's home shows the plan and its usage, while the inline suggestions item shows the rest. */
export function getCopilotHomeDashboardOptions(): IChatStatusDashboardOptions {
	return {
		disableInlineSuggestionsSettings: true,
		disableModelSelection: true,
		disableProviderOptions: true,
		disableCompletionsSnooze: true,
		headerActions: getCopilotHomeHeaderActions(),
		contributedEntryFilter: entry => !INLINE_SUGGESTIONS_STATUS_ENTRY_IDS.has(entry.id),
	};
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
 */
export async function openCopilotHome(accessor: ServicesAccessor, anchor?: unknown): Promise<boolean> {
	const hoverService = accessor.get(IHoverService);
	const instantiationService = accessor.get(IInstantiationService);
	const layoutService = accessor.get(IWorkbenchLayoutService);
	const accessibilityService = accessor.get(IAccessibilityService);
	const chatEntitlementService = accessor.get(IChatEntitlementService);

	const element = isHTMLElement(anchor) && anchor.isConnected
		? anchor
		: GlobalActivityBarItems.getElement(COPILOT_HOME_ITEM_ID) ?? getInlineSuggestionsStatusBarItem();
	if (element) {
		// Clicking what the home opened from closes it, while opening it again from the Command Palette keeps it
		const openHome = hoverService.getStickyHover(element);
		if (openHome) {
			if (element === anchor) {
				openHome.dispose();
			}
			return true;
		}

		// Escape returns focus to where the home opened from
		if (!isAncestorOfActiveElement(element)) {
			element.focus({ preventScroll: true });
		}
	}

	hoverService.hideHover(true);
	const store = new DisposableStore();
	const closed = new DeferredPromise<void>();
	store.add(toDisposable(() => closed.complete()));
	if (element?.hasAttribute('aria-haspopup')) {
		element.setAttribute('aria-expanded', 'true');
		store.add(toDisposable(() => element.setAttribute('aria-expanded', 'false')));
	}

	// The plan and its usage can arrive after the home opened, for example right after the window opened
	const content = $('div');
	content.style.display = 'contents';
	const dashboard = store.add(new MutableDisposable<DisposableStore>());
	const renderDashboard = () => {
		const dashboardStore = dashboard.value = new DisposableStore();
		content.replaceChildren(ChatStatusDashboard.instantiateInContents(instantiationService, dashboardStore, getCopilotHomeDashboardOptions()));
	};
	renderDashboard();
	if (!hasChatStatusUsage(chatEntitlementService)) {
		const waitForUsage = store.add(new MutableDisposable());
		waitForUsage.value = Event.any(chatEntitlementService.onDidChangeQuotaRemaining, chatEntitlementService.onDidChangeEntitlement)(() => {
			if (hasChatStatusUsage(chatEntitlementService)) {
				waitForUsage.clear();
				renderDashboard();
			}
		});
	}

	const target = element ?? createWindowAnchor(layoutService, store);
	const hover = hoverService.showInstantHover({
		content,
		target,
		position: { hoverPosition: getCopilotHomePosition(target, layoutService) },
		persistence: { sticky: true },
		appearance: { showPointer: !!element, maxHeightRatio: 0.9, skipFadeInAnimation: accessibilityService.isMotionReduced() },
		trapFocus: true,
		onDidHide: () => store.dispose(),
	}, true);
	if (!hover) {
		store.dispose();
		return false;
	}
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
export function getCopilotHomeItemState(mode: CopilotHomeMode, chatEntitlementService: IChatEntitlementService): CopilotState | undefined {
	if (mode !== 'activityBar' || chatEntitlementService.sentiment.hidden) {
		return undefined;
	}
	return getCopilotState(chatEntitlementService);
}

function getCopilotItem(state: CopilotState, run: (element: HTMLElement) => void): IGlobalActivityBarItem {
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
 * Copilot's home while {@link ChatConfiguration.CopilotHome} moves it out of the status bar: the plan
 * and its usage, opened from an item in the activity bar between Accounts and Manage, or in the title
 * bar when the activity bar shows its global items there. Its commands exist only while the setting is on.
 */
export class CopilotHomeContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.copilotHome';

	private readonly commands = this._register(new MutableDisposable());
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
			if (e.affectsConfiguration(ChatConfiguration.CopilotHome)) {
				this.update();
			}
		}));
	}

	private update(): void {
		const mode = getCopilotHomeMode(this.configurationService);
		if (mode === 'off') {
			this.commands.clear();
		} else if (!this.commands.value) {
			this.commands.value = combinedDisposable(registerAction2(OpenCopilotHomeAction), registerAction2(ManageCopilotSubscriptionAction));
		}

		// The Agents window has no activity bar
		const state = this.environmentService.isSessionsWindow ? undefined : getCopilotHomeItemState(mode, this.chatEntitlementService);
		if (state === this.itemState) {
			return;
		}

		this.itemState = state;
		if (!state) {
			this.item.clear();
			return;
		}

		const item = getCopilotItem(state, element => this.commandService.executeCommand(OPEN_COPILOT_HOME_COMMAND_ID, element));
		if (this.item.value) {
			this.item.value.update(item);
		} else {
			this.item.value = GlobalActivityBarItems.add(item);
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

	run(accessor: ServicesAccessor, anchor?: unknown): Promise<boolean> {
		return openCopilotHome(accessor, anchor);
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
