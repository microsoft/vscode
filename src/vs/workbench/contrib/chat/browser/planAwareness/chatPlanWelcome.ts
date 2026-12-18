/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatPlanAwareness.css';
import * as dom from '../../../../../base/browser/dom.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReaderWithStore, ISettableObservable, observableSignal, observableValue } from '../../../../../base/common/observable.js';
import { language } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { IWorkbenchGitHubService } from '../../../../services/github/common/githubService.js';
import { ChatAgentLocation } from '../../common/constants.js';
import { CHAT_WELCOME_ACTIVE_REQUESTS, CHAT_WELCOME_SETTING_ID, ChatWelcomeTreatment, getChatWelcomePresentation, getPlanListParts, getPlanOrganizationKey, IChatWelcomeTextTreatments, IPlanFact, IPlanSummary, parsePlanOrganizationNames, PlanNudgeId, PlanNudgeSurface, shouldShowPlanInChatWelcome } from '../../common/planAwareness/chatPlanAwareness.js';
import { AgentSessionProviders, AgentSessionTarget } from '../agentSessions/agentSessions.js';
import { IChatWidget } from '../chat.js';
import { SHOW_CHAT_STATUS_DASHBOARD_COMMAND_ID } from '../chatStatus/chatStatus.js';
import { ChatStatusDashboard } from '../chatStatus/chatStatusDashboard.js';
import { chatWelcomeContentRegistry, IChatWelcomeContentContext, IChatWelcomeContentContribution } from '../viewsWelcome/chatWelcomeContent.js';
import { IChatPlanAwarenessService, PlanNudgeAction } from './chatPlanAwarenessService.js';

const $ = dom.$;

/** The session types of the harnesses that the plan lists by name. */
const HARNESS_SESSION_TYPES: { readonly [name: string]: AgentSessionTarget } = {
	Copilot: AgentSessionProviders.AgentHostCopilot,
	Claude: AgentSessionProviders.AgentHostClaude,
	Codex: AgentSessionProviders.AgentHostCodex,
};

let welcomeCount = 0;

function getUsageLabel(emphasis: string): string {
	return localize('planAwareness.welcome.usage', "{0}. Show Copilot Usage", emphasis);
}

/** The display names of organizations by host and login, which GitHub told an earlier window. */
const ORGANIZATION_NAMES_STORAGE_KEY = 'chat.planAwareness.organizationNames';
/** A longer display name does not fit a fact, so the login stands for the organization instead. */
const MAX_ORGANIZATION_NAME_LENGTH = 40;

/**
 * Tells Business and Enterprise users who hardly used Copilot for a while what
 * their plan includes, in the center of the empty Chat view, as part of the view
 * rather than a notice. Also shows to any paid user who opened Chat from a
 * suggestion, so they find out more where they landed. The models and harnesses
 * it names open their picker, and the credits open the Copilot dashboard.
 */
export class ChatPlanWelcome extends Disposable implements IWorkbenchContribution, IChatWelcomeContentContribution {

	static readonly ID = 'workbench.contrib.chatPlanWelcome';

	private inactiveDays: unknown;
	private readonly textTreatments = observableValue<IChatWelcomeTextTreatments>(this, { title: undefined, credits: undefined, organizationCovered: undefined });
	private treatmentRequest = 0;
	private readonly treatmentChanged = observableSignal(this);
	private shownRecorded = false;
	private readonly dashboard = this._register(new MutableDisposable<DisposableStore>());
	private readonly organizationNames = new Map<string, ISettableObservable<string | undefined>>();
	private readonly disposed = cancelOnDispose(this._store);

	constructor(
		@IChatPlanAwarenessService private readonly planAwarenessService: IChatPlanAwarenessService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkbenchAssignmentService private readonly assignmentService: IWorkbenchAssignmentService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IHoverService private readonly hoverService: IHoverService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkbenchGitHubService private readonly gitHubService: IWorkbenchGitHubService,
		@IStorageService private readonly storageService: IStorageService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
	) {
		super();

		this.updateTreatment();
		this._register(assignmentService.onDidRefetchAssignments(() => this.updateTreatment()));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('experiments.override')) {
				this.updateTreatment();
			}
		}));
		this._register(chatWelcomeContentRegistry.register(this));
	}

	private async updateTreatment(): Promise<void> {
		const request = ++this.treatmentRequest;
		const [inactiveDays, title, credits, organizationCovered] = await Promise.all([
			this.assignmentService.getTreatment<number>(ChatWelcomeTreatment.InactiveDays),
			this.assignmentService.getTreatment<string>(ChatWelcomeTreatment.Title),
			this.assignmentService.getTreatment<string>(ChatWelcomeTreatment.CreditsText),
			this.assignmentService.getTreatment<string>(ChatWelcomeTreatment.OrganizationCoveredText),
		]);
		if (request === this.treatmentRequest && !this._store.isDisposed) {
			this.inactiveDays = inactiveDays;
			const current = this.textTreatments.get();
			if (title !== current.title || credits !== current.credits || organizationCovered !== current.organizationCovered) {
				this.textTreatments.set({ title, credits, organizationCovered }, undefined);
			}
			this.treatmentChanged.trigger(undefined);
		}
	}

	render(container: HTMLElement, context: IChatWelcomeContentContext): IDisposable {
		const store = new DisposableStore();
		if (context.widget.location !== ChatAgentLocation.Chat) {
			return store;
		}

		const enabled = observableConfigValue<boolean>(CHAT_WELCOME_SETTING_ID, false, this.configurationService);
		const plan = derived(reader => {
			// Decided while the empty Chat shows, which is when the experiment arms start to differ
			if (!context.visible.read(reader)) {
				return undefined;
			}
			const plan = this.planAwarenessService.plan.read(reader);
			if (!plan) {
				return undefined;
			}
			this.treatmentChanged.read(reader);
			// Developer mode and suggestions show it in every experiment arm, so they do not log the experiment triggers.
			// Developer mode still hides it once the user sent enough requests in the window, like it would for them.
			const show = this.planAwarenessService.openedFromSuggestion.read(reader)
				|| (this.planAwarenessService.developerMode.read(reader).has(PlanNudgeId.ChatWelcome)
					? this.planAwarenessService.windowChatRequests.read(reader) < CHAT_WELCOME_ACTIVE_REQUESTS
					: shouldShowPlanInChatWelcome({
						enabled: enabled.read(reader),
						paidByOrganization: plan.paidByOrganization,
						recentChatRequests: this.planAwarenessService.recentChatRequests.read(reader),
						inactiveDays: this.inactiveDays,
						now: Date.now(),
					}, this.telemetryService));
			return show ? plan : undefined;
		});

		let choices: HTMLElement[] = [];
		store.add(autorun(reader => {
			// Rendering again, for example when a treatment changes, removes the control that has focus,
			// so the same control gets it back
			const focused = dom.isAncestorOfActiveElement(container) ? choices.findIndex(choice => choice === dom.getActiveElement()) : -1;
			dom.clearNode(container);
			const summary = plan.read(reader);
			choices = summary ? this.renderPlan(container, summary, context.widget, reader) : [];
			if (focused !== -1) {
				choices[focused]?.focus();
			}
		}));
		store.add(toDisposable(() => dom.clearNode(container)));
		return store;
	}

	/**
	 * @returns The controls that the facts offer, in order.
	 */
	private renderPlan(container: HTMLElement, summary: IPlanSummary, widget: IChatWidget, reader: IReaderWithStore): HTMLElement[] {
		const defaultTitle = localize('planAwareness.welcome.title', "Included in your {0} plan", summary.planName);
		const treatments = this.textTreatments.read(reader);
		// Developer mode shows it to anyone, so it does not log the experiment triggers
		const telemetryService = this.planAwarenessService.developerMode.read(reader).has(PlanNudgeId.ChatWelcome) ? undefined : this.telemetryService;
		const present = (organizationName: string | undefined) => getChatWelcomePresentation(summary, language, treatments, defaultTitle, organizationName, telemetryService);
		let presentation = present(undefined);
		const organizationName = presentation.namesOrganization && summary.organization ? this.getOrganizationName(summary.organization) : undefined;
		const knownName = organizationName?.get();
		if (knownName) {
			presentation = present(knownName);
		}

		const titleId = `chat-plan-welcome-title-${++welcomeCount}`;
		const element = dom.append(container, $('.chat-plan-welcome', { role: 'region', 'aria-labelledby': titleId }));
		dom.append(element, $('.chat-plan-welcome-icon', { 'aria-hidden': 'true' })).classList.add(...ThemeIcon.asClassNameArray(Codicon.copilot));
		const title = dom.append(element, $('.chat-plan-welcome-title', { id: titleId }, presentation.title));

		const list = dom.append(element, $('ul.chat-plan-welcome-facts'));
		const choices: HTMLElement[] = [];
		const facts: ((fact: IPlanFact) => void)[] = [];
		for (const fact of presentation.facts) {
			const item = dom.append(list, $('li'));
			// One line of text tall, so the check mark centers on the first line of a fact that wraps
			dom.append(dom.append(item, $('span.chat-plan-welcome-check', { 'aria-hidden': 'true' })), $('span')).classList.add(...ThemeIcon.asClassNameArray(Codicon.check));
			const rendered = this.appendFact(dom.append(item, $('span')), fact, widget, reader.store);
			choices.push(...rendered.buttons);
			facts.push(rendered.update);
		}

		if (organizationName && !knownName) {
			// Says `your organization` until the name is known, so the view never waits for it. The name only changes
			// text, which is updated in place, so focus and the Copilot dashboard that a control anchors stay.
			reader.store.add(autorun(nameReader => {
				const name = organizationName.read(nameReader);
				if (name) {
					const named = present(name);
					title.textContent = named.title;
					named.facts.forEach((fact, index) => facts[index]?.(fact));
				}
			}));
		}

		if (!this.shownRecorded) {
			this.shownRecorded = true;
			this.planAwarenessService.recordAction(PlanNudgeId.ChatWelcome, PlanNudgeSurface.ChatWelcome, PlanNudgeAction.Shown);
		}
		return choices;
	}

	/**
	 * The display name of an organization, for example `Microsoft` for the login
	 * `microsoft`: the one an earlier window remembered, else the one GitHub tells,
	 * or the login when GitHub tells none. `undefined` until one is known.
	 */
	private getOrganizationName(login: string): IObservable<string | undefined> {
		// A GitHub Enterprise login only names the organization on its own host
		const enterprise = !!this.defaultAccountService.getDefaultAccountAuthenticationProvider().enterprise;
		const enterpriseUrl = enterprise ? this.defaultAccountService.resolveGitHubUrl('') : undefined;
		const key = getPlanOrganizationKey(enterprise ? (enterpriseUrl ? new URL(enterpriseUrl).host : '') : 'github.com', login);
		let name = this.organizationNames.get(key);
		if (!name) {
			const remembered = this.readOrganizationNames()[key];
			name = observableValue<string | undefined>(this, remembered);
			this.organizationNames.set(key, name);
			if (remembered === undefined) {
				this.resolveOrganizationName(login, key, enterprise, name);
			}
		}
		return name;
	}

	private async resolveOrganizationName(login: string, key: string, enterprise: boolean, name: ISettableObservable<string | undefined>): Promise<void> {
		// Organizations that enforce single sign-on reject tokens that were not authorized for them,
		// so the public profile on GitHub.com is read without one
		const resolved = (enterprise ? undefined : await this.fetchOrganizationName(login, false))
			?? await this.fetchOrganizationName(login, true);
		if (this.disposed.isCancellationRequested) {
			return;
		}
		if (resolved) {
			this.storageService.store(ORGANIZATION_NAMES_STORAGE_KEY, JSON.stringify({ ...this.readOrganizationNames(), [key]: resolved }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		name.set(resolved ?? login, undefined);
	}

	/**
	 * The display name that GitHub tells for an organization, the login when the
	 * organization has none or a long one, or `undefined` when GitHub does not tell.
	 */
	private async fetchOrganizationName(login: string, authenticated: boolean): Promise<string | undefined> {
		try {
			const client = authenticated
				? await this.gitHubService.acquireDefaultAccountApiClient(this.disposed)
				: await this.gitHubService.acquireAnonymousApiClient(this.disposed);
			try {
				const displayName = (await client.organizations.get(login, this.disposed)).name?.trim();
				return displayName && displayName.length <= MAX_ORGANIZATION_NAME_LENGTH ? displayName : login;
			} finally {
				client.dispose();
			}
		} catch {
			// For example without a GitHub session that can read it, or when rate limited
			return undefined;
		}
	}

	private readOrganizationNames(): { readonly [key: string]: string } {
		return parsePlanOrganizationNames(this.storageService.get(ORGANIZATION_NAMES_STORAGE_KEY, StorageScope.APPLICATION));
	}

	/**
	 * @returns The controls that the fact offers, in order, and a function that updates the fact's text in place to
	 * that of the same fact with other words, for example once the organization's name is known.
	 */
	private appendFact(container: HTMLElement, fact: IPlanFact, widget: IChatWidget, store: DisposableStore): { readonly buttons: HTMLElement[]; readonly update: (fact: IPlanFact) => void } {
		const buttons: HTMLElement[] = [];
		const before = dom.append(container, document.createTextNode(fact.before));
		let usage: HTMLElement | undefined;
		const emphasis = dom.append(container, $('strong'));
		const choices = fact.choices;
		if (!choices) {
			if (fact.emphasis) {
				// The fact about credits and usage, which the Copilot dashboard tells more about
				const button = dom.append(emphasis, $('button.chat-plan-welcome-choice', {
					type: 'button',
					'aria-label': getUsageLabel(fact.emphasis),
				}, fact.emphasis));
				store.add(dom.addDisposableListener(button, dom.EventType.CLICK, () => this.showCopilotDashboard(button)));
				buttons.push(button);
				usage = button;
			}
		} else {
			// Each name opens its picker, and the separators between them stay text
			for (const part of getPlanListParts(choices.names, language, choices.listType)) {
				if (!part.isItem) {
					dom.append(emphasis, document.createTextNode(part.value));
					continue;
				}
				const name = part.value;
				const button = dom.append(emphasis, $('button.chat-plan-welcome-choice', {
					type: 'button',
					'aria-label': choices.kind === 'model'
						? localize('planAwareness.welcome.model', "Use {0}", name)
						: localize('planAwareness.welcome.harness', "Use the {0} harness", name),
				}, name));
				store.add(dom.addDisposableListener(button, dom.EventType.CLICK, () => choices.kind === 'model' ? this.useModel(widget, name) : this.useHarness(widget, name)));
				buttons.push(button);
			}
		}
		const after = dom.append(container, document.createTextNode(fact.after));
		return {
			buttons,
			update: updated => {
				before.textContent = updated.before;
				after.textContent = updated.after;
				if (usage && updated.emphasis) {
					usage.textContent = updated.emphasis;
					usage.setAttribute('aria-label', getUsageLabel(updated.emphasis));
				}
			},
		};
	}

	/**
	 * Shows the Copilot dashboard of the status bar, which tells how much of the
	 * plan the user used. Next to the clicked text when the status bar does not
	 * show the Copilot entry.
	 */
	private async showCopilotDashboard(target: HTMLElement): Promise<void> {
		this.planAwarenessService.recordAction(PlanNudgeId.ChatWelcome, PlanNudgeSurface.ChatWelcome, PlanNudgeAction.Usage);
		if (await this.commandService.executeCommand<boolean>(SHOW_CHAT_STATUS_DASHBOARD_COMMAND_ID)) {
			return;
		}
		const store = this.dashboard.value = new DisposableStore();
		const content = ChatStatusDashboard.instantiateInContents(this.instantiationService, store, undefined);
		this.hoverService.showInstantHover({
			content,
			target,
			persistence: { sticky: true },
			appearance: { showPointer: true, maxHeightRatio: 0.9 },
			position: { hoverPosition: HoverPosition.BELOW },
		}, true);
		// The dashboard lives as long as its hover
		store.add(dom.disposableWindowInterval(dom.getWindow(target), () => {
			if (!content.isConnected) {
				store.dispose();
			}
		}, 2000));
	}

	/**
	 * Selects the model and opens the model picker on it, so the user sees where
	 * models are picked.
	 */
	private useModel(widget: IChatWidget, name: string): void {
		this.planAwarenessService.recordAction(PlanNudgeId.ChatWelcome, PlanNudgeSurface.ChatWelcome, PlanNudgeAction.Primary);
		const control = widget.input.getModelPickerControl();
		if (!control) {
			widget.input.openModelPicker();
			return;
		}
		// A model family, such as Claude, names no model to select, so the picker opens on the current one
		const model = widget.input.availableLanguageModels.find(model => model.metadata.name === name && model.metadata.isUserSelectable !== false);
		if (model) {
			control.select(model.identifier);
		}
		control.open({ initialFocusItemId: model?.identifier });
	}

	/**
	 * Switches to the harness and opens the harness picker, so the user sees where
	 * harnesses are picked.
	 */
	private useHarness(widget: IChatWidget, name: string): void {
		this.planAwarenessService.recordAction(PlanNudgeId.ChatWelcome, PlanNudgeSurface.ChatWelcome, PlanNudgeAction.Secondary);
		const type = HARNESS_SESSION_TYPES[name];
		if (type) {
			widget.input.selectSessionTarget(type, { openPicker: true });
		} else {
			widget.input.openSessionTargetPicker();
		}
	}
}
