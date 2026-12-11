/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { disposableTimeout, raceTimeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { autorun, derived, IObservable, IReader, ISettableObservable, ITransaction, observableSignalFromEvent, observableValue, transaction } from '../../../../../base/common/observable.js';
import { language } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IAgentHostEnablementService } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue, observableContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { logSettingKeyExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TelemetryTrustedValue } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { ViewContainerLocation, IViewDescriptorService } from '../../../../common/views.js';
import { ChatEntitlement, getChatPlanName, IChatEntitlementService, isProUser } from '../../../../services/chat/common/chatEntitlementService.js';
import { IExperimentalSettingsService } from '../../../../services/configuration/common/experimentalSettings.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { convertLegacyChatSessionTiming, IChatDetail, IChatService } from '../../common/chatService/chatService.js';
import { ChatModeKind } from '../../common/constants.js';
import { COPILOT_VENDOR_ID, ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../../common/languageModels.js';
import { addRecentChatRequests, canShowPlanNudge, DEFAULT_PLAN_NUDGE_LIMITS, findModelOfFamily, getFlagshipModels, getModelFamilies, getPlanCredits, getPlanFacts, getPlanOrganization, getSeenPlanNudges, IPlanFact, IPlanNudgeState, IPlanSummary, isPlanNudgeBudgetUsed, isPlanSuggestionsTarget, parsePlanNudgeDeveloperMode, parsePlanNudgeState, parsePlanSuggestionKinds, parseRecentChatRequests, PLAN_SUGGESTION_IDS, PLAN_SUGGESTION_KINDS_SETTING_ID, PLAN_SUGGESTIONS_SETTING_ID, PlanNudgeId, PlanNudgeSurface, recordPlanNudgeDismissed, recordPlanNudgeShown, shouldShowPlanSuggestions } from '../../common/planAwareness/chatPlanAwareness.js';
import { ACTION_ID_NEW_CHAT, CHAT_OPEN_ACTION_ID, IChatViewOpenOptions } from '../actions/chatActions.js';
import { AgentSessionProviders, AgentSessionTarget } from '../agentSessions/agentSessions.js';
import { SessionTypeAvailability } from '../agentSessions/sessionTypeAvailability.js';
import { IManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IAgentSdkSetupService } from '../../../../services/agentHost/browser/agentSdkSetupService.js';
import { IChatSessionsService } from '../../common/chatSessionsService.js';
import { getConfiguredSessionTypePickerAvailability } from '../widget/input/sessionTargetPickerActionItem.js';
import { IAgentSessionsService } from '../agentSessions/agentSessionsService.js';
import { ChatViewId, IChatWidget, IChatWidgetService } from '../chat.js';
import { requiresNewerVSCode } from '../widget/input/modelPicker/modelPickerItemPrimitives.js';

export const ChatPlanAwarenessDeveloperModeSettingId = 'chat.planAwareness.developerMode';

export const CLOSE_PLAN_MOMENT_COMMAND_ID = '_chat.planAwareness.closeMoment';
export const FOCUS_PLAN_MOMENT_COMMAND_ID = 'workbench.action.chat.planAwareness.focusMoment';


export namespace ChatPlanAwarenessContextKeys {
	export const searchFallback = new RawContextKey<boolean>('chatPlanAwarenessSearchFallback', false, { type: 'boolean', description: localize('chatPlanAwarenessSearchFallback', "True when Search and Quick Open offer to ask Copilot when they find nothing.") });
	export const momentVisible = new RawContextKey<boolean>('chatPlanMomentVisible', false, { type: 'boolean', description: localize('chatPlanMomentVisible', "True when a Copilot plan suggestion card is shown.") });
	export const momentFocused = new RawContextKey<boolean>('chatPlanMomentFocused', false, { type: 'boolean', description: localize('chatPlanMomentFocused', "True when the Copilot plan suggestion card has focus.") });
}

export const enum PlanNudgeAction {
	Shown = 'shown',
	Primary = 'primary',
	Secondary = 'secondary',
	/** The user opened their Copilot usage from the suggestion. */
	Usage = 'usage',
	Close = 'close',
	Dismiss = 'dismiss',
}

/**
 * What to prepare in the Chat view.
 */
export interface IPlanChatRequest {
	readonly mode?: ChatModeKind;
	readonly query?: string;
	/** Only prefills the prompt, so the user sends it. Defaults to `true`. */
	readonly isPartialQuery?: boolean;
	/**
	 * Selects the most capable Copilot model of this well-known family, for example
	 * `Claude`, among the models that the new chat offers.
	 */
	readonly modelFamily?: string;
	readonly attachFiles?: IChatViewOpenOptions['attachFiles'];
}

export interface IPlanMomentAction {
	/** A short label, so that the action fits on one line. */
	readonly label: string;
	readonly tooltip?: string;
	readonly run: () => Promise<unknown>;
}

/**
 * A moment where Copilot can take over what the user is doing. It is offered
 * by a card in the corner of the window until the user acts on it.
 */
export interface IPlanMoment {
	readonly id: PlanNudgeId;
	/** What happened, leading the card and announcements. */
	readonly title: string;
	readonly message: string;
	/** Lists what the plan includes below the message. */
	readonly showPlan?: boolean;
	/** The user is blocked, so the moment is offered even if another one was offered recently, but still at most once a week. */
	readonly urgent?: boolean;
	/** The one action of the card, so that the next step is clear. */
	readonly primary: IPlanMomentAction;
}

export const IChatPlanAwarenessService = createDecorator<IChatPlanAwarenessService>('chatPlanAwarenessService');

/**
 * Makes paid Copilot users who hardly use Copilot Chat aware of what their
 * plan includes, at moments that fit how they work, and leads them into Chat.
 */
export interface IChatPlanAwarenessService {
	readonly _serviceBrand: undefined;

	/**
	 * The paid plan of a user with Copilot enabled, or `undefined`.
	 */
	readonly plan: IObservable<IPlanSummary | undefined>;

	/**
	 * The plan of a user that plan suggestions apply to, whatever the settings
	 * say: the user is known to have not used Copilot recently. Otherwise `undefined`.
	 * For experiment triggers, which every arm logs alike.
	 */
	readonly targeted: IObservable<IPlanSummary | undefined>;

	/**
	 * The plan of a user that plan suggestions apply to: suggestions are enabled
	 * and the user is known to have not used Copilot recently. Otherwise `undefined`.
	 */
	readonly summary: IObservable<IPlanSummary | undefined>;

	/**
	 * The times of the user's most recent Copilot requests on this machine,
	 * newest first, as many as tell whether the user is active. `undefined` while still unknown.
	 */
	readonly recentChatRequests: IObservable<readonly number[] | undefined>;

	/**
	 * How many Copilot requests the user sent in this window.
	 */
	readonly windowChatRequests: IObservable<number>;

	/**
	 * The suggestions that developer mode shows regardless of targeting, dismissals,
	 * frequency limits and how many suggestions the user has seen.
	 */
	readonly developerMode: IObservable<ReadonlySet<PlanNudgeId>>;

	/**
	 * Whether Search and Quick Open offer to ask Copilot when they find nothing:
	 * suggestions apply to the user, the search fallback is turned on and they have
	 * not seen enough different suggestions yet, or developer mode shows one.
	 */
	readonly searchFallback: IObservable<boolean>;

	/**
	 * The moment offered by the card, if any.
	 */
	readonly moment: IObservable<IPlanMoment | undefined>;

	isDeveloperMode(id: PlanNudgeId): boolean;
	/**
	 * Whether `chat.planAwareness.suggestions` leaves a suggestion turned on.
	 * Suggestions that it doesn't control are always on.
	 */
	isTurnedOn(id: PlanNudgeId, reader?: IReader): boolean;
	/**
	 * Logs the experiment trigger of a suggestion whose moment came, for a user
	 * that suggestions apply to, whatever the settings say, so every experiment arm
	 * logs it alike.
	 */
	logMomentTrigger(id: PlanNudgeId): void;
	/**
	 * Whether a suggestion may show now.
	 * @param reader Re-evaluates when the plan, developer mode or the suggestions
	 * the user saw change. Time-based limits do not re-evaluate.
	 */
	canShow(id: PlanNudgeId, surface: PlanNudgeSurface, reader?: IReader): boolean;
	/**
	 * Whether a nudge was not dismissed, was not shown too often and the user has
	 * not seen enough different suggestions, regardless of targeting.
	 */
	isWithinLimits(id: PlanNudgeId, surface: PlanNudgeSurface): boolean;
	/**
	 * Whether the user stopped a suggestion for good, in any window.
	 * @param reader Re-evaluates when the user stops it, also in another window.
	 */
	isDismissed(id: PlanNudgeId, reader?: IReader): boolean;
	/**
	 * Remembers that the user saw a suggestion, unless developer mode showed it.
	 */
	markShown(id: PlanNudgeId, surface: PlanNudgeSurface): void;
	recordAction(id: PlanNudgeId, surface: PlanNudgeSurface, action: PlanNudgeAction): void;
	/**
	 * Never shows a suggestion again, unless developer mode shows it.
	 * @param action What the user did that stops it, for telemetry.
	 */
	dismiss(id: PlanNudgeId, surface: PlanNudgeSurface, action?: PlanNudgeAction): void;

	/**
	 * Offers a moment with a card when the limits allow it.
	 * @param force Offer the moment regardless of the limits, for previews.
	 */
	showMoment(moment: IPlanMoment, force?: boolean): boolean;
	runMoment(): Promise<void>;
	/**
	 * Withdraws the offered moment.
	 * @param dismiss Never offer this moment again.
	 */
	closeMoment(dismiss: boolean): void;
	resetState(): void;

	/**
	 * What the plan includes, to show with a suggestion.
	 */
	getPlanFacts(): IPlanFact[];

	/**
	 * Whether the user opened Chat from a suggestion and has not sent a request
	 * since, so the empty Chat view shows what the plan includes.
	 */
	readonly openedFromSuggestion: IObservable<boolean>;

	/**
	 * Opens a new chat in the Chat view, prepared for a task, where the empty Chat
	 * view shows what the plan includes. Widens the Chat view when it is too narrow to read.
	 */
	openChat(request: IPlanChatRequest): Promise<void>;

}

type PlanNudgeEvent = {
	nudgeId: string;
	surface: string;
	action: string;
	preview: boolean;
	seenSuggestions: number;
	models?: TelemetryTrustedValue<string>;
};

type PlanNudgeClassification = {
	nudgeId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The Copilot plan suggestion.' };
	surface: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the suggestion appeared: a card in the corner of the window, an inline hint or in the empty Chat view.' };
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the suggestion was shown, used, closed or dismissed for good, or the user opened their Copilot usage from it.' };
	preview: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether developer mode or a preview showed the suggestion, ignoring targeting and limits.' };
	seenSuggestions: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'How many different prominent suggestions the user has seen. No more suggestions show outside of Chat once it reaches the limit.' };
	models?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'When a suggestion that lists what the plan includes was shown, the ids of the Copilot models it named, comma-separated, in display order. Only models of the Copilot endpoint, never models the user brought.' };
	owner: 'benibenj';
	comment: 'Tracks Copilot plan suggestions for paid users who hardly use Copilot Chat.';
};

/** Which suggestions the user has seen and dismissed. It roams with Settings Sync, so suggestions do not repeat on every machine. */
const STATE_STORAGE_KEY = 'chat.planAwareness.state';
const RECENT_CHAT_REQUESTS_STORAGE_KEY = 'chat.planAwareness.recentChatRequests';

/** How long to wait for the models of a chat that just opened. */
const CHAT_MODELS_TIMEOUT = 2000;

/**
 * The most capable model of the family among the models that a chat offers,
 * which come from the harness the chat uses and can differ from the Copilot
 * models of the plan.
 */
function findChatModelOfFamily(widget: IChatWidget, family: string): ILanguageModelChatMetadataAndIdentifier | undefined {
	const models = widget.input.availableLanguageModels;
	const best = findModelOfFamily(models.map(model => model.metadata), family);
	return best && models.find(model => model.metadata === best);
}

/** Narrower Chat views wrap the plan and the input toolbar, so opening Chat from a suggestion widens it. */
const MIN_CHAT_VIEW_WIDTH = 400;

/** The sessions whose requests use Copilot, including the agent host harnesses that the plan includes. */
const COPILOT_SESSION_TYPES: ReadonlySet<string> = new Set([
	AgentSessionProviders.Local,
	AgentSessionProviders.Background,
	AgentSessionProviders.Cloud,
	AgentSessionProviders.AgentHostCopilot,
	AgentSessionProviders.AgentHostClaude,
	AgentSessionProviders.AgentHostCodex,
]);

/** A card that the user did not act on is withdrawn after this time. */
const MOMENT_LIFETIME_MS = 2 * 60 * 1000;
/** A card about something that blocks the user stays longer. */
const URGENT_MOMENT_LIFETIME_MS = 30 * 60 * 1000;

export class ChatPlanAwarenessService extends Disposable implements IChatPlanAwarenessService {

	declare readonly _serviceBrand: undefined;

	private readonly _state: ISettableObservable<IPlanNudgeState>;
	private readonly _recentChatRequests: ISettableObservable<readonly number[] | undefined>;
	readonly recentChatRequests: IObservable<readonly number[] | undefined>;
	private readonly _windowChatRequests = observableValue<number>(this, 0);
	readonly windowChatRequests: IObservable<number> = this._windowChatRequests;
	private readonly _moment = observableValue<IPlanMoment | undefined>(this, undefined);
	/** Whether a preview showed the current moment, regardless of the settings. */
	private momentIsPreview = false;
	private readonly _openedFromSuggestion = observableValue<boolean>(this, false);
	readonly openedFromSuggestion: IObservable<boolean> = this._openedFromSuggestion;
	readonly moment: IObservable<IPlanMoment | undefined> = this._moment;
	readonly developerMode: IObservable<ReadonlySet<PlanNudgeId>>;
	readonly searchFallback: IObservable<boolean>;
	private readonly suggestionKinds: IObservable<ReadonlySet<PlanNudgeId>>;

	readonly plan: IObservable<IPlanSummary | undefined>;
	readonly targeted: IObservable<IPlanSummary | undefined>;
	readonly summary: IObservable<IPlanSummary | undefined>;

	private readonly momentExpiry = this._register(new MutableDisposable());
	private readonly momentVisibleContext: IContextKey<boolean>;

	constructor(
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IChatService chatService: IChatService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IAgentHostEnablementService agentHostEnablementService: IAgentHostEnablementService,
		@IChatSessionsService chatSessionsService: IChatSessionsService,
		@IAgentSdkSetupService agentSdkSetupService: IAgentSdkSetupService,
		@IManagedSettingsService managedSettingsService: IManagedSettingsService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IStorageService private readonly storageService: IStorageService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ICommandService private readonly commandService: ICommandService,
		@IProductService private readonly productService: IProductService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IExperimentalSettingsService experimentalSettingsService: IExperimentalSettingsService,
	) {
		super();

		this._state = observableValue(this, parsePlanNudgeState(storageService.get(STATE_STORAGE_KEY, StorageScope.APPLICATION)));
		this._recentChatRequests = observableValue(this, parseRecentChatRequests(storageService.get(RECENT_CHAT_REQUESTS_STORAGE_KEY, StorageScope.APPLICATION)));
		this.recentChatRequests = this._recentChatRequests;

		// Other windows and Settings Sync change what the user saw and dismissed, and when they used Copilot.
		// Picking that up keeps this window from showing a dismissed suggestion and from storing an outdated copy.
		this._register(storageService.onDidChangeValue(StorageScope.APPLICATION, STATE_STORAGE_KEY, this._store)(e => {
			if (e.external) {
				this._state.set(parsePlanNudgeState(storageService.get(STATE_STORAGE_KEY, StorageScope.APPLICATION)), undefined);
			}
		}));
		this._register(storageService.onDidChangeValue(StorageScope.APPLICATION, RECENT_CHAT_REQUESTS_STORAGE_KEY, this._store)(e => {
			const stored = parseRecentChatRequests(storageService.get(RECENT_CHAT_REQUESTS_STORAGE_KEY, StorageScope.APPLICATION));
			if (e.external && stored) {
				this._recentChatRequests.set(addRecentChatRequests(stored, ...this._recentChatRequests.get() ?? []), undefined);
			}
		}));

		this.momentVisibleContext = ChatPlanAwarenessContextKeys.momentVisible.bindTo(contextKeyService);
		const searchFallbackContext = ChatPlanAwarenessContextKeys.searchFallback.bindTo(contextKeyService);

		const enabled = observableConfigValue<boolean>(PLAN_SUGGESTIONS_SETTING_ID, false, configurationService);
		// Experiments assign each key separately, and only the keys that are requested
		experimentalSettingsService.requestKeys(PLAN_SUGGESTION_KINDS_SETTING_ID, PLAN_SUGGESTION_IDS);
		const suggestionKindsValue = observableConfigValue<unknown>(PLAN_SUGGESTION_KINDS_SETTING_ID, undefined, configurationService);
		this.suggestionKinds = derived(this, reader => parsePlanSuggestionKinds(suggestionKindsValue.read(reader)));
		const developerModeValue = observableConfigValue<unknown>(ChatPlanAwarenessDeveloperModeSettingId, undefined, configurationService);
		this.developerMode = derived(this, reader => parsePlanNudgeDeveloperMode(developerModeValue.read(reader)));
		const harnessesChanged = observableSignalFromEvent(this, Event.any<unknown>(
			chatSessionsService.onDidChangeAvailability,
			chatSessionsService.onDidChangeItemsProviders,
			agentSdkSetupService.onDidChangeSetups,
			managedSettingsService.onDidChangeManagedSettings,
		));
		// Like the harness picker, which offers a registered harness once it can be picked
		const offersHarness = (type: AgentSessionTarget) => {
			const contribution = chatSessionsService.getChatSessionContribution(type);
			return !!contribution && !contribution.hideFromSessionTypePicker
				&& getConfiguredSessionTypePickerAvailability(type, configurationService, chatSessionsService, chatEntitlementService, languageModelsService, agentSdkSetupService, managedSettingsService) === SessionTypeAvailability.Available;
		};
		const chatEnabled = observableContextKey<boolean>(ChatContextKeys.enabled.key, contextKeyService);
		const entitlementChanged = observableSignalFromEvent(this, chatEntitlementService.onDidChangeEntitlement);
		const quotasChanged = observableSignalFromEvent(this, chatEntitlementService.onDidChangeQuotaRemaining);
		const modelsChanged = observableSignalFromEvent(this, languageModelsService.onDidChangeLanguageModels);
		const modelControlsChanged = observableSignalFromEvent(this, languageModelsService.onDidChangeModelsControlManifest);

		this.plan = derived(this, reader => {
			const sentiment = chatEntitlementService.sentimentObs.read(reader);
			if (!chatEnabled.read(reader) || sentiment.hidden || sentiment.disabled) {
				return undefined;
			}

			const entitlement = chatEntitlementService.entitlementObs.read(reader);
			if (!isProUser(entitlement)) {
				return undefined;
			}

			entitlementChanged.read(reader);
			quotasChanged.read(reader);
			modelsChanged.read(reader);
			modelControlsChanged.read(reader);

			const quotas = chatEntitlementService.quotas;
			const isOrganizationPlan = entitlement === ChatEntitlement.Business || entitlement === ChatEntitlement.Enterprise;
			// The harnesses that the harness picker offers
			const harnesses: string[] = [];
			if (agentHostEnablementService.enabled.read(reader)) {
				harnessesChanged.read(reader);
				if (offersHarness(AgentSessionProviders.AgentHostClaude)) {
					harnesses.push('Claude');
				}
				if (offersHarness(AgentSessionProviders.AgentHostCodex)) {
					harnesses.push('Codex');
				}
			}

			const models = this.getModels();
			const flagships = getFlagshipModels(models, COPILOT_VENDOR_ID);
			return {
				planName: getChatPlanName(entitlement),
				paidByOrganization: isOrganizationPlan,
				organization: isOrganizationPlan ? getPlanOrganization(chatEntitlementService.organisations) : undefined,
				credits: getPlanCredits(quotas.premiumChat, quotas.usageBasedBilling, quotas.resetDate),
				modelFamilies: getModelFamilies(models, COPILOT_VENDOR_ID),
				models: flagships.names,
				modelIds: flagships.ids,
				hasMoreModels: flagships.hasMore,
				harnesses,
			} satisfies IPlanSummary;
		});

		this.targeted = derived(this, reader => {
			const plan = this.plan.read(reader);
			return plan && isPlanSuggestionsTarget(this._recentChatRequests.read(reader), Date.now()) ? plan : undefined;
		});

		this.summary = derived(this, reader => {
			const plan = this.plan.read(reader);
			return plan && shouldShowPlanSuggestions({
				enabled: enabled.read(reader),
				recentChatRequests: this._recentChatRequests.read(reader),
				now: Date.now(),
			}, this.telemetryService) ? plan : undefined;
		});

		this.searchFallback = derived(this, reader => {
			if (!this.plan.read(reader)) {
				return false;
			}
			return this.developerMode.read(reader).size > 0
				|| (!!this.summary.read(reader) && this.isTurnedOn(PlanNudgeId.SearchFallback, reader) && !isPlanNudgeBudgetUsed(this._state.read(reader)));
		});
		this._register(autorun(reader => searchFallbackContext.set(this.searchFallback.read(reader))));

		// A moment is withdrawn when suggestions stop applying. It reads the summary in every experiment arm, which logs its trigger.
		this._register(autorun(reader => {
			if (!this.summary.read(reader)) {
				this.setMoment(undefined);
			}
		}));

		// A moment is also withdrawn when its suggestion is turned off, unless developer mode or a preview showed it
		this._register(autorun(reader => {
			const moment = this._moment.read(reader);
			if (moment && !this.momentIsPreview && !this.developerMode.read(reader).has(moment.id) && !this.isTurnedOn(moment.id, reader)) {
				this.setMoment(undefined);
			}
		}));

		this._register(chatService.onDidSubmitRequest(() => {
			transaction(tx => {
				this._openedFromSuggestion.set(false, tx);
				this._windowChatRequests.set(this._windowChatRequests.get() + 1, tx);
				this.setRecentChatRequests(addRecentChatRequests(this._recentChatRequests.get() ?? [], Date.now()), tx);
			});
		}));

		// Seed the recent chat requests from the chat history once per machine for paid users, whether suggestions are
		// on or off, so that targeting and the experiment triggers see the same activity in every experiment arm
		const needsSeed = this._recentChatRequests.get() === undefined;
		let seeding = false;
		this._register(autorun(reader => {
			if (!needsSeed || seeding || !this.plan.read(reader)) {
				return;
			}
			seeding = true;
			this.seedRecentChatRequests(chatService);
		}));

		this._register(CommandsRegistry.registerCommand(CLOSE_PLAN_MOMENT_COMMAND_ID, () => this.closeMoment(false)));
	}

	/**
	 * The models the user can use. Models that need a newer VS Code are unavailable
	 * until an update, so the plan does not advertise them.
	 */
	private getModels(): ILanguageModelChatMetadata[] {
		const models: ILanguageModelChatMetadata[] = [];
		const controls = this.languageModelsService.getModelsControlManifest().paid;
		for (const identifier of this.languageModelsService.getLanguageModelIds()) {
			const metadata = this.languageModelsService.lookupLanguageModel(identifier);
			if (metadata && !requiresNewerVSCode({ identifier, metadata }, controls, this.productService.version)) {
				models.push(metadata);
			}
		}
		return models;
	}

	/**
	 * Adds the most recent Copilot requests in the local chat history and in the
	 * agent sessions, such as those of the agent host harnesses, once their providers
	 * resolved. They only tell when each session was last used, so a session counts
	 * as one request. Only requests from before the seed count: this window counts
	 * those it sends since, and other windows store theirs.
	 */
	private async seedRecentChatRequests(chatService: IChatService): Promise<void> {
		const seedStart = Date.now();
		const model = this.agentSessionsService.model;
		const [history] = await Promise.all([
			chatService.getLocalSessionHistory().catch(() => [] satisfies IChatDetail[]),
			model.resolve(undefined, undefined, 'automatic'),
		]);
		if (this._store.isDisposed) {
			return;
		}

		const sessions = new ResourceMap<number>();
		for (const item of history) {
			// A chat that is open may have no request yet, and dates its last message by when it was created
			const time = item.isActive ? convertLegacyChatSessionTiming(item.timing).lastRequestStarted : item.lastMessageDate;
			if (time && time < seedStart) {
				sessions.set(item.sessionResource, time);
			}
		}
		const addAgentSessions = (): number[] => {
			const added: number[] = [];
			for (const session of model.sessions) {
				const time = session.timing.lastRequestStarted;
				if (time && time < seedStart && COPILOT_SESSION_TYPES.has(session.providerType) && (sessions.get(session.resource) ?? 0) < time) {
					sessions.set(session.resource, time);
					added.push(time);
				}
			}
			return added;
		};
		addAgentSessions();
		this.setRecentChatRequests(addRecentChatRequests(this._recentChatRequests.get() ?? [], ...sessions.values()), undefined);

		// Providers that register later, such as those of extensions, add the sessions they find
		this._register(model.onDidChangeSessions(() => {
			const added = addAgentSessions();
			if (added.length) {
				this.setRecentChatRequests(addRecentChatRequests(this._recentChatRequests.get() ?? [], ...added), undefined);
			}
		}));
	}

	private setRecentChatRequests(recentChatRequests: readonly number[], tx: ITransaction | undefined): void {
		this._recentChatRequests.set(recentChatRequests, tx);
		this.storageService.store(RECENT_CHAT_REQUESTS_STORAGE_KEY, JSON.stringify(recentChatRequests), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private updateState(state: IPlanNudgeState): void {
		this._state.set(state, undefined);
		this.storageService.store(STATE_STORAGE_KEY, JSON.stringify(state), StorageScope.APPLICATION, StorageTarget.USER);
	}

	isDeveloperMode(id: PlanNudgeId): boolean {
		return this.developerMode.get().has(id);
	}

	isTurnedOn(id: PlanNudgeId, reader?: IReader): boolean {
		return !PLAN_SUGGESTION_IDS.includes(id) || this.suggestionKinds.read(reader).has(id);
	}

	logMomentTrigger(id: PlanNudgeId): void {
		if (this.targeted.get()) {
			logSettingKeyExperimentTrigger(this.telemetryService, PLAN_SUGGESTION_KINDS_SETTING_ID, id);
		}
	}

	canShow(id: PlanNudgeId, surface: PlanNudgeSurface, reader?: IReader): boolean {
		if (!this.plan.read(reader)) {
			return false;
		}
		return this.developerMode.read(reader).has(id)
			|| (!!this.summary.read(reader) && this.isTurnedOn(id, reader) && canShowPlanNudge(this._state.read(reader), id, surface, Date.now()));
	}

	isWithinLimits(id: PlanNudgeId, surface: PlanNudgeSurface): boolean {
		return canShowPlanNudge(this._state.get(), id, surface, Date.now());
	}

	isDismissed(id: PlanNudgeId, reader?: IReader): boolean {
		return this._state.read(reader).dismissed.includes(id);
	}

	markShown(id: PlanNudgeId, surface: PlanNudgeSurface): void {
		this.onDidShow(id, surface, this.isDeveloperMode(id));
	}

	/**
	 * @param preview Shown by developer mode or a preview, which the user does not
	 * see, so it does not count towards the limits.
	 */
	private onDidShow(id: PlanNudgeId, surface: PlanNudgeSurface, preview: boolean, showsPlan?: boolean): void {
		if (!preview) {
			this.updateState(recordPlanNudgeShown(this._state.get(), id, surface, Date.now()));
		}
		this.log(id, surface, PlanNudgeAction.Shown, preview, showsPlan);
	}

	recordAction(id: PlanNudgeId, surface: PlanNudgeSurface, action: PlanNudgeAction): void {
		this.log(id, surface, action, this.isDeveloperMode(id));
	}

	/**
	 * @param showsPlan Whether the suggestion lists what the plan includes, so that
	 * showing it logs the models it named. The plan in the empty Chat view always does.
	 */
	private log(id: PlanNudgeId, surface: PlanNudgeSurface, action: PlanNudgeAction, preview: boolean, showsPlan = id === PlanNudgeId.ChatWelcome): void {
		const modelIds = action === PlanNudgeAction.Shown && showsPlan ? this.plan.get()?.modelIds : undefined;
		this.telemetryService.publicLog2<PlanNudgeEvent, PlanNudgeClassification>('chatPlanNudge', {
			nudgeId: id,
			surface,
			action,
			preview,
			seenSuggestions: getSeenPlanNudges(this._state.get()).length,
			// The ids are only of Copilot models, which getFlagshipModels picks, so they need no cleaning
			...(modelIds ? { models: new TelemetryTrustedValue(modelIds.join(',')) } : {}),
		});
	}

	dismiss(id: PlanNudgeId, surface: PlanNudgeSurface, action = PlanNudgeAction.Dismiss): void {
		// Developer mode leaves the state of the user as it was
		if (!this.isDeveloperMode(id)) {
			this.updateState(recordPlanNudgeDismissed(this._state.get(), id));
		}
		this.recordAction(id, surface, action);
	}

	private setMoment(moment: IPlanMoment | undefined): void {
		this._moment.set(moment, undefined);
		this.momentVisibleContext.set(!!moment);
		this.momentExpiry.value = moment ? disposableTimeout(() => this.setMoment(undefined), moment.urgent ? URGENT_MOMENT_LIFETIME_MS : MOMENT_LIFETIME_MS) : undefined;
	}

	showMoment(moment: IPlanMoment, force?: boolean): boolean {
		const current = this._moment.get();
		if (current?.id === moment.id) {
			if (current.title !== moment.title) {
				this.setMoment(moment);
				this.announceMoment(moment);
			}
			return true;
		}
		if (!this.plan.get()) {
			return false;
		}
		const preview = !!force || this.isDeveloperMode(moment.id);
		if (!preview) {
			const limits = moment.urgent ? { ...DEFAULT_PLAN_NUDGE_LIMITS, momentIntervalMs: 0 } : DEFAULT_PLAN_NUDGE_LIMITS;
			if (!this.summary.get() || !this.isTurnedOn(moment.id) || !canShowPlanNudge(this._state.get(), moment.id, PlanNudgeSurface.Moment, Date.now(), limits)) {
				return false;
			}
		}

		this.onDidShow(moment.id, PlanNudgeSurface.Moment, preview, !!moment.showPlan);
		this.momentIsPreview = !!force;
		this.setMoment(moment);
		this.announceMoment(moment);
		return true;
	}

	private announceMoment(moment: IPlanMoment): void {
		// The card never takes focus, so screen reader users hear what it offers
		status(localize('planAwareness.moment.announce', "{0}. {1} Run the command Focus Copilot Plan Suggestion to act on it.", moment.title, moment.message));
	}

	async runMoment(): Promise<void> {
		const moment = this._moment.get();
		if (!moment) {
			return;
		}
		this.recordAction(moment.id, PlanNudgeSurface.Moment, PlanNudgeAction.Primary);
		this.setMoment(undefined);
		await moment.primary.run();
	}

	closeMoment(dismiss: boolean): void {
		const moment = this._moment.get();
		if (!moment) {
			return;
		}
		if (dismiss) {
			this.dismiss(moment.id, PlanNudgeSurface.Moment);
		} else {
			this.recordAction(moment.id, PlanNudgeSurface.Moment, PlanNudgeAction.Close);
		}
		this.setMoment(undefined);
		if (dismiss) {
			status(localize('planAwareness.moment.dismissed', "Suggestion dismissed"));
		}
	}

	resetState(): void {
		this.updateState(parsePlanNudgeState(undefined));
	}

	getPlanFacts(): IPlanFact[] {
		const plan = this.plan.get();
		return plan ? getPlanFacts(plan, language) : [];
	}

	async openChat(request: IPlanChatRequest): Promise<void> {
		this._openedFromSuggestion.set(true, undefined);

		// A new chat, so its empty view shows what the plan includes
		const widget = await this.chatWidgetService.revealChatView();
		if (widget?.viewModel?.getItems().length) {
			await this.commandService.executeCommand(ACTION_ID_NEW_CHAT);
		}

		const model = request.modelFamily && widget ? findChatModelOfFamily(widget, request.modelFamily) : undefined;
		const options: IChatViewOpenOptions = {
			query: request.query ?? '',
			isPartialQuery: request.isPartialQuery ?? true,
			mode: request.mode,
			modelSelector: model ? { vendor: model.metadata.vendor, id: model.metadata.id } : undefined,
			attachFiles: request.attachFiles,
		};
		try {
			await this.commandService.executeCommand(CHAT_OPEN_ACTION_ID, options);
		} catch {
			// The requested model may be unavailable
			await this.commandService.executeCommand(CHAT_OPEN_ACTION_ID, { ...options, modelSelector: undefined });
		}
		this.ensureChatViewWidth();
		if (request.modelFamily && widget) {
			await this.selectChatModelOfFamily(widget, request.modelFamily);
		}
	}

	/**
	 * Selects the most capable model of the family in a chat that just opened, in
	 * case its models were still loading when it opened.
	 */
	private async selectChatModelOfFamily(widget: IChatWidget, family: string): Promise<void> {
		let model = findChatModelOfFamily(widget, family);
		if (!model) {
			const store = new DisposableStore();
			try {
				const modelsChanged = Event.any<unknown>(this.languageModelsService.onDidChangeLanguageModels, widget.onDidChangeViewModel);
				await raceTimeout(Event.toPromise(Event.filter(modelsChanged, () => !!findChatModelOfFamily(widget, family)), store), CHAT_MODELS_TIMEOUT);
			} finally {
				store.dispose();
			}
			model = findChatModelOfFamily(widget, family);
		}
		if (model && widget.input.selectedLanguageModel.get()?.identifier !== model.identifier) {
			try {
				widget.input.setCurrentLanguageModel(model, true);
			} catch {
				// A policy of the organization does not allow the model
			}
		}
	}

	/**
	 * Widens the side bar that shows the Chat view when it is too narrow to read
	 * the plan. A wider side bar that the user chose stays as it is.
	 */
	private ensureChatViewWidth(): void {
		const location = this.viewDescriptorService.getViewLocationById(ChatViewId);
		const part = location === ViewContainerLocation.AuxiliaryBar ? Parts.AUXILIARYBAR_PART
			: location === ViewContainerLocation.Sidebar ? Parts.SIDEBAR_PART
				: undefined;
		if (!part || !this.layoutService.isVisible(part) || (part === Parts.AUXILIARYBAR_PART && this.layoutService.isAuxiliaryBarMaximized())) {
			return;
		}
		const size = this.layoutService.getSize(part);
		if (size.width < MIN_CHAT_VIEW_WIDTH) {
			this.layoutService.setSize(part, { width: MIN_CHAT_VIEW_WIDTH, height: size.height });
		}
	}

}

registerSingleton(IChatPlanAwarenessService, ChatPlanAwarenessService, InstantiationType.Delayed);
