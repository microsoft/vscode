/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/copilotAccountPanel.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType, findParentWithClass, getActiveElement, isAncestor, isAncestorOfActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { HoverStyle, IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { safeIntl } from '../../../../../base/common/date.js';
import { asShownAccount } from '../../../../../base/common/defaultAccount.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { language } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { GitHubPaths, IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import product from '../../../../../platform/product/common/product.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { ACCOUNTS_AVATAR_SETTING, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, getChatPlanName, getQuotaReset, getQuotaUsage, IChatEntitlementService, IQuotaSnapshot, isChatQuotaExceeded, QuotaUsageKind } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { CopilotEntryPoint, isNewUser } from './chatStatus.js';
import { hasChatPlan } from './chatStatusDashboard.js';
import { CopilotEntryPointAction, logCopilotEntryPointAction } from './copilotEntryPointTelemetry.js';
import { getInlineSuggestionsIcon, getInlineSuggestionsState, getInlineSuggestionsStatusBarItem, openInlineSuggestionsPanel } from './inlineSuggestionsStatusEntry.js';

/** The class of the hover that shows a panel in this design, for its focus outline. */
export const COPILOT_ACCOUNT_PANEL_HOVER_CLASS = 'copilot-account-panel-hover';

/**
 * Whether focus is on `element` or in it and got there from the keyboard. Like the Agents window's panel,
 * a panel opened that way keeps focus in it and starts on its first action, while a click leaves focus alone.
 */
export function hasKeyboardFocus(element: HTMLElement): boolean {
	const active = getActiveElement();
	return isHTMLElement(active) && isAncestor(active, element) && active.matches(':focus-visible');
}

/**
 * Returns focus to `element` when the panel that opened from it closes with focus in it. The hover does that
 * itself only while it keeps focus in, which a panel opened with a click does not.
 */
export function restoreFocusOnClose(element: HTMLElement, panel: HTMLElement): IDisposable {
	return toDisposable(() => {
		const active = getActiveElement();
		const hover = findParentWithClass(panel, COPILOT_ACCOUNT_PANEL_HOVER_CLASS) ?? panel;
		if (element.isConnected && (!active || active === element.ownerDocument.body || isAncestor(active, hover))) {
			element.focus({ preventScroll: true });
		}
	});
}

/**
 * Tells screen readers that the hover that holds `panel` is a dialog named `label`, as the items that open these
 * panels say. A hover is a tooltip otherwise.
 */
export function announceAsDialog(panel: HTMLElement, label: string): void {
	const hover = findParentWithClass(panel, 'monaco-hover');
	hover?.setAttribute('role', 'dialog');
	hover?.setAttribute('aria-label', label);
}

const dateFormatter = safeIntl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const timeFormatter = safeIntl.DateTimeFormat(language, { hour: 'numeric', minute: 'numeric' });
const numberFormatter = safeIntl.NumberFormat(language, { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** The last profile image of each account, to show it right away the next time a panel opens. */
const avatarUrls = new Map<string, string>();

/** The action next to the account's name: upgrade the plan, or manage its budget once the limit is near. */
export interface ICopilotPlanAction {
	readonly label: string;
	readonly run: 'upgrade' | 'manageBudget';
}

/**
 * Whether the plan has used most of its chat limit, or all of a pooled one, when Copilot's status
 * dashboard warns that Copilot will pause or has paused, and offers to manage the budget.
 */
function isNearChatLimit(quotas: IChatEntitlementService['quotas']): boolean {
	const limits = [quotas.chat, quotas.premiumChat].filter((quota): quota is IQuotaSnapshot => !!quota && !quota.unlimited);
	const used = Math.max(0, ...limits.map(quota => 100 - quota.percentRemaining));
	const pooledLimitReached = !!quotas.premiumChat?.unlimited && quotas.premiumChat.hasQuota === false;
	return used >= 75 || (pooledLimitReached && !quotas.additionalUsageEnabled);
}

/**
 * The action next to the account's name, or `undefined` when there is none: Copilot Free can upgrade, and
 * a plan with a budget for more usage can manage it once its limit is near, as in Copilot's status dashboard.
 */
export function getCopilotPlanAction(entitlement: ChatEntitlement, quotas: IChatEntitlementService['quotas']): ICopilotPlanAction | undefined {
	const canManageBudget = entitlement === ChatEntitlement.EDU || entitlement === ChatEntitlement.Pro || entitlement === ChatEntitlement.ProPlus || entitlement === ChatEntitlement.Max;
	if (canManageBudget && isNearChatLimit(quotas)) {
		return { label: localize('copilotAccountPanel.manageBudget', "Manage Budget"), run: 'manageBudget' };
	}
	if (entitlement === ChatEntitlement.Free && quotas.canUpgradePlan) {
		return { label: localize('copilotAccountPanel.upgrade', "Upgrade"), run: 'upgrade' };
	}
	return undefined;
}

/**
 * A short line under the plan's usage where its state needs explaining and has no action next to the
 * account's name, or `undefined`: an organization manages Copilot Business and Enterprise, and Copilot
 * pauses once the limit of the plan is used up, until it resets. Without a known plan, for example
 * offline, it says the usage is not available.
 */
export function getCopilotPlanNote(entitlement: ChatEntitlement, quotas: IChatEntitlementService['quotas']): string | undefined {
	if (!hasChatPlan(entitlement)) {
		return localize('copilotAccountPanel.usageUnavailable', "Usage details are not available right now.");
	}

	if (entitlement === ChatEntitlement.Business || entitlement === ChatEntitlement.Enterprise) {
		return isChatQuotaExceeded(entitlement, quotas)
			? localize('copilotAccountPanel.pausedOrganization', "Copilot is paused until the limit resets. Contact your administrator for more information.")
			: localize('copilotAccountPanel.managedByOrganization', "Managed by your organization");
	}

	if (isChatQuotaExceeded(entitlement, quotas) && !getCopilotPlanAction(entitlement, quotas)) {
		return localize('copilotAccountPanel.paused', "Copilot is paused until the limit resets.");
	}

	return undefined;
}

/** The name of a quota on the line under its amount used, in the words of Copilot's other usage displays. */
function getUsedLabel(quota: 'premiumChat' | 'chat', entitlement: ChatEntitlement, quotas: IChatEntitlementService['quotas']): string {
	if (quotas.usageBasedBilling && (quota === 'premiumChat' || entitlement === ChatEntitlement.Free)) {
		return localize('copilotAccountPanel.creditsUsed', "Credits used");
	}
	return quota === 'premiumChat'
		? localize('copilotAccountPanel.premiumRequestsUsed', "Premium requests used")
		: localize('copilotAccountPanel.chatMessagesUsed', "Chat messages used");
}

/** Whether the plan has a limit on inline suggestions, which Copilot Free has. */
export function hasInlineSuggestionsLimit(entitlement: ChatEntitlement, quotas: IChatEntitlementService['quotas']): boolean {
	const completions = quotas.completions;
	return !!completions && !completions.unlimited && completions.percentRemaining >= 0
		&& (!quotas.usageBasedBilling || entitlement === ChatEntitlement.Free);
}

/** An icon action next to the account, which runs a command. */
export interface ICopilotAccountAction {
	readonly commandId: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	/** When provided, the action shows only while this holds, like the precondition of its command. */
	readonly precondition?: ContextKeyExpression;
	/** How telemetry names the action. */
	readonly telemetryAction: CopilotEntryPointAction;
}

/** The account that the section shows at the top, to find the actions of its line in the Accounts menu. */
export interface IShownAccount {
	readonly providerId: string;
	readonly accountName: string;
}

export interface ICopilotAccountSectionOptions {
	/** Where the section shows, for telemetry. */
	readonly entryPoint: CopilotEntryPoint;
	/**
	 * The icon actions next to the account, in groups that dividers split, such as Open Chat and Open Agents Window,
	 * then Manage Subscription. Inline Suggestions follows them while its status bar item shows.
	 */
	readonly identityActions: readonly (readonly ICopilotAccountAction[])[];
	/**
	 * The actions of the account shown at the top, such as Sign Out, when nothing else in the panel lists them.
	 * The account's name then opens them in a menu.
	 */
	readonly getAccountActions?: (account: IShownAccount) => readonly IAction[] | undefined;
	/** Shows only who is signed in, without Copilot's plan or setup, for example while AI features are off. */
	readonly accountOnly?: boolean;
	/** The window the panel shows in, whose inline suggestions item the Inline Suggestions action opens. */
	readonly targetWindow: Window;
	/** Closes the panel the section is in, before one of its actions runs. */
	readonly close: () => void;
}

/**
 * Like the Agents window's panel, keyboard focus on an icon action in `container` shows its name in `hover`,
 * which holds one hover at a time for all the action bars of a panel.
 */
export function showActionNamesOnFocus(container: HTMLElement, actionBar: ActionBar, hoverService: IHoverService, hover: MutableDisposable<IHoverWidget>, groupId: string): IDisposable {
	const store = new DisposableStore();
	store.add(addDisposableListener(container, EventType.FOCUS_IN, event => {
		const target = event.target;
		if (!isHTMLElement(target) || !target.matches(':focus-visible, .focus-visible')) {
			hover.clear();
			return;
		}
		const action = actionBar.getAction(target);
		if (action) {
			hover.value = hoverService.showDelayedHover({
				target,
				content: action.tooltip || action.label,
				style: HoverStyle.Pointer,
				persistence: { hideOnKeyDown: true },
			}, { groupId });
		}
	}));
	store.add(addDisposableListener(container, EventType.FOCUS_OUT, event => {
		if (!isHTMLElement(event.relatedTarget) || !container.contains(event.relatedTarget)) {
			hover.clear();
		}
	}));
	return store;
}

const SETUP_ANONYMOUS_COMMAND_ID = 'workbench.action.chat.triggerSetupAnonymousWithoutDialog';

const OPEN_INLINE_SUGGESTIONS_ACTION_ID = 'copilotAccountPanel.openInlineSuggestions';

type ShownAccount = NonNullable<ReturnType<typeof asShownAccount>>;

/**
 * An icon action whose icon is drawn by a child element. The slashed inline suggestions icon is drawn with a
 * mask, which would also mask the action's own background when pointed at or focused.
 */
class DrawnIconActionViewItem extends ActionViewItem {

	constructor(action: IAction, private readonly iconClass: string) {
		super(undefined, action, { icon: true, label: false });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.label) {
			this.label.classList.add('drawn-icon');
			append(this.label, $(`span.codicon.${this.iconClass}`, { 'aria-hidden': 'true' }));
		}
	}
}

/**
 * Copilot's account in the design of the Agents window's account panel: who is signed in, with Upgrade or
 * Manage Budget next to them where the plan has one, and icon actions in a pill. Under them, the plan and
 * the amount used on one line, and when it resets under it. A plan with a limit on inline suggestions shows
 * that limit the same way. Signed out, or before Copilot is set up, it offers to sign in or set up instead.
 */
export class CopilotAccountSection extends Disposable {

	readonly element: HTMLElement;

	private readonly rendering = this._register(new MutableDisposable<DisposableStore>());
	private readonly usage = this._register(new MutableDisposable<DisposableStore>());
	private readonly planAction = this._register(new MutableDisposable<DisposableStore>());
	private readonly keyboardHover = this._register(new MutableDisposable<IHoverWidget>());
	private readonly hoverGroupId = generateUuid();
	private actionBars: ActionBar[] = [];
	private planActionElement: HTMLElement | undefined;
	private planActionBar: ActionBar | undefined;
	private usageElement: HTMLElement | undefined;
	private renderedUsage: string | undefined;
	private renderedPlanAction: string | undefined;
	private _shownAccount: IShownAccount | undefined;

	constructor(
		private readonly options: ICopilotAccountSectionOptions,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IHoverService private readonly hoverService: IHoverService,
		@IOpenerService private readonly openerService: IOpenerService,
		@INotificationService private readonly notificationService: INotificationService,
		@IEditorService private readonly editorService: IEditorService,
		@IInlineCompletionsService private readonly completionsService: IInlineCompletionsService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();

		this.element = $('section.copilot-account-panel-account', { 'aria-label': localize('copilotAccountPanel.section', "Copilot account") });
		this.render();

		// Like Copilot's other usage displays, opening it fetches the latest usage, which then fills in
		if (!options.accountOnly && !this.getSetupAction()) {
			const cts = new CancellationTokenSource();
			this._register(toDisposable(() => cts.dispose(true)));
			chatEntitlementService.update(cts.token).catch(onUnexpectedError);
		}

		// Signing in, setting up or switching accounts while it is open shows the new state
		this._register(Event.any<unknown>(
			chatEntitlementService.onDidChangeSentiment,
			chatEntitlementService.onDidChangeEntitlement,
			defaultAccountService.onDidChangeDefaultAccount,
		)(() => this.render()));

		// The plan's usage can arrive or change while it is open, for example right after the window opened
		this._register(Event.any(
			chatEntitlementService.onDidChangeQuotaRemaining,
			chatEntitlementService.onDidChangeQuotaExceeded,
		)(() => this.renderUsage()));
	}

	/** Whether there is anything to show, which there is not while signed out with only the account shown. */
	get hasContent(): boolean {
		return this.element.childElementCount > 0;
	}

	/** The account the section shows at the top, if any: none while signed out or before Copilot is set up. */
	get shownAccount(): IShownAccount | undefined {
		return this._shownAccount;
	}

	/** Focuses the first action of the section, for when the panel opens from the keyboard. Returns whether it had one. */
	focus(): boolean {
		for (const actionBar of [this.planActionBar, ...this.actionBars]) {
			if (actionBar?.length()) {
				actionBar.focus(true);
				return true;
			}
		}
		return false;
	}

	/** Who is signed in and their plan, or what to do first: sign in, or set Copilot up. */
	private render(): void {
		const store = this.rendering.value = new DisposableStore();
		this.usage.clear();
		this.planAction.clear();
		this.keyboardHover.clear();
		this.actionBars = [];
		this.planActionElement = undefined;
		this.planActionBar = undefined;
		this.usageElement = undefined;
		this.renderedUsage = undefined;
		this.renderedPlanAction = undefined;
		this._shownAccount = undefined;
		clearNode(this.element);
		this.element.classList.remove('signed-out');

		// While AI features are off, only who is signed in
		if (this.options.accountOnly) {
			if (this.defaultAccountService.currentDefaultAccount) {
				this.renderIdentity(store);
			}
			return;
		}

		const setupAction = this.getSetupAction();
		if (setupAction) {
			this.renderSetup(setupAction, store);
		} else {
			this.renderIdentity(store);
			this.usageElement = append(this.element, $('.copilot-account-panel-usage'));
			this.renderUsage();
		}
	}

	//#region Signed out or not set up

	private getSetupAction(): IAction | undefined {
		const { sentiment, entitlement, anonymous, hasByokModels } = this.chatEntitlementService;
		const newUser = isNewUser(this.chatEntitlementService) && !hasByokModels;
		const disabled = sentiment.disabled || sentiment.untrusted;
		if (!newUser && !disabled && entitlement !== ChatEntitlement.Unknown) {
			return undefined;
		}

		let label: string;
		let telemetryAction: CopilotEntryPointAction;
		if (newUser) {
			label = localize('copilotAccountPanel.setUp', "Use AI Features");
			telemetryAction = 'setUp';
		} else if (anonymous) {
			label = localize('copilotAccountPanel.enableMore', "Enable more AI Features");
			telemetryAction = 'signIn';
		} else if (disabled) {
			label = localize('copilotAccountPanel.enable', "Enable AI Features");
			telemetryAction = 'enable';
		} else {
			label = localize('copilotAccountPanel.signIn', "Sign in to use GitHub Copilot");
			telemetryAction = 'signIn';
		}
		const commandId = newUser && anonymous ? SETUP_ANONYMOUS_COMMAND_ID : 'workbench.action.chat.triggerSetup';
		return toAction({
			id: commandId,
			label,
			run: () => {
				this.logAction(telemetryAction);
				this.runCommand(commandId);
			},
		});
	}

	private renderSetup(action: IAction, store: DisposableStore): void {
		this.element.classList.add('signed-out');
		const identity = append(this.element, $('.copilot-account-panel-identity'));
		const icon = append(identity, $('span.copilot-account-panel-icon', { 'aria-hidden': 'true' }));
		icon.classList.add(...ThemeIcon.asClassNameArray(Codicon.github));
		const actionBar = store.add(new ActionBar(append(identity, $('.copilot-account-panel-sign-in'))));
		this.actionBars.push(actionBar);
		actionBar.push(action, { icon: false, label: true });

		// Setting up without signing in skips the dialog that shows the terms, so they show here, as in Copilot's other setup entries
		const defaultChat = product.defaultChatAgent;
		if (action.id === SETUP_ANONYMOUS_COMMAND_ID && defaultChat) {
			const terms = new MarkdownString(localize({ key: 'copilotAccountPanel.terms', comment: ['{Locked="]({2})"}', '{Locked="]({3})"}'] }, "By continuing with {0} Copilot, you agree to {1}'s [Terms]({2}) and [Privacy Statement]({3})", defaultChat.provider.default.name, defaultChat.provider.default.name, defaultChat.termsStatementUrl, defaultChat.privacyStatementUrl), { isTrusted: true });
			append(this.element, $('.copilot-account-panel-note.terms', undefined, store.add(this.markdownRendererService.render(terms)).element));
		}
	}

	//#endregion

	//#region Who is signed in

	private renderIdentity(store: DisposableStore): void {
		const identity = append(this.element, $('.copilot-account-panel-identity'));
		// A Microsoft account shows as its linked GitHub account, as in the Agents window
		const account = asShownAccount(this.defaultAccountService.currentDefaultAccount);
		const icon = append(identity, $('span.copilot-account-panel-icon', { 'aria-hidden': 'true' }));
		icon.classList.add(...ThemeIcon.asClassNameArray(Codicon.github));
		if (account) {
			this.renderAvatar(icon, account, store);
		}
		const name = account?.accountName ?? localize('copilotAccountPanel.copilot', "Copilot");
		this._shownAccount = account && { providerId: account.authenticationProvider.id, accountName: account.accountName };
		const accountActions = this._shownAccount && this.options.getAccountActions?.(this._shownAccount);
		if (accountActions?.length) {
			this.renderAccountButton(identity, name, accountActions, store);
		} else {
			append(identity, $('.copilot-account-panel-name', undefined, name));
		}

		// Upgrade or Manage Budget, which follow the plan's usage
		this.planActionElement = append(identity, $('.copilot-account-panel-plan-action'));

		// Icon actions in one pill, in groups that dividers split: Copilot's surfaces, the subscription, then inline suggestions,
		// last so that chat and the Agents window come first
		const groups: IAction[][] = [];
		for (const group of this.options.identityActions) {
			const actions = group
				.filter(action => !action.precondition || this.contextKeyService.contextMatchesRules(action.precondition))
				.map(action => toAction({
					id: action.commandId,
					label: action.label,
					class: ThemeIcon.asClassName(action.icon),
					run: () => {
						this.logAction(action.telemetryAction);
						this.runCommand(action.commandId);
					},
				}));
			if (actions.length) {
				groups.push(actions);
			}
		}
		const inlineSuggestions = this.getInlineSuggestionsAction();
		if (inlineSuggestions) {
			groups.push([inlineSuggestions.action]);
		}
		if (groups.length) {
			const container = append(identity, $('.copilot-account-panel-actions'));
			const actionBar = store.add(new ActionBar(container, {
				actionViewItemProvider: action => action.id === OPEN_INLINE_SUGGESTIONS_ACTION_ID && inlineSuggestions ? new DrawnIconActionViewItem(action, inlineSuggestions.iconClass) : undefined,
			}));
			this.actionBars.push(actionBar);
			actionBar.push(groups.flatMap((group, index) => index ? [new Separator(), ...group] : group), { icon: true, label: false });
			this.showActionHoversOnFocus(container, actionBar, store);
		}
	}

	/**
	 * Opens the panel of inline suggestions on their status bar item, as clicking the item does. Only while the
	 * item is on screen in this window, for example not while the status bar is hidden. Its icon is slashed
	 * while inline suggestions are off for the active file, like the item's.
	 */
	private getInlineSuggestionsAction(): { readonly action: IAction; readonly iconClass: string } | undefined {
		if (!getInlineSuggestionsStatusBarItem(this.options.targetWindow)) {
			return undefined;
		}

		const state = getInlineSuggestionsState(this.configurationService, this.editorService.activeTextEditorLanguageId, this.completionsService.isSnoozing());
		return {
			iconClass: `codicon-${getInlineSuggestionsIcon(state)}`,
			action: toAction({
				id: OPEN_INLINE_SUGGESTIONS_ACTION_ID,
				label: localize('copilotAccountPanel.inlineSuggestionsButton', "Inline Suggestions"),
				run: () => {
					this.logAction('inlineSuggestions');
					this.options.close();
					openInlineSuggestionsPanel(this.hoverService, this.options.targetWindow);
				},
			}),
		};
	}

	/**
	 * The account's name as a button with a chevron, which opens the account's actions, such as Sign Out, in a menu:
	 * the actions of its line in the Accounts menu, which the panel then leaves out.
	 */
	private renderAccountButton(container: HTMLElement, name: string, actions: readonly IAction[], store: DisposableStore): void {
		const button = append(container, $('button.copilot-account-panel-name.copilot-account-panel-account-button', {
			type: 'button',
			'aria-label': localize('copilotAccountPanel.accountActionsFor', "Account Actions for {0}", name),
			'aria-haspopup': 'menu',
			'aria-expanded': 'false',
		}));
		append(button, $('span.copilot-account-panel-account-button-label', undefined, name));
		append(button, $(`span.copilot-account-panel-account-button-chevron${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true' }));
		store.add(this.hoverService.setupDelayedHover(button, { content: localize('copilotAccountPanel.accountActions', "Account Actions") }));

		store.add(addDisposableListener(button, EventType.CLICK, event => {
			EventHelper.stop(event, true);
			button.setAttribute('aria-expanded', 'true');
			this.contextMenuService.showContextMenu({
				getAnchor: () => button,
				// The panel closes before an action runs, as it does for its other actions
				getActions: () => actions.map(action => toAction({
					id: action.id,
					label: action.label,
					enabled: action.enabled,
					run: () => {
						this.options.close();
						return action.run();
					},
				})),
				// Hosted in the panel, the menu shows over it, and a click on it does not close the panel first
				domForShadowRoot: container,
				hostAsPopover: true,
				onHide: () => button.setAttribute('aria-expanded', 'false'),
			});
		}));
	}

	/** Shows the profile image of the account in place of `icon` once it loads, or right away when it loaded before. */
	private renderAvatar(icon: HTMLElement, account: ShownAccount, store: DisposableStore): void {
		const name = account.accountName;
		if (!name || !this.configurationService.getValue<boolean>(ACCOUNTS_AVATAR_SETTING)) {
			return;
		}

		const key = `${account.authenticationProvider.id}/${name}`;
		const show = (url: string) => {
			const avatar = $('img.copilot-account-panel-avatar', {
				alt: localize('copilotAccountPanel.avatar', "GitHub profile image for {0}", name),
				draggable: 'false',
			}) as HTMLImageElement;
			avatar.decoding = 'async';
			avatar.referrerPolicy = 'no-referrer';
			store.add(addDisposableListener(avatar, EventType.LOAD, () => {
				avatarUrls.set(key, url);
				if (icon.parentElement) {
					icon.replaceWith(avatar);
				}
			}));
			avatar.src = url;
		};

		const known = avatarUrls.get(key);
		if (known) {
			show(known);
			return;
		}
		this.resolveAvatarUrl(account.authenticationProvider.id, account.sessionId, name).then(url => {
			if (url && !store.isDisposed) {
				show(url);
			}
		});
	}

	private async resolveAvatarUrl(providerId: string, sessionId: string, name: string): Promise<string | undefined> {
		let icon: URI | undefined;
		try {
			const sessions = await this.authenticationService.getSessions(providerId);
			icon = sessions.find(session => session.id === sessionId)?.account.icon;
		} catch {
			// The provider is not available yet
		}
		if (icon) {
			return FileAccess.uriToBrowserUri(icon).toString(true);
		}
		return providerId === 'github' ? `https://github.com/${encodeURIComponent(name)}.png?size=64` : undefined;
	}

	/** Like the Agents window's panel, keyboard focus on an icon action shows its name. */
	private showActionHoversOnFocus(container: HTMLElement, actionBar: ActionBar, store: DisposableStore): void {
		store.add(showActionNamesOnFocus(container, actionBar, this.hoverService, this.keyboardHover, this.hoverGroupId));
	}

	//#endregion

	//#region The plan and its usage

	private renderUsage(): void {
		if (!this.usageElement) {
			return;
		}

		// Usage comes again each time it is fetched, often unchanged: redraw only what changed, so focus stays put
		const { entitlement, quotas } = this.chatEntitlementService;
		const rendered = JSON.stringify({ entitlement, quotas });
		if (rendered === this.renderedUsage) {
			return;
		}
		this.renderedUsage = rendered;

		// Focus on what redraws, such as an amount used, would leave the panel: it goes to the first action instead
		const hadFocus = isAncestorOfActiveElement(this.usageElement);
		const store = this.usage.value = new DisposableStore();
		clearNode(this.usageElement);
		for (let next = this.usageElement.nextElementSibling; next; next = this.usageElement.nextElementSibling) {
			next.remove();
		}
		this.renderPlanAction();

		// Without a known plan, for example offline, it names no plan and shows no usage, and the note says why
		const planRow = append(this.usageElement, $('.copilot-account-panel-metric-row.primary'));
		if (!hasChatPlan(entitlement)) {
			append(planRow, $('span.copilot-account-panel-plan', undefined, localize('copilotAccountPanel.copilot', "Copilot")));
		} else {
			const quotaKind = quotas.premiumChat ? 'premiumChat' : 'chat';
			const quota = quotas[quotaKind];
			append(planRow, $('span.copilot-account-panel-plan', undefined, getChatPlanName(entitlement)));
			if (this.renderAmountUsed(planRow, quota, store)) {
				this.renderUsedLine(this.usageElement, this.getResetLabel(quota), getUsedLabel(quotaKind, entitlement, quotas));
			}

			if (hasInlineSuggestionsLimit(entitlement, quotas)) {
				this.renderInlineSuggestions(this.usageElement, quotas.completions!, store);
			}
		}

		const note = getCopilotPlanNote(entitlement, quotas);
		if (note) {
			append(this.element, $('.copilot-account-panel-note', undefined, note));
		}

		if (hadFocus) {
			this.focus();
		}
	}

	/**
	 * Upgrade or Manage Budget next to the account's name, redrawn only when it changes. When it goes away
	 * with focus on it, focus moves to the section's first action, so it stays in the panel.
	 */
	private renderPlanAction(): void {
		if (!this.planActionElement) {
			return;
		}

		const { entitlement, quotas } = this.chatEntitlementService;
		const planAction = getCopilotPlanAction(entitlement, quotas);
		const rendered = planAction ? `${planAction.run}/${planAction.label}` : '';
		if (rendered === this.renderedPlanAction) {
			return;
		}
		this.renderedPlanAction = rendered;

		// Disposing the action removes it, and focus with it, so this checks for focus first
		const hadFocus = isAncestorOfActiveElement(this.planActionElement);
		const store = this.planAction.value = new DisposableStore();
		clearNode(this.planActionElement);
		this.planActionBar = undefined;

		if (planAction) {
			const actionBar = this.planActionBar = store.add(new ActionBar(this.planActionElement));
			actionBar.push(toAction({
				id: `copilotAccountPanel.${planAction.run}`,
				label: planAction.label,
				run: () => {
					this.logAction(planAction.run);
					if (planAction.run === 'upgrade') {
						this.runCommand('workbench.action.chat.upgradePlan');
					} else {
						this.openGitHubUrl(GitHubPaths.billingBudgets);
					}
				},
			}), { icon: false, label: true });
		}
		if (hadFocus) {
			this.focus();
		}
	}

	/** The amount used at the end of `row`, as a percentage that shows the count while pointed at or focused. Returns whether there is one. */
	private renderAmountUsed(row: HTMLElement, quota: IQuotaSnapshot | undefined, store: DisposableStore): boolean {
		const usage = getQuotaUsage(quota);
		if (!usage) {
			return false;
		}

		if (usage.kind === QuotaUsageKind.CreditsUsed) {
			const credits = numberFormatter.value.format(usage.creditsUsed);
			append(row, $('span.copilot-account-panel-usage-value', { 'aria-label': localize('copilotAccountPanel.creditsUsedTotal', "{0} credits used", credits) }, credits));
			return true;
		}

		const percentage = localize('copilotAccountPanel.percentage', "{0}%", Math.floor(usage.usedPercentage));
		const percentageLabel = localize('copilotAccountPanel.percentageUsed', "{0}% used", Math.floor(usage.usedPercentage));
		const { used, total } = usage;
		const value = append(row, $('span.copilot-account-panel-usage-value', used !== undefined && total !== undefined ? { tabIndex: 0 } : undefined, percentage));
		value.setAttribute('aria-label', percentageLabel);
		if (used !== undefined && total !== undefined) {
			const ratio = localize('copilotAccountPanel.ratio', "{0} / {1}", numberFormatter.value.format(used), numberFormatter.value.format(total));
			const ratioLabel = localize('copilotAccountPanel.ratioUsed', "{0} of {1} used", numberFormatter.value.format(used), numberFormatter.value.format(total));
			const showRatio = () => { value.textContent = ratio; value.setAttribute('aria-label', ratioLabel); };
			const showPercentage = () => { value.textContent = percentage; value.setAttribute('aria-label', percentageLabel); };
			store.add(addDisposableListener(value, EventType.MOUSE_ENTER, showRatio));
			store.add(addDisposableListener(value, EventType.MOUSE_LEAVE, showPercentage));
			store.add(addDisposableListener(value, EventType.FOCUS, showRatio));
			store.add(addDisposableListener(value, EventType.BLUR, showPercentage));
		}
		return true;
	}

	/** When the quota resets, then what its amount counts. */
	private renderUsedLine(container: HTMLElement, reset: string | undefined, label: string): void {
		const row = append(container, $('.copilot-account-panel-metric-row.secondary'));
		if (reset) {
			append(row, $('span.copilot-account-panel-reset', undefined, reset));
		} else {
			row.classList.add('without-reset');
		}
		append(row, $('span.copilot-account-panel-usage-label', undefined, label));
	}

	/** Inline suggestions and their amount used, the same way as the plan's, with their own reset even when it is the plan's. */
	private renderInlineSuggestions(container: HTMLElement, quota: IQuotaSnapshot, store: DisposableStore): void {
		const row = append(container, $('.copilot-account-panel-metric-row.primary.inline-suggestions'));
		append(row, $('span.copilot-account-panel-quota-name', undefined, localize('copilotAccountPanel.inlineSuggestions', "Inline suggestions")));
		if (this.renderAmountUsed(row, quota, store)) {
			this.renderUsedLine(container, this.getResetLabel(quota), localize('copilotAccountPanel.suggestionsUsed', "Suggestions used"));
		}
	}

	private getResetLabel(quota: IQuotaSnapshot | undefined): string | undefined {
		const reset = getQuotaReset(quota, this.chatEntitlementService.quotas);
		if (!reset) {
			return undefined;
		}
		return reset.hasTime
			? localize('copilotAccountPanel.resetsAt', "Resets {0} at {1}", dateFormatter.value.format(reset.date), timeFormatter.value.format(reset.date))
			: localize('copilotAccountPanel.resets', "Resets {0}", dateFormatter.value.format(reset.date));
	}

	//#endregion

	private logAction(action: CopilotEntryPointAction): void {
		logCopilotEntryPointAction(this.telemetryService, this.options.entryPoint, action);
	}

	private runCommand(commandId: string): void {
		this.options.close();
		this.commandService.executeCommand(commandId).catch(error => {
			if (!isCancellationError(error)) {
				this.notificationService.error(error);
			}
		});
	}

	private openGitHubUrl(path: string): void {
		this.options.close();
		const url = this.defaultAccountService.resolveGitHubUrl(path);
		if (!url) {
			this.notificationService.error(localize('copilotAccountPanel.githubUrlUnavailable', "The GitHub Enterprise URL is unavailable. Sign in and try again."));
			return;
		}
		this.openerService.open(URI.parse(url));
	}
}
