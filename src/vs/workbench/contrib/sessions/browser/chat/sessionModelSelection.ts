/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { autorun, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ChatInputModelSelectionController, IChatInputModelSelectionRuntime } from '../../../chat/browser/widget/input/chatInputModelSelectionController.js';
import { ChatModelSelectionDiagnostics } from '../../../chat/browser/widget/input/chatModelSelectionDiagnostics.js';
import { getSelectedModelStorageKey, getStoredSelectedModel, storeSelectedModel } from '../../../chat/common/chatSelectedModel.js';
import { ChatAgentLocation, ChatConfiguration } from '../../../chat/common/constants.js';
import { ILanguageModelChatMetadataAndIdentifier, type IModelConfigurationAccess } from '../../../chat/common/languageModels.js';
import { IntendedModelSlot } from '../../../chat/common/model/chatModel.js';
import { getAgentModelPolicyError, resolveAgentModelPreferences } from '../../../chat/common/promptSyntax/languageProviders/promptModelResolver.js';
import { IModelPickerComparison } from '../../../chat/browser/widget/input/modelPicker/modelPickerComparison.js';
import { getDefaultModelPreference, IDefaultModelPreference, IPendingModelSelection, isInConversationModelChoice, ModelSelectionReason, RestoredModelReason } from '../../../chat/common/modelSelection.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ChatModelSource, IChat, ISession, ISessionType, SessionStatus } from '../../../../services/sessions/common/session.js';
import { ISessionsProvider } from '../../common/sessionsProvider.js';
import { ISessionChatSource } from '../../../../services/sessions/browser/sessionHost.js';
import { createModelSelectionState, EMPTY_MODEL_SELECTION_STATE, INormalizedSessionModelPickerOptions, ISessionModelSelectionState, normalizeModelPickerOptions } from './sessionModelPickerState.js';

/** Bounded: a long-lived window binds arbitrarily many chats, and old ones are not worth the memory. */
const CONVERSATION_CACHE_SIZE = 50;
/** Unsent chats are kept apart, so discarded drafts cannot evict committed conversations; few are revisited. */
const DRAFT_CACHE_SIZE = 10;

/**
 * Whether the chat owns this model. An absent source counts as owned, so a model the provider
 * merely failed to account for is not overwritten by `chat.defaultModel`.
 */
function isChatOwnModel(source: ChatModelSource | undefined): boolean {
	return source !== ChatModelSource.CarriedOver;
}

/** How the controller records a model the chat already has. */
export function restoreReasonForSource(source: ChatModelSource | undefined): RestoredModelReason {
	return isChatOwnModel(source)
		? ModelSelectionReason.RestoredChoice
		: ModelSelectionReason.SessionRestore;
}

/** How to report a decision the controller made. The same line, read the other way. */
function sourceForReason(reason: ModelSelectionReason | undefined): ChatModelSource {
	return isInConversationModelChoice(reason) ? ChatModelSource.Chosen : ChatModelSource.CarriedOver;
}

type ModelSelectionRefreshTrigger = 'sessionState' | 'configuration' | 'providers' | 'models';

function legacyModelPickerStorageKey(providerId: string, sessionType: string): string {
	return `sessions.modelPicker.${providerId}.${sessionType}.selectedModelId`;
}

/** Per conversation, not per input, so none of it can be read as another chat's answer. */
class ConversationModelSelection {
	/** The model this conversation is meant to run on, whatever the pool can offer right now. */
	readonly intent = new IntendedModelSlot();
	/** True once driven to a model the pool actually offers; a half-published pool does not count. */
	seeded = false;
}

export const ISessionModelSelection = createDecorator<ISessionModelSelection>('sessionModelSelection');

export interface ISessionModelSelection {
	readonly comparison?: IModelPickerComparison;
	readonly comparisonBusy?: IObservable<boolean>;
	readonly _serviceBrand: undefined;
	readonly state: IObservable<ISessionModelSelectionState>;
	readonly modelConfiguration?: IModelConfigurationAccess;
	getComparisonModels?(): readonly ILanguageModelChatMetadataAndIdentifier[];
	resolveComparisonModel?(modelIdentifier: string): IResolvedSessionComparisonModel | undefined;
	selectModel(modelIdentifier: string, isUserAction?: boolean): boolean;
}

export interface IResolvedSessionComparisonModel {
	readonly sessionType: ISessionType;
	readonly model: ILanguageModelChatMetadataAndIdentifier;
}

/**
 * Model selection for the Agents Window, on top of the shared
 * {@link ChatInputModelSelectionController}. Turns the active session and its provider into the
 * runtime the controller expects, and its decisions back into a provider write and picker state.
 * Precedence lives in the controller, so the two windows cannot drift on it.
 *
 * Mostly translation. What is left here is when a conversation counts as seeded, and when to wait
 * for an unpublished model rather than write a stand-in through to a backend.
 */
export class SessionModelSelection extends Disposable implements ISessionModelSelection {

	declare readonly _serviceBrand: undefined;

	private readonly _state = observableValue<ISessionModelSelectionState>(this, EMPTY_MODEL_SELECTION_STATE);
	readonly state: IObservable<ISessionModelSelectionState> = this._state;
	readonly modelConfiguration: IModelConfigurationAccess | undefined;
	readonly comparison: IModelPickerComparison | undefined;
	readonly comparisonBusy: IObservable<boolean> | undefined;

	private readonly _providerListener = this._register(new MutableDisposable());
	private readonly _modelConfigurationListener = this._register(new MutableDisposable());
	private readonly _onDidChangeModelConfiguration = this._register(new Emitter<readonly string[]>());
	private readonly _onDidSelectModel = this._register(new Emitter<string>());
	/** Fires with the model the user selected ({@link selectModel} as a user action), once it applied it. */
	readonly onDidSelectModel: Event<string> = this._onDidSelectModel.event;
	private _modelConfigurationAccess: IModelConfigurationAccess | undefined;
	private readonly _diagnostics: ChatModelSelectionDiagnostics;
	private readonly _controller: ChatInputModelSelectionController;
	/**
	 * What this input knows about committed conversations. The controller only ever reaches
	 * the bound conversation's record, so one chat's model selection cannot be applied to another.
	 */
	private readonly _conversations = new LRUCache<string, ConversationModelSelection>(CONVERSATION_CACHE_SIZE);
	/** The same, for unsent chats until they leave Untitled. */
	private readonly _draftConversations = new LRUCache<string, ConversationModelSelection>(DRAFT_CACHE_SIZE);
	private _boundConversation: ConversationModelSelection | undefined;
	private readonly _unboundConversation = new ConversationModelSelection();

	private _activeSession: ISession | undefined;
	/** The chat of {@link _activeSession} whose model this selects: the source's chat, not necessarily the session's active one. */
	private _activeChat: IChat | undefined;
	private _activeProvider: ISessionsProvider | undefined;
	private _listenedProvider: ISessionsProvider | undefined;
	private _models: readonly ILanguageModelChatMetadataAndIdentifier[] = [];
	private _agentModelPreferences: ISessionModelSelectionState['agentModelPreferences'];
	private _modelTarget: string | undefined;
	private _boundSessionKey: string | undefined;
	private _boundConversationKey: string | undefined;
	/** Read from the chat, not the session: session status aggregates across peer chats. */
	private _chatIsEmpty = false;
	/** The conversation's own model is unknown but presumed to exist: show a selection, never write it. */
	private _displayOnly = false;

	constructor(
		private readonly _source: ISessionChatSource,
		options: {
			readonly modelConfiguration?: boolean;
			readonly fallbackModelConfiguration?: IModelConfigurationAccess;
			readonly comparison?: IModelPickerComparison;
			readonly comparisonBusy?: IObservable<boolean>;
		},
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IStorageService private readonly _storageService: IStorageService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService logService: ILogService,
		@IManagedSettingsService private readonly _managedSettingsService: IManagedSettingsService,
	) {
		super();
		this.comparison = options.comparison;
		this.comparisonBusy = options.comparisonBusy;
		const configurationAccess = () => this._modelConfigurationAccess ?? options.fallbackModelConfiguration;
		this.modelConfiguration = options.modelConfiguration ? {
			getModelConfiguration: modelId => configurationAccess()?.getModelConfiguration(modelId),
			getModelConfigurationSchema: modelId => configurationAccess()?.getModelConfigurationSchema?.(modelId),
			setModelConfiguration: async (modelId, values) => {
				await configurationAccess()?.setModelConfiguration(modelId, values);
			},
			getModelConfigurationActions: modelId => configurationAccess()?.getModelConfigurationActions(modelId) ?? [],
			onDidChange: this._onDidChangeModelConfiguration.event,
		} : undefined;
		this._diagnostics = new ChatModelSelectionDiagnostics(logService, this._storageService, () => {
			const session = this._source.session.get();
			return {
				surface: 'sessions',
				location: ChatAgentLocation.Chat,
				modelTarget: this._modelTarget,
				sessionKey: session?.sessionId,
				conversationKey: this._source.chat.get()?.resource.toString(),
				metadata: {
					providerId: session?.providerId,
					sessionType: session?.sessionType,
					sessionId: session?.sessionId,
				},
			};
		});
		this._controller = this._register(new ChatInputModelSelectionController(this._createRuntime(), this._diagnostics));
		this._register(autorun(reader => {
			const session = this._source.session.read(reader);
			session?.status.read(reader);
			const chat = this._source.chat.read(reader);
			chat?.modelId.read(reader);
			chat?.status.read(reader);
			// Where the model came from is what decides whether it outranks `chat.defaultModel`.
			chat?.modelSource.read(reader);
			chat?.mode.read(reader);
			this._refresh('sessionState', session, chat);
		}));
		this._register(this._configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatConfiguration.DefaultModel)) {
				// A policy is removed after managed settings report the organization's new default mode.
				this._controller.releaseSupersededConfiguredDefault();
				this._refresh('configuration');
			}
		}));
		// Unless the organization's model is enforced, it arrives through managed settings rather
		// than `chat.defaultModel`.
		this._register(this._managedSettingsService.onDidChangeManagedSettings(() => {
			this._controller.releaseSupersededConfiguredDefault();
			this._refresh('configuration');
		}));
		this._register(this._sessionsProvidersService.onDidChangeProviders(() => this._refresh('providers')));
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(event => {
			this._diagnostics.logStorageChange(event, this._state.get().currentModel?.identifier);
		}));
	}

	selectModel(modelIdentifier: string, isUserAction = true): boolean {
		const session = this._source.session.get();
		const chat = this._source.chat.get();
		const provider = session ? this._sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
		if (!session || !chat || !provider) {
			this._diagnostics.report('selection-rejected', {
				requestedModel: modelIdentifier,
				reason: !session || !chat ? 'noSession' : 'noProvider',
			}, 'info');
			return false;
		}

		// Fresh snapshot: the pool the picker rendered from may already be stale.
		const snapshot = provider.getModelsSnapshot(session.sessionId, undefined, chat.resource);
		this._modelTarget = snapshot.modelTarget;
		this._models = snapshot.models;
		const model = snapshot.models.find(model => model.identifier === modelIdentifier);
		if (!model) {
			this._diagnostics.report('selection-rejected', {
				requestedModel: modelIdentifier,
				reason: 'modelUnavailable',
				availableModels: snapshot.models.map(model => model.identifier).join(','),
			}, 'info');
			return false;
		}

		const options = normalizeModelPickerOptions(provider.getModelPickerOptions(session.sessionId, chat.resource));
		const providerModelBefore = chat.modelId.get();
		const storageKey = getSelectedModelStorageKey(ChatAgentLocation.Chat, snapshot.modelTarget);
		const conversation = this._conversation();
		try {
			if (isUserAction) {
				this._controller.applySelection(model, () => {
					provider.setModel(session.sessionId, chat.resource, model.identifier, ChatModelSource.Chosen);
					if (this._controller.currentModel.get()?.identifier === model.identifier) {
						storeSelectedModel(this._storageService, ChatAgentLocation.Chat, snapshot.modelTarget, model.identifier);
					}
				}, true, true);
			} else {
				this._controller.applyProgrammaticSelection(model);
				storeSelectedModel(this._storageService, ChatAgentLocation.Chat, snapshot.modelTarget, model.identifier);
			}
		} catch (error) {
			this._diagnostics.report('provider-selection-failed', {
				requestedModel: modelIdentifier,
				providerModelBefore,
				providerModelAfter: chat.modelId.get(),
				storedModelAfter: this._storageService.get(storageKey, StorageScope.PROFILE),
				error: String(error),
			}, 'error');
			throw error;
		}
		conversation.seeded = true;
		this._publish(options, undefined);
		this._diagnostics.report('provider-selection-applied', {
			requestedModel: modelIdentifier,
			providerModelBefore,
			providerModelAfter: chat.modelId.get(),
			storedModelAfter: this._storageService.get(storageKey, StorageScope.PROFILE),
		}, 'info');
		if (isUserAction) {
			this._onDidSelectModel.fire(model.identifier);
		}
		return true;
	}

	getComparisonModels(): readonly ILanguageModelChatMetadataAndIdentifier[] {
		const models = this._getComparisonModels();
		return models.length > 0 ? models.map(entry => entry.presentation) : this._models;
	}

	resolveComparisonModel(modelIdentifier: string): IResolvedSessionComparisonModel | undefined {
		const session = this._activeSession;
		const provider = this._activeProvider;
		const workspace = session?.workspace.get();
		if (!session || !provider || !provider.getModelsSnapshotForCreation) {
			return undefined;
		}
		const entry = this._getComparisonModels().find(entry => entry.presentation.identifier === modelIdentifier);
		if (!entry) {
			return undefined;
		}
		const resolution = provider.getModelsSnapshotForCreation(workspace?.uri, entry.sessionType.id, entry.model.identifier).desiredModelResolution;
		return resolution.kind === 'available' ? { sessionType: entry.sessionType, model: resolution.model } : undefined;
	}

	private _getComparisonModels(): readonly {
		readonly presentation: ILanguageModelChatMetadataAndIdentifier;
		readonly sessionType: ISessionType;
		readonly model: ILanguageModelChatMetadataAndIdentifier;
	}[] {
		const session = this._activeSession;
		const provider = this._activeProvider;
		const workspace = session?.workspace.get();
		if (!session || !provider || !provider.getModelsSnapshotForCreation || !workspace && !session.isQuickChat?.get()) {
			return [];
		}
		const models = new Map<string, {
			readonly presentation: ILanguageModelChatMetadataAndIdentifier;
			readonly sessionType: ISessionType;
			readonly model: ILanguageModelChatMetadataAndIdentifier;
		}>();
		const preferences = this.state.get().agentModelPreferences;
		for (const sessionType of workspace ? provider.getSessionTypes(workspace.uri) : provider.sessionTypes) {
			const available = provider.getModelsSnapshotForCreation(workspace?.uri, sessionType.id).models;
			const allowed = preferences?.required ? resolveAgentModelPreferences(preferences.models, available) : available;
			for (const model of allowed) {
				models.set(model.identifier, {
					presentation: {
						...model,
						metadata: {
							...model.metadata,
							// Only BYOK models keep upstream provider tabs; other models compare execution harnesses.
							modelGroup: (model.metadata.isBYOK || model.metadata.byokModelIdentifier ? model.metadata.modelGroup : undefined) ?? { id: sessionType.id },
						},
					},
					sessionType,
					model,
				});
			}
		}
		return [...models.values()];
	}

	private _createRuntime(): IChatInputModelSelectionRuntime {
		return {
			// The pool's target, not the session type: it is what the provider scopes models by.
			getCurrentSessionType: () => this._modelTarget,
			isEmpty: () => this._chatIsEmpty,
			getModels: () => [...this._models],
			getAllModels: () => [...this._models],
			getConfiguredModelValue: () => this._getDefaultModelPreference().configured,
			getPersonalDefaultModelValue: () => this._getDefaultModelPreference().personal,
			getOrganizationFallbackModelValue: () => this._getDefaultModelPreference().organizationFallback,
			// A session runs whatever its provider published: no mode, nowhere else to show it.
			isModelSupportedHere: () => true,
			getDeclaredDefaultModel: models => models.find(model => model.metadata.isDefaultForLocation[ChatAgentLocation.Chat]),
			getBoundConversationKey: () => this._boundConversationKey,
			getIntentHolder: () => this._conversation().intent,
			applyModel: model => this._pushModelToProvider(model),
			isModelAbsenceConclusive: modelId => {
				const session = this._activeSession;
				const chat = this._activeChat;
				return !!session && !!chat && this._activeProvider?.getModelsSnapshot(session.sessionId, modelId, chat.resource).desiredModelResolution.kind === 'unavailable';
			},
			// The provider owns Automation model preferences; the controller only selects the model.
		};
	}

	/** Where a new conversation's default model comes from; see {@link getDefaultModelPreference}. */
	private _getDefaultModelPreference(): IDefaultModelPreference {
		return getDefaultModelPreference(this._configurationService, this._managedSettingsService.getManagedSettings());
	}

	/** Unreachable while another chat is bound, so one chat's selection cannot reach another. */
	private _conversation(): ConversationModelSelection {
		return this._boundConversation ?? this._unboundConversation;
	}

	/** Keyed by resource, not chat object: providers republish a chat under the same resource. */
	private _bindConversation(conversationKey: string, chatIsEmpty: boolean): void {
		this._chatIsEmpty = chatIsEmpty;
		const draft = this._draftConversations.get(conversationKey);
		if (chatIsEmpty) {
			this._boundConversation = draft ?? new ConversationModelSelection();
			this._draftConversations.set(conversationKey, this._boundConversation);
		} else {
			// A sent draft that keeps its resource hands its record over to the committed cache.
			this._draftConversations.delete(conversationKey);
			this._boundConversation = draft ?? this._conversations.get(conversationKey) ?? new ConversationModelSelection();
			this._conversations.set(conversationKey, this._boundConversation);
		}
	}

	private _refresh(trigger: ModelSelectionRefreshTrigger, session: ISession | undefined = this._source.session.get(), chat: IChat | undefined = this._source.chat.get()): void {
		const provider = session ? this._sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
		this._setProvider(provider);
		this._activeSession = session;
		this._activeChat = chat;
		this._activeProvider = provider;
		const modelConfiguration = this.modelConfiguration && session ? provider?.getAutomationModelConfiguration?.(session.sessionId) : undefined;
		if (modelConfiguration !== this._modelConfigurationAccess) {
			this._modelConfigurationAccess = modelConfiguration;
			this._modelConfigurationListener.value = modelConfiguration?.onDidChange?.(modelIds => this._onDidChangeModelConfiguration.fire(modelIds));
			const displayedModelId = this._state.get().currentModel?.identifier;
			if (displayedModelId) {
				// A new draft may use the same model with different preferences.
				this._onDidChangeModelConfiguration.fire([displayedModelId]);
			}
		}

		if (!session || !chat || !provider) {
			this._boundSessionKey = undefined;
			this._boundConversationKey = undefined;
			this._boundConversation = undefined;
			this._chatIsEmpty = false;
			this._displayOnly = false;
			// Nothing to clear: each conversation's state lives in its own record.
			this._models = [];
			this._agentModelPreferences = undefined;
			this._modelTarget = undefined;
			this._state.set(EMPTY_MODEL_SELECTION_STATE, undefined);
			return;
		}

		const conversationKey = chat.resource.toString();
		// Scoped to the source's chat: peer chats in one session each keep their own model.
		const chatModelId = chat.modelId.get();
		// A model the provider cannot account for is read as the chat's own.
		const chatModelSource = chatModelId ? (chat.modelSource.get() ?? ChatModelSource.Chosen) : undefined;
		// Undefined only when the chat has no model, which is the one case with no authority at all.
		const chatModelReason = chatModelSource === undefined ? undefined : restoreReasonForSource(chatModelSource);
		const baseSnapshot = provider.getModelsSnapshot(session.sessionId, chatModelId, chat.resource);
		const remembered = this._getRememberedModel(session, baseSnapshot.modelTarget);

		const rebound = session.sessionId !== this._boundSessionKey || conversationKey !== this._boundConversationKey;
		// A chat's own model always outranks the remembered preference, which only seeds a chat
		// that has yet to run on anything. Reading it per chat is what keeps one chat's choice out
		// of another's: the incoming chat brings its own model with it.
		const desiredModelId = chatModelId ?? remembered;
		const snapshot = desiredModelId === chatModelId ? baseSnapshot : provider.getModelsSnapshot(session.sessionId, desiredModelId, chat.resource);

		this._models = snapshot.models;
		this._agentModelPreferences = snapshot.agentModelPreferences;
		this._modelTarget = snapshot.modelTarget;
		const options = normalizeModelPickerOptions(provider.getModelPickerOptions(session.sessionId, chat.resource));
		// The provider resolves the desired model: a host republishes it under its own identifier,
		// so matching the raw one would miss it.
		const resolvedDesiredModel = snapshot.desiredModelResolution.kind === 'available'
			? snapshot.desiredModelResolution.model
			: undefined;

		// Bind first, so whatever the controller intends is recorded against this conversation.
		this._boundSessionKey = session.sessionId;
		this._boundConversationKey = conversationKey;
		this._bindConversation(conversationKey, chat.status.get() === SessionStatus.Untitled);
		// A conversation that has run has a model of its own, even if the provider has not said what
		// it is. Show a stand-in, never write one: the write would change what it runs on.
		this._displayOnly = !chatModelId && !this._chatIsEmpty;
		if (rebound) {
			// Unconditional: what spoke for the previous conversation must not outlive it.
			this._controller.beginConversationSwitch();
		}

		const hasManagedFallback = this._models.some(model => model.metadata.managedModelDefaults?.model);
		if (this.modelConfiguration && chatModelId && snapshot.desiredModelResolution.kind === 'unavailable'
			&& (this._chatIsEmpty || !hasManagedFallback)) {
			// An unavailable saved model must not lose its preferences merely by opening its Automation.
			this._conversation().seeded = false;
			this._publish(options, { reference: chatModelId });
			return;
		}

		// Only a conversation that could be written to has anything to wait for. A display-only one
		// writes nothing either way (see `_pushModelToProvider`), so waiting would blank its picker
		// and block its composer to prevent a write that was never going to happen.
		if (snapshot.desiredModelResolution.kind === 'pending'
			&& !this._displayOnly
			&& !this._controller.configuredDefaultToSeed(chatModelReason)) {
			// Wait rather than push a stand-in through to the backend; re-seed once the pool settles.
			this._conversation().seeded = false;
			this._diagnostics.report('await-desired-model', {
				trigger,
				desiredModel: snapshot.desiredModelResolution.identifier,
				availableModels: snapshot.models.map(model => model.identifier).join(','),
			}, 'info');
			this._publish(options, { reference: snapshot.desiredModelResolution.identifier });
			return;
		}

		try {
			this._drive(rebound, chatModelId, chatModelSource, remembered, resolvedDesiredModel, conversationKey);
		} catch (error) {
			// The provider refused the write. Retry on the next refresh, and show what it actually has.
			this._conversation().seeded = false;
			this._publish(options, undefined, this._models.find(model => model.identifier === chat.modelId.get()));
			return;
		}
		this._publish(options, undefined);
	}

	/**
	 * Hands the session's state to the controller through the same entry points Workbench chat
	 * uses: seed a newly bound conversation, follow the conversation's own model when it changes
	 * underneath us, and reconcile against the pool that was just published.
	 */
	private _drive(
		rebound: boolean,
		chatModelId: string | undefined,
		chatModelSource: ChatModelSource | undefined,
		rememberedModelId: string | undefined,
		resolvedDesiredModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		conversationKey: string,
	): void {
		// The provider's answer for whatever was asked about: the chat's model, else the preference.
		const chatModel = chatModelId
			? (resolvedDesiredModel ?? this._models.find(model => model.identifier === chatModelId))
			: undefined;
		const rememberedId = chatModelId ? rememberedModelId : (resolvedDesiredModel?.identifier ?? rememberedModelId);
		const conversation = this._conversation();
		if (rebound || !conversation.seeded) {
			// Set first: a provider echo can synchronously re-enter here, and must see seeding started.
			conversation.seeded = true;
			if (chatModel) {
				// A model the chat already runs on outranks `chat.defaultModel`.
				this._claimChatModel(chatModel, chatModelSource, conversationKey);
			} else if (chatModelId && !this._chatIsEmpty && this._models.some(model => model.metadata.managedModelDefaults?.model)) {
				this._controller.selectDefault();
			} else {
				this._controller.initialize(rememberedId);
			}
			// Only counts once the pool actually offers what was selected.
			conversation.seeded = this._isShowingSelectableModel();
		} else if (chatModel && this._conversationSelectionChanged(chatModel, chatModelSource)) {
			// It moved without this input asking, so adopt it. A peer promoting our automatic pick to
			// their own choice counts, even on the same model.
			this._claimChatModel(chatModel, chatModelSource, conversationKey);
		}
		this._controller.reconcileModelListChange(this._models);
		conversation.seeded ||= this._isShowingSelectableModel();
	}

	/** Whether the controller is on a model this session's pool actually offers. */
	private _isShowingSelectableModel(): boolean {
		const current = this._controller.currentModel.get();
		return !!current && this._models.some(model => model.identifier === current.identifier);
	}

	/**
	 * Whether the chat's model, or whether it counts as the chat's own, differs from what we hold.
	 * Our own echo matches on both, since the source came from the reason we still hold.
	 */
	private _conversationSelectionChanged(
		chatModel: ILanguageModelChatMetadataAndIdentifier,
		source: ChatModelSource | undefined,
	): boolean {
		return chatModel.identifier !== this._controller.currentModel.get()?.identifier
			|| isChatOwnModel(source) !== isInConversationModelChoice(this._controller.selectionReason);
	}

	/** Adopts the model the chat is on, telling the controller whether it counts as a choice. */
	private _claimChatModel(
		chatModel: ILanguageModelChatMetadataAndIdentifier,
		source: ChatModelSource | undefined,
		conversationKey: string,
	): void {
		this._controller.syncFromConversationState(
			chatModel,
			undefined,
			this._modelTarget,
			conversationKey,
			false,
			restoreReasonForSource(source),
		);
	}

	private _pushModelToProvider(model: ILanguageModelChatMetadataAndIdentifier): void {
		const session = this._activeSession;
		const chat = this._activeChat;
		const provider = this._activeProvider;
		if (!session || !chat || !provider) {
			return;
		}
		if (this._displayOnly) {
			this._diagnostics.report('provider-write-withheld', {
				model: model.identifier,
				reason: this._controller.selectionReason,
			}, 'info');
			return;
		}
		const providerModelBefore = chat.modelId.get();
		if (providerModelBefore === model.identifier) {
			// Already what it runs on. Re-pushing round-trips a no-op, and claiming it would mask a
			// choice made elsewhere.
			return;
		}
		// The controller records the reason before handing over, so this is the reason for this write.
		const source = sourceForReason(this._controller.selectionReason);
		try {
			provider.setModel(session.sessionId, chat.resource, model.identifier, source);
		} catch (error) {
			this._diagnostics.report('provider-automatic-selection-failed', {
				model: model.identifier,
				reason: this._controller.selectionReason,
				providerModelBefore,
				providerModelAfter: chat.modelId.get(),
				error: String(error),
			}, 'error');
			throw error;
		}
		this._diagnostics.report('provider-automatic-selection-applied', {
			model: model.identifier,
			reason: this._controller.selectionReason,
			providerModelBefore,
			providerModelAfter: chat.modelId.get(),
		}, 'info');
	}

	private _publish(
		options: INormalizedSessionModelPickerOptions,
		pendingSelection: IPendingModelSelection | undefined,
		currentModel = this._controller.currentModel.get(),
	): void {
		const state = createModelSelectionState(this._models, options, currentModel, pendingSelection);
		const preferences = this._agentModelPreferences;
		this._state.set({ ...state, agentModelPreferences: preferences, agentModelPolicyError: getAgentModelPolicyError(preferences, currentModel?.identifier, this._models) }, undefined);
	}

	/** The remembered preference, migrating the legacy key forward the first time it is seen. */
	private _getRememberedModel(session: ISession, modelTarget: string | undefined): string | undefined {
		const storedSelection = getStoredSelectedModel(this._storageService, ChatAgentLocation.Chat, modelTarget);
		if (storedSelection) {
			return storedSelection;
		}

		const legacyStorageKey = legacyModelPickerStorageKey(session.providerId, session.sessionType);
		const legacyIdentifier = this._storageService.get(legacyStorageKey, StorageScope.PROFILE);
		if (legacyIdentifier) {
			storeSelectedModel(this._storageService, ChatAgentLocation.Chat, modelTarget, legacyIdentifier);
			this._diagnostics.report('legacy-selection-migrated', {
				legacyStorageKey,
				model: legacyIdentifier,
			}, 'info');
			return legacyIdentifier;
		}
		return undefined;
	}

	private _setProvider(provider: ISessionsProvider | undefined): void {
		if (this._listenedProvider === provider) {
			return;
		}
		this._listenedProvider = provider;
		this._providerListener.value = provider?.onDidChangeModels(() => this._refresh('models'));
	}
}
