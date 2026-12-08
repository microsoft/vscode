/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatWidget.css';
import * as dom from '../../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Action, toAction } from '../../../../../base/common/actions.js';
import { disposableTimeout, raceTimeout, RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isErrorWithActions, toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { CancellationError, isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, derivedObservableWithCache, disposableObservableValue, IObservable, IReader, observableFromEvent, observableSignal, observableSignalFromEvent, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { getSessionWorkspaceProperties, readSessionIsolation } from '../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { localize } from '../../../../../nls.js';
import { ICreateNewSessionOptions, INewSessionDraftSlot, ISendRequestOptions, ISessionsManagementService, trackNewSessionRequestEnd, trackNewSessionRequestSent, WorkspaceNotTrustedError } from '../../common/sessionsManagement.js';
import { ChatModelSource, GITHUB_REMOTE_FILE_SCHEME, ISession, ISessionWorkspace, ISessionWorkspaceConfig, isSessionCreated, SESSION_WORKSPACE_GROUP_GITHUB } from '../../../../services/sessions/common/session.js';
import { IOpenNewSessionResult, ISessionsService } from '../sessionsService.js';
import { getMainWindowHost, ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionDraftConfiguration, ISessionsProvider, ISessionWorktreeConfiguration } from '../../common/sessionsProvider.js';
import { logSessionFoldersChanged, SessionFoldersChangeAction, SessionFoldersChangeOutcome } from '../../common/sessionsTelemetry.js';
import { getNoWorkspaceDescription, getQuickChatProviderLabel, getRemoteQuickChatSelectedLabel } from './noWorkspaceChoice.js';
import { shouldShowGitHubWorkspaceGroupSignIn } from '../../../../services/sessions/browser/sessionsAuthGate.js';
import { AGENTIC_SIGN_IN_COMMAND_ID, FOCUS_NEW_SESSION_ENVIRONMENT_PICKER_COMMAND_ID, FOCUS_NEW_SESSION_HARNESS_PICKER_COMMAND_ID, FOCUS_NEW_SESSION_WORKSPACE_PICKER_COMMAND_ID } from '../../common/sessionCommands.js';
import { getSessionConfigProvider, IAgentHostSessionsProvider, isAgentHostEnvironmentAvailable, isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { NewSessionComposerFocusContext, NewSessionCreationProviderIdContext, bindNewSessionFolderPickerOffersNewWorktree } from '../../common/contextkeys.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IAquariumService, IMountedToggleHandle } from '../aquarium.js';
import { IWorkspacePickerNewWorktreeOption, IWorkspacePickerNoWorkspaceOption, IWorkspacePickerTrigger, WorkspacePicker } from './sessionWorkspacePicker.js';
import { NewWorktreeChoice } from './newWorktreeChoice.js';
import { NewWorktreeCheckbox } from './newWorktreeCheckbox.js';
import { INewSessionWorktreeSendChoiceProvider, INewSessionWorktreeSendChoiceService, NewSessionWorktreeSendChoice } from './newSessionWorktreeSendChoice.js';
import { WorktreeSendChoiceTarget } from '../../../chat/browser/agentSessions/worktreeSendChoiceTarget.js';
import { IChatSubmitRequest, IChatSubmitRequestHandlerService } from '../../../chat/browser/chatSubmitRequestHandlerService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { WebWorkspacePicker } from './webWorkspacePicker.js';
import { IPickedSessionType, IPreferredSessionType } from './sessionTypePicker.js';
import { INewChatComposerInputOptions, NEW_SESSION_PROMPT_PLACEHOLDER } from './newChatComposerInput.js';
import { SharedChatInputComposer } from './sharedChatInputComposer.js';
import { getDefaultSessionCreationEnvironment, getEnvironmentWorkspaceProvider, getFolderDevContainerEnvironmentLabel, getPickedSessionCreationEnvironment, getRemoteSessionCreationEnvironment, getSessionCreationEnvironments, ISessionCreationEnvironment, SessionEnvironmentPicker } from './sessionEnvironmentPicker.js';
import { NoAgentHostEmptyState } from './noAgentHostEmptyState.js';
import { IChatRequestVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { IAgentHostFilterService } from '../../common/agentHostFilter.js';
import { IChatViewOptions, INewSessionDraftHost, INewSessionTarget, INewSessionViewOptions } from '../parts/chatView.js';
import { INewSessionPresentationController } from '../newSessionPresentation.js';
import { NewChatUserInteraction } from './newChatUserInteraction.js';
import { WorkspaceSelectionOrigin, ISelectNoWorkspaceOptions, ISelectWorkspaceOptions, WorkspaceSelectionResult } from '../../../../services/sessions/common/workspaceSelection.js';
import { ISessionPickerFocusOptions, ISessionPickerVisibility, noSessionPickerVisibility } from '../../common/sessionPickerVisibility.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, IAgentFeedbackService } from '../agentFeedback.js';
import { AgentFeedbackState, IAgentFeedback } from '../agentFeedbackModel.js';
import { buildNewSessionPrompt } from '../agentFeedbackAttachmentEntry.js';
import { SessionInputBannerWidget } from '../sessionInputBanners/sessionInputBannerWidget.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { ChatInputTipPresenter } from '../../../chat/browser/widget/input/chatInputTipPresenter.js';
import { chatInputStackClass, chatInputStackSlotClass, chatInputSurfaceStackClass, ChatInputStackSlot, setChatInputStackSlot } from '../../../chat/browser/widget/input/chatInputStack.js';
import { IChatPetService } from '../../../chat/browser/chatPetService.js';
import { IChatWidget } from '../../../chat/browser/chat.js';
import { IChatContextPickService } from '../../../chat/browser/attachments/chatContextPickService.js';
import type { IChatPetPlatformOccupation } from '../../../chat/browser/widget/chatPetWidget.js';
import { IChatTipService } from '../../../chat/browser/chatTipService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration, ChatModeKind } from '../../../chat/common/constants.js';
import { isOnInAgentsMode, observeOnInAgentsMode } from '../../../chat/common/agentsModeSettings.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { findSameModel } from '../../../chat/browser/widget/input/chatInputModelUtils.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { AgentsWindowUsage } from '../../../chat/common/agentsWindowUsage.js';
import { INewSessionComposerService, INewSessionTargetLabels, NewSessionWorkspacePreselectionSource } from '../newSessionComposerService.js';
import { ISessionDraftsService, SessionDraftComposer } from '../sessionDraftsService.js';
import { IScheduledChatsService } from '../scheduledChatsService.js';
import { renderScheduledRequestTime } from '../../../chat/browser/widget/chatScheduledRequestTime.js';
import { ISavedSessionDraft } from '../../common/savedSessionDrafts.js';
import { writeNewChatDraftState } from '../../common/newChatDraftState.js';
import { Menus } from '../menus.js';
import { getAdditionalFolderContextId, getAdditionalRepositoryContextId } from '../../common/newChatContextIds.js';
import { NewSessionBannerPriority, NewSessionBanners } from '../../common/newSessionBanners.js';
import { COMPARE_AGENTS_ENABLED_SETTING, COMPARE_AGENTS_OPEN_IN_GRID_SETTING, COMPARE_AGENTS_SHOW_PICKER_HINT_SETTING, ENVIRONMENT_PICKER_SETTING, NEW_SESSION_WELCOME_MESSAGES_SETTING, NEW_SESSION_WELCOME_PHRASES_SETTING, WORKSPACE_OPT_OUT_SETTING } from '../../common/chatConstants.js';
import { getNewSessionWelcomePhrases, INewSessionWelcomeMessagesConfiguration } from '../../common/welcomePhrases.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { getSessionComparisonWorkspaceError, ISessionComparisonHarness, ISessionComparisonService } from '../../common/sessionComparison.js';
import { OPEN_SESSION_COMPARISON_COMMAND_ID } from '../../common/sessionComparisonConstants.js';
import { SessionComparisonModelSelection } from './sessionComparisonModelSelection.js';
import { isModelComparisonSupported } from '../../../chat/browser/widget/input/modelPicker/modelPickerPresentation.js';
import { IAgentsWindowDraft } from '../../../../../platform/window/common/window.js';
import { reviveChatDraft } from '../../../chat/common/attachments/chatDraft.js';
import { NewChatMigrationNotice } from './newChatMigrationNotice.js';
import type { INewSessionInputController } from '../newSessionInputPresentation.js';
import { NewChatConnectorRecommendations } from './newChatConnectorRecommendations.js';
import { FOCUS_NEW_SESSION_ENVIRONMENT_PICKER_WHEN, FOCUS_NEW_SESSION_HARNESS_PICKER_WHEN, FOCUS_NEW_SESSION_WORKSPACE_PICKER_WHEN } from './newChatPickerKeybinding.js';
import { WelcomeName } from './welcomeName.js';
import { NewSessionWelcomeGraphic } from './newSessionWelcomeGraphic.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { ISessionsRecentWorkspacesService } from '../sessionsRecentWorkspacesService.js';
import { filterConfigurationToSchema } from '../../../chat/browser/widget/input/chatModelConfigurationLogic.js';
import { createSessionComparisonHarness } from '../sessionComparisonConfiguration.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { SessionsView, SessionsViewId } from '../views/sessionsView.js';
import { SessionsGrouping } from '../views/sessionsListCommon.js';
import { registerSessionsListConfiguration } from '../sessionsConfiguration.js';

// #region --- New Chat Widget ---

/** How long a send waits for a draft that replaced one for its workspace's folders to be checked for the choices it kept. */
const CARRIED_CHOICES_CHECK_TIMEOUT = 30_000;

/**
 * Minimum number of started sessions required before showing promotions and other notifications above the
 * input. The banners below the input, tips included, wait for `NEW_SESSION_BANNERS_MIN_CREATED_SESSIONS`.
 */
const MIN_SESSIONS_FOR_FIRST_RUN_NOTICES = 2;

export function shouldShowNewSessionChatTip(hasAgentHost: boolean, foregroundSessionCount: number | undefined): boolean {
	return hasAgentHost && foregroundSessionCount === 1;
}

const WELCOME_PHRASE_INDEX_STORAGE_KEY = 'agentSessions.newSession.welcomePhraseIndex';

function getComparisonSelectedWorkspaceFolder(selectedWorkspace: ISessionWorkspace | undefined, selectedFolderUri: URI | undefined): ISessionWorkspace['folders'][number] | undefined {
	if (!selectedFolderUri) {
		return selectedWorkspace?.folders[0];
	}
	return selectedWorkspace?.folders.find(folder => isEqual(folder.root, selectedFolderUri));
}

function getComparisonSessionFolder(session: ISession | undefined, selectedFolderUri: URI | undefined): ISessionWorkspace['folders'][number] | undefined {
	if (!selectedFolderUri) {
		return session?.workspace.get()?.folders[0];
	}
	return session?.workspace.get()?.folders.find(folder => isEqual(folder.root, selectedFolderUri));
}

export function areNewSessionWelcomePhrasesEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(NEW_SESSION_WELCOME_PHRASES_SETTING);
}

/** The prefix of the ids of the pills of the folders the user added to a new session. */
const SESSION_FOLDER_CONTEXT_ID_PREFIX = 'session-folder:';

/**
 * The workspace configuration and folders a new session in `folderUri` is created in: those the picker selects, only
 * while they start in that folder. A selection of another folder, such as one made after a send began, has none.
 */
function getSessionWorkspaceFor(picker: Pick<WorkspacePicker, 'selectedWorkspaceConfig' | 'sessionFolderUris'>, uriIdentityService: IUriIdentityService, folderUri: URI): { readonly workspaceConfig?: ISessionWorkspaceConfig; readonly folders?: readonly URI[] } {
	const workspaceConfig = picker.selectedWorkspaceConfig;
	const folders = picker.sessionFolderUris;
	return {
		workspaceConfig: workspaceConfig && uriIdentityService.extUri.isEqual(workspaceConfig.folders[0], folderUri) ? workspaceConfig : undefined,
		folders: folders && uriIdentityService.extUri.isEqual(folders[0], folderUri) ? folders : undefined,
	};
}

export function isSessionWorkspaceOptOutEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(WORKSPACE_OPT_OUT_SETTING) === true;
}

/**
 * Whether a new-session composer composes as the Agents window's does, with its welcome, chats without a workspace and
 * any folder, while it is in an editor window: only in the chat area (a composer with a draft host there), while its host
 * restricts it to no folders, such as in an empty window or while a window in Agents mode shows all workspaces. A host that
 * does not restrict it at all leaves it to the window: while the window is about all sessions (it has no
 * {@link IWorkspaceContextService.getWorkbenchScope workbench scope}). Not in a folder window, whose composers work in its
 * folders, nor in the Chat view.
 *
 * Exported for tests only.
 */
export function composesForAllSessions(composer: { readonly inEditorWindow: boolean; readonly inChatArea: boolean; readonly allowedFolders: readonly URI[] | undefined; readonly workbenchScope: URI | undefined }): boolean {
	return composer.inEditorWindow && composer.inChatArea && (composer.allowedFolders ? composer.allowedFolders.length === 0 : composer.workbenchScope === undefined);
}

/**
 * The folders a hosted composer offers New Worktree for itself, in its folder picker or as a checkbox: its allowed folders,
 * unless its host leaves New Worktree to the agent's isolation picker, as in the Agents mode; `undefined` for a composer that
 * is not restricted to folders.
 *
 * Exported for tests only.
 */
export function getNewWorktreeFolders(owner: object, host: Pick<INewSessionDraftHost, 'allowedFolders' | 'offersNewWorktree'> | undefined): IObservable<readonly URI[]> | undefined {
	const allowedFolders = host?.allowedFolders;
	const offers = host?.offersNewWorktree;
	return allowedFolders && derived(owner, reader => offers?.read(reader) === false ? [] : allowedFolders.read(reader));
}

export function isSessionEnvironmentPickerEnabled(configurationService: IConfigurationService): boolean {
	return !isWeb
		&& configurationService.getValue<boolean>(ENVIRONMENT_PICKER_SETTING) === true;
}

/** A requested new worktree ({@link INewSessionTarget.placement}) for the draft of {@link folderUri}, once created. */
interface IPendingWorktreePlacement {
	readonly folderUri: URI;
	/** The draft that the creation of {@link folderUri}'s draft installed, or that replaced it since; unset while it runs. */
	readonly sessionId: string | undefined;
	/** The draft shown as it was requested, which never takes it. */
	readonly previousSessionId: string | undefined;
	/** Whether it was reported that the draft cannot work in a new worktree. */
	readonly unavailableReported?: boolean;
	/** Whether the placement is a remembered preference: where it cannot apply, it is dropped without a report. */
	readonly isPreference?: boolean;
}

/** The workspace selected in an environment, to select again when the user returns to it. */
interface IEnvironmentWorkspaceSelection {
	readonly folderUri: URI;
	/** The workspace, of those the workspace picker lists, whose default folder was {@link folderUri}. */
	readonly sessionWorkspaceUri: URI | undefined;
	/** The folders the user added to the session, besides the folder and its workspace's folders. */
	readonly addedSessionFolders: readonly URI[];
}

/**
 * Whether focus is in an input, a textarea or an editor. A workspace selection the user didn't make, such as
 * the folder handoff of an Agents window that finishes during startup, must not move focus away from there, or
 * the rest of what the user types, for example an SSH password in a quick input, lands in the composer.
 */
function isTypingInEditableElement(): boolean {
	const activeElement = dom.getActiveElement();
	return !!activeElement && dom.isEditableElement(activeElement);
}

/** What a composer shows below its input about its latest background send. */
export type BackgroundSendStatus =
	/** The request went out, and its message is not sent yet, such as while its session's agent sets up. */
	| { readonly kind: 'starting' }
	/** The request's message was sent, in `session`, which can be opened. */
	| { readonly kind: 'sent'; readonly session: ISession }
	/** A comparison started its attempts. */
	| { readonly kind: 'comparisonStarted' };

export class NewChatWidget extends Disposable {

	private readonly _usage: AgentsWindowUsage;
	private readonly _workspacePicker: WorkspacePicker;
	private readonly _newChatInput: SharedChatInputComposer;
	private readonly _savedDraftComposer: SessionDraftComposer | undefined;
	private readonly _isDraftPreview = derived(this, reader => !!this._savedDraftComposer?.preview.read(reader));
	private readonly _scheduledDraftLabel = observableValue<string | undefined>(this, undefined);
	private readonly _savingScheduledDraft = observableValue(this, false);
	private readonly _restoringSavedDraft = observableValue(this, false);
	private readonly _savedDraftTargetUnavailable = observableValue(this, false);
	/**
	 * The requested target's draft that is yet to work in a new worktree ({@link INewSessionTarget.placement}): the folder
	 * whose draft is being created, then the draft that creation installed, which alone takes it.
	 */
	private readonly _pendingWorktreePlacement = observableValue<IPendingWorktreePlacement | undefined>(this, undefined);
	private _savedDraftTargetSessionId: string | undefined;
	private _inputContentElement: HTMLElement | undefined;
	private readonly _preserveCustomView: boolean;
	/** The host of a composer outside the main window's grid, which holds its drafts ({@link IChatViewOptions.newSessionDraft}). */
	private readonly _draftHost: INewSessionDraftHost | undefined;
	/** Whether the composer prepares drafts without changing the grid: for a custom view, or for a {@link _draftHost}. */
	private readonly _detached: boolean;
	/** The slot of a {@link _detached} composer's drafts. */
	private readonly _draftSlot: INewSessionDraftSlot;
	private readonly _backgroundSend: boolean;
	private readonly _backgroundSendStatus = observableValue<BackgroundSendStatus | undefined>(this, undefined);
	private _lastBackgroundSendOptions: ISendRequestOptions | undefined;
	private readonly _pickedEnvironment = observableValue<ISessionCreationEnvironment | undefined>(this, undefined);
	private readonly _environmentWorkspaces = new Map<string, IEnvironmentWorkspaceSelection>();
	private readonly _environmentWorkspaceChanged = observableSignal(this);
	private readonly _environment: IObservable<ISessionCreationEnvironment | undefined>;
	private readonly _environments: IObservable<readonly ISessionCreationEnvironment[]>;
	private readonly _environmentPicker: SessionEnvironmentPicker;
	/** New Worktree, for a composer restricted to its folders, such as an editor window's. */
	private readonly _newWorktree: NewWorktreeChoice | undefined;
	/** Whether the composer offers New Worktree as a checkbox beside its workspace picker, instead of in the picker. */
	private readonly _newWorktreeCheckboxVisible: IObservable<boolean>;
	private _changingEnvironment = false;
	private readonly _chatTipPresenter = this._register(new MutableDisposable<ChatInputTipPresenter>());
	private _inputController: INewSessionInputController | undefined;
	private _isChatTipSessionInitialized = false;
	private _aquariumToggle: IMountedToggleHandle | undefined;

	/** Recreates the draft once a better/late-registering provider can serve the folder (see {@link _createNewSession}). */
	private readonly _pendingPreferredUpgrade = new MutableDisposable<IDisposable>();
	private readonly _newSessionCreation = new MutableDisposable<IDisposable>();
	private _worktreeChoiceCount = 0;
	private readonly _pendingRequestedModel = this._register(new MutableDisposable<IDisposable>());
	/** Waits until a hosted composer's draft offers the requested custom agent ({@link _applyRequestedSelection}). */
	private readonly _pendingRequestedAgent = this._register(new MutableDisposable<IDisposable>());
	private readonly _noWorkspaceRestore = this._register(new MutableDisposable<IDisposable>());
	/** The model chosen in the composer, with the last draft that had it or is to get it ({@link _keepComposerModel}). */
	private _composerModel: { readonly draft: ISession; readonly modelId: string; readonly model: ILanguageModelChatMetadataAndIdentifier | undefined; readonly awaiting: boolean } | undefined;
	/** Drafts sent from the composer, also those kept as they are until their session starts, such as by a background send or a comparison. */
	private readonly _sentDrafts = new WeakSet<ISession>();
	private _pendingWorkspaceCreation: Promise<IOpenNewSessionResult> | undefined;
	private _createdSessionId: string | undefined;
	private _preferredDevContainerFolderUri: URI | undefined;
	private _workspaceSelectionCleared = false;

	/**
	 * The currently mounted no-agent-host empty state, if any. Set by
	 * {@link _renderEmptyStateGate} while the empty state replaces the
	 * workspace picker; consulted by {@link focusInput} to route focus to
	 * the visible heading instead of the (hidden) chat input.
	 */
	private readonly _activeEmptyState = this._register(disposableObservableValue<NoAgentHostEmptyState | undefined>(this, undefined));
	private _workspacePickerRow: HTMLElement | undefined;
	/** The New Worktree checkbox beside the workspace picker, once rendered. */
	private _newWorktreeCheckbox: NewWorktreeCheckbox | undefined;
	/** The drafts whose first request waits while the user is asked where it works. */
	private readonly _askingWorktreeOnSend = new Set<string>();
	/** Whether the composer is in an editor window ({@link _inEditorWindow} tells whether it composes as one). */
	private readonly _inEditorWindowHost: boolean;
	/** Whether it composes as the Agents window's composer does, while in an editor window: see {@link composesForAllSessions}. */
	private readonly _composesForAllSessions: IObservable<boolean>;
	private _workspaceRepositoryControlsHost: HTMLElement | undefined;
	private _workspaceSessionOptionsHost: HTMLElement | undefined;
	private _presentation: INewSessionPresentationController | undefined;
	private _quickChatHeaderPickerHost: HTMLElement | undefined;
	private _welcomeMessageTitle: HTMLElement | undefined;
	private _welcomePetPlatform: HTMLElement | undefined;
	private readonly _onDidChangeChatPetPlatform = this._register(new Emitter<void>());

	/** The draft the composer shows: the provider's session, which it does not own. */
	private readonly _session: IObservable<ISession | undefined>;
	private readonly _paneSession: IObservable<ISession | undefined>;

	/** Whether the active draft is a workspace-less quick chat. */
	private readonly _isQuickChatComposer: IObservable<boolean>;
	private readonly _isWorkspacePickerQuickChat: IObservable<boolean>;
	private readonly _workspaceOptOutTarget: IObservable<ICreateNewSessionOptions | undefined>;
	private readonly _workspaceOptOutEnabled: IObservable<boolean>;
	private readonly _compareAgentsEnabled: IObservable<boolean>;
	private readonly _showWelcomePhrases: IObservable<boolean>;

	/** Draft comments shared by every uncreated new-session composer. */
	private readonly _feedbackItems: IObservable<readonly IAgentFeedback[]>;

	/** In-flight background sends awaiting confirmation before their comments are cleared. */
	private readonly _pendingBackgroundSends = this._register(new DisposableMap<object>());

	readonly pickerVisibility: IObservable<ISessionPickerVisibility>;
	private readonly _comparisonSelection: SessionComparisonModelSelection;
	private readonly _welcomePhraseIndex: number;
	private _welcomePhraseAnnounced = false;

	private static _takeNextWelcomePhraseIndex(storageService: IStorageService): number {
		const index = storageService.getNumber(WELCOME_PHRASE_INDEX_STORAGE_KEY, StorageScope.PROFILE, 0);
		const nextIndex = index + 1 < Number.MAX_SAFE_INTEGER ? index + 1 : 0;
		storageService.store(WELCOME_PHRASE_INDEX_STORAGE_KEY, nextIndex, StorageScope.PROFILE, StorageTarget.MACHINE);
		return index;
	}

	constructor(
		private readonly options: INewSessionViewOptions & {
			readonly inputVisible?: IObservable<boolean>;
			readonly petHostPreferred?: IObservable<boolean>;
			readonly initialAttachments?: readonly IChatRequestVariableEntry[];
		},
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IViewsService private readonly viewsService: IViewsService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@ILogService private readonly logService: ILogService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@ISessionHostService private readonly sessionHostService: ISessionHostService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspacesService: ISessionsRecentWorkspacesService,
		@IAquariumService private readonly aquariumService: IAquariumService,
		@IAgentHostFilterService private readonly agentHostFilterService: IAgentHostFilterService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IAgentFeedbackService private readonly agentFeedbackService: IAgentFeedbackService,
		@IChatPetService private readonly chatPetService: IChatPetService,
		@IChatTipService private readonly chatTipService: IChatTipService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
		@IStorageService private readonly storageService: IStorageService,
		@INewSessionComposerService private readonly newSessionComposerService: INewSessionComposerService,
		@IHoverService private readonly hoverService: IHoverService,
		@IChatSubmitRequestHandlerService chatSubmitRequestHandlerService: IChatSubmitRequestHandlerService,
		@ICommandService private readonly commandService: ICommandService,
		@ISessionComparisonService private readonly sessionComparisonService: ISessionComparisonService,
		@INotificationService private readonly notificationService: INotificationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@ISessionDraftsService private readonly sessionDraftsService: ISessionDraftsService,
		@IScheduledChatsService private readonly scheduledChatsService: IScheduledChatsService,
		@INewSessionWorktreeSendChoiceService private readonly worktreeSendChoiceService: INewSessionWorktreeSendChoiceService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IChatContextPickService private readonly chatContextPickService: IChatContextPickService,
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
	) {
		super();
		this._preserveCustomView = options.preserveCustomView === true;
		this._draftHost = options.newSessionDraft;
		this._inEditorWindowHost = !this.contextKeyService.getContextKeyValue<boolean>(IsSessionsWindowContext.key);
		if (this._inEditorWindowHost) {
			// The settings of the composer, which only the Agents window registers itself
			this._register(registerSessionsListConfiguration());
		}
		const workbenchScope = observableFromEvent(this, workspaceContextService.onDidChangeWorkbenchScope, () => workspaceContextService.getWorkbenchScope());
		this._composesForAllSessions = derived(this, reader => composesForAllSessions({ inEditorWindow: this._inEditorWindowHost, inChatArea: !!this._draftHost, allowedFolders: this._draftHost?.allowedFolders?.read(reader), workbenchScope: workbenchScope.read(reader) }));
		this._detached = this._preserveCustomView || !!this._draftHost;
		this._savedDraftComposer = this._detached ? undefined : sessionDraftsService.createComposer();
		this._draftSlot = this._draftHost?.slot ?? this.sessionsManagementService.defaultNewSessionSlot;
		this._backgroundSend = options.backgroundSend === true;
		this._welcomePhraseIndex = NewChatWidget._takeNextWelcomePhraseIndex(storageService);
		this._usage = new AgentsWindowUsage(storageService);
		this._register(this._pendingPreferredUpgrade);
		this._register(this._newSessionCreation);
		// A send outlives the composer, which is then no longer the latest place of any send.
		this._register(toDisposable(() => this._lastBackgroundSendOptions = undefined));

		// The session of the pane that hosts the composer, which shows its draft.
		this._paneSession = options.session ?? constObservable(undefined);
		this._session = this._detached ? this._draftSlot.newSession : this._paneSession;

		// A quick chat is workspace-less; the composer hides the workspace picker
		// (nothing to pick) and surfaces the session-type picker in the controls.
		this._isQuickChatComposer = derived(this, reader => {
			const session = this._session.read(reader);
			return session?.isQuickChat?.read(reader) ?? false;
		});
		this._compareAgentsEnabled = observableFromEvent(
			this,
			Event.filter(this.configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(COMPARE_AGENTS_ENABLED_SETTING)),
			() => this.configurationService.getValue<boolean>(COMPARE_AGENTS_ENABLED_SETTING),
		);
		this._workspaceOptOutEnabled = observableFromEvent(
			this,
			Event.filter(this.configurationService.onDidChangeConfiguration, event =>
				event.affectsConfiguration(WORKSPACE_OPT_OUT_SETTING)),
			() => isSessionWorkspaceOptOutEnabled(this.configurationService),
		);
		const environmentPickerEnabled = observableFromEvent(
			this,
			Event.filter(this.configurationService.onDidChangeConfiguration, event =>
				event.affectsConfiguration(ENVIRONMENT_PICKER_SETTING)),
			() => isSessionEnvironmentPickerEnabled(this.configurationService),
		);
		this._showWelcomePhrases = observableFromEvent(
			this,
			Event.filter(this.configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(NEW_SESSION_WELCOME_PHRASES_SETTING)),
			() => areNewSessionWelcomePhrasesEnabled(this.configurationService),
		);
		this._isWorkspacePickerQuickChat = derived(this, reader => {
			const session = this._session.read(reader);
			return !!session?.isQuickChat?.read(reader);
		});
		const providersChanged = observableSignalFromEvent(this, this.sessionsProvidersService.onDidChangeProviders);
		const sessionTypesChanged = observableSignalFromEvent(this, this.sessionsManagementService.onDidChangeSessionTypes);
		this._environments = derived(this, reader => {
			providersChanged.read(reader);
			sessionTypesChanged.read(reader);
			this._environmentWorkspaceChanged.read(reader);
			const providers = this.sessionsProvidersService.getProviders();
			for (const provider of providers) {
				if (isAgentHostProvider(provider)) {
					provider.isVisibleInEnvironmentPicker?.read(reader);
					provider.connectionStatus?.read(reader);
				}
			}
			const environments = getSessionCreationEnvironments(providers);
			const picked = this._pickedEnvironment.read(reader);
			const session = this._session.read(reader);
			const folderUri = this._workspacePicker?.selectedFolderUri;
			const providerId = this._workspacePicker?.selectedResolved?.providerId ?? session?.providerId;
			const source = getDefaultSessionCreationEnvironment(environments, folderUri, providerId);
			const sourceProvider = source?.kind !== 'cloud' && source && folderUri && getEnvironmentWorkspaceProvider(source, providers, folderUri);
			if (source && folderUri && sourceProvider && this._workspacePicker.getDevContainerWorkspaceAvailability(folderUri, sourceProvider.id) === true) {
				environments.push({ id: `container:${source.id}`, kind: 'container', label: getFolderDevContainerEnvironmentLabel(), icon: Codicon.remote, providerIds: source.providerIds });
			} else if (picked?.kind === 'container' && environments.some(environment => environment.providerIds.some(id => picked.providerIds.includes(id)))) {
				environments.push(picked);
			}
			return environments;
		});
		this._environment = derivedObservableWithCache<ISessionCreationEnvironment | undefined>(this, (reader, previous) => {
			if (!environmentPickerEnabled.read(reader)) {
				return undefined;
			}
			const environments = this._environments.read(reader);
			const picked = this._pickedEnvironment.read(reader);
			const session = this._session.read(reader);
			const provider = session && this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
			const containerRequested = provider && isAgentHostProvider(provider) && provider.isDevContainerRequested?.(session.sessionId);
			this._environmentWorkspaceChanged.read(reader);
			const providerId = this._workspacePicker?.selectedResolved?.providerId ?? session?.providerId;
			const selectedProvider = providerId ? this.sessionsProvidersService.getProvider(providerId) : undefined;
			const selected = (picked && getPickedSessionCreationEnvironment(picked, environments, this.sessionsProvidersService.getProviders()))
				?? getDefaultSessionCreationEnvironment(environments, this._workspacePicker?.selectedFolderUri, providerId, !!containerRequested, selectedProvider,
					this._workspacePicker?.preselectionSource === NewSessionWorkspacePreselectionSource.CheckedWorkspace);
			return selected && previous?.id === selected.id && previous.label === selected.label
				&& previous.providerIds.length === selected.providerIds.length && previous.providerIds.every((id, index) => id === selected.providerIds[index])
				? previous : selected;
		});
		this._workspaceOptOutTarget = derived(this, reader => {
			sessionTypesChanged.read(reader);
			return this._getWorkspaceOptOutTarget(this._environment.read(reader), this._session.read(reader));
		});
		this._environmentPicker = this._register(this.instantiationService.createInstance(SessionEnvironmentPicker, this._environments, this._environment, environment => this._selectEnvironment(environment), environment => this._workspacePicker.getEnvironmentActions(environment), environment => this._getEnvironmentDetail(environment)));

		// On web (vscode.dev / insiders.vscode.dev), use {@link WebWorkspacePicker}
		// which scopes recents to the active host and renders as a bottom
		// sheet on phone-layout viewports. On Electron desktop, the regular
		// {@link WorkspacePicker} is fine — phones never run there.
		const newWorktreeFolders = getNewWorktreeFolders(this, this._draftHost);
		this._newWorktree = newWorktreeFolders && this.instantiationService.createInstance(NewWorktreeChoice, this._session, derived(this, reader => newWorktreeFolders.read(reader).length > 0));
		this._newWorktreeCheckboxVisible = this._createNewWorktreeCheckboxVisible(this._newWorktree, newWorktreeFolders);
		this._register(bindNewSessionFolderPickerOffersNewWorktree(this.contextKeyService, newWorktreeFolders));
		const newWorktree = this._newWorktree;
		if (newWorktree) {
			// As its first request is sent in its folder, the draft can be asked to work in a new worktree instead
			this._register(chatSubmitRequestHandlerService.register({
				id: 'newSession.worktreeSendChoice',
				tryHandle: request => this._handleWorktreeSendChoice(request),
			}));
		}
		const PickerCtor = isWeb ? WebWorkspacePicker : WorkspacePicker;
		this._workspacePicker = this._register(this.instantiationService.createInstance(PickerCtor, {
			searchWorkspaceTargetDirectly: this.options.newSessionPresentation.searchWorkspaceTargetDirectly,
			supportsSessionFolders: derived(this, reader => this._supportsSessionFolders(reader)),
			environment: this._environment,
			environmentPickerEnabled,
			canRestoreWorkspace: () => !this._savedDraftComposer?.isRestoring && !this._savedDraftTargetUnavailable.get()
				&& (!this._isQuickChatComposer.get() || this._newChatInput?.canApplyWorkspaceDefault === true),
			onUserSelection: () => {
				this._savedDraftComposer?.cancelRecovery();
				this._onUserWorkspaceSelection();
			},
			whenSelectionAccepted: async () => {
				const session = this._pendingWorkspaceCreation ? (await this._pendingWorkspaceCreation).session : this._session.get();
				return !!session && this._session.get()?.sessionId === session.sessionId;
			},
			getWorkspaceGroupAction: group => {
				if (group === SESSION_WORKSPACE_GROUP_GITHUB && shouldShowGitHubWorkspaceGroupSignIn(
					this.defaultAccountService.currentDefaultAccount !== null,
				)) {
					return {
						label: localize('workspacePicker.signInGitHub', "Sign in to GitHub"),
						icon: Codicon.signIn,
						commandId: AGENTIC_SIGN_IN_COMMAND_ID,
						hideWorkspaceItems: true,
					};
				}
				return undefined;
			},
			// An editor window, whose composers are the ones restricted to its folders, has no chat without a workspace: none is
			// offered, and one chosen elsewhere is not restored. The Agents window's composers offer it.
			// A chat-area composer of an editor window offers it while it composes for all sessions, as the Agents window's do
			getNoWorkspaceOption: (this._inEditorWindowHost && this._draftHost) || (!this._inEditorWindowHost && !this._draftHost?.allowedFolders) ? () => this._getNoWorkspaceOption() : undefined,
			ownNoWorkspaceSelection: !!this._draftHost,
			allowedFolders: this._draftHost?.allowedFolders,
			allowedWorkspace: this._draftHost?.allowedWorkspace,
			getAllowedFolderPresentation: this._draftHost?.getFolderPresentation && (folderUri => this._draftHost?.getFolderPresentation?.(folderUri)),
			newWorktree: newWorktree && this._getPickerNewWorktree(newWorktree),
		}));
		if (this._newWorktree) {
			// The user's choice, or the default, settles after the configuration's last change: the trigger shows what it settled on
			this._register(this._newWorktree.onDidChange(() => {
				this._environmentWorkspaceChanged.trigger(undefined);
				this._workspacePicker.refreshTriggerLabel();
			}));
		}
		this._register(this._workspacePicker.onDidChangeSelection(() => this._environmentWorkspaceChanged.trigger(undefined)));
		this._register(this._workspacePicker.onDidChangeDevContainerAvailability(() => this._environmentWorkspaceChanged.trigger(undefined)));
		this._environmentWorkspaceChanged.trigger(undefined);
		this._register(autorun(reader => {
			providersChanged.read(reader);
			const activeSession = this._session.read(reader);
			activeSession?.isQuickChat?.read(reader);
			this._draftHost?.allowedFolders?.read(reader);
			this._applyRequestedWorktreePlacement();
			this._newWorktree?.applyDefault();
			this._workspacePicker.refreshTriggerLabel();
			if (!activeSession) {
				return;
			}
			const provider = this.sessionsProvidersService.getProvider(activeSession.providerId, activeSession.sessionId);
			if (!provider || !isAgentHostProvider(provider)) {
				return;
			}
			reader.store.add(Event.filter(
				provider.onDidChangeSessionConfig,
				sessionId => sessionId === activeSession.sessionId,
			)(() => {
				this._syncWorkspacePickerDevContainerMode(activeSession, false, WorkspaceSelectionOrigin.SessionSync);
				this._environmentWorkspaceChanged.trigger(undefined);
				// Its isolation, such as New Worktree, shows in the trigger
				this._applyRequestedWorktreePlacement();
				this._newWorktree?.applyDefault();
				this._workspacePicker.refreshTriggerLabel();
			}));
		}));

		const feedbackChanged = observableSignalFromEvent(this, this.agentFeedbackService.onDidChangeFeedback);
		// Accepted feedback belongs to the main window's composer, so a hosted composer neither sends nor clears it.
		this._feedbackItems = this._draftHost ? constObservable([]) : derived(this, reader => {
			feedbackChanged.read(reader);
			return this.agentFeedbackService.getFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE)
				.filter(item => item.state === AgentFeedbackState.Accepted);
		});

		const comparisonWorkspaceChanged = observableSignalFromEvent(this, this._workspacePicker.onDidChangeSelection);
		const comparisonConfigResolving = derived(this, reader => {
			const session = this._session.read(reader);
			const provider = session ? this.sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
			return !!session && !!provider && isAgentHostProvider(provider) && provider.isSessionConfigResolving(session.sessionId, session.mainChat.read(reader).resource).read(reader);
		});
		this._comparisonSelection = this._register(this.instantiationService.createInstance(SessionComparisonModelSelection, derived(this, reader => {
			comparisonWorkspaceChanged.read(reader);
			comparisonConfigResolving.read(reader);
			this._compareAgentsEnabled.read(reader);
			this._environment.read(reader);
			this._environmentWorkspaceChanged.read(reader);
			const session = this._session.read(reader);
			session?.workspace.read(reader);
			session?.application.read(reader);
			session?.loading.read(reader);
			session?.isQuickChat?.read(reader);
			return this._shouldShowComparisonAction(reader);
		}), modelId => this.languageModelsService.lookupLanguageModel(modelId)?.name,
			constObservable(true),
			observableFromEvent(this, Event.filter(this.configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(COMPARE_AGENTS_SHOW_PICKER_HINT_SETTING)),
				() => this.configurationService.getValue<boolean>(COMPARE_AGENTS_SHOW_PICKER_HINT_SETTING)),
			derived(this, reader => {
				comparisonWorkspaceChanged.read(reader);
				return this._isComparisonPending(reader, comparisonConfigResolving);
			})));
		const canSendRequest = derived(reader => {
			if (this._savingScheduledDraft.read(reader) || this._restoringSavedDraft.read(reader) || this._savedDraftTargetUnavailable.read(reader) || !!this._pendingWorktreePlacement.read(reader)) {
				return false;
			}
			const scheduled = this._savedDraftComposer?.preview.read(reader);
			if (scheduled && !scheduled.request.read(reader)?.runAt) {
				return false;
			}
			const session = this._session.read(reader);
			if (!session) {
				return false;
			}
			if (session.loading.read(reader)) {
				return false;
			}
			const environment = this._environment.read(reader);
			if (environment) {
				providersChanged.read(reader);
				sessionTypesChanged.read(reader);
				this._environmentWorkspaceChanged.read(reader);
				if (!environment.providerIds.includes(session.providerId)) {
					return false;
				}
				if (!this._canSendRequestToWorkspace(session, environment, reader)) {
					return false;
				}
			}
			return !this._comparisonSelection.enabled.read(reader)
				|| this._comparisonSelection.available.read(reader) && this._comparisonSelection.configured.read(reader);
		});

		const loading = derived(reader => {
			const session = this._session.read(reader);
			return session?.loading.read(reader) ?? false;
		});
		const hasFeedback = derived(this, reader => this._feedbackItems.read(reader).length > 0);
		const canSubmitWithoutSession = derived(this, reader => !this._environment.read(reader) && !this._session.read(reader));
		const deferredNotificationsEnabled = observableFromEvent(
			this,
			this._usage.onDidChangeCreatedSessionCount(this._store),
			() => this._hasEnoughSessionsForFirstRunNotices(),
		);

		const hostCreationProviderId = observableFromEvent(this, this.agentHostFilterService.onDidChange, () => isWeb ? this.agentHostFilterService.selectedHost?.sessionCreationProviderId : undefined);
		const creationProviderId = derived(this, reader => {
			const environment = this._environment.read(reader);
			return environment?.providerIds.length === 1 ? environment.providerIds[0] : hostCreationProviderId.read(reader);
		});
		const creationProviderKey = NewSessionCreationProviderIdContext.bindTo(contextKeyService);
		this._register(autorun(reader => creationProviderKey.set(creationProviderId.read(reader) ?? '')));
		this._register(toDisposable(() => creationProviderKey.reset()));

		const backgroundSend = this._backgroundSend;
		const newChatInput = this.instantiationService.createInstance(SharedChatInputComposer, {
			selectEnvironment: async providerId => {
				const provider = this.sessionsProvidersService.getProvider(providerId);
				const environment = provider && getRemoteSessionCreationEnvironment(provider);
				if (!environment) {
					throw new Error(localize('environmentPicker.unavailable', "This environment is no longer available."));
				}
				await this._selectEnvironment(environment);
				this._newChatInput.focus();
			},
			inputEditorOptions: this.options.inputEditorOptions,
			separateSessionControls: this.options.newSessionPresentation.separateSessionControls,
			submitOverride: anchor => this._submitScheduledDraft(anchor),
			shouldPersistInput: () => !this._isDraftPreview.get(),
			session: this._session,
			getWorkspacePreselectionSource: () => this._isQuickChatComposer.get()
				? NewSessionWorkspacePreselectionSource.None
				: this._workspacePicker.preselectionSource,
			getWorkspaceSelection: () => this._isQuickChatComposer.get()
				? { ...this._workspacePicker.selectionSnapshot, folderUri: undefined, origin: WorkspaceSelectionOrigin.None, state: 'noWorkspace' }
				: this._workspacePicker.selectionSnapshot,
			onDidChangeWorkspaceSelection: Event.any(this._workspacePicker.onDidChangeSelection, Event.fromObservableLight(this._isQuickChatComposer)),
			canApplyWorkspaceDefault: () => this._canApplyWorkspaceDefault(),
			sendRequest: async ({ query, attachments, background, userInteraction }) => this._send(query, attachments, background, userInteraction),
			inputSnapshot: this._draftHost?.input,
			// The composer of its pane's draft is gone once the draft is sent; a send that didn't start goes to the composer that shows now.
			restoreUnsentInput: this._detached ? undefined : input => {
				const composer = this.newSessionComposerService.activeComposer.get();
				return !composer?.restoreUnsentInput ? 'gone' : composer.restoreUnsentInput(input) ? 'restored' : 'busy';
			},
			getSavedDraftId: () => this._savedDraftComposer && this.sessionDraftsService.getDraftRevision(this._savedDraftComposer) ? this._savedDraftComposer.id : undefined,
			onDidChangeDraft: this._savedDraftComposer ? input => this._savedDraftComposer!.updateInput(input) : undefined,
			onWillSendDraft: input => {
				this._sendingSessionFolders = true;
				if (this._savedDraftComposer) {
					this._captureSavedDraftTarget();
					this._savedDraftComposer.willSend(input);
				}
			},
			onDidSendDraft: accepted => {
				this._savedDraftComposer?.didSend(accepted);
				this._didSendSessionFolders(accepted);
			},
			canSchedule: derived(this, reader => {
				this.scheduledChatsService.enabled.read(reader);
				this.scheduledChatsService.availableProviders.read(reader);
				return !!this._savedDraftComposer && canSendRequest.read(reader)
					&& !this._comparisonSelection.enabled.read(reader) && this._feedbackItems.read(reader).length === 0
					&& this._environment.read(reader)?.kind !== 'container'
					&& this.scheduledChatsService.canSchedule(this._session.read(reader));
			}),
			scheduleRequest: anchor => this._scheduleRequest(anchor),
			get preserveInputFocusOnSend() { return backgroundSend || viewsService.getViewWithId<SessionsView>(SessionsViewId)?.grouping === SessionsGrouping.Inbox; },
			confirmSend: async query => {
				if (this._savedDraftComposer) {
					try {
						this.scheduledChatsService.assertUnscheduled(this._savedDraftComposer.id, this._newChatInput.getDraft());
					} catch (error) {
						this.notificationService.error(error);
						return false;
					}
				}
				return this._comparisonSelection.enabled.get() || !this._inputController || this._inputController.confirmBeforeSend(query);
			},
			modelPickerComparison: this._comparisonSelection,
			sendButtonLabel: derived(this, reader => this._isDraftPreview.read(reader)
				? this._scheduledDraftLabel.read(reader)
				: this._comparisonSelection.enabled.read(reader)
					? localize('comparisonPicker.runAttempts', "Run {0} Attempts", this._comparisonSelection.attemptModelIds.read(reader).length)
					: undefined),
			sendButtonLabelOnly: this._isDraftPreview,
			inputVisible: this.options.inputVisible,
			hostVisible: this.options.hostVisible,
			hideChatWidgetWhileHidden: this.options.hideChatWidgetWhileHidden,
			canSendRequest,
			canSubmitWithoutSession,
			hasAdditionalSendContent: hasFeedback,
			loading,
			placeholder: NEW_SESSION_PROMPT_PLACEHOLDER,
			onboardingTargetId: 'sessions.newSession.input',
			supportsBackground: true,
			...this._globalTargetOptions(),
			deferredNotificationsEnabled,
			petHostPreferred: this.options.petHostPreferred,
			renderChatPet: this.options.renderChatPet,
			getChatPetPlatformElements: () => [
				...(this._welcomeMessageTitle ? [this._welcomeMessageTitle] : []),
				...this._workspacePicker.getChatPetPlatformElements(),
			],
			getChatPetBasePlatformElement: () => this._workspacePickerRow?.classList.contains('new-chat-session-options') ? this._workspacePickerRow : undefined,
			getChatPetJumpGameElement: () => this._welcomeMessageTitle,
			onDidChangeChatPetPlatform: Event.any(this._workspacePicker.onDidChangeChatPetPlatform, this._onDidChangeChatPetPlatform.event),
			setChatPetPlatformOccupation: occupation => this._setChatPetPlatformOccupation(occupation),
			sessionTypePickerOptions: {
				providerId: creationProviderId,
				allowedProviders: derived(this, reader => {
					providersChanged.read(reader);
					return this._environment.read(reader)?.providerIds ?? this.sessionsProvidersService.getProviders().map(provider => provider.id);
				}),
				presentation: derived(this, reader => this._environment.read(reader)?.kind === 'cloud' ? { label: localize('environmentPicker.copilot', "Copilot"), icon: Codicon.copilot } : undefined),
				prepareSessionTypeSelection: pick => this._prepareSessionTypeSelection(pick),
				focusCommand: {
					id: FOCUS_NEW_SESSION_HARNESS_PICKER_COMMAND_ID,
					label: localize('newSessionHarnessPicker.tooltip', "Agent harness for the new session"),
					when: FOCUS_NEW_SESSION_HARNESS_PICKER_WHEN,
					enabled: constObservable(true),
				},
			},
		});
		this._register(toDisposable(() => newChatInput.saveState()));
		const savedDraftRegistration = this._register(new MutableDisposable());
		this._newChatInput = this._register(newChatInput);
		if (this._savedDraftComposer) {
			this._register(this._trackSavedDraftTarget());
			savedDraftRegistration.value = this.sessionDraftsService.registerComposer(this._savedDraftComposer,
				(draft, token, preserveFocus) => this._restoreSavedDraft(draft, token, preserveFocus),
				() => {
					this._savedDraftTargetUnavailable.set(false, undefined);
					this._newChatInput.setDraft({ inputText: '', attachments: [] });
				},
				() => this._newChatInput.focus());
			this._register(this._trackSavedDraftVisibility());
		}
		this._register(this._trackSessionPreparation());
		this._register(this._trackComparisonSelection(comparisonConfigResolving));
		this.pickerVisibility = derived(this, reader => this._activeEmptyState.read(reader)
			? noSessionPickerVisibility
			: newChatInput.pickerVisibility.visibility.read(reader));
		const workspacePickerSelectionChanged = observableSignalFromEvent(this, this._workspacePicker.onDidChangeSelection);
		const selectedSessionTypeChanged = observableSignalFromEvent(this, this._newChatInput.sessionTypePicker.onDidChangeSelectedPick);
		this._newChatInput.sessionTypePicker.setSessionWorkspaceFolderSource(derived(this, reader => {
			workspacePickerSelectionChanged.read(reader);
			return this._isQuickChatComposer.read(reader) ? undefined : this._workspacePicker.selectedFolderUri;
		}));
		this._newChatInput.setTargetLabels(derived(this, reader => {
			workspacePickerSelectionChanged.read(reader);
			selectedSessionTypeChanged.read(reader);
			return this._getCustomizationTargetLabels(reader);
		}));
		if (this.options.initialAttachments?.length) {
			this._newChatInput.addAttachments(...this.options.initialAttachments);
		}

		this._register(newSessionComposerService.registerComposer(this._newChatInput, derived(this, reader => this._takesGlobalComposerActions(reader)), this._newChatInput.host));

		// Comment 3: Bind Agent mode in the scoped context so that Agent-only tips
		// (messageQueueing, subagents, etc.) are eligible and chatModeKind-based
		// when-clauses evaluate correctly against this composer's actual mode.
		const chatModeKindKey = ChatContextKeys.chatModeKind.bindTo(contextKeyService);
		chatModeKindKey.set(ChatModeKind.Agent);
		this._register(toDisposable(() => chatModeKindKey.reset()));

		// Comment 4: Route tip command links to this composer's own pickers
		// so they do not fall through to IChatWidgetService.lastFocusedWidget
		// (which this composer is not registered with).
		this._register(this.openerService.registerOpener({
			open: async (resource: URI | string): Promise<boolean> => {
				if (!this._chatTipPresenter.value?.current) {
					return false;
				}
				const link = typeof resource === 'string' ? resource : resource.toString();
				if (link === 'command:workbench.action.chat.openModelPicker') {
					this._newChatInput.openModelPicker();
					return true;
				}
				if (link === 'command:workbench.action.chat.openPlan') {
					// Plan mode is not available in the new-session composer; consume
					// the link without action so it does not misfire on a stale widget.
					return true;
				}
				return false;
			}
		}));

		this._register(this._workspacePicker.onDidSelectWorkspace(folderUri => this._handleWorkspaceSelection(folderUri, this._workspacePicker.selectionSnapshot.origin !== WorkspaceSelectionOrigin.User)));
		this._register(this._workspacePicker.onDidChangeSelectedWorkspaceFolders(() => this._handleSelectedWorkspaceFoldersChange().catch(onUnexpectedError)));
		this._register(this._workspacePicker.onDidSelectWorkspaceMode(({ folderUri, preferDevContainer }) => {
			const environment = this._environment.get();
			this._preferredDevContainerFolderUri = preferDevContainer || environment?.kind === 'container' ? folderUri : undefined;
			if (preferDevContainer && environment && environment.kind !== 'container') {
				this._pickedEnvironment.set({ ...environment, id: `container:${environment.id}`, kind: 'container', label: getFolderDevContainerEnvironmentLabel(), icon: Codicon.remote }, undefined);
			}
		}));
		this._register(this._workspacePicker.onDidSelectContext(context => {
			const contextUri = context.uri.toString();
			this._newChatInput.attachTextContext(
				context.label,
				`GitHub context: ${contextUri}`,
				context.icon,
				`github-context:${contextUri}`,
			);
			this._newChatInput.focus();
		}));
		this._register(this._workspacePicker.onDidSelectFolderContext(folderUri => {
			this._newChatInput.addAttachments({
				kind: 'directory',
				id: getAdditionalFolderContextId(folderUri),
				name: basename(folderUri),
				value: folderUri,
			});
			this._newChatInput.focus();
		}));
		this._register(this._workspacePicker.onDidSelectRepositoryContext(({ workspace }) => {
			const folderUri = workspace.folders[0].root;
			this._newChatInput.addAttachments({
				kind: 'generic',
				id: getAdditionalRepositoryContextId(workspace.uri),
				name: workspace.label,
				value: folderUri,
				icon: workspace.icon,
			});
			this._newChatInput.focus();
		}));
		this._register(this._workspacePicker.onDidRemoveAttachedContext(id => this._newChatInput.removeAttachment(id)));
		this._registerSessionFolders();
		const syncAttachedContext = () => this._workspacePicker.syncAttachedContext(this._newChatInput.attachments);
		syncAttachedContext();
		this._register(this._newChatInput.onDidChangeAttachments(() => {
			syncAttachedContext();
		}));
		this._register(this._newChatInput.sessionTypePicker.onDidSelectSessionType(async pick => {
			this._savedDraftComposer?.cancelRecovery();
			this._savedDraftTargetUnavailable.set(false, undefined);
			this.newSessionComposerService.notifyUserWorkspaceSelection();
			this._requestTarget(target => ({ ...target, providerId: pick?.providerId, sessionTypeId: pick?.sessionTypeId }));
			// A quick chat has no folder: re-create the draft with the picked
			// type via openQuickChat (mirrors the folder path's draft recreation).
			if (this._isQuickChatComposer.get()) {
				this._pendingPreferredUpgrade.clear();
				this._openQuickChat(pick ? { providerId: pick.providerId, sessionTypeId: pick.sessionTypeId } : undefined);
				this._newChatInput.focus();
				return;
			}
			await this._selectSessionType(this._workspacePicker.selectedFolderUri, pick);
			this._newChatInput.focus();
		}));
		this._register(this.sessionsManagementService.onDidChangeSessionTypes(() => this._restoreNoWorkspaceDraft()));
		this._register(this._keepComposerModel());
		if (this._draftHost?.setRequestedTarget) {
			this._register(this._trackUserModelSelections());
			this._register(this._trackUserAgentSelections());
		}
		if (this._draftHost) {
			this._register(this._reseedAfterFailedSend(this._draftHost));
			// Its host aims it at another folder, such as where the window's folder moved: its draft is created there
			if (this._draftHost.onDidRetarget) {
				this._register(this._draftHost.onDidRetarget(target => {
					if (!isSessionCreated(this._session.get())) {
						this._seedRequestedTarget(target);
					}
				}));
			}
		}

		// Comment 2: Re-evaluate the tip when the selected model changes, because
		// some tips (e.g. tip.switchToAuto) are only eligible for specific models.
		let previousModelId: string | undefined;
		this._register(autorun(reader => {
			const modelId = this._newChatInput.selectedModelState.read(reader).currentModel?.identifier;
			if (previousModelId !== undefined && previousModelId !== modelId) {
				this._renderChatTip();
			}
			previousModelId = modelId;
		}));

		// Re-sync the picker's displayed selection when the session's workspace
		// changes externally (e.g. sessionsService.openNewSession({ folderUri })).
		let previousFolderUri = this._session.get()?.workspace.get()?.folders[0]?.root;
		this._register(autorun(reader => {
			const session = this._session.read(reader);
			const workspace = session?.workspace.read(reader);
			const folderUri = workspace?.folders[0]?.root;
			this._handlePromptOptionsWorkspaceChange(previousFolderUri, folderUri);
			previousFolderUri = folderUri;
			this._syncWorkspacePickerFromSessionWorkspace(session, workspace);
		}));

		this._register(autorun(reader => {
			providersChanged.read(reader);
			workspacePickerSelectionChanged.read(reader);
			const continuation = this._readContinuation(reader);
			if (continuation) {
				void this._followSuccessor(continuation.folderUri, continuation.providerId, continuation.successorFolderUri, continuation.successorProviderId, continuation.mapResource);
			}
		}));
	}

	/**
	 * The provider that continues the selected workspace's host, such as a shared remote's direct connection that is
	 * connected again, whose GitHub environment then becomes unavailable, or the GitHub environment that takes over a
	 * remote disconnected with Keep Sharing.
	 */
	private _readContinuation(reader: IReader): { folderUri: URI; providerId: string; successorFolderUri: URI; successorProviderId: string; mapResource: (resource: URI) => URI | undefined } | undefined {
		const folderUri = this._workspacePicker.selectedFolderUri;
		const providerId = this._workspacePicker.selectedResolved?.providerId;
		if (!folderUri || !providerId) {
			return undefined;
		}
		const provider = this.sessionsProvidersService.getProvider(providerId);
		const successor = provider && isAgentHostProvider(provider) ? provider.successor?.read(reader) : undefined;
		const successorFolderUri = successor?.mapResource(folderUri);
		if (successor && successorFolderUri) {
			return { folderUri, providerId, successorFolderUri, successorProviderId: successor.providerId, mapResource: resource => successor.mapResource(resource) };
		}
		for (const candidate of this.sessionsProvidersService.getProviders()) {
			const predecessor = candidate.id !== providerId && isAgentHostProvider(candidate) ? candidate.predecessor?.read(reader) : undefined;
			const candidateFolderUri = predecessor?.providerId === providerId ? predecessor.mapResource(folderUri) : undefined;
			if (predecessor && candidateFolderUri) {
				return { folderUri, providerId, successorFolderUri: candidateFolderUri, successorProviderId: candidate.id, mapResource: resource => predecessor.mapResource(resource) };
			}
		}
		return undefined;
	}

	private _trackSessionPreparation(): IDisposable {
		const changed = observableSignalFromEvent(this, this._newChatInput.onDidChangeInput);
		return autorun(reader => {
			if (this._isDraftPreview.read(reader)) {
				return;
			}
			changed.read(reader);
			const session = this._session.read(reader);
			if (session && !isSessionCreated(session, reader) && !session.isNewSessionRequestInProgress?.read(reader)
				&& this._newChatInput.getInputValue().trim()) {
				this.sessionsProvidersService.getProvider(session.providerId, session.sessionId)?.prepareNewSessionWhileComposing?.(session.sessionId);
			}
		});
	}

	private _trackComparisonSelection(configurationResolving: IObservable<boolean>): IDisposable {
		let comparisonHarness: string | undefined;
		return autorun(reader => {
			const session = this._session.read(reader);
			const harness = session ? JSON.stringify([session.providerId, session.sessionType]) : undefined;
			if (!this._compareAgentsEnabled.read(reader) || harness !== undefined && comparisonHarness !== undefined && harness !== comparisonHarness) {
				this._comparisonSelection.reset();
			}
			if (harness !== undefined) {
				comparisonHarness = harness;
			}
			this._newChatInput.selectedModelState.read(reader);
			if (session && !session.loading.read(reader) && !configurationResolving.read(reader) && this._comparisonSelection.available.read(reader)) {
				this._comparisonSelection.retainModels(this._getComparisonModelIds());
			}
		});
	}

	private _syncWorkspacePickerFromSessionWorkspace(session: ISession | undefined, workspace: ISessionWorkspace | undefined): void {
		const folderUri = workspace?.folders[0]?.root;
		if (session && folderUri && !this._workspacePicker.matchesSelectedWorkspace(workspace)) {
			this._workspacePicker.setSelectedWorkspace(folderUri, { fireEvent: false, origin: WorkspaceSelectionOrigin.SessionSync, sessionWorkspaceUri: this._getDraftWorkspaceConfig(session.sessionId, workspace)?.uri, sessionFolders: workspace?.folders.map(folder => folder.root) });
		}
	}

	private _handlePromptOptionsWorkspaceChange(previousFolderUri: URI | undefined, folderUri: URI | undefined): void {
		const workspaceChanged = previousFolderUri
			? !folderUri || !this.uriIdentityService.extUri.isEqual(previousFolderUri, folderUri)
			: !!folderUri;
		if (!workspaceChanged) {
			return;
		}
		if (folderUri) {
			void this._refreshPromptOptions();
		} else {
			this._newChatInput.clearPromptOptions();
		}
	}

	// --- Rendering ---

	get inputContentElement(): HTMLElement | undefined {
		return this._inputContentElement;
	}

	render(parent: HTMLElement): void {
		const element = dom.append(parent, dom.$('.sessions-chat-widget'));
		const composerFocus = NewSessionComposerFocusContext.bindTo(this.contextKeyService);
		const focusTracker = this._register(dom.trackFocus(element));
		this._register(focusTracker.onDidFocus(() => composerFocus.set(true)));
		this._register(focusTracker.onDidBlur(() => composerFocus.set(false)));
		this._register(toDisposable(() => composerFocus.reset()));
		const chatWidgetContainer = dom.append(element, dom.$('.new-chat-widget-container'));
		const chatWidgetContent = this._inputContentElement = dom.append(chatWidgetContainer, dom.$(`.new-chat-widget-content.${chatInputStackClass}`));
		this._presentation = this._register(this.options.newSessionPresentation.create(false, this.instantiationService));
		this._presentation.render(chatWidgetContainer, chatWidgetContent);
		if (!this._inEditorWindow && (!this._detached || this._composesForAllSessions.get())) {
			this._register(this.instantiationService.createInstance(NewSessionWelcomeGraphic, {
				content: chatWidgetContent,
				layoutRoot: chatWidgetContainer,
				visible: this.options.inputVisible ?? constObservable(true),
				composing: observableFromEvent(this, this._newChatInput.onDidChangeInput, () => !!this._newChatInput.getInputValue().trim()),
			}));
		}
		const welcomeMessage = dom.append(chatWidgetContent, dom.$('.new-session-welcome-message'));
		const welcomeMessageTitle = dom.append(welcomeMessage, dom.$('h2.new-session-welcome-message-title'));
		this._welcomeMessageTitle = welcomeMessageTitle;
		this._welcomePetPlatform = dom.append(welcomeMessage, dom.$('span.new-session-welcome-pet-platform', { 'aria-hidden': 'true' }));
		const welcomeMessageActions = dom.append(welcomeMessage, dom.$('.new-session-welcome-message-actions'));
		this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, welcomeMessageActions, Menus.NewSessionWelcome, {
			ariaLabel: localize('newSession.welcome.actions', "Welcome message actions"),
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			toolbarOptions: { primaryGroup: () => true },
			telemetrySource: 'newSessionWelcome',
			menuOptions: { arg: welcomeMessageActions },
		}));
		this._register(dom.addDisposableListener(welcomeMessage, dom.EventType.CONTEXT_MENU, event => {
			event.preventDefault();
			event.stopPropagation();
			const mouseEvent = new StandardMouseEvent(dom.getWindow(welcomeMessage), event);
			this.contextMenuService.showContextMenu({
				getAnchor: () => mouseEvent,
				menuId: Menus.NewSessionWelcomeContext,
				contextKeyService: this.contextKeyService,
			});
		}));

		const welcomeName = this._register(this.instantiationService.createInstance(WelcomeName, this._showWelcomePhrases));
		const configuredWelcomeMessagesChanged = observableSignalFromEvent(
			this,
			Event.filter(this.configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(NEW_SESSION_WELCOME_MESSAGES_SETTING)),
		);
		this._register(autorun(reader => {
			configuredWelcomeMessagesChanged.read(reader);
			const inputVisible = this.options.inputVisible?.read(reader) ?? true;
			const phrases = getNewSessionWelcomePhrases(
				this.configurationService.getValue<INewSessionWelcomeMessagesConfiguration | undefined>(NEW_SESSION_WELCOME_MESSAGES_SETTING),
				welcomeName.name.read(reader),
			);
			const phrase = this._updateWelcomeMessage(
				welcomeMessage,
				welcomeMessageTitle,
				this._showWelcomePhrases.read(reader),
				phrases,
				this._welcomePhraseIndex,
			);
			chatWidgetContent.classList.toggle('welcome-phrases-visible', !!phrase);
			this._onDidChangeChatPetPlatform.fire();
			this._announceWelcomeMessage(phrase, inputVisible);
		}));

		if (this.options.renderAquarium !== false) {
			this._aquariumToggle = this._register(this.aquariumService.mountToggle(element));
		}
		const aquariumAction = this._register(new Action(
			'sessions.aquarium.showAction',
			localize('aquariumAction', "Aquarium"),
			undefined,
			true,
			() => this.aquariumService.toggleActionVisibility()
		));
		const petAction = this._register(new Action(
			'sessions.chatPet.toggle',
			localize('petAction', "Pet (/vscode-pet)"),
			undefined,
			true,
			() => this.chatPetService.toggle()
		));
		this._register(dom.addDisposableListener(element, dom.EventType.CONTEXT_MENU, (e: MouseEvent) => {
			const target = e.target as Node | null;
			if (target && chatWidgetContent.contains(target)) {
				return;
			}

			e.preventDefault();
			e.stopPropagation();
			aquariumAction.checked = this.aquariumService.actionVisible.get();
			petAction.checked = this.chatPetService.enabled.get();
			const anchor = new StandardMouseEvent(dom.getWindow(element), e);
			this.contextMenuService.showContextMenu({
				menuId: Menus.SessionChatBackgroundContext,
				contextKeyService: this.contextKeyService,
				getAnchor: () => anchor,
				getActions: () => [
					...(this.options.renderAquarium !== false ? [aquariumAction] : []),
					...(this.options.renderChatPet !== false ? [petAction] : []),
				],
				getCheckedActionsRepresentation: () => 'checkbox',
			});
		}));

		this._renderBackgroundSendStatus(chatWidgetContent);
		const workspacePickerContainer = dom.append(chatWidgetContent, dom.$('.new-session-workspace-picker-container'));
		// On web (vscode.dev / insiders.vscode.dev) the workspace picker is
		// scoped to the currently selected agent host. When no hosts are
		// known there is nothing for the user to pick, so swap the picker
		// out for the no-agent-host empty state. On Electron desktop the
		// regular picker is always functional (the local Copilot provider
		// is always available) so this branch is web-only.
		this._register(isWeb
			? this._renderEmptyStateGate(workspacePickerContainer, chatWidgetContent)
			: this._renderWorkspacePicker(workspacePickerContainer));

		if (!isWeb) {
			this._quickChatHeaderPickerHost = dom.append(chatWidgetContent, dom.$('.new-session-quick-chat-header.sessions-workspace-category-picker'));
		}

		this._renderFeedbackBanner(chatWidgetContent);
		this._trackScheduledDraftLabel(chatWidgetContent);
		const belowInputSurfaces = dom.$(`.new-session-below-input-surfaces.${chatInputSurfaceStackClass}`);
		// Files and other attachments can be dropped anywhere on the view, not only on the input.
		this._newChatInput.render(chatWidgetContent, parent, { notices: belowInputSurfaces, dropTarget: element });
		this._register(autorun(reader => {
			const isQuickChat = this._isQuickChatComposer.read(reader);
			const isWorkspacePickerQuickChat = this._isWorkspacePickerQuickChat.read(reader);
			this._newChatInput.placeRepositoryControls(
				!isQuickChat || isWorkspacePickerQuickChat
					? this._workspaceRepositoryControlsHost
					: undefined
			);
		}));
		const updateBelowInputSurfacesHeight = () => {
			if (chatWidgetContainer.closest('.phone-layout')) {
				belowInputSurfaces.style.removeProperty('max-height');
				return;
			}
			const availableHeight = chatWidgetContainer.getBoundingClientRect().bottom - belowInputSurfaces.getBoundingClientRect().top;
			belowInputSurfaces.style.maxHeight = `${Math.max(0, availableHeight)}px`;
		};
		const belowInputSurfacesResizeObserver = this._register(new dom.DisposableResizeObserver(
			'NewChatWidget.belowInputSurfaces',
			updateBelowInputSurfacesHeight,
			dom.getWindow(belowInputSurfaces),
		));
		this._register(belowInputSurfacesResizeObserver.observe(chatWidgetContainer));
		this._register(belowInputSurfacesResizeObserver.observe(chatWidgetContent));
		this._register(toDisposable(() => belowInputSurfaces.style.removeProperty('max-height')));
		this._register(this.instantiationService.createInstance(NewChatConnectorRecommendations, {
			getInputValue: () => this._newChatInput.getInputValue(),
			onDidChangeInputValue: this._newChatInput.onDidChangeInput,
		}, undefined));

		// The tip, migration notice and worktree suggestion show one at a time, by priority,
		// and only once the user started enough sessions.
		const banners = this._register(this.instantiationService.createInstance(NewSessionBanners));
		const chatTipContainer = dom.$(`.new-session-getting-started-tip.new-session-getting-started-tip-below.chat-getting-started-tip-container.${chatInputStackSlotClass}`);
		belowInputSurfaces.prepend(chatTipContainer);
		this._register(this.instantiationService.createInstance(NewChatMigrationNotice, belowInputSurfaces, banners, this._session, () => this.focusInput()));
		if (this.options.newSessionInput?.createComposer) {
			this._inputController = this._register(this.options.newSessionInput.createComposer(belowInputSurfaces, {
				session: this._session,
				pickerVisibility: this._newChatInput.pickerVisibility,
				visible: derived(this, reader => this._isShown(reader)),
				getInputValue: () => this._newChatInput.getInputValue(),
				onDidChangeInput: this._newChatInput.onDidChangeInput,
				focusInput: () => this.focusInput(),
				revealIsolationPicker: () => this._presentation?.revealOptions?.(),
				openIsolationPicker: () => this.focusWorktreePicker({ focusValue: 'worktree' }),
				banners,
			}, this.instantiationService));
		}
		const foregroundSessionCountKeys = new Set([ChatContextKeys.foregroundSessionCount.key]);
		const foregroundSessionCount = observableFromEvent(this,
			Event.filter(this.contextKeyService.onDidChangeContext, e => e.affectsSome(foregroundSessionCountKeys)),
			() => this.contextKeyService.getContextKeyValue<number>(ChatContextKeys.foregroundSessionCount.key));
		const tipsEnabled = observableConfigValue<boolean>('chat.tips.enabled', true, this.configurationService);
		// The composer owns one foreground chat widget itself. Another foreground widget raises the count
		// above one and suppresses the tip, as does the no-agent-host empty state.
		const chatTipBanner = this._register(banners.register(NewSessionBannerPriority.Tip, derived(this, reader => tipsEnabled.read(reader) && shouldShowNewSessionChatTip(
			!this._activeEmptyState.read(reader),
			foregroundSessionCount.read(reader),
		))));
		this._chatTipPresenter.value = this.instantiationService.createInstance(
			ChatInputTipPresenter,
			{
				container: chatTipContainer,
				// Reset tip rotation the first time this composer becomes the only
				// foreground surface, so a returning user gets a fresh tip.
				onBeforeUpdate: () => this._prepareChatTipSession(),
				isEligible: () => chatTipBanner.isShowing.get(),
				focusInput: () => this.focusInput(),
			},
			this._newChatInput.noticeHost,
		);
		// Re-evaluates the tip as its conditions change, and as other banners take or free the space. Every
		// change of the foreground count does, so returning from other foreground chats resets tip rotation.
		this._register(autorun(reader => {
			foregroundSessionCount.read(reader);
			this._updateChatTip(chatTipBanner.isShowing.read(reader), chatTipContainer);
		}));

		// Quick chat composer: retain the picker only when it created the
		// workspace-less draft, so the user can switch back to a workspace.
		// Quick chats are only created on desktop (the local agent host), so
		// leave the web empty-state gate's key management untouched.
		this._register(autorun(reader => {
			const isQuickChat = this._isQuickChatComposer.read(reader);
			const isWorkspacePickerQuickChat = this._isWorkspacePickerQuickChat.read(reader);
			chatWidgetContent.classList.toggle('quick-chat', isQuickChat && !isWorkspacePickerQuickChat);
			this._workspacePicker.refreshPresentation();
			if (!isWeb) {
				this._newChatInput.pickerVisibility.setVisible('workspace', !isQuickChat || isWorkspacePickerQuickChat);
			}
		}));

		if (!isWeb) {
			this._register(autorun(reader => {
				const isQuickChat = this._isQuickChatComposer.read(reader);
				const isWorkspacePickerQuickChat = this._isWorkspacePickerQuickChat.read(reader);
				this._compareAgentsEnabled.read(reader);
				const session = this._session.read(reader);
				session?.loading.read(reader);
				const provider = session ? this.sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
				if (session && provider && isAgentHostProvider(provider)) {
					provider.isSessionConfigResolving(session.sessionId, session.mainChat.read(reader).resource).read(reader);
				}
				const useHeaderHost = isQuickChat && !isWorkspacePickerQuickChat;
				const target = useHeaderHost ? this._quickChatHeaderPickerHost : this._workspaceSessionOptionsHost;
				if (!target) {
					return;
				}
				this._renderSessionTypePicker(target, useHeaderHost);
			}));
		}

		// Create initial session for any workspace already selected at construct time.
		// If the selection arrives later (provider registers asynchronously), the
		// picker fires onDidSelectWorkspace and our listener handles it.
		// Skip if an active session already exists (restored by openNewSession
		// from a new-session draft when navigating back from another session).
		this._seedWorkspaceDraft();

		// Re-seed the selected target when the composer swaps out of quick-chat
		// mode without another active draft.
		if (!isWeb) {
			let wasQuickChat = this._isQuickChatComposer.get();
			this._register(autorun(reader => {
				const isQuickChat = this._isQuickChatComposer.read(reader);
				if (wasQuickChat && !isQuickChat && !this._session.read(reader)) {
					if (!this._workspacePicker.refreshAutomaticSelection()) {
						this._seedWorkspaceDraft();
					}
				}
				wasQuickChat = isQuickChat;
			}));
		}

		chatWidgetContainer.classList.add('revealed');
	}

	private async _prepareSessionTypeSelection(pick: IPickedSessionType): Promise<boolean> {
		const folderUri = this._workspacePicker.selectedFolderUri;
		if (!folderUri || this._isPreferredServable(folderUri, pick)) {
			return true;
		}
		const workspace = this._workspacePicker.selectedResolved?.workspace;
		if (folderUri.scheme !== GITHUB_REMOTE_FILE_SCHEME || workspace?.group !== SESSION_WORKSPACE_GROUP_GITHUB) {
			return false;
		}
		const [owner, repository] = folderUri.path.split('/').filter(Boolean);
		if (!owner || !repository) {
			return false;
		}
		try {
			const repositoryPath = await this.commandService.executeCommand<string>(
				'git.clone',
				`https://github.com/${owner}/${repository}.git`,
				undefined,
				{ postCloneAction: 'none', returnRepositoryPath: true },
			);
			if (!repositoryPath || repositoryPath.endsWith('.code-workspace')) {
				return false;
			}
			const localFolderUri = URI.file(repositoryPath);
			if (!this._isPreferredServable(localFolderUri, pick)) {
				this.logService.error(`Selected session type '${pick.sessionTypeId}' cannot use cloned repository '${localFolderUri.toString()}'`);
				return false;
			}
			this._workspacePicker.setSelectedWorkspace(localFolderUri, { fireEvent: false, providerId: pick.providerId });
			return true;
		} catch (error) {
			if (!isCancellationError(error)) {
				onUnexpectedError(error);
			}
			return false;
		}
	}

	private _updateWelcomeMessage(container: HTMLElement, title: HTMLElement, visible: boolean, phrases: readonly string[], phraseIndex: number): string | undefined {
		container.hidden = !visible || phrases.length === 0;
		if (!visible || phrases.length === 0) {
			title.textContent = '';
			return undefined;
		}

		const phrase = phrases[phraseIndex % phrases.length];
		title.textContent = phrase;
		return phrase;
	}

	private _setChatPetPlatformOccupation(occupation: IChatPetPlatformOccupation | undefined): void {
		const title = this._welcomeMessageTitle;
		if (!title) {
			return;
		}
		const bounds = title.getBoundingClientRect();
		const platform = this._welcomePetPlatform;
		const occupied = !!occupation
			&& !!platform
			&& bounds.width > 0
			&& bounds.height > 0
			&& occupation.centerX >= bounds.left
			&& occupation.centerX <= bounds.right
			&& Math.abs(occupation.top - bounds.top) < 1;
		title.classList.toggle('chat-pet-platform-occupied', occupied);
		if (occupied && platform) {
			const platformParentBounds = platform.parentElement?.getBoundingClientRect() ?? bounds;
			platform.style.left = `${occupation.centerX - platformParentBounds.left}px`;
			platform.style.width = `${occupation.width}px`;
		} else {
			platform?.style.removeProperty('left');
			platform?.style.removeProperty('width');
		}
	}

	private _announceWelcomeMessage(phrase: string | undefined, inputVisible: boolean): void {
		if (
			!phrase
			|| !inputVisible
			|| this._welcomePhraseAnnounced
			|| !this.accessibilityService.isScreenReaderOptimized()
			|| !this.configurationService.getValue<boolean>(AccessibilityVerbositySettingId.NewSessionWelcome)
		) {
			return;
		}

		this._welcomePhraseAnnounced = true;
		this.accessibilityService.status(localize(
			'newSession.welcome.announcement',
			"{0}\nTo disable this announcement, set {1} to false.",
			phrase,
			AccessibilityVerbositySettingId.NewSessionWelcome,
		));
	}

	private _renderChatTip(): void {
		this._chatTipPresenter.value?.update();
	}

	/** Re-evaluates the tip in `container`. Focus inside it returns to the input as it makes way for another banner. */
	private _updateChatTip(isShowing: boolean, container: HTMLElement): void {
		const tipFocused = !isShowing && dom.isAncestorOfActiveElement(container);
		this._renderChatTip();
		if (tipFocused) {
			this.focusInput();
		}
	}

	private _prepareChatTipSession(): void {
		if (this.contextKeyService.getContextKeyValue<number>(ChatContextKeys.foregroundSessionCount.key) !== 1) {
			this._isChatTipSessionInitialized = false;
		} else if (!this._isChatTipSessionInitialized) {
			this._isChatTipSessionInitialized = true;
			this.chatTipService.resetSession();
		}
	}

	private _hasEnoughSessionsForFirstRunNotices(): boolean {
		return this._usage.createdSessionCount >= MIN_SESSIONS_FOR_FIRST_RUN_NOTICES;
	}

	/**
	 * Seed the new-session draft from the workspace picker's restored folder,
	 * unless an active session already exists (then just sync the picker to it).
	 */
	private _seedWorkspaceDraft(): void {
		if (this._savedDraftComposer?.isRestoring) {
			return;
		}
		const restoredFolderUri = this._workspacePicker.selectedFolderUri;
		if (this._syncWorkspacePickerFromActiveSession()) {
			if (this._draftHost) {
				this._resumeRequestedTargetUpgrade();
			}
			return;
		}
		// A hosted composer starts from what its host requests, such as another chat's defaults, not from the main
		// composer's last workspace.
		const requested = this._draftHost?.requestedTarget?.get();
		if (requested) {
			this._seedRequestedTarget(requested);
			return;
		}
		if (restoredFolderUri) {
			void this._createNewSession(restoredFolderUri);
		} else if (this._inEditorWindow) {
			const folderUri = this._getEditorWindowFolder();
			if (folderUri) {
				this._seedRequestedTarget({ folderUri });
			}
		} else {
			void this._restoreNoWorkspaceDraft();
		}
	}

	/**
	 * A hosted composer whose foreground request ended without starting its session, and without its slot taking the
	 * draft back, such as one its provider removed, creates a fresh draft of what it aims for, so that sending again does
	 * not ask for a workspace. Never over a draft its slot already holds, nor while it creates one.
	 */
	private _reseedAfterFailedSend(host: INewSessionDraftHost): IDisposable {
		return this.sessionsManagementService.onDidEndNewSessionRequest(({ owner, started, readopted }) => {
			if (owner !== host.slot || started || readopted || host.slot.newSession.get() || this._pendingWorkspaceCreation) {
				return;
			}
			const target = host.requestedTarget?.get();
			const folderUri = this._workspacePicker.selectedFolderUri;
			if (target) {
				this._seedRequestedTarget(target);
			} else if (folderUri) {
				void this._createNewSession(folderUri);
			} else if (this._inEditorWindow && !this._workspacePicker.isNoWorkspaceSelected()) {
				const windowFolderUri = this._getEditorWindowFolder();
				if (windowFolderUri) {
					this._seedRequestedTarget({ folderUri: windowFolderUri });
				}
			} else {
				this.selectNoWorkspace(undefined, { userSelection: false });
			}
		});
	}

	private _trackScheduledDraftLabel(parent: HTMLElement): void {
		const preview = this._savedDraftComposer?.preview;
		if (!preview) {
			return;
		}
		this._register(autorun(reader => {
			const source = preview.read(reader);
			parent.classList.toggle('scheduled-draft', !!source);
			const item = source?.request.read(reader);
			if (item?.runAt) {
				reader.store.add(renderScheduledRequestTime(item.runAt, parent, label => this._scheduledDraftLabel.set(label, undefined), true));
			} else if (!source || !this._savingScheduledDraft.read(reader)) {
				this._scheduledDraftLabel.set(source ? item?.description ?? localize('scheduledDraft.finished', "No Longer Scheduled") : undefined, undefined);
			}
		}));
	}

	private async _submitScheduledDraft(anchor?: HTMLElement, reschedule = false): Promise<boolean | undefined> {
		const composer = this._savedDraftComposer;
		const scheduled = composer?.preview.get();
		if (!composer || !scheduled) {
			return undefined;
		}
		if (this._savingScheduledDraft.get()) {
			return false;
		}
		const session = this._session.get();
		if (!session || !scheduled.request.get()?.runAt) {
			throw new Error(localize('scheduledDraft.unavailable', "This request is no longer available to edit."));
		}
		if (this._comparisonSelection.enabled.get() || this._feedbackItems.get().length) {
			throw new Error(localize('sendLater.compositionUnsupported', "Send Later is available for a single new-session request without pending review feedback."));
		}
		this._savingScheduledDraft.set(true, undefined);
		composer.isScheduling = true;
		this._newChatInput.setInputEnabled(false);
		try {
			const save = async (sendNow: boolean) => {
				this._captureSavedDraftTarget();
				const input = this._newChatInput.getDraft();
				const target = composer.target;
				await scheduled.save(input, target, session);
				composer.markScheduledSaved(input, target);
				if (sendNow) {
					await scheduled.sendNow();
				}
				composer.isScheduling = false;
				this.sessionDraftsService.stowAndClear(composer);
			};
			if (reschedule) {
				await scheduled.reschedule(anchor, () => save(true));
			} else {
				await save(false);
			}
			return true;
		} finally {
			this._savingScheduledDraft.set(false, undefined);
			composer.isScheduling = false;
			this._newChatInput.setInputEnabled(true);
			this._newChatInput.focus();
		}
	}

	private async _scheduleRequest(anchor: HTMLElement | undefined): Promise<(() => void) | undefined> {
		const scheduled = this._savedDraftComposer?.preview.get();
		if (scheduled) {
			await this._submitScheduledDraft(anchor, true);
			return undefined;
		}
		const composer = this._savedDraftComposer;
		const session = this._session.get();
		if (!composer || !session || this._comparisonSelection.enabled.get() || this._feedbackItems.get().length) {
			throw new Error(localize('sendLater.compositionUnsupported', "Send Later is available for a single new-session request without pending review feedback."));
		}
		this._captureSavedDraftTarget();
		const compositionId = composer.id;
		const revision = this.sessionDraftsService.getDraftRevision(composer);
		const input = this._newChatInput.getDraft();
		composer.isScheduling = true;
		try {
			const accepted = await this.scheduledChatsService.schedule(input, composer.target, session, compositionId, undefined, anchor);
			if (accepted) {
				return () => {
					this.sessionDraftsService.finishScheduledComposer(composer, revision);
					// Clearing the input took the pills of the scheduled chat's folders
					this._didSendSessionFolders(true);
					this.scheduledChatsService.releaseSource(compositionId);
				};
			}
			return undefined;
		} finally {
			composer.isScheduling = this.scheduledChatsService.hasPendingHandoff(compositionId, input);
		}
	}

	private _trackSavedDraftVisibility(): IDisposable {
		let wasVisible = false;
		return autorun(reader => {
			const visible = this.options.inputVisible?.read(reader) ?? true;
			const composer = this._savedDraftComposer;
			if (wasVisible && !visible && composer && !composer.isSending && !composer.isScheduling && !composer.isRestoring) {
				this._captureSavedDraftTarget();
				if (composer.preview.read(undefined) && composer.hasScheduledChanges.read(undefined)) {
					wasVisible = visible;
					return;
				}
				try {
					this.sessionDraftsService.stowAndClear(composer);
				} catch (error) {
					this.notificationService.error(error);
				}
			}
			wasVisible = visible;
		});
	}

	private _captureSavedDraftTarget(restorationComplete = false): void {
		const composer = this._savedDraftComposer;
		const session = this._session.get();
		if (!composer || (!restorationComplete && composer.isRestoring) || this._restoringSavedDraft.get() || this._savedDraftTargetUnavailable.get() || !session || isSessionCreated(session)) {
			return;
		}
		const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		const isQuickChat = session.isQuickChat?.get();
		composer.updateTarget({
			folderUri: isQuickChat ? undefined : this._workspacePicker.selectedFolderUri,
			sessionWorkspaceUri: isQuickChat ? undefined : this._workspacePicker.selectedSessionWorkspace?.uri,
			sessionFolders: isQuickChat ? undefined : this._workspacePicker.sessionFolderUris,
			providerId: session.providerId,
			sessionTypeId: session.sessionType,
			modelId: session.modelId.get(),
			modeId: session.mode.get()?.id,
			configuration: provider?.getDraftSessionConfiguration?.(session.sessionId) ?? (this._savedDraftTargetSessionId === session.sessionId ? composer.target.configuration : undefined),
			environmentId: this._environment.get()?.id ?? session.environment,
			harness: session.harness,
			applicationId: session.application.get().id,
			requireDevContainer: this._environment.get()?.kind === 'container',
			groupId: composer.target.groupId,
		});
		this._savedDraftTargetSessionId = session.sessionId;
	}

	private _trackSavedDraftTarget(): IDisposable {
		const store = new DisposableStore();
		// The folders the user adds to or removes from the draft's session change the picker's selection before, or
		// without, a change of the draft. Another folder or workspace is captured once its draft replaces this one.
		store.add(this._workspacePicker.onDidChangeSelection(() => {
			if (this._isDraftSelection()) {
				this._captureSavedDraftTarget();
			}
		}));
		store.add(autorun(reader => {
			this._restoringSavedDraft.read(reader);
			this._savedDraftTargetUnavailable.read(reader);
			const session = this._session.read(reader);
			session?.modelId.read(reader);
			session?.mode.read(reader);
			session?.workspace.read(reader);
			this._environment.read(reader);
			if (session) {
				const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
				const configProvider = provider && getSessionConfigProvider(provider);
				if (configProvider) {
					reader.store.add(configProvider.onDidChangeSessionConfig(id => {
						if (id === session.sessionId) {
							this._captureSavedDraftTarget();
						}
					}));
				}
				const modelConfiguration = provider?.getAutomationModelConfiguration?.(session.sessionId);
				if (modelConfiguration?.onDidChange) {
					reader.store.add(modelConfiguration.onDidChange(() => this._captureSavedDraftTarget()));
				}
			}
			this._captureSavedDraftTarget();
		}));
		return store;
	}

	/** Whether the picker selects the folder and workspace of the draft it shows, as opposed to one it will create. */
	private _isDraftSelection(): boolean {
		const session = this._session.get();
		const workspace = session?.workspace.get();
		const extUri = this.uriIdentityService.extUri;
		return !!session && extUri.isEqual(this._workspacePicker.selectedFolderUri, workspace?.folders[0]?.root)
			&& extUri.isEqual(this._workspacePicker.selectedSessionWorkspace?.uri, this._getDraftWorkspaceConfig(session.sessionId, workspace)?.uri);
	}

	private async _restoreSavedDraft(draft: ISavedSessionDraft, token: CancellationToken = CancellationToken.None, preserveFocus = false): Promise<void> {
		this._restoringSavedDraft.set(true, undefined);
		this._pendingPreferredUpgrade.clear();
		this._newSessionCreation.clear();
		// Defer until construction and any cancelled workspace selection have finished.
		const target = draft.target;
		try {
			await this._pendingWorkspaceCreation;
			if (token.isCancellationRequested || this._store.isDisposed) {
				return;
			}
			this._savedDraftTargetUnavailable.set(true, undefined);
			this._newChatInput.setInputEnabled(false);
			this._newChatInput.setDraft(draft.input);
			if (!this._isDraftPreview.get()) {
				writeNewChatDraftState(this.storageService, draft.input, draft.id);
			}
			if (this._savedDraftComposer) {
				this._savedDraftComposer.id = draft.id;
				this._savedDraftComposer.target = target;
			}
			const providerId = target.providerId;
			if (preserveFocus && providerId) {
				// Reload recovery can precede provider registration and session-type discovery.
				const available = observableFromEvent(this, this.sessionsManagementService.onDidChangeSessionTypes, () => {
					const provider = this.sessionsProvidersService.getProvider(providerId);
					return !!provider && (!target.sessionTypeId || provider.sessionTypes.some(type => type.id === target.sessionTypeId));
				});
				const cancellation = new CancellationTokenSource(token);
				try {
					await raceTimeout(waitForState(available, available => available, undefined, cancellation.token), 10_000);
				} finally {
					cancellation.dispose(true);
				}
				if (token.isCancellationRequested || this._store.isDisposed) {
					return;
				}
			}
			const provider = target.providerId ? this.sessionsProvidersService.getProvider(target.providerId) : undefined;
			if (target.providerId && (!provider || (target.sessionTypeId && !provider.sessionTypes.some(type => type.id === target.sessionTypeId)))) {
				throw new Error(localize('draft.providerUnavailable', "The saved draft's agent is unavailable. Reconnect it or explicitly choose another agent."));
			}
			const environment = this._environments.get().find(candidate => candidate.id === target.environmentId);
			this._pickedEnvironment.set(environment, undefined);
			if (target.folderUri) {
				this._workspacePicker.setSelectedWorkspace(target.folderUri, { fireEvent: false, providerId: target.providerId, preferDevContainer: target.requireDevContainer, persist: false, origin: WorkspaceSelectionOrigin.RestoredDraft, sessionWorkspaceUri: target.sessionWorkspaceUri, sessionFolders: target.sessionFolders });
			}
			const options: ICreateNewSessionOptions = {
				providerId: target.providerId,
				sessionTypeId: target.sessionTypeId,
				draftConfiguration: target.configuration,
				modelId: target.configuration?.modelId ?? target.modelId,
				modeId: target.configuration?.mode ?? target.modeId,
				permissionLevel: target.configuration?.permissionLevel,
				isolationMode: target.configuration?.isolationMode,
				branch: target.configuration?.branch,
			};
			// The workspace and folders of the draft's session, as the picker restored them
			const workspaceConfig = target.folderUri ? this._workspacePicker.selectedWorkspaceConfig : undefined;
			const folders = target.folderUri ? this._workspacePicker.sessionFolderUris : undefined;
			const extUri = this.uriIdentityService.extUri;
			const workspaceUnavailable = () => new Error(localize('draft.workspaceUnavailable', "The saved draft's workspace is unavailable. Its content has been kept."));
			// A saved workspace the picker no longer resolves, also by a former name, or saved folders it does not select,
			// would restore the draft in its folder alone
			const restoresSession = !!target.folderUri && (!!target.sessionWorkspaceUri || !!target.sessionFolders?.length);
			// The same folders in any order: a workspace's folders can be reordered after the draft was saved
			const isSameFolderSet = (candidates: readonly URI[], expected: readonly URI[]) => candidates.length === expected.length
				&& expected.every(folder => candidates.some(candidate => extUri.isEqual(candidate, folder)));
			const sessionWorkspace = this._workspacePicker.selectedSessionWorkspace;
			// A workspace whose file can no longer be read keeps only its last known folders: it is not restored
			const isSavedWorkspace = !!sessionWorkspace && !sessionWorkspace.missing && !!target.sessionWorkspaceUri
				&& [sessionWorkspace.uri, ...sessionWorkspace.previousUris ?? []].some(uri => extUri.isEqual(uri, target.sessionWorkspaceUri));
			// Folders added to the draft that its workspace now lists are the workspace's own, and no longer added
			const restoredFolders = folders ?? (isSavedWorkspace ? sessionWorkspace.folders : undefined) ?? [];
			if ((target.folderUri && target.sessionWorkspaceUri && !isSavedWorkspace)
				|| (target.folderUri && target.sessionFolders?.length && !isSameFolderSet(restoredFolders, target.sessionFolders))) {
				throw workspaceUnavailable();
			}
			const opened = target.folderUri
				? await this.sessionsService.openNewSession({ ...options, folderUri: target.folderUri, requireDevContainer: target.requireDevContainer, preserveNavigation: true, ...(workspaceConfig ? { workspaceConfig } : undefined), ...(folders ? { folders } : undefined) }, token)
				: undefined;
			if (opened?.created && opened.session) {
				this._requestedWorkspaceConfig = { sessionId: opened.session.sessionId, config: workspaceConfig };
			}
			const session = target.folderUri ? opened?.session : this.sessionsService.openQuickChat(options, true);
			if (token.isCancellationRequested) {
				return;
			}
			if (!session || (target.providerId && session.providerId !== target.providerId) || (target.sessionTypeId && session.sessionType !== target.sessionTypeId)) {
				throw new Error(localize('draft.targetUnavailable', "The saved draft's workspace or agent is unavailable. Its content has been kept."));
			}
			const workspace = session.workspace.get();
			// A draft that already existed, which a failed creation falls back to, is the draft's session only with its workspace
			// file and the same folders
			const requestedFolders = folders ?? workspaceConfig?.folders ?? (target.folderUri ? [target.folderUri] : []);
			const isOtherSession = (existing: ISessionWorkspace) => !isSameFolderSet(existing.folders.map(folder => folder.root), requestedFolders)
				|| !extUri.isEqual(existing.workspaceConfig?.uri, workspaceConfig?.uri);
			if (target.folderUri
				? !workspace || !this._workspacePicker.isWorkspaceOfFolder(workspace, target.folderUri) || (restoresSession && !opened?.created && isOtherSession(workspace))
				// A created draft whose agent no longer works in all of the draft's folders
				|| (!!opened?.created && !!target.sessionFolders?.length && !isSameFolderSet(workspace.folders.map(folder => folder.root), target.sessionFolders))
				: !session.isQuickChat?.get()) {
				throw workspaceUnavailable();
			}
			await this.sessionsManagementService.configureNewSessionDraft(session, options, token);
			if (token.isCancellationRequested || this._store.isDisposed) {
				return;
			}
			this._newChatInput.setDraft(draft.input);
			this._savedDraftTargetUnavailable.set(false, undefined);
		} finally {
			this._restoringSavedDraft.set(false, undefined);
			this._newChatInput.setInputEnabled(true);
		}
		this._captureSavedDraftTarget(true);
		if (!preserveFocus) {
			this._newChatInput.focus();
		}
	}

	/** New Worktree in the workspace picker: not while the checkbox beside it offers it. */
	private _getPickerNewWorktree(newWorktree: NewWorktreeChoice): IWorkspacePickerNewWorktreeOption {
		return {
			isAvailable: () => isOnInAgentsMode(ChatConfiguration.EditorWindowEnableWorktree, this.configurationService, this.agentsModeService) && !this._newWorktreeCheckboxVisible.get() && newWorktree.isAvailable(),
			isSelected: () => newWorktree.isSelected(),
			setSelected: selected => this._setNewWorktreeByUser(newWorktree, selected),
		};
	}

	/** The user's choice of New Worktree, which the requested target keeps as its placement for the composer's next draft. */
	private async _setNewWorktreeByUser(newWorktree: NewWorktreeChoice, selected: boolean): Promise<boolean> {
		const previous = this._draftHost?.requestedTarget?.get();
		this._requestTarget(target => ({ ...target, placement: selected ? 'worktree' : undefined, placementIsPreference: undefined }));
		const chosen = this._draftHost?.requestedTarget?.get();
		const choice = ++this._worktreeChoiceCount;
		const applied = await newWorktree.setSelected(selected);
		// Undone only while this is the latest choice and the composer still aims at its folder: other picks, such as the model, stay
		const current = this._draftHost?.requestedTarget?.get();
		if (!applied && !this._store.isDisposed && chosen && current && choice === this._worktreeChoiceCount && current.folderUri?.toString() === chosen.folderUri?.toString() && current.providerId === chosen.providerId) {
			this._requestTarget(target => ({ ...target, placement: previous?.placement, placementIsPreference: previous?.placementIsPreference }));
		}
		return applied;
	}

	/**
	 * Whether a composer restricted to its folders offers New Worktree as a checkbox: with worktree support on, where AI features
	 * are on, none of its folders has a worktree to pick from, its draft can work in a new worktree, and the Chat view shows the sessions list
	 * that has no No Workspace of its own.
	 */
	private _createNewWorktreeCheckboxVisible(newWorktree: NewWorktreeChoice | undefined, allowedFolders: IObservable<readonly URI[]> | undefined): IObservable<boolean> {
		if (!newWorktree || !allowedFolders) {
			return constObservable(false);
		}
		const chatEnabled = observableFromEvent(this, Event.filter(this.contextKeyService.onDidChangeContext, e => e.affectsSome(new Set([ChatContextKeys.enabled.key]))), () => this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled));
		// The Sessions list of the Chat view, as the Chat view's own New Worktree checkbox reads it
		const sessionsListEnabled = observeOnInAgentsMode(ChatConfiguration.ChatViewSessionsListEnabled, this.configurationService, this.agentsModeService);
		const worktreeSupport = observeOnInAgentsMode(ChatConfiguration.EditorWindowEnableWorktree, this.configurationService, this.agentsModeService);
		return derived(this, reader => {
			if (!worktreeSupport.read(reader) || !chatEnabled.read(reader) || sessionsListEnabled.read(reader)) {
				return false;
			}
			this._environmentWorkspaceChanged.read(reader);
			this._session.read(reader);
			return !allowedFolders.read(reader).some(folder => this._draftHost?.getFolderPresentation?.(folder)?.kind === 'worktree') && newWorktree.isAvailable();
		});
	}

	private _seedRequestedTarget(target: INewSessionTarget): void {
		const pick = target.sessionTypeId ? { providerId: target.providerId, sessionTypeId: target.sessionTypeId } : undefined;
		if (target.folderUri) {
			// In a Dev Container, as the session it inherits from runs, its environment shows that.
			if (target.requireDevContainer) {
				this._reconcileWorkspaceEnvironment({ providerId: target.providerId, preferDevContainer: true });
			}
			// Not persisted: the main composer's last workspace stays its own.
			// A workspace file is selected as the workspace, so the draft is created in it
			this._workspacePicker.setSelectedWorkspace(target.folderUri, { fireEvent: false, providerId: target.providerId, ...(target.requireDevContainer ? { preferDevContainer: true } : {}), persist: false, origin: WorkspaceSelectionOrigin.RestoredDraft, ...(target.workspaceConfig ? { sessionWorkspaceUri: target.workspaceConfig.uri } : {}) });
			const placement: IPendingWorktreePlacement | undefined = target.placement === 'worktree' && isOnInAgentsMode(ChatConfiguration.EditorWindowEnableWorktree, this.configurationService, this.agentsModeService) ? { folderUri: target.folderUri, sessionId: undefined, previousSessionId: this._session.get()?.sessionId, isPreference: target.placementIsPreference } : undefined;
			this._pendingWorktreePlacement.set(placement, undefined);
			const creation = this._createNewSession(target.folderUri, pick);
			if (placement) {
				void creation.then(result => this._bindWorktreePlacement(placement, result), () => this._bindWorktreePlacement(placement, undefined));
			}
		} else if (this._inEditorWindow && !(target.noWorkspace && this._draftHost?.offersQuickChat?.get() === true)) {
			// An editor window's draft works in the window's folder, unless it asks for a chat without a workspace where its host offers one
			const folderUri = this._getEditorWindowFolder();
			if (folderUri) {
				this._seedRequestedTarget({ ...target, folderUri });
			} else {
				this._pendingWorktreePlacement.set(undefined, undefined);
			}
		} else {
			this._pendingWorktreePlacement.set(undefined, undefined);
			this._selectRequestedNoWorkspace(target);
		}
	}

	/**
	 * Whether it composes as an editor window's composer does, which has no chat without a workspace and works in the window's
	 * folder, unlike the Agents window's: not while it composes for all sessions ({@link composesForAllSessions}).
	 */
	private get _inEditorWindow(): boolean {
		return this._inEditorWindowHost && !this._composesForAllSessions.get();
	}

	/** The folder of a draft in an editor window that nothing else aims at one: the picked folder, else the window's first. */
	private _getEditorWindowFolder(): URI | undefined {
		return this._workspacePicker.selectedFolderUri ?? this._draftHost?.allowedFolders?.get()[0];
	}

	/** The user picked a workspace: a saved draft's unavailable target and a requested new worktree no longer apply. */
	private _onUserWorkspaceSelection(): void {
		this._savedDraftTargetUnavailable.set(false, undefined);
		// The user's own choice of workspace wins over the requested placement
		this._pendingWorktreePlacement.set(undefined, undefined);
		this.newSessionComposerService.notifyUserWorkspaceSelection();
	}

	/**
	 * Replaces the draft of `folderUri` with one of the agent the user picked. Where the user chose New Worktree for the
	 * replaced draft, or one is still requested for it, the new draft works in a new worktree too, as a preference: it is
	 * dropped where the picked agent cannot work in one.
	 */
	private async _selectSessionType(folderUri: URI | undefined, pick: IPreferredSessionType | undefined): Promise<void> {
		const pending = this._pendingWorktreePlacement.get();
		const pendingForFolder = !!folderUri && !!pending && this.uriIdentityService.extUri.isEqual(pending.folderUri, folderUri);
		const chosen = !!this._newWorktree?.isUserChosen() && this._newWorktree.isSelected();
		const placement: IPendingWorktreePlacement | undefined = folderUri && isOnInAgentsMode(ChatConfiguration.EditorWindowEnableWorktree, this.configurationService, this.agentsModeService) && (chosen || pendingForFolder)
			? { folderUri, sessionId: undefined, previousSessionId: this._session.get()?.sessionId, isPreference: pendingForFolder ? pending.isPreference : true }
			: undefined;
		this._pendingWorktreePlacement.set(placement, undefined);
		let result: IOpenNewSessionResult | undefined;
		try {
			result = await this._onWorkspaceSelected(folderUri, pick);
		} finally {
			if (placement) {
				this._bindWorktreePlacement(placement, result);
			}
		}
	}

	private _warnNewWorktreeUnavailable(): void {
		this.notificationService.warn(localize('newChatWidget.newWorktreeUnavailable', "This agent cannot start a session in a new worktree. The new chat works in the folder."));
	}

	/**
	 * As the first request of the draft is sent and it would work in its folder, asks the registered provider whether it
	 * works in a new worktree instead ({@link INewSessionWorktreeSendChoiceService}), while the send waits, and applies the
	 * answer; the send then goes out once, where chosen. Never where the user chose for the draft, nor with AI features off.
	 * Returns whether it took the request in place of the send: only one sent again while it asks, as the first is sent.
	 */
	private async _handleWorktreeSendChoice(request: IChatSubmitRequest): Promise<boolean> {
		const session = this._session.get();
		if (!session || !isEqual(request.sessionResource, session.resource) || !isOnInAgentsMode(ChatConfiguration.EditorWindowEnableWorktree, this.configurationService, this.agentsModeService)) {
			return false;
		}
		if (this._askingWorktreeOnSend.has(session.sessionId)) {
			return true;
		}
		const provider = this.worktreeSendChoiceService.provider.get();
		const newWorktree = this._newWorktree;
		const folder = session.workspace.get()?.folders[0]?.root;
		// Without a control of its own, there is nothing that the provider's question could anchor on
		if (!provider || !newWorktree || !folder || !this._getWorktreeSendChoiceControl() || isSessionCreated(session) || session.isQuickChat?.get()
			|| !this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled)
			|| this._pendingWorktreePlacement.get()
			|| !newWorktree.isAvailable() || newWorktree.isSelected() || newWorktree.isUserChosen()
			|| !this._isRecentChatInFolder(provider, folder, session.resource)) {
			return false;
		}
		// Held from the question to the answer applied: the send then goes out once, from the composer.
		this._askingWorktreeOnSend.add(session.sessionId);
		try {
			let choice: NewSessionWorktreeSendChoice | undefined;
			try {
				// `undefined` is no answer, such as where the question could not be shown: the request is sent in the folder.
				choice = await provider.requestSendChoice(session.resource);
			} catch (error) {
				// Nothing changed yet: the request is sent in the folder, as it would have been
				onUnexpectedError(error);
				return false;
			}
			// Only to the draft it asked for: one the user switched from or closed meanwhile is not sent by the composer.
			const isSourceDraft = () => !this._store.isDisposed && this._session.get()?.sessionId === session.sessionId;
			if (choice !== 'worktree' || !isSourceDraft()) {
				return false;
			}
			// As the draft is once its agent settled the write, not as the write tells: an agent can take the write without
			// New Worktree, or reject it after it showed New Worktree. Read as it is, also where it can no longer change.
			const applied = newWorktree.isAvailable() && await newWorktree.setSelected(true) && newWorktree.getIsolation() === 'worktree';
			if (applied || !isSourceDraft()) {
				return false;
			}
			if (newWorktree.getIsolation() !== 'folder') {
				await newWorktree.setSelected(false);
			}
			if (!isSourceDraft()) {
				return false;
			}
			// Only in its folder, as its agent tells, is it sent there
			if (newWorktree.getIsolation() !== 'folder') {
				// Neither in a new worktree as chosen, nor in its folder: not sent, and the draft is kept for the user.
				this.notificationService.error(localize('newChatWidget.worktreeSendChoiceFailed', "The request was not sent because the new chat could not be set up to work in a new worktree or in its folder. Your draft was kept."));
				throw new CancellationError();
			}
			this._warnNewWorktreeUnavailable();
		} finally {
			this._askingWorktreeOnSend.delete(session.sessionId);
		}
		return false;
	}

	/** Never at the cost of the request: where the provider fails to tell, there is no choice. */
	private _isRecentChatInFolder(provider: INewSessionWorktreeSendChoiceProvider, folder: URI, draft: URI): boolean {
		try {
			return provider.isRecentChatInFolder(folder, draft);
		} catch (error) {
			onUnexpectedError(error);
			return false;
		}
	}

	/**
	 * Marks `element` as the target of the registered provider's callout while the provider asks about the composer's draft
	 * and `element` is where the composer offers New Worktree now ({@link WorktreeSendChoiceTarget}).
	 */
	private _markWorktreeSendChoiceTarget(element: HTMLElement): IDisposable {
		const draft = derived(this, reader => this._session.read(reader)?.resource);
		return autorun(reader => {
			const provider = this.worktreeSendChoiceService.provider.read(reader);
			if (provider) {
				reader.store.add(this.instantiationService.createInstance(WorktreeSendChoiceTarget, element, provider, draft, () => this._getWorktreeSendChoiceControl() === element));
			}
		});
	}

	/** Where the composer offers New Worktree: its checkbox while shown, else its workspace picker. */
	private _getWorktreeSendChoiceControl(): HTMLElement | undefined {
		const checkbox = this._newWorktreeCheckboxVisible.get() ? this._newWorktreeCheckbox?.element : undefined;
		const control = checkbox ?? this._workspacePickerRow;
		return control?.isConnected ? control : undefined;
	}

	/** Whether `session` works in `folderUri`. */
	private _isDraftOfFolder(session: ISession, folderUri: URI): boolean {
		return !!session.workspace.get()?.folders.some(folder => this.uriIdentityService.extUri.isEqual(folder.root, folderUri) || this.uriIdentityService.extUri.isEqual(folder.workingDirectory, folderUri));
	}

	/**
	 * Binds `placement` to the draft its creation installed, and applies it; drops it where the creation installed none, such
	 * as one the user declined to trust the folder of, or one that a newer creation superseded, or once the composer is gone.
	 */
	private _bindWorktreePlacement(placement: IPendingWorktreePlacement, result: IOpenNewSessionResult | undefined): void {
		if (this._pendingWorktreePlacement.get() !== placement) {
			return;
		}
		const session = result?.session;
		const installed = !!session && !this._store.isDisposed && this._session.get()?.sessionId === session.sessionId;
		this._pendingWorktreePlacement.set(installed ? { ...placement, sessionId: session.sessionId } : undefined, undefined);
		this._applyRequestedWorktreePlacement();
	}

	/**
	 * Makes the draft that the requested target's creation installed work in a new worktree, once and as the user's own
	 * choice, as soon as its agent's configuration of it is known; it cannot be sent before. Another draft, such as the one
	 * shown while the creation runs, takes nothing. A new draft of the same folder that replaces the installed one, such as
	 * of an agent that connected since, takes it instead; any other draft cancels it. An agent that cannot work in a new
	 * worktree, such as of a folder that is no Git repository, is reported once, and the draft is not sent in its folder:
	 * it waits for a new worktree, until the user picks a workspace.
	 */
	private _applyRequestedWorktreePlacement(): void {
		let placement = this._pendingWorktreePlacement.get();
		const session = this._session.get();
		if (!placement?.sessionId || !session || isSessionCreated(session)) {
			return;
		}
		if (session.sessionId !== placement.sessionId) {
			if (session.sessionId === placement.previousSessionId || !this._isDraftOfFolder(session, placement.folderUri)) {
				this._pendingWorktreePlacement.set(undefined, undefined);
				return;
			}
			placement = { ...placement, sessionId: session.sessionId };
			this._pendingWorktreePlacement.set(placement, undefined);
		}
		if (this._newWorktree?.isAvailable()) {
			this._pendingWorktreePlacement.set(undefined, undefined);
			this._newWorktree.setSelected(true);
		} else if ((!this._newWorktree || this._newWorktree.isResolved()) && placement.isPreference) {
			this._pendingWorktreePlacement.set(undefined, undefined);
		} else if ((!this._newWorktree || this._newWorktree.isResolved()) && !placement.unavailableReported) {
			this._pendingWorktreePlacement.set({ ...placement, unavailableReported: true }, undefined);
			this.notificationService.warn(localize('newChatWidget.requestedWorktreeUnavailable', "This new chat cannot work in a new worktree of this folder, so it cannot be sent. Pick another workspace to send it."));
		}
	}

	/** Whether `session` is a draft of the agent `target` requests. */
	private _isRequestedAgent(session: ISession, target: INewSessionTarget): boolean {
		return (target.providerId === undefined || session.providerId === target.providerId)
			&& (target.sessionTypeId === undefined || session.sessionType === target.sessionTypeId);
	}

	/**
	 * Creates the workspace-less draft of the requested agent, with its model and mode; while that agent is unavailable, a
	 * draft of the agent available instead, which is replaced once the requested agent becomes available.
	 */
	private _selectRequestedNoWorkspace(target: INewSessionTarget): void {
		const requested: ICreateNewSessionOptions | undefined = target.sessionTypeId
			? { providerId: target.providerId, sessionTypeId: target.sessionTypeId }
			: target.providerId ? { providerId: target.providerId } : undefined;
		const available = !requested || this.sessionsManagementService.isQuickChatTargetAvailable({ providerId: requested.providerId, sessionTypeId: requested.sessionTypeId });
		const session = this.selectNoWorkspace(available ? requested : undefined, { userSelection: false, preserveNavigation: true });
		if (!session || !this._isRequestedAgent(session, target)) {
			this._scheduleRequestedNoWorkspaceUpgrade();
		}
	}

	/**
	 * Watches for the requested agent of a workspace-less draft as agents change, and creates its draft once it is
	 * available, or a draft of the agent available instead while there is none. What it creates follows the requested
	 * target at that time, so a choice the user made since wins; the user's own choices stop it.
	 */
	private _scheduleRequestedNoWorkspaceUpgrade(): void {
		const store = new DisposableStore();
		store.add(this.sessionsManagementService.onDidChangeSessionTypes(() => {
			const target = this._draftHost?.requestedTarget?.get();
			const session = this._session.get();
			if (!target || target.folderUri || (session && (isSessionCreated(session) || this._isRequestedAgent(session, target)))) {
				if (this._pendingPreferredUpgrade.value === store) {
					this._pendingPreferredUpgrade.clear();
				}
				return;
			}
			const available = this.sessionsManagementService.isQuickChatTargetAvailable({ providerId: target.providerId, sessionTypeId: target.sessionTypeId });
			// A draft of another agent stays until the requested one is available.
			if (available || !session) {
				this._selectRequestedNoWorkspace(target);
			}
		}));
		this._pendingPreferredUpgrade.value = store;
	}

	/**
	 * Resumes waiting for the requested agent when the composer shows again with the draft of another agent it kept, such
	 * as after its view was recreated: its draft stays until that agent is available. A kept draft of the requested agent
	 * gets what it still lacks of the requested selection, such as a custom agent that its agent lists only now or later.
	 * A kept draft of another workspace than the requested one is replaced first.
	 */
	private _resumeRequestedTargetUpgrade(): void {
		const target = this._draftHost?.requestedTarget?.get();
		const session = this._session.get();
		if (!target || !session || isSessionCreated(session)) {
			return;
		}
		const keptWorkspace = session.isQuickChat?.get() ? undefined : session.workspace.get();
		const keptFolderUri = keptWorkspace?.folders[0]?.root;
		if (target.folderUri && (!keptWorkspace || !this._workspacePicker.isWorkspaceOfFolder(keptWorkspace, target.folderUri))) {
			void this._reopenRequestedWorkspace(target.folderUri, target, session, keptFolderUri);
			return;
		}
		if (this._isRequestedAgent(session, target)) {
			// What the composer still applies to it, such as a custom agent its agent did not list yet.
			this._applyRequestedSelection(session);
			return;
		}
		if (!target.folderUri) {
			if (session.isQuickChat?.get()) {
				this._scheduleRequestedNoWorkspaceUpgrade();
				if (this.sessionsManagementService.isQuickChatTargetAvailable({ providerId: target.providerId, sessionTypeId: target.sessionTypeId })) {
					this._selectRequestedNoWorkspace(target);
				}
			}
			return;
		}
		// The kept draft is of the requested folder, maybe as its repository, such as a cloud agent's: the requested agent
		// creates its draft of the requested folder.
		if (target.sessionTypeId) {
			this._scheduleRecreateOnProviderChange(target.folderUri, { providerId: target.providerId, sessionTypeId: target.sessionTypeId }, session, true);
		}
	}

	/**
	 * Applies what the host requests to a new draft of the requested agent: its custom agent, the mode its chat shows,
	 * and its model, each only when the draft's agent offers it, so that it otherwise starts as the agent's default. A
	 * draft is created without them: a creation's mode is the agent's session mode, not its custom agent, and a model
	 * is taken only with its configuration. The custom agent goes first, as selecting it can choose its own model.
	 */
	private _applyRequestedSelection(session: ISession | undefined): void {
		const target = this._draftHost?.requestedTarget?.get();
		this._pendingRequestedAgent.clear();
		this._pendingRequestedModel.clear();
		if (!session || !target || isSessionCreated(session) || !this._isRequestedAgent(session, target)) {
			return;
		}
		const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		if (!provider) {
			return;
		}
		try {
			if (target.modeId && isAgentHostProvider(provider) && !this._isSameCustomAgent(session, session.mode.get()?.id, target.modeId)) {
				if (!this._applyRequestedAgent(provider, session, target.modeId)) {
					this._waitForRequestedAgent(provider, session, target.modeId);
				}
			}
			this._applyRequestedModel(provider, session, target.modelId);
		} catch (error) {
			this.logService.error('Failed to apply the requested selection:', error);
		}
	}

	/** Whether `a` and `b` name the same custom agent of `session`, such as in the client's and its agent host's URIs. */
	private _isSameCustomAgent(session: ISession, a: string | undefined, b: string | undefined): boolean {
		if (a === b) {
			return true;
		}
		if (!a || !b) {
			return false;
		}
		const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		if (!provider || !isAgentHostProvider(provider)) {
			return false;
		}
		const agentOf = (uri: string) => provider.resolveCustomAgent?.(session.sessionId, uri)?.uri;
		const agent = agentOf(a);
		return !!agent && agent === agentOf(b);
	}

	/** Selects the custom agent `uri` for `session` when its agent offers it; whether it did. */
	private _applyRequestedAgent(provider: IAgentHostSessionsProvider, session: ISession, uri: string): boolean {
		const agent = provider.resolveCustomAgent?.(session.sessionId, uri) ?? provider.getCustomAgents(session.sessionId).find(candidate => candidate.uri === uri);
		if (!agent) {
			return false;
		}
		provider.setAgent?.(session.sessionId, { uri, name: agent.name });
		return true;
	}

	/**
	 * Applies the requested custom agent once the draft's agent lists it, as its customizations arrive after the draft is
	 * created. What the draft selects meanwhile is what it starts with. The first list without it means it is not
	 * offered, and the draft keeps its selection; so it also stops once the draft is replaced, sent or created.
	 */
	private _waitForRequestedAgent(provider: IAgentHostSessionsProvider, session: ISession, uri: string): void {
		const store = new DisposableStore();
		store.add(provider.onDidChangeCustomAgents(() => {
			const current = this._session.get();
			if (current?.sessionId !== session.sessionId || isSessionCreated(current) || this._draftHost?.requestedTarget?.get()?.modeId !== uri) {
				this._pendingRequestedAgent.clear();
				return;
			}
			if (provider.getCustomAgents(session.sessionId).length === 0) {
				return;
			}
			this._pendingRequestedAgent.clear();
			try {
				if (this._applyRequestedAgent(provider, session, uri)) {
					// Selecting the agent can choose its own model: the requested model stays.
					this._applyRequestedModel(provider, session, this._draftHost?.requestedTarget?.get()?.modelId);
				}
			} catch (error) {
				this.logService.error('Failed to apply the requested custom agent:', error);
			}
		}));
		this._pendingRequestedAgent.value = store;
	}

	/** Applies the requested model to `session`, as chosen for its chat, when the draft's agent offers it. */
	private _applyRequestedModel(provider: ISessionsProvider, session: ISession, modelId: string | undefined): void {
		const chat = session.mainChat.get();
		if (!modelId || chat.modelId.get() === modelId) {
			return;
		}
		const folderUri = session.workspace.get()?.folders[0]?.root;
		const resolution = provider.getModelsSnapshotForCreation?.(folderUri, session.sessionType, modelId).desiredModelResolution;
		if (resolution?.kind === 'pending') {
			this._waitForRequestedModel(provider, session, modelId);
			return;
		}
		if (resolution?.kind !== 'available') {
			return;
		}
		provider.setModel(session.sessionId, chat.resource, modelId, ChatModelSource.Chosen);
	}

	/** Applies the requested model once its catalog has loaded, unless the draft is replaced, sent or its requested model changes. */
	private _waitForRequestedModel(provider: ISessionsProvider, session: ISession, modelId: string): void {
		this._pendingRequestedModel.value = provider.onDidChangeModels(() => {
			const current = this._session.get();
			if (current?.sessionId !== session.sessionId || isSessionCreated(current) || this._draftHost?.requestedTarget?.get()?.modelId !== modelId) {
				this._pendingRequestedModel.clear();
				return;
			}
			const folderUri = session.workspace.get()?.folders[0]?.root;
			const kind = provider.getModelsSnapshotForCreation?.(folderUri, session.sessionType, modelId).desiredModelResolution.kind;
			if (kind === 'pending') {
				return;
			}
			this._pendingRequestedModel.clear();
			if (kind === 'available') {
				this._applyRequestedModel(provider, session, modelId);
			}
		});
	}

	/** Replaces the host's requested target with what `change` makes of it, for a change by the user. */
	private _requestTarget(change: (target: INewSessionTarget) => INewSessionTarget): void {
		const host = this._draftHost;
		if (host?.setRequestedTarget) {
			host.setRequestedTarget(change(host.requestedTarget?.get() ?? {}), 'user');
		}
	}

	/**
	 * Keeps the model the user selects for a draft as the requested one, with the draft's agent, also when that is not the
	 * requested agent, such as one available instead of it: the composer then stops waiting for the requested agent. Only
	 * the composer's report of the user's choice counts, not the draft's model changing, which its agent also does on its
	 * own, such as with the model of a custom agent it selects.
	 */
	private _trackUserModelSelections(): IDisposable {
		return this._newChatInput.onDidSelectModel(modelId => {
			const session = this._session.get();
			if (!session || isSessionCreated(session)) {
				return;
			}
			const target = this._draftHost?.requestedTarget?.get() ?? {};
			const sameAgent = this._isRequestedAgent(session, target);
			const next: INewSessionTarget = {
				...target,
				providerId: session.providerId,
				sessionTypeId: session.sessionType,
				modelId,
				modeId: sameAgent ? target.modeId : session.mode.get()?.id,
			};
			if (next.providerId === target.providerId && next.sessionTypeId === target.sessionTypeId && next.modelId === target.modelId && next.modeId === target.modeId) {
				return;
			}
			this._pendingPreferredUpgrade.clear();
			this._draftHost?.setRequestedTarget?.(next, 'user');
		});
	}

	/**
	 * Keeps the custom agent the user selects for a draft in a picker as the requested one, also the agent's default when
	 * the user clears it, with the draft's agent: the composer then stops waiting for the requested custom agent, or for
	 * the requested agent. Only the picker's report of the user's choice counts, not the draft's agent changing, which a
	 * picker or the draft's agent also do on their own.
	 */
	private _trackUserAgentSelections(): IDisposable {
		return this.newSessionComposerService.onDidSelectAgent(({ sessionId, agent }) => {
			const session = this._session.get();
			if (!session || session.sessionId !== sessionId || isSessionCreated(session)) {
				return;
			}
			this._pendingRequestedAgent.clear();
			this._pendingPreferredUpgrade.clear();
			const target = this._draftHost?.requestedTarget?.get() ?? {};
			const sameAgent = this._isRequestedAgent(session, target);
			const modelId = session.modelId.get();
			const chosen = session.mainChat.get().modelSource.get() === ChatModelSource.Chosen;
			this._draftHost?.setRequestedTarget?.({
				...target,
				providerId: session.providerId,
				sessionTypeId: session.sessionType,
				modelId: sameAgent ? target.modelId : chosen ? modelId : undefined,
				modeId: agent?.uri,
			}, 'user');
		});
	}

	/**
	 * Keeps the model chosen in the composer as its draft is replaced, such as for another workspace, No Workspace,
	 * environment or agent: the replacement starts on that model, as chosen, wherever its agent offers it, also under
	 * another identifier, rather than on its own default. A replacement whose agent does not offer it keeps its default
	 * until it does, as another host's models can load after it shows, and the drafts after it still get the model. A
	 * replacement with a chosen model of its own, such as a restored draft's, keeps that one, which the composer then
	 * keeps. Once the draft that had the model, or was to get it, is sent, the next draft starts on its default.
	 */
	private _keepComposerModel(): IDisposable {
		const store = new DisposableStore();
		// A background send keeps its draft as it is, neither started nor in progress, while the composer reseeds
		store.add(this.sessionsManagementService.onDidAcceptNewSessionRequest(({ session }) => this._sentDrafts.add(session)));
		store.add(autorun(reader => {
			const session = this._session.read(reader);
			if (!session || isSessionCreated(session, reader)) {
				return;
			}
			const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
			if (!provider) {
				return;
			}
			const chat = session.mainChat.read(reader);
			const modelId = chat.modelId.read(reader);
			if (modelId && chat.modelSource.read(reader) === ChatModelSource.Chosen) {
				// Its models can load after it shows: what the model is, to find it under another identifier, is read once they do
				observableSignalFromEvent(this, provider.onDidChangeModels).read(reader);
				const snapshot = provider.getModelsSnapshot(session.sessionId, modelId, chat.resource);
				const model = snapshot.desiredModelResolution.kind === 'available'
					? snapshot.desiredModelResolution.model
					: snapshot.models.find(candidate => candidate.identifier === modelId);
				const previous = this._composerModel;
				// Kept while its models are briefly unavailable
				this._composerModel = { draft: session, modelId, model: model ?? (previous?.modelId === modelId ? previous.model : undefined), awaiting: false };
				return;
			}
			let kept = this._composerModel;
			if (!kept) {
				return;
			}
			if (kept.draft !== session) {
				if (isSessionCreated(kept.draft) || kept.draft.isNewSessionRequestInProgress?.read(undefined) || this._sentDrafts.has(kept.draft)) {
					this._composerModel = undefined;
					return;
				}
				kept = this._composerModel = { ...kept, draft: session, awaiting: true };
			} else if (!kept.awaiting) {
				return;
			}
			// Not only while the catalog says it is pending: it judges another host's identifier by that host
			observableSignalFromEvent(this, provider.onDidChangeModels).read(reader);
			const snapshot = provider.getModelsSnapshot(session.sessionId, kept.modelId, chat.resource);
			const match = snapshot.desiredModelResolution.kind === 'available'
				? snapshot.desiredModelResolution.model
				: kept.model && findSameModel(kept.model, snapshot.models);
			if (match) {
				try {
					provider.setModel(session.sessionId, chat.resource, match.identifier, ChatModelSource.Chosen);
				} catch (error) {
					this.logService.error('Failed to keep the composer\'s model for its new draft:', error);
				}
			}
		}));
		return store;
	}

	/**
	 * Creates the draft of the requested workspace `folderUri` for a composer that kept a draft of another workspace, such
	 * as when its view went while the trust of the workspace the user chose was asked. The trust is asked again; when the
	 * user declines it, the composer stays with its draft, which it requests again, rather than asking once more.
	 */
	private async _reopenRequestedWorkspace(folderUri: URI, target: INewSessionTarget, kept: ISession, keptFolderUri: URI | undefined): Promise<void> {
		this._workspacePicker.setSelectedWorkspace(folderUri, { fireEvent: false, providerId: target.providerId, persist: false, origin: WorkspaceSelectionOrigin.RestoredDraft });
		const result = await this._createNewSession(folderUri, target.sessionTypeId ? { providerId: target.providerId, sessionTypeId: target.sessionTypeId } : undefined);
		if (!result.trustDeclined || this._session.get()?.sessionId !== kept.sessionId) {
			return;
		}
		const requested = this._draftHost?.requestedTarget?.get();
		if (requested?.folderUri && this.uriIdentityService.extUri.isEqual(requested.folderUri, folderUri)) {
			// In a Dev Container as the kept draft is, not as the declined folder's was requested.
			const keptProvider = this.sessionsProvidersService.getProvider(kept.providerId, kept.sessionId);
			const keptInDevContainer = !!keptProvider && isAgentHostProvider(keptProvider) && keptProvider.isDevContainerRequested?.(kept.sessionId) === true;
			this._draftHost?.setRequestedTarget?.({ ...requested, folderUri: keptFolderUri, requireDevContainer: keptInDevContainer || undefined }, 'user');
		}
		if (keptFolderUri) {
			this._workspacePicker.setSelectedWorkspace(keptFolderUri, { fireEvent: false, providerId: kept.providerId, persist: false, origin: WorkspaceSelectionOrigin.RestoredDraft });
		} else {
			this._workspacePicker.selectNoWorkspace(false, false);
		}
	}

	private async _restoreNoWorkspaceDraft(): Promise<void> {
		if (this._savedDraftComposer?.isRestoring) {
			return;
		}
		// A hosted composer creates the drafts of what its host requests, and waits for its agent itself; an editor window
		// has no chat without a workspace.
		if (this._draftHost?.requestedTarget?.get() || this._inEditorWindow) {
			return;
		}
		if (this._workspaceSelectionCleared && !this._workspacePicker.isNoWorkspaceSelected()) {
			return;
		}
		if (this._environment.get() && this._pickedEnvironment.get() && !this._workspacePicker.isNoWorkspaceSelected()) {
			return;
		}
		if (this._environment.get()?.kind === 'container' && !this._workspacePicker.isNoWorkspaceAutomaticFallback?.()) {
			return;
		}
		const cancellation = new CancellationTokenSource();
		const lifetime = toDisposable(() => cancellation.dispose(true));
		this._noWorkspaceRestore.value = lifetime;
		try {
			await waitForState(this.sessionsService.initialRestoreComplete, complete => complete, undefined, cancellation.token);
			if (!this._workspacePicker.isNoWorkspaceSelected()
				&& !await this._workspacePicker.whenWorkspaceRestored(cancellation.token)) {
				return;
			}
			if (cancellation.token.isCancellationRequested || (this._detached ? this._session.get() : this._paneSession.get())
				|| this._newSessionCreation.value || this._workspacePicker.selectedFolderUri) {
				return;
			}
			const environment = this._environment.get();
			// Wait for the default environment instead of pinning a temporary Cloud-only provider.
			if (!environment && isSessionEnvironmentPickerEnabled(this.configurationService)) {
				return;
			}
			const automaticFallback = this._workspacePicker.isNoWorkspaceAutomaticFallback?.() ?? false;
			const target = environment ? this._workspaceOptOutTarget.get() : undefined;
			if ((environment && !automaticFallback) ? !!target : (!!target || this.sessionsManagementService.isQuickChatTargetAvailable())) {
				if (this._workspacePicker.isNoWorkspaceSelected()) {
					const unpersisted = this._workspacePicker.isNoWorkspaceUnpersisted?.() ?? false;
					// Restoring the previous choice is not a new user choice, so it must not supersede a window-open workspace either.
					const session = this.selectNoWorkspace(target, {
						userSelection: false,
						preserveNavigation: true,
						...(unpersisted ? { persist: false } : undefined),
						...(automaticFallback ? { automaticFallback: true } : undefined),
					});
					if (automaticFallback && session) {
						this._createdSessionId = session.sessionId;
					}
				} else {
					// An automatic fallback must not persist a user choice or supersede a window-open workspace.
					this._createdSessionId = (this._detached ? this._openQuickChat(target, true) : this.sessionsService.openQuickChat(target, true))?.sessionId;
				}
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				onUnexpectedError(error);
			}
		} finally {
			if (this._noWorkspaceRestore.value === lifetime) {
				this._noWorkspaceRestore.clear();
			}
		}
	}

	/**
	 * If a new-session draft was restored by {@link openNewSession}, sync
	 * the workspace picker to match the session's workspace. The picker may
	 * have restored a workspace from a different provider (e.g. remote vs
	 * local), so overwrite it with the session's actual workspace without
	 * firing the event (which would trigger {@link _onWorkspaceSelected} and
	 * create a new session).
	 *
	 * @returns `true` if an active session was found and the picker was synced.
	 */
	private _syncWorkspacePickerFromActiveSession(): boolean {
		const activeSession = this._session.get();
		if (!activeSession) {
			return false;
		}

		// A hosted composer's draft does not become the main composer's workspace.
		const folderUri = this._syncWorkspacePickerDevContainerMode(activeSession, !this._draftHost, WorkspaceSelectionOrigin.RestoredDraft);
		if (folderUri) {
			this._replaceDraftOnUnservableHarness(folderUri, activeSession);
		} else if (this._draftHost && activeSession.isQuickChat?.get()) {
			this._workspacePicker.selectNoWorkspace(false, false);
		}

		return true;
	}

	private _syncWorkspacePickerDevContainerMode(activeSession: ISession, persist: boolean, origin: WorkspaceSelectionOrigin): URI | undefined {
		const folderUri = activeSession.workspace.get()?.folders[0]?.root;
		if (!folderUri || (origin === WorkspaceSelectionOrigin.SessionSync
			&& !this.uriIdentityService.extUri.isEqual(folderUri, this._workspacePicker.selectedFolderUri))) {
			return undefined;
		}
		const provider = this.sessionsProvidersService.getProvider(activeSession.providerId, activeSession.sessionId);
		const preferDevContainer = !!provider && isAgentHostProvider(provider) && provider.isDevContainerEnabled?.(activeSession.sessionId) === true;
		if (origin === WorkspaceSelectionOrigin.RestoredDraft) {
			this._reconcileWorkspaceEnvironment({ providerId: activeSession.providerId, preferDevContainer });
		}
		const workspace = activeSession.workspace.get();
		this._workspacePicker.setSelectedWorkspace(folderUri, { fireEvent: false, providerId: activeSession.providerId, persist, preferDevContainer, origin, sessionWorkspaceUri: this._getDraftWorkspaceConfig(activeSession.sessionId, workspace)?.uri, sessionFolders: workspace?.folders.map(folder => folder.root) });
		return folderUri;
	}

	/**
	 * Replaces a restored draft whose harness the folder can no longer serve.
	 * A draft outlives navigation, so it can name a session type that has since
	 * stopped being advertised. Keeping it would leave the composer showing, and
	 * sending to, an agent the harness picker doesn't list. An empty type list
	 * means the folder's providers haven't reported yet (a late-connecting agent
	 * host), so the draft is left alone.
	 */
	private _replaceDraftOnUnservableHarness(folderUri: URI, draft: ISession): void {
		if (isSessionCreated(draft)) {
			return;
		}
		const pick = { providerId: draft.providerId, sessionTypeId: draft.sessionType };
		if (this.sessionsManagementService.getSessionTypesForFolder(folderUri).length === 0 || this._isPreferredServable(folderUri, pick)) {
			return;
		}
		void this._createNewSession(folderUri);
	}

	private _isPreferredServable(folderUri: URI, pick: IPreferredSessionType): boolean {
		const creationProviderId = isWeb ? this.agentHostFilterService.selectedHost?.sessionCreationProviderId : undefined;
		const environment = this._environment.get();
		return this.sessionsManagementService.getSessionTypesForFolder(folderUri).some(t =>
			(!creationProviderId || t.providerId === creationProviderId)
			&& (!environment || environment.providerIds.includes(t.providerId))
			&& (pick.providerId === undefined || t.providerId === pick.providerId)
			&& t.sessionType.id === pick.sessionTypeId);
	}

	private async _createNewSession(
		folderUri: URI,
		userPick = this._newChatInput.sessionTypePicker.getUserPickedSessionType(),
		handoff?: { readonly token: CancellationToken; readonly providerId?: string; readonly preferDevContainer?: boolean },
		background?: boolean,
		draftOptions?: ICreateNewSessionOptions,
	): Promise<IOpenNewSessionResult> {
		this._pendingPreferredUpgrade.clear();
		const creationCts = new CancellationTokenSource(handoff?.token);
		const creationLifecycle = toDisposable(() => creationCts.dispose(true));
		this._newSessionCreation.value = creationLifecycle;
		// Session creation is async, so a provider can start serving the folder
		// (e.g. the local agent host finishing its handshake) between the call
		// below and the listener installed after it. That change would land in
		// the gap and be lost, leaving the composer without a draft — and with
		// the harness picker hidden — until the user re-picks the workspace.
		// Record it here so the listener can replay it.
		const pendingChange = new DisposableStore();
		let changedWhilePending = false;
		pendingChange.add(this.sessionsManagementService.onDidChangeSessionTypes(() => changedWhilePending = true));
		let result: IOpenNewSessionResult;
		const isAutomaticPreselection = !handoff && !this._inEditorWindow && !this._draftHost
			&& isAutomaticWorkspacePreselectionOrigin(this._workspacePicker?.selectionSnapshot?.origin)
			&& (!isWeb || this.sessionsManagementService?.isQuickChatTargetAvailable?.() === true);
		const creation = this._createSessionNow(folderUri, userPick, creationCts.token, handoff?.providerId, background, draftOptions, !isAutomaticPreselection);
		this._pendingWorkspaceCreation = creation;
		try {
			result = await creation;
		} finally {
			pendingChange.dispose();
			if (this._pendingWorkspaceCreation === creation) {
				this._pendingWorkspaceCreation = undefined;
			}
		}
		const isCurrentCreation = this._newSessionCreation.value === creationLifecycle;
		const cancelled = creationCts.token.isCancellationRequested;
		if (isCurrentCreation) {
			if (result.session) {
				this._createdSessionId = result.session.sessionId;
			}
			this._newSessionCreation.clear();
		} else {
			return result;
		}
		if (cancelled) {
			return result;
		}
		if (handoff) {
			this._preferredDevContainerFolderUri = handoff.preferDevContainer ? folderUri : undefined;
		}
		this._applyPreferredDevContainer(result.session, folderUri);
		if (result.trustRequired) {
			this._preferredDevContainerFolderUri = undefined;
			this._pendingPreferredUpgrade.clear();
			const session = this.selectNoWorkspace(undefined, {
				userSelection: false,
				preserveNavigation: true,
				persist: false,
				automaticFallback: true,
			});
			if (session) {
				this._createdSessionId = session.sessionId;
			} else {
				void this._restoreNoWorkspaceDraft();
			}
			return result;
		}
		if (result.trustDeclined) {
			this._preferredDevContainerFolderUri = undefined;
			// The user explicitly declined trust: don't schedule a retry, which
			// would silently recreate (and possibly re-prompt) the draft once a
			// provider registers/changes without any further user action.
			this._pendingPreferredUpgrade.clear();
			return result;
		}

		// Keep the draft in sync with late-registering providers. Agent hosts
		// connect lazily, so there is no timeout — the listener lives until the
		// draft is sent or replaced. We watch when:
		//  - no provider can serve the folder yet (!result.session),
		//  - the user's explicit pick isn't servable yet (created with a
		//    fallback, upgrade once its provider connects), or
		//  - there is no explicit pick, so the draft tracks the preferred
		//    (first) type, which can change as the folder's session-type list
		//    grows.
		if (!result.session || !userPick || !this._isPreferredServable(folderUri, userPick)) {
			this._scheduleRecreateOnProviderChange(folderUri, userPick, result.session, changedWhilePending, background, draftOptions);
		}
		return result;
	}

	private _applyPreferredDevContainer(session: ISession | undefined, folderUri: URI): void {
		if (!session || !this._preferredDevContainerFolderUri || !this.uriIdentityService.extUri.isEqual(this._preferredDevContainerFolderUri, folderUri)) {
			return;
		}
		const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		if (!provider || !isAgentHostProvider(provider) || !provider.preferDevContainer) {
			return;
		}
		if (this._environment.get()?.kind !== 'container') {
			provider.preferDevContainer(session.sessionId);
		}
		this._preferredDevContainerFolderUri = undefined;
	}

	/** Whether the host of a hosted composer requests the drafts of `folderUri` in a Dev Container. */
	/**
	 * Whether it takes the global composer actions, such as tours or the folder picker, and gives the workspace selection,
	 * while it shows: not a composer of a host of its own, such as a chat window's, whose drafts are still tracked; those
	 * apply to the main window's.
	 */
	private _takesGlobalComposerActions(reader: IReader): boolean {
		return this._isMainWindowComposer() && this._isShown(reader);
	}

	/** Whether the composer shows: both its host and its input are visible. */
	private _isShown(reader: IReader): boolean {
		return (this.options.hostVisible?.read(reader) ?? true) && (this.options.inputVisible?.read(reader) ?? true);
	}

	private _getCustomizationTargetLabels(reader: IReader | undefined): INewSessionTargetLabels {
		const environment = this._environment.read(reader);
		const workspace = this._workspacePicker.selectedResolved?.workspace;
		const selectedType = this._newChatInput.sessionTypePicker.selectedSessionType;
		return {
			harness: environment?.kind === 'cloud' ? localize('environmentPicker.copilot', "Copilot") : selectedType?.sessionType.label,
			workspace: workspace?.isVirtualWorkspace ? workspace.label : workspace?.folders[0]?.name,
			environment: environment?.label,
			projectRoot: workspace?.folders[0]?.workingDirectory,
			repositoryRoot: workspace?.folders[0]?.root,
		};
	}

	/** Whether it is not a composer of a host of its own, such as a chat window's: those take neither the global composer actions nor Voice Mode. */
	private _isMainWindowComposer(): boolean {
		return !this._draftHost;
	}

	/** What its input composer is a global target of: Voice Mode only for a composer of the main window. */
	private _globalTargetOptions(): Pick<INewChatComposerInputOptions, 'voiceTarget'> {
		return { voiceTarget: this._isMainWindowComposer() };
	}

	/**
	 * Offers Add Context's Folder... to add folders to the session of the selected folder, and shows the folders the user
	 * added as pills in the input, which the user removes as attachments. The picker keeps the folders.
	 */
	private _registerSessionFolders(): void {
		this._register(this.chatContextPickService.registerChatContextItem({
			type: 'valuePick',
			label: localize('newChatWidget.addSessionFolders', "Folder..."),
			icon: Codicon.folder,
			// Only in this composer, while its session can work in more folders
			isEnabled: widget => widget === this._newChatInput.widget && this._workspacePicker.canAddSessionFolders,
			asAttachment: async () => {
				const canAdd = this._workspacePicker.canAddSessionFolders;
				const added = await this._workspacePicker.promptForSessionFolders();
				if (canAdd) {
					this._logSessionFoldersChanged('add', added ? 'added' : 'cancelled');
				}
				return undefined;
			},
		}));
		this._register(this._workspacePicker.onDidChangeSelection(() => this._syncSessionFolderPills()));
		this._register(this._newChatInput.onDidRemoveAttachments(removed => {
			for (const pill of removed) {
				if (pill.id.startsWith(SESSION_FOLDER_CONTEXT_ID_PREFIX) && URI.isUri(pill.value)) {
					const before = this._workspacePicker.addedSessionFolderUris.length;
					this._workspacePicker.removeSessionFolder(pill.value);
					// Not for a pill of a folder the session no longer had, such as one the pills are synced to drop
					if (this._workspacePicker.addedSessionFolderUris.length < before) {
						this._logSessionFoldersChanged('remove', 'removed');
					}
				}
			}
		}));
		// The input's attachments are replaced, such as by a restored draft: show the folders again. Once the change is
		// handled: a user's removal of a pill changes the attachments before it says which pill the user removed.
		const syncAfterAttachmentChange = this._register(new RunOnceScheduler(() => this._syncSessionFolderPills(), 0));
		this._register(this._newChatInput.onDidChangeAttachments(() => syncAfterAttachmentChange.schedule()));
		this._syncSessionFolderPills();
	}

	/** Logs a change the user made to the folders of the session of the selection. */
	private _logSessionFoldersChanged(action: SessionFoldersChangeAction, outcome: SessionFoldersChangeOutcome): void {
		logSessionFoldersChanged(this.telemetryService, {
			surface: 'composer',
			action,
			outcome,
			folderCountAfter: this._workspacePicker.sessionFolderUris?.length ?? this._workspacePicker.selectedSessionWorkspace?.folders.length ?? (this._workspacePicker.selectedFolderUri && !this._workspacePicker.isNoWorkspaceSelected() ? 1 : 0),
		});
	}

	private _syncingSessionFolderPills = false;
	/** Whether the input is cleared for a send, which takes the pills of the folders the session is sent with. */
	private _sendingSessionFolders = false;

	/** Updates the pills to the folders the user added to the session of the selection, once the picker restored it. */
	private _syncSessionFolderPills(): void {
		// Until then the picker does not know its folders: dropping the pills of a restored draft and adding them back once
		// it does would move them to the cursor
		if (this._syncingSessionFolderPills || this._sendingSessionFolders || this._workspacePicker.isRestoringSelection) {
			return;
		}
		const extUri = this.uriIdentityService.extUri;
		const folders = this._workspacePicker.addedSessionFolderUris;
		const pills = this._newChatInput.attachments.filter(attachment => attachment.id.startsWith(SESSION_FOLDER_CONTEXT_ID_PREFIX));
		const stale = pills.filter(pill => !URI.isUri(pill.value) || !folders.some(folder => extUri.isEqual(folder, pill.value as URI)));
		const missing = folders.filter(folder => !pills.some(pill => URI.isUri(pill.value) && extUri.isEqual(pill.value, folder)));
		if (!stale.length && !missing.length) {
			return;
		}
		this._syncingSessionFolderPills = true;
		try {
			for (const pill of stale) {
				this._newChatInput.removeAttachment(pill.id);
			}
			if (missing.length) {
				this._newChatInput.addAttachments(...missing.map(folder => ({
					kind: 'directory' as const,
					id: `${SESSION_FOLDER_CONTEXT_ID_PREFIX}${folder.toString()}`,
					name: basename(folder),
					fullName: folder.fsPath,
					value: folder,
				})));
			}
		} finally {
			this._syncingSessionFolderPills = false;
		}
	}

	/** Starts the next session without the folders the user added, once a sent one has taken them. */
	private _didSendSessionFolders(accepted: boolean): void {
		this._sendingSessionFolders = false;
		if (accepted) {
			// Also once the widget is disposed: its disposed picker still forgets the folders in the saved selection, which
			// the next composer and a restart restore, unless another composer saved its own since
			this._workspacePicker.resetSessionFolders();
		}
		// A send can end after the widget is disposed, such as when the session it started replaced the widget, whose input is gone.
		if (this._store.isDisposed) {
			return;
		}
		this._syncSessionFolderPills();
	}

	private _requestsDevContainer(folderUri: URI | undefined): boolean {
		const target = this._draftHost?.requestedTarget?.get();
		return !!folderUri && !!target?.requireDevContainer && !!target.folderUri && this.uriIdentityService.extUri.isEqual(target.folderUri, folderUri);
	}

	private async _createSessionNow(folderUri: URI, userPick: IPreferredSessionType | undefined, token: CancellationToken, providerId?: string, background?: boolean, draftOptions?: ICreateNewSessionOptions, promptForTrust = true): Promise<IOpenNewSessionResult> {
		// Prefer the user's explicit pick when its provider can serve the
		// folder; otherwise fall back to the preferred (first) session type.
		const preferredPick = userPick && this._isPreferredServable(folderUri, userPick)
			? userPick
			: this._newChatInput.sessionTypePicker.getPreferredSessionType(folderUri);
		const fallbackProviderId = providerId ?? this._workspacePicker.selectedResolved?.providerId;
		const environment = this._environment.get();
		if (environment && (!preferredPick || !this._isPreferredServable(folderUri, preferredPick))) {
			this.logService.trace('Waiting for a compatible harness in the selected environment.');
			return { session: undefined, trustDeclined: false };
		}
		const { workspaceConfig, folders } = getSessionWorkspaceFor(this._workspacePicker, this.uriIdentityService, folderUri);
		try {
			const result = await this.sessionsService.openNewSession({
				folderUri,
				preserveNavigation: true,
				...(workspaceConfig ? { workspaceConfig } : undefined),
				...(folders ? { folders } : undefined),
				...(this._draftHost ? { draftSlot: this._draftHost.slot } : this._preserveCustomView ? { preserveCustomView: true } : {}),
				...(environment?.kind === 'container' || this._requestsDevContainer(folderUri) ? { requireDevContainer: true } : undefined),
				...(promptForTrust === false ? { promptForTrust: false } : undefined),
				...(background ? { background: true } : undefined),
				// The choices of the draft this one replaces, for the same agent only
				...(draftOptions && preferredPick === userPick && preferredPick?.providerId === draftOptions.providerId && preferredPick?.sessionTypeId === draftOptions.sessionTypeId ? {
					draftConfiguration: draftOptions.draftConfiguration,
					modelId: draftOptions.modelId,
					modeId: draftOptions.modeId,
					permissionLevel: draftOptions.permissionLevel,
					isolationMode: draftOptions.isolationMode,
					branch: draftOptions.branch,
				} : undefined),
				...(preferredPick
					? { providerId: preferredPick.providerId, sessionTypeId: preferredPick.sessionTypeId }
					: fallbackProviderId
						? { providerId: fallbackProviderId }
						: undefined),
			}, token);
			// A creation that fails shows a draft that was not requested in this configuration
			if (result.created && result.session) {
				this._requestedWorkspaceConfig = { sessionId: result.session.sessionId, config: workspaceConfig };
			}
			if (this._draftHost) {
				this._applyRequestedSelection(result.session);
			}
			return result;
		} catch (e) {
			this.logService.error('Failed to create new session:', e);
			return { session: undefined, trustDeclined: false };
		}
	}

	private _scheduleRecreateOnProviderChange(folderUri: URI, userPick: IPreferredSessionType | undefined, created: ISession | undefined, replayMissedChange: boolean, background?: boolean, draftOptions?: ICreateNewSessionOptions): void {
		const store = new DisposableStore();
		store.add(this.sessionsManagementService.onDidChangeSessionTypes(() => this._recreateOnProviderChange(folderUri, userPick, created, background, draftOptions)));
		this._pendingPreferredUpgrade.value = store;
		if (replayMissedChange) {
			this._recreateOnProviderChange(folderUri, userPick, created, background, draftOptions);
		}
	}

	/** @param draftOptions The choices of a draft the recreated one replaces, which it keeps. */
	private _recreateOnProviderChange(folderUri: URI, userPick: IPreferredSessionType | undefined, created: ISession | undefined, background?: boolean, draftOptions?: ICreateNewSessionOptions): void {
		if (created) {
			const active = this._session.get();
			if (active?.sessionId !== created.sessionId || isSessionCreated(active)) {
				return; // the draft was sent or is no longer the active session
			}
			// The draft can be of another folder, such as the one a composer kept while no provider could serve this one:
			// it is not a draft of this folder, whatever it runs. A draft of the folder's repository, such as a cloud
			// agent's, is.
			const activeWorkspace = active.workspace.get();
			const inFolder = !!activeWorkspace && this._workspacePicker.isWorkspaceOfFolder(activeWorkspace, folderUri);
			if (userPick) {
				if (!this._isPreferredServable(folderUri, userPick)) {
					return; // the preferred provider still cannot serve the folder
				}
				// Already running the pick: nothing left to upgrade to, so stop watching.
				if (inFolder && userPick.sessionTypeId === active.sessionType
					&& (userPick.providerId === undefined || userPick.providerId === active.providerId)) {
					this._pendingPreferredUpgrade.clear();
					return;
				}
			} else {
				// No explicit pick: keep the draft on the preferred (first)
				// type. Recreate only when that preferred actually changed.
				const preferred = this._newChatInput.sessionTypePicker.getPreferredSessionType(folderUri);
				if (!preferred || (inFolder && preferred.providerId === active.providerId && preferred.sessionTypeId === active.sessionType)) {
					return;
				}
			}
		}
		void this._createNewSession(folderUri, userPick, undefined, background, draftOptions);
	}

	selectNoWorkspace(options?: ICreateNewSessionOptions, selectionOptions?: ISelectNoWorkspaceOptions): ISession | undefined {
		// Only the Agents window, and the composers whose host offers one, have chats without a workspace
		if (this._inEditorWindow && this._draftHost?.offersQuickChat?.get() !== true) {
			return undefined;
		}
		this._pendingPreferredUpgrade.clear();
		this._newSessionCreation.clear();
		const userSelection = selectionOptions?.userSelection !== false;
		const persist = selectionOptions?.persist ?? (userSelection || !this._draftHost);
		const automaticFallback = selectionOptions?.automaticFallback === true;
		// What a hosted composer selects on its own is not the main composer's selection.
		this._workspacePicker.selectNoWorkspace(userSelection, persist, automaticFallback);
		const environment = this._environment.get();
		const optOutTarget = environment ? this._workspaceOptOutTarget?.get() : undefined;
		const session = environment?.kind === 'cloud' || environment?.kind === 'container'
			|| (automaticFallback && !options && environment && !optOutTarget && this.sessionsManagementService.isQuickChatTargetAvailable())
			? this._createQuickChat(options ?? optOutTarget, selectionOptions?.preserveNavigation)
			: this._openQuickChat(options, selectionOptions?.preserveNavigation);
		if (session && automaticFallback && !userSelection) {
			this._createdSessionId = session.sessionId;
		}
		if (session && environment && (environment.kind === 'container' || !environment.providerIds.includes(session.providerId))) {
			this._reconcileWorkspaceEnvironment({ providerId: session.providerId });
		}
		return session;
	}

	private _openQuickChat(options?: ICreateNewSessionOptions, preserveNavigation?: boolean): ISession | undefined {
		const environment = this._environment.get();
		if (!options && environment) {
			options = this._workspaceOptOutTarget.get();
			if (!options) {
				this.logService.trace(`Waiting for a compatible quick-chat harness in environment '${environment.id}' (providers: ${environment.providerIds.join(', ')}).`);
				return undefined;
			}
		}
		return this._createQuickChat(options, preserveNavigation);
	}

	private _createQuickChat(options?: ICreateNewSessionOptions, preserveNavigation?: boolean): ISession | undefined {
		if (this._detached) {
			try {
				const session = this._draftSlot.createQuickChat(options);
				if (this._draftHost) {
					this._applyRequestedSelection(session);
				}
				return this._session.get();
			} catch (error) {
				this.logService.error('Failed to prepare quick chat:', error);
				return undefined;
			}
		}
		return this.sessionsService.openQuickChat(options, preserveNavigation);
	}

	/**
	 * The user selects No Workspace, of the given agent: a hosted composer requests it, with the agent its draft has, and
	 * with the model and custom agent requested before when that is the same agent, which its draft got as it was created.
	 */
	private _selectNoWorkspaceByUser(options: ICreateNewSessionOptions | undefined): void {
		const session = this.selectNoWorkspace(options);
		this._requestTarget(target => {
			const agent = session ? { providerId: session.providerId, sessionTypeId: session.sessionType } : { providerId: options?.providerId, sessionTypeId: options?.sessionTypeId };
			const sameAgent = agent.providerId === target.providerId && agent.sessionTypeId === target.sessionTypeId;
			return { ...(sameAgent ? target : {}), ...agent, folderUri: undefined };
		});
	}

	private _getWorkspaceOptOutTarget(environment: ISessionCreationEnvironment | undefined, session: ISession | undefined): ICreateNewSessionOptions | undefined {
		if (environment?.kind === 'container') {
			return undefined;
		}
		if (!environment || (session && environment.providerIds.includes(session.providerId))) {
			const target = session && { providerId: session.providerId, sessionTypeId: session.sessionType };
			if (target && this.sessionsManagementService.isQuickChatTargetAvailable(target)) {
				return target;
			}
			if (!environment) {
				return undefined;
			}
			const providerTarget = session && { providerId: session.providerId };
			if (providerTarget && this.sessionsManagementService.isQuickChatTargetAvailable(providerTarget)) {
				return providerTarget;
			}
		}
		const targets = this.sessionsManagementService.getQuickChatSessionTypes().filter(target => environment.providerIds.includes(target.providerId));
		const preferred = session && targets.find(target => target.sessionType.id === session.sessionType);
		return preferred ? { providerId: preferred.providerId, sessionTypeId: preferred.sessionType.id }
			: targets[0] && { providerId: targets[0].providerId };
	}

	private _getNoWorkspaceOption(): IWorkspacePickerNoWorkspaceOption | undefined {
		if (this._inEditorWindow && this._draftHost?.offersQuickChat?.get() !== true) {
			return undefined;
		}
		const isWorkspacePickerQuickChat = this._isWorkspacePickerQuickChat.get();
		const environment = this._environment.get();
		if (environment?.kind === 'container') {
			return undefined;
		}
		if (isWeb) {
			return undefined;
		}
		const quickChatProviders = this.sessionsProvidersService.getProviders()
			.filter(provider => !environment || environment.providerIds.includes(provider.id))
			.filter(provider => isAgentHostProvider(provider) ? !provider.hostGroup : !!environment)
			.filter(provider => provider.supportsQuickChats);
		const isAvailable = (provider: ISessionsProvider) => provider.supportsQuickChats
			&& (!isAgentHostProvider(provider) || provider.isVisibleInEnvironmentPicker?.get() !== false);
		const providers = quickChatProviders.filter(isAvailable);
		if (!isWorkspacePickerQuickChat
			&& providers.length === 0
			&& (environment || quickChatProviders.length > 0 || !this.sessionsManagementService.isQuickChatTargetAvailable())) {
			return undefined;
		}
		const activeProviderId = isWorkspacePickerQuickChat ? this._session.get()?.providerId : undefined;
		const activeProvider = activeProviderId ? quickChatProviders.find(provider => provider.id === activeProviderId) : undefined;
		const submenuActions = providers.length > 1
			? providers.map(provider => {
				const action = toAction({
					id: 'newSessionWorkspacePicker.quickChat',
					label: getQuickChatProviderLabel(provider),
					checked: provider.id === activeProviderId,
					run: () => {
						if (isAvailable(provider) && provider.id !== activeProviderId) {
							const options = { providerId: provider.id };
							if (this._draftHost) {
								this._selectNoWorkspaceByUser(options);
							} else {
								this.selectNoWorkspace(options);
							}
						}
					},
				});
				return Object.assign(action, { icon: provider.icon });
			})
			: undefined;
		return {
			description: getNoWorkspaceDescription(),
			isSelected: isWorkspacePickerQuickChat,
			selectedLabel: activeProvider && activeProvider.id !== LOCAL_AGENT_HOST_PROVIDER_ID && !environment?.providerIds.includes(activeProvider.id)
				? getRemoteQuickChatSelectedLabel(activeProvider)
				: undefined,
			select: () => {
				if (!isWorkspacePickerQuickChat) {
					const provider = providers.length === 1 ? providers[0] : undefined;
					if (!provider || isAvailable(provider)) {
						const options = provider ? { providerId: provider.id } : undefined;
						if (this._draftHost) {
							this._selectNoWorkspaceByUser(options);
						} else {
							this.selectNoWorkspace(options);
						}
					}
				}
			},
			submenuActions,
		};
	}

	private _renderWorkspacePicker(container: HTMLElement): IDisposable {
		const store = new DisposableStore();
		const selectionChanged = observableSignalFromEvent(this, this._workspacePicker.onDidChangeSelection);
		const canOptOut = derived(this, reader => {
			selectionChanged.read(reader);
			return !!this._workspaceOptOutTarget.read(reader)
				&& !!this._workspacePicker.selectedFolderUri
				// A composer in an editor window, or restricted to its folders, always creates its sessions in one
				&& (!this._inEditorWindowHost || this._composesForAllSessions.read(reader))
				&& !this._draftHost?.allowedFolders?.read(reader).length;
		});
		const selectsRepository = isWeb && !!this.agentHostFilterService.selectedHost?.sessionCreationProviderId;
		const workspaceTrigger: IWorkspacePickerTrigger = {
			label: selectsRepository ? localize('newSessionWorkspacePicker.repository', "Select Repository") : localize('newSessionWorkspacePicker.workspace', "Workspace"),
			ariaLabel: selectsRepository ? localize('newSessionWorkspacePicker.repositoryAriaLabel', "Choose a repository for the new session") : localize('newSessionWorkspacePicker.workspaceAriaLabel', "Choose a workspace for the new session"),
			tooltip: () => this._workspacePicker.getSelectedLocationDescription() ?? localize('newSessionWorkspacePicker.workspaceTooltip', "Workspace for the agent to work on"),
			focusCommand: {
				id: FOCUS_NEW_SESSION_WORKSPACE_PICKER_COMMAND_ID,
				when: FOCUS_NEW_SESSION_WORKSPACE_PICKER_WHEN,
				enabled: constObservable(true),
			},
			icon: selectsRepository ? Codicon.repo : Codicon.folder,
			reflectsWorkspace: true,
			clearable: derived(this, reader => canOptOut.read(reader) && this._workspaceOptOutEnabled.read(reader)),
			attachesContext: false,
		};
		const row = this._workspacePicker.renderCategoryTriggers(container, [
			workspaceTrigger,
		], undefined, this._newChatInput.pickerHoverDelegate);
		const newWorktreeChoice = this._newWorktree;
		if (newWorktreeChoice) {
			this._newWorktreeCheckbox = store.add(new NewWorktreeCheckbox(row, { isSelected: () => newWorktreeChoice.isSelected(), setSelected: selected => this._setNewWorktreeByUser(newWorktreeChoice, selected) }, this._newWorktreeCheckboxVisible, reader => {
				this._environmentWorkspaceChanged.read(reader);
				this._session.read(reader);
			}, this.hoverService, this._newChatInput.pickerHoverDelegate));
			store.add(this._markWorktreeSendChoiceTarget(this._newWorktreeCheckbox.element));
		}
		store.add(autorun(reader => {
			if (canOptOut.read(reader)) {
				logSettingExperimentTrigger(this.telemetryService, WORKSPACE_OPT_OUT_SETTING);
			}
		}));
		const presentation = store.add(this._presentation!.renderWorkspaceOptions(container, row, {
			hoverDelegate: this._newChatInput.pickerHoverDelegate,
			getRepositoryControlId: element => this._newChatInput.getRepositoryControlId(element),
			onDidChangeLayout: () => this._onDidChangeChatPetPlatform.fire(),
		}));
		const sessionOptions = presentation.sessionTypePickerHost;
		const environmentPicker = store.add(new MutableDisposable<ReturnType<SessionEnvironmentPicker['render']>>());
		const repositoryControlsHost = presentation.repositoryControlsHost;
		this._workspacePickerRow = row;
		store.add(this._markWorktreeSendChoiceTarget(row));
		this._workspaceRepositoryControlsHost = repositoryControlsHost;
		this._workspaceSessionOptionsHost = sessionOptions;
		this._renderSessionTypePicker(sessionOptions, false);
		this._newChatInput.placeRepositoryControls(repositoryControlsHost);
		store.add(autorun(reader => {
			const environment = this._environment.read(reader);
			if (environment) {
				environmentPicker.value ??= this._environmentPicker.render(row, {
					hoverDelegate: this._newChatInput.pickerHoverDelegate,
					focusCommand: {
						id: FOCUS_NEW_SESSION_ENVIRONMENT_PICKER_COMMAND_ID,
						when: FOCUS_NEW_SESSION_ENVIRONMENT_PICKER_WHEN,
						enabled: derived(this, reader => this._environment.read(reader) !== undefined),
					},
				});
			} else {
				environmentPicker.clear();
			}
			presentation.layout?.();
		}));
		store.add(autorun(reader => {
			const isVisible = this._environmentPicker.isVisible.read(reader);
			this._newChatInput.pickerVisibility.setVisible('environment', isVisible);
		}));
		presentation.layout?.();
		this._newChatInput.pickerVisibility.setVisible('workspace', true);
		store.add(toDisposable(() => {
			if (this._workspacePickerRow === row) {
				this._workspacePickerRow = undefined;
				this._workspaceRepositoryControlsHost = undefined;
				this._workspaceSessionOptionsHost = undefined;
				this._newChatInput.placeRepositoryControls();
				this._newChatInput.pickerVisibility.setVisible('workspace', false);
			}
		}));
		return store;
	}

	get preserveOnSessionClear(): boolean {
		return this._changingEnvironment || (this._workspaceOptOutEnabled.get() && !this._workspacePicker.selectedFolderUri);
	}

	/**
	 * Says what switching the draft to `environment` leaves out: a folder's Dev Container runs one folder, not all the
	 * folders of a workspace of several folders.
	 */
	private _getEnvironmentDetail(environment: ISessionCreationEnvironment): string | undefined {
		// Doesn't name the folder: which one the switch selects is only known once it resolves, which may probe availability
		if (environment.kind !== 'container' || environment.id === this._environment.get()?.id || (this._session.get()?.workspace.get()?.folders.length ?? 0) < 2) {
			return undefined;
		}
		return localize('newChatWidget.devContainerOneFolderOnly', "Uses one folder; the other folders of this workspace are not included");
	}

	private async _selectEnvironment(environment: ISessionCreationEnvironment): Promise<void> {
		if (this._savedDraftComposer) {
			this._savedDraftComposer.cancelRecovery();
			this._savedDraftTargetUnavailable.set(false, undefined);
		}
		const previousEnvironment = this._environment.get();
		if (environment.id === previousEnvironment?.id) {
			// Picking the selected environment again reconnects its host if the connection was lost
			await this._connectEnvironment(environment);
			return;
		}
		this._newChatInput.saveState();
		this._pendingPreferredUpgrade.clear();
		this._newSessionCreation.clear();
		this._noWorkspaceRestore.clear();
		this.newSessionComposerService.notifyUserWorkspaceSelection();
		const session = this._session.get();
		const selectedFolderUri = this._workspacePicker.selectedFolderUri;
		if (previousEnvironment) {
			if (selectedFolderUri) {
				this._environmentWorkspaces.set(previousEnvironment.id, {
					folderUri: selectedFolderUri,
					sessionWorkspaceUri: this._workspacePicker.selectedSessionWorkspace?.uri,
					addedSessionFolders: this._workspacePicker.addedSessionFolderUris,
				});
			} else {
				this._environmentWorkspaces.delete(previousEnvironment.id);
			}
		}
		const remembered = this._environmentWorkspaces.get(environment.id);
		// The workspace selected in the environment is selected again as it is now: its folders may have changed meanwhile
		const rememberedWorkspaceFolderUri = remembered?.sessionWorkspaceUri && this._workspacePicker.getSessionWorkspaceFolder(remembered.sessionWorkspaceUri);
		const preferredFolderUri = rememberedWorkspaceFolderUri || remembered?.folderUri;
		const workspace = this._workspacePicker.getEnvironmentWorkspace(environment, undefined, preferredFolderUri);
		const folderUri = workspace?.workspace.folders[0]?.root;
		const restored = remembered && folderUri && this.uriIdentityService.extUri.isEqual(preferredFolderUri, folderUri) ? remembered : undefined;
		const restoredWorkspaceUri = restored && rememberedWorkspaceFolderUri ? restored.sessionWorkspaceUri : undefined;
		const restoredSessionFolders = folderUri && restored?.addedSessionFolders.length ? [folderUri, ...restored.addedSessionFolders] : undefined;
		this._pickedEnvironment.set(environment, undefined);
		this._requestTarget(target => ({ ...target, requireDevContainer: environment.kind === 'container' || undefined }));
		if (!folderUri || !workspace) {
			this._changingEnvironment = true;
			try {
				// Without a workspace to offer, such as an extension's host of jobs, working without one is the choice.
				const onlyNoWorkspace = environment.kind === 'remote' && !this._workspacePicker.offersWorkspaces(environment);
				if ((environment.kind === 'local' || environment.kind === 'remote' || this._workspaceOptOutTarget.get())
					&& (session?.isQuickChat?.get() || this._workspaceOptOutEnabled.get() || onlyNoWorkspace)) {
					this._workspacePicker.selectNoWorkspace(false, !onlyNoWorkspace);
					await this._onWorkspaceSelected(undefined);
				} else {
					this._workspacePicker.clearSelection();
				}
			} finally {
				this._changingEnvironment = false;
			}
		} else {
			this._preferredDevContainerFolderUri = environment.kind === 'container' ? folderUri : undefined;
			this._workspacePicker.setSelectedWorkspace(folderUri, { fireEvent: false, providerId: workspace.providerId, preferDevContainer: environment.kind === 'container', sessionWorkspaceUri: restoredWorkspaceUri, sessionFolders: restoredSessionFolders });
			const pick = session && this._isPreferredServable(folderUri, { sessionTypeId: session.sessionType })
				? { sessionTypeId: session.sessionType }
				: undefined;
			await this._onWorkspaceSelected(folderUri, pick);
		}
		if (this._pickedEnvironment.get() !== environment) {
			return;
		}
		if (!await this._connectEnvironment(environment)) {
			return;
		}
		if (this._pickedEnvironment.get() === environment) {
			this.accessibilityService.status(localize('environmentPicker.selected', "Environment: {0}", environment.label));
		}
	}

	/**
	 * Connects the host of a remote environment the user picks when it is disconnected or still trying to reconnect.
	 * Returns false, after reporting the failure, if it cannot connect.
	 */
	private async _connectEnvironment(environment: ISessionCreationEnvironment): Promise<boolean> {
		const host = environment.kind === 'remote' && this.sessionsProvidersService.getProvider(environment.providerIds[0]);
		const status = host && isAgentHostProvider(host) ? host.connectionStatus?.get().kind : undefined;
		if (!host || !isAgentHostProvider(host) || !host.connect || status !== 'disconnected' && status !== 'reconnecting') {
			return true;
		}
		try {
			await host.connect();
		} catch (error) {
			this.logService.error('Failed to connect to the selected environment', error);
			this.notificationService.error(localize('environmentPicker.connectionFailed', "Failed to connect to {0}: {1}", environment.label, toErrorMessage(error)));
			return false;
		}
		return true;
	}

	/**
	 * Moves the selected workspace to the provider that continues its host, such as a shared remote's direct connection
	 * once it is connected again or the GitHub environment of a remote disconnected with Keep Sharing, keeping the input,
	 * the agent and a Dev Container where the new provider offers them. It happens in the background: focus stays where it is.
	 */
	private async _followSuccessor(folderUri: URI, providerId: string, successorFolderUri: URI, successorProviderId: string, mapResource: (resource: URI) => URI | undefined): Promise<void> {
		const session = this._session.get();
		if (session && isSessionCreated(session)) {
			return;
		}
		const extUri = this.uriIdentityService.extUri;
		const host = this._draftHost;
		// Read before the environment changes: the picker returns only a pick for the composer's current provider.
		const userPick = host ? undefined : this._newChatInput.sessionTypePicker.getUserPickedSessionType();
		const sessionProvider = session ? this.sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
		const preferDevContainer = this._environment.get()?.kind === 'container'
			|| extUri.isEqual(this._preferredDevContainerFolderUri, folderUri)
			|| this._requestsDevContainer(folderUri)
			|| (!!session && !!sessionProvider && isAgentHostProvider(sessionProvider) && sessionProvider.isDevContainerRequested?.(session.sessionId) === true);
		// The source's files, such as attached ones, cannot be read once it disconnects.
		this._newChatInput.remapDraftResources(mapResource);
		this._newChatInput.saveState();
		this._pendingPreferredUpgrade.clear();
		this._newSessionCreation.clear();
		this._reconcileWorkspaceEnvironment({ providerId: successorProviderId, preferDevContainer });
		this._preferredDevContainerFolderUri = preferDevContainer ? successorFolderUri : undefined;
		const target = host?.requestedTarget?.get();
		if (host?.setRequestedTarget && target && extUri.isEqual(target.folderUri, folderUri)) {
			host.setRequestedTarget({ ...target, folderUri: successorFolderUri, providerId: target.providerId === providerId ? successorProviderId : target.providerId }, 'background');
		}
		// What a hosted composer follows is not the main composer's selection.
		this._workspacePicker.setSelectedWorkspace(successorFolderUri, { fireEvent: false, providerId: successorProviderId, persist: !host, preferDevContainer, origin: this._workspacePicker.selectionSnapshot.origin });
		// The agent the draft waits for, such as one its host requests or the user picked that the shared host did not
		// offer, goes before the one it fell back to. The new provider can advertise its agents only later: an explicit
		// pick upgrades the draft once it does.
		const requested = target && extUri.isEqual(target.folderUri, folderUri) ? target : userPick;
		const sessionTypeId = (requested && (!requested.providerId || requested.providerId === providerId) ? requested.sessionTypeId : undefined) ?? session?.sessionType;
		const pick = sessionTypeId ? { providerId: successorProviderId, sessionTypeId } : undefined;
		await this._onWorkspaceSelected(successorFolderUri, pick, true);
		const environment = this._environment.get();
		if (
			environment && !this._store.isDisposed
			&& (this.options.hostVisible?.get() ?? true) && (this.options.inputVisible?.get() ?? true)
			&& extUri.isEqual(this._workspacePicker.selectedFolderUri, successorFolderUri)
			&& this._workspacePicker.selectedResolved?.providerId === successorProviderId
		) {
			this.accessibilityService.status(localize('environmentPicker.selected', "Environment: {0}", environment.label));
		}
	}

	private _getComparisonBranch(session = this._session.get(), reader?: IReader): string | undefined {
		const selectedFolderUri = this._workspacePicker.selectedFolderUri;
		const sessionRepository = getComparisonSessionFolder(session, selectedFolderUri)?.gitRepository;
		const selectedWorkspaceRepository = getComparisonSelectedWorkspaceFolder(this._workspacePicker.selectedResolved?.workspace, selectedFolderUri)?.gitRepository;
		const repository = sessionRepository ?? selectedWorkspaceRepository;
		if (repository?.isRepository?.read(reader) === false) {
			return undefined;
		}
		const provider = session ? this.sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
		const matchesSelectedFolder = !selectedFolderUri || !!session?.workspace.get()?.folders.some(folder => isEqual(folder.root, selectedFolderUri));
		if (session && provider && isAgentHostProvider(provider) && matchesSelectedFolder) {
			const values = provider.getCreateSessionConfig(session.sessionId);
			const config = values && provider.getSessionConfig(session.sessionId, session.mainChat.get().resource);
			const branchProperty = config && getSessionWorkspaceProperties(config.schema).baseBranch;
			const branch = branchProperty && values?.[branchProperty.key];
			if (typeof branch === 'string' && branch.trim()) {
				return branch;
			}
		}
		const selectedWorkspaceBranch = selectedWorkspaceRepository?.branchName?.trim() || selectedWorkspaceRepository?.baseBranchName?.trim();
		if (selectedWorkspaceBranch) {
			return selectedWorkspaceBranch;
		}
		const workspaceBranch = sessionRepository?.branchName?.trim() || sessionRepository?.baseBranchName?.trim();
		if (workspaceBranch) {
			return workspaceBranch;
		}
		return undefined;
	}

	private _isComparisonPending(reader: IReader, configurationResolving: IObservable<boolean>): boolean {
		const session = this._session.read(reader);
		if (!session || session.loading.read(reader) || configurationResolving.read(reader)) {
			return true;
		}
		const selectedFolder = this._workspacePicker.selectedFolderUri;
		const workspace = session.workspace.read(reader);
		if (!selectedFolder) {
			return workspace !== undefined;
		}
		const folder = workspace?.folders.find(folder => isEqual(folder.root, selectedFolder));
		if (!folder) {
			return true;
		}
		const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		const config = provider && isAgentHostProvider(provider) ? provider.getSessionConfig(session.sessionId, session.mainChat.read(reader).resource) : undefined;
		// The host resolves worktree support before publishing the draft's Git metadata.
		return !!config && getSessionWorkspaceProperties(config.schema).isolation?.schema.enum?.includes('worktree') === true
			&& folder.gitRepository?.isRepository?.read(reader) !== true;
	}

	private _getComparisonModelIds(): Set<string> {
		return new Set(this._newChatInput.getComparisonModels()
			.filter(isModelComparisonSupported)
			.map(model => model.identifier));
	}

	private _shouldShowComparisonAction(reader?: IReader): boolean {
		// A comparison opens in the main window, so only its composer offers it.
		if (this._draftHost) {
			return false;
		}
		const session = this._session.get();
		const provider = session ? this.sessionsProvidersService.getProvider(session.providerId, session.sessionId) : undefined;
		const selectedFolderUri = this._workspacePicker.selectedFolderUri;
		const providerIsAgentHost = !!provider && isAgentHostProvider(provider);
		if (this._environment.get()?.kind === 'container' || session && providerIsAgentHost && provider.isDevContainerRequested?.(session.sessionId)) {
			return false;
		}
		const resolvingConfig = session && providerIsAgentHost ? provider.isSessionConfigResolving(session.sessionId, session.mainChat.get().resource).get() : false;
		if (session?.isQuickChat?.get()) {
			return this._compareAgentsEnabled.get() && providerIsAgentHost && provider.supportsQuickChats === true && !resolvingConfig;
		}
		const sessionMatchesSelectedFolder = !!selectedFolderUri && !!session?.workspace.get()?.folders.some(folder => isEqual(folder.root, selectedFolderUri));
		if (!sessionMatchesSelectedFolder) {
			return false;
		}
		if (this._getComparisonBranch(session, reader) === undefined) {
			return false;
		}
		const sessionConfig = session && providerIsAgentHost && !resolvingConfig ? provider.getSessionConfig(session.sessionId, session.mainChat.get().resource) : undefined;
		const supportsWorktreeIsolation = !!sessionConfig
			&& getSessionWorkspaceProperties(sessionConfig.schema).isolation?.schema.enum?.includes('worktree') === true;
		return this._compareAgentsEnabled.get()
			&& selectedFolderUri !== undefined
			&& !!session
			&& providerIsAgentHost
			&& this.sessionsManagementService.getSessionTypesForFolder(selectedFolderUri).some(type =>
				type.providerId === session.providerId && type.sessionType.id === session.sessionType && type.sessionType.supportsWorktreeConfiguration)
			&& !resolvingConfig
			&& supportsWorktreeIsolation;
	}

	private _renderSessionTypePicker(container: HTMLElement, prependBeforeSiblings: boolean): void {
		this._newChatInput.sessionTypePicker.render(container, {
			className: 'sessions-chat-session-type-picker sessions-workspace-category-picker-slot',
			hoverDelegate: this._newChatInput.pickerHoverDelegate,
		});
		const sessionTypePicker = container.lastElementChild;
		if (prependBeforeSiblings && sessionTypePicker) {
			container.prepend(sessionTypePicker);
		} else if (sessionTypePicker) {
			const workspaceTrigger = container.firstElementChild;
			const insertionAnchor = container === this._workspaceSessionOptionsHost
				? this._workspaceRepositoryControlsHost ?? workspaceTrigger
				: workspaceTrigger;
			insertionAnchor?.after(sessionTypePicker);
		}
	}

	focusWorkspacePicker(): void {
		this._workspacePicker.showPicker();
	}

	focusEnvironmentPicker(): void {
		this._presentation?.revealOptions?.();
		this._environmentPicker.showPicker();
	}

	focusHarnessPicker(): void {
		this._presentation?.revealOptions?.();
		this._newChatInput.sessionTypePicker.showPicker();
	}

	focusBranchPicker(): void {
		this._presentation?.revealOptions?.();
		this._newChatInput.pickerVisibility.focusPicker('branch');
	}

	focusWorktreePicker(options?: ISessionPickerFocusOptions): void {
		this._presentation?.revealOptions?.();
		this._newChatInput.pickerVisibility.focusPicker('worktree', options);
	}

	focusSyncAction(): void {
		this._presentation?.revealOptions?.();
		this._newChatInput.pickerVisibility.focusPicker('sync');
	}

	openModelComparison(): void {
		this._newChatInput.modelPicker?.openComparison?.();
	}

	private _renderEmptyState(container: HTMLElement): IDisposable {
		this._newChatInput.pickerVisibility.setVisible('workspace', false);
		const emptyState = this.instantiationService.createInstance(NoAgentHostEmptyState, this.options.showEmptyStateIcon);
		this._activeEmptyState.set(emptyState, undefined);
		emptyState.render(container);
		return toDisposable(() => {
			if (this._activeEmptyState.get() === emptyState) {
				this._activeEmptyState.set(undefined, undefined);
			}
		});
	}

	/**
	 * Web-only: hosts the workspace picker, but swaps it out for the
	 * no-agent-host empty state once we are *sure* there are no hosts —
	 * i.e. after a discovery cycle has completed. Rendering the empty
	 * state before discovery has run would briefly flash it at users who
	 * actually have hosts that just haven't been discovered yet (e.g.
	 * cached tunnels resolved on startup). Until then we keep the regular
	 * workspace picker, which has its own loading affordance.
	 */
	private _renderEmptyStateGate(container: HTMLElement, chatWidgetContent: HTMLElement): IDisposable {
		const store = new DisposableStore();
		const pickerSlot = dom.append(container, dom.$('.session-workspace-picker-slot'));
		const stateDisposables = store.add(new MutableDisposable());

		const showPicker = () => {
			chatWidgetContent.classList.remove('no-agent-host');
			dom.clearNode(pickerSlot);
			stateDisposables.value = this._renderWorkspacePicker(pickerSlot);
		};

		const showEmptyState = () => {
			chatWidgetContent.classList.add('no-agent-host');
			dom.clearNode(pickerSlot);
			stateDisposables.value = this._renderEmptyState(pickerSlot);
		};

		const filter = this.agentHostFilterService;
		let hasCompletedDiscovery = filter.hosts.length > 0;

		// If no discovery cycle is in flight or has completed yet, kick one
		// off so the empty state can resolve in a bounded time. The
		// `tunnelAgentHost.contribution` already triggers a startup
		// rediscover, but in the (rare) case the view mounts before the
		// contribution gets a chance, this prevents the user from being
		// stuck on a picker that never gets populated.
		if (!hasCompletedDiscovery && !filter.isDiscovering) {
			filter.rediscover('automatic');
		}

		const update = () => {
			if (hasCompletedDiscovery && !filter.isDiscovering && filter.hosts.length === 0) {
				showEmptyState();
			} else {
				showPicker();
			}
		};

		update();

		// `onDidChange` fires when the host list changes — entering or
		// leaving the empty state if the last host disconnects or the
		// first host appears.
		store.add(filter.onDidChange(() => {
			if (filter.hosts.length > 0) {
				hasCompletedDiscovery = true;
			}
			update();
		}));
		// `onDidChangeDiscovering` fires on discovery start *and* end; we
		// treat any transition out of discovering as having completed at
		// least one cycle.
		store.add(filter.onDidChangeDiscovering(() => {
			if (!filter.isDiscovering) {
				hasCompletedDiscovery = true;
			}
			update();
		}));

		return store;
	}

	// --- Send ---

	private async _sendComparison(session: ISession, request: string, requestContext: ReadonlyMap<string, IChatRequestVariableEntry>, background = this._backgroundSend): Promise<boolean> {
		try {
			const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
			if (this._environment.get()?.kind === 'container' || provider && isAgentHostProvider(provider) && provider.isDevContainerRequested?.(session.sessionId)) {
				throw new Error(localize('comparisonPicker.devContainerUnavailable', "Compare Agents is not available for Dev Container sessions."));
			}
			if (!this._comparisonSelection.available.get()) {
				throw new Error(localize('comparisonPicker.unavailable', "Comparison is no longer available for this draft. Check its workspace and agent configuration."));
			}
			if (!this._comparisonSelection.configured.get()) {
				throw new Error(localize('comparisonPicker.finishSetup', "Finish configuring the comparison in the model picker."));
			}
			const isQuickChat = session.isQuickChat?.get() === true;
			const workspace = isQuickChat ? undefined : this._workspacePicker.selectedFolderUri;
			if (!isQuickChat && !workspace) {
				throw new Error(localize('comparisonPicker.workspaceRequired', "Select a workspace for the comparison."));
			}
			const branch = workspace ? this._getComparisonBranch(session) : undefined;
			const workspaceError = workspace ? getSessionComparisonWorkspaceError(branch) : undefined;
			if (workspaceError) {
				throw new Error(workspaceError);
			}
			const types = workspace ? this.sessionsManagementService.getSessionTypesForFolder(workspace) : this.sessionsManagementService.getQuickChatSessionTypes();
			const type = types.find(type =>
				type.providerId === session.providerId && type.sessionType.id === session.sessionType && (!workspace || type.sessionType.supportsWorktreeConfiguration));
			if (!provider || !type) {
				throw new Error(localize('comparisonPicker.worktreesRequired', "The selected agent no longer supports worktree comparisons."));
			}
			const permission = provider.getPermissionOptionForSession?.(session.sessionId);
			if (!permission || permission.locked) {
				throw new Error(localize('comparisonPicker.permissionsUnavailable', "The current permissions are unavailable for comparison. Update the draft permissions and try again."));
			}
			const resolveHarness = (modelId: string, configurationOverride?: Readonly<Record<string, string | number | boolean | null>>): ISessionComparisonHarness => {
				const resolved = this._newChatInput.resolveComparisonModel(modelId);
				if (!resolved || workspace && !resolved.sessionType.supportsWorktreeConfiguration) {
					throw new Error(localize('comparisonPicker.modelUnavailable', "A selected comparison model is no longer available. Update the model picker selection."));
				}
				const harnessPermission = provider.getComparisonPermissionOptionForSession?.(session.sessionId, resolved.sessionType.id)
					?? (resolved.sessionType.id === session.sessionType ? permission : undefined);
				if (!harnessPermission || harnessPermission.locked) {
					throw new Error(localize('comparisonPicker.permissionsUnavailable', "The current permissions are unavailable for comparison. Update the draft permissions and try again."));
				}
				const requestedConfiguration = {
					...provider.getAutomationModelConfiguration?.(session.sessionId)?.getModelConfiguration(resolved.model.identifier),
					...configurationOverride,
				};
				const modelConfiguration: Record<string, string | number | boolean | null> = {};
				for (const [key, value] of Object.entries(filterConfigurationToSchema(requestedConfiguration, resolved.model.metadata.configurationSchema))) {
					if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) {
						modelConfiguration[key] = value;
					}
				}
				return createSessionComparisonHarness(session.providerId, resolved.sessionType, resolved.model, modelConfiguration, harnessPermission);
			};
			const judgeModelId = this._comparisonSelection.judgeModelId.get();
			const synthesisModelId = this._comparisonSelection.synthesizerModelId.get();
			const comparison = await this.sessionComparisonService.startComparison({
				workspace,
				prompt: request,
				attachedContext: requestContext.size ? [...requestContext.values()] : undefined,
				attempts: this._comparisonSelection.attempts.get().map(attempt => ({ id: generateUuid(), harness: resolveHarness(attempt.modelId, attempt.configuration) })),
				judgeHarness: judgeModelId ? resolveHarness(judgeModelId) : undefined,
				synthesisHarness: synthesisModelId ? resolveHarness(synthesisModelId) : undefined,
				branch,
			});
			// The draft went to the comparison: the next one starts on its default, as after a send
			this._sentDrafts.add(session);
			try {
				if (background) {
					if (!this._store.isDisposed && !this._pendingWorkspaceCreation
						&& this.sessionsManagementService.newSession.get()?.sessionId === session.sessionId
						&& (this._preserveCustomView || getMainWindowHost(this.sessionHostService).session.get()?.sessionId === session.sessionId)
						&& (isQuickChat || isEqual(workspace, this._workspacePicker.selectedFolderUri))) {
						this._comparisonSelection.reset();
						// Creating the replacement releases the old draft without an empty-composer handoff.
						if (isQuickChat) {
							this._openQuickChat();
						} else if (workspace) {
							await this._createNewSession(workspace);
						}
					}
				} else {
					if (this.configurationService.getValue<boolean>(COMPARE_AGENTS_OPEN_IN_GRID_SETTING)) {
						// An empty composer would create a new draft and cancel the grid navigation.
						await this.commandService.executeCommand(OPEN_SESSION_COMPARISON_COMMAND_ID, comparison.id);
					}
					this.sessionsManagementService.discardNewSession(session);
				}
			} catch (error) {
				this.logService.error('Failed to open session comparison:', error);
				this.notificationService.error(error);
			} finally {
				if (!background) {
					this._comparisonSelection.reset();
				}
			}
			return true;
		} catch (error) {
			this.logService.error('Failed to start session comparison:', error);
			this.notificationService.error(error);
			return false;
		}
	}

	private async _send(query: string, attachedContext?: IChatRequestVariableEntry[], background?: boolean, userInteraction?: NewChatUserInteraction): Promise<boolean> {
		const requestedInBackground = !!background;
		background = this._backgroundSend || background;
		// A composer of a host of its own, such as a chat window's, shows the status of its background sends.
		const showBackgroundSendStatus = this._backgroundSend || !!background && (!!this._draftHost || this.viewsService.getViewWithId<SessionsView>(SessionsViewId)?.grouping === SessionsGrouping.Inbox);
		if (showBackgroundSendStatus) {
			this._backgroundSendStatus.set(undefined, undefined);
			this._lastBackgroundSendOptions = undefined;
		}
		// What is sent goes to the selection it was sent for, or a draft that replaced its own as its workspace's folders changed
		const selectionId = this._workspacePicker.selectionId;
		// The draft sent is the one shown as Send is pressed: another taken only as its replacement. What else is sent, the
		// feedback and the agents to compare, is also as it is then.
		let session = this._session.get();
		const pendingCreation = this._pendingWorkspaceCreation;
		const feedbackItems = [...this._feedbackItems.get()];
		const comparison = this._getComparisonIntent();
		while (this._workspaceFoldersReconciliation) {
			await this._workspaceFoldersReconciliation.catch(() => undefined);
		}
		// A hosted composer creating its draft again, such as after a send that failed, sends the draft that creation makes
		if (!session && this._draftHost && pendingCreation) {
			const created = await pendingCreation.catch(() => undefined);
			// Not a draft it fell back to, which it did not create
			session = created?.created ? created.session : undefined;
		}
		if (!session) {
			this._workspacePicker.showPicker();
			return false;
		}
		// The workspace is validated for the draft that is sent: again for a draft that replaced it meanwhile
		for (let attempt = 0; ; attempt++) {
			const folderUri = this._workspacePicker.selectedFolderUri;
			const workspaceValid = await this._workspacePicker.validateSelectedWorkspace().catch(error => {
				this.logService.error('Failed to validate workspace:', error);
				this.notificationService.error(localize('newSession.workspaceValidationFailed', "Could not check the session's workspace: {0}", toErrorMessage(error)));
				return false;
			});
			// The selection followed its workspace to another folder while the former one was validated, which the picker
			// reports as not valid: the folder it is in now is validated
			const followedToOtherFolder = !workspaceValid && this._hasSelectionFollowedFrom(folderUri, selectionId);
			if (followedToOtherFolder && attempt < 2) {
				// The draft sent stays what replacements are traced from: another draft is taken only as its replacement
				continue;
			}
			if (followedToOtherFolder) {
				this.notificationService.warn(localize('newChatWidget.workspaceFoldersChanged', "The folders of this session's workspace changed. Check the workspace and send again."));
				return false;
			}
			if (!workspaceValid || !this._session.get()) {
				return false;
			}
			const reconciled = await this._reconcileDraftBeforeSend(session, selectionId);
			if (!reconciled) {
				return false;
			}
			// Checked once more after the last wait, with nothing awaited until it is sent: the draft, or its replacement, in the
			// folder validated in this round
			if (this._isCurrentSendTarget(reconciled, selectionId, folderUri)) {
				session = reconciled;
				break;
			}
			if (attempt >= 2) {
				this.notificationService.warn(localize('newChatWidget.workspaceFoldersChanged', "The folders of this session's workspace changed. Check the workspace and send again."));
				return false;
			}
			session = reconciled;
		}
		// A comparison is sent as it was asked for, or not at all: a replacement of the draft can change or reset it
		if (this._getComparisonIntent() !== comparison) {
			this.notificationService.warn(localize('newChatWidget.comparisonChanged', "The agents to compare changed before the request was sent. Check them and send again."));
			return false;
		}
		const workspaceRoots = this._getWorkspaceRoots(session);
		const request = buildNewSessionPrompt(query, feedbackItems, workspaceRoots);
		const requestContext = new Map<string, IChatRequestVariableEntry>();
		for (const context of attachedContext ?? []) {
			if (!requestContext.has(context.id)) {
				requestContext.set(context.id, context);
			}
		}

		if (this._comparisonSelection.enabled.get()) {
			if (this._draftHost) {
				// Only a stale command gets here: the comparison is not offered outside the main window.
				this.notificationService.info(localize('newSession.comparisonInMainWindow', "Compare Agents is available from the new session in the main window."));
				return false;
			}
			const started = await this._sendComparison(session, request, requestContext, showBackgroundSendStatus);
			if (showBackgroundSendStatus && started && !this._newChatInput.hasInput) {
				this._backgroundSendStatus.set({ kind: 'comparisonStarted' }, undefined);
			}
			return started;
		}

		// Capture the composer's workspace selection before the send: a
		// background send consumes the in-flight new session and resets the
		// new-session view, so we re-seed a fresh pending session afterwards
		// (see below) to keep the composer's pickers functional. Quick chats
		// have no workspace, so they re-seed via openQuickChat instead.
		const wasQuickChat = this._isQuickChatComposer.get();
		const folderUri = wasQuickChat ? undefined : this._workspacePicker.selectedFolderUri;
		const reseedFolderUri = background ? folderUri : undefined;
		const sendOptions = {
			query: request,
			attachedContext: requestContext.size > 0 ? [...requestContext.values()] : undefined,
			background,
			...(userInteraction ? { onDidCreateResponse: userInteraction.onDidCreateResponse } : {}),
		};
		const clearFeedback = () => {
			for (const item of feedbackItems) {
				this.agentFeedbackService.removeFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE, item.id);
			}
		};
		const restoreWorkspace = () => {
			if (folderUri) {
				this.recentWorkspacesService.restoreDismissedWorkspace(folderUri);
			}
		};
		// A background send is fire-and-forget and the composer immediately reseeds
		// for the next one, so several can be in flight at once. Each is tracked
		// separately, keyed by the options object it was started with, so one
		// send's outcome never clears another's comments.
		if (background) {
			if (showBackgroundSendStatus) {
				this._lastBackgroundSendOptions = sendOptions;
			}
			// The composer says how a send it keeps showing goes: one the user asked to send in the background. An ordinary
			// send of a composer that sends all its requests in the background, such as Enter in the Agents Launcher, leaves
			// for its session instead, so its status would only wait there, stale, for the composer to show again.
			const showsStatus = requestedInBackground && (this._backgroundSend || !!this._draftHost);
			// Shown as sent once: as soon as its message was sent, which can be well before its session has started, or else as it starts.
			let shownAsSent = false;
			const showSent = (sent: ISession) => {
				if (!shownAsSent && showsStatus && this._lastBackgroundSendOptions === sendOptions && !this._newChatInput.hasInput) {
					shownAsSent = true;
					this._backgroundSendStatus.set({ kind: 'sent', session: sent }, undefined);
				}
			};
			const pending = new DisposableStore();
			pending.add(Event.once(
				Event.filter(this.sessionsManagementService.onDidSendRequest, event => event.options === sendOptions)
			)(event => {
				clearFeedback();
				restoreWorkspace();
				if (!this._backgroundSend && !this._draftHost) {
					this.notificationService.prompt(Severity.Info, localize('newSession.messageSent', "Message sent"), [{
						label: localize('newSession.openSentSession', "Open Session"),
						run: () => this.sessionsService.openSession(event.session.resource, { source: 'link', forceMainChat: true }).catch(onUnexpectedError),
					}]);
				} else {
					showSent(event.session);
				}
				this._pendingBackgroundSends.deleteAndDispose(sendOptions);
			}));
			if (this._draftHost) {
				pending.add(this._clearBackgroundSendOnFailure(this._draftHost.slot, session, sendOptions));
				// Its session can take a while to start, such as while its agent sets up, but can be opened as soon as its message
				// was sent. Only a hosted composer says so meanwhile: it follows the request to its end, which clears the status of
				// a session that doesn't start.
				if (showsStatus) {
					this._backgroundSendStatus.set({ kind: 'starting' }, undefined);
					pending.add(trackNewSessionRequestSent(this.sessionsManagementService, this._draftHost.slot, session, showSent));
				}
			}
			this._pendingBackgroundSends.set(sendOptions, pending);
		}
		// The host follows the request, also after this composer is gone; registered before the send so it cannot miss its end.
		// It holds the composer weakly, so a request that outlives the composer does not keep it alive.
		const composer = new WeakRef(this);
		const hostTracking = background && this._draftHost
			? this._draftHost.trackBackgroundSend({ session, query, attachedContext: attachedContext?.slice(), requestedInBackground, isLatest: () => composer.deref()?._lastBackgroundSendOptions === sendOptions })
			: undefined;
		// A foreground send that the host's slot lets go of while it is prepared, such as as the composer closes, goes on in
		// the background, where the host follows it and reports how it ends.
		const draftSlot = !background ? this._draftHost?.slot : undefined;
		const sentSessionId = session.sessionId;
		let releasedToHost = false;
		const releaseListener = draftSlot && this.sessionsManagementService.onDidAcceptNewSessionRequest(event => {
			if (event.background && event.owner === draftSlot && event.session.sessionId === sentSessionId) {
				releasedToHost = true;
			}
		});

		try {
			userInteraction?.handoff(session, session.mainChat.get());
			this._savedDraftComposer?.trackSend(sendOptions, session.sessionId);
			this.newSessionComposerService.notifyWillSendRequest(sendOptions, wasQuickChat ? undefined : this._workspacePicker.selectionSnapshot);
			await this.sessionsManagementService.sendNewChatRequest(session, sendOptions);
		} catch (e) {
			userInteraction?.cancel(isCancellationError(e) || e instanceof WorkspaceNotTrustedError ? 'cancelled' : 'error');
			hostTracking?.dispose();
			this._pendingBackgroundSends.deleteAndDispose(sendOptions);
			if (this._lastBackgroundSendOptions === sendOptions) {
				this._backgroundSendStatus.set(undefined, undefined);
			}
			if (!isCancellationError(e) && !(e instanceof WorkspaceNotTrustedError)) {
				this.logService.error('Failed to send request:', e);
				if (releasedToHost) {
					return false;
				}
				// Once the composer is gone, such as after the user left a session that was starting, the composer reports the
				// failure as it gives the prompt back, offering it when it cannot.
				if (this._store.isDisposed && !this._detached && !isErrorWithActions(e)) {
					throw e;
				}
				this.notificationService.error(isErrorWithActions(e) ? e : localize('newSession.sendFailed', "Failed to start session: {0}", toErrorMessage(e)));
			}
			return false;
		} finally {
			releaseListener?.dispose();
		}

		if (!background) {
			clearFeedback();
			restoreWorkspace();
		}
		this._workspacePicker.clearAttachedContext();

		// A background send graduated the composer's in-flight session and
		// returned the view to a fresh (but session-less) new-session composer.
		// The send now commits in the background, so reseed a replacement draft
		// immediately — providers are multi-new-session aware, so the graduating
		// session and this new draft coexist. This restores the
		// session-type/model pickers for the next message.
		if (background) {
			// A hosted composer's next draft aims for the selection the send had, also once a provider arrives later.
			const reseed = this._draftHost?.setRequestedTarget ? this._backgroundReseedTarget(session, reseedFolderUri) : undefined;
			if (reseed) {
				this._draftHost?.setRequestedTarget?.(reseed, 'background');
			}
			const reseedPick = reseed && { providerId: reseed.providerId, sessionTypeId: reseed.sessionTypeId };
			if (wasQuickChat) {
				this._openQuickChat(reseedPick);
			} else if (reseedFolderUri) {
				await this._createNewSession(reseedFolderUri, reseedPick);
			}
		}
		return true;
	}

	/**
	 * What a hosted composer's next draft aims for after a background send of `session`: the send's folder, agent, model
	 * and custom agent, and its Dev Container, so that the next draft runs where the sent one does.
	 */
	private _backgroundReseedTarget(session: ISession, folderUri: URI | undefined): INewSessionTarget & IPreferredSessionType {
		return {
			folderUri, providerId: session.providerId, sessionTypeId: session.sessionType, modelId: session.modelId.get(), modeId: session.mode.get()?.id,
			...(this._environment.get()?.kind === 'container' || this._requestsDevContainer(folderUri) ? { requireDevContainer: true } : {}),
		};
	}

	/**
	 * Clears the status and pending entry of a hosted composer's background send that does not start its session. Its
	 * host reports the failure, whenever its own listener runs, so the send stays the composer's latest (the `isLatest`
	 * its host reads) until a newer send, typing or the composer's disposal.
	 */
	private _clearBackgroundSendOnFailure(slot: INewSessionDraftSlot, session: ISession, sendOptions: ISendRequestOptions): IDisposable {
		return trackNewSessionRequestEnd(this.sessionsManagementService, slot, session, event => {
			if (event.started) {
				return;
			}
			if (this._lastBackgroundSendOptions === sendOptions) {
				this._backgroundSendStatus.set(undefined, undefined);
			}
			this._pendingBackgroundSends.deleteAndDispose(sendOptions);
		});
	}

	private _canSendRequestToWorkspace(session: ISession, environment: ISessionCreationEnvironment, reader: IReader): boolean {
		const provider = this.sessionsProvidersService.getProviders().find(provider => provider.id === session.providerId);
		if (!provider || isAgentHostProvider(provider) && (!isAgentHostEnvironmentAvailable(provider, reader)
			|| provider.connectionStatus && !RemoteAgentHostConnectionStatus.isConnected(provider.connectionStatus.read(reader)))) {
			return false;
		}
		const folderUri = this._workspacePicker.selectedFolderUri;
		if (!folderUri) {
			return environment.kind !== 'container' && !!session.isQuickChat?.read(reader)
				&& this.sessionsManagementService.isQuickChatTargetAvailable({ providerId: session.providerId, sessionTypeId: session.sessionType });
		}
		const workspace = session.workspace.read(reader);
		const matchesWorkspace = workspace && (environment.kind === 'cloud'
			? this._workspacePicker.matchesSelectedWorkspace(workspace, reader)
			: workspace.folders.some(folder => isEqual(folder.root, folderUri)));
		return !!matchesWorkspace
			&& !!getEnvironmentWorkspaceProvider(environment, this.sessionsProvidersService.getProviders(), folderUri)
			&& (environment.kind !== 'container' || this._workspacePicker.getDevContainerWorkspaceAvailability(folderUri, session.providerId) === true);
	}

	private _getWorkspaceRoots(session: ISession): readonly URI[] {
		const sessionWorkspace = session.workspace.get();
		if (sessionWorkspace) {
			return sessionWorkspace.folders.map(folder => folder.root);
		}
		const selectedFolderUri = this._isQuickChatComposer.get() ? undefined : this._workspacePicker.selectedFolderUri;
		return selectedFolderUri ? [selectedFolderUri] : [];
	}

	private _renderFeedbackBanner(container: HTMLElement): void {
		const host = dom.append(container, dom.$('.session-input-banners.new-session-feedback-banners'));
		const content = this._register(new MutableDisposable<DisposableStore>());
		this._register(autorun(reader => {
			const feedbackItems = this._feedbackItems.read(reader);
			content.clear();
			dom.clearNode(host);
			if (!feedbackItems.length) {
				setChatInputStackSlot(host, ChatInputStackSlot.Empty);
				return;
			}

			const count = feedbackItems.length;
			const text = count === 1
				? localize('newSessionFeedback.one', "1 comment")
				: localize('newSessionFeedback.many', "{0} comments", count);
			const store = new DisposableStore();
			content.value = store;
			const banner = store.add(this.instantiationService.createInstance(SessionInputBannerWidget, {
				icon: Codicon.commentDiscussion,
				accent: false,
				text,
				ariaLabel: text,
				actions: [{
					label: localize('newSessionFeedback.reveal', "Reveal"),
					run: () => this.agentFeedbackService.revealFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE, feedbackItems[0].id),
				}],
			}));
			host.appendChild(banner.domNode);
			// Docks to the composer below it.
			setChatInputStackSlot(host, ChatInputStackSlot.Docked);
		}));
	}

	private _renderBackgroundSendStatus(container: HTMLElement): void {
		const statusElement = dom.append(container, dom.$('.new-session-send-status'));
		// Followed across its states, so that a pointer that already rests on it as its message is sent pauses its expiry.
		const hovered = observableValue(this, false);
		this._register(dom.addDisposableListener(statusElement, dom.EventType.MOUSE_ENTER, () => hovered.set(true, undefined)));
		this._register(dom.addDisposableListener(statusElement, dom.EventType.MOUSE_LEAVE, () => hovered.set(false, undefined)));
		this._register(autorun(reader => {
			const status = this._backgroundSendStatus.read(reader);
			dom.clearNode(statusElement);
			statusElement.style.visibility = status ? '' : 'hidden';
			statusElement.style.display = this._backgroundSend || status ? '' : 'none';
			if (!status) {
				return;
			}
			const message = status.kind === 'starting'
				? localize('newSession.startingSession', "Starting session")
				: status.kind === 'sent'
					? localize('newSession.messageSent', "Message sent")
					: localize('newSession.comparisonStarted', "Comparison started");
			const icon = status.kind === 'starting'
				? dom.$('span.new-session-send-status-spinner', undefined, renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')))
				: renderIcon(Codicon.check);
			icon.setAttribute('aria-hidden', 'true');
			dom.append(statusElement, dom.$('span.new-session-send-status-message', undefined, message), icon);
			if (status.kind === 'starting') {
				// Until its message was sent or its session has started, which replaces it; a session that doesn't start clears it.
				// Announced only once it lasts, so that a message that is sent right away is announced once, as sent.
				reader.store.add(disposableTimeout(() => this.accessibilityService.status(message), 1000));
				return;
			}
			this.accessibilityService.status(message);
			if (status.kind === 'comparisonStarted') {
				reader.store.add(disposableTimeout(() => this._backgroundSendStatus.set(undefined, undefined), 5000));
				return;
			}
			let sentSession = status.session;
			const draftHost = this._draftHost;
			const linkLabel = localize('newSession.openSentSession', "Open Session");
			const link = reader.store.add(this.instantiationService.createInstance(Link, statusElement, {
				label: linkLabel,
				href: sentSession.resource.toString(),
			}, {
				opener: () => {
					// A hosted composer opens the session in its own window, never in the main window.
					const opened = draftHost
						? draftHost.openStartedSession(sentSession)
						: this.sessionsService.openSession(sentSession.resource, { source: this._backgroundSend ? 'inbox' : 'link', forceMainChat: true });
					void opened.catch(onUnexpectedError);
				},
			}));
			// It opens the session as it is now: one whose message was sent can be replaced, such as by the session its provider
			// commits under another identity, which retires the session it replaces.
			reader.store.add(this.sessionsManagementService.onDidReplaceSession(({ from, to }) => {
				if (from.sessionId === sentSession.sessionId) {
					sentSession = to;
					link.link = { label: linkLabel, href: to.resource.toString() };
				}
			}));
			// It expires only while it can be seen. It waits while hovered or focused, and while the composer is hidden, such
			// as the Agents Launcher once the user switched away before the message was sent.
			const dismissal = reader.store.add(new MutableDisposable<IDisposable>());
			let remaining = 8000;
			let startedAt = Date.now();
			let pointerRests = false;
			let focused = false;
			let hidden = false;
			const updateDismissal = () => {
				if (pointerRests || focused || hidden) {
					if (dismissal.value) {
						remaining -= Date.now() - startedAt;
						dismissal.clear();
					}
				} else if (!dismissal.value) {
					startedAt = Date.now();
					dismissal.value = disposableTimeout(() => this._backgroundSendStatus.set(undefined, undefined), Math.max(0, remaining));
				}
			};
			reader.store.add(dom.addDisposableListener(statusElement, dom.EventType.FOCUS_IN, () => { focused = true; updateDismissal(); }));
			reader.store.add(dom.addDisposableListener(statusElement, dom.EventType.FOCUS_OUT, () => { focused = false; updateDismissal(); }));
			reader.store.add(autorun(stateReader => {
				pointerRests = hovered.read(stateReader);
				hidden = !this._isShown(stateReader);
				updateDismissal();
			}));
		}));
		this._register(this._newChatInput.onDidChangeInput(() => {
			if (this._newChatInput.hasInput) {
				this._backgroundSendStatus.set(undefined, undefined);
				this._lastBackgroundSendOptions = undefined;
			}
		}));
	}

	saveState(): void {
		this._newChatInput.saveState();
	}

	layout(_height: number, _width: number): void {
		this._newChatInput.layout(_height, _width);
	}

	focusInput(): void {
		// While the empty state is mounted, the chat input is hidden via
		// CSS (`.no-agent-host` on `.new-chat-widget-content`) so focusing
		// it would just send focus to <body>. Land on the empty state's
		// heading instead so the user has a visible focus target.
		const emptyState = this._activeEmptyState.get();
		if (emptyState) {
			emptyState.focus();
			return;
		}
		this._newChatInput.focus();
	}

	/**
	 * @param notByUser The selection was not made by the user, for example the folder handoff of an Agents window.
	 */
	private async _handleWorkspaceSelection(folderUri: URI | undefined, notByUser?: boolean): Promise<void> {
		const host = this._draftHost;
		if (host?.setRequestedTarget) {
			// In a Dev Container only as the user picked it, in the environment the folder was picked in.
			host.setRequestedTarget({ ...host.requestedTarget?.get(), folderUri, requireDevContainer: this._environment.get()?.kind === 'container' || undefined }, 'user');
		}
		if (!this._isCurrentWorkspaceSelection(folderUri)) {
			// Only the folders the user added changed: the draft is replaced keeping its choices, such as its isolation,
			// rather than created afresh with the defaults of its folder
			await (this._isFoldersChangeOfCurrentDraft(folderUri) ? this._handleSelectedWorkspaceFoldersChange() : this._onWorkspaceSelected(folderUri));
			// Its view can go while the selection waits, such as for the trust of the workspace
			if (this._store.isDisposed) {
				return;
			}
		}
		if ((folderUri || !this._workspaceOptOutEnabled.get()) && !(notByUser && isTypingInEditableElement())) {
			this._newChatInput.focus();
		}
	}

	/** Replacing the draft after its workspace's folders changed; a send waits for it. */
	private _workspaceFoldersReconciliation: Promise<void> | undefined;
	/** The draft that replaced each draft as its workspace's folders changed. */
	private readonly _workspaceFoldersReplacements = new WeakMap<ISession, ISession>();
	/** Replacements that did not keep a choice of the draft they replaced, and the drafts that replaced them in turn: a send is refused once, so that the user checks them. */
	private readonly _draftsWithoutKeptChoices = new WeakSet<ISession>();
	/** Checking that the latest replacement kept the choices it was created with; a send to it waits for it. */
	private readonly _carriedChoicesCheck = this._register(new MutableDisposable<{ readonly session: ISession; readonly checked: Promise<void>; dispose(): void }>());

	/**
	 * Checks, once its configuration resolved, that `replacement`, created with the choices of the draft it replaced, kept
	 * the isolation and base branch it was created with (`carried`), which its new folders may not offer, as a folder that
	 * is no repository offers no worktree. Its folders do not change its agent's model, mode or permissions. When it did not
	 * keep them, or its configuration does not resolve in time, it is marked, so that a send is refused once. Nothing is
	 * applied to it, so that choices the user makes on it stand.
	 */
	private _checkCarriedChoices(replacement: ISession, carried: ISessionWorktreeConfiguration): void {
		const provider = this.sessionsProvidersService.getProvider(replacement.providerId, replacement.sessionId);
		if (!provider || !carried.isolationMode && !carried.branch) {
			this._carriedChoicesCheck.clear();
			return;
		}
		const cts = new CancellationTokenSource();
		const check: { readonly session: ISession; checked: Promise<void>; dispose(): void } = { session: replacement, checked: Promise.resolve(), dispose: () => cts.dispose(true) };
		check.checked = (async () => {
			// Its configuration resolved by its host, rather than as it is seeded until then, or it is no longer shown, as when
			// the user picks another workspace
			const resolved = isAgentHostProvider(provider) ? provider.whenSessionConfigResolved(replacement.sessionId, cts.token).then(() => 'resolved' as const, () => undefined) : Promise.resolve('resolved' as const);
			const hidden = waitForState(derived(reader => this._session.read(reader) !== replacement), isHidden => isHidden, undefined, cts.token).then(() => 'hidden' as const, () => undefined);
			const state = await raceTimeout(Promise.race([resolved, hidden]), CARRIED_CHOICES_CHECK_TIMEOUT);
			// Not when another replacement or the composer superseded it, or it is no longer shown
			if (cts.token.isCancellationRequested || state === 'hidden') {
				if (this._carriedChoicesCheck.value === check) {
					this._carriedChoicesCheck.clear();
				}
				return;
			}
			const kept = state === 'resolved' ? this._getEffectiveWorktreeConfiguration(replacement) : undefined;
			if (!kept || (carried.isolationMode && kept.isolationMode !== carried.isolationMode) || (carried.branch && kept.branch !== carried.branch)) {
				this._draftsWithoutKeptChoices.add(replacement);
			}
			if (this._carriedChoicesCheck.value === check) {
				this._carriedChoicesCheck.clear();
			}
		})();
		this._carriedChoicesCheck.value = check;
	}

	/** The isolation and base branch `draft` works with, as its host resolved its configuration, named as draft choices name them. */
	private _getEffectiveWorktreeConfiguration(draft: ISession): ISessionWorktreeConfiguration {
		const provider = this.sessionsProvidersService.getProvider(draft.providerId, draft.sessionId);
		const config = provider?.sessionConfig?.getSessionConfig(draft.sessionId, draft.mainChat.get().resource);
		if (!config) {
			const configuration = provider?.getDraftSessionConfiguration?.(draft.sessionId);
			return { isolationMode: configuration?.isolationMode, branch: configuration?.branch };
		}
		// The host may leave a value at its default out of the values
		const valueOf = (property: { readonly key: string; readonly schema: { readonly default?: unknown } } | undefined) => property && (config.values[property.key] ?? property.schema.default);
		const workspace = getSessionWorkspaceProperties(config.schema);
		const isolation = readSessionIsolation(workspace.isolation, valueOf(workspace.isolation));
		const branch = valueOf(workspace.baseBranch);
		return { isolationMode: isolation === 'folder' ? 'workspace' : isolation, branch: typeof branch === 'string' ? branch : undefined };
	}

	/**
	 * A draft works in its workspace's folders as they are: a draft not yet sent, in a workspace whose folders changed, is
	 * replaced, as when the user adds or removes a folder, without moving focus. Changes are handled one at a time, each
	 * once any creation of a draft has settled, against the selection as it is then, so that the last one applies. Nothing
	 * changes for a session that started.
	 */
	private _handleSelectedWorkspaceFoldersChange(): Promise<void> {
		const previous = this._workspaceFoldersReconciliation;
		const reconciliation = (async () => {
			// A failed change, which its own caller reports, does not hold up the ones after it
			await previous?.catch(() => undefined);
			while (this._pendingWorkspaceCreation) {
				await this._pendingWorkspaceCreation.catch(() => undefined);
			}
			const folderUri = this._workspacePicker.selectedFolderUri;
			const session = this._session.get();
			// A workspace that can no longer be selected is not replaced by its former folder alone: the draft is not sent
			if (!folderUri || !session || isSessionCreated(session) || this._workspacePicker.isSelectedWorkspaceUnavailable || this._isCurrentWorkspaceSelection(folderUri)) {
				return;
			}
			const host = this._draftHost;
			if (host?.setRequestedTarget && !this.uriIdentityService.extUri.isEqual(host.requestedTarget?.get()?.folderUri, folderUri)) {
				host.setRequestedTarget({ ...host.requestedTarget?.get(), folderUri }, 'background');
			}
			const selectionId = this._workspacePicker.selectionId;
			// The replacement is created with the draft's agent and choices, such as its model, mode, isolation and, while it
			// starts in the same folder, base branch: only its folders change
			const draftOptions = this._getDraftOptions(session, folderUri);
			// In the background, as following another folder does: the edit does not bring the draft forward
			const result = await this._onWorkspaceSelected(folderUri, { providerId: session.providerId, sessionTypeId: session.sessionType }, true, draftOptions);
			const replacement = result?.created ? result.session : undefined;
			// Its replacement is the draft it created, while it is shown for the same selection: not one it fell back to, nor
			// another, such as one the user created meanwhile for another agent
			if (replacement && replacement !== session && replacement === this._session.get() && selectionId === this._workspacePicker.selectionId) {
				this._workspaceFoldersReplacements.set(session, replacement);
				// Choices the draft did not keep are told until a send
				if (this._draftsWithoutKeptChoices.delete(session)) {
					this._draftsWithoutKeptChoices.add(replacement);
				}
				// An agent that cannot work in the new folders is replaced by another, which has its own choices
				if (replacement.providerId === session.providerId && replacement.sessionType === session.sessionType) {
					this._checkCarriedChoices(replacement, { isolationMode: draftOptions.isolationMode, branch: draftOptions.branch });
				}
			}
		})();
		this._workspaceFoldersReconciliation = reconciliation;
		const clear = () => {
			if (this._workspaceFoldersReconciliation === reconciliation) {
				this._workspaceFoldersReconciliation = undefined;
			}
		};
		reconciliation.then(clear, clear);
		return reconciliation;
	}

	/**
	 * The draft to send: `session`, or the draft that replaced it in its workspace's folders as they are now, once any
	 * replacement settles, while the selection is the one it was sent for (`selectionId`). `undefined` for another
	 * selection, which the user picked after sending, or, with the user told, when no draft works in the folders: the
	 * input is kept.
	 */
	private async _reconcileDraftBeforeSend(session: ISession, selectionId: number): Promise<ISession | undefined> {
		for (; ;) {
			const { draft, pendingCheck } = await this._reconcileDraftBeforeSendOnce(session, selectionId);
			if (!pendingCheck) {
				return draft;
			}
			// A replacement is sent once it is checked to have kept the choices it was created with
			await pendingCheck;
		}
	}

	/** The draft to send as the folders and selection are now, or the check of the draft to send while it is checked. */
	private async _reconcileDraftBeforeSendOnce(session: ISession, selectionId: number): Promise<{ readonly draft?: ISession; readonly pendingCheck?: Promise<void> }> {
		while (this._workspaceFoldersReconciliation) {
			await this._workspaceFoldersReconciliation.catch(() => undefined);
		}
		// `session`, or a draft that replaced it as its workspace's folders changed
		const isSessionOrReplacement = (candidate: ISession) => {
			const seen = new Set<ISession>();
			for (let draft: ISession | undefined = session; draft && !seen.has(draft); draft = this._workspaceFoldersReplacements.get(draft)) {
				if (draft === candidate) {
					return true;
				}
				seen.add(draft);
			}
			return false;
		};
		const isSameSelection = () => this._workspacePicker.selectionId === selectionId;
		let current = this._session.get();
		if (current && isSameSelection() && isSessionOrReplacement(current) && !isSessionCreated(current) && !this._isDraftInSelectedWorkspaceFolders(current)) {
			await this._handleSelectedWorkspaceFoldersChange().catch(error => this.logService.error('Failed to replace the draft for its workspace\'s folders:', error));
			current = this._session.get();
		}
		// Another selection, or its draft: the user picked it after sending, which sends nothing
		if (!current || !isSameSelection() || !isSessionOrReplacement(current)) {
			return {};
		}
		const check = this._carriedChoicesCheck.value;
		if (!isSessionCreated(current) && check?.session === current) {
			return { pendingCheck: check.checked };
		}
		if (!isSessionCreated(current) && this._draftsWithoutKeptChoices.has(current)) {
			this._draftsWithoutKeptChoices.delete(current);
			this.notificationService.warn(localize('newChatWidget.draftChoicesNotKept', "Not all of this chat's settings could be kept when its workspace's folders changed. Check its agent, model and worktree settings, then send again."));
			return {};
		}
		if (isSessionCreated(current) ? current === session : this._isDraftInSelectedWorkspaceFolders(current)) {
			return { draft: current };
		}
		this.notificationService.warn(localize('newChatWidget.workspaceFoldersChanged', "The folders of this session's workspace changed. Check the workspace and send again."));
		return {};
	}

	/**
	 * The choices of a draft, to keep them in a draft that replaces it, as a saved draft is restored.
	 * @param folderUri The folder the draft that replaces it starts in, which keeps its base branch only when it is the
	 * draft's, as a branch is its repository's.
	 */
	private _getDraftOptions(session: ISession, folderUri?: URI): ICreateNewSessionOptions {
		const draftConfiguration = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId)?.getDraftSessionConfiguration?.(session.sessionId);
		const keepBranch = !folderUri || this.uriIdentityService.extUri.isEqual(session.workspace.get()?.folders[0]?.root, folderUri);
		const { branch: _branch, ...withoutBranch } = draftConfiguration ?? {};
		const configuration: ISessionDraftConfiguration | undefined = draftConfiguration && !keepBranch ? withoutBranch : draftConfiguration;
		return {
			providerId: session.providerId,
			sessionTypeId: session.sessionType,
			...(configuration ? { draftConfiguration: configuration } : {}),
			modelId: configuration?.modelId ?? session.modelId.get(),
			modeId: configuration?.mode ?? session.mode.get()?.id,
			permissionLevel: configuration?.permissionLevel,
			isolationMode: configuration?.isolationMode,
			branch: configuration?.branch,
		};
	}

	/** The agents a send compares, `undefined` when it does not compare them, as a key that changes with them. */
	private _getComparisonIntent(): string | undefined {
		const selection = this._comparisonSelection;
		return selection.enabled.get()
			? JSON.stringify({ attempts: selection.attempts.get(), judge: selection.judgeModelId.get(), synthesizer: selection.synthesizerModelId.get() })
			: undefined;
	}

	/** Whether the selection a send for `selectionId` is for is the same, but in another folder than `folderUri` now. */
	private _hasSelectionFollowedFrom(folderUri: URI | undefined, selectionId: number): boolean {
		return this._workspacePicker.selectionId === selectionId && !this.uriIdentityService.extUri.isEqual(this._workspacePicker.selectedFolderUri, folderUri);
	}

	/**
	 * Whether `session` is still what a send for `selectionId` goes to: the current draft, in its workspace's folders as
	 * they are, with the picker on the folder it validated.
	 */
	private _isCurrentSendTarget(session: ISession, selectionId: number, validatedFolderUri: URI | undefined): boolean {
		return this._session.get() === session && this._workspacePicker.selectionId === selectionId && !this._workspaceFoldersReconciliation
			&& this.uriIdentityService.extUri.isEqual(this._workspacePicker.selectedFolderUri, validatedFolderUri)
			&& (isSessionCreated(session) || this._isDraftInSelectedWorkspaceFolders(session));
	}

	/**
	 * Whether a draft works in its workspace's folders as the picker reads them now. A draft outside a workspace, with
	 * none selected, has nothing to compare.
	 */
	private _isDraftInSelectedWorkspaceFolders(session: ISession): boolean {
		if (this._workspacePicker.isSelectedWorkspaceUnavailable) {
			return false;
		}
		const folderUri = this._workspacePicker.selectedFolderUri;
		const workspace = session.workspace.get();
		if (!folderUri || !workspace || (!this._getDraftWorkspaceConfig(session.sessionId, workspace) && !this._workspacePicker.selectedWorkspaceConfig)) {
			return true;
		}
		return this.uriIdentityService.extUri.isEqual(workspace.folders[0]?.root, folderUri) && this._isSelectedWorkspaceConfig(session, folderUri);
	}

	/** The workspace configuration this composer requested its draft in, for a provider that does not record it. */
	private _requestedWorkspaceConfig: { readonly sessionId: string; readonly config: ISessionWorkspaceConfig | undefined } | undefined;

	/**
	 * The workspace configuration the draft `sessionId` of `workspace` is in: as it records it, or as this composer
	 * requested it, for a provider that does not record it.
	 */
	private _getDraftWorkspaceConfig(sessionId: string, workspace: ISessionWorkspace | undefined): ISessionWorkspaceConfig | undefined {
		const requested = this._requestedWorkspaceConfig;
		return workspace?.workspaceConfig ?? (requested && requested.sessionId === sessionId ? requested.config : undefined);
	}

	/**
	 * Whether the composer offers more folders for the session of its draft: once the draft says its agent works in them
	 * ({@link ISessionCapabilities.supportsChatFolders}). A provider that cannot drops the folders it is created with.
	 * `undefined` before there is a draft, which does not tell yet.
	 */
	private _supportsSessionFolders(reader: IReader): boolean | undefined {
		const session = this._session.read(reader);
		return session ? session.capabilities.read(reader).supportsChatFolders === true : undefined;
	}

	private _isCurrentWorkspaceSelection(folderUri: URI | undefined): boolean {
		const session = this._session.get();
		if (!folderUri || !session || isSessionCreated(session) || this._pendingWorkspaceCreation
			|| !this.uriIdentityService.extUri.isEqual(session.workspace.get()?.folders[0]?.root, folderUri)
			|| this._workspacePicker.selectedResolved?.providerId !== session.providerId
			|| !this._isSelectedWorkspaceConfig(session, folderUri)) {
			return false;
		}
		const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		const devContainerEnabled = !!provider && isAgentHostProvider(provider) && provider.isDevContainerEnabled?.(session.sessionId) === true;
		return devContainerEnabled === this.uriIdentityService.extUri.isEqual(this._preferredDevContainerFolderUri, folderUri);
	}

	/**
	 * Whether `folderUri` selects the workspace of the draft shown, not yet sent, in which only the folders the user added
	 * changed, as when the user adds or removes one.
	 */
	private _isFoldersChangeOfCurrentDraft(folderUri: URI | undefined): boolean {
		const session = this._session.get();
		return !!folderUri && !!session && !isSessionCreated(session)
			&& this.uriIdentityService.extUri.isEqual(session.workspace.get()?.folders[0]?.root, folderUri)
			&& this._workspacePicker.selectedResolved?.providerId === session.providerId
			&& this._isSelectedWorkspaceConfig(session, folderUri, false)
			&& !this._isSelectedWorkspaceConfig(session, folderUri);
	}

	/**
	 * Whether a draft is in the workspace configuration the picker selects for `folderUri`, as it was configured (the same
	 * file with the same folders, or none), and works in the folders the user added. Not in all the configured folders,
	 * which a provider may reduce to the first.
	 * @param withAddedFolders Whether the draft must also work in the folders the user added.
	 */
	private _isSelectedWorkspaceConfig(session: ISession, folderUri: URI, withAddedFolders = true): boolean {
		const extUri = this.uriIdentityService.extUri;
		const config = getSessionWorkspaceFor(this._workspacePicker, this.uriIdentityService, folderUri).workspaceConfig;
		const workspace = session.workspace.get();
		const draftConfig = this._getDraftWorkspaceConfig(session.sessionId, workspace);
		const sameConfig = !draftConfig || !config
			? !draftConfig && !config
			: extUri.isEqual(draftConfig.uri, config.uri)
			&& draftConfig.folders.length === config.folders.length
			&& draftConfig.folders.every((folder, index) => extUri.isEqual(folder, config.folders[index]));
		if (!sameConfig || !withAddedFolders) {
			return sameConfig;
		}
		// The folders the user added: those the draft works in besides its configured ones
		const configuredFolders = draftConfig?.folders ?? [folderUri];
		const draftAdded = (workspace?.folders ?? []).map(folder => folder.root).filter(root => !configuredFolders.some(folder => extUri.isEqual(folder, root)));
		const added = this._workspacePicker.addedSessionFolderUris;
		return draftAdded.length === added.length
			&& added.every(folder => draftAdded.some(root => extUri.isEqual(root, folder)));
	}

	/**
	 * Handles a workspace selection from the workspace picker and creates a
	 * new session for it. Workspace trust (when required) is requested by
	 * {@link ISessionsService.openNewSession} itself — a single gate shared
	 * by every path that creates a concrete session for a folder.
	 *
	 * @param draftOptions The choices of a draft this one replaces in the same workspace, such as its model and isolation.
	 */
	private async _onWorkspaceSelected(folderUri: URI | undefined, userPick?: IPreferredSessionType, background?: boolean, draftOptions?: ICreateNewSessionOptions): Promise<IOpenNewSessionResult | undefined> {
		this._workspaceSelectionCleared = !folderUri && this._workspaceOptOutEnabled.get();
		const workspaceOptOutTarget = this._workspaceSelectionCleared ? this._workspaceOptOutTarget.get() : undefined;
		// Cancel any in-flight upgrade for a previous selection.
		this._pendingPreferredUpgrade.clear();
		if (!folderUri || !this._preferredDevContainerFolderUri || !this.uriIdentityService.extUri.isEqual(this._preferredDevContainerFolderUri, folderUri)) {
			this._preferredDevContainerFolderUri = undefined;
		}
		const currentFolderUri = this._session.get()?.workspace.get()?.folders[0]?.root;
		const refreshingPromptOptions = !!currentFolderUri
			&& (!folderUri || !this.uriIdentityService.extUri.isEqual(currentFolderUri, folderUri))
			&& this._newChatInput.preparePromptOptionsRefresh();

		if (!folderUri) {
			this._noWorkspaceRestore.clear();
			this._newSessionCreation.clear();
			if (workspaceOptOutTarget) {
				if (!this.selectNoWorkspace(workspaceOptOutTarget, { userSelection: false, preserveNavigation: true })) {
					if (this._detached) {
						this._draftSlot.discardNewSession();
					} else {
						this.sessionsService.unsetNewSession();
					}
					this.notificationService.error(localize('newSession.workspaceOptOutFailed', "Unable to start a chat without a workspace. Choose a workspace to continue."));
				}
				return;
			}
			if (this._detached) {
				this._draftSlot.discardNewSession();
			} else {
				this.sessionsService.unsetNewSession();
			}
			if (!this._workspaceOptOutEnabled.get()) {
				void this._restoreNoWorkspaceDraft();
			}
			return;
		}

		if (this._store.isDisposed) {
			return;
		}

		const result = await this._createNewSession(folderUri, userPick, undefined, background, draftOptions);
		if (refreshingPromptOptions && !result.session) {
			this._newChatInput.showPromptOptions(undefined);
		}
		if (result.trustDeclined) {
			// Don't leave the picker showing the declined folder as selected.
			this._workspacePicker.removeFromRecents(folderUri);
		}
		return result;
	}

	private async _refreshPromptOptions(): Promise<void> {
		try {
			await this._newChatInput.refreshPromptOptions();
		} catch (error) {
			this.logService.error('Failed to refresh new-session prompt options:', error);
			this._newChatInput.showPromptOptions(undefined);
		}
	}

	get chatWidget(): IChatWidget | undefined {
		return this._newChatInput.widget;
	}

	prefillInput(text: string): void {
		this._newChatInput.prefillInput(text);
	}

	setHostVisible(visible: boolean): void {
		this._aquariumToggle?.setHostVisible(visible);
		// Another composer can consume the shared draft while this host is hidden.
		if (visible && this._detached && !this._session.get() && !this._newSessionCreation.value) {
			this._seedWorkspaceDraft();
		}
	}

	sendQuery(text: string): Promise<boolean> {
		return this._newChatInput.sendQuery(text);
	}

	submitInput(): Promise<boolean> {
		if (!this._session.get()) {
			this._workspacePicker.showPicker();
			return Promise.resolve(false);
		}
		return this._newChatInput.submit();
	}

	attach(uris: URI[]): void {
		this._newChatInput.attach(uris);
	}

	private _canApplyWorkspaceDefault(): boolean {
		const session = this._session.get();
		return !session || session.sessionId === this._createdSessionId;
	}

	async applyDraft(draft: IAgentsWindowDraft, folderUri: URI | undefined, options: ISelectWorkspaceOptions, token: CancellationToken): Promise<WorkspaceSelectionResult> {
		if (!this._newChatInput.isInputReady) {
			return 'notReady';
		}
		if (token.isCancellationRequested || this._newChatInput.hasInput || this._feedbackItems.get().length > 0) {
			return 'preserved';
		}
		const input = reviveChatDraft(draft);
		const store = new DisposableStore();
		const cancellation = new CancellationTokenSource(token);
		store.add(toDisposable(() => cancellation.dispose(true)));
		store.add(this._newChatInput.onDidChangeInput(() => {
			if (this._newChatInput.hasInput) {
				cancellation.cancel();
			}
		}));
		try {
			if (folderUri) {
				this._reconcileWorkspaceEnvironment(options);
				const result = await this._createNewSession(folderUri, this._newChatInput.sessionTypePicker.getUserPickedSessionType(), {
					token: cancellation.token, providerId: options.providerId, preferDevContainer: options.preferDevContainer,
				});
				if (cancellation.token.isCancellationRequested || this._store.isDisposed || this._newChatInput.hasInput || result.trustDeclined) {
					return 'preserved';
				}
				if (!result.session) {
					return 'notReady';
				}
				this._workspacePicker.setSelectedWorkspace(folderUri, {
					fireEvent: false,
					providerId: result.session.providerId,
					preferDevContainer: options.preferDevContainer,
					origin: options.selectionOrigin,
				});
			}
			if (cancellation.token.isCancellationRequested || this._store.isDisposed) {
				return 'preserved';
			}
			return this._newChatInput.applyDraft(input) ? 'applied' : 'preserved';
		} finally {
			store.dispose();
		}
	}

	/** The environment that runs a provider's sessions, also before the Environment picker lists it. */
	private _getProviderEnvironment(providerId: string): ISessionCreationEnvironment | undefined {
		const environment = this._environments.get().find(environment => environment.kind !== 'container' && environment.providerIds.includes(providerId));
		if (environment) {
			return environment;
		}
		const provider = this.sessionsProvidersService.getProvider(providerId);
		return provider && getRemoteSessionCreationEnvironment(provider);
	}

	/** Starts in the environment of a provider's sessions, as choosing it in the Environment picker does. */
	selectEnvironment(providerId: string): WorkspaceSelectionResult {
		const environment = this._environment.get() && this._getProviderEnvironment(providerId);
		if (!environment) {
			return 'notReady';
		}
		this._selectEnvironment(environment).catch(onUnexpectedError);
		return 'applied';
	}

	private _reconcileWorkspaceEnvironment(options: ISelectWorkspaceOptions): void {
		const providerId = options.providerId;
		if (!providerId || !this._environment.get()) {
			return;
		}
		const environment = this._getProviderEnvironment(providerId);
		if (environment) {
			this._pickedEnvironment.set(options.preferDevContainer
				? { ...environment, id: `container:${environment.id}`, kind: 'container', label: getFolderDevContainerEnvironmentLabel(), icon: Codicon.remote }
				: environment, undefined);
		}
	}

	/** Changes with each workspace selection, from any source. */
	getWorkspaceSelectionId(): number {
		return this._workspacePicker.selectionRevision;
	}

	selectWorkspace(folderUri: URI, options?: ISelectWorkspaceOptions): WorkspaceSelectionResult {
		// A selection made since, and one whose session is still being created, are kept
		if (options?.expectedSelectionId !== undefined && (this._newSessionCreation.value || this._workspacePicker.selectionRevision !== options.expectedSelectionId)) {
			return 'notReady';
		}
		const blocked = options?.isDefault ? this._getWorkspaceDefaultBlocker() : undefined;
		if (blocked) {
			return blocked;
		}
		if (options) {
			this._reconcileWorkspaceEnvironment(options);
		}
		this._preferredDevContainerFolderUri = options?.preferDevContainer ? folderUri : undefined;
		this._workspacePicker.setSelectedWorkspace(folderUri, {
			providerId: options?.providerId,
			preferDevContainer: options?.preferDevContainer,
			origin: options?.selectionOrigin,
			...(options?.workspaceConfig ? { sessionWorkspaceUri: options.workspaceConfig.uri } : undefined),
			...(options?.folders ? { sessionFolders: options.folders } : undefined),
		});
		const selection = this._workspacePicker.selectionSnapshot;
		return selection.state === 'selected' && this.uriIdentityService.extUri.isEqual(selection.folderUri, folderUri) ? 'applied' : 'notReady';
	}

	/** Starts without a workspace for the window opening intent, acknowledging application or preservation of an existing choice. */
	applyNoWorkspace(options?: ISelectNoWorkspaceOptions): WorkspaceSelectionResult {
		const blocked = options?.isDefault ? this._getWorkspaceDefaultBlocker() : undefined;
		if (blocked) {
			return blocked;
		}
		// Without a quick chat, for example while the environment has no compatible target yet, the previous draft is still the session.
		const session = this.selectNoWorkspace(undefined, options);
		return session && this._workspacePicker.selectionSnapshot.state === 'noWorkspace' ? 'applied' : 'notReady';
	}

	/** Why an inferred default must not replace the current workspace choice, if it must not. */
	private _getWorkspaceDefaultBlocker(): WorkspaceSelectionResult | undefined {
		if (this._newSessionCreation.value) {
			return 'notReady';
		}
		const selection = this._workspacePicker.selectionSnapshot;
		if (!this._newChatInput.canApplyWorkspaceDefault
			|| (selection.state === 'noWorkspace' && !this._workspacePicker.isNoWorkspaceAutomaticFallback?.())
			|| selection.origin === WorkspaceSelectionOrigin.User
			|| selection.origin === WorkspaceSelectionOrigin.WindowOpen
			|| selection.origin === WorkspaceSelectionOrigin.RestoredDraft
			|| selection.origin === WorkspaceSelectionOrigin.SessionSync
			|| selection.origin === WorkspaceSelectionOrigin.Programmatic) {
			return 'preserved';
		}
		return undefined;
	}
}

function isAutomaticWorkspacePreselectionOrigin(origin: WorkspaceSelectionOrigin | undefined): boolean {
	switch (origin) {
		case WorkspaceSelectionOrigin.CheckedWorkspace:
		case WorkspaceSelectionOrigin.AgentsRecent:
		case WorkspaceSelectionOrigin.VSCodeWorkspace:
		case WorkspaceSelectionOrigin.VSCodeRecent:
		case WorkspaceSelectionOrigin.ExistingSessions:
		case WorkspaceSelectionOrigin.WindowContext:
			return true;
		default:
			return false;
	}
}

// #endregion
