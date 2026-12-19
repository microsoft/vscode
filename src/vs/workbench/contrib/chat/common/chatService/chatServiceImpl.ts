/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceCancellationError, raceTimeout } from '../../../../../base/common/async.js';
import { affectsAgentHostProviderPreference, isLocalAgentHostProviderDisabledByPolicy } from '../../../../../platform/agentHost/common/agentService.js';
import { IChatSessionHistoryStatus } from '../../../../../platform/chat/common/chatSessionHistory.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { IStringDictionary } from '../../../../../base/common/collections.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { BugIndicatingError, CancellationError, ErrorNoTelemetry, isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { Disposable, DisposableResourceMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { revive } from '../../../../../base/common/marshalling.js';
import { equals } from '../../../../../base/common/objects.js';
import { autorun, derived, IObservable, ISettableObservable, observableFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { OffsetRange } from '../../../../../editor/common/core/ranges/offsetRange.js';
import { PositionOffsetTransformer } from '../../../../../editor/common/core/text/positionToOffset.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { Progress } from '../../../../../platform/progress/common/progress.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { isVirtualWorkspace } from '../../../../../platform/workspace/common/virtualWorkspace.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { requiresCopilotAgentHost, IManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IAccountPolicyGateService, whenAccountPolicySettled } from '../../../../services/policies/common/accountPolicyService.js';
import { IChatDebugService } from '../chatDebugService.js';
import { IMcpService } from '../../../mcp/common/mcpTypes.js';
import { awaitStatsForSession } from '../chat.js';
import { IChatOpenDiagnosticsService } from '../chatOpenDiagnosticsService.js';
import { ChatPerfMark, clearChatMarks, markChat } from '../chatPerf.js';
import { CloudSandboxSessionTrace } from '../cloudSandboxSessionTrace.js';
import { IChatAgentAttachmentCapabilities, IChatAgentCommand, IChatAgentData, IChatAgentHistoryEntry, IChatAgentRequest, IChatAgentResult, IChatAgentService } from '../participants/chatAgents.js';
import { ChatModel, ChatRequestModel, ChatRequestRemovalReason, IChatModel, IChatModelInputState, IChatPendingRequest, IChatRequestModel, IChatRequestVariableData, IChatResponseModel, IExportableChatData, ISerializableChatData, ISerializableChatDataIn, ISerializableChatsData, ISerializedChatDataReference, normalizeSerializableChatData, toChatHistoryContent, updateRanges, ISerializableChatModelInputState, logChangesToStateModel } from '../model/chatModel.js';
import { ChatModelStore, IStartSessionProps } from '../model/chatModelStore.js';
import { chatAgentLeader, ChatRequestAgentPart, ChatRequestAgentSubcommandPart, ChatRequestSlashCommandPart, ChatRequestTextPart, chatSubcommandLeader, getPromptText, IParsedChatRequest } from '../requestParser/chatParserTypes.js';
import { ChatRequestParser } from '../requestParser/chatRequestParser.js';
import { ChatMcpServersStarting, ChatPendingRequestChangeClassification, ChatPendingRequestChangeEvent, ChatPendingRequestChangeEventName, ChatRequestQueueKind, ChatSendResult, ChatSendResultQueued, ChatSendResultSent, ChatStopCancellationNoopClassification, ChatStopCancellationNoopEvent, ChatStopCancellationNoopEventName, IChatCompleteResponse, IChatDetail, IChatFollowup, IChatInFlightRequest, IChatModelReference, IChatProgress, IChatQuestionAnswers, IChatRequestAcceptedEvent, IChatRequestSubmittedEvent, IChatSendRequestOptions, IChatSendRequestResponseState, IChatService, IChatSessionStartOptions, IChatUserActionEvent, IRemotePendingRequest, ResponseModelState } from './chatService.js';
import { ChatRequestTelemetry, ChatServiceTelemetry, getChatSessionTelemetryIds } from './chatServiceTelemetry.js';
import { IRemoteChatHistoryScheduler, IRemoteChatSessionRestoreOptions, IRemoteChatSessionRestoreResult, RemoteChatSessionRestorer } from './remoteChatSessionRestorer.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isCopilotAgentHostProvider } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { IChatSession, IChatSessionDraftState, IChatSessionsService, IChatSessionServerRequest, isAgentHostTarget, isTerminalCommandPrompt, localChatSessionType } from '../chatSessionsService.js';
import { ChatSessionStore, IChatSessionEntryMetadata } from '../model/chatSessionStore.js';
import { IChatSlashCommandService } from '../participants/chatSlashCommands.js';
import { IChatTransferService } from '../model/chatTransferService.js';
import { chatSessionResourceToId, getChatSessionType, isUntitledChatSession, LocalChatSessionUri } from '../model/chatUri.js';
import { ChatRequestVariableSet, IChatRequestVariableEntry, isAgentHostCompletionVariableEntry, isExplicitFileOrImageVariableEntry, isPromptTextVariableEntry } from '../attachments/chatVariableEntries.js';
import { IDynamicVariable } from '../attachments/chatVariables.js';
import { ChatAgentLocation, SessionTypeSelectionReason, ChatConfiguration, ChatModeKind, CONTINUE_AGENT_HOST_CHAT_IN_COPILOT_ACTION_ID, getCopilotHarnessIntroductionMode, isLocalChatSessionSubjectToManagedPolicy, managedPolicyRequiresAgentHostMessage } from '../constants.js';
import { ChatMessageRole, IChatMessage, ILanguageModelsService } from '../languageModels.js';
import { IIntendedModelSelection, ModelSelectionReason } from '../modelSelection.js';
import { ILanguageModelToolsService, ToolAndToolSetEnablementMap } from '../tools/languageModelToolsService.js';
import { ChatSessionOperationLog } from '../model/chatSessionOperationLog.js';
import { IPromptsService } from '../promptSyntax/service/promptsService.js';
import { getAgentModelPolicyError } from '../promptSyntax/languageProviders/promptModelResolver.js';
import { AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING, TROUBLESHOOT_COMMAND_NAME, TROUBLESHOOT_SKILL_PATH, COPILOT_SKILL_URI_SCHEME } from '../promptSyntax/promptTypes.js';
import { ChatRequestHooks, mergeHooks } from '../promptSyntax/hookSchema.js';
import { ComputeAutomaticInstructions } from '../promptSyntax/computeAutomaticInstructions.js';
import { findLast } from '../../../../../base/common/arraysFind.js';
import { ChatMode } from '../chatModes.js';

const serializedChatKey = 'interactive.sessions';

interface IRemoteSessionLoad {
	readonly cancellation: CancellationTokenSource;
	readonly promise: Promise<IChatModelReference | undefined>;
	internalReference?: IChatModelReference;
	activeConsumers: number;
	settled: boolean;
}

/** Input state of a restored remote session that is applied and logged once its model is published. */
interface IRemoteSessionInputRestore {
	readonly modelId: string | undefined;
	readonly modelConfiguration: IStringDictionary<unknown> | undefined;
	readonly agentUri: URI | undefined;
	readonly historySelectedModel: string | undefined;
	readonly storedInputState: ISerializableChatModelInputState | undefined;
	readonly hasInitialData: boolean;
}

type RemoteHistoryPromptParser = IRemoteChatSessionRestoreOptions['parsePrompt'];

/**
 * True when the user has typed text or attached non-trivial context to the input
 * but not yet sent it. Used to decide whether an external session needs metadata
 * persisted on dispose so the draft survives switching sessions.
 */
function hasDraftInput(model: ChatModel): boolean {
	const state = model.inputModel.state.get();
	if (!state) {
		return false;
	}
	if (state.inputText.trim().length > 0) {
		return true;
	}
	return state.attachments.length > 0;
}

class CancellableRequest implements IDisposable {
	private readonly _yieldRequested: ISettableObservable<boolean> = observableValue(this, false);

	get yieldRequested(): IObservable<boolean> {
		return this._yieldRequested;
	}


	constructor(
		public readonly cancellationTokenSource: CancellationTokenSource,
		public requestId: string | undefined,
		public readonly responseCompletePromise: Promise<void> | undefined,
		public sendOptions: IChatSendRequestOptions | undefined,
		@ILanguageModelToolsService private readonly toolsService: ILanguageModelToolsService
	) { }

	dispose() {
		if (this.requestId) {
			this.toolsService.cancelToolCallsForRequest(this.requestId);
		}
		this.cancellationTokenSource.dispose();
	}

	cancel() {
		if (this.requestId) {
			this.toolsService.cancelToolCallsForRequest(this.requestId);
		}

		this.cancellationTokenSource.cancel();
	}

	setYieldRequested(): void {
		this._yieldRequested.set(true, undefined);
	}

	resetYieldRequested(): void {
		this._yieldRequested.set(false, undefined);
	}
}

const EMPTY_TOOL_ENABLEMENT_MAP: ToolAndToolSetEnablementMap = ToolAndToolSetEnablementMap.fromEntries([]);

function getAgentHostCompletionReferences(text: string, variables: readonly IChatRequestVariableEntry[] = []): readonly IDynamicVariable[] {
	const positions = new PositionOffsetTransformer(text);
	return variables.flatMap(variable => {
		const range = variable.range;
		if (!isAgentHostCompletionVariableEntry(variable) || !range || !Number.isInteger(range.start) || !Number.isInteger(range.endExclusive) || range.start < 0 || range.start >= range.endExclusive || range.endExclusive > text.length) {
			return [];
		}
		const editorRange = positions.getRange(new OffsetRange(range.start, range.endExclusive));
		if (editorRange.startLineNumber !== editorRange.endLineNumber) {
			return [];
		}
		return [{
			id: variable.id,
			range: editorRange,
			data: variable.value,
			fullName: variable.fullName ?? variable.name,
			_meta: variable._meta,
		}];
	});
}

/**
 * Preserve the picker state from `stateToApply`, only recovering a custom agent mode from
 * `savedState` when the applied state fell back to the default Agent.
 *
 * `stateToApply` is the input state about to be applied to the session being restored (an
 * agent-host transferred draft, or the saved draft as a fallback). Its `selectedModel` is the
 * authoritative model selection.
 * `savedState` is only used for `mode`: prefer its custom agent over the plain default Agent, but
 * never override a different explicit mode already present in `stateToApply`.
 */
export function backfillRestoredPickerState(
	stateToApply: ISerializableChatModelInputState | undefined,
	savedState: ISerializableChatModelInputState | undefined,
	defaultAgentModeId: string,
): ISerializableChatModelInputState | undefined {
	if (!stateToApply || !savedState) {
		return stateToApply;
	}
	const mode = (stateToApply.mode.id === defaultAgentModeId && savedState.mode.id !== defaultAgentModeId)
		? savedState.mode
		: stateToApply.mode;
	if (mode === stateToApply.mode) {
		return stateToApply;
	}
	return { ...stateToApply, mode };
}

/**
 * Recover the selected model on a transferred input state when it was dropped during a cold
 * handoff.
 *
 * At cold restore an agent-host transferred draft can arrive without its `selectedModel` (the live
 * model list is not loaded yet, so the model resolved to `undefined`). Fall back to the model
 * derived from the session's request history so the picker restores the last-used model instead of
 * Auto. The history-derived model carries full metadata (including `targetChatSessionType`), so the
 * input part can wait for the model pool and apply it once it loads. An explicit model already
 * present on `transferredState` is never overridden.
 */
export function backfillTransferredModel(
	transferredState: ISerializableChatModelInputState | undefined,
	historyModel: ISerializableChatModelInputState['selectedModel'],
): ISerializableChatModelInputState | undefined {
	if (!transferredState || transferredState.selectedModel || !historyModel) {
		return transferredState;
	}
	return { ...transferredState, selectedModel: historyModel };
}

/** A restored model the input reclaims once its metadata publishes, with the configuration to restore it with. */
function restoredIntendedModel(modelId: string, configuration: IStringDictionary<unknown> | undefined): IIntendedModelSelection {
	return { modelId, reason: ModelSelectionReason.SessionRestore, ...(configuration ? { configuration } : {}) };
}

/**
 * Carry a draft's intended model onto the session it materialized into when that session has a
 * different type. Session types that own a model pool key their identifiers by the type, so a
 * selection keyed by the draft type is re-keyed to the real type and reclaimed once that pool
 * publishes it; the draft's metadata is dropped since it described the other pool's entry.
 */
export function rekeyIntendedModel(intended: IIntendedModelSelection | undefined, draftSessionType: string, realSessionType: string): IIntendedModelSelection | undefined {
	const prefix = `${draftSessionType}:`;
	if (!intended || draftSessionType === realSessionType || !intended.modelId.startsWith(prefix)) {
		return intended;
	}
	return { ...intended, modelId: `${realSessionType}:${intended.modelId.substring(prefix.length)}`, model: undefined };
}

export class ChatService extends Disposable implements IChatService {
	declare _serviceBrand: undefined;

	private readonly _sessionModels: ChatModelStore;
	private readonly _pendingRequests = this._register(new DisposableResourceMap<CancellableRequest>());
	private readonly _queuedRequestDeferreds = new Map<string, DeferredPromise<ChatSendResult>>();
	/** Pending requests that are synthetic streamed-turn trackers (not real in-flight requests). */
	private readonly _syntheticPendingRequests = new WeakSet<CancellableRequest>();

	/**
	 * In-flight untitled→real materializations, keyed by the original untitled
	 * chat session resource. A first send to an untitled contributed session
	 * stores the promise that resolves to the newly minted real resource (or
	 * `undefined` on failure). A concurrent second send for the same untitled
	 * resource awaits this instead of materializing a second real session.
	 *
	 * The committed (settled) untitled→real mapping is owned by
	 * {@link IChatSessionsService} (published via `setMaterializedSessionResource`
	 * and read via `getMaterializedSessionResource`); this map only tracks the
	 * transient in-flight serialization.
	 */
	private readonly _inFlightUntitledMaterializations = new ResourceMap<Promise<URI | undefined>>();
	private readonly _remoteSessionLoads = new ResourceMap<IRemoteSessionLoad>();
	/** A later provider reference for the same URI must not replay the committed draft. */
	private readonly _sessionCommitStates = new WeakMap<IChatSession, IChatSessionDraftState>();
	/**
	 * Loads that every consumer cancelled and that are still unwinding. A new load
	 * for the resource waits for them, as they dispose the provided session they
	 * share with it.
	 */
	private readonly _abandonedRemoteSessionLoads = new ResourceMap<Promise<IChatModelReference | undefined>>();
	private readonly _remoteSessionRestorers = new ResourceMap<RemoteChatSessionRestorer>();
	private readonly _remoteSessionModelsPendingPublication = new ResourceMap<ChatModel>();
	private _remoteHistoryScheduler: IRemoteChatHistoryScheduler | undefined;
	private _saveModelsEnabled = true;

	private _transferredSessionResource: URI | undefined;
	public get transferredSessionResource(): URI | undefined {
		return this._transferredSessionResource;
	}

	private readonly _onDidSubmitRequest = this._register(new Emitter<IChatRequestSubmittedEvent>());
	public readonly onDidSubmitRequest = this._onDidSubmitRequest.event;
	private readonly _onDidAcceptRequest = this._register(new Emitter<IChatRequestAcceptedEvent>());
	readonly onDidAcceptRequest = this._onDidAcceptRequest.event;
	private readonly _modelsWithAcceptedRequests = new WeakSet<ChatModel>();
	/** Models whose session's queue is managed by an agent host; see {@link _isServerManagedQueue}. */
	private readonly _serverManagedQueueModels = new WeakSet<ChatModel>();

	public get onDidCreateModel() { return this._sessionModels.onDidCreateModel; }

	private readonly _onDidPerformUserAction = this._register(new Emitter<IChatUserActionEvent>());
	public readonly onDidPerformUserAction: Event<IChatUserActionEvent> = this._onDidPerformUserAction.event;

	private readonly _onDidReceiveQuestionCarouselAnswer = this._register(new Emitter<{ requestId: string; resolveId: string; answers: IChatQuestionAnswers | undefined }>());
	public readonly onDidReceiveQuestionCarouselAnswer = this._onDidReceiveQuestionCarouselAnswer.event;

	private readonly _onDidDisposeSession = this._register(new Emitter<{ readonly sessionResources: URI[]; reason: 'cleared' | 'disposed' }>());
	public readonly onDidDisposeSession = this._onDidDisposeSession.event;

	private readonly _sessionFollowupCancelTokens = this._register(new DisposableResourceMap<CancellationTokenSource>());
	private readonly _chatServiceTelemetry: ChatServiceTelemetry;
	private readonly _chatSessionStore: ChatSessionStore;
	readonly requestInProgressObs: IObservable<boolean>;

	readonly chatModels: IObservable<Iterable<IChatModel>>;

	/**
	 * For test use only
	 */
	setSaveModelsEnabled(enabled: boolean): void {
		this._saveModelsEnabled = enabled;
	}

	/**
	 * For test use only
	 */
	setRemoteHistoryScheduler(scheduler: IRemoteChatHistoryScheduler): void {
		this._remoteHistoryScheduler = scheduler;
	}

	/**
	 * For test use only
	 */
	waitForModelDisposals(): Promise<void> {
		return this._sessionModels.waitForModelDisposals();
	}

	private get isEmptyWindow(): boolean {
		const workspace = this.workspaceContextService.getWorkspace();
		return !workspace.configuration && workspace.folders.length === 0;
	}

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IChatSlashCommandService private readonly chatSlashCommandService: IChatSlashCommandService,
		@IChatAgentService private readonly chatAgentService: IChatAgentService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatTransferService private readonly chatTransferService: IChatTransferService,
		@IChatSessionsService private readonly chatSessionService: IChatSessionsService,
		@IMcpService private readonly mcpService: IMcpService,
		@IPromptsService private readonly promptsService: IPromptsService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IChatDebugService private readonly chatDebugService: IChatDebugService,
		@IManagedSettingsService managedSettingsService: IManagedSettingsService,
		@IAccountPolicyGateService private readonly accountPolicyGateService: IAccountPolicyGateService,
		@IAgentHostConnectionsService private readonly agentHostConnectionsService: IAgentHostConnectionsService,
		@ICommandService private readonly commandService: ICommandService,
		@IChatOpenDiagnosticsService private readonly chatOpenDiagnosticsService: IChatOpenDiagnosticsService,
	) {
		super();
		this.managedPolicy = observableFromEvent(this, Event.any(
			managedSettingsService.onDidChangeManagedSettings,
			Event.filter(configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(ChatConfiguration.TemporaryDefaultToLocalHarness)),
		), () => requiresCopilotAgentHost(managedSettingsService, configurationService));

		void whenAccountPolicySettled(this.accountPolicyGateService).then(() => {
			this.policyInitialized = true;
		}, error => this.logService.error(error));

		// Loads restore into unpublished models across tasks; cancel them so they never publish into the disposed store.
		this._register(toDisposable(() => {
			for (const load of this._remoteSessionLoads.values()) {
				load.cancellation.cancel();
			}
		}));
		this._sessionModels = this._register(instantiationService.createInstance(ChatModelStore, {
			createModel: (props: IStartSessionProps) => {
				const restoredModel = this._remoteSessionModelsPendingPublication.get(props.sessionResource);
				if (restoredModel) {
					this._remoteSessionModelsPendingPublication.delete(props.sessionResource);
					return restoredModel;
				}
				return this._startSession(props);
			},
			willDisposeModel: async (model: ChatModel) => {
				const localSessionId = LocalChatSessionUri.parseLocalSessionId(model.sessionResource);
				if (localSessionId && this.shouldStoreSession(model)) {
					// Always preserve sessions that have custom titles, even if empty
					if (model.getRequests().length === 0 && !model.customTitle) {
						logChangesToStateModel(model.inputModel, `disposing session ${model.sessionResource} (${localSessionId}) without title, deleting from storage`, undefined, undefined, this.logService);
						await this._chatSessionStore.deleteSession(localSessionId);
					} else if (this._saveModelsEnabled) {
						logChangesToStateModel(model.inputModel, `disposing session ${model.sessionResource} (${localSessionId}) with title, storing to storage`, undefined, undefined, this.logService);
						await this._chatSessionStore.storeSessions([model]);
					}
				} else if (!localSessionId && this.shouldStoreExternalSession(model) && (model.getRequests().length > 0 || hasDraftInput(model) || this._chatSessionStore.getMetadataForSessionSync(model.sessionResource)?.inputState)) {
					logChangesToStateModel(model.inputModel, `disposing external session ${model.sessionResource} with requests, draft input or persisted input state, storing metadata to storage`, undefined, undefined, this.logService);
					// Persist cleared drafts too, so background sends cannot restore stale input on reload.
					await this._chatSessionStore.storeSessionsMetadataOnly([model]);
				}
			}
		}));
		this._register(this._sessionModels.onDidDisposeModel(model => {
			clearChatMarks(model.sessionResource);
			this.chatDebugService.endSession(model.sessionResource);
			this._sessionFollowupCancelTokens.get(model.sessionResource)?.cancel();
			this._sessionFollowupCancelTokens.deleteAndDispose(model.sessionResource);
			// Drop the forward untitled→real mapping for this session so it stops
			// re-targeting late sends. The inverse alias is intentionally retained.
			this.chatSessionService.clearMaterializedSessionResource(model.sessionResource);
			this._onDidDisposeSession.fire({ sessionResources: [model.sessionResource], reason: 'disposed' });
		}));

		this._chatServiceTelemetry = this.instantiationService.createInstance(ChatServiceTelemetry);
		this._chatSessionStore = this._register(this.instantiationService.createInstance(ChatSessionStore));
		this._chatSessionStore.migrateDataIfNeeded(() => this.migrateData());

		const transferredData = this._chatSessionStore.getTransferredSessionData();
		if (transferredData) {
			this.trace('constructor', `Transferred session ${transferredData}`);
			this._transferredSessionResource = transferredData;
		}

		this._register(storageService.onWillSaveState(() => this.saveState()));

		this.chatModels = derived(this, reader => [...this._sessionModels.observable.read(reader).values()]);

		this.requestInProgressObs = derived(reader => {
			const models = this._sessionModels.observable.read(reader).values();
			return Iterable.some(models, model => model.requestInProgress.read(reader));
		});
	}

	public get editingSessions() {
		return [...this._sessionModels.values()].map(v => v.editingSession).filter(isDefined);
	}

	getInFlightRequests(): readonly IChatInFlightRequest[] {
		const requests: IChatInFlightRequest[] = Array.from(this._inFlightUntitledMaterializations.keys(), resource => ({ sessionType: getChatSessionType(resource), requestId: undefined }));
		for (const model of this._sessionModels.values()) {
			if (model.requestInProgress.get()) {
				requests.push({ sessionType: getChatSessionType(model.sessionResource), requestId: model.lastRequest?.id });
			}
		}
		return requests;
	}

	getPendingRequestSessionTypes(): readonly string[] {
		return Array.from(new Set(this.getInFlightRequests().map(request => request.sessionType)));
	}

	isEnabled(location: ChatAgentLocation): boolean {
		return this.chatAgentService.getContributedDefaultAgent(location) !== undefined;
	}

	private migrateData(): ISerializableChatsData | undefined {
		const sessionData = this.storageService.get(serializedChatKey, this.isEmptyWindow ? StorageScope.APPLICATION : StorageScope.WORKSPACE, '');
		if (sessionData) {
			const persistedSessions = this.deserializeChats(sessionData);
			const countsForLog = Object.keys(persistedSessions).length;
			if (countsForLog > 0) {
				this.info('migrateData', `Restored ${countsForLog} persisted sessions`);
			}

			return persistedSessions;
		}

		return;
	}

	private saveState(): void {
		if (!this._saveModelsEnabled) {
			return;
		}

		const liveLocalChats = Array.from(this._sessionModels.values())
			.filter(session => this.shouldStoreSession(session));

		const liveNonLocalChats = Array.from(this._sessionModels.values())
			.filter(session => this.shouldStoreExternalSession(session));

		// Synchronously update the index for all live sessions and flush it to
		// storage. This is critical because `onWillSaveState` is synchronous —
		// after this handler returns the storage service flushes its databases.
		// The async file-write work kicked off below may complete after the
		// flush, but the index must be up-to-date before the flush happens so
		// that sessions are discoverable after a reload.
		this._chatSessionStore.updateAndFlushIndexSync(liveLocalChats, liveNonLocalChats);

		// Kick off async file writes for session data.
		this._chatSessionStore.storeSessions(liveLocalChats);
		this._chatSessionStore.storeSessionsMetadataOnly(liveNonLocalChats);
	}

	/**
	 * Only persist local sessions from chat that are not imported.
	 */
	private shouldStoreSession(session: ChatModel): boolean {
		if (session.isDeleted) {
			return false;
		}
		if (!LocalChatSessionUri.parseLocalSessionId(session.sessionResource)) {
			return false;
		}
		return session.initialLocation === ChatAgentLocation.Chat && !session.isImported;
	}

	/**
	 * Only persist external (provider-backed) sessions that belong to chat.
	 * Transient surfaces such as inline chat and terminal chat create throwaway
	 * sessions that must never show up in chat history.
	 */
	private shouldStoreExternalSession(session: ChatModel): boolean {
		if (LocalChatSessionUri.parseLocalSessionId(session.sessionResource)) {
			return false;
		}
		return session.initialLocation === ChatAgentLocation.Chat;
	}

	notifyUserAction(action: IChatUserActionEvent): void {
		this._chatServiceTelemetry.notifyUserAction(action);
		this._onDidPerformUserAction.fire(action);
		if (action.action.kind === 'chatEditingSessionAction') {
			const model = this._sessionModels.get(action.sessionResource);
			if (model) {
				model.notifyEditingAction(action.action);
			}
		}
	}

	notifyQuestionCarouselAnswer(requestId: string, resolveId: string, answers: IChatQuestionAnswers | undefined): void {
		this._onDidReceiveQuestionCarouselAnswer.fire({ requestId, resolveId, answers });
	}

	async setChatSessionTitle(sessionResource: URI, title: string): Promise<void> {
		const model = this._sessionModels.get(sessionResource);
		if (model) {
			model.setCustomTitle(title);
		}

		// Update the title in the file storage
		const localSessionId = LocalChatSessionUri.parseLocalSessionId(sessionResource);
		if (localSessionId) {
			await this._chatSessionStore.setSessionTitle(localSessionId, title);
			// Trigger immediate save to ensure consistency
			this.saveState();
		}
	}

	private trace(method: string, message?: string): void {
		if (message) {
			this.logService.trace(`ChatService#${method}: ${message}`);
		} else {
			this.logService.trace(`ChatService#${method}`);
		}
	}

	private info(method: string, message?: string): void {
		if (message) {
			this.logService.info(`ChatService#${method}: ${message}`);
		} else {
			this.logService.info(`ChatService#${method}`);
		}
	}

	private error(method: string, message: string): void {
		this.logService.error(`ChatService#${method} ${message}`);
	}

	private deserializeChats(sessionData: string): ISerializableChatsData {
		try {
			const arrayOfSessions: ISerializableChatDataIn[] = revive(JSON.parse(sessionData)); // Revive serialized URIs in session data
			if (!Array.isArray(arrayOfSessions)) {
				throw new Error('Expected array');
			}

			const sessions = arrayOfSessions.reduce<ISerializableChatsData>((acc, session) => {
				// Revive serialized markdown strings in response data
				for (const request of session.requests) {
					if (Array.isArray(request.response)) {
						request.response = request.response.map((response) => {
							if (typeof response === 'string') {
								return new MarkdownString(response);
							}
							return response;
						});
					} else if (typeof request.response === 'string') {
						request.response = [new MarkdownString(request.response)];
					}
				}

				acc[session.sessionId] = normalizeSerializableChatData(session);
				return acc;
			}, {});
			return sessions;
		} catch (err) {
			this.error('deserializeChats', `Malformed session data: ${err}. [${sessionData.substring(0, 20)}${sessionData.length > 20 ? '...' : ''}]`);
			return {};
		}
	}

	/**
	 * Returns an array of chat details for all persisted chat sessions that have at least one request.
	 * Chat sessions that have already been loaded into the chat view are excluded from the result.
	 * Imported chat sessions are also excluded from the result.
	 * TODO this is only used by the old "show chats" command which can be removed when the pre-agents view
	 * options are removed.
	 */
	async getLocalSessionHistory(): Promise<IChatDetail[]> {
		const liveSessionItems = await this.getLiveSessionItems();
		const historySessionItems = await this.getHistorySessionItems();

		return [...liveSessionItems, ...historySessionItems];
	}

	/**
	 * Returns an array of chat details for all local live chat sessions.
	 */
	async getLiveSessionItems(): Promise<IChatDetail[]> {
		return await Promise.all(Array.from(this._sessionModels.values())
			.filter(session => this.shouldBeInHistory(session))
			.map(chatModelToChatDetail));
	}

	/**
	 * Returns an array of chat details for all local chat sessions in history (not currently loaded).
	 */
	async getHistorySessionItems(): Promise<IChatDetail[]> {
		const index = await this._chatSessionStore.getIndex();
		return Object.values(index)
			.filter(entry => !entry.isExternal)
			.filter(entry => !this._sessionModels.has(LocalChatSessionUri.forSession(entry.sessionId)) && entry.initialLocation === ChatAgentLocation.Chat && !entry.isEmpty)
			.map((entry): IChatDetail => {
				const sessionResource = LocalChatSessionUri.forSession(entry.sessionId);
				const { workingDirectory: workingDirectoryStr, ...rest } = entry;
				return ({
					...rest,
					sessionResource,
					isActive: this._sessionModels.has(sessionResource),
					workingDirectory: workingDirectoryStr ? URI.parse(workingDirectoryStr) : undefined,
				});
			});
	}

	async getMetadataForSession(sessionResource: URI): Promise<IChatDetail | undefined> {
		const index = await this._chatSessionStore.getIndex();
		const metadata: IChatSessionEntryMetadata | undefined = index[sessionResource.toString()];
		if (metadata) {
			const { workingDirectory: workingDirectoryStr, ...rest } = metadata;
			return {
				...rest,
				sessionResource,
				isActive: this._sessionModels.has(sessionResource),
				workingDirectory: workingDirectoryStr ? URI.parse(workingDirectoryStr) : undefined,
			};
		}

		return undefined;
	}

	private shouldBeInHistory(entry: ChatModel): boolean {
		return !entry.isImported && !entry.isDeleted && !!LocalChatSessionUri.parseLocalSessionId(entry.sessionResource) && entry.initialLocation === ChatAgentLocation.Chat;
	}

	async removeHistoryEntry(sessionResource: URI): Promise<void> {
		await this._chatSessionStore.deleteSession(this.toLocalSessionId(sessionResource));
		const model = this._sessionModels.get(sessionResource);
		if (model) {
			model.markDeleted();
		}
		this._onDidDisposeSession.fire({ sessionResources: [sessionResource], reason: 'cleared' });
	}

	async clearAllHistoryEntries(): Promise<void> {
		await this._chatSessionStore.clearAllSessions();
	}

	startNewLocalSession(location: ChatAgentLocation, options?: IChatSessionStartOptions): IChatModelReference {
		this.trace('startNewLocalSession');
		const sessionResource = LocalChatSessionUri.forSession(generateUuid());
		return this._sessionModels.acquireOrCreate({
			initialData: undefined,
			location,
			sessionResource,
			canUseTools: options?.canUseTools ?? true,
			disableBackgroundKeepAlive: options?.disableBackgroundKeepAlive,
			sessionTypeSelectionReason: options?.sessionTypeSelectionReason
		}, options?.debugOwner ?? 'ChatService#startNewLocalSession');
	}

	private policyInitialized = false;
	private readonly managedPolicy: IObservable<boolean>;

	private _startSession(props: IStartSessionProps): ChatModel {
		const { initialData, location, sessionResource, canUseTools, transferEditingSession, disableBackgroundKeepAlive, inputState, isInputBlocked, backgroundShellCount, canvasContext, modelConfigurationState, sessionTypeSelectionReason } = props;
		let { isReadOnly, historyStatus } = props;
		const policyStore = new DisposableStore();
		const provider = sessionResource?.scheme === 'agent-host-claude' ? 'claude' : sessionResource?.scheme === 'agent-host-codex' ? 'codex' : undefined;
		if (provider) {
			const policyBlocked = observableValue('agentHostPolicyBlocked', isLocalAgentHostProviderDisabledByPolicy(provider, this.configurationService));
			const revoked = observableValue('agentHostPolicyRevoked', policyBlocked.get());
			policyStore.add(this.configurationService.onDidChangeConfiguration(event => {
				if (affectsAgentHostProviderPreference(event, true)) {
					const blocked = isLocalAgentHostProviderDisabledByPolicy(provider, this.configurationService);
					policyBlocked.set(blocked, undefined);
					if (blocked) {
						revoked.set(true, undefined);
					}
				}
			}));
			const providedReadOnly = isReadOnly;
			const providedHistoryStatus = historyStatus;
			isReadOnly = derived(reader => revoked.read(reader) || (providedReadOnly?.read(reader) ?? false));
			historyStatus = derived<IChatSessionHistoryStatus | undefined>(reader => revoked.read(reader) ? {
				kind: 'history',
				message: policyBlocked.read(reader)
					? localize('chat.agentHost.policyDisabled', "Your organization has disabled this agent. This conversation is read-only. Continue in Copilot to copy the conversation and keep the original.")
					: localize('chat.agentHost.policyRemoved', "This agent is available again. This open chat is still read-only."),
				action: {
					label: localize('chat.agentHost.continueInCopilot', "Continue in Copilot"),
					run: () => this.commandService.executeCommand<void>(CONTINUE_AGENT_HOST_CHAT_IN_COPILOT_ACTION_ID, sessionResource),
				},
			} : providedHistoryStatus?.read(reader));
		}

		const blocked = derived(this, reader => (isLocalChatSessionSubjectToManagedPolicy(sessionResource, location) && this.managedPolicy.read(reader)) || (isInputBlocked?.read(reader) ?? false));
		const model = this.instantiationService.createInstance(ChatModel, initialData, { initialLocation: location, canUseTools, resource: sessionResource, disableBackgroundKeepAlive, inputState, isReadOnly, isInputBlocked: blocked, historyStatus, backgroundShellCount, canvasContext, modelConfigurationState, sessionTypeSelectionReason });
		policyStore.add(model.onDidDispose(() => policyStore.dispose()));
		if (this._hasAgentHostContribution(sessionResource)) {
			this._serverManagedQueueModels.add(model);
		}
		if (location === ChatAgentLocation.Chat) {
			model.startEditingSession(true, transferEditingSession);
		}

		this.initializeSession(model).catch(e => this.logService.error(e));
		return model;
	}

	private async initializeSession(model: ChatModel): Promise<void> {
		this.trace('initializeSession', `Initialize session ${model.sessionResource}`);

		// Activate the default extension provided agent but do not wait
		// for it to be ready so that the session can be used immediately
		// without having to wait for the agent to be ready.
		if (isLocalChatSessionSubjectToManagedPolicy(model.sessionResource, model.initialLocation) && !this.policyInitialized) {
			await whenAccountPolicySettled(this.accountPolicyGateService);
		}
		if (!isLocalChatSessionSubjectToManagedPolicy(model.sessionResource, model.initialLocation) || !this.managedPolicy.get()) {
			await this.activateDefaultAgent(model.initialLocation);
		}
	}

	async activateDefaultAgent(location: ChatAgentLocation): Promise<void> {
		await this.extensionService.whenInstalledExtensionsRegistered();

		const defaultAgentData = this.chatAgentService.getContributedDefaultAgent(location) ?? this.chatAgentService.getContributedDefaultAgent(ChatAgentLocation.Chat);
		if (!defaultAgentData) {
			throw new ErrorNoTelemetry('No default agent contributed');
		}

		// Await activation of the extension provided agent
		// Using `activateById` as workaround for the issue
		// https://github.com/microsoft/vscode/issues/250590
		if (!defaultAgentData.isCore) {
			await this.extensionService.activateById(defaultAgentData.extensionId, {
				activationEvent: `onChatParticipant:${defaultAgentData.id}`,
				extensionId: defaultAgentData.extensionId,
				startup: false
			});
		}

		const defaultAgent = this.chatAgentService.getActivatedAgents().find(agent => agent.id === defaultAgentData.id);
		if (!defaultAgent) {
			throw new ErrorNoTelemetry('No default agent registered');
		}
	}

	getSession(sessionResource: URI): IChatModel | undefined {
		return this._sessionModels.get(sessionResource);
	}

	acquireExistingSession(sessionResource: URI, debugOwner?: string): IChatModelReference | undefined {
		return this._sessionModels.acquireExisting(sessionResource, debugOwner ?? 'ChatService#acquireExistingSession');
	}

	getChatModelReferenceDebugInfo() {
		return this._sessionModels.getReferenceDebugSnapshot();
	}

	private async acquireOrRestoreLocalSession(sessionResource: URI, debugOwner?: string): Promise<IChatModelReference | undefined> {
		this.trace('acquireOrRestoreSession', `${sessionResource}`);
		const existingRef = this.acquireExistingSession(sessionResource, debugOwner);
		if (existingRef) {
			return existingRef;
		}

		let sessionData: ISerializedChatDataReference | undefined;
		if (isEqual(this.transferredSessionResource, sessionResource)) {
			this._transferredSessionResource = undefined;
			sessionData = await this._chatSessionStore.readTransferredSession(sessionResource);
		} else {
			const localSessionId = LocalChatSessionUri.parseLocalSessionId(sessionResource);
			if (localSessionId) {
				sessionData = await this._chatSessionStore.readSession(localSessionId);
			}
		}

		if (!sessionData) {
			return undefined;
		}

		const sessionRef = this._sessionModels.acquireOrCreate({
			initialData: sessionData,
			location: sessionData.value.initialLocation ?? ChatAgentLocation.Chat,
			sessionResource,
			canUseTools: true,
		}, debugOwner ?? 'ChatService#acquireOrRestoreLocalSession');

		return sessionRef;
	}

	// There are some cases where this returns a real string. What happens if it doesn't?
	// This had titles restored from the index, so just return titles from index instead, sync.
	getSessionTitle(sessionResource: URI): string | undefined {
		const sessionId = LocalChatSessionUri.parseLocalSessionId(sessionResource);
		if (!sessionId) {
			return undefined;
		}

		return this._sessionModels.get(sessionResource)?.title ??
			this._chatSessionStore.getMetadataForSessionSync(sessionResource)?.title;
	}

	loadSessionFromData(data: IExportableChatData | ISerializableChatData, debugOwner?: string, sessionTypeSelectionReason?: SessionTypeSelectionReason): IChatModelReference {
		const sessionId = (data as ISerializableChatData).sessionId ?? generateUuid();
		const sessionResource = LocalChatSessionUri.forSession(sessionId);
		return this._sessionModels.acquireOrCreate({
			initialData: { value: data, serializer: new ChatSessionOperationLog() },
			location: data.initialLocation ?? ChatAgentLocation.Chat,
			sessionResource,
			canUseTools: true,
			sessionTypeSelectionReason,
		}, debugOwner ?? 'ChatService#loadSessionFromData');
	}

	async acquireOrLoadSession(sessionResource: URI, location: ChatAgentLocation, token: CancellationToken, debugOwner?: string, sessionTypeSelectionReason?: SessionTypeSelectionReason): Promise<IChatModelReference | undefined> {
		this.chatOpenDiagnosticsService.setModelWasLoaded(sessionResource, !!this.getSession(sessionResource));
		if (LocalChatSessionUri.isLocalSession(sessionResource)) {
			return this.acquireOrRestoreLocalSession(sessionResource, debugOwner);
		}

		let load = this._remoteSessionLoads.get(sessionResource);
		if (!load) {
			const existingRef = this.acquireExistingSession(sessionResource, debugOwner);
			if (existingRef) {
				return existingRef;
			}

			const cancellation = new CancellationTokenSource();
			const abandonedLoad = this._abandonedRemoteSessionLoads.get(sessionResource);
			load = {
				cancellation,
				promise: abandonedLoad
					? this.loadRemoteSessionAfter(abandonedLoad, sessionResource, location, cancellation.token, debugOwner, sessionTypeSelectionReason)
					: this.loadRemoteSession(sessionResource, location, cancellation.token, debugOwner, sessionTypeSelectionReason),
				activeConsumers: 0,
				settled: false,
			};
			this._remoteSessionLoads.set(sessionResource, load);
			void this.monitorRemoteSessionLoad(sessionResource, load);
		}

		return this.acquireRemoteSessionLoad(sessionResource, load, token, debugOwner);
	}

	private async monitorRemoteSessionLoad(sessionResource: URI, load: IRemoteSessionLoad): Promise<void> {
		try {
			load.internalReference = await load.promise;
		} catch (error) {
			if (!isCancellationError(error)) {
				this.logService.error(`ChatService#loadRemoteSession: failed to restore ${sessionResource.toString()}`, error);
			}
		} finally {
			load.settled = true;
			if (load.activeConsumers === 0) {
				this.releaseRemoteSessionInternalReference(load);
			}
			if (this._remoteSessionLoads.get(sessionResource) === load) {
				this._remoteSessionLoads.delete(sessionResource);
			}
			if (this._abandonedRemoteSessionLoads.get(sessionResource) === load.promise) {
				this._abandonedRemoteSessionLoads.delete(sessionResource);
			}
			load.cancellation.dispose();
		}
	}

	private async loadRemoteSessionAfter(abandonedLoad: Promise<unknown>, sessionResource: URI, location: ChatAgentLocation, token: CancellationToken, debugOwner?: string, sessionTypeSelectionReason?: SessionTypeSelectionReason): Promise<IChatModelReference | undefined> {
		await raceCancellationError(abandonedLoad.then(undefined, () => undefined), token);
		return this.loadRemoteSession(sessionResource, location, token, debugOwner, sessionTypeSelectionReason);
	}

	/**
	 * Cancels a load whose consumers all cancelled. A later acquire starts a new
	 * load rather than joining the cancelled one.
	 */
	private abandonRemoteSessionLoad(sessionResource: URI, load: IRemoteSessionLoad): void {
		if (this._remoteSessionLoads.get(sessionResource) === load) {
			this._remoteSessionLoads.delete(sessionResource);
			this._abandonedRemoteSessionLoads.set(sessionResource, load.promise);
		}
		load.cancellation.cancel();
	}

	private releaseRemoteSessionInternalReference(load: IRemoteSessionLoad): void {
		load.internalReference?.dispose();
		load.internalReference = undefined;
	}

	private async acquireRemoteSessionLoad(sessionResource: URI, load: IRemoteSessionLoad, token: CancellationToken, debugOwner?: string): Promise<IChatModelReference | undefined> {
		load.activeConsumers++;
		let released = false;
		const release = () => {
			if (released) {
				return;
			}
			released = true;
			load.activeConsumers--;
			if (load.activeConsumers === 0) {
				if (load.settled) {
					this.releaseRemoteSessionInternalReference(load);
				} else {
					// A caller may cancel its load and acquire the same session right away; let it join.
					queueMicrotask(() => {
						if (load.activeConsumers === 0 && !load.settled) {
							this.abandonRemoteSessionLoad(sessionResource, load);
						}
					});
				}
			}
		};
		const cancellationListener = token.onCancellationRequested(release);

		try {
			await raceCancellationError(load.promise, token);
			load.settled = true;
			const reference = this.acquireExistingSession(sessionResource, debugOwner);
			if (reference) {
				this.releaseRemoteSessionInternalReference(load);
			}
			return reference;
		} finally {
			cancellationListener.dispose();
			release();
		}
	}

	private waitForRemoteSessionMutation(sessionResource: URI): Promise<void> | undefined {
		const load = this._remoteSessionLoads.get(sessionResource);
		const loadPromise = load && !load.settled ? load.promise : undefined;
		const firstRefresh = this._remoteSessionRestorers.get(sessionResource)?.historyRefresh;
		if (!loadPromise && !firstRefresh) {
			return undefined;
		}
		return (async () => {
			if (loadPromise) {
				await loadPromise;
			}
			let refresh = this._remoteSessionRestorers.get(sessionResource)?.historyRefresh ?? firstRefresh;
			while (refresh) {
				await refresh;
				const nextRefresh = this._remoteSessionRestorers.get(sessionResource)?.historyRefresh;
				if (nextRefresh === refresh) {
					return;
				}
				refresh = nextRefresh;
			}
		})();
	}

	private async loadRemoteSession(sessionResource: URI, location: ChatAgentLocation, token: CancellationToken, debugOwner?: string, sessionTypeSelectionReason?: SessionTypeSelectionReason): Promise<IChatModelReference | undefined> {
		const loadWatch = StopWatch.create(false);
		this.trace('loadRemoteSession', `start ${sessionResource.toString()}`);
		this.chatOpenDiagnosticsService.mark(sessionResource, 'contentRequested');
		// Check if session already exists before resolving the provider,
		// so we can return a cached model even if the provider was unregistered.
		{
			const existingRef = this.acquireExistingSession(sessionResource, debugOwner);
			if (existingRef) {
				this.trace('loadRemoteSession', `reused existing model for ${sessionResource.toString()}`);
				CloudSandboxSessionTrace.get(existingRef.object)?.record('modelReused');
				return existingRef;
			}
		}

		if (!await raceCancellationError(this.chatSessionService.canResolveChatSession(getChatSessionType(sessionResource)), token)) {
			return undefined;
		}

		const providedSession = await this.chatSessionService.getOrCreateChatSession(sessionResource, token);
		const modelStartedAt = loadWatch.elapsed();
		this.chatOpenDiagnosticsService.mark(sessionResource, 'contentReceived');
		const loadTrace = CloudSandboxSessionTrace.get(providedSession);
		this.trace('loadRemoteSession', `session content resolved for ${sessionResource.toString()} with ${providedSession.history.length} history item(s)`);

		// Make sure we haven't created this in the meantime
		{
			const existingRef = this.acquireExistingSession(sessionResource, debugOwner);
			if (existingRef) {
				return existingRef;
			}
		}

		const chatSessionType = getChatSessionType(sessionResource);
		const transferredState = this.getSessionRestoreState(providedSession);
		const { model, inputRestore } = this.createRemoteSessionModel(sessionResource, providedSession, transferredState, location, sessionTypeSelectionReason);
		const parsePrompt = this.createRemoteHistoryPromptParser(chatSessionType, location);
		const restorer = this.instantiationService.createInstance(RemoteChatSessionRestorer, {
			model,
			session: providedSession,
			chatSessionType,
			token,
			trace: loadTrace,
			parsePrompt,
			publishModel: restoredModel => {
				this.chatOpenDiagnosticsService.mark(sessionResource, 'replayDone');
				const reference = this.publishRemoteSessionModel(restoredModel, location, debugOwner ?? 'ChatService#loadRemoteSession');
				this.chatOpenDiagnosticsService.mark(sessionResource, 'published');
				return reference;
			},
		}, this._remoteHistoryScheduler);
		const restored = await restorer.restore();

		try {
			loadTrace?.associate(model);
			this.finishRemoteSessionInputState(model, transferredState?.inputState, inputRestore);
			this.trace('loadRemoteSession', `history applied to model for ${sessionResource.toString()}: ${model.getRequests().length} request(s)`);
			this.trackRemoteSession(model, providedSession, restorer, restored, parsePrompt);
			this._sessionCommitStates.delete(providedSession);
			if (loadTrace) {
				const modelReadyAt = loadWatch.elapsed();
				loadTrace.record('modelReady', { loadRemoteSessionMs: modelReadyAt, modelBuildMs: modelReadyAt - modelStartedAt, historyReplayYieldCount: restorer.yieldCount });
			}
			return restored.reference;
		} catch (error) {
			const activeRequest = model.lastRequest;
			if (activeRequest?.response?.isIncomplete.get()) {
				model.cancelRequest(activeRequest);
			}
			this._pendingRequests.deleteAndDispose(sessionResource);
			restored.reference.dispose();
			throw error;
		}
	}

	setSessionCommitState(session: IChatSession, draft: IChatSessionDraftState): void {
		this._sessionCommitStates.set(session, draft);
	}

	private getSessionRestoreState(session: IChatSession): IChatSession['transferredState'] {
		const providerState = session.transferredState;
		const draft = this._sessionCommitStates.get(session);
		if (!draft) {
			return providerState;
		}

		const providerModel = providerState?.inputState?.selectedModel;
		const providerModelId = providerState?.selectedModelId ?? providerModel?.identifier;
		const inputState = draft.inputState ?? providerState?.inputState;
		const selectedModel = inputState?.selectedModel ?? providerModel;
		const selectedModelId = selectedModel?.identifier ?? providerModelId;
		const selectedModelConfiguration = selectedModel?.modelConfiguration ?? (selectedModelId === providerModelId ? providerState?.selectedModelConfiguration ?? providerModel?.modelConfiguration : undefined);
		return {
			editingSession: draft.editingSession ?? providerState?.editingSession,
			inputState: inputState && selectedModel ? { ...inputState, selectedModel: { ...selectedModel, modelConfiguration: selectedModelConfiguration } } : inputState,
			selectedModelId,
			selectedModelConfiguration,
		};
	}

	/**
	 * Creates the unpublished model a remote session's history is restored into,
	 * with the input state restored from the session and its persisted draft.
	 */
	private createRemoteSessionModel(sessionResource: URI, providedSession: IChatSession, transferredState: IChatSession['transferredState'], location: ChatAgentLocation, sessionTypeSelectionReason: SessionTypeSelectionReason | undefined): { model: ChatModel; inputRestore: IRemoteSessionInputRestore } {
		// The model the session continues with: its transferred draft's selection when it has one,
		// else the last model its request history used. A draft model wins even when its metadata is
		// not loaded yet, so a cold restore waits for it rather than settling on an earlier turn's.
		const modelId = transferredState?.selectedModelId
			?? findLast(providedSession.history.filter(m => m.type === 'request'), req => req.modelId)?.modelId;
		const agentUri = findLast(providedSession.history.filter(m => m.type === 'request'), req => req.modeInstructions?.uri)?.modeInstructions?.uri;
		const storedMetadata = this._chatSessionStore.getMetadataForSessionSync(sessionResource);
		const storedPermissionLevel = storedMetadata?.permissionLevel;
		const storedInputState = storedMetadata?.inputState;
		// The session request history only tells us which model id was last used, not the
		// user's per-model configuration (e.g. thinking effort, context window). Take that
		// configuration from the transferred draft, which carries the session's current one, else
		// from the persisted draft when it refers to the same model, so reopening the session
		// restores the full model config and not just the bare model id. Older drafts stored the
		// configuration as a sibling of `selectedModel` (legacy top-level field) rather than nested
		// within it, so fall back to that for backwards compatibility.
		const transferredModelConfiguration = transferredState?.selectedModelId === modelId
			? transferredState?.selectedModelConfiguration
			: undefined;
		const storedModelConfiguration = storedInputState?.selectedModel?.modelConfiguration
			?? (storedInputState as { modelConfiguration?: IStringDictionary<unknown> } | undefined)?.modelConfiguration;
		const modelConfiguration = transferredModelConfiguration
			?? (storedInputState?.selectedModel?.identifier === modelId ? storedModelConfiguration : undefined);
		let initialData: ISerializedChatDataReference | undefined = undefined;
		let historySelectedModel: string | undefined = undefined;
		let historyDerivedModel: ISerializableChatModelInputState['selectedModel'] = undefined;
		if ((modelId || agentUri)) {
			const mode: ISerializableChatModelInputState['mode'] = agentUri ? { kind: ChatModeKind.Agent, id: agentUri.toString() } : { kind: ChatModeKind.Agent, id: ChatMode.Agent.id };
			const modelMetadata = modelId ? this.languageModelsService.lookupLanguageModel(modelId) : undefined;
			// When the live model list has not loaded yet (cold restore) `lookupLanguageModel`
			// returns undefined. Don't discard the known model: fall back to the session's saved
			// draft model, which carries the full serialized metadata (including
			// `targetChatSessionType`), when it refers to the same id the request history reports
			// as last used. Handing the input part a model-with-metadata lets it wait for the
			// model pool and apply it once it loads, instead of falling back to Auto.
			const storedSelectedModel = storedInputState?.selectedModel;
			const selectedModel: ISerializableChatModelInputState['selectedModel'] = modelId && modelMetadata
				? { identifier: modelId, metadata: modelMetadata, modelConfiguration }
				: (modelId && storedSelectedModel && storedSelectedModel.identifier === modelId
					? { ...storedSelectedModel, modelConfiguration }
					: undefined);
			historySelectedModel = selectedModel?.identifier;
			historyDerivedModel = selectedModel;
			// This is used to initialize the state of the chat input box, with the selected model, mode, etc
			initialData = {
				serializer: new ChatSessionOperationLog(),
				value: {
					creationDate: Date.now(),
					initialLocation: undefined,
					customTitle: undefined,
					requests: [],
					responderUsername: '',
					sessionId: '',
					version: 3,
					inputState: {
						attachments: [],
						contrib: {},
						inputText: '',
						mode,
						selectedModel: selectedModel,
						selections: [],
						permissionLevel: storedPermissionLevel,
					},
					pendingRequests: undefined,
					repoData: undefined
				}
			};
		}

		// Contributed sessions do not use UI tools.
		// Prefer (in order): a transferred draft, the persisted draft from metadata,
		// otherwise let the constructor fall back to initialData.value.inputState.
		// When restoring the persisted draft we keep the unsent text/selections/mode but
		// deliberately drop its persisted selectedModel identifier (it can be stale or belong
		// to a different model pool) in favour of the model derived from the session's request
		// history. The user's per-model configuration (thinking effort, context window) is
		// carried over onto that history-derived model above when the ids match. When no
		// history model is available the model is left undefined so the input part resolves
		// it via its own selection logic.
		const restoredDraft: ISerializableChatModelInputState | undefined = storedInputState
			? { ...storedInputState, selectedModel: historyDerivedModel }
			: undefined;
		// At cold restore the agent-host transferred draft can drop the user's per-session picker
		// selections (model/mode); restore them from the session's own saved `storedInputState`
		// (mode, via {@link backfillRestoredPickerState}) and from the history-derived model
		// (via {@link backfillTransferredModel}). The persisted draft already contains
		// `historyDerivedModel`, so only a transferred draft needs this backfill.
		const transferredInputState = transferredState?.inputState;
		const stateToApply = transferredInputState
			? backfillTransferredModel(transferredInputState, historyDerivedModel)
			: restoredDraft;
		const inputState = backfillRestoredPickerState(stateToApply, storedInputState, ChatMode.Agent.id);
		const model = this._startSession({
			initialData,
			location,
			sessionResource,
			canUseTools: false,
			transferEditingSession: transferredState?.editingSession,
			inputState,
			isReadOnly: providedSession.isReadOnly,
			isInputBlocked: providedSession.isInputBlocked,
			historyStatus: providedSession.historyStatus,
			backgroundShellCount: providedSession.backgroundShellCount,
			canvasContext: providedSession.canvasContext,
			modelConfigurationState: providedSession.modelConfigurationState,
			sessionTypeSelectionReason
		});

		// The id is known but no metadata was found for it. Record it anyway so the input reclaims
		// the model once it publishes, rather than settling on the default.
		if (modelId && !historySelectedModel) {
			model.inputModel.setIntendedModel(restoredIntendedModel(modelId, modelConfiguration));
		}

		// Restore permission level from metadata even when initialData was not constructed
		// and no inputState carried it through.
		if (storedPermissionLevel && !initialData && !storedInputState) {
			model.inputModel.setState({ permissionLevel: storedPermissionLevel });
		}

		if (providedSession.title) {
			model.setCustomTitle(providedSession.title);
		}

		return {
			model,
			inputRestore: { modelId, modelConfiguration, agentUri, historySelectedModel, storedInputState, hasInitialData: !!initialData },
		};
	}

	/**
	 * Applies the history-derived model again after the restored model is
	 * published, and logs where the input state came from.
	 */
	private finishRemoteSessionInputState(model: ChatModel, transferredInputState: ISerializableChatModelInputState | undefined, { modelId, modelConfiguration, agentUri, historySelectedModel, storedInputState, hasInitialData }: IRemoteSessionInputRestore): void {
		if (modelId && !historySelectedModel) {
			model.inputModel.setIntendedModel(restoredIntendedModel(modelId, modelConfiguration));
		}
		logChangesToStateModel(model.inputModel, `loadRemoteSession inputState source: session=${model.sessionResource.toString()}, chatSessionType=${getChatSessionType(model.sessionResource)}, historyModelId=${modelId}, agentUri=${agentUri?.toString()}, historySelectedModel=${historySelectedModel}, transferredSelectedModel=${transferredInputState?.selectedModel?.identifier}, storedSelectedModel=${storedInputState?.selectedModel?.identifier}, finalSelectedModel=${model.inputModel.state.get()?.selectedModel?.identifier}, hasTransferredInputState=${!!transferredInputState}, hasStoredInputState=${!!storedInputState}, hasInitialData=${hasInitialData}`, model.inputModel.state.get(), undefined, this.logService);
	}

	/**
	 * Returns a parser for prompts from a remote session's history. Agent host
	 * prompts are re-parsed so references and commands render as when they were sent.
	 */
	private createRemoteHistoryPromptParser(chatSessionType: string, location: ChatAgentLocation): RemoteHistoryPromptParser {
		const requestParser = isAgentHostTarget(chatSessionType) ? this.instantiationService.createInstance(ChatRequestParser) : undefined;
		return (text, agent, variableData) => {
			if (requestParser) {
				try {
					const attachmentCapabilities = this.getAttachmentCapabilitiesForParser(chatSessionType, agent);
					const parsed = requestParser.parseChatRequestWithReferences(
						getAgentHostCompletionReferences(text, variableData?.variables),
						EMPTY_TOOL_ENABLEMENT_MAP,
						text,
						location,
						{ sessionType: chatSessionType, forcedAgent: agent, attachmentCapabilities },
					);
					if (parsed.parts.length > 0) {
						return parsed;
					}
				} catch (e) {
					this.logService.warn(`ChatService#loadRemoteSession: failed to re-parse historical prompt for ${chatSessionType}`, e);
				}
			}
			return {
				text,
				parts: [new ChatRequestTextPart(
					new OffsetRange(0, text.length),
					{ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: text.length + 1 },
					text
				)]
			};
		};
	}

	private publishRemoteSessionModel(model: ChatModel, location: ChatAgentLocation, debugOwner: string): IChatModelReference {
		// Loads of a resource are shared, so no other model can be published while one restores.
		if (this._sessionModels.has(model.sessionResource)) {
			throw new BugIndicatingError('A chat model is already published for the restored remote session');
		}
		this._remoteSessionModelsPendingPublication.set(model.sessionResource, model);
		try {
			return this._sessionModels.acquireOrCreate({
				location,
				sessionResource: model.sessionResource,
				canUseTools: false,
			}, debugOwner);
		} finally {
			this._remoteSessionModelsPendingPublication.delete(model.sessionResource);
		}
	}

	/**
	 * Tracks a published remote session for its model's lifetime: sends wait for
	 * its history refreshes, and streamed progress is applied to the model.
	 */
	private trackRemoteSession(model: ChatModel, providedSession: IChatSession, restorer: RemoteChatSessionRestorer, restored: IRemoteChatSessionRestoreResult, parsePrompt: RemoteHistoryPromptParser): void {
		const disposables = new DisposableStore();
		disposables.add(Event.once(model.onDidDispose)(() => disposables.dispose()));
		this._remoteSessionRestorers.set(model.sessionResource, restorer);
		disposables.add(toDisposable(() => {
			if (this._remoteSessionRestorers.get(model.sessionResource) === restorer) {
				this._remoteSessionRestorers.delete(model.sessionResource);
			}
		}));
		// A disposed session can no longer stream into the model or take its input, so the
		// model must not keep itself alive for it. Once its other holders release it, the
		// next open loads the session from its current provider.
		disposables.add(providedSession.onWillDispose(() => model.disableBackgroundKeepAlive()));

		// Set up progress streaming and cancellation for contributed sessions.
		// This handles both the initial in-flight response (from session load)
		// and any subsequent server-initiated turns (e.g. consumed queued messages).
		if (providedSession.progressObs && providedSession.interruptActiveResponseCallback) {
			let streamingRequest = restored.lastRequest;
			let streamingResponseCompletedAt = restored.lastResponseCompletedAt;
			// Only the replayed turn can carry a recorded cancellation; a live turn's is applied as it happens.
			let streamingResponseCanceled = restored.lastResponseCanceled;
			let lastProgressLength = 0;
			// Completion state as of the previous observation, or undefined before the
			// first one. A session that is already complete when first observed is
			// finalizing replayed history, while a session seen running and completing
			// afterwards holds a turn that finished while it was watched.
			let wasComplete: boolean | undefined;

			const cancellationListener = disposables.add(new MutableDisposable());
			const createCancellationListener = (token: CancellationToken) => {
				return token.onCancellationRequested(() => {
					providedSession.interruptActiveResponseCallback?.().then(userConfirmedInterruption => {
						if (!userConfirmedInterruption) {
							trackNewCancellableRequest();
						}
					});
				});
			};

			// The model can be released while its streamed turn still runs (its session was
			// disposed), so drop the tracker this model added. Disposing it does not cancel the turn.
			let syntheticRequest: CancellableRequest | undefined;
			disposables.add(toDisposable(() => {
				if (syntheticRequest && this._pendingRequests.get(model.sessionResource) === syntheticRequest) {
					this._pendingRequests.deleteAndDispose(model.sessionResource);
				}
			}));

			const trackNewCancellableRequest = () => {
				const cancellableRequest = this.instantiationService.createInstance(CancellableRequest, new CancellationTokenSource(), undefined, undefined, undefined);
				this._syntheticPendingRequests.add(cancellableRequest);
				syntheticRequest = cancellableRequest;
				this._pendingRequests.set(model.sessionResource, cancellableRequest);
				this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'add', source: 'remoteSession', ...getChatSessionTelemetryIds(model.sessionResource, this.agentHostConnectionsService) });
				cancellationListener.value = createCancellationListener(cancellableRequest.cancellationTokenSource.token);
			};

			const ensureCancellationTracking = () => {
				if (!this._pendingRequests.has(model.sessionResource)) {
					trackNewCancellableRequest();
				}
			};

			const completeStreamingResponse = (finishedNow = false) => {
				const response = streamingRequest?.response;
				if (streamingResponseCanceled && !finishedNow) {
					if (streamingResponseCompletedAt !== undefined && Number.isFinite(streamingResponseCompletedAt)) {
						response?.cancel(streamingResponseCompletedAt);
					} else {
						response?.cancelWithoutTimestamp();
					}
				} else if (Number.isFinite(streamingResponseCompletedAt)) {
					response?.complete(streamingResponseCompletedAt);
				} else if (finishedNow) {
					response?.complete();
				} else {
					response?.completeWithoutTimestamp();
				}
				streamingResponseCompletedAt = undefined;
				streamingResponseCanceled = false;
			};
			const processProgress = (progressArray: readonly IChatProgress[], isComplete: boolean) => {
				// The first observation replays whatever the session did before it was watched.
				const restoredProgress = wasComplete === undefined;
				const justCompleted = wasComplete === false && isComplete;
				wasComplete = isComplete;

				// Backstop: keep the streamed turn tracked as in-progress across immediate-steer dispatches.
				if (!isComplete) {
					ensureCancellationTracking();
				}

				// Process only new progress items
				if (streamingRequest && progressArray.length > lastProgressLength) {
					const newProgress = progressArray.slice(lastProgressLength);
					for (const progress of newProgress) {
						model?.acceptResponseProgress(streamingRequest, progress, undefined, restoredProgress);
					}
					lastProgressLength = progressArray.length;
				}

				// Handle completion
				if (isComplete && streamingRequest) {
					this._pendingRequests.deleteAndDispose(model.sessionResource);
					cancellationListener.clear();
					completeStreamingResponse(justCompleted);
					void restorer.scheduleHistoryRefresh().then(() => this.processPendingRequests(model.sessionResource));
				}
			};

			if (streamingRequest && !providedSession.isCompleteObs?.get()) {
				trackNewCancellableRequest();
			}

			// Handle server-initiated requests (e.g. consumed queued messages).
			let progressDeferredForServerRequest = false;
			if (providedSession.onDidStartServerRequest) {
				const handleServerRequest = ({ id, prompt, metadata, variableData, modelId, modelConfiguration, timestamp, isSystemInitiated, requestSource, artifactRequest, isHidden, isRequestHidden, systemInitiatedLabel, isTerminalRequest, resume, replacesRequestId, origin }: IChatSessionServerRequest) => {
					if (resume) {
						const request = model.getRequests().find(request => request.id === id);
						if (!request?.response) {
							throw new Error(`Cannot resume missing chat request: ${id}`);
						}
						request.response.reopen();
						streamingRequest = request;
						streamingResponseCompletedAt = undefined;
						streamingResponseCanceled = false;
						lastProgressLength = 0;
						ensureCancellationTracking();
						return;
					}
					// Complete any in-flight request
					if (streamingRequest?.response && !streamingRequest.response.isComplete) {
						completeStreamingResponse(true);
					}
					// Requests are applied in order, so a replaced request that arrived just before is already in the model.
					const replaced = replacesRequestId === undefined ? undefined : model.getRequests().find(request => request.id === replacesRequestId);
					if (replaced?.response?.isComplete) {
						// A replaced request without usage did not bill anything, so the session cost stays valid.
						model.removeRequest(replaced.id, replaced.response.usage ? ChatRequestRemovalReason.Removal : ChatRequestRemovalReason.Replacement);
					}

					// Create a new request in the model
					const agent = this.chatAgentService.getAgent(getChatSessionType(model.sessionResource));
					const parsedRequest = parsePrompt(prompt, agent, variableData);
					streamingRequest = model.addRequest(parsedRequest,
						variableData ?? { variables: [] },
						0, // attempt
						undefined, // modeInfo
						agent,
						undefined, // slashCommand
						undefined, // confirmation
						undefined, // locationData
						undefined, // attachments
						undefined, // isCompleteAddedRequest
						modelId,
						undefined, // userSelectedTools
						id,
						isSystemInitiated,
						systemInitiatedLabel,
						undefined, // terminalExecutionId
						isTerminalRequest,
						timestamp,
						isHidden,
						origin,
						isRequestHidden,
						requestSource,
						modelConfiguration,
						metadata,
						undefined,
						artifactRequest,
					);

					// Reset progress tracking for the new turn
					lastProgressLength = 0;

					// Ensure cancellation tracking is active
					ensureCancellationTracking();
				};
				restorer.setServerRequestHandler({
					handleRequest: handleServerRequest,
					handleRequestsApplied: () => {
						if (progressDeferredForServerRequest) {
							progressDeferredForServerRequest = false;
							processProgress(providedSession.progressObs?.get() ?? [], providedSession.isCompleteObs?.get() ?? false);
						}
					},
				});
			}

			// Mid-turn steering for streamed sessions: dispatch a queued Steering message immediately
			// (the provider POSTs it server-side) rather than waiting for the turn to complete, but only
			// when the in-flight request is the synthetic streamed-turn tracker (or none), never a real
			// request. Server-managed (agent-host) queues are drained by the server, so they're excluded.
			if (!this._isServerManagedQueue(model.sessionResource)) {
				let dispatchingImmediateSteer = false;
				const canImmediatelyDispatch = () => {
					if (!model.getPendingRequests().some(r => r.kind === ChatRequestQueueKind.Steering)) {
						return false;
					}
					const pending = this._pendingRequests.get(model.sessionResource);
					return !pending || this._syntheticPendingRequests.has(pending);
				};
				disposables.add(model.onDidChangePendingRequests(() => {
					if (dispatchingImmediateSteer || !canImmediatelyDispatch()) {
						return;
					}
					dispatchingImmediateSteer = true;
					// Defer past the in-progress addPendingRequest mutation to avoid re-entrancy.
					queueMicrotask(() => {
						dispatchingImmediateSteer = false;
						if (this._sessionModels.get(model.sessionResource) !== model || !canImmediatelyDispatch()) {
							return;
						}
						// Release the synthetic tracker so the queue processor can run, then dispatch.
						if (this._pendingRequests.has(model.sessionResource)) {
							this._pendingRequests.deleteAndDispose(model.sessionResource);
						}
						this.processNextPendingRequest(model);
						// Restore tracking when the dispatched request settles (stream still active).
						this._pendingRequests.get(model.sessionResource)?.responseCompletePromise?.finally(() => {
							if (this._sessionModels.get(model.sessionResource) === model && !(providedSession.isCompleteObs?.get() ?? false)) {
								ensureCancellationTracking();
							}
						});
					});
				}));
			}

			// Single autorun that streams progress for whichever request is current.
			disposables.add(autorun(reader => {
				const progressArray = providedSession.progressObs?.read(reader) ?? [];
				const isComplete = providedSession.isCompleteObs?.read(reader) ?? false;
				if (!restorer.hasUnappliedServerRequests) {
					processProgress(progressArray, isComplete);
				} else {
					progressDeferredForServerRequest = true;
				}
			}));
		} else {
			this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'notCancelable', source: 'remoteSession', ...getChatSessionTelemetryIds(model.sessionResource, this.agentHostConnectionsService) });
		}
	}

	async resendRequest(request: IChatRequestModel, options?: IChatSendRequestOptions, preserveRequestId = false, canRetry?: () => boolean): Promise<void> {
		if (isLocalChatSessionSubjectToManagedPolicy(request.session.sessionResource, request.session.initialLocation) && !this.policyInitialized) {
			await whenAccountPolicySettled(this.accountPolicyGateService);
		}
		const remoteSessionMutation = this.waitForRemoteSessionMutation(request.session.sessionResource);
		if (remoteSessionMutation) {
			await remoteSessionMutation;
		}
		const model = this._sessionModels.get(request.session.sessionResource);
		if (canRetry && model !== request.session) {
			return;
		}
		if (!model && model !== request.session) {
			throw new Error(`Unknown session: ${request.session.sessionResource}`);
		}
		if (model.isReadOnly.get() || model.isInputBlocked.get()) {
			return;
		}

		const decision = this.chatSessionService.confirmLegacySandboxMigration(model.sessionResource);
		if (decision && (!await decision || model.isReadOnly.get() || model.isInputBlocked.get())) {
			return;
		}

		const validation = canRetry && this.validateAgentModel(model, options);
		if (validation) {
			options = await validation;
		}
		const cts = this._pendingRequests.get(request.session.sessionResource);
		// Policy, history and migration waits can invalidate the retry target.
		if (canRetry && (cts || model.getPendingRequests().length || this._sessionModels.get(model.sessionResource) !== model
			|| model.lastRequest !== request || model.hasActiveRequest.get() || !canRetry())) {
			return;
		}
		if (cts) {
			this.trace('resendRequest', `Session ${request.session.sessionResource} already has a pending request, cancelling...`);
			cts.cancel();
		}

		const location = options?.location ?? model.initialLocation;
		const attempt = options?.attempt ?? 0;
		const enableCommandDetection = !options?.noCommandDetection;
		const requestedAgentId = options?.agentId ?? options?.agentIdSilent;
		const requestedAgent = requestedAgentId ? this.chatAgentService.getAgent(requestedAgentId) : undefined;
		if (requestedAgentId && !requestedAgent) {
			throw new Error('Unknown agent: ' + requestedAgentId);
		}
		const defaultAgent = requestedAgent ?? this.chatAgentService.getDefaultAgent(location, options?.modeInfo?.kind);
		if (canRetry && !defaultAgent) {
			this.logService.warn('resendRequest', 'No default agent available for retry');
			return;
		}

		const preservedRequest = preserveRequestId && request instanceof ChatRequestModel ? request : undefined;
		if (!preservedRequest) {
			model.removeRequest(request.id, ChatRequestRemovalReason.Resend);
		}

		const { onDidCreateResponse, ...requestOptions } = options ?? {};
		const resendOptions: IChatSendRequestOptions = {
			...requestOptions,
			metadata: options?.metadata ?? request.agentHostMetadata,
			locationData: request.locationData,
			attachedContext: request.attachedContext,
			// Keep how the original request was presented, e.g. as a terminal system notification. A caller can
			// replace these values; leaving one `undefined` keeps the original's, like `metadata` above.
			isSystemInitiated: options?.isSystemInitiated ?? request.isSystemInitiated,
			systemInitiatedLabel: options?.systemInitiatedLabel ?? request.systemInitiatedLabel,
			terminalExecutionId: options?.terminalExecutionId ?? request.terminalExecutionId,
			hideFromTranscript: options?.hideFromTranscript ?? (request.isHiddenFromTranscript ? true : undefined),
		};
		const result = this._sendRequestAsync(model, model.sessionResource, request.message, attempt, enableCommandDetection, defaultAgent!, location, resendOptions, preservedRequest, preserveRequestId ? request.id : undefined);
		if (onDidCreateResponse) {
			void result.responseCreatedPromise.then(response => onDidCreateResponse(response, 'sent')).catch(onUnexpectedError);
		}
		await result.responseCompletePromise;
	}

	private queuePendingRequest(model: ChatModel, sessionResource: URI, request: string, options: IChatSendRequestOptions, transferredMode?: IChatModelInputState['mode']): ChatSendResultQueued {
		const location = options.location ?? model.initialLocation;
		const parsedRequest = this.parseChatRequest(sessionResource, request, location, options);
		const requestModel = new ChatRequestModel({
			session: model,
			message: parsedRequest,
			variableData: { variables: options.attachedContext ?? [] },
			timestamp: Date.now(),
			modeInfo: options.modeInfo,
			locationData: options.locationData,
			attachedContext: options.attachedContext,
			modelId: options.userSelectedModelId,
			modelConfiguration: options.userSelectedModelConfiguration,
			userSelectedTools: options.userSelectedTools?.get(),
			isSystemInitiated: options.isSystemInitiated,
			isHiddenFromTranscript: options.hideFromTranscript,
			systemInitiatedLabel: options.systemInitiatedLabel,
			terminalExecutionId: options.terminalExecutionId,
			agentHostMetadata: options.metadata,
		});

		if (transferredMode) {
			model.inputModel.setState({ mode: transferredMode });
		}
		const deferred = new DeferredPromise<ChatSendResult>();
		this._queuedRequestDeferreds.set(requestModel.id, deferred);

		model.addPendingRequest(requestModel, options.queue ?? ChatRequestQueueKind.Queued, { ...options, queue: undefined });

		if (options.queue === ChatRequestQueueKind.Steering) {
			this.setYieldRequested(sessionResource);
		}

		this.trace('sendRequest', `Queued message for session ${sessionResource}`);
		return { kind: 'queued', deferred: deferred.p };
	}

	async sendRequest(sessionResource: URI, request: string, options?: IChatSendRequestOptions): Promise<ChatSendResult> {
		const { onDidCreateResponse, ...requestOptions } = options ?? {};
		const result = await this.sendRequestInternal(sessionResource, request, onDidCreateResponse ? requestOptions : options, true);
		if (onDidCreateResponse) {
			const response = result.kind === 'sent' ? result.data.responseCreatedPromise : Promise.resolve(undefined);
			// An observer must neither delay dispatch nor propagate failures into the request.
			void response.then(response => onDidCreateResponse(response, result.kind)).catch(onUnexpectedError);
		}
		return result;
	}

	private validateAgentModel(model: ChatModel, options: IChatSendRequestOptions | undefined): Promise<IChatSendRequestOptions | undefined> | undefined {
		const savedMode = model.inputModel.state.get()?.mode;
		const modeUri = options?.modeInfo?.modeInstructions?.uri
			?? (!options?.modeInfo && savedMode?.id && savedMode.id !== savedMode.kind ? URI.parse(savedMode.id) : undefined);
		if (modeUri && getChatSessionType(model.sessionResource) === localChatSessionType) {
			return this.promptsService.getCustomAgents(CancellationToken.None).then(agents => {
				const agent = agents.find(agent => agent.enabled && isEqual(agent.uri, modeUri));
				if (agent?.modelPolicy !== 'required' || !agent.model?.length) {
					return options;
				}
				const models = this.languageModelsService.getLanguageModelIds().flatMap(identifier => {
					const metadata = this.languageModelsService.lookupLanguageModel(identifier);
					return metadata && !metadata.targetChatSessionType && metadata.isUserSelectable !== false
						? [{ identifier, metadata }] : [];
				});
				const modelId = options?.userSelectedModelId ?? model.inputModel.state.get()?.selectedModel?.identifier;
				const error = getAgentModelPolicyError({ models: agent.model, required: true }, modelId, models);
				if (error) {
					this.logService.warn('[ChatService] Rejected request: selected agent requires an available authored model');
					throw new Error(error);
				}
				return { ...options, userSelectedModelId: modelId };
			});
		}
		return undefined;
	}

	private async sendRequestInternal(sessionResource: URI, request: string, options: IChatSendRequestOptions | undefined, isSubmission: boolean): Promise<ChatSendResult> {
		if (isLocalChatSessionSubjectToManagedPolicy(sessionResource, this._sessionModels.get(sessionResource)?.initialLocation ?? ChatAgentLocation.Chat) && !this.policyInitialized) {
			await whenAccountPolicySettled(this.accountPolicyGateService);
		}
		if (isSubmission || !this._sessionModels.has(sessionResource)) {
			const remoteSessionMutation = this.waitForRemoteSessionMutation(sessionResource);
			if (remoteSessionMutation) {
				await remoteSessionMutation;
			}
		}
		this.trace('sendRequest', `sessionResource: ${sessionResource.toString()}, message: ${request.substring(0, 20)}${request.length > 20 ? '[...]' : ''}}`);

		const hasExplicitFileOrImageAttachment = [...(options?.attachedContext ?? []), ...(options?.resolvedVariables ?? [])].some(isExplicitFileOrImageVariableEntry);
		if (!request.trim() && !hasExplicitFileOrImageAttachment && !options?.slashCommand && !options?.agentId && !options?.agentIdSilent) {
			this.trace('sendRequest', 'Rejected empty message');
			return { kind: 'rejected', reason: 'Empty message' };
		}

		let newSessionResource: URI | undefined;
		let transferredMode: IChatModelInputState['mode'] | undefined;
		const submittedModeKind = options?.modeInfo?.kind;
		const submittedModeId = options?.modeInfo?.isBuiltin ? submittedModeKind : options?.modeInfo?.modeInstructions?.uri?.toString();
		const submittedMode = submittedModeId && submittedModeKind ? { id: submittedModeId, kind: submittedModeKind } : undefined;

		// A late send may arrive on a stale untitled resource after it already
		// materialized into a real session but before the UI swapped to the real
		// resource. Re-target to the real resource so we don't materialize a
		// second session, and report it as a new session so the caller swaps its
		// UI from the untitled resource to the real one (mirroring the first send).
		const materializedReal = this.chatSessionService.getMaterializedSessionResource(sessionResource);
		if (materializedReal) {
			transferredMode = submittedMode ?? this._sessionModels.get(sessionResource)?.inputModel.state.get()?.mode;
			sessionResource = materializedReal;
			newSessionResource = materializedReal;
			if (isSubmission || !this._sessionModels.has(sessionResource)) {
				const remoteSessionMutation = this.waitForRemoteSessionMutation(sessionResource);
				if (remoteSessionMutation) {
					await remoteSessionMutation;
				}
			}
		}

		let model = this._sessionModels.get(sessionResource);
		if (!model) {
			throw new Error(`Unknown session: ${sessionResource}`);
		}
		if (model.isReadOnly.get() || model.isInputBlocked.get()) {
			return {
				kind: 'rejected',
				reason: model.isInputBlocked.get() ? 'Session input is blocked' : 'Session is read-only',
				...(newSessionResource ? { newSessionResource } : {}),
			};
		}

		const decision = this.chatSessionService.confirmLegacySandboxMigration(sessionResource);
		if (decision && !await decision) {
			return { kind: 'rejected', reason: localize('legacySandbox.cancelled', "Sandboxing choice canceled. No message was sent."), newSessionResource };
		}

		const validation = this.validateAgentModel(model, options);
		if (validation) {
			options = await validation;
		}

		const isEligibleRequest = (request: IChatRequestModel) => !request.isSystemInitiated && !request.isHiddenFromTranscript;
		const startsNewSession = !model.getRequests().some(isEligibleRequest)
			&& !model.getPendingRequests().some(pending => isEligibleRequest(pending.request));

		// Internally blank widgets use special sessions with an untitled- path.
		// We do not want these leaking out to the rest of code. On the first
		// send, convert the untitled session into a real session (idempotent
		// and serialized per untitled resource — see
		// `_materializeUntitledSession`) before processing the request.
		if (!model.hasRequests && isUntitledChatSession(sessionResource) && getChatSessionType(sessionResource) !== localChatSessionType) {
			const untitledMode = model.inputModel.state.get()?.mode;
			const materialized = await this._materializeUntitledSession(sessionResource, request, options, model);
			if (materialized) {
				model = materialized.model;
				sessionResource = materialized.sessionResource;
				newSessionResource = materialized.newSessionResource;
				transferredMode = submittedMode ?? untitledMode;
			}
		}
		if (model.isReadOnly.get() || model.isInputBlocked.get()) {
			return { kind: 'rejected', reason: model.isInputBlocked.get() ? 'Session input is blocked' : 'Session is read-only', newSessionResource };
		}

		const hasPendingRequest = this._pendingRequests.has(sessionResource);
		const isNewSession = startsNewSession && !this._modelsWithAcceptedRequests.has(model);
		const notifyAccepted = () => {
			if (isSubmission && !options?.isSystemInitiated && !options?.hideFromTranscript) {
				this._modelsWithAcceptedRequests.add(model);
				this._onDidAcceptRequest.fire({ chatSessionResource: sessionResource, isNewSession, modeInfo: options?.modeInfo, agentHostMessageOrigin: options?.agentHostMessageOrigin, text: request, queue: options?.queue, fromInput: options?.fromInput });
				const provider = this.chatSessionService.getChatSessionContribution(getChatSessionType(sessionResource))?.agentHostProviderId;
				if (isCopilotAgentHostProvider(provider)) {
					// Copilot harness submissions bypass the extension's legacy usage signal, including queued sends in either window.
					this.commandService.executeCommand('github.copilot.survey.signalUsage', 'agent.copilot')
						.catch(error => this.logService.warn('[CopilotSurvey] Failed to signal Copilot harness usage', error));
				}
			}
		};

		if (options?.queue) {
			const queued = this.queuePendingRequest(model, sessionResource, request, options, transferredMode);
			notifyAccepted();
			if (!options.pauseQueue) {
				this.processPendingRequests(sessionResource);
			}
			return queued;
		} else if (hasPendingRequest) {
			this.trace('sendRequest', `Session ${sessionResource} already has a pending request`);
			return { kind: 'rejected', reason: 'Request already in progress' };
		}

		const requests = model.getRequests();
		for (let i = requests.length - 1; i >= 0; i -= 1) {
			const request = requests[i];
			if (request.shouldBeRemovedOnSend) {
				if (request.shouldBeRemovedOnSend.afterUndoStop) {
					request.response?.finalizeUndoState();
				} else {
					await this.removeRequest(sessionResource, request.id);
				}
			}
		}

		const location = options?.location ?? model.initialLocation;
		const attempt = options?.attempt ?? 0;
		const defaultAgent = this.chatAgentService.getDefaultAgent(location, options?.modeInfo?.kind);
		if (!defaultAgent) {
			this.logService.warn('sendRequest', `No default agent for location ${location}`);
			return { kind: 'rejected', reason: 'No default agent available' };
		}

		const parsedRequest = this.parseChatRequest(sessionResource, request, location, options);
		const silentAgent = options?.agentIdSilent ? this.chatAgentService.getAgent(options.agentIdSilent) : undefined;
		const agent = silentAgent ?? parsedRequest.parts.find((r): r is ChatRequestAgentPart => r instanceof ChatRequestAgentPart)?.agent ?? defaultAgent;
		const agentSlashCommandPart = parsedRequest.parts.find((r): r is ChatRequestAgentSubcommandPart => r instanceof ChatRequestAgentSubcommandPart);

		// This method is only returning whether the request was accepted - don't block on the actual request
		if (transferredMode) {
			model.inputModel.setState({ mode: transferredMode });
		}
		const result: ChatSendResultSent = {
			kind: 'sent',
			newSessionResource,
			data: {
				...this._sendRequestAsync(model, sessionResource, parsedRequest, attempt, !options?.noCommandDetection, silentAgent ?? defaultAgent, location, options),
				agent,
				slashCommand: agentSlashCommandPart?.command,
			},
		};
		notifyAccepted();
		return result;
	}

	/**
	 * Converts an untitled contributed chat session into its real session on the
	 * first send and returns the real model/resource so the caller can re-target
	 * the request. Serialized per untitled resource: a first send stores an
	 * in-flight promise, and a concurrent second send awaits it and converges on
	 * the same real session (where the caller's pending-request check then rejects
	 * the duplicate) instead of minting a second real session.
	 *
	 * Returns `undefined` when no conversion happened — either there is no
	 * `newChatSessionItem` handler / the handler declined, or a concurrent
	 * materialization failed — in which case the caller keeps using the untitled
	 * session (the original behavior).
	 */
	private async _materializeUntitledSession(untitledResource: URI, request: string, options: IChatSendRequestOptions | undefined, untitledModel: ChatModel): Promise<{ model: ChatModel; sessionResource: URI; newSessionResource: URI } | undefined> {
		const inFlight = this._inFlightUntitledMaterializations.get(untitledResource);
		if (inFlight) {
			// A concurrent send is already materializing this untitled session.
			// Await its result and re-target the resulting real resource instead of
			// minting a second real session.
			const realResource = await inFlight;
			if (!realResource) {
				this.trace('materializeUntitledSession', `In-flight materialization of ${untitledResource.toString()} produced no real session; keeping untitled`);
				return undefined;
			}
			// The winner has already loaded the real model and retains a reference
			// to it, so look it up without acquiring (and leaking) an additional
			// reference per concurrent send.
			const realModel = this._sessionModels.get(realResource);
			if (!realModel) {
				this.info('materializeUntitledSession', `Joined in-flight materialization of ${untitledResource.toString()} but real model ${realResource.toString()} is missing; keeping untitled`);
				return undefined;
			}
			this.trace('materializeUntitledSession', `Concurrent send joined in-flight materialization ${untitledResource.toString()} -> ${realResource.toString()}`);
			return { model: realModel, sessionResource: realResource, newSessionResource: realResource };
		}

		// Track the materialization in-flight (keyed by the original untitled
		// resource) so a concurrent second send joins this one rather than creating
		// a duplicate real session. Store synchronously, before any await, so a
		// concurrent send reliably observes the in-flight materialization.
		const materialized = new DeferredPromise<URI | undefined>();
		this._inFlightUntitledMaterializations.set(untitledResource, materialized.p);
		try {
			const parsedRequest = this.parseChatRequest(untitledResource, request, options?.location ?? untitledModel.initialLocation, options);
			const commandPart = parsedRequest.parts.find((r): r is ChatRequestSlashCommandPart => r instanceof ChatRequestSlashCommandPart);
			const requestText = getPromptText(parsedRequest).message;

			// Snapshot the untitled session's options up front: they seed
			// `createNewChatSessionItem` below and are pushed onto the real session
			// once it loads. Capturing before those steps avoids reading them back
			// after the untitled entry may have changed during materialization.
			const initialSessionOptions = this.chatSessionService.getSessionOptions(untitledResource);

			const newItem = await this.chatSessionService.createNewChatSessionItem(getChatSessionType(untitledResource), { prompt: requestText, command: commandPart?.text, initialSessionOptions, untitledResource }, CancellationToken.None);
			if (!newItem) {
				materialized.complete(undefined);
				return undefined;
			}

			// Register the inverse alias before loading so session-option lookups
			// for the new resource resolve to the untitled session's options.
			this.chatSessionService.registerSessionResourceAlias(untitledResource, newItem.resource);

			// Do not dispose tempRef as per 6bc5ae80de9caffb21e9eb58e18b5ca24fa2d6e8
			// Join a concurrent load of the real session instead of restoring it twice.
			const tempRef = await this.acquireOrLoadSession(newItem.resource, untitledModel.initialLocation, CancellationToken.None, undefined, untitledModel.sessionTypeSelectionReason);
			const realModel = tempRef?.object as ChatModel | undefined;
			if (!realModel) {
				throw new Error(`Failed to load session for resource: ${newItem.resource}`);
			}

			// Update the new model's contributed session with initialSessionOptions
			// so that the agent receives them when invoked.
			if (initialSessionOptions) {
				this.chatSessionService.updateSessionOptions(realModel.sessionResource, initialSessionOptions);
			}

			// The real session continues the untitled conversation rather than replacing it, so the
			// model it was meant to run on carries over. The accepted caller transfers the submitted
			// mode after pending-request arbitration.
			realModel.inputModel.setIntendedModel(rekeyIntendedModel(untitledModel.inputModel.intendedModel, getChatSessionType(untitledResource), getChatSessionType(newItem.resource)));

			// Publish the forward mapping only after a successful load (see
			// `setMaterializedSessionResource`).
			this.chatSessionService.setMaterializedSessionResource(untitledResource, newItem.resource);
			materialized.complete(newItem.resource);
			// If this ever logs twice for the
			// same untitled resource (different real resources), a single send
			// produced duplicate sessions.
			this.info('materializeUntitledSession', `Materialized untitled session ${untitledResource.toString()} into real session ${newItem.resource.toString()}`);
			return { model: realModel, sessionResource: newItem.resource, newSessionResource: newItem.resource };
		} catch (err) {
			// Resolve (not reject) so a concurrent waiter degrades to the normal
			// untitled path rather than inheriting this failure, then propagate the
			// error to the originating caller. The forward mapping is only published
			// on success, so there is nothing to roll back here.
			materialized.complete(undefined);
			throw err;
		} finally {
			if (this._inFlightUntitledMaterializations.get(untitledResource) === materialized.p) {
				this._inFlightUntitledMaterializations.delete(untitledResource);
			}
		}
	}

	private getAttachmentCapabilitiesForParser(chatSessionType: string, agent: IChatAgentData | undefined): IChatAgentAttachmentCapabilities | undefined {
		return this.chatSessionService.getCapabilitiesForSessionType(chatSessionType) ?? agent?.capabilities;
	}

	private parseChatRequest(sessionResource: URI, request: string, location: ChatAgentLocation, options: IChatSendRequestOptions | undefined): IParsedChatRequest {
		let parserContext = options?.parserContext;
		let contextAgent = parserContext?.forcedAgent ?? parserContext?.selectedAgent;
		if (options?.agentId) {
			const agent = this.chatAgentService.getAgent(options.agentId);
			if (!agent) {
				throw new Error(`Unknown agent: ${options.agentId}`);
			}
			contextAgent = agent;
			parserContext = { ...parserContext, selectedAgent: agent, mode: options.modeInfo?.kind };
			const commandPart = options.slashCommand ? ` ${chatSubcommandLeader}${options.slashCommand}` : '';
			request = `${chatAgentLeader}${agent.name}${commandPart} ${request}`;
		} else if (options?.agentIdSilent && !parserContext?.forcedAgent) {
			// Resolve slash commands in the context of locked participant so its subcommands take precedence over global
			// slash commands with the same name.
			const silentAgent = this.chatAgentService.getAgent(options.agentIdSilent);
			if (silentAgent) {
				contextAgent = silentAgent;
				parserContext = { ...parserContext, forcedAgent: silentAgent };
			}
		}

		const attachmentCapabilities = parserContext?.attachmentCapabilities ?? this.getAttachmentCapabilitiesForParser(getChatSessionType(sessionResource), contextAgent);
		if (attachmentCapabilities) {
			parserContext = { ...parserContext, attachmentCapabilities };
		}
		const fallbackReferences = getAgentHostCompletionReferences(request, [...options?.attachedContext ?? [], ...options?.resolvedVariables ?? []]);
		if (fallbackReferences.length) {
			parserContext = { ...parserContext, fallbackReferences };
		}

		const parsedRequest = this.instantiationService.createInstance(ChatRequestParser).parseChatRequest(sessionResource, request, location, parserContext);
		return parsedRequest;
	}

	private refreshFollowupsCancellationToken(sessionResource: URI): CancellationToken {
		this._sessionFollowupCancelTokens.get(sessionResource)?.cancel();
		const newTokenSource = new CancellationTokenSource();
		this._sessionFollowupCancelTokens.set(sessionResource, newTokenSource);

		return newTokenSource.token;
	}

	private _sendRequestAsync(model: ChatModel, sessionResource: URI, parsedRequest: IParsedChatRequest, attempt: number, enableCommandDetection: boolean, defaultAgent: IChatAgentData, location: ChatAgentLocation, options?: IChatSendRequestOptions, preservedRequest?: ChatRequestModel, requestId?: string): IChatSendRequestResponseState {
		const followupsCancelToken = this.refreshFollowupsCancellationToken(sessionResource);
		let request: ChatRequestModel | undefined;
		const agentPart = parsedRequest.parts.find((r): r is ChatRequestAgentPart => r instanceof ChatRequestAgentPart);
		const agentSlashCommandPart = parsedRequest.parts.find((r): r is ChatRequestAgentSubcommandPart => r instanceof ChatRequestAgentSubcommandPart);
		const commandPart = parsedRequest.parts.find((r): r is ChatRequestSlashCommandPart => r instanceof ChatRequestSlashCommandPart);
		const requests = model.getRequests().filter(request => request !== preservedRequest);
		const isTerminalCommand = isTerminalCommandPrompt(parsedRequest.text, this.chatSessionService.getCapabilitiesForSessionType(getChatSessionType(sessionResource))?.terminalCommandPrefix);
		const requestTelemetry = this.instantiationService.createInstance(ChatRequestTelemetry, {
			agent: agentPart?.agent ?? defaultAgent,
			agentSlashCommandPart,
			commandPart,
			sessionResource: model.sessionResource,
			requestIndex: requests.length,
			sessionTypeSelectionReason: model.sessionTypeSelectionReason,
			location: model.initialLocation,
			options,
			enableCommandDetection,
			isVirtualWorkspace: isVirtualWorkspace(this.workspaceContextService.getWorkspace()),
			settingDefaultToCopilotHarness: this.configurationService.getValue<boolean>(ChatConfiguration.DefaultToCopilotHarness) ?? false,
			settingPreferCopilotHarness: this.configurationService.getValue<boolean>(ChatConfiguration.EditorPreferCopilotHarness) ?? false,
			settingLocalAgentEnabled: this.configurationService.getValue<boolean>(ChatConfiguration.EditorLocalAgentEnabled) ?? true,
			settingCopilotHarnessIntroductionMode: getCopilotHarnessIntroductionMode(this.configurationService),
		});

		let gotProgress = false;
		const requestType = commandPart ? 'slashCommand' : 'string';

		const responseCreated = new DeferredPromise<IChatResponseModel>();
		let responseCreatedComplete = false;
		function completeResponseCreated(): void {
			if (!responseCreatedComplete && request?.response) {
				responseCreated.complete(request.response);
				responseCreatedComplete = true;
			}
		}

		const store = new DisposableStore();
		const source = store.add(new CancellationTokenSource());
		const token = source.token;
		const sendRequestInternal = async () => {
			const progressCallback = (progress: IChatProgress[]) => {
				if (token.isCancellationRequested) {
					return;
				}

				if (!gotProgress) {
					markChat(sessionResource, ChatPerfMark.FirstToken);
				}
				gotProgress = true;

				for (let i = 0; i < progress.length; i++) {
					const isLast = i === progress.length - 1;
					const progressItem = progress[i];

					if (progressItem.kind === 'markdownContent') {
						this.trace('sendRequest', `Provider returned progress for session ${model.sessionResource}, ${progressItem.content.value.length} chars`);
					} else {
						this.trace('sendRequest', `Provider returned progress: ${JSON.stringify(progressItem)}`);
					}

					if (request) {
						model.acceptResponseProgress(request, progressItem, !isLast);
					}
				}
				completeResponseCreated();
			};

			let detectedAgent: IChatAgentData | undefined;
			let detectedCommand: IChatAgentCommand | undefined;

			// Gate /troubleshoot and the troubleshoot skill behind the file logging flag.
			{
				const fileLoggingEnabled = this.configurationService.getValue<boolean>(AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING);
				if (!fileLoggingEnabled) {
					const isTroubleshootCommand = agentSlashCommandPart?.command.name === TROUBLESHOOT_COMMAND_NAME;
					const hasTroubleshootSkill = options?.attachedContext?.some(v => {
						const uri = IChatRequestVariableEntry.toUri(v);
						return uri && (uri.scheme === COPILOT_SKILL_URI_SCHEME || uri.path.includes(TROUBLESHOOT_SKILL_PATH));
					});
					if (isTroubleshootCommand || hasTroubleshootSkill) {
						request = model.addRequest(parsedRequest, { variables: [] }, attempt, options?.modeInfo);
						completeResponseCreated();

						const settingsArg = encodeURIComponent(JSON.stringify(AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING));
						model.acceptResponseProgress(request, {
							kind: 'markdownContent',
							content: new MarkdownString(localize(
								'agentDebugLog.troubleshootDisabled',
								"The `{0}` skill requires `{1}` to be enabled. After enabling, reload the window to apply. [Enable in Settings](command:workbench.action.openSettings?{2})",
								TROUBLESHOOT_COMMAND_NAME,
								AGENT_DEBUG_LOG_FILE_LOGGING_ENABLED_SETTING,
								settingsArg
							), { isTrusted: { enabledCommands: ['workbench.action.openSettings'] } }),
						});
						model.setResponse(request, {});
						request.response?.complete();
						store.dispose();
						return;
					}
				}
			}

			// Collect hooks from hook .json files
			const collectHooks = async (): Promise<{ hooks: ChatRequestHooks | undefined; hasDisabledClaudeHooks: boolean }> => {
				let collectedHooks: ChatRequestHooks | undefined;
				let hasDisabledClaudeHooks = false;
				try {
					const hooksInfo = await this.promptsService.getHooks(token);
					if (hooksInfo) {
						collectedHooks = hooksInfo.hooks;
						hasDisabledClaudeHooks = hooksInfo.hasDisabledClaudeHooks;
					}
				} catch (error) {
					this.logService.warn('[ChatService] Failed to collect hooks:', error);
				}

				// Merge hooks from the selected custom agent's frontmatter (if any)
				const agentName = options?.modeInfo?.modeInstructions?.name;
				if (agentName) {
					try {
						const agents = await this.promptsService.getCustomAgents(token);
						const customAgent = agents.find(a => a.name === agentName && a.enabled);
						if (customAgent?.hooks) {
							collectedHooks = mergeHooks(collectedHooks, customAgent.hooks);
						}
					} catch (error) {
						this.logService.warn('[ChatService] Failed to collect agent hooks:', error);
					}
				}
				return { hooks: collectedHooks, hasDisabledClaudeHooks };
			};

			// Collect automatic instructions (.instructions.md, skills, etc.)
			const collectInstructions = async (): Promise<IChatRequestVariableEntry[]> => {
				const ctx = options?.instructionContext;
				if (!ctx) {
					return [];
				}
				// When the extension is responsible for instruction collection, skip the core path entirely.
				if (this.configurationService.getValue<boolean>(ChatConfiguration.CollectInstructionsInExtension) === true) {
					return [];
				}
				markChat(sessionResource, ChatPerfMark.WillCollectInstructions);
				try {
					// Seed the variable set with existing attachments so that
					// applyTo pattern matching and referenced-instruction
					// resolution can see them. We filter them back out below
					// to return only the entries that were newly added.
					const variableSet = new ChatRequestVariableSet(options?.attachedContext);
					const computer = this.instantiationService.createInstance(ComputeAutomaticInstructions, ctx.modeKind, ctx.enabledTools, ctx.enabledSubAgents, getChatSessionType(sessionResource));
					await computer.collect(variableSet, token);
					// Return only the entries that were added by instruction collection
					const originalIds = new Set((options?.attachedContext ?? []).map(v => v.id));
					return variableSet.asArray().filter(v => !originalIds.has(v.id));
				} catch (err) {
					if (!isCancellationError(err)) {
						this.logService.error('[ChatService] Failed to collect instructions:', err);
					}
					return [];
				} finally {
					markChat(sessionResource, ChatPerfMark.DidCollectInstructions);
				}
			};

			const stopWatch = new StopWatch(false);
			store.add(token.onCancellationRequested(() => {
				this.trace('sendRequest', `Request for session ${model.sessionResource} was cancelled`);
				if (!request) {
					return;
				}

				requestTelemetry.complete({
					timeToFirstProgress: undefined,
					result: 'cancelled',
					// Normally timings happen inside the EH around the actual provider. For cancellation we can measure how long the user waited before cancelling
					totalTime: stopWatch.elapsed(),
					requestType,
					detectedAgent,
					request,
				});

				model.cancelRequest(request);
			}));

			try {
				let rawResult: IChatAgentResult | null | undefined;
				let agentOrCommandFollowups: Promise<IChatFollowup[] | undefined> | undefined = undefined;
				if (agentPart || (defaultAgent && !commandPart)) {
					// --- Step 1: Create or reuse the request model immediately (before any awaits) ---
					// New requests become visible immediately; preserved requests remain mounted and reopen synchronously.
					const initialAgent = agentPart?.agent ?? defaultAgent;
					const initialCommand = agentSlashCommandPart?.command;
					const initVariableData: IChatRequestVariableData = { variables: [] };
					const modelConfiguration = options?.userSelectedModelConfiguration ?? (options?.userSelectedModelId ? this.languageModelsService.getModelConfiguration(options.userSelectedModelId) : undefined);
					request = preservedRequest ?? model.addRequest(parsedRequest, initVariableData, attempt, options?.modeInfo, initialAgent, initialCommand, options?.confirmation, options?.locationData, options?.attachedContext, undefined, options?.userSelectedModelId, options?.userSelectedTools?.get(), requestId, options?.isSystemInitiated, options?.systemInitiatedLabel, options?.terminalExecutionId, isTerminalCommand, undefined, options?.hideFromTranscript, undefined, undefined, undefined, modelConfiguration, options?.metadata);
					preservedRequest?.response?.reopen();
					const thisRequest = request;
					completeResponseCreated();

					// --- Step 2: Collect request context in parallel (after UI is shown) ---
					const [hooksResult, instructionEntries] = await Promise.all([
						collectHooks(),
						collectInstructions(),
					]);
					const collectedHooks = hooksResult.hooks;
					const hasDisabledClaudeHooks = hooksResult.hasDisabledClaudeHooks;

					// --- Step 3: Merge instructions and resolved variables into variableData ---
					const allContext = this.prepareContext(request.attachedContext);
					if (instructionEntries.length > 0) {
						allContext.push(...instructionEntries);
					}

					// Store only non-instruction variables on the model.
					// Automatically-added promptText entries (~33 KB each) are
					// ephemeral — re-collected every turn, never rendered in
					// the UI, and not needed in serialized session history.
					const storedVariables = allContext.filter(v => !(isPromptTextVariableEntry(v) && v.automaticallyAdded));
					model.updateRequest(request, { variables: storedVariables }, options?.metadata);

					// The full set (including instructions) is passed to the
					// agent request only — not stored on the request model.
					let variableData: IChatRequestVariableData = { variables: allContext };

					// Merge resolved variables (e.g. images from directories) for the
					// agent request only - they are not stored on the request model.
					if (options?.resolvedVariables?.length) {
						variableData = { variables: [...variableData.variables, ...options.resolvedVariables] };
					}

					const promptTextResult = getPromptText(request.message);
					variableData = updateRanges(variableData, promptTextResult); // TODO bit of a hack
					const message = promptTextResult.message;

					// --- Step 4: Build the agent request object ---
					const buildAgentRequest = (agent: IChatAgentData, command?: IChatAgentCommand, enableCommandDetection?: boolean, isParticipantDetected?: boolean): IChatAgentRequest => {
						const agentRequest: IChatAgentRequest = {
							sessionResource: model.sessionResource,
							requestId: thisRequest.id,
							agentId: agent.id,
							message,
							command: command?.name,
							variables: variableData,
							enableCommandDetection,
							isParticipantDetected,
							attempt,
							location,
							locationData: thisRequest.locationData,
							acceptedConfirmationData: options?.acceptedConfirmationData,
							rejectedConfirmationData: options?.rejectedConfirmationData,
							agentHostSessionConfig: options?.agentHostSessionConfig,
							agentHostMessageOrigin: options?.agentHostMessageOrigin,
							metadata: options?.metadata ?? thisRequest.agentHostMetadata,
							userSelectedModelId: options?.userSelectedModelId,
							modelConfiguration,
							userSelectedTools: options?.userSelectedTools?.get(),
							modeInstructions: options?.modeInfo?.modeInstructions,
							permissionLevel: options?.modeInfo?.permissionLevel,
							editedFileEvents: thisRequest.editedFileEvents,
							hooks: collectedHooks,
							hasHooksEnabled: !!collectedHooks && Object.values(collectedHooks).some(arr => arr.length > 0),
							isVoiceModeInput: options?.isVoiceModeInput,
							isSystemInitiated: options?.isSystemInitiated,
							hideFromTranscript: options?.hideFromTranscript,
							workingDirectory: model.workingDirectory,
						};

						let isInitialTools = true;

						store.add(autorun(reader => {
							const tools = options?.userSelectedTools?.read(reader);
							if (isInitialTools) {
								isInitialTools = false;
								return;
							}

							if (tools && request) {
								this.chatAgentService.setRequestTools(agent.id, request.id, tools);
								// in case the request has not been sent out yet:
								agentRequest.userSelectedTools = tools;
							}
						}));

						return agentRequest;
					};

					// --- Step 5: Participant detection ---
					if (
						this.configurationService.getValue('chat.detectParticipant.enabled') !== false &&
						this.chatAgentService.hasChatParticipantDetectionProviders() &&
						!agentPart &&
						!commandPart &&
						!agentSlashCommandPart &&
						enableCommandDetection &&
						location !== ChatAgentLocation.EditorInline &&
						options?.modeInfo?.kind !== ChatModeKind.Agent &&
						options?.modeInfo?.kind !== ChatModeKind.Edit &&
						!options?.agentId &&
						!options?.agentIdSilent
					) {
						// We have no agent or command to scope history with, pass the full history to the participant detection provider
						const defaultAgentHistory = this.getHistoryEntriesFromModel(requests, location, defaultAgent.id);
						const chatAgentRequest = buildAgentRequest(defaultAgent, undefined, enableCommandDetection, false);

						const result = await this.chatAgentService.detectAgentOrCommand(chatAgentRequest, defaultAgentHistory, { location }, token);
						if (result && this.chatAgentService.getAgent(result.agent.id)?.locations?.includes(location)) {
							// Update the response in the ChatModel to reflect the detected agent and command
							request?.response?.setAgent(result.agent, result.command);
							detectedAgent = result.agent;
							detectedCommand = result.command;
						}
					}

					const agent = (detectedAgent ?? agentPart?.agent ?? defaultAgent)!;
					const command = detectedCommand ?? agentSlashCommandPart?.command;

					await this.extensionService.activateByEvent(`onChatParticipant:${agent.id}`);

					// Recompute history in case the agent or command changed
					const history = this.getHistoryEntriesFromModel(requests, location, agent.id);
					const requestProps = buildAgentRequest(agent, command, enableCommandDetection, !!detectedAgent);
					this.generateInitialChatTitleIfNeeded(model, requestProps, defaultAgent, token);
					const pendingRequest = this._pendingRequests.get(sessionResource);
					if (pendingRequest) {
						let yieldForwardedRequestId: string | undefined;
						store.add(autorun(reader => {
							const yieldRequested = pendingRequest.yieldRequested.read(reader);
							if (request) {
								yieldForwardedRequestId = yieldRequested ? request.id : undefined;
								this.chatAgentService.setYieldRequested(agent.id, request.id, yieldRequested);
							}
						}));
						// Clear a forwarded yield when the request ends, including when the agent was never invoked
						store.add(toDisposable(() => {
							if (yieldForwardedRequestId) {
								this.chatAgentService.setYieldRequested(agent.id, yieldForwardedRequestId, false);
							}
						}));
						pendingRequest.requestId ??= requestProps.requestId;
						if (pendingRequest.requestId) {
							this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'add', source: 'sendRequestId', requestId: pendingRequest.requestId, ...getChatSessionTelemetryIds(sessionResource, this.agentHostConnectionsService) });
						}
					}

					// Check for disabled Claude Code hooks and notify the user once per workspace.
					// Only set the flag when actually showing the hint, so the setup agent flow
					// (which may resend requests) doesn't consume the flag before the real request runs.
					const disabledClaudeHooksDismissedKey = 'chat.disabledClaudeHooks.notification';
					if (hasDisabledClaudeHooks && !this.storageService.getBoolean(disabledClaudeHooksDismissedKey, StorageScope.WORKSPACE)) {
						this.storageService.store(disabledClaudeHooksDismissedKey, true, StorageScope.WORKSPACE, StorageTarget.USER);
						progressCallback([{ kind: 'disabledClaudeHooks' }]);
					}

					if (isLocalChatSessionSubjectToManagedPolicy(sessionResource, model.initialLocation) && this.managedPolicy.get()) {
						throw new ErrorNoTelemetry(managedPolicyRequiresAgentHostMessage());
					}
					// MCP autostart: only run for native VS Code sessions (sidebar, new editors) but not for extension contributed sessions that have inputType set.
					if (model.canUseTools) {
						const autostartResult = new ChatMcpServersStarting(this.mcpService.autostart(token));
						if (!autostartResult.isEmpty) {
							progressCallback([autostartResult]);
							await autostartResult.wait();
						}
					}

					if (isLocalChatSessionSubjectToManagedPolicy(sessionResource, model.initialLocation) && this.managedPolicy.get()) {
						throw new ErrorNoTelemetry(managedPolicyRequiresAgentHostMessage());
					}
					const agentResult = await this.chatAgentService.invokeAgent(agent.id, requestProps, progressCallback, history, token);
					rawResult = agentResult;
					agentOrCommandFollowups = this.chatAgentService.getFollowups(agent.id, requestProps, agentResult, history, followupsCancelToken);
				} else if (commandPart && this.chatSlashCommandService.hasCommand(commandPart.slashCommand.command, getChatSessionType(model.sessionResource))) {
					if (commandPart.slashCommand.silent !== true) {
						request = model.addRequest(parsedRequest, { variables: [] }, attempt, options?.modeInfo);
						completeResponseCreated();
					}
					// contributed slash commands
					// TODO: spell this out in the UI
					const history: IChatMessage[] = [];
					for (const modelRequest of model.getRequests()) {
						if (!modelRequest.response) {
							continue;
						}
						history.push({ role: ChatMessageRole.User, content: [{ type: 'text', value: modelRequest.message.text }] });
						history.push({ role: ChatMessageRole.Assistant, content: [{ type: 'text', value: modelRequest.response.response.toString() }] });
					}
					const message = parsedRequest.text;
					const commandResult = await this.chatSlashCommandService.executeCommand(commandPart.slashCommand.command, message.substring(commandPart.slashCommand.command.length + 1).trimStart(), new Progress<IChatProgress>(p => {
						progressCallback([p]);
					}), history, location, model.sessionResource, token, options, { input: message });
					options?.onDidExecuteSlashCommand?.();
					agentOrCommandFollowups = Promise.resolve(commandResult?.followUp);
					rawResult = {};

				} else {
					throw new Error(`Cannot handle request`);
				}

				if ((token.isCancellationRequested && !rawResult)) {
					return;
				} else if (!request) {
					// Silent slash command completed successfully — allow queued
					// requests to proceed.
					shouldProcessPending = !token.isCancellationRequested;
					return;
				} else {
					if (!rawResult) {
						this.trace('sendRequest', `Provider returned no response for session ${model.sessionResource}`);
						rawResult = { errorDetails: { message: localize('emptyResponse', "Provider returned null response") } };
					}

					const result = rawResult.errorDetails?.responseIsFiltered ? 'filtered' :
						rawResult.errorDetails && gotProgress ? 'errorWithOutput' :
							rawResult.errorDetails ? 'error' :
								'success';

					requestTelemetry.complete({
						timeToFirstProgress: rawResult.timings?.firstProgress,
						totalTime: rawResult.timings?.totalElapsed,
						result,
						requestType,
						detectedAgent,
						request,
					});

					model.setResponse(request, rawResult);
					completeResponseCreated();
					this.trace('sendRequest', `Provider returned response for session ${model.sessionResource}`);

					if (rawResult.errorDetails?.isRateLimited) {
						this.chatEntitlementService.markAnonymousRateLimited();
					}

					shouldProcessPending = !rawResult.errorDetails
						&& !token.isCancellationRequested
						&& !request.response?.response.value.some(v => v.kind === 'confirmation' && !v.isUsed);
					request.response?.complete();

					if (agentOrCommandFollowups) {
						const completedRequest = request;
						agentOrCommandFollowups.then(followups => {
							model.setFollowups(completedRequest, followups);
							const commandForTelemetry = agentSlashCommandPart ? agentSlashCommandPart.command.name : commandPart?.slashCommand.command;
							this._chatServiceTelemetry.retrievedFollowups(model.sessionResource, agentPart?.agent.id ?? '', commandForTelemetry, followups?.length ?? 0);
						});
					}
				}
			} catch (err) {
				this.logService.error(`Error while handling chat request: ${toErrorMessage(err, true)}`);
				if (request) {
					requestTelemetry.complete({
						timeToFirstProgress: undefined,
						totalTime: undefined,
						result: 'error',
						requestType,
						detectedAgent,
						request,
					});
					const rawResult: IChatAgentResult = { errorDetails: { message: err.message } };
					model.setResponse(request, rawResult);
					completeResponseCreated();
					request.response?.complete();
				}
			} finally {
				store.dispose();
			}
		};
		let shouldProcessPending = false;
		const rawResponsePromise = sendRequestInternal();
		// Note- requestId is not known at this point, assigned later
		const cancellableRequest = this.instantiationService.createInstance(CancellableRequest, source, undefined, rawResponsePromise, options);
		this._pendingRequests.set(model.sessionResource, cancellableRequest);
		this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'add', source: 'sendRequest', ...getChatSessionTelemetryIds(model.sessionResource, this.agentHostConnectionsService) });
		rawResponsePromise.finally(() => {
			markChat(sessionResource, ChatPerfMark.RequestComplete);
			clearChatMarks(sessionResource);
			if (this._pendingRequests.get(model.sessionResource) === cancellableRequest) {
				this._pendingRequests.deleteAndDispose(model.sessionResource);
				this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'remove', source: 'sendRequestComplete', requestId: cancellableRequest.requestId, ...getChatSessionTelemetryIds(model.sessionResource, this.agentHostConnectionsService) });
			}
			// Process the next pending request from the queue if any
			if (shouldProcessPending) {
				this.processNextPendingRequest(model);
			}
		});
		this._onDidSubmitRequest.fire({ chatSessionResource: model.sessionResource, message: parsedRequest, attachedContext: options?.attachedContext });
		return {
			responseCreatedPromise: responseCreated.p,
			responseCompletePromise: rawResponsePromise,
		};
	}

	processPendingRequests(sessionResource: URI): void {
		const refresh = this._remoteSessionRestorers.get(sessionResource)?.historyRefresh;
		if (refresh) {
			void refresh.then(
				() => this.processPendingRequests(sessionResource),
				error => {
					if (!isCancellationError(error)) {
						this.logService.error(`ChatService#processPendingRequests: failed to refresh history for ${sessionResource.toString()}`, error);
					}
				}
			);
			return;
		}
		const model = this._sessionModels.get(sessionResource);
		if (model && !this._pendingRequests.has(sessionResource)) {
			this.processNextPendingRequest(model);
		}
	}

	/**
	 * Returns true if the session is backed by an agent host server, which
	 * controls queued-message dequeuing on the server side.
	 *
	 * This also holds for a model created while its session's contribution was
	 * registered, after that contribution goes away. A model can outlive the
	 * registration: when a remote connection is replaced, its contribution is
	 * unregistered before its sessions finish their in-flight turn, and the
	 * queue they mirror still belongs to the host.
	 */
	private _isServerManagedQueue(sessionResource: URI): boolean {
		const model = this._sessionModels.get(sessionResource);
		if (this._hasAgentHostContribution(sessionResource)) {
			if (model) {
				this._serverManagedQueueModels.add(model);
			}
			return true;
		}
		return !!model && this._serverManagedQueueModels.has(model);
	}

	private _hasAgentHostContribution(sessionResource: URI): boolean {
		return this.chatSessionService.getChatSessionContribution(getChatSessionType(sessionResource))?.agentHostProviderId !== undefined;
	}

	/**
	 * Process the next pending request from the model's queue, if any.
	 * Called after a request completes to continue processing queued requests.
	 * Multiple consecutive steering requests are combined into a single request.
	 */
	private processNextPendingRequest(model: ChatModel): void {
		if (model.isInputBlocked.get()) {
			return;
		}
		// Agent host sessions delegate queue management to the server.
		// The server dispatches ChatTurnStarted with queuedMessageId when
		// it consumes a queued message, so the client should not dequeue eagerly.
		if (this._isServerManagedQueue(model.sessionResource)) {
			return;
		}

		// Dequeue consecutive steering requests from the same initiator and combine them into one
		const steeringRequests = model.dequeueSteeringBatch();

		// Then dequeue a single non-steering request if no steering was found
		const nextQueued = steeringRequests.length === 0 ? model.dequeuePendingRequest() : undefined;

		const allRequests = steeringRequests.length > 0 ? steeringRequests : (nextQueued ? [nextQueued] : []);
		if (allRequests.length === 0) {
			return;
		}

		this.trace('processNextPendingRequest', `Processing ${allRequests.length} queued request(s) for session ${model.sessionResource}`);

		// Collect and remove all deferreds
		const deferreds: DeferredPromise<ChatSendResult>[] = [];
		for (const req of allRequests) {
			const deferred = this._queuedRequestDeferreds.get(req.request.id);
			this._queuedRequestDeferreds.delete(req.request.id);
			if (deferred) {
				deferreds.push(deferred);
			}
		}

		// Build send options from the first request, combining attachments from all
		const firstRequest = allRequests[0];
		const isSystemInitiated = firstRequest.sendOptions.isSystemInitiated && allRequests.every(req => req.sendOptions.isSystemInitiated);

		// Preserve terminal correlation only when all merged requests agree on the
		// same terminal. With subagents, multiple terminals can queue steering
		// requests simultaneously — picking one arbitrarily would misattribute the
		// notification, so we drop the ID when they conflict.
		const terminalIds = new Set(allRequests.map(req => req.sendOptions.terminalExecutionId).filter((id): id is string => !!id));
		if (terminalIds.size > 1) {
			this.info('processNextPendingRequest', `Dropping terminalExecutionId: ${terminalIds.size} conflicting terminal IDs (${[...terminalIds].join(', ')})`);
		}
		const mergedTerminalExecutionId = terminalIds.size === 1 ? [...terminalIds][0] : undefined;

		const sendOptions: IChatSendRequestOptions = {
			...firstRequest.sendOptions,
			isSystemInitiated,
			systemInitiatedLabel: isSystemInitiated ? firstRequest.sendOptions.systemInitiatedLabel : undefined,
			terminalExecutionId: mergedTerminalExecutionId,
			attachedContext: allRequests.flatMap(req => req.request.variableData.variables.slice()),
		};

		const location = sendOptions.location ?? sendOptions.locationData?.type ?? model.initialLocation;
		const defaultAgent = this.chatAgentService.getDefaultAgent(location, sendOptions.modeInfo?.kind);
		if (!defaultAgent) {
			this.logService.warn('processNextPendingRequest', `No default agent for location ${location}`);
			for (const deferred of deferreds) {
				deferred.complete({ kind: 'rejected', reason: 'No default agent available' });
			}
			return;
		}

		// For multiple steering requests, combine texts and re-parse; otherwise use as-is
		let parsedRequest: IParsedChatRequest;
		try {
			if (allRequests.length > 1) {
				const combinedText = allRequests.map(req => req.request.message.text).join('\n\n');
				// message.text already includes agent/slash-command prefixes from the
				// original parse, so clear them to avoid double-prefixing.
				parsedRequest = this.parseChatRequest(model.sessionResource, combinedText, location, {
					...sendOptions,
					agentId: undefined,
					slashCommand: undefined,
				});
			} else {
				parsedRequest = firstRequest.request.message;
			}
		} catch (err) {
			this.logService.error('processNextPendingRequest: failed to parse combined chat request', err);
			const reason = toErrorMessage(err);
			for (const deferred of deferreds) {
				deferred.complete({ kind: 'rejected', reason });
			}
			return;
		}

		const silentAgent = sendOptions.agentIdSilent ? this.chatAgentService.getAgent(sendOptions.agentIdSilent) : undefined;
		const agent = silentAgent ?? parsedRequest.parts.find((r): r is ChatRequestAgentPart => r instanceof ChatRequestAgentPart)?.agent ?? defaultAgent;
		const agentSlashCommandPart = parsedRequest.parts.find((r): r is ChatRequestAgentSubcommandPart => r instanceof ChatRequestAgentSubcommandPart);

		const responseState = this._sendRequestAsync(model, model.sessionResource, parsedRequest, firstRequest.request.attempt, !sendOptions.noCommandDetection, silentAgent ?? defaultAgent, location, sendOptions);
		// Steering from the other initiator is still queued, so this request should yield to it.
		if (steeringRequests.length > 0 && model.getPendingRequests().some(r => r.kind === ChatRequestQueueKind.Steering)) {
			this.setYieldRequested(model.sessionResource);
		}

		const result: ChatSendResultSent = {
			kind: 'sent',
			data: {
				...responseState,
				agent,
				slashCommand: agentSlashCommandPart?.command,
			},
		};
		for (const deferred of deferreds) {
			deferred.complete(result);
		}
	}

	private generateInitialChatTitleIfNeeded(model: ChatModel, request: IChatAgentRequest, defaultAgent: IChatAgentData, token: CancellationToken): void {
		// Generate a title only for the first request, and only via the default agent.
		// Use a single-entry history based on the current request (no full chat history).
		if (model.getRequests().length !== 1 || model.customTitle) {
			return;
		}

		const singleEntryHistory: IChatAgentHistoryEntry[] = [{
			request,
			response: [],
			result: {}
		}];
		const generate = async () => {
			const title = await this.chatAgentService.getChatTitle(defaultAgent.id, singleEntryHistory, token);
			if (title && !model.customTitle) {
				model.setCustomTitle(title);
			}
		};
		void generate();
	}

	private prepareContext(attachedContextVariables: IChatRequestVariableEntry[] | undefined): IChatRequestVariableEntry[] {
		attachedContextVariables ??= [];

		// "reverse", high index first so that replacement is simple
		attachedContextVariables.sort((a, b) => {
			// If either range is undefined, sort it to the back
			if (!a.range && !b.range) {
				return 0; // Keep relative order if both ranges are undefined
			}
			if (!a.range) {
				return 1; // a goes after b
			}
			if (!b.range) {
				return -1; // a goes before b
			}
			return b.range.start - a.range.start;
		});

		return attachedContextVariables;
	}

	private getHistoryEntriesFromModel(requests: IChatRequestModel[], location: ChatAgentLocation, forAgentId: string): IChatAgentHistoryEntry[] {
		const history: IChatAgentHistoryEntry[] = [];
		const agent = this.chatAgentService.getAgent(forAgentId);
		for (const request of requests) {
			if (!request.response) {
				continue;
			}

			if (forAgentId !== request.response.agent?.id && !agent?.isDefault && !agent?.canAccessPreviousChatHistory) {
				// An agent only gets to see requests that were sent to this agent.
				// The default agent (the undefined case), or agents with 'canAccessPreviousChatHistory', get to see all of them.
				continue;
			}

			// Do not save to history inline completions
			if (location === ChatAgentLocation.EditorInline) {
				continue;
			}

			const promptTextResult = getPromptText(request.message);
			const historyRequest: IChatAgentRequest = {
				sessionResource: request.session.sessionResource,
				requestId: request.id,
				agentId: request.response.agent?.id ?? '',
				message: promptTextResult.message,
				command: request.response.slashCommand?.name,
				variables: updateRanges(request.variableData, promptTextResult), // TODO bit of a hack
				location: ChatAgentLocation.Chat,
				editedFileEvents: request.editedFileEvents,
				modeInstructions: request.modeInfo?.modeInstructions,
				isSystemInitiated: request.isSystemInitiated,
			};
			history.push({ request: historyRequest, response: toChatHistoryContent(request.response.response.value), result: request.response.result ?? {} });
		}

		return history;
	}

	async removeRequest(sessionResource: URI, requestId: string): Promise<void> {
		const model = this._sessionModels.get(sessionResource);
		if (!model) {
			throw new Error(`Unknown session: ${sessionResource}`);
		}

		const pendingRequest = this._pendingRequests.get(sessionResource);
		if (pendingRequest?.requestId === requestId) {
			pendingRequest.cancel();
			this._pendingRequests.deleteAndDispose(sessionResource);
			this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'remove', source: 'removeRequest', requestId, ...getChatSessionTelemetryIds(model.sessionResource, this.agentHostConnectionsService) });
		}

		model.removeRequest(requestId);
	}

	async adoptRequest(sessionResource: URI, request: IChatRequestModel) {
		if (!(request instanceof ChatRequestModel)) {
			throw new TypeError('Can only adopt requests of type ChatRequestModel');
		}
		const target = this._sessionModels.get(sessionResource);
		if (!target) {
			throw new Error(`Unknown session: ${sessionResource}`);
		}

		const oldOwner = request.session;
		target.adoptRequest(request);

		if (request.response && !request.response.isComplete) {
			const cts = this._pendingRequests.deleteAndLeak(oldOwner.sessionResource);
			if (cts) {
				cts.requestId = request.id;
				this._pendingRequests.set(target.sessionResource, cts);
				this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'remove', source: 'adoptRequest', requestId: request.id, ...getChatSessionTelemetryIds(oldOwner.sessionResource, this.agentHostConnectionsService) });
				this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'add', source: 'adoptRequest', requestId: request.id, ...getChatSessionTelemetryIds(target.sessionResource, this.agentHostConnectionsService) });
			}
		}
	}

	async addCompleteRequest(sessionResource: URI, message: IParsedChatRequest | string, variableData: IChatRequestVariableData | undefined, attempt: number | undefined, response: IChatCompleteResponse): Promise<void> {
		this.trace('addCompleteRequest', `message: ${message}`);

		const model = this._sessionModels.get(sessionResource);
		if (!model) {
			throw new Error(`Unknown session: ${sessionResource}`);
		}

		const parsedRequest = typeof message === 'string' ?
			this.instantiationService.createInstance(ChatRequestParser).parseChatRequest(sessionResource, message) :
			message;
		const request = model.addRequest(parsedRequest, variableData || { variables: [] }, attempt ?? 0, undefined, undefined, undefined, undefined, undefined, undefined, true);
		if (typeof response.message === 'string') {
			// TODO is this possible?
			model.acceptResponseProgress(request, { content: new MarkdownString(response.message), kind: 'markdownContent' });
		} else {
			for (const part of response.message) {
				model.acceptResponseProgress(request, part, true, true /* restored */);
			}
		}
		model.setResponse(request, response.result || {});
		if (response.followups !== undefined) {
			model.setFollowups(request, response.followups);
		}
		request.response?.complete();
	}

	cancelCurrentRequestForSession(sessionResource: URI, source?: string): Promise<void> {
		return this.cancelCurrentRequest(sessionResource, source, true);
	}

	/**
	 * @param dropQueuedSystemNotifications Whether to remove the system notifications waiting in the queue,
	 * such as a background terminal command that completed while the request ran. A request that was stopped
	 * does not send the queue when it ends, and run_in_terminal drops the notifications that arrive once the
	 * user stopped the agent. The ones queued before the stop would otherwise stay pending, and the user's next
	 * message would first ask whether to keep them.
	 */
	private async cancelCurrentRequest(sessionResource: URI, source: string | undefined, dropQueuedSystemNotifications: boolean): Promise<void> {
		this.trace('cancelCurrentRequestForSession', `session: ${sessionResource}`);
		const pendingRequest = this._pendingRequests.get(sessionResource);
		if (!pendingRequest) {
			if (source !== 'archive') {
				const model = this._sessionModels.get(sessionResource);
				const requestInProgress = model?.requestInProgress.get();
				const pendingRequestsCount = model?.getPendingRequests().length ?? 0;
				const lastRequest = model?.lastRequest;
				this.telemetryService.publicLog2<ChatStopCancellationNoopEvent, ChatStopCancellationNoopClassification>(ChatStopCancellationNoopEventName, {
					source: source ?? 'chatService',
					reason: 'noPendingRequest',
					requestInProgress: requestInProgress === undefined ? 'unknown' : requestInProgress ? 'true' : 'false',
					pendingRequests: pendingRequestsCount,
					sessionScheme: sessionResource.scheme,
					lastRequestId: lastRequest?.id,
					chatSessionId: chatSessionResourceToId(sessionResource),
				});
				this.info('cancelCurrentRequestForSession', `No pending request was found for session ${sessionResource}. requestInProgress=${requestInProgress ?? 'unknown'}, pendingRequests=${pendingRequestsCount}`);
			}
			return;
		}

		const responseCompletePromise = pendingRequest.responseCompletePromise;
		const activeRequest = this._sessionModels.get(sessionResource)?.lastRequest;
		// Loaded and server-initiated turns have synthetic cancellation tokens without a request ID.
		const requestId = pendingRequest.requestId ?? (activeRequest?.response?.isInProgress ? activeRequest.id : undefined);
		const sessionTelemetry = getChatSessionTelemetryIds(sessionResource, this.agentHostConnectionsService);
		pendingRequest.cancel();

		// Drop the queued system notifications while the stopped request is still the session's in-flight
		// request: a streamed session sends queued steering as soon as its queue changes with no request in
		// flight, which would send the user's remaining steering message right after the stop.
		const sessionModel = this._sessionModels.get(sessionResource);
		if (dropQueuedSystemNotifications && sessionModel && !this._isServerManagedQueue(sessionResource)) {
			for (const pending of sessionModel.getPendingRequests().filter(p => p.request.isSystemInitiated)) {
				this.removePendingRequest(sessionResource, pending.request.id);
			}
		}

		this._pendingRequests.deleteAndDispose(sessionResource);
		this.telemetryService.publicLog2<ChatPendingRequestChangeEvent, ChatPendingRequestChangeClassification>(ChatPendingRequestChangeEventName, { action: 'remove', source: source ?? 'cancelRequest', requestId, ...sessionTelemetry });

		if (responseCompletePromise) {
			await raceTimeout(responseCompletePromise, 1000);
		}
	}

	setYieldRequested(sessionResource: URI): void {
		const pendingRequest = this._pendingRequests.get(sessionResource);
		if (pendingRequest) {
			pendingRequest.setYieldRequested();
		}
	}

	migrateRequests(originalResource: URI, targetResource: URI): void {
		const model = this._sessionModels.get(originalResource);
		if (!model) {
			return;
		}

		const pendingRequests = [...model.getPendingRequests()];

		if (pendingRequests.length === 0) {
			return;
		}

		// Remove each remaining pending request from the original session
		for (const pending of pendingRequests) {
			this.removePendingRequest(originalResource, pending.request.id);
		}

		// Re-send remaining queued requests
		for (const pending of pendingRequests) {
			void this.sendRequestInternal(targetResource, pending.request.message.text, {
				...pending.sendOptions,
				queue: pending.kind,
			}, false);
		}
	}

	removePendingRequest(sessionResource: URI, requestId: string): void {
		const model = this._sessionModels.get(sessionResource) as ChatModel | undefined;
		if (model) {
			model.removePendingRequest(requestId);

			// If there are no more steering requests pending, reset yieldRequested on the active request
			const hasSteeringRequests = model.getPendingRequests().some(r => r.kind === ChatRequestQueueKind.Steering);
			if (!hasSteeringRequests) {
				const pendingRequest = this._pendingRequests.get(sessionResource);
				pendingRequest?.resetYieldRequested();
			}
		}

		// Reject the deferred promise for the removed request
		const deferred = this._queuedRequestDeferreds.get(requestId);
		if (deferred) {
			deferred.complete({ kind: 'rejected', reason: 'Request was removed from queue' });
			this._queuedRequestDeferreds.delete(requestId);
		}
	}

	consumePendingRequest(sessionResource: URI, pendingRequestId: string, requestId: string): void {
		const deferred = this._queuedRequestDeferreds.get(pendingRequestId);
		const model = this._sessionModels.get(sessionResource);
		if (!deferred || !model) {
			return;
		}
		this._queuedRequestDeferreds.delete(pendingRequestId);
		const store = new DisposableStore();
		let completion: DeferredPromise<void> | undefined;
		const cancel = () => {
			if (completion) {
				completion.error(new CancellationError());
			} else {
				deferred.complete({ kind: 'rejected', reason: localize('chat.consumedRequestRemoved', "The consumed request was removed or its session was disposed.") });
			}
			store.dispose();
		};
		store.add(model.onDidDispose(cancel));
		store.add(model.onDidChange(event => {
			if (event.kind === 'removeRequest' && event.requestId === requestId) {
				cancel();
			}
		}));
		const observeRequest = (request: IChatRequestModel) => {
			const response = request.response;
			const agent = response?.agent;
			if (!response || !agent) {
				deferred.complete({ kind: 'rejected', reason: localize('chat.consumedRequestUnavailable', "The consumed request has no response or participant.") });
				store.dispose();
				return;
			}
			const responseComplete = completion = new DeferredPromise<void>();
			const checkComplete = () => {
				if (response.isComplete || response.isCanceled) {
					responseComplete.complete();
					store.dispose();
				}
			};
			store.add(response.onDidChange(checkComplete));
			deferred.complete({
				kind: 'sent',
				data: { agent, responseCreatedPromise: Promise.resolve(response), responseCompletePromise: responseComplete.p },
			});
			checkComplete();
		};
		const request = model.getRequests().find(request => request.id === requestId);
		if (request) {
			observeRequest(request);
		} else {
			store.add(Event.once(Event.filter(model.onDidChange, event => event.kind === 'addRequest' && event.request.id === requestId))(event => {
				if (event.kind === 'addRequest') {
					observeRequest(event.request);
				}
			}));
		}
	}

	setPendingRequests(sessionResource: URI, requests: readonly { requestId: string; kind: ChatRequestQueueKind }[]): void {
		const model = this._sessionModels.get(sessionResource) as ChatModel | undefined;
		if (model) {
			model.setPendingRequests(requests);
		}
	}

	syncPendingRequestsFromRemote(sessionResource: URI, requests: readonly IRemotePendingRequest[]): void {
		const model = this._sessionModels.get(sessionResource) as ChatModel | undefined;
		if (!model) {
			return;
		}

		const existing = model.getPendingRequests().slice();
		const existingById = new Map(existing.map(request => [request.request.id, request]));
		const reconciled: IChatPendingRequest[] = requests.map(remote => {
			const variableData = remote.variableData ?? { variables: [] };
			const local = existingById.get(remote.id);
			const modelId = remote.modelId ?? local?.request.modelId;
			const modelConfiguration = remote.modelId !== undefined ? remote.modelConfiguration : local?.request.modelConfiguration;
			const agentHostMessageOrigin = remote.agentHostMessageOrigin ?? local?.sendOptions.agentHostMessageOrigin;
			const metadata = remote.agentHostMessageOrigin !== undefined ? remote.metadata : remote.metadata ?? local?.sendOptions.metadata;
			const isSystemInitiated = remote.isSystemInitiated ?? local?.request.isSystemInitiated;
			const requestSource = remote.agentHostMessageOrigin !== undefined ? remote.requestSource : remote.requestSource ?? local?.request.requestSource;
			const artifactRequest = remote.agentHostMessageOrigin !== undefined ? remote.artifactRequest : remote.artifactRequest ?? local?.request.artifactRequest;
			const systemInitiatedLabel = remote.agentHostMessageOrigin !== undefined ? remote.systemInitiatedLabel : remote.systemInitiatedLabel ?? local?.request.systemInitiatedLabel;
			if (local && local.request.message.text === remote.message && equals(local.request.variableData, variableData)
				&& local.request.modelId === modelId && equals(local.request.modelConfiguration, modelConfiguration)
				&& local.request.isSystemInitiated === isSystemInitiated && local.request.systemInitiatedLabel === systemInitiatedLabel
				&& local.request.requestSource === requestSource && equals(local.request.artifactRequest, artifactRequest)
				&& equals(local.sendOptions.agentHostMessageOrigin, agentHostMessageOrigin) && equals(local.sendOptions.metadata, metadata)) {
				return local.kind === remote.kind ? local : { ...local, kind: remote.kind };
			}
			const parsedRequest = this.parseChatRequest(sessionResource, remote.message, model.initialLocation, {
				parserContext: { references: getAgentHostCompletionReferences(remote.message, variableData.variables) },
			});
			const requestModel = new ChatRequestModel({
				session: model,
				message: parsedRequest,
				variableData,
				timestamp: remote.timestamp,
				attachedContext: variableData.variables.slice(),
				restoredId: remote.id,
				// The list reuses a rendered row while its dataId (id and version) is unchanged, so a replacement
				// for a request with the same id must have a higher version to show its new content.
				version: local ? local.request.version + 1 : undefined,
				modelId,
				modelConfiguration,
				isSystemInitiated,
				requestSource,
				artifactRequest,
				systemInitiatedLabel,
			});
			return {
				request: requestModel,
				kind: remote.kind,
				sendOptions: {
					...local?.sendOptions,
					agentHostMessageOrigin,
					metadata,
					isSystemInitiated,
					systemInitiatedLabel,
					...(modelId !== undefined ? { userSelectedModelId: modelId, userSelectedModelConfiguration: modelConfiguration } : {}),
				},
			};
		});

		if (existing.length === reconciled.length && reconciled.every((request, index) => existing[index] === request)) {
			return;
		}

		const reconciledIds = new Set(reconciled.map(request => request.request.id));
		model.replacePendingRequests(reconciled);

		for (const local of existing) {
			if (reconciledIds.has(local.request.id)) {
				continue;
			}
			const deferred = this._queuedRequestDeferreds.get(local.request.id);
			if (deferred) {
				deferred.complete({ kind: 'rejected', reason: 'Request was removed from queue' });
				this._queuedRequestDeferreds.delete(local.request.id);
			}
		}

		if (!reconciled.some(request => request.kind === ChatRequestQueueKind.Steering)) {
			this._pendingRequests.get(sessionResource)?.resetYieldRequested();
		}
	}

	async sendPendingRequestImmediately(sessionResource: URI, requestId: string): Promise<void> {
		const model = this._sessionModels.get(sessionResource) as ChatModel | undefined;
		if (!model || model.isInputBlocked.get()) {
			return;
		}

		const pendingRequests = model.getPendingRequests();
		const target = pendingRequests.find(r => r.request.id === requestId);
		if (!target) {
			return;
		}

		if (this._isServerManagedQueue(sessionResource)) {
			// Agent host queues are drained by the server, which intentionally
			// skips pending messages on cancellation. So remove the message
			// (clearing it server-side) and re-send it as a normal turn after
			// cancelling. Remove before sending to avoid the server also
			// auto-draining it (double send); restore it on failure so a
			// rejected re-send doesn't silently drop the message.
			const message = target.request.message.text;
			const attachedContext = target.request.variableData.variables.slice();
			const sendOptions: IChatSendRequestOptions = {
				...target.sendOptions,
				agentIdSilent: target.sendOptions.agentIdSilent ?? target.sendOptions.agentId ?? getChatSessionType(sessionResource),
				queue: undefined,
				attachedContext,
			};
			this.removePendingRequest(sessionResource, requestId);
			await this.cancelCurrentRequestForSession(sessionResource, 'queueRunNext');
			let result: ChatSendResult | undefined;
			try {
				result = await this.sendRequestInternal(sessionResource, message, sendOptions, false);
			} catch (err) {
				this.logService.error('sendPendingRequestImmediately: re-send failed', err);
			}
			if (!result || result.kind === 'rejected') {
				this.info('sendPendingRequestImmediately', `Re-send was not accepted (${result?.kind ?? 'error'}); restoring pending message to the queue`);
				await this.sendRequestInternal(sessionResource, message, { ...sendOptions, attachedContext, queue: target.kind }, false);
			}
			return;
		}

		// Local sessions: move the target to the front (keeping its kind),
		// cancel the in-flight request, and let the queue processor send it.
		// The agent keeps going with the target, so the queued system
		// notifications still follow it.
		const reordered = [
			{ requestId: target.request.id, kind: target.kind },
			...pendingRequests.filter(r => r.request.id !== requestId).map(r => ({ requestId: r.request.id, kind: r.kind })),
		];
		this.setPendingRequests(sessionResource, reordered);
		await this.cancelCurrentRequest(sessionResource, 'queueRunNext', false);
		this.processPendingRequests(sessionResource);
	}

	public hasSessions(): boolean {
		return this._chatSessionStore.hasSessions();
	}

	async transferChatSession(transferredSessionResource: URI, toWorkspace: URI): Promise<void> {
		if (!LocalChatSessionUri.isLocalSession(transferredSessionResource)) {
			throw new Error(`Can only transfer local chat sessions. Invalid session: ${transferredSessionResource}`);
		}

		const model = this._sessionModels.get(transferredSessionResource) as ChatModel | undefined;
		if (!model) {
			throw new Error(`Failed to transfer session. Unknown session: ${transferredSessionResource}`);
		}

		if (model.initialLocation !== ChatAgentLocation.Chat) {
			throw new Error(`Can only transfer chat sessions located in the Chat view. Session ${transferredSessionResource} has location=${model.initialLocation}`);
		}

		await this._chatSessionStore.storeTransferSession({
			sessionResource: model.sessionResource,
			timestampInMilliseconds: Date.now(),
			toWorkspace: toWorkspace,
		}, model);
		this.chatTransferService.addWorkspaceToTransferred(toWorkspace);
		this.trace('transferChatSession', `Transferred session ${model.sessionResource} to workspace ${toWorkspace.toString()}`);
	}

	getChatStorageFolder(): URI {
		return this._chatSessionStore.getChatStorageFolder();
	}

	logChatIndex(): void {
		this._chatSessionStore.logIndex();
	}

	setSessionTitle(sessionResource: URI, title: string): void {
		this._sessionModels.get(sessionResource)?.setCustomTitle(title);
	}

	appendProgress(request: IChatRequestModel, progress: IChatProgress): void {
		const model = this._sessionModels.get(request.session.sessionResource);
		if (!(request instanceof ChatRequestModel)) {
			throw new BugIndicatingError('Can only append progress to requests of type ChatRequestModel');
		}

		model?.acceptResponseProgress(request, progress);
	}

	private toLocalSessionId(sessionResource: URI) {
		const localSessionId = LocalChatSessionUri.parseLocalSessionId(sessionResource);
		if (!localSessionId) {
			throw new Error(`Invalid local chat session resource: ${sessionResource}`);
		}
		return localSessionId;
	}
}

export async function chatModelToChatDetail(model: IChatModel): Promise<IChatDetail> {
	const title = model.title || localize('newChat', "New Chat");
	return {
		sessionResource: model.sessionResource,
		title,
		lastMessageDate: model.lastMessageDate,
		timing: model.timing,
		isActive: true,
		stats: await awaitStatsForSession(model),
		lastResponseState: model.lastRequest?.response?.state ?? ResponseModelState.Pending,
		workingDirectory: model.workingDirectory,
	};
}
