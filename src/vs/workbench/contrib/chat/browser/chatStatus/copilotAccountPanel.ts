/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/copilotAccountPanel.css';
import { $, addDisposableListener, append, clearNode, EventType, findParentWithClass, getActiveElement, getWindow, isAncestor, isHTMLElement } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { HoverStyle, IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { IAction, toAction } from '../../../../../base/common/actions.js';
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
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { GitHubPaths, IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import product from '../../../../../platform/product/common/product.js';
import { ACCOUNTS_AVATAR_SETTING, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, getChatPlanName, getQuotaReset, getQuotaUsage, IChatEntitlementService, IQuotaSnapshot, isChatQuotaExceeded, QuotaUsageKind } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { isNewUser } from './chatStatus.js';
import { hasChatPlan, IChatStatusDashboardHeaderAction } from './chatStatusDashboard.js';
import { getInlineSuggestionsState, getInlineSuggestionsStatusBarItem, openInlineSuggestionsPanel } from './inlineSuggestionsStatusEntry.js';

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

const dateFormatter = safeIntl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const timeFormatter = safeIntl.DateTimeFormat(language, { hour: 'numeric', minute: 'numeric' });
const numberFormatter = safeIntl.NumberFormat(language, { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** The last profile image of each account, to show it right away the next time a panel opens. */
const avatarUrls = new Map<string, string>();

/** What a plan says besides its usage: who manages it, that Copilot is paused, and what to do about it. */
export interface ICopilotPlanNote {
	readonly text?: string;
	readonly action?: { readonly label: string; readonly run: 'upgrade' | 'manageBudget' };
}

/**
 * The line under the plan's usage, or `undefined` when there is nothing to add: Copilot Free can
 * upgrade, an organization manages Copilot Business and Enterprise, and Copilot pauses once the
 * limit of the plan is used up, until it resets or the budget grows. Without a known plan, for
 * example offline, it says the usage is not available.
 */
export function getCopilotPlanNote(entitlement: ChatEntitlement, quotas: IChatEntitlementService['quotas']): ICopilotPlanNote | undefined {
	if (!hasChatPlan(entitlement)) {
		return { text: localize('copilotAccountPanel.usageUnavailable', "Usage details are not available right now.") };
	}

	const managedByOrganization = entitlement === ChatEntitlement.Business || entitlement === ChatEntitlement.Enterprise;
	const canManageBudget = entitlement === ChatEntitlement.EDU || entitlement === ChatEntitlement.Pro || entitlement === ChatEntitlement.ProPlus || entitlement === ChatEntitlement.Max;
	const upgrade = { label: localize('copilotAccountPanel.upgrade', "Upgrade to GitHub Copilot Pro"), run: 'upgrade' as const };

	if (isChatQuotaExceeded(entitlement, quotas)) {
		if (managedByOrganization) {
			return { text: localize('copilotAccountPanel.pausedOrganization', "Copilot is paused until the limit resets. Contact your administrator for more information.") };
		}
		const text = localize('copilotAccountPanel.paused', "Copilot is paused until the limit resets.");
		if (canManageBudget) {
			return { text, action: { label: localize('copilotAccountPanel.manageBudget', "Manage Budget"), run: 'manageBudget' } };
		}
		return { text, action: entitlement === ChatEntitlement.Free && quotas.canUpgradePlan ? upgrade : undefined };
	}

	if (managedByOrganization) {
		return { text: localize('copilotAccountPanel.managedByOrganization', "Managed by your organization") };
	}

	if (entitlement === ChatEntitlement.Free && quotas.canUpgradePlan) {
		return { action: upgrade };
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

export interface ICopilotAccountSectionOptions {
	/** The icon actions next to the account, such as Open Chat. */
	readonly identityActions: readonly IChatStatusDashboardHeaderAction[];
	/** Closes the panel the section is in, before one of its actions runs. */
	readonly close: () => void;
}

const SETUP_ANONYMOUS_COMMAND_ID = 'workbench.action.chat.triggerSetupAnonymousWithoutDialog';

type ShownAccount = NonNullable<ReturnType<typeof asShownAccount>>;

/**
 * An icon action whose icon is drawn by a child element. The inline suggestions icons are drawn with a mask,
 * which would also mask the action's own background when pointed at or focused.
 */
class DrawnIconActionViewItem extends ActionViewItem {

	constructor(action: IAction, private readonly iconClass: string) {
		super(undefined, action, { icon: true, label: false });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.label) {
			append(this.label, $(`span.codicon.${this.iconClass}`, { 'aria-hidden': 'true' }));
		}
	}
}

/**
 * Copilot's account in the design of the Agents window's account panel: who is signed in, with icon
 * actions next to them, then the plan and the amount used on one line and when it resets under it.
 * A plan with a limit on inline suggestions adds a row for it, with a button that opens their panel.
 * Signed out, or before Copilot is set up, it offers to sign in or set up instead.
 */
export class CopilotAccountSection extends Disposable {

	readonly element: HTMLElement;

	private readonly rendering = this._register(new MutableDisposable<DisposableStore>());
	private readonly usage = this._register(new MutableDisposable<DisposableStore>());
	private readonly keyboardHover = this._register(new MutableDisposable<IHoverWidget>());
	private readonly hoverGroupId = generateUuid();
	private actionBars: ActionBar[] = [];
	private usageElement: HTMLElement | undefined;
	private renderedUsage: string | undefined;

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
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@IInlineCompletionsService private readonly completionsService: IInlineCompletionsService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
	) {
		super();

		this.element = $('section.copilot-account-panel-account', { 'aria-label': localize('copilotAccountPanel.section', "Copilot account") });
		this.render();

		// Like Copilot's other usage displays, opening it fetches the latest usage, which then fills in
		if (!this.getSetupAction()) {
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

	/** Focuses the first action of the section, for when the panel opens from the keyboard. Returns whether it had one. */
	focus(): boolean {
		for (const actionBar of this.actionBars) {
			if (actionBar.length()) {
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
		this.keyboardHover.clear();
		this.actionBars = [];
		this.usageElement = undefined;
		this.renderedUsage = undefined;
		clearNode(this.element);
		this.element.classList.remove('signed-out');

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
		if (newUser) {
			label = localize('copilotAccountPanel.setUp', "Use AI Features");
		} else if (anonymous) {
			label = localize('copilotAccountPanel.enableMore', "Enable more AI Features");
		} else if (disabled) {
			label = localize('copilotAccountPanel.enable', "Enable AI Features");
		} else {
			label = localize('copilotAccountPanel.signIn', "Sign in to use GitHub Copilot");
		}
		const commandId = newUser && anonymous ? SETUP_ANONYMOUS_COMMAND_ID : 'workbench.action.chat.triggerSetup';
		return toAction({ id: commandId, label, run: () => this.runCommand(commandId) });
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
		append(identity, $('.copilot-account-panel-name', undefined, account?.accountName ?? localize('copilotAccountPanel.copilot', "Copilot")));

		const actions = this.options.identityActions
			.filter(action => !action.precondition || this.contextKeyService.contextMatchesRules(action.precondition))
			.map(action => toAction({
				id: action.commandId,
				label: action.label,
				class: ThemeIcon.asClassName(action.icon),
				run: () => this.runCommand(action.commandId),
			}));
		if (actions.length) {
			const container = append(identity, $('.copilot-account-panel-actions'));
			const actionBar = store.add(new ActionBar(container));
			this.actionBars.push(actionBar);
			actionBar.push(actions, { icon: true, label: false });
			this.showActionHoversOnFocus(container, actionBar, store);
		}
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
		store.add(addDisposableListener(container, EventType.FOCUS_IN, event => {
			const target = event.target;
			if (!isHTMLElement(target) || !target.matches(':focus-visible, .focus-visible')) {
				this.keyboardHover.clear();
				return;
			}
			const action = actionBar.getAction(target);
			if (action) {
				this.keyboardHover.value = this.hoverService.showDelayedHover({
					target,
					content: action.tooltip || action.label,
					style: HoverStyle.Pointer,
					persistence: { hideOnKeyDown: true },
				}, { groupId: this.hoverGroupId });
			}
		}));
		store.add(addDisposableListener(container, EventType.FOCUS_OUT, event => {
			if (!isHTMLElement(event.relatedTarget) || !container.contains(event.relatedTarget)) {
				this.keyboardHover.clear();
			}
		}));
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

		const store = this.usage.value = new DisposableStore();
		clearNode(this.usageElement);
		for (let next = this.usageElement.nextElementSibling; next; next = this.usageElement.nextElementSibling) {
			next.remove();
		}

		// Without a known plan, for example offline, it names no plan and shows no usage, and the note says why
		const planRow = append(this.usageElement, $('.copilot-account-panel-metric-row.primary'));
		if (!hasChatPlan(entitlement)) {
			append(planRow, $('span.copilot-account-panel-plan', undefined, localize('copilotAccountPanel.copilot', "Copilot")));
		} else {
			const quotaKind = quotas.premiumChat ? 'premiumChat' : 'chat';
			const quota = quotas[quotaKind];
			const planReset = this.getResetLabel(quota);
			append(planRow, $('span.copilot-account-panel-plan', undefined, getChatPlanName(entitlement)));
			if (this.renderAmountUsed(planRow, quota, store)) {
				this.renderUsedLine(this.usageElement, planReset, getUsedLabel(quotaKind, entitlement, quotas), false);
			}

			if (hasInlineSuggestionsLimit(entitlement, quotas)) {
				this.renderInlineSuggestions(this.usageElement, quotas.completions!, planReset, store);
			}
		}

		const note = getCopilotPlanNote(entitlement, quotas);
		if (note) {
			this.renderNote(note, store);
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
	private renderUsedLine(container: HTMLElement, reset: string | undefined, label: string, underButton: boolean): void {
		const row = append(container, $('.copilot-account-panel-metric-row.secondary'));
		row.classList.toggle('under-button', underButton);
		if (reset) {
			append(row, $('span.copilot-account-panel-reset', undefined, reset));
		} else {
			row.classList.add('without-reset');
		}
		append(row, $('span.copilot-account-panel-usage-label', undefined, label));
	}

	/** Inline suggestions and their amount used, with a button that opens their panel as their status bar item does. */
	private renderInlineSuggestions(container: HTMLElement, quota: IQuotaSnapshot, planReset: string | undefined, store: DisposableStore): void {
		const row = append(container, $('.copilot-account-panel-metric-row.primary.with-button'));
		append(row, $('span.copilot-account-panel-quota-name', undefined, localize('copilotAccountPanel.inlineSuggestions', "Inline suggestions")));
		const end = append(row, $('span.copilot-account-panel-row-end'));
		if (!this.renderAmountUsed(end, quota, store)) {
			return;
		}

		// Only while the item it opens from is on screen in this window, for example not while the status bar is hidden
		const item = getInlineSuggestionsStatusBarItem();
		const hasButton = !!item && getWindow(item) === getWindow(this.element);
		if (hasButton) {
			const off = getInlineSuggestionsState(this.configurationService, this.editorService.activeTextEditorLanguageId, this.completionsService.isSnoozing()) === 'off';
			const iconClass = off ? 'codicon-chat-inline-suggestions-off' : 'codicon-chat-inline-suggestions';
			const actions = append(end, $('.copilot-account-panel-row-actions'));
			const actionBar = store.add(new ActionBar(actions, { actionViewItemProvider: action => new DrawnIconActionViewItem(action, iconClass) }));
			actionBar.push(toAction({
				id: 'copilotAccountPanel.openInlineSuggestions',
				label: localize('copilotAccountPanel.inlineSuggestionsButton', "Inline Suggestions"),
				run: () => {
					this.options.close();
					openInlineSuggestionsPanel(this.hoverService);
				},
			}));
			this.showActionHoversOnFocus(actions, actionBar, store);
		}

		// The reset goes without saying when it is the plan's
		const reset = this.getResetLabel(quota);
		this.renderUsedLine(container, reset === planReset ? undefined : reset, localize('copilotAccountPanel.suggestionsUsed', "Suggestions used"), hasButton);
	}

	private renderNote(note: ICopilotPlanNote, store: DisposableStore): void {
		const element = append(this.element, $('.copilot-account-panel-note'));
		if (note.text) {
			append(element, $('span', undefined, note.action ? `${note.text} ` : note.text));
		}
		if (note.action) {
			const run = note.action.run;
			store.add(this.instantiationService.createInstance(Link, element, { label: note.action.label, href: run === 'upgrade' ? 'command:workbench.action.chat.upgradePlan' : GitHubPaths.billingBudgets }, {
				opener: () => {
					if (run === 'upgrade') {
						this.runCommand('workbench.action.chat.upgradePlan');
					} else {
						this.openGitHubUrl(GitHubPaths.billingBudgets);
					}
				}
			}));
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
