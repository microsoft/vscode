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
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { language } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { ACCOUNT_SIGN_OUT_ACTION_ID, AccountSubmenuAction, ACCOUNT_SUBMENU_ID, AccountsPanels, IAccountsPanel, MANAGE_DYNAMIC_AUTH_PROVIDERS_ACTION_ID, MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID } from '../../../../browser/parts/globalCompositeBar.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { createCodexAccountMenuActions, getCodexAccountPlanName, hasSignedInCodexChatGPTAccount, ICodexAccountService, shouldShowCodexAccount } from '../../../../services/agentHost/browser/codexAccountService.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { ChatConfiguration, MANAGE_CHAT_COMMAND_ID } from '../../common/constants.js';
import { getCopilotEntryPoint } from './chatStatus.js';
import { IChatStatusItemService } from './chatStatusItemService.js';
import { getCodexRateLimitLabel, getCodexRateLimits } from './codexStatusDashboard.js';
import { announceAsDialog, COPILOT_ACCOUNT_PANEL_HOVER_CLASS, CopilotAccountSection, IShownAccount, restoreFocusOnClose, showActionNamesOnFocus } from './copilotAccountPanel.js';
import { logCopilotEntryPointOpened } from './copilotEntryPointTelemetry.js';
import { createOtherStatusFooter, getCopilotAccountActions } from './copilotHome.js';

/** The Accounts menu's sign in to Copilot, which the Copilot section of the panel offers itself. */
const COPILOT_SIGN_IN_FROM_ACCOUNTS_ACTION_ID = 'workbench.action.chat.triggerSetupFromAccounts';

/** The lines of the Accounts menu for a ChatGPT account, which the panel shows with the other accounts. */
const CODEX_ACCOUNT_ACTION_IDS = new Set(['codex.chatgptAccount', 'codex.signInToChatGPT', 'codex.downloadingAgent']);

/** The icons of the actions in an account's submenu of the Accounts menu, which the panel shows next to the account. */
const ACCOUNT_ACTION_ICONS = new Map<string, ThemeIcon>([
	[MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, Codicon.extensions],
	[MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID, Codicon.mcp],
	[MANAGE_DYNAMIC_AUTH_PROVIDERS_ACTION_ID, Codicon.gear],
	[ACCOUNT_SIGN_OUT_ACTION_ID, Codicon.signOut],
]);

const percentageFormatter = safeIntl.NumberFormat(language, { maximumFractionDigits: 0 });

/** Opens the panel on the side of `anchor` that faces away from the edge of the window: next to the activity bar, or under the title bar. */
export function getAccountsPanelPosition(anchor: HTMLElement, layoutService: IWorkbenchLayoutService): HoverPosition {
	if (isAncestor(anchor, layoutService.getContainer(getWindow(anchor), Parts.ACTIVITYBAR_PART) ?? null)) {
		return layoutService.getSideBarPosition() === Position.LEFT ? HoverPosition.RIGHT : HoverPosition.LEFT;
	}
	return HoverPosition.BELOW;
}

/** A signed-in account in the Accounts menu, with the actions of its submenu. */
export interface IAccountsPanelAccount {
	readonly label: string;
	/** Whose account it is, when the menu tells. */
	readonly providerId?: string;
	readonly accountLabel?: string;
	readonly actions: readonly IAction[];
}

/** The lines of the Accounts menu that the panel lists under Copilot's account. */
export interface IAccountsPanelLines {
	/** Each signed-in account, in the menu's order. */
	readonly accounts: readonly IAccountsPanelAccount[];
	/** Every other line, in the menu's order. The panel shows Copilot's sign in and ChatGPT itself. */
	readonly actions: readonly IAction[];
}

export function getAccountsPanelLines(menuActions: readonly IAction[], showsCopilot: boolean): IAccountsPanelLines {
	const accounts: IAccountsPanelAccount[] = [];
	const actions: IAction[] = [];
	for (const action of menuActions) {
		if (action instanceof Separator || CODEX_ACCOUNT_ACTION_IDS.has(action.id) || (showsCopilot && action.id === COPILOT_SIGN_IN_FROM_ACCOUNTS_ACTION_ID)) {
			continue;
		}
		if (action instanceof AccountSubmenuAction) {
			accounts.push({ label: action.label, providerId: action.providerId, accountLabel: action.accountLabel, actions: action.actions });
		} else if (action instanceof SubmenuAction && action.id === ACCOUNT_SUBMENU_ID) {
			accounts.push({ label: action.label, actions: action.actions });
		} else {
			actions.push(action);
		}
	}
	return { accounts, actions };
}

/** The account in the Accounts menu that Copilot's section shows at the top, which then holds its actions. */
export function findShownAccount(accounts: readonly IAccountsPanelAccount[], shown: IShownAccount | undefined): IAccountsPanelAccount | undefined {
	return shown && accounts.find(account => account.providerId === shown.providerId && account.accountLabel === shown.accountName);
}

type CreateActionBar = (container: HTMLElement, options?: { readonly orientation?: ActionsOrientation; readonly ariaLabel?: string }) => ActionBar;

/** Shows the names of the icon actions in `container` on keyboard focus. */
type ShowNames = (container: HTMLElement, actionBar: ActionBar) => void;

/**
 * The Accounts panel of the editor window, in the design of the Agents window's account panel, in three parts
 * that one divider each splits: Copilot's account and plan, the other accounts, then every other line of today's
 * Accounts menu. The account at the top keeps its actions behind its name, so it is listed once. Each other
 * account gets a row with its actions as icons in a pill, and the other lines keep their order in one list.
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
		@ITelemetryService private readonly telemetryService: ITelemetryService,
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

		// Copilot's account and plan, or only who is signed in while AI features are off. Its account's actions open from its name.
		const showsCopilot = !this.chatEntitlementService.sentiment.hidden;
		const lines = getAccountsPanelLines(menuActions, showsCopilot);
		const copilot = store.add(this.instantiationService.createInstance(CopilotAccountSection, {
			entryPoint: 'accountsPanel',
			identityActions: showsCopilot ? getCopilotAccountActions() : [],
			getAccountActions: account => findShownAccount(lines.accounts, account)?.actions,
			accountOnly: !showsCopilot,
			targetWindow: getWindow(anchor),
			close,
		}));
		if (copilot.hasContent) {
			append(content, $('.copilot-account-panel-identities')).appendChild(copilot.element);
		}

		// Other status of Copilot, such as Monitoring, while the Chat view shows Session Sync and the index
		const footer = showsCopilot ? createOtherStatusFooter(this.instantiationService, this.chatStatusItemService, store) : undefined;
		if (footer) {
			content.appendChild(footer);
		}

		// The other accounts: ChatGPT, once the accounts it shares with the menu resolve, then the menu's accounts but the one at the top.
		// The account at the top is the one open when the panel opened; the menu's lines are those of that moment, as in the menu.
		const shown = findShownAccount(lines.accounts, copilot.shownAccount);
		const accounts = $('.accounts-panel-accounts');
		if (menuActions.some(action => CODEX_ACCOUNT_ACTION_IDS.has(action.id))) {
			this.renderChatGPT(accounts, store, createActionBar, showNames);
		}
		for (const account of lines.accounts) {
			if (account !== shown) {
				this.renderAccount(accounts, account, createActionBar, showNames);
			}
		}
		if (accounts.childElementCount) {
			content.appendChild(accounts);
		}

		// Every other line of the Accounts menu, in one list, so the arrow keys move through all of them
		if (lines.actions.length) {
			const list = createActionBar(append(content, $('.accounts-panel-list')), { orientation: ActionsOrientation.VERTICAL });
			list.push(lines.actions, { icon: false, label: true });
		}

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
				announceAsDialog(content, localize('accountsPanel.dialog', "Accounts"));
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
		logCopilotEntryPointOpened(this.telemetryService, 'accountsPanel', fromKeyboard ? 'keyboard' : 'mouse', showsCopilot);
		await closed.p;
	}

	/** A signed-in account on one row, with the actions of its submenu as icons in a pill. */
	private renderAccount(container: HTMLElement, account: IAccountsPanelAccount, createActionBar: CreateActionBar, showNames: ShowNames): void {
		const row = append(container, $('.accounts-panel-account'));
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

	/** A signed-in ChatGPT account gets a section like the Agents window's, otherwise its sign in is one line of the accounts. */
	private renderChatGPT(container: HTMLElement, store: DisposableStore, createActionBar: CreateActionBar, showNames: ShowNames): void {
		const visible = shouldShowCodexAccount(this.configurationService, false);
		const account = this.codexAccountService.account;

		if (!hasSignedInCodexChatGPTAccount(account, visible)) {
			const actions = createCodexAccountMenuActions(this.codexAccountService, visible);
			if (actions.length) {
				const list = createActionBar(append(container, $('.accounts-panel-list.accounts-panel-chatgpt')), { orientation: ActionsOrientation.VERTICAL });
				list.push(actions.map(action => action instanceof Action ? store.add(action) : action), { icon: false, label: true });
			}
			return;
		}

		const section = append(container, $('section.copilot-account-panel-account.accounts-panel-chatgpt-account', { 'aria-label': localize('accountsPanel.chatGPT', "ChatGPT account") }));
		const identity = append(section, $('.copilot-account-panel-identity'));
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
	}
}

/** Opens the Accounts panel from the Accounts item while {@link ChatConfiguration.CopilotEntryPoint} is `accountsPanel`. */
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
			if (e.affectsConfiguration(ChatConfiguration.CopilotEntryPoint)) {
				this.update();
			}
		}));
	}

	private update(): void {
		if (getCopilotEntryPoint(this.configurationService) !== 'accountsPanel') {
			this.panel.clear();
		} else if (!this.panel.value) {
			this.panel.value = AccountsPanels.register(this.instantiationService.createInstance(AccountsPanel));
		}
	}
}
