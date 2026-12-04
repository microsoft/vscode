/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { URI } from '../../../../base/common/uri.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { getSelectedModelIdentifier } from '../common/chatSelectedModel.js';
import { ChatAgentLocation, ChatConfiguration } from '../common/constants.js';
import { ConfigurationTarget, IConfigurationService, isConfigured } from '../../../../platform/configuration/common/configuration.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { localize } from '../../../../nls.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IChatService } from '../common/chatService/chatService.js';
import { CreateSlashCommandsUsageTracker } from './createSlashCommandsUsageTracker.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { logSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { ChatRequestAgentSubcommandPart, ChatRequestDynamicVariablePart, ChatRequestSlashCommandPart, IParsedChatRequest } from '../common/requestParser/chatParserTypes.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { TipEligibilityTracker } from './chatTipEligibilityTracker.js';
import { ChatTipExperiment, ChatTipTier, extractCommandIds, ITipBuildContext, ITipDefinition, TIP_CATALOG } from './chatTipCatalog.js';
import { ChatTipStorageKeys, TipTrackingCommands } from './chatTipStorageKeys.js';
import { IWorkbenchAssignmentService } from '../../../services/assignment/common/assignmentService.js';
import { registerExperimentTreatments } from '../../../services/assignment/common/experimentTreatments.js';
import { coalesce } from '../../../../base/common/arrays.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { IChatWidgetService } from './chat.js';

type ChatTipEvent = {
	tipId: string;
	action: string;
	commandId?: string;
};

type ChatTipClassification = {
	tipId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The identifier of the tip.' };
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The action performed on the tip (shown, dismissed, navigateNext, navigatePrevious, hidden, disabled, commandClicked).' };
	commandId?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The command ID that was clicked, if applicable.' };
	owner: 'meganrogge';
	comment: 'Tracks user interactions with chat tips to understand which tips resonate and which are dismissed.';
};

// Re-export tracking commands for backwards compatibility
export { TipTrackingCommands };
/** @deprecated Use TipTrackingCommands.CreateAgentInstructionsUsed */
export const CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND = TipTrackingCommands.CreateAgentInstructionsUsed;
/** @deprecated Use TipTrackingCommands.CreatePromptUsed */
export const CREATE_PROMPT_TRACKING_COMMAND = TipTrackingCommands.CreatePromptUsed;
/** @deprecated Use TipTrackingCommands.CreateAgentUsed */
export const CREATE_AGENT_TRACKING_COMMAND = TipTrackingCommands.CreateAgentUsed;
/** @deprecated Use TipTrackingCommands.CreateSkillUsed */
export const CREATE_SKILL_TRACKING_COMMAND = TipTrackingCommands.CreateSkillUsed;
/** @deprecated Use TipTrackingCommands.ForkConversationUsed */
export const FORK_CONVERSATION_TRACKING_COMMAND = TipTrackingCommands.ForkConversationUsed;

export const IChatTipService = createDecorator<IChatTipService>('chatTipService');

export interface IChatTip {
	readonly id: string;
	readonly content: MarkdownString;
	readonly enabledCommands?: readonly string[];
	readonly icon?: URI;
}

export interface IChatTipProvider {
	readonly onDidChange: Event<void>;
	provideTip(): IChatTip | undefined;
	dismissTip(tipId: string): void;
	resetSession?(): void;
	clearDismissedTips?(): void;
	hasMultipleTips?(): boolean;
	/** Overrides navigation with a provider-owned tip collection. Otherwise the tip joins catalog navigation. */
	navigateTip?(direction: 1 | -1): IChatTip | undefined;
}

type ChatTipNavigationTarget =
	| { readonly kind: 'catalog'; readonly id: string; readonly definition: ITipDefinition }
	| { readonly kind: 'provider'; readonly id: string; readonly tip: IChatTip; readonly provider: IChatTipProvider };

export interface IChatTipService {
	readonly _serviceBrand: undefined;

	/**
	 * Fired when the current tip is dismissed.
	 */
	readonly onDidDismissTip: Event<void>;

	/**
	 * Fired when the user navigates to a different tip (previous/next).
	 */
	readonly onDidNavigateTip: Event<IChatTip>;

	/**
	 * Fired when the tip widget is hidden without dismissing the tip.
	 */
	readonly onDidHideTip: Event<void>;

	/**
	 * Fired when tips are disabled.
	 */
	readonly onDidDisableTips: Event<void>;
	readonly onDidChangeTip: Event<void>;

	registerTipProvider(provider: IChatTipProvider): IDisposable;

	/**
	 * Gets a tip to show on the welcome/getting-started view.
	 * Returns the same tip on repeated calls for stable rerenders.
	 */
	getWelcomeTip(contextKeyService: IContextKeyService): IChatTip | undefined;

	/**
	 * Resets tip state for a new conversation.
	 * Call this when the chat widget binds to a new model.
	 */
	resetSession(): void;

	/**
	 * Dismisses the current tip and allows a new one to be picked for the same request.
	 * The dismissed tip will not be shown again for this user on this application installation.
	 */
	dismissTip(): void;

	/**
	 * Dismisses the current tip and hides all tips for the rest of the current chat session.
	 */
	dismissTipForSession(): void;

	/**
	 * Hides the tip widget without permanently dismissing the tip.
	 * The tip may be shown again in a future session.
	 */
	hideTip(): void;

	/**
	 * Hides all tips for the rest of the current chat session.
	 */
	hideTipsForSession(): void;

	/**
	 * Disables tips permanently by setting the `chat.tips.enabled` configuration to false.
	 */
	disableTips(): Promise<void>;

	/**
	 * Navigates to the next tip in the catalog without permanently dismissing the current one.
	 */
	navigateToNextTip(): IChatTip | undefined;

	/**
	 * Navigates to the previous tip in the catalog without permanently dismissing the current one.
	 */
	navigateToPreviousTip(): IChatTip | undefined;

	/**
	 * Gets the next eligible tip after the current one, without requiring multiple tips.
	 * Used after dismissing a tip to show the next available tip (even if it's the only one left).
	 */
	getNextEligibleTip(): IChatTip | undefined;

	/**
	 * Returns whether there are multiple eligible tips for navigation.
	 */
	hasMultipleTips(): boolean;

	/**
	 * Records usage of a slash command to update tip eligibility for flows where
	 * the slash command text is transformed before request submission.
	 */
	recordSlashCommandUsage(command: string): void;

	/**
	 * Clears all dismissed tips so they can be shown again.
	 */
	clearDismissedTips(): void;
}

// Re-export types for backwards compatibility
export type { ITipDefinition } from './chatTipCatalog.js';
export { TipEligibilityTracker } from './chatTipEligibilityTracker.js';

/**
 * Selects the welcome tip from `candidates` with `select`. The candidates are the tips eligible in this chat in every
 * experiment arm: an {@link ITipDefinition.experimentSetting experiment tip} stays among them even when the user
 * dismissed it, because only the arms that show it can dismiss it.
 *
 * When the selection lands on an experiment tip, that is where its arms diverge, so the setting's experiment trigger is
 * logged, unless the user set the setting themselves. The tip is kept only while the setting is `true` and the user
 * hasn't dismissed it. Otherwise the selection is made again without it, which is exactly the selection without the
 * experiment.
 */
export function selectWelcomeTip(
	candidates: readonly ITipDefinition[],
	dismissedIds: ReadonlySet<string>,
	select: (candidates: readonly ITipDefinition[]) => ITipDefinition | undefined,
	configurationService: IConfigurationService,
	telemetryService: ITelemetryService,
): ITipDefinition | undefined {
	let remaining = candidates;
	for (let tip = select(remaining); tip; tip = select(remaining)) {
		const setting = tip.experimentSetting;
		if (setting === undefined) {
			return tip;
		}
		if (!isConfigured(configurationService.inspect<boolean>(setting))) {
			logSettingExperimentTrigger(telemetryService, setting);
		}
		if (configurationService.getValue<boolean>(setting) === true && !dismissedIds.has(tip.id)) {
			return tip;
		}
		remaining = remaining.filter(candidate => candidate !== tip);
	}
	return undefined;
}

export class ChatTipService extends Disposable implements IChatTipService {
	readonly _serviceBrand: undefined;

	private readonly _onDidDismissTip = this._register(new Emitter<void>());
	readonly onDidDismissTip = this._onDidDismissTip.event;

	private readonly _onDidNavigateTip = this._register(new Emitter<IChatTip>());
	readonly onDidNavigateTip = this._onDidNavigateTip.event;

	private readonly _onDidHideTip = this._register(new Emitter<void>());
	readonly onDidHideTip = this._onDidHideTip.event;

	private readonly _onDidDisableTips = this._register(new Emitter<void>());
	readonly onDidDisableTips = this._onDidDisableTips.event;
	private readonly _onDidChangeTip = this._register(new Emitter<void>());
	readonly onDidChangeTip = this._onDidChangeTip.event;
	private readonly _tipProviders = new Set<IChatTipProvider>();
	private _activeTipProvider: IChatTipProvider | undefined;
	private _activeProvidedTip: IChatTip | undefined;
	private _isNavigatingTips = false;

	/**
	 * The request ID that was assigned a tip (for stable rerenders).
	 */
	private _tipRequestId: string | undefined;

	/**
	 * The tip that was shown (for stable rerenders).
	 */
	private _shownTip: ITipDefinition | undefined;

	/**
	 * The scoped context key service from the chat widget, stored when
	 * {@link getWelcomeTip} is first called so that navigation methods
	 * can evaluate when-clause eligibility against the correct context.
	 */
	private _contextKeyService: IContextKeyService | undefined;


	private readonly _tracker: TipEligibilityTracker;
	private readonly _createSlashCommandsUsageTracker: CreateSlashCommandsUsageTracker;
	private _thinkingPhrasesEverModified: boolean;
	private _tipsHiddenForSession = false;
	private readonly _tipCommandListener = this._register(new MutableDisposable());
	private readonly _experimentalTipMessages = new Map<string, string>();
	private readonly _resolvedCopyTreatments = new Set<string>();

	constructor(
		@IProductService private readonly _productService: IProductService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IChatService private readonly _chatService: IChatService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@ICommandService private readonly _commandService: ICommandService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@IWorkbenchAssignmentService private readonly _assignmentService: IWorkbenchAssignmentService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
	) {
		super();
		this._tracker = this._register(instantiationService.createInstance(TipEligibilityTracker, TIP_CATALOG));
		this._createSlashCommandsUsageTracker = this._register(new CreateSlashCommandsUsageTracker(this._chatService, this._storageService, () => this._contextKeyService));
		this._fetchExperimentalTipMessages();
		this._register(this._assignmentService.onDidRefetchAssignments(() => this._fetchExperimentalTipMessages()));
		const copyTreatments = [...new Set(coalesce(TIP_CATALOG.map(tip => tip.copyTreatment)))];
		this._register(registerExperimentTreatments(copyTreatments, 'ChatTips', values => {
			copyTreatments.forEach((treatment, index) => {
				const value = values[index];
				if (value === undefined) {
					this._experimentalTipMessages.delete(treatment);
				} else {
					this._experimentalTipMessages.set(treatment, value);
				}
				this._resolvedCopyTreatments.add(treatment);
			});
		}, this._assignmentService, this._logService));
		this._register(this._chatEntitlementService.onDidChangeQuotaExceeded(() => {
			if (this._chatEntitlementService.quotas.chat?.percentRemaining === 0 && this._shownTip) {
				this.hideTip();
			}
		}));

		this._register(this._chatService.onDidSubmitRequest(e => {
			const message = e.message ?? this._chatService.getSession(e.chatSessionResource)?.lastRequest?.message;
			if (!message) {
				return;
			}

			if (this._hasFileOrFolderReference(message)) {
				this._tracker.recordCommandExecuted(TipTrackingCommands.AttachFilesReferenceUsed);
			}

			const slashCommandTrackingId = this._getSlashCommandTrackingId(message);
			if (slashCommandTrackingId) {
				this._tracker.recordCommandExecuted(slashCommandTrackingId);
			}

			this._hideShownTipIfNowIneligible();
		}));

		this._thinkingPhrasesEverModified = this._storageService.getBoolean(ChatTipStorageKeys.ThinkingPhrasesEverModified, StorageScope.APPLICATION, false);
		if (!this._thinkingPhrasesEverModified && this._isSettingModified(ChatConfiguration.ThinkingPhrases)) {
			this._thinkingPhrasesEverModified = true;
			this._storageService.store(ChatTipStorageKeys.ThinkingPhrasesEverModified, true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		if (!this._thinkingPhrasesEverModified) {
			this._register(this._configurationService.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(ChatConfiguration.ThinkingPhrases)) {
					this._thinkingPhrasesEverModified = true;
					this._storageService.store(ChatTipStorageKeys.ThinkingPhrasesEverModified, true, StorageScope.APPLICATION, StorageTarget.MACHINE);
				}
			}));
		}

		// Dynamic commands (e.g. 'workbench.action.chat.openPlan') are registered at
		// WorkbenchPhase.Eventually and may be removed when the focused modes change.
		// Re-evaluate the shown tip whenever any command is registered so that tips are
		// neither shown with dead links nor permanently blocked from appearing due to a
		// registration race at startup.
		this._register(CommandsRegistry.onDidRegisterCommand(commandId => {
			this._hideShownTipIfNowIneligible();
			// If the newly registered command was a requirement that blocked a tip from
			// being selected, reset the cached selection so the next getWelcomeTip call
			// can re-pick the most suitable tip.
			if (this._tipRequestId === 'welcome' && TIP_CATALOG.some(tip => tip.requiresCommands?.includes(commandId))) {
				this._tipRequestId = undefined;
			}
		}));
	}

	private _hasFileOrFolderReference(message: IParsedChatRequest): boolean {
		return message.parts.some(part => {
			if (part.kind !== ChatRequestDynamicVariablePart.Kind) {
				return false;
			}

			const dynamicPart = part as ChatRequestDynamicVariablePart;
			return dynamicPart.isFile === true || dynamicPart.isDirectory === true;
		});
	}

	private _getSlashCommandTrackingId(message: IParsedChatRequest): string | undefined {
		for (const part of message.parts) {
			if (part.kind === ChatRequestSlashCommandPart.Kind) {
				const slashCommand = (part as ChatRequestSlashCommandPart).slashCommand.command;
				return this._toSlashCommandTrackingId(slashCommand);
			}

			if (part.kind === ChatRequestAgentSubcommandPart.Kind) {
				const subCommand = (part as ChatRequestAgentSubcommandPart).command.name;
				return this._toSlashCommandTrackingId(subCommand);
			}
		}

		const trimmed = message.text.trimStart();
		const match = /^(?:@\S+\s+)?\/(init|create-(?:instructions|prompt|agent|skill)|fork|btw)(?:\s|$)/.exec(trimmed);
		return match ? this._toSlashCommandTrackingId(match[1]) : undefined;
	}

	private _toSlashCommandTrackingId(command: string): string | undefined {
		switch (command) {
			case 'init':
			case 'create-instructions':
				return CREATE_AGENT_INSTRUCTIONS_TRACKING_COMMAND;
			case 'create-prompt':
				return CREATE_PROMPT_TRACKING_COMMAND;
			case 'create-agent':
				return CREATE_AGENT_TRACKING_COMMAND;
			case 'create-skill':
				return CREATE_SKILL_TRACKING_COMMAND;
			case 'fork':
				return FORK_CONVERSATION_TRACKING_COMMAND;
			case 'btw':
				return TipTrackingCommands.BtwUsed;
			default:
				return undefined;
		}
	}

	recordSlashCommandUsage(command: string): void {
		const trackingId = this._toSlashCommandTrackingId(command);
		if (!trackingId) {
			return;
		}

		this._tracker.recordCommandExecuted(trackingId);
		this._hideShownTipIfNowIneligible();
	}

	registerTipProvider(provider: IChatTipProvider): IDisposable {
		const store = new DisposableStore();
		this._tipProviders.add(provider);
		store.add(provider.onDidChange(() => {
			this._isNavigatingTips = false;
			this._onDidChangeTip.fire();
		}));
		store.add(toDisposable(() => {
			this._tipProviders.delete(provider);
			if (this._activeTipProvider === provider) {
				this._activeTipProvider = undefined;
				this._activeProvidedTip = undefined;
				this._onDidChangeTip.fire();
			}
		}));
		return store;
	}

	resetSession(): void {
		this._isNavigatingTips = false;
		for (const provider of this._tipProviders) {
			provider.resetSession?.();
		}
		this._shownTip = undefined;
		this._tipRequestId = undefined;
		this._contextKeyService = undefined;
		this._tipsHiddenForSession = false;
		this._activeTipProvider = undefined;
		this._activeProvidedTip = undefined;
	}

	dismissTip(): void {
		if (this._activeTipProvider && this._activeProvidedTip) {
			this._logTipTelemetry(this._activeProvidedTip.id, 'dismissed');
			this._activeTipProvider.dismissTip(this._activeProvidedTip.id);
			this._activeTipProvider = undefined;
			this._activeProvidedTip = undefined;
			this._onDidDismissTip.fire();
			return;
		}
		if (this._shownTip) {
			this._logTipTelemetry(this._shownTip.id, 'dismissed');
			const dismissed = new Set(this._getDismissedTipIds());
			dismissed.add(this._shownTip.id);
			this._storageService.store(ChatTipStorageKeys.DismissedTips, JSON.stringify([...dismissed]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		// Keep the current tip reference so callers can navigate relative to it
		// (for example, dismiss -> next should mirror next/previous behavior).
		this._tipRequestId = undefined;
		this._onDidDismissTip.fire();
	}

	dismissTipForSession(): void {
		this.dismissTip();
		this.hideTipsForSession();
	}

	clearDismissedTips(): void {
		this._isNavigatingTips = false;
		this._storageService.remove(ChatTipStorageKeys.DismissedTips, StorageScope.APPLICATION);
		this._storageService.remove(ChatTipStorageKeys.DismissedTips, StorageScope.PROFILE);
		this._shownTip = undefined;
		this._tipRequestId = undefined;
		this._contextKeyService = undefined;
		this._tipsHiddenForSession = false;
		for (const provider of this._tipProviders) {
			provider.clearDismissedTips?.();
		}
		this._onDidDismissTip.fire();
	}

	private _getDismissedTipIds(): string[] {
		const raw = this._readApplicationWithProfileFallback(ChatTipStorageKeys.DismissedTips);
		if (!raw) {
			return [];
		}
		try {
			const parsed = JSON.parse(raw);
			this._logService.debug('#ChatTips dismissed:', parsed);
			if (!Array.isArray(parsed)) {
				return [];
			}

			const knownTipIds = new Set(TIP_CATALOG.map(tip => tip.id));
			const dismissed = new Set<string>();
			for (const value of parsed) {
				if (typeof value === 'string' && knownTipIds.has(value)) {
					dismissed.add(value);
				}
			}

			return [...dismissed];
		} catch {
			return [];
		}
	}

	hideTip(): void {
		const tipId = this._activeProvidedTip?.id ?? this._shownTip?.id;
		if (tipId) {
			this._logTipTelemetry(tipId, 'hidden');
		}
		this._shownTip = undefined;
		this._activeTipProvider = undefined;
		this._activeProvidedTip = undefined;
		this._tipRequestId = undefined;
		this._onDidHideTip.fire();
	}

	hideTipsForSession(): void {
		if (this._tipsHiddenForSession) {
			return;
		}

		this._tipsHiddenForSession = true;
		this._shownTip = undefined;
		this._activeTipProvider = undefined;
		this._activeProvidedTip = undefined;
		this._tipRequestId = undefined;
		this._onDidHideTip.fire();
	}

	async disableTips(): Promise<void> {
		const tipId = this._activeProvidedTip?.id ?? this._shownTip?.id;
		if (tipId) {
			this._logTipTelemetry(tipId, 'disabled');
		}
		this._shownTip = undefined;
		this._activeTipProvider = undefined;
		this._activeProvidedTip = undefined;
		this._tipRequestId = undefined;
		await this._configurationService.updateValue('chat.tips.enabled', false, ConfigurationTarget.APPLICATION);
		this._onDidDisableTips.fire();
	}

	getWelcomeTip(contextKeyService: IContextKeyService): IChatTip | undefined {
		this._createSlashCommandsUsageTracker.syncContextKey(contextKeyService);
		// Always record the current mode so that mode-based exclusions are
		// persisted even on stable-rerender paths (e.g. user switches to Plan
		// mode while viewing the Plan tip).
		this._tracker.recordCurrentMode(contextKeyService);

		this._tracker.refreshPromptFileExclusions();
		// Check if tips are enabled
		if (!this._configurationService.getValue<boolean>('chat.tips.enabled')) {
			return undefined;
		}

		if (this._tipsHiddenForSession) {
			return undefined;
		}

		// Store the scoped context key service for later navigation calls
		this._contextKeyService = contextKeyService;

		// Only show tips for Copilot
		if (!this._isCopilotEnabled()) {
			return undefined;
		}

		// Tips are only relevant after sign-in has completed.
		if (this._chatEntitlementService.entitlement === ChatEntitlement.Unknown && !this._chatEntitlementService.hasByokModels) {
			return undefined;
		}

		// Only show tips in the main chat panel, not in terminal/editor inline chat
		if (!this._isChatLocation(contextKeyService)) {
			return undefined;
		}

		if (!this._hasSingleForegroundChatSurface(contextKeyService)) {
			return undefined;
		}

		// Don't show tips when chat quota is exceeded, the upgrade widget is more relevant
		if (this._isChatQuotaExceeded(contextKeyService)) {
			return undefined;
		}

		for (const provider of this._tipProviders) {
			if (this._isNavigatingTips && this._shownTip) {
				break;
			}
			if (this._isNavigatingTips && this._activeTipProvider && this._activeTipProvider !== provider) {
				continue;
			}
			const tip = provider.provideTip();
			if (tip) {
				const isNewTip = this._activeTipProvider !== provider || this._activeProvidedTip?.id !== tip.id;
				this._activeTipProvider = provider;
				this._activeProvidedTip = tip;
				if (isNewTip) {
					this._logTipTelemetry(tip.id, 'shown');
				}
				this._trackTipCommandClicks(tip);
				return tip;
			}
		}
		this._activeTipProvider = undefined;
		this._activeProvidedTip = undefined;

		// Return the already-shown tip for stable rerenders
		if (this._tipRequestId === 'welcome' && this._shownTip) {
			if (this._shownTip.id !== 'tip.switchToAuto') {
				const switchToAutoTip = TIP_CATALOG.find(tip => tip.id === 'tip.switchToAuto');
				if (switchToAutoTip) {
					const dismissedIds = new Set(this._getDismissedTipIds());
					if (!dismissedIds.has(switchToAutoTip.id) && this._isEligible(switchToAutoTip, contextKeyService)) {
						this._shownTip = switchToAutoTip;
						this._storageService.store(ChatTipStorageKeys.LastTipId, switchToAutoTip.id, StorageScope.APPLICATION, StorageTarget.USER);
						const tip = this._createTip(switchToAutoTip);
						this._logTipTelemetry(switchToAutoTip.id, 'shown');
						this._trackTipCommandClicks(tip);
						this._onDidNavigateTip.fire(tip);
						return tip;
					}
				}
			}

			if (!this._isEligible(this._shownTip, contextKeyService)) {
				if (this._tracker.isExcluded(this._shownTip)) {
					this.hideTip();
					return undefined;
				}

				const nextTip = this._findNextEligibleTip(this._shownTip.id, contextKeyService);
				if (nextTip) {
					this._shownTip = nextTip;
					this._storageService.store(ChatTipStorageKeys.LastTipId, nextTip.id, StorageScope.APPLICATION, StorageTarget.USER);
					const tip = this._createTip(nextTip);
					this._onDidNavigateTip.fire(tip);
					return tip;
				}

				this.hideTip();
				return undefined;
			}
			const tip = this._createTip(this._shownTip);
			this._trackTipCommandClicks(tip);
			return tip;
		}

		const tip = this._pickTip('welcome', contextKeyService);

		return tip;
	}

	private _hasSingleForegroundChatSurface(contextKeyService: IContextKeyService): boolean {
		const foregroundSessionCount = contextKeyService.getContextKeyValue<number>(ChatContextKeys.foregroundSessionCount.key);
		return foregroundSessionCount === 1
			|| (foregroundSessionCount === 0 && contextKeyService.getContextKeyValue<boolean>(IsSessionsWindowContext.key) === true);
	}

	private _findNextEligibleTip(currentTipId: string, contextKeyService: IContextKeyService): ITipDefinition | undefined {
		this._createSlashCommandsUsageTracker.syncContextKey(contextKeyService);
		const currentIndex = TIP_CATALOG.findIndex(tip => tip.id === currentTipId);
		if (currentIndex === -1) {
			return undefined;
		}

		const dismissedIds = new Set(this._getDismissedTipIds());
		for (let i = 1; i < TIP_CATALOG.length; i++) {
			const idx = (currentIndex + i) % TIP_CATALOG.length;
			const candidate = TIP_CATALOG[idx];
			if (this._isNavigable(candidate) && !dismissedIds.has(candidate.id) && this._isEligible(candidate, contextKeyService)) {
				return candidate;
			}
		}

		return undefined;
	}

	/**
	 * Whether a tip can be reached other than through the welcome pick. Experiment tips can't, in any arm, so that the
	 * arms behave the same until the pick lands on one and logs its trigger.
	 */
	private _isNavigable(tip: ITipDefinition): boolean {
		return tip.experimentSetting === undefined;
	}

	private _hideShownTipIfNowIneligible(): void {
		if (!this._shownTip || !this._contextKeyService) {
			return;
		}

		if (this._tipsHiddenForSession) {
			return;
		}

		let eligible: boolean;
		try {
			eligible = this._isEligible(this._shownTip, this._contextKeyService);
		} catch (err) {
			// The stored scoped context key service may have been disposed
			// (e.g. its owning chat widget was torn down). Drop the stale
			// reference and bail out — there is nothing meaningful to hide.
			this._contextKeyService = undefined;
			return;
		}

		if (eligible) {
			return;
		}

		this.hideTip();
	}

	private _pickTip(sourceId: string, contextKeyService: IContextKeyService): IChatTip | undefined {
		this._createSlashCommandsUsageTracker.syncContextKey(contextKeyService);
		// Record the current mode for future eligibility decisions.
		this._tracker.recordCurrentMode(contextKeyService);

		const dismissedIds = new Set(this._getDismissedTipIds());
		const eligibleTips = TIP_CATALOG.filter(tip => (tip.experimentSetting !== undefined || !dismissedIds.has(tip.id)) && this._isEligible(tip, contextKeyService));

		const selectedTip = selectWelcomeTip(eligibleTips, dismissedIds, tips => this._selectTipByTier(tips), this._configurationService, this._telemetryService);

		if (!selectedTip) {
			return undefined;
		}

		// Persist the selected tip ID for compatibility with existing storage consumers.
		this._storageService.store(ChatTipStorageKeys.LastTipId, selectedTip.id, StorageScope.APPLICATION, StorageTarget.USER);

		// Record that we've shown a tip this session
		this._tipRequestId = sourceId;
		this._shownTip = selectedTip;

		const tip = this._createTip(selectedTip);
		this._logTipTelemetry(selectedTip.id, 'shown');
		this._trackTipCommandClicks(tip);

		return tip;
	}

	private _selectTipByTier(eligibleTips: readonly ITipDefinition[]): ITipDefinition | undefined {
		const foundationalTips = eligibleTips.filter(tip => tip.tier === ChatTipTier.Foundational);
		if (foundationalTips.length) {
			return this._sortByPriorityAndCatalogOrder(foundationalTips)[0];
		}

		const qolTips = eligibleTips.filter(tip => tip.tier === ChatTipTier.Qol);
		if (!qolTips.length) {
			return undefined;
		}

		const randomIndex = Math.floor(Math.random() * qolTips.length);
		return qolTips[randomIndex];
	}

	navigateToNextTip(): IChatTip | undefined {
		if (!this._contextKeyService) {
			return undefined;
		}
		return this._navigateTip(1, this._contextKeyService);
	}

	navigateToPreviousTip(): IChatTip | undefined {
		if (!this._contextKeyService) {
			return undefined;
		}
		return this._navigateTip(-1, this._contextKeyService);
	}

	getNextEligibleTip(): IChatTip | undefined {
		if (!this._contextKeyService || !this._shownTip) {
			return undefined;
		}

		const contextKeyService = this._contextKeyService;
		this._createSlashCommandsUsageTracker.syncContextKey(contextKeyService);
		const currentTipId = this._shownTip.id;
		const orderedTips = this._getOrderedEligibleTips(contextKeyService, { includeTipId: currentTipId });
		if (!orderedTips.length) {
			return undefined;
		}

		const currentIndex = orderedTips.findIndex(tip => tip.id === currentTipId);
		const candidate = this._getNextTipFromOrderedList(orderedTips, currentIndex, currentTipId);
		if (candidate) {
			// Found the next eligible tip - update state and return it
			this._shownTip = candidate;
			this._tipRequestId = 'welcome';
			this._storageService.store(ChatTipStorageKeys.LastTipId, candidate.id, StorageScope.APPLICATION, StorageTarget.USER);
			const tip = this._createTip(candidate);
			this._logTipTelemetry(candidate.id, 'shown');
			this._trackTipCommandClicks(tip);
			return tip;
		}

		return undefined;
	}

	private _getNextTipFromOrderedList(orderedTips: readonly ITipDefinition[], startIndex: number, currentTipId: string): ITipDefinition | undefined {
		if (!orderedTips.length) {
			return undefined;
		}

		const fallbackIndex = 0;
		const normalizedStartIndex = startIndex === -1 ? fallbackIndex : startIndex;
		for (let i = 1; i <= orderedTips.length; i++) {
			const index = (normalizedStartIndex + i) % orderedTips.length;
			const candidate = orderedTips[index];
			if (candidate.id !== currentTipId) {
				return candidate;
			}
		}

		return undefined;
	}

	hasMultipleTips(): boolean {
		if (this._activeProvidedTip && this._activeTipProvider?.navigateTip) {
			return this._activeTipProvider?.hasMultipleTips?.() ?? false;
		}
		if (!this._contextKeyService) {
			return false;
		}

		this._createSlashCommandsUsageTracker.syncContextKey(this._contextKeyService);
		return this._hasNavigableTip(this._contextKeyService);
	}

	private _navigateTip(direction: 1 | -1, contextKeyService: IContextKeyService): IChatTip | undefined {
		if (this._activeTipProvider?.navigateTip && this._activeProvidedTip) {
			const previousTip = this._activeProvidedTip;
			const tip = this._activeTipProvider.navigateTip?.(direction);
			if (tip) {
				this._logTipTelemetry(previousTip.id, direction === 1 ? 'navigateNext' : 'navigatePrevious');
				this._activeProvidedTip = tip;
				this._logTipTelemetry(tip.id, 'shown');
				this._trackTipCommandClicks(tip);
				this._onDidNavigateTip.fire(tip);
			}
			return tip;
		}
		this._createSlashCommandsUsageTracker.syncContextKey(contextKeyService);
		const previousTip = this._activeProvidedTip ?? this._shownTip;
		if (!previousTip) {
			return undefined;
		}
		const orderedTips = this._getOrderedNavigationTips(contextKeyService);
		if (!orderedTips.length) {
			return undefined;
		}

		const currentIndex = orderedTips.findIndex(tip => tip.id === previousTip.id);
		if (orderedTips.length === 1 && currentIndex !== -1) {
			return undefined;
		}

		const fallbackIndex = direction === 1 ? 0 : orderedTips.length - 1;
		const nextIndex = currentIndex === -1
			? fallbackIndex
			: (currentIndex + direction + orderedTips.length) % orderedTips.length;
		const candidate = orderedTips[nextIndex];
		if (candidate) {
			this._logTipTelemetry(previousTip.id, direction === 1 ? 'navigateNext' : 'navigatePrevious');
			const provided = candidate.kind === 'provider';
			this._isNavigatingTips = true;
			this._activeTipProvider = provided ? candidate.provider : undefined;
			this._activeProvidedTip = provided ? candidate.tip : undefined;
			this._shownTip = provided ? undefined : candidate.definition;
			this._tipRequestId = 'welcome';
			if (!provided) {
				this._storageService.store(ChatTipStorageKeys.LastTipId, candidate.id, StorageScope.APPLICATION, StorageTarget.USER);
			}
			const tip = provided ? candidate.tip : this._createTip(candidate.definition);
			this._logTipTelemetry(candidate.id, 'shown');
			this._trackTipCommandClicks(tip);
			this._onDidNavigateTip.fire(tip);
			return tip;
		}

		return undefined;
	}

	private _hasNavigableTip(contextKeyService: IContextKeyService): boolean {
		const orderedTips = this._getOrderedNavigationTips(contextKeyService);
		if (!orderedTips.length) {
			return false;
		}

		const currentTip = this._activeProvidedTip ?? this._shownTip;
		if (!currentTip) {
			return orderedTips.length > 1;
		}

		if (orderedTips.length > 1) {
			return true;
		}

		return orderedTips[0].id !== currentTip.id;
	}

	private _getOrderedNavigationTips(contextKeyService: IContextKeyService): ChatTipNavigationTarget[] {
		const tips: ChatTipNavigationTarget[] = [];
		for (const provider of this._tipProviders) {
			if (!provider.navigateTip) {
				const tip = provider.provideTip();
				if (tip) {
					tips.push({ kind: 'provider', id: tip.id, tip, provider });
				}
			}
		}
		for (const definition of this._getOrderedEligibleTips(contextKeyService)) {
			tips.push({ kind: 'catalog', id: definition.id, definition });
		}
		return tips;
	}

	private _getOrderedEligibleTips(contextKeyService: IContextKeyService, options?: { excludeShownTip?: boolean; includeTipId?: string }): ITipDefinition[] {
		const dismissedIds = new Set(this._getDismissedTipIds());
		const eligibleTips = TIP_CATALOG.filter(tip => {
			if (options?.includeTipId && tip.id === options.includeTipId) {
				return true;
			}
			if (!this._isNavigable(tip)) {
				return false;
			}
			if (options?.excludeShownTip && this._shownTip && tip.id === this._shownTip.id) {
				return false;
			}
			return !dismissedIds.has(tip.id) && this._isEligible(tip, contextKeyService);
		});

		const foundationalTips = this._sortByPriorityAndCatalogOrder(eligibleTips.filter(tip => tip.tier === ChatTipTier.Foundational));
		const qolTips = this._sortByPriorityAndCatalogOrder(eligibleTips.filter(tip => tip.tier === ChatTipTier.Qol));
		return [...foundationalTips, ...qolTips];
	}

	private _sortByPriorityAndCatalogOrder(tips: readonly ITipDefinition[]): ITipDefinition[] {
		return [...tips].sort((a, b) => {
			const aPriority = a.priority ?? Number.POSITIVE_INFINITY;
			const bPriority = b.priority ?? Number.POSITIVE_INFINITY;
			if (aPriority !== bPriority) {
				return aPriority - bPriority;
			}

			const aCatalogIndex = TIP_CATALOG.findIndex(tip => tip.id === a.id);
			const bCatalogIndex = TIP_CATALOG.findIndex(tip => tip.id === b.id);
			return aCatalogIndex - bCatalogIndex;
		});
	}

	private _isEligible(tip: ITipDefinition, contextKeyService: IContextKeyService): boolean {
		if (tip.copyTreatment !== undefined && !this._resolvedCopyTreatments.has(tip.copyTreatment)) {
			this._logService.debug('#ChatTips: tip is not eligible until its copy treatment is resolved', tip.id, tip.copyTreatment);
			return false;
		}
		if (tip.onlyWhenModelIds?.length) {
			const currentModelId = this._getCurrentChatModelId(contextKeyService);
			const isModelMatch = tip.onlyWhenModelIds.some(modelId => currentModelId === modelId || currentModelId.startsWith(`${modelId}-`));
			if (!isModelMatch) {
				return false;
			}
		}
		if (tip.excludeWhenSettingsChanged?.some(setting => this._isSettingModified(setting))) {
			this._logService.debug('#ChatTips: tip excluded because setting was modified', tip.id, tip.excludeWhenSettingsChanged);
			return false;
		}
		if (tip.when && !contextKeyService.contextMatchesRules(tip.when)) {
			this._logService.debug('#ChatTips: tip is not eligible due to when clause', tip.id, tip.when.serialize());
			return false;
		}
		if (tip.requiresModeNames?.some(modeName => !this._isModeAvailable(modeName, contextKeyService))) {
			this._logService.debug('#ChatTips: tip is not eligible because a required mode is not available', tip.id, tip.requiresModeNames);
			return false;
		}
		if (tip.requiresCommands?.some(commandId => !CommandsRegistry.getCommand(commandId))) {
			this._logService.debug('#ChatTips: tip is not eligible because a required command is not registered', tip.id, tip.requiresCommands);
			return false;
		}
		if (this._tracker.isExcluded(tip)) {
			return false;
		}
		if (tip.id === 'tip.thinkingPhrases' && this._thinkingPhrasesEverModified) {
			this._logService.debug('#ChatTips: tip excluded because thinking phrases setting was previously modified', tip.id);
			return false;
		}
		if (!this._areTipCommandsRegistered(tip)) {
			return false;
		}
		this._logService.debug('#ChatTips: tip is eligible', tip.id);
		return true;
	}

	private _isModeAvailable(modeName: string, contextKeyService: IContextKeyService): boolean {
		const widget = this._chatWidgetService.getAllWidgets().find(widget => widget.scopedContextKeyService === contextKeyService);
		return !!widget?.input.currentChatModesObs.get().findModeByName(modeName);
	}

	private _areTipCommandsRegistered(tip: ITipDefinition): boolean {
		const ctx: ITipBuildContext = { keybindingService: this._keybindingService, experimentalTipMessages: this._experimentalTipMessages };
		const rawMessage = tip.buildMessage(ctx);
		const commandIds = extractCommandIds(rawMessage.value);
		for (const commandId of commandIds) {
			if (!CommandsRegistry.getCommand(commandId)) {
				this._logService.debug('#ChatTips: tip excluded because command is not registered', tip.id, commandId);
				return false;
			}
		}
		return true;
	}

	private _isSettingModified(key: string): boolean {
		const inspected = this._configurationService.inspect(key);
		return inspected.userValue !== undefined
			|| inspected.userLocalValue !== undefined
			|| inspected.userRemoteValue !== undefined
			|| inspected.workspaceValue !== undefined
			|| inspected.workspaceFolderValue !== undefined;
	}

	private _getCurrentChatModelId(contextKeyService: IContextKeyService): string {
		const normalize = (modelId: string | undefined): string => {
			const normalizedModelId = modelId?.toLowerCase() ?? '';
			if (!normalizedModelId) {
				return '';
			}

			if (normalizedModelId.includes('/')) {
				return normalizedModelId.split('/').at(-1) ?? '';
			}

			return normalizedModelId;
		};

		return normalize(getSelectedModelIdentifier(contextKeyService, this._storageService));
	}

	private _isChatLocation(contextKeyService: IContextKeyService): boolean {
		const location = contextKeyService.getContextKeyValue<ChatAgentLocation>(ChatContextKeys.location.key);
		return !location || location === ChatAgentLocation.Chat;
	}

	private _isChatQuotaExceeded(contextKeyService: IContextKeyService): boolean {
		return contextKeyService.getContextKeyValue<boolean>(ChatContextKeys.chatQuotaExceeded.key) === true;
	}

	private _isCopilotEnabled(): boolean {
		const defaultChatAgent = this._productService.defaultChatAgent;
		return !!defaultChatAgent?.chatExtensionId;
	}

	private _fetchExperimentalTipMessages(): void {
		this._assignmentService.getTreatment<string>(ChatTipExperiment.OpenAgentsWindowTip).then(value => {
			if (typeof value === 'string' && value.length > 0) {
				this._experimentalTipMessages.set(ChatTipExperiment.OpenAgentsWindowTip, value);
			}
		});
	}

	private _createTip(tipDef: ITipDefinition): IChatTip {
		// Build the tip message with dynamic keybindings and command labels
		const ctx: ITipBuildContext = { keybindingService: this._keybindingService, experimentalTipMessages: this._experimentalTipMessages };
		const rawMessage = tipDef.buildMessage(ctx);

		// Add "Tip:" prefix once here, avoiding duplication in individual tip definitions
		const prefixedMessage = localize('tipPrefix', "**Tip:** {0}", rawMessage.value);

		// Auto-extract enabled commands from the built message
		const enabledCommands = extractCommandIds(prefixedMessage);

		const markdown = new MarkdownString(prefixedMessage, {
			isTrusted: enabledCommands.length > 0 ? { enabledCommands } : false,
		});
		return {
			id: tipDef.id,
			content: markdown,
			enabledCommands,
		};
	}

	private _logTipTelemetry(tipId: string, action: string, commandId?: string): void {
		this._telemetryService.publicLog2<ChatTipEvent, ChatTipClassification>('chatTip', {
			tipId,
			action,
			commandId,
		});
	}

	private _trackTipCommandClicks(tip: IChatTip): void {
		this._tipCommandListener.clear();

		const enabledCommands = tip.enabledCommands;

		if (!enabledCommands?.length) {
			return;
		}
		const enabledCommandSet = new Set(enabledCommands);
		this._tipCommandListener.value = this._commandService.onDidExecuteCommand(e => {
			const activeProvidedTip = this._activeProvidedTip;
			const activeTipId = activeProvidedTip?.id ?? this._shownTip?.id;
			if (enabledCommandSet.has(e.commandId) && activeTipId === tip.id) {
				this._logTipTelemetry(tip.id, 'commandClicked', e.commandId);
				if (!activeProvidedTip) {
					this.dismissTipForSession();
				}
			}
		});
	}

	private _readApplicationWithProfileFallback(key: string): string | undefined {
		const applicationValue = this._storageService.get(key, StorageScope.APPLICATION);
		if (applicationValue) {
			return applicationValue;
		}

		const profileValue = this._storageService.get(key, StorageScope.PROFILE);
		if (profileValue) {
			this._storageService.store(key, profileValue, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}

		return profileValue;
	}
}
