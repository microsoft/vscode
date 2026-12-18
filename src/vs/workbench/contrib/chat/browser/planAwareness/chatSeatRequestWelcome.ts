/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { alert, status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button, ButtonWithDropdown } from '../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { toAction } from '../../../../../base/common/actions.js';
import { disposableTimeout, raceCancellation } from '../../../../../base/common/async.js';
import { cancelOnDispose, CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { safeIntl } from '../../../../../base/common/date.js';
import { asGitHubAccount } from '../../../../../base/common/defaultAccount.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, ISettableObservable, ObservableLazyPromise, observableFromEvent, observableSignal, observableSignalFromEvent, observableValue, observableValueOpts, runOnChange, transaction } from '../../../../../base/common/observable.js';
import { language } from '../../../../../base/common/platform.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { localize } from '../../../../../nls.js';
import { MessageKind } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { CopilotSeatOrganization, IOrganizationsClient } from '../../../../../platform/github/common/core/organizations.js';
import { RequestError } from '../../../../../platform/github/common/types.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { observableConfigValue, observableContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { logExperimentTrigger, logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { registerExperimentTreatments } from '../../../../services/assignment/common/experimentTreatments.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchGitHubService } from '../../../../services/github/common/githubService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { ChatAgentLocation } from '../../common/constants.js';
import { LEVEL_UP_ENABLED_SETTING_ID, OPEN_LEVEL_UP_COMMAND_ID } from '../../common/levelUp/levelUpEntryPoints.js';
import { formatPlanTextTreatment } from '../../common/planAwareness/chatPlanAwareness.js';
import { IChatWidget } from '../chat.js';
import { getCompactCodicon } from '../chatIcons.js';
import { IChatWelcomeContentContext, IChatWelcomeContentContribution } from '../viewsWelcome/chatWelcomeContent.js';
import { registerChatContentKeyboardScrolling } from '../widget/chatContentParts/chatContentParts.js';
import { IChatPlanAwarenessService } from './chatPlanAwarenessService.js';
import { appendPlanFact, appendPlanFactRow, createPlanWelcome, getChatPlanModelFact, getPlanOrganizationName, usePlanModel } from './chatPlanWelcomeContent.js';
import { checkSeatRequests, getAccountEntitlement, getSeatRequestPrefix, getSeatRequestSession, ISeatAccount, ISeatCheck, isUnpaidCopilotUser, listSeatRequests, readSeatCheck, seatCheckSchedule, seatRequestStoragePrefix, updateSeatRequests, withSeatClient } from './chatSeatRequests.js';

const treatments = ['chatSeatRequestTitle', 'chatSeatRequestMessage', 'chatSeatRequestAction'];
const dateFormat = safeIntl.DateTimeFormat(language, { dateStyle: 'medium' });

interface ISeatRequestError {
	readonly orgId: number;
	readonly message: string;
}

interface ISeatState extends ISeatAccount {
	readonly organizations: ISettableObservable<readonly CopilotSeatOrganization[]>;
	readonly submission: ISettableObservable<'submitting' | ISeatRequestError | undefined>;
	readonly checkingApproval: ISettableObservable<boolean>;
	check?: Promise<void>;
	readonly schedule: ISettableObservable<{ at: number; automatic: boolean } | undefined>;
}

function isRequest(org: CopilotSeatOrganization): boolean {
	return org.copilot_seat_status === 'requested' || org.copilot_seat_status === 'denied';
}

function renderRequestStatus(list: HTMLElement, org: CopilotSeatOrganization, name: string): void {
	const row = dom.append(list, dom.$('li'));
	const details = dom.append(row, dom.$('.chat-seat-request-details'));
	dom.append(details, dom.$('strong', undefined, name));
	if (org.requested_at) {
		const date = dateFormat.value.format(Date.parse(org.requested_at));
		dom.append(details, dom.$('time', { datetime: org.requested_at }, localize('seatRequest.requestedOn', "Requested {0}", date)));
	}

	const declined = org.copilot_seat_status === 'denied';
	const icon = renderIcon(getCompactCodicon(declined ? Codicon.circleSlash : Codicon.clockface));
	icon.setAttribute('aria-hidden', 'true');
	const label = declined ? localize('seatRequest.statusDeclined', "Declined") : localize('seatRequest.statusPending', "Pending");
	dom.append(row, dom.$('span.chat-seat-request-status', { 'data-status': org.copilot_seat_status }, icon, label));
}

export class ChatSeatRequestWelcome extends Disposable implements IChatWelcomeContentContribution {
	private readonly resetLookup = observableSignal(this);
	private readonly lookup: IObservable<ObservableLazyPromise<ISeatState | undefined> | undefined>;
	private readonly audience: IObservable<'organization' | 'unpaid' | undefined>;
	private readonly approved: IObservable<CopilotSeatOrganization | undefined>;
	private readonly focused: IObservable<boolean>;
	readonly suppressPlanWelcome: IObservable<boolean>;

	constructor(
		@IChatEntitlementService private readonly entitlementService: IChatEntitlementService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IWorkbenchGitHubService private readonly gitHubService: IWorkbenchGitHubService,
		@IWorkbenchAssignmentService private readonly assignmentService: IWorkbenchAssignmentService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IChatService chatService: IChatService,
		@IChatPlanAwarenessService private readonly planAwarenessService: IChatPlanAwarenessService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IHostService hostService: IHostService,
	) {
		super();
		this.focused = observableFromEvent(this, hostService.onDidChangeFocus, () => hostService.hasFocus);
		const chatEnabled = observableContextKey<boolean>(ChatContextKeys.enabled.key, contextKeyService);
		this.audience = derived(reader => {
			const sentiment = entitlementService.sentimentObs.read(reader);
			if (!chatEnabled.read(reader) || sentiment.hidden || sentiment.disabled || sentiment.disabledInWorkspace || entitlementService.simulatedEntitlementObs?.read(reader) !== undefined) {
				return undefined;
			}
			const entitlement = entitlementService.entitlementObs.read(reader);
			if (entitlement === ChatEntitlement.Business || entitlement === ChatEntitlement.Enterprise) {
				return 'organization';
			}
			return isUnpaidCopilotUser(entitlement) ? 'unpaid' : undefined;
		});
		const clientChanged = observableSignalFromEvent(this, gitHubService.onDidChangeDefaultClient);
		const accountEntitlement = observableFromEvent(this, defaultAccountService.onDidChangeDefaultAccount, () => getAccountEntitlement(defaultAccountService.currentDefaultAccount));
		this.lookup = derived(this, reader => {
			const audience = this.audience.read(reader);
			if (!audience || (audience === 'organization' && !storageService.keys(StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE).some(key => key.startsWith(seatRequestStoragePrefix)))) {
				return undefined;
			}
			clientChanged.read(reader);
			accountEntitlement.read(reader);
			this.resetLookup.read(reader);
			const entitlement = entitlementService.entitlementObs.read(reader);
			const lifetime = reader.store.add(new DisposableStore());
			return new ObservableLazyPromise(() => this.createState(entitlement, audience === 'organization', lifetime));
		});
		this.lookup.keepObserved(this._store);
		this._register(runOnChange(this.audience, (audience, previous) => {
			if (audience === 'organization' && previous === 'unpaid') {
				// A paid transition can happen while the user is in an existing conversation.
				void this.reconcilePaidPlan();
			}
		}));
		this.approved = derived(this, reader => {
			const state = this.lookup.read(reader)?.cachedPromiseResult.read(reader)?.data;
			return state?.organizations.read(reader).find(org => org.copilot_seat_status === 'has_seat');
		});
		this.suppressPlanWelcome = derived(this, reader => {
			if (this.approved.read(reader)) {
				return true;
			}
			const lookup = this.lookup.read(reader);
			if (!lookup || this.audience.read(reader) !== 'organization') {
				return false;
			}
			const result = lookup.cachedPromiseResult.read(reader);
			return !result || result.data?.checkingApproval.read(reader) === true;
		});
		this._register(chatService.onDidAcceptRequest(event => {
			if (event.agentHostMessageOrigin && event.agentHostMessageOrigin.kind !== MessageKind.User) {
				return;
			}
			const lookup = this.lookup.get();
			if (lookup && (this.approved.get() || this.audience.get() === 'organization')) {
				void this.clearAfterUse(lookup);
			}
		}));
	}

	private async reconcilePaidPlan(): Promise<void> {
		const state = await this.lookup.get()?.getPromise();
		if (state?.checkingApproval.get()) {
			await this.refresh(state);
		}
	}

	private async clearAfterUse(lookup: ObservableLazyPromise<ISeatState | undefined>): Promise<void> {
		const state = await lookup.getPromise();
		if (!state || state.token.isCancellationRequested) {
			return;
		}
		if (state.checkingApproval.get() || state.check) {
			await this.refresh(state);
		}
		if (state.token.isCancellationRequested || !state.organizations.get().some(org => org.copilot_seat_status === 'has_seat')) {
			return;
		}
		try {
			const result = await updateSeatRequests(this.storageService, this.logService, state.storageKey, current => {
				const organizations = current.organizations.filter(org => org.copilot_seat_status !== 'has_seat');
				return organizations.length === current.organizations.length ? current : { ...current, organizations };
			});
			this.applyCheck(state, result);
		} catch (error) {
			this.logService.warn('[chatSeatRequest] Could not dismiss the seat approval', error);
		}
	}

	private async createState(entitlement: ChatEntitlement, organizationPlan: boolean, lifetime: DisposableStore): Promise<ISeatState | undefined> {
		const token = cancelOnDispose(lifetime);
		try {
			const current = await raceCancellation(this.defaultAccountService.getDefaultAccount(), token);
			const account = asGitHubAccount(current);
			if (!current || !account || token.isCancellationRequested || getAccountEntitlement(current) !== entitlement) {
				return undefined;
			}
			const prefix = getSeatRequestPrefix(account, this.defaultAccountService);
			if (!prefix) {
				this.logService.debug('[chatSeatRequest] No GitHub host for the current account');
				return undefined;
			}
			if (organizationPlan && !this.storageService.keys(StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE).some(key => key.startsWith(prefix))) {
				return undefined;
			}
			const grant = await getSeatRequestSession(this.authenticationService, account, token);
			if (!grant || token.isCancellationRequested) {
				return undefined;
			}
			const storageKey = prefix + grant.account.id;
			const cached = await readSeatCheck(this.storageService, this.logService, storageKey);
			if (token.isCancellationRequested || (organizationPlan && !cached?.organizations.some(org => org.copilot_seat_status === 'requested' || org.copilot_seat_status === 'has_seat'))) {
				return undefined;
			}
			const state: ISeatState = {
				storageKey, providerId: account.authenticationProvider.id, grant, token,
				organizations: observableValueOpts({ owner: this, equalsFn: structuralEquals }, cached?.organizations ?? []),
				submission: observableValue(this, undefined),
				checkingApproval: observableValue(this, organizationPlan && !!cached?.organizations.some(org => org.copilot_seat_status === 'requested')),
				schedule: observableValue(this, undefined),
			};
			lifetime.add(this.storageService.onDidChangeValue(StorageScope.APPLICATION_SHARED, storageKey, lifetime)(async () => {
				try {
					const result = await readSeatCheck(this.storageService, this.logService, storageKey);
					if (result && !result.loading && !state.check) {
						this.applyCheck(state, result);
					}
				} catch (error) {
					this.logService.warn('[chatSeatRequest] Could not refresh shared seat requests', error);
				}
			}));
			return state;
		} catch (error) {
			if (!token.isCancellationRequested) {
				this.logService.debug('[chatSeatRequest] Could not acquire the GitHub client', error);
			}
			return undefined;
		}
	}

	private applyCheck(state: ISeatState, result: ISeatCheck): void {
		if (state.token.isCancellationRequested) {
			return;
		}
		const previous = state.organizations.get();
		transaction(tx => {
			state.organizations.set(result.organizations, tx);
			state.schedule.set(seatCheckSchedule(result), tx);
			if (result.paid || !result.organizations.some(org => org.copilot_seat_status === 'requested')) {
				state.checkingApproval.set(false, tx);
			}
		});
		const pending = new Set(previous.filter(org => org.copilot_seat_status === 'requested').map(org => org.id));
		for (const org of result.organizations) {
			if (!pending.has(org.id)) {
				continue;
			}
			if (org.copilot_seat_status === 'denied') {
				status(localize('seatRequest.declined', "{0} declined your Copilot seat request.", getPlanOrganizationName(org)));
			} else if (org.copilot_seat_status === 'has_seat') {
				status(localize('seatRequest.approved', "{0} approved your request. You now have access to Copilot.", getPlanOrganizationName(org)));
				if (this.audience.get() === 'unpaid') {
					this.entitlementService.update(state.token).catch(error => {
						if (!state.token.isCancellationRequested) {
							this.logService.warn('[chatSeatRequest] Could not refresh Copilot access', error);
						}
					});
				}
				break;
			}
		}
	}

	private async refresh(state: ISeatState): Promise<void> {
		if (state.check || state.submission.get() === 'submitting' || state.token.isCancellationRequested) {
			return state.check;
		}
		state.check = this.doRefresh(state);
		try {
			await state.check;
		} finally {
			state.check = undefined;
			state.checkingApproval.set(false, undefined);
		}
	}

	private async doRefresh(state: ISeatState): Promise<void> {
		try {
			const result = await checkSeatRequests(this.storageService, this.logService, this.gitHubService, state, this.audience.get() === 'organization' ? 'paid' : 'chat');
			this.applyCheck(state, result);
		} catch (error) {
			if (!state.token.isCancellationRequested) {
				this.logService.debug('[chatSeatRequest] Could not check Copilot seat eligibility', error);
			}
		}
	}

	render(container: HTMLElement, context: IChatWelcomeContentContext): IDisposable {
		if (context.widget.location !== ChatAgentLocation.Chat) {
			return Disposable.None;
		}
		const store = new DisposableStore();
		store.add(autorun(reader => {
			if (context.visible.read(reader)) {
				// Retry only on a new exposure, never in response to the failure itself.
				const result = this.lookup.read(undefined)?.cachedPromiseResult.read(undefined);
				if (result && !result.data) {
					this.resetLookup.trigger(undefined);
				}
			}
		}));
		store.add(autorun(reader => {
			// Share one lookup across new chats, starting only when an empty Chat is visible.
			const lookup = this.lookup.read(reader);
			if (!lookup || !context.visible.read(reader)) {
				return;
			}
			void lookup.getPromise();
			const state = lookup.cachedPromiseResult.read(reader)?.data;
			if (!state) {
				return;
			}
			if (!this.focused.read(reader) || state.submission.read(reader) === 'submitting' || (this.audience.read(reader) === 'organization' && !state.organizations.read(reader).some(org => org.copilot_seat_status === 'requested'))) {
				return;
			}
			const schedule = state.schedule.read(reader);
			if (!schedule || schedule.at <= Date.now()) {
				void this.refresh(state);
			} else if (schedule.automatic) {
				disposableTimeout(() => this.refresh(state), schedule.at - Date.now(), reader.store);
			}
		}));
		store.add(autorun(reader => {
			const state = context.visible.read(reader) && this.lookup.read(reader)?.cachedPromiseResult.read(reader)?.data;
			if (!state) {
				return;
			}
			const organizationPlan = this.audience.read(reader) === 'organization';
			const organizations = state.organizations.read(reader);
			const approved = this.approved.read(reader);
			if (organizationPlan && !approved) {
				return;
			}
			const available = organizations.filter(org => org.copilot_seat_status === 'requestable');
			const requests = organizations.filter(isRequest);
			if (!approved && !available.length && !requests.length) {
				return;
			}
			const names = organizations.map(org => getPlanOrganizationName(org).toLowerCase());
			const nameOf = new Set(names).size === names.length ? getPlanOrganizationName : (org: CopilotSeatOrganization) => org.login;
			const { element, title } = createPlanWelcome(container);
			element.classList.add('chat-seat-request');
			reader.store.add(toDisposable(() => {
				if (dom.isAncestorOfActiveElement(element)) {
					context.widget.focusInput();
				}
				element.remove();
			}));
			if (approved) {
				this.renderApproval(element, title, approved, context.widget, reader.store);
				return;
			}
			const message = dom.append(element, dom.$('.chat-seat-request-message'));
			if (requests.length) {
				title.textContent = requests.length > 1 ? localize('seatRequest.requests', "Copilot seat requests") : localize('seatRequest.request', "Copilot seat request");
				const list = dom.$('ul.chat-seat-request-list');
				for (const org of requests) {
					renderRequestStatus(list, org, nameOf(org));
				}
				const scrollable = reader.store.add(new DomScrollableElement(list, {
					className: 'chat-seat-request-viewport',
					horizontal: ScrollbarVisibility.Hidden,
					vertical: ScrollbarVisibility.Auto,
					consumeMouseWheelIfScrollbarIsNeeded: true,
				}));
				const viewport = dom.append(message, scrollable.getDomNode());
				reader.store.add(registerChatContentKeyboardScrolling(scrollable, list));
				const observer = reader.store.add(new dom.DisposableResizeObserver('ChatSeatRequestWelcome', () => {
					scrollable.scanDomNode();
					const overflowing = list.scrollHeight > list.clientHeight;
					viewport.tabIndex = overflowing ? 0 : -1;
					viewport.setAttribute('role', overflowing ? 'group' : 'presentation');
					if (overflowing) {
						viewport.setAttribute('aria-labelledby', title.id);
					} else {
						viewport.removeAttribute('aria-labelledby');
					}
				}, dom.getWindow(container)));
				reader.store.add(observer.observe(list));
			}
			const [primary, ...others] = available;
			if (!primary) {
				return;
			}
			const organization = nameOf(primary);
			const showOrganization = others.length > 0 || requests.length > 0;
			const values = { org: organization, organization };
			let actionText: string | undefined;
			const actionLabel = (name: string) => {
				if (!showOrganization || actionText?.includes('{org}') || actionText?.includes('{organization}')) {
					const label = formatPlanTextTreatment(actionText, { org: name, organization: name }, undefined, 40)?.before;
					if (label) {
						return label;
					}
				}
				return showOrganization ? localize('seatRequest.from', "Request from {0}", name) : localize('seatRequest.action', "Request");
			};
			const options = { ...defaultButtonStyles, secondary: true };
			const button = reader.store.add(others.length ? new ButtonWithDropdown(element, {
				...options,
				contextMenuProvider: this.contextMenuService,
				addPrimaryActionToDropdown: false,
				actions: {
					getActions: () => others.map((org, index) => toAction({
						id: `chat.requestCopilotSeat.${index}`,
						label: actionLabel(nameOf(org)),
						run: () => this.requestSeat(state, org),
					})),
				},
			}) : new Button(element, options));
			if (button instanceof ButtonWithDropdown) {
				button.dropdownButton.setAriaLabel(localize('seatRequest.other', "Request a Copilot seat from another organization"));
			}
			const update = ([heading, text, action]: readonly (string | undefined)[]) => {
				if (!requests.length) {
					title.textContent = formatPlanTextTreatment(heading, values, undefined, 60)?.before
						?? localize('seatRequest.title', "{0} offers Copilot", organization);
					message.textContent = formatPlanTextTreatment(text, values, undefined, 120)?.before
						?? localize('seatRequest.message', "{0} provides Copilot subscriptions to team members on request.", organization);
				}
				actionText = action;
				button.label = actionLabel(organization);
			};
			for (const treatment of treatments) {
				if (!requests.length || treatment === 'chatSeatRequestAction') {
					logExperimentTrigger(this.telemetryService, treatment);
				}
			}
			update([]);
			reader.store.add(registerExperimentTreatments(treatments, 'chatSeatRequest', update, this.assignmentService, this.logService));
			reader.store.add(autorun(r => {
				const submission = state.submission.read(r);
				button.enabled = submission !== 'submitting';
				if (!submission || submission === 'submitting' || !available.some(org => org.id === submission.orgId)) {
					return;
				}
				const error = dom.append(element, dom.$('.chat-seat-request-error'));
				r.store.add(toDisposable(() => error.remove()));
				dom.append(error, dom.$('span.chat-seat-request-error-icon', { 'aria-hidden': 'true' }, renderIcon(Codicon.error)));
				dom.append(error, dom.$('div.chat-seat-request-error-message', undefined, submission.message));
				const url = this.defaultAccountService.resolveGitHubUrl('settings/copilot');
				if (url) {
					r.store.add(this.instantiationService.createInstance(Link, error, {
						label: localize('seatRequest.settings', "Open Copilot Settings"),
						href: url,
					}, {}));
				} else {
					dom.append(error, dom.$('div', undefined, localize('seatRequest.checkSettings', "Check your Copilot settings on GitHub.")));
				}
			}));
			reader.store.add(button.onDidClick(() => this.requestSeat(state, primary)));
		}));
		return store;
	}

	private renderApproval(element: HTMLElement, title: HTMLElement, org: CopilotSeatOrganization, widget: IChatWidget, store: DisposableStore): void {
		title.classList.add('chat-seat-request-status');
		title.dataset.status = 'has_seat';
		const check = renderIcon(getCompactCodicon(Codicon.check));
		check.setAttribute('aria-hidden', 'true');
		title.append(check, localize('seatRequest.statusApproved', "Seat approved"));

		const list = dom.append(element, dom.$('ul.chat-plan-welcome-facts'));
		const name = getPlanOrganizationName(org);
		const sessionChanged = observableSignalFromEvent(this, widget.onDidChangeViewModel);
		store.add(autorun(reader => {
			sessionChanged.read(reader);
			widget.input.currentModeObs.read(reader);
			const plan = this.planAwarenessService.plan.read(reader);
			const focused = dom.isAncestorOfActiveElement(list) ? dom.getActiveElement()?.textContent : undefined;
			dom.clearNode(list);
			appendPlanFactRow(list).textContent = plan?.paidByOrganization
				? localize('seatRequest.accessPlan', "You now have access to {0} through {1}.", plan.planName, name)
				: localize('seatRequest.access', "You now have access to Copilot through {0}.", name);
			const fact = plan?.paidByOrganization ? getChatPlanModelFact(widget, plan) : undefined;
			const models = fact && plan && appendPlanFact(list, fact, reader.store, model => usePlanModel(widget, plan, model));
			if (focused) {
				const button = models?.buttons.find(button => button.textContent === focused);
				if (button) {
					button.focus();
				} else {
					widget.focusInput();
				}
			}
		}));

		const levelUp = observableConfigValue(LEVEL_UP_ENABLED_SETTING_ID, false, this.configurationService);
		store.add(autorun(reader => {
			logSettingExperimentTrigger(this.telemetryService, LEVEL_UP_ENABLED_SETTING_ID);
			if (levelUp.read(reader)) {
				const guide = dom.append(element, dom.$('.chat-seat-request-guide'));
				reader.store.add(toDisposable(() => {
					if (dom.isAncestorOfActiveElement(guide)) {
						widget.focusInput();
					}
					guide.remove();
				}));
				reader.store.add(this.instantiationService.createInstance(Link, guide, {
					label: localize('seatRequest.levelUp', "Level Up with Copilot"),
					href: `command:${OPEN_LEVEL_UP_COMMAND_ID}`,
				}, {}));
			}
		}));
	}

	private async requestSeat(state: ISeatState, org: CopilotSeatOrganization): Promise<void> {
		const { organizations, token, submission } = state;
		if (token.isCancellationRequested || submission.get() === 'submitting' || !organizations.get().includes(org)
			|| this.audience.get() !== 'unpaid' || getAccountEntitlement(this.defaultAccountService.currentDefaultAccount) !== this.entitlementService.entitlementObs.get()) {
			return;
		}
		submission.set('submitting', undefined);
		let failure: ISeatRequestError | undefined;
		try {
			const requestedAt = await withSeatClient(this.gitHubService, state, (client, token) => this.submitRequest(client, token, org), 30_000);
			if (!token.isCancellationRequested) {
				const result = await updateSeatRequests(this.storageService, this.logService, state.storageKey, current => {
					const request: CopilotSeatOrganization = { ...org, copilot_seat_status: 'requested', requested_at: requestedAt };
					const organizations = current.organizations.some(item => item.id === org.id)
						? current.organizations.map(item => item.id === org.id && item.copilot_seat_status === 'requestable' ? request : item)
						: [...current.organizations, request];
					return { at: Date.now(), paid: current.paid, hasSeat: current.hasSeat, organizations };
				});
				this.applyCheck(state, result);
				status(localize('seatRequest.submitted', "Your Copilot seat request is pending with {0}.", getPlanOrganizationName(org)));
			}
		} catch (error) {
			if (!token.isCancellationRequested) {
				this.logService.error('[chatSeatRequest] Could not confirm the Copilot seat request', error);
				const message = localize('seatRequest.error', "Couldn't confirm your request to {0}.", getPlanOrganizationName(org));
				failure = { orgId: org.id, message };
				alert(message);
			}
		} finally {
			submission.set(failure, undefined);
		}
	}

	private async submitRequest(client: IOrganizationsClient, token: CancellationToken, org: CopilotSeatOrganization): Promise<string | null> {
		let redirect: RequestError | undefined;
		try {
			if (await client.requestCopilotSeat(org.login, token, { caller: 'chatSeatRequest' }) === 'created') {
				return new Date().toISOString();
			}
		} catch (error) {
			// A manual browser redirect hides the status. Verify the request without replaying the POST.
			if (!(error instanceof RequestError && error.statusCode === 0)) {
				throw error;
			}
			redirect = error;
		}
		CancellationToken.throwIfCanceled(token);
		try {
			const organizations = await listSeatRequests(client, token);
			const pending = organizations.find(item => item.id === org.id && item.copilot_seat_status === 'requested');
			if (pending || !redirect) {
				return pending?.requested_at ?? null;
			}
		} catch (error) {
			if (redirect || token.isCancellationRequested) {
				throw error;
			}
			this.logService.debug('[chatSeatRequest] Could not retrieve the existing request date', error);
			return null;
		}
		throw redirect;
	}
}
