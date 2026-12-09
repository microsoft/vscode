/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow, isAncestor, isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { ActionBar, ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { Action, IAction, Separator, SubmenuAction, toAction } from '../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow, safeIntl } from '../../../../../base/common/date.js';
import { Disposable, DisposableStore, MutableDisposable, combinedDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { language } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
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
import { ACCOUNT_SIGN_OUT_ACTION_ID, ACCOUNT_SUBMENU_ID, AccountsPanels, IAccountsPanel, MANAGE_DYNAMIC_AUTH_PROVIDERS_ACTION_ID, MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID } from '../../../../browser/parts/globalCompositeBar.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { createCodexAccountMenuActions, getCodexAccountPlanName, hasSignedInCodexChatGPTAccount, ICodexAccountService, shouldShowCodexAccount } from '../../../../services/agentHost/browser/codexAccountService.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatConfiguration, MANAGE_CHAT_COMMAND_ID, OPEN_AGENTS_WINDOW_COMMAND_ID, OPEN_AGENTS_WINDOW_PRECONDITION } from '../../common/constants.js';
import { CHAT_CATEGORY, CHAT_OPEN_ACTION_ID } from '../actions/chatActions.js';
import { INLINE_SUGGESTIONS_STATUS_ENTRY_IDS, isAccountsPanelEnabled } from './chatStatus.js';
import { ChatStatusDashboard } from './chatStatusDashboard.js';
import { ChatStatusEntry, IChatStatusItemService } from './chatStatusItemService.js';
import { getCodexRateLimitLabel, getCodexRateLimits } from './codexStatusDashboard.js';
import { COPILOT_ACCOUNT_PANEL_HOVER_CLASS, CopilotAccountSection, ICopilotAccountAction, restoreFocusOnClose, showActionNamesOnFocus } from './copilotAccountPanel.js';

/** Opens where the Copilot subscription of the signed-in account is managed. */
export const MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID = 'workbench.action.chat.manageSubscription';

/** Opens Copilot's settings on GitHub, or says why it cannot. */
const MANAGE_COPILOT_SETTINGS_COMMAND_ID = 'workbench.action.chat.manageSettings';

/** The Accounts menu's sign in to Copilot, which the Copilot section of the panel offers itself. */
const COPILOT_SIGN_IN_FROM_ACCOUNTS_ACTION_ID = 'workbench.action.chat.triggerSetupFromAccounts';

/** The lines of the Accounts menu for a ChatGPT account, which the panel shows in a section of its own. */
const CODEX_ACCOUNT_ACTION_IDS = new Set(['codex.chatgptAccount', 'codex.signInToChatGPT', 'codex.downloadingAgent']);

/** The icons of the actions in an account's submenu of the Accounts menu, which the panel shows next to the account. */
const ACCOUNT_ACTION_ICONS = new Map<string, ThemeIcon>([
	[MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, Codicon.extensions],
	[MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID, Codicon.mcp],
	[MANAGE_DYNAMIC_AUTH_PROVIDERS_ACTION_ID, Codicon.gear],
	[ACCOUNT_SIGN_OUT_ACTION_ID, Codicon.signOut],
]);

const percentageFormatter = safeIntl.NumberFormat(language, { maximumFractionDigits: 0 });

/** The icon actions next to Copilot's account, in groups: Open Chat and Open Agents Window, then Manage Subscription. */
export function getCopilotAccountActions(): ICopilotAccountAction[][] {
	const surfaces: ICopilotAccountAction[] = [
		{ commandId: CHAT_OPEN_ACTION_ID, label: localize('accountsPanel.openChat', "Open Chat"), icon: Codicon.chatSparkle },
	];
	// Only desktop has the Agents window
	if (CommandsRegistry.getCommand(OPEN_AGENTS_WINDOW_COMMAND_ID)) {
		surfaces.push({ commandId: OPEN_AGENTS_WINDOW_COMMAND_ID, label: localize('accountsPanel.openAgentsWindow', "Open Agents Window"), icon: Codicon.agent, precondition: OPEN_AGENTS_WINDOW_PRECONDITION });
	}
	return [surfaces, [{ commandId: MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID, label: localize('accountsPanel.manageSubscription', "Manage Subscription"), icon: Codicon.linkExternal }]];
}

/** Opens the panel on the side of `anchor` that faces away from the edge of the window: next to the activity bar, or under the title bar. */
export function getAccountsPanelPosition(anchor: HTMLElement, layoutService: IWorkbenchLayoutService): HoverPosition {
	if (isAncestor(anchor, layoutService.getContainer(getWindow(anchor), Parts.ACTIVITYBAR_PART) ?? null)) {
		return layoutService.getSideBarPosition() === Position.LEFT ? HoverPosition.RIGHT : HoverPosition.LEFT;
	}
	return HoverPosition.BELOW;
}

/** A line of the Accounts menu in the panel: a signed-in account with its actions, or a plain action. */
export type AccountsPanelLine =
	| { readonly kind: 'account'; readonly label: string; readonly actions: readonly IAction[] }
	| { readonly kind: 'action'; readonly action: IAction };

/**
 * The lines of the Accounts menu that the panel lists under the Copilot and ChatGPT sections, in
 * groups as the menu separates them. The panel shows Copilot's sign in and ChatGPT itself.
 */
export function getAccountsPanelLines(menuActions: readonly IAction[], showsCopilot: boolean): AccountsPanelLine[][] {
	const groups: AccountsPanelLine[][] = [[]];
	for (const action of menuActions) {
		if (action instanceof Separator) {
			if (groups[groups.length - 1].length) {
				groups.push([]);
			}
		} else if (CODEX_ACCOUNT_ACTION_IDS.has(action.id) || (showsCopilot && action.id === COPILOT_SIGN_IN_FROM_ACCOUNTS_ACTION_ID)) {
			continue;
		} else if (action instanceof SubmenuAction && action.id === ACCOUNT_SUBMENU_ID) {
			groups[groups.length - 1].push({ kind: 'account', label: action.label, actions: action.actions });
		} else {
			groups[groups.length - 1].push({ kind: 'action', action });
		}
	}
	return groups.filter(group => group.length > 0);
}

type CreateActionBar = (container: HTMLElement, options?: { readonly orientation?: ActionsOrientation; readonly ariaLabel?: string }) => ActionBar;

/** Shows the names of the icon actions in `container` on keyboard focus. */
type ShowNames = (container: HTMLElement, actionBar: ActionBar) => void;

/**
 * The Accounts panel of the editor window, in the design of the Agents window's account panel: Copilot's
 * account and plan, a ChatGPT account when there is one, then every other line of today's Accounts menu.
 * Each signed-in account gets a row with its actions as icons in a pill, and the other lines keep their
 * groups and order in one list.
 */
export class AccountsPanel implements IAccountsPanel {

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IHoverService private readonly hoverService: IHoverService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@ICodexAccountService private readonly codexAccountService: ICodexAccountService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IChatStatusItemService private readonly chatStatusItemService: IChatStatusItemService,
	) { }

	/** Opens the panel next to `anchor`. Opened from the keyboard, it starts on its first action and keeps focus in, like the Agents window's panel. */
	async open(anchor: HTMLElement, menuActions: readonly IAction[], fromKeyboard: boolean): Promise<void> {
		// Clicking the Accounts item again closes the panel
		const open = this.hoverService.getStickyHover(anchor);
		if (open) {
			open.dispose();
			return;
		}

		if (!isAncestorOfActiveElement(anchor)) {
			anchor.focus({ preventScroll: true });
		}

		this.hoverService.hideHover(true);
		const store = new DisposableStore();
		const closed = new DeferredPromise<void>();
		store.add(toDisposable(() => closed.complete()));
		anchor.setAttribute('aria-expanded', 'true');
		store.add(toDisposable(() => anchor.setAttribute('aria-expanded', 'false')));

		let hover: IHoverWidget | undefined;
		const close = () => hover?.dispose();
		const content = $('div.copilot-account-panel.accounts-panel');
		store.add(restoreFocusOnClose(anchor, content));
		const actionBars: ActionBar[] = [];
		const createActionBar: CreateActionBar = (container, options) => {
			const actionBar = store.add(new ActionBar(container, { orientation: options?.orientation, ariaLabel: options?.ariaLabel }));
			store.add(actionBar.onWillRun(() => close()));
			actionBars.push(actionBar);
			return actionBar;
		};

		// Like the icons next to Copilot's account, keyboard focus on an icon of ChatGPT or an account shows its name
		const keyboardHover = store.add(new MutableDisposable<IHoverWidget>());
		const hoverGroupId = generateUuid();
		const showNames: ShowNames = (container, actionBar) => store.add(showActionNamesOnFocus(container, actionBar, this.hoverService, keyboardHover, hoverGroupId));

		// Copilot's account and plan, or only who is signed in while AI features are off, then ChatGPT's
		const identities = append(content, $('.copilot-account-panel-identities'));
		const showsCopilot = !this.chatEntitlementService.sentiment.hidden;
		const copilot = store.add(this.instantiationService.createInstance(CopilotAccountSection, {
			identityActions: showsCopilot ? getCopilotAccountActions() : [],
			accountOnly: !showsCopilot,
			targetWindow: getWindow(anchor),
			close,
		}));
		if (copilot.hasContent) {
			identities.appendChild(copilot.element);
		}
		// Like the Accounts menu, ChatGPT shows once the accounts it shares with the menu resolve
		if (menuActions.some(action => CODEX_ACCOUNT_ACTION_IDS.has(action.id))) {
			this.renderChatGPT(identities, store, createActionBar, showNames);
		}
		if (!identities.childElementCount) {
			identities.remove();
		}

		// Other status of Copilot, such as Monitoring, while the inline suggestions item shows theirs
		const footer = showsCopilot ? this.createOtherStatusFooter(store) : undefined;
		if (footer) {
			content.appendChild(footer);
		}

		this.renderLines(content, getAccountsPanelLines(menuActions, showsCopilot), createActionBar, showNames);

		hover = this.hoverService.showInstantHover({
			content,
			target: anchor,
			additionalClasses: [COPILOT_ACCOUNT_PANEL_HOVER_CLASS],
			position: { hoverPosition: getAccountsPanelPosition(anchor, this.layoutService) },
			persistence: { sticky: true, hideOnHover: false },
			// Like the Agents window's panel, it scrolls once it would take most of the window
			appearance: { showPointer: false, maxHeightRatio: 0.8, skipFadeInAnimation: true },
			trapFocus: fromKeyboard,
			onDidShow: () => {
				if (fromKeyboard && !(copilot.hasContent && copilot.focus())) {
					actionBars.find(actionBar => actionBar.length())?.focus(true);
				}
			},
			onDidHide: () => {
				hover = undefined;
				store.dispose();
			},
		}, true);
		if (!hover) {
			store.dispose();
			return;
		}
		await closed.p;
	}

	/**
	 * Other status of Copilot that its status bar item showed, such as Monitoring, one row each like the footer
	 * of the Agents window's panel, or `undefined` when there is none.
	 */
	private createOtherStatusFooter(store: DisposableStore): HTMLElement | undefined {
		const isOther = (entry: ChatStatusEntry) => !INLINE_SUGGESTIONS_STATUS_ENTRY_IDS.has(entry.id);
		if (![...this.chatStatusItemService.getEntries()].some(isOther)) {
			return undefined;
		}
		const footer = $('section.copilot-account-panel-footer', { 'aria-label': localize('accountsPanel.otherStatus', "Copilot status") });
		footer.appendChild(ChatStatusDashboard.instantiateInContents(this.instantiationService, store, {
			disableUsage: true,
			disableSetup: true,
			disableInlineSuggestionsSettings: true,
			disableModelSelection: true,
			disableProviderOptions: true,
			disableCompletionsSnooze: true,
			contributedEntryFilter: isOther,
		}));
		return footer;
	}

	/** A signed-in ChatGPT account gets a section like the Agents window's, otherwise its sign in gets a row of its own. */
	private renderChatGPT(content: HTMLElement, store: DisposableStore, createActionBar: CreateActionBar, showNames: ShowNames): void {
		const visible = shouldShowCodexAccount(this.configurationService, false);
		const account = this.codexAccountService.account;
		const section = $('section.copilot-account-panel-account', { 'aria-label': localize('accountsPanel.chatGPT', "ChatGPT account") });
		const identity = append(section, $('.copilot-account-panel-identity'));

		if (hasSignedInCodexChatGPTAccount(account, visible)) {
			if (account.profileImageDataUri) {
				append(identity, $('img.copilot-account-panel-avatar', { src: account.profileImageDataUri, alt: localize('accountsPanel.chatGPTAvatar', "ChatGPT profile image"), draggable: 'false' }));
			} else {
				append(identity, $(`span.copilot-account-panel-icon${ThemeIcon.asCSSSelector(Codicon.openai)}`, { 'aria-hidden': 'true' }));
			}
			append(identity, $('.copilot-account-panel-name', undefined, account.email ?? localize('accountsPanel.chatGPTName', "ChatGPT")));
			const pill = append(identity, $('.copilot-account-panel-actions'));
			const actionBar = createActionBar(pill);
			actionBar.push([
				toAction({ id: 'codex.manageChatGPTModels', label: localize('accountsPanel.manageChatGPTModels', "Manage ChatGPT Models"), class: ThemeIcon.asClassName(Codicon.openai), run: () => this.commandService.executeCommand(MANAGE_CHAT_COMMAND_ID, '@provider:"ChatGPT"') }),
				toAction({ id: 'codex.signOutOfChatGPT', label: localize('accountsPanel.signOutOfChatGPT', "Sign Out"), class: ThemeIcon.asClassName(Codicon.signOut), run: () => this.codexAccountService.signOut() }),
			], { icon: true, label: false });
			showNames(pill, actionBar);

			const usage = append(section, $('.copilot-account-panel-usage'));
			const planRow = append(usage, $('.copilot-account-panel-metric-row.primary'));
			append(planRow, $('span.copilot-account-panel-plan', undefined, getCodexAccountPlanName(account)));
			for (const rateLimit of getCodexRateLimits(account)) {
				const label = getCodexRateLimitLabel(rateLimit.windowDurationMins);
				const row = append(usage, $('.copilot-account-panel-metric-row.secondary'));
				append(row, $('span.copilot-account-panel-reset', undefined, rateLimit.resetsAt ? localize('accountsPanel.chatGPTLimitReset', "{0} resets {1}", label, fromNow(rateLimit.resetsAt * 1000, false, true)) : label));
				append(row, $('span.copilot-account-panel-usage-value', undefined, localize('accountsPanel.chatGPTUsed', "{0}% used", percentageFormatter.value.format(rateLimit.usedPercent))));
			}
		} else {
			const actions = createCodexAccountMenuActions(this.codexAccountService, visible);
			if (!actions.length) {
				return;
			}
			section.classList.add('signed-out');
			append(identity, $(`span.copilot-account-panel-icon${ThemeIcon.asCSSSelector(Codicon.openai)}`, { 'aria-hidden': 'true' }));
			const actionBar = createActionBar(append(identity, $('.copilot-account-panel-sign-in')));
			actionBar.push(actions.map(action => action instanceof Action ? store.add(action) : action), { icon: false, label: true });
		}

		content.appendChild(section);
	}

	/**
	 * Every other line of the Accounts menu, in its groups and order: each signed-in account on a row with
	 * the actions of its submenu as icons in a pill, and the other lines in one list, like the actions at the
	 * bottom of the Agents window's panel, so the arrow keys move through all of them.
	 */
	private renderLines(content: HTMLElement, groups: AccountsPanelLine[][], createActionBar: CreateActionBar, showNames: ShowNames): void {
		if (!groups.length) {
			return;
		}

		const lines = append(content, $('.accounts-panel-lines'));
		let list: ActionBar | undefined;
		for (const group of groups) {
			const accounts = group.filter(line => line.kind === 'account');
			if (accounts.length) {
				list = undefined;
				const accountsElement = append(lines, $('.accounts-panel-accounts'));
				for (const account of accounts) {
					const row = append(accountsElement, $('.accounts-panel-account'));
					append(row, $('span.accounts-panel-account-label', undefined, account.label));
					const pill = append(row, $('.copilot-account-panel-actions'));
					const actionBar = createActionBar(pill, { ariaLabel: account.label });
					actionBar.push(account.actions.map(action => toAction({
						id: action.id,
						label: action.label,
						class: ThemeIcon.asClassName(ACCOUNT_ACTION_ICONS.get(action.id) ?? Codicon.ellipsis),
						enabled: action.enabled,
						run: () => action.run(),
					})), { icon: true, label: false });
					showNames(pill, actionBar);
				}
			}

			const actions = group.flatMap(line => line.kind === 'action' ? [line.action] : []);
			if (actions.length) {
				if (list) {
					list.push(new Separator());
				} else {
					list = createActionBar(append(lines, $('.accounts-panel-list')), { orientation: ActionsOrientation.VERTICAL });
				}
				list.push(actions, { icon: false, label: true });
			}
		}
	}
}

/**
 * Opens the Accounts panel from the Accounts item while {@link ChatConfiguration.AccountsPanel} is on,
 * with the commands of its actions.
 */
export class AccountsPanelContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.accountsPanel';

	private readonly panel = this._register(new MutableDisposable());

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();

		this.update();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.AccountsPanel)) {
				this.update();
			}
		}));
	}

	private update(): void {
		if (!isAccountsPanelEnabled(this.configurationService)) {
			this.panel.clear();
		} else if (!this.panel.value) {
			this.panel.value = combinedDisposable(
				AccountsPanels.register(this.instantiationService.createInstance(AccountsPanel)),
				registerAction2(ManageCopilotSubscriptionAction),
			);
		}
	}
}

export class ManageCopilotSubscriptionAction extends Action2 {

	constructor() {
		super({
			id: MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID,
			title: localize2('accountsPanel.manageSubscription.command', "Manage Copilot Subscription"),
			category: CHAT_CATEGORY,
			precondition: ChatContextKeys.enabled,
			menu: { id: MenuId.CommandPalette, when: ContextKeyExpr.and(ChatContextKeys.enabled, IsSessionsWindowContext.negate()) },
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
