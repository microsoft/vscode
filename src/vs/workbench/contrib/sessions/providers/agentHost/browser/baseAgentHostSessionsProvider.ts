/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, Limiter, raceCancellation, raceCancellationError, RunOnceScheduler } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { arrayEquals, structuralEquals } from '../../../../../../base/common/equals.js';
import { CancellationError, getErrorMessage } from '../../../../../../base/common/errors.js';
import { Emitter, Event, PauseableEmitter, Relay } from '../../../../../../base/common/event.js';
import { IMarkdownString, MarkdownString, markdownStringEqual } from '../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, IReference, MutableDisposable, ReferenceCollection, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { CounterSet, mapsStrictEqualIgnoreOrder, ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { deepClone, equals } from '../../../../../../base/common/objects.js';
import { constObservable, derived, derivedOpts, IObservable, IReader, IReaderWithStore, ISettableObservable, ITransaction, mapObservableArrayCached, observableFromEvent, observableSignal, observableSignalFromEvent, observableValueOpts, recomputeInitiallyAndOnChange, runOnChange, subtransaction, transaction, waitForState, autorun, observableValue } from '../../../../../../base/common/observable.js';
import { basename, dirname, extUri, extUriIgnorePathCase, getComparisonKey, isEqual, isEqualOrParent, joinPath, relativePath } from '../../../../../../base/common/resources.js';
import { themeColorFromId, ThemeIcon } from '../../../../../../base/common/themables.js';
import { isObject } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { findDevContainerSample } from '../../../../../../platform/agentHost/common/devContainerSamples.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { chatUriFormatOf } from '../../../../../../platform/agentHost/common/agentHostChatMinting.js';
import { newAgentHostChatUri, newAgentHostSessionUri } from '../../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { getAgentHostChatId } from '../../../../../../platform/agentHost/common/agentHostChatIdentity.js';
import { getWorkingDirectoryScopeId } from '../../../../../../platform/agentHost/common/agentHostWorkingDirectories.js';
import { agentModelConfigurationReportKey } from '../../../../../../platform/agentHost/common/agentModelConfiguration.js';
import { isAgentHostScheduledChatOrigin } from '../../../../../../platform/agentHost/common/meta/agentHostAutomationsMeta.js';
import { isNativeAgentHost } from '../../../../../../platform/agentHost/common/meta/agentHostSessionUrisMeta.js';
import { branchCreationSourcesRequestMeta } from '../../../../../../platform/agentHost/common/meta/branchCreationSources.js';
import { getSessionAnnotationsResource } from '../../../../../../platform/agentHost/common/agentHostProtocolTransition.js';
import { localize } from '../../../../../../nls.js';
import { AgentSession, type AgentProvider, AuthenticateParams, AuthenticateResult, CODEX_AGENT_PROVIDER_ID, type IAgentCreateChatWorkspace, type IAgentPluginInstallation, type IAgentSessionChatMetadata, IAgentSessionMetadata, protectedResourcesRequireGitHubCopilotSignIn, type IAgentCreateChatRequestOptions } from '../../../../../../platform/agentHost/common/agent.js';
import { AgentMergeSessionOverrides, AgentMergeSessionState, readAgentMergeFolderState, readAgentMergeFolderStates } from '../../../../../../platform/agentHost/common/agentMerge.js';
import { readAgentSdkSetupInfos } from '../../../../../../platform/agentHost/common/agentSdkSetup.js';
import { AgentHostPrewarmSessionsSettingId, type IAgentCanvasInfo, IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { readSessionArtifacts } from '../../../../../../platform/agentHost/common/sessionArtifacts.js';
import { AgentHostSessionSearch, supportsAgentHostSessionSearch } from '../../../../../../platform/agentHost/common/agentHostSessionSearch.js';
import { focusSessionSearchExcerpt } from '../../../common/sessionSearch.js';
import { fromAgentHostUri, identityAgentHostResourceUriMapper, type AgentHostUriMapper, type IAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import type { IAgentHostManagedWorktree } from '../../../../../../platform/agentHost/common/agentHostWorktreeCleanup.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { isCopilotAgentHostProvider } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import type { RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AgentHostTransportFailureReason } from '../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { supportsAgentHostArtifactRemoval, supportsAgentHostCreateBranch, supportsAgentHostCreateChatWorkspace, supportsAgentHostPullRequestCheckout } from '../../../../../../platform/agentHost/common/agentHostExtensionProtocol.js';
import { supportsAgentHostSessionImport } from '../../../../../../platform/agentHost/common/meta/agentHostSessionImportMeta.js';
import { supportsAgentHostSessionMove } from '../../../../../../platform/agentHost/common/meta/agentHostSessionMoveMeta.js';
import { supportsAgentHostWorktreeDiskUsage } from '../../../../../../platform/agentHost/common/meta/agentHostWorktreeDiskUsageMeta.js';
import { supportsAgentHostManagedWorktrees, supportsAgentHostWorktreeCleanup, supportsForceWorktreeCleanup, supportsPrepareSessionWorktreeCleanup } from '../../../../../../platform/agentHost/common/meta/agentHostWorktreeCleanupMeta.js';
import { getCustomizationDisabledReason, isCustomizationEnabled } from '../../../../../../platform/agentHost/common/customizationEnablement.js';
import { readCodexAccountInfo } from '../../../../../../platform/agentHost/common/codexAccount.js';
import { branchChangesetLabel, buildBranchChangesetUri, buildFolderChangesetOwnerUri, buildUncommittedChangeset, ChangesetKind } from '../../../../../../platform/agentHost/common/changesetUri.js';
import { buildOpenSessionLinkForChat } from '../../../../../../platform/agentHost/common/openSessionLink.js';
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../../../platform/github/common/githubUrls.js';
import { agentHostAgentPickerStorageKey, getEffectiveAgents, resolveAgentHostAgent } from '../../../../../../platform/agentHost/common/customAgents.js';
import { getAgentHostAgentPickerState } from './agentHostAgentSelection.js';
import { getSessionPullRequestUrl, KNOWN_MODE_VALUES, omitAutomationSessionTemplateConfigValues, SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { parseUpstreamBranchName } from '../../../../../../platform/agentHost/common/agentHostGitService.js';
import { isGitObjectId } from '../../../../../../platform/git/common/gitObjectId.js';
import { filterSessionConfigValues, getChatConfigChain, getChatConfigWriteTarget, getEffectiveSessionApprovalValue, hasChatConfigProperties, isChatConfigProperty, mergeChatConfigChain, getSessionApprovalProperty, getSessionWorkspaceProperties, isSessionConfigWritable, readSessionApprovalLevel, readSessionIsolation, validateChatConfigWrite, validateSessionConfigWrite, writeSessionIsolation } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { ChatAgentFilesLocationsSettingId, ChatAgentSkillsLocationsSettingId, ChatHookFilesLocationsSettingId, getChatSensitiveEditLocations, mergeChatSensitiveEditLocations, readChatSensitiveEditLocations, type IChatSensitiveEditLocation } from '../../../../../../platform/chat/common/chatSettings.js';
import { applyLegacyAutomationSessionConfig } from '../../../../../../platform/agentHost/common/automationConfig.js';
import { migrateLegacyAutopilotConfig } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import { ChatProvidersConfigKey, ChatProvidersSettingId, toAgentHostChatHarness } from '../../../../../../platform/agentHost/common/agentHostChatProviders.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { readAgentDevContainerWorktreeMetadata, withAgentDevContainerWorktreeMetadata, type IAgentDevContainerWorktreeMetadata } from '../../../../../../platform/agentHost/common/meta/agentDevContainerWorktreeMeta.js';
import { readAgentMessageDelegationMeta } from '../../../../../../platform/agentHost/common/meta/agentMessageDelegationMeta.js';
import { readAgentCustomizationMeta } from '../../../../../../platform/agentHost/common/meta/agentCustomizationMeta.js';
import { getAgentModelPolicyError, IAgentModelPreferences, resolveAgentModelPreference, resolveAgentModelPreferences, resolveAgentReasoningEffort } from '../../../../chat/common/promptSyntax/languageProviders/promptModelResolver.js';
import { readAgentHeadBranchPullRequest, toAgentHeadBranchPullRequestMeta } from '../../../../../../platform/agentHost/common/meta/agentSessionGitHubReferences.js';
import { readRemoteSessionOrigin, withRemoteSessionOrigin, type IRemoteSessionOrigin } from '../../../../../../platform/agentHost/common/meta/agentRemoteSessionMeta.js';
import { getLegacySessionInitiator, readSessionInitiator, withSessionInitiator, SESSION_INITIATOR_METADATA_KEY } from '../../../../../../platform/agentHost/common/meta/agentSessionInitiatorMeta.js';
import type { Implementation } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { getSessionApplication } from '../../../../../services/sessions/common/sessionApplication.js';
import { readSessionSandboxPolicy, type ISessionSandboxPolicy } from '../../../../../../platform/agentHost/common/meta/agentSandboxPolicyMeta.js';
import { readChatSandboxState, readChatSandboxStates, readSessionSandboxState, type ISessionSandboxState } from '../../../../../../platform/agentHost/common/meta/agentSandboxStateMeta.js';
import type { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ResolveSessionConfigResult, type SessionConfigPropertySchema, type SessionConfigSchema, type SessionConfigValueItem } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { AgentCustomization, ChangesSummary, type ChatConfigState, ChatInteractivity as ProtocolChatInteractivity, ChatOriginKind as ProtocolChatOriginKind, type CanvasState, type ChatOrigin, type ClientPluginCustomization, Customization, CustomizationEnablementKind, CustomizationLoadStatus, CustomizationType, type CustomizationEnablement, McpServerStatus, type Message, MessageKind, ModelSelection, type PluginCustomization, type ProtectedResourceMetadata, SessionStatus as ProtocolSessionStatus, RootConfigState, RootState, SearchLifecycleStatus, SearchResultKind, type SessionActiveClient, SessionState, SessionSummary, type Changeset } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { SessionOriginKind, type SessionOrigin } from '../../../../../../platform/agentHost/common/state/protocol/channels-session/state.js';
import { isActionKnownToVersion } from '../../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { ActionType, isChatAction, isSessionAction, NotificationType, type SessionSummaryChanges } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { AHP_SESSION_NOT_FOUND, AhpErrorCodes, ClientProtocolError, JsonRpcErrorCodes, ProtocolError } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { AgentCapabilities, AgentInfo, buildChatUri, buildSubagentChatUri, DEFAULT_CHAT_ID, getSessionChatResource, getSessionRelatedPullRequestUrls, isChatInSessionReadAggregate, isSessionChatArchived, isSessionStatusArchived, isSessionStatusRead, readSessionCreationReference, readSessionEhcliAdoptable, readFolderGitHubState, readFolderScopeGitState, readSessionExternal, parseSessionGitHubData, readSessionGitHubData, readSessionGitState, readWorkingDirectoryKey, readWorkingDirectoryKeys, readWorkingDirectoryScopeId, readWorkingDirectoryScopeIds, withMigratedSessionGitHubState, withSessionGitHubData, readSessionMultiRootMetadata, readSessionScratchFolders, readSessionSourceControlState, readSessionWorkspaceless, ROOT_STATE_URI, SESSION_META_MULTI_ROOT_KEY, SessionMeta, SessionSourceControlOutcome, StateComponents, withSessionCreationReference, withSessionExternal, withSessionMultiRootMetadata, withSessionStatusFlag, withSessionWorkspaceless, withWorkingDirectoryKey, withWorkingDirectoryScopeId, type ChatState, type ChatSummary, type ISessionCreationReference as IProtocolSessionCreationReference, type ISessionGitHubState, type ISessionGitState, type ISessionMultiRootMetadata } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { AgentSandboxEnabledSettingValue, AgentSandboxSettingId, normalizeAgentSandboxEnabledValue } from '../../../../../../platform/sandbox/common/settings.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { AgentHostDownloadProgress } from '../../../../chat/browser/agentSessions/agentHost/agentHostDownloadProgress.js';
import { composeSessionActiveClient, IAgentCustomizationScope, IAgentHostActiveClientService } from '../../../../chat/browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { IAgentHostMcpAppToolsService } from '../../../../chat/browser/agentSessions/agentHost/agentHostMcpAppToolsService.js';
import type { IAgentHostSessionCreation } from '../../../../chat/browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { getAgentHostEffectiveChatConfig, hostAppliesSessionConfigToDefaultChat, hostPublishesCompleteChatConfig } from '../../../../chat/browser/agentSessions/agentHost/applyAgentHostSessionConfig.js';
import { AgentHostBackgroundShellOutputs } from '../../../../chat/browser/agentSessions/agentHost/agentHostBackgroundShells.js';
import { IChatWidgetService } from '../../../../chat/browser/chat.js';
import { AgentHostCanvas, getAgentHostCanvasDefinitionsChangedEvent } from '../../../../canvases/common/agentHostCanvas.js';
import { openCanvasWithExtensionConsent } from '../../../../canvases/common/agentHostCanvasConsent.js';
import type { ICanvasOpenOptions } from '../../../../../common/canvasReference.js';
import { ChatMode } from '../../../../chat/common/chatModes.js';
import { IChatSendRequestOptions, IChatService, type IChatModelReference } from '../../../../chat/common/chatService/chatService.js';
import type { IChatResponseModel } from '../../../../chat/common/model/chatModel.js';
import { IChatSessionsService } from '../../../../chat/common/chatSessionsService.js';
import { assertAutomationSessionTemplate, IAutomationSessionTemplate } from '../../../../chat/common/automations/automation.js';
import { fromAgentHostFileUri, getAgentHostCustomizationUri } from '../../../../chat/common/agentHostSessionCustomizations.js';
import { AutomationModelConfiguration } from '../../../browser/automationModelConfiguration.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatPermissionLevel, getChatPermissionLevelFromDefaultConfiguration, isChatPermissionLevel, type IChatDefaultConfiguration } from '../../../../chat/common/constants.js';
import { AgentHostSandboxConfigKey } from '../../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { getAgentHostApprovalDefault, getChatDefaultConfiguration, isAutoApprovePolicyRestricted, normalizeAgentHostApprovalConfig, normalizeSessionConfigValue } from '../../../../chat/common/agentHostConfigPolicy.js';
import { AgentHostSandboxSource } from '../../../../../services/agentHost/common/agentHostSandboxSource.js';
import { ILanguageModelsService } from '../../../../chat/common/languageModels.js';
import { getRegisteredLanguageModels, getVisibleLanguageModelsForTarget, resolveConfiguredModel, resolveModelIdentifier, resolveModelIdentifierFromLanguageModels } from '../../../../chat/common/modelSelection.js';
import { canInitializeCodexWithoutGitHub } from '../../../../../services/agentHost/browser/codexAccountService.js';
import { buildMutableConfigSchema, IAgentHostMcpServer, IAgentHostSessionsProvider, IAgentMergeClientState, resolvedConfigsEqual, setSessionMcpServerEnabled } from '../../../common/agentHostSessionsProvider.js';
import { agentHostSessionWorkspaceKey, buildAgentHostChatWorkspaceWithScratchFolders, type IFolderGitHubInfoResolver, withoutScratchFolders } from '../../../common/agentHostSessionWorkspace.js';
import { USE_WORKTREE_SETTING, isSessionConfigComplete } from '../../../common/sessionConfig.js';
import { linkKey } from '../../../common/sessionLinks.js';
import { BRANCH_CHANGES_CHANGESET_ID, ChatInteractivity, ChatModelSource, ChatOriginKind, DEFAULT_CHAT_CAPABILITIES, effectiveChatInteractivity, getGitHubPullRequestRefs, getHighestPriorityPullRequestIcon, getNestedChatDefaultChangesetId, getSessionOwnedGitHubPullRequestRefs, IChat, IChatCapabilities, IGitHubInfo, IGitHubIssueRef, IGitHubPullRequestRef, isActiveSessionStatus, ISession, ISessionAgentRef, ISessionApplication, ISessionEnvironment, ISessionArtifact, ISessionCanvas, ISessionCanvasDefinition, ISessionCapabilities, ISessionChangesSummary, ISessionChatCustomization, ISessionChangeset, ISessionCreationReference, ISessionFileChange, ISessionFolder, ISessionPreparationProgress, ISessionTurnFileChange, ISessionType, ISessionWorkspace, ISessionWorkspaceBrowseAction, ISideChatSelection, SessionArtifactKind, sessionFileChangesEqual, sessionWorkspaceEqual, SessionRemoteConnectionFailureReason, SessionRemoteConnectionStatus, SessionStatus, SessionTypeAuthRequirement, toSessionId, UNCOMMITTED_CHANGES_CHANGESET_ID, type SessionCanvasDefinitionSnapshot } from '../../../../../services/sessions/common/session.js';
import { dedupeLinks, partitionSessionArtifacts, type IRecordedGitHubReference } from './agentHostSessionArtifacts.js';
import { AgentHostArtifactIntegrations, mapArtifactModelChats } from './agentHostArtifactIntegrations.js';
import { AgentHostOperationSignIn } from '../../../../chat/browser/agentSessions/agentHost/agentHostOperationSignIn.js';
import { GitHubPullRequestArtifactWorkspaceConfiguration } from './githubPullRequestArtifactWorkspaceConfiguration.js';
import { gitHubPullRequestMarkReadyIgnoredChecksSetting } from '../../../../../../platform/agentHost/common/githubPullRequestArtifact.js';
import { IArtifactModel } from '../../../../../../platform/artifactIntegrations/common/artifactIntegration.js';
import { IFocusedSessionHostService, ISessionHostService, SessionHostKind } from '../../../../../services/sessions/browser/sessionHost.js';
import { ISessionsRecentWorkspacesService } from '../../../browser/sessionsRecentWorkspacesService.js';
import { SessionsListingScopeFilter } from '../../../browser/sessionScope.js';
import { IAutomationSessionConfiguration, IChatMovedEvent, ISessionChatMoveDestination, SessionMoveRefusedError, IDeleteChatOptions, type IFolderBranchInfo, type INestedChatFolderInfo, type INestedChatWorkspace, type INestedChatWorkspaceSupport, NestedChatWorkspaceError, type IForkChatOptions, ISendRequestOptions, ISessionChangeEvent, ISessionChangesetOperationInvokedEvent, ISessionsListingScope, ISessionConfigurationSnapshot, ISessionDraftConfiguration, ISessionModelPickerOptions, ISessionModelsSnapshot, ISessionPermissionOption, type ISessionReplacedEvent, ISessionsProviderCreateSessionOptions, type ISessionsProviderCanvasDraft, type ISessionSearchResult, type ISessionsProviderSearch, ISessionWorktreeConfiguration, ICreateNewChatOptions, IHarnessPresentation, type SessionResourceResolveReason } from '../../../common/sessionsProvider.js';
import type { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { LEGACY_MIGRATION_OPEN_TIMEOUT_MS, LEGACY_MIGRATION_RESTORE_TIMEOUT_MS, reportLegacyMigrationOpen } from '../../../../chat/browser/agentSessions/agentHost/agentHostLegacyMigration.js';
import { AgentHostChatMoveTracker } from '../../../../chat/browser/agentSessions/agentHost/agentHostChatMoveTracker.js';
import type { AgentChatMoveDestination } from '../../../../../../platform/agentHost/common/agentHostChatMove.js';
import { toChatMoveError } from './agentHostChatMoveErrors.js';
import { IGitHubService } from '../../../browser/github/githubService.js';
import { computePullRequestRefPresentation } from '../../../browser/github/pullRequestIconStatus.js';
import { IPullRequestIconCache } from '../../../browser/github/pullRequestIconCache.js';
import { computePullRequestIcon, GitHubPullRequestState } from '../../../common/github/types.js';
import { getSessionRecordedPullRequests } from '../../../common/github/sessionGitHubReferences.js';
import { mapProtocolStatus } from './agentHostDiffs.js';
import { createActiveSessionSubscriptionObs, createChangesets, createChatChangesets, createChatCurrentTurnChangesObservable, type IAgentHostChangeset, type IAgentHostCurrentTurnChanges } from './agentHostSessionChangesets.js';
import { isDefaultFolderIndex } from '../../../common/sessionFolders.js';
import { getRepositoryScope, getSessionWorkingDirectories, readSessionWorkspaceConfig, recordsSessionFolderScopes, withSessionFolderState, withSessionWorkspaceConfig } from './agentHostSessionFolders.js';
import { createSessionOutputObs, ISessionOutputObs } from './agentHostSessionFiles.js';
import { AgentHostSessionSandbox } from './agentHostSessionSandbox.js';
import { getAgentHostSessionPermissionConfig, getAgentHostSessionPermissionId, getAgentHostSessionPermissionOptions } from './agentHostSessionPermissions.js';
import type { IChatBackgroundShell } from '../../../../../common/chatBackgroundShell.js';
import { IChatSessionFileChange, IChatSessionFileChange2 } from '../../../../../common/chatSessionFileChange.js';

const STORAGE_KEY_REMEMBERED_SESSION_CONFIG_VALUES = 'sessions.agentHost.sessionConfigPicker.selectedValues';
const STORAGE_KEY_REMEMBERED_WORKSPACE_ISOLATIONS = 'sessions.agentHost.sessionConfigPicker.workspaceIsolations';
const UNSAFE_SESSION_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SESSION_CHANGE_NOTIFICATION_DEBOUNCE_MS = 50;

/**
 * Session config properties derived from settings (see `_derivedNewSessionConfig`),
 * with the value that clears them on the agent host.
 */
const SETTINGS_DERIVED_SESSION_CONFIG_CLEARED_VALUES: Readonly<Record<string, unknown>> = {
	[SessionConfigKey.WorktreeBranchPrefix]: '',
	[SessionConfigKey.WorktreeIncludeFiles]: [],
	[SessionConfigKey.WorktreeSymlinkFolders]: [],
	[SessionConfigKey.SensitiveEditLocations]: [],
};

function mergeSessionChangeEvents(events: readonly ISessionChangeEvent[]): ISessionChangeEvent {
	const changes = new Map<string, { added?: ISession; removed?: ISession; changed?: ISession }>();
	for (const event of events) {
		for (const session of event.added) {
			changes.set(session.sessionId, { removed: changes.get(session.sessionId)?.removed, added: session });
		}
		for (const session of event.removed) {
			changes.set(session.sessionId, { removed: session });
		}
		for (const session of event.changed) {
			const change = changes.get(session.sessionId);
			if (change?.removed && !change.added) {
				continue;
			}
			if (change?.added) {
				change.added = session;
			} else {
				changes.set(session.sessionId, { changed: session });
			}
		}
	}

	const added: ISession[] = [];
	const removed: ISession[] = [];
	const changed: ISession[] = [];
	for (const change of changes.values()) {
		if (change.added) {
			added.push(change.added);
		}
		if (change.removed) {
			removed.push(change.removed);
		}
		if (change.changed) {
			changed.push(change.changed);
		}
	}
	return {
		added,
		removed,
		changed,
	};
}

function debounceSessionChangeEvents(notifications: Event<ISessionChangeEvent>, immediate: Event<ISessionChangeEvent>, disposable: DisposableStore): Event<ISessionChangeEvent> {
	const event: Event<ISessionChangeEvent> = (listener, thisArgs) => {
		const store = new DisposableStore();
		let pending: ISessionChangeEvent[] | undefined;
		store.add(toDisposable(() => {
			pending?.splice(0);
			pending = undefined;
		}));

		const takePending = (event?: ISessionChangeEvent): ISessionChangeEvent | undefined => {
			if (!pending?.length) {
				pending = undefined;
				return event;
			}
			const events = pending?.splice(0) ?? [];
			pending = undefined;
			if (event) {
				events.push(event);
			}
			return mergeSessionChangeEvents(events);
		};
		const debounced = Event.debounce<ISessionChangeEvent, ISessionChangeEvent[]>(notifications, (events, event) => {
			pending = events ?? [];
			pending.push(event);
			return pending;
		}, SESSION_CHANGE_NOTIFICATION_DEBOUNCE_MS, false, false, undefined, store);
		const onDebounced = Event.filter<ISessionChangeEvent, undefined>(
			Event.map(debounced, () => takePending(), store),
			(event): event is ISessionChangeEvent => event !== undefined,
			store,
		);
		store.add(Event.any(onDebounced, Event.map(immediate, event => takePending(event) ?? event, store))(listener, thisArgs));
		return store;
	};
	return Event.map(event, event => event, disposable);
}

/** Cancels its token when replaced or disposed by a mutable disposable. */
class ActiveClientSyncCancellationTokenSource extends CancellationTokenSource {
	override dispose(): void {
		super.dispose(true);
	}
}

/**
 * {@link SessionConfigKey.Isolation} value that runs a session in its own git worktree.
 */
const WORKTREE_ISOLATION_VALUE = 'worktree';

/** Whether the given session config values select worktree isolation. */
function isWorktreeIsolation(values: Record<string, unknown> | undefined): boolean {
	return values?.[SessionConfigKey.Isolation] === WORKTREE_ISOLATION_VALUE;
}

/**
 * Automation templates use the native configuration vocabulary that Automation stores read and write back.
 * Hosts may publish aliases instead; their approval value is converted, and their workspace binding is dropped
 * because the Automation's target owns it.
 */
function toNativeAutomationTemplateConfig(schema: SessionConfigSchema | undefined, values: Record<string, unknown>): Record<string, unknown> {
	if (!schema) {
		return values;
	}
	const result = { ...values };
	const approval = getSessionApprovalProperty(schema);
	if (approval && approval.key !== SessionConfigKey.AutoApprove && Object.hasOwn(result, approval.key)) {
		const level = readSessionApprovalLevel(approval, result[approval.key]);
		delete result[approval.key];
		if (level !== undefined) {
			result[SessionConfigKey.AutoApprove] = level;
		}
	}
	const workspace = getSessionWorkspaceProperties(schema);
	if (workspace.isolationKey !== SessionConfigKey.Isolation) {
		delete result[workspace.isolationKey];
		delete result[workspace.baseBranchKey];
	}
	return result;
}

/** Maximum number of cached session summaries persisted per provider. */
const CACHED_SESSIONS_MAX_PER_HOST = 100;

interface IAgentHostSessionDiscoveryMetadata {
	readonly summary?: string;
	readonly modifiedTime?: number;
	/** Repository-less discovery intent; an actual host project still takes precedence. */
	readonly workspaceless?: boolean;
	/** `null` is a discovery-owned absent project; `undefined` leaves the project to the host. */
	readonly project?: IAgentSessionMetadata['project'] | null;
	readonly initiator?: Implementation;
}

/**
 * Serialized shape of an {@link IAgentSessionMetadata} suitable for
 * persisting via {@link IStorageService}. URIs are stored as strings and only
 * lightweight metadata needed to render the session list is retained.
 */
interface ISerializedSessionMetadata {
	readonly session: string;
	readonly provider?: string;
	readonly origin?: SessionOrigin;
	readonly initiator?: Implementation;
	readonly startTime: number;
	readonly modifiedTime: number;
	readonly summary?: string;
	readonly titleIsExplicit?: boolean;
	readonly workingDirectory?: string;
	/** Session-scoped flag bits only — see {@link SESSION_STATUS_FLAG_MASK}. */
	readonly status?: ProtocolSessionStatus;
	/** @deprecated Superseded by the `IsRead` bit on {@link status}. */
	readonly isRead?: boolean;
	/** @deprecated Superseded by the `IsArchived` bit on {@link status}. */
	readonly isArchived?: boolean;
	/** @deprecated Legacy name for `isArchived`. */
	readonly isDone?: boolean;
	readonly project?: { readonly uri: string; readonly displayName: string };
	readonly changes?: ChangesSummary;
	readonly chats?: readonly {
		readonly chat: string;
		readonly summary?: string;
		readonly kind: 'default' | 'peer';
		readonly origin?: ChatOrigin;
		readonly provider?: string;
		readonly interactivity?: ProtocolChatInteractivity;
		readonly archived?: boolean;
		readonly isRead?: boolean;
		readonly changes?: ChangesSummary;
		readonly modifiedTime?: number;
		readonly workingDirectories?: readonly string[];
	}[];
	/** Session folder's GitHub state, written by earlier versions; migrated on read. */
	readonly github?: ISessionGitHubState;
	/** GitHub state of each session folder, keyed by working-directory key. */
	readonly githubData?: Record<string, ISessionGitHubState>;
	readonly headBranchPullRequestMeta?: Record<string, unknown>;
	readonly workingDirectoryKeys?: Record<string, string>;
	readonly workingDirectoryScopeIds?: Record<string, string>;
	/**
	 * Whether the session is a workspace-less quick chat. Persisted because the
	 * adapter seeds its session-kind from this tag at construction (see
	 * {@link AgentHostSessionAdapter}); dropping it on restore would leak the
	 * host's scratch dir as a workspace folder until the next listing arrives.
	 */
	readonly workspaceless?: boolean;
	readonly external?: boolean;
	readonly multiRoot?: ISessionMultiRootMetadata;
	readonly createdBySession?: IProtocolSessionCreationReference;
	readonly remoteOrigin?: IRemoteSessionOrigin;
	readonly devContainerWorktree?: IAgentDevContainerWorktreeMetadata;
	readonly discovery?: {
		readonly summary?: string;
		readonly modifiedTime?: number;
		readonly workspaceless?: boolean;
		readonly project?: ISerializedSessionMetadata['project'] | null;
		readonly initiator?: Implementation;
	};
}

/**
 * Only these bits are cached. The activity bits are live state, and restoring them
 * would show a stale spinner until the next `listSessions()` lands — indefinitely
 * for an unreachable remote host, which keeps republishing its cached snapshot.
 */
const SESSION_STATUS_FLAG_MASK = ProtocolSessionStatus.IsRead | ProtocolSessionStatus.IsArchived;

function serializeMetadata(meta: IAgentSessionMetadata, discovery?: IAgentHostSessionDiscoveryMetadata, titleIsExplicit = false): ISerializedSessionMetadata {
	const gitHubData = readSessionGitHubData(meta._meta);
	const workingDirectoryKeys = readWorkingDirectoryKeys(meta._meta);
	const workingDirectoryScopeIds = readWorkingDirectoryScopeIds(meta._meta);
	return {
		session: meta.session.toString(),
		provider: meta.provider,
		origin: meta.origin,
		initiator: readSessionInitiator(meta),
		startTime: meta.startTime,
		modifiedTime: meta.modifiedTime,
		summary: meta.summary,
		titleIsExplicit: titleIsExplicit || undefined,
		workingDirectory: meta.workingDirectories?.[0]?.toString(),
		status: meta.status !== undefined ? meta.status & SESSION_STATUS_FLAG_MASK : undefined,
		project: meta.project ? { uri: meta.project.uri.toString(), displayName: meta.project.displayName } : undefined,
		changes: meta.changes,
		// Chat activity status is live state and is intentionally not persisted (see SESSION_STATUS_FLAG_MASK).
		chats: meta.chats?.map(chat => ({
			chat: chat.chat.toString(),
			summary: chat.summary,
			kind: chat.kind,
			origin: chat.origin,
			...(readChatMetadataProvider(chat) !== undefined ? { provider: readChatMetadataProvider(chat) } : {}),
			...(chat.interactivity !== undefined ? { interactivity: chat.interactivity } : {}),
			...(chat.archived === true ? { archived: true } : {}),
			isRead: chat.isRead,
			...(chat.changes !== undefined ? { changes: chat.changes } : {}),
			...(chat.modifiedTime !== undefined ? { modifiedTime: chat.modifiedTime } : {}),
			...(chat.workingDirectories !== undefined ? { workingDirectories: chat.workingDirectories } : {}),
		})),
		githubData: gitHubData.size > 0 ? Object.fromEntries(gitHubData) : undefined,
		headBranchPullRequestMeta: toAgentHeadBranchPullRequestMeta(meta),
		workingDirectoryKeys: workingDirectoryKeys.size > 0 ? Object.fromEntries(workingDirectoryKeys) : undefined,
		workingDirectoryScopeIds: workingDirectoryScopeIds.size > 0 ? Object.fromEntries(workingDirectoryScopeIds) : undefined,
		workspaceless: readSessionWorkspaceless(meta._meta) || undefined,
		external: readSessionExternal(meta._meta) || undefined,
		multiRoot: readSessionMultiRootMetadata(meta._meta),
		createdBySession: readSessionCreationReference(meta._meta),
		remoteOrigin: readRemoteSessionOrigin(meta),
		devContainerWorktree: readAgentDevContainerWorktreeMetadata(meta._meta),
		discovery: discovery ? {
			summary: discovery.summary,
			modifiedTime: discovery.modifiedTime,
			workspaceless: discovery.workspaceless,
			project: discovery.project ? { uri: discovery.project.uri.toString(), displayName: discovery.project.displayName } : discovery.project,
			initiator: discovery.initiator,
		} : undefined,
	};
}

function deserializeDiscoveryMetadata(raw: ISerializedSessionMetadata['discovery'], logService: ILogService): IAgentHostSessionDiscoveryMetadata | undefined {
	try {
		if (raw?.workspaceless !== undefined && typeof raw.workspaceless !== 'boolean') {
			throw new Error('Invalid cached workspace-less discovery state');
		}
		return raw ? {
			summary: raw.summary,
			modifiedTime: raw.modifiedTime,
			workspaceless: raw.workspaceless,
			project: raw.project ? { uri: URI.parse(raw.project.uri), displayName: raw.project.displayName } : raw.project,
			initiator: readSessionInitiator({ _meta: { [SESSION_INITIATOR_METADATA_KEY]: raw.initiator } }),
		} : undefined;
	} catch (error) {
		logService.warn('[AgentHostSessionsProvider] Reading cached discovery metadata failed.', error);
		return undefined;
	}
}

function sessionProjectsEqual(a: IAgentSessionMetadata['project'] | null, b: IAgentSessionMetadata['project'] | null): boolean {
	return a === b || (!!a && !!b && a.displayName === b.displayName && isEqual(a.uri, b.uri));
}

function deserializeMetadata(raw: ISerializedSessionMetadata): IAgentSessionMetadata | undefined {
	try {
		let _meta = withSessionWorkspaceless(undefined, raw.workspaceless === true);
		const initiator = readSessionInitiator({ _meta: { [SESSION_INITIATOR_METADATA_KEY]: raw.initiator } });
		if (initiator) {
			_meta = withSessionInitiator(_meta, initiator);
		}
		_meta = withSessionExternal(_meta, raw.external === true);
		_meta = withSessionMultiRootMetadata(_meta, readSessionMultiRootMetadata({ [SESSION_META_MULTI_ROOT_KEY]: raw.multiRoot }));
		_meta = withSessionGitHubData(_meta, parseSessionGitHubData(raw.githubData));
		const headBranchPullRequestMeta = toAgentHeadBranchPullRequestMeta({ _meta: raw.headBranchPullRequestMeta });
		if (headBranchPullRequestMeta) {
			_meta = { ..._meta, ...headBranchPullRequestMeta };
		}
		for (const [workingDirectory, folderKey] of Object.entries(raw.workingDirectoryKeys ?? {})) {
			_meta = withWorkingDirectoryKey(_meta, workingDirectory, folderKey);
		}
		for (const [scopeKey, scopeId] of Object.entries(raw.workingDirectoryScopeIds ?? {})) {
			try {
				const workingDirectories = JSON.parse(scopeKey);
				if (Array.isArray(workingDirectories) && workingDirectories.every((directory): directory is string => typeof directory === 'string')) {
					_meta = withWorkingDirectoryScopeId(_meta, workingDirectories, scopeId);
				}
			} catch {
				continue;
			}
		}
		if (raw.github && raw.workingDirectory) {
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- migrates a cached legacy wrapped working-directory key without a live connection
			_meta = withMigratedSessionGitHubState(_meta, fromAgentHostUri(URI.parse(raw.workingDirectory)).toString(), raw.github);
		}
		if (raw.createdBySession) {
			_meta = withSessionCreationReference(_meta, raw.createdBySession);
		}
		if (raw.remoteOrigin) {
			const originMeta = withRemoteSessionOrigin(_meta, raw.remoteOrigin);
			if (readRemoteSessionOrigin({ _meta: originMeta })) {
				_meta = originMeta;
			}
		}
		if (raw.devContainerWorktree) {
			_meta = withAgentDevContainerWorktreeMetadata(_meta, raw.devContainerWorktree.handle);
		}
		return {
			session: URI.parse(raw.session),
			provider: raw.provider,
			origin: raw.origin?.kind === SessionOriginKind.Automation && typeof raw.origin.automation === 'string' && typeof raw.origin.run === 'string' ? raw.origin : undefined,
			startTime: raw.startTime,
			modifiedTime: raw.modifiedTime,
			summary: raw.summary,
			workingDirectories: raw.workingDirectory ? [URI.parse(raw.workingDirectory)] : undefined,
			status: deserializeStatus(raw),
			project: raw.project ? { uri: URI.parse(raw.project.uri), displayName: raw.project.displayName } : undefined,
			changes: raw.changes,
			chats: raw.chats?.map((chat): IAgentSessionChatMetadata => ({
				chat: URI.parse(chat.chat),
				summary: chat.summary,
				kind: chat.kind,
				origin: chat.origin,
				...(typeof chat.provider === 'string' ? { provider: chat.provider } : {}),
				...(chat.interactivity !== undefined ? { interactivity: chat.interactivity } : {}),
				...(chat.archived === true ? { archived: true } : {}),
				isRead: chat.isRead,
				...(chat.changes !== undefined ? { changes: chat.changes } : {}),
				...(typeof chat.modifiedTime === 'number' ? { modifiedTime: chat.modifiedTime } : {}),
				...(Array.isArray(chat.workingDirectories) && chat.workingDirectories.every(directory => typeof directory === 'string') ? { workingDirectories: chat.workingDirectories } : {}),
			})),
			...(_meta ? { _meta } : {}),
		};
	} catch {
		return undefined;
	}
}

function readChatMetadataProvider(chat: IAgentSessionChatMetadata): string | undefined {
	return chat.provider;
}

/** `defaultChat` is the session's advertised default chat (`SessionSummary.defaultChat`). */
function chatMetadataFromSummary(summary: Pick<SessionSummary, 'chats'>, defaultChat: string | undefined): readonly IAgentSessionChatMetadata[] | undefined {
	return summary.chats?.map((chat): IAgentSessionChatMetadata => ({
		chat: URI.parse(chat.resource),
		summary: chat.title,
		kind: chat.resource === defaultChat ? 'default' : 'peer',
		origin: chat.origin,
		...(chat.provider !== undefined ? { provider: chat.provider } : {}),
		...(chat.interactivity !== undefined ? { interactivity: chat.interactivity } : {}),
		...(chat.status !== undefined ? {
			status: chat.status,
			archived: isSessionStatusArchived(chat.status),
			isRead: isSessionStatusRead(chat.status),
		} : {}),
		...(isSessionChatArchived(chat) ? { archived: true } : {}),
		...(chat.changes !== undefined ? { changes: chat.changes } : {}),
	}));
}

/** Normalizes the protocol's optional counts into the Sessions model's summary shape. */
function toSessionChangesSummary(changes: ChangesSummary): ISessionChangesSummary {
	return {
		additions: changes.additions ?? 0,
		deletions: changes.deletions ?? 0,
		files: changes.files ?? 0,
	};
}

/** Reads the cached flag bits, folding in the legacy standalone booleans. */
function deserializeStatus(raw: ISerializedSessionMetadata): ProtocolSessionStatus | undefined {
	const legacyArchived = raw.isArchived ?? raw.isDone;
	if (raw.isRead === undefined && legacyArchived === undefined) {
		return raw.status !== undefined ? raw.status & SESSION_STATUS_FLAG_MASK : undefined;
	}
	let status = (raw.status ?? ProtocolSessionStatus.Idle) & SESSION_STATUS_FLAG_MASK;
	if (raw.isRead !== undefined) {
		status = withSessionStatusFlag(status, ProtocolSessionStatus.IsRead, raw.isRead);
	}
	if (legacyArchived !== undefined) {
		status = withSessionStatusFlag(status, ProtocolSessionStatus.IsArchived, legacyArchived);
	}
	return status;
}

type SessionIsolation = 'folder' | 'worktree';

function isSessionIsolation(value: unknown): value is SessionIsolation {
	return value === 'folder' || value === 'worktree';
}

function isGloballyRememberedSessionConfigKey(property: string): boolean {
	return property !== SessionConfigKey.Branch
		&& property !== SessionConfigKey.Isolation
		&& property !== SessionConfigKey.PullRequestUrl
		&& property !== 'target'
		&& property !== 'baseBranch'
		&& property !== 'effectiveApprovalMode'
		&& property !== 'availableApprovalModes'
		&& property !== 'effectiveAutoTier'
		&& property !== agentModelConfigurationReportKey
		&& property !== SessionConfigKey.SandboxEnabled
		&& property !== SessionConfigKey.SandboxSource
		&& !UNSAFE_SESSION_CONFIG_KEYS.has(property);
}

function normalizeAutoApproveValue(value: unknown): ChatPermissionLevel | undefined {
	// `KNOWN_AUTO_APPROVE_VALUES` is intentionally tolerant of legacy values
	// that are not real `ChatPermissionLevel`s. Validate against the enum here
	// so this function never returns a value outside its declared contract.
	return getChatPermissionLevelFromDefaultConfiguration(value) ?? (isChatPermissionLevel(value) ? value : undefined);
}

function isGitHubInfoEqual(a: IGitHubInfo | undefined, b: IGitHubInfo | undefined): boolean {
	if (a === b) {
		return true;
	}

	if (a === undefined || b === undefined) {
		return false;
	}

	return a.owner === b.owner &&
		a.repo === b.repo &&
		arrayEquals(a.pullRequests ?? [], b.pullRequests ?? [], (x, y) =>
			x.owner === y.owner &&
			x.repo === y.repo &&
			x.number === y.number &&
			isEqual(x.uri, y.uri) &&
			x.icon?.id === y.icon?.id &&
			x.state === y.state &&
			x.liveState === y.liveState &&
			x.title === y.title &&
			x.createdByThisSession === y.createdByThisSession &&
			x.recordedReferenceId === y.recordedReferenceId) &&
		a.pullRequest?.number === b.pullRequest?.number &&
		isEqual(a.pullRequest?.uri, b.pullRequest?.uri) &&
		a.pullRequest?.icon?.id === b.pullRequest?.icon?.id &&
		a.pullRequest?.state === b.pullRequest?.state &&
		a.pullRequest?.liveState === b.pullRequest?.liveState &&
		a.pullRequest?.title === b.pullRequest?.title &&
		a.pullRequest?.baseRefOid === b.pullRequest?.baseRefOid &&
		a.pullRequest?.headRefOid === b.pullRequest?.headRefOid &&
		arrayEquals(a.issues ?? [], b.issues ?? [], (x, y) =>
			x.owner === y.owner &&
			x.repo === y.repo &&
			x.number === y.number &&
			isEqual(x.uri, y.uri) &&
			x.title === y.title &&
			x.recordedReferenceId === y.recordedReferenceId);
}

function dateEquals(a: Date | undefined, b: Date | undefined): boolean {
	return a?.getTime() === b?.getTime();
}

function markdownStringEquals(a: IMarkdownString | undefined, b: IMarkdownString | undefined): boolean {
	return a === b || !!a && !!b && markdownStringEqual(a, b);
}

/**
 * A GitHub link fed into the ref mappers. Recorded entries arrive as a full
 * {@link IRecordedGitHubReference} and carry their stable removal id; entries
 * discovered from git or session state supply only a url.
 */
type IGitHubReferenceSource = Partial<IRecordedGitHubReference> & { readonly url: string };

/** Maps GitHub issue records from the session metadata to issue references. */
function toGitHubIssueRefs(issues: readonly IGitHubReferenceSource[]): readonly IGitHubIssueRef[] | undefined {
	const refs: IGitHubIssueRef[] = [];
	for (const issue of issues) {
		const reference = parseGitHubIssueUrl(issue.url);
		if (reference) {
			refs.push({
				...reference,
				uri: URI.parse(issue.url),
				...(issue.title ? { title: issue.title } : {}),
				...(issue.recordedReferenceId ? { recordedReferenceId: issue.recordedReferenceId } : {}),
			});
		}
	}
	return refs.length > 0 ? refs : undefined;
}

/**
 * Maps session pull request URLs to references, preserving recency order.
 *
 * Recorded entries retain their stable removal IDs. A discovered association
 * makes a matching recorded entry session-owned without dropping its identity.
 */
function toGitHubPullRequestRefs(state: ISessionGitHubState | undefined, pullRequests: readonly IGitHubReferenceSource[]): readonly IGitHubPullRequestRef[] | undefined {
	const refs: IGitHubPullRequestRef[] = [];
	for (const pullRequest of pullRequests) {
		const reference = parseGitHubPullRequestUrl(pullRequest.url);
		if (reference) {
			refs.push({
				...reference,
				uri: URI.parse(pullRequest.url),
				state: state?.pullRequestStateUrl && linkKey(state.pullRequestStateUrl) === linkKey(pullRequest.url) ? state.pullRequestState : undefined,
				...(pullRequest.title ? { title: pullRequest.title } : {}),
				...(pullRequest.recordedReferenceId ? { recordedReferenceId: pullRequest.recordedReferenceId } : {}),
				createdByThisSession: pullRequest.recordedReferenceId ? pullRequest.isArtifact === true : true,
			});
		}
	}
	return refs.length > 0 ? refs : undefined;
}

/** The host keys folder state by backend working directory; client folders carry mapped URIs. */
function toFolderGitHubKey(meta: SessionMeta | undefined, workingDirectory: URI): string {
	// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): folder GitHub keys need the owning mapper for editor-remote working directories
	const backendWorkingDirectory = fromAgentHostUri(workingDirectory).toString();
	return readWorkingDirectoryKey(meta, backendWorkingDirectory);
}

function findUniqueIgnorePathCaseKey<T>(entries: ReadonlyMap<string, T>, workingDirectory: string): string | undefined {
	const comparisonKey = extUriIgnorePathCase.getComparisonKey(URI.parse(workingDirectory));
	let match: string | undefined;
	for (const key of entries.keys()) {
		if (extUriIgnorePathCase.getComparisonKey(URI.parse(key)) !== comparisonKey) {
			continue;
		}
		if (match !== undefined) {
			return undefined;
		}
		match = key;
	}
	return match;
}

function readCompatibleFolderGitHubState(meta: SessionMeta | undefined, workingDirectory: URI, folderKey: string): ISessionGitHubState | undefined {
	const folders = readSessionGitHubData(meta);
	const state = folders.get(folderKey);
	if (state) {
		return state;
	}
	// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): compatible GitHub-state lookup needs the owning mapper for editor-remote folder keys
	const backendWorkingDirectory = fromAgentHostUri(workingDirectory).toString();
	// A key the host published is authoritative: a folder differing only in case is another folder.
	if (readWorkingDirectoryKeys(meta).has(backendWorkingDirectory)) {
		return undefined;
	}
	const fallbackKey = findUniqueIgnorePathCaseKey(folders, backendWorkingDirectory);
	return fallbackKey ? folders.get(fallbackKey) : undefined;
}

/** The folder a chat's Agent Merge settings belong to; see {@link AgentHostSessionAdapter.getAgentMergeFolder}. */
interface IAgentMergeFolder {
	/** Host-authored key of the folder. */
	readonly folderKey: string | undefined;
	/** Key of the session folder, whose settings earlier versions stored in their own keys. */
	readonly sessionFolderKey: string | undefined;
	/** Backend working directory of the folder, which the host keys its settings by. */
	readonly workingDirectory: string | undefined;
}

/** Links of the pull requests any folder of the session discovered for its own working directory. */
function getFolderPullRequestLinks(meta: SessionMeta | undefined): ReadonlySet<string> {
	const links = new Set<string>();
	for (const state of readSessionGitHubData(meta).values()) {
		for (const url of getSessionRelatedPullRequestUrls(state)) {
			links.add(linkKey(url));
		}
	}
	return links;
}

interface IGitHubRepository {
	readonly owner: string;
	readonly repo: string;
}

function isSameGitHubRepository(a: IGitHubRepository, b: IGitHubRepository | undefined): boolean {
	return !!b && a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}

/**
 * Maps session metadata to the GitHub info of the folder with working-directory
 * key `folderKey`. The session folder also falls back to the session's Git state.
 * Recorded links carry no folder, so each goes to a folder of its repository,
 * whatever the folders' order: the session folder adopts those of its
 * repository, and another folder those of its own repository unless it is
 * `sessionRepository`, the session folder's. Neither adopts a pull request that
 * only another folder of the session discovered for itself.
 */
function toGitHubInfo(meta: SessionMeta | undefined, workingDirectory: URI | undefined, folderKey: string | undefined, isSessionFolder: boolean, sessionRepository?: IGitHubRepository): IGitHubInfo | undefined {
	const headBranchPullRequest = isSessionFolder ? readAgentHeadBranchPullRequest({ _meta: meta }) : undefined;
	if (headBranchPullRequest) {
		const { owner, repo, number, title, url } = headBranchPullRequest;
		const state = headBranchPullRequest.state === 'draft' ? undefined : headBranchPullRequest.state;
		const icon = headBranchPullRequest.state ? computePullRequestIcon(headBranchPullRequest.state) : undefined;
		const pullRequest = { owner, repo, number, title, uri: URI.parse(url), state, icon };
		return { owner, repo, pullRequest, pullRequests: [{ ...pullRequest, createdByThisSession: false }] };
	}
	const state = workingDirectory && folderKey ? readCompatibleFolderGitHubState(meta, workingDirectory, folderKey) : readFolderGitHubState(meta, folderKey);
	// The session's Git state describes the session folder.
	const gitState = isSessionFolder ? readSessionGitState(meta) : undefined;
	const discoveredPullRequests = dedupeLinks(getSessionRelatedPullRequestUrls(state))
		.map(url => ({ url }));
	// Another folder of the session folder's repository, such as a peer chat's worktree, reports only its own associations.
	const adoptsRecordedLinks = isSessionFolder || (!!state?.owner && !!state.repo && !isSameGitHubRepository({ owner: state.owner, repo: state.repo }, sessionRepository));
	const recorded = adoptsRecordedLinks ? partitionSessionArtifacts(meta) : { pullRequests: [], issues: [] };
	// A pull request only another folder discovered, such as one a peer chat created from its worktree, belongs to that folder.
	const folderPullRequests = adoptsRecordedLinks ? getFolderPullRequestLinks(meta) : new Set<string>();
	const ownPullRequests = new Set(discoveredPullRequests.map(pullRequest => linkKey(pullRequest.url)));
	const recordedPullRequests = recorded.pullRequests.filter(pullRequest => ownPullRequests.has(linkKey(pullRequest.url)) || !folderPullRequests.has(linkKey(pullRequest.url)));
	const recordedIssues = recorded.issues;

	const allPullRequests = [...(toGitHubPullRequestRefs(state, recordedPullRequests) ?? [])];
	const pullRequestLinks = new Map(allPullRequests.map((pullRequest, index) => [linkKey(pullRequest.uri.toString()), index]));
	for (const pullRequest of discoveredPullRequests) {
		const existingIndex = pullRequestLinks.get(linkKey(pullRequest.url));
		if (existingIndex !== undefined) {
			allPullRequests[existingIndex] = { ...allPullRequests[existingIndex], createdByThisSession: true };
			continue;
		}
		const discovered = toGitHubPullRequestRefs(state, [pullRequest])?.[0];
		if (discovered) {
			pullRequestLinks.set(linkKey(pullRequest.url), allPullRequests.length);
			allPullRequests.push(discovered);
		}
	}
	// Another folder's repository comes only from its own state, never from session-wide artifacts.
	const repository = state?.owner && state.repo
		? { owner: state.owner, repo: state.repo }
		: gitState?.githubOwner && gitState.githubRepo
			? { owner: gitState.githubOwner, repo: gitState.githubRepo }
			: isSessionFolder ? allPullRequests?.[0] : undefined;

	if (!repository) {
		return undefined;
	}

	// Repository metadata stays scoped to the checkout; chat pills resolve recorded links independently.
	const belongsToRepository = (ref: IGitHubRepository) => isSameGitHubRepository(ref, repository);

	const pullRequests = allPullRequests?.filter(belongsToRepository);
	const pullRequest = pullRequests?.find(pullRequest => pullRequest.createdByThisSession);
	const issues = toGitHubIssueRefs(recordedIssues)?.filter(belongsToRepository);

	return {
		owner: repository.owner,
		repo: repository.repo,
		pullRequests: pullRequests?.length ? pullRequests : undefined,
		pullRequest: pullRequest ? {
			number: pullRequest.number,
			uri: pullRequest.uri,
			state: pullRequest.state,
		} : undefined,
		issues: issues?.length ? issues : undefined,
	};
}

// ============================================================================
// AgentHostSessionAdapter — shared adapter for local and remote sessions
// ============================================================================

/** Copilot CLI session type */
export const CopilotCLISessionType: ISessionType = {
	id: 'copilotcli',
	label: localize('copilotCLI', "Copilot"),
	icon: Codicon.copilot,
	supportsWorktreeConfiguration: true,
	authRequirement: SessionTypeAuthRequirement.GitHub,
};

/**
 * Resolve what an agent needs before it can serve a request, from what it
 * advertises — rather than from a static per-type flag, which cannot track
 * credentials that come and go. The advertised protected-resource set already
 * crosses the agent-host IPC boundary and already updates reactively, so it is
 * the signal rather than a parallel field providers would have to keep in sync.
 *
 * An agent that still requires the GitHub Copilot protected resource needs
 * sign-in; one that has dropped the requirement is running on its own
 * credentials. Note both Claude and Codex encode "not required" by *keeping* the
 * Copilot resource and marking it `required: false` rather than omitting it —
 * that lets the host silently forward a token to an already-signed-in user
 * without forcing sign-in on anyone else. This treats the two identically.
 *
 * The model count is the second, load-bearing half. `required: false` alone
 * would read as "usable without GitHub" even for an agent that cannot serve
 * anything, because an agent may advertise a *static* model catalog that answers
 * regardless of credentials (the Claude SDK's `supportedModels()` does exactly
 * this). Providers are therefore expected to publish an empty catalog when they
 * genuinely cannot run, and an empty catalog is what distinguishes
 * {@link SessionTypeAuthRequirement.Unusable} from
 * {@link SessionTypeAuthRequirement.None} here.
 *
 * Absent resources mean the host has not resolved the agent yet, so assume
 * GitHub until it does.
 */
export function resolveAgentAuthRequirement(agent: AgentInfo): SessionTypeAuthRequirement {
	if (!agent.protectedResources || protectedResourcesRequireGitHubCopilotSignIn(agent.protectedResources)) {
		return SessionTypeAuthRequirement.GitHub;
	}
	return agent.models.length > 0 ? SessionTypeAuthRequirement.None : SessionTypeAuthRequirement.Unusable;
}

/**
 * Strategy that captures the quick-chat vs. workspace differences of an
 * agent-host session in one place, so the adapter and draft classes delegate to
 * it instead of re-branching on `readSessionWorkspaceless`. Drafts fix their
 * kind at construction; adapters select it from their monotonic quick-chat
 * state, so a promotion swaps the strategy.
 */
interface IAgentHostSessionKind {
	readonly isQuickChat: boolean;
	/** Whether the session requires a workspace/repository to be constructed. */
	readonly requiresWorkspace: boolean;
	/** Untitled skeleton title before the first request commits the session. */
	readonly untitledTitle: string;
	computeWorkspace(buildWorkspace: () => ISessionWorkspace | undefined): ISessionWorkspace | undefined;
}

const WorkspaceSessionKind: IAgentHostSessionKind = {
	isQuickChat: false,
	requiresWorkspace: true,
	get untitledTitle() { return localize('new session', "New Session"); },
	computeWorkspace: buildWorkspace => buildWorkspace(),
};

const QuickChatSessionKind: IAgentHostSessionKind = {
	isQuickChat: true,
	requiresWorkspace: false,
	get untitledTitle() { return localize('new chat', "New Chat"); },
	computeWorkspace: () => undefined,
};

function sessionKind(isQuickChat: boolean): IAgentHostSessionKind {
	return isQuickChat ? QuickChatSessionKind : WorkspaceSessionKind;
}

/**
 * Variation points the host provider supplies when building an adapter.
 * Differences between local and remote sessions (icon, description text,
 * workspace builder, optional URI mapping) flow through this options bag so
 * the adapter itself stays a single concrete class.
 */
export interface IAgentHostAdapterOptions {
	readonly resource?: URI;
	readonly icon: ThemeIcon;
	readonly environment: string;
	/** Loading observable wired to the provider's authentication-pending state. */
	readonly loading: IObservable<boolean>;
	/** Builds the session workspace from session metadata; provider-specific (icon, providerLabel, requiresWorkspaceTrust). */
	readonly buildWorkspace: (project: IAgentSessionMetadata['project'], workingDirectories: readonly URI[] | undefined, gitHubInfo: IObservable<IGitHubInfo | undefined>, gitState: ISessionGitState | undefined) => ISessionWorkspace | undefined;
	/** Optional URI mapping for host-side file resources (remote uses `toAgentHostUri`; local uses identity). */
	readonly mapDiffUri?: AgentHostUriMapper;
	/** Maps working directories between the host's and the client's URI space; without it, the two are the same. */
	readonly workingDirectoryUris?: IAgentHostResourceUriMapper;
	/**
	 * GitHub service used to resolve the pull request that targets the
	 * session's branch and refresh its live state. Optional so tests / hosts
	 * without a workbench GitHub service still construct adapters; PR
	 * affordances simply stay dormant when absent.
	 */
	readonly gitHubService?: IGitHubService;
	/**
	 * Instantiation service used to construct the session's changeset
	 * resolvers. Shared with the Copilot chat sessions provider so all
	 * agent-host sessions surface the same set of changesets.
	 */
	readonly instantiationService: IInstantiationService;
	/**
	 * Forces every chat in the session to be read-only while `true`, regardless of what the host
	 * reported. Set when the session's backing environment is unreachable and its conversation is
	 * being served from persisted history: the transcript is real, but nothing can be sent to a
	 * host that no longer exists.
	 */
	readonly readOnly?: IObservable<boolean>;
	/** Keeps normally interactive chats draftable while their connection is unavailable. */
	readonly allowOfflineDrafts?: IObservable<boolean>;
	/**
	 * Returns the agent connection for the session, tracking replacements when a reader is provided.
	 */
	readonly getConnection: (reader?: IReader) => IAgentConnection | undefined;
	/**
	 * Maps a client chat resource of this provider to its backend chat channel URI,
	 * for operations that name a chat to the host.
	 */
	readonly getBackendChatResource?: (chat: URI) => URI | undefined;
	/** Agent capability lookup shared by every adapter owned by this provider. */
	readonly agentCapabilities: IObservable<ReadonlyMap<string, AgentCapabilities | undefined> | undefined>;
	/**
	 * Agent providers a new peer chat may use on this connection, or `undefined` when the
	 * host does not advertise chats backed by different agents (or the feature is disabled).
	 */
	readonly chatProviders?: IObservable<readonly string[] | undefined>;
	/** The resource scheme an agent's sessions and models are registered under on this host. */
	readonly resourceSchemeForAgent?: (agentProvider: string) => string;
	/**
	 * Whether a chat can add and remove folders to work in (see `ISessionCapabilities.supportsChatFolders`): only a host
	 * that accepts working-directory changes from the client.
	 */
	readonly supportsChatFolders?: boolean;
	/**
	 * Whether the host serves the scope of each folder of a session of several on its own, which hosts from before that
	 * do not, although they record the folders: the local host, which is of this build. With any other host, the
	 * changes of such a session are its chats' only.
	 */
	readonly servesFolderScopes?: boolean;
	/** Whether this provider can present server-published canvas channels for the agent. */
	readonly supportsCanvasPresentation?: (agentProvider: string, connection: IAgentConnection | undefined, reader: IReader) => boolean;
	/**
	 * The scheme the host addresses this session under, when it differs from the agent provider
	 * (cloud sandbox: provider `copilot`, sessions `ahp-session:/<id>`). Defaults to the provider.
	 */
	readonly backendSessionScheme?: string;
	/**
	 * Maps a backend session URI to the client resource used by this host; `undefined` for a session whose provider this
	 * client does not know, such as the creator of a session on another client.
	 */
	readonly mapBackendSessionResource: (resource: URI) => URI | undefined;
	/**
	 * The advertised default chat of a backend session of this host, from the
	 * session state or listing this client holds; `undefined` when neither is known.
	 */
	readonly getBackendDefaultChat: (backendSession: URI, reader: IReader | undefined) => string | undefined;
	/** `Changeset.changeKind` the Changes view selects by default. Defaults to `branch`. */
	readonly defaultChangesetKind?: ChangesetKind.Branch | ChangesetKind.Uncommitted | ChangesetKind.Session;
	/** Connection state from the backing remote provider, when there is one. */
	readonly connectionStatus?: IObservable<RemoteAgentHostConnectionStatus>;
	/** Keeps reported activity separate from connection availability for remotely discoverable sessions. */
	readonly preserveStatusWhenDisconnected?: boolean;
	/** Overrides the host's external-session classification. */
	readonly externalSessionState?: (resource: URI, store: DisposableStore) => IObservable<boolean>;
	/** Uses the session title for the main conversation instead of the host's default chat label. */
	readonly useSessionTitleForDefaultChat?: boolean;
	/** The web page of the session with the given resource, where it can be followed and steered; see {@link ISession.webUrl}. */
	readonly webUrl?: (resource: URI) => URI | undefined;
	/** Identifies provider placeholders that must not replace an existing display title. */
	readonly isSessionTitlePlaceholder?: (title: string, session: URI) => boolean;
	/**
	 * Reports that the user invoked a changeset operation of this adapter's
	 * session, once any confirmation it requires was accepted and before it runs.
	 * `isRepositoryChangeset` is set when it ran on one repository's own changeset
	 * (see `ISession.getRepositoryChangeset`).
	 */
	readonly onDidInvokeChangesetOperation?: (operationId: string, metadata: Record<string, unknown> | undefined, isRepositoryChangeset?: boolean) => void;
	/**
	 * Asks the user to sign in to protected resources the host requires for an operation they started, such as
	 * repository access to create a pull request, and hands the credentials to the host.
	 */
	readonly signIn?: (resources: readonly ProtectedResourceMetadata[]) => Promise<void>;
}

/**
 * Projects the backing provider's transport status onto the session-facing
 * shape, preserving the machine-readable disconnect reason so consumers can
 * tell a resolvable outage (a stopped host) from a generic one.
 *
 * Returns `undefined` when the provider has no remote transport, which is how
 * a local session reports "no remote host" rather than "host unavailable".
 */
function toSessionRemoteConnectionStatus(owner: object, connectionStatus: IObservable<RemoteAgentHostConnectionStatus> | undefined): IObservable<SessionRemoteConnectionStatus> | undefined {
	if (!connectionStatus) {
		return undefined;
	}
	return derived<SessionRemoteConnectionStatus>(owner, reader => {
		const status = connectionStatus.read(reader);
		switch (status.kind) {
			case 'connected':
			case 'connecting':
			case 'incompatible':
				return { kind: status.kind };
			case 'reconnecting':
				// Omit the key rather than carrying an explicit `undefined`, so a
				// plain reconnect stays structurally equal to the no-deadline case.
				return status.nextAttemptAt === undefined
					? { kind: status.kind }
					: { kind: status.kind, nextAttemptAt: status.nextAttemptAt };
			case 'disconnected':
				switch (status.reason) {
					case AgentHostTransportFailureReason.Unknown:
					case AgentHostTransportFailureReason.AuthenticationFailed:
					case AgentHostTransportFailureReason.SSHAuthenticationFailed:
						return { kind: status.kind, reason: SessionRemoteConnectionFailureReason.Unknown };
					case AgentHostTransportFailureReason.HostNotRunning:
						return { kind: status.kind, reason: SessionRemoteConnectionFailureReason.HostNotRunning };
				}
		}
	});
}

/**
 * An active status is only meaningful while the backing agent host can make
 * progress. Keep the source status intact so it resumes when the host does,
 * but present an error rather than a perpetual activity spinner while it is
 * known to be unreachable.
 */
function toPresentedSessionStatus(owner: object, status: IObservable<SessionStatus>, connectionStatus: IObservable<RemoteAgentHostConnectionStatus> | undefined): IObservable<SessionStatus> {
	if (!connectionStatus) {
		return status;
	}
	return derived(owner, reader => {
		const value = status.read(reader);
		const connection = connectionStatus.read(reader);
		return isActiveSessionStatus(value) && (connection.kind === 'disconnected' || connection.kind === 'incompatible')
			? SessionStatus.Error
			: value;
	});
}

type AgentHostSessionStateMetadata = Pick<IAgentSessionMetadata, 'project' | 'workingDirectories' | '_meta' | 'origin' | 'annotations'>;
type AgentHostSessionSummaryWorkspaceMetadata = {
	project?: IAgentSessionMetadata['project'];
	workingDirectories?: IAgentSessionMetadata['workingDirectories'];
};

/**
 * Maps the protocol {@link ProtocolChatInteractivity} to the provider-agnostic
 * {@link ChatInteractivity}. Absent interactivity defaults to {@link
 * ChatInteractivity.Full} for backward compatibility.
 */
function toChatInteractivity(interactivity: ProtocolChatInteractivity | undefined): ChatInteractivity {
	switch (interactivity) {
		case ProtocolChatInteractivity.ReadOnly:
			return ChatInteractivity.ReadOnly;
		case ProtocolChatInteractivity.Hidden:
			return ChatInteractivity.Hidden;
		default:
			return ChatInteractivity.Full;
	}
}

function toProtocolChatInteractivity(interactivity: ChatInteractivity): ProtocolChatInteractivity {
	switch (interactivity) {
		case ChatInteractivity.ReadOnly:
			return ProtocolChatInteractivity.ReadOnly;
		case ChatInteractivity.Hidden:
			return ProtocolChatInteractivity.Hidden;
		default:
			return ProtocolChatInteractivity.Full;
	}
}

function applyConnectionInteractivity(interactivity: ChatInteractivity, readOnly: boolean, allowOfflineDrafts: boolean): ChatInteractivity {
	return readOnly && interactivity === ChatInteractivity.Full
		? allowOfflineDrafts ? ChatInteractivity.DraftOnly : ChatInteractivity.ReadOnly
		: interactivity;
}

/** Per-chat views derived from the session's parsed output stream and metadata. */
interface IChatOutputObs {
	readonly lastTurnChanges: IObservable<readonly ISessionTurnFileChange[]>;
	readonly customizations: IObservable<readonly ISessionChatCustomization[]>;
	readonly canvases: IObservable<readonly ISessionCanvas[] | undefined>;
	readonly onDidChangeCanvasDefinitions: Event<void>;
	readonly observeCanvases: () => IDisposable;
	/** Keeps the chat's changesets observed while no window shows its session. */
	readonly observeChanges: () => IDisposable;
	/** Resolves the GitHub info each folder of the chat's workspace reports. */
	readonly getFolderGitHubInfo: (reader: IReader) => IFolderGitHubInfoResolver;
	/** Resolves the Git state persisted for the chat's working-directory scope. */
	readonly getScopeGitState: (reader: IReader, workingDirectories: readonly string[] | undefined) => ISessionGitState | undefined;
	/** The session's host scratch folders (`vscode.scratchFolders`); `undefined` when the host reports none. */
	readonly scratchFolders: IObservable<ResourceSet | undefined>;
	/** Builds a workspace of a chat's own folders for a session without a workspace (a quick chat). */
	readonly buildOwnWorkspace: (workingDirectories: readonly URI[], gitState: ISessionGitState | undefined) => ISessionWorkspace | undefined;
	/** Resolves the icon of the pull requests attributed to the chat with the given workspace. */
	readonly getPullRequestIcon: (reader: IReaderWithStore, workspace: ISessionWorkspace | undefined) => ThemeIcon | undefined;
}

/** Shares one retained session-state subscription across all observed peer-chat details. */
class SessionChatDetailsReferenceCollection extends ReferenceCollection<void> {

	private readonly _activeSessions = new Set<string>();

	constructor(
		private readonly _onFirstReference: (sessionId: string) => void,
		private readonly _onLastReference: (sessionId: string) => void,
	) {
		super();
	}

	hasReferences(sessionId: string): boolean {
		return this._activeSessions.has(sessionId);
	}

	get activeSessionIds(): readonly string[] {
		return [...this._activeSessions];
	}

	protected createReferencedObject(sessionId: string): void {
		this._activeSessions.add(sessionId);
		this._onFirstReference(sessionId);
	}

	protected destroyReferencedObject(sessionId: string): void {
		this._activeSessions.delete(sessionId);
		this._onLastReference(sessionId);
	}
}

/**
 * A non-default peer chat within an {@link AgentHostSessionAdapter}. Holds its
 * own observables seeded from the protocol {@link ChatSummary} so the chat tab
 * renders the chat's own title/status/activity independently of the aggregated
 * session-level state. The {@link IChat.resource} carries the chatId in its URI
 * fragment so the chat view opens a distinct widget per peer chat.
 */
function createChangesObservable(changesets: IObservable<readonly ISessionChangeset[] | undefined>): IObservable<readonly ISessionFileChange[]> {
	const defaultChangesetObs = derivedOpts<ISessionChangeset | undefined>({
		equalsFn: (first, second) => first?.id === second?.id
	}, reader => changesets.read(reader)?.find(changeset => changeset.isDefault.read(reader) === true));

	return derivedOpts({ equalsFn: sessionFileChangesEqual },
		reader => defaultChangesetObs.read(reader)?.changes.read(reader) ?? []);
}

type AgentHostChatSummary = Omit<ChatSummary, 'modifiedAt'> & { readonly modifiedAt?: string };

class AdditionalChat extends Disposable {

	readonly chat: IChat;
	readonly backendUri: URI;

	private readonly _title: ISettableObservable<string>;
	private readonly _status: ISettableObservable<SessionStatus>;
	private readonly _updatedAt: ISettableObservable<Date | undefined>;
	private readonly _workingDirectories: ISettableObservable<readonly string[] | undefined>;
	private readonly _modelId: ISettableObservable<string | undefined>;
	private readonly _modelSource: ISettableObservable<ChatModelSource | undefined>;
	private readonly _mode: ISettableObservable<{ readonly id: string; readonly kind: string } | undefined>;
	private readonly _description: ISettableObservable<IMarkdownString | undefined>;
	private readonly _lastTurnEnd: ISettableObservable<Date | undefined>;
	private readonly _interactivity: ISettableObservable<ChatInteractivity>;
	private readonly _isNew: ISettableObservable<boolean>;
	private readonly _isArchived: ISettableObservable<boolean>;
	private readonly _isRead: ISettableObservable<boolean>;
	private readonly _origin: ChatOrigin | undefined;
	private readonly _changesSummary: ISettableObservable<ISessionChangesSummary | undefined>;
	/** The agent provider backing this chat; it never changes for the chat's lifetime. */
	readonly agentProvider: string;
	/** Whether {@link agentProvider} was reported by the host rather than inferred from the session. */
	private readonly _reportedProvider: string | undefined;
	private _movable: boolean;

	/** Whether the host advertises this chat as a move source (`ChatSummary.movable`). */
	get movable(): boolean {
		return this._movable;
	}

	constructor(resource: URI, summary: AgentHostChatSummary, createdAtFallback: Date, createChangesets: (workspace: IObservable<ISessionWorkspace | undefined>) => IObservable<readonly ISessionChangeset[] | undefined>, backgroundShells: IObservable<readonly IChatBackgroundShell[]>, private readonly _acquireDetails: () => IDisposable, sessionWorkspace: IObservable<ISessionWorkspace | undefined>, workingDirectoryUris: IAgentHostResourceUriMapper, isNew: boolean = false, parentChat?: URI, sessionIsArchived: IObservable<boolean> = constObservable(false), canArchive: IObservable<boolean> = constObservable(false), output?: IChatOutputObs, sessionIsReadOnly: IObservable<boolean> = constObservable(false), connectionStatus?: IObservable<RemoteAgentHostConnectionStatus>, allowOfflineDrafts: IObservable<boolean> = constObservable(false), sessionAgentProvider?: string) {
		super();
		this.backendUri = URI.parse(summary.resource);
		this._origin = summary.origin;
		this._reportedProvider = summary.provider;
		this.agentProvider = summary.provider ?? sessionAgentProvider ?? '';
		this._movable = summary.movable === true;
		const modifiedAt = summary.modifiedAt ? new Date(summary.modifiedAt) : undefined;
		this._title = observableValue('chatTitle', summary.title || localize('newChatTab', "New Chat"));
		this._status = observableValue<SessionStatus>('chatStatus', mapProtocolStatus(summary.status));
		this._updatedAt = observableValueOpts<Date | undefined>({ owner: this, debugName: 'chatUpdatedAt', equalsFn: dateEquals }, modifiedAt);
		this._workingDirectories = observableValueOpts<readonly string[] | undefined>({ owner: this, debugName: 'chatWorkingDirectories', equalsFn: structuralEquals }, summary.workingDirectories);
		this._modelId = observableValue<string | undefined>('chatModelId', undefined);
		this._modelSource = observableValue<ChatModelSource | undefined>('chatModelSource', undefined);
		this._mode = observableValueOpts<{ readonly id: string; readonly kind: string } | undefined>({ owner: this, debugName: 'chatMode', equalsFn: structuralEquals }, undefined);
		this._description = observableValueOpts<IMarkdownString | undefined>({ owner: this, debugName: 'chatDescription', equalsFn: markdownStringEquals }, summary.activity ? new MarkdownString().appendText(summary.activity) : undefined);
		this._lastTurnEnd = observableValueOpts<Date | undefined>({ owner: this, debugName: 'chatLastTurnEnd', equalsFn: dateEquals }, modifiedAt);
		this._interactivity = observableValue<ChatInteractivity>('chatInteractivity', toChatInteractivity(summary.interactivity));
		this._isNew = observableValue<boolean>('chatIsNew', isNew);
		this._isArchived = observableValue<boolean>('chatIsArchived', isSessionStatusArchived(summary.status));
		this._isRead = observableValue<boolean>('chatIsRead', isSessionStatusRead(summary.status));
		this._changesSummary = observableValueOpts<ISessionChangesSummary | undefined>({ owner: this, debugName: 'chatChangesSummary', equalsFn: structuralEquals }, summary.changes ? toSessionChangesSummary(summary.changes) : undefined);
		const status = derived(this, reader => this._isNew.read(reader) ? SessionStatus.Untitled : this._status.read(reader));
		const workspace = derived(this, reader => {
			const workingDirectories = this._workingDirectories.read(reader);
			const gitState = output?.getScopeGitState(reader, workingDirectories);
			return buildAgentHostChatWorkspaceWithScratchFolders(
				sessionWorkspace.read(reader),
				workingDirectories?.map(directory => workingDirectoryUris.fromAgentHost(URI.parse(directory))),
				output?.scratchFolders.read(reader),
				folders => output?.buildOwnWorkspace(folders, gitState),
				output?.getFolderGitHubInfo(reader),
				gitState,
				this._isArchived.read(reader),
			);
		});
		const changesets = createChangesets(workspace);
		const interactivity = derived(reader => effectiveChatInteractivity(
			this._isArchived.read(reader) || sessionIsArchived.read(reader),
			applyConnectionInteractivity(this._interactivity.read(reader), sessionIsReadOnly.read(reader), allowOfflineDrafts.read(reader))));
		const capabilities = summary.origin?.kind === ProtocolChatOriginKind.Tool
			? constObservable<IChatCapabilities>({ canRename: false, canArchive: false, canDelete: false })
			: derived<IChatCapabilities>(reader => ({ ...DEFAULT_CHAT_CAPABILITIES, canArchive: canArchive.read(reader) }));
		const ownWorkingDirectories = derived(this, reader => {
			const workingDirectories = this._workingDirectories.read(reader);
			return workingDirectories && withoutScratchFolders(workingDirectories.map(directory => workingDirectoryUris.fromAgentHost(URI.parse(directory))), output?.scratchFolders.read(reader));
		});
		this.chat = {
			resource,
			...(this.agentProvider ? { harness: toAgentHostChatHarness(this.agentProvider) } : {}),
			createdAt: modifiedAt ?? createdAtFallback,
			workspace: this._withDetails(workspace),
			ownWorkingDirectories: this._withDetails(ownWorkingDirectories),
			title: this._withDetails(this._title),
			updatedAt: this._withDetails(this._updatedAt),
			status: toPresentedSessionStatus(this, status, connectionStatus),
			changes: createChangesObservable(changesets),
			changesets,
			// Catalog-backed, so session lists can read it without acquiring chat details.
			changesSummary: this._changesSummary,
			lastTurnChanges: output?.lastTurnChanges,
			customizations: output?.customizations,
			canvases: output?.canvases,
			onDidChangeCanvasDefinitions: output?.onDidChangeCanvasDefinitions,
			observeCanvases: output?.observeCanvases,
			observeChanges: output?.observeChanges,
			backgroundShells,
			checkpoints: observableValue(this, undefined),
			modelId: this._withDetails(this._modelId),
			modelSource: this._withDetails(this._modelSource),
			mode: this._withDetails(this._mode),
			// Reads the catalog-backed workspace so session lists do not acquire chat details.
			completedStateIcon: output ? derived(this, reader => output.getPullRequestIcon(reader, workspace.read(reader))) : undefined,
			isArchived: this._isArchived,
			isRead: this._isRead,
			// Archived or replay-only chats must not expose mutating controls.
			interactivity,
			description: this._withDetails(this._description),
			lastTurnEnd: this._withDetails(this._lastTurnEnd),
			origin: summary.origin ? {
				kind: toSessionChatOriginKind(summary.origin.kind),
				parentChat,
				...((summary.origin.kind === ProtocolChatOriginKind.Fork || summary.origin.kind === ProtocolChatOriginKind.SideChat) ? { turnId: summary.origin.turnId } : {}),
				...(summary.origin.kind === ProtocolChatOriginKind.SideChat && summary.origin.selection ? { selection: toSessionSideChatSelection(summary.origin.selection) } : {}),
			} : undefined,
			capabilities,
		};
	}

	private _withDetails<T>(observable: IObservable<T>): IObservable<T> {
		const onDidChange = Event.fromObservableLight(observable);
		return observableFromEvent(this, listener => {
			const store = new DisposableStore();
			store.add(this._acquireDetails());
			store.add(onDidChange(listener));
			return store;
		}, () => observable.get());
	}

	update(summary: ChatSummary, supportsChatReadState: boolean = true): void {
		const modifiedAt = new Date(summary.modifiedAt);
		this._movable = summary.movable === true;
		transaction(tx => {
			this._title.set(summary.title || localize('newChatTab', "New Chat"), tx);
			const status = mapProtocolStatus(summary.status);
			this._status.set(status, tx);
			if (status !== SessionStatus.Completed) {
				// The host reports a turn (running, waiting or failed): another client sent the first message.
				this._isNew.set(false, tx);
			}
			this._updatedAt.set(modifiedAt, tx);
			this._workingDirectories.set(summary.workingDirectories, tx);
			this._description.set(summary.activity ? new MarkdownString().appendText(summary.activity) : undefined, tx);
			this._lastTurnEnd.set(modifiedAt, tx);
			this._interactivity.set(toChatInteractivity(summary.interactivity), tx);
			this._isArchived.set(isSessionStatusArchived(summary.status), tx);
			if (supportsChatReadState) {
				this._isRead.set(isSessionStatusRead(summary.status), tx);
			}
			this._setChangesSummary(summary.changes, tx);
		});
	}

	/**
	 * Applies lightweight catalog metadata from a session listing, root summary
	 * update, or the persisted cache. Fields the source does not carry keep
	 * their last known values.
	 */
	updateCatalogMetadata(metadata: IAgentSessionChatMetadata, tx?: ITransaction): void {
		this._title.set(metadata.summary || localize('newChatTab', "New Chat"), tx);
		this._interactivity.set(toChatInteractivity(metadata.interactivity), tx);
		this._isArchived.set(metadata.archived === true, tx);
		if (metadata.isRead !== undefined) {
			this._isRead.set(metadata.isRead, tx);
		}
		if (metadata.status !== undefined) {
			this._status.set(mapProtocolStatus(metadata.status), tx);
		}
		if (metadata.modifiedTime !== undefined) {
			const modifiedAt = new Date(metadata.modifiedTime);
			this._updatedAt.set(modifiedAt, tx);
			this._lastTurnEnd.set(modifiedAt, tx);
		}
		if (metadata.workingDirectories !== undefined) {
			this._workingDirectories.set(metadata.workingDirectories, tx);
		}
		this._setChangesSummary(metadata.changes, tx);
	}

	/** The chat's own working directories from its summary; `undefined` when it works in its session's. */
	get ownWorkingDirectories(): readonly string[] | undefined {
		return this._workingDirectories.get();
	}

	toMetadata(): IAgentSessionChatMetadata {
		const changes = this._changesSummary.get();
		const workingDirectories = this._workingDirectories.get();
		const metadata: IAgentSessionChatMetadata = {
			chat: this.backendUri,
			summary: this._title.get(),
			kind: 'peer',
			origin: this._origin,
			...(this._reportedProvider !== undefined ? { provider: this._reportedProvider } : {}),
			interactivity: toProtocolChatInteractivity(this._interactivity.get()),
			archived: this._isArchived.get(),
			isRead: this._isRead.get(),
			...(changes ? {
				changes: {
					additions: changes.additions,
					deletions: changes.deletions,
					files: changes.files,
				}
			} : {}),
			modifiedTime: this._updatedAt.get()?.getTime(),
			...(workingDirectories !== undefined ? { workingDirectories } : {}),
		};
		return metadata;
	}

	/** Keeps the last known counts when an update does not carry them. */
	private _setChangesSummary(changes: ChangesSummary | undefined, tx: ITransaction | undefined): void {
		if (changes) {
			this._changesSummary.set(toSessionChangesSummary(changes), tx);
		}
	}

	/** Optimistically update the chat title ahead of the host's `chatUpdated`. */
	setTitle(title: string): void {
		this._title.set(title || localize('newChatTab', "New Chat"), undefined);
	}

	setRead(isRead: boolean, tx?: ITransaction): void {
		this._isRead.set(isRead, tx);
	}

	/** Present as `Untitled` until the first request is sent so the view shows the composer. */
	markNew(): void {
		this._isNew.set(true, undefined);
	}

	/** Clear the `new` presentation after the first request is sent. */
	markSent(): void {
		this._isNew.set(false, undefined);
	}

	setModelId(modelId: string | undefined, source: ChatModelSource): void {
		// One update: a model and where it came from are only meaningful as a pair, and an
		// observer woken by half of it would act on a model credited to the wrong source.
		transaction(tx => {
			this._modelSource.set(modelId ? source : undefined, tx);
			this._modelId.set(modelId, tx);
		});
	}

	setAgent(agent: ISessionAgentRef | undefined): void {
		this._mode.set(agent ? { id: agent.uri, kind: AGENT_MODE_KIND } : undefined, undefined);
	}
}

/**
 * Adapts an {@link IAgentSessionMetadata} into an {@link ISession} for the
 * sessions UI. A single concrete class for both local and remote agent
 * hosts — variation flows through {@link IAgentHostAdapterOptions}.
 */
export function toSessionChatOriginKind(kind: string): ChatOriginKind {
	switch (kind) {
		case ChatOriginKind.Tool:
			return ChatOriginKind.Tool;
		case ChatOriginKind.Fork:
			return ChatOriginKind.Fork;
		case ChatOriginKind.SideChat:
			return ChatOriginKind.SideChat;
		default:
			return ChatOriginKind.User;
	}
}

function toSessionSideChatSelection(selection: { text: string; responsePartId?: string }): ISideChatSelection {
	return {
		text: selection.text,
		...(selection.responsePartId ? { responsePartId: selection.responsePartId } : {}),
	};
}

interface IShownSession {
	readonly session: ISession;
	readonly chat: IChat | undefined;
}

/** The sessions shown anywhere, in the grid of the Sessions part or in windows of their own, with the chat each host shows. */
function readShownSessions(sessionHostService: ISessionHostService, reader: IReader): readonly IShownSession[] {
	const shown: IShownSession[] = [];
	for (const host of sessionHostService.hosts.read(reader)) {
		const session = host.kind !== SessionHostKind.AutomationDialog ? host.session.read(reader) : undefined;
		if (session) {
			shown.push({ session, chat: host.chat.read(reader) });
		}
	}
	return shown;
}

/** Whether a window, the main one or a chat window, shows the session. */
function isShownInWindow(sessionHostService: ISessionHostService, resource: URI, reader: IReader): boolean {
	return sessionHostService.hosts.read(reader).some(host =>
		(host.kind === SessionHostKind.MainWindow || host.kind === SessionHostKind.ChatWindow) && isEqual(host.session.read(reader)?.resource, resource));
}

/**
 * The catalogue entries of the changesets a repository's own scope has, by changeset id, named as the chats' are: those of
 * its Git state, its Branch changeset (its branch, base branch and pull request) and its Uncommitted changeset (whose
 * Commit commits that repository's changes only). Its other changesets are its chats'.
 */
const REPOSITORY_CHANGESET_ENTRIES: ReadonlyMap<string, (owner: string) => IAgentHostChangeset> = new Map([
	[BRANCH_CHANGES_CHANGESET_ID, owner => ({ label: branchChangesetLabel(), uriTemplate: buildBranchChangesetUri(owner), changeKind: ChangesetKind.Branch })],
	[UNCOMMITTED_CHANGES_CHANGESET_ID, buildUncommittedChangeset],
]);

export class AgentHostSessionAdapter extends Disposable implements ISession {

	readonly sessionId: string;
	readonly resource: URI;
	readonly providerId: string;
	annotations: SessionSummary['annotations'];
	readonly sessionType: string;
	readonly harness: string;
	readonly environment: string;
	readonly application: IObservable<ISessionApplication>;
	private readonly _legacyInitiator: Implementation;
	readonly icon: ThemeIcon;
	readonly createdAt: Date;
	readonly workspace: ISettableObservable<ISessionWorkspace | undefined>;
	readonly isQuickChat: IObservable<boolean>;
	private readonly _origin = observableValue<SessionOrigin | undefined>(this, undefined);
	readonly isAutomation = derived(this, reader => this._origin.read(reader)?.kind === SessionOriginKind.Automation);
	readonly isScheduledChat = derived(this, reader => isAgentHostScheduledChatOrigin(this._origin.read(reader)));
	readonly isExternal: IObservable<boolean>;
	readonly webUrl: IObservable<URI | undefined> | undefined;
	readonly remoteConnectionStatus: IObservable<SessionRemoteConnectionStatus> | undefined;
	readonly createdBySession: IObservable<ISessionCreationReference | undefined>;
	/** See {@link ISession.worktreePending}. */
	readonly worktreePending: IObservable<boolean>;
	readonly title: ISettableObservable<string>;
	private _titleIsExplicit = false;
	readonly updatedAt: ISettableObservable<Date>;
	readonly status: ISettableObservable<SessionStatus>;
	readonly completedStateIcon: IObservable<ThemeIcon | undefined>;
	readonly modelId: ISettableObservable<string | undefined>;
	readonly modelSource: ISettableObservable<ChatModelSource | undefined>;
	modelSelection: ModelSelection | undefined;
	readonly mode: ISettableObservable<{ readonly id: string; readonly kind: string } | undefined>;
	readonly loading: IObservable<boolean>;
	readonly isArchived = observableValue('isArchived', false);
	/** See {@link ISession.archivePending}. */
	readonly archivePending = observableValue('archivePending', false);
	// Read/unread state is owned by the provider and backed by the agent host
	// protocol's `IsRead` status bit (persisted as session metadata). It is
	// seeded from the session metadata, kept in sync with protocol updates, and
	// mutated via {@link BaseAgentHostSessionsProvider.setSessionReadState}.
	readonly isRead = observableValue('isRead', true);
	readonly description: IObservable<IMarkdownString | undefined>;
	readonly lastTurnEnd: ISettableObservable<Date | undefined>;
	readonly gitHubInfo: IObservable<IGitHubInfo | undefined>;

	readonly mainChat: IObservable<IChat>;
	readonly chats: IObservable<readonly IChat[]>;
	/**
	 * Capabilities combine provider-local policy with the connection's live root
	 * state. Advertised agent capabilities re-emit after hydration; provider-local
	 * capabilities remain available independently of root-state availability.
	 * `supportsRename`/`supportsDelete` are always supported.
	 */
	readonly capabilities: IObservable<ISessionCapabilities>;

	/**
	 * The default chat (resource == this session's resource). Always present;
	 * for single-chat sessions it is the only chat and `chats === [it]`.
	 */
	private readonly _defaultChat: IChat;
	/**
	 * The session's live output observables (per-chat last-turn changes and
	 * customizations), parsed from the active-session subscriptions and shared by
	 * the default chat and every peer chat so each chat's status pills reflect
	 * that chat's own last turn.
	 */
	private readonly _sessionOutput: ISessionOutputObs;
	/**
	 * Independent title override for the default chat tab. `undefined` means the
	 * default chat inherits the session title; a non-empty value means the user
	 * (or host) renamed the default chat independently of the session.
	 */
	private readonly _defaultChatTitleOverride = observableValue<string | undefined>('defaultChatTitleOverride', undefined);
	/**
	 * Independent status override for the default chat tab. `undefined` means the
	 * default chat reflects the aggregated session status (the single-chat case,
	 * where they are equivalent); a defined value means a multi-chat session, so
	 * the default chat shows its own status rather than the session aggregate
	 * (which may have been promoted by a running peer chat).
	 */
	private readonly _defaultChatStatusOverride = observableValue<SessionStatus | undefined>('defaultChatStatusOverride', undefined);
	private readonly _defaultChatIsReadOverride = observableValue<boolean | undefined>('defaultChatIsReadOverride', undefined);
	private readonly _defaultChatBackendUri = observableValue<URI | undefined>(this, undefined);
	/** The backend URI of the session's default chat, once its catalog or listing names one. */
	readonly defaultChatBackendUri: IObservable<URI | undefined> = this._defaultChatBackendUri;
	private readonly _defaultChatUpdatedAt: ISettableObservable<Date | undefined>;
	private readonly _hasMultipleChats: ISettableObservable<boolean>;
	private readonly _aggregateChatResources = new ResourceSet();
	private readonly _defaultChatWorkingDirectories = observableValueOpts<readonly string[] | undefined>({ owner: this, debugName: 'defaultChatWorkingDirectories', equalsFn: structuralEquals }, undefined);
	private readonly _defaultChatWorkspace: IObservable<ISessionWorkspace | undefined>;
	/** GitHub info per folder, keyed by working-directory key and created on demand. */
	private readonly _folderGitHubInfos = new Map<string, IObservable<IGitHubInfo | undefined>>();
	/** The session folder's GitHub repository, whose recorded links the other folders leave to it. */
	private readonly _sessionFolderRepository: IObservable<IGitHubRepository | undefined>;
	/**
	 * The chats that recorded each pull request, by link key. A tool chat is
	 * not listed, so its pull requests belong to the chat that started it. An
	 * owner that is not a listed chat is kept, so no listed chat claims its
	 * pull request; a record without an owner belongs to the main chat. When a
	 * pull request is an artifact of some chat, only those chats own it; the
	 * others merely reference it.
	 */
	private readonly _pullRequestOwners = derivedOpts<ReadonlyMap<string, readonly string[]>>({
		owner: this,
		equalsFn: (a, b) => a.size === b.size && [...a].every(([key, owners]) => arrayEquals(owners, b.get(key) ?? [])),
	}, reader => {
		const chats = this._chatsObs.read(reader);
		const referenceOwners = new Map<string, string[]>();
		const artifactOwners = new Map<string, string[]>();
		for (const artifact of this.artifacts.read(reader)) {
			if (artifact.kind !== SessionArtifactKind.PullRequest || !artifact.link) {
				continue;
			}
			let owner = artifact.chat ?? this.resource;
			for (let depth = 0; depth < chats.length; depth++) {
				const chat = chats.find(candidate => isEqual(candidate.resource, owner));
				if (chat?.origin?.kind !== ChatOriginKind.Tool || !chat.origin.parentChat) {
					break;
				}
				owner = chat.origin.parentChat;
			}
			const key = linkKey(artifact.link.toString());
			for (const target of artifact.isArtifact ? [referenceOwners, artifactOwners] : [referenceOwners]) {
				const owners = target.get(key) ?? [];
				if (!owners.includes(owner.toString())) {
					owners.push(owner.toString());
				}
				target.set(key, owners);
			}
		}
		for (const [key, owners] of artifactOwners) {
			referenceOwners.set(key, owners);
		}
		return referenceOwners;
	});
	/** Whether this session was created with worktree isolation. */
	private readonly _worktreeIsolation = observableValue<boolean>('worktreeIsolation', false);
	/** Interactivity of the default chat. Driven from the default chat's protocol summary. */
	private readonly _defaultChatInteractivity = observableValue<ChatInteractivity>('defaultChatInteractivity', ChatInteractivity.Full);
	private readonly _defaultChatChangesSummary = observableValueOpts<ISessionChangesSummary | undefined>({ equalsFn: structuralEquals }, undefined);
	private readonly _mainChatObs: ISettableObservable<IChat>;
	private readonly _chatsObs: ISettableObservable<readonly IChat[]>;
	/** Additional (non-default) peer chats keyed by chatId. */
	private readonly _additionalChats = this._register(new DisposableMap<string, AdditionalChat>());
	private readonly _sessionOutputCache = new Map<string, unknown>();
	private _chatOutputResources = new ResourceSet();
	/** Chat ids that have not yet sent their first request (presented as `Untitled`). */
	private readonly _newChatIds = new Set<string>();
	/**
	 * The model each peer chat was given, and where it came from, keyed by chat id.
	 *
	 * Held outside {@link _additionalChats} because that map is rebuilt from session state: a chat
	 * created locally can have its model set before the state carrying it arrives, and the entry
	 * that write would have landed on may not exist yet. Seeding from here at construction keeps
	 * the selection — and the record of where it came from, which the model-picker's precedence
	 * depends on — from being silently dropped.
	 */
	private readonly _chatModelSelections = new Map<string, { readonly modelId: string | undefined; readonly source: ChatModelSource }>();
	/**
	 * The last {@link SessionState} applied to the chat catalog, retained so the
	 * catalog can be re-reconciled when {@link capabilities} change after the
	 * fact.
	 */
	private _lastCatalogState: SessionState | undefined;
	private readonly _chatCatalogCapabilitiesObserver = this._register(new MutableDisposable());
	private readonly _supportsChatArchive: IObservable<boolean>;
	private readonly _supportsChatReadState: IObservable<boolean>;
	private readonly _resourceScheme: string;

	readonly agentProvider: string;
	/**
	 * This session's URI as the host's registry is keyed by it, which may use a different scheme
	 * than {@link agentProvider} (cloud sandbox: provider `copilot`, backend `ahp-session:/<id>`).
	 * Every backend call must address the session by this URI.
	 */
	readonly backendUri: URI;

	// Retained so we can rebuild `workspace` when session state changes via
	// actions dispatched on session open (without a full list refresh).
	// See `_applySessionMetadataFromState` / `applySessionStateMetadata`.
	private _project: IAgentSessionMetadata['project'];
	/** Discovery-owned field baselines, persisted separately from authoritative host metadata. */
	discoveryMetadata: IAgentHostSessionDiscoveryMetadata | undefined;
	private _workingDirectories: readonly URI[] | undefined;
	/** Working-directory set used to resolve session customizations. */
	get workingDirectories(): readonly URI[] { return this._workingDirectories ?? []; }
	// The directory that the current `mode` custom-agent URI is rooted at. Used to
	// compute the agent's repo-relative path so the selection can be rebased onto
	// its worktree twin when the session relocates into an isolated worktree (see
	// `reconcileSelectedAgent`).
	private _agentBaseDir: URI | undefined;
	private _meta: SessionMeta | undefined;
	/** The latest session metadata used to build startup-cache presentation state. */
	get sessionMeta(): SessionMeta {
		return withSessionInitiator(this._meta, readSessionInitiator({ _meta: this._meta }) ?? this._legacyInitiator);
	}
	/** Settable so authoritative session metadata can change the session kind in place. */
	private readonly _isQuickChat: ISettableObservable<boolean>;
	/** Session-kind strategy (quick chat vs. workspace), derived from {@link _isQuickChat}. */
	private get _kind(): IAgentHostSessionKind { return sessionKind(this._isQuickChat.get()); }
	/**
	 * Observable mirror of {@link _meta}, kept in sync with every write to
	 * `_meta` so reactive derivations (notably {@link gitHubInfo}) re-fire
	 * when git / GitHub state arrives (or changes). The host treats the
	 * session-state and session-summary `_meta` as the same bag, so both git
	 * state and GitHub state live here.
	 */
	private readonly _metaObs: ISettableObservable<SessionMeta | undefined>;

	/**
	 * The session's host scratch folders (`vscode.scratchFolders`), mapped like its working directories; `undefined`
	 * when the host reports none. Read once per `_meta` change; scratch folders are never shown or used as roots.
	 */
	private readonly _scratchFolders: IObservable<ResourceSet | undefined>;

	/** Artifacts recorded by the agent, derived from the session's `_meta` bag. */
	readonly artifacts: IObservable<readonly ISessionArtifact[]>;

	private _activity: ISettableObservable<string | undefined>;

	private readonly _changesSummary = observableValueOpts<ISessionChangesSummary | undefined>({ equalsFn: structuralEquals }, undefined);
	get changesSummary(): IObservable<ISessionChangesSummary | undefined> { return this._changesSummary; }
	/**
	 * Sets the aggregate change chip. Callers inside a transaction MUST pass it
	 * — a `set` without one builds and finishes its own transaction, notifying
	 * observers before the enclosing update has applied its remaining fields.
	 */
	setChangesSummary(changes: ChangesSummary | undefined, tx?: ITransaction): boolean {
		if (!changes) {
			return false;
		}

		// A reported zero summary is authoritative, so it must replace an unset one;
		// otherwise readers fall back to the main chat's changes, which only load
		// while the session is active.
		const changesSummary = toSessionChangesSummary(changes);
		if (structuralEquals(this._changesSummary.get(), changesSummary)) {
			return false;
		}

		this._changesSummary.set(changesSummary, tx);

		return true;
	}

	readonly isActiveSessionObs: IObservable<boolean>;
	/** How many presentations outside a window, such as Changes editors, observe the changes of any of this session's chats. */
	private readonly _externalChangesObservers = observableValue(this, 0);
	/** The changesets of the session's repositories on their own, by changeset id and working-directory scope id: created when first asked for. */
	private readonly _repositoryChangesets = new Map<string, ISessionChangeset>();

	constructor(
		metadata: IAgentSessionMetadata,
		providerId: string,
		resourceScheme: string,
		logicalSessionType: string,
		private readonly _options: IAgentHostAdapterOptions,
		chatCatalogLoading: IObservable<boolean>,
		private readonly _acquireChatDetails: (sessionId: string) => IDisposable,
		@IGitHubService private readonly _gitHubService: IGitHubService,
		@ISessionHostService private readonly _sessionHostService: ISessionHostService,
		@IPullRequestIconCache private readonly _pullRequestIconCache: IPullRequestIconCache,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
	) {
		super();
		const rawId = AgentSession.id(metadata.session);
		const agentProvider = metadata.provider ?? AgentSession.provider(metadata.session);
		if (!agentProvider) {
			throw new Error(`Agent session URI has no provider scheme: ${metadata.session.toString()}`);
		}
		this.agentProvider = agentProvider;
		this.backendUri = metadata.session;
		this.annotations = metadata.annotations;
		this.resource = _options.resource ?? metadata.session.with({ scheme: resourceScheme });
		this._resourceScheme = resourceScheme;
		this.sessionId = toSessionId(providerId, this.resource);
		this.providerId = providerId;
		this.sessionType = logicalSessionType;
		this.harness = toAgentHostChatHarness(metadata.provider ?? agentProvider);
		this.environment = _options.environment;
		this._isQuickChat = observableValue('isQuickChat', readSessionWorkspaceless(metadata._meta));
		this.icon = _options.icon;
		this.createdAt = new Date(metadata.startTime);
		this.title = observableValue('title', metadata.summary || `Session ${rawId.substring(0, 8)}`);
		this.updatedAt = observableValue('updatedAt', new Date(metadata.modifiedTime));
		this.modelSelection = undefined;
		this.status = observableValue<SessionStatus>('status', metadata.status !== undefined ? mapProtocolStatus(metadata.status) : SessionStatus.Completed);
		this.modelId = observableValue<string | undefined>('modelId', undefined);
		this.modelSource = observableValue<ChatModelSource | undefined>('modelSource', undefined);
		this.mode = observableValueOpts<{ readonly id: string; readonly kind: string } | undefined>({ owner: this, debugName: 'mode', equalsFn: structuralEquals }, undefined);
		this.lastTurnEnd = observableValue('lastTurnEnd', metadata.modifiedTime ? new Date(metadata.modifiedTime) : undefined);
		this._activity = observableValue('activity', metadata.activity);
		this._project = metadata.project;
		this._workingDirectories = metadata.workingDirectories;

		this._meta = metadata._meta;
		this.setOrigin(metadata.origin);
		this._metaObs = observableValue<SessionMeta | undefined>('agentHostSessionMeta', this._meta);
		const scratchFolders = derivedOpts<readonly string[]>({ owner: this, equalsFn: arrayEquals }, reader => readSessionScratchFolders(this._metaObs.read(reader)));
		this._scratchFolders = derived(this, reader => {
			const folders = scratchFolders.read(reader);
			return folders.length > 0 ? new ResourceSet(this._workingDirectoriesFromAgentHost(folders)) : undefined;
		});
		this.isExternal = _options.externalSessionState?.(this.resource, this._store)
			?? derived(this, reader => readSessionExternal(this._metaObs.read(reader)));
		const webUrl = _options.webUrl?.(this.resource);
		this.webUrl = webUrl && constObservable(webUrl);
		this._legacyInitiator = getLegacySessionInitiator(this.harness, this.isExternal.get());
		this.application = derivedOpts<ISessionApplication>({ owner: this, equalsFn: structuralEquals }, reader => {
			const initiator = readSessionInitiator({ _meta: this._metaObs.read(reader) }) ?? this._legacyInitiator;
			return getSessionApplication(initiator.name, initiator.title);
		});
		const connectionStatus = _options.connectionStatus;
		this.remoteConnectionStatus = toSessionRemoteConnectionStatus(this, connectionStatus);
		// Re-evaluates when any session's state changes; equal references do not notify observers.
		this.createdBySession = derivedOpts<ISessionCreationReference | undefined>({
			owner: this,
			equalsFn: (a, b) => a === b || (!!a && !!b && isEqual(a.session, b.session) && isEqual(a.chat, b.chat) && a.turnId === b.turnId),
		}, reader => {
			const meta = this._metaObs.read(reader);
			const creationReference = readSessionCreationReference(meta);
			const remoteOrigin = readRemoteSessionOrigin({ _meta: meta });
			if (remoteOrigin) {
				return { session: URI.parse(remoteOrigin.session), chat: URI.parse(remoteOrigin.chat), turnId: creationReference?.turnId };
			}
			if (!creationReference) {
				return undefined;
			}
			// Read first: it re-evaluates this as the host advertises sessions, such as a creator not known yet
			const sourceDefaultChat = this._options.getBackendDefaultChat(URI.parse(creationReference.session), reader);
			const session = this._options.mapBackendSessionResource(URI.parse(creationReference.session));
			if (!session) {
				return undefined;
			}
			const chat = creationReference.chat === undefined
				? undefined
				: creationReference.chat === sourceDefaultChat ? session : session.with({ fragment: getAgentHostChatId(creationReference.chat) });
			return { session, chat, turnId: creationReference.turnId };
		});
		this.artifacts = derivedOpts<readonly ISessionArtifact[]>({ owner: this, equalsFn: structuralEquals }, reader => {
			const meta = this._metaObs.read(reader);
			const defaultChatBackendUri = this._defaultChatBackendUri.read(reader);
			const chats = this._chatsObs.read(reader);
			// Artifact owners use host chat URIs; shared consumers compare UI chat resources.
			return partitionSessionArtifacts(meta, this._options.mapDiffUri).entries.map(({ artifact }) => {
				if (!artifact.chat) {
					return artifact;
				}
				const chat = isEqual(artifact.chat, defaultChatBackendUri)
					? this.resource
					: chats.find(chat => isEqual(this.getBackendChatResource(chat.resource), artifact.chat))?.resource;
				return chat ? { ...artifact, chat } : artifact;
			});
		});

		const sessionFolderGitHubInfo = derivedOpts<IGitHubInfo | undefined>({
			equalsFn: isGitHubInfoEqual
		}, reader => {
			const workingDirectory = this._getSessionFolderWorkingDirectory(reader);
			return toGitHubInfo(this._metaObs.read(reader), workingDirectory ? URI.parse(workingDirectory) : undefined, this._getSessionFolderKey(reader), true);
		});
		// Read without the live presentation, so other folders do not keep the session folder's pull request models alive.
		this._sessionFolderRepository = derivedOpts<IGitHubRepository | undefined>({ owner: this, equalsFn: structuralEquals }, reader => {
			const info = sessionFolderGitHubInfo.read(reader);
			return info ? { owner: info.owner, repo: info.repo } : undefined;
		});
		this.gitHubInfo = this._presentGitHubInfo(sessionFolderGitHubInfo);
		this.completedStateIcon = derived(this, reader => {
			const sourceControlState = readSessionSourceControlState(this._metaObs.read(reader));
			if (sourceControlState?.latestOutcome === SessionSourceControlOutcome.Merge) {
				return { ...Codicon.gitMerge, color: themeColorFromId('charts.purple') };
			}
			return this._defaultChat.completedStateIcon?.read(reader);
		});

		const initialWorkspace = this._computeWorkspace();
		this.workspace = observableValue('workspace', initialWorkspace);
		this.isQuickChat = this._isQuickChat;
		// Until the host reports the worktree, the workspace is still the checkout it was started from.
		this.worktreePending = derived(this, reader =>
			this._worktreeIsolation.read(reader)
			&& !this.workspace.read(reader)?.folders.some(folder => !!folder.gitRepository?.workTreeUri));
		this.loading = derived(this, reader => {
			const visible = readShownSessions(_sessionHostService, reader).some(({ session }) => isEqual(session.resource, this.resource));
			return _options.loading.read(reader) || (visible && chatCatalogLoading.read(reader));
		});
		this.description = derivedOpts<IMarkdownString | undefined>({ owner: this, equalsFn: markdownStringEquals }, reader => {
			const status = this.status.read(reader);
			if (status === SessionStatus.InProgress || status === SessionStatus.NeedsInput) {
				const activity = this._activity.read(reader);
				if (activity) {
					return new MarkdownString().appendText(activity);
				}
			}

			return undefined;
		});

		if (isSessionStatusArchived(metadata.status)) {
			this.isArchived.set(true, undefined);
		}

		if (metadata.status !== undefined) {
			this.isRead.set(isSessionStatusRead(metadata.status), undefined);
		}

		// Also while the main window shows it, or a chat window does, when another one is the active session.
		this.isActiveSessionObs = derived(this, reader => isShownInWindow(this._sessionHostService, this.resource, reader));

		// Set the changes summary from the aggregate. While the session is active,
		// the changes summary will be updated through the session changeset changes.
		// As soon as the session is no longer active, the changes summary will be
		// updated from `metadata.changes` (mirroring `SessionSummary.changes`).
		this.setChangesSummary(metadata.changes);
		// The last turn's changes and the chat customizations, parsed from the
		// chat-state turns. Computed lazily from the same active-session
		// subscriptions used for changes.
		const sessionOutput = createSessionOutputObs(
			this.backendUri,
			this._options,
			this.isActiveSessionObs,
			this.isArchived,
			this.workspace,
			this._sessionOutputCache,
		);
		this._sessionOutput = sessionOutput;

		const defaultChatStatus = derived(this, reader => this._defaultChatStatusOverride.read(reader) ?? this.status.read(reader));
		const defaultChatIsRead = derived(this, reader => this._defaultChatIsReadOverride.read(reader) ?? this.isRead.read(reader));
		const defaultChatWorkspace = this._defaultChatWorkspace = derived(this, reader => {
			const workingDirectories = this._defaultChatWorkingDirectories.read(reader);
			const gitState = this._getChatScopeGitState(reader, workingDirectories);
			return buildAgentHostChatWorkspaceWithScratchFolders(
				this.workspace.read(reader),
				workingDirectories && this._workingDirectoriesFromAgentHost(workingDirectories),
				this._scratchFolders.read(reader),
				folders => this._buildOwnWorkspace(folders, gitState),
				this._getFolderGitHubInfoResolver(reader),
				gitState,
				false,
			);
		});
		const defaultChatChangesGate = this._createObservedSubscriptionGate(true);
		const sessionStateObs = createActiveSessionSubscriptionObs<SessionState>(
			this._options,
			defaultChatChangesGate.subscribed,
			StateComponents.Session,
			constObservable(this.backendUri),
		);
		const defaultChatUriObs = derivedOpts<URI | undefined>({ owner: this, equalsFn: isEqual }, reader => {
			const state = sessionStateObs.read(reader).read(reader);
			const resource = state && !(state instanceof Error) ? state.defaultChat : undefined;
			return resource ? URI.parse(resource) : undefined;
		});
		const defaultChatChangesets = createChatChangesets(
			this.backendUri,
			defaultChatUriObs,
			this._options,
			defaultChatChangesGate.subscribed,
			this._createChatCurrentTurnChangesObservable(defaultChatUriObs),
		);
		const defaultChatChanges = createChangesObservable(defaultChatChangesets);
		const hasMultipleChats = metadata.chats?.some(chat => chat.kind === 'peer') === true;
		this._hasMultipleChats = observableValue('hasMultipleChats', hasMultipleChats);
		this._aggregateChatResources.add(this.resource);
		this._defaultChatUpdatedAt = observableValueOpts<Date | undefined>({ owner: this, debugName: 'defaultChatUpdatedAt', equalsFn: dateEquals }, hasMultipleChats ? undefined : this.updatedAt.get());
		const mainChat: IChat = {
			resource: this.resource,
			harness: this.harness,
			createdAt: this.createdAt,
			workspace: defaultChatWorkspace,
			ownWorkingDirectories: derived(this, reader => {
				const workingDirectories = this._defaultChatWorkingDirectories.read(reader);
				return workingDirectories && withoutScratchFolders(this._workingDirectoriesFromAgentHost(workingDirectories), this._scratchFolders.read(reader));
			}),
			title: this._options.useSessionTitleForDefaultChat ? this.title : derived(this, reader => this._defaultChatTitleOverride.read(reader) ?? this.title.read(reader)),
			updatedAt: this._withChatDetails(this._defaultChatUpdatedAt),
			status: toPresentedSessionStatus(this, defaultChatStatus, this._options.preserveStatusWhenDisconnected ? undefined : connectionStatus),
			changes: defaultChatChanges,
			changesets: defaultChatChangesets,
			changesSummary: this._defaultChatChangesSummary,
			lastTurnChanges: derived(reader => {
				const chatUri = defaultChatUriObs.read(reader);
				return chatUri ? sessionOutput.getLastTurnChanges(chatUri).read(reader) : [];
			}),
			customizations: derived(reader => {
				const chatUri = defaultChatUriObs.read(reader);
				return chatUri ? sessionOutput.getChatCustomizations(chatUri).read(reader) : [];
			}),
			...this._createChatCanvases(),
			observeChanges: defaultChatChangesGate.observe,
			backgroundShells: this._createChatBackgroundShellsObservable(defaultChatUriObs),
			checkpoints: observableValue(this, undefined),
			modelId: this.modelId,
			modelSource: this.modelSource,
			mode: this.mode,
			completedStateIcon: derived(this, reader => this._getChatPullRequestIcon(reader, this.resource, defaultChatWorkspace.read(reader))),
			isArchived: this.isArchived,
			isRead: defaultChatIsRead,
			// Archived or replay-only chats must not expose mutating controls.
			interactivity: derived(this, reader => effectiveChatInteractivity(
				this.isArchived.read(reader),
				applyConnectionInteractivity(this._defaultChatInteractivity.read(reader), this._options.readOnly?.read(reader) ?? false, this._options.allowOfflineDrafts?.read(reader) ?? false))),
			description: this.description,
			lastTurnEnd: this.lastTurnEnd,
		};
		this._defaultChat = mainChat;
		this._mainChatObs = observableValue<IChat>(this, mainChat);
		this._chatsObs = observableValueOpts<readonly IChat[]>({ owner: this, equalsFn: arrayEquals }, [mainChat]);
		this.mainChat = this._mainChatObs;
		this.chats = this._chatsObs;

		this._supportsChatArchive = derived(this, reader => {
			this._options.connectionStatus?.read(reader);
			const connection = this._options.getConnection();
			const initializeResult = connection?.initializeResult.read(reader);
			return !!initializeResult && isActionKnownToVersion({ type: ActionType.ChatIsArchivedChanged, isArchived: false }, initializeResult.protocolVersion);
		});
		this._supportsChatReadState = derived(this, reader => {
			this._options.connectionStatus?.read(reader);
			const connection = this._options.getConnection();
			const initializeResult = connection?.initializeResult.read(reader);
			return !!initializeResult && isActionKnownToVersion({ type: ActionType.ChatIsReadChanged, isRead: true }, initializeResult.protocolVersion);
		});
		this.capabilities = derivedOpts<ISessionCapabilities>({ owner: this, equalsFn: structuralEquals }, reader => {
			const agentCapabilities = this._options.agentCapabilities.read(reader)?.get(this.agentProvider);
			this._options.connectionStatus?.read(reader);
			const connection = this._options.getConnection(reader);
			connection?.initializeResult.read(reader);
			const supportsMultipleChats = agentCapabilities?.multipleChats !== undefined;
			const chatProviders = supportsMultipleChats ? this._options.chatProviders?.read(reader) : undefined;
			return {
				supportsRemoveArtifacts: !!connection?.removeSessionArtifact && supportsAgentHostArtifactRemoval(connection.initializeResult.read(reader)),
				supportsImport: this.isExternal.read(reader) && !!connection?.importSession && supportsAgentHostSessionImport(connection.initializeResult.read(reader)),
				...(connection?.artifactIntegrationTransport ? { supportsArtifactIntegrations: true } : {}),
				supportsCanvases: this._options.supportsCanvasPresentation?.(this.agentProvider, connection, reader) === true,
				supportsMultipleChats,
				// Only an agent of several working directories, and not a quick chat, which has no workspace and whose folders the host refuses
				...(this._options.supportsChatFolders && agentCapabilities?.multipleWorkingDirectories !== undefined && !this._isQuickChat.read(reader) ? { supportsChatFolders: true } : {}),
				...(chatProviders?.length ? { supportsChatHarnesses: chatProviders.map(toAgentHostChatHarness) } : {}),
				supportsIndependentChatReadState: this._supportsChatReadState.read(reader),
				supportsFork: agentCapabilities?.multipleChats?.fork ?? false,
				supportsSideChat: agentCapabilities?.multipleChats?.sideChat ?? false,
				supportsRename: true,
				supportsDelete: true,
			};
		});
		this.applyChatMetadata(metadata.chats);
	}

	/**
	 * The host working directory of the scope of `repositoryRoot` (see {@link getRepositoryScope}). Only a host that
	 * serves folder scopes (see {@link IAgentHostAdapterOptions.servesFolderScopes}) and records the session's folders on
	 * their own has them: with any other, the session's changes are its chats' only.
	 */
	private _getRepositoryScopeRoot(repositoryRoot: URI, reader?: IReader): string | undefined {
		const meta = reader ? this._metaObs.read(reader) : this._metaObs.get();
		if (!this._options.servesFolderScopes || !recordsSessionFolderScopes(meta)) {
			return undefined;
		}
		const scope = getRepositoryScope(reader ? this.workspace.read(reader) : this.workspace.get(), repositoryRoot, this._uriIdentityService.extUri);
		return scope ? this._workingDirectoryUris.toAgentHost(scope).toString() : undefined;
	}

	getRepositoryChangeset(repositoryRoot: URI, changesetId: string): ISessionChangeset | undefined {
		const buildEntry = REPOSITORY_CHANGESET_ENTRIES.get(changesetId);
		const hostRoot = buildEntry ? this._getRepositoryScopeRoot(repositoryRoot) : undefined;
		if (!buildEntry || hostRoot === undefined) {
			return undefined;
		}
		const scopeId = getWorkingDirectoryScopeId([hostRoot]);
		const key = `${changesetId}:${scopeId}`;
		let changeset = this._repositoryChangesets.get(key);
		if (!changeset) {
			const owner = buildFolderChangesetOwnerUri(this.backendUri.toString(), scopeId);
			// As the chats' changes: while a window shows the session, or a presentation outside one observes its changes
			const subscribed = derived(this, reader => this.isActiveSessionObs.read(reader) || this._externalChangesObservers.read(reader) > 0);
			const options: IAgentHostAdapterOptions = { ...this._options, onDidInvokeChangesetOperation: (operationId, metadata) => this._options.onDidInvokeChangesetOperation?.(operationId, metadata, true) };
			changeset = createChangesets(this.backendUri, options, subscribed, [buildEntry(owner)])[0];
			this._repositoryChangesets.set(key, changeset);
		}
		return changeset;
	}

	private _withChatDetails<T>(observable: IObservable<T>): IObservable<T> {
		const onDidChange = Event.fromObservableLight(observable);
		return observableFromEvent(this, listener => {
			const store = new DisposableStore();
			const details = store.add(new MutableDisposable());
			store.add(autorun(reader => {
				details.value = this._hasMultipleChats.read(reader) ? this._acquireChatDetails(this.sessionId) : undefined;
			}));
			store.add(onDidChange(listener));
			return store;
		}, () => observable.get());
	}

	/**
	 * Reconcile the per-chat catalog from an AHP {@link SessionState}.
	 *
	 * The default chat (resource == this session's resource) always maps to
	 * {@link _defaultChat}. Additional peer chats become their own {@link IChat}
	 * whose resource carries the chatId in the URI fragment so the chat view
	 * opens a distinct widget that the session handler routes to the matching
	 * chat channel.
	 *
	 * A non-default chat surfaces as a peer tab when the session supports
	 * multiple chats (the `copilotcli` case) OR when it is a subagent
	 * (tool-origin) chat. Subagent chats are always surfaced as read-only peers
	 * — independent of multi-chat support — so the user can review a worker's
	 * transcript (the agent-team pattern). Sessions with no surfaced peers
	 * degrade to `[defaultChat]`.
	 */
	applyChatCatalog(state: SessionState): void {
		this._lastCatalogState = state;
		if (this._chatCatalogCapabilitiesObserver.value) {
			this._applyChatCatalog(state);
		} else {
			this._chatCatalogCapabilitiesObserver.value = autorun(reader => {
				this.capabilities.read(reader);
				const currentState = this._lastCatalogState;
				if (currentState) {
					this._applyChatCatalog(currentState);
				}
			});
		}
	}

	applyChatMetadata(chats: readonly IAgentSessionChatMetadata[] | undefined, tx?: ITransaction): boolean {
		if (!chats) {
			return this._markSessionUnreadForUnreadChat(tx);
		}
		this._aggregateChatResources.clear();
		for (const chat of chats) {
			if (!isChatInSessionReadAggregate(chat.chat.toString(), chat.origin, chat.interactivity)) {
				continue;
			}
			const chatId = getAgentHostChatId(chat.chat);
			this._aggregateChatResources.add(chat.kind === 'default'
				? this.resource
				: this.resource.with({ fragment: chatId }));
		}
		const previousChats = this._chatsObs.get();

		const defaultChat = chats.find(chat => chat.kind === 'default');
		if (defaultChat) {
			this._defaultChatBackendUri.set(defaultChat.chat, tx);
		}
		this._defaultChatTitleOverride.set(defaultChat?.summary || undefined, tx);
		this._defaultChatInteractivity.set(toChatInteractivity(defaultChat?.interactivity), tx);
		if (defaultChat?.changes) {
			this._defaultChatChangesSummary.set(toSessionChangesSummary(defaultChat.changes), tx);
		}
		if (defaultChat?.workingDirectories !== undefined) {
			this._defaultChatWorkingDirectories.set(defaultChat.workingDirectories, tx);
		}

		const peerIds = chats
			.filter(chat => chat.kind === 'peer')
			.map(chat => getAgentHostChatId(chat.chat));
		const hasMultipleChats = peerIds.length > 0;
		const supportsChatReadState = this._supportsChatReadState.get();
		this._hasMultipleChats.set(hasMultipleChats, tx);
		if (!hasMultipleChats) {
			this._defaultChatStatusOverride.set(undefined, tx);
			this._defaultChatIsReadOverride.set(undefined, tx);
		} else {
			// Multiple chats: the default chat shows its own catalog status and time, not the session aggregate.
			if (defaultChat?.status !== undefined) {
				this._defaultChatStatusOverride.set(mapProtocolStatus(defaultChat.status), tx);
			}
			if (defaultChat?.modifiedTime !== undefined) {
				this._defaultChatUpdatedAt.set(new Date(defaultChat.modifiedTime), tx);
			}
			if (defaultChat?.isRead !== undefined) {
				this._defaultChatIsReadOverride.set(defaultChat.isRead, tx);
			} else if (!supportsChatReadState && this._defaultChatIsReadOverride.get() === undefined) {
				this._defaultChatIsReadOverride.set(false, tx);
			}
		}
		const survivingPeers = new Set(peerIds);
		const chatOutputResources = new ResourceSet(chats.map(chat => chat.chat));
		for (const [chatId, entry] of this._additionalChats) {
			if (entry.chat.origin?.kind === ChatOriginKind.Tool) {
				chatOutputResources.add(entry.backendUri);
			} else if (!survivingPeers.has(chatId)) {
				this._chatModelSelections.delete(chatId);
			}
		}
		this._updateChatOutputResources(chatOutputResources);

		const ordered: IChat[] = [];
		for (const chat of chats) {
			if (chat.kind === 'default') {
				ordered.push(this._defaultChat);
				continue;
			}
			const chatId = getAgentHostChatId(chat.chat);
			let entry = this._additionalChats.get(chatId);
			if (entry && entry.agentProvider !== (readChatMetadataProvider(chat) ?? this.agentProvider)) {
				// See `_applyChatCatalog`: the chat behind this id changed agent, so it is rebuilt.
				this._additionalChats.deleteAndDispose(chatId);
				entry = undefined;
			}
			if (!entry) {
				entry = this._createAdditionalChat(chatId, {
					resource: chat.chat.toString(),
					title: chat.summary ?? '',
					status: withSessionStatusFlag(
						withSessionStatusFlag(chat.status ?? ProtocolSessionStatus.Idle, ProtocolSessionStatus.IsArchived, chat.archived === true),
						ProtocolSessionStatus.IsRead,
						chat.isRead ?? supportsChatReadState,
					),
					origin: chat.origin,
					...(readChatMetadataProvider(chat) !== undefined ? { provider: readChatMetadataProvider(chat) } : {}),
					interactivity: chat.interactivity,
					...(chat.changes !== undefined ? { changes: chat.changes } : {}),
					...(chat.modifiedTime !== undefined ? { modifiedAt: new Date(chat.modifiedTime).toISOString() } : {}),
					...(chat.workingDirectories !== undefined ? { workingDirectories: [...chat.workingDirectories] } : {}),
				});
				this._additionalChats.set(chatId, entry);
			} else {
				entry.updateCatalogMetadata(chat, tx);
			}
			ordered.push(entry.chat);
		}
		for (const chat of previousChats) {
			if (chat.origin?.kind === ChatOriginKind.Tool && !ordered.includes(chat)) {
				ordered.push(chat);
			}
		}

		for (const chatId of [...this._additionalChats.keys()]) {
			const entry = this._additionalChats.get(chatId);
			if (!survivingPeers.has(chatId) && entry?.chat.origin?.kind !== ChatOriginKind.Tool) {
				this._additionalChats.deleteAndDispose(chatId);
			}
		}

		const nextChats = ordered.length > 0 ? ordered : [this._defaultChat];
		this._chatsObs.set(nextChats, tx);
		this._mainChatObs.set(this._defaultChat, tx);
		const sessionReadChanged = this._markSessionUnreadForUnreadChat(tx);
		return !arrayEquals(previousChats, nextChats) || sessionReadChanged;
	}

	supportsChatReadState(): boolean {
		return this._supportsChatReadState.get();
	}

	hasUnreadChat(): boolean {
		return this._aggregateChatResources.size > 1
			&& this._chatsObs.get().some(chat => this._aggregateChatResources.has(chat.resource) && !chat.isRead.get());
	}

	getUnreadAggregateChats(): readonly IChat[] {
		if (this._aggregateChatResources.size <= 1) {
			return [];
		}
		return this._chatsObs.get().filter(chat => this._aggregateChatResources.has(chat.resource) && !chat.isRead.get());
	}

	private _markSessionUnreadForUnreadChat(tx?: ITransaction): boolean {
		if (!this.isRead.get() || !this.hasUnreadChat()) {
			return false;
		}
		this.isRead.set(false, tx);
		return true;
	}

	getCurrentChatMetadata(chats: readonly IAgentSessionChatMetadata[] | undefined): readonly IAgentSessionChatMetadata[] | undefined {
		if (!chats && this._additionalChats.size === 0) {
			return undefined;
		}
		const defaultMetadata = chats?.find(chat => chat.kind === 'default');
		const defaultChat = defaultMetadata?.chat ?? this._defaultChatBackendUri.get();
		const defaultUpdatedAt = this._hasMultipleChats.get() ? this._defaultChatUpdatedAt.get() : undefined;
		const defaultWorkingDirectories = this._defaultChatWorkingDirectories.get();
		const currentDefaultMetadata: IAgentSessionChatMetadata | undefined = defaultChat ? {
			...defaultMetadata,
			chat: defaultChat,
			summary: this._defaultChat.title.get(),
			kind: 'default',
			interactivity: toProtocolChatInteractivity(this._defaultChatInteractivity.get()),
			archived: this._defaultChat.isArchived.get(),
			isRead: this._defaultChat.isRead.get(),
			...(defaultUpdatedAt ? { modifiedTime: defaultUpdatedAt.getTime() } : {}),
			...(defaultWorkingDirectories !== undefined ? { workingDirectories: defaultWorkingDirectories } : {}),
		} : undefined;
		const result: IAgentSessionChatMetadata[] = [];
		for (const chat of this._chatsObs.get()) {
			if (chat === this._defaultChat) {
				if (currentDefaultMetadata) {
					result.push(currentDefaultMetadata);
				}
				continue;
			}
			const entry = chat.resource.fragment ? this._additionalChats.get(chat.resource.fragment) : undefined;
			if (entry) {
				result.push(entry.toMetadata());
			}
		}
		if (currentDefaultMetadata && !result.includes(currentDefaultMetadata)) {
			result.unshift(currentDefaultMetadata);
		}
		return result;
	}

	private _updateChatOutputResources(resources: ResourceSet): void {
		for (const resource of this._chatOutputResources) {
			if (!resources.has(resource)) {
				this._sessionOutput.releaseChat(resource);
			}
		}
		this._chatOutputResources = resources;
	}

	private _applyChatCatalog(state: SessionState): void {
		this._updateChatOutputResources(new ResourceSet(state.chats.map(chat => URI.parse(chat.resource))));
		// The default chat's catalog title drives its independent tab title.
		// Empty means "inherit the session title"; a non-empty value means it was
		// renamed independently of the session.
		const defaultChatUri = state.defaultChat?.toString();
		const isDefault = (summary: ChatSummary): boolean => summary.resource.toString() === defaultChatUri;
		this._aggregateChatResources.clear();
		for (const chat of state.chats) {
			if (!isChatInSessionReadAggregate(chat.resource, chat.origin, chat.interactivity)) {
				continue;
			}
			const chatId = getAgentHostChatId(chat.resource);
			this._aggregateChatResources.add(isDefault(chat)
				? this.resource
				: this.resource.with({ fragment: chatId }));
		}
		const defaultSummary = state.chats.find(isDefault);
		if (defaultSummary) {
			this._defaultChatBackendUri.set(URI.parse(defaultSummary.resource.toString()), undefined);
		}
		this._defaultChatTitleOverride.set(defaultSummary?.title || undefined, undefined);
		this._defaultChatInteractivity.set(toChatInteractivity(defaultSummary?.interactivity), undefined);
		this._defaultChatWorkingDirectories.set(defaultSummary?.workingDirectories, undefined);
		this._defaultChatUpdatedAt.set(defaultSummary ? new Date(defaultSummary.modifiedAt) : undefined, undefined);
		if (defaultSummary?.changes) {
			this._defaultChatChangesSummary.set(toSessionChangesSummary(defaultSummary.changes), undefined);
		}

		// Tool-origin subagents and user-created side (`/btw`) chats must reach
		// the peer-chat catalog even when the backing session type is otherwise
		// single-chat; the UI later decides whether to show them by default.
		const surfacesAsPeer = (summary: ChatSummary): boolean => {
			const chatId = getAgentHostChatId(summary.resource);
			return !isDefault(summary)
				&& !!chatId
				&& (this.capabilities.get().supportsMultipleChats
					|| this._additionalChats.has(chatId)
					|| summary.origin?.kind === ProtocolChatOriginKind.Tool
					|| summary.origin?.kind === ProtocolChatOriginKind.SideChat);
		};

		const survivingPeers = new Set<string>();
		for (const summary of state.chats) {
			if (surfacesAsPeer(summary)) {
				survivingPeers.add(getAgentHostChatId(summary.resource));
			}
		}
		this._hasMultipleChats.set(survivingPeers.size > 0, undefined);
		// A peer chat the catalog no longer lists is gone for good, so its remembered selection is
		// too. Pruned here, before either branch returns, because peers disappearing is exactly
		// what takes a session back down to a single chat. Only chats this session had already
		// materialized count as gone: a selection recorded for one that has never appeared is
		// waiting for the state that creates it, which {@link setChatModelId} allows.
		for (const chatId of this._additionalChats.keys()) {
			if (!survivingPeers.has(chatId)) {
				this._chatModelSelections.delete(chatId);
			}
		}

		if (survivingPeers.size === 0) {
			// Single visible chat: the default chat is the session, so let it
			// reflect the aggregated session status directly (clear any override).
			this._defaultChatStatusOverride.set(undefined, undefined);
			this._defaultChatIsReadOverride.set(undefined, undefined);
			if (this._additionalChats.size > 0) {
				this._additionalChats.clearAndDisposeAll();
			}
			if (this._chatsObs.get().length !== 1 || this._chatsObs.get()[0] !== this._defaultChat) {
				transaction(tx => {
					this._chatsObs.set([this._defaultChat], tx);
					this._mainChatObs.set(this._defaultChat, tx);
				});
			}
			return;
		}

		// Multiple chats: the default chat must show its own status, not the
		// session aggregate which may have been promoted by a running peer chat.
		this._defaultChatStatusOverride.set(defaultSummary ? mapProtocolStatus(defaultSummary.status) : undefined, undefined);
		const supportsChatReadState = this._supportsChatReadState.get();
		if (supportsChatReadState) {
			this._defaultChatIsReadOverride.set(defaultSummary ? isSessionStatusRead(defaultSummary.status) : undefined, undefined);
		} else if (this._defaultChatIsReadOverride.get() === undefined) {
			this._defaultChatIsReadOverride.set(false, undefined);
		}

		const ordered: IChat[] = [];
		for (const summary of state.chats) {
			if (isDefault(summary)) {
				ordered.push(this._defaultChat);
				continue;
			}
			if (!surfacesAsPeer(summary)) {
				continue;
			}
			const chatId = getAgentHostChatId(summary.resource);
			let entry = this._additionalChats.get(chatId);
			if (entry && entry.agentProvider !== (summary.provider ?? this.agentProvider)) {
				// A chat's agent is fixed, so a different one means a different chat behind this id (e.g. a
				// chat moved in from a session of another agent): rebuild it from what the catalog reports.
				this._additionalChats.deleteAndDispose(chatId);
				entry = undefined;
			}
			if (!entry) {
				entry = this._createAdditionalChat(chatId, summary);
				this._additionalChats.set(chatId, entry);
			} else {
				entry.update(summary, supportsChatReadState);
			}
			ordered.push(entry.chat);
		}

		for (const chatId of [...this._additionalChats.keys()]) {
			if (!survivingPeers.has(chatId)) {
				this._additionalChats.deleteAndDispose(chatId);
			}
		}

		const main = (defaultChatUri && ordered.find(c => isEqual(c.resource, this.resource))) || this._defaultChat;
		transaction(tx => {
			this._chatsObs.set(ordered.length > 0 ? ordered : [this._defaultChat], tx);
			this._mainChatObs.set(main, tx);
		});
		this._markSessionUnreadForUnreadChat();
	}

	setDefaultChatRead(isRead: boolean, tx?: ITransaction): boolean {
		if (!this._hasMultipleChats.get() || this._defaultChatIsReadOverride.get() === isRead) {
			return false;
		}
		this._defaultChatIsReadOverride.set(isRead, tx);
		return true;
	}

	private _createAdditionalChat(chatId: string, summary: AgentHostChatSummary): AdditionalChat {
		const resource = this.resource.with({ fragment: chatId });
		const backendUri = URI.parse(summary.resource);
		const changesGate = this._createObservedSubscriptionGate(true);
		const output: IChatOutputObs = {
			lastTurnChanges: this._sessionOutput.getLastTurnChanges(backendUri),
			customizations: this._sessionOutput.getChatCustomizations(backendUri),
			...this._createChatCanvases(backendUri),
			observeChanges: changesGate.observe,
			getFolderGitHubInfo: reader => this._getFolderGitHubInfoResolver(reader),
			getScopeGitState: (reader, workingDirectories) => this._getChatScopeGitState(reader, workingDirectories),
			scratchFolders: this._scratchFolders,
			buildOwnWorkspace: (folders, gitState) => this._buildOwnWorkspace(folders, gitState),
			getPullRequestIcon: (reader, workspace) => this._getChatPullRequestIcon(reader, resource, workspace),
		};
		const chat = new AdditionalChat(
			resource,
			summary,
			this.createdAt,
			// The main chat keeps the provider default; nested chats follow getNestedChatDefaultChangesetId.
			workspace => createChatChangesets(this.backendUri, constObservable(backendUri), this._options, changesGate.subscribed, this._createChatCurrentTurnChangesObservable(constObservable(backendUri)),
				derived(reader => getNestedChatDefaultChangesetId(workspace.read(reader), this._defaultChatWorkspace.read(reader)) === BRANCH_CHANGES_CHANGESET_ID ? ChangesetKind.Branch : ChangesetKind.Session)),
			this._createChatBackgroundShellsObservable(constObservable(backendUri)),
			() => this._acquireChatDetails(this.sessionId),
			this.workspace,
			this._workingDirectoryUris,
			this._newChatIds.has(chatId),
			this._resolveParentChatResource(summary.origin),
			this.isArchived,
			this._supportsChatArchive,
			output,
			this._options.readOnly,
			this._options.preserveStatusWhenDisconnected ? undefined : this._options.connectionStatus,
			this._options.allowOfflineDrafts,
			this.agentProvider,
		);
		const selection = this._chatModelSelections.get(chatId);
		if (selection) {
			chat.setModelId(selection.modelId, selection.source);
		}
		return chat;
	}

	/**
	 * Maps a protocol parent-chat URI (from a Tool/Fork {@link ChatSummary.origin})
	 * to this session's UI chat resource: the default chat maps to the session
	 * resource; peer chats carry their chatId in the resource fragment.
	 */
	private _resolveParentChatResource(origin: ChatSummary['origin']): URI | undefined {
		const parentUri = origin && (
			origin.kind === ProtocolChatOriginKind.Tool
			|| origin.kind === ProtocolChatOriginKind.Fork
			|| origin.kind === ProtocolChatOriginKind.SideChat)
			? origin.chat
			: undefined;
		if (!parentUri) {
			return undefined;
		}
		if (parentUri === this._defaultChatBackendUri.get()?.toString()) {
			return this.resource;
		}
		return this.resource.with({ fragment: getAgentHostChatId(parentUri) });
	}

	/** The agent provider backing a chat of this session: its own when the host reported one, else the session's. */
	getChatAgentProvider(chatResource: URI): string {
		const entry = chatResource.fragment && !isEqual(chatResource, this.resource) ? this._additionalChats.get(chatResource.fragment) : undefined;
		return entry?.agentProvider || this.agentProvider;
	}

	setChatRead(chatResource: URI, isRead: boolean, tx?: ITransaction): boolean {
		if (isEqual(chatResource, this._defaultChat.resource)) {
			if (this._hasMultipleChats.get()) {
				this.setDefaultChatRead(isRead, tx);
			} else {
				this.isRead.set(isRead, tx);
			}
			this._markSessionUnreadForUnreadChat(tx);
			return true;
		}
		const chat = chatResource.fragment ? this._additionalChats.get(chatResource.fragment) : undefined;
		if (!chat) {
			return false;
		}
		chat.setRead(isRead, tx);
		this._markSessionUnreadForUnreadChat(tx);
		return true;
	}

	setLegacySessionReadState(isRead: boolean, tx?: ITransaction): boolean {
		let didChange = this.isRead.get() !== isRead;
		for (const chat of this._chatsObs.get()) {
			if (this._aggregateChatResources.size > 0 && !this._aggregateChatResources.has(chat.resource)) {
				continue;
			}
			if (chat.isRead.get() !== isRead) {
				this.setChatRead(chat.resource, isRead, tx);
				didChange = true;
			}
		}
		this.isRead.set(isRead, tx);
		return didChange;
	}

	/** The backend chats this session lists, each with its chat resource here; tracked by `reader`. */
	readChatBackends(reader: IReader): ReadonlyMap<string, URI> {
		const backends = new Map<string, URI>();
		for (const chat of this._chatsObs.read(reader)) {
			const backend = chat === this._defaultChat
				? this._defaultChatBackendUri.read(reader)
				: (chat.resource.fragment ? this._additionalChats.get(chat.resource.fragment)?.backendUri : undefined);
			if (backend) {
				backends.set(backend.toString(), chat.resource);
			}
		}
		return backends;
	}

	getBackendChatResource(chatResource: URI): URI | undefined {
		if (isEqual(chatResource, this._defaultChat.resource)) {
			return this._defaultChatBackendUri.get();
		}
		return chatResource.fragment ? this._additionalChats.get(chatResource.fragment)?.backendUri : undefined;
	}

	/** Whether the host advertises the chat as a move source; a session's default chat never is. */
	isChatMovable(chatResource: URI): boolean {
		if (isEqual(chatResource, this._defaultChat.resource) || !chatResource.fragment) {
			return false;
		}
		return this._additionalChats.get(chatResource.fragment)?.movable === true;
	}

	/**
	 * Whether the chat works in a host scratch folder that another chat of this session (other than its subagent chats,
	 * which move with it) also works in, so the host refuses to move it on its own. Forks of the chat share its folder
	 * and stay. Read from summaries when explaining a refusal only.
	 */
	chatSharesScratchFolder(chatResource: URI): boolean {
		const scratch = this._scratchFolders.get();
		const moved = chatResource.fragment ? this._additionalChats.get(chatResource.fragment) : undefined;
		if (!scratch || !moved) {
			return false;
		}
		// A chat without folders of its own works in its session's: only the scratch primary of a quick chat.
		const foldersOf = (directories: readonly string[] | undefined): readonly URI[] => directories
			? this._workingDirectoriesFromAgentHost(directories)
			: this.isQuickChat.get() ? this.workingDirectories.slice(0, 1) : this.workingDirectories;
		const movedScratch = foldersOf(moved.ownWorkingDirectories).filter(folder => scratch.has(folder));
		if (movedScratch.length === 0) {
			return false;
		}
		const others = [this._defaultChatWorkingDirectories.get(), ...[...this._additionalChats.values()]
			.filter(chat => chat !== moved && !(chat.chat.origin?.kind === ChatOriginKind.Tool && isEqual(chat.chat.origin.parentChat, chatResource)))
			.map(chat => chat.ownWorkingDirectories)];
		return others.some(directories => foldersOf(directories).some(folder => movedScratch.some(movedFolder => isEqual(folder, movedFolder))));
	}

	/**
	 * The session folder a new nested chat works in by default: the default chat's first folder that is not a host
	 * scratch folder; `undefined` in a workspace-less session. Reads cached summaries only, tracked by `reader`.
	 */
	getNestedChatSessionFolder(reader: IReader | undefined): URI | undefined {
		// The session workspace changes with the session folders read below.
		this.workspace.read(reader);
		if (this.isQuickChat.read(reader)) {
			return undefined;
		}
		const scratch = this._scratchFolders.read(reader);
		const directories = this._defaultChatWorkingDirectories.read(reader);
		const folders = directories ? this._workingDirectoriesFromAgentHost(directories) : this.workingDirectories;
		return folders.find(folder => !scratch?.has(folder));
	}

	/** The branch and repository label when the session's own folder is a git worktree; `undefined` otherwise. */
	getNestedChatSessionFolderWorktree(reader: IReader | undefined): { readonly branch: string | undefined; readonly repositoryLabel: string | undefined } | undefined {
		const workspace = this.workspace.read(reader);
		const sessionFolder = this.getNestedChatSessionFolder(reader);
		// The workspace aggregates every chat's folders, so pick the one the session folder refers to.
		const gitRepository = sessionFolder && workspace?.folders.find(folder => isEqual(folder.workingDirectory, sessionFolder))?.gitRepository;
		if (!gitRepository?.workTreeUri) {
			return undefined;
		}
		return { branch: gitRepository.branchName, repositoryLabel: workspace?.label };
	}

	/** Whether `chat` is one of the backend chats this session's catalog lists. */
	ownsBackendChat(chat: string): boolean {
		const defaultChat = this._defaultChatBackendUri.get()?.toString();
		return defaultChat === chat || [...this._additionalChats.values()].some(entry => entry.backendUri.toString() === chat);
	}

	/** Mark a peer chat new so it shows as `Untitled` until its first request. */
	markChatAsNew(chatId: string): void {
		this._newChatIds.add(chatId);
		this._additionalChats.get(chatId)?.markNew();
	}

	/** Clear the `new` flag after the chat's first request is sent. */
	markChatAsSent(chatId: string): void {
		this._newChatIds.delete(chatId);
		this._additionalChats.get(chatId)?.markSent();
	}

	setChatModelId(chatResource: URI, modelId: string | undefined, source: ChatModelSource): void {
		const chatId = chatResource.fragment;
		if (chatId) {
			// Recorded whether or not the chat's entry exists yet: a locally created chat can be
			// given its model before the session state that materializes it arrives.
			this._chatModelSelections.set(chatId, { modelId, source });
			this._getAdditionalChat(chatResource)?.setModelId(modelId, source);
		} else {
			transaction(tx => {
				this.modelSource.set(modelId ? source : undefined, tx);
				this.modelId.set(modelId, tx);
			});
			this.modelSelection = modelId ? this._toModelSelection(modelId) : undefined;
		}
	}

	setChatAgent(chatResource: URI, agent: ISessionAgentRef | undefined): void {
		const chatId = chatResource.fragment;
		if (chatId) {
			this._getAdditionalChat(chatResource)?.setAgent(agent);
		} else {
			this.mode.set(agent ? { id: agent.uri, kind: AGENT_MODE_KIND } : undefined, undefined);
			// Remember which working directory the agent URI is rooted at so the
			// selection can be rebased if the session later relocates into a worktree.
			this._agentBaseDir = agent ? this._workingDirectories?.[0] : undefined;
		}
	}

	/**
	 * Reconcile the selected custom-agent URI against the host's current agent
	 * list — e.g. the session graduated with an agent picked in the original repo
	 * but now runs in an isolated worktree, where the host reports the same agent
	 * file under the worktree path.
	 *
	 * The selection is rebased by matching the agent's repo-relative path against
	 * the available agents (which already carry the worktree root) rather than the
	 * session's reported working directory. The working directory is unreliable
	 * here: the worktree-pathed customizations arrive well before either the
	 * `SessionSummary` or `SessionState` working-directory flips to the worktree,
	 * so a working-directory-keyed rebase would miss the window and let the picker
	 * destructively reset the selection. Deriving the worktree root from the agent
	 * list closes that race.
	 *
	 * Mirrors the agent-host backend's code to rebase by relative path.
	 * The re-point is only applied to a URI that actually exists in
	 * the supplied agent list, so it never runs ahead of the host reporting the
	 * worktree agents (which would otherwise re-introduce the mismatch it fixes).
	 */
	reconcileSelectedAgent(agents: readonly AgentCustomization[]): void {
		const current = this.mode.get();
		if (!current || agents.some(a => a.uri === current.id)) {
			return; // no agent selected, or the selection is already valid
		}
		const base = this._agentBaseDir;
		if (!base) {
			return; // unknown root for the current selection — nothing to rebase against
		}
		const agentUri = URI.parse(current.id);
		if (!isEqualOrParent(agentUri, base)) {
			return; // agent lives outside the repo (e.g. a user-global agent)
		}
		const rel = relativePath(base, agentUri);
		if (!rel) {
			return;
		}
		const relocated = this._findRelocatedAgent(agents, agentUri, base, rel);
		if (relocated) {
			this.mode.set({ id: relocated.uri, kind: current.kind }, undefined);
			this._agentBaseDir = relocated.root;
		}
	}

	/**
	 * Finds an available agent that is the same repo-relative file as the current
	 * selection but rooted under a different directory (its worktree twin).
	 *
	 * A candidate matches when its path ends with `/<rel>` on a path-segment
	 * boundary and the implied root (the candidate path minus that suffix) differs
	 * from `base`. The root is re-validated with `relativePath` so only a genuine
	 * relocation of the same file is accepted. Returns the matched agent's URI and
	 * its derived root, or `undefined` when there is no twin.
	 */
	private _findRelocatedAgent(
		agents: readonly AgentCustomization[],
		agentUri: URI,
		base: URI,
		rel: string,
	): { readonly uri: string; readonly root: URI } | undefined {
		const suffix = `/${rel}`;
		for (const agent of agents) {
			const candidate = URI.parse(agent.uri);
			if (candidate.scheme !== agentUri.scheme || candidate.authority !== agentUri.authority) {
				continue;
			}
			if (!candidate.path.endsWith(suffix) || candidate.path.length === suffix.length) {
				continue; // not the same relative file, or it sits at the filesystem root
			}
			const root = candidate.with({ path: candidate.path.slice(0, candidate.path.length - suffix.length) });
			if (isEqual(root, base) || relativePath(root, candidate) !== rel) {
				continue; // same root (would have matched exactly), or not a clean relocation
			}
			return { uri: agent.uri, root };
		}
		return undefined;
	}

	/**
	 * Seed the selected custom agent when a session is resumed (e.g. after a
	 * window reload). A freshly loaded adapter starts with `mode === undefined`;
	 * the host persists the selection on the default chat's `ChatState.draft.agent`,
	 * which the provider reads and mirrors onto `session.mode` here. Guarded to
	 * never override a live selection (a Part 1 graduation seed or a user pick),
	 * keeping this a resume-only hydration.
	 */
	hydrateSelectedAgent(agentUri: string): void {
		if (this.mode.get() !== undefined) {
			return;
		}
		this.setChatAgent(this.resource, { uri: agentUri, name: '' });
	}

	/**
	 * As {@link hydrateSelectedAgent}, for the model the session was last running on.
	 *
	 * {@link ChatModelSource.Chosen} because that is what it is: the session's own model, read back
	 * from where the host persisted it. Without this a reopened session reports no model at all,
	 * and model selection cannot tell it from one that has never had a model.
	 */
	hydrateSelectedModel(selection: ModelSelection): void {
		if (this.modelId.get() !== undefined) {
			return;
		}
		this.setChatModelId(this.resource, `${this._resourceScheme}:${selection.id}`, ChatModelSource.Chosen);
	}

	getChatModelId(chatResource: URI): string | undefined {
		return chatResource.fragment
			? this._getAdditionalChat(chatResource)?.chat.modelId.get()
			: this.modelId.get();
	}

	getChatModelSelection(chatResource: URI): ModelSelection | undefined {
		const modelId = this.getChatModelId(chatResource);
		if (modelId) {
			return this._toModelSelection(modelId, chatResource);
		}
		return chatResource.fragment ? undefined : this.modelSelection;
	}

	getChatMode(chatResource: URI): { readonly id: string; readonly kind: string } | undefined {
		return chatResource.fragment
			? this._getAdditionalChat(chatResource)?.chat.mode.get()
			: this.mode.get();
	}

	/** Optimistically set the default chat tab title (independent of the session title). */
	setDefaultChatTitle(title: string): void {
		this._defaultChatTitleOverride.set(title || undefined, undefined);
	}

	/** Optimistically set an additional peer chat's title ahead of the host's `chatUpdated`. */
	setAdditionalChatTitle(chatId: string, title: string): void {
		this._additionalChats.get(chatId)?.setTitle(title);
	}

	private _toModelSelection(modelId: string, chatResource?: URI): ModelSelection {
		const prefix = `${chatResource ? this.getChatModelScheme(chatResource) : this._resourceScheme}:`;
		return { id: modelId.startsWith(prefix) ? modelId.substring(prefix.length) : modelId };
	}

	/** The scheme the models of a chat's agent are registered under; the session's own for its agent. */
	getChatModelScheme(chatResource: URI): string {
		const agentProvider = this.getChatAgentProvider(chatResource);
		return agentProvider === this.agentProvider
			? this._resourceScheme
			: this._options.resourceSchemeForAgent?.(agentProvider) ?? this._resourceScheme;
	}

	private _getAdditionalChat(chatResource: URI): AdditionalChat | undefined {
		const byFragment = chatResource.fragment ? this._additionalChats.get(chatResource.fragment) : undefined;
		if (byFragment) {
			return byFragment;
		}
		for (const chat of this._additionalChats.values()) {
			if (isEqual(chat.chat.resource, chatResource)) {
				return chat;
			}
		}
		return undefined;
	}

	/**
	 * Apply the host's last-modified time to the session, its last turn end and,
	 * for a single-chat session, its default chat. Returns `true` iff a
	 * user-visible field changed.
	 */
	setModifiedTime(modifiedTime: number, tx: ITransaction, hasMultipleChats = this._hasMultipleChats.get()): boolean {
		let didChange = false;
		if (this.updatedAt.get().getTime() !== modifiedTime) {
			this.updatedAt.set(new Date(modifiedTime), tx);
			didChange = true;
		}
		if (!hasMultipleChats && this._defaultChatUpdatedAt.get()?.getTime() !== modifiedTime) {
			this._defaultChatUpdatedAt.set(new Date(modifiedTime), tx);
		}
		const currentLastTurnEndTime = this.lastTurnEnd.get()?.getTime();
		const nextLastTurnEndTime = modifiedTime ? modifiedTime : undefined;
		if (currentLastTurnEndTime !== nextLastTurnEndTime) {
			this.lastTurnEnd.set(nextLastTurnEndTime !== undefined ? new Date(nextLastTurnEndTime) : undefined, tx);
			didChange = true;
		}
		return didChange;
	}

	/**
	 * Update fields from a refreshed metadata snapshot. Returns `true` iff
	 * any user-visible field changed.
	 */
	update(metadata: IAgentSessionMetadata): boolean {
		let didChange = this.annotations?.resource !== metadata.annotations?.resource;
		this.annotations = metadata.annotations;

		transaction(tx => {
			if (metadata.summary !== undefined) {
				didChange = this.setTitleFromHost(metadata.summary, tx) || didChange;
			}
			didChange = this.setOrigin(metadata.origin, tx) || didChange;

			if (metadata.status !== undefined) {
				const uiStatus = mapProtocolStatus(metadata.status);
				if (uiStatus !== this.status.get()) {
					this.status.set(uiStatus, tx);
					didChange = true;
				}
			}

			const hasMultipleChats = metadata.chats?.some(chat => chat.kind === 'peer') ?? this._hasMultipleChats.get();
			didChange = this.setModifiedTime(metadata.modifiedTime, tx, hasMultipleChats) || didChange;

			this._project = metadata.project;
			this._workingDirectories = metadata.workingDirectories;
			// Only update `_meta` when the source actually provides one — an
			// undefined value means "not included" (e.g. a summary path that
			// omits it), not "cleared". The authoritative git-state `_meta`
			// still flows via `setMeta` from `SessionState` subscriptions.
			//
			// `setMeta` rebuilds the workspace from the project / working
			// directories assigned just above plus the incoming `_meta`, so it
			// fully subsumes the rebuild below — running both would recompute
			// the same workspace twice for every `_meta`-bearing refresh. The
			// fallback is only for snapshots that carry no `_meta`.
			if (metadata._meta !== undefined) {
				if (this.setMeta(metadata._meta, tx)) {
					didChange = true;
				}
			} else {
				didChange = this._syncQuickChatFromMeta(tx) || didChange;
				const workspace = this._computeWorkspace();
				if (this._setWorkspace(workspace, tx)) {
					didChange = true;
				}
			}

			if (metadata.status !== undefined) {
				const isArchived = isSessionStatusArchived(metadata.status);
				if (isArchived !== this.isArchived.get()) {
					this.isArchived.set(isArchived, tx);
					didChange = true;
				}

				const isRead = isSessionStatusRead(metadata.status);
				if (isRead !== this.isRead.get()) {
					this.isRead.set(isRead, tx);
					didChange = true;
				}
			}

			// `metadata.changes` (aggregate) drives the chip aggregate.
			// The dropdown content is built separately via `createChangesets`.
			if (metadata.changes !== undefined && this.setChangesSummary(metadata.changes, tx)) {
				didChange = true;
			}

			if (this._activity.get() !== metadata.activity) {
				this._activity.set(metadata.activity, tx);
				didChange = true;
			}

			if (this.applyChatMetadata(metadata.chats, tx)) {
				didChange = true;
			}
		});

		return didChange;
	}

	setTitleFromHost(title: string, tx?: ITransaction): boolean {
		if (title === this.title.get() || this._options.isSessionTitlePlaceholder?.(title, this.backendUri)) {
			return false;
		}
		this._titleIsExplicit = false;
		this.title.set(title, tx);
		return true;
	}

	get titleIsExplicit(): boolean { return this._titleIsExplicit; }

	setTitleFromUser(title: string): void {
		this._titleIsExplicit = true;
		this.title.set(title, undefined);
	}

	/**
	 * Sets the activity text from a `SessionSummaryChanged` notification.
	 * Returns `true` iff the activity observable changed. Callers inside a
	 * transaction MUST pass it — see {@link setChangesSummary}.
	 */
	setActivity(activity: string | null | undefined, tx?: ITransaction): boolean {
		const value = activity ?? undefined;
		if (this._activity.get() !== value) {
			this._activity.set(value, tx);
			return true;
		}

		return false;
	}

	/**
	 * Apply a `_meta` delta (the shared session-state / session-summary bag,
	 * fed from `_applySessionMetadataFromState` or a `SessionSummaryChanged`
	 * notification), synchronize the session kind, and rebuild the workspace.
	 * Returns `true` iff anything observable changed, so the list regroups a
	 * session whose kind changed even when its workspace did not.
	 *
	 * Callers that are already inside a transaction MUST pass it: a plain
	 * `transaction()` here would finish (and therefore notify) mid-way through
	 * the enclosing one, letting observers of `_meta` / `isQuickChat` /
	 * `workspace` read a torn snapshot of the fields the caller has not applied
	 * yet.
	 */
	setMeta(meta: SessionMeta | undefined, tx?: ITransaction): boolean {
		// Discovery knows the creating application even when the host reports a fallback.
		const initiator = this.discoveryMetadata?.initiator ?? readSessionInitiator({ _meta: meta }) ?? readSessionInitiator({ _meta: this._meta });
		if (initiator) {
			meta = withSessionInitiator(meta, initiator);
		}
		const metaChanged = !equals(this._meta, meta);
		// Keep the current object when the content is equal: observers compare by identity,
		// and every host session-state update would otherwise re-run everything derived from `_meta`.
		if (metaChanged) {
			this._meta = meta;
		}
		let didChange = metaChanged;
		subtransaction(tx, tx => {
			this._metaObs.set(this._meta, tx);
			if (this._syncQuickChatFromMeta(tx)) {
				didChange = true;
			}
			const workspace = this._computeWorkspace();
			if (this._setWorkspace(workspace, tx)) {
				didChange = true;
			}
		});
		return didChange;
	}

	/**
	 * Applies metadata from authoritative session state in one transaction
	 * so observers cannot see a converted session paired with
	 * its previous working directory. On the first state snapshot, absent
	 * optional fields retain catalogue metadata for compatibility; a later
	 * present-to-absent transition clears them.
	 */
	applySessionStateMetadata(metadata: AgentHostSessionStateMetadata, previous: SessionState | undefined): boolean {
		let didChange = false;
		transaction(tx => {
			didChange = this.setOrigin(metadata.origin, tx);
			if (Object.hasOwn(metadata, 'annotations')) {
				didChange = this.annotations?.resource !== metadata.annotations?.resource || didChange;
				this.annotations = metadata.annotations;
			}
			if (Object.prototype.hasOwnProperty.call(metadata, 'project')) {
				this._project = metadata.project;
			}
			if (metadata.workingDirectories !== undefined || previous?.workingDirectories !== undefined) {
				this._workingDirectories = metadata.workingDirectories;
			}
			if (metadata._meta !== undefined || previous?._meta !== undefined) {
				didChange = this.setMeta(metadata._meta, tx) || didChange;
			} else {
				didChange = this._syncQuickChatFromMeta(tx) || didChange;
				didChange = this._setWorkspace(this._computeWorkspace(), tx) || didChange;
			}
		});
		return didChange;
	}

	/**
	 * Applies project and working-directory fields from a session-summary delta.
	 * Property presence distinguishes an omitted field from an explicit clear.
	 */
	applySessionSummaryWorkspaceMetadata(metadata: AgentHostSessionSummaryWorkspaceMetadata, tx: ITransaction): boolean {
		let didChange = false;
		if (Object.prototype.hasOwnProperty.call(metadata, 'project')) {
			const project = metadata.project;
			if (!sessionProjectsEqual(this._project, project)) {
				this._project = project;
				didChange = true;
			}
		}
		if (Object.prototype.hasOwnProperty.call(metadata, 'workingDirectories')) {
			const workingDirectories = metadata.workingDirectories;
			const directoriesMatch = this._workingDirectories === workingDirectories
				|| (!!this._workingDirectories && !!workingDirectories && arrayEquals(this._workingDirectories, workingDirectories, (a, b) => isEqual(a, b)));
			if (!directoriesMatch) {
				this._workingDirectories = workingDirectories;
				didChange = true;
			}
		}
		if (didChange) {
			this._syncQuickChatFromMeta(tx);
			this._setWorkspace(this._computeWorkspace(), tx);
		}
		return didChange;
	}

	refreshWorkspace(tx?: ITransaction): boolean {
		let didChange = false;
		subtransaction(tx, tx => {
			didChange = this._setWorkspace(this._computeWorkspace(), tx);
		});
		return didChange;
	}

	get origin(): SessionOrigin | undefined {
		return this._origin.get();
	}

	setOrigin(origin: SessionOrigin | undefined, tx?: ITransaction): boolean {
		if (origin === undefined || equals(this._origin.get(), origin)) {
			return false;
		}
		this._origin.set(origin, tx);
		return true;
	}

	/** Records that this session runs with worktree isolation. See {@link worktreePending}. */
	setWorktreeIsolation(isolated: boolean): void {
		this._worktreeIsolation.set(isolated, undefined);
	}

	private _syncQuickChatFromMeta(tx: ITransaction): boolean {
		const workspaceless = this.discoveryMetadata?.workspaceless;
		const isQuickChat = workspaceless === undefined
			? readSessionWorkspaceless(this._meta)
			: !this._project && (workspaceless || readSessionWorkspaceless(this._meta));
		if (this._isQuickChat.get() === isQuickChat) {
			return false;
		}
		this._isQuickChat.set(isQuickChat, tx);
		return true;
	}

	/**
	 * The session's project. Read at persist time so a value assigned after the snapshot was taken
	 * is not lost on the next save.
	 */
	get project(): IAgentSessionMetadata['project'] { return this._project; }

	/** Refresh discovery-owned fields without overwriting fields changed by the host. */
	updateDiscoveryMetadata(metadata: Pick<IAgentSessionMetadata, 'summary' | 'modifiedTime' | 'project' | '_meta' | 'origin'>, workspaceless?: boolean): boolean {
		const previous: IAgentHostSessionDiscoveryMetadata = this.discoveryMetadata ?? {
			summary: metadata.summary,
			modifiedTime: metadata.modifiedTime,
			project: this._project ? metadata.project ?? null : null,
		};
		const initiator = readSessionInitiator(metadata) ?? previous.initiator;
		const isWorkspaceless = workspaceless ?? previous.workspaceless;
		let summary: string | undefined;
		let modifiedTime: number | undefined;
		let project: IAgentHostSessionDiscoveryMetadata['project'];
		let didChange = false;
		transaction(tx => {
			didChange = this.setOrigin(metadata.origin, tx);
			if (!this._titleIsExplicit && ((previous.summary !== undefined && this.title.get() === previous.summary) || this._options.isSessionTitlePlaceholder?.(this.title.get(), this.backendUri))) {
				summary = metadata.summary ?? previous.summary;
				if (summary !== undefined && summary !== this.title.get()) {
					this.title.set(summary, tx);
					didChange = true;
				}
			}
			if (previous.modifiedTime !== undefined && this.updatedAt.get().getTime() === previous.modifiedTime) {
				modifiedTime = metadata.modifiedTime;
				if (modifiedTime !== this.updatedAt.get().getTime()) {
					this.updatedAt.set(new Date(modifiedTime), tx);
					didChange = true;
				}
			}
			if (previous.project !== undefined && sessionProjectsEqual(this._project, previous.project ?? undefined)) {
				project = metadata.project ?? null;
				didChange = this.applySessionSummaryWorkspaceMetadata({ project: metadata.project }, tx) || didChange;
			}
			didChange ||= !this.discoveryMetadata
				|| previous.summary !== summary
				|| previous.modifiedTime !== modifiedTime
				|| previous.workspaceless !== isWorkspaceless
				|| !sessionProjectsEqual(previous.project, project)
				|| !equals(previous.initiator, initiator);
			this.discoveryMetadata = { summary, modifiedTime, project, initiator, workspaceless: isWorkspaceless };
			if (initiator || isWorkspaceless !== undefined) {
				didChange = this.setMeta(this._meta, tx) || didChange;
			}
		});
		return didChange;
	}

	/**
	 * Assign a project to a session that was materialized without one, recomputing the workspace.
	 * Refuses when the session already has a project.
	 *
	 * Narrower than {@link update}, which also assigns `_workingDirectories` and would clear real
	 * working directories, revert a renamed title, and roll back the modified time.
	 */
	backfillProject(project: IAgentSessionMetadata['project']): boolean {
		if (!project || this._project) {
			return false;
		}
		this._project = project;
		transaction(tx => {
			this._syncQuickChatFromMeta(tx);
			this._setWorkspace(this._computeWorkspace(), tx);
		});
		// Reports the metadata mutation, not whether the workspace happened to change: the caller
		// announces this to mark the session cache dirty, and a project assigned but never
		// persisted would be lost on reload.
		return true;
	}

	private _setWorkspace(workspace: ISessionWorkspace | undefined, tx: ITransaction): boolean {
		if (agentHostSessionWorkspaceKey(workspace) === agentHostSessionWorkspaceKey(this.workspace.get())) {
			return false;
		}
		this._sessionOutputCache.clear();
		this.workspace.set(workspace, tx);
		return true;
	}

	/**
	 * Resolves the session workspace. Quick chats stay workspace-less
	 * (`undefined`) regardless of any scratch working directory the host
	 * assigned; workspace sessions build from project/git metadata.
	 */
	private _computeWorkspace(): ISessionWorkspace | undefined {
		const workingDirectories = this._workingDirectories && withoutScratchFolders(this._workingDirectories, this._scratchFolders.get());
		return this._kind.computeWorkspace(() => this._withFolders(this._options.buildWorkspace(this._project, workingDirectories, this.gitHubInfo, readSessionGitState(this._meta))));
	}

	/** Adds the host's per-folder Git state and repositories, and the workspace configuration the session was created in. */
	private _withFolders(built: ISessionWorkspace | undefined): ISessionWorkspace | undefined {
		const workspace = withSessionFolderState(built, this._meta, this._workingDirectoryUris, this._uriIdentityService.extUri);
		// A configuration without folders takes the session's: its default folder (the repository a worktree belongs to), then the others
		const workspaceConfig = workspace && readSessionWorkspaceConfig(this._meta, this._workingDirectoryUris, workspace.folders.map((folder, index) => isDefaultFolderIndex(index) ? folder.root : folder.workingDirectory));
		return workspaceConfig ? { ...workspace, workspaceConfig } : workspace;
	}

	/** This session's working directories without its host scratch folders. */
	get userWorkingDirectories(): readonly URI[] {
		return withoutScratchFolders(this.workingDirectories, this._scratchFolders.get());
	}

	/** The session's host scratch folders, mapped like its working directories; empty when the host reports none. */
	get scratchFolders(): readonly URI[] {
		return [...this._scratchFolders.get() ?? []];
	}

	private get _workingDirectoryUris(): IAgentHostResourceUriMapper {
		return this._options.workingDirectoryUris ?? identityAgentHostResourceUriMapper;
	}

	private _workingDirectoriesFromAgentHost(directories: readonly string[]): URI[] {
		return directories.map(directory => this._workingDirectoryUris.fromAgentHost(URI.parse(directory)));
	}

	/** A workspace of a chat's own folders, for a chat with folders of its own in a session without a workspace. */
	private _buildOwnWorkspace(workingDirectories: readonly URI[], gitState: ISessionGitState | undefined): ISessionWorkspace | undefined {
		return this._options.buildWorkspace(undefined, workingDirectories, constObservable(undefined), gitState);
	}

	/** Adds live pull request presentation (icon, state, title) to GitHub info. */
	private _presentGitHubInfo(baseGitHubInfoObs: IObservable<IGitHubInfo | undefined>): IObservable<IGitHubInfo | undefined> {
		const gitHubInfoWithIcon = derived<IGitHubInfo | undefined>(this, reader => {
			const baseGitHubInfo = baseGitHubInfoObs.read(reader);
			if (!baseGitHubInfo?.pullRequest) {
				return baseGitHubInfo;
			}

			const isPrimaryPullRequest = (pullRequest: IGitHubPullRequestRef) =>
				pullRequest.number === baseGitHubInfo.pullRequest?.number &&
				isEqual(pullRequest.uri, baseGitHubInfo.pullRequest.uri);
			const baseRefs = getGitHubPullRequestRefs(baseGitHubInfo);
			const primaryIndex = Math.max(0, baseRefs.findIndex(isPrimaryPullRequest));
			const pullRequests = baseRefs.map((pullRequest, index) => ({
				...pullRequest,
				...computePullRequestRefPresentation(
					reader,
					this._gitHubService,
					this._pullRequestIconCache,
					pullRequest,
					index === primaryIndex ? computePullRequestIcon(GitHubPullRequestState.Open) : undefined,
				)
			}));
			const primaryPullRequest = pullRequests[primaryIndex];
			return {
				...baseGitHubInfo,
				pullRequests: baseGitHubInfo.pullRequests ? pullRequests : undefined,
				pullRequest: {
					...baseGitHubInfo.pullRequest,
					icon: primaryPullRequest.icon,
					liveState: primaryPullRequest.liveState,
					title: primaryPullRequest.title,
				}
			};
		});
		return derivedOpts<IGitHubInfo | undefined>({ owner: this, equalsFn: isGitHubInfoEqual }, reader => gitHubInfoWithIcon.read(reader));
	}

	/**
	 * Icon of the pull requests attributed to `chat`, wherever in the session
	 * they were found. A recorded pull request belongs to the chats that
	 * recorded it. Otherwise, the session folder's belong to the main chat,
	 * whose first folder the session folder is, and any other folder's belong
	 * to the chats working in it. Prefers pull requests the session produced
	 * over ones it only references or inherited from its checkout. A GitHub
	 * pull request recorded as an artifact counts whatever its repository,
	 * although each folder's GitHub info keeps only those of its own.
	 */
	private _getChatPullRequestIcon(reader: IReaderWithStore, chat: URI, workspace: ISessionWorkspace | undefined): ThemeIcon | undefined {
		const owners = this._pullRequestOwners.read(reader);
		const resolveFolderGitHubInfo = this._getFolderGitHubInfoResolver(reader);
		const chatFolderGitHubInfos = new Set(workspace?.folders.map(folder => folder.gitRepository?.gitHubInfo));
		// The chat's folders are among the session's unless detached, as an archived chat's can be.
		const gitHubInfos = new Set<IObservable<IGitHubInfo | undefined> | undefined>([
			this.gitHubInfo,
			...this.workspace.read(reader)?.folders.map(folder => resolveFolderGitHubInfo(folder.workingDirectory)) ?? [],
			...chatFolderGitHubInfos,
		]);
		const owned: IGitHubPullRequestRef[] = [];
		const all: IGitHubPullRequestRef[] = [];
		const seenLinks = new Set<string>();
		for (const gitHubInfo of gitHubInfos) {
			if (!gitHubInfo) {
				continue;
			}
			const isFolderOfChat = gitHubInfo === this.gitHubInfo ? isEqual(chat, this.resource) : chatFolderGitHubInfos.has(gitHubInfo);
			const isAttributed = (pullRequest: IGitHubPullRequestRef) => {
				const recordedBy = owners.get(linkKey(pullRequest.uri.toString()));
				return recordedBy ? recordedBy.includes(chat.toString()) : isFolderOfChat;
			};
			const info = gitHubInfo.read(reader);
			const pullRequests = getGitHubPullRequestRefs(info);
			for (const pullRequest of pullRequests) {
				seenLinks.add(linkKey(pullRequest.uri.toString()));
			}
			owned.push(...getSessionOwnedGitHubPullRequestRefs(info).filter(isAttributed));
			all.push(...pullRequests.filter(isAttributed));
		}
		for (const pullRequest of getSessionRecordedPullRequests(this, reader)) {
			const key = linkKey(pullRequest.uri.toString());
			if (seenLinks.has(key) || !owners.get(key)?.includes(chat.toString())) {
				continue;
			}
			const presented = { ...pullRequest, ...computePullRequestRefPresentation(reader, this._gitHubService, this._pullRequestIconCache, pullRequest) };
			owned.push(presented);
			all.push(presented);
		}
		// Only a folder's primary pull request has a fallback icon while the others' live state loads.
		return getHighestPriorityPullRequestIcon(owned.map(pullRequest => pullRequest.icon))
			?? (owned.length > 0 ? computePullRequestIcon(GitHubPullRequestState.Open) : undefined)
			?? getHighestPriorityPullRequestIcon(all.map(pullRequest => pullRequest.icon));
	}

	/** Working-directory key of the session folder, the main chat's first folder. */
	private _getSessionFolderKey(reader: IReader): string | undefined {
		const workingDirectory = this._getSessionFolderWorkingDirectory(reader);
		return workingDirectory ? readWorkingDirectoryKey(this._metaObs.read(reader), workingDirectory) : undefined;
	}

	private _getSessionFolderWorkingDirectory(reader: IReader): string | undefined {
		// The session workspace changes whenever its working directories do.
		this.workspace.read(reader);
		const defaultChatWorkingDirectory = this._defaultChatWorkingDirectories.read(reader)?.[0];
		// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): fallback session folder keys still unwrap without the owning connection mapper
		return defaultChatWorkingDirectory ?? (this._workingDirectories?.[0] ? fromAgentHostUri(this._workingDirectories[0]).toString() : undefined);
	}

	/**
	 * The folder whose Agent Merge settings `chat` uses — its first folder, or
	 * the session folder (the main chat's first folder) for the main chat or
	 * when omitted. `undefined` while a peer chat's folders are still loading,
	 * so its settings are never mistaken for the session folder's. With
	 * `repository`, the folder of that repository of a session of several (see
	 * {@link getRepositoryChangeset}), whatever folder `chat` works in;
	 * `undefined` for a repository that is not one.
	 */
	getAgentMergeFolder(chat: URI | undefined, reader?: IReader, repository?: URI): IAgentMergeFolder | undefined {
		const meta = reader ? this._metaObs.read(reader) : this._metaObs.get();
		const sessionWorkingDirectory = reader
			? this._getSessionFolderWorkingDirectory(reader)
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): non-observable Agent Merge folder fallback still bypasses the owning mapper
			: this._defaultChatWorkingDirectories.get()?.[0] ?? (this._workingDirectories?.[0] ? fromAgentHostUri(this._workingDirectories[0]).toString() : undefined);
		const sessionFolderKey = sessionWorkingDirectory ? readWorkingDirectoryKey(meta, sessionWorkingDirectory) : undefined;
		if (repository) {
			const workingDirectory = this._getRepositoryScopeRoot(repository, reader);
			return workingDirectory !== undefined ? { folderKey: readWorkingDirectoryKey(meta, workingDirectory), sessionFolderKey, workingDirectory } : undefined;
		}
		if (!chat || isEqual(chat, this._defaultChat.resource)) {
			return { folderKey: sessionFolderKey, sessionFolderKey, workingDirectory: sessionWorkingDirectory };
		}
		const chats = reader ? this._chatsObs.read(reader) : this._chatsObs.get();
		const chatAdapter = chats.find(candidate => isEqual(candidate.resource, chat));
		const folder = (reader ? chatAdapter?.workspace.read(reader) : chatAdapter?.workspace.get())?.folders[0];
		if (!folder) {
			return undefined;
		}
		// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): peer-chat Agent Merge working directories need the owning connection mapper
		const workingDirectory = fromAgentHostUri(folder.workingDirectory).toString();
		return { folderKey: readWorkingDirectoryKey(meta, workingDirectory), sessionFolderKey, workingDirectory };
	}

	/** Resolves the GitHub info each session folder reports from its own state. */
	private _getFolderGitHubInfoResolver(reader: IReader): IFolderGitHubInfoResolver {
		const sessionFolderKey = this._getSessionFolderKey(reader);
		return workingDirectory => {
			const meta = this._metaObs.read(reader);
			const folderKey = toFolderGitHubKey(meta, workingDirectory);
			const isSessionFolder = folderKey === sessionFolderKey;
			const cacheKey = `${folderKey}\u0001${isSessionFolder}`;
			let gitHubInfo = this._folderGitHubInfos.get(cacheKey);
			if (isSessionFolder) {
				return this.gitHubInfo;
			}
			if (!gitHubInfo) {
				gitHubInfo = this._presentGitHubInfo(derivedOpts<IGitHubInfo | undefined>({ equalsFn: isGitHubInfoEqual }, reader => {
					const meta = this._metaObs.read(reader);
					return toGitHubInfo(meta, workingDirectory, toFolderGitHubKey(meta, workingDirectory), isSessionFolder, this._sessionFolderRepository.read(reader));
				}));
				this._folderGitHubInfos.set(cacheKey, gitHubInfo);
			}
			return gitHubInfo;
		};
	}

	private _getChatScopeGitState(reader: IReader, workingDirectories: readonly string[] | undefined): ISessionGitState | undefined {
		return workingDirectories
			? readFolderScopeGitState(this._metaObs.read(reader), readWorkingDirectoryScopeId(this._metaObs.read(reader), workingDirectories))
			: undefined;
	}

	/** Subscribed while a window shows this session, or while an external presentation observes it, until it disposes the observation. */
	/** @param changes Whether the gate is of a chat's changes, which also keeps the session's repository changesets observed. */
	private _createObservedSubscriptionGate(changes = false): { readonly subscribed: IObservable<boolean>; observe(): IDisposable } {
		const externalObservers = observableValue(this, 0);
		return {
			subscribed: derived(this, reader => this.isActiveSessionObs.read(reader) || externalObservers.read(reader) > 0),
			observe: () => {
				const delta = (by: number) => transaction(tx => {
					externalObservers.set(externalObservers.get() + by, tx);
					if (changes) {
						this._externalChangesObservers.set(this._externalChangesObservers.get() + by, tx);
					}
				});
				delta(1);
				return toDisposable(() => delta(-1));
			},
		};
	}

	/** Live while a window shows this session, as are the turn changes it reads; otherwise the changesets' own files apply. */
	private _createChatCurrentTurnChangesObservable(chatUriObs: IObservable<URI | undefined>): IObservable<IAgentHostCurrentTurnChanges | undefined> {
		return createChatCurrentTurnChangesObservable(
			this._options,
			this.isActiveSessionObs,
			chatUriObs,
			chatUri => this._sessionOutput.getLastTurnChanges(chatUri),
			this,
		);
	}

	/** Background shells come from the chat channel, which is only subscribed while the session is active. */
	private _createChatBackgroundShellsObservable(chatUriObs: IObservable<URI | undefined>): IObservable<readonly IChatBackgroundShell[]> {
		const chatStateObs = createActiveSessionSubscriptionObs<ChatState>(
			this._options,
			this.isActiveSessionObs,
			StateComponents.Chat,
			chatUriObs,
		);
		const outputs = new AgentHostBackgroundShellOutputs(reader => this._options.getConnection(reader));
		return derivedOpts<readonly IChatBackgroundShell[]>({ owner: this, equalsFn: structuralEquals }, reader => {
			const chatState = chatStateObs.read(reader).read(reader);
			return chatState && !(chatState instanceof Error) ? outputs.project(chatState.backgroundWork, chatUriObs.read(reader)) : [];
		});
	}

	private _createChatCanvases(chatUri?: URI): Required<Pick<IChat, 'canvases' | 'onDidChangeCanvasDefinitions' | 'observeCanvases'>> {
		const { subscribed, observe } = this._createObservedSubscriptionGate();
		const sessionStateObs = createActiveSessionSubscriptionObs<SessionState>(
			this._options, subscribed, StateComponents.Session, constObservable(this.backendUri),
		);
		const chatUriObs = chatUri ? constObservable(chatUri) : derivedOpts<URI | undefined>({ owner: this, equalsFn: isEqual }, reader => {
			const state = sessionStateObs.read(reader).read(reader);
			const resource = state && !(state instanceof Error) ? state.defaultChat : undefined;
			return resource ? URI.parse(resource) : undefined;
		});
		const chatSubscriptionObs = derived<IAgentSubscription<ChatState> | undefined>(this, reader => {
			const connection = this._options.getConnection(reader);
			if (!connection || !subscribed.read(reader)) {
				return undefined;
			}
			const resource = chatUriObs.read(reader);
			if (!resource) {
				return undefined;
			}
			return reader.store.add(connection.getSubscription(StateComponents.Chat, resource, 'AgentHostChatCanvases')).object;
		});
		const chatStateObs = derived<IObservable<ChatState | Error | undefined | null>>(this, reader => {
			const subscription = chatSubscriptionObs.read(reader);
			return subscription
				? observableFromEvent(Event.any(subscription.onDidChange, subscription.onDidError ?? Event.None), () => subscription.value)
				: constObservable(null);
		});
		const canvases = derivedOpts<ChatState['canvases']>({
			owner: this,
			equalsFn: (a, b) => a === b || (!!a && !!b && arrayEquals(a, b, (first, second) => first.resource === second.resource)),
		}, reader => {
			const chatState = chatStateObs.read(reader).read(reader);
			return !chatState || chatState instanceof Error ? undefined : chatState.canvases ?? [];
		});
		const canvasStates = mapObservableArrayCached(this, canvases.map(references => references ?? []), canvas => {
			const resource = URI.parse(canvas.resource);
			const stateObs = createActiveSessionSubscriptionObs<CanvasState>(
				this._options, subscribed, StateComponents.Canvas, constObservable(resource),
			);
			return derived(reader => {
				const state = stateObs.read(reader).read(reader);
				return this._options.instantiationService.createInstance(AgentHostCanvas, resource,
					state && !(state instanceof Error) ? state : undefined);
			});
		}, canvas => canvas.resource);
		const definitionsChangedSignal = derived<IObservable<void> | undefined>(this, reader => {
			const subscription = chatSubscriptionObs.read(reader);
			return subscription ? observableSignalFromEvent(this, getAgentHostCanvasDefinitionsChangedEvent(subscription)) : undefined;
		});
		// Emit on every registry action, snapshot, or subscription activation, but never on deactivation/disconnect.
		const definitionsChanged = derivedOpts<number | undefined>({
			owner: this,
			equalsFn: (_previous, next) => next === undefined,
		}, reader => {
			const signal = definitionsChangedSignal.read(reader);
			signal?.read(reader);
			return signal ? 0 : undefined;
		});
		return {
			canvases: derivedOpts<readonly ISessionCanvas[] | undefined>({
				owner: this,
				equalsFn: (a, b) => a === b || (!!a && !!b && a.length === b.length && a.every((canvas, index) => canvas === b[index])),
			}, reader => {
				if (canvases.read(reader) === undefined) {
					return undefined;
				}
				return canvasStates.read(reader).map(canvas => canvas.read(reader));
			}),
			onDidChangeCanvasDefinitions: Event.fromObservableLight(definitionsChanged),
			observeCanvases: observe,
		};
	}

	/**
	 * Observes the canvases of one chat of this session without the active-session gate, so
	 * a pinned canvas can find its live canvas again without showing its chat. The host counts
	 * the chat subscription as a subscriber of this session, so holding the reference keeps it resident.
	 */
	observeChatCanvases(backendChat: URI): IReference<IObservable<readonly ISessionCanvas[] | undefined>> {
		const { canvases, observeCanvases } = this._createChatCanvases(backendChat);
		const observing = observeCanvases();
		const keepAlive = recomputeInitiallyAndOnChange(canvases);
		return {
			object: canvases,
			dispose: () => {
				keepAlive.dispose();
				observing.dispose();
			},
		};
	}

	/**
	 * Observes one canvas of this session without the active-session gate. The host
	 * counts the canvas subscription as a subscriber of its owning session, so holding
	 * the reference keeps that session resident.
	 */
	observeCanvas(canvasResource: URI): IReference<IObservable<ISessionCanvas | undefined>> {
		const subscription = derived(reader => {
			const connection = this._options.getConnection(reader);
			if (!connection) {
				return undefined;
			}
			const reference = reader.store.add(connection.getSubscription(StateComponents.Canvas, canvasResource, 'AgentHostObservedCanvas'));
			return observableFromEvent(Event.any(reference.object.onDidChange, reference.object.onDidError ?? Event.None),
				() => reference.object.value as CanvasState | Error | undefined);
		});
		const canvas = derived<ISessionCanvas | undefined>(reader => {
			const state = subscription.read(reader);
			if (!state) {
				return undefined;
			}
			const value = state.read(reader);
			// A pending subscription yields a canvas without an instance ID or source.
			return value instanceof Error ? undefined : this._options.instantiationService.createInstance(AgentHostCanvas, canvasResource, value);
		});
		const keepAlive = recomputeInitiallyAndOnChange(canvas);
		return { object: canvas, dispose: () => keepAlive.dispose() };
	}

}

/**
 * `kind` literal used on `ISession.mode` when the mode slot carries a
 * custom-agent selection. The `mode.id` is then the agent's URI.
 */
export const AGENT_MODE_KIND = 'agent';

function customizationsChanged(previous: SessionState, state: SessionState): boolean {
	if (previous.customizations !== state.customizations) {
		return true;
	}
	const previousActiveCustomizations = flattenActiveClientCustomizations(previous);
	const currentActiveCustomizations = flattenActiveClientCustomizations(state);
	return !arrayEquals(previousActiveCustomizations, currentActiveCustomizations, (a, b) => {
		if (a.nonce !== undefined && a.nonce === b.nonce) {
			return true;
		}
		return a === b;
	});
}

/** Flattens the customizations contributed by every active client of a session. */
function flattenActiveClientCustomizations(state: SessionState): ClientPluginCustomization[] {
	const result: ClientPluginCustomization[] = [];
	for (const client of state.activeClients) {
		if (client.customizations) {
			result.push(...client.customizations);
		}
	}
	return result;
}

// ============================================================================
// NewSession — bundles the in-flight new-session state
// ============================================================================

/**
 * Inputs needed to construct a {@link NewSession}.
 */
interface INewSessionConstructionContext {
	/**
	 * Workspace the session is scoped to, or `undefined` for a **quick chat**
	 * (a workspace-less session not bound to any folder). When `undefined`,
	 * {@link quickChat} must be `true` and the backend session is created with
	 * no `workingDirectory` (the host assigns a throwaway scratch cwd).
	 */
	readonly workspace: ISessionWorkspace | undefined;
	/**
	 * `true` when this is a quick chat (see {@link workspace}). Forwarded to the
	 * agent host on `createSession` so the session is tagged and routed as
	 * workspace-less.
	 */
	readonly quickChat?: boolean;
	readonly sessionType: ISessionType;
	readonly providerId: string;
	readonly icon: ThemeIcon;
	readonly resourceScheme: string;
	readonly rememberedAgentUri?: string;
	/** Whether the draft's chat can add and remove folders to work in (`ISessionCapabilities.supportsChatFolders`). */
	readonly supportsChatFolders: IObservable<boolean>;
	/**
	 * The URI scheme used to reconstruct this draft's backend (wire) session URI,
	 * when it differs from the agent provider ({@link sessionType}.id). Defaults to
	 * the agent provider. Cloud sandbox creates sessions under `ahp-session:/<id>`
	 * while the agent provider is `copilot`; the eager backend `createSession`/
	 * subscribe must use this scheme so it matches the handler's create path.
	 */
	readonly backendSessionScheme?: string;
	readonly authenticationPending: IObservable<boolean>;
	readonly logService: ILogService;
	/**
	 * Optional initial config values to seed into the new session before its
	 * first {@link NewSession.resolveConfig} round-trip. Used to forward
	 * `chat.permissions.default` into the agent host's `autoApprove` slot and
	 * `git.branchPrefix` into the `worktreeBranchPrefix` slot so the values are
	 * present from the very first `resolveConfig`/`createSession`.
	 */
	readonly initialConfigValues?: Record<string, unknown>;
	readonly resolveSandboxSource?: (connection: IAgentConnection) => Promise<string | undefined> | string | undefined;
	readonly resolveInitialPermissionConfig?: (config: ResolveSessionConfigResult) => Record<string, unknown>;
	readonly initialModeId?: string;
	/**
	 * Isolation, as draft choices name it, and base branch, written under the keys the host's schema advertises on the first
	 * configuration resolution, unless the user chose them meanwhile or the host does not offer them. A draft configuration
	 * names them, as the template it carries leaves them out.
	 */
	readonly initialWorktreeConfiguration?: ISessionWorktreeConfiguration;
	/** Pull request the backend session is created from; requires a host that supports pull request sessions. */
	readonly initialPullRequestUrl?: string;
	readonly isAutomation: boolean;
	/** Provider-owned Automation or saved-draft values restored before the first configuration resolution. */
	readonly initialSessionTemplate?: IAutomationSessionTemplate;
	/** Model selected specifically for this draft. */
	readonly initialModelId?: string;
	/** Model-specific primitive values scoped specifically to this draft. */
	readonly initialModelConfiguration?: Readonly<Record<string, string | number | boolean | null>>;
	/**
	 * Optional property schemas to seed into the new session's config before its
	 * first {@link NewSession.resolveConfig} round-trip. Carried over from the
	 * provider's cache of well-known chips (isolation/branch) so those chips stay
	 * visible (disabled) while the draft re-resolves, instead of blanking.
	 */
	readonly initialConfigSchema?: Record<string, SessionConfigPropertySchema>;
	readonly initialMetadata?: Record<string, unknown>;
	/**
	 * Instantiation service used to construct the session's changeset
	 * resolvers, so the new-session skeleton surfaces the same changeset
	 * list as the committed session that replaces it.
	 */
	readonly instantiationService: IInstantiationService;
	/**
	 * Forwards `SessionState` snapshots from the eagerly-held wire
	 * subscription back to the provider. `state === undefined` is a
	 * cleanup sentinel emitted by {@link NewSession.dispose} on the
	 * close-without-graduation path so the provider can drop any cached
	 * entry it accumulated for this session. The graduation path skips
	 * this sentinel because the running-session subscription pipeline
	 * takes over ownership of the same `sessionId` key.
	 */
	readonly onSessionState?: (sessionId: string, state: SessionState | undefined) => void;
	readonly onSessionCreated: (backendSession: URI) => void;
	readonly onSessionUsed: (sessionId: string) => void;
	readonly onSessionDiscarded: (session: ISession, backendSession: URI) => void;
	readonly activeClientScope: IAgentCustomizationScope;
}

/**
 * Bundles the at-most-one in-flight "new session" — the session being
 * composed in the new-chat view before the first message is sent.
 *
 * Encapsulates:
 *  - the `ISession` skeleton + its observables (status, modelId, loading)
 *  - the user's selected model (read by `sendRequest`)
 *  - the resolved session config + a stale-request guard
 *  - the eagerly created backend session (URI + subscription) that lets the
 *    chat handler skip its legacy `createSession`-on-first-message round-trip
 *
 * Lifecycle:
 *  - {@link eagerCreate} fires `connection.createSession` then opens a state
 *    subscription. Wire ordering matters — see the comment in the body.
 *  - {@link graduate} releases the subscription without firing
 *    `disposeSession`; called when the session successfully transitions into
 *    a real running session via `sendRequest`.
 *  - {@link Disposable.dispose}/`dispose` releases the subscription **and**
 *    fires `connection.disposeSession`; called when the user abandons the
 *    new session (workspace switch, send failure, etc.).
 */
class NewSession extends Disposable {

	readonly session: ISession;
	readonly sessionId: string;
	readonly agentProvider: string;
	/** This draft's URI as the host's registry is keyed by it. */
	readonly backendUri: URI;
	readonly workspaceUri: URI | undefined;
	/** The folders the session is created in, {@link workspaceUri} first; empty without one. */
	readonly workingDirectories: readonly URI[];
	readonly requiresWorkspaceTrust: boolean;
	/** `true` when this is a workspace-less quick chat. */
	readonly isQuickChat: boolean;
	/** Ordinary drafts can also have a session template when restored or replaced. */
	readonly isAutomation: boolean;
	/** Session-kind strategy chosen once at construction (quick chat vs. workspace). */
	private readonly _kind: IAgentHostSessionKind;

	private readonly _status: ISettableObservable<SessionStatus>;
	private readonly _title: ISettableObservable<string>;
	private readonly _modelId: ISettableObservable<string | undefined>;
	private readonly _modelSource: ISettableObservable<ChatModelSource | undefined>;
	private readonly _mode: ISettableObservable<{ readonly id: string; readonly kind: string } | undefined>;
	private readonly _workspace: ISettableObservable<ISessionWorkspace | undefined>;
	private readonly _changesets = observableValue<readonly ISessionChangeset[] | undefined>(this, undefined);
	/** The changesets of the draft's repositories on their own, by backend session, changeset id and scope id: created when first asked for. */
	private readonly _repositoryChangesets = new Map<string, ISessionChangeset>();
	private readonly _isArchived = observableValue<boolean>(this, false);
	private readonly _worktreePending = observableValue<boolean>(this, false);
	private readonly _description: ISettableObservable<IMarkdownString | undefined>;
	private readonly _isNewSessionRequestInProgress = observableValue(this, false);
	readonly preparationProgress = observableValue<ISessionPreparationProgress | undefined>(this, undefined);
	private readonly _newSessionRequestActivities = new Map<number, string | undefined>();
	private _newSessionRequestId = 0;
	private readonly _isActiveSessionObs: IObservable<boolean>;
	private readonly _loading: ISettableObservable<boolean>;
	private readonly _mainChat: ISettableObservable<IChat>;
	private _selectedModelId: string | undefined;
	private _selectedAgent: ISessionAgentRef | undefined;
	private _selectedAgentSource: ISessionAgentRef | undefined;

	observeClientCustomAgents(customAgents: IObservable<readonly AgentCustomization[]>, onDidChange: () => void): void {
		let previous = customAgents.get();
		this._register(autorun(reader => {
			const current = customAgents.read(reader);
			if (current === previous) {
				return;
			}
			previous = current;
			onDidChange();
		}));
	}

	getClientCustomAgents(): readonly AgentCustomization[] {
		return this._activeClientScope.customAgents.get();
	}

	getClientAgentSourceUri(uri: URI): URI {
		return this._activeClientScope.getSyncedUri(uri) ?? uri;
	}

	/**
	 * Latest resolved config. Replaces what used to live in `_newSessionConfigs`.
	 * `undefined` indicates the most recent {@link resolveConfig} failed and no
	 * cached values are usable.
	 */
	private _config: ResolveSessionConfigResult | undefined = { schema: { type: 'object', properties: {} }, values: {} };
	private _configResolution: Promise<void> | undefined;
	private _configOperation: Promise<void> | undefined;
	private _unresolvedConfigValues: Record<string, unknown> | undefined;
	private readonly _explicitlySetConfigProperties = new Set<string>();
	private _branchLoad: Promise<readonly SessionConfigValueItem[]> | undefined;

	/**
	 * Monotonic counter for in-flight {@link resolveConfig} calls. Each call
	 * increments the counter and only writes its result back if its sequence
	 * is still the latest one. Bumped on dispose so any pending resolve
	 * discards itself.
	 */
	private _configRequestSeq = 0;
	private _hasResolvedConfig = false;
	private _initialConfigError: Error | undefined;
	private _lastResolvedConfigSchema: SessionConfigSchema | undefined;

	/**
	 * `true` while a `resolveConfig` round-trip is in flight. Distinct from
	 * {@link ISession.loading} which also stays true when required config
	 * values are missing — pickers gate on this so they stay interactive
	 * in that state. Set sync in {@link beginResolveConfigSync} so the
	 * optimistic `onDidChangeSessionConfig` pulse already exposes it.
	 */
	private readonly _isResolvingConfig: ISettableObservable<boolean>;
	private readonly _lifetimeCts = this._register(new CancellationTokenSource());
	private _eagerCreateTask: Promise<void> | undefined;
	private _eagerCreateSuspended = false;

	/** Backend session URI, set immediately before the eager `createSession` call. */
	private _backendUri: URI | undefined;
	/** The created session's advertised default chat, once known. */
	private _defaultChatUri: URI | undefined;
	/** Connection used to create the backend session, captured for `disposeSession` on tear-down. */
	private _connection: IAgentConnection | undefined;
	/** Held state subscription. Set after the wire `createSession` resolves. */
	private _subscription: IReference<IAgentSubscription<SessionState>> | undefined;
	/** Held default-chat subscription used to publish the draft's changesets. */
	private _chatSubscription: IReference<IAgentSubscription<ChatState>> | undefined;
	/**
	 * `onDidChange` listener for {@link _subscription}. Forwards every
	 * `SessionState` snapshot to the provider via {@link _onSessionState}
	 * so the new session's customizations (and any other state) reach
	 * `_lastSessionStates` while the session is still Untitled. Detached
	 * in {@link graduate} (handoff) and {@link dispose} (close-without-send).
	 */
	private readonly _stateListener = this._register(new MutableDisposable());
	private readonly _chatStateListener = this._register(new MutableDisposable());
	/** Waits for the created session's state to advertise its default chat. */
	private readonly _defaultChatWatch = this._register(new MutableDisposable());
	/**
	 * Autorun republishing active-client changes for this draft. Cleared in
	 * {@link graduate} so the session handler's own reconciliation owns
	 * republishing from then on, and the two never race.
	 */
	private readonly _activeClientPublisher = this._register(new MutableDisposable());
	private readonly _onSessionState: ((sessionId: string, state: SessionState | undefined) => void) | undefined;
	private readonly _onSessionCreated: INewSessionConstructionContext['onSessionCreated'];
	private readonly _onSessionUsed: INewSessionConstructionContext['onSessionUsed'];
	private readonly _onSessionDiscarded: INewSessionConstructionContext['onSessionDiscarded'];
	private _hasBeenUsed = false;
	get hasBeenUsed(): boolean { return this._hasBeenUsed; }

	private readonly _activeClientScope: IAgentCustomizationScope;
	private readonly _initialMetadata: Record<string, unknown> | undefined;
	private readonly _initialSessionTemplate: IAutomationSessionTemplate | undefined;
	private readonly _resolveSandboxSource: INewSessionConstructionContext['resolveSandboxSource'];
	private readonly _resolveInitialPermissionConfig: INewSessionConstructionContext['resolveInitialPermissionConfig'];
	private readonly _initialModeId: string | undefined;
	private readonly _initialWorktreeConfiguration: ISessionWorktreeConfiguration | undefined;
	private readonly _initialPullRequestUrl: string | undefined;
	readonly modelConfiguration: AutomationModelConfiguration;
	get initialMetadata(): Record<string, unknown> | undefined { return this._initialMetadata; }

	private readonly _logService: ILogService;
	private readonly _providerId: string;

	constructor(
		ctx: INewSessionConstructionContext,
		private readonly _options: IAgentHostAdapterOptions,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@ILanguageModelsService languageModelsService: ILanguageModelsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
	) {
		super();
		const initialSessionTemplate = ctx.initialSessionTemplate;
		const initialModelId = ctx.initialModelId ?? initialSessionTemplate?.modelId;
		if (ctx.initialModelConfiguration && !initialModelId) {
			throw new Error('Session model configuration requires a model identifier.');
		}
		const initialModelConfiguration = ctx.initialModelConfiguration
			?? (initialSessionTemplate?.modelId === initialModelId ? initialSessionTemplate?.modelConfiguration : undefined);
		this.modelConfiguration = this._register(new AutomationModelConfiguration(languageModelsService, initialModelId ? {
			modelId: initialModelId,
			...(initialModelConfiguration !== undefined ? { modelConfiguration: initialModelConfiguration } : {}),
		} : undefined));
		const workspaceUri = ctx.workspace?.folders[0]?.root;
		this._kind = sessionKind(!!ctx.quickChat);
		if (this._kind.requiresWorkspace && !workspaceUri) {
			throw new Error('Workspace has no repository URI');
		}
		this.workspaceUri = workspaceUri && findDevContainerSample(workspaceUri) ? undefined : workspaceUri;
		this.workingDirectories = this.workspaceUri ? [this.workspaceUri, ...ctx.workspace?.folders.slice(1).map(folder => folder.root) ?? []] : [];
		this.isQuickChat = this._kind.isQuickChat;
		this.isAutomation = ctx.isAutomation;
		this.requiresWorkspaceTrust = !!ctx.workspace?.requiresWorkspaceTrust;
		this.agentProvider = ctx.sessionType.id;
		this._providerId = ctx.providerId;
		this._logService = ctx.logService;
		this._onSessionState = ctx.onSessionState;
		this._onSessionCreated = ctx.onSessionCreated;
		this._onSessionUsed = ctx.onSessionUsed;
		this._onSessionDiscarded = ctx.onSessionDiscarded;
		this._activeClientScope = ctx.activeClientScope;
		this._register(this._activeClientScope);
		this._initialMetadata = ctx.initialMetadata;
		this._initialSessionTemplate = initialSessionTemplate;
		this._resolveSandboxSource = ctx.resolveSandboxSource;
		this._resolveInitialPermissionConfig = ctx.resolveInitialPermissionConfig;
		this._initialModeId = ctx.initialModeId;
		this._initialWorktreeConfiguration = ctx.initialWorktreeConfiguration;
		this._initialPullRequestUrl = ctx.initialPullRequestUrl;

		const resource = URI.from({ scheme: ctx.resourceScheme, path: `/${generateUuid()}` });
		this._isActiveSessionObs = derived(this, reader => isEqual(focusedSessionHostService.focusedHost.read(reader).session.read(reader)?.resource, resource));
		// Defaults to scheme == provider; only hosts that address sessions under a different
		// scheme (cloud sandbox: provider `copilot`, scheme `ahp-session`) override it.
		this.backendUri = AgentSession.uri(ctx.backendSessionScheme ?? this.agentProvider, AgentSession.id(resource));
		this._status = observableValue<SessionStatus>(this, SessionStatus.Untitled);
		this._title = observableValue<string>(this, '');
		const title = this._title;
		const updatedAt = observableValue(this, new Date());
		this._workspace = observableValue<ISessionWorkspace | undefined>(this, ctx.workspace);
		const changes = observableValueOpts<readonly (IChatSessionFileChange | IChatSessionFileChange2)[]>({ owner: this, equalsFn: sessionFileChangesEqual }, []);
		const checkpoints = observableValue(this, undefined);
		this._selectedModelId = initialModelId;
		this._selectedAgent = ctx.initialSessionTemplate?.agent ? { uri: ctx.initialSessionTemplate.agent.uri, name: '' } : undefined;
		this.pendingAgentRestore.set(ctx.rememberedAgentUri, undefined);
		this._modelId = observableValue<string | undefined>(this, this._selectedModelId);
		this._modelSource = observableValue<ChatModelSource | undefined>(this, this._selectedModelId ? ChatModelSource.Chosen : undefined);
		const mode = observableValue<{ readonly id: string; readonly kind: string } | undefined>(this, this._selectedAgent ? { id: this._selectedAgent.uri, kind: AGENT_MODE_KIND } : undefined);
		this._mode = mode;
		const isArchived = this._isArchived;
		const isRead = observableValue(this, true);
		this._description = observableValue<IMarkdownString | undefined>(this, undefined);
		const lastTurnEnd = observableValue<Date | undefined>(this, undefined);
		this._loading = observableValue(this, true);
		this._isResolvingConfig = observableValue(this, false);
		const createdAt = new Date();

		const mainChat: IChat = {
			resource, createdAt, title, updatedAt,
			workspace: this._workspace,
			status: this._status,
			changes,
			changesets: this._changesets,
			checkpoints,
			modelId: this._modelId,
			modelSource: this._modelSource,
			mode, isArchived, isRead,
			interactivity: derived(reader => applyConnectionInteractivity(ChatInteractivity.Full, this._options.readOnly?.read(reader) ?? false, this._options.allowOfflineDrafts?.read(reader) ?? false)),
			description: this._description, lastTurnEnd,
		};
		this._mainChat = observableValue<IChat>(this, mainChat);
		const authPending = ctx.authenticationPending;
		const loading = this._loading;
		const chats = this._mainChat.map(c => [c]);
		const connectionStatus = _options.connectionStatus;
		this.session = {
			sessionId: `${ctx.providerId}:${resource.toString()}`,
			resource,
			providerId: ctx.providerId,
			sessionType: ctx.sessionType.id,
			harness: toAgentHostChatHarness(ctx.sessionType.id),
			environment: _options.environment,
			application: constObservable(getSessionApplication('vscode')),
			icon: ctx.icon,
			createdAt,
			workspace: this._workspace,
			isQuickChat: constObservable(this._kind.isQuickChat),
			worktreePending: this._worktreePending,
			remoteConnectionStatus: toSessionRemoteConnectionStatus(this, connectionStatus),
			title,
			updatedAt,
			status: this._status,
			modelId: this._modelId,
			mode,
			loading: derived(reader => loading.read(reader) || authPending.read(reader)),
			isNewSessionRequestInProgress: this._isNewSessionRequestInProgress,
			preparationProgress: this.preparationProgress,
			isArchived,
			isRead,
			description: this._description,
			lastTurnEnd,
			mainChat: this._mainChat,
			chats,
			capabilities: derivedOpts<ISessionCapabilities>({ owner: this, equalsFn: structuralEquals }, reader => ({
				supportsMultipleChats: false,
				supportsRename: true,
				supportsDelete: true,
				...(ctx.supportsChatFolders.read(reader) ? { supportsChatFolders: true } : {}),
			})),
			getRepositoryChangeset: (repositoryRoot, changesetId) => this._getRepositoryChangeset(repositoryRoot, changesetId),
		};
		this.sessionId = this.session.sessionId;

		if (ctx.initialConfigValues || ctx.initialConfigSchema) {
			this._config = {
				schema: { type: 'object', properties: { ...ctx.initialConfigSchema } },
				values: { ...ctx.initialConfigValues },
			};
		}
		this._syncWorktreePending();
	}

	/**
	 * The changeset `changesetId` of one repository of a draft of several folders or repositories, once the host created
	 * the draft's backend session, as {@link AgentHostSessionAdapter.getRepositoryChangeset} has it for a created session:
	 * its Uncommitted changeset offers the draft's Checkout of that repository.
	 */
	private _getRepositoryChangeset(repositoryRoot: URI, changesetId: string): ISessionChangeset | undefined {
		const buildEntry = REPOSITORY_CHANGESET_ENTRIES.get(changesetId);
		const backendUri = this._backendUri;
		const workspace = this._workspace.get();
		if (!buildEntry || !backendUri || !workspace) {
			return undefined;
		}
		const scope = getRepositoryScope(workspace, repositoryRoot, extUri);
		if (!scope) {
			return undefined;
		}
		const scopeId = getWorkingDirectoryScopeId([(this._options.workingDirectoryUris ?? identityAgentHostResourceUriMapper).toAgentHost(scope).toString()]);
		const key = `${backendUri.toString()}\0${changesetId}\0${scopeId}`;
		let changeset = this._repositoryChangesets.get(key);
		if (!changeset) {
			const options: IAgentHostAdapterOptions = { ...this._options, onDidInvokeChangesetOperation: (operationId, metadata) => this._options.onDidInvokeChangesetOperation?.(operationId, metadata, true) };
			changeset = createChangesets(backendUri, options, this._isActiveSessionObs, [buildEntry(buildFolderChangesetOwnerUri(backendUri.toString(), scopeId))])[0];
			this._repositoryChangesets.set(key, changeset);
		}
		return changeset;
	}

	/** Re-reads the isolation pick from the cached config into {@link _worktreePending}. */
	private _syncWorktreePending(): void {
		const config = this._config;
		const isolation = config && getSessionWorkspaceProperties(config.schema).isolation;
		this._worktreePending.set(isolation
			? readSessionIsolation(isolation, config?.values[isolation.key] ?? isolation.schema.default) === 'worktree'
			: isWorktreeIsolation(config?.values), undefined);
	}

	// -- Picker mutations ----------------------------------------------------

	setSelectedModelId(modelId: string, source: ChatModelSource): void {
		this._selectedModelId = modelId;
		transaction(tx => {
			this._modelSource.set(source, tx);
			this._modelId.set(modelId, tx);
		});
	}

	getSelectedModelId(): string | undefined { return this._selectedModelId; }
	clearSelectedModelId(): void { this._selectedModelId = undefined; }
	getSelectedModel(): ModelSelection | undefined {
		const modelId = this._selectedModelId;
		if (!modelId) {
			return undefined;
		}
		const prefix = `${this.session.resource.scheme}:`;
		const config = this.modelConfiguration.getModelConfigurationForRequest(modelId);
		return {
			id: modelId.startsWith(prefix) ? modelId.slice(prefix.length) : modelId,
			...(config !== undefined ? { config } : {}),
		};
	}
	/** Untitled skeleton title used until the first request commits the session. */
	get untitledTitle(): string { return this._kind.untitledTitle; }
	readonly pendingAgentRestore = observableValue<string | undefined>(this, undefined);

	setSelectedAgent(agent: ISessionAgentRef | undefined, source: ISessionAgentRef | undefined = agent, tx?: ITransaction): void {
		if (source?.uri !== this._selectedAgentSource?.uri) {
			this.agentModelPreferenceApplied = false;
		}
		this._selectedAgent = agent;
		this._selectedAgentSource = source;
		this._mode.set(agent ? { id: agent.uri, kind: AGENT_MODE_KIND } : undefined, tx);
	}

	getSelectedAgent(): ISessionAgentRef | undefined { return this._selectedAgent; }
	agentModelPreferenceApplied = false;
	getSelectedAgentSource(): ISessionAgentRef | undefined { return this._selectedAgentSource ?? this._selectedAgent; }
	getInitialSessionTemplate(): IAutomationSessionTemplate | undefined { return this._initialSessionTemplate; }
	clearSelectedAgent(): void {
		this._selectedAgent = undefined;
		this._selectedAgentSource = undefined;
		this._mode.set(undefined, undefined);
	}

	setStatus(status: SessionStatus): void { this._status.set(status, undefined); }
	setArchived(isArchived: boolean): void { this._isArchived.set(isArchived, undefined); }
	startRequest(activity: string | undefined): IDisposable {
		const requestId = this._newSessionRequestId++;
		this._newSessionRequestActivities.set(requestId, activity);
		transaction(tx => {
			this._isNewSessionRequestInProgress.set(true, tx);
			this._description.set(activity ? new MarkdownString().appendText(activity) : undefined, tx);
		});
		return toDisposable(() => {
			if (!this._newSessionRequestActivities.delete(requestId)) {
				return;
			}
			const latestActivity = Array.from(this._newSessionRequestActivities.values()).at(-1);
			transaction(tx => {
				this._isNewSessionRequestInProgress.set(this._newSessionRequestActivities.size > 0, tx);
				this._description.set(latestActivity ? new MarkdownString().appendText(latestActivity) : undefined, tx);
			});
		});
	}
	setLoading(loading: boolean): void { this._loading.set(loading, undefined); }
	setTitle(title: string): void { this._title.set(title, undefined); }

	/** Shows the request as the title until the agent names the session. */
	setRequestTitle(query: string, title?: string): void {
		this.setTitle((title || query.split('\n')[0]).substring(0, 100) || this.untitledTitle);
	}

	setWorkspaceLabel(label: string): void {
		const workspace = this._workspace.get();
		if (workspace && workspace.label !== label) {
			this._workspace.set({ ...workspace, label }, undefined);
		}
	}

	/** Applies the session's Git and GitHub state; `sessionWorkingDirectory` is the backend URI of its first folder. */
	applySessionMeta(meta: SessionMeta | undefined, sessionWorkingDirectory: string | undefined, tx?: ITransaction): boolean {
		const workspace = this._workspace.get();
		const primaryFolder = workspace?.folders[0];
		if (!workspace || !primaryFolder) {
			return false;
		}

		const gitState = readSessionGitState(meta);
		const gitHubInfo = toGitHubInfo(meta, sessionWorkingDirectory === undefined ? undefined : URI.parse(sessionWorkingDirectory), sessionWorkingDirectory === undefined ? undefined : readWorkingDirectoryKey(meta, sessionWorkingDirectory), true);
		if (!gitState && !gitHubInfo) {
			return false;
		}

		const currentRepository = primaryFolder.gitRepository ?? {
			uri: primaryFolder.root,
			workTreeUri: undefined,
			baseBranchName: undefined,
			gitHubInfo: constObservable<IGitHubInfo | undefined>(undefined),
		};
		const nextGitHubInfo = gitHubInfo
			?? (gitState?.hasGitHubRemote === false ? undefined : currentRepository.gitHubInfo.get());
		const nextWorkspace: ISessionWorkspace = {
			...workspace,
			folders: [{
				...primaryFolder,
				gitRepository: {
					...currentRepository,
					isRepository: constObservable(true),
					branchName: gitState?.branchName ?? currentRepository.branchName,
					baseBranchName: gitState?.baseBranchName ?? currentRepository.baseBranchName,
					baseBranchRef: gitState?.baseBranchRef ?? currentRepository.baseBranchRef,
					hasGitRemote: gitState?.hasGitRemote ?? currentRepository.hasGitRemote,
					hasGitHubRemote: gitState?.hasGitHubRemote ?? currentRepository.hasGitHubRemote,
					upstreamBranchName: gitState?.upstreamBranchName ?? currentRepository.upstreamBranchName,
					defaultBranchName: gitState?.defaultBranchName ?? currentRepository.defaultBranchName,
					defaultRemoteBranchName: gitState?.defaultRemoteBranchName
						?? (gitState?.defaultBranchName !== undefined ? undefined : currentRepository.defaultRemoteBranchName),
					incomingChanges: gitState?.incomingChanges ?? currentRepository.incomingChanges,
					outgoingChanges: gitState?.outgoingChanges ?? currentRepository.outgoingChanges,
					uncommittedChanges: gitState?.uncommittedChanges ?? currentRepository.uncommittedChanges,
					gitHubInfo: constObservable(nextGitHubInfo),
				},
			}, ...workspace.folders.slice(1)],
		};
		if (sessionWorkspaceEqual(workspace, nextWorkspace)) {
			return false;
		}
		this._workspace.set(nextWorkspace, tx);
		return true;
	}

	/**
	 * Applies what the host reports about the draft's other folders: their own Git state, or that they are not
	 * repositories, as for a running session (see {@link withSessionFolderState}).
	 */
	applyFolderState(meta: SessionMeta | undefined, tx?: ITransaction): void {
		const workspace = this._workspace.get();
		const next = withSessionFolderState(workspace, meta, this._options.workingDirectoryUris ?? identityAgentHostResourceUriMapper, this._uriIdentityService.extUri);
		// The workspace's equality leaves out its repositories, which can change alone
		const sameRepositories = (workspace?.repositories ?? []).length === (next?.repositories ?? []).length
			&& (workspace?.repositories ?? []).every((repository, index) => {
				const other = next?.repositories?.[index];
				return !!other && other.kind === repository.kind && isEqual(other.root, repository.root) && isEqual(other.folder, repository.folder);
			});
		if (next && next !== workspace && (!sessionWorkspaceEqual(workspace, next) || !sameRepositories)) {
			this._workspace.set(next, tx);
		}
	}

	// -- Config --------------------------------------------------------------

	getConfig(): ResolveSessionConfigResult | undefined { return this._config; }
	getConfigForWrite(): ResolveSessionConfigResult | undefined {
		return this._config ?? (this._lastResolvedConfigSchema ? { schema: this._lastResolvedConfigSchema, values: this._unresolvedConfigValues ?? {} } : undefined);
	}
	getConfigValues(): Record<string, unknown> | undefined { return this._config && filterSessionConfigValues(this._config.schema, this._config.values); }

	/** Only pre-warming benefits from a folder draft, so other drafts keep the picked isolation. */
	private _createsInPickedFolder(): boolean {
		return !!this.workspaceUri && this._configurationService.getValue<boolean>(AgentHostPrewarmSessionsSettingId) === true;
	}

	private _getIsolationProperty() {
		return this._config && getSessionWorkspaceProperties(this._config.schema).isolation;
	}

	/**
	 * The config the backend draft is created with. With session pre-warming
	 * on, isolation stays local until Send: the draft is created in the picked
	 * folder even when the user picked
	 * (or inherited) a worktree, so the host can pre-warm it, and the first
	 * request sends the picked isolation with the rest of the draft's config
	 * (`AgentHostSessionHandler`). The host creates a picked worktree on that
	 * first send and discards the folder warm-up. The worktree base branch is
	 * dropped with the isolation, so the folder draft uses its checked-out
	 * branch until Send.
	 *
	 * A pull request is only sent with the first request too, where the host
	 * advertises that it takes a draft's pull request then
	 * (`supportsAgentHostPullRequestCheckout`): the host merges that request's
	 * config into this one, so it could not drop the pull request once another
	 * branch or the Folder isolation replaced it. Any other host gets the pull
	 * request when the session is created, as it may only accept it then.
	 */
	private _getEagerCreateConfigValues(connection: IAgentConnection): Record<string, unknown> | undefined {
		let values = this.getConfigValues();
		if (values && getSessionPullRequestUrl(values) !== undefined && supportsAgentHostPullRequestCheckout(connection.initializeResult.get())) {
			values = { ...values };
			delete values[SessionConfigKey.PullRequestUrl];
		}
		const config = this._config;
		if (!values || !config || !this._createsInPickedFolder()) {
			return values;
		}
		const workspace = getSessionWorkspaceProperties(config.schema);
		const folder = writeSessionIsolation(workspace.isolation, 'folder');
		if (!workspace.isolation || folder === undefined || values[workspace.isolation.key] === folder) {
			return values;
		}
		const eagerValues = { ...values, [workspace.isolation.key]: folder };
		delete eagerValues[workspace.baseBranchKey];
		return eagerValues;
	}

	trackConfigResolution(promise: Promise<void>): Promise<void> {
		this._configResolution = promise;
		void promise.then(
			() => this._clearConfigResolution(promise),
			() => this._clearConfigResolution(promise),
		);
		return promise;
	}

	/** The isolation and base branch it is created with, until its host resolved its configuration and they are written. */
	get pendingWorktreeConfiguration(): ISessionWorktreeConfiguration | undefined {
		return this._hasResolvedConfig ? undefined : this._initialWorktreeConfiguration;
	}

	/** The initial isolation and base branch under the keys `config`'s schema advertises, those it offers and the user chose none of. */
	private _getInitialWorktreeConfig(config: ResolveSessionConfigResult): Record<string, unknown> | undefined {
		const configuration = this._initialWorktreeConfiguration;
		if (!configuration) {
			return undefined;
		}
		const workspace = getSessionWorkspaceProperties(config.schema);
		const values: Record<string, unknown> = {};
		if (configuration.isolationMode && workspace.isolation && !this.wasConfigValueExplicitlySet(workspace.isolation.key)) {
			const value = writeSessionIsolation(workspace.isolation, configuration.isolationMode === 'workspace' ? 'folder' : configuration.isolationMode);
			if (value !== undefined) {
				values[workspace.isolation.key] = value;
			}
		}
		if (configuration.branch && workspace.baseBranch && !this.wasConfigValueExplicitlySet(workspace.baseBranch.key)) {
			values[workspace.baseBranch.key] = configuration.branch;
		}
		return values;
	}

	async waitForConfigResolution(): Promise<void> {
		while (this._configResolution) {
			await raceCancellationError(this._configResolution, this.cancellationToken);
		}
	}

	trackConfigOperation(operation: Promise<void>): void {
		this._configOperation = operation;
		void operation.then(
			() => this._clearConfigOperation(operation),
			() => this._clearConfigOperation(operation),
		);
	}

	/** Whether the backend session may only be created with the resolved initial permissions, mode, or pull request. */
	private get _requiresResolvedInitialConfig(): boolean {
		const values = this._config?.values ?? this._unresolvedConfigValues;
		return !!this._resolveInitialPermissionConfig || !!this._initialModeId || !!this._initialPullRequestUrl
			|| values?.[SessionConfigKey.AutoApprove] !== undefined || values?.approvalMode !== undefined
			|| isAutoApprovePolicyRestricted(this._configurationService, this._config?.schema);
	}

	/** Explicit consumers can retry missing configuration; background prewarming only waits. */
	async waitForConfigurationReady(retryResolution?: () => Promise<void>): Promise<void> {
		while (this._configOperation || this._configResolution) {
			if (this._configOperation) {
				await raceCancellationError(this._configOperation, this.cancellationToken);
			} else {
				await this.waitForConfigResolution();
			}
		}
		if (retryResolution && !this._config) {
			await raceCancellationError(this.trackConfigResolution(retryResolution()), this.cancellationToken);
			return this.waitForConfigurationReady();
		}
		if (this._requiresResolvedInitialConfig && !this._hasResolvedConfig) {
			throw this._initialConfigError ?? new Error(localize('agentHost.initialConfigFailed', "The initial session configuration could not be resolved."));
		}
	}

	private _clearConfigResolution(promise: Promise<void>): void {
		if (this._configResolution === promise) {
			this._configResolution = undefined;
		}
	}

	private _clearConfigOperation(promise: Promise<void>): void {
		if (this._configOperation === promise) {
			this._configOperation = undefined;
		}
	}

	/**
	 * Optimistically updates a single property in the cached config.
	 * An undefined value removes the property.
	 * Preserves the existing schema so schema-driven pickers don't flash
	 * during the async re-resolve. {@link resolveConfig} replaces both
	 * schema and values when its response lands.
	 */
	setConfigValue(property: string, value: unknown, explicitlySet = false): void {
		const current = this._config;
		const values = { ...(current?.values ?? this._unresolvedConfigValues) };
		if (value === undefined) {
			delete values[property];
		} else {
			values[property] = value;
		}
		this._config = {
			schema: current?.schema ?? this._lastResolvedConfigSchema ?? { type: 'object', properties: {} },
			values,
		};
		if (explicitlySet) {
			this._explicitlySetConfigProperties.add(property);
		}
		this._syncWorktreePending();
	}

	wasConfigValueExplicitlySet(property: string): boolean {
		return this._explicitlySetConfigProperties.has(property);
	}

	/**
	 * `true` while a {@link resolveConfig} round-trip is in flight. See
	 * {@link _isResolvingConfig} for why this is distinct from {@link ISession.loading}.
	 */
	get isResolvingConfig(): IObservable<boolean> { return this._isResolvingConfig; }

	get hasResolvedConfig(): boolean { return this._hasResolvedConfig; }
	get cancellationToken(): CancellationToken { return this._lifetimeCts.token; }

	/** Mark a resolve as starting before the optimistic event fires. */
	beginResolveConfigSync(): void {
		this._isResolvingConfig.set(true, undefined);
	}

	/**
	 * Clear the in-flight flag for early-return paths that skip
	 * {@link resolveConfig} (e.g. no connection), where the `finally`
	 * cleanup never runs.
	 */
	endResolveConfigSync(): void {
		this._isResolvingConfig.set(false, undefined);
	}

	/**
	 * Re-resolves the session config against the agent host using the
	 * currently cached values. Ignores its own response if a newer call
	 * superseded it. Returns `true` if the config was applied (i.e. this
	 * call was not stale by the time the response arrived). On failure, the
	 * cached config is cleared so {@link getConfig} returns `undefined`.
	 * @param strict Rethrow the latest resolution error instead of treating the refresh as best effort.
	 */
	async resolveConfig(connection: IAgentConnection, strict = false): Promise<boolean> {
		const seq = ++this._configRequestSeq;
		const values = this._config?.values ?? this._unresolvedConfigValues;
		this._isResolvingConfig.set(true, undefined);
		try {
			const discovered = await connection.resolveSessionConfig({
				provider: this.agentProvider,
				workingDirectory: this.workspaceUri,
				config: this._hasResolvedConfig && this._config ? filterSessionConfigValues(this._config.schema, values) : undefined,
			});
			if (seq !== this._configRequestSeq) {
				return false;
			}
			let result = discovered;
			if (!this._hasResolvedConfig || !this._config) {
				const permissions = !this._hasResolvedConfig ? this._resolveInitialPermissionConfig?.(discovered) : undefined;
				const worktree = !this._hasResolvedConfig ? this._getInitialWorktreeConfig(discovered) : undefined;
				const initial: Record<string, unknown> = { ...filterSessionConfigValues(discovered.schema, normalizeAgentHostApprovalConfig(this._configurationService, discovered, values ?? {})), ...worktree, ...permissions };
				if (discovered.schema.properties[SessionConfigKey.SandboxSource] && this._resolveSandboxSource && this._initialSessionTemplate?.config?.[SessionConfigKey.SandboxSource] === undefined) {
					try {
						const pendingSource = this._resolveSandboxSource(connection);
						const sandboxSource = typeof pendingSource === 'string' || pendingSource === undefined ? pendingSource : await pendingSource;
						if (seq !== this._configRequestSeq) {
							return false;
						}
						if (sandboxSource) {
							initial[SessionConfigKey.SandboxSource] = sandboxSource;
						}
					} catch (error) {
						this._logService.error(`[${this._providerId}] Failed to resolve sandbox source`, error);
					}
				}
				if (Object.entries(initial).some(([key, value]) => !equals(value, discovered.values[key]))) {
					const resolveWith = (config: Record<string, unknown>) => connection.resolveSessionConfig({
						provider: this.agentProvider,
						workingDirectory: this.workspaceUri,
						config: { ...filterSessionConfigValues(discovered.schema, discovered.values), ...config },
					});
					try {
						result = await resolveWith(initial);
					} catch (error) {
						// Only a host that answered refusing them, as one refuses a branch its repository no longer has, rather than a
						// lost connection, a cancellation or missing authentication, which leave them to be sent again
						const refused = error instanceof ProtocolError && !(error instanceof ClientProtocolError) && error.code !== AhpErrorCodes.AuthRequired;
						if (!refused || !worktree || Object.keys(worktree).length === 0 || seq !== this._configRequestSeq) {
							throw error;
						}
						// This resolution only goes without the isolation and base branch it is created with, at the host's own, rather
						// than the draft not resolving. Until it resolves, a draft that replaces it is still created with them.
						this._logService.warn(`[${this._providerId}] The agent host did not resolve the initial configuration with its isolation and base branch; resolving without them`, error);
						const withoutWorktree = { ...initial };
						for (const key of Object.keys(worktree)) {
							delete withoutWorktree[key];
						}
						result = await resolveWith(withoutWorktree);
					}
					if (seq !== this._configRequestSeq) {
						return false;
					}
				}
				for (const [key, value] of Object.entries(permissions ?? {})) {
					const approval = getSessionApprovalProperty(result.schema);
					const effective = approval?.key === key ? getEffectiveSessionApprovalValue(approval, result.schema, result.values)
						: result.values[key] ?? result.schema.properties[key]?.default;
					if (!equals(effective, value)) {
						throw new Error(localize('agentHost.initialPermissionRejected', "The selected session permissions could not be applied: the agent host did not apply '{0}'.", key));
					}
				}
				if (!this._hasResolvedConfig && this._initialModeId) {
					const property = result.schema.properties[SessionConfigKey.Mode];
					const effectiveMode = property ? result.values[SessionConfigKey.Mode] ?? property.default : undefined;
					if (effectiveMode !== this._initialModeId) {
						throw new Error(localize('agentHost.initialModeRejected', "The selected session mode '{0}' could not be applied.", this._initialModeId));
					}
				}
				// Hosts that support pull request sessions always advertise the property.
				if (!this._hasResolvedConfig && this._initialPullRequestUrl && result.values[SessionConfigKey.PullRequestUrl] !== this._initialPullRequestUrl) {
					throw new Error(localize('agentHost.pullRequestSessionsUnsupported', "This agent host does not support creating sessions from pull requests."));
				}
				this._initialConfigError = undefined;
				this._hasResolvedConfig = true;
			}
			this._config = result;
			this._lastResolvedConfigSchema = result.schema;
			this._unresolvedConfigValues = undefined;
			this._syncWorktreePending();
			return true;
		} catch (error) {
			if (seq !== this._configRequestSeq) {
				return false;
			}
			this._config = undefined;
			this._unresolvedConfigValues = values;
			this._syncWorktreePending();
			if (this._requiresResolvedInitialConfig && !this._hasResolvedConfig) {
				this._initialConfigError = error instanceof Error ? error : new Error(getErrorMessage(error));
				this._logService.error(`[${this._providerId}] Failed to resolve initial session configuration`, error);
			}
			if (strict) {
				throw error;
			}
			return true;
		} finally {
			// Only the latest request owns the flag.
			if (seq === this._configRequestSeq) {
				this._isResolvingConfig.set(false, undefined);
			}
		}
	}

	getConfigCompletions(connection: IAgentConnection, property: string, query: string | undefined, workingDirectory = this.workspaceUri, _meta?: Record<string, unknown>) {
		return connection.sessionConfigCompletions({
			provider: this.agentProvider,
			workingDirectory,
			config: this.getConfigValues(),
			property,
			query,
			...(_meta ? { _meta } : {}),
		});
	}

	loadBranches(connection: IAgentConnection): Promise<readonly SessionConfigValueItem[]> {
		const branch = this._config && getSessionWorkspaceProperties(this._config.schema).baseBranch;
		if (!branch) {
			return Promise.resolve([]);
		}
		if (!this._branchLoad) {
			const load = this.getConfigCompletions(connection, branch.key, undefined).then(result => result.items);
			this._branchLoad = load;
			// Share concurrent requests, but refresh on the next picker open so
			// branch creation and external Git changes are reflected.
			const forget = () => {
				if (this._branchLoad === load) {
					this._branchLoad = undefined;
				}
			};
			load.then(forget, forget);
		}
		return this._branchLoad;
	}

	// -- Backend session lifecycle -------------------------------------------

	/**
	 * Eagerly create the session on the agent host so the chat handler can
	 * skip its legacy `createSession`-on-first-message round-trip.
	 *
	 * Wire ordering matters: we must `createSession` *before* opening the
	 * subscription. Subscribing first would race the wire send — the server
	 * receives the `subscribe` before the `createSession` and rejects it as
	 * `AHP_SESSION_NOT_FOUND`, leaving the client subscription in an
	 * unrecoverable error state. The session handler would then fall back
	 * to its legacy create-and-subscribe path on the user's first send,
	 * issuing a duplicate `createSession`.
	 *
	 * If the user switches workspaces or graduates this session before the
	 * `createSession` round-trip completes, this object will have been
	 * disposed (and `_backendUri` cleared) — the bail-out check below skips
	 * opening a stale subscription.
	 *
	 * Failures are non-fatal: the legacy first-message path in
	 * `AgentHostSessionHandler._invokeAgent` re-issues `createSession` if
	 * no session state exists at send time.
	 *
	 * The session is created in the picked folder whatever isolation the
	 * draft shows; see {@link _getEagerCreateConfigValues}.
	 */
	eagerCreate(connection: IAgentConnection, canCreate: (() => Promise<boolean>) | undefined, isAllowed: () => boolean): void {
		const backendUri = this.backendUri;
		if (this._eagerCreateTask || this._backendUri?.toString() === backendUri.toString() || this._subscription) {
			return;
		}

		this._eagerCreateTask = (async () => {
			if (canCreate) {
				try {
					if (!await canCreate()) {
						return;
					}
				} catch (error) {
					this._logService.warn(`[${this._providerId}] Eager createSession precondition failed for ${backendUri.toString()}: ${error}`);
					return;
				}
			}
			if (this.cancellationToken.isCancellationRequested || this._eagerCreateSuspended || !isAllowed()) {
				return;
			}

			// Seeds the publisher below so its first run is a no-op when nothing
			// changed, without depending on the state subscription having
			// hydrated by then.
			let createdWithActiveClient: SessionActiveClient | undefined;

			try {
				if (this._requiresResolvedInitialConfig) {
					await this.waitForConfigurationReady();
				}
				await this._activeClientScope.whenResolved();
				// The folder isolation is written under the key the host's schema
				// advertises, so wait for a schema when none is cached yet.
				if (this._createsInPickedFolder() && !this._hasResolvedConfig && !this._getIsolationProperty()) {
					await this.waitForConfigResolution();
				}
				if (this.cancellationToken.isCancellationRequested || this._eagerCreateSuspended || !isAllowed()) {
					return;
				}
				let eagerConfig = this._getEagerCreateConfigValues(connection);
				if (this._resolveSandboxSource && this._initialSessionTemplate?.config?.[SessionConfigKey.SandboxSource] === undefined) {
					try {
						const pendingSource = this._resolveSandboxSource(connection);
						const sandboxSource = typeof pendingSource === 'string' || pendingSource === undefined ? pendingSource : await pendingSource;
						if (this.cancellationToken.isCancellationRequested || this._eagerCreateSuspended || !isAllowed()) {
							return;
						}
						if (sandboxSource) {
							eagerConfig = { ...eagerConfig, [SessionConfigKey.SandboxSource]: sandboxSource };
						}
					} catch (error) {
						this._logService.error(`[${this._providerId}] Failed to resolve sandbox source for eager create`, error);
					}
				}
				this._backendUri = backendUri;
				this._connection = connection;
				const activeClient = this._activeClientScope.activeClient(connection.clientId, connection.resourceUris).get();
				createdWithActiveClient = activeClient;
				const createdSession = await connection.createSession({
					provider: this.agentProvider,
					session: backendUri,
					...(this._selectedModelId ? { model: this.getSelectedModel() } : {}),
					workingDirectories: this.workingDirectories.length ? [...this.workingDirectories] : undefined,
					config: eagerConfig,
					_meta: this._initialMetadata,
					// MCP-style opt-in: offer to receive `progress` for any
					// long-running bring-up (chiefly the lazy first-use SDK
					// download, which fires later at first-message
					// materialization). The host echoes this token on each
					// `progress` frame so `_handleProgress` can correlate it.
					progressToken: generateUuid(),
					...(this._selectedAgent ? { agent: { uri: connection.resourceUris.toAgentHost(URI.parse(this._selectedAgent.uri)).toString() } } : {}),
					activeClient,
				});
				if (!isEqual(createdSession, backendUri)) {
					throw new Error(`Agent host returned unexpected session URI: ${createdSession.toString()}`);
				}
			} catch (err) {
				this._logService.warn(`[${this._providerId}] Eager createSession failed for ${backendUri.toString()}: ${err}`);
				// Clear backend bookkeeping so a later `dispose()` doesn't
				// fire `disposeSession` for a session the agent host never
				// created. Only do this if we're still the current attempt
				// (the caller may have already overwritten these fields by
				// disposing this NewSession and constructing a new one).
				if (this._backendUri?.toString() === backendUri.toString()) {
					this._backendUri = undefined;
					this._connection = undefined;
				}
				return;
			}

			// Bail if the user switched workspaces, graduated this session,
			// or otherwise disposed it while the round-trip was in flight.
			if (this._backendUri?.toString() !== backendUri.toString() || this._eagerCreateSuspended || !isAllowed()) {
				return;
			}
			this._onSessionCreated(backendUri);

			// Hold a state subscription for our lifetime so the agent host's
			// empty-session GC sees a non-zero subscriber count. The session
			// handler refcounts the same subscription via `getSubscription`
			// when chat content opens, so when we release this ref on
			// graduation the wire-level refcount stays positive.
			const ref = connection.getSubscription(StateComponents.Session, backendUri, 'BaseAgentHostSessionsProvider.session');
			this._subscription = ref;
			const subscribeDefaultChat = (state: SessionState | Error | undefined): boolean => {
				if (!state || state instanceof Error || state.defaultChat === undefined) {
					return false;
				}
				const chatUri = URI.parse(state.defaultChat);
				this._defaultChatUri = chatUri;
				const chatRef = connection.getSubscription(StateComponents.Chat, chatUri, 'BaseAgentHostSessionsProvider.chat');
				this._chatSubscription = chatRef;
				const initialChatState = chatRef.object.value;
				if (initialChatState && !(initialChatState instanceof Error)) {
					this.updateChatState(initialChatState);
				}
				this._chatStateListener.value = chatRef.object.onDidChange(chatState => this.updateChatState(chatState));
				return true;
			};
			// The session state may not be hydrated yet: subscribe to its default chat once it advertises one.
			if (!subscribeDefaultChat(ref.object.value)) {
				this._defaultChatWatch.value = ref.object.onDidChange(state => {
					if (subscribeDefaultChat(state)) {
						this._defaultChatWatch.clear();
					}
				});
			}

			// Forward `SessionState` updates back to the provider so
			// `_lastSessionStates` (and therefore `getCustomAgents`) becomes
			// populated for this still-Untitled session. Seed once from the
			// cached value, then attach a listener for subsequent deltas.
			const onSessionState = this._onSessionState;
			if (onSessionState) {
				const initial = ref.object.value;
				if (initial && !(initial instanceof Error)) {
					onSessionState(this.sessionId, initial);
				}
				this._stateListener.value = ref.object.onDidChange(state => {
					onSessionState(this.sessionId, state);
				});
			}

			// Republishes this draft's contribution whenever the customization
			// scope changes. Without it a client-owned decision made before the
			// first send — notably disabling a standalone MCP server — would
			// never reach the host, since `createSession` above only ever
			// carried a one-shot snapshot.
			let lastPublished: SessionActiveClient | undefined = createdWithActiveClient;
			this._activeClientPublisher.value = autorun(reader => {
				// Publishing an unresolved scope would transiently wipe the
				// host's customization state for this session.
				if (!this._activeClientScope.isResolved.read(reader)) {
					return;
				}
				const activeClient = this._activeClientScope.activeClient(connection.clientId, connection.resourceUris).read(reader);
				const state = ref.object.value;
				const existing = state instanceof Error ? undefined : state?.activeClients.find(client => client.clientId === activeClient.clientId);
				if (equals(existing, activeClient) || equals(lastPublished, activeClient)) {
					return;
				}
				lastPublished = activeClient;
				connection.dispatch(backendUri.toString(), {
					type: ActionType.SessionActiveClientSet,
					activeClient,
				});
			});
		})();
	}

	/** Release passive state while preserving the local unsent draft. */
	suspend(): void {
		this._eagerCreateSuspended = true;
		this.pendingAgentRestore.set(undefined, undefined);
		this._stateListener.clear();
		this._chatStateListener.clear();
		this._activeClientPublisher.clear();
		this._subscription?.dispose();
		this._subscription = undefined;
		this._chatSubscription?.dispose();
		this._chatSubscription = undefined;
	}

	async waitForEagerCreate(): Promise<void> {
		if (this._eagerCreateTask) {
			await raceCancellationError(this._eagerCreateTask, this.cancellationToken);
		}
	}

	async waitForAgentRestore(): Promise<void> {
		if (!this.pendingAgentRestore.get()) {
			return;
		}
		const subscription = this._subscription?.object;
		if (!subscription) {
			throw new Error(localize('agentHost.cannotRestoreAgent', "The last selected agent could not be restored. Choose an agent before sending."));
		}
		const subscriptionError = observableFromEvent(subscription.onDidError ?? Event.None, () => {
			const value = subscription.value;
			return value instanceof Error ? value : undefined;
		});
		const result = await waitForState(derived(reader => subscriptionError.read(reader) ?? !this.pendingAgentRestore.read(reader)),
			result => result !== false, undefined, this.cancellationToken);
		if (result instanceof Error) {
			throw result;
		}
	}

	/** Whether the host created this draft's backend session, whose state this draft then observes. */
	get hasBackendSession(): boolean {
		return this._subscription !== undefined;
	}

	private updateChatState(state: ChatState): void {
		if (!this._hasBeenUsed && (state.activeTurn !== undefined || state.turns.length > 0)) {
			this._hasBeenUsed = true;
			this._onSessionUsed(this.sessionId);
		}
		this.updateChangesets(state.changesets);
	}

	private updateChangesets(changesetsMetadata: readonly Changeset[] | undefined) {
		if (!changesetsMetadata) {
			this._changesets.set(undefined, undefined);
			return;
		}

		const chatUri = this._defaultChatUri;
		if (!chatUri) {
			this._changesets.set(undefined, undefined);
			return;
		}
		const changesets = createChangesets(this.backendUri, this._options, this._isActiveSessionObs, changesetsMetadata, chatUri);

		this._changesets.set(changesets, undefined);
	}

	/**
	 * Release the backend subscription without firing `disposeSession`.
	 * Used on the success path in `sendRequest` when the session has
	 * graduated into a real running session.
	 */
	graduate(): void {
		this._lifetimeCts.cancel();
		// Detach the new-session listener BEFORE releasing the subscription.
		// Both code paths (this one and the running-session pipeline) write
		// `_lastSessionStates` under the same `sessionId` key, so detaching
		// here hands ownership cleanly to `_ensureSessionStateSubscription`
		// without a transient empty-read window or a duplicate writer.
		this._stateListener.clear();
		this._chatStateListener.clear();
		this._defaultChatWatch.clear();
		this._activeClientPublisher.clear();
		this._subscription?.dispose();
		this._subscription = undefined;
		this._chatSubscription?.dispose();
		this._chatSubscription = undefined;
		this._backendUri = undefined;
		this._connection = undefined;
		this._configRequestSeq++;
	}

	override dispose(): void {
		this._lifetimeCts.cancel();
		// Bump the seq so any in-flight resolveConfig discards itself.
		this._configRequestSeq++;

		// Detach the state listener BEFORE firing the cleanup sentinel so
		// a racing `onDidChange` cannot re-populate `_lastSessionStates`
		// after we have asked the provider to delete the entry. Then fire
		// the sentinel so the provider drops the cached snapshot. Only
		// fires when a listener was actually wired (i.e. `eagerCreate`
		// reached the post-`createSession` branch).
		const hadListener = !!this._stateListener.value;
		this._stateListener.clear();
		this._chatStateListener.clear();
		this._defaultChatWatch.clear();
		this._activeClientPublisher.clear();
		if (hadListener) {
			this._onSessionState?.(this.sessionId, undefined);
		}

		this._subscription?.dispose();
		this._subscription = undefined;
		this._chatSubscription?.dispose();
		this._chatSubscription = undefined;

		const oldUri = this._backendUri;
		const connection = this._connection;
		this._backendUri = undefined;
		this._connection = undefined;
		if (oldUri && connection && !this._hasBeenUsed) {
			void connection.disposeSession(oldUri).then(
				() => this._onSessionDiscarded(this.session, oldUri),
				err => this._logService.warn(`[${this._providerId}] Failed to dispose eager backend session ${oldUri.toString()}: ${err}`),
			);
		} else if (!oldUri && !this._hasBeenUsed) {
			this._onSessionDiscarded(this.session, this.backendUri);
		}
		super.dispose();
	}
}

// ============================================================================
// BaseAgentHostSessionsProvider — shared base for local and remote providers
// ============================================================================

function escapeResourceLabelPathSeparators(label: string): string {
	return label.replaceAll('/', '\u2215').replaceAll('\\', '\u29F5');
}

/**
 * Shared base class for the local and remote agent host sessions providers.
 *
 * Owns the structures and flows that are identical between the two:
 * the session cache, the new-session/running-session config picker state,
 * the lazy session-state subscriptions, the AHP notification/action
 * handlers, and every connection-routed method (set/get/archive/delete/
 * rename/setModel/sendRequest).
 *
 * Subclasses supply the genuine variation points: the connection
 * accessor, the authentication-pending observable, an adapter factory,
 * URI-scheme mapping for session metadata, the agent-provider lookup, and
 * the browse UI.
 */
/** Whether the sandbox enablement the host applied, for the session and each of its chats, is the same. */
/** Whether the sandbox state pickers show (applied enablement, a failed change, a rejected selection) is the same, for the session and each chat. */
function sandboxStateEquals(previous: SessionState | undefined, current: SessionState): boolean {
	const shown = (sandbox: ISessionSandboxState | undefined) => sandbox && [sandbox.enabled, sandbox.error !== undefined, sandbox.rejectedSelection === true];
	const all = (state: SessionState | undefined) => [shown(readSessionSandboxState(state)), [...readChatSandboxStates(state)].map(([chat, sandbox]) => [chat, shown(sandbox)])];
	return structuralEquals(all(previous), all(current));
}

/**
 * Whether a new nested chat may work in `workspace`: a chat gets a folder of its own (another folder, a worktree,
 * or a scratch folder) only when its agent gives each chat its own folders; any agent can work in the session folder.
 */
function isNestedChatWorkspaceAllowed(support: INestedChatWorkspaceSupport, workspace: INestedChatWorkspace): boolean {
	if (support.multipleFolders) {
		return true;
	}
	return workspace.kind === 'folder' && workspace.isolation === 'folder' && !!support.sessionFolder && isEqual(workspace.folder, support.sessionFolder);
}

/** The cached sessions, also indexed by their resource: each is followed for chat moves while it is cached. */
class ChatMoveTrackingSessionCache extends Map<string, AgentHostSessionAdapter> {
	/** Keys by full resource, fragment included: an older host lists `<parent>#subagent/<id>` rows beside their parent. */
	private readonly _keysByResource = new ResourceMap<string>();
	/** Keys by resource without its fragment, for routing chat ids; the most recently cached row of a resource wins. */
	private readonly _keysByBaseResource = new ResourceMap<string>();

	constructor(private readonly _tracker: AgentHostChatMoveTracker<AgentHostSessionAdapter>) {
		super();
	}

	/** The cached session whose resource is `resource`. */
	getByResource(resource: URI): AgentHostSessionAdapter | undefined {
		const key = this._keysByResource.get(resource);
		const session = key !== undefined ? this.get(key) : undefined;
		return session && isEqual(session.resource, resource) ? session : undefined;
	}

	/** The key of the cached session whose resource, ignoring fragments, is `resource`. */
	getKeyIgnoringFragment(resource: URI): string | undefined {
		return this._keysByBaseResource.get(resource.with({ fragment: '' }));
	}

	override set(key: string, session: AgentHostSessionAdapter): this {
		const previous = this.get(key);
		if (previous && previous !== session) {
			this._tracker.untrack(previous);
			this._deleteResourceKey(previous, key);
		}
		super.set(key, session);
		this._keysByResource.set(session.resource, key);
		this._keysByBaseResource.set(session.resource.with({ fragment: '' }), key);
		this._tracker.track(session, reader => session.readChatBackends(reader));
		return this;
	}

	override delete(key: string): boolean {
		const previous = this.get(key);
		if (previous) {
			this._tracker.untrack(previous);
			this._deleteResourceKey(previous, key);
		}
		return super.delete(key);
	}

	override clear(): void {
		for (const session of this.values()) {
			this._tracker.untrack(session);
		}
		this._keysByResource.clear();
		this._keysByBaseResource.clear();
		super.clear();
	}

	private _deleteResourceKey(session: AgentHostSessionAdapter, key: string): void {
		if (this._keysByResource.get(session.resource) === key) {
			this._keysByResource.delete(session.resource);
		}
		const baseResource = session.resource.with({ fragment: '' });
		if (this._keysByBaseResource.get(baseResource) === key) {
			this._keysByBaseResource.delete(baseResource);
		}
	}
}

/** A chat-state subscription supplying a chat's own config values. */
interface IChatConfigSubscription extends IDisposable {
	readonly subscription: IAgentSubscription<ChatState>;
	/** `true` until the chat's state is first available, or known to be unavailable. */
	readonly resolving: IObservable<boolean>;
}

/** A `listSessions()` refresh in flight on {@link connection}, and the refresh coalesced behind it. */
interface ISessionRefresh {
	readonly connection: IAgentConnection;
	promise: Promise<void>;
	trailing: { readonly announceExistingAsAdded: boolean } | undefined;
}

/** Archives of one session that are shown before their host confirms them. */
interface IPendingSessionArchive {
	/** The archives still waiting for their host's confirmation. */
	count: number;
	/** The archived state the host last reported, which the session settles on when none of the archives is confirmed. */
	hostArchived: boolean;
}

/** The chat whose folders change, with its session and the connection whose host holds both. */
interface IChatFolderTarget {
	readonly cached: AgentHostSessionAdapter;
	readonly connection: IAgentConnection;
	readonly backendChat: URI;
	readonly chat: IChat;
}

/** The working-directory actions a chat folder change dispatches to its session or its chat. */
type ChatFolderActionType = ActionType.SessionWorkingDirectorySet | ActionType.SessionWorkingDirectoryRemoved | ActionType.ChatWorkingDirectorySet | ActionType.ChatWorkingDirectoryRemoved;

export abstract class BaseAgentHostSessionsProvider extends Disposable implements IAgentHostSessionsProvider {

	abstract readonly id: string;
	abstract readonly label: string;
	abstract readonly environment: ISessionEnvironment;
	abstract readonly icon: ThemeIcon;
	abstract readonly browseActions: readonly ISessionWorkspaceBrowseAction[];
	readonly usesCombinedNewSessionConfigPicker = true;
	readonly supportsModelConfigurationForCreation = true;
	readonly supportsPermissionsForCreation = true;
	readonly supportsAutomationSessionConfiguration = true;

	getPermissionOptionForSession(sessionId: string, chatResource?: URI): ISessionPermissionOption | undefined {
		const newSession = this._getNewSession(sessionId);
		const key = this._sessionKeyFromChatId(sessionId);
		const cached = key ? this._sessionCache.get(key) : undefined;
		const sessionType = newSession?.agentProvider ?? (chatResource && cached?.getChatAgentProvider(chatResource));
		const config = newSession?.getConfig() ?? (chatResource ? this.getSessionConfig(sessionId, chatResource) : undefined);
		if (chatResource && (this.isSessionConfigResolving(sessionId, chatResource).get()
			|| this._getChatConfigChain(sessionId, chatResource).some(resource => this._failedChatConfigs.has(resource)))) {
			return undefined;
		}
		if (!sessionType || !config) {
			return undefined;
		}
		const permissionId = getAgentHostSessionPermissionId(sessionType, config);
		const option = getAgentHostSessionPermissionOptions(sessionType, isAutoApprovePolicyRestricted(this._baseConfigurationService, config?.schema), true, config)
			.find(option => option.id === permissionId);
		const mode = config.values[SessionConfigKey.Mode] ?? config.schema.properties[SessionConfigKey.Mode]?.default;
		return option ? { ...option, comparisonModeId: typeof mode === 'string' ? mode : undefined } : undefined;
	}

	getComparisonPermissionOptionForSession(sessionId: string, sessionTypeId: string, chatResource?: URI): ISessionPermissionOption | undefined {
		const sourceSession = this._getNewSession(sessionId);
		const key = this._sessionKeyFromChatId(sessionId);
		const cached = key ? this._sessionCache.get(key) : undefined;
		const sourceSessionType = sourceSession?.agentProvider ?? (chatResource && cached?.getChatAgentProvider(chatResource));
		const sourceOption = this.getPermissionOptionForSession(sessionId, chatResource);
		if (!sourceSessionType || !sourceOption || sourceOption.locked) {
			return undefined;
		}
		if (sourceSessionType === sessionTypeId) {
			return sourceOption;
		}
		const options = getAgentHostSessionPermissionOptions(
			sessionTypeId,
			isAutoApprovePolicyRestricted(this._baseConfigurationService, (sourceSession?.getConfig() ?? (chatResource ? this.getSessionConfig(sessionId, chatResource) : undefined))?.schema),
			true,
		);
		return sourceOption.isAllowAll
			? options.find(option => option.isAllowAll)
			: options.find(option => option.isDefault);
	}

	get order(): number { return 0; }

	get sessionTypes(): readonly ISessionType[] { return this._sessionTypes; }
	protected _sessionTypes: ISessionType[] = [];

	private _lastAgents: readonly AgentInfo[] | undefined;
	private readonly _agentCapabilities = observableValue<ReadonlyMap<string, AgentCapabilities | undefined> | undefined>(this, undefined);

	protected readonly _onDidChangeSessionTypes = this._register(new Emitter<void>());
	readonly onDidChangeSessionTypes: Event<void> = this._onDidChangeSessionTypes.event;

	protected readonly _onDidChangeSessions = this._register(new PauseableEmitter<ISessionChangeEvent>({ merge: mergeSessionChangeEvents }));
	private readonly _archiveSessionLimiter = this._register(new Limiter<void>(4));
	private _archiveSessionBatches = 0;
	private readonly _pendingArchiveSessionChanges = new Map<string, ISession>();
	private readonly _archiveSessionChangeScheduler = this._register(new RunOnceScheduler(() => this._flushArchiveSessionChanges(), 0));
	/** Archives shown before their host confirms them, by raw session ID. */
	private readonly _pendingSessionArchives = new Map<string, IPendingSessionArchive>();
	private readonly _onDidChangeSessionsFromNotifications = this._register(new Emitter<ISessionChangeEvent>());
	protected readonly _onDidChangeSessionsImmediately = Event.any(this._onDidChangeSessions.event, this._onDidChangeSessionsFromNotifications.event);
	/** The changes of every session, also of those the listing scope hides: see {@link getAllSessions}. */
	readonly onDidChangeAllSessions: Event<ISessionChangeEvent> = debounceSessionChangeEvents(
		Event.map(this._onDidChangeSessionsFromNotifications.event, change => this._filterUnpublishedDrafts(change)),
		Event.map(this._onDidChangeSessions.event, change => this._filterUnpublishedDrafts(change)),
		this._store,
	);
	private _filterUnpublishedDrafts(change: ISessionChangeEvent): ISessionChangeEvent {
		return {
			added: change.added.filter(session => !this._isUnpublishedDraft(session)),
			removed: change.removed,
			changed: change.changed.filter(session => !this._isUnpublishedDraft(session)),
		};
	}
	private readonly _listedSessionChanges = this._register(new Relay<ISessionChangeEvent>());
	/** The changes of the sessions it lists: of every session, unless {@link setListingScope} scopes them. */
	readonly onDidChangeSessions: Event<ISessionChangeEvent> = this._listedSessionChanges.event;
	private readonly _listingScope = this._register(new MutableDisposable<SessionsListingScopeFilter>());
	protected readonly _onDidChangeDraftSessions = this._register(new Emitter<void>());

	protected readonly _onDidReplaceSession = this._register(new Emitter<ISessionReplacedEvent>());
	readonly onDidReplaceSession: Event<ISessionReplacedEvent> = this._onDidReplaceSession.event;

	protected readonly _onDidInvokeChangesetOperation = this._register(new Emitter<ISessionChangesetOperationInvokedEvent>());
	readonly onDidInvokeChangesetOperation: Event<ISessionChangesetOperationInvokedEvent> = this._onDidInvokeChangesetOperation.event;

	protected readonly _onDidChangeSessionConfig = this._register(new Emitter<string>());
	readonly onDidChangeSessionConfig = this._onDidChangeSessionConfig.event;
	private readonly _onDidChangeAgentMergeSessionState = this._register(new Emitter<string>());

	protected readonly _onDidChangeRootConfig = this._register(new Emitter<void>());
	readonly onDidChangeRootConfig = this._onDidChangeRootConfig.event;
	protected readonly _onDidChangeCustomAgents = this._register(new Emitter<void>());
	readonly onDidChangeCustomAgents = this._onDidChangeCustomAgents.event;

	protected readonly _onDidChangeCustomizations = this._register(new Emitter<ISession | void>());
	readonly onDidChangeCustomizations = this._onDidChangeCustomizations.event;
	private readonly _onDidDeleteNewSession = this._register(new Emitter<ISession>());
	readonly onDidDeleteNewSession: Event<ISession> = this._onDidDeleteNewSession.event;
	readonly onDidChangeModels: Event<void>;
	protected readonly _onDidChangeProviderModels = this._register(new Emitter<void>());
	/** Last-known root config state (schema + values), seeded from `RootState.config`. */
	protected _rootConfig: RootConfigState | undefined;

	/**
	 * Last-known session state per session ID, seeded from
	 * {@link _applySessionStateUpdate}. Holds the snapshot used to extract
	 * `customizations` and `activeClient.customizations` for the picker.
	 */
	protected readonly _lastSessionStates = new Map<string, SessionState>();
	/** The chat that recorded each artifact, parsed once per session `_meta` value rather than once per artifact. */
	private readonly _recordedArtifactOrigins = new WeakMap<SessionMeta, ReadonlyMap<string, string | undefined>>();
	/** Fires when {@link _lastSessionStates} or {@link _sessionCache} changes, for readers of a backend session's default chat. */
	private readonly _backendSessionsChanged = observableSignal(this);

	private readonly _chatMoveTracker = this._register(new AgentHostChatMoveTracker<AgentHostSessionAdapter>());
	readonly onDidMoveChat: Event<IChatMovedEvent> = this._chatMoveTracker.onDidMoveChat;
	/** Cache of adapted sessions, keyed by exact backend resource. */
	protected readonly _sessionCache = new ChatMoveTrackingSessionCache(this._chatMoveTracker);

	protected _refreshSessionWorkspaces(): void {
		const changed: ISession[] = [];
		// One transaction, so that observers of every session, such as the sessions list, update once rather than once per session
		transaction(tx => {
			for (const session of this._sessionCache.values()) {
				try {
					if (session.refreshWorkspace(tx)) {
						changed.push(session);
					}
				} catch (error) {
					this._logService.error(`[${this.id}] Failed to refresh workspace for session '${session.sessionId}'.`, error);
				}
			}
		});
		if (changed.length > 0) {
			this._onDidChangeSessions.fire({ added: [], removed: [], changed });
		}
	}

	/**
	 * Storage key under which {@link _sessionCache} snapshots are persisted, or
	 * `undefined` while persistence is disabled. Set via
	 * {@link _enableSessionCachePersistence}, which subclasses call once their
	 * identity fields are ready. When `undefined`, the cache is in-memory only.
	 */
	private _sessionCacheStorageKey: string | undefined;

	/**
	 * Snapshot of the source metadata for each adapter in {@link _sessionCache},
	 * keyed by exact backend resource. Captured in {@link createAdapter}/{@link updateAdapter}
	 * and re-used by {@link _persistCache} to serialize sessions without having to
	 * reconstruct every `IAgentSessionMetadata` field from observables.
	 */
	private readonly _metadataBySession = new Map<string, IAgentSessionMetadata>();
	/** Un-adopted legacy Copilot CLI rows opened from this list, watched until the host adopts them. */
	private readonly _adoptableRowOpens = this._register(new DisposableMap<string, DisposableStore>());

	/**
	 * Set when {@link _sessionCache} has changed since the last persist. The
	 * actual write happens on the next `onWillSaveState` signal from
	 * {@link IStorageService} so that bursts of notifications do not repeatedly
	 * re-serialize the whole cache.
	 */
	private _cacheDirty = false;

	/**
	 * Renders the agent host's lazy, first-use SDK download as a notification
	 * progress bar. Shared with the editor window so both surfaces render
	 * download progress identically. Fed by the `NotificationType.Progress`
	 * frames received in {@link _attachConnectionListeners}.
	 */
	private readonly _downloadProgress: AgentHostDownloadProgress;
	protected readonly _sandboxSource: AgentHostSandboxSource;

	/**
	 * Temporary sessions that have been sent (first turn dispatched) but not yet
	 * committed by the backend session list. Shown in the session list until the
	 * server reports each backend session, at which point it is replaced via
	 * {@link _onDidReplaceSession}.
	 */
	protected readonly _pendingSessions = new Map<string, ISession>();

	/**
	 * In-flight new sessions — sessions being composed in the new-chat view
	 * before their first message is sent, keyed by `sessionId`. See
	 * {@link NewSession} for the encapsulated state and lifecycle.
	 *
	 * Held as a {@link DisposableMap} so multiple new sessions can be tracked
	 * concurrently (e.g. while one is sending in the background and the composer
	 * re-seeds a fresh one). Entries are disposed individually when sent
	 * ({@link deleteAndDispose}/{@link deleteAndLeak}) or abandoned (via
	 * {@link deleteNewSession}), and all remaining entries are cleaned up when
	 * the provider itself is disposed.
	 */
	private readonly _newSessions = this._register(new DisposableMap<string, NewSession>());
	/** Keep abandoned drafts hidden until their backend removal is confirmed. */
	private readonly _unpublishedDraftSessions = new ResourceSet();

	/** The in-flight new session with the given id, if any. */
	protected _getNewSession(sessionId: string): NewSession | undefined {
		return this._newSessions.get(sessionId);
	}

	private _isUnpublishedDraft(session: ISession): boolean {
		return this._unpublishedDraftSessions.has(session.resource) && !this._pendingSessions.has(session.sessionId);
	}

	private _publishUsedDraft(sessionId: string): void {
		const draft = this._newSessions.get(sessionId);
		if (!draft || !this._unpublishedDraftSessions.delete(draft.session.resource)) {
			return;
		}
		const cached = this._sessionCache.get(draft.backendUri.toString());
		if (cached) {
			this._onDidChangeSessions.fire({ added: [cached], removed: [], changed: [] });
		}
	}

	private _discardUnpublishedDraft(session: ISession, backendSession: URI): void {
		if (!this._unpublishedDraftSessions.delete(session.resource)) {
			return;
		}
		this._removeCachedSession(backendSession.toString())?.dispose();
		this.unregisterBackendSession(backendSession);
		if (!this._store.isDisposed && this._currentSessionRefresh()) {
			void this._refreshSessions();
		}
	}

	getBackendSessionResource(sessionId: string): URI | undefined {
		return this._getBackendSessionUri(sessionId);
	}

	protected _getBackendSessionUri(sessionId: string): URI | undefined {
		const draft = this._newSessions.get(sessionId);
		if (draft) {
			return draft.backendUri;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		if (!rawId) {
			return undefined;
		}

		return this._sessionCache.get(rawId)?.backendUri;
	}

	protected _hasSession(sessionId: string): boolean {
		const rawId = this._sessionKeyFromChatId(sessionId);
		return !!rawId && this._sessionCache.has(rawId);
	}

	/**
	 * Dispose every in-flight new session, firing each one's `disposeSession`
	 * sentinel so the eagerly-created backend records are freed. Used when the
	 * connection drops and the composed-but-unsent drafts can no longer commit.
	 */
	protected _disposeAllNewSessions(): void {
		for (const sessionId of this._newSessions.keys()) {
			this._onNewSessionAbandoned(sessionId, 'providerDisposed');
		}
		const deleted = [...this._newSessions.values()];
		this._newSessions.clearAndDisposeAll();
		this._onDidChangeDraftSessions.fire();
		for (const newSession of deleted) {
			this._reportDeletedNewSession(newSession);
		}
	}

	deleteNewSession(sessionId: string): void {
		this._abandonNewSession(sessionId, 'discarded');
	}

	override dispose(): void {
		// Drafts go away with the provider: report them while the emitter is still alive.
		for (const newSession of this._newSessions.values()) {
			this._reportDeletedNewSession(newSession);
		}
		super.dispose();
	}

	/** Deletes the unsent draft `sessionId`, if any, and reports it: see {@link onDidDeleteNewSession}. */
	private _abandonNewSession(sessionId: string, reason: 'discarded' | 'sendFailed', newSession = this._newSessions.get(sessionId)): void {
		if (!newSession || this._newSessions.get(sessionId) !== newSession) {
			return;
		}
		this._onNewSessionAbandoned(sessionId, reason);
		this._newSessions.deleteAndDispose(sessionId);
		this._onDidChangeDraftSessions.fire();
		this._reportDeletedNewSession(newSession);
	}

	private _reportDeletedNewSession(newSession: NewSession): void {
		// A draft another client used stays listed as that session.
		if (!newSession.hasBeenUsed) {
			this._onDidDeleteNewSession.fire(newSession.session);
		}
	}

	protected _onNewSessionAbandoned(_sessionId: string, _reason: 'discarded' | 'sendFailed' | 'providerDisposed'): void { }

	protected _getSessionMetadata(sessionId: string): Record<string, unknown> | undefined {
		const draft = this._newSessions.get(sessionId);
		if (draft) {
			return draft.initialMetadata;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		return rawId ? this._metadataBySession.get(rawId)?._meta : undefined;
	}

	protected _getSessionMetadataByKey(rawId: string): Record<string, unknown> | undefined {
		return this._metadataBySession.get(rawId)?._meta;
	}

	/** Full resolved config (schema + values) for running sessions, keyed by session ID. */
	protected readonly _runningSessionConfigs = new Map<string, ResolveSessionConfigResult>();
	/**
	 * Chat-state subscriptions that supply a chat's own config values, keyed by
	 * backend chat. Held for visible chats and explicit configuration leases,
	 * with idle release after writes or the last consumer leaves.
	 */
	private readonly _chatConfigSubscriptions = this._register(new DisposableMap<string, IChatConfigSubscription>());
	/** Triggers when a chat config subscription is acquired or released, so held resolving observables follow it. */
	private readonly _onDidChangeChatConfigSubscriptions = observableSignal(this);
	/**
	 * Backend chats whose config subscription failed, with the session's chat catalog at that time: such a
	 * chat shows its session's values, and is subscribed again once its session's catalog changes.
	 */
	private readonly _failedChatConfigs = new Map<string, SessionState['chats'] | undefined>();
	/** Triggers when a session's chat catalog changes, so the active chats' config subscriptions follow it. */
	private readonly _onDidChangeChatCatalogs = observableSignal(this);
	private readonly _chatConfigIdleTimers = this._register(new DisposableMap<string, IDisposable>());
	/** Backend chats active in a visible session, whose config subscriptions are held without an idle timer. */
	private readonly _pinnedChatConfigs = new Set<string>();
	/** Followers of the draft agent of each shown chat, keyed by client chat and backend chat; see {@link _syncDraftAgentFollowers}. */
	private readonly _draftAgentFollowers = this._register(new DisposableMap<string, IDisposable>());
	private _draftAgentFollowersConnection: IAgentConnection | undefined;
	private readonly _chatConfigReferences = new CounterSet<string>();
	private readonly _sessionConfigLeases = this._register(new DisposableStore());
	private readonly _runningSessionConfigResolveSeq = new Map<string, number>();
	private readonly _runningModelConfigurations = this._register(new DisposableMap<string, DisposableMap<string, AutomationModelConfiguration>>());
	/**
	 * Model configuration a side chat inherited from its source chat's turn, keyed by chat
	 * resource. Per chat rather than per session so it cannot change the session's other chats;
	 * consumed by the chat's first committed request.
	 */
	private readonly _carriedOverChatModelConfigurations = new Map<string, { readonly modelId: string; readonly configuration: IAutomationSessionTemplate['modelConfiguration'] }>();

	/** Presentation seeds scoped to the harness and workspace kind; fresh drafts still resolve before accepting input. */
	private readonly _cachedConfigSchemas = new Map<string, SessionConfigSchema>();

	/**
	 * Lazy session-state subscriptions used to seed {@link _runningSessionConfigs}
	 * for sessions that already exist on the agent host (e.g. created in a prior
	 * window). The underlying wire subscription is reference-counted by
	 * {@link IAgentConnection.getSubscription}, so when the session handler is
	 * also subscribed (i.e. chat content is loaded) no extra wire subscribe is
	 * issued. Each entry is released after
	 * {@link SESSION_STATE_SUBSCRIPTION_IDLE_MS} of no calls into the keep-alive
	 * helper, so the server-side refcount can drop and any idle restored session
	 * state can be evicted on the agent host. Keyed by session ID.
	 */
	protected readonly _sessionStateSubscriptions = this._register(new DisposableMap<string, DisposableStore>());
	protected readonly _connectionChanged = observableSignal(this);
	private _chatProvidersObs: IObservable<readonly string[] | undefined> | undefined;
	/**
	 * Agent providers a new peer chat may use: those advertising multiple chats and not
	 * disabled by policy, only while the connection advertises chats backed by different
	 * agents, the host's root config still allows them (another window can turn them off
	 * after the handshake), and the user enabled the feature.
	 */
	protected get _chatProviders(): IObservable<readonly string[] | undefined> {
		if (!this._chatProvidersObs) {
			const enabled = observableConfigValue(ChatProvidersSettingId.Enabled, false, this._baseConfigurationService);
			const rootConfigChanged = observableSignalFromEvent(this, this.onDidChangeRootConfig);
			this._chatProvidersObs = derivedOpts<readonly string[] | undefined>({ owner: this, equalsFn: structuralEquals }, reader => {
				if (!enabled.read(reader)) {
					return undefined;
				}
				this._connectionChanged.read(reader);
				if (!this.connection?.initializeResult.read(reader)?.multipleChatProviders) {
					return undefined;
				}
				rootConfigChanged.read(reader);
				if (this._rootConfig?.values[ChatProvidersConfigKey.Enabled] !== true) {
					return undefined;
				}
				const providers = [...this._agentCapabilities.read(reader) ?? []]
					.filter(([provider, capabilities]) => capabilities?.multipleChats !== undefined && this._shouldAdvertiseAgent(provider) && !this._isAgentDisabledByPolicy(provider))
					.map(([provider]) => provider);
				return providers.length > 0 ? providers : undefined;
			});
		}
		return this._chatProvidersObs;
	}
	private readonly _chatCatalogLoading = new Map<string, ISettableObservable<boolean>>();
	private readonly _agentMergeSessionStateSubscriptions = this._register(new DisposableMap<string, DisposableStore>());
	private readonly _agentMergeSessionStateIdleTimers = this._register(new DisposableMap<string, IDisposable>());
	/** Per session, then per chat (`''` for the session folder). */
	private readonly _agentMergeSessionStateObservables = new Map<string, Map<string, IObservable<IAgentMergeClientState | undefined>>>();
	/** Number of observed Agent Merge state observables per session. */
	private readonly _observedAgentMergeSessionStates = new Map<string, number>();
	/** Every Agent Merge folder seen per session; see {@link _getAgentMergeValues}. */
	private readonly _agentMergeFolders = new Map<string, Record<string, unknown>>();

	/**
	 * Idle-release timers paired with {@link _sessionStateSubscriptions}. Each
	 * call to {@link _keepSessionStateAlive} resets the timer for `sessionId`;
	 * when the timer fires, the subscription is disposed and the wire
	 * `unsubscribe` flows through {@link IAgentConnection.getSubscription}'s
	 * refcount to the agent host.
	 */
	private readonly _sessionStateIdleTimers = this._register(new DisposableMap<string, IDisposable>());
	/** Consecutive `onDidError` retry count per session while chat-details references are held. */
	private readonly _sessionStateErrorRetries = new Map<string, number>();
	private static readonly MAX_SESSION_STATE_ERROR_RETRIES = 2;
	private readonly _sessionChatDetailsReferences = new SessionChatDetailsReferenceCollection(
		sessionId => {
			this._sessionStateErrorRetries.delete(sessionId);
			this._ensureSessionStateSubscription(sessionId, false);
			this._sessionStateIdleTimers.deleteAndDispose(sessionId);
		},
		sessionId => {
			this._sessionStateErrorRetries.delete(sessionId);
			if (!this._store.isDisposed) {
				this._keepSessionStateAlive(sessionId, false);
			}
		},
	);
	/** Session-state subscription stores whose draft hydration has not started; see {@link _ensureDraftHydration}. */
	private readonly _pendingDraftHydrations = new WeakMap<DisposableStore, IAgentSubscription<SessionState>>();
	private readonly _chatModelRetentionLeases = this._register(new DisposableMap<string, IDisposable>());

	/**
	 * Session ids whose views are currently visible in the Agents window. Their
	 * state subscription is pinned open (no idle release) so host-driven catalog
	 * changes the user did not initiate — most importantly spawned subagent chats
	 * ({@link ChatOriginKind.Tool}) — keep flowing into `cached.chats` while the
	 * session is on screen. Without this, the idle timer (only refreshed by
	 * client-initiated actions/queries) can release the state listener mid-view,
	 * so a subagent's `chatAdded` is dropped and its inline "Open Subagent" pill
	 * cannot resolve until the session is re-subscribed (e.g. switched away and
	 * back). Driven by {@link _syncVisibleSessionStatePins}.
	 */
	private readonly _pinnedSessionStates = new Set<string>();
	/** Sessions whose draft hydration was explicitly requested; re-applied when their subscription is recreated. */
	private readonly _hydrationRequestedSessions = new Set<string>();

	protected _cacheInitialized = false;
	protected readonly _sessionListVersion = observableValue(this, 0);
	readonly sessionListVersion: IObservable<number> = this._sessionListVersion;
	/** Triggers after every applied session listing; unlike {@link _sessionListVersion}, a connection change does not reset it. */
	private readonly _sessionListingApplied = observableSignal(this);

	private static readonly SESSION_REFRESH_RETRY_MIN_MS = 1_000;
	private static readonly SESSION_REFRESH_RETRY_MAX_MS = 30_000;

	/**
	 * Backoff timer that retries {@link _refreshSessions} after a failed
	 * attempt. A failed initial list (e.g. the agent threw
	 * `AHP_AUTH_REQUIRED` because its token wasn't yet effective server-side,
	 * or a transient offline/network error) must not leave the session list
	 * permanently empty. The timer is armed only on failure and cancelled on
	 * the next successful refresh.
	 */
	private readonly _sessionRefreshRetry = this._register(new MutableDisposable());
	private readonly _artifactIntegrations = this._register(new MutableDisposable<AgentHostArtifactIntegrations>());
	private _operationSignIn: AgentHostOperationSignIn | undefined;

	/** Current backoff delay (ms) for the session-refresh retry. */
	private _sessionRefreshRetryDelay = BaseAgentHostSessionsProvider.SESSION_REFRESH_RETRY_MIN_MS;

	/**
	 * The {@link _refreshSessions} listing in flight, if any. Refreshes requested
	 * while it is in flight coalesce into its single trailing refresh.
	 */
	private _sessionRefresh: ISessionRefresh | undefined;

	private readonly _activeSessionScope = this._register(new MutableDisposable<IAgentCustomizationScope>());
	private readonly _activeClientSyncCancellation = this._register(new MutableDisposable<ActiveClientSyncCancellationTokenSource>());
	private _activeSessionScopeSessionType: string | undefined;
	private _activeSessionScopeRoots: readonly URI[] | undefined;
	private readonly _lastPublishedActiveClients = new Map<string, { readonly connection: IAgentConnection; readonly activeClient: SessionActiveClient }>();

	constructor(
		@IChatSessionsService protected readonly _chatSessionsService: IChatSessionsService,
		@IChatService protected readonly _chatService: IChatService,
		@IChatWidgetService protected readonly _chatWidgetService: IChatWidgetService,
		@ILanguageModelsService protected readonly _languageModelsService: ILanguageModelsService,
		@IConfigurationService protected readonly _baseConfigurationService: IConfigurationService,
		@ILogService protected readonly _logService: ILogService,
		@IGitHubService protected readonly _gitHubService: IGitHubService,
		@IInstantiationService protected readonly _instantiationService: IInstantiationService,
		@ISessionHostService protected readonly _sessionHostService: ISessionHostService,
		@IFocusedSessionHostService protected readonly _focusedSessionHostService: IFocusedSessionHostService,
		@IAgentHostActiveClientService protected readonly _activeClientService: IAgentHostActiveClientService,
		@IAgentHostMcpAppToolsService private readonly _mcpAppToolsService: IAgentHostMcpAppToolsService,
		@IStorageService protected readonly _storageService: IStorageService,
		@IDialogService protected readonly _dialogService: IDialogService,
		@IWorkspaceTrustManagementService protected readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@ISessionsRecentWorkspacesService protected readonly recentWorkspacesService: ISessionsRecentWorkspacesService,
		@IUriIdentityService protected readonly _uriIdentityService: IUriIdentityService,
	) {
		super();
		this._listedSessionChanges.input = this.onDidChangeAllSessions;
		this.onDidChangeModels = Event.defer(Event.any(
			this._languageModelsService.onDidChangeLanguageModels,
			this._languageModelsService.onDidChangeModelVisibility,
			this._onDidChangeProviderModels.event,
			this.onDidChangeCustomAgents,
		), false, this._store);
		this._register(this.onDidChangeModels(() => {
			for (const draft of this._newSessions.values()) {
				this._reconcileNewSessionAgent(draft);
			}
		}));
		this._downloadProgress = this._register(this._instantiationService.createInstance(AgentHostDownloadProgress));
		this._sandboxSource = this._instantiationService.createInstance(AgentHostSandboxSource);
		this._register(toDisposable(() => {
			for (const cached of this._sessionCache.values()) {
				cached.dispose();
			}
			this._sessionCache.clear();
			this._backendSessionsChanged.trigger(undefined);
		}));

		// Keep the state subscription of every on-screen session pinned so
		// host-spawned catalog changes (e.g. subagents) reach `cached.chats`
		// live, instead of relying on the idle timer that only client actions
		// refresh.
		this._register(autorun(reader => this._syncVisibleSessionStatePins(reader)));
		// A chat's own config is subscribed while the chat is active in a visible session, including one
		// shown in a window of its own (and briefly after an explicit write); reads never subscribe. Re-run
		// when a session's config, and so whether its host lets chats set values, becomes known.
		const sessionConfigChanged = observableSignalFromEvent(this, this.onDidChangeSessionConfig);
		this._register(autorun(reader => {
			sessionConfigChanged.read(reader);
			this._onDidChangeChatCatalogs.read(reader);
			this._syncActiveChatConfigPins(reader, readShownSessions(this._sessionHostService, reader));
		}));
		// A shown chat's picker follows the agent of its draft, which another client or the host can change.
		this._register(autorun(reader => this._syncDraftAgentFollowers(reader, readShownSessions(this._sessionHostService, reader))));
		this._register(this._onDidChangeSessionsImmediately(() => {
			if (this.connection?.connectionAvailable) {
				this._getArtifactIntegrations().setConnection(this.connection);
			}
			for (const sessionId of this._observedAgentMergeSessionStates.keys()) {
				this._keepAgentMergeSessionStateAlive(sessionId);
			}
		}));
		this._register(autorun(reader => {
			this._focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			this._syncActiveClient();
		}));
		// Session-cache persistence. These listeners are inert until a subclass
		// opts in via `_enableSessionCachePersistence` (which sets the storage
		// key). They are safe to register unconditionally because they only act
		// at event time and read the key lazily.
		this._register(this._onDidChangeSessionsImmediately(e => {
			if (!this._shouldTrackSessionCacheChanges()) {
				return;
			}
			if (e.added.length > 0 || e.removed.length > 0 || e.changed.length > 0) {
				this._cacheDirty = true;
			}
			for (const removed of e.removed) {
				if (removed instanceof AgentHostSessionAdapter) {
					this._metadataBySession.delete(removed.backendUri.toString());
				}
			}
		}));
		this._register(recentWorkspacesService.onDidRemoveRecentWorkspaces(
			workspaceUris => this._forgetWorkspaceIsolations(workspaceUris)));
		this._register(this._baseConfigurationService.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(ChatHookFilesLocationsSettingId) && !event.affectsConfiguration(ChatAgentFilesLocationsSettingId) && !event.affectsConfiguration(ChatAgentSkillsLocationsSettingId)) {
				return;
			}
			for (const newSession of this._newSessions.values()) {
				this._refreshSettingsDerivedNewSessionConfig(newSession);
			}
			this._sensitiveEditLocationsBySession.clear();
			for (const cached of this._sessionCache.values()) {
				this._syncSensitiveEditLocations(cached, 'replace');
			}
		}));
		this._register(this._baseConfigurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(gitHubPullRequestMarkReadyIgnoredChecksSetting)) {
				void this._syncAgentMergeReadyIgnoredChecks();
			}
		}));
		this._register(this._storageService.onWillSaveState(() => {
			if (this._sessionCacheStorageKey && this._cacheDirty) {
				this._persistCache();
				this._cacheDirty = false;
			}
		}));
	}

	// -- Subclass hooks -------------------------------------------------------

	/** Current connection (always present for local; may be undefined while disconnected for remote). */
	protected abstract get connection(): IAgentConnection | undefined;
	get setPluginEnabled(): ((provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI) => Promise<void>) | undefined {
		const connection = this.connection;
		return connection?.setPluginEnabled
			? (provider, plugin, enabled, scope, session, chat) => connection.setPluginEnabled!(provider, plugin, enabled, scope, session, chat)
			: undefined;
	}

	get listPluginInstallations(): ((provider: AgentProvider, session?: URI, chat?: URI) => Promise<readonly IAgentPluginInstallation[]>) | undefined {
		const connection = this.connection;
		return connection?.listPluginInstallations
			? (provider, session, chat) => connection.listPluginInstallations!(provider, session, chat)
			: undefined;
	}

	/** Provider-level authentication-pending observable used to derive `loading` for sessions. */
	protected abstract get authenticationPending(): IObservable<boolean>;
	protected abstract registerBackendSession(backendSession: URI, provider: string): void;
	protected abstract unregisterBackendSession(backendSession: URI): void;

	/** Coalesces the session-resolution notifications of many {@link registerBackendSession} calls. */
	protected batchBackendRegistrations<T>(fn: () => T): T {
		return fn();
	}

	/** Connection state for remote-host sessions. */
	protected get remoteConnectionStatus(): IObservable<RemoteAgentHostConnectionStatus> | undefined {
		return undefined;
	}

	/**
	 * Subclass-specific portion of the adapter options. Base fills in
	 * the bits that are uniform across hosts (`icon`, `loading`,
	 * `mapDiffUri`) from the corresponding hooks.
	 */
	protected abstract _adapterOptions(agentProvider: string): Pick<IAgentHostAdapterOptions, 'buildWorkspace' | 'readOnly' | 'defaultChangesetKind' | 'preserveStatusWhenDisconnected' | 'externalSessionState' | 'useSessionTitleForDefaultChat' | 'isSessionTitlePlaceholder' | 'supportsCanvasPresentation' | 'supportsChatFolders' | 'servesFolderScopes'>;

	/**
	 * Hook to normalize a session's metadata before it is cached, keyed, or
	 * persisted. The default is identity. Subclasses override this when the host
	 * addresses sessions under a scheme that differs from the agent provider
	 * (e.g. a cloud sandbox host that lists sessions as `ahp-session:/<id>` while
	 * its agent provider is `copilot`), so that routing, persistence, and content
	 * resolution all agree on a single scheme. Must preserve the raw session id
	 * (URI path) so cache keys remain stable.
	 */
	protected _adoptSessionMeta(meta: IAgentSessionMetadata): IAgentSessionMetadata {
		return meta;
	}

	/**
	 * Creation addressing for a new draft, negotiated with its owning host.
	 * Committed sessions always use their exact advertised resource.
	 */
	protected _backendSessionScheme(agentProvider: string): string {
		return newAgentHostSessionUri(agentProvider, '', this.connection?.initializeResult.get()).scheme;
	}

	protected _logicalSessionTypeForBackendScheme(backendScheme: string): string {
		return backendScheme;
	}

	/**
	 * The advertised default chat of a backend session: from its session state,
	 * else from its listing, both received through the protocol client.
	 */
	private _backendDefaultChat(backendSession: URI, reader: IReader | undefined): string | undefined {
		this._backendSessionsChanged.read(reader);
		const cached = this._sessionCache.get(backendSession.toString());
		const resource = this._mapBackendSessionResource(backendSession);
		return (resource && this._lastSessionStates.get(toSessionId(this.id, resource))?.defaultChat)
			?? cached?.defaultChatBackendUri.read(reader)?.toString();
	}

	/** The client resource of a backend session, or `undefined` when this client does not know the session's provider. */
	protected _mapBackendSessionResource(resource: URI): URI | undefined {
		const known = this._sessionCache.get(resource.toString());
		if (known) {
			return known.resource;
		}
		const sessionType = this._metadataBySession.get(resource.toString())?.provider ?? AgentSession.provider(resource);
		return sessionType ? resource.with({ scheme: this.resourceSchemeForProvider(sessionType) }) : undefined;
	}

	protected sessionResource(backendSession: URI, scheme: string): URI {
		return backendSession.with({ scheme });
	}

	/** Build an adapter for the given metadata. */
	protected createAdapter(meta: IAgentSessionMetadata): AgentHostSessionAdapter {
		const provider = meta.provider ?? AgentSession.provider(meta.session);
		if (!provider) {
			throw new Error(`Agent session URI has no provider scheme: ${meta.session.toString()}`);
		}
		this.registerBackendSession(meta.session, provider);
		const resourceScheme = this.resourceSchemeForProvider(provider);

		const options = {
			resource: this.sessionResource(meta.session, resourceScheme),
			icon: this.iconForAgentProvider(provider) ?? this.icon,
			environment: this.environment.id,
			loading: this.authenticationPending,
			mapDiffUri: this._diffUriMapper(),
			workingDirectoryUris: this._workingDirectoryUris,
			gitHubService: this._gitHubService,
			instantiationService: this._instantiationService,
			getConnection: reader => {
				this._connectionChanged.read(reader);
				return this._isAgentDisabledByPolicy(provider) ? undefined : this.connection;
			},
			getBackendChatResource: chat => this.getBackendChatResource(chat),
			agentCapabilities: this._agentCapabilities,
			chatProviders: this._chatProviders,
			resourceSchemeForAgent: agentProvider => this.resourceSchemeForProvider(agentProvider),
			backendSessionScheme: this._backendSessionScheme(provider),
			mapBackendSessionResource: resource => this._mapBackendSessionResource(resource),
			getBackendDefaultChat: (backendSession, reader) => this._backendDefaultChat(backendSession, reader),
			connectionStatus: this.remoteConnectionStatus,
			// Operations only run on the changesets of the adapter created below.
			onDidInvokeChangesetOperation: (operationId, metadata, isRepositoryChangeset) => this._onDidInvokeChangesetOperation.fire({ session: adapter, operationId, metadata, isRepositoryChangeset }),
			signIn: resources => this._signInForOperation(resources),
			...this._adapterOptions(provider),
		} satisfies IAgentHostAdapterOptions;

		const rawId = meta.session.toString();
		this._metadataBySession.set(rawId, meta);
		const adapter = this._instantiationService.createInstance(AgentHostSessionAdapter, meta, this.id, resourceScheme, provider, options, this._getChatCatalogLoading(rawId), sessionId => this._acquireSessionChatDetails(sessionId));
		return adapter;
	}

	/** Ensures an adapter exists in {@link _sessionCache} for `rawMeta`, creating and announcing it when missing. */
	protected _ensureSessionInCache(rawMeta: IAgentSessionMetadata): AgentHostSessionAdapter {
		const meta = this._adoptSessionMeta(rawMeta);
		const rawId = meta.session.toString();
		const existing = this._sessionCache.get(rawId);
		if (existing) {
			return existing;
		}
		const cached = this.createAdapter(meta);
		this._sessionCache.set(rawId, cached);
		this._backendSessionsChanged.trigger(undefined);
		this._onDidChangeSessionsFromNotifications.fire({ added: [cached], removed: [], changed: [] });
		this._syncActiveClient();
		return cached;
	}

	private _getChatCatalogLoading(rawId: string): ISettableObservable<boolean> {
		let loading = this._chatCatalogLoading.get(rawId);
		if (!loading) {
			loading = observableValue(`chatCatalogLoading-${rawId}`, false);
			this._chatCatalogLoading.set(rawId, loading);
		}
		return loading;
	}

	protected updateAdapter(adapter: AgentHostSessionAdapter, meta: IAgentSessionMetadata): boolean {
		const rawId = meta.session.toString();
		if (meta.status !== undefined) {
			const status = withSessionStatusFlag(meta.status, ProtocolSessionStatus.IsArchived, this._resolveArchivedState(rawId, isSessionStatusArchived(meta.status)));
			if (status !== meta.status) {
				meta = { ...meta, status };
			}
		}
		this._metadataBySession.set(rawId, meta);
		this._cacheDirty = true;
		return adapter.update(meta);
	}

	/** Resolve host archive state before applying it to the client cache. */
	protected _resolveArchivedState(rawId: string, isArchived: boolean): boolean {
		// A host update during a pending archive, such as a listing refresh or a status change, still predates it.
		const pending = this._pendingSessionArchives.get(rawId);
		if (pending) {
			pending.hostArchived = isArchived;
			return true;
		}
		return isArchived;
	}

	/**
	 * Computes the URI resource scheme used to route session URIs to this
	 * provider's content provider for a given agent provider name. Local
	 * uses `agent-host-${provider}`; remote uses a per-connection scheme.
	 *
	 * The resource scheme is host-specific and exists purely for content
	 * provider routing. The logical {@link ISession.sessionType} is the
	 * agent provider name itself, so the same agent (e.g. `copilotcli`)
	 * appears under one shared session type across hosts.
	 */
	protected abstract resourceSchemeForProvider(provider: string): string;

	/** Format the human-readable label for a session type entry (e.g. `Copilot`). */
	protected abstract _formatSessionTypeLabel(agentLabel: string): string;

	/**
	 * Whether `provider` should be advertised as a session type by this host.
	 * Defaults to `true` (advertise everything the host reports). The local
	 * provider overrides this to suppress the agent host's Claude when the
	 * window prefers the extension-host Claude, mirroring the gate
	 * {@link AgentHostContribution} applies to the chat session contribution so
	 * the welcome picker doesn't list Claude twice.
	 */
	protected _shouldAdvertiseAgent(_provider: string): boolean {
		return true;
	}

	protected _shouldShowSavedSession(provider: string): boolean {
		return this._shouldAdvertiseAgent(provider);
	}

	protected _isAgentDisabledByPolicy(_provider: string): boolean {
		return false;
	}

	private _isSessionDisabledByPolicy(sessionId: string): boolean {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const provider = this._getNewSession(sessionId)?.agentProvider ?? (rawId ? this._sessionCache.get(rawId)?.agentProvider : undefined);
		return provider !== undefined && this._isAgentDisabledByPolicy(provider);
	}

	private _assertSessionAvailable(sessionId: string): void {
		if (this._isSessionDisabledByPolicy(sessionId)) {
			throw new Error(localize('agentDisabledByPolicy', "Your organization has disabled this agent."));
		}
	}

	protected _onSessionPolicyChanged(): void {
		this._connectionChanged.trigger(undefined);
		for (const cached of this._sessionCache.values()) {
			if (!this._isAgentDisabledByPolicy(cached.agentProvider)) {
				continue;
			}
			this._sessionStateIdleTimers.deleteAndDispose(cached.sessionId);
			this._sessionStateSubscriptions.deleteAndDispose(cached.sessionId);
			this._agentMergeSessionStateIdleTimers.deleteAndDispose(cached.sessionId);
			this._agentMergeSessionStateSubscriptions.deleteAndDispose(cached.sessionId);
			this._getChatCatalogLoading(cached.backendUri.toString()).set(false, undefined);
		}
		for (const session of this._newSessions.values()) {
			if (this._isAgentDisabledByPolicy(session.agentProvider)) {
				session.suspend();
			}
		}
		this._syncActiveClient();
	}

	protected _syncRootState(rootState: RootState | Error | undefined): void {
		if (rootState && !(rootState instanceof Error)) {
			this._syncSessionTypesFromRootState(rootState);
			this._syncRootConfigFromRootState(rootState);
			return;
		}

		this._syncAgentCapabilities(undefined);
		if (this._sessionTypes.length > 0) {
			this._sessionTypes = [];
			this._onDidChangeSessionTypes.fire();
		}
		if (this._rootConfig) {
			this._rootConfig = undefined;
			this._onDidChangeRootConfig.fire();
		}
	}

	private _syncAgentCapabilities(agents: readonly AgentInfo[] | undefined): void {
		if (this._lastAgents === agents) {
			return;
		}

		this._lastAgents = agents;
		this._agentCapabilities.set(agents ? new Map(agents.map(agent => [agent.provider, agent.capabilities])) : undefined, undefined);
		this._onDidChangeCustomAgents.fire();
		this._onDidChangeCustomizations.fire();
	}

	/**
	 * Reconcile {@link _sessionTypes} against the agents advertised by the
	 * host's root state, firing {@link onDidChangeSessionTypes} only if the
	 * id/label set actually changed.
	 */
	protected _syncSessionTypesFromRootState(rootState: RootState): void {
		this._syncAgentCapabilities(rootState.agents);
		const setupAgents = new Set(readAgentSdkSetupInfos(rootState).map(setup => setup.agent));
		const canInitializeCodexAccount = canInitializeCodexWithoutGitHub(readCodexAccountInfo(rootState));
		const next = rootState.agents
			.filter(agent => this._shouldAdvertiseAgent(agent.provider))
			.map((agent): ISessionType => ({
				id: agent.provider,
				// Isolation is host-owned; the workspace schema determines the available choices.
				supportsWorktreeConfiguration: true,
				authRequirement: resolveAgentAuthRequirement(agent),
				initializationOnSelection: setupAgents.has(agent.provider) ? {
					canInitializeWithoutGitHub: agent.provider === CODEX_AGENT_PROVIDER_ID && canInitializeCodexAccount,
				} : undefined,
				// The chat session contribution and language models for an agent-host
				// agent are registered under its resource scheme (`agent-host-<provider>`),
				// not the bare provider id, so carry it for availability lookups.
				chatSessionType: this.resourceSchemeForProvider(agent.provider),
				label: this._formatSessionTypeLabel(agent.displayName?.trim() || agent.provider),
				icon: this.iconForAgentProvider(agent.provider) ?? this.icon,
			}));

		const prev = this._sessionTypes;
		if (prev.length === next.length && prev.every((t, i) => t.id === next[i].id
			&& t.label === next[i].label
			&& t.authRequirement === next[i].authRequirement
			&& t.initializationOnSelection?.canInitializeWithoutGitHub === next[i].initializationOnSelection?.canInitializeWithoutGitHub)) {
			return;
		}
		this._sessionTypes = next;
		this._onDidChangeSessionTypes.fire();
	}

	private _sessionTypesChangedSignal: IObservable<void> | undefined;

	/**
	 * Presents a harness by the session type of the agent behind it, re-evaluating for `reader`
	 * as the host's advertised agents load or change. `undefined` until that agent is advertised.
	 */
	getHarnessPresentation(harness: string, reader?: IReader): IHarnessPresentation | undefined {
		if (reader) {
			this._sessionTypesChangedSignal ??= observableSignalFromEvent(this, this.onDidChangeSessionTypes);
			this._sessionTypesChangedSignal.read(reader);
		}
		const sessionType = this.getHarnessSessionType(harness);
		return sessionType ? { label: sessionType.label, icon: sessionType.icon } : undefined;
	}

	/** The advertised session type of the agent behind a harness, `undefined` until the host advertises it. */
	getHarnessSessionType(harness: string): ISessionType | undefined {
		return this._sessionTypes.find(type => toAgentHostChatHarness(type.id) === harness);
	}

	/**
	 * Returns the {@link ThemeIcon} associated with a known agent provider, or
	 * `undefined` when the provider is not recognised.
	 */
	private iconForAgentProvider(provider: string): ThemeIcon | undefined {
		if (isCopilotAgentHostProvider(provider)) {
			return CopilotCLISessionType.icon;
		}

		if (provider.includes('claude')) {
			return Codicon.claude;
		}

		if (provider === 'openai' || provider.includes('codex')) {
			return Codicon.openai;
		}

		return undefined;
	}

	/**
	 * Reconcile {@link _rootConfig} against {@link RootState.config}, firing
	 * {@link onDidChangeRootConfig} only when schema or values actually change.
	 */
	protected _syncRootConfigFromRootState(rootState: RootState): void {
		const next = rootState.config;
		const prev = this._rootConfig;
		if (prev === next) {
			return;
		}
		if (!next) {
			this._rootConfig = undefined;
			this._onDidChangeRootConfig.fire();
			return;
		}
		if (prev?.schema === next.schema && equals(prev.values, next.values)) {
			return;
		}
		this._rootConfig = next;
		this._onDidChangeRootConfig.fire();
	}

	abstract resolveWorkspace(repositoryUri: URI): ISessionWorkspace | undefined;

	/** Optional event fired when the underlying connection is lost; used to short-circuit `_waitForNewSession`. */
	protected get onConnectionLost(): Event<void> { return Event.None; }

	/** Whether captured Automation templates are converted to the native configuration vocabulary (GitHub environments only). */
	protected get usesNativeAutomationTemplateConfig(): boolean { return false; }

	private _toAutomationTemplateConfig(schema: SessionConfigSchema | undefined, values: Record<string, unknown>): Record<string, unknown> {
		return omitAutomationSessionTemplateConfigValues(this.usesNativeAutomationTemplateConfig ? toNativeAutomationTemplateConfig(schema, values) : values);
	}

	/** Maps a host working-directory URI into the owning connection's client space. */
	protected mapWorkingDirectoryUri(uri: URI): URI { return this.connection?.resourceUris.fromAgentHost(uri) ?? uri; }

	/**
	 * Whether a client resource is on this provider's host, so that it may be sent to it. A provider that cannot tell
	 * owns none.
	 */
	protected _isResourceOfThisHost(_resource: URI): boolean { return false; }

	/** Maps a client working-directory URI into the owning connection's host space. */
	protected mapWorkingDirectoryToHost(uri: URI): URI { return this.connection?.resourceUris.toAgentHost(uri) ?? uri; }

	/** Working directories between the host's and the client's URI space, as {@link mapWorkingDirectoryUri} and {@link mapWorkingDirectoryToHost} map them. */
	private readonly _workingDirectoryUris: IAgentHostResourceUriMapper = {
		fromAgentHost: uri => this.mapWorkingDirectoryUri(uri),
		toAgentHost: uri => this.mapWorkingDirectoryToHost(uri),
	};

	/** Maps host filesystem projects into client space while retaining repository URLs. */
	protected mapProjectUri(uri: URI): URI { return uri.scheme === Schemas.file ? this.mapWorkingDirectoryUri(uri) : uri; }

	// -- Session listing ------------------------------------------------------

	getSessionTypes(_repositoryUri: URI): ISessionType[] {
		return [...this.sessionTypes];
	}

	private _syncActiveClient(): void {
		const cancellation = new ActiveClientSyncCancellationTokenSource();
		this._activeClientSyncCancellation.value = cancellation;
		const activeSession = this._focusedSessionHostService.focusedHost.get().session.get();
		if (!activeSession || activeSession.providerId !== this.id) {
			this._clearActiveSessionScope();
			return;
		}

		const rawId = this._sessionKeyFromChatId(activeSession.sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!rawId || !cached || !connection || this._isAgentDisabledByPolicy(cached.agentProvider)) {
			this._clearActiveSessionScope();
			return;
		}

		const sessionType = this.resourceSchemeForProvider(cached.agentProvider);
		const scopeRoots = cached.isQuickChat.get() ? [] : cached.userWorkingDirectories;
		let scope = this._activeSessionScope.value;
		if (!scope || this._activeSessionScopeSessionType !== sessionType || !this._activeClientService.areScopeRootsEqual(this._activeSessionScopeRoots, scopeRoots)) {
			scope = this._activeClientService.acquireScope(sessionType, scopeRoots);
			this._activeSessionScope.value = scope;
			this._activeSessionScopeSessionType = sessionType;
			this._activeSessionScopeRoots = [...scopeRoots];
		}

		void this._dispatchActiveClientWhenResolved(cancellation.token, activeSession.sessionId, rawId, cached, connection, scope);
	}

	private async _dispatchActiveClientWhenResolved(
		token: CancellationToken,
		activeSessionId: string,
		rawId: string,
		cached: AgentHostSessionAdapter,
		connection: IAgentConnection,
		scope: IAgentCustomizationScope,
	): Promise<void> {
		await raceCancellation(scope.whenResolved(), token);
		const activeSession = this._focusedSessionHostService.focusedHost.get().session.get();
		if (
			token.isCancellationRequested ||
			this._isAgentDisabledByPolicy(cached.agentProvider) ||
			scope !== this._activeSessionScope.value ||
			this.connection !== connection ||
			this._sessionCache.get(rawId) !== cached ||
			activeSession?.providerId !== this.id ||
			activeSession.sessionId !== activeSessionId
		) {
			return;
		}
		this._publishActiveClient(cached, connection, scope);
	}

	/**
	 * Publishes this client as an active client of `cached` while the returned disposable is held, as it is for the focused
	 * session. The host restarts a chat whose runtime it released, and the canvases it had open, only for a contributing
	 * client, whose customizations provide them.
	 */
	private _contributeActiveClient(rawId: string, cached: AgentHostSessionAdapter): IDisposable {
		const connection = this.connection;
		if (!connection || this._isAgentDisabledByPolicy(cached.agentProvider)) {
			return Disposable.None;
		}
		const scope = this._activeClientService.acquireScope(this.resourceSchemeForProvider(cached.agentProvider), cached.isQuickChat.get() ? [] : cached.userWorkingDirectories);
		const cancellation = new CancellationTokenSource();
		raceCancellation(scope.whenResolved(), cancellation.token).then(() => {
			// Hydrating the session can replace its adapter meanwhile; publish to the one that represents it now.
			const current = this._sessionCache.get(rawId);
			if (!cancellation.token.isCancellationRequested && this.connection === connection && current && !this._isAgentDisabledByPolicy(current.agentProvider)) {
				// The host forgets contributions to a session it released without telling this client, so an earlier publication proves nothing.
				this._lastPublishedActiveClients.delete(current.backendUri.toString());
				this._publishActiveClient(current, connection, scope);
			}
		}, error => this._logService.warn(`[${this.id}] Failed to contribute to session ${cached.backendUri.toString()}`, error));
		return toDisposable(() => {
			cancellation.dispose(true);
			scope.dispose();
		});
	}

	private _publishActiveClient(cached: AgentHostSessionAdapter, connection: IAgentConnection, scope: IAgentCustomizationScope): void {
		// Both publishers share a client ID, so match the chat handler's composed snapshot.
		const sessionTools = this._activeClientService.acquireSessionTools(cached.resource);
		let activeClient: SessionActiveClient;
		try {
			activeClient = composeSessionActiveClient(
				scope.activeClient(connection.clientId, connection.resourceUris).get(),
				sessionTools.object.get(),
				this._mcpAppToolsService.getToolDefinitions(cached.resource).get(),
			);
		} finally {
			sessionTools.dispose();
		}
		const channel = cached.backendUri.toString();
		const subscriptionState = connection.getSubscriptionUnmanaged(StateComponents.Session, cached.backendUri)?.verifiedValue;
		const existing = subscriptionState?.activeClients.find(client => client.clientId === activeClient.clientId);
		if (equals(existing, activeClient)) {
			this._lastPublishedActiveClients.delete(channel);
			return;
		}
		const lastPublished = this._lastPublishedActiveClients.get(channel);
		if (lastPublished?.connection === connection && equals(lastPublished.activeClient, activeClient)) {
			return;
		}

		this._lastPublishedActiveClients.set(channel, { connection, activeClient });
		connection.dispatch(channel, {
			type: ActionType.SessionActiveClientSet,
			activeClient,
		});
	}

	private _clearActiveSessionScope(): void {
		this._activeClientSyncCancellation.clear();
		this._activeSessionScope.clear();
		this._activeSessionScopeSessionType = undefined;
		this._activeSessionScopeRoots = undefined;
	}

	/**
	 * Reports that `event.from` was replaced by `event.to`, once its listing scope lists the sessions as they are now: who
	 * learns of the replacement, such as the sessions management service, can look either up at once.
	 */
	protected _replaceSession(event: { readonly from: ISession; readonly to: ISession }): void {
		this._listingScope.value?.rematch();
		this._onDidReplaceSession.fire(event);
	}

	/**
	 * Lists only the sessions of `scope` from then on, such as those of an editor window's folders, in {@link getSessions}
	 * and {@link onDidChangeSessions}. Lookups, such as {@link getAllSessions} and {@link getSessionByResource}, still find
	 * every session.
	 */
	setListingScope(scope: ISessionsListingScope): void {
		const previous = this.getSessions();
		const filter = new SessionsListingScopeFilter(scope, () => this.getAllSessions(), this.onDidChangeAllSessions);
		this._listingScope.value = filter;
		this._listedSessionChanges.input = filter.onDidChangeSessions;
		// Who listens already learns how the listing changed, also the first time. A window should still set its scope before
		// its views subscribe, so that they never list sessions outside it.
		filter.announceFrom(previous);
	}

	/** The sessions it lists: those of {@link getAllSessions}, or of them those in its listing scope. Subclasses that list sessions their own way override {@link getAllSessions}, not this. */
	getSessions(): ISession[] {
		const listingScope = this._listingScope.value;
		return listingScope ? listingScope.getSessions() : this.getAllSessions();
	}

	/** Every session it knows, also those its listing scope hides; for looking a session up, and what it lists without a scope. */
	getAllSessions(): ISession[] {
		this._ensureSessionCache();
		// Filter at read time (rather than evicting from the cache) so a gate
		// flip is instant in both directions: hidden sessions stay cached and
		// reappear immediately when the preference flips back. The default gate
		// admits everything; only the local provider suppresses the agent host's
		// Claude when the window prefers the extension-host Claude.
		//
		// Both `agentProvider` (cached) and `sessionType` (pending) carry the
		// bare provider name (e.g. `claude`), which is what the gate expects —
		// NOT the `agent-host-<provider>` resource scheme from
		// `resourceSchemeForProvider`. Keep it that way.
		//
		// Subclasses whose `_shouldAdvertiseAgent` can change at runtime MUST
		// fire `onDidChangeSessions` when it does, so consumers re-query and
		// re-filter (see the local provider's `preferAgentHost` listener).
		const pendingSessions = [...this._pendingSessions.values()];
		const pendingResources = new ResourceSet(pendingSessions.map(pendingSession => pendingSession.resource));
		// The gate reads settings, so decide it once per agent rather than once per session.
		const showSavedSessions = new Map<string, boolean>();
		const sessions: ISession[] = [];
		for (const cached of this._sessionCache.values()) {
			if (this._isUnpublishedDraft(cached)) {
				continue;
			}
			if (pendingResources.has(cached.resource)) {
				continue;
			}
			let show = showSavedSessions.get(cached.agentProvider);
			if (show === undefined) {
				show = this._shouldShowSavedSession(cached.agentProvider);
				showSavedSessions.set(cached.agentProvider, show);
			}
			if (show) {
				sessions.push(cached);
			}
		}
		for (const pendingSession of pendingSessions) {
			if (this._shouldAdvertiseAgent(pendingSession.sessionType)) {
				sessions.push(pendingSession);
			}
		}
		return sessions;
	}

	/**
	 * The session of {@link getAllSessions} with the given resource, looked up by key rather than by listing every
	 * session. Unlike {@link getSessionByResource}, it does not keep the session's state subscribed.
	 */
	getSession(resource: URI): ISession | undefined {
		this._ensureSessionCache();
		// A pending first turn hides the cached session of the same resource, as in `getAllSessions`.
		for (const pendingSession of this._pendingSessions.values()) {
			if (isEqual(pendingSession.resource, resource)) {
				return this._shouldAdvertiseAgent(pendingSession.sessionType) ? pendingSession : undefined;
			}
		}
		const cached = this._sessionCache.getByResource(resource);
		if (!cached || this._isUnpublishedDraft(cached) || !this._shouldShowSavedSession(cached.agentProvider)) {
			return undefined;
		}
		return cached;
	}

	createSessionSearch(): ISessionsProviderSearch | undefined {
		const connection = this.connection;
		if (!supportsAgentHostSessionSearch(connection)) {
			return undefined;
		}
		const search = new AgentHostSessionSearch(connection);
		const results = derived(reader => {
			// Results can arrive before the sessions they name are listed.
			this._backendSessionsChanged.read(reader);
			const matches: ISessionSearchResult[] = [];
			for (const result of search.state.read(reader)?.results ?? []) {
				if (result.kind !== SearchResultKind.Session) {
					continue;
				}
				const resource = this._mapBackendSessionResource(URI.parse(result.resource));
				const session = resource && this.getSession(resource);
				if (session) {
					const highlights = result.match.highlights.map(highlight => ({ start: highlight.rangeStart, end: highlight.rangeEnd }));
					// The host matched its own title; highlight the row's title only when it shows that same text.
					const matchInTitle = result.match.text === result.title && result.title === session.title.read(reader);
					const excerpt = matchInTitle ? { text: result.match.text, highlights } : focusSessionSearchExcerpt(result.match.text, highlights);
					matches.push({ session, score: result.score ?? 0, match: excerpt.text, highlights: excerpt.highlights, matchInTitle });
				}
			}
			return matches;
		});
		const complete = derived(reader => {
			const status = search.state.read(reader)?.lifecycle.status;
			return status === SearchLifecycleStatus.Completed || status === SearchLifecycleStatus.Failed;
		});
		return { results, complete, setQuery: text => search.setQuery(text), dispose: () => search.dispose() };
	}

	protected getResourceLabelHomes(): { readonly uri: URI; readonly label: string }[] {
		const homes: { readonly uri: URI; readonly label: string }[] = [];
		for (const session of this.getKnownSessions()) {
			try {
				const adapter = session instanceof AgentHostSessionAdapter ? session : undefined;
				// Scratch folders the host reports, in any session (a moved-in quick chat keeps its own); without them, a quick chat's folders.
				const scratchFolders = adapter?.scratchFolders ?? [];
				const folders = scratchFolders.length > 0 ? scratchFolders : session.isQuickChat?.get() ? adapter?.workingDirectories ?? [] : [];
				if (folders.length > 0) {
					const label = this.getResourceLabelHomeLabel(session);
					homes.push(...folders.map(uri => ({ uri, label })));
				}
			} catch (error) {
				this._logService.error(`[${this.id}] Failed to read resource label homes for session '${session.sessionId}'.`, error);
			}
		}
		return homes;
	}

	private readonly _resourceLabelHomeRegistrations = this._register(new DisposableMap<string>());
	private readonly _resourceLabelHomeLabels = new Map<string, Map<string, string>>();
	private readonly _resourceLabelHomeFormattingEvents = this._register(new DisposableMap<string, Emitter<void>>());

	protected updateResourceLabelHomeFormatters(homes: readonly { readonly uri: URI; readonly label: string }[], labelService: ILabelService): void {
		const groups = new Map<string, { readonly parent: URI; readonly labels: Map<string, string> }>();
		for (const home of homes) {
			const parent = dirname(home.uri);
			const key = getComparisonKey(parent);
			let group = groups.get(key);
			if (!group) {
				group = { parent, labels: new Map() };
				groups.set(key, group);
			}
			group.labels.set(basename(home.uri), home.label);
		}

		const registrationKeys = new Set<string>();
		const removedGroupKeys = new Set(this._resourceLabelHomeLabels.keys());
		const changedFormattingEvents: Emitter<void>[] = [];
		for (const [key, group] of groups) {
			removedGroupKeys.delete(key);
			const previousLabels = this._resourceLabelHomeLabels.get(key);
			this._resourceLabelHomeLabels.set(key, group.labels);
			let formattingEvent = this._resourceLabelHomeFormattingEvents.get(key);
			if (!formattingEvent) {
				formattingEvent = new Emitter<void>();
				this._resourceLabelHomeFormattingEvents.set(key, formattingEvent);
			} else if (previousLabels && !mapsStrictEqualIgnoreOrder(previousLabels, group.labels)) {
				changedFormattingEvents.push(formattingEvent);
			}
			const separator = labelService.getSeparator(group.parent.scheme, group.parent.authority);
			const templateKey = `template:${key}`;
			if (group.labels.size > (group.labels.has('') ? 1 : 0)) {
				registrationKeys.add(templateKey);
				if (!this._resourceLabelHomeRegistrations.has(templateKey)) {
					this._resourceLabelHomeRegistrations.set(templateKey, labelService.registerFormatter({
						home: joinPath(group.parent, '${sessionId}'),
						onDidChangeFormatting: formattingEvent.event,
						formatting: context => {
							const label = this._resourceLabelHomeLabels.get(key)?.get(context.parameters.get('sessionId') ?? '');
							return label === undefined ? undefined : { label, separator };
						},
					}));
				}
			}
			const rootKey = `root:${key}`;
			if (group.labels.has('')) {
				registrationKeys.add(rootKey);
				if (!this._resourceLabelHomeRegistrations.has(rootKey)) {
					this._resourceLabelHomeRegistrations.set(rootKey, labelService.registerFormatter({
						home: group.parent,
						onDidChangeFormatting: formattingEvent.event,
						formatting: () => {
							const label = this._resourceLabelHomeLabels.get(key)?.get('');
							return label === undefined ? undefined : { label, separator };
						},
					}));
				}
			}
		}
		for (const [key] of this._resourceLabelHomeRegistrations) {
			if (!registrationKeys.has(key)) {
				this._resourceLabelHomeRegistrations.deleteAndDispose(key);
			}
		}
		for (const key of removedGroupKeys) {
			this._resourceLabelHomeLabels.delete(key);
			this._resourceLabelHomeFormattingEvents.deleteAndDispose(key);
		}
		for (const formattingEvent of changedFormattingEvents) {
			formattingEvent.fire();
		}
	}

	protected getResourceLabelHomeLabel(session: ISession): string {
		const providerLabel = escapeResourceLabelPathSeparators(this.sessionTypes.find(type => type.id === session.sessionType)?.label ?? session.sessionType);
		const sessionLabel = escapeResourceLabelPathSeparators(session.title.get() || localize('sessionHome', "Session"));
		return `${providerLabel}/${sessionLabel}`;
	}

	protected getKnownSessions(): ISession[] {
		const sessions = new Map<string, ISession>();
		for (const session of this._sessionCache.values()) {
			sessions.set(session.resource.toString(), session);
		}
		for (const newSession of this._newSessions.values()) {
			sessions.set(newSession.session.resource.toString(), newSession.session);
		}
		for (const pendingSession of this._pendingSessions.values()) {
			sessions.set(pendingSession.resource.toString(), pendingSession);
		}
		return [...sessions.values()];
	}

	/**
	 * Reports `agentHost.legacyCopilotCliMigrationOpen` when `resource` is an
	 * un-adopted legacy Copilot CLI row of this list being opened, and returns
	 * whether it is one. Opening such a row subscribes to the session, which the
	 * host adopts without the client probe; without delaying the open, this
	 * waits for the adopted summary that clears the row's adoptable marker.
	 */
	protected _reportAdoptableRowOpen(resource: URI, reason: SessionResourceResolveReason | undefined, telemetryService: ITelemetryService): boolean {
		this._ensureSessionCache();
		let rawId: string | undefined;
		let backendSession: URI | undefined;
		for (const [key, cached] of this._sessionCache) {
			if (isEqual(cached.resource, resource)) {
				rawId = key;
				backendSession = cached.backendUri;
				break;
			}
		}
		if (rawId === undefined || backendSession === undefined || !readSessionEhcliAdoptable(this._metadataBySession.get(rawId)?._meta)) {
			return false;
		}
		if (this._adoptableRowOpens.has(rawId)) {
			// The open that started the watch reports it.
			return true;
		}
		const key = rawId;
		const source = reason ?? 'open';
		const row = { entry: 'agentHostRow', backendSession } as const;
		const store = new DisposableStore();
		this._adoptableRowOpens.set(key, store);
		const settle = (adopted: boolean) => {
			this._adoptableRowOpens.deleteAndDispose(key);
			reportLegacyMigrationOpen(telemetryService, source, resource, adopted, undefined, row);
		};
		store.add(disposableTimeout(() => settle(false), source === 'restore' ? LEGACY_MIGRATION_RESTORE_TIMEOUT_MS : LEGACY_MIGRATION_OPEN_TIMEOUT_MS));
		store.add(this._onDidChangeSessionsImmediately(() => {
			// A row the host replaces while adopting it is briefly absent; only the time limit decides it was not adopted.
			if (this._sessionCache.has(key) && !readSessionEhcliAdoptable(this._metadataBySession.get(key)?._meta)) {
				settle(true);
			}
		}));
		return true;
	}

	getSessionByResource(resource: URI): ISession | undefined {
		for (const newSession of this._newSessions.values()) {
			if (newSession.session.resource.toString() === resource.toString()) {
				return newSession.session;
			}
		}

		for (const pendingSession of this._pendingSessions.values()) {
			if (pendingSession.resource.toString() === resource.toString()) {
				return pendingSession;
			}
		}

		this._ensureSessionCache();
		for (const cached of this._sessionCache.values()) {
			if (cached.resource.toString() === resource.toString()) {
				// Opening a session: subscribe to its AHP state so that
				// `_meta` (e.g. lazy git state computed by the agent host)
				// flows into the cached adapter. The keep-alive helper resets
				// an idle timer so the subscription is dropped once the session
				// is no longer being touched, allowing the agent host to evict
				// idle restored state.
				this._keepSessionStateAlive(cached.sessionId);
				return cached;
			}
		}

		return undefined;
	}

	// -- Session lifecycle ----------------------------------------------------

	createNewSession(workspaceUri: URI, sessionTypeId: string, options?: ISessionsProviderCreateSessionOptions): ISession {
		if (!workspaceUri) {
			throw new Error('Workspace has no repository URI');
		}

		const sessionType = this.sessionTypes.find(t => t.id === sessionTypeId);
		if (!sessionType) {
			throw new Error(this._noAgentsErrorMessage());
		}

		this._validateBeforeCreate(sessionType);

		const resolvedWorkspace = this.resolveWorkspace(workspaceUri);
		if (!resolvedWorkspace) {
			throw new Error(`Cannot resolve workspace for URI: ${workspaceUri.toString()}`);
		}
		const workspace = this._withCreateFolders(resolvedWorkspace, workspaceUri, sessionType.id, options);
		const metadata = options?.createdBySession
			? withSessionCreationReference(options.metadata, {
				session: options.createdBySession.session.toString(),
				chat: options.createdBySession.chat?.toString(),
				turnId: options.createdBySession.turnId,
			})
			: options?.metadata;

		return this._createDraftSession(
			sessionType,
			workspace,
			false,
			workspace.workspaceConfig ? withSessionWorkspaceConfig(metadata, workspace.workspaceConfig, this._workingDirectoryUris) : metadata,
			options,
		);
	}

	/**
	 * The workspace of a new session that works in several folders: the resolved workspace of its default folder, with
	 * the other folders and the workspace configuration it is created in. A provider without chat folders creates the
	 * session in its default folder only.
	 */
	private _withCreateFolders(workspace: ISessionWorkspace, workspaceUri: URI, sessionTypeId: string, options: ISessionsProviderCreateSessionOptions | undefined): ISessionWorkspace {
		if (!options?.workspaceConfig && !options?.folders) {
			return workspace;
		}
		const workspaceConfig = options.workspaceConfig;
		const supportsFolders = this._supportsChatFolders(sessionTypeId, undefined);
		const others = supportsFolders ? getSessionWorkingDirectories(workspaceUri, workspaceConfig, options.folders).slice(1) : [];
		const folders = [...workspace.folders, ...others.flatMap(folder => this.resolveWorkspace(folder)?.folders.slice(0, 1) ?? [])];
		return { ...workspace, folders, ...(workspaceConfig ? { workspaceConfig } : {}) };
	}

	/** Whether a session of `sessionTypeId` can work in several folders: its agent can, and so can the provider. */
	private _supportsChatFolders(sessionTypeId: string, reader: IReader | undefined): boolean {
		return this._adapterOptions(sessionTypeId).supportsChatFolders === true
			&& this._agentCapabilities.read(reader)?.get(sessionTypeId)?.multipleWorkingDirectories !== undefined;
	}

	/**
	 * How a draft of several folders, or of a workspace, is created when its first request creates it, rather than its
	 * eager create (the chat handler's fallback). `undefined` for a draft of one folder outside a workspace.
	 */
	getNewSessionCreation(resource: URI): IAgentHostSessionCreation | undefined {
		const draft = this._newSessions.get(toSessionId(this.id, resource));
		if (!draft || (draft.workingDirectories.length < 2 && !readSessionMultiRootMetadata(draft.initialMetadata))) {
			return undefined;
		}
		return { workingDirectories: draft.workingDirectories, metadata: draft.initialMetadata };
	}

	startNewSessionRequest(sessionId: string, activity?: string): IDisposable {
		const newSession = this._getNewSession(sessionId);
		if (!newSession) {
			throw new Error('Cannot start a session that is no longer pending.');
		}
		return newSession.startRequest(activity);
	}

	createQuickChat(sessionTypeId: string, options?: ISessionsProviderCreateSessionOptions): ISession {
		const sessionType = this.sessionTypes.find(t => t.id === sessionTypeId);
		if (!sessionType) {
			throw new Error(this._noAgentsErrorMessage());
		}

		this._validateBeforeCreate(sessionType);

		// A quick chat is the same session type as a normal session, just
		// workspace-less: no `resolveWorkspace`, no `workingDirectory`. The
		// agent host runs it in a throwaway scratch cwd and tags it via the
		// `quickChat` create flag.
		return this._createDraftSession(
			sessionType,
			undefined,
			true,
			options?.createdBySession
				? withSessionCreationReference(options.metadata, {
					session: options.createdBySession.session.toString(),
					chat: options.createdBySession.chat?.toString(),
					turnId: options.createdBySession.turnId,
				})
				: options?.metadata,
			options,
		);
	}

	/**
	 * Builds, tracks, and eagerly starts a {@link NewSession} draft for the
	 * given session type. Shared by {@link createNewSession} (workspace-bound)
	 * and {@link createQuickChat} (workspace-less, `quickChat === true`).
	 */
	private _createDraftSession(
		sessionType: ISessionType,
		workspace: ISessionWorkspace | undefined,
		quickChat: boolean,
		initialMetadata?: Record<string, unknown>,
		options?: ISessionsProviderCreateSessionOptions,
	): ISession {
		// Tear-down of superseded drafts is handled by the management layer
		// (it calls `deleteNewSession` on the previous pending session). Each
		// new session is tracked independently in `_newSessions` so several can
		// be in flight at once (e.g. one sending in the background while the
		// composer re-seeds a fresh draft).
		const connection = this.connection;
		const resourceScheme = this.resourceSchemeForProvider(sessionType.id);
		const initialConfiguration: ISessionDraftConfiguration | undefined = options?.draftConfiguration ?? options?.automationConfiguration;
		const initialSessionTemplate = this._resolveAutomationSessionTemplate(sessionType.id, initialConfiguration);
		const initialPermissionId = options?.permissionId;
		const initialModeId = options?.modeId;
		const initialPullRequestUrl = quickChat ? undefined : options?.pullRequestUrl;
		const baseInitialConfigValues = initialConfiguration
			? {
				...this._derivedNewSessionConfig(workspace),
				...initialSessionTemplate?.config,
			}
			: this._initialNewSessionConfig(workspace);
		const permissionConfig = initialPermissionId
			? getAgentHostSessionPermissionConfig(
				sessionType.id,
				initialPermissionId,
				false,
				true,
			)
			: undefined;
		if (initialPermissionId && !permissionConfig && getAgentHostSessionPermissionOptions(sessionType.id, false, true).length > 0) {
			throw new Error(`Agent '${sessionType.id}' does not support permission '${initialPermissionId}'.`);
		}
		const supportsBySource = !!this.getRootConfig()?.schema.properties[AgentHostSandboxConfigKey.SandboxBySource];
		const knownSandboxSource = supportsBySource && sessionType.id === CopilotCLISessionType.id ? this._sandboxSource.getSourceId(connection?.clientConnectionKind) : undefined;
		const initialConfigValues = {
			...(knownSandboxSource ? { [SessionConfigKey.SandboxSource]: knownSandboxSource } : {}),
			...baseInitialConfigValues,
			...permissionConfig,
			...(initialModeId ? { [SessionConfigKey.Mode]: initialModeId } : {}),
			...(initialPullRequestUrl ? { [SessionConfigKey.PullRequestUrl]: initialPullRequestUrl } : {}),
		};
		const sourceWorkspace = workspace?.folders[0]?.root;
		const activeClientScope = this._activeClientService.acquireScope(resourceScheme, workspace?.folders.map(folder => folder.root).filter(uri => !findDevContainerSample(uri)) ?? []);
		let newSession: NewSession;
		try {
			newSession = this._instantiationService.createInstance(NewSession, {
				workspace,
				quickChat,
				isAutomation: !!(options?.isAutomationDraft || options?.automationConfiguration),
				sessionType,
				providerId: this.id,
				icon: sessionType.icon,
				resourceScheme,
				rememberedAgentUri: !initialConfiguration && !(sourceWorkspace && findDevContainerSample(sourceWorkspace))
					? this._storageService.get(agentHostAgentPickerStorageKey(resourceScheme), StorageScope.PROFILE)
					: undefined,
				// A quick chat has no workspace, and the host refuses its folders
				supportsChatFolders: quickChat ? constObservable(false) : derived(reader => this._supportsChatFolders(sessionType.id, reader)),
				backendSessionScheme: this._backendSessionScheme(sessionType.id),
				authenticationPending: this.authenticationPending,
				logService: this._logService,
				initialConfigValues,
				resolveSandboxSource: sessionType.id === CopilotCLISessionType.id ? targetConnection => this._resolveSandboxSource(targetConnection) : undefined,
				initialModeId,
				// A draft's isolation and base branch, which its template leaves to the definition
				initialWorktreeConfiguration: quickChat || !initialConfiguration?.isolationMode && !initialConfiguration?.branch ? undefined : {
					isolationMode: initialConfiguration.isolationMode,
					branch: initialConfiguration.branch,
				},
				initialPullRequestUrl,
				resolveInitialPermissionConfig: initialPermissionId ? config => {
					const permissions = getAgentHostSessionPermissionConfig(sessionType.id, initialPermissionId, isAutoApprovePolicyRestricted(this._baseConfigurationService, config.schema), true, config);
					if (!permissions) {
						throw new Error(localize('agentHost.initialPermissionUnsupported', "The selected session permissions could not be applied: agent '{0}' does not support permission '{1}'.", sessionType.id, initialPermissionId));
					}
					return permissions;
				} : undefined,
				initialSessionTemplate,
				initialModelId: options?.modelId,
				initialModelConfiguration: options?.modelConfiguration,
				initialConfigSchema: this._seededConfigSchema(sessionType.id, quickChat),
				initialMetadata,
				onSessionCreated: backendSession => this.registerBackendSession(backendSession, sessionType.id),
				onSessionUsed: sessionId => this._publishUsedDraft(sessionId),
				onSessionDiscarded: (session, backendSession) => this._discardUnpublishedDraft(session, backendSession),
				instantiationService: this._instantiationService,
				onSessionState: (id, state) => state === undefined
					? this._handleNewSessionStateGone(id)
					: this._handleNewSessionStateUpdate(id, state),
				activeClientScope,
			}, {
				icon: this.iconForAgentProvider(sessionType.id) ?? this.icon,
				environment: this.environment.id,
				loading: this.authenticationPending,
				mapDiffUri: this._diffUriMapper(),
				workingDirectoryUris: this._workingDirectoryUris,
				gitHubService: this._gitHubService,
				instantiationService: this._instantiationService,
				getConnection: reader => {
					this._connectionChanged.read(reader);
					return this._isAgentDisabledByPolicy(sessionType.id) ? undefined : this.connection;
				},
				getBackendChatResource: chat => this.getBackendChatResource(chat),
				agentCapabilities: this._agentCapabilities,
				mapBackendSessionResource: resource => this._mapBackendSessionResource(resource),
				getBackendDefaultChat: (backendSession, reader) => this._backendDefaultChat(backendSession, reader),
				connectionStatus: this.remoteConnectionStatus,
				// Operations only run on the changesets of the draft created here.
				onDidInvokeChangesetOperation: (operationId, metadata, isRepositoryChangeset) => this._onDidInvokeChangesetOperation.fire({ session: newSession.session, operationId, metadata, isRepositoryChangeset }),
				signIn: resources => this._signInForOperation(resources),
				...this._adapterOptions(sessionType.id),
			} satisfies IAgentHostAdapterOptions);
		} catch (err) {
			activeClientScope.dispose();
			throw err;
		}
		this._newSessions.set(newSession.sessionId, newSession);
		this._restoreRememberedAgent(newSession);
		this._unpublishedDraftSessions.add(newSession.session.resource);
		this._onDidChangeDraftSessions.fire();
		newSession.observeClientCustomAgents(activeClientScope.customAgents, () => {
			this._restoreRememberedAgent(newSession);
			this._reconcileNewSessionAgent(newSession);
			this._onDidChangeCustomAgents.fire();
			this._onDidChangeCustomizations.fire();
		});
		this._onDidChangeSessionConfig.fire(newSession.sessionId);

		// Kick off the initial config resolve and the eager backend session
		// in parallel after authentication settles. While auth is pending,
		// providers such as Codex reject both paths with AuthRequired; the
		// subclass calls _resumeNewSessionAfterAuthenticationSettles when the
		// first auth pass completes.
		if (connection) {
			if (!this.authenticationPending.get()) {
				this._startNewSessionBackend(newSession, connection);
			}
		} else {
			newSession.setLoading(false);
		}
		return newSession.session;
	}

	private _resolveAutomationSessionTemplate(sessionTypeId: string, configuration: IAutomationSessionConfiguration | undefined): IAutomationSessionTemplate | undefined {
		if (!configuration) {
			return undefined;
		}
		if (configuration.sessionTemplate) {
			const template = configuration.sessionTemplate;
			assertAutomationSessionTemplate(template);
			const config = omitAutomationSessionTemplateConfigValues({ ...template.config });
			return {
				...(template.modelId ? { modelId: template.modelId } : {}),
				...(template.modelConfiguration !== undefined ? { modelConfiguration: template.modelConfiguration } : {}),
				...(template.agent ? { agent: template.agent } : {}),
				...(Object.keys(config).length > 0 ? { config } : {}),
			};
		}
		const config = applyLegacyAutomationSessionConfig(sessionTypeId, undefined, configuration.mode, configuration.permissionLevel);
		if (!configuration.modelId && Object.keys(config).length === 0) {
			return undefined;
		}
		return {
			...(configuration.modelId ? { modelId: configuration.modelId } : {}),
			...(Object.keys(config).length > 0 ? { config } : {}),
		};
	}

	protected _resumeNewSessionAfterAuthenticationSettles(): void {
		const connection = this.connection;
		if (!connection) {
			return;
		}
		for (const newSession of this._newSessions.values()) {
			this._startNewSessionBackend(newSession, connection);
		}
	}

	private _startNewSessionBackend(newSession: NewSession, connection: IAgentConnection): void {
		if (this._isAgentDisabledByPolicy(newSession.agentProvider)) {
			return;
		}
		// Resolving the session config (schema + defaults for the picker chips)
		// is part of viewing the new-session UI and stays ungated.
		void newSession.trackConfigResolution(this._refreshNewSessionConfig(newSession, { markSessionLoading: true }));
		const sourceWorkspace = newSession.session.workspace.get()?.folders[0]?.root;
		if (sourceWorkspace && findDevContainerSample(sourceWorkspace)) {
			return;
		}

		// Defense-in-depth: never eagerly spawn an agent backend in an
		// untrusted folder. The interactive trust prompt lives at folder-pick
		// time (newChatWidget) and a backstop runs on first Send
		// (AgentHostSessionHandler), so in the normal flow the folder is
		// already trusted here. This guards alternate entry points (e.g.
		// delegation). No-op for providers that don't require trust (remote).
		// A trusted default folder does not vouch for the session's other folders.
		const folders = newSession.workingDirectories;
		const canCreate = newSession.requiresWorkspaceTrust && folders.length ? async () => {
			const trust = await Promise.all(folders.map(folder => this._workspaceTrustManagementService.getUriTrustInfo(folder)));
			if (this._newSessions.get(newSession.sessionId) !== newSession) {
				return false;
			}
			const untrusted = folders.find((_, index) => !trust[index].trusted);
			if (untrusted) {
				this._logService.trace(`[${this.id}] Skipping eager createSession for untrusted folder ${untrusted.toString()}`);
				newSession.setLoading(false);
				return false;
			}
			return true;
		} : undefined;
		newSession.eagerCreate(connection, canCreate, () => !this._isAgentDisabledByPolicy(newSession.agentProvider));
	}

	/**
	 * Re-resolves session config and pulses {@link _onDidChangeSessionConfig}.
	 * Expected values are validated after strict resolutions.
	 */
	private async _refreshNewSessionConfig(session: NewSession, options: {
		readonly expected?: Readonly<Record<string, unknown>>;
		readonly markSessionLoading?: boolean;
		readonly strict?: boolean;
	} = {}): Promise<void> {
		const { expected, markSessionLoading } = options;
		const strict = options.strict || expected !== undefined;
		const connection = this.connection;
		if (!connection) {
			// {@link resolveConfig} (the only other clear path) is skipped
			// on this branch, so clear the flag here to avoid stalling
			// the picker forever.
			session.endResolveConfigSync();
			session.setLoading(false);
			this._onDidChangeSessionConfig.fire(session.sessionId);
			if (strict) {
				throw new Error('Cannot resolve session config without an agent host connection.');
			}
			return;
		}
		if (markSessionLoading) {
			session.setLoading(true);
		}
		let applied: boolean;
		try {
			applied = await session.resolveConfig(connection, strict);
		} catch (error) {
			session.setLoading(false);
			this._onDidChangeSessionConfig.fire(session.sessionId);
			throw error;
		}
		// Bail if a newer call superseded us — its own pulse will take over.
		if (!applied || this._newSessions.get(session.sessionId) !== session) {
			if (strict) {
				throw new Error('Session config was superseded before it could be applied.');
			}
			return;
		}
		const config = session.getConfig();
		if (config) {
			this._cachedConfigSchemas.set(this._configSchemaCacheKey(session.agentProvider, session.isQuickChat), config.schema);
		}
		session.setLoading(config !== undefined && !isSessionConfigComplete(config));
		this._onDidChangeSessionConfig.fire(session.sessionId);
		for (const [property, value] of Object.entries(expected ?? {})) {
			if (!equals(config?.values[property], value)) {
				throw new Error(`Agent host did not apply session config '${property}'.`);
			}
		}
	}

	private _configSchemaCacheKey(sessionType: string, quickChat: boolean): string {
		return JSON.stringify([sessionType, quickChat]);
	}

	/** Seed schema for a fresh draft, or `undefined` when nothing is cached yet. */
	private _seededConfigSchema(sessionType: string, quickChat: boolean): Record<string, SessionConfigPropertySchema> | undefined {
		const cached = this._cachedConfigSchemas.get(this._configSchemaCacheKey(sessionType, quickChat));
		if (cached) {
			return cached.properties;
		}
		const other = this._cachedConfigSchemas.get(this._configSchemaCacheKey(sessionType, !quickChat));
		if (!other) {
			return undefined;
		}
		// Share harness controls on the first workspace-kind switch, but never repository choices.
		const properties = { ...other.properties };
		delete properties[SessionConfigKey.Isolation];
		delete properties[SessionConfigKey.Branch];
		delete properties.target;
		delete properties.baseBranch;
		return properties;
	}

	/** Subclass hook for additional pre-create checks (e.g. remote requires connection). */
	protected _validateBeforeCreate(_sessionType: ISessionType): void { /* default: no-op */ }

	/** Localized "no agents" error message. Subclasses can override. */
	protected _noAgentsErrorMessage(): string {
		return localize('noAgents', "Agent host has not advertised any agents yet.");
	}

	/**
	 * Initial session-config preferences held locally until schema discovery
	 * validates the advertised writable keys. Portable picks are seeded from a
	 * profile-scoped map. Isolation is seeded from the last session started for
	 * this workspace, falling back to `sessions.useWorktree`.
	 *
	 * The agent-host defaults are controlled by the single
	 * `chat.defaultConfiguration` object setting (with `mode` and
	 * `approvals` properties). Per axis the precedence is: enterprise
	 * **policy** value > the user's **remembered** last pick > the ordinary
	 * configured **setting** value (treated as a plain default) > schema
	 * default. So a normal setting behaves as a default that the remembered
	 * pick overrides, while an enterprise policy still wins outright. The
	 * local-only `chat.permissions.default` setting is intentionally NOT
	 * consulted here.
	 *
	 * Approval seeds retain the user's preference until schema discovery decides
	 * whether host-reported policy or the legacy client restriction applies.
	 *
	 * The user's `git.branchPrefix` setting (resource-scoped to the workspace's
	 * first folder) is seeded into the `worktreeBranchPrefix` slot so the agent
	 * host can prepend it to the branch it creates for an isolated worktree.
	 */
	protected _initialNewSessionConfig(workspace?: ISessionWorkspace): Record<string, unknown> | undefined {
		const config = Object.create(null) as Record<string, unknown>;

		// Seed session config values from the last user picks, migrating any
		// legacy `autoApprove='autopilot'` remembered value into the new
		// `mode='autopilot'` shape before the per-axis precedence below runs.
		const rememberedValues = this._storageService.getObject<Record<string, unknown>>(STORAGE_KEY_REMEMBERED_SESSION_CONFIG_VALUES, StorageScope.PROFILE, {});
		for (const [property, value] of Object.entries(rememberedValues)) {
			if (typeof value === 'string' && isGloballyRememberedSessionConfigKey(property)) {
				config[property] = value;
			}
		}
		const remembered = migrateLegacyAutopilotConfig(config);
		const workspaceUri = workspace?.folders[0]?.root;
		if (workspaceUri) {
			remembered[SessionConfigKey.Isolation] = this._getRememberedWorkspaceIsolation(workspaceUri)
				?? (this._baseConfigurationService.getValue<boolean>(USE_WORKTREE_SETTING) !== false ? 'worktree' : 'folder');
		}

		// `chat.defaultConfiguration` controls both axes. Per axis the
		// precedence is: enterprise policy > remembered pick > effective
		// configured value (the user's setting or the schema default). Policy
		// is read separately only so it can be lifted above the remembered pick.
		const policyDefaults = this._baseConfigurationService.inspect<IChatDefaultConfiguration>(ChatConfiguration.DefaultConfiguration).policyValue;
		const effectiveDefaults = getChatDefaultConfiguration(this._baseConfigurationService);

		// Approval axis: policy > remembered > effective. A remembered
		// host-native `approvalMode` would otherwise win over the policy seed
		// when discovery maps it onto that binding.
		if (normalizeAutoApproveValue(policyDefaults?.approvals)) {
			delete remembered.approvalMode;
		}
		const resolvedAutoApprove =
			normalizeAutoApproveValue(policyDefaults?.approvals)
			?? normalizeAutoApproveValue(remembered[SessionConfigKey.AutoApprove])
			?? normalizeAutoApproveValue(getAgentHostApprovalDefault(this._baseConfigurationService));
		if (resolvedAutoApprove) {
			remembered[SessionConfigKey.AutoApprove] = resolvedAutoApprove;
		} else {
			delete remembered[SessionConfigKey.AutoApprove];
		}

		// Mode axis: policy > remembered > effective.
		const resolvedMode = [policyDefaults?.mode, remembered[SessionConfigKey.Mode], effectiveDefaults?.mode]
			.find((value): value is string => typeof value === 'string' && KNOWN_MODE_VALUES.has(value));
		if (resolvedMode) {
			remembered[SessionConfigKey.Mode] = resolvedMode;
		} else {
			delete remembered[SessionConfigKey.Mode];
		}

		// Sandbox enablement axis: policy > remembered > effective setting.
		const policySandbox = this._baseConfigurationService.inspect<AgentSandboxEnabledSettingValue>(AgentSandboxSettingId.AgentSandboxEnabled).policyValue;
		const configuredSandbox = this._baseConfigurationService.getValue<AgentSandboxEnabledSettingValue>(AgentSandboxSettingId.AgentSandboxEnabled);
		const resolvedSandbox = policySandbox !== undefined ? normalizeAgentSandboxEnabledValue(policySandbox)
			: remembered[SessionConfigKey.SandboxEnabled] !== undefined ? remembered[SessionConfigKey.SandboxEnabled]
				: configuredSandbox !== undefined ? normalizeAgentSandboxEnabledValue(configuredSandbox) : undefined;
		if (resolvedSandbox !== undefined) {
			remembered[SessionConfigKey.SandboxEnabled] = resolvedSandbox;
		} else {
			delete remembered[SessionConfigKey.SandboxEnabled];
		}

		// Worktree branch prefix, forwarded from `git.branchPrefix`. Seeded
		// here (rather than remembered) since it is derived from a setting, not
		// a user pick; an empty value is omitted so the default branch naming
		// is preserved.
		Object.assign(remembered, this._derivedNewSessionConfig(workspace));

		return Object.keys(remembered).length > 0 ? remembered : undefined;
	}

	private _derivedNewSessionConfig(workspace: ISessionWorkspace | undefined): Record<string, unknown> {
		const config: Record<string, unknown> = {};
		const resource = workspace?.folders[0]?.root;
		const branchPrefix = this._baseConfigurationService.getValue<string>('git.branchPrefix', { resource });
		if (typeof branchPrefix === 'string' && branchPrefix.length > 0) {
			config[SessionConfigKey.WorktreeBranchPrefix] = branchPrefix;
		}

		const worktreeIncludeFiles = this._baseConfigurationService.getValue<string[]>('git.worktreeIncludeFiles', { resource });
		if (Array.isArray(worktreeIncludeFiles) && worktreeIncludeFiles.length > 0) {
			config[SessionConfigKey.WorktreeIncludeFiles] = worktreeIncludeFiles;
		}

		const worktreeSymlinkFolders = this._baseConfigurationService.getValue<string[]>('git.worktreeSymlinkFolders', { resource });
		if (Array.isArray(worktreeSymlinkFolders) && worktreeSymlinkFolders.length > 0) {
			config[SessionConfigKey.WorktreeSymlinkFolders] = worktreeSymlinkFolders;
		}

		const sensitiveEditLocations = this._getSensitiveEditLocations(workspace);
		if (sensitiveEditLocations.length > 0) {
			config[SessionConfigKey.SensitiveEditLocations] = sensitiveEditLocations;
		}
		return config;
	}

	/** The sensitive-edit locations computed for each session, with the folders they were computed for. See {@link _syncSensitiveEditLocations}. */
	private readonly _sensitiveEditLocationsBySession = new Map<string, { readonly folders: string; readonly locations: readonly IChatSensitiveEditLocation[] }>();

	private _getSensitiveEditLocations(workspace: ISessionWorkspace | undefined): readonly IChatSensitiveEditLocation[] {
		return mergeChatSensitiveEditLocations(...(workspace?.folders ?? []).map(folder => {
			const overrides = { resource: folder.root };
			const hookLocations = this._baseConfigurationService.getValue<unknown>(ChatHookFilesLocationsSettingId, overrides);
			const agentLocations = this._baseConfigurationService.getValue<unknown>(ChatAgentFilesLocationsSettingId, overrides);
			const skillLocations = this._baseConfigurationService.getValue<unknown>(ChatAgentSkillsLocationsSettingId, overrides);
			return getChatSensitiveEditLocations(hookLocations, agentLocations, skillLocations);
		}));
	}

	/**
	 * Asserts this client's sensitive-edit locations on the session. Other clients of the session can compute different
	 * locations from their settings: `ensure` only adds this client's missing locations to theirs, so clients that disagree
	 * settle on their union instead of overwriting each other. `replace` sets exactly this client's locations, to drop
	 * those it no longer protects; other clients add theirs back once.
	 */
	private _syncSensitiveEditLocations(session: AgentHostSessionAdapter, mode: 'ensure' | 'replace'): void {
		const connection = this.connection;
		const config = this._runningSessionConfigs.get(session.sessionId);
		if (!connection || !config?.schema.properties[SessionConfigKey.SensitiveEditLocations]) {
			return;
		}

		// Its locations follow only the folders of its workspace and their settings, which clear these on change: not the
		// state updates that call this, such as for every turn of the session.
		const workspace = session.workspace.get();
		const folders = (workspace?.folders ?? []).map(folder => folder.root.toString()).join('\n');
		let computed = this._sensitiveEditLocationsBySession.get(session.sessionId);
		if (computed?.folders !== folders) {
			computed = { folders, locations: this._getSensitiveEditLocations(workspace) };
			this._sensitiveEditLocationsBySession.set(session.sessionId, computed);
		}
		const current = config.values[SessionConfigKey.SensitiveEditLocations];
		const desired = mode === 'replace' ? computed.locations : mergeChatSensitiveEditLocations(readChatSensitiveEditLocations(current), computed.locations);
		if (equals(current, desired) || (current === undefined && desired.length === 0)) {
			return;
		}

		this._runningSessionConfigs.set(session.sessionId, {
			...config,
			values: { ...config.values, [SessionConfigKey.SensitiveEditLocations]: desired },
		});
		this._onDidChangeSessionConfig.fire(session.sessionId);
		connection.dispatch(session.backendUri.toString(), {
			type: ActionType.SessionConfigChanged,
			config: { [SessionConfigKey.SensitiveEditLocations]: desired },
		});
	}

	/**
	 * Re-reads the settings-derived config values of a draft before its first
	 * request. The Agents window loads the settings of the draft's folder only
	 * once the draft is active, so the values seeded at creation can miss them.
	 * The agent host merges the config it receives on first send into the values
	 * it got at creation, so a property whose setting is gone is cleared explicitly.
	 */
	private _refreshSettingsDerivedNewSessionConfig(newSession: NewSession): void {
		const values = newSession.getConfigValues();
		const derivedValues = this._derivedNewSessionConfig(newSession.session.workspace.get());
		for (const [property, clearedValue] of Object.entries(SETTINGS_DERIVED_SESSION_CONFIG_CLEARED_VALUES)) {
			if (!newSession.getConfig()?.schema.properties[property]) {
				continue;
			}
			const value = derivedValues[property] ?? (values && Object.hasOwn(values, property) ? clearedValue : undefined);
			if (!equals(values?.[property], value)) {
				newSession.setConfigValue(property, value);
			}
		}
	}

	// -- Dynamic session config ----------------------------------------------

	getAutomationModelConfiguration(sessionId: string): AutomationModelConfiguration | undefined {
		const draft = this._getNewSession(sessionId);
		if (draft) {
			return draft.modelConfiguration;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!cached) {
			return undefined;
		}
		const configurations = this._getRunningModelConfigurations(cached.sessionId);
		const key = this._activeChatResource(cached).toString();
		if (!configurations.has(key)) {
			configurations.set(key, new AutomationModelConfiguration(this._languageModelsService));
		}
		return configurations.get(key);
	}

	private _getRunningModelConfigurations(sessionId: string): DisposableMap<string, AutomationModelConfiguration> {
		let configurations = this._runningModelConfigurations.get(sessionId);
		if (!configurations) {
			configurations = new DisposableMap<string, AutomationModelConfiguration>();
			this._runningModelConfigurations.set(sessionId, configurations);
		}
		return configurations;
	}

	async getAutomationSessionConfiguration(sessionId: string): Promise<IAutomationSessionConfiguration | undefined> {
		const newSession = this._getNewSession(sessionId);
		if (!newSession) {
			const rawId = this._sessionKeyFromChatId(sessionId);
			const cached = rawId ? this._sessionCache.get(rawId) : undefined;
			if (!cached || !this.connection) {
				return undefined;
			}
			const chat = cached.mainChat.get().resource;
			const lease = new DisposableStore();
			try {
				lease.add(await this.acquireSessionConfig(sessionId, chat, CancellationToken.None));
				const config = this.getSessionConfig(sessionId, chat);
				if (!config || !this.connection) {
					return undefined;
				}
				const backendChat = this.getBackendChatResource(chat);
				const runningModel = backendChat ? this._readRunningChatModel(this.connection, cached, backendChat) : undefined;
				const selectedModel = cached.getChatModelSelection(chat) ?? runningModel;
				const modelId = cached.getChatModelId(chat)
					?? (selectedModel ? `${cached.getChatModelScheme(chat)}:${selectedModel.id}` : undefined);
				const modelConfiguration = selectedModel?.id === runningModel?.id ? runningModel?.config : undefined;
				const agentUri = cached.getChatMode(chat)?.id;
				return {
					sessionTemplate: {
						modelId,
						...(modelId && modelConfiguration ? { modelConfiguration: deepClone(modelConfiguration) } : {}),
						...(agentUri ? { agent: { uri: agentUri } } : {}),
						config: this._toAutomationTemplateConfig(config.schema, deepClone(config.values)),
					},
				};
			} finally {
				lease.dispose();
			}
		}
		await newSession.waitForConfigurationReady(() => this._refreshNewSessionConfig(newSession, { strict: true }));
		if (this._getNewSession(sessionId) !== newSession) {
			return undefined;
		}
		const resolvedConfig = newSession.getConfig();
		if (!resolvedConfig) {
			throw new Error('Cannot capture unresolved Automation session configuration.');
		}
		const { sessionTemplate, modelId, mode, permissionLevel } = this.getDraftSessionConfiguration(sessionId)!;
		return { sessionTemplate, modelId, mode, permissionLevel };
	}

	isDraftSessionConfigurationPending(sessionId: string): boolean {
		const session = this._getNewSession(sessionId);
		return !!session && !session.hasResolvedConfig && (this.authenticationPending.get() || session.isResolvingConfig.get());
	}

	getDraftSessionConfiguration(sessionId: string): ISessionDraftConfiguration | undefined {
		const newSession = this._getNewSession(sessionId);
		if (!newSession) {
			return undefined;
		}
		const resolvedConfig = newSession.getConfig();
		const config = { ...resolvedConfig?.values };
		const initialConfig = newSession.getInitialSessionTemplate()?.config ?? {};
		for (const [key, value] of Object.entries(initialConfig)) {
			if (!newSession.wasConfigValueExplicitlySet(key)) {
				config[key] = value;
			}
		}
		const templateConfig = this._toAutomationTemplateConfig(resolvedConfig?.schema, config);
		const modelId = newSession.getSelectedModelId();
		const modelConfiguration = newSession.modelConfiguration.captureModelConfiguration(modelId);
		const agent = newSession.getSelectedAgent();
		const sessionTemplate: IAutomationSessionTemplate | undefined = !modelId && !agent && Object.keys(templateConfig).length === 0
			? undefined
			: {
				...(modelId ? { modelId } : {}),
				...(modelConfiguration !== undefined ? { modelConfiguration } : {}),
				...(agent ? { agent: { uri: agent.uri } } : {}),
				...(Object.keys(templateConfig).length > 0 ? { config: templateConfig } : {}),
			};
		const mode = templateConfig[SessionConfigKey.Mode];
		const permissionLevel = templateConfig[SessionConfigKey.AutoApprove];
		const workspace = resolvedConfig && getSessionWorkspaceProperties(resolvedConfig.schema);
		const isolation = workspace?.isolation && readSessionIsolation(workspace.isolation, config[workspace.isolation.key]);
		const branch = workspace?.baseBranch && config[workspace.baseBranch.key];
		// Those it is created with until its host resolved its configuration
		const pending = newSession.pendingWorktreeConfiguration;
		return {
			sessionTemplate,
			modelId,
			mode: typeof mode === 'string' ? mode : undefined,
			permissionLevel: typeof permissionLevel === 'string' ? permissionLevel : undefined,
			isolationMode: pending ? pending.isolationMode : isolation === 'folder' ? 'workspace' : isolation,
			branch: pending ? pending.branch : typeof branch === 'string' ? branch : undefined,
		};
	}

	getSandboxToggleChecked(session: ISession, chat: URI): IObservable<boolean> {
		if (session.sessionType !== CopilotCLISessionType.id) {
			return constObservable(false);
		}
		return this._instantiationService.createInstance(AgentHostSessionSandbox, session, chat, this).checked;
	}

	getSessionSandboxPolicy(sessionId: string): ISessionSandboxPolicy | undefined {
		if (!this._getNewSession(sessionId)) {
			this._keepSessionStateAlive(sessionId);
		}
		return readSessionSandboxPolicy(this._lastSessionStates.get(sessionId));
	}

	getSessionSandboxEnabled(sessionId: string, chat: URI): boolean | undefined {
		return this._readChatSandboxState(sessionId, chat)?.enabled;
	}

	hasSessionSandboxChangeError(sessionId: string, chat: URI): boolean {
		return this._readChatSandboxState(sessionId, chat)?.error !== undefined;
	}

	hasSessionSandboxRejectedSelection(sessionId: string, chat: URI): boolean {
		return this._readChatSandboxState(sessionId, chat)?.rejectedSelection === true;
	}

	/**
	 * The sandbox state the host applied for a chat. A subagent runs in the runtime of the chat that spawned
	 * it. A host that does not track sandboxing per chat, or a chat without its own state, has the session's.
	 */
	private _readChatSandboxState(sessionId: string, chat: URI): ISessionSandboxState | undefined {
		const state = this._lastSessionStates.get(sessionId);
		const backendChat = this.getBackendChatResource(chat)?.toString();
		const chain = backendChat !== undefined ? getChatConfigChain(state?.chats, backendChat) : [];
		return chain.map(candidate => readChatSandboxState(state, candidate)).find(candidate => candidate !== undefined) ?? readSessionSandboxState(state);
	}

	getSessionConfig(sessionId: string, chat: URI): ResolveSessionConfigResult | undefined {
		// New-session config wins (during pre-creation flow). Otherwise lazily
		// subscribe to the session's state so the running picker can seed its
		// schema/values from the AHP `SessionState.config` snapshot for sessions
		// that weren't created in this window. Each query bumps the idle timer
		// so the subscription stays alive while the picker (or any other UI
		// surface) is repeatedly reading the running config.
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			// The chats of a session the host has not created have no values of their own.
			return newSession.getConfig();
		}
		this._keepSessionStateAlive(sessionId);
		const config = this._runningSessionConfigs.get(sessionId);
		const completeValues = hostPublishesCompleteChatConfig(this.connection?.rootState?.value);
		// A chat whose agent differs from the session's has that agent's schema in its state; the session's config
		// never applies to it, so it has none until its state arrives.
		if (this._chatUsesOwnAgent(sessionId, chat)) {
			const own = this._getChatOwnConfigValues(sessionId, chat);
			return config && own?.schema ? getAgentHostEffectiveChatConfig(config, own, completeValues) : undefined;
		}
		// Only properties the session's schema lets a chat set are a chat's own, so a host without them reads as the session.
		// Until the chat's values arrive this is the session's config, and isSessionConfigResolving reports it.
		const own = config && hasChatConfigProperties(config.schema) ? this._getChatOwnConfigValues(sessionId, chat) : undefined;
		return config && own ? getAgentHostEffectiveChatConfig(config, own, completeValues) : config;
	}

	/** Whether a running session's chat is backed by an agent other than the session's. */
	private _chatUsesOwnAgent(sessionId: string, chat: URI): boolean {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		return !!cached && cached.getChatAgentProvider(chat) !== cached.agentProvider;
	}

	getSessionOwnConfig(sessionId: string): ResolveSessionConfigResult | undefined {
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			return newSession.getConfig();
		}
		this._keepSessionStateAlive(sessionId);
		return this._runningSessionConfigs.get(sessionId);
	}

	/**
	 * The config that applies to a chat: its own or, for a subagent (which has none), that of the chat that
	 * spawned it, from their chat states when those are subscribed; reading never subscribes.
	 */
	private _getChatOwnConfigValues(sessionId: string, chat: URI): ChatConfigState | undefined {
		return mergeChatConfigChain(this._getChatConfigChain(sessionId, chat).map(backendChat => {
			const state = this._chatConfigSubscriptions.get(backendChat)?.subscription.value;
			return state && !(state instanceof Error) ? state.config : undefined;
		}));
	}

	/** The backend chats whose own config values apply to a chat, innermost first (see {@link getChatConfigChain}). */
	private _getChatConfigChain(sessionId: string, chat: URI): readonly string[] {
		const backendChat = this.getBackendChatResource(chat)?.toString();
		return backendChat !== undefined ? getChatConfigChain(this._lastSessionStates.get(sessionId)?.chats, backendChat) : [];
	}

	/**
	 * Acquires the chat-state subscription supplying a chat's own config. It is
	 * held while the chat is active in a visible session, and otherwise (after
	 * an explicit write) released after {@link SESSION_STATE_SUBSCRIPTION_IDLE_MS}.
	 */
	private _keepChatConfigAlive(sessionId: string, backendChat: string): IChatConfigSubscription | undefined {
		if (this._store.isDisposed) {
			return undefined;
		}
		let entry = this._chatConfigSubscriptions.get(backendChat);
		if (!entry && this._failedChatConfigs.has(backendChat)) {
			if (this._failedChatConfigs.get(backendChat) === this._lastSessionStates.get(sessionId)?.chats) {
				return undefined;
			}
			this._failedChatConfigs.delete(backendChat);
		}
		if (!entry) {
			const connection = this.connection;
			const rawId = this._sessionKeyFromChatId(sessionId);
			// As for session state, a legacy session that is not adopted yet must not be restored by a passive subscription.
			if (!connection || !rawId || this._isSessionDisabledByPolicy(sessionId) || readSessionEhcliAdoptable(this._metadataBySession.get(rawId)?._meta)) {
				return undefined;
			}
			const ref = connection.getSubscription(StateComponents.Chat, URI.parse(backendChat), 'BaseAgentHostSessionsProvider.chatConfig');
			const initial = ref.object.value;
			const resolving = observableValue(this, initial === undefined);
			let values = initial instanceof Error ? undefined : initial?.config?.values;
			const store = new DisposableStore();
			store.add(ref);
			store.add(ref.object.onDidChange(state => {
				if (resolving.get() || state.config?.values !== values) {
					values = state.config?.values;
					resolving.set(false, undefined);
					this._onDidChangeSessionConfig.fire(sessionId);
				}
			}));
			// A chat whose state cannot be read (e.g. one the host has not restored yet) shows its session's
			// values, and is subscribed again once its session's catalog changes.
			const onDidError = ref.object.onDidError;
			if (onDidError) {
				store.add(onDidError(() => {
					this._failedChatConfigs.set(backendChat, this._lastSessionStates.get(sessionId)?.chats);
					this._chatConfigIdleTimers.deleteAndDispose(backendChat);
					this._chatConfigSubscriptions.deleteAndDispose(backendChat);
					this._onDidChangeChatConfigSubscriptions.trigger(undefined);
					this._onDidChangeSessionConfig.fire(sessionId);
				}));
			}
			entry = { subscription: ref.object, resolving, dispose: () => store.dispose() };
			this._chatConfigSubscriptions.set(backendChat, entry);
			this._onDidChangeChatConfigSubscriptions.trigger(undefined);
			if (!resolving.get()) {
				// Readers saw the chat as resolving before it was subscribed.
				this._onDidChangeSessionConfig.fire(sessionId);
			}
		}
		if (this._pinnedChatConfigs.has(backendChat) || this._chatConfigReferences.has(backendChat)) {
			this._chatConfigIdleTimers.deleteAndDispose(backendChat);
		} else {
			this._armChatConfigIdleTimer(backendChat);
		}
		return entry;
	}

	private _armChatConfigIdleTimer(backendChat: string): void {
		if (this._pinnedChatConfigs.has(backendChat) || this._chatConfigReferences.has(backendChat)) {
			this._chatConfigIdleTimers.deleteAndDispose(backendChat);
			return;
		}
		this._chatConfigIdleTimers.set(backendChat, disposableTimeout(() => {
			this._chatConfigIdleTimers.deleteAndDispose(backendChat);
			this._chatConfigSubscriptions.deleteAndDispose(backendChat);
			this._onDidChangeChatConfigSubscriptions.trigger(undefined);
		}, BaseAgentHostSessionsProvider.SESSION_STATE_SUBSCRIPTION_IDLE_MS));
	}

	async acquireSessionConfig(sessionId: string, chat: URI, token: CancellationToken): Promise<IDisposable> {
		this._assertSessionAvailable(sessionId);
		if (this._getNewSession(sessionId)) {
			await this.whenSessionConfigResolved(sessionId, token);
			return Disposable.None;
		}
		const connection = this.connection;
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!connection || !rawId || !cached || this._store.isDisposed || readSessionEhcliAdoptable(this._metadataBySession.get(rawId)?._meta)) {
			throw new Error(localize('agentHost.sessionConfigUnavailable', "Could not resolve the Agent Host session configuration. Please try again."));
		}
		const lease = this._sessionConfigLeases.add(new DisposableStore());
		const cancellation = new CancellationTokenSource(token);
		lease.add(toDisposable(() => cancellation.dispose(true)));
		const readState = <T>(subscription: IAgentSubscription<T>) => waitForState(
			observableFromEvent(this, Event.any(
				Event.map(subscription.onDidChange, () => undefined),
				Event.map(subscription.onDidError ?? Event.None, () => undefined),
			), () => subscription.value),
			(state): state is T => state !== undefined && !(state instanceof Error),
			state => state instanceof Error ? state : undefined,
			cancellation.token,
		);
		// The lease ends with the provider: a state that arrives as the provider is disposed, also in a microtask queued
		// with it, takes no further config. Checked right where each wait resumes, before anything is added to the lease.
		const throwIfCancelled = () => {
			if (cancellation.token.isCancellationRequested) {
				throw new CancellationError();
			}
		};
		try {
			lease.add(this._sessionChatDetailsReferences.acquire(sessionId));
			const reference = lease.add(connection.getSubscription(StateComponents.Session, cached.backendUri, 'BaseAgentHostSessionsProvider.configLease'));
			const state = await readState(reference.object);
			throwIfCancelled();
			const backendChat = this.getBackendChatResource(chat)?.toString();
			if (!state.config || !state.chats.some(summary => summary.resource === backendChat)) {
				throw new Error(localize('agentHost.chatConfigUnavailable', "Could not resolve the originating chat's configuration. Please try again."));
			}
			if (hasChatConfigProperties(state.config.schema) || this._chatUsesOwnAgent(sessionId, chat)) {
				for (const resource of this._getChatConfigChain(sessionId, chat)) {
					this._chatConfigReferences.add(resource);
					lease.add(toDisposable(() => {
						this._chatConfigReferences.delete(resource);
						if (!this._store.isDisposed && this._chatConfigSubscriptions.has(resource)) {
							this._armChatConfigIdleTimer(resource);
						}
					}));
					this._failedChatConfigs.delete(resource);
					const entry = this._keepChatConfigAlive(sessionId, resource);
					if (!entry) {
						throw new Error(localize('agentHost.chatConfigUnavailable', "Could not resolve the originating chat's configuration. Please try again."));
					}
					await readState(entry.subscription);
					throwIfCancelled();
				}
			}
			this._assertSessionAvailable(sessionId);
			if (cancellation.token.isCancellationRequested || this.connection !== connection || !this.getSessionConfig(sessionId, chat)
				|| this.isSessionConfigResolving(sessionId, chat).get()
				|| this._getChatConfigChain(sessionId, chat).some(resource => this._failedChatConfigs.has(resource))) {
				throw new Error(localize('agentHost.chatConfigUnavailable', "Could not resolve the originating chat's configuration. Please try again."));
			}
			return toDisposable(() => this._sessionConfigLeases.delete(lease));
		} catch (error) {
			this._sessionConfigLeases.delete(lease);
			throw error;
		}
	}

	async resolveSessionConfigForCreation(workspace: URI | undefined, sessionTypeId: string, token: CancellationToken): Promise<ResolveSessionConfigResult> {
		const connection = this.connection;
		const sessionTypes = workspace ? this.getSessionTypes(workspace) : this.sessionTypes;
		if (!connection || !sessionTypes.some(type => type.id === sessionTypeId) || this._isAgentDisabledByPolicy(sessionTypeId)) {
			throw new Error(localize('agentHost.sessionConfigUnavailable', "Could not resolve the Agent Host session configuration. Please try again."));
		}
		return raceCancellationError(connection.resolveSessionConfig({ provider: sessionTypeId, workingDirectory: workspace, config: undefined }), token);
	}

	getPermissionOptionsForCreation(sessionTypeId: string, config: ResolveSessionConfigResult): readonly ISessionPermissionOption[] {
		const policyRestricted = isAutoApprovePolicyRestricted(this._baseConfigurationService, config.schema);
		return getAgentHostSessionPermissionOptions(sessionTypeId, policyRestricted, true, config)
			.filter(option => !option.locked && getAgentHostSessionPermissionConfig(sessionTypeId, option.id, policyRestricted, true, config) !== undefined);
	}

	getNewSessionCancellationToken(sessionId: string): CancellationToken {
		const newSession = this._getNewSession(sessionId);
		if (!newSession) {
			throw new Error(`Cannot get cancellation token for unknown new session '${sessionId}'.`);
		}
		return newSession.cancellationToken;
	}

	async whenSessionConfigResolved(sessionId: string, token: CancellationToken): Promise<ResolveSessionConfigResult> {
		const newSession = this._getNewSession(sessionId);
		if (!newSession) {
			throw new Error(`Cannot resolve configuration for unknown new session '${sessionId}'.`);
		}
		const store = new DisposableStore();
		const cancellation = store.add(new CancellationTokenSource(token));
		store.add(newSession.cancellationToken.onCancellationRequested(() => cancellation.cancel()));
		try {
			await waitForState(this.authenticationPending, pending => !pending, undefined, cancellation.token);
			await raceCancellationError(newSession.waitForConfigResolution(), cancellation.token);
			const config = newSession.getConfig();
			if (!this.connection || !config) {
				throw new Error(localize('agentHost.sessionConfigUnavailable', "Could not resolve the Agent Host session configuration. Please try again."));
			}
			return config;
		} finally {
			cancellation.cancel();
			store.dispose();
		}
	}

	/**
	 * Observable: `true` while a `resolveSessionConfig` round-trip is in
	 * flight. Distinct from `session.loading` (which also covers the
	 * required-values-missing state) — pickers gate on this so they stay
	 * interactive when the user has to fill in required values.
	 */
	isSessionConfigResolving(sessionId: string, chat: URI): IObservable<boolean> {
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			return newSession.isResolvingConfig;
		}
		// A running session's config is resolving for a chat until the chat's own values are known: also
		// before its state is subscribed, which happens once it is active in a visible session, and again
		// once the subscription is released (idle or reconnect) until it is acquired again.
		const config = this._runningSessionConfigs.get(sessionId);
		const ownAgent = this._chatUsesOwnAgent(sessionId, chat);
		const chain = (config && hasChatConfigProperties(config.schema)) || ownAgent ? this._getChatConfigChain(sessionId, chat) : [];
		if (chain.length === 0) {
			return constObservable(false);
		}
		// A subagent's config comes from the chats that spawned it.
		return derived(this, reader => {
			this._onDidChangeChatConfigSubscriptions.read(reader);
			return chain.some(backendChat => this._chatConfigSubscriptions.get(backendChat)?.resolving.read(reader) ?? !this._failedChatConfigs.has(backendChat));
		});
	}

	private _rememberSessionConfigValue(property: string, normalizedValue: unknown): void {
		if (typeof normalizedValue === 'string' && isGloballyRememberedSessionConfigKey(property)) {
			const rememberedValues = this._storageService.getObject<Record<string, unknown>>(STORAGE_KEY_REMEMBERED_SESSION_CONFIG_VALUES, StorageScope.PROFILE, {});
			const nextRememberedValues = Object.create(null) as Record<string, string>;
			for (const [key, rememberedValue] of Object.entries(rememberedValues)) {
				if (typeof rememberedValue === 'string' && isGloballyRememberedSessionConfigKey(key)) {
					nextRememberedValues[key] = rememberedValue;
				}
			}
			nextRememberedValues[property] = normalizedValue;
			this._storageService.store(STORAGE_KEY_REMEMBERED_SESSION_CONFIG_VALUES, JSON.stringify(nextRememberedValues), StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	private _getRememberedWorkspaceIsolation(workspaceUri: URI): SessionIsolation | undefined {
		const workspaceIsolations = this._storageService.getObject<Record<string, unknown>>(STORAGE_KEY_REMEMBERED_WORKSPACE_ISOLATIONS, StorageScope.PROFILE, {});
		const isolation = workspaceIsolations[this._uriIdentityService.extUri.getComparisonKey(workspaceUri)];

		return isSessionIsolation(isolation) ? isolation : undefined;
	}

	private _rememberWorkspaceIsolation(workspaceUri: URI, isolation: unknown): void {
		if (!isSessionIsolation(isolation)) {
			return;
		}

		const workspaceIsolations = this._storageService.getObject<Record<string, unknown>>(STORAGE_KEY_REMEMBERED_WORKSPACE_ISOLATIONS, StorageScope.PROFILE, {});
		const nextWorkspaceIsolations = Object.create(null) as Record<string, SessionIsolation>;
		for (const [workspaceKey, rememberedIsolation] of Object.entries(workspaceIsolations)) {
			if (isSessionIsolation(rememberedIsolation)) {
				nextWorkspaceIsolations[workspaceKey] = rememberedIsolation;
			}
		}
		nextWorkspaceIsolations[this._uriIdentityService.extUri.getComparisonKey(workspaceUri)] = isolation;
		this._storageService.store(STORAGE_KEY_REMEMBERED_WORKSPACE_ISOLATIONS, JSON.stringify(nextWorkspaceIsolations), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private _forgetWorkspaceIsolations(workspaceUris: readonly URI[]): void {
		const removedKeys = new Set(workspaceUris.map(workspaceUri => this._uriIdentityService.extUri.getComparisonKey(workspaceUri)));
		const workspaceIsolations = this._storageService.getObject<Record<string, unknown>>(STORAGE_KEY_REMEMBERED_WORKSPACE_ISOLATIONS, StorageScope.PROFILE, {});
		const nextWorkspaceIsolations = Object.create(null) as Record<string, SessionIsolation>;
		let didRemove = false;
		for (const [workspaceKey, rememberedIsolation] of Object.entries(workspaceIsolations)) {
			if (removedKeys.has(workspaceKey)) {
				didRemove = true;
			} else if (isSessionIsolation(rememberedIsolation)) {
				nextWorkspaceIsolations[workspaceKey] = rememberedIsolation;
			}
		}
		if (!didRemove) {
			return;
		}

		if (Object.keys(nextWorkspaceIsolations).length === 0) {
			this._storageService.remove(STORAGE_KEY_REMEMBERED_WORKSPACE_ISOLATIONS, StorageScope.PROFILE);
		} else {
			this._storageService.store(STORAGE_KEY_REMEMBERED_WORKSPACE_ISOLATIONS, JSON.stringify(nextWorkspaceIsolations), StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	async setSessionConfigValue(sessionId: string, chat: URI, property: string, value: unknown): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const policyRestricted = isAutoApprovePolicyRestricted(this._baseConfigurationService, this.getSessionConfig(sessionId, chat)?.schema);
		const normalizedValue = normalizeSessionConfigValue(property, value, policyRestricted);

		// Mark resolution before firing so the first picker render is already inert.
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			while (newSession.isResolvingConfig.get()) {
				await newSession.waitForConfigResolution();
				if (this._getNewSession(sessionId) !== newSession) {
					return;
				}
			}
			const config = newSession.getConfigForWrite();
			if (!config || !isSessionConfigWritable(config.schema.properties[property], true)) {
				throw new Error(`Session configuration '${property}' is not writable.`);
			}
			validateSessionConfigWrite(config.schema, config.values, property, normalizedValue, true);
			const workspace = getSessionWorkspaceProperties(config.schema);
			newSession.beginResolveConfigSync();
			this._unsetReplacedPullRequest(newSession, config, [property]);
			if (property === workspace.isolation?.key) {
				// Mirror the host default so the chip does not flash while the config resolves.
				const repository = newSession.session.workspace.get()?.folders[0]?.gitRepository;
				const defaultBranchName = normalizedValue === 'worktree'
					? repository?.defaultRemoteBranchName ?? repository?.defaultBranchName
					: repository?.branchName;
				if (workspace.baseBranch && isSessionConfigWritable(workspace.baseBranch.schema, true)) {
					newSession.setConfigValue(workspace.baseBranch.key, defaultBranchName);
				}
			}
			newSession.setConfigValue(property, normalizedValue, true);
			this._onDidChangeSessionConfig.fire(sessionId);
			await newSession.trackConfigResolution(this._refreshNewSessionConfig(newSession));
			this._rememberSessionConfigValue(property, normalizedValue);
			return;
		}

		// Running session: dispatch SessionConfigChanged for sessionMutable properties
		const runningConfig = this._runningSessionConfigs.get(sessionId);
		const connection = this.connection;
		if (!runningConfig || !connection) {
			return;
		}

		// A chat on another agent than its session's owns its whole config; session-schema keys never apply to it.
		if (this._chatUsesOwnAgent(sessionId, chat)) {
			const ownSchemaConfig = this.getSessionConfig(sessionId, chat);
			if (!ownSchemaConfig || !isChatConfigProperty(ownSchemaConfig.schema, property)) {
				throw new Error(`Chat configuration '${property}' is not writable.`);
			}
			const writer = this.getBackendChatResource(chat)?.toString();
			const ownChat = writer !== undefined ? getChatConfigWriteTarget(this._lastSessionStates.get(sessionId)?.chats, writer) : undefined;
			if (ownChat === undefined) {
				return;
			}
			validateChatConfigWrite(ownSchemaConfig.schema, ownSchemaConfig.values, property, normalizedValue);
			this._keepChatConfigAlive(sessionId, ownChat);
			connection.dispatch(ownChat, { type: ActionType.ChatConfigChanged, config: { [property]: normalizedValue } });
			this._onDidChangeSessionConfig.fire(sessionId);
			return;
		}

		const schema = runningConfig.schema.properties[property];
		if (!isSessionConfigWritable(schema, false)) {
			throw new Error(`Session configuration '${property}' is not writable.`);
		}

		// A property a peer chat may set for itself is the chat's own: the host and the chat's
		// subscription apply it optimistically and reconcile it, leaving the session's other chats.
		// A subagent's write changes the chat that spawned it, as the host does for a subagent's own writes.
		// The session's config is its default chat's: a host that applies session writes to its default chat
		// gets a property the session may set too on the session (writing it to the chat would stop it following
		// the session's); an older host lets the chat's own value win, so it gets it on the default chat.
		const writer = isChatConfigProperty(runningConfig.schema, property) ? this.getBackendChatResource(chat)?.toString() : undefined;
		const state = this._lastSessionStates.get(sessionId);
		const target = writer !== undefined ? getChatConfigWriteTarget(state?.chats, writer) : undefined;
		const backendChat = target !== undefined && (target !== state?.defaultChat || !schema?.sessionMutable || !hostAppliesSessionConfigToDefaultChat(connection.rootState.value)) ? target : undefined;
		if (backendChat !== undefined) {
			validateChatConfigWrite(runningConfig.schema, this.getSessionConfig(sessionId, chat)?.values ?? runningConfig.values, property, normalizedValue);
			// A choice in a peer chat is that chat's own, not a default for new sessions.
			if (backendChat === state?.defaultChat) {
				this._rememberSessionConfigValue(property, normalizedValue);
			}
			this._keepChatConfigAlive(sessionId, backendChat);
			connection.dispatch(backendChat, { type: ActionType.ChatConfigChanged, config: { [property]: normalizedValue } });
			this._onDidChangeSessionConfig.fire(sessionId);
			return;
		}

		validateSessionConfigWrite(runningConfig.schema, runningConfig.values, property, normalizedValue, false);
		this._rememberSessionConfigValue(property, normalizedValue);

		// Update local cache optimistically
		const nextValues = { ...runningConfig.values, [property]: normalizedValue };
		this._runningSessionConfigs.set(sessionId, {
			...runningConfig,
			values: nextValues,
		});
		this._onDidChangeSessionConfig.fire(sessionId);

		// Dispatch to the agent host
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (cached && rawId) {
			const sessionUri = cached.backendUri;
			const action = { type: ActionType.SessionConfigChanged as const, config: { [property]: normalizedValue } };
			connection.dispatch(sessionUri.toString(), action);
			if (property !== SessionConfigKey.SandboxEnabled) {
				void this._resolveRunningSessionConfig(sessionId, cached, nextValues);
			}
		}
	}

	trackSessionConfigOperation(sessionId: string, operation: Promise<void>): void {
		this._getNewSession(sessionId)?.trackConfigOperation(operation);
	}

	async replaceSessionConfig(sessionId: string, values: Record<string, unknown>): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const runningConfig = this._runningSessionConfigs.get(sessionId);
		const connection = this.connection;
		if (!runningConfig || !connection) {
			return;
		}

		// Build the outgoing payload: for every known property, prefer the
		// caller-supplied value if the property is user-editable
		// (`sessionMutable: true` and not `readOnly`), otherwise force the
		// current value through. This guarantees replace semantics never
		// alter a non-editable property even if the caller included it.
		const policyRestricted = isAutoApprovePolicyRestricted(this._baseConfigurationService, runningConfig?.schema);
		const nextValues: Record<string, unknown> = {};
		for (const [key, schema] of Object.entries(runningConfig.schema.properties)) {
			const editable = schema.sessionMutable === true && schema.readOnly !== true;
			if (editable) {
				nextValues[key] = normalizeSessionConfigValue(key, values[key], policyRestricted);
				if (nextValues[key] !== undefined) {
					validateSessionConfigWrite(runningConfig.schema, runningConfig.values, key, nextValues[key], false);
				}
			} else if (Object.hasOwn(runningConfig.values, key)) {
				nextValues[key] = runningConfig.values[key];
			}
		}
		// Agent Merge settings are kept as they are. The host carries them over
		// itself, as it changes them too and this copy may not reflect that yet,
		// so they are not sent.
		const agentMergeKeys: readonly string[] = [SessionConfigKey.AgentMerge, SessionConfigKey.AgentMergeFolders];
		for (const key of agentMergeKeys) {
			if (Object.hasOwn(runningConfig.values, key)) {
				nextValues[key] = runningConfig.values[key];
			}
		}
		// Unknown keys from the caller are ignored (no schema entry).

		// Skip the dispatch entirely when nothing meaningful changes.
		if (equals(nextValues, runningConfig.values)) {
			return;
		}
		const replacement = filterSessionConfigValues(runningConfig.schema, Object.fromEntries(Object.entries(nextValues).filter(([key]) => !agentMergeKeys.includes(key) && key !== agentModelConfigurationReportKey)));
		const workspace = getSessionWorkspaceProperties(runningConfig.schema);
		for (const [key, schema] of Object.entries(runningConfig.schema.properties)) {
			if (schema.readOnly && Object.hasOwn(runningConfig.values, key)
				&& !agentMergeKeys.includes(key) && !['effectiveApprovalMode', 'availableApprovalModes', 'effectiveAutoTier', agentModelConfigurationReportKey].includes(key)
				&& !(key === 'approvalMode' && Object.hasOwn(runningConfig.schema.properties, SessionConfigKey.AutoApprove))
				&& !(workspace.isolationKey === SessionConfigKey.Isolation && (key === 'target' || key === 'baseBranch'))) {
				replacement[key] = runningConfig.values[key];
			}
		}

		// Update local cache optimistically (full replace).
		this._runningSessionConfigs.set(sessionId, {
			...runningConfig,
			values: nextValues,
		});
		this._onDidChangeSessionConfig.fire(sessionId);

		// Dispatch to the agent host with replace semantics.
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (cached && rawId) {
			const sessionUri = cached.backendUri;
			const action = {
				type: ActionType.SessionConfigChanged as const,
				config: replacement,
				replace: true,
			};
			connection.dispatch(sessionUri.toString(), action);
			void this._resolveRunningSessionConfig(sessionId, cached, nextValues);
		}
	}

	getAgentMergeSessionState(sessionId: string, chat?: URI, repository?: URI): AgentMergeSessionState | undefined {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!cached) {
			const legacy = chat || repository ? undefined : readAgentMergeFolderState(this._lastSessionStates.get(sessionId)?.config?.values, undefined, undefined);
			if (!legacy) {
				return undefined;
			}
			const { chat: _chat, ...state } = legacy;
			return state;
		}
		const folder = cached.getAgentMergeFolder(chat, undefined, repository);
		if (!folder) {
			return undefined;
		}
		return this._getAgentMergeSessionState(sessionId, folder);
	}

	supportsRepositoryAgentMerge(sessionId: string, repository: URI, reader?: IReader): boolean {
		const rawId = this._sessionKeyFromChatId(sessionId);
		return !!(rawId && this._sessionCache.get(rawId)?.getAgentMergeFolder(undefined, reader, repository));
	}

	private _getAgentMergeSessionState(sessionId: string, folder: IAgentMergeFolder | undefined): AgentMergeSessionState | undefined {
		if (!folder) {
			return undefined;
		}
		const values = this._getAgentMergeValues(sessionId);
		const state = readAgentMergeFolderState(values, folder.folderKey, folder.sessionFolderKey);
		// A key the host published is authoritative: a folder differing only in case is another folder.
		if (state || !folder.workingDirectory || readWorkingDirectoryKeys(this._lastSessionStates.get(sessionId)?._meta).has(folder.workingDirectory)) {
			return state;
		}
		const states = readAgentMergeFolderStates(values, folder.sessionFolderKey);
		const fallbackKey = findUniqueIgnorePathCaseKey(states, folder.workingDirectory);
		return fallbackKey ? states.get(fallbackKey) : undefined;
	}

	/**
	 * The session's config values including every Agent Merge folder seen so far:
	 * a write of one folder is applied locally before the host merges it, so
	 * until then the local config holds only that folder. The host never removes
	 * a folder's settings, so earlier folders are still current.
	 */
	private _getAgentMergeValues(sessionId: string): Record<string, unknown> | undefined {
		const values = this._lastSessionStates.get(sessionId)?.config?.values;
		const folders = this._agentMergeFolders.get(sessionId);
		return values && folders ? { ...values, [SessionConfigKey.AgentMergeFolders]: folders } : values;
	}

	/** Records the Agent Merge folders of a session state; see {@link _getAgentMergeValues}. */
	private _updateAgentMergeFolders(sessionId: string, state: SessionState): void {
		const current = state.config?.values?.[SessionConfigKey.AgentMergeFolders] as Record<string, unknown> | undefined;
		if (current) {
			this._agentMergeFolders.set(sessionId, { ...this._agentMergeFolders.get(sessionId), ...current });
		}
	}

	getAgentMergeClientStateObservable(sessionId: string, chat?: URI, repository?: URI): IObservable<IAgentMergeClientState | undefined> {
		let byChat = this._agentMergeSessionStateObservables.get(sessionId);
		const cacheKey = `${chat?.toString() ?? ''}\u0001${repository ? this._uriIdentityService.extUri.getComparisonKey(repository) : ''}`;
		const existing = byChat?.get(cacheKey);
		if (existing) {
			return existing;
		}
		const onDidChange = Event.filter(this._onDidChangeAgentMergeSessionState.event, changedSessionId => changedSessionId === sessionId);
		const observedEvent: Event<string> = listener => {
			// Counted, since the session folder's and each chat's observables share the subscription.
			this._observedAgentMergeSessionStates.set(sessionId, (this._observedAgentMergeSessionStates.get(sessionId) ?? 0) + 1);
			this._keepAgentMergeSessionStateAlive(sessionId);
			const listenerDisposable = onDidChange(listener);
			return toDisposable(() => {
				listenerDisposable.dispose();
				const observers = (this._observedAgentMergeSessionStates.get(sessionId) ?? 1) - 1;
				if (observers > 0) {
					this._observedAgentMergeSessionStates.set(sessionId, observers);
				} else {
					this._observedAgentMergeSessionStates.delete(sessionId);
				}
				this._scheduleAgentMergeSessionStateIdleRelease(sessionId);
			});
		};
		const stateChanged = observableSignalFromEvent(this, observedEvent);
		const observable = derivedOpts<IAgentMergeClientState | undefined>({ owner: this, equalsFn: structuralEquals }, reader => {
			stateChanged.read(reader);
			const rawId = this._sessionKeyFromChatId(sessionId);
			const cached = rawId ? this._sessionCache.get(rawId) : undefined;
			const state = cached
				? this._getAgentMergeSessionState(sessionId, cached.getAgentMergeFolder(chat, reader, repository))
				: this.getAgentMergeSessionState(sessionId, chat, repository);
			return state ? { enabled: state.enabled, overrides: state.overrides } : undefined;
		});
		if (!byChat) {
			byChat = new Map();
			this._agentMergeSessionStateObservables.set(sessionId, byChat);
		}
		byChat.set(cacheKey, observable);
		return observable;
	}

	async setAgentMergeEnabled(sessionId: string, enabled: boolean, chat?: URI, repository?: URI): Promise<void> {
		const current = this.getAgentMergeSessionState(sessionId, chat, repository);
		await this._writeAgentMergeClientState(sessionId, enabled, current?.overrides, chat, false, repository);
	}

	async setAgentMergeOverrides(sessionId: string, overrides: AgentMergeSessionOverrides | undefined, chat?: URI, repository?: URI): Promise<void> {
		const current = this.getAgentMergeSessionState(sessionId, chat, repository);
		await this._writeAgentMergeClientState(sessionId, current?.enabled ?? false, overrides, chat, false, repository);
	}

	private _supportsPerFolderAgentMerge(sessionId: string, folder: IAgentMergeFolder): boolean {
		return folder.workingDirectory !== undefined
			&& readWorkingDirectoryKeys(this._lastSessionStates.get(sessionId)?._meta).has(folder.workingDirectory);
	}

	/**
	 * The workspace value of the check exclusions that decide whether a draft
	 * is ready for review, for the folder a chat's Agent Merge settings belong
	 * to. The host already has the user's value, which applies without one.
	 */
	private _getAgentMergeReadyIgnoredChecks(session: AgentHostSessionAdapter, chat: URI | undefined, repository?: URI): readonly string[] | undefined {
		const chatAdapter = chat ? session.chats.get().find(candidate => isEqual(candidate.resource, chat)) : undefined;
		// A repository's own folder's value: a repository found in a folder has that folder's
		const workspace = session.workspace.get();
		const resource = repository
			? workspace?.repositories?.find(candidate => this._uriIdentityService.extUri.isEqual(candidate.root, repository))?.folder ?? repository
			: (chatAdapter ? chatAdapter.workspace.get() : workspace)?.folders[0]?.root;
		const inspected = resource ? this._baseConfigurationService.inspect<readonly string[]>(gitHubPullRequestMarkReadyIgnoredChecksSetting, { resource }) : undefined;
		return inspected?.workspaceFolderValue ?? inspected?.workspaceValue;
	}

	/**
	 * Writes the check exclusions of each folder that runs Agent Merge when
	 * their workspace value differs from what the host has.
	 *
	 * @param sessionId Limits the update to one session.
	 * @param fillOnly Only adds a value the host lacks, so that windows with
	 * different workspace values never overwrite each other. Rewriting a value
	 * is left to a change of the setting, or of the folder's Agent Merge
	 * settings, in the window where the user made it.
	 */
	private async _syncAgentMergeReadyIgnoredChecks(sessionId?: string, fillOnly = false): Promise<void> {
		for (const session of [...this._sessionCache.values()]) {
			if (sessionId !== undefined && session.sessionId !== sessionId) {
				continue;
			}
			const folders = new Set<string | undefined>();
			// Each chat's folder, then each repository of a session of several folders or repositories
			const workspace = session.workspace.get();
			const repositories = workspace?.repositories?.map(repository => repository.root) ?? workspace?.folders.map(folder => folder.workingDirectory) ?? [];
			const targets = [
				...[undefined, ...session.chats.get().map(chat => chat.resource)].map(chat => ({ chat, repository: undefined })),
				...(repositories.length > 1 || (workspace?.folders.length ?? 0) > 1 ? repositories.map(repository => ({ chat: undefined, repository })) : []),
			];
			for (const { chat, repository } of targets) {
				const folder = session.getAgentMergeFolder(chat, undefined, repository);
				if (!folder || folders.has(folder.folderKey)) {
					continue;
				}
				folders.add(folder.folderKey);
				const state = this._getAgentMergeSessionState(session.sessionId, folder);
				// Most sessions never run Agent Merge, and this runs for every cached session: read the setting only for those that do
				if (!state?.enabled) {
					continue;
				}
				const readyIgnoredChecks = this._getAgentMergeReadyIgnoredChecks(session, chat, repository);
				if (structuralEquals(state.readyIgnoredChecks, readyIgnoredChecks)
					|| (fillOnly && (state.readyIgnoredChecks !== undefined || readyIgnoredChecks === undefined))) {
					continue;
				}
				try {
					await this._writeAgentMergeClientState(session.sessionId, true, state.overrides, chat, true, repository);
				} catch (error) {
					this._logService.warn(`[${this.id}] Failed to update the Agent Merge check exclusions of session ${session.sessionId}`, error);
				}
			}
		}
	}

	/**
	 * @param keepOwningChat Keeps the chat recorded as having turned Agent Merge
	 * on, rather than recording `chat`, for an update the user did not make.
	 * @param repository The repository of a session of several whose Agent Merge
	 * to update, rather than that of the folder `chat` works in.
	 */
	private async _writeAgentMergeClientState(sessionId: string, enabled: boolean, overrides: AgentMergeSessionOverrides | undefined, chat: URI | undefined, keepOwningChat = false, repository?: URI): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!rawId || !cached || !connection) {
			throw new Error(`[${this.id}] Cannot update Agent Merge state without a running session connection`);
		}
		const folder = cached.getAgentMergeFolder(chat, undefined, repository);
		if (!folder) {
			throw new Error(`[${this.id}] Cannot update Agent Merge before the chat's folder is known`);
		}
		const values = this._lastSessionStates.get(sessionId)?.config?.values;
		const readyIgnoredChecks = enabled ? this._getAgentMergeReadyIgnoredChecks(cached, chat, repository) : undefined;
		const clientState = { enabled, ...(overrides ? { overrides } : {}), ...(readyIgnoredChecks ? { readyIgnoredChecks } : {}) };
		// A repository found in a folder has no published key until the host first records its settings: the session
		// folder's tells that the host keeps them per folder.
		const sessionFolder = repository ? cached.getAgentMergeFolder(undefined) : undefined;
		if (!this._supportsPerFolderAgentMerge(sessionId, folder) && !(sessionFolder && this._supportsPerFolderAgentMerge(sessionId, sessionFolder))) {
			if (folder.folderKey !== folder.sessionFolderKey) {
				throw new Error(`[${this.id}] This Agent Host does not support Agent Merge in peer chat folders`);
			}
			connection.dispatch(cached.backendUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { [SessionConfigKey.AgentMerge]: clientState },
			});
			return;
		}
		// Settings written by earlier versions describe the session folder until the host migrates them.
		if (folder.workingDirectory === undefined || (folder.folderKey === folder.sessionFolderKey && values?.[SessionConfigKey.AgentMerge] !== undefined)) {
			connection.dispatch(cached.backendUri.toString(), {
				type: ActionType.SessionConfigChanged,
				config: { [SessionConfigKey.AgentMerge]: clientState },
			});
			return;
		}
		// Only this folder's entry is written: the host merges it into the others
		// and keys it by the working directory. It records the chat that turned
		// Agent Merge on.
		const recordedChat = readAgentMergeFolderState(this._getAgentMergeValues(sessionId), folder.folderKey, folder.sessionFolderKey)?.chat;
		const requestingChat = chat && this.getBackendChatResource(chat)?.toString();
		const owningChat = keepOwningChat ? recordedChat ?? requestingChat : requestingChat ?? recordedChat;
		connection.dispatch(cached.backendUri.toString(), {
			type: ActionType.SessionConfigChanged,
			config: { [SessionConfigKey.AgentMergeFolders]: { [folder.workingDirectory]: { ...clientState, ...(owningChat ? { chat: owningChat } : {}) } } },
		});
	}

	private async _resolveRunningSessionConfig(sessionId: string, cached: AgentHostSessionAdapter, values: Record<string, unknown>): Promise<void> {
		const connection = this.connection;
		const schema = this._runningSessionConfigs.get(sessionId)?.schema;
		if (!connection || !schema || this._isAgentDisabledByPolicy(cached.agentProvider)) {
			return;
		}
		const seq = (this._runningSessionConfigResolveSeq.get(sessionId) ?? 0) + 1;
		this._runningSessionConfigResolveSeq.set(sessionId, seq);
		try {
			const resolved = await connection.resolveSessionConfig({
				provider: cached.agentProvider,
				workingDirectory: cached.workspace.get()?.folders[0]?.root,
				config: filterSessionConfigValues(schema, values),
			});
			if (this._runningSessionConfigResolveSeq.get(sessionId) !== seq) {
				return;
			}
			const sandboxEnabled = this._runningSessionConfigs.get(sessionId)?.values[SessionConfigKey.SandboxEnabled];
			this._runningSessionConfigs.set(sessionId, sandboxEnabled === undefined ? resolved : {
				...resolved,
				values: { ...resolved.values, [SessionConfigKey.SandboxEnabled]: sandboxEnabled },
			});
			this._onDidChangeSessionConfig.fire(sessionId);
		} catch (err) {
			this._logService.warn(`[${this.id}] Failed to re-resolve session config for ${sessionId}: ${err}`);
		}
	}

	async getSessionConfigCompletions(sessionId: string, property: string, query?: string, workingDirectory?: URI) {
		const newSession = this._getNewSession(sessionId);
		const connection = this.connection;
		if (!newSession || !connection) {
			return [];
		}
		const config = await this.whenSessionConfigResolved(sessionId, CancellationToken.None);
		if (!config?.schema.properties[property]) {
			throw new Error(`Session configuration '${property}' is not advertised.`);
		}
		if (property === getSessionWorkspaceProperties(config.schema).baseBranch?.key && workingDirectory) {
			const result = await newSession.getConfigCompletions(connection, property, undefined, workingDirectory);
			return result.items;
		}
		if (property === getSessionWorkspaceProperties(config.schema).baseBranch?.key && newSession.workspaceUri) {
			return newSession.loadBranches(connection);
		}
		const result = await newSession.getConfigCompletions(connection, property, query);
		return result.items;
	}

	async getBranchCreationSources(sessionId: string): Promise<readonly SessionConfigValueItem[]> {
		const newSession = this._getNewSession(sessionId);
		const connection = this.connection;
		if (!newSession || !connection) {
			return [];
		}
		const config = await this.whenSessionConfigResolved(sessionId, CancellationToken.None);
		const branch = config && getSessionWorkspaceProperties(config.schema).baseBranch;
		if (!branch) {
			throw new Error('Branch configuration is not advertised.');
		}
		return (await newSession.getConfigCompletions(connection, branch.key, undefined, undefined, branchCreationSourcesRequestMeta())).items;
	}

	getDraftWorkspaceUri(sessionId: string): URI | undefined {
		return this._getNewSession(sessionId)?.session.workspace.get()?.uri;
	}

	getWorktreeFolderBranch(sessionId: string, folder: URI): string | undefined {
		const branches = this._getNewSession(sessionId)?.getConfig()?.values[SessionConfigKey.WorktreeFolderBranches];
		const branch = isObject(branches) ? (branches as Record<string, unknown>)[this.mapWorkingDirectoryToHost(folder).toString()] : undefined;
		return typeof branch === 'string' ? branch : undefined;
	}

	async setWorktreeFolderBranch(sessionId: string, chat: URI, folder: URI, branch: string): Promise<void> {
		const branches = this._getNewSession(sessionId)?.getConfig()?.values[SessionConfigKey.WorktreeFolderBranches];
		await this.setSessionConfigValue(sessionId, chat, SessionConfigKey.WorktreeFolderBranches, {
			...(isObject(branches) ? branches : {}),
			[this.mapWorkingDirectoryToHost(folder).toString()]: branch,
		});
	}

	getCreateSessionConfig(sessionId: string): Record<string, unknown> | undefined {
		return this._getNewSession(sessionId)?.getConfigValues();
	}

	async getNewSessionConfig(sessionId: string): Promise<ISessionConfigurationSnapshot | undefined> {
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			await newSession.waitForConfigurationReady(() => this._refreshNewSessionConfig(newSession, { strict: true }));
		}
		const providerConfig = deepClone(newSession?.getConfigValues());
		if (!providerConfig) {
			return undefined;
		}
		const schema = newSession?.getConfig()?.schema;
		const isolationProperty = schema && getSessionWorkspaceProperties(schema).isolation;
		const isolation = isolationProperty && readSessionIsolation(isolationProperty, providerConfig[isolationProperty.key]);
		return {
			isolation: isolation === 'worktree' || isolation === 'folder' ? isolation : undefined,
			providerConfig,
		};
	}

	async setIsolationMode(sessionId: string, mode: string): Promise<void> {
		const config = await this.whenSessionConfigResolved(sessionId, CancellationToken.None);
		const workspace = getSessionWorkspaceProperties(config.schema);
		const value = writeSessionIsolation(workspace.isolation, mode === 'workspace' ? 'folder' : mode);
		if (!workspace.isolation || value === undefined) {
			throw new Error('Workspace isolation is not supported by this host.');
		}
		await this._setTransientNewSessionConfigValues(sessionId, { [workspace.isolation.key]: value }, true, [workspace.baseBranchKey]);
	}

	async setWorktreeConfiguration(sessionId: string, configuration: ISessionWorktreeConfiguration): Promise<void> {
		const config = await this.whenSessionConfigResolved(sessionId, CancellationToken.None);
		const workspace = getSessionWorkspaceProperties(config.schema);
		const values: Record<string, unknown> = {};
		if (configuration.isolationMode) {
			const value = writeSessionIsolation(workspace.isolation, configuration.isolationMode === 'workspace' ? 'folder' : configuration.isolationMode);
			if (!workspace.isolation || value === undefined) {
				throw new Error('Workspace isolation is not supported by this host.');
			}
			if (workspace.isolation.key === 'target' && configuration.branch && !workspace.baseBranch) {
				await this.setIsolationMode(sessionId, configuration.isolationMode);
			} else {
				values[workspace.isolation.key] = value;
			}
		}
		if (configuration.branch) {
			values[workspace.baseBranchKey] = configuration.branch;
		}
		const unsetProperties = configuration.isolationMode && !configuration.branch ? [workspace.baseBranchKey] : undefined;
		await this._setTransientNewSessionConfigValues(sessionId, values, false, unsetProperties);
	}

	async setBranch(sessionId: string, branch: string): Promise<void> {
		const config = await this.whenSessionConfigResolved(sessionId, CancellationToken.None);
		const baseBranchProperty = getSessionWorkspaceProperties(config.schema).baseBranch;
		if (!baseBranchProperty) {
			throw new Error('Base branch selection is not supported by this host.');
		}
		await this._setTransientNewSessionConfigValue(sessionId, baseBranchProperty.key, branch);
	}

	private async _setTransientNewSessionConfigValue(sessionId: string, property: string, value: unknown): Promise<void> {
		await this._setTransientNewSessionConfigValues(sessionId, { [property]: value }, true);
	}

	private async _setTransientNewSessionConfigValues(sessionId: string, values: Readonly<Record<string, unknown>>, waitForCurrentResolve: boolean, unsetProperties?: readonly string[]): Promise<void> {
		const newSession = this._getNewSession(sessionId);
		if (!newSession) {
			throw new Error('Cannot configure repository settings after session creation.');
		}
		await waitForState(this.authenticationPending, pending => !pending, undefined, newSession.cancellationToken);
		if (waitForCurrentResolve) {
			await waitForState(newSession.isResolvingConfig, resolving => !resolving, undefined, newSession.cancellationToken);
		}
		if (this._getNewSession(sessionId) !== newSession) {
			throw new Error('Session was disposed before repository configuration could be applied.');
		}
		const config = newSession.getConfig();
		if (!config) {
			throw new Error('Session configuration is unavailable.');
		}
		for (const property of Object.keys(values)) {
			validateSessionConfigWrite(config.schema, config.values, property, values[property], true);
		}

		newSession.beginResolveConfigSync();
		this._unsetReplacedPullRequest(newSession, config, Object.keys(values));
		for (const property of unsetProperties ?? []) {
			newSession.setConfigValue(property, undefined);
		}
		for (const [property, value] of Object.entries(values)) {
			newSession.setConfigValue(property, value, true);
		}
		this._onDidChangeSessionConfig.fire(sessionId);
		await newSession.trackConfigResolution(this._refreshNewSessionConfig(newSession, { expected: values }));
	}

	/**
	 * Unsets the pull request the draft starts from when `properties` choose its isolation or base branch instead: the
	 * host checks a pull request out into a worktree of its own, whatever isolation and base branch are chosen with it.
	 */
	private _unsetReplacedPullRequest(newSession: NewSession, config: ResolveSessionConfigResult, properties: readonly string[]): void {
		const workspace = getSessionWorkspaceProperties(config.schema);
		if (getSessionPullRequestUrl(config.values) !== undefined && properties.some(property => property === workspace.isolation?.key || property === workspace.baseBranch?.key)) {
			newSession.setConfigValue(SessionConfigKey.PullRequestUrl, undefined);
		}
	}

	clearSessionConfig(sessionId: string): void {
		this._abandonNewSession(sessionId, 'discarded');
	}

	// -- Root (agent host) Config --------------------------------------------

	getRootConfig(): RootConfigState | undefined {
		return this._rootConfig;
	}

	getRootState(): RootState | undefined {
		const value = this.connection?.rootState.value;
		return value instanceof Error ? undefined : value;
	}

	getClientId(): string | undefined {
		return this.connection?.clientId;
	}

	mapAgentHostResource(uri: URI): URI {
		return this.mapWorkingDirectoryUri(uri);
	}

	async authenticate(params: AuthenticateParams): Promise<AuthenticateResult> {
		const connection = this.connection;
		if (!connection) {
			return { authenticated: false };
		}
		return connection.authenticate(params);
	}

	async setRootConfigValue(property: string, value: unknown): Promise<void> {
		const current = this._rootConfig;
		const connection = this.connection;
		if (!current || !connection) {
			return;
		}
		if (!current.schema.properties[property]) {
			return;
		}

		// Optimistically update local cache.
		this._rootConfig = {
			...current,
			values: { ...current.values, [property]: value },
		};
		this._onDidChangeRootConfig.fire();

		const action = {
			type: ActionType.RootConfigChanged as const,
			config: { [property]: value },
		};
		connection.dispatch(ROOT_STATE_URI, action);
	}

	async replaceRootConfig(values: Record<string, unknown>): Promise<void> {
		const current = this._rootConfig;
		const connection = this.connection;
		if (!current || !connection) {
			return;
		}

		// Filter to known properties so we don't dispatch values for keys the
		// host didn't publish a schema for.
		const nextValues: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(values)) {
			if (current.schema.properties[key]) {
				nextValues[key] = value;
			}
		}

		if (equals(nextValues, current.values)) {
			return;
		}

		this._rootConfig = { ...current, values: nextValues };
		this._onDidChangeRootConfig.fire();

		const action = {
			type: ActionType.RootConfigChanged as const,
			config: nextValues,
			replace: true,
		};
		connection.dispatch(ROOT_STATE_URI, action);
	}

	// -- Model selection ------------------------------------------------------

	getModelsSnapshot(sessionId: string, desiredModelId?: string, chat?: URI): ISessionModelsSnapshot {
		// Agent-host models are registered against the session's resource
		// scheme (the per-host/per-agent `targetChatSessionType`). Resolve the
		// scheme from the session and return the matching language models.
		const resourceScheme = this._resolveSessionResourceScheme(sessionId, chat);
		if (!resourceScheme) {
			return {
				models: [],
				desiredModelResolution: resolveModelIdentifier([], desiredModelId, false),
				modelTarget: undefined,
			};
		}
		const snapshot = this._getModelsSnapshotForTarget(resourceScheme, desiredModelId);
		const agentModelPreferences = this._getAgentModelPreferences(sessionId, chat);
		if (!agentModelPreferences) {
			return snapshot;
		}
		const models = agentModelPreferences.required ? resolveAgentModelPreferences(agentModelPreferences.models, snapshot.models) : snapshot.models;
		const resolvedModelId = snapshot.desiredModelResolution.kind === 'available' ? snapshot.desiredModelResolution.model.identifier : desiredModelId;
		return {
			...snapshot,
			models,
			agentModelPreferences,
			desiredModelResolution: agentModelPreferences.required
				? resolveModelIdentifier(models, resolvedModelId, snapshot.desiredModelResolution.kind !== 'pending')
				: snapshot.desiredModelResolution,
		};
	}

	private _getAgentModelPreferences(sessionId: string, chat?: URI): IAgentModelPreferences | undefined {
		const newSession = this._getNewSession(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const uri = newSession?.getSelectedAgent()?.uri ?? (cached && cached.getChatMode(chat ?? this._activeChatResource(cached))?.id);
		const published = uri ? this.resolveCustomAgent(sessionId, uri) : undefined;
		const agent = published ?? (uri ? this.getCustomAgents(sessionId).find(agent => agent.uri === uri) : undefined);
		if (!agent) {
			return undefined;
		}
		const meta = readAgentCustomizationMeta(agent);
		const models = meta['vscode.models'] ?? (agent.model ? [agent.model] : undefined);
		const source = newSession?.getSelectedAgentSource();
		const sourceUri = newSession && source ? newSession.getClientAgentSourceUri(URI.parse(source.uri))
			: published ? this._toClientAgentUri(published) : URI.parse(agent.uri);
		return models?.length ? { models, required: meta['vscode.modelPolicy'] === 'required', source: { name: agent.name, uri: sourceUri } } : undefined;
	}

	getModelsSnapshotForCreation(_workspaceUri: URI | undefined, sessionTypeId: string, desiredModelId?: string): ISessionModelsSnapshot {
		return this._getModelsSnapshotForTarget(this.resourceSchemeForProvider(sessionTypeId), desiredModelId);
	}

	private _getModelsSnapshotForTarget(resourceScheme: string, desiredModelId?: string): ISessionModelsSnapshot {
		const allModels = getRegisteredLanguageModels(this._languageModelsService);
		const models = getVisibleLanguageModelsForTarget(allModels, resourceScheme, this._languageModelsService);
		const desiredModel = desiredModelId ? this._languageModelsService.lookupLanguageModel(desiredModelId) : undefined;
		const resolvedDesiredModelId = desiredModel?.targetChatSessionType && this.resourceSchemeForProvider(desiredModel.targetChatSessionType) === resourceScheme
			? `${resourceScheme}:${desiredModel.id}`
			: desiredModelId;
		return {
			models,
			desiredModelResolution: resolveModelIdentifierFromLanguageModels(models, resolvedDesiredModelId, this._languageModelsService, allModels),
			modelTarget: resourceScheme,
		};
	}

	getModelPickerOptions(sessionId: string, chat?: URI): ISessionModelPickerOptions {
		// A session type that requires an explicit model selection cannot fall
		// back to Auto. When it has no models (e.g. the Claude agent host for a
		// Copilot Free / Student user), the picker shows a "No models available"
		// state instead of Auto. Harnesses that support Auto (e.g. the Copilot
		// CLI agent host) keep the Auto fallback. Derive this from the
		// contribution's declarative `showAutoModel` flag (keyed by the
		// session's resource scheme, which is the registered
		// `agent-host-<provider>` chat session type) rather than hardcoding names.
		const resourceScheme = this._resolveSessionResourceScheme(sessionId, chat);
		const showAutoModel = !resourceScheme || this._chatSessionsService.supportsAutoModelForSessionType(resourceScheme);
		return {
			showUnavailableFeatured: !this._getAgentModelPreferences(sessionId, chat)?.required,
			showManageModelsAction: true,
			showAutoModel: showAutoModel && !this._getAgentModelPreferences(sessionId, chat)?.required,
		};
	}

	/**
	 * Resolve a remembered model selection at send time: when it is conclusively
	 * unavailable and the harness supports Auto, return the Auto model identifier
	 * (rather than `undefined`, which would leave an already-running chat pinned
	 * to its stale backend model) so the request is explicitly reset to Auto.
	 */
	private _resolveSendModelId(sessionId: string, selectedModelId: string | undefined, chat?: URI): string | undefined {
		if (!selectedModelId && !this._getAgentModelPreferences(sessionId, chat)?.required) {
			return selectedModelId;
		}
		const snapshot = this.getModelsSnapshot(sessionId, selectedModelId, chat);
		const resolvedModelId = snapshot.desiredModelResolution.kind === 'available' ? snapshot.desiredModelResolution.model.identifier : selectedModelId;
		const policyError = getAgentModelPolicyError(snapshot.agentModelPreferences, resolvedModelId, snapshot.models);
		if (policyError) {
			throw new Error(policyError);
		}
		if (!selectedModelId) {
			return selectedModelId;
		}
		if (snapshot.desiredModelResolution.kind !== 'unavailable') {
			// Available, pending (list not yet populated) or not requested: keep the selection.
			return selectedModelId;
		}
		const resourceScheme = this._resolveSessionResourceScheme(sessionId, chat);
		const supportsAuto = !resourceScheme || this._chatSessionsService.supportsAutoModelForSessionType(resourceScheme);
		if (!supportsAuto) {
			return selectedModelId;
		}
		// Send the harness's Auto model explicitly. Returning `undefined` would
		// omit `model` from the turn, which leaves an already-running chat on its
		// stale backend selection and still fails on the unroutable model.
		const autoModelId = resolveConfiguredModel('auto', snapshot.models)?.identifier;
		this._logService.warn(`[${this.id}] Selected model '${selectedModelId}' is unavailable for session '${sessionId}'; falling back to Auto instead of sending an unroutable model.`);
		return autoModelId;
	}

	private _resolveSessionResourceScheme(sessionId: string, chat?: URI): string | undefined {
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			return newSession.session.resource.scheme;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		return cached?.getChatModelScheme(chat ?? cached.resource);
	}

	setModel(sessionId: string, chatResource: URI, modelId: string, source: ChatModelSource): void {
		this._assertSessionAvailable(sessionId);
		if (this._getAgentModelPreferences(sessionId, chatResource)?.required) {
			const snapshot = this.getModelsSnapshot(sessionId, modelId, chatResource);
			const resolvedModelId = snapshot.desiredModelResolution.kind === 'available' ? snapshot.desiredModelResolution.model.identifier : modelId;
			const policyError = getAgentModelPolicyError(snapshot.agentModelPreferences, resolvedModelId, snapshot.models);
			if (policyError) {
				throw new Error(policyError);
			}
		}
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			if (source === ChatModelSource.Chosen && newSession.getSelectedAgent()) {
				newSession.agentModelPreferenceApplied = true;
			}
			const previousModelId = newSession.getSelectedModelId();
			if (previousModelId && previousModelId !== modelId) {
				const resolution = this.getModelsSnapshot(sessionId, previousModelId).desiredModelResolution;
				if (resolution.kind === 'available' && resolution.model.identifier === modelId) {
					newSession.modelConfiguration.rebindModelConfiguration(previousModelId, modelId);
				}
			}
			newSession.setSelectedModelId(modelId, source);
			return;
		}

		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (cached && rawId && connection) {
			cached.setChatModelId(chatResource, modelId, source);
			this._updateChatSessionState(chatResource, modelId, cached.getChatMode(chatResource)?.id).catch(err => this._logService.error(`[${this.id}] Failed to update chat model state for ${chatResource.toString()}`, err));
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	setAgent(sessionId: string, agent: ISessionAgentRef | undefined): void {
		this._assertSessionAvailable(sessionId);
		const newSession = this._getNewSession(sessionId);
		if (newSession) {
			const published = getEffectiveAgents(this._lastSessionStates.get(sessionId)?.customizations);
			const agentUri = agent && URI.parse(agent.uri);
			// Callers pass either the picker's client-space URI or a published host-space URI from getCustomAgents().
			const sources = agentUri ? newSession.getClientCustomAgents().filter(source => {
				const resolved = this._resolvePublishedDraftAgent(newSession, source, published);
				return resolved
					? isEqual(URI.parse(resolved.uri), agentUri) || isEqual(this._toClientAgentUri(resolved), agentUri)
					: isEqual(URI.parse(source.uri), agentUri);
			}) : [];
			const previous = newSession.getSelectedAgent();
			const source = sources.length === 1 ? sources[0]
				: agent && previous && isEqual(URI.parse(agent.uri), URI.parse(previous.uri)) ? newSession.getSelectedAgentSource() : agent;
			transaction(tx => {
				newSession.setSelectedAgent(agent, source, tx);
				newSession.pendingAgentRestore.set(undefined, tx);
			});
			this._reconcileNewSessionAgent(newSession);
			// _sendNewSessionRequest forwards the reconciled selection in modeInstructions.
			return;
		}

		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (cached && rawId && connection) {
			const chatResource = this._activeChatResource(cached);
			const preference = agent && cached.getChatMode(chatResource)?.id !== agent.uri
				? this._getAgentModelPreference(sessionId, chatResource, agent.uri, cached.getChatModelId(chatResource))
				: undefined;
			if (preference) {
				if (preference.configuration) {
					void this.getAutomationModelConfiguration(sessionId)?.setModelConfiguration(preference.model.identifier, preference.configuration, false)
						.catch(error => this._logService.error(`[${this.id}] Failed to apply custom agent model configuration`, error));
				}
				cached.setChatModelId(chatResource, preference.model.identifier, ChatModelSource.Chosen);
			}
			cached.setChatAgent(chatResource, agent);
			this._updateChatSessionState(chatResource, cached.getChatModelId(chatResource), agent?.uri, { modelConfiguration: preference?.configuration }).catch(err => this._logService.error(`[${this.id}] Failed to update chat model state for ${chatResource.toString()}`, err));
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	getCustomAgents(sessionId: string): readonly AgentCustomization[] {
		const sessionState = this._lastSessionStates.get(sessionId);
		const stateAgents = getEffectiveAgents(sessionState?.customizations);
		const newSession = this._newSessions.get(sessionId);
		if (!newSession) {
			return stateAgents;
		}
		const clientAgents = newSession.getClientCustomAgents();
		if (clientAgents.length === 0) {
			return stateAgents;
		}
		const agentsByUri = new ResourceMap<AgentCustomization>(stateAgents.map(agent => [URI.parse(agent.uri), agent] as const));
		for (const agent of clientAgents) {
			if (!this._resolvePublishedDraftAgent(newSession, agent, stateAgents)) {
				agentsByUri.set(URI.parse(agent.uri), agent);
			}
		}
		return [...agentsByUri.values()].sort((a, b) => a.name.localeCompare(b.name) || a.uri.toString().localeCompare(b.uri.toString()));
	}

	isRestoringAgent(sessionId: string, reader?: IReader): boolean {
		return !!this._newSessions.get(sessionId)?.pendingAgentRestore.read(reader);
	}

	private _restoreRememberedAgent(draft: NewSession): void {
		const uri = draft.pendingAgentRestore.get();
		if (!uri) {
			return;
		}
		const { agents, toPickerUri } = getAgentHostAgentPickerState(draft.sessionId, this);
		const agent = resolveAgentHostAgent(agents, undefined, toPickerUri(uri));
		const state = this._lastSessionStates.get(draft.sessionId);
		const hasLoadingAgentCatalog = state?.customizations?.some(customization => {
			if (customization.type === CustomizationType.Plugin) {
				return isCustomizationEnabled(customization)
					&& (customization.load?.kind === CustomizationLoadStatus.Loading || (!customization.load && customization.children === undefined));
			}
			return customization.type === CustomizationType.Directory && customization.enabled && customization.children === undefined;
		});
		if (agent || (state && !hasLoadingAgentCatalog)) {
			this.setAgent(draft.sessionId, agent && { uri: agent.uri, name: agent.name });
		}
	}

	/** The client-space identity the picker and chat modes use for a published, host-authored agent. */
	private _toClientAgentUri(agent: AgentCustomization): URI {
		return this.mapAgentHostResource(URI.parse(agent.uri));
	}

	/** Whether a published plugin contains a client-space agent source, comparing in client space. */
	private _pluginContainsClientSource(connection: IAgentConnection, plugin: PluginCustomization, source: URI): boolean {
		const pluginUri = getAgentHostCustomizationUri(URI.parse(plugin.uri), connection, plugin);
		return !!pluginUri && isEqualOrParent(source, pluginUri);
	}

	private _resolvePublishedDraftAgent(newSession: NewSession, agent: ISessionAgentRef, published: readonly AgentCustomization[]): AgentCustomization | undefined {
		const uri = URI.parse(agent.uri);
		const exact = published.find(candidate => isEqual(URI.parse(candidate.uri), uri) || isEqual(this._toClientAgentUri(candidate), uri));
		if (exact) {
			return exact;
		}
		const source = newSession.getClientAgentSourceUri(uri);
		const matches = published.filter(candidate => {
			const sourceUri = readAgentCustomizationMeta(candidate)['vscode.sourceUri'];
			// The host derives the source from the published plugin URI, which is host-local for same-host plugins.
			return sourceUri !== undefined && isEqual(fromAgentHostFileUri(URI.parse(sourceUri), { fromAgentHost: resource => this.mapAgentHostResource(resource) }), source);
		});
		return matches.length === 1 ? matches[0] : undefined;
	}

	resolveCustomAgent(sessionId: string, uri: string): AgentCustomization | undefined {
		const published = getEffectiveAgents(this._lastSessionStates.get(sessionId)?.customizations);
		const newSession = this._newSessions.get(sessionId);
		const selected = newSession?.getSelectedAgent();
		return newSession
			? this._resolvePublishedDraftAgent(newSession,
				selected && isEqual(URI.parse(selected.uri), URI.parse(uri)) ? newSession.getSelectedAgentSource() ?? { uri, name: '' } : { uri, name: '' }, published)
			: published.find(agent => isEqual(URI.parse(agent.uri), URI.parse(uri)) || isEqual(this._toClientAgentUri(agent), URI.parse(uri)));
	}

	private _reconcileNewSessionAgent(newSession: NewSession): void {
		const selected = newSession.getSelectedAgent();
		if (!selected) {
			return;
		}
		const published = getEffectiveAgents(this._lastSessionStates.get(newSession.sessionId)?.customizations);
		const source = newSession.getSelectedAgentSource() ?? selected;
		const resolved = this._resolvePublishedDraftAgent(newSession, source, published);
		const resolvedUri = resolved ? this._toClientAgentUri(resolved) : undefined;
		if (resolved && resolvedUri && !isEqual(resolvedUri, URI.parse(selected.uri))) {
			newSession.setSelectedAgent({ uri: resolvedUri.toString(), name: resolved.name }, source);
		}
		if (!newSession.agentModelPreferenceApplied) {
			const preference = this._getAgentModelPreference(newSession.sessionId, newSession.session.resource, source.uri, newSession.getSelectedModelId());
			if (preference) {
				// Apply once per agent choice, so later picker choices remain authoritative.
				newSession.agentModelPreferenceApplied = true;
				if (preference.configuration) {
					void newSession.modelConfiguration.setModelConfiguration(preference.model.identifier, preference.configuration, false)
						.catch(error => this._logService.error(`[${this.id}] Failed to apply custom agent model configuration`, error));
				}
				newSession.setSelectedModelId(preference.model.identifier, ChatModelSource.Chosen);
			}
		}
	}

	private _getAgentModelPreference(sessionId: string, chatResource: URI, uri: string, currentModelId: string | undefined) {
		const agent = this.resolveCustomAgent(sessionId, uri) ?? this.getCustomAgents(sessionId).find(agent => agent.uri === uri);
		if (!agent) {
			return undefined;
		}
		const meta = readAgentCustomizationMeta(agent);
		const preferences = meta['vscode.models'] ?? (agent.model ? [agent.model] : undefined);
		const effort = meta['vscode.reasoningEffort'];
		if (!preferences?.length && !effort) {
			return undefined;
		}
		const resourceScheme = this._resolveSessionResourceScheme(sessionId, chatResource);
		const models = resourceScheme ? this._getModelsSnapshotForTarget(resourceScheme, currentModelId).models : [];
		const model = preferences?.length ? resolveAgentModelPreference(preferences, models) : models.find(model => model.identifier === currentModelId);
		if (!model) {
			if (models.length > 0) {
				this._logService.warn(`[${this.id}] Custom agent model preference is not available`);
			}
			return undefined;
		}
		return { model, configuration: resolveAgentReasoningEffort(effort, model.metadata) };
	}

	getCustomizations(sessionId: string): Customization[] {
		const sessionState = this._lastSessionStates.get(sessionId);
		return sessionState?.customizations ?? [];
	}

	observeCustomizationSnapshot(sessionId: string): IObservable<boolean | undefined> {
		const backendSession = this.getBackendSessionResource(sessionId);
		const subscription = backendSession && this.connection?.getSubscriptionUnmanaged(StateComponents.Session, backendSession);
		const onDidError = subscription?.onDidError;
		const failed = onDidError && observableFromEvent(this, onDidError, () => subscription.value instanceof Error);
		return derived(this, reader => {
			this._backendSessionsChanged.read(reader);
			this._connectionChanged.read(reader);
			if (this._lastSessionStates.has(sessionId)) {
				return true;
			}
			return !this.connection || (failed ? failed.read(reader) : subscription?.value instanceof Error) ? false : undefined;
		});
	}

	getWorkingDirectory(sessionId: string, reader?: IReader): string | undefined {
		this._backendSessionsChanged.read(reader);
		const sessionState = this._lastSessionStates.get(sessionId);
		return sessionState?.workingDirectories?.[0];
	}

	getBackendChatResource(chatResource: URI): URI | undefined {
		// The client resource is `<scheme>:/<rawId>[#chatId]`; drop the fragment to
		// recover the session resource, whose `sessionId` keys `_lastSessionStates`.
		const sessionResource = chatResource.with({ fragment: '' });
		const sessionId = toSessionId(this.id, sessionResource);
		const state = this._lastSessionStates.get(sessionId);
		if (!state) {
			const key = this._sessionKeyFromChatId(sessionId);
			return key ? this._sessionCache.get(key)?.getBackendChatResource(chatResource) : undefined;
		}
		// Look up the authoritative host-supplied backend chat URI rather than
		// constructing one: a peer chat's client fragment is exactly the chatId of
		// its `ChatSummary.resource` (see `_createAdditionalChat`); the default
		// chat (no fragment) is the advertised default chat — mirroring `_applyChatCatalog`.
		const backendResource = getSessionChatResource(state, chatResource.fragment || DEFAULT_CHAT_ID, state.defaultChat);
		if (!backendResource) {
			return undefined;
		}
		// The resource is host-supplied and only parsed here to hand back a URI;
		// a malformed one must not break the drag gesture that asks for it.
		try {
			return URI.parse(backendResource.toString());
		} catch {
			return undefined;
		}
	}

	getSessionContextReference(chatResource: URI): string | undefined {
		const backendResource = this.getBackendChatResource(chatResource);
		const owner = this._getBackendSessionUri(toSessionId(this.id, chatResource.with({ fragment: '' })));
		return backendResource && owner ? buildOpenSessionLinkForChat(owner, backendResource, this._backendDefaultChat(owner, undefined), undefined) : undefined;
	}

	protected getAutomationConversation(session: URI, chat: URI): { readonly sessionResource: URI; readonly chatResource: URI } | undefined {
		const cached = this._sessionCache.get(session.toString());
		const target = cached?.chats.get().find(candidate => isEqual(cached.getBackendChatResource(candidate.resource), chat));
		return cached && target ? { sessionResource: cached.resource, chatResource: target.resource } : undefined;
	}

	getWorkingDirectories(sessionId: string): readonly string[] {
		const sessionState = this._lastSessionStates.get(sessionId);
		return sessionState?.workingDirectories ?? [];
	}

	getMcpServers(sessionId: string): readonly IAgentHostMcpServer[] {
		const sessionState = this._lastSessionStates.get(sessionId);
		if (!sessionState) {
			return [];
		}
		const sessionUri = this._getBackendSessionUri(sessionId);
		if (!sessionUri) {
			return [];
		}
		return (sessionState.customizations ?? [])
			.flatMap(customization => customization.type === CustomizationType.McpServer
				? [{ server: customization, plugin: undefined }]
				: customization.children
					? customization.children.filter(child => child.type === CustomizationType.McpServer).map(server => ({
						server,
						plugin: customization.type === CustomizationType.Plugin ? customization : undefined,
					}))
					: [])
			.map(({ server, plugin }): IAgentHostMcpServer => ({
				id: `${sessionUri.authority}/${server.id}`,
				name: server.name,
				enabled: isCustomizationEnabled(server) && (!plugin || isCustomizationEnabled(plugin)),
				skillBundle: server.children?.length && isCustomizationEnabled(server) && (!plugin || isCustomizationEnabled(plugin))
					? { id: server.id, count: server.children.length } : undefined,
				enablement: server.enablement,
				disabledReason: getCustomizationDisabledReason(server, plugin),
				status: server.state.kind,
				state: server.state,
				setEnabled: async enabled => {
					this._assertSessionAvailable(sessionId);
					await setSessionMcpServerEnabled(this.connection, sessionUri, server, enabled);
				},
				start: async () => {
					this._assertSessionAvailable(sessionId);
					const connection = this.connection;
					if (!connection) {
						return;
					}
					connection.dispatch(sessionUri.toString(), {
						type: ActionType.SessionMcpServerStartRequested,
						id: server.id,
					});
				},
				stop: async () => {
					this._assertSessionAvailable(sessionId);
					const connection = this.connection;
					if (!connection) {
						return;
					}
					connection.dispatch(sessionUri.toString(), {
						type: ActionType.SessionMcpServerStopRequested,
						id: server.id,
					});
				},
				...(server.state.kind === McpServerStatus.Starting && server.state.blocking ? {
					background: async () => {
						this._assertSessionAvailable(sessionId);
						const connection = this.connection;
						if (!connection) {
							return;
						}
						connection.dispatch(sessionUri.toString(), {
							type: ActionType.SessionMcpServerBackgroundRequested,
							id: server.id,
						});
					},
				} : {}),
			}));
	}

	setCustomizationEnablement(sessionId: string, customizationId: string, enablement: readonly CustomizationEnablement[]): void {
		this._assertSessionAvailable(sessionId);
		const sessionUri = this._getBackendSessionUri(sessionId);
		const connection = this.connection;
		if (!sessionUri || !connection) {
			return;
		}
		connection.dispatch(sessionUri.toString(), {
			type: ActionType.SessionCustomizationToggled,
			id: customizationId,
			enablement: enablement.map(entry => entry.kind === CustomizationEnablementKind.Workspace
				? { ...entry, uri: connection.resourceUris.toAgentHost(URI.parse(entry.uri)).toString() }
				: entry),
		});
	}

	getAgentConnection(): IAgentConnection | undefined {
		return this.connection;
	}

	async handleMcpRequest(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		const connection = this.connection;
		if (!connection) {
			throw new Error('Cannot send an MCP request without an agent host connection.');
		}
		return connection.handleMcpRequest(channel, method, params);
	}

	getFeedbackAnnotationsChannel(sessionId: string): { readonly connection: IAgentConnection; readonly annotationsUri: URI } | undefined {
		const connection = this.connection;
		if (!connection) {
			return undefined;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!cached || !rawId || this._isAgentDisabledByPolicy(cached.agentProvider)) {
			return undefined;
		}
		const root = connection.rootState.value;
		const resource = getSessionAnnotationsResource(cached, cached.backendUri.toString(), connection.initializeResult.get(), root instanceof Error ? undefined : root);
		if (resource === undefined) {
			return undefined;
		}
		const annotationsUri = URI.parse(resource);
		return { connection, annotationsUri };
	}

	// -- Session actions ------------------------------------------------------

	async archiveSession(sessionId: string): Promise<void> {
		if (this._setPendingNewSessionArchived(sessionId, true)) {
			return;
		}
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!cached || !rawId || !connection) {
			throw new Error(localize('sessionArchiveUnavailable', "Connect to this session's host to mark it as done."));
		}
		const subscription = connection.getSubscription(StateComponents.Session, cached.backendUri, 'archiveSession');
		// Show the session as archived right away: confirmation first needs the
		// session's full state from the host, which takes long for long sessions.
		// Callers such as worktree cleanup still wait for the confirmation below.
		const pending = this._beginPendingSessionArchive(rawId, sessionId, cached);
		try {
			const result = await connection.dispatchConfirmed(cached.backendUri.toString(), subscription.object, { type: ActionType.SessionIsArchivedChanged, isArchived: true }, CancellationToken.None);
			if (result.rejectionReason) {
				throw new Error(result.rejectionReason);
			}
			pending.hostArchived = true;
		} finally {
			subscription.dispose();
			this._endPendingSessionArchive(rawId, sessionId, pending);
		}
	}

	private _beginPendingSessionArchive(rawId: string, sessionId: string, cached: AgentHostSessionAdapter): IPendingSessionArchive {
		let pending = this._pendingSessionArchives.get(rawId);
		if (!pending) {
			pending = { count: 0, hostArchived: cached.isArchived.get() };
			this._pendingSessionArchives.set(rawId, pending);
		}
		pending.count++;
		transaction(tx => {
			cached.isArchived.set(true, tx);
			cached.archivePending.set(true, tx);
		});
		this._fireSessionArchiveChange(sessionId, cached);
		return pending;
	}

	/**
	 * Settles the session once none of its archives awaits confirmation: archived when one was confirmed, otherwise on the
	 * state its host last reported. Change events let consumers that wait for a confirmed archive act on it.
	 */
	private _endPendingSessionArchive(rawId: string, sessionId: string, pending: IPendingSessionArchive): void {
		pending.count--;
		// An explicit archive state, such as Restore while the archive was pending, already ended it.
		if (pending.count > 0 || this._pendingSessionArchives.get(rawId) !== pending) {
			return;
		}
		this._pendingSessionArchives.delete(rawId);
		const cached = this._sessionCache.get(rawId);
		if (!cached) {
			return;
		}
		transaction(tx => {
			cached.isArchived.set(pending.hostArchived, tx);
			cached.archivePending.set(false, tx);
		});
		this._fireSessionArchiveChange(sessionId, cached);
	}

	async archiveSessions(sessionIds: readonly string[]): Promise<readonly PromiseSettledResult<void>[]> {
		this._archiveSessionBatches++;
		try {
			return await Promise.allSettled(sessionIds.map(sessionId => this._archiveSessionLimiter.queue(() => this.archiveSession(sessionId))));
		} finally {
			this._archiveSessionBatches--;
			this._flushArchiveSessionChanges();
		}
	}

	private _flushArchiveSessionChanges(): void {
		this._archiveSessionChangeScheduler.cancel();
		const changed = [...this._pendingArchiveSessionChanges.values()];
		this._pendingArchiveSessionChanges.clear();
		if (changed.length > 0) {
			this._onDidChangeSessions.fire({ added: [], removed: [], changed });
		}
	}

	async importSession(sessionId: string): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!cached || !connection?.importSession || !supportsAgentHostSessionImport(connection.initializeResult.get())) {
			throw new Error(localize('importSessionUnavailable', "Importing is unavailable for this session."));
		}
		if (cached.isExternal.get()) {
			await connection.importSession(cached.backendUri);
		}
	}

	canMoveSessionUnder(sessionId: string): boolean {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		// `vscode.movable` is published only for sessions the host has loaded and can't say "not movable", so it isn't
		// consulted: any single-chat, unarchived session is offered, and the host restores it and refuses at move time.
		// Subagent chats don't count: the host moves them with the default chat that started them.
		return !!cached && !!connection && supportsAgentHostSessionMove(connection.initializeResult.get())
			&& !cached.isArchived.get() && cached.chats.get().filter(chat => chat.origin?.kind !== ChatOriginKind.Tool).length === 1;
	}

	async moveSessionUnder(sessionId: string, destinationSessionId: string, after: URI | undefined): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const source = this._sessionCache.get(this._sessionKeyFromChatId(sessionId) ?? '');
		const destination = this._sessionCache.get(this._sessionKeyFromChatId(destinationSessionId) ?? '');
		const connection = this.connection;
		if (!source || !destination || !connection || !this.canMoveSessionUnder(sessionId)) {
			throw new SessionMoveRefusedError(localize('moveSessionUnavailable', "This session can't be moved."));
		}
		const backendAfter = after === undefined ? undefined : destination.getBackendChatResource(after);
		if (after !== undefined && !backendAfter) {
			throw new SessionMoveRefusedError(localize('moveSessionAnchorNotFound', "The chat to place the session after could not be found."));
		}
		// The chat's views follow it to the destination once both catalogs reflect the move (onDidMoveChat).
		try {
			await connection.moveSession(source.backendUri, destination.backendUri, backendAfter);
		} catch (error) {
			throw toChatMoveError(error, { chatSharesFolder: false });
		}
	}

	canMoveChat(sessionId: string, chatUri: URI): boolean {
		const cached = this._sessionCache.get(this._sessionKeyFromChatId(sessionId) ?? '');
		return !!cached && !!this.connection && cached.isChatMovable(chatUri);
	}

	async moveChat(sessionId: string, chatUri: URI, destination: ISessionChatMoveDestination): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const source = this._sessionCache.get(this._sessionKeyFromChatId(sessionId) ?? '');
		const connection = this.connection;
		const backendChat = source?.getBackendChatResource(chatUri);
		if (!source || !backendChat || !connection || !source.isChatMovable(chatUri)) {
			throw new SessionMoveRefusedError(localize('moveChatUnavailable', "This chat can't be moved."));
		}
		let backendDestination: AgentChatMoveDestination;
		if (destination.kind === 'session') {
			const target = this._sessionCache.get(this._sessionKeyFromChatId(destination.sessionId) ?? '');
			if (!target) {
				throw new SessionMoveRefusedError(localize('moveChatDestinationNotFound', "The destination session is not available."));
			}
			const backendAfter = destination.after === undefined ? undefined : target.getBackendChatResource(destination.after);
			if (destination.after !== undefined && !backendAfter) {
				throw new SessionMoveRefusedError(localize('moveChatAnchorNotFound', "The chat to place the moved chat after could not be found."));
			}
			backendDestination = { kind: 'session', session: target.backendUri, after: backendAfter };
		} else {
			backendDestination = { kind: 'newSession' };
		}
		// The chat's views follow it to its new session once both catalogs reflect the move (onDidMoveChat).
		try {
			await connection.moveChat(backendChat, backendDestination);
		} catch (error) {
			throw toChatMoveError(error, {
				chatSharesFolder: source.chatSharesScratchFolder(chatUri),
				toNewSession: backendDestination.kind === 'newSession',
			});
		}
	}

	async listCanvases(sessionId: string, chatResource: URI): Promise<SessionCanvasDefinitionSnapshot> {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		const backendChat = this.getBackendChatResource(chatResource);
		if (!cached || !backendChat || !connection?.listSessionCanvases) {
			return undefined;
		}
		const canvases = await connection.listSessionCanvases(cached.backendUri, backendChat);
		return canvases?.map(canvas => this._toSessionCanvasDefinition(canvas));
	}

	async openCanvas(sessionId: string, chatResource: URI, canvas: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>, instanceId: string, options?: ICanvasOpenOptions): Promise<void> {
		const target = this._getCanvasChatTarget(sessionId, chatResource);
		const connection = this.connection;
		if (!connection?.openSessionCanvas) {
			throw new Error(localize('openCanvasUnavailable', "Opening canvases is unavailable for this session."));
		}
		await openCanvasWithExtensionConsent(this._dialogService, answer => connection.openSessionCanvas!(target.session, {
			canvasId: canvas.canvasId,
			extensionId: canvas.extensionId,
			instanceId,
		}, target.chat, answer), options);
	}

	createCanvasDraft(): ISessionsProviderCanvasDraft {
		const connection = this.connection;
		const sessionType = derived(this, reader => this.sessionTypes.find(type => this._adapterOptions(type.id).supportsCanvasPresentation?.(type.id, connection, reader) === true)).get();
		if (!connection?.openSessionCanvas || !connection.listSessionCanvases || !sessionType) {
			throw new Error(localize('canvasDraftUnavailable', "Canvases are unavailable on this agent host."));
		}
		const closed = () => new Error(localize('canvasDraftDisposed', "The new session closed before its canvas opened."));
		const draft = this.createQuickChat(sessionType.id);
		const newSession = this._getNewSession(draft.sessionId);
		if (!newSession) {
			throw closed();
		}
		let state: 'draft' | 'opening' | 'settled' = 'draft';
		const discard = () => {
			if (state !== 'settled') {
				state = 'settled';
				this.deleteNewSession(draft.sessionId);
			}
		};
		const backendChat = (async () => {
			await newSession.waitForConfigurationReady(() => this._refreshNewSessionConfig(newSession, { strict: true }));
			await newSession.waitForEagerCreate();
			if (!newSession.hasBackendSession) {
				throw new Error(localize('canvasDraftNotStarted', "The agent host could not start a session for the canvas."));
			}
			const chat = await waitForState(derived(this, reader => {
				this._backendSessionsChanged.read(reader);
				return this._lastSessionStates.get(newSession.sessionId)?.defaultChat;
			}), defaultChat => defaultChat !== undefined, undefined, newSession.cancellationToken);
			return URI.parse(chat);
		})();
		// The host launches the draft's runtime to list its canvases once its extensions settle, without starting the draft.
		const canvases = backendChat.then(async chat => (await connection.listSessionCanvases!(newSession.backendUri, chat))?.map(canvas => this._toSessionCanvasDefinition(canvas)));
		backendChat.catch(() => { /* surfaced through `canvases` or `open` */ });
		canvases.catch(() => { /* surfaced to whoever reads the canvases */ });
		return {
			sessionId: draft.sessionId,
			canvases,
			open: async (canvas, instanceId) => {
				if (state !== 'draft') {
					throw closed();
				}
				state = 'opening';
				try {
					const chat = await backendChat;
					// Opening the canvas starts the session on the host, which then announces it as a first send would.
					await openCanvasWithExtensionConsent(this._dialogService, answer => connection.openSessionCanvas!(newSession.backendUri, {
						canvasId: canvas.canvasId,
						extensionId: canvas.extensionId,
						instanceId,
					}, chat, answer));
				} catch (error) {
					state = 'draft';
					discard();
					throw error;
				}
				state = 'settled';
				const title = canvas.displayName || canvas.canvasId;
				newSession.setTitle(title);
				return this._graduateNewSession(newSession, draft.resource, title);
			},
			dispose: () => {
				if (state === 'draft') {
					discard();
				}
			},
		};
	}

	async closeCanvas(sessionId: string, chatResource: URI, canvas: ISessionCanvas): Promise<void> {
		const target = this._getCanvasChatTarget(sessionId, chatResource);
		const connection = this.connection;
		if (!connection?.closeSessionCanvas) {
			throw new Error(localize('closeCanvasUnavailable', "Closing canvases is unavailable for this session."));
		}
		await connection.closeSessionCanvas(target.session, { resource: canvas.resource }, target.chat);
	}

	observeCanvas(sessionId: string, chatResource: URI, canvasResource: URI): IReference<IObservable<ISessionCanvas | undefined>> {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!cached || !this.getBackendChatResource(chatResource)) {
			return { object: constObservable(undefined), dispose: () => { } };
		}
		return cached.observeCanvas(canvasResource);
	}

	observeChatCanvases(sessionId: string, chatResource: URI): IReference<IObservable<readonly ISessionCanvas[] | undefined>> | undefined {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const backendChat = this.getBackendChatResource(chatResource);
		if (!rawId || !cached || !backendChat) {
			return undefined;
		}
		const canvases = cached.observeChatCanvases(backendChat);
		const contribution = this._contributeActiveClient(rawId, cached);
		return {
			object: canvases.object,
			dispose: () => {
				contribution.dispose();
				canvases.dispose();
			},
		};
	}

	/** Resolves the host-supplied backend session and chat that a canvas operation addresses. */
	private _getCanvasChatTarget(sessionId: string, chatResource: URI): { readonly session: URI; readonly chat: URI } {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const backendChat = this.getBackendChatResource(chatResource);
		if (!cached || !backendChat) {
			throw new Error(localize('canvasChatNotFound', "The chat could not be found."));
		}
		return { session: cached.backendUri, chat: backendChat };
	}

	private _toSessionCanvasDefinition(canvas: IAgentCanvasInfo): ISessionCanvasDefinition {
		return {
			canvasId: canvas.canvasId,
			extensionId: canvas.extensionId,
			extensionSource: canvas.extensionSource,
			...(canvas.extensionName ? { extensionName: canvas.extensionName } : {}),
			displayName: canvas.displayName,
			description: canvas.description,
			...(canvas.icon ? { icon: canvas.icon } : {}),
			requiresInput: canvas.requiresInput,
		};
	}

	async getSessionWorktreeDiskUsage(sessionId: string, token = CancellationToken.None): Promise<number | undefined> {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const session = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!session || !connection?.measureWorktreeDiskUsage || !supportsAgentHostWorktreeDiskUsage(connection.initializeResult.get())) {
			return undefined;
		}
		const worktrees = new Map<string, URI>();
		for (const folder of session.workspace.get()?.folders ?? []) {
			const worktreeUri = folder.gitRepository?.workTreeUri;
			if (worktreeUri) {
				worktrees.set(worktreeUri.toString(), worktreeUri);
			}
		}
		if (worktrees.size === 0) {
			return undefined;
		}
		const sizes: (number | undefined)[] = [];
		for (const worktreeUri of worktrees.values()) {
			sizes.push(await connection.measureWorktreeDiskUsage(worktreeUri, token, session.backendUri));
		}
		// A supported host returns undefined for a root that no longer exists.
		return sizes.reduce<number>((total, size) => total + (size ?? 0), 0);
	}

	async sessionWorktreeExists(sessionId: string, token = CancellationToken.None): Promise<boolean | undefined> {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const session = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!session || !connection) {
			return undefined;
		}
		const worktrees = new ResourceSet();
		for (const folder of session.workspace.get()?.folders ?? []) {
			if (folder.gitRepository?.workTreeUri) {
				worktrees.add(folder.gitRepository.workTreeUri);
			}
		}
		if (worktrees.size === 0) {
			return undefined;
		}
		for (const worktree of worktrees) {
			try {
				await raceCancellationError(connection.resourceResolve({ channel: 'ahp-root://', uri: connection.resourceUris.toAgentHost(worktree).toString(), followSymlinks: false }), token);
				return true;
			} catch (error) {
				if (!(error instanceof ProtocolError) || error.code !== AhpErrorCodes.NotFound) {
					throw error;
				}
			}
		}
		return false;
	}

	async unarchiveSession(sessionId: string): Promise<void> {
		if (this._setPendingNewSessionArchived(sessionId, false)) {
			return;
		}
		this._setSessionArchived(sessionId, false);
	}

	/** Mirrors the change on a sent new session's draft. Returns `true` while the host hasn't announced the session, so the commit applies it. */
	protected _setPendingNewSessionArchived(sessionId: string, isArchived: boolean): boolean {
		const newSession = this._getNewSession(sessionId);
		if (!newSession || newSession.session.status.get() === SessionStatus.Untitled) {
			return false;
		}
		newSession.setArchived(isArchived);
		this._onDidChangeSessions.fire({ added: [], removed: [], changed: [newSession.session] });
		return !this._hasSession(sessionId);
	}

	get supportsWorktreeCleanup(): boolean {
		const connection = this.connection;
		return !!connection?.prepareSessionWorktreeCleanup && !!connection.sessionWorktreeCleanup
			&& connection.connectionAvailable?.get() !== false
			&& supportsPrepareSessionWorktreeCleanup(connection.initializeResult.get())
			&& supportsAgentHostWorktreeCleanup(connection.initializeResult.get());
	}

	get supportsManagedWorktreeCleanup(): boolean {
		const connection = this.connection;
		return !!connection?.listManagedWorktrees && !!connection.cleanupManagedWorktree
			&& connection.connectionAvailable?.get() !== false
			&& supportsAgentHostManagedWorktrees(connection.initializeResult.get());
	}

	get supportsForceWorktreeCleanup(): boolean {
		return supportsForceWorktreeCleanup(this.connection?.initializeResult.get());
	}

	get supportsPullRequestCheckout(): boolean {
		return supportsAgentHostPullRequestCheckout(this.connection?.initializeResult.get());
	}

	get supportsCreateBranch(): boolean {
		return supportsAgentHostCreateBranch(this.connection?.initializeResult.get());
	}

	async prepareSessionWorktreeCleanup(sessionId: string): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const session = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!session || !connection?.prepareSessionWorktreeCleanup) {
			throw new Error(localize('worktreeCleanupPreparationUnavailable', "Connect to an updated session host to prepare worktree cleanup."));
		}
		await connection.prepareSessionWorktreeCleanup(session.backendUri);
	}

	async sessionWorktreeCleanup(sessionId: string, retry: boolean, force?: boolean) {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const session = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (retry && (!session || !connection?.sessionWorktreeCleanup)) {
			throw new Error(localize('worktreeCleanupUnavailable', "Connect to this session's host to retry worktree cleanup."));
		}
		return session && connection?.sessionWorktreeCleanup?.(session.backendUri, retry, force);
	}

	async listManagedWorktrees(knownRepositories: readonly URI[] = []): Promise<IAgentHostManagedWorktree[]> {
		const connection = this.connection;
		if (!connection?.listManagedWorktrees) {
			return [];
		}
		const workspaces = [
			...this.getAllSessions().flatMap(session => session.workspace.get() ?? []),
			...this.recentWorkspacesService.getRecentWorkspaces().filter(recent => recent.providerId === this.id).map(recent => recent.workspace),
		];
		const repositories = new ResourceSet([
			...knownRepositories,
			...workspaces.flatMap(workspace => workspace.folders.flatMap(folder => folder.gitRepository ? [folder.gitRepository.uri] : [])),
		].map(repository => connection.resourceUris.toAgentHost(repository)).filter(repository => repository.scheme === Schemas.file));
		const worktrees = await connection.listManagedWorktrees([...repositories]);
		return worktrees.map(worktree => ({
			...worktree,
			repository: connection.resourceUris.fromAgentHost(URI.parse(worktree.repository)).toString(),
			worktree: connection.resourceUris.fromAgentHost(URI.parse(worktree.worktree)).toString(),
		}));
	}

	async cleanupManagedWorktree(worktree: IAgentHostManagedWorktree, force?: boolean): Promise<void> {
		const connection = this.connection;
		if (!connection?.cleanupManagedWorktree) {
			throw new Error(localize('managedWorktreeCleanupUnavailable', "Connect to this worktree's host to clean it up."));
		}
		await connection.cleanupManagedWorktree(connection.resourceUris.toAgentHost(URI.parse(worktree.repository)), connection.resourceUris.toAgentHost(URI.parse(worktree.worktree)), worktree.branch, force);
	}

	async managedWorktreeExists(worktree: IAgentHostManagedWorktree): Promise<boolean | undefined> {
		const connection = this.connection;
		if (!connection) {
			return undefined;
		}
		try {
			await connection.resourceResolve({ channel: 'ahp-root://', uri: connection.resourceUris.toAgentHost(URI.parse(worktree.worktree)).toString(), followSymlinks: false });
			return true;
		} catch (error) {
			if (error instanceof ProtocolError && error.code === AhpErrorCodes.NotFound) {
				return false;
			}
			throw error;
		}
	}

	async archiveChat(sessionId: string, chatResource: URI): Promise<void> {
		await this._setChatArchived(sessionId, chatResource, true);
	}

	async unarchiveChat(sessionId: string, chatResource: URI): Promise<void> {
		await this._setChatArchived(sessionId, chatResource, false);
	}

	private async _setChatArchived(sessionId: string, chatResource: URI, archived: boolean): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const chatId = chatResource.fragment;
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		const initializeResult = connection?.initializeResult.get();
		if (!chatId || !cached || !connection || !initializeResult || !isActionKnownToVersion({ type: ActionType.ChatIsArchivedChanged, isArchived: archived }, initializeResult.protocolVersion)) {
			throw new Error(localize('chatArchiveUnavailable', "Archiving this chat is unavailable."));
		}
		if (!cached.chats.get().some(chat => chat.resource.fragment === chatId)) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		const backendChatResource = this.getBackendChatResource(chatResource);
		if (!backendChatResource) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		this._keepSessionStateAlive(cached.sessionId);
		connection.dispatch(backendChatResource.toString(), { type: ActionType.ChatIsArchivedChanged, isArchived: archived });
	}

	/**
	 * Flips a session's archived state locally and dispatches the owning action
	 * so the host persists it and fans it out to other windows.
	 *
	 * Skips the local flip when disconnected: showing a session as archived when
	 * the change can never be recorded is worse than appearing not to archive.
	 */
	protected _setSessionArchived(sessionId: string, isArchived: boolean): boolean {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!cached || !rawId || !connection) {
			return false;
		}
		this._setSessionArchivedLocally(sessionId, isArchived);
		connection.dispatch(cached.backendUri.toString(), { type: ActionType.SessionIsArchivedChanged as const, isArchived });
		return true;
	}

	protected _setSessionArchivedLocally(sessionId: string, isArchived: boolean): boolean {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!cached || !rawId) {
			return false;
		}
		// An explicit state replaces a pending archive's, which settles without changing it.
		const endsPendingArchive = this._pendingSessionArchives.delete(rawId);
		transaction(tx => {
			cached.isArchived.set(isArchived, tx);
			if (endsPendingArchive) {
				cached.archivePending.set(false, tx);
			}
		});
		this._fireSessionArchiveChange(sessionId, cached);
		return true;
	}

	private _fireSessionArchiveChange(sessionId: string, cached: AgentHostSessionAdapter): void {
		if (this._archiveSessionBatches > 0) {
			this._pendingArchiveSessionChanges.set(sessionId, cached);
			if (!this._archiveSessionChangeScheduler.isScheduled()) {
				this._archiveSessionChangeScheduler.schedule();
			}
		} else {
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	async setSessionReadState(sessionId: string, isRead: boolean): Promise<void> {
		if (this._isSessionDisabledByPolicy(sessionId)) {
			return;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (cached && rawId) {
			if (!cached.supportsChatReadState()) {
				this._setLegacySessionReadState(cached, isRead);
				return;
			}
			if (isRead) {
				for (const chat of cached.getUnreadAggregateChats()) {
					await this.setChatReadState(sessionId, chat.resource, true);
				}
			}
			const effectiveIsRead = isRead && !cached.hasUnreadChat();
			const sessionChanged = cached.isRead.get() !== effectiveIsRead;
			if (!sessionChanged) {
				return;
			}
			cached.isRead.set(effectiveIsRead, undefined);
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
			const connection = this.connection;
			if (connection) {
				const sessionUri = cached.backendUri;
				const action = { type: ActionType.SessionIsReadChanged as const, isRead: effectiveIsRead };
				connection.dispatch(sessionUri.toString(), action);
			}
		}
	}

	async setSessionsReadState(sessionIds: readonly string[], isRead: boolean): Promise<void> {
		// Publish one merged change for the batch: listeners such as the sessions
		// list rebuild on every change, so one change per session is quadratic.
		this._onDidChangeSessions.pause();
		try {
			await Promise.all(sessionIds.map(sessionId => this.setSessionReadState(sessionId, isRead)));
		} finally {
			this._onDidChangeSessions.resume();
		}
	}

	async setChatReadState(sessionId: string, chatResource: URI, isRead: boolean): Promise<boolean> {
		if (this._isSessionDisabledByPolicy(sessionId)) {
			return false;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		const initializeResult = connection?.initializeResult.get();
		const action = { type: ActionType.ChatIsReadChanged as const, isRead };
		if (!cached || !connection || !initializeResult) {
			return false;
		}
		const backendChatResource = this.getBackendChatResource(chatResource);
		if (!backendChatResource) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		if (!isActionKnownToVersion(action, initializeResult.protocolVersion)) {
			const chatChanged = cached.chats.get().some(chat => isEqual(chat.resource, chatResource) && chat.isRead.get() !== isRead);
			if (!cached.setChatRead(chatResource, isRead)) {
				throw new Error(localize('chatNotFound', "The chat could not be found."));
			}
			if (chatChanged) {
				this._cacheDirty = true;
				this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
			}
			this._setLegacySessionReadState(cached, isRead);
			return true;
		}
		if (!cached.setChatRead(chatResource, isRead)) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		this._cacheDirty = true;
		this._keepSessionStateAlive(cached.sessionId);
		connection.dispatch(backendChatResource.toString(), action);
		return true;
	}

	async setChatReadStates(sessionId: string, chatResources: readonly URI[], isRead: boolean): Promise<void> {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		const initializeResult = connection?.initializeResult.get();
		const action = { type: ActionType.ChatIsReadChanged as const, isRead };
		if (!cached || !connection || !initializeResult || chatResources.length === 0) {
			return;
		}
		if (!isActionKnownToVersion(action, initializeResult.protocolVersion)) {
			await Promise.all(chatResources.map(chatResource => this.setChatReadState(sessionId, chatResource, isRead)));
			return;
		}
		const targets = chatResources.map(chatResource => {
			if (!cached.chats.get().some(chat => isEqual(chat.resource, chatResource))) {
				throw new Error(localize('chatNotFound', "The chat could not be found."));
			}
			const backendChatResource = this.getBackendChatResource(chatResource);
			if (!backendChatResource) {
				throw new Error(localize('chatNotFound', "The chat could not be found."));
			}
			return { chatResource, backendChatResource };
		});
		transaction(tx => {
			for (const { chatResource } of targets) {
				cached.setChatRead(chatResource, isRead, tx);
			}
		});
		this._cacheDirty = true;
		this._keepSessionStateAlive(cached.sessionId);
		for (const { backendChatResource } of targets) {
			connection.dispatch(backendChatResource.toString(), action);
		}
	}

	private _setLegacySessionReadState(cached: AgentHostSessionAdapter, isRead: boolean): void {
		if (cached.setLegacySessionReadState(isRead)) {
			this._cacheDirty = true;
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
		const connection = this.connection;
		if (connection) {
			connection.dispatch(cached.backendUri.toString(), { type: ActionType.SessionIsReadChanged as const, isRead });
		}
	}

	async deleteSession(sessionId: string): Promise<void> {
		await this.deleteSessions([sessionId]);
	}

	async deleteSessions(sessionIds: readonly string[]): Promise<void> {
		const connection = this.connection;
		if (!connection) {
			return;
		}
		const targets: { rawId: string; cached: AgentHostSessionAdapter }[] = [];
		for (const sessionId of sessionIds) {
			this._assertSessionAvailable(sessionId);
			const rawId = this._sessionKeyFromChatId(sessionId);
			const cached = rawId ? this._sessionCache.get(rawId) : undefined;
			if (cached && rawId) {
				targets.push({ rawId, cached });
			}
		}
		if (targets.length === 0) {
			return;
		}
		const removed: AgentHostSessionAdapter[] = [];
		try {
			for (const { rawId, cached } of targets) {
				await connection.disposeSession(cached.backendUri);
				const removedSession = this._removeCachedSession(rawId, cached);
				if (removedSession) {
					removed.push(removedSession);
				}
			}
		} finally {
			if (removed.length > 0) {
				this._onDidChangeSessions.fire({ added: [], removed, changed: [] });
				for (const cached of removed) {
					cached.dispose();
				}
			}
		}
	}

	/** Whether a chat's folder is `folder`, by the folder it opened or the working directory it works in. */
	private _isChatFolder(candidate: ISessionFolder, folder: URI): boolean {
		return isEqual(candidate.workingDirectory, folder) || isEqual(candidate.root, folder);
	}

	/** The folders a chat works in: its own, or else its session's. */
	private _chatFolders(chat: IChat, session: ISession): readonly ISessionFolder[] {
		return (chat.workspace.get() ?? session.workspace.get())?.folders ?? [];
	}

	async addChatFolder(sessionId: string, chatUri: URI, folder: URI): Promise<void> {
		const target = this._resolveChatFolderTarget(sessionId, chatUri);
		const { cached, connection, chat } = target;
		if (this._chatFolders(chat, cached).some(candidate => this._isChatFolder(candidate, folder))) {
			return;
		}
		const inSession = !!cached.workspace.get()?.folders.some(candidate => this._isChatFolder(candidate, folder));
		const directory = connection.resourceUris.toAgentHost(folder).toString();
		// The session holds every folder its chats work in; the host gives this one to the chat only
		await this._dispatchChatFolderAction(target, ActionType.SessionWorkingDirectorySet, directory);
		try {
			await this._dispatchChatFolderAction(target, ActionType.ChatWorkingDirectorySet, directory);
		} catch (error) {
			// Undo the session's half, unless the session had the folder before
			if (!inSession) {
				await this._removeUnusedSessionFolder(target, folder, directory, 'Rolling back the session folder');
			}
			throw error;
		}
	}

	async removeChatFolder(sessionId: string, chatUri: URI, folder: URI): Promise<void> {
		const target = this._resolveChatFolderTarget(sessionId, chatUri);
		const { cached, connection, chat } = target;
		const folders = this._chatFolders(chat, cached);
		const index = folders.findIndex(candidate => this._isChatFolder(candidate, folder));
		if (isDefaultFolderIndex(index)) {
			throw new Error(localize('chatFolder.default', "The chat's default folder can't be removed."));
		}
		if (index !== -1) {
			await this._dispatchChatFolderAction(target, ActionType.ChatWorkingDirectoryRemoved, connection.resourceUris.toAgentHost(folders[index].workingDirectory).toString());
		}
		// Also when the chat no longer has the folder: a previous removal may have left the session's half. The session's
		// default folder stays.
		const sessionFolders = cached.workspace.get()?.folders ?? [];
		const sessionIndex = sessionFolders.findIndex(candidate => this._isChatFolder(candidate, folder));
		if (sessionIndex !== -1 && !isDefaultFolderIndex(sessionIndex)) {
			await this._removeUnusedSessionFolder(target, folder, connection.resourceUris.toAgentHost(sessionFolders[sessionIndex].workingDirectory).toString(), 'Removing the unused session folder');
		}
	}

	/**
	 * Removes the session's `directory` (the host's for `folder`) unless another chat works in the folder. A failure is
	 * logged rather than thrown: the chat's own change, or its refusal, is what the caller reports, and the host may still
	 * have a use for the folder in the session.
	 */
	private async _removeUnusedSessionFolder(target: IChatFolderTarget, folder: URI, directory: string, operation: string): Promise<void> {
		if (this._isFolderUsedByOtherChat(target.cached, target.chat, folder)) {
			return;
		}
		try {
			await this._dispatchChatFolderAction(target, ActionType.SessionWorkingDirectoryRemoved, directory);
		} catch (error) {
			this._logService.warn(`[${this.id}] ${operation} ${directory} failed: ${error}`);
		}
	}

	/** A chat that has no folders of its own works in all of the session's, so it keeps every folder in the session. */
	private _isFolderUsedByOtherChat(session: AgentHostSessionAdapter, chat: IChat, folder: URI): boolean {
		return session.chats.get().some(other => !isEqual(other.resource, chat.resource) && this._chatFolders(other, session).some(candidate => this._isChatFolder(candidate, folder)));
	}

	private _resolveChatFolderTarget(sessionId: string, chatUri: URI): IChatFolderTarget {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		const chat = cached?.chats.get().find(candidate => isEqual(candidate.resource, chatUri));
		if (!cached || !connection || !chat) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		if (!cached.capabilities.get().supportsChatFolders) {
			throw new Error(localize('chatFolder.unsupported', "This chat can't work in more than one folder."));
		}
		const advertisedDefaultChat = !chatUri.fragment ? this._backendDefaultChat(cached.backendUri, undefined) : undefined;
		const backendChat = this.getBackendChatResource(chatUri) ?? (advertisedDefaultChat !== undefined ? URI.parse(advertisedDefaultChat) : undefined);
		if (!backendChat) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		return { cached, connection, backendChat, chat };
	}

	/**
	 * Dispatches a working-directory action for the host's `directory` to the target's session or chat, as the action
	 * type says, and settles with the host's answer, throwing its rejection.
	 */
	private async _dispatchChatFolderAction({ connection, cached, backendChat }: IChatFolderTarget, type: ChatFolderActionType, directory: string): Promise<void> {
		const toSession = type === ActionType.SessionWorkingDirectorySet || type === ActionType.SessionWorkingDirectoryRemoved;
		const channel = toSession ? cached.backendUri : backendChat;
		const subscription: IReference<IAgentSubscription<unknown>> = toSession
			? connection.getSubscription(StateComponents.Session, channel, 'chatFolder')
			: connection.getSubscription(StateComponents.Chat, channel, 'chatFolder');
		try {
			const result = await connection.dispatchConfirmed(channel.toString(), subscription.object, { type, directory }, CancellationToken.None);
			if (result.rejectionReason) {
				throw new Error(localize('chatFolder.rejected', "The folder could not be changed: {0}", result.rejectionReason));
			}
		} finally {
			subscription.dispose();
		}
	}

	/**
	 * Detaches this host's sessions created in one of the workspace configurations (`.code-workspace` files, in the
	 * client's URI space), so they are listed by their folders. A host without the method has no such sessions.
	 */
	async detachSessionsFromWorkspace(workspaceFiles: readonly URI[]): Promise<void> {
		// Another host's files are not this host's to detach, and it must not learn their paths: filter before mapping
		const ownFiles = workspaceFiles.filter(file => this._isResourceOfThisHost(file));
		const connection = this.connection;
		if (!connection?.detachSessionsFromWorkspace || ownFiles.length === 0) {
			return;
		}
		try {
			// The host publishes each detached session's metadata, from which every client lists it again
			await connection.detachSessionsFromWorkspace(ownFiles.map(file => connection.resourceUris.toAgentHost(file)));
		} catch (error) {
			if (!(error instanceof ProtocolError && error.code === JsonRpcErrorCodes.MethodNotFound)) {
				throw error;
			}
		}
	}

	async renameChat(sessionId: string, chatUri: URI, title: string): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!cached || !rawId) {
			return;
		}
		const chatId = chatUri.fragment;
		if (!chatId && this._adapterOptions(cached.agentProvider).useSessionTitleForDefaultChat) {
			return this.renameSession(sessionId, title);
		}
		if (!connection) {
			return;
		}
		const advertisedDefaultChat = !chatId ? this._backendDefaultChat(cached.backendUri, undefined) : undefined;
		const backendChat = this.getBackendChatResource(chatUri)
			?? (advertisedDefaultChat !== undefined ? URI.parse(advertisedDefaultChat) : undefined);
		if (!backendChat) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		const action = { type: ActionType.SessionTitleChanged as const, title };
		if (chatId) {
			// Additional peer chat: rename only that chat by dispatching on its
			// chat channel. The host translates this to a per-chat update.
			cached.setAdditionalChatTitle(chatId, title);
			connection.dispatch(backendChat.toString(), action);
		} else {
			// Default chat: rename the default chat tab independently of the
			// session title by dispatching on the default chat channel.
			cached.setDefaultChatTitle(title);
			connection.dispatch(backendChat.toString(), action);
		}
		this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
	}

	async renameSession(sessionId: string, title: string): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (cached && rawId && connection) {
			cached.setTitleFromUser(title);
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
			const sessionUri = cached.backendUri;
			const action = { type: ActionType.SessionTitleChanged as const, title };
			connection.dispatch(sessionUri.toString(), action);
		}
	}

	async removeSessionArtifact(sessionId: string, artifactId: string): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!cached || !connection?.removeSessionArtifact || !supportsAgentHostArtifactRemoval(connection.initializeResult.get())) {
			throw new Error(localize('removeSessionArtifactUnavailable', "Removing artifacts is unavailable for this session."));
		}
		await connection.removeSessionArtifact(cached.backendUri, artifactId);
	}

	private _getArtifactIntegrations(): AgentHostArtifactIntegrations {
		if (!this._artifactIntegrations.value) {
			const provider: IAgentHostSessionsProvider = this;
			this._artifactIntegrations.value = this._instantiationService.createInstance(
				AgentHostArtifactIntegrations,
				this.id,
				provider.remoteAddress,
				undefined,
				this._instantiationService.createInstance(GitHubPullRequestArtifactWorkspaceConfiguration).synchronize,
			);
		}
		return this._artifactIntegrations.value;
	}

	/** Asks the user to sign in to resources the host requires for an operation they started, such as creating a pull request. */
	private async _signInForOperation(resources: readonly ProtectedResourceMetadata[]): Promise<void> {
		const connection = this.connection;
		if (!connection) {
			throw new Error(localize('agentHost.operationSignInUnavailable', "Cannot sign in because the agent host is not connected."));
		}
		const provider: IAgentHostSessionsProvider = this;
		this._operationSignIn ??= this._instantiationService.createInstance(AgentHostOperationSignIn, provider.remoteAddress);
		await this._operationSignIn.signIn(connection, resources, () => this.connection === connection);
	}

	/** Every artifact's workspace reads its origin, so a session update parses the recorded artifacts once for all of them. */
	private _getRecordedArtifactOrigin(meta: SessionMeta | undefined, artifactId: string): string | undefined {
		if (!meta) {
			return undefined;
		}
		let origins = this._recordedArtifactOrigins.get(meta);
		if (!origins) {
			const parsed = new Map<string, string | undefined>();
			for (const artifact of readSessionArtifacts(meta)) {
				if (!parsed.has(artifact.id)) {
					parsed.set(artifact.id, artifact.origin?.chat);
				}
			}
			origins = parsed;
			this._recordedArtifactOrigins.set(meta, origins);
		}
		return origins.get(artifactId);
	}

	async acquireArtifactIntegration(sessionId: string, artifactId: string): Promise<IReference<IArtifactModel>> {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const session = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!session) {
			throw new Error(localize('artifactIntegrationSessionMissing', "The artifact's session is unavailable."));
		}
		const integrations = this._getArtifactIntegrations();
		integrations.setConnection(this.connection);
		const workspace = derived(reader => {
			const artifact = session.artifacts.read(reader).find(artifact => artifact.id === artifactId);
			if (!artifact?.isArtifact) {
				return undefined;
			}
			const state = this._lastSessionStates.get(session.sessionId);
			const origin = this._getRecordedArtifactOrigin(state?._meta, artifactId) ?? state?.defaultChat;
			const chat = state && session.chats.read(reader).find(chat => getSessionChatResource(state, chat.resource.fragment || DEFAULT_CHAT_ID, state.defaultChat) === origin);
			const folder = chat?.workspace.read(reader)?.folders[0];
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): artifact integration workspace context needs the owning connection mapper
			return folder && origin ? { chat: origin, workingDirectory: fromAgentHostUri(folder.workingDirectory).toString(), resource: folder.workingDirectory } : undefined;
		});
		const reference = await integrations.acquireArtifact(session.backendUri.toString(), artifactId, workspace);
		const chats = derived(reader => {
			const state = this._lastSessionStates.get(session.sessionId);
			return session.chats.read(reader).map(chat => ({
				client: chat.resource,
				backend: state && getSessionChatResource(state, chat.resource.fragment || DEFAULT_CHAT_ID, state.defaultChat),
			}));
		});
		return {
			object: mapArtifactModelChats(reference.object, chats, (first, second) => this._uriIdentityService.extUri.isEqual(first, second)),
			dispose: () => reference.dispose(),
		};
	}

	async deleteChat(sessionId: string, chatUri: URI, options?: IDeleteChatOptions): Promise<boolean> {
		this._assertSessionAvailable(sessionId);
		const chatId = chatUri.fragment;
		if (!chatId) {
			// The default chat lives and dies with its session and cannot be
			// deleted in isolation.
			return false;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		const connection = this.connection;
		if (!rawId || !cached || !connection) {
			return false;
		}
		const ahpChatUri = this.getBackendChatResource(chatUri);
		if (!ahpChatUri) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}

		if (!options?.skipConfirmation) {
			const confirmed = await this._dialogService.confirm({
				message: localize('deleteChat.confirm', "Are you sure you want to delete this chat?"),
				detail: localize('deleteChat.detail', "This action cannot be undone."),
				primaryButton: localize('deleteChat.delete', "Delete")
			});
			if (!confirmed.confirmed) {
				return false;
			}
		}

		// Keep the session-state subscription alive so the `chatRemoved` the
		// host emits flows into `applyChatCatalog` and drops the chat from
		// `cached.chats`.
		this._keepSessionStateAlive(cached.sessionId);
		await connection.disposeChat(ahpChatUri);
		this._runningModelConfigurations.get(cached.sessionId)?.deleteAndDispose(chatUri.toString());
		return true;
	}

	async createNewChat(chatId: string, _prompt?: string, options?: ICreateNewChatOptions): Promise<IChat> {
		this._assertSessionAvailable(chatId);
		const connection = this.connection;
		if (!connection) {
			throw new Error(this._notConnectedSendErrorMessage());
		}

		const newSession = this._getNewSession(chatId);
		if (newSession) {
			// Create the chat session model so the management service can open the widget
			await this._chatSessionsService.getOrCreateChatSession(newSession.session.resource, CancellationToken.None);
			return newSession.session.mainChat.get();
		}

		// Otherwise this is an additional peer chat inside an existing running
		// session. Mint a client-chosen chat URI, ask the host to add it to the
		// session's catalog, and wait for the adapter to surface the new chat.
		return this._createAdditionalChat(chatId, connection, options?.harness);
	}

	getNestedChatWorkspaceSupport(sessionId: string, chat: URI, reader: IReader | undefined): INestedChatWorkspaceSupport | undefined {
		const cached = this._getNestedChatWorkspaceSession(sessionId, reader);
		const provider = cached && this._getNestedChatAgent(cached, chat, reader);
		if (!cached || !provider) {
			return undefined;
		}
		return {
			sessionFolder: cached.getNestedChatSessionFolder(reader),
			sessionFolderWorktree: cached.getNestedChatSessionFolderWorktree(reader),
			// The chat's own agent decides whether it may work in folders of its own.
			multipleFolders: !!this._agentCapabilities.read(reader)?.get(provider)?.multipleWorkingDirectories,
			browseActions: this.browseActions,
		};
	}

	async resolveNestedChatFolder(sessionId: string, chat: URI, folder: URI, token: CancellationToken): Promise<INestedChatFolderInfo> {
		const { schema, values } = await this._resolveNestedChatFolderConfig(sessionId, chat, folder, token);
		const { isolation, baseBranch } = getSessionWorkspaceProperties(schema);
		const defaultBranch = baseBranch ? values[baseBranch.key] ?? baseBranch.schema.default : undefined;
		return {
			supportsWorktree: !!isolation?.schema.enum?.some(value => readSessionIsolation(isolation, value) === 'worktree'),
			defaultBranch: typeof defaultBranch === 'string' && defaultBranch ? defaultBranch : undefined,
		};
	}

	async resolveFolderBranches(folder: URI, sessionTypeId: string, token: CancellationToken): Promise<IFolderBranchInfo> {
		const { schema, values } = await this.resolveSessionConfigForCreation(folder, sessionTypeId, token);
		const { isolation, baseBranch } = getSessionWorkspaceProperties(schema);
		const supportsWorktree = !!isolation?.schema.enum?.some(value => readSessionIsolation(isolation, value) === 'worktree');
		if (!supportsWorktree) {
			return { isRepository: false, headBranch: undefined, branches: [] };
		}
		let branches: readonly string[];
		if (!baseBranch) {
			branches = [];
		} else if (baseBranch.schema.enumDynamic) {
			const connection = this.connection;
			if (!connection) {
				throw new Error(localize('agentHost.sessionConfigUnavailable', "Could not resolve the Agent Host session configuration. Please try again."));
			}
			const result = await raceCancellationError(connection.sessionConfigCompletions({
				provider: sessionTypeId,
				workingDirectory: folder,
				config: filterSessionConfigValues(schema, values),
				property: baseBranch.key,
				query: undefined,
			}), token);
			branches = result.items.map(item => item.value);
		} else {
			branches = (baseBranch.schema.enum ?? []).filter((value): value is string => typeof value === 'string');
		}
		const rawDefaultBranch = baseBranch ? values[baseBranch.key] ?? baseBranch.schema.default : undefined;
		let headBranch: string | undefined;
		let detachedCommit: string | undefined;
		if (typeof rawDefaultBranch === 'string' && rawDefaultBranch) {
			if (branches.includes(rawDefaultBranch)) {
				headBranch = rawDefaultBranch;
			} else if (isGitObjectId(rawDefaultBranch)) {
				detachedCommit = rawDefaultBranch;
			} else if (branches.length > 0) {
				const upstream = parseUpstreamBranchName(rawDefaultBranch);
				headBranch = upstream && branches.includes(upstream.branch) ? upstream.branch : rawDefaultBranch;
			}
		}
		return { isRepository: true, headBranch, detachedCommit, branches };
	}

	async getNestedChatBranches(sessionId: string, chat: URI, folder: URI, query: string, token: CancellationToken): Promise<readonly string[]> {
		const { connection, provider, schema, values } = await this._resolveNestedChatFolderConfig(sessionId, chat, folder, token);
		const baseBranch = getSessionWorkspaceProperties(schema).baseBranch;
		if (!baseBranch) {
			return [];
		}
		if (baseBranch.schema.enumDynamic) {
			const result = await raceCancellationError(connection.sessionConfigCompletions({
				provider,
				workingDirectory: folder,
				config: filterSessionConfigValues(schema, values),
				property: baseBranch.key,
				query: query || undefined,
			}), token);
			return result.items.map(item => item.value);
		}
		const lowerQuery = query.toLowerCase();
		return (baseBranch.schema.enum ?? []).filter((value): value is string => typeof value === 'string' && value.toLowerCase().includes(lowerQuery));
	}

	async applyNestedChatWorkspace(sessionId: string, chat: URI, workspace: INestedChatWorkspace, prompt: string): Promise<void> {
		this._assertSessionAvailable(sessionId);
		const support = this.getNestedChatWorkspaceSupport(sessionId, chat, undefined);
		const cached = this._getNestedChatWorkspaceSession(sessionId, undefined);
		const connection = this.connection;
		if (!support || !cached || !connection || !isNestedChatWorkspaceAllowed(support, workspace)) {
			throw NestedChatWorkspaceError.notSupported();
		}
		// Only a chat that has not sent its first request can still change where it works.
		const target = cached.chats.get().find(candidate => isEqual(candidate.resource, chat));
		const backendChat = target && this.getBackendChatResource(target.resource);
		if (!target || !backendChat || target.status.get() !== SessionStatus.Untitled || this._chatService.getSession(target.resource)?.hasRequests) {
			throw NestedChatWorkspaceError.alreadyStarted();
		}
		const hostWorkspace: IAgentCreateChatWorkspace = workspace.kind === 'scratch'
			? { kind: 'scratch' }
			: workspace.isolation === 'worktree'
				? { kind: 'folder', folder: workspace.folder, isolation: 'worktree', baseBranch: workspace.baseBranch, prompt }
				: { kind: 'folder', folder: workspace.folder, isolation: 'folder' };
		try {
			await connection.setChatWorkspace(backendChat, hostWorkspace);
		} catch (error) {
			// The details stay in the log; the user sees the host's reason without its stack.
			this._logService.warn(`[${this.id}] Applying a workspace to nested chat ${backendChat.toString()} failed`, error);
			const workspaceLabel = workspace.kind === 'scratch'
				? localize('nestedChatWorkspace.newFolder', "a new folder")
				: basename(workspace.folder);
			throw NestedChatWorkspaceError.refused(workspaceLabel, getErrorMessage(error));
		}
	}

	/** The session whose new nested chats may choose a workspace; `undefined` when the composer must not offer one. */
	private _getNestedChatWorkspaceSession(sessionId: string, reader: IReader | undefined): AgentHostSessionAdapter | undefined {
		const connection = this.connection;
		// The session cache changes with the sessions read below.
		this._backendSessionsChanged.read(reader);
		if (!connection || this._isSessionDisabledByPolicy(sessionId) || !supportsAgentHostCreateChatWorkspace(connection.initializeResult.read(reader))) {
			return undefined;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!cached || cached.isArchived.read(reader) || !cached.capabilities.read(reader).supportsMultipleChats) {
			return undefined;
		}
		return cached;
	}

	/**
	 * The agent backing `chat`, a new nested chat of `cached`: its own for a chat using another harness, otherwise
	 * the session's. `undefined` when enterprise policy disables that agent.
	 */
	private _getNestedChatAgent(cached: AgentHostSessionAdapter, chat: URI, reader: IReader | undefined): string | undefined {
		// The chat's agent is known once the session's catalog lists it.
		cached.chats.read(reader);
		const provider = cached.getChatAgentProvider(chat);
		return this._isAgentDisabledByPolicy(provider) ? undefined : provider;
	}

	/** Resolves the default configuration of `chat`'s agent for a new chat in `folder`, as a new session draft does. */
	private async _resolveNestedChatFolderConfig(sessionId: string, chat: URI, folder: URI, token: CancellationToken): Promise<ResolveSessionConfigResult & { readonly connection: IAgentConnection; readonly provider: string }> {
		const cached = this._getNestedChatWorkspaceSession(sessionId, undefined);
		const provider = cached && this._getNestedChatAgent(cached, chat, undefined);
		const connection = this.connection;
		if (!cached || !provider || !connection) {
			throw NestedChatWorkspaceError.notSupported();
		}
		const result = await raceCancellationError(connection.resolveSessionConfig({ provider, workingDirectory: folder, config: undefined }), token);
		return { ...result, connection, provider };
	}

	/**
	 * The agent provider to request for a new peer chat using `harness`, or `undefined`
	 * when the chat uses the session's agent (and the request must not name one).
	 */
	private _resolveNewChatProvider(cached: AgentHostSessionAdapter, harness: string | undefined): string | undefined {
		if (harness === undefined || harness === cached.harness) {
			return undefined;
		}
		const provider = cached.capabilities.get().supportsChatHarnesses?.includes(harness)
			? this._chatProviders.get()?.find(candidate => toAgentHostChatHarness(candidate) === harness)
			: undefined;
		if (!provider) {
			throw new Error(`Session '${cached.sessionId}' does not support chats using harness '${harness}'`);
		}
		return provider;
	}

	private async _createAdditionalChat(chatId: string, connection: IAgentConnection, harness?: string): Promise<IChat> {
		const rawId = this._sessionKeyFromChatId(chatId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!rawId || !cached) {
			throw new Error(`Session '${chatId}' not found`);
		}
		if (!cached.capabilities.get().supportsMultipleChats) {
			throw new Error(`Session '${chatId}' does not support multiple chats`);
		}
		const chatProvider = this._resolveNewChatProvider(cached, harness);

		const sessionUri = cached.backendUri;
		const chatUri = URI.parse(newAgentHostChatUri(sessionUri.toString(), this._backendDefaultChat(sessionUri, undefined), this.connection?.initializeResult.get()));
		const newChatId = getAgentHostChatId(chatUri.toString());
		// A chat backed by another agent starts with that agent's defaults rather than the session's selections.
		const selectedModelId = chatProvider ? undefined : cached.modelId.get() ?? (cached.modelSelection ? `${cached.getChatModelScheme(cached.resource)}:${cached.modelSelection.id}` : undefined);
		const selectedAgentUri = chatProvider ? undefined : cached.mode.get()?.id;

		// Show as `Untitled` until the first request; the host commits it below.
		cached.markChatAsNew(newChatId);

		// Keep the session-state subscription alive so the `chatAdded` it emits
		// flows into `_applyChatCatalogFromState` and updates `cached.chats`.
		this._keepSessionStateAlive(cached.sessionId);
		const createOptions: IAgentCreateChatRequestOptions = chatProvider
			? { provider: chatProvider }
			: { model: cached.modelSelection };
		await connection.createChat(sessionUri, chatUri, createOptions);

		let chat: IChat;
		try {
			({ chat } = await waitForState(
				derived(reader => {
					// The chat can no longer surface once its session left the cache (deleted or evicted).
					this._backendSessionsChanged.read(reader);
					return { chat: cached.chats.read(reader).find(c => c.resource.fragment === newChatId), sessionRemoved: this._sessionCache.get(rawId) !== cached };
				}),
				(state): state is { chat: IChat; sessionRemoved: boolean } => !!state.chat,
				state => state.sessionRemoved && new Error(`Session '${chatId}' was removed before its new chat appeared`),
			));
		} catch (error) {
			// The host committed the chat, but it never surfaced here: don't leave it behind on the host.
			try {
				await connection.disposeChat(chatUri);
			} catch (disposeError) {
				this._logService.warn(`[${this.id}] Failed to dispose new chat ${chatUri.toString()}: ${getErrorMessage(disposeError)}`);
			}
			throw error;
		}

		if (chatProvider) {
			await this._retainChatSessionModel(chat.resource);
			return chat;
		}

		// The model comes from the chat this one was branched off, not from any choice made here.
		cached.setChatModelId(chat.resource, selectedModelId, ChatModelSource.CarriedOver);
		cached.setChatAgent(chat.resource, selectedAgentUri ? { uri: selectedAgentUri, name: '' } : undefined);

		await this._retainChatSessionModel(chat.resource, { modelId: selectedModelId, agentUri: selectedAgentUri });
		return chat;
	}

	async forkChat(sessionId: string, sourceChat: URI, turnId: string, options?: IForkChatOptions): Promise<IChat> {
		this._assertSessionAvailable(sessionId);
		const connection = this.connection;
		if (!connection) {
			throw new Error(this._notConnectedSendErrorMessage());
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!rawId || !cached) {
			throw new Error(`Session '${sessionId}' not found`);
		}
		const capabilities = cached.capabilities.get();
		if (!capabilities.supportsMultipleChats) {
			throw new Error(`Session '${sessionId}' does not support multiple chats`);
		}
		// Fork support belongs to the agent backing the source chat, which the fork keeps.
		if (!this._agentCapabilities.get()?.get(cached.getChatAgentProvider(sourceChat))?.multipleChats?.fork) {
			throw new Error(`Session '${sessionId}' does not support forking`);
		}

		// The Chat Sessions provider prepares the source composer and starts the fork's first turn in one request.
		if (options?.initialMessage) {
			this._keepSessionStateAlive(cached.sessionId);
			const forked = await this._chatSessionsService.forkChatSession(
				sourceChat,
				undefined,
				CancellationToken.None,
				{
					...(options.title !== undefined ? { title: options.title } : {}),
					sourceRequestId: turnId,
					initialMessage: options.initialMessage,
				},
			);
			const chat = await waitForState(
				cached.chats.map(chats => chats.find(candidate => isEqual(candidate.resource, forked.resource))),
				(candidate): candidate is IChat => !!candidate,
			);
			// Retain the hydrated input state; the new peer's catalog may not yet carry its model or mode.
			// Not awaited: the chat opens while its model loads, and opening joins that same load.
			this._retainChatSessionModel(chat.resource).catch(error => this._logService.error(`[AgentHostSessions] Failed to retain the model of fork ${chat.resource.toString()}`, error));
			return chat;
		}

		const sessionUri = cached.backendUri;
		const chatUri = URI.parse(newAgentHostChatUri(sessionUri.toString(), this._backendDefaultChat(sessionUri, undefined), this.connection?.initializeResult.get()));
		const newChatId = getAgentHostChatId(chatUri.toString());
		const sourceBackendUri = this._resolveBackendSourceChatUri(cached.sessionId, sessionUri, sourceChat);

		// Inherit the source chat's own model/agent selection (which may differ from the session's
		// default), matching `createSideChat`: a fork continues the chat it was taken from. A peer
		// whose model this client does not know states none rather than guessing with the session's,
		// which after a reload would fork it onto a model it was never running.
		const selectedModel = cached.getChatModelSelection(sourceChat);
		const selectedModelId = cached.getChatModelId(sourceChat)
			?? (selectedModel ? `${cached.getChatModelScheme(sourceChat)}:${selectedModel.id}` : undefined);
		const selectedAgentUri = cached.getChatMode(sourceChat)?.id;

		// Keep the session-state subscription alive so the `chatAdded` it emits
		// flows into `_applyChatCatalogFromState` and updates `cached.chats`.
		this._keepSessionStateAlive(cached.sessionId);
		await connection.createChat(sessionUri, chatUri, {
			model: selectedModel,
			fork: { source: sourceBackendUri, turnId },
			...(options?.title?.trim() ? { title: options.title } : {}),
		});

		const chat = await waitForState(
			cached.chats.map(chats => chats.find(c => c.resource.fragment === newChatId)),
			c => !!c,
		);

		// The model comes from the chat this one was forked off, not from any choice made here.
		cached.setChatModelId(chat.resource, selectedModelId, ChatModelSource.CarriedOver);
		cached.setChatAgent(chat.resource, selectedAgentUri ? { uri: selectedAgentUri, name: '' } : undefined);

		await this._retainChatSessionModel(chat.resource, { modelId: selectedModelId, agentUri: selectedAgentUri });
		return chat;
	}

	async createSideChat(sessionId: string, sourceChat: URI, turnId: string, selection?: ISideChatSelection, includeSourceContext = true): Promise<IChat> {
		this._assertSessionAvailable(sessionId);
		const connection = this.connection;
		if (!connection) {
			throw new Error(this._notConnectedSendErrorMessage());
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!rawId || !cached) {
			throw new Error(`Session '${sessionId}' not found`);
		}
		if (!cached.capabilities.get().supportsSideChat) {
			throw new Error(`Session '${sessionId}' does not support side chats`);
		}

		const sessionUri = cached.backendUri;
		const chatUri = URI.parse(newAgentHostChatUri(sessionUri.toString(), this._backendDefaultChat(sessionUri, undefined), this.connection?.initializeResult.get()));
		const newChatId = getAgentHostChatId(chatUri.toString());
		const sourceBackendUri = this._resolveBackendSourceChatUri(cached.sessionId, sessionUri, sourceChat);

		// Inherit the source chat's own model/agent selection (which may differ
		// from the session's default), not the session-level fallback. When this
		// client never learned it (e.g. a resumed chat with no persisted draft
		// model), fall back to what the host recorded the source chat running on.
		const selectedModel = cached.getChatModelSelection(sourceChat) ?? this._readRunningChatModel(connection, cached, sourceBackendUri);
		const selectedModelId = cached.getChatModelId(sourceChat)
			?? (selectedModel ? `${cached.getChatModelScheme(sourceChat)}:${selectedModel.id}` : undefined);
		const selectedAgentUri = cached.getChatMode(sourceChat)?.id;

		// Keep the session-state subscription alive so the `chatAdded` it emits
		// flows into `_applyChatCatalogFromState` and updates `cached.chats`.
		this._keepSessionStateAlive(cached.sessionId);
		await connection.createChat(sessionUri, chatUri, {
			model: selectedModel,
			sideChat: {
				source: sourceBackendUri,
				turnId,
				...(selection ? { selection } : {}),
				...(!includeSourceContext ? { includeSourceContext: false } : {}),
			},
		});

		const chat = await waitForState(
			cached.chats.map(chats => chats.find(c => c.resource.fragment === newChatId)),
			c => !!c,
		);

		// The model comes from the chat this one was branched off, not from any choice made here.
		cached.setChatModelId(chat.resource, selectedModelId, ChatModelSource.CarriedOver);
		cached.setChatAgent(chat.resource, selectedAgentUri ? { uri: selectedAgentUri, name: '' } : undefined);

		const modelConfiguration = selectedModelId && selectedModel?.config !== undefined ? selectedModel.config : undefined;
		if (selectedModelId && modelConfiguration) {
			this._carriedOverChatModelConfigurations.set(chat.resource.toString(), { modelId: selectedModelId, configuration: modelConfiguration });
		}

		await this._retainChatSessionModel(chat.resource, { modelId: selectedModelId, agentUri: selectedAgentUri, modelConfiguration });
		return chat;
	}

	/**
	 * The model a chat is actually running on per the host: its draft model, else the model of
	 * its active or most recent turn. `undefined` when the chat state is not hydrated.
	 */
	private _readRunningChatModel(connection: IAgentConnection, cached: AgentHostSessionAdapter, chat: URI): ModelSelection | undefined {
		if (this._isAgentDisabledByPolicy(cached.agentProvider)) {
			return undefined;
		}
		const ref = connection.getSubscription(StateComponents.Chat, chat, 'BaseAgentHostSessionsProvider.runningChatModel');
		try {
			const state = ref.object.value;
			if (!state || state instanceof Error) {
				return undefined;
			}
			return state.draft?.model ?? state.activeTurn?.message.model ?? state.turns.at(-1)?.message.model;
		} finally {
			ref.dispose();
		}
	}

	private _resolveBackendSourceChatUri(sessionId: string, sessionUri: URI, sourceChat: URI): URI {
		const advertised = this.getBackendChatResource(sourceChat);
		if (advertised) {
			return advertised;
		}
		const state = this._lastSessionStates.get(sessionId);
		const defaultChat = this._backendDefaultChat(sessionUri, undefined);
		const backendResource = state && getSessionChatResource(state, sourceChat.fragment || DEFAULT_CHAT_ID, defaultChat);
		if (backendResource) {
			return URI.parse(backendResource);
		}
		// Only a shaped (or not yet advertised) default chat lets a source chat be rebuilt from its id; opaque chat URIs cannot be derived.
		if (!isNativeAgentHost(this.connection?.initializeResult.get()) || chatUriFormatOf(defaultChat) === 'opaque') {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		if (sourceChat.fragment) {
			const subagentPrefix = 'subagent/';
			if (sourceChat.fragment.startsWith(subagentPrefix)) {
				// Shaped fallback: the host always stamps `_meta.subagentChatUri` / the content resource for opaque sessions.
				return URI.parse(buildSubagentChatUri(sessionUri, sourceChat.fragment.slice(subagentPrefix.length)));
			}
			return URI.parse(buildChatUri(sessionUri, sourceChat.fragment));
		}
		if (defaultChat === undefined) {
			throw new Error(localize('chatNotFound', "The chat could not be found."));
		}
		return URI.parse(defaultChat);
	}

	async sendRequest(chatId: string, chatResource: URI, options: ISendRequestOptions): Promise<ISession> {
		this._assertSessionAvailable(chatId);
		this._assertSendConnectionAvailable(options);
		const newSession = this._getNewSession(chatId);
		if (newSession) {
			return this._sendNewSessionRequest(newSession, chatId, chatResource, options);
		}
		return this._sendCommittedChatRequest(chatId, chatResource, options);
	}

	private _assertSendConnectionAvailable(options: ISendRequestOptions): void {
		if (options.requireConnected && (!this.connection || this.connection.connectionAvailable?.get() === false)) {
			throw new Error(localize('agentHost.sendUnavailable', "The agent host is unavailable. Reconnect and try again."));
		}
	}

	/** Send the first request for an already-committed peer chat, then clear its `new` flag. */
	private async _sendCommittedChatRequest(chatId: string, chatResource: URI, options: ISendRequestOptions): Promise<ISession> {
		const rawId = this._sessionKeyFromChatId(chatId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!rawId || !cached) {
			throw new Error(`Session '${chatId}' not found`);
		}
		this._syncSensitiveEditLocations(cached, 'ensure');

		const { query, attachedContext } = options;
		const sessionType = chatResource.scheme;
		const contribution = this._chatSessionsService.getChatSessionContribution(sessionType);

		const selectedModelId = this._resolveSendModelId(chatId, cached.getChatModelId(chatResource), chatResource);
		const carriedOverConfiguration = this._carriedOverChatModelConfigurations.get(chatResource.toString());
		this._carriedOverChatModelConfigurations.delete(chatResource.toString());
		const selectedModelConfiguration = carriedOverConfiguration && carriedOverConfiguration.modelId === selectedModelId
			? carriedOverConfiguration.configuration
			: this._runningModelConfigurations.get(cached.sessionId)?.get(chatResource.toString())?.getModelConfigurationForRequest(selectedModelId);
		const selectedAgentUri = cached.getChatMode(chatResource)?.id;

		const sendOptions: IChatSendRequestOptions = {
			location: ChatAgentLocation.Chat,
			userSelectedModelId: selectedModelId,
			userSelectedModelConfiguration: selectedModelConfiguration,
			agentHostSessionConfig: options.sessionConfig,
			modeInfo: selectedAgentUri ? {
				kind: ChatModeKind.Agent,
				isBuiltin: false,
				modeInstructions: {
					uri: URI.parse(selectedAgentUri),
					name: '',
					content: '',
					toolReferences: [],
				},
				telemetryModeId: 'custom',
				applyCodeBlockSuggestionId: undefined,
				permissionLevel: undefined,
			} : {
				kind: ChatModeKind.Agent,
				isBuiltin: true,
				modeInstructions: undefined,
				telemetryModeId: 'agent',
				applyCodeBlockSuggestionId: undefined,
				permissionLevel: undefined,
			},
			agentIdSilent: contribution?.type,
			attachedContext,
			hideFromTranscript: options.hideFromTranscript,
			queue: options.queue,
			agentHostMessageOrigin: readAgentMessageDelegationMeta({ _meta: options.metadata }) ? { kind: MessageKind.Agent } : undefined,
			onDidCreateResponse: options.onDidCreateResponse,
			metadata: options.metadata,
		};

		const modelRef = await this._chatService.acquireOrLoadSession(chatResource, ChatAgentLocation.Chat, CancellationToken.None);
		if (!modelRef) {
			throw new Error(`[${this.id}] Unable to load chat session ${chatResource.toString()}`);
		}

		try {
			this._assertSendConnectionAvailable(options);
			this._applyChatSessionState(modelRef, selectedModelId, selectedAgentUri, { modelConfiguration: selectedModelConfiguration });

			const result = await this._chatService.sendRequest(chatResource, query, sendOptions);
			if (result.kind === 'rejected') {
				throw new Error(`[${this.id}] sendRequest rejected: ${result.reason}`);
			}

			this._applyChatSessionState(modelRef, selectedModelId, selectedAgentUri, { clearDraft: true, modelConfiguration: selectedModelConfiguration });
		} finally {
			modelRef.dispose();
		}

		// First request sent: revert to the host-reported status.
		cached.markChatAsSent(chatResource.fragment);

		return cached;
	}

	private async _updateChatSessionState(chatResource: URI, modelId: string | undefined, agentUri: string | undefined, options?: { readonly clearDraft?: boolean; readonly modelConfiguration?: IAutomationSessionTemplate['modelConfiguration'] }): Promise<void> {
		const modelRef = await this._chatService.acquireOrLoadSession(chatResource, ChatAgentLocation.Chat, CancellationToken.None);
		if (!modelRef) {
			return;
		}
		try {
			this._applyChatSessionState(modelRef, modelId, agentUri, options);
		} finally {
			modelRef.dispose();
		}
	}

	private async _retainChatSessionModel(chatResource: URI, selection?: {
		readonly modelId: string | undefined;
		readonly agentUri: string | undefined;
		readonly modelConfiguration?: IAutomationSessionTemplate['modelConfiguration'];
	}): Promise<void> {
		const modelRef = await this._chatService.acquireOrLoadSession(chatResource, ChatAgentLocation.Chat, CancellationToken.None);
		if (!modelRef) {
			return;
		}

		if (selection) {
			this._applyChatSessionState(modelRef, selection.modelId, selection.agentUri, { modelConfiguration: selection.modelConfiguration });
		}
		const resourceKey = chatResource.toString();
		const lease = new DisposableStore();
		lease.add(modelRef);
		lease.add(disposableTimeout(() => this._chatModelRetentionLeases.deleteAndDispose(resourceKey), BaseAgentHostSessionsProvider.CHAT_MODEL_RETENTION_MS));
		this._chatModelRetentionLeases.set(resourceKey, lease);
	}

	private _applyChatSessionState(
		modelRef: IChatModelReference,
		modelId: string | undefined,
		agentUri: string | undefined,
		options?: {
			readonly clearDraft?: boolean;
			readonly modelConfiguration?: IAutomationSessionTemplate['modelConfiguration'];
		},
	): void {
		const inputModel = modelRef.object.inputModel;
		if (!inputModel) {
			return;
		}
		if (modelId) {
			const languageModel = this._languageModelsService.lookupLanguageModel(modelId);
			if (languageModel) {
				const state = inputModel.state.get();
				const existingConfiguration = state?.selectedModel?.identifier === modelId ? state.modelConfiguration : undefined;
				inputModel.setState({
					selectedModel: { identifier: modelId, metadata: languageModel },
					modelConfiguration: options?.modelConfiguration ? { ...existingConfiguration, ...options.modelConfiguration } : existingConfiguration,
				});
			}
		}
		inputModel.setState({
			mode: { id: agentUri ?? ChatMode.Agent.id, kind: ChatModeKind.Agent },
			...(options?.clearDraft ? { inputText: '', attachments: [], selections: [] } : {}),
		});
	}

	private async _sendNewSessionRequest(newSession: NewSession, chatId: string, chatResource: URI, options: ISendRequestOptions): Promise<ISession> {
		if (!this.connection) {
			throw new Error(this._notConnectedSendErrorMessage());
		}
		await newSession.waitForConfigurationReady(() => this._refreshNewSessionConfig(newSession, { strict: true }));
		await newSession.waitForEagerCreate();
		const hasBackendSession = newSession.hasBackendSession;
		const pendingAgentUri = newSession.pendingAgentRestore.get();
		if (hasBackendSession) {
			await newSession.waitForAgentRestore();
		}
		if (this._getNewSession(newSession.sessionId) !== newSession) {
			throw new Error('Session was disposed before its configuration could be applied.');
		}
		if (!this.connection) {
			throw new Error(this._notConnectedSendErrorMessage());
		}
		this._assertSessionAvailable(newSession.sessionId);
		this._refreshSettingsDerivedNewSessionConfig(newSession);
		const connection = this.connection;

		// A picked client file is not a host identity until its containing plugin has finished loading.
		await waitForState(derived(this, reader => {
			this._backendSessionsChanged.read(reader);
			newSession.session.mode.read(reader);
			const selected = newSession.getSelectedAgentSource();
			if (!selected) {
				return false;
			}
			const source = newSession.getClientAgentSourceUri(URI.parse(selected.uri));
			return this.getCustomizations(newSession.sessionId).some(customization =>
				customization.type === CustomizationType.Plugin
				&& isCustomizationEnabled(customization)
				&& customization.load?.kind === CustomizationLoadStatus.Loading
				&& this._pluginContainsClientSource(connection, customization, source));
		}), loading => !loading, undefined, newSession.cancellationToken);
		this._reconcileNewSessionAgent(newSession);
		const selectedModelId = this._resolveSendModelId(chatId, newSession.getSelectedModelId());
		const selectedModelConfiguration = newSession.modelConfiguration.getModelConfigurationForRequest(selectedModelId);
		const fallbackAgentUri = !hasBackendSession && pendingAgentUri
			? getAgentHostAgentPickerState(newSession.sessionId, this).toPickerUri(pendingAgentUri)
			: undefined;
		const selectedAgent = newSession.getSelectedAgent() ?? (fallbackAgentUri ? { uri: fallbackAgentUri, name: '' } : undefined);
		if (selectedAgent) {
			const source = newSession.getClientAgentSourceUri(URI.parse((newSession.getSelectedAgentSource() ?? selectedAgent).uri));
			if (this.getCustomizations(newSession.sessionId).some(customization =>
				customization.type === CustomizationType.Plugin
				&& customization.load?.kind === CustomizationLoadStatus.Error
				&& this._pluginContainsClientSource(connection, customization, source))) {
				throw new Error(localize('agentHost.selectedAgentUnavailable', "The selected agent could not be loaded. Fix its customization or select another agent before sending."));
			}
		}

		const { query, attachedContext } = options;

		const sessionType = chatResource.scheme;
		const contribution = this._chatSessionsService.getChatSessionContribution(sessionType);
		const sentConfig = newSession.getConfig();
		const sentConfigValues = this.getCreateSessionConfig(chatId);

		const sendOptions: IChatSendRequestOptions = {
			location: ChatAgentLocation.Chat,
			userSelectedModelId: selectedModelId,
			userSelectedModelConfiguration: selectedModelConfiguration,
			modeInfo: selectedAgent ? {
				kind: ChatModeKind.Agent,
				isBuiltin: false,
				modeInstructions: {
					uri: URI.parse(selectedAgent.uri),
					name: '',
					content: '',
					toolReferences: [],
				},
				telemetryModeId: 'custom',
				applyCodeBlockSuggestionId: undefined,
				permissionLevel: undefined,
			} : {
				kind: ChatModeKind.Agent,
				isBuiltin: true,
				modeInstructions: undefined,
				telemetryModeId: 'agent',
				applyCodeBlockSuggestionId: undefined,
				permissionLevel: undefined,
			},
			agentIdSilent: contribution?.type,
			attachedContext,
			agentHostSessionConfig: sentConfigValues,
			hideFromTranscript: options.hideFromTranscript,
			agentHostMessageOrigin: readAgentMessageDelegationMeta({ _meta: options.metadata }) ? { kind: MessageKind.Agent } : undefined,
			onDidCreateResponse: options.onDidCreateResponse,
			metadata: options.metadata,
		};

		// Chat session model was already created by createNewChat and
		// the widget was opened by the management service. Load session
		// model and apply selected model.
		const modelRef = await this._chatService.acquireOrLoadSession(chatResource, ChatAgentLocation.Chat, CancellationToken.None);
		if (modelRef) {
			if (selectedModelId) {
				const languageModel = this._languageModelsService.lookupLanguageModel(selectedModelId);
				if (languageModel) {
					modelRef.object.inputModel.setState({
						selectedModel: { identifier: selectedModelId, metadata: languageModel },
						modelConfiguration: selectedModelConfiguration,
					});
				}
			}
			if (selectedAgent) {
				// Seed the chat input's mode with the picked custom agent so the
				// agent picker shows the selection immediately. Without this it
				// would only update once the host echoed `SessionAgentChanged`
				// back after the first turn.
				modelRef.object.inputModel.setState({ mode: { id: selectedAgent.uri, kind: ChatModeKind.Agent } });
			}
			modelRef.dispose();
		}

		const result = await this._chatService.sendRequest(chatResource, query, sendOptions);
		if (result.kind === 'rejected') {
			throw new Error(`[${this.id}] sendRequest rejected: ${result.reason}`);
		}
		const response = result.kind === 'sent' ? result.data : undefined;
		const responseCreated = response?.responseCreatedPromise;
		const responseComplete = response?.responseCompletePromise;
		const requestEnded = responseCreated && responseComplete && Promise.all([responseCreated, responseComplete]).then(([created]) => created, () => undefined);

		if (newSession.workspaceUri && !newSession.isAutomation) {
			const config = newSession.getConfig();
			const isolation = config && getSessionWorkspaceProperties(config.schema).isolation;
			this._rememberWorkspaceIsolation(newSession.workspaceUri, isolation && readSessionIsolation(isolation, config?.values[isolation.key]));
		}

		newSession.setStatus(SessionStatus.InProgress);
		newSession.clearSelectedModelId();

		// Seed the title from the first line of the query so the new-session
		// tab shows something meaningful immediately.
		newSession.setRequestTitle(query, options.title);
		let configValuesAtCommit: Record<string, unknown> | undefined;
		const committedSession = await this._graduateNewSession(newSession, chatResource, options.title, {
			sentConfig,
			requestEnded,
			onDidCommit: committedSession => {
				// Picks made while the session was starting only changed the draft, so carry over its latest ones.
				configValuesAtCommit = newSession.getConfigValues();
				const committedRawIdForSelections = this._sessionKeyFromChatId(committedSession.sessionId);
				const committedAdapter = committedRawIdForSelections ? this._sessionCache.get(committedRawIdForSelections) : undefined;
				const modelId = newSession.getSelectedModelId() ?? selectedModelId;
				if (committedAdapter && modelId) {
					const modelSource = newSession.session.mainChat.get().modelSource.get() ?? ChatModelSource.Chosen;
					this._preserveNewSessionModelSelection(committedAdapter, modelId, modelSource, newSession.modelConfiguration.getModelConfigurationForRequest(modelId));
				}
				const agent = newSession.getSelectedAgent();
				if (committedAdapter && (agent || selectedAgent)) {
					committedAdapter.setChatAgent(committedAdapter.resource, agent);
				}
			},
		});
		await this._applyConfigPickedWhileStarting(committedSession, sentConfigValues ?? {}, configValuesAtCommit ?? {});
		return committedSession;
	}

	/**
	 * Applies the settings picked while a new session was starting to the session the host started. Until then, picks
	 * only change the draft, and the host starts the session with the settings sent with its first request. Applying
	 * them only now keeps the first request, which sends its settings just before the host starts the session, from
	 * overwriting them.
	 */
	private async _applyConfigPickedWhileStarting(session: ISession, sentValues: Readonly<Record<string, unknown>>, values: Readonly<Record<string, unknown>>): Promise<void> {
		const chat = session.mainChat.get().resource;
		for (const [property, value] of Object.entries(values)) {
			if (equals(value, sentValues[property]) || !isSessionConfigWritable(this._runningSessionConfigs.get(session.sessionId)?.schema.properties[property], false)) {
				continue;
			}
			try {
				await this.setSessionConfigValue(session.sessionId, chat, property, value);
			} catch (error) {
				this._logService.error(`[${this.id}] Failed to apply '${property}' picked while session '${session.sessionId}' was starting`, error);
			}
		}
	}

	/**
	 * Lists a draft that its host started, by its first request or by opening a canvas in it, until the host announces
	 * the committed session that replaces it. The caller titles the draft meanwhile; `explicitTitle` also renames the
	 * committed session. When the host never commits the session, abandons the draft and throws. `requestEnded` settles
	 * with the response of the first request once it has ended, which stops the wait if the host did not start the session.
	 * `sentConfig` is the draft's config that the first request sent; the committed session starts from it.
	 */
	private async _graduateNewSession(newSession: NewSession, chatResource: URI, explicitTitle: string | undefined, options?: {
		readonly sentConfig?: ResolveSessionConfigResult;
		readonly onDidCommit?: (committedSession: ISession) => void;
		readonly requestEnded?: Promise<IChatResponseModel | undefined>;
	}): Promise<ISession> {
		const requestEnded = options?.requestEnded;
		const newSessionRawId = chatResource.path.replace(/^\//, '');
		this._unpublishedDraftSessions.delete(newSession.session.resource);
		// This skeleton is replaced by the committed AgentHostSession once it arrives.
		const skeleton = newSession.session;
		this._pendingSessions.set(newSession.sessionId, skeleton);
		this._onDidChangeSessions.fire({ added: [skeleton], removed: [], changed: [] });
		let endedResponse: IChatResponseModel | undefined;
		void requestEnded?.then(response => { endedResponse = response; });

		try {
			const committedSession = await this._waitForNewSession(chatResource.scheme, newSessionRawId, newSession.cancellationToken, requestEnded);
			if (committedSession) {
				this._preserveNewSessionConfig(newSession, committedSession.sessionId, options?.sentConfig);
				if (explicitTitle) {
					await this.renameSession(committedSession.sessionId, explicitTitle);
				}
				if (newSession.session.isArchived.get() && !committedSession.isArchived.get()) {
					await this.archiveSession(committedSession.sessionId).catch(error => this._logService.error(`[${this.id}] Failed to archive session '${committedSession.sessionId}' after it was created.`, error));
				}
				options?.onDidCommit?.(committedSession);
				// Session graduated: release the eager subscription without
				// firing `disposeSession`. The session handler has already
				// acquired its own subscription (chat widget was opened
				// earlier), so the wire-level refcount stays positive.
				newSession.graduate();
				if (this._newSessions.get(newSession.sessionId) === newSession) {
					this._newSessions.deleteAndDispose(newSession.sessionId);
					this._onDidChangeDraftSessions.fire();
				}
				// Clear the pending session before firing the replace event so
				// that any synchronous listener calling getSessions() sees only
				// the committed session and not both.
				this._pendingSessions.delete(newSession.sessionId);
				this._replaceSession({ from: skeleton, to: committedSession });
				return committedSession;
			}
		} catch {
			// Connection lost, draft disposed, or the request ended without a commit — fall through to the failure cleanup.
		} finally {
			// Defensive clear: covers the failure path where the try block
			// never reached the explicit clear above.
			this._pendingSessions.delete(newSession.sessionId);
		}

		// On failure: drop the eager subscription without firing
		// `disposeSession`. The server-side empty-session GC will clean up
		// the provisional session if it remains; we lean on the GC rather
		// than risking a double-dispose race on transient failures.
		newSession.graduate();
		this._abandonNewSession(newSession.sessionId, 'sendFailed', newSession);
		this._onDidChangeSessions.fire({ added: [], removed: [skeleton], changed: [] });
		const errorDetails = endedResponse?.result?.errorDetails;
		if (endedResponse && (endedResponse.isCanceled || !errorDetails)) {
			// The request was cancelled, or declined before it was sent, such as when its folder isn't trusted.
			throw new CancellationError();
		}
		throw new Error(errorDetails?.message ?? localize('sessionNotCommitted', "Agent host session was not committed."));
	}

	/** Localized error message when sendRequest is invoked without a connection. Subclasses can override. */
	protected _notConnectedSendErrorMessage(): string {
		return localize('notConnectedSend', "Cannot send request: not connected to agent host.");
	}

	// -- Session config plumbing ---------------------------------------------

	/**
	 * When a session transitions from untitled (new) to committed (running),
	 * carry over the full resolved config (schema + values) so consumers like
	 * the session-settings JSONC editor can round-trip non-mutable values
	 * (`isolation`, `branch`, …) through a replace dispatch. Mutable-vs-readonly
	 * behavior is still driven off the per-property `sessionMutable` flag.
	 * `sentConfig`, when given, is the config the host received with the first
	 * request, rather than the draft's current one.
	 */
	private _preserveNewSessionConfig(newSession: NewSession, committedSessionId: string, sentConfig?: ResolveSessionConfigResult): void {
		const config = sentConfig ?? newSession.getConfig();
		if (config && Object.keys(config.schema.properties).length > 0) {
			this._runningSessionConfigs.set(committedSessionId, {
				schema: { type: 'object', properties: { ...config.schema.properties } },
				values: { ...config.values },
			});
		}

		this._applyWorktreeIsolation(committedSessionId, config?.values);
	}

	private _preserveNewSessionModelSelection(
		committedAdapter: AgentHostSessionAdapter,
		modelId: string,
		source: ChatModelSource,
		modelConfiguration: IAutomationSessionTemplate['modelConfiguration'],
	): void {
		if (modelConfiguration !== undefined) {
			this._getRunningModelConfigurations(committedAdapter.sessionId).set(committedAdapter.resource.toString(), new AutomationModelConfiguration(this._languageModelsService, {
				modelId,
				modelConfiguration,
			}, true));
		}
		committedAdapter.setChatModelId(committedAdapter.resource, modelId, source);
	}

	protected _sessionKeyFromChatId(chatId: string): string | undefined {
		const prefix = `${this.id}:`;
		const resourceStr = chatId.startsWith(prefix) ? chatId.substring(prefix.length) : chatId;
		try {
			return this._sessionCache.getKeyIgnoringFragment(URI.parse(resourceStr));
		} catch {
			return undefined;
		}
	}

	private _acquireSessionChatDetails(sessionId: string): IDisposable {
		const rawId = this._sessionKeyFromChatId(sessionId);
		if (!rawId || !this._sessionCache.has(rawId)) {
			return Disposable.None;
		}
		return this._sessionChatDetailsReferences.acquire(sessionId);
	}

	/**
	 * Guesses which of a session's chats an operation meant, for APIs that are keyed by session id
	 * alone and so cannot say.
	 *
	 * A guess, not an answer: it reads whichever session is globally active, so an operation on a
	 * visible peer chat that is not the active one lands on the wrong conversation. Callers that
	 * can name their chat should take it as a parameter instead, as
	 * {@link ISessionsProvider.setModel} does.
	 */
	private _activeChatResource(session: AgentHostSessionAdapter): URI {
		const focusedHost = this._focusedSessionHostService.focusedHost.get();
		return focusedHost.session.get()?.sessionId === session.sessionId ? focusedHost.chat.get()?.resource ?? session.resource : session.resource;
	}

	// -- Lazy session-state subscription seeding -----------------------------

	/**
	 * Idle window before a lazily-created session-state subscription is
	 * released. Each call to {@link _keepSessionStateAlive} resets the timer.
	 * Long enough to absorb the open→config-picker churn while a session view
	 * is active; short enough that closed sessions release within a minute or
	 * so, allowing the agent host to evict their cached restored state.
	 */
	private static readonly SESSION_STATE_SUBSCRIPTION_IDLE_MS = 30_000;
	private static readonly CHAT_MODEL_RETENTION_MS = 10_000;

	private _keepAgentMergeSessionStateAlive(sessionId: string): void {
		if (this._store.isDisposed || this._isSessionDisabledByPolicy(sessionId)) {
			return;
		}
		this._agentMergeSessionStateIdleTimers.deleteAndDispose(sessionId);
		if (this._agentMergeSessionStateSubscriptions.has(sessionId)) {
			return;
		}
		const connection = this.connection;
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!connection || !rawId || !cached || readSessionEhcliAdoptable(this._metadataBySession.get(rawId)?._meta)) {
			return;
		}
		const ref = connection.getSubscription(StateComponents.Session, cached.backendUri, 'BaseAgentHostSessionsProvider.agentMergeState');
		if (ref.object.value instanceof Error) {
			ref.dispose();
			return;
		}
		const store = new DisposableStore();
		store.add(ref);
		store.add(ref.object.onDidChange(state => this._applySessionStateUpdate(sessionId, state)));
		const onDidError = ref.object.onDidError;
		if (onDidError) {
			store.add(onDidError(() => {
				if (this._agentMergeSessionStateSubscriptions.get(sessionId) === store) {
					this._agentMergeSessionStateIdleTimers.deleteAndDispose(sessionId);
					this._agentMergeSessionStateSubscriptions.deleteAndDispose(sessionId);
				}
			}));
		}
		this._agentMergeSessionStateSubscriptions.set(sessionId, store);
		const value = ref.object.value;
		if (value && !(value instanceof Error)) {
			this._applySessionStateUpdate(sessionId, value);
		}
	}

	private _scheduleAgentMergeSessionStateIdleRelease(sessionId: string): void {
		if (this._observedAgentMergeSessionStates.has(sessionId) || !this._agentMergeSessionStateSubscriptions.has(sessionId)) {
			return;
		}
		this._agentMergeSessionStateIdleTimers.set(sessionId, disposableTimeout(() => {
			this._agentMergeSessionStateIdleTimers.deleteAndDispose(sessionId);
			this._agentMergeSessionStateSubscriptions.deleteAndDispose(sessionId);
		}, BaseAgentHostSessionsProvider.SESSION_STATE_SUBSCRIPTION_IDLE_MS));
	}

	/**
	 * Pin the state subscription of every currently-visible session (so
	 * host-driven catalog changes flow into `cached.chats` while it is on
	 * screen) and resume the idle-release timer for sessions that have left the
	 * viewport. Driven reactively by the shown sessions of {@link ISessionHostService.hosts}.
	 */
	private _syncVisibleSessionStatePins(reader: IReader): void {
		const visible = readShownSessions(this._sessionHostService, reader);
		const nowVisible = new Set<string>();
		for (const { session } of visible) {
			for (const cached of this._sessionCache.values()) {
				if (isEqual(cached.resource, session.resource)) {
					nowVisible.add(cached.sessionId);
					break;
				}
			}
		}
		// Pin visible sessions: hold the subscription open, cancelling any pending
		// idle release. All operations are idempotent, so re-running per tick also
		// recovers a subscription that could not be created earlier (e.g. a remote
		// provider that was momentarily disconnected).
		for (const sessionId of nowVisible) {
			this._pinnedSessionStates.add(sessionId);
			this._ensureSessionStateSubscription(sessionId);
			this._sessionStateIdleTimers.deleteAndDispose(sessionId);
		}
		// Unpin sessions that have left the viewport: resume the idle-release
		// timer so the agent host can eventually evict their restored state.
		for (const sessionId of [...this._pinnedSessionStates]) {
			if (!nowVisible.has(sessionId)) {
				this._pinnedSessionStates.delete(sessionId);
				this._keepSessionStateAlive(sessionId, false);
			}
		}
	}

	/** Holds the own-config subscription of each visible session's active chat, so its picker never re-resolves while shown. */
	private _syncActiveChatConfigPins(reader: IReader, visible: readonly IShownSession[]): void {
		const pinned = new Map<string, string>();
		for (const { session, chat } of visible) {
			// Only this provider's running sessions whose host lets a chat set values for itself,
			// or whose active chat is backed by another agent and so has a config of its own.
			const config = this._runningSessionConfigs.get(session.sessionId);
			if (!config) {
				continue;
			}
			const chatResource = chat?.resource ?? session.mainChat.read(reader).resource;
			if (!(hasChatConfigProperties(config.schema) || this._chatUsesOwnAgent(session.sessionId, chatResource))) {
				continue;
			}
			// The chat and, for a subagent, the chats that spawned it; only chats the session's catalog lists,
			// so a chat the host does not know (yet) is never subscribed.
			const catalog = this._lastSessionStates.get(session.sessionId)?.chats;
			for (const backendChat of this._getChatConfigChain(session.sessionId, chatResource)) {
				if (catalog?.some(summary => summary.resource === backendChat)) {
					pinned.set(backendChat, session.sessionId);
				}
			}
		}
		for (const backendChat of [...this._pinnedChatConfigs]) {
			if (!pinned.has(backendChat)) {
				this._pinnedChatConfigs.delete(backendChat);
				if (this._chatConfigSubscriptions.has(backendChat)) {
					this._armChatConfigIdleTimer(backendChat);
				}
			}
		}
		for (const [backendChat, sessionId] of pinned) {
			this._pinnedChatConfigs.add(backendChat);
			this._keepChatConfigAlive(sessionId, backendChat);
		}
	}

	/**
	 * Keeps the picker selection of each shown chat in step with its `ChatState.draft.agent`, which
	 * another client or the host can change. Only shown chats are followed: their composers already
	 * subscribe the chat, so following them fetches no transcript of its own.
	 */
	private _syncDraftAgentFollowers(reader: IReader, visible: readonly IShownSession[]): void {
		// A shown chat's backend chat can become known only when its session state arrives.
		this._backendSessionsChanged.read(reader);
		const connection = this.connection;
		if (connection !== this._draftAgentFollowersConnection) {
			this._draftAgentFollowers.clearAndDisposeAll();
			this._draftAgentFollowersConnection = connection;
		}
		const followed = new Map<string, { readonly sessionId: string; readonly chatResource: URI; readonly backendChat: URI }>();
		for (const { session, chat } of connection ? visible : []) {
			if (session.providerId !== this.id) {
				continue;
			}
			// Without a chat, the shown chat is the session's default chat, which its resource addresses.
			const chatResource = chat?.resource ?? session.resource;
			const backendChat = this.getBackendChatResource(chatResource);
			// Only chats the session's catalog lists, so a chat the host does not know (yet) is never subscribed.
			if (backendChat && this._lastSessionStates.get(session.sessionId)?.chats.some(summary => summary.resource === backendChat.toString())) {
				followed.set(`${chatResource.toString()}\n${backendChat.toString()}`, { sessionId: session.sessionId, chatResource, backendChat });
			}
		}
		for (const key of [...this._draftAgentFollowers.keys()]) {
			if (!followed.has(key)) {
				this._draftAgentFollowers.deleteAndDispose(key);
			}
		}
		for (const [key, { sessionId, chatResource, backendChat }] of followed) {
			if (connection && !this._draftAgentFollowers.has(key)) {
				this._draftAgentFollowers.set(key, this._followDraftAgent(connection, sessionId, chatResource, backendChat));
			}
		}
	}

	/**
	 * Applies each change of the chat's draft agent to its picker selection. A draft that is
	 * cleared (on send) or keeps its agent carries no new selection, so a selection made in this
	 * window is not reverted while its own draft sync is pending. A running chat that is shown
	 * again also takes the agent its draft got while it was hidden; a new session's draft does
	 * not, as its picker holds the selection until the first send.
	 */
	private _followDraftAgent(connection: IAgentConnection, sessionId: string, chatResource: URI, backendChat: URI): IDisposable {
		const store = new DisposableStore();
		const chat = store.add(connection.getSubscription(StateComponents.Chat, backendChat, 'BaseAgentHostSessionsProvider.draftAgentFollower')).object;
		const apply = (draft: Message) => {
			const agentUri = draft.agent && connection.resourceUris.fromAgentHost(URI.parse(draft.agent.uri)).toString();
			const agent = agentUri ? { uri: agentUri, name: '' } : undefined;
			const newSession = this._getNewSession(sessionId);
			if (newSession) {
				if (newSession.getSelectedAgent()?.uri !== agentUri) {
					this.setAgent(sessionId, agent);
				}
				return;
			}
			const rawId = this._sessionKeyFromChatId(sessionId);
			const cached = rawId ? this._sessionCache.get(rawId) : undefined;
			if (cached && cached.getChatMode(chatResource)?.id !== agentUri) {
				cached.setChatAgent(chatResource, agent);
				this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
			}
		};
		let lastDraft = chat.value instanceof Error ? undefined : chat.value?.draft;
		if (lastDraft && !this._getNewSession(sessionId)) {
			apply(lastDraft);
		}
		store.add(chat.onDidChange(state => {
			const draft = state.draft;
			if (!draft || draft === lastDraft) {
				return;
			}
			const previous = lastDraft;
			lastDraft = draft;
			if (previous && previous.agent?.uri === draft.agent?.uri) {
				return;
			}
			apply(draft);
		}));
		return store;
	}

	/**
	 * Bump the idle-release timer for `sessionId` and lazily create the
	 * underlying subscription if needed. Called from query paths
	 * ({@link getSessionByResource}, {@link getSessionConfig}) that depend on
	 * `_runningSessionConfigs` / `_meta` being in sync but cannot themselves
	 * own a subscription handle.
	 */
	private _keepSessionStateAlive(sessionId: string, hydrateDraft = true): void {
		this._ensureSessionStateSubscription(sessionId, hydrateDraft);
		if (!this._sessionStateSubscriptions.has(sessionId)) {
			return;
		}
		// A visible session's subscription is pinned open.
		if (this._pinnedSessionStates.has(sessionId) || this._sessionChatDetailsReferences.hasReferences(sessionId)) {
			this._sessionStateIdleTimers.deleteAndDispose(sessionId);
			return;
		}
		this._sessionStateIdleTimers.set(
			sessionId,
			disposableTimeout(
				() => {
					this._sessionStateIdleTimers.deleteAndDispose(sessionId);
					this._sessionStateSubscriptions.deleteAndDispose(sessionId);
					this._hydrationRequestedSessions.delete(sessionId);
				},
				BaseAgentHostSessionsProvider.SESSION_STATE_SUBSCRIPTION_IDLE_MS,
			),
		);
	}

	private _keepChatSessionStateAlive(chatChannel: string): void {
		for (const cached of this._sessionCache.values()) {
			if (cached.ownsBackendChat(chatChannel)) {
				this._keepSessionStateAlive(cached.sessionId);
				return;
			}
		}
	}

	/**
	 * Lazily acquire a session-state subscription for `sessionId` so that
	 * `_runningSessionConfigs` is seeded from the AHP `SessionState.config`
	 * snapshot. Safe to call repeatedly — no-op once a subscription exists.
	 *
	 * The subscription is reference-counted by {@link IAgentConnection.getSubscription},
	 * so when the session handler is also subscribed (chat content open) this
	 * shares the existing wire subscription rather than opening a new one.
	 *
	 * `hydrateDraft` also restores the draft agent and model, which subscribes the
	 * session's default chat. Passive observers such as session-list rows must
	 * pass `false`: a chat snapshot carries the whole transcript, and fetching it
	 * for chats that are not open delays the chat the user is looking at.
	 */
	private _ensureSessionStateSubscription(sessionId: string, hydrateDraft = true): void {
		if (this._isSessionDisabledByPolicy(sessionId)) {
			return;
		}
		if (!this._sessionStateSubscriptions.has(sessionId)) {
			this._openSessionStateSubscription(sessionId);
		}
		if (hydrateDraft) {
			this._hydrationRequestedSessions.add(sessionId);
			this._ensureDraftHydration(sessionId);
		}
	}

	private _openSessionStateSubscription(sessionId: string): void {
		const connection = this.connection;
		// A disposed provider, such as one released while nothing shows its sessions, holds none: its sessions can still be read
		if (!connection || this._store.isDisposed) {
			return;
		}
		const rawId = this._sessionKeyFromChatId(sessionId);
		if (!rawId) {
			return;
		}
		// A surfaced-but-un-adopted legacy Copilot CLI session must NOT be
		// subscribed passively: subscribing its session/chat channel triggers an
		// agent-host restore, which adopts (migrates) it. Migration must happen
		// only when the user explicitly opens the session. It renders read-only
		// from its summary until then; the marker clears once it is adopted.
		if (readSessionEhcliAdoptable(this._metadataBySession.get(rawId)?._meta)) {
			return;
		}
		const cached = this._sessionCache.get(rawId);
		if (!cached) {
			return;
		}
		const chatCatalogLoading = this._getChatCatalogLoading(rawId);
		if (!this._lastSessionStates.has(sessionId)) {
			chatCatalogLoading.set(true, undefined);
		}
		const sessionUri = cached.backendUri;
		const ref = connection.getSubscription(StateComponents.Session, sessionUri, 'BaseAgentHostSessionsProvider.summary');
		// Do not cache failures, so a later pin can retry sessions addressed before host creation.
		if (ref.object.value instanceof Error) {
			chatCatalogLoading.set(false, undefined);
			ref.dispose();
			return;
		}
		const store = new DisposableStore();
		// Releasing this subscription removes the client on the host, so the next activation must republish.
		store.add(toDisposable(() => this._lastPublishedActiveClients.delete(sessionUri.toString())));
		store.add(ref);
		store.add(ref.object.onDidChange(state => {
			this._sessionStateErrorRetries.delete(sessionId);
			this._applySessionStateUpdate(sessionId, state);
		}));
		// A subscribe that fails after this point settles via `onDidError`, never `onDidChange`.
		// Skip retrying when the host authoritatively reports `AHP_SESSION_NOT_FOUND`, and cap
		// transient error retries at `MAX_SESSION_STATE_ERROR_RETRIES` while chat details are
		// actively observed. Subsequent recovery occurs on host start/reconnect, visibility pin
		// changes, `ChatTurnComplete`, or `_keepSessionStateAlive` queries.
		const onDidError = ref.object.onDidError;
		if (onDidError) {
			store.add(onDidError(error => {
				chatCatalogLoading.set(false, undefined);
				if (this._sessionStateSubscriptions.get(sessionId) === store) {
					this._sessionStateSubscriptions.deleteAndDispose(sessionId);
					if (!this._sessionChatDetailsReferences.hasReferences(sessionId) || (error instanceof ProtocolError && error.code === AHP_SESSION_NOT_FOUND)) {
						this._hydrationRequestedSessions.delete(sessionId);
						return;
					}
					const retries = this._sessionStateErrorRetries.get(sessionId) ?? 0;
					if (retries < BaseAgentHostSessionsProvider.MAX_SESSION_STATE_ERROR_RETRIES) {
						this._sessionStateErrorRetries.set(sessionId, retries + 1);
						queueMicrotask(() => {
							if (!this._store.isDisposed && this._sessionChatDetailsReferences.hasReferences(sessionId)) {
								this._ensureSessionStateSubscription(sessionId, this._hydrationRequestedSessions.has(sessionId));
							}
						});
					}
				}
			}));
		}
		this._sessionStateSubscriptions.set(sessionId, store);
		this._pendingDraftHydrations.set(store, ref.object);

		const value = ref.object.value;
		if (value && !(value instanceof Error)) {
			this._sessionStateErrorRetries.delete(sessionId);
			this._applySessionStateUpdate(sessionId, value);
		}
	}

	/**
	 * Start the one-shot draft agent/model hydration for the session's current
	 * state subscription, if it has not started yet. The hydration lives in the
	 * subscription's store, so a re-created subscription hydrates again on demand.
	 */
	private _ensureDraftHydration(sessionId: string): void {
		const store = this._sessionStateSubscriptions.get(sessionId);
		const session = store ? this._pendingDraftHydrations.get(store) : undefined;
		const connection = this.connection;
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (!store || !session || !connection || !cached) {
			return;
		}
		this._pendingDraftHydrations.delete(store);
		this._whenBackendDefaultChat(cached.backendUri, session, store, defaultChat => {
			this._hydrateAgentFromDraft(connection, cached, defaultChat, store);
			this._hydrateModelFromDraft(connection, cached, defaultChat, store);
		});
	}

	/**
	 * Runs `callback` once with the session's default chat: now when it is known,
	 * otherwise when the session state, which may not be hydrated yet, advertises one.
	 */
	private _whenBackendDefaultChat(sessionUri: URI, session: IAgentSubscription<SessionState>, store: DisposableStore, callback: (defaultChat: string) => void): void {
		const known = this._backendDefaultChat(sessionUri, undefined);
		if (known !== undefined) {
			callback(known);
			return;
		}
		const listener = store.add(new MutableDisposable());
		listener.value = session.onDidChange(state => {
			if (state.defaultChat !== undefined) {
				listener.clear();
				callback(state.defaultChat);
			}
		});
	}

	/**
	 * Resume hydration: when a session is (re)loaded and its adapter has no agent
	 * selected, restore the persisted selection from the default chat's
	 * `ChatState.draft.agent` and mirror it onto `session.mode` (the picker's
	 * source of truth).
	 *
	 * The agent is persisted on the chat channel — the session channel
	 * ({@link SessionState}) carries no draft — so we briefly observe the default
	 * chat's state until its draft agent arrives. The subscription is shared and
	 * ref-counted with the chat session handler (no extra wire cost) and lives for
	 * the session-state store's lifetime. Hydration is one-shot: the observer
	 * stops as soon as `mode` is set — by us here, or by a concurrent graduation
	 * seed or user pick (guarded inside
	 * {@link AgentHostSessionAdapter.hydrateSelectedAgent}) — so it neither leaks,
	 * overrides a later selection, nor keeps re-running on every chat update.
	 */
	private _hydrateAgentFromDraft(connection: IAgentConnection, cached: AgentHostSessionAdapter, defaultChat: string, store: DisposableStore): void {
		if (cached.mode.get() !== undefined) {
			return;
		}
		const chatRef = connection.getSubscription(StateComponents.Chat, URI.parse(defaultChat), 'BaseAgentHostSessionsProvider.draftAgent');
		store.add(chatRef);
		const listener = store.add(new MutableDisposable());
		const tryHydrate = () => {
			if (cached.mode.get() === undefined) {
				const chatState = chatRef.object.value;
				const agentUri = chatState && !(chatState instanceof Error) ? chatState.draft?.agent?.uri : undefined;
				if (agentUri) {
					cached.hydrateSelectedAgent(connection.resourceUris.fromAgentHost(URI.parse(agentUri)).toString());
				}
			}
			if (cached.mode.get() !== undefined) {
				listener.clear(); // hydration is one-shot; stop observing
			}
		};
		listener.value = chatRef.object.onDidChange(() => tryHydrate());
		tryHydrate();
	}

	/**
	 * Resume hydration for the model, mirroring {@link _hydrateAgentFromDraft}.
	 *
	 * A reloaded session reports `modelId === undefined` until something tells it otherwise, and an
	 * undefined model reads as "this conversation has never chosen one" — which invites model
	 * selection to seed it from a profile-wide preference and write that through to the backend.
	 * The model the session was actually running on is on the default chat's `ChatState.draft`, so
	 * it is read back the same way the draft agent is.
	 *
	 * One-shot and guarded inside {@link AgentHostSessionAdapter.hydrateSelectedModel}, so it
	 * neither leaks nor overrides a selection made in the meantime.
	 */
	private _hydrateModelFromDraft(connection: IAgentConnection, cached: AgentHostSessionAdapter, defaultChat: string, store: DisposableStore): void {
		if (cached.modelId.get() !== undefined) {
			return;
		}
		const chatRef = connection.getSubscription(StateComponents.Chat, URI.parse(defaultChat), 'BaseAgentHostSessionsProvider.draftModel');
		store.add(chatRef);
		const listener = store.add(new MutableDisposable());
		const tryHydrate = () => {
			if (cached.modelId.get() === undefined) {
				const chatState = chatRef.object.value;
				const model = chatState && !(chatState instanceof Error) ? chatState.draft?.model : undefined;
				if (model) {
					if (model.config !== undefined) {
						const modelId = `${cached.getChatModelScheme(cached.resource)}:${model.id}`;
						this._getRunningModelConfigurations(cached.sessionId).set(cached.resource.toString(), new AutomationModelConfiguration(this._languageModelsService, {
							modelId,
							modelConfiguration: model.config,
						}, true));
					}
					cached.hydrateSelectedModel(model);
				}
			}
			if (cached.modelId.get() !== undefined) {
				listener.clear(); // hydration is one-shot; stop observing
			}
		};
		listener.value = chatRef.object.onDidChange(() => tryHydrate());
		tryHydrate();
	}

	/**
	 * Fan-out for AHP `SessionState` snapshots: keeps both the running
	 * session config and the cached adapter's `_meta` (e.g. git state) in
	 * sync.
	 */
	private _applySessionStateUpdate(sessionId: string, state: SessionState): void {
		const previous = this._lastSessionStates.get(sessionId);
		// Any folder's Agent Merge settings, including those written by earlier versions.
		const agentMergeSettings = () => [...readAgentMergeFolderStates(this._getAgentMergeValues(sessionId), '').entries()]
			.map(([key, folderState]) => ({ key, enabled: folderState.enabled, overrides: folderState.overrides }));
		const previousAgentMergeSettings = agentMergeSettings();
		this._lastSessionStates.set(sessionId, state);
		this._backendSessionsChanged.trigger(undefined);
		if (previous?.chats !== state.chats) {
			this._onDidChangeChatCatalogs.trigger(undefined);
		}
		this._updateAgentMergeFolders(sessionId, state);
		const agentMergeSettingsChanged = !structuralEquals(previousAgentMergeSettings, agentMergeSettings());
		// Only fire when the inputs to `getCustomAgents` actually change.
		// `SessionState` updates fire for every turn-status / activity / meta
		// change too — firing on all of them caused excessive picker
		// recomputes (and a feedback loop with `setAgent`).
		if (!previous || customizationsChanged(previous, state)) {
			this._reconcileAgentFromState(sessionId, state);
			this._onDidChangeCustomAgents.fire();
			const key = this._sessionKeyFromChatId(sessionId);
			this._onDidChangeCustomizations.fire(key ? this._sessionCache.get(key) : undefined);
		}
		this._seedRunningConfigFromState(sessionId, state);
		if (!structuralEquals(readSessionSandboxPolicy(previous), readSessionSandboxPolicy(state)) || !sandboxStateEquals(previous, state)) {
			this._onDidChangeSessionConfig.fire(sessionId);
		}
		this._applySessionMetadataFromState(sessionId, state, previous);
		const rawId = this._sessionKeyFromChatId(sessionId);
		this._applyChatCatalogFromState(sessionId, state);
		if (rawId) {
			this._chatCatalogLoading.get(rawId)?.set(false, undefined);
		}
		if (agentMergeSettingsChanged) {
			this._onDidChangeAgentMergeSessionState.fire(sessionId);
			// The host turns Agent Merge on without this window's workspace check exclusions, as on pull request creation.
			queueMicrotask(() => void this._syncAgentMergeReadyIgnoredChecks(sessionId, true));
		}
	}

	/**
	 * Rebase the cached running adapter's selected agent against the host's agent
	 * list from an AHP {@link SessionState}, before the picker is notified. A
	 * session that has moved into an isolated worktree keeps its selection instead
	 * of resetting to the default once the host starts reporting worktree-pathed
	 * agents. See {@link AgentHostSessionAdapter.reconcileSelectedAgent}.
	 */
	private _reconcileAgentFromState(sessionId: string, state: SessionState): void {
		const rawId = this._sessionKeyFromChatId(sessionId);
		if (!rawId) {
			return;
		}
		const cached = this._sessionCache.get(rawId);
		if (!cached) {
			return;
		}
		const previous = cached.mode.get()?.id;
		cached.reconcileSelectedAgent(getEffectiveAgents(state.customizations));
		const rebased = cached.mode.get()?.id;
		if (previous && rebased && previous !== rebased) {
			const inputModel = this._chatService.getSession(cached.mainChat.get().resource)?.inputModel;
			if (inputModel?.state.get()?.mode.id === previous) {
				inputModel.setState({ mode: { id: rebased, kind: ChatModeKind.Agent } });
			}
		}
	}

	/**
	 * Reconcile the per-chat catalog of the cached running adapter from an AHP
	 * {@link SessionState}. The adapter exposes `chats`/`mainChat` as
	 * observables, so updating them here is enough for the chat-tab UI to
	 * re-render reactively.
	 */
	private _applyChatCatalogFromState(sessionId: string, state: SessionState): void {
		const rawId = this._sessionKeyFromChatId(sessionId);
		if (!rawId) {
			return;
		}
		const cached = this._sessionCache.get(rawId);
		if (!cached) {
			return;
		}
		cached.applyChatCatalog(state);
		this._cacheDirty = true;
		// Chat order reaches consumers through the `chats` observable, not `onDidChangeSessions`: this runs
		// while session lists observe chat details during rendering, and a session change would re-enter them.
	}

	/**
	 * NewSession variant of {@link _applySessionStateUpdate}: writes the
	 * customizations subset and applies git/GitHub metadata to the draft
	 * workspace. Skips {@link _seedRunningConfigFromState} because NewSession
	 * owns its own config via `NewSession._config`.
	 */
	private _handleNewSessionStateUpdate(sessionId: string, state: SessionState): void {
		const previous = this._lastSessionStates.get(sessionId);
		this._lastSessionStates.set(sessionId, state);
		this._backendSessionsChanged.trigger(undefined);
		const newSession = this._newSessions.get(sessionId);
		const previousRepository = newSession?.session.workspace.get()?.folders[0]?.gitRepository;
		// One update of the draft's workspace for its first folder and the others
		transaction(tx => {
			newSession?.applySessionMeta(state._meta, state.workingDirectories?.[0], tx);
			newSession?.applyFolderState(state._meta, tx);
		});
		const repository = newSession?.session.workspace.get()?.folders[0]?.gitRepository;
		const previousDefaultBranchName = previousRepository?.defaultRemoteBranchName ?? previousRepository?.defaultBranchName;
		const defaultBranchName = repository?.defaultRemoteBranchName ?? repository?.defaultBranchName;
		if (newSession) {
			for (const [isolation, previousBranchName, branchName] of [
				['folder', previousRepository?.branchName, repository?.branchName],
				['worktree', previousDefaultBranchName, defaultBranchName],
			] as const) {
				if (branchName !== undefined && branchName !== previousBranchName) {
					void this._syncDraftBranch(newSession, isolation, branchName).catch(error => {
						if (this._getNewSession(sessionId) === newSession) {
							this._logService.warn(`[${this.id}] Failed to select the ${isolation} branch for ${sessionId}: ${error}`);
						}
					});
				}
			}
		}
		if (!structuralEquals(readSessionSandboxPolicy(previous), readSessionSandboxPolicy(state)) || !sandboxStateEquals(previous, state)) {
			this._onDidChangeSessionConfig.fire(sessionId);
		}
		if (!previous || customizationsChanged(previous, state)) {
			if (newSession) {
				this._restoreRememberedAgent(newSession);
				this._reconcileNewSessionAgent(newSession);
			}
			this._onDidChangeCustomAgents.fire();
			this._onDidChangeCustomizations.fire(newSession?.session);
		}
	}

	/**
	 * Folder drafts follow the checked-out branch while untouched worktree drafts
	 * use the repository's default branch.
	 */
	private async _syncDraftBranch(newSession: NewSession, isolation: SessionIsolation, branchName: string): Promise<void> {
		if (newSession.isResolvingConfig.get()) {
			await waitForState(newSession.isResolvingConfig, resolving => !resolving, undefined, newSession.cancellationToken);
		}
		const getOutOfSyncBranchKey = (): string | undefined => {
			const config = newSession.getConfig();
			if (!config || this._getNewSession(newSession.sessionId) !== newSession) {
				return undefined;
			}
			const workspace = getSessionWorkspaceProperties(config.schema);
			if (!workspace.baseBranch || !isSessionConfigWritable(workspace.baseBranch.schema, true)
				|| readSessionIsolation(workspace.isolation, config.values[workspace.isolationKey]) !== isolation) {
				return undefined;
			}
			if (isolation === 'worktree' && (newSession.wasConfigValueExplicitlySet(workspace.baseBranch.key)
				|| Object.hasOwn(newSession.getInitialSessionTemplate()?.config ?? {}, workspace.baseBranch.key))) {
				return undefined;
			}
			const repository = newSession.session.workspace.get()?.folders[0]?.gitRepository;
			const repositoryBranchName = isolation === 'folder'
				? repository?.branchName
				: repository?.defaultRemoteBranchName ?? repository?.defaultBranchName;
			return repositoryBranchName === branchName && config.values[workspace.baseBranch.key] !== branchName
				? workspace.baseBranch.key
				: undefined;
		};
		const branchKey = getOutOfSyncBranchKey();
		if (!branchKey) {
			return;
		}
		newSession.beginResolveConfigSync();
		newSession.setConfigValue(branchKey, branchName);
		this._onDidChangeSessionConfig.fire(newSession.sessionId);
		await newSession.trackConfigResolution(this._refreshNewSessionConfig(newSession));
	}

	/**
	 * Cleanup sentinel from {@link NewSession.dispose}: drops the cached
	 * `_lastSessionStates` entry the new session contributed. Fires
	 * `_onDidChangeCustomAgents` so any open picker re-reads and falls
	 * back to the empty list rather than rendering stale agents.
	 */
	private _handleNewSessionStateGone(sessionId: string): void {
		if (this._lastSessionStates.delete(sessionId)) {
			this._backendSessionsChanged.trigger(undefined);
			this._onDidChangeCustomAgents.fire();
			this._onDidChangeCustomizations.fire();
		}
	}

	private _applySessionMetadataFromState(sessionId: string, state: SessionState, previous: SessionState | undefined): void {
		const rawId = this._sessionKeyFromChatId(sessionId);
		if (!rawId) {
			return;
		}
		const cached = this._sessionCache.get(rawId);
		if (!cached) {
			return;
		}

		const metadata: AgentHostSessionStateMetadata = {
			origin: state.origin,
			// Unchanged snapshot fields must not overwrite newer catalogue deltas.
			...(!equals(state.annotations, previous?.annotations) ? { annotations: state.annotations } : {}),
			...(!equals(state.project, previous?.project) ? {
				project: state.project ? {
					displayName: state.project.displayName,
					uri: this.mapProjectUri(URI.parse(state.project.uri)),
				} : undefined,
			} : {}),
			workingDirectories: state.workingDirectories?.map(directory => this.mapWorkingDirectoryUri(URI.parse(directory))),
			_meta: state._meta,
		};
		if (cached.applySessionStateMetadata(metadata, previous)) {
			this._cacheDirty = true;
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	/**
	 * Seed {@link _runningSessionConfigs} from the AHP `SessionState.config`
	 * snapshot. Keeps the full schema + values (including non-mutable ones)
	 * so consumers like the JSONC settings editor can round-trip all values
	 * through a replace dispatch. No-op if structurally equal to avoid spurious
	 * `onDidChangeSessionConfig` fires.
	 */
	private _seedRunningConfigFromState(sessionId: string, state: SessionState): void {
		const stateConfig = state.config;
		if (!stateConfig) {
			return;
		}
		if (Object.keys(stateConfig.schema.properties).length === 0) {
			return;
		}
		const existing = this._runningSessionConfigs.get(sessionId);
		let seeded: ResolveSessionConfigResult;
		if (existing && this._runningSessionConfigResolveSeq.has(sessionId)) {
			const values = { ...existing.values };
			for (const key of Object.keys(existing.schema.properties)) {
				if (Object.hasOwn(stateConfig.values, key)) {
					values[key] = stateConfig.values[key];
				}
			}
			seeded = {
				schema: { type: 'object', properties: { ...existing.schema.properties } },
				values,
			};
		} else {
			seeded = {
				schema: {
					type: 'object',
					properties: {
						...(existing?.schema.properties ?? {}),
						...stateConfig.schema.properties,
					},
				},
				values: {
					...(existing?.values ?? {}),
					...stateConfig.values,
				},
			};
		}
		if (existing && resolvedConfigsEqual(existing, seeded)) {
			const rawId = this._sessionKeyFromChatId(sessionId);
			const cached = rawId ? this._sessionCache.get(rawId) : undefined;
			if (cached) {
				this._syncSensitiveEditLocations(cached, 'ensure');
			}
			return;
		}
		this._runningSessionConfigs.set(sessionId, seeded);
		this._applyWorktreeIsolation(sessionId, seeded.values);
		this._onDidChangeSessionConfig.fire(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const cached = rawId ? this._sessionCache.get(rawId) : undefined;
		if (cached) {
			this._syncSensitiveEditLocations(cached, existing ? 'ensure' : 'replace');
		}
	}

	/** Mirrors a session's `isolation` pick onto its adapter. See {@link ISession.worktreePending}. */
	private _applyWorktreeIsolation(sessionId: string, values: Record<string, unknown> | undefined): void {
		const config = this._runningSessionConfigs.get(sessionId);
		const isolation = config && getSessionWorkspaceProperties(config.schema).isolation;
		const isolated = isolation ? readSessionIsolation(isolation, values?.[isolation.key]) === 'worktree' : isWorktreeIsolation(values);
		const rawId = this._sessionKeyFromChatId(sessionId);
		const adapter = rawId ? this._sessionCache.get(rawId) : undefined;
		adapter?.setWorktreeIsolation(isolated);
	}

	// -- Session cache management --------------------------------------------

	/**
	 * Opt in to persisting {@link _sessionCache} snapshots under `storageKey`.
	 * Subclasses call this at the **end** of their constructor — once the
	 * identity fields that {@link createAdapter}/{@link resourceSchemeForProvider}/
	 * {@link _adapterOptions} depend on are initialized — because the initial
	 * hydration builds adapters. This is why the base cannot auto-load in its
	 * own constructor. Persisted summaries are hydrated into {@link _sessionCache}
	 * immediately so {@link getSessions} returns them before the first
	 * `listSessions()` round-trip resolves.
	 *
	 * `legacyStorageKeys`, when given, are removed so stale entries are discarded.
	 */
	protected _enableSessionCachePersistence(storageKey: string, legacyStorageKeys?: string | readonly string[]): void {
		for (const legacyStorageKey of typeof legacyStorageKeys === 'string' ? [legacyStorageKeys] : legacyStorageKeys ?? []) {
			this._storageService.remove(legacyStorageKey, StorageScope.APPLICATION);
		}
		this._sessionCacheStorageKey = storageKey;
		this._loadCachedSessions();
	}

	/**
	 * Whether {@link _onDidChangeSessions} events should update the persistence
	 * bookkeeping ({@link _cacheDirty} + {@link _metadataBySession}). Default `true`;
	 * the remote provider overrides this to suspend tracking while its cached
	 * sessions are unpublished (offline), so the on-disk snapshot survives.
	 */
	protected _shouldTrackSessionCacheChanges(): boolean {
		return true;
	}

	/** Allows providers to migrate or reject cached metadata before constructing adapters. */
	protected _adoptCachedSessionMeta(meta: IAgentSessionMetadata): IAgentSessionMetadata | undefined {
		return this._adoptSessionMeta(meta);
	}

	static readCachedSessionReadStates(storageService: IStorageService, storageKey: string): ResourceMap<boolean> {
		const states = new ResourceMap<boolean>();
		const entries = storageService.getObject<readonly ISerializedSessionMetadata[]>(storageKey, StorageScope.APPLICATION);
		if (!Array.isArray(entries)) {
			return states;
		}
		for (const entry of entries) {
			const metadata = deserializeMetadata(entry);
			if (metadata?.status !== undefined) {
				states.set(metadata.session, (metadata.status & ProtocolSessionStatus.IsRead) !== 0);
			}
		}
		return states;
	}

	/** Load persisted session summaries into {@link _sessionCache}. */
	private _loadCachedSessions(): void {
		if (!this._sessionCacheStorageKey) {
			return;
		}
		const parsed = this._storageService.getObject(this._sessionCacheStorageKey, StorageScope.APPLICATION);
		if (!Array.isArray(parsed)) {
			return;
		}
		transaction(tx => this.batchBackendRegistrations(() => {
			for (const entry of parsed as readonly ISerializedSessionMetadata[]) {
				const deserialized = deserializeMetadata(entry);
				if (!deserialized) {
					continue;
				}
				const meta = this._adoptCachedSessionMeta(deserialized);
				if (!meta) {
					this._cacheDirty = true;
					continue;
				}
				const rawId = meta.session.toString();
				if (this._sessionCache.has(rawId)) {
					continue;
				}
				const cached = this.createAdapter(meta);
				if (entry.titleIsExplicit === true) {
					cached.setTitleFromUser(cached.title.get());
				}
				cached.discoveryMetadata = deserializeDiscoveryMetadata(entry.discovery, this._logService);
				if (cached.discoveryMetadata?.workspaceless !== undefined) {
					cached.setMeta(cached.sessionMeta);
				}
				this._sessionCache.set(rawId, cached);
				this._backendSessionsChanged.trigger(tx);
			}
		}));
	}

	/**
	 * Persist the current {@link _sessionCache} to storage, capping at
	 * {@link CACHED_SESSIONS_MAX_PER_HOST} most-recently-modified entries.
	 * Mutable fields are read from each adapter's observables and overlaid on
	 * top of the original metadata snapshot captured in {@link _metadataBySession}.
	 */
	protected rebindSessionResource(backendSession: URI): void {
		const rawId = backendSession.toString();
		const previous = this._sessionCache.get(rawId);
		const base = this._metadataBySession.get(rawId);
		if (!previous || !base || isEqual(previous.resource, this.sessionResource(backendSession, this.resourceSchemeForProvider(previous.agentProvider)))) {
			return;
		}
		const metadata = this._currentSessionMetadata(base, previous);
		const state = this._lastSessionStates.get(previous.sessionId);
		const model = previous.modelSelection;
		this._removeCachedSession(rawId);
		const replacement = this.createAdapter(metadata);
		replacement.discoveryMetadata = previous.discoveryMetadata;
		replacement.modelSelection = model;
		if (previous.titleIsExplicit) {
			replacement.setTitleFromUser(previous.title.get());
		}
		this._sessionCache.set(rawId, replacement);
		if (state) {
			this._applySessionStateUpdate(replacement.sessionId, state);
		}
		this._replaceSession({ from: previous, to: replacement });
		this._onDidChangeSessions.fire({ added: [replacement], removed: [previous], changed: [] });
		previous.dispose();
	}

	private _currentSessionMetadata(base: IAgentSessionMetadata, adapter: AgentHostSessionAdapter): IAgentSessionMetadata {
		return {
			...base,
			origin: adapter.origin,
			summary: adapter.title.get() || base.summary,
			modifiedTime: adapter.updatedAt.get().getTime(),
			changes: adapter.changesSummary.get(),
			project: adapter.project,
			chats: adapter.getCurrentChatMetadata(base.chats),
			workingDirectories: adapter.workingDirectories,
			status: withSessionStatusFlag(
				withSessionStatusFlag(base.status ?? ProtocolSessionStatus.Idle, ProtocolSessionStatus.IsRead, adapter.isRead.get()),
				ProtocolSessionStatus.IsArchived,
				adapter.isArchived.get()),
			_meta: adapter.sessionMeta,
		};
	}

	private _persistCache(): void {
		if (!this._sessionCacheStorageKey) {
			return;
		}
		const entries: ISerializedSessionMetadata[] = [];
		for (const [rawId, adapter] of this._sessionCache) {
			if (this._isUnpublishedDraft(adapter)) {
				continue;
			}
			const base = this._metadataBySession.get(rawId);
			if (!base) {
				continue;
			}
			entries.push(serializeMetadata(this._currentSessionMetadata(base, adapter), adapter.discoveryMetadata, adapter.titleIsExplicit));
		}
		if (entries.length === 0) {
			this._storageService.remove(this._sessionCacheStorageKey, StorageScope.APPLICATION);
			return;
		}
		entries.sort((a, b) => b.modifiedTime - a.modifiedTime);
		const limited = entries.slice(0, CACHED_SESSIONS_MAX_PER_HOST);
		this._storageService.store(this._sessionCacheStorageKey, JSON.stringify(limited), StorageScope.APPLICATION, StorageTarget.USER);
	}

	protected _ensureSessionCache(): void {
		if (this._cacheInitialized) {
			return;
		}
		// `_refreshSessions` owns `_cacheInitialized` — it flips it to `true`
		// only once `listSessions()` actually returns. A call that races
		// before the connection/auth is ready will fail and arm a retry
		// rather than permanently pinning an empty cache. Don't launch a new
		// refresh while one is already in flight or a backoff retry is already
		// scheduled — otherwise every synchronous `getSessions()` during the
		// failure window would hammer the agent/auth path and bypass the
		// backoff.
		if (this._currentSessionRefresh() || this._sessionRefreshRetry.value) {
			return;
		}
		this._refreshSessions();
	}

	/**
	 * Reconcile the session cache with the host's full listing. A call made
	 * while a listing is in flight on the current connection supersedes that
	 * listing's result and waits for one trailing listing shared by every call
	 * made in the meantime, so the applied result is never older than the call.
	 */
	protected _refreshSessions(announceExistingAsAdded = false): Promise<void> {
		const current = this._currentSessionRefresh();
		if (!current) {
			return this._startSessionRefresh(announceExistingAsAdded);
		}
		current.trailing = { announceExistingAsAdded: announceExistingAsAdded || !!current.trailing?.announceExistingAsAdded };
		return current.promise;
	}

	/**
	 * Like {@link _refreshSessions}, but shares a listing already in flight on
	 * the current connection instead of queueing a trailing one. For callers
	 * that need any listing from the current connection, such as startup.
	 * Resolves once the effective listing, including any trailing one, is applied.
	 */
	protected _joinSessionRefresh(): Promise<void> {
		return this._currentSessionRefresh()?.promise ?? this._startSessionRefresh(false);
	}

	private _currentSessionRefresh(): ISessionRefresh | undefined {
		const refresh = this._sessionRefresh;
		return refresh && refresh.connection === this.connection ? refresh : undefined;
	}

	private _startSessionRefresh(announceExistingAsAdded: boolean): Promise<void> {
		const connection = this.connection;
		if (!connection) {
			return Promise.resolve();
		}
		if (this._sessionRefresh?.trailing?.announceExistingAsAdded) {
			announceExistingAsAdded = true;
		}
		const refresh: ISessionRefresh = { connection, promise: Promise.resolve(), trailing: undefined };
		this._sessionRefresh = refresh;
		refresh.promise = this._listSessions(refresh, announceExistingAsAdded).finally(() => {
			if (this._sessionRefresh !== refresh) {
				return this._sessionRefresh?.promise;
			}
			this._sessionRefresh = undefined;
			if (!refresh.trailing || this._store.isDisposed) {
				return undefined;
			}
			return this._startSessionRefresh(refresh.trailing.announceExistingAsAdded);
		});
		return refresh.promise;
	}

	/** Whether a newer listing supersedes {@link refresh}, so its result must not be applied. */
	private _isSessionRefreshSuperseded(refresh: ISessionRefresh): boolean {
		return this._sessionRefresh !== refresh || !!refresh.trailing || this._store.isDisposed;
	}

	private async _listSessions(refresh: ISessionRefresh, announceExistingAsAdded: boolean): Promise<void> {
		// Cancel any pending retry; this attempt supersedes it.
		this._sessionRefreshRetry.clear();
		const connection = refresh.connection;
		let didList = false;
		try {
			const sessions = await connection.listSessions();
			didList = true;
			if (this._isSessionRefreshSuperseded(refresh)) {
				return;
			}
			// A successful return (even an empty list) means the cache is
			// authoritative. Mark it initialized and reset the backoff.
			this._cacheInitialized = true;
			this._sessionRefreshRetryDelay = BaseAgentHostSessionsProvider.SESSION_REFRESH_RETRY_MIN_MS;
			const currentKeys = new Set<string>();
			const listedAgentProviders = new Set<string>();
			const added: ISession[] = [];
			const changed: ISession[] = [];
			const failed: string[] = [];

			// Frontend session keys drop the fragment (it selects a chat), so register exact identities
			// first: a fragment row such as an older host's `<parent>#subagent/<id>` must not claim its
			// parent's key just because it was listed earlier.
			const ordered = [...sessions].sort((a, b) => Number(!!a.session.fragment) - Number(!!b.session.fragment));
			let createdAdapter = false;
			this.batchBackendRegistrations(() => {
				for (const rawMeta of ordered) {
					let rawId = rawMeta.session.toString();
					try {
						const meta = this._adoptSessionMeta(rawMeta);
						rawId = meta.session.toString();
						currentKeys.add(rawId);
						const agentProvider = meta.provider ?? AgentSession.provider(meta.session);
						if (agentProvider) {
							listedAgentProviders.add(agentProvider);
						}

						const existing = this._sessionCache.get(rawId);
						if (existing) {
							if (announceExistingAsAdded) {
								added.push(existing);
							}
							if (this.updateAdapter(existing, meta)) {
								changed.push(existing);
							}
						} else {
							const cached = this.createAdapter(meta);
							this._sessionCache.set(rawId, cached);
							createdAdapter = true;
							added.push(cached);
						}
					} catch (error) {
						// A listed session that failed to apply is not a deletion.
						currentKeys.add(rawId);
						const existing = this._sessionCache.get(rawId);
						const agentProvider = existing?.agentProvider ?? rawMeta.provider ?? AgentSession.provider(rawMeta.session);
						if (agentProvider) {
							listedAgentProviders.add(agentProvider);
						}
						if (announceExistingAsAdded && existing && !added.includes(existing)) {
							added.push(existing);
						}
						failed.push(`${rawId} (${error})`);
					}
				}
			});
			if (createdAdapter) {
				this._backendSessionsChanged.trigger(undefined);
			}
			if (failed.length > 0) {
				this._logService.warn(`[AgentHostSessionsProvider] Skipped ${failed.length} listed session(s) that could not be applied: ${failed.join(', ')}`);
			}

			const removed: ISession[] = [];
			this._onHostListedSessions(currentKeys);
			// Some hosts briefly omit just-sent eager sessions from listSessions.
			// Keep pending sessions visible until their sendRequest graduates them.
			const pendingRawIds = new Set([...this._pendingSessions.values()]
				.map(session => session.resource.toString()));
			// The host aggregates one listing across all of its agents, and an
			// agent that cannot enumerate yet (its SDK is not downloaded) can
			// contribute an empty list rather than failing. When other agents
			// did answer, a namespace with no row at all is therefore *unknown*
			// rather than empty, and evicting it would be a silent data loss —
			// `removed` discards the user's pins and group membership. A wholly
			// empty listing keeps the authoritative-empty contract, since an
			// agent that cannot answer at all rejects (and we never get here).
			// Real deletions still arrive through `deleteSessions` and the
			// `sessionRemoved` notification.
			const evictUnlistedAgents = listedAgentProviders.size === 0;
			for (const [key, cached] of this._sessionCache) {
				if (!currentKeys.has(key)) {
					if (this._newSessions.has(cached.sessionId)) {
						continue;
					}
					if (pendingRawIds.has(cached.resource.toString())) {
						continue;
					}
					if (!this._isSessionEvictable(key)) {
						continue;
					}
					if (!evictUnlistedAgents && !listedAgentProviders.has(cached.agentProvider)) {
						continue;
					}
					this._sessionCache.delete(key);
					this._unpublishedDraftSessions.delete(cached.resource);
					this._backendSessionsChanged.trigger(undefined);
					this._runningSessionConfigs.delete(cached.sessionId);
					this._sensitiveEditLocationsBySession.delete(cached.sessionId);
					this._runningSessionConfigResolveSeq.delete(cached.sessionId);
					this._runningModelConfigurations.deleteAndDispose(cached.sessionId);
					removed.push(cached);
				}
			}
			this._onHostReconciledSessions(new Set(this._sessionCache.keys()));
			this._sessionListVersion.set(this._sessionListVersion.get() + 1, undefined);

			if (added.length > 0 || removed.length > 0 || changed.length > 0) {
				this._onDidChangeSessions.fire({ added, removed, changed });
			}
			this._sessionListingApplied.trigger(undefined);
			this._syncActiveClient();
			for (const cached of removed) {
				(cached as AgentHostSessionAdapter).dispose();
			}
		} catch (err) {
			if (this._isSessionRefreshSuperseded(refresh)) {
				return;
			}
			if (didList) {
				// The host answered, so re-fetching would only replay this failure. Because the
				// backoff was already reset, retrying would poll the full listing every second.
				this._logService.error('[AgentHostSessionsProvider] Failed to apply listed sessions', err);
				return;
			}
			// The connection / agent may not be ready yet — e.g. the agent
			// throws `AHP_AUTH_REQUIRED` until its token is effective
			// server-side, or there's a transient offline/network error. We
			// must NOT mark the cache initialized (that would conflate a
			// failure with a genuinely-empty success and never recover), and
			// we deliberately do NOT pop a sign-in dialog just to render the
			// list. Instead, retry silently in the background with backoff.
			this._logService.trace(`[AgentHostSessionsProvider] listSessions failed; scheduling retry: ${err}`);
			this._scheduleSessionRefreshRetry(announceExistingAsAdded);
		}
	}

	/**
	 * Whether a cached session the host did not list may be evicted. Subclasses override this to
	 * protect a session that exists but that the host has not materialized yet.
	 */
	protected _isSessionEvictable(rawId: string): boolean {
		const cached = this._sessionCache.get(rawId);
		return !cached || !this._isAgentDisabledByPolicy(cached.agentProvider);
	}

	/** Raw ids the host listed, reported before eviction runs so subclasses can retire protections. */
	protected _onHostListedSessions(_rawIds: ReadonlySet<string>): void { }

	/** Raw ids retained after authoritative-list eviction and partial-provider guards have applied. */
	protected _onHostReconciledSessions(_rawIds: ReadonlySet<string>): void { }

	/**
	 * Arm a backoff retry of {@link _refreshSessions}. Used after a failed
	 * refresh so a transient startup failure self-heals without requiring an
	 * unrelated AHP event (a turn completing, a session being added) to force
	 * a re-fetch. Cancelled on the next successful refresh.
	 */
	private _scheduleSessionRefreshRetry(announceExistingAsAdded: boolean): void {
		const delay = this._sessionRefreshRetryDelay;
		this._sessionRefreshRetryDelay = Math.min(delay * 2, BaseAgentHostSessionsProvider.SESSION_REFRESH_RETRY_MAX_MS);
		this._sessionRefreshRetry.value = disposableTimeout(() => {
			this._refreshSessions(announceExistingAsAdded);
		}, delay);
	}

	/**
	 * Cancel any pending session-refresh retry, reset the backoff and abandon
	 * the listing in flight. Called by subclasses when the connection goes away
	 * (the stale timer would otherwise fire against a dead connection and no-op).
	 */
	protected _cancelSessionRefreshRetry(): void {
		this._sessionRefreshRetry.clear();
		this._sessionRefreshRetryDelay = BaseAgentHostSessionsProvider.SESSION_REFRESH_RETRY_MIN_MS;
		this._abandonSessionRefresh();
	}

	/**
	 * Discard the listing in flight, if any, so the next refresh lists afresh
	 * instead of sharing a response from a host that went away.
	 */
	protected _abandonSessionRefresh(): void {
		this._sessionRefresh = undefined;
	}


	/**
	 * Resolves the freshly committed backend session for an in-flight send.
	 * A committed session preserves the draft URI, preventing unrelated sessions from replacing it.
	 * Resolves `undefined` when the connection is lost, or when the first session listing applied after `requestEnded`
	 * settles doesn't include the session: the host announces a session when it starts its first request.
	 */
	private async _waitForNewSession(expectedScheme: string, ownRawId: string, token: CancellationToken, requestEnded?: Promise<unknown>): Promise<ISession | undefined> {
		const matches = (session: ISession): boolean => session.resource.scheme === expectedScheme && session.resource.path.substring(1) === ownRawId;
		const find = () => [...this._sessionCache.values()].find(matches);

		await this._refreshSessions();
		const immediate = find();
		if (immediate) {
			return immediate;
		}

		const waitDisposables = new DisposableStore();
		try {
			const sessionPromise = new Promise<ISession | undefined>((resolve) => {
				waitDisposables.add(this._onDidChangeSessionsImmediately(e => {
					const newSession = e.added.find(matches);
					if (newSession) {
						resolve(newSession);
					}
				}));
				waitDisposables.add(this.onConnectionLost(() => resolve(undefined)));
				// Only a listing applied after the request ended shows the host won't announce the session, so a failed listing
				// waits for its retry. A host announces a session whose first request failed just after that request's error.
				void requestEnded?.then(() => {
					if (!waitDisposables.isDisposed) {
						waitDisposables.add(runOnChange(this._sessionListingApplied, () => resolve(find())));
						void this._refreshSessions();
					}
				});
			});
			return await raceCancellationError(sessionPromise, token);
		} finally {
			waitDisposables.dispose();
		}
	}

	/**
	 * Wire AHP notification and action listeners on the given connection.
	 * Subclasses call this from their constructor (local) or `setConnection`
	 * (remote), passing a store that bounds the listeners' lifetime.
	 */
	protected _attachConnectionListeners(connection: IAgentConnection, store: DisposableStore): void {
		this._sessionConfigLeases.clear();
		store.add(toDisposable(() => this._sessionConfigLeases.clear()));
		this._lastPublishedActiveClients.clear();
		// Chat config subscriptions belong to the previous connection.
		this._chatConfigIdleTimers.clearAndDisposeAll();
		this._chatConfigSubscriptions.clearAndDisposeAll();
		this._failedChatConfigs.clear();
		this._onDidChangeChatConfigSubscriptions.trigger(undefined);
		// Draft agent followers subscribe chats of this connection; they follow again once the new connection's session states arrive.
		this._draftAgentFollowers.clearAndDisposeAll();
		this._draftAgentFollowersConnection = connection;
		store.add(toDisposable(() => {
			this._draftAgentFollowers.clearAndDisposeAll();
			this._draftAgentFollowersConnection = undefined;
		}));
		for (const sessionId of this._sessionChatDetailsReferences.activeSessionIds) {
			this._sessionStateErrorRetries.delete(sessionId);
			this._sessionStateIdleTimers.deleteAndDispose(sessionId);
			this._sessionStateSubscriptions.deleteAndDispose(sessionId);
			this._ensureSessionStateSubscription(sessionId, this._hydrationRequestedSessions.has(sessionId));
		}

		// The host looks for local clones of a repository among these, such as for checking out a pull request.
		if (connection.registerRecentFoldersProvider) {
			store.add(connection.registerRecentFoldersProvider(() => this.recentWorkspacesService.getWorkspaceCatalog(true)
				.filter(recent => recent.providerId === this.id)
				.flatMap(recent => recent.workspace.folders.map(folder => folder.root))));
		}

		store.add(connection.onDidNotification(n => {
			if (n.type === NotificationType.SessionAdded) {
				this._handleSessionAdded(n.summary);
			} else if (n.type === NotificationType.SessionRemoved) {
				this._handleSessionRemoved(n.session);
			} else if (n.type === NotificationType.SessionSummaryChanged) {
				this._handleSessionSummaryChanged(n.session, n.changes);
			} else if (n.type === NotificationType.Progress) {
				this._downloadProgress.handleProgress(n);
			}
		}));

		store.add(connection.onDidAction(e => {
			// A rejected action never reached host state, so it must not be applied
			// here. This does not roll back the dispatcher's own optimistic write:
			// the echo carries the value it already set.
			if (e.rejectionReason) {
				if (e.action.type === ActionType.SessionActiveClientSet && e.action.activeClient.clientId === connection.clientId) {
					const lastPublished = this._lastPublishedActiveClients.get(e.channel);
					if (lastPublished?.connection === connection && equals(lastPublished.activeClient, e.action.activeClient)) {
						this._lastPublishedActiveClients.delete(e.channel);
					}
				}
				return;
			}
			if (e.action.type === ActionType.ChatTurnComplete && isChatAction(e.action)) {
				this._keepChatSessionStateAlive(e.channel);
			} else if (e.action.type === ActionType.SessionTitleChanged && isSessionAction(e.action)) {
				this._handleTitleChanged(e.channel, e.action.title);
			} else if (e.action.type === ActionType.SessionIsArchivedChanged && isSessionAction(e.action)) {
				this._handleIsArchivedChanged(e.channel, e.action.isArchived);
			} else if (e.action.type === ActionType.SessionIsReadChanged && isSessionAction(e.action)) {
				this._handleIsReadChanged(e.channel, e.action.isRead);
			} else if (e.action.type === ActionType.SessionConfigChanged && isSessionAction(e.action)) {
				this._handleConfigChanged(e.channel, e.action.config, e.action.replace === true);
			} else if (e.action.type === ActionType.SessionMetaChanged && isSessionAction(e.action)) {
				this._handleSessionMetaChanged(e.channel, e.action._meta);
			} else if (e.action.type === ActionType.SessionActiveClientRemoved && e.action.clientId === connection.clientId) {
				this._lastPublishedActiveClients.delete(e.channel);
				const activeSession = this._focusedSessionHostService.focusedHost.get().session.get();
				const rawId = activeSession?.providerId === this.id ? this._sessionKeyFromChatId(activeSession.sessionId) : undefined;
				if (rawId && this._sessionCache.get(rawId)?.backendUri.toString() === e.channel) {
					this._syncActiveClient();
				}
			}
		}));
	}

	private _handleSessionAdded(summary: SessionSummary): void {
		const workingDirs = summary.workingDirectories?.map(d => this.mapWorkingDirectoryUri(URI.parse(d)));
		const rawMeta: IAgentSessionMetadata = {
			session: URI.parse(summary.resource),
			provider: summary.provider,
			origin: summary.origin,
			startTime: Date.parse(summary.createdAt),
			modifiedTime: Date.parse(summary.modifiedAt),
			summary: summary.title,
			activity: summary.activity,
			status: summary.status,
			...(summary.project ? {
				project: {
					displayName: summary.project.displayName,
					uri: this.mapProjectUri(URI.parse(summary.project.uri))
				}
			} : {}),
			workingDirectories: workingDirs,
			changes: summary.changes,
			annotations: summary.annotations,
			chats: chatMetadataFromSummary(summary, summary.defaultChat),
			// Carry `_meta` so a new adapter seeds its session-kind from it and an
			// existing one can be promoted by it.
			...(summary._meta !== undefined ? { _meta: summary._meta } : {}),
		};

		// Adopt before deriving the cache key so a host that addresses sessions under a different
		// scheme routes to the agent provider, as the refresh and persistence paths do.
		const meta = this._adoptSessionMeta(rawMeta);
		const rawId = meta.session.toString();

		const existing = this._sessionCache.get(rawId);
		if (existing) {
			if (this.updateAdapter(existing, meta)) {
				this._onDidChangeSessionsFromNotifications.fire({ added: [], removed: [], changed: [existing] });
			}
			this._syncActiveClient();
			return;
		}

		const cached = this.createAdapter(meta);
		this._sessionCache.set(rawId, cached);
		this._backendSessionsChanged.trigger(undefined);
		this._onDidChangeSessionsFromNotifications.fire({ added: [cached], removed: [], changed: [] });
		this._syncActiveClient();
	}

	private _handleSessionRemoved(session: URI | string): void {
		const rawId = session.toString();
		this._onBackendSessionRemoved(rawId);
		const cached = this._removeCachedSession(rawId);
		if (cached) {
			this._onDidChangeSessionsFromNotifications.fire({ added: [], removed: [cached], changed: [] });
			cached.dispose();
		}
		this._syncActiveClient();
	}

	protected _onBackendSessionRemoved(_rawId: string): void { }

	protected _removeCachedSession(rawId: string, expected?: AgentHostSessionAdapter): AgentHostSessionAdapter | undefined {
		const cached = this._sessionCache.get(rawId);
		if (expected && cached && cached !== expected) {
			return undefined;
		}
		this._metadataBySession.delete(rawId);
		this._chatCatalogLoading.delete(rawId);
		const stateOwner = cached ?? expected;
		if (!stateOwner) {
			return undefined;
		}
		this._lastPublishedActiveClients.delete(stateOwner.backendUri.toString());
		if (cached) {
			this._sessionCache.delete(rawId);
			this._unpublishedDraftSessions.delete(cached.resource);
			this._backendSessionsChanged.trigger(undefined);
		}
		this._runningSessionConfigs.delete(stateOwner.sessionId);
		this._sensitiveEditLocationsBySession.delete(stateOwner.sessionId);
		this._runningSessionConfigResolveSeq.delete(stateOwner.sessionId);
		this._runningModelConfigurations.deleteAndDispose(stateOwner.sessionId);
		this._sessionStateErrorRetries.delete(stateOwner.sessionId);
		this._sessionStateIdleTimers.deleteAndDispose(stateOwner.sessionId);
		this._sessionStateSubscriptions.deleteAndDispose(stateOwner.sessionId);
		this._hydrationRequestedSessions.delete(stateOwner.sessionId);
		this._agentMergeSessionStateIdleTimers.deleteAndDispose(stateOwner.sessionId);
		this._agentMergeSessionStateSubscriptions.deleteAndDispose(stateOwner.sessionId);
		this._agentMergeSessionStateObservables.delete(stateOwner.sessionId);
		this._observedAgentMergeSessionStates.delete(stateOwner.sessionId);
		this._agentMergeFolders.delete(stateOwner.sessionId);
		this._lastSessionStates.delete(stateOwner.sessionId);
		this._backendSessionsChanged.trigger(undefined);
		return cached;
	}

	private _handleTitleChanged(session: string, title: string): void {
		const rawId = session;
		const cached = this._sessionCache.get(rawId);
		if (cached?.setTitleFromHost(title)) {
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	private _handleIsArchivedChanged(session: string, isArchived: boolean): void {
		const rawId = session;
		const cached = this._sessionCache.get(rawId);
		if (cached) {
			cached.isArchived.set(this._resolveArchivedState(rawId, isArchived), undefined);
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	private _handleIsReadChanged(session: string, isRead: boolean): void {
		const rawId = session;
		const cached = this._sessionCache.get(rawId);
		if (cached) {
			if (!cached.supportsChatReadState()) {
				if (cached.setLegacySessionReadState(isRead)) {
					this._cacheDirty = true;
					this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
				}
				return;
			}
			const effectiveIsRead = isRead && !cached.hasUnreadChat();
			const sessionChanged = cached.isRead.get() !== effectiveIsRead;
			if (!sessionChanged) {
				return;
			}
			cached.isRead.set(effectiveIsRead, undefined);
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	private _handleSessionSummaryChanged(session: string, changes: SessionSummaryChanges): void {
		// Set when a delta clears the adoptable-legacy marker so we can reopen the
		// passive state subscription after the transaction commits (the observable
		// updates in `_ensureSessionStateSubscription` must not run nested in `tx`).
		let reopenStateSubscriptionFor: string | undefined;
		transaction((tx) => {
			const rawId = session;
			const cached = this._sessionCache.get(rawId);
			if (!cached) {
				return;
			}

			let didChange = false;

			if (Object.hasOwn(changes, 'annotations')) {
				cached.annotations = changes.annotations ?? undefined;
				didChange = true;
			}

			if (cached.setOrigin(changes.origin, tx)) {
				this._cacheDirty = true;
				didChange = true;
			}

			if (changes.status !== undefined) {
				const uiStatus = mapProtocolStatus(changes.status);
				if (uiStatus !== cached.status.get()) {
					cached.status.set(uiStatus, tx);
					didChange = true;
				}

				const isArchived = this._resolveArchivedState(rawId, !!(changes.status & ProtocolSessionStatus.IsArchived));
				if (isArchived !== cached.isArchived.get()) {
					cached.isArchived.set(isArchived, tx);
					didChange = true;
				}

				const isRead = !!(changes.status & ProtocolSessionStatus.IsRead);
				if (!cached.supportsChatReadState()) {
					if (cached.setLegacySessionReadState(isRead, tx)) {
						this._cacheDirty = true;
						didChange = true;
					}
				} else {
					const effectiveIsRead = isRead && !cached.hasUnreadChat();
					if (effectiveIsRead !== cached.isRead.get()) {
						cached.isRead.set(effectiveIsRead, tx);
						didChange = true;
					}
				}
			}

			if (changes.title !== undefined && cached.setTitleFromHost(changes.title, tx)) {
				didChange = true;
			}
			if (changes.changes !== undefined && cached.setChangesSummary(changes.changes, tx)) {
				didChange = true;
			}

			if (Object.prototype.hasOwnProperty.call(changes, 'activity') && cached.setActivity(changes.activity, tx)) {
				didChange = true;
			}

			if (changes.chats !== undefined) {
				// Omitted summary fields retain their cached values, including opaque default chat URIs.
				const defaultChat = changes.defaultChat ?? cached.getBackendChatResource(cached.resource)?.toString();
				if (cached.applyChatMetadata(chatMetadataFromSummary(changes, defaultChat), tx)) {
					didChange = true;
				}
			}

			// After the chats, so a summary that adds or removes the only peer chat decides by the new chat list.
			if (changes.modifiedAt !== undefined) {
				const modifiedTime = Date.parse(changes.modifiedAt);
				if (Number.isFinite(modifiedTime) && cached.setModifiedTime(modifiedTime, tx)) {
					didChange = true;
				}
			}

			const workspaceMetadata: AgentHostSessionSummaryWorkspaceMetadata = {};
			if (Object.prototype.hasOwnProperty.call(changes, 'project')) {
				workspaceMetadata.project = changes.project ? {
					displayName: changes.project.displayName,
					uri: this.mapProjectUri(URI.parse(changes.project.uri)),
				} : undefined;
			}
			if (Object.prototype.hasOwnProperty.call(changes, 'workingDirectories')) {
				workspaceMetadata.workingDirectories = changes.workingDirectories?.map(directory => this.mapWorkingDirectoryUri(URI.parse(directory)));
			}
			if (cached.applySessionSummaryWorkspaceMetadata(workspaceMetadata, tx)) {
				didChange = true;
			}

			if (Object.prototype.hasOwnProperty.call(changes, '_meta')) {
				// Keep the guard map in sync (mirrors `updateAdapter`) so a cleared
				// adoptable-legacy marker reopens the passive session-state
				// subscription in `_ensureSessionStateSubscription`. Use `hasOwnProperty`
				// (like `activity` above) so an explicit clear to `undefined` applies.
				const storedMeta = this._metadataBySession.get(rawId);
				const wasAdoptable = readSessionEhcliAdoptable(storedMeta?._meta);
				if (storedMeta) {
					this._metadataBySession.set(rawId, { ...storedMeta, _meta: changes._meta });
				}
				if (cached.setMeta(changes._meta, tx)) {
					didChange = true;
				}
				// A cleared adoptable-legacy marker means the session is now a real
				// session; the guard in `_ensureSessionStateSubscription` skipped it
				// while it was adoptable, so reopen the subscription explicitly.
				if (wasAdoptable && !readSessionEhcliAdoptable(changes._meta)) {
					reopenStateSubscriptionFor = cached.sessionId;
				}
			}

			if (didChange) {
				this._onDidChangeSessionsFromNotifications.fire({ added: [], removed: [], changed: [cached] });
			}
		});

		if (reopenStateSubscriptionFor !== undefined) {
			this._ensureSessionStateSubscription(reopenStateSubscriptionFor);
		}
	}

	private _handleConfigChanged(session: string, config: Record<string, unknown>, replace: boolean): void {
		const rawId = session;
		const cached = this._sessionCache.get(rawId);
		if (!cached) {
			return;
		}
		const sessionId = cached.sessionId;
		const existing = this._runningSessionConfigs.get(sessionId);
		if (existing) {
			this._runningSessionConfigs.set(sessionId, {
				...existing,
				values: replace ? { ...config } : { ...existing.values, ...config },
			});
		} else {
			// Session was restored (e.g. after reload) — create a minimal
			// config entry from the changed values so the picker can render.
			// `replace` vs merge is moot here (no existing values to merge with).
			this._runningSessionConfigs.set(sessionId, {
				schema: { type: 'object', properties: buildMutableConfigSchema(config) },
				values: config,
			});
		}
		this._onDidChangeSessionConfig.fire(sessionId);
	}

	private _handleSessionMetaChanged(session: string, meta: Record<string, unknown> | undefined): void {
		const rawId = session;
		const cached = this._sessionCache.get(rawId);
		if (cached?.setMeta(meta)) {
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [cached] });
		}
	}

	protected _resolveSandboxSource(connection: IAgentConnection | undefined = this.connection): Promise<string | undefined> | string | undefined {
		return connection ? this._sandboxSource.sync(connection) : undefined;
	}

	/**
	 * Optional URI mapper used when applying diff changes. Subclasses
	 * override to translate remote diff URIs into agent-host URIs.
	 */
	protected _diffUriMapper(): AgentHostUriMapper | undefined { return undefined; }
}
