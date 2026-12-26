/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter, raceCancellationError, raceTimeout, RunOnceScheduler, SequencerByKey } from '../../../../../../base/common/async.js';
import { addDisposableListener, EventType, getWindows, onDidRegisterWindow, onDidUnregisterWindow } from '../../../../../../base/browser/dom.js';
import { CodeWindow } from '../../../../../../base/browser/window.js';
import { coalesce } from '../../../../../../base/common/arrays.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { isPassiveRelayConnection } from '../../../../../../platform/agentHost/common/meta/relayConnectionMeta.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableMap, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { autorun, constObservable, derived, IObservable, IReader, observableValue, runOnChange, transaction } from '../../../../../../base/common/observable.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { basename, dirname, isEqual } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { vArray, vBoolean, vObj, vOptionalProp, vString } from '../../../../../../base/common/validation.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { agentHostUri } from '../../../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { AgentHostProtocolClient } from '../../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { readCloudSandboxProjects } from '../../../../../../platform/agentHost/common/meta/cloudSandboxProjectMeta.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, type AgentHostUriMapper, fromAgentHostUri, normalizeRemoteAgentHostAddress, toAgentHostContentUri, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentSession, type IAgentSessionMetadata } from '../../../../../../platform/agentHost/common/agent.js';
import { IAgentHostService, type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostTcpSupport, getAgentHostTcpSupport } from '../../../../../../platform/agentHost/common/agentHostTcpSupport.js';
import { IAgentHostConnectionsService, type IAgentHostSessionSchemeAlias } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { ChangesetKind } from '../../../../../../platform/agentHost/common/changesetUri.js';
import { IRemoteAgentHostService, removeWebSocketRemoteAgentHostEntry, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { StateComponents, type ISessionGitState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { IDialogService, IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../../../platform/files/common/files.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { BrowserRemoteProxyEnabledSettingId } from '../../../../browserView/common/browserView.js';
import { IAgentHostActiveClientService } from '../../../../chat/browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { IAgentHostMcpAppToolsService } from '../../../../chat/browser/agentSessions/agentHost/agentHostMcpAppToolsService.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../../chat/browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { getAgentHostSessionResource } from '../../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { IRemoteAgentHostAuthenticationService } from '../../../../chat/browser/remoteAgentHost/remoteAgentHostAuthentication.js';
import { createCloudSandboxSessionPreparation } from '../../../../chat/browser/remoteAgentHost/cloudSandboxLegacySessionPreparation.js';
import { IChatWidget, IChatWidgetService } from '../../../../chat/browser/chat.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { IChatSessionsService } from '../../../../chat/common/chatSessionsService.js';
import { ILanguageModelsService } from '../../../../chat/common/languageModels.js';
import { IAgentHostAutoConnect, IAgentHostConnectProgress, IAgentHostConnectionLabels, IAgentHostGroup, IAgentHostPredecessor, IAgentHostStoppedState, IAgentHostSuccessor, LocalAgentHostRegistration } from '../../../common/agentHostSessionsProvider.js';
import { buildAgentHostSessionWorkspace } from '../../../common/agentHostSessionWorkspace.js';
import { DevContainerIdleTimeoutSettingId, DevContainerStopReason, getDevContainerConfigurationUris } from '../../../common/devContainerAgentHostService.js';
import { IGitHubInfo, IChat, isActiveSessionStatus, ISession, ISessionEnvironment, SessionStatus, ISessionType, ISessionWorkspace, ISessionWorkspaceBrowseAction, SESSION_WORKSPACE_GROUP_REMOTE } from '../../../../../services/sessions/common/session.js';
import { IFocusedSessionHostService, ISessionHostService } from '../../../../../services/sessions/browser/sessionHost.js';
import { ISessionsRecentWorkspacesService } from '../../../browser/sessionsRecentWorkspacesService.js';
import { IGitHubService } from '../../../browser/github/githubService.js';
import { DevContainerAgentHostSessionsProvider } from '../../agentHost/browser/devContainerAgentHostSessionsProvider.js';
import type { AgentHostSessionAdapter } from '../../agentHost/browser/baseAgentHostSessionsProvider.js';
import { mapProtocolStatus } from '../../agentHost/browser/agentHostDiffs.js';
import { ReconnectableAgentHostAutomationStore } from '../../agentHost/browser/reconnectableAgentHostAutomationStore.js';
import type { IFolderBranchInfo, INestedChatFolderInfo, INestedChatWorkspace, ISendRequestOptions, ISessionsProviderAutomations, SessionResourceResolveReason, ICreateNewChatOptions } from '../../../common/sessionsProvider.js';
import { remoteAgentHostSessionTypeAuthorityPrefix, remoteAgentHostSessionTypeId } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { readAgentDevContainerWorktreeMetadata } from '../../../../../../platform/agentHost/common/meta/agentDevContainerWorktreeMeta.js';
import { INewSessionComposerService } from '../../../browser/newSessionComposerService.js';
import { getRemoteAgentHostPickerKey, RemoteAgentHostPickerVisibility } from './remoteAgentHostPickerVisibility.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING } from '../../../common/chatConstants.js';

/** Storage key prefix for cached session summaries, per remote address. */
const CACHED_SESSIONS_STORAGE_PREFIX = 'remoteAgentHost.cachedSessions.v5.';
// Keep stable's legacy-addressed summaries separate across host downgrades.
const DEV_CONTAINER_ARCHIVE_CONFIRMATION_TIMEOUT_MS = 5000;
// A restarted host loads the session, including starting its agent, before it can confirm an archive change.
const DEV_CONTAINER_SESSION_LOAD_TIMEOUT_MS = 30 * 1000;
const DEV_CONTAINER_IDLE_POLL_INTERVAL_MS = 60 * 1000;
// TODO@sandy081 Remove this legacy cache-key cleanup after 2026-10-14.
const CACHED_SESSIONS_STORAGE_PREFIXES_LEGACY = ['remoteAgentHost.cachedSessions.v3.', 'remoteAgentHost.cachedSessions.v2.', 'remoteAgentHost.cachedSessions.'];

/** A session marked done while its Dev Container was stopped, see `RemoteAgentHostSessionsProvider._deferDevContainerSessionArchive`. */
interface IDeferredDevContainerArchive {
	/** Whether the archive was sent to the host, which may have recorded it even when it did not confirm it. */
	dispatched: boolean;
}

const deferredDevContainerArchivesValidator = vArray(vObj({ session: vString(), dispatched: vOptionalProp(vBoolean()) }));

function toLocalProjectUri(uri: URI, connectionAuthority: string): URI {
	// eslint-disable-next-line local/code-agent-host-uri-mapping -- wraps file projects for this remote-only provider, including disconnected cached sessions
	return uri.scheme === Schemas.file ? toAgentHostUri(uri, connectionAuthority) : uri;
}

export interface IRemoteAgentHostSessionsProviderConfig {
	readonly providerId?: string;
	readonly mapSessionResource?: (backendSession: URI) => URI | undefined;
	readonly address: string;
	readonly name: string;
	/** Additional client opt-in; negotiated host capabilities remain authoritative. */
	readonly automationEnablementSetting?: string;
	/**
	 * Stable preference key for this host (see
	 * {@link IAgentHostSessionsProvider.remoteLocationPreferenceKey}), when
	 * it differs from {@link address} — e.g. an SSH host's
	 * `computeSSHConnectionKey()` result versus its live forwarded address.
	 * Defaults to {@link address} when omitted.
	 */
	readonly preferenceKey?: string;
	/** Optional hook to establish a connection on demand (e.g. tunnel relay). */
	readonly connectOnDemand?: () => Promise<void>;
	/**
	 * Whether the user explicitly disconnected this host. Restoring the
	 * previous active session then leaves the host disconnected; opening a
	 * session still connects it.
	 */
	readonly isUserDisconnected?: () => boolean;
	/** Optional hook to tear down the active connection on demand (e.g. tunnel relay). */
	readonly disconnectOnDemand?: () => Promise<void>;
	/** Optional hook to permanently remove the host from its provider inventory. */
	readonly removeOnDemand?: () => Promise<void>;
	readonly canRemove?: boolean;
	readonly setDisplayName?: (name: string | undefined) => void;
	/** Account-scoped inventory owners isolate cached summaries without changing routing identity. */
	readonly sessionCacheKey?: string;
	readonly retainSessionsOnDisconnect?: boolean;
	/** Optional owner-managed deletion for exact backend resources, working without a host connection. */
	readonly deleteSessionsOnDemand?: {
		ownsSession(session: URI): boolean;
		deleteSessions(sessions: readonly URI[]): Promise<void>;
	};
	/** Optional progress messages during on-demand connect. */
	readonly onDidReportConnectProgress?: Event<IAgentHostConnectProgress>;
	readonly showConnectionLog?: () => Promise<void>;
	/** Optional kind-scoped policy for automatically starting the host. */
	readonly autoConnect?: IAgentHostAutoConnect;
	readonly connectionLabels?: IAgentHostConnectionLabels;
	/** Why the host is not running, when it was stopped deliberately rather than lost. */
	readonly stoppedState?: IObservable<IAgentHostStoppedState | undefined>;
	readonly hostDescription?: IObservable<string>;
	readonly localRegistration?: IObservable<LocalAgentHostRegistration | undefined>;
	readonly isVisibleInEnvironmentPicker?: IObservable<boolean>;
	readonly successor?: IObservable<IAgentHostSuccessor | undefined>;
	readonly predecessor?: IObservable<IAgentHostPredecessor | undefined>;
	/** Overrides the stable host key for account-scoped picker preferences. */
	readonly pickerVisibilityKey?: string;
	readonly removeLabel?: string;
	readonly disconnectLabel?: string;
	/**
	 * Set when the host addresses sessions under a scheme that differs from its agent provider, as
	 * the cloud sandbox host does (sessions are `ahp-session:/<id>` while the agent is `copilot`).
	 * The provider derives both directions from this pair, so they cannot drift apart.
	 */
	readonly sessionSchemeAlias?: IAgentHostSessionSchemeAlias;
	/**
	 * Suppresses the `[host]` suffix that otherwise disambiguates this host's workspaces from
	 * identically-named ones on other hosts. Set by hosts whose label names a task rather than a
	 * location, where the suffix would put every session in a workspace group of one.
	 */
	readonly omitHostFromWorkspaceLabel?: boolean;
	/**
	 * Replaces this host's label in the `[host]` suffix of its workspaces. Set by hosts whose label
	 * names the host itself rather than where its workspaces come from, such as a Dev Container.
	 */
	readonly workspaceHostLabel?: IObservable<string>;
	/** Type icon for this host's workspaces. See {@link ISessionWorkspace.typeIcon}. */
	readonly workspaceTypeIcon?: ThemeIcon;
	/** Keeps unavailable and initially connecting sessions read-only, but permits self-healing reconnects. */
	readonly readOnlyWhenDisconnected?: boolean;
	/** See {@link IAgentHostAdapterOptions.defaultChangesetKind}. */
	readonly defaultChangesetKind?: ChangesetKind.Branch | ChangesetKind.Uncommitted | ChangesetKind.Session;
	/**
	 * Marks this connection as one member of a larger user-facing host, so the host filter shows
	 * one entry for the whole group instead of one per connection. See {@link IAgentHostGroup}.
	 */
	readonly hostGroup?: IAgentHostGroup;
	/** Source workspace represented by this Dev Container provider. */
	readonly devContainerSourceWorkspaceUri?: URI;
	/** Address of the host that runs the Dev Container environment represented by this provider. */
	readonly devContainerEnvironmentHost?: string;
	readonly devContainerWorktreeScope?: string;
	/** Controls the stopped/removed container while this runtime provider remains registered. */
	readonly devContainerLifecycle?: {
		connect(): Promise<void>;
		stop(reason: DevContainerStopReason): Promise<boolean>;
		remove(reason: DevContainerStopReason): Promise<boolean>;
		/** Whether the container was stopped after inactivity. Opening its sessions then doesn't start it again; input does. */
		readonly idleStopped?: IObservable<boolean>;
	};
	/** Resolves the source host that owns this container's detached worktree handles. Defaults to the local host. */
	readonly resolveDevContainerWorktreeConnection?: () => Promise<IAgentConnection>;
}

/**
 * The two names a session goes by when the host's session scheme differs from its agent provider.
 * The raw session id is shared, so only the scheme is translated.
 */
/**
 * Sessions provider for a remote agent host connection. A thin subclass of
 * {@link DevContainerAgentHostSessionsProvider} that adds the connection-lifecycle
 * surface (`setConnection`/`clearConnection`), sticky authentication-pending
 * tracking, the well-known session-type mapping, and a remote folder picker.
 *
 * **URI/ID scheme:**
 * - **rawId** - unique session identifier (e.g. `abc123`), used as the cache key.
 * - **resource** - `{resourceScheme}:///{rawId}`. The scheme is the unique
 *   per-connection id and routes the chat service to the correct
 *   {@link AgentHostSessionHandler}.
 * - **sessionType** - the logical session type (e.g. `copilotcli` for copilot
 *   agents, or the per-connection id for other agents). Distinct from the
 *   resource scheme.
 * - **sessionId** - `{providerId}:{resource}` - the provider-scoped ID used by
 *   {@link ISessionsProvider} methods.
 * - Protocol operations (e.g. `disposeSession`) use the canonical agent
 *   session URI (`copilot:///abc123`), reconstructed via `AgentSession.uri`.
 */
export class RemoteAgentHostSessionsProvider extends DevContainerAgentHostSessionsProvider {

	static getCachedSessionReadStates(storageService: IStorageService, address: string) {
		return super.readCachedSessionReadStates(storageService, `${CACHED_SESSIONS_STORAGE_PREFIX}${agentHostAuthority(address)}`);
	}

	readonly id: string;
	private _defaultLabel: string;
	/** Configured or discovered name, without the client-local override. */
	get defaultLabel(): string { return this._defaultLabel; }
	private _label: string;
	get label(): string { return this._label; }
	get environment(): ISessionEnvironment {
		return { id: this.id, label: this.label, isConnected: this._environmentIsConnected };
	}
	readonly icon: ThemeIcon = Codicon.remote;
	readonly remoteAddress: string;
	get devContainerSourceWorkspace(): URI | undefined { return this._devContainerSourceWorkspaceUri; }
	readonly devContainerEnvironmentHost: string | undefined;
	readonly remoteLocationPreferenceKey: string;
	readonly hostGroup: IAgentHostGroup | undefined;
	private _browseActions: readonly ISessionWorkspaceBrowseAction[];
	/**
	 * Offered unless the connected host has no folder of its own to start browsing from, such as a host
	 * that lists sessions but advertises no default directory. A disconnected host keeps it, since
	 * browsing connects on demand.
	 */
	get browseActions(): readonly ISessionWorkspaceBrowseAction[] {
		return this._connection && !this._folderBrowseUri() ? [] : this._browseActions;
	}
	readonly canConnectOnDemand: boolean;
	readonly onDidReportConnectProgress: Event<IAgentHostConnectProgress> | undefined;
	readonly showConnectionLog?: () => Promise<void>;
	readonly autoConnect?: IAgentHostAutoConnect;
	readonly connectionLabels?: IAgentHostConnectionLabels;
	readonly stoppedState?: IObservable<IAgentHostStoppedState | undefined>;
	readonly hostDescription?: IObservable<string>;
	readonly isAvailableInEnvironmentPicker?: IObservable<boolean>;
	readonly localRegistration?: IObservable<LocalAgentHostRegistration | undefined>;
	readonly isVisibleInEnvironmentPicker?: IObservable<boolean>;
	readonly showInEnvironmentPicker: () => void;
	readonly successor?: IObservable<IAgentHostSuccessor | undefined>;
	readonly predecessor?: IObservable<IAgentHostPredecessor | undefined>;
	readonly removeLabel?: string;
	readonly canRemove?: boolean;
	readonly disconnectLabel?: string;
	get automations(): ISessionsProviderAutomations | undefined { return this._automationStore; }
	readonly setDisplayName?: (name: string | undefined) => void;
	readonly supportsQuickChats = true;
	private readonly _automationStore: ReconnectableAgentHostAutomationStore;

	private readonly _activitySources = new WeakMap<AgentHostSessionAdapter, { readonly source: 'host' } | { readonly source: 'discovery'; readonly modifiedTime: number }>();
	/** Keeps an overlapping archive and unarchive of a session in order, since both await Dev Container work. */
	private readonly _sessionArchiveSequencer = new SequencerByKey<string>();
	private readonly _connectionStatus = observableValue<RemoteAgentHostConnectionStatus>('connectionStatus', RemoteAgentHostConnectionStatus.disconnected);
	private readonly _readOnly: IObservable<boolean>;
	readonly connectionStatus: IObservable<RemoteAgentHostConnectionStatus> = this._connectionStatus;
	private readonly _environmentIsConnected = derived(this, reader => RemoteAgentHostConnectionStatus.isConnected(this._connectionStatus.read(reader)));

	protected override get remoteConnectionStatus(): IObservable<RemoteAgentHostConnectionStatus> {
		return this.connectionStatus;
	}

	/**
	 * `true` while we are still resolving and pushing tokens for the host's
	 * `protectedResources`. Defaults to `true` so that sessions surface as
	 * loading until the first authentication pass settles.
	 */
	private readonly _authenticationPending = observableValue('authenticationPending', true);
	private readonly _effectiveAuthenticationPending = derived(this, reader => {
		const status = this._connectionStatus.read(reader);
		return this._authenticationPending.read(reader)
			&& !RemoteAgentHostConnectionStatus.isDisconnected(status)
			&& !RemoteAgentHostConnectionStatus.isIncompatible(status);
	});
	private _authenticationSettled = false;

	private readonly _onDidDisconnect = this._register(new Emitter<void>());
	protected override get onConnectionLost(): Event<void> { return this._onDidDisconnect.event; }

	protected override get usesNativeAutomationTemplateConfig(): boolean { return this._isGitHubEnvironment; }

	/**
	 * Overridable seam so tests can exercise both the web and non-web
	 * branches of the label/description gating without depending on the
	 * ambient {@link isWeb} constant (the browser test runner always
	 * reports `isWeb === true`).
	 */
	protected get isWebPlatform(): boolean { return isWeb; }

	private _connection: IAgentConnection | undefined;
	private readonly _passiveRelay = observableValue(this, false);
	private readonly _allowOfflineDrafts = derived(this, reader => this.supportsOfflineDrafts && !this._passiveRelay.read(reader));
	private _defaultDirectory: string | undefined;
	private readonly _connectionListeners = this._register(new DisposableStore());
	private readonly _onDidChangeResourceLabelHomes = Event.any(this._onDidChangeSessionsImmediately, this._onDidChangeDraftSessions.event);
	private readonly _connectionAuthority: string;
	private readonly _mapSessionResource: IRemoteAgentHostSessionsProviderConfig['mapSessionResource'];
	private readonly _sessionResourceAliases = this._register(new DisposableMap<string>());
	private readonly _connectOnDemand: (() => Promise<void>) | undefined;
	private readonly _isUserDisconnected: (() => boolean) | undefined;
	private readonly _disconnectOnDemand: (() => Promise<void>) | undefined;
	private readonly _removeOnDemand: (() => Promise<void>) | undefined;
	private readonly _retainSessionsOnDisconnect: boolean;
	protected readonly _deleteSessionsOnDemand: IRemoteAgentHostSessionsProviderConfig['deleteSessionsOnDemand'];
	private readonly _sessionSchemeAlias: IAgentHostSessionSchemeAlias | undefined;
	private readonly _omitHostFromWorkspaceLabel: boolean;
	private readonly _isGitHubEnvironment: boolean;
	private readonly _workspaceHostLabelOverride: IObservable<string> | undefined;
	private readonly _workspaceTypeIcon: ThemeIcon | undefined;
	private readonly _defaultChangesetKind: IRemoteAgentHostSessionsProviderConfig['defaultChangesetKind'];
	private readonly _devContainerSourceWorkspaceUri: URI | undefined;
	private readonly _devContainerWorktreeScope: string | undefined;
	private readonly _devContainerLifecycle: IRemoteAgentHostSessionsProviderConfig['devContainerLifecycle'];
	private _devContainerIdleSince: number | undefined;
	private _devContainerIdleCheckRunning = false;
	/** Whether input already started the container stopped after inactivity, so a failed start isn't retried on every keystroke. */
	private _devContainerStartedOnInput = false;
	private _devContainerArchiveOperations = 0;
	private readonly _devContainerArchiveLimiter = this._register(new Limiter<void>(1));
	private readonly _devContainerIdleScheduler = this._register(new RunOnceScheduler(() => {
		void this._stopDevContainerIfIdle().catch(error =>
			this._logService.error(`[${this.id}] Failed to stop idle Dev Container.`, error));
	}, DEV_CONTAINER_IDLE_POLL_INTERVAL_MS));
	private readonly _resolveDevContainerWorktreeConnection: IRemoteAgentHostSessionsProviderConfig['resolveDevContainerWorktreeConnection'];
	/** Storage key used for persisting {@link _sessionCache} snapshots. */
	private readonly _storageKey: string;
	/**
	 * Sessions marked done while their Dev Container was stopped, which its host records the next time the container runs,
	 * see {@link _deferDevContainerSessionArchive}. Persisted under {@link _deferredDevContainerArchivesStorageKey}.
	 */
	private readonly _deferredDevContainerArchives = new Map<string, IDeferredDevContainerArchive>();
	/** Sessions of {@link _deferredDevContainerArchives} queued to be recorded on the host. */
	private readonly _recordingDeferredDevContainerArchives = new Set<string>();
	/**
	 * When `true`, the provider has been marked unreachable and sessions are
	 * hidden from {@link getSessions}, even though {@link _sessionCache} and
	 * persistent storage are retained. Cleared when a new connection is wired
	 * up in {@link setConnection}, at which point the cached entries are
	 * re-announced so the UI can repopulate.
	 */
	private _unpublished = false;
	/** The connection whose session listing the cache last reconciled with; peer chats of sessions are known only from it. */
	private _listedConnection: IAgentConnection | undefined;
	/** Whether {@link adoptSession} declined to wait for {@link _listedConnection}, so its listing should prompt another attempt. */
	private _adoptionAwaitsListing = false;
	private readonly _detachedWorktreeDeletionTasks = new Map<string, Promise<void>>();
	private _detachedWorktreeReconciliation = 0;


	constructor(
		config: IRemoteAgentHostSessionsProviderConfig,
		@IFileDialogService private readonly _fileDialogService: IFileDialogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IStorageService storageService: IStorageService,
		@IAgentHostService private readonly _localAgentHostService: IAgentHostService,
		@IAgentHostConnectionsService private readonly agentHostConnectionsService: IAgentHostConnectionsService,
		@IChatSessionsService chatSessionsService: IChatSessionsService,
		@IChatService chatService: IChatService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@ILanguageModelsService languageModelsService: ILanguageModelsService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@ILabelService private readonly _labelService: ILabelService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService logService: ILogService,
		@IGitHubService gitHubService: IGitHubService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionHostService sessionHostService: ISessionHostService,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@IAgentHostActiveClientService activeClientService: IAgentHostActiveClientService,
		@IAgentHostMcpAppToolsService mcpAppToolsService: IAgentHostMcpAppToolsService,
		@IDialogService dialogService: IDialogService,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceTrustManagementService workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@ISessionsRecentWorkspacesService recentWorkspacesService: ISessionsRecentWorkspacesService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@IAgentHostSessionWorkingDirectoryResolver workingDirectoryResolver: IAgentHostSessionWorkingDirectoryResolver,
		@IRemoteAgentHostAuthenticationService remoteAuthenticationService: IRemoteAgentHostAuthenticationService,
		@INewSessionComposerService private readonly _newSessionComposerService: INewSessionComposerService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) {
		super(chatSessionsService, chatService, chatWidgetService, languageModelsService, _configurationService, logService, gitHubService, instantiationService, sessionHostService, focusedSessionHostService, activeClientService, mcpAppToolsService, storageService, dialogService, workspaceTrustManagementService, recentWorkspacesService, uriIdentityService);

		this._connectionAuthority = agentHostAuthority(config.address);
		this._mapSessionResource = config.mapSessionResource;
		const authenticationPending = this._register(remoteAuthenticationService.acquire(config.address)).object;
		const resolverRegistrations = this._register(new DisposableStore());
		const registerResolvers = () => {
			resolverRegistrations.clear();
			for (const sessionType of this.sessionTypes) {
				resolverRegistrations.add(workingDirectoryResolver.registerResolver(this.resourceSchemeForProvider(sessionType.id),
					resource => this.getSessionByResource(this._mapSessionResource?.(getAgentHostSessionResource(resource)) ?? resource)?.workspace.get()?.folders[0]?.workingDirectory,
					resource => this.getSessionByResource(this._mapSessionResource?.(getAgentHostSessionResource(resource)) ?? resource)?.status.get() === SessionStatus.Untitled));
			}
		};
		this._register(this.onDidChangeSessionTypes(registerResolvers));
		registerResolvers();
		this._connectOnDemand = config.connectOnDemand;
		this._isUserDisconnected = config.isUserDisconnected;
		this._disconnectOnDemand = config.disconnectOnDemand;
		this._removeOnDemand = config.removeOnDemand;
		this.setDisplayName = config.setDisplayName;
		this._retainSessionsOnDisconnect = config.retainSessionsOnDisconnect === true;
		this._deleteSessionsOnDemand = config.deleteSessionsOnDemand;
		this._sessionSchemeAlias = config.sessionSchemeAlias;
		this._omitHostFromWorkspaceLabel = config.omitHostFromWorkspaceLabel === true;
		this._isGitHubEnvironment = config.automationEnablementSetting !== undefined;
		this._workspaceHostLabelOverride = config.workspaceHostLabel;
		this._workspaceTypeIcon = config.workspaceTypeIcon;
		this._defaultChangesetKind = config.defaultChangesetKind;
		this._devContainerSourceWorkspaceUri = config.devContainerSourceWorkspaceUri;
		this.devContainerEnvironmentHost = config.devContainerEnvironmentHost;
		this._register(agentHostConnectionsService.registerSessionResolutionPolicy(this._connectionAuthority, {
			connectionAddress: config.address,
			sessionSchemeAlias: this._sessionSchemeAlias,
			defaultChangesetKind: this._defaultChangesetKind,
		}));
		this._devContainerWorktreeScope = config.devContainerWorktreeScope;
		this._devContainerLifecycle = config.devContainerLifecycle;
		this._resolveDevContainerWorktreeConnection = config.resolveDevContainerWorktreeConnection;
		this.onDidReportConnectProgress = config.onDidReportConnectProgress;
		this.showConnectionLog = config.showConnectionLog;
		this.autoConnect = config.autoConnect;
		this.connectionLabels = config.connectionLabels;
		this.stoppedState = config.stoppedState;
		this.hostDescription = config.hostDescription;
		this.localRegistration = config.localRegistration;
		this.successor = config.successor;
		this.predecessor = config.predecessor;
		const pickerVisibility = this._register(new RemoteAgentHostPickerVisibility(storageService));
		const pickerKey = config.pickerVisibilityKey ?? getRemoteAgentHostPickerKey(config.preferenceKey ?? config.address);
		const manageRemotes = observableConfigValue(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, true, this._configurationService);
		this.isAvailableInEnvironmentPicker = config.isVisibleInEnvironmentPicker ?? constObservable(true);
		this.isVisibleInEnvironmentPicker = derived(this, reader =>
			(!manageRemotes.read(reader) || !pickerVisibility.isHidden(pickerKey, reader)) && this.isAvailableInEnvironmentPicker?.read(reader) !== false);
		this.showInEnvironmentPicker = () => {
			if (manageRemotes.get()) {
				pickerVisibility.setHidden(pickerKey, false);
			}
		};
		this.removeLabel = config.removeLabel;
		this.canRemove = config.canRemove;
		this.disconnectLabel = config.disconnectLabel;
		this.canConnectOnDemand = !!config.connectOnDemand;
		this._readOnly = derived(this, reader => {
			const status = this._connectionStatus.read(reader);
			if (this._passiveRelay.read(reader)) {
				return true;
			}
			if (this.supportsOfflineDrafts) {
				return !RemoteAgentHostConnectionStatus.isConnected(status) || this.authenticationPending.read(reader);
			}
			return !!config.readOnlyWhenDisconnected && (RemoteAgentHostConnectionStatus.isDisconnected(status)
				|| RemoteAgentHostConnectionStatus.isConnecting(status)
				|| RemoteAgentHostConnectionStatus.isIncompatible(status));
		});
		this._register(this._onDidChangeResourceLabelHomes(() => this.updateResourceLabelHomes()));
		if (this._devContainerLifecycle) {
			this._register(Event.any(this._onDidChangeSessionsImmediately, this._onDidChangeDraftSessions.event)(() => this._scheduleDevContainerStopIfIdle()));
			this._register(runOnChange(this._environmentIsConnected, () => this._scheduleDevContainerStopIfIdle()));
		}
		this.updateResourceLabelHomes();
		this._defaultLabel = config.name || config.address;
		const displayName = this._remoteAgentHostService.getDisplayNameOverride(config.address) ?? this._defaultLabel;

		this.id = config.providerId ?? `agenthost-${this._connectionAuthority}`;
		this._label = displayName;
		this.remoteAddress = config.address;
		this.remoteLocationPreferenceKey = config.preferenceKey ?? config.address;
		this.hostGroup = config.hostGroup;
		this._storageKey = config.sessionCacheKey ?? `${CACHED_SESSIONS_STORAGE_PREFIX}${this._connectionAuthority}`;
		this._automationStore = this._register(instantiationService.createInstance(ReconnectableAgentHostAutomationStore, this.id, {
			supportsOneTimeAutomation: false,
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- defines this remote-only automation store's client-to-host mapper
			toHost: resource => fromAgentHostUri(resource),
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- defines this remote-only automation store's host-to-client mapper
			fromHost: resource => toAgentHostUri(resource, this._connectionAuthority),
			resourceSchemeForProvider: provider => this.resourceSchemeForProvider(provider),
			sessionResource: resource => this.agentHostConnectionsService.findSessionResource(resource, this._connectionAuthority)
				?? (AgentSession.provider(resource) || this._sessionSchemeAlias?.backend === resource.scheme
					? this.agentHostConnectionsService.getSessionResource(resource, this._connectionAuthority) : undefined),
			resolveBackendSession: resource => {
				const identity = this.agentHostConnectionsService.resolveSessionResourceIdentity(resource);
				return identity?.backendSessionIsAdvertised && identity.connectionAuthority === this._connectionAuthority ? identity.backendSession : undefined;
			},
			resolveSandboxSource: () => this._resolveSandboxSource(),
			resolveBackendChat: resource => this.getBackendChatResource(resource),
			conversationFromHost: (session, chat) => this.getAutomationConversation(session, chat),
			onDidChangeSessionResolution: this.agentHostConnectionsService.onDidChangeSessionResolution,
			providerForSessionScheme: scheme => this._sessionSchemeAlias?.backend === scheme ? this._sessionSchemeAlias.ui : scheme,
			providerForResourceScheme: scheme => {
				const prefix = remoteAgentHostSessionTypeAuthorityPrefix(this._connectionAuthority);
				return scheme.startsWith(prefix) ? scheme.slice(prefix.length) : undefined;
			},
		}, config.automationEnablementSetting));
		this._browseActions = [{
			label: localize('folders', "Folders"),
			description: displayName,
			group: SESSION_WORKSPACE_GROUP_REMOTE,
			icon: Codicon.remote,
			providerId: this.id,
			run: () => this._browseForFolder(),
			listFolders: (query, token) => this._listRemoteFolders(query, token),
		}];

		if (this._devContainerLifecycle) {
			// Loaded first, so that the cached sessions' adapters show them, see `createAdapter`.
			this._loadDeferredDevContainerArchives();
		}
		this._enableSessionCachePersistence(this._storageKey, config.sessionCacheKey ? [] : CACHED_SESSIONS_STORAGE_PREFIXES_LEGACY.map(prefix => `${prefix}${this._connectionAuthority}`));
		this.updateResourceLabelHomes();
		this._register(this._remoteAgentHostService.onDidChangeDisplayName(address => {
			if (address === normalizeRemoteAgentHostAddress(this.remoteAddress)) {
				this._updateLabel();
			}
		}));
		if (this._workspaceHostLabelOverride) {
			this._register(runOnChange(this._workspaceHostLabelOverride, () => this._refreshSessionWorkspaces()));
		}
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(DevContainerIdleTimeoutSettingId)) {
				this._devContainerIdleScheduler.cancel();
				this._devContainerIdleSince = undefined;
				this._scheduleDevContainerStopIfIdle();
			}
		}));
		this._register(autorun(reader => this.setAuthenticationPending(authenticationPending.read(reader))));
		if (this._devContainerLifecycle) {
			this._register(autorun(reader => {
				this._newSessionComposerService.inputVersion.read(reader);
				this._scheduleDevContainerStopIfIdle();
			}));
			this._registerDevContainerActivity(this._devContainerLifecycle);
		}
	}

	override async archiveSession(sessionId: string): Promise<void> {
		if (!this._setPendingNewSessionArchived(sessionId, true)) {
			await this._sessionArchiveSequencer.queue(sessionId, () => this._archiveSession(sessionId));
		}
	}

	override async unarchiveSession(sessionId: string): Promise<void> {
		if (!this._setPendingNewSessionArchived(sessionId, false)) {
			await this._sessionArchiveSequencer.queue(sessionId, () => this._unarchiveSession(sessionId));
		}
	}

	private async _archiveSession(sessionId: string): Promise<void> {
		if (!this._hasSession(sessionId)) {
			return;
		}
		const devContainerLifecycle = this._devContainerLifecycle;
		if (devContainerLifecycle) {
			// Serialize through teardown so optimistic sibling flags cannot stop a host awaiting confirmation.
			return this._devContainerArchiveLimiter.queue(async () => {
				if (!this.connection && (await this._trySetMissingDevContainerSessionArchived(sessionId, true) || this._deferDevContainerSessionArchive(sessionId))) {
					return;
				}
				await this._ensureDevContainerConnection();
				await this._setDevContainerSessionArchived(sessionId, true);
				if (this._hasUnarchivedDevContainerSession(sessionId)) {
					this._scheduleDevContainerStopIfIdle();
					return;
				}
				this._devContainerIdleScheduler.cancel();
				// Stop rather than remove: the container holds the archived session's Agent Host state.
				if (await devContainerLifecycle.stop('archive')) {
					await this._setDetachedWorktreeArchived(sessionId, true);
				} else {
					this._devContainerIdleSince = undefined;
					this._scheduleDevContainerStopIfIdle();
				}
			});
		}
		await this._setRemoteSessionArchived(sessionId, true);
	}

	private async _unarchiveSession(sessionId: string): Promise<void> {
		if (!this._hasSession(sessionId)) {
			return;
		}
		const devContainerLifecycle = this._devContainerLifecycle;
		if (devContainerLifecycle) {
			const deferred = this._takeDeferredDevContainerArchive(sessionId);
			if (deferred && !deferred.dispatched) {
				// The host never received the archive, so Restore leaves it unchanged.
				this._setSessionArchivedLocally(sessionId, false);
				return;
			}
			try {
				await this._unarchiveDevContainerSession(sessionId, devContainerLifecycle, !!deferred);
			} catch (error) {
				// The host may still have the archive, which it records again the next time the container runs.
				if (deferred) {
					this._putDeferredDevContainerArchive(sessionId, deferred);
				}
				throw error;
			}
			return;
		}
		await this._setRemoteSessionArchived(sessionId, false);
	}

	/** `archivePending` is the pending state that a failed unarchive restores, see {@link _setDevContainerSessionArchived}. */
	private async _unarchiveDevContainerSession(sessionId: string, lifecycle: NonNullable<IRemoteAgentHostSessionsProviderConfig['devContainerLifecycle']>, archivePending: boolean): Promise<void> {
		if (!this.connection && await this._trySetMissingDevContainerSessionArchived(sessionId, false)) {
			return;
		}
		await this._setDetachedWorktreeArchived(sessionId, false);
		try {
			await this._ensureDevContainerConnection();
			await this._setDevContainerSessionArchived(sessionId, false, archivePending);
		} catch (error) {
			// TODO: Reconcile experimental worktree rollback without removing a mount still used by another session.
			if (!this._hasUnarchivedDevContainerSession(sessionId)) {
				this._devContainerIdleScheduler.cancel();
				if (await lifecycle.stop('unarchiveFailed')) {
					await this._setDetachedWorktreeArchived(sessionId, true);
				}
			}
			throw error;
		}
		if (this.getSessions().find(session => session.sessionId === sessionId)?.status.get() === SessionStatus.Completed) {
			this._scheduleDevContainerStopIfIdle();
		}
	}

	private async _setRemoteSessionArchived(sessionId: string, archived: boolean): Promise<void> {
		// Keep the change in the cached summary until the next authoritative host listing.
		if (!this.connection || this.connection.connectionAvailable?.get() === false) {
			this._setSessionArchivedLocally(sessionId, archived);
			return;
		}
		await this._setDetachedWorktreeArchived(sessionId, archived);
		if (!this._setSessionArchived(sessionId, archived)) {
			await this._setDetachedWorktreeArchived(sessionId, !archived);
			if (!this.connection) {
				this._setSessionArchivedLocally(sessionId, archived);
			}
		}
	}

	override async createNewChat(chatId: string, prompt?: string, options?: ICreateNewChatOptions): Promise<IChat> {
		await this._ensureDevContainerConnection();
		return super.createNewChat(chatId, prompt, options);
	}

	override async resolveNestedChatFolder(sessionId: string, chat: URI, folder: URI, token: CancellationToken): Promise<INestedChatFolderInfo> {
		await this._ensureDevContainerConnection();
		return super.resolveNestedChatFolder(sessionId, chat, folder, token);
	}

	override async resolveFolderBranches(folder: URI, sessionTypeId: string, token: CancellationToken): Promise<IFolderBranchInfo> {
		await raceCancellationError(this._ensureDevContainerConnection(), token);
		return super.resolveFolderBranches(folder, sessionTypeId, token);
	}

	override async getNestedChatBranches(sessionId: string, chat: URI, folder: URI, query: string, token: CancellationToken): Promise<readonly string[]> {
		await this._ensureDevContainerConnection();
		return super.getNestedChatBranches(sessionId, chat, folder, query, token);
	}

	override async applyNestedChatWorkspace(sessionId: string, chat: URI, workspace: INestedChatWorkspace, prompt: string): Promise<void> {
		await this._ensureDevContainerConnection();
		return super.applyNestedChatWorkspace(sessionId, chat, workspace, prompt);
	}

	override async sendRequest(chatId: string, chatResource: URI, options: ISendRequestOptions): Promise<ISession> {
		await this._ensureDevContainerConnection();
		return super.sendRequest(chatId, chatResource, options);
	}

	private async _ensureDevContainerConnection(): Promise<void> {
		this._devContainerIdleScheduler.cancel();
		this._devContainerIdleSince = undefined;
		if (!this._devContainerLifecycle) {
			return;
		}
		if (this.connection && !this._devContainerIdleCheckRunning) {
			this._scheduleDevContainerStopIfIdle();
			return;
		}
		await this._devContainerLifecycle.connect();
		if (!this.connection) {
			throw new Error(localize('devContainerAgentHost.reconnectFailed', "Dev Container Agent Host '{0}' did not reconnect.", this.label));
		}
		this._scheduleDevContainerStopIfIdle();
	}

	/**
	 * Treats the user's attention to this container's sessions as activity: it postpones the idle stop,
	 * and typing starts a container stopped after inactivity, so it is ready when the message is sent.
	 */
	private _registerDevContainerActivity(lifecycle: NonNullable<IRemoteAgentHostSessionsProviderConfig['devContainerLifecycle']>): void {
		if (lifecycle.idleStopped) {
			this._register(runOnChange(lifecycle.idleStopped, idleStopped => {
				if (idleStopped) {
					this._devContainerStartedOnInput = false;
				}
			}));
		}
		this._register(runOnChange(this._newSessionComposerService.draftInputVersion, () =>
			this._noteDevContainerActivity(this._newSessionComposerService.activeComposer.get()?.sessionResource?.get(), true)));
		const chatInputListener = this._register(new MutableDisposable());
		const watchChatInput = (widget: IChatWidget | undefined) => {
			chatInputListener.value = widget?.onDidChangeDraft(() => this._noteDevContainerActivity(widget.viewModel?.sessionResource, true));
		};
		watchChatInput(this._chatWidgetService.lastFocusedWidget);
		this._register(this._chatWidgetService.onDidChangeFocusedWidget(watchChatInput));
		const focusedSession = derived(this, reader => this._focusedSessionHostService.focusedHost.read(reader).session.read(reader)?.resource);
		this._register(runOnChange(focusedSession, resource => this._noteDevContainerActivity(resource, false)));
		const windowFocusListeners = this._register(new DisposableMap<number>());
		const watchWindowFocus = (window: CodeWindow) => windowFocusListeners.set(window.vscodeWindowId,
			addDisposableListener(window, EventType.FOCUS, () => this._noteDevContainerActivity(focusedSession.get(), false)));
		for (const { window } of getWindows()) {
			watchWindowFocus(window);
		}
		this._register(onDidRegisterWindow(({ window }) => watchWindowFocus(window)));
		this._register(onDidUnregisterWindow(window => windowFocusListeners.deleteAndDispose(window.vscodeWindowId)));
	}

	private _noteDevContainerActivity(resource: URI | undefined, startIfIdleStopped: boolean): void {
		const lifecycle = this._devContainerLifecycle;
		if (!lifecycle || !resource || this._store.isDisposed) {
			return;
		}
		const start = startIfIdleStopped && !this.connection && !this._devContainerStartedOnInput && !!lifecycle.idleStopped?.get();
		// Only moves the idle start forward; the pending idle check reschedules itself, so typing doesn't reschedule it.
		const postpone = !!this.connection && !this._devContainerIdleCheckRunning && this._devContainerIdleSince !== undefined;
		if ((!start && !postpone) || !this._ownsSessionResource(resource)) {
			return;
		}
		if (postpone) {
			this._devContainerIdleSince = Date.now();
			return;
		}
		this._devContainerStartedOnInput = true;
		this._logService.info(`[${this.id}] Starting the Dev Container stopped after inactivity because input was typed.`);
		void this._ensureDevContainerConnection().catch(error =>
			this._logService.warn(`[${this.id}] Failed to start the Dev Container stopped after inactivity.`, error));
	}

	private _ownsSessionResource(resource: URI): boolean {
		return this.getKnownSessions().some(session => isEqual(session.resource, resource) || session.chats.get().some(chat => isEqual(chat.resource, resource)));
	}

	private async _trySetMissingDevContainerSessionArchived(sessionId: string, archived: boolean): Promise<boolean> {
		const workspace = this._devContainerSourceWorkspaceUri;
		// A detached worktree can be absent by design until Restore recreates it.
		if (workspace?.scheme !== Schemas.file || this._getDetachedWorktreeHandle(sessionId)) {
			return false;
		}
		for (const uri of getDevContainerConfigurationUris(workspace)) {
			try {
				await this._fileService.stat(uri);
				return false;
			} catch (error) {
				if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
					throw error;
				}
			}
		}
		// A connection established during the file checks takes precedence over the cache.
		if (this.connection) {
			return false;
		}
		this._logService.info(`[${this.id}] Dev Container configuration missing; updating archive state locally for '${sessionId}'.`);
		return this._setSessionArchivedLocally(sessionId, archived);
	}

	private get _deferredDevContainerArchivesStorageKey(): string {
		return `${this._storageKey}.deferredArchives`;
	}

	/**
	 * Marks a session done while its Dev Container is stopped, without starting the container: the session shows as done
	 * with its archive pending, and its host records it the next time the container runs, see
	 * {@link _recordDeferredDevContainerArchives}. Sessions with a managed worktree keep starting the container, which
	 * archives their worktree only after it stopped.
	 */
	private _deferDevContainerSessionArchive(sessionId: string): boolean {
		const rawId = this._sessionKeyFromChatId(sessionId);
		// A connection established while the configuration was checked records the archive right away.
		if (this.connection || !rawId || this._getDetachedWorktreeHandle(sessionId) || !this._setSessionArchivedLocally(sessionId, true, true)) {
			return false;
		}
		this._logService.info(`[${this.id}] Dev Container not running; recording the archive of '${sessionId}' when it runs again.`);
		this._deferredDevContainerArchives.set(rawId, { dispatched: false });
		this._storeDeferredDevContainerArchives();
		return true;
	}

	/** Removes a session's deferred archive, so that the host's archive state applies again. */
	private _takeDeferredDevContainerArchive(sessionId: string): IDeferredDevContainerArchive | undefined {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const deferred = rawId ? this._deferredDevContainerArchives.get(rawId) : undefined;
		if (rawId && deferred) {
			this._deferredDevContainerArchives.delete(rawId);
			this._storeDeferredDevContainerArchives();
		}
		return deferred;
	}

	private _putDeferredDevContainerArchive(sessionId: string, deferred: IDeferredDevContainerArchive): void {
		const rawId = this._sessionKeyFromChatId(sessionId);
		if (rawId && this._setSessionArchivedLocally(sessionId, true, true)) {
			this._deferredDevContainerArchives.set(rawId, deferred);
			this._storeDeferredDevContainerArchives();
		}
	}

	/** Records the deferred archives of the sessions that a listing of the running container's host has. */
	private _recordDeferredDevContainerArchives(listed: ReadonlySet<string>): void {
		let removed = false;
		for (const rawId of [...this._deferredDevContainerArchives.keys()]) {
			const sessionId = listed.has(rawId) ? this._sessionCache.get(rawId)?.sessionId : undefined;
			if (!sessionId) {
				// The host no longer has the session.
				this._deferredDevContainerArchives.delete(rawId);
				removed = true;
				continue;
			}
			if (this._recordingDeferredDevContainerArchives.has(rawId)) {
				continue;
			}
			this._recordingDeferredDevContainerArchives.add(rawId);
			// Queued like Mark as Done and Restore, so either can't interleave with it, and Restore can cancel it.
			void this._sessionArchiveSequencer.queue(sessionId, () => this._devContainerArchiveLimiter.queue(() => this._recordDeferredDevContainerArchive(rawId, sessionId)))
				.catch(error => this._logService.warn(`[${this.id}] Failed to record the archive of '${sessionId}' made while the Dev Container was stopped; retrying when it runs again.`, error))
				.finally(() => this._recordingDeferredDevContainerArchives.delete(rawId));
		}
		if (removed) {
			this._storeDeferredDevContainerArchives();
		}
	}

	private async _recordDeferredDevContainerArchive(rawId: string, sessionId: string): Promise<void> {
		// Restore may have cancelled it, or the container may have stopped again.
		if (!this._deferredDevContainerArchives.has(rawId) || !this.connection) {
			return;
		}
		// A failed attempt leaves it pending for the next listing.
		await this._setDevContainerSessionArchived(sessionId, true);
	}

	private _loadDeferredDevContainerArchives(): void {
		const { content } = deferredDevContainerArchivesValidator.validate(this._storageService.getObject(this._deferredDevContainerArchivesStorageKey, StorageScope.APPLICATION));
		for (const { session, dispatched } of content ?? []) {
			this._deferredDevContainerArchives.set(session, { dispatched: dispatched === true });
		}
	}

	private _storeDeferredDevContainerArchives(): void {
		if (this._deferredDevContainerArchives.size > 0) {
			const entries = [...this._deferredDevContainerArchives].map(([session, { dispatched }]) => dispatched ? { session, dispatched } : { session });
			this._storageService.store(this._deferredDevContainerArchivesStorageKey, JSON.stringify(entries), StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this._storageService.remove(this._deferredDevContainerArchivesStorageKey, StorageScope.APPLICATION);
		}
	}

	/**
	 * Records a session's archive state on the host. A rejected or timed-out change restores the previous state, with
	 * `previousArchivePending` as its pending state, before consumers see it.
	 */
	private async _setDevContainerSessionArchived(sessionId: string, archived: boolean, previousArchivePending = false): Promise<void> {
		const connection = this.connection;
		const backendUri = this._getBackendSessionUri(sessionId);
		const rawId = this._sessionKeyFromChatId(sessionId);
		// An archive deferred while the container was stopped stays pending until the host confirms it, so consumers
		// keep the session's state if the host rejects it.
		const deferred = archived && !!rawId && this._deferredDevContainerArchives.has(rawId);
		if (!connection || !backendUri) {
			throw new Error(archived
				? localize('devContainerAgentHost.archiveDisconnected', "Unable to archive Dev Container session '{0}' while disconnected.", sessionId)
				: localize('devContainerAgentHost.unarchiveDisconnected', "Unable to unarchive Dev Container session '{0}' while disconnected.", sessionId));
		}
		const timeoutError = () => new Error(archived
			? localize('devContainerAgentHost.archiveTimeout', "Timed out waiting for Dev Container session '{0}' to be archived.", sessionId)
			: localize('devContainerAgentHost.unarchiveTimeout', "Timed out waiting for Dev Container session '{0}' to be unarchived.", sessionId));
		const rejectedError = (reason: string) => new Error(archived
			? localize('devContainerAgentHost.archiveRejected', "Unable to archive Dev Container session '{0}': {1}", sessionId, reason)
			: localize('devContainerAgentHost.unarchiveRejected', "Unable to unarchive Dev Container session '{0}': {1}", sessionId, reason));
		const subscription = connection.getSubscription(StateComponents.Session, backendUri, 'RemoteAgentHostSessionsProvider.archive');
		const snapshot = Event.toPromise(Event.any<unknown>(subscription.object.onDidChange, subscription.object.onDidError ?? Event.None));
		const confirmationAction = Event.toPromise(Event.filter(connection.onDidAction, envelope =>
			envelope.channel === backendUri.toString()
			&& envelope.action.type === ActionType.SessionIsArchivedChanged
			&& envelope.action.isArchived === archived
		));
		// Loading the session on a restarted host can outlast a short idle timeout.
		this._devContainerArchiveOperations++;
		this._scheduleDevContainerStopIfIdle();
		try {
			// The host only confirms to active subscribers, which a restarted host has after loading the session.
			if (subscription.object.value === undefined) {
				let loadTimedOut = false;
				await raceTimeout(snapshot, DEV_CONTAINER_SESSION_LOAD_TIMEOUT_MS, () => loadTimedOut = true);
				if (loadTimedOut) {
					throw timeoutError();
				}
			}
			const state = subscription.object.value;
			if (state instanceof Error) {
				throw rejectedError(state.message);
			}
			let timedOut = false;
			const confirmation = raceTimeout(
				confirmationAction,
				DEV_CONTAINER_ARCHIVE_CONFIRMATION_TIMEOUT_MS,
				() => timedOut = true,
			);
			if (!this._setSessionArchived(sessionId, archived, deferred)) {
				throw new Error(archived
					? localize('devContainerAgentHost.archiveDisconnected', "Unable to archive Dev Container session '{0}' while disconnected.", sessionId)
					: localize('devContainerAgentHost.unarchiveDisconnected', "Unable to unarchive Dev Container session '{0}' while disconnected.", sessionId));
			}
			const deferredArchive = deferred ? this._deferredDevContainerArchives.get(rawId) : undefined;
			if (deferredArchive && !deferredArchive.dispatched) {
				deferredArchive.dispatched = true;
				this._storeDeferredDevContainerArchives();
			}
			const confirmationEnvelope = await confirmation;
			if (confirmationEnvelope?.rejectionReason) {
				if (!deferred) {
					this._setSessionArchivedLocally(sessionId, !archived, previousArchivePending);
				}
				throw rejectedError(confirmationEnvelope.rejectionReason);
			}
			if (timedOut) {
				if (!deferred) {
					this._setSessionArchivedLocally(sessionId, !archived, previousArchivePending);
				}
				throw timeoutError();
			}
			if (deferred && this._deferredDevContainerArchives.delete(rawId)) {
				this._storeDeferredDevContainerArchives();
				this._setSessionArchivedLocally(sessionId, true);
			}
		} finally {
			snapshot.cancel();
			confirmationAction.cancel();
			subscription.dispose();
			this._devContainerArchiveOperations--;
			this._scheduleDevContainerStopIfIdle();
		}
	}

	private _scheduleDevContainerStopIfIdle(): void {
		const idleTimeoutMs = this._configurationService.getValue<number>(DevContainerIdleTimeoutSettingId) * 1000;
		if (!this._devContainerLifecycle || !this.connection || this._store.isDisposed || idleTimeoutMs <= 0) {
			this._devContainerIdleScheduler.cancel();
			this._devContainerIdleSince = undefined;
			return;
		}
		const previousIdleSince = this._devContainerIdleSince;
		if (this._isDevContainerIdle()) {
			this._devContainerIdleSince ??= Date.now();
		} else {
			this._devContainerIdleSince = undefined;
		}
		if (previousIdleSince === undefined && this._devContainerIdleSince !== undefined) {
			this._logService.trace(`[${this.id}] Dev Container is idle; stopping it after ${idleTimeoutMs / 1000}s without an active session.`);
		}
		if (!this._devContainerIdleCheckRunning && (!this._devContainerIdleScheduler.isScheduled() || previousIdleSince !== this._devContainerIdleSince)) {
			const delay = this._devContainerIdleSince === undefined
				? DEV_CONTAINER_IDLE_POLL_INTERVAL_MS
				: Math.min(DEV_CONTAINER_IDLE_POLL_INTERVAL_MS, Math.max(0, idleTimeoutMs - (Date.now() - this._devContainerIdleSince)));
			this._devContainerIdleScheduler.schedule(delay);
		}
	}

	private _isDevContainerIdle(): boolean {
		const sessions = this.getKnownSessions();
		// Stopping needs the container's host, so idle time only counts while connected. Otherwise a lost
		// connection to an unreachable host fails every idle stop and its reconnect, without end.
		return !!this.connection && this._environmentIsConnected.get() && this._devContainerArchiveOperations === 0 && !sessions.some(session => {
			const status = session.status.get();
			return (status === SessionStatus.Untitled && !this._isEmptyDevContainerDraft(session)) || isActiveSessionStatus(status);
		});
	}

	private _hasUnarchivedDevContainerSession(exceptSessionId?: string): boolean {
		return this.getKnownSessions().some(session => session.sessionId !== exceptSessionId && !session.isArchived.get() && !this._isEmptyDevContainerDraft(session));
	}

	private _isEmptyDevContainerDraft(session: ISession): boolean {
		return session.status.get() === SessionStatus.Untitled
			&& !session.isNewSessionRequestInProgress?.get()
			&& !this._newSessionComposerService.hasDraftInputForSession(session.resource);
	}

	private async _stopDevContainerIfIdle(): Promise<void> {
		this._devContainerIdleCheckRunning = true;
		let stopped = false;
		try {
			const idleTimeoutMs = this._configurationService.getValue<number>(DevContainerIdleTimeoutSettingId) * 1000;
			if (this._devContainerLifecycle && idleTimeoutMs > 0 && this._isDevContainerIdle()
				&& this._devContainerIdleSince !== undefined
				&& Date.now() - this._devContainerIdleSince >= idleTimeoutMs) {
				const idleSeconds = Math.round((Date.now() - this._devContainerIdleSince) / 1000);
				this._devContainerIdleSince = undefined;
				this._logService.info(`[${this.id}] Stopping the Dev Container after ${idleSeconds}s without an active session (idle timeout ${idleTimeoutMs / 1000}s).`);
				stopped = await this._devContainerLifecycle.stop('idle');
			}
		} finally {
			this._devContainerIdleCheckRunning = false;
			if (!stopped) {
				this._scheduleDevContainerStopIfIdle();
			}
		}
	}

	override async deleteSessions(sessionIds: readonly string[]): Promise<void> {
		const ownerSessions: URI[] = [];
		const hostSessionIds: string[] = [];
		for (const sessionId of sessionIds) {
			const key = this._sessionKeyFromChatId(sessionId);
			const backendSession = key ? this._sessionCache.get(key)?.backendUri : undefined;
			if (backendSession && this._deleteSessionsOnDemand?.ownsSession(backendSession)) {
				if (!key || !this._sessionCache.has(key)) {
					throw new Error(localize('remoteAgentHost.deleteSessionNotFound', "Session not found."));
				}
				ownerSessions.push(backendSession);
			} else {
				hostSessionIds.push(sessionId);
			}
		}
		const hadSessions = hostSessionIds.some(sessionId => this._hasSession(sessionId));
		const detachedWorktrees = hostSessionIds.filter(sessionId => this._hasSession(sessionId)).map(sessionId => ({
			sessionId,
			handle: this._getDetachedWorktreeHandle(sessionId),
		})).filter((entry): entry is { sessionId: string; handle: string } => !!entry.handle);
		let deleteError: unknown;
		try {
			if (hadSessions && this._devContainerLifecycle) {
				await this._ensureDevContainerConnection();
			}
			await super.deleteSessions(hostSessionIds);
		} catch (error) {
			deleteError = error;
		}
		let worktreeError: unknown;
		let canDeleteDetachedWorktrees = true;
		if (!deleteError && this._devContainerLifecycle && hadSessions && !this._hasUnarchivedDevContainerSession()) {
			try {
				this._devContainerIdleScheduler.cancel();
				if (this.getKnownSessions().every(session => this._isEmptyDevContainerDraft(session))) {
					canDeleteDetachedWorktrees = await this._devContainerLifecycle.remove('delete');
				} else {
					// Only archived sessions remain; keep their Agent Host state in the stopped container.
					canDeleteDetachedWorktrees = await this._devContainerLifecycle.stop('delete');
					if (!canDeleteDetachedWorktrees) {
						this._devContainerIdleSince = undefined;
						this._scheduleDevContainerStopIfIdle();
					}
				}
			} catch (error) {
				worktreeError = error;
			}
		}
		if (!worktreeError && canDeleteDetachedWorktrees) {
			for (const { sessionId, handle } of detachedWorktrees) {
				if (this._hasSession(sessionId)) {
					continue;
				}
				try {
					await this._deleteDetachedWorktree(handle);
				} catch (error) {
					worktreeError ??= error;
				}
			}
		}
		if (deleteError) {
			throw deleteError;
		}
		if (worktreeError) {
			throw worktreeError;
		}
		if (ownerSessions.length > 0) {
			// Owner deletion can disconnect the host, so finish its AHP deletions first.
			await this._deleteSessionsOnDemand?.deleteSessions(ownerSessions);
		}
	}

	protected override _onNewSessionAbandoned(sessionId: string, reason: 'discarded' | 'sendFailed' | 'providerDisposed'): void {
		if (reason === 'sendFailed' || this._getNewSession(sessionId)?.hasBeenUsed) {
			return;
		}
		const handle = this._getDetachedWorktreeHandle(sessionId);
		if (handle) {
			void this._deleteDetachedWorktree(handle).catch(error =>
				this._logService.error(`[${this.id}] Failed to delete detached worktree for abandoned session '${sessionId}'.`, error));
		}
	}

	protected override _resolveArchivedState(rawId: string, isArchived: boolean): boolean {
		// The host still reports a session as open until it records its deferred archive.
		return this._deferredDevContainerArchives.has(rawId) || super._resolveArchivedState(rawId, isArchived);
	}

	protected override _onBackendSessionRemoved(rawId: string): void {
		const handle = readAgentDevContainerWorktreeMetadata(this._getSessionMetadataByKey(rawId))?.handle;
		if (handle) {
			void this._deleteDetachedWorktree(handle).catch(error =>
				this._logService.error(`[${this.id}] Failed to delete detached worktree for remotely removed session '${rawId}'.`, error));
		}
	}

	protected override _onHostReconciledSessions(rawIds: ReadonlySet<string>): void {
		this._listedConnection = this.connection;
		this._recordDeferredDevContainerArchives(rawIds);
		if (this._adoptionAwaitsListing) {
			this._adoptionAwaitsListing = false;
			// Callers of `adoptSession` retry on a change of sessions; one fires after this hook only when the listing changed any session.
			queueMicrotask(() => {
				if (!this._store.isDisposed) {
					this._onDidChangeSessions.fire({ added: [], removed: [], changed: [] });
				}
			});
		}
		const scope = this._devContainerWorktreeScope;
		if (!scope) {
			return;
		}
		const activeHandles = [...rawIds]
			.map(rawId => readAgentDevContainerWorktreeMetadata(this._getSessionMetadataByKey(rawId))?.handle)
			.filter((handle): handle is string => !!handle);
		const reconciliation = ++this._detachedWorktreeReconciliation;
		void (async () => {
			const connection = this._resolveDevContainerWorktreeConnection ? await this._resolveDevContainerWorktreeConnection() : this._localAgentHostService;
			if (reconciliation !== this._detachedWorktreeReconciliation) {
				return;
			}
			await connection.reconcileDetachedWorktrees?.(scope, activeHandles);
		})().catch(error =>
			this._logService.error(`[${this.id}] Failed to reconcile detached Dev Container worktrees.`, error));
	}

	private _getDetachedWorktreeHandle(sessionId: string): string | undefined {
		return readAgentDevContainerWorktreeMetadata(this._getSessionMetadata(sessionId))?.handle;
	}

	private async _setDetachedWorktreeArchived(sessionId: string, archived: boolean): Promise<void> {
		// TODO: Resolve experimental Dev Container worktree ownership across all sessions sharing this provider.
		const handle = this._getDetachedWorktreeHandle(sessionId);
		if (!handle) {
			return;
		}
		const connection = this._resolveDevContainerWorktreeConnection ? await this._resolveDevContainerWorktreeConnection() : this._localAgentHostService;
		if (!connection.setDetachedWorktreeArchived) {
			throw new Error(`Source Agent Host does not support ${archived ? 'archiving' : 'unarchiving'} prepared worktrees.`);
		}
		await connection.setDetachedWorktreeArchived(handle, archived);
	}

	private _deleteDetachedWorktree(handle: string): Promise<void> {
		const existing = this._detachedWorktreeDeletionTasks.get(handle);
		if (existing) {
			return existing;
		}
		const task = (async () => {
			const connection = this._resolveDevContainerWorktreeConnection ? await this._resolveDevContainerWorktreeConnection() : this._localAgentHostService;
			if (!connection.deleteDetachedWorktree) {
				throw new Error('Source Agent Host does not support deleting prepared worktrees.');
			}
			await connection.deleteDetachedWorktree(handle);
		})().finally(() => this._detachedWorktreeDeletionTasks.delete(handle));
		this._detachedWorktreeDeletionTasks.set(handle, task);
		return task;
	}

	// -- BaseAgentHostSessionsProvider hooks ---------------------------------

	protected get connection(): IAgentConnection | undefined { return this._connection; }

	protected override supportsDevContainerWorkspace(workspaceUri: URI): boolean {
		return workspaceUri.scheme === AGENT_HOST_SCHEME
			&& workspaceUri.authority === this._connectionAuthority
			&& !this._devContainerWorktreeScope
			&& !this.hostGroup;
	}

	protected get authenticationPending(): IObservable<boolean> { return this._effectiveAuthenticationPending; }

	protected get passiveRelay(): IObservable<boolean> { return this._passiveRelay; }

	protected get supportsOfflineDrafts(): boolean { return false; }

	/**
	 * Suspend cache-change tracking while sessions are unpublished (offline) so
	 * the on-disk snapshot survives an unreachable host. See
	 * {@link unpublishCachedSessions}.
	 */
	protected override _shouldTrackSessionCacheChanges(): boolean {
		return !this._unpublished;
	}

	protected _adapterOptions(agentProvider: string) {
		const typeIcon = this._workspaceTypeIcon;
		// Canvas pages load through the host's network.
		const remoteProxyEnabled = observableConfigValue(BrowserRemoteProxyEnabledSettingId, false, this._configurationService);
		return {
			readOnly: this._readOnly,
			allowOfflineDrafts: this._allowOfflineDrafts,
			// Support is unknown while disconnected; only a host known not to proxy browser connections removes canvases,
			// so a temporary disconnect keeps their pages.
			supportsCanvasPresentation: (agentProvider: string, connection: IAgentConnection | undefined, reader: IReader) =>
				!this.isWebPlatform && agentProvider === 'copilotcli' && remoteProxyEnabled.read(reader)
				&& getAgentHostTcpSupport(connection, reader) !== AgentHostTcpSupport.Unsupported,
			defaultChangesetKind: this._defaultChangesetKind,
			useSessionTitleForDefaultChat: agentProvider === 'copilot',
			buildWorkspace: (project: IAgentSessionMetadata['project'], workingDirectories: readonly URI[] | undefined, gitHubInfo: IObservable<IGitHubInfo | undefined>, gitState: ISessionGitState | undefined) => {
				const primary = workingDirectories?.[0];
				const uriForDescription = project?.uri ?? primary;
				const description = uriForDescription ? this._labelService.getUriLabel(dirname(uriForDescription), { relative: false }) : undefined;
				return RemoteAgentHostSessionsProvider.buildWorkspace(project, workingDirectories, this._workspaceHostLabel, gitHubInfo, gitState, description, typeIcon);
			},
		};
	}

	protected resourceSchemeForProvider(provider: string): string {
		return remoteAgentHostSessionTypeId(this._connectionAuthority, provider);
	}

	override getAllSessions(): ISession[] {
		return this._unpublished ? [] : super.getAllSessions();
	}

	override getSession(resource: URI): ISession | undefined {
		return this._unpublished ? undefined : super.getSession(resource);
	}

	async resolveSessionResource(resource: URI, reason?: SessionResourceResolveReason): Promise<URI | undefined> {
		const ownsResource = [...this._sessionCache.values()].some(session => isEqual(session.resource, resource));
		if (ownsResource) {
			this._reportAdoptableRowOpen(resource, reason, this._telemetryService);
		}
		return ownsResource ? resource : undefined;
	}

	async prepareSessionForOpen(_session: ISession, reason: SessionResourceResolveReason): Promise<void> {
		// Connecting on demand is a user connect that clears the disconnected mark, so restoring must not override the user's disconnect.
		if (reason === 'restore' && this._isUserDisconnected?.()) {
			return;
		}
		// A Dev Container stopped after inactivity starts again on input or a request, not when its session is shown.
		if (this._devContainerLifecycle?.idleStopped?.get()) {
			return;
		}
		if (!this._connection && this._connectOnDemand) {
			await this._connectOnDemand();
		}
	}

	protected override mapWorkingDirectoryUri(uri: URI): URI {
		// eslint-disable-next-line local/code-agent-host-uri-mapping -- defines this remote-only provider's working-directory mapper, also used while disconnected
		return toAgentHostUri(uri, this._connectionAuthority);
	}

	protected override mapProjectUri(uri: URI): URI {
		return toLocalProjectUri(uri, this._connectionAuthority);
	}

	protected override _diffUriMapper(): AgentHostUriMapper {
		return (uri, options) => options?.contentRef
			? toAgentHostContentUri(uri, this._connectionAuthority, options.fileUri)
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- wraps host filesystem diff resources alongside separate content-reference wrapping
			: toAgentHostUri(uri, this._connectionAuthority);
	}

	protected override _validateBeforeCreate(_sessionType: ISessionType): void {
		if (!this._connection) {
			throw new Error(localize('notConnectedSession', "Cannot create session: not connected to remote agent host '{0}'.", this.label));
		}
	}

	protected override _noAgentsErrorMessage(): string {
		return localize('noAgents', "Remote agent host '{0}' has not advertised any agents yet.", this.label);
	}

	protected override _notConnectedSendErrorMessage(): string {
		return localize('notConnectedSend', "Cannot send request: not connected to remote agent host '{0}'.", this.label);
	}

	// -- Connection lifecycle ------------------------------------------------

	/**
	 * Establish (or re-establish) the connection for this host on demand.
	 * Tunnel-backed providers use their relay hook; other providers fall
	 * back to the generic remote agent host reconnect path.
	 */
	async connect(): Promise<void> {
		if (this._connectOnDemand) {
			await this._connectOnDemand();
			return;
		}
		this._remoteAgentHostService.reconnect(this.remoteAddress);
		await this._remoteAgentHostService.waitForConnection(this.remoteAddress);
	}

	reconnectNow(): void {
		this._remoteAgentHostService.reconnectNow(this.remoteAddress);
	}

	/**
	 * Tear down the active connection for this host. Tunnel-backed providers
	 * use their relay hook; other providers fall back to the generic remote
	 * agent host disconnect path. Cached sessions are hidden from the UI so
	 * the sessions list reflects the disconnected state; the persisted cache
	 * is retained so sessions can be restored on reconnect.
	 */
	async disconnect(): Promise<void> {
		if (!this._retainSessionsOnDisconnect) {
			this.unpublishCachedSessions();
		}
		if (this._disconnectOnDemand) {
			await this._disconnectOnDemand();
			return;
		}
		await removeWebSocketRemoteAgentHostEntry(this._configurationService, this.remoteAddress);
		await this._remoteAgentHostService.removeRemoteAgentHost(this.remoteAddress);
	}

	async remove(): Promise<void> {
		if (this.canRemove === false) {
			throw new Error(localize('remoteAgentHost.cannotRemove', "This host cannot be removed locally."));
		}
		this.unpublishCachedSessions();
		if (this._removeOnDemand) {
			await this._removeOnDemand();
			return;
		}
		await this.disconnect();
	}

	/** Update the connection status for this provider. */
	setConnectionStatus(status: RemoteAgentHostConnectionStatus): void {
		transaction(tx => {
			this._connectionStatus.set(status, tx);
			if (status.kind === 'incompatible' || !this._connection) {
				this._automationStore.clearConnection(status.kind === 'incompatible' ? 'incompatible' : 'disconnected');
			}
		});
	}

	/** Refresh the provider's display name and notify picker consumers. */
	setLabel(name: string): void {
		this._defaultLabel = name || this.remoteAddress;
		this._updateLabel();
	}

	private _updateLabel(): void {
		const label = this._remoteAgentHostService.getDisplayNameOverride(this.remoteAddress) ?? this._defaultLabel;
		if (this._label === label) {
			return;
		}
		this._label = label;
		this._browseActions = this._browseActions.map(action => ({ ...action, description: label }));
		this._refreshSessionWorkspaces();
		this._onDidChangeSessionTypes.fire();
	}

	/** Seed offline rows, optionally refreshing discovery-owned display metadata and workspace-less intent. */
	seedSessions(metas: readonly IAgentSessionMetadata[], options?: { readonly updateExisting?: boolean; readonly workspaceless?: boolean }): void {
		const added: ISession[] = [];
		const changed: ISession[] = [];
		for (const rawMeta of metas) {
			const meta = this._adoptSessionMeta(rawMeta);
			const rawId = meta.session.toString();
			const existing = this._sessionCache.get(rawId);
			if (existing) {
				let didChange = false;
				const source = this._activitySources.get(existing);
				if (source?.source !== 'discovery' || meta.modifiedTime >= source.modifiedTime) {
					transaction(tx => {
						didChange = options?.updateExisting
							? existing.updateDiscoveryMetadata({ ...meta, modifiedTime: Math.max(meta.modifiedTime, existing.updatedAt.get().getTime()) }, options.workspaceless)
							: existing.backfillProject(meta.project);
						if (!this._connection && source?.source !== 'host') {
							if (meta.status !== undefined) {
								const status = mapProtocolStatus(meta.status);
								if (status !== existing.status.get()) {
									existing.status.set(status, tx);
									didChange = true;
								}
							}
							this._activitySources.set(existing, { source: 'discovery', modifiedTime: meta.modifiedTime });
						}
					});
				}
				if (didChange) {
					changed.push(existing);
				}
				continue;
			}
			const adapter = this.createAdapter(meta);
			if (options?.updateExisting) {
				adapter.updateDiscoveryMetadata(meta, options.workspaceless);
			}
			this._activitySources.set(adapter, { source: 'discovery', modifiedTime: meta.modifiedTime });
			this._sessionCache.set(rawId, adapter);
			added.push(adapter);
		}
		if (added.length > 0 || changed.length > 0) {
			this._onDidChangeSessions.fire({ added, removed: [], changed });
		}
	}

	protected override createAdapter(meta: IAgentSessionMetadata): AgentHostSessionAdapter {
		const adapter = super.createAdapter(meta);
		if (this._connection) {
			this._activitySources.set(adapter, { source: 'host' });
		}
		// Also a session the summary cache left out, which the host still reports as open.
		if (this._deferredDevContainerArchives.has(meta.session.toString())) {
			transaction(tx => {
				adapter.isArchived.set(true, tx);
				adapter.archivePending.set(true, tx);
			});
		}
		return adapter;
	}

	protected override batchBackendRegistrations<T>(fn: () => T): T {
		return this.agentHostConnectionsService.batchSessionResolutionChanges(fn);
	}

	protected override registerBackendSession(backendSession: URI, provider: string): void {
		this.agentHostConnectionsService.registerSessionResource(backendSession, this._connectionAuthority, provider);
		const resource = this._mapSessionResource?.(backendSession);
		if (resource && !this._sessionResourceAliases.has(backendSession.toString())) {
			this._sessionResourceAliases.set(backendSession.toString(), this.agentHostConnectionsService.registerSessionResourceAlias(resource, backendSession, this._connectionAuthority, provider));
		}
	}

	protected override unregisterBackendSession(backendSession: URI): void {
		this._sessionResourceAliases.deleteAndDispose(backendSession.toString());
		this.agentHostConnectionsService.unregisterSessionResource(backendSession, this._connectionAuthority);
	}

	protected override _mapBackendSessionResource(resource: URI): URI | undefined {
		return this._mapSessionResource?.(resource) ?? super._mapBackendSessionResource(resource);
	}

	protected override sessionResource(resource: URI, scheme: string): URI {
		return this._mapSessionResource?.(resource) ?? super.sessionResource(resource, scheme);
	}

	protected override updateAdapter(adapter: AgentHostSessionAdapter, meta: IAgentSessionMetadata): boolean {
		this._activitySources.set(adapter, { source: 'host' });
		return super.updateAdapter(adapter, meta);
	}

	/**
	 * Reads older sandbox cache rows without dropping their exact backend identity.
	 */
	protected override _adoptSessionMeta(meta: IAgentSessionMetadata): IAgentSessionMetadata {
		const alias = this._sessionSchemeAlias;
		if (alias && meta.provider === undefined && meta.session.scheme === alias.ui) {
			return { ...meta, provider: alias.ui, session: meta.session.with({ scheme: alias.backend }) };
		}
		if (!alias || meta.provider || meta.session.scheme !== alias.backend) {
			return meta;
		}
		return { ...meta, provider: alias.ui };
	}

	/**
	 * Sandbox creation retains its host-specific addressing contract.
	 */
	protected override _backendSessionScheme(agentProvider: string): string {
		const alias = this._sessionSchemeAlias;
		return alias && agentProvider === alias.ui ? alias.backend : super._backendSessionScheme(agentProvider);
	}

	protected override _logicalSessionTypeForBackendScheme(backendScheme: string): string {
		const alias = this._sessionSchemeAlias;
		return alias && backendScheme === alias.backend ? alias.ui : backendScheme;
	}

	setAuthenticationPending(pending: boolean): void {
		// Sticky: once the first authentication pass settles, never surface
		// pending again. Subsequent re-auths happen silently in the background.
		if (this._authenticationSettled) {
			return;
		}
		if (!pending) {
			this._authenticationSettled = true;
		}
		this._authenticationPending.set(pending, undefined);
		if (!pending) {
			this._resumeNewSessionAfterAuthenticationSettles();
		}
	}

	/**
	 * Wire a live connection to this provider, enabling session operations and folder browsing.
	 */
	setConnection(connection: IAgentConnection, defaultDirectory?: string): void {
		if (this._connection === connection && this._defaultDirectory === defaultDirectory) {
			return;
		}

		this._sessionListVersion.set(0, undefined);
		const wasUnpublished = this._unpublished;
		this._connectionListeners.clear();
		this._sessionStateSubscriptions.clearAndDisposeAll();
		this._connection = connection;
		this._connectionListeners.add(autorun(reader => {
			this._passiveRelay.set(isPassiveRelayConnection(connection.initializeResult.read(reader)), undefined);
		}));
		this._devContainerIdleSince = undefined;
		this._connectionChanged.trigger(undefined);
		this._automationStore.setConnection(connection);
		this._defaultDirectory = defaultDirectory;
		this._unpublished = false;
		this.updateResourceLabelHomes();

		this._syncRootState(connection.rootState.value);
		this._connectionListeners.add(connection.rootState.onDidChange(() => {
			this._syncRootState(connection.rootState.value);
		}));
		if (connection.rootState.onDidError) {
			this._connectionListeners.add(connection.rootState.onDidError(error => {
				this._syncRootState(error);
			}));
		}

		this._attachConnectionListeners(connection, this._connectionListeners);

		// Always refresh sessions when a connection is (re)established.
		// `_refreshSessions` owns `_cacheInitialized` (set on a successful
		// list) and arms a backoff retry if the first attempt fails.
		this._refreshSessions(wasUnpublished);
		this._scheduleDevContainerStopIfIdle();
	}

	/**
	 * Clear the connection, e.g. when the remote host disconnects.
	 * Retains the provider registration so it remains visible in the UI,
	 * and **preserves** the cached session list so previously loaded
	 * sessions stay visible while we're offline. Callers that know the
	 * host is unreachable should follow up with {@link unpublishCachedSessions}.
	 */
	clearConnection(): void {
		this._sessionListVersion.set(0, undefined);
		this._devContainerIdleScheduler.cancel();
		this._devContainerIdleSince = undefined;
		this._connectionListeners.clear();
		this._sessionStateSubscriptions.clearAndDisposeAll();
		this._onDidDisconnect.fire();
		this._connection = undefined;
		this._listedConnection = undefined;
		this._passiveRelay.set(false, undefined);
		this._connectionChanged.trigger(undefined);
		this._automationStore.clearConnection(this._connectionStatus.get().kind === 'incompatible' ? 'incompatible' : 'disconnected');
		this._defaultDirectory = undefined;
		this.updateResourceLabelHomes();
		this._disposeAllNewSessions();
		this._syncRootState(undefined);

		// Drop only the transient pending/draft sessions; keep the persisted
		// cache so the workspace picker keeps showing offline sessions.
		if (this._pendingSessions.size > 0) {
			const pending = [...this._pendingSessions.values()];
			this._pendingSessions.clear();
			this._onDidChangeSessions.fire({ added: [], removed: pending, changed: [] });
		}

		// Reset the in-memory cache-initialized flag so a fresh connection
		// triggers a full list refresh (which will reconcile against the
		// persisted entries we keep on disk).
		this._cacheInitialized = false;
		this._cancelSessionRefreshRetry();
	}

	private updateResourceLabelHomes(): void {
		const homes = this.getResourceLabelHomes();
		for (const session of this.getKnownSessions()) {
			try {
				if (session.sessionType !== 'copilotcli') {
					continue;
				}
				const label = this.getResourceLabelHomeLabel(session);
				for (const artifact of session.artifacts?.get() ?? []) {
					if (!artifact.uri) {
						continue;
					}
					// eslint-disable-next-line local/code-agent-host-uri-mapping -- artifact label homes are derived from wrapped Agent Host filesystem resources
					const artifactUri = artifact.uri.scheme === AGENT_HOST_SCHEME ? fromAgentHostUri(artifact.uri) : artifact.uri;
					const match = /^(?<home>.*\/session-state\/[^/]+)(?:\/|$)/.exec(artifactUri.path);
					if (match?.groups?.home) {
						// eslint-disable-next-line local/code-agent-host-uri-mapping -- wraps an artifact filesystem home for this remote host's resource labels
						homes.push({ uri: toAgentHostUri(artifactUri.with({ path: match.groups.home, query: null, fragment: null }), this._connectionAuthority), label });
					}
				}
			} catch (error) {
				this._logService.error(`[${this.id}] Failed to read artifact label homes for session '${session.sessionId}'.`, error);
			}
		}
		this.updateResourceLabelHomeFormatters(homes, this._labelService);
	}

	/**
	 * Hide cached sessions from the UI without discarding them. Called by the
	 * host-tracking contributions when they determine the remote host is
	 * unreachable (tunnel offline or SSH reconnect failed). The in-memory
	 * cache and persisted storage are left intact so the sessions can be
	 * restored if the host comes back online in this session, or on the next
	 * launch. The next {@link setConnection} call re-announces the cached
	 * entries.
	 */
	unpublishCachedSessions(): void {
		// Abandon a listing in flight, so it can't mark the hidden list ready, then invalidate readiness
		// before observers can sample the hidden list as an authoritative empty result.
		this._cancelSessionRefreshRetry();
		this._sessionListVersion.set(0, undefined);
		if (this._unpublished) {
			return;
		}
		this._unpublished = true;
		if (this._sessionCache.size > 0) {
			this._onDidChangeSessions.fire({ added: [], removed: [], changed: [] });
		}
	}

	/**
	 * Removes every session and the persisted cache for good, for a host that no
	 * longer exists, such as a deleted Dev Container environment. Unlike
	 * {@link unpublishCachedSessions}, the sessions are reported as removed, so
	 * open views and session state are cleaned up. Unlike a removal reported by
	 * the host, nothing is asked of the host or the source host.
	 */
	forgetSessions(): void {
		this._cancelSessionRefreshRetry();
		const pending = [...this._pendingSessions.values()];
		this._pendingSessions.clear();
		const forgotten = coalesce([...this._sessionCache.keys()].map(rawId => this._removeCachedSession(rawId)));
		this._storageService.remove(this._storageKey, StorageScope.APPLICATION);
		this._deferredDevContainerArchives.clear();
		this._storageService.remove(this._deferredDevContainerArchivesStorageKey, StorageScope.APPLICATION);
		if (pending.length > 0 || forgotten.length > 0) {
			this._onDidChangeSessions.fire({ added: [], removed: [...pending, ...forgotten], changed: [] });
		}
		for (const session of forgotten) {
			session.dispose();
		}
	}

	/**
	 * Continues a session that another provider listed for the same agent host
	 * session, so that open views move to this provider's session.
	 */
	adoptSession(from: ISession, backendSession: URI, backendChats?: ResourceMap<URI>): boolean {
		if (this._unpublished) {
			return false;
		}
		// A cache restored from storage or listed over an earlier connection can lack the session's peer chats.
		if (!this._connection || this._listedConnection !== this._connection) {
			this._adoptionAwaitsListing = true;
			this._ensureSessionCache();
			return false;
		}
		this._ensureSessionCache();
		const to = this._sessionCache.get(backendSession.toString());
		if (!to) {
			return false;
		}
		// Chat resources differ between providers; map them through the host's chat resources.
		const chats = new ResourceMap<URI>();
		chats.set(from.mainChat.get().resource, to.mainChat.get().resource);
		if (backendChats?.size) {
			const ownChats = new ResourceMap<URI>();
			for (const chat of to.chats.get()) {
				const backendChat = this.getBackendChatResource(chat.resource);
				if (backendChat) {
					ownChats.set(backendChat, chat.resource);
				}
			}
			for (const [chat, backendChat] of backendChats) {
				const ownChat = ownChats.get(backendChat);
				if (ownChat) {
					chats.set(chat, ownChat);
				}
			}
		}
		this._onDidReplaceSession.fire({ from, to, chats });
		return true;
	}

	// -- Session-type sync ---------------------------------------------------

	protected _formatSessionTypeLabel(agentLabel: string): string {
		return agentLabel;
	}

	// -- Workspaces ----------------------------------------------------------

	/**
	 * The host name appended to this host's workspace labels, or `undefined` when it would add
	 * nothing — in web the workbench is already scoped to a single host by the host picker.
	 */
	private get _workspaceHostLabel(): string | undefined {
		if (this.isWebPlatform || this._omitHostFromWorkspaceLabel) {
			return undefined;
		}
		return this._workspaceHostLabelOverride?.get() ?? this.label;
	}

	static buildWorkspace(project: IAgentSessionMetadata['project'], workingDirectories: readonly URI[] | undefined, providerLabel: string | undefined, gitHubInfo: IObservable<IGitHubInfo | undefined>, gitState: ISessionGitState | undefined, description?: string, typeIcon?: ThemeIcon): ISessionWorkspace | undefined {
		return buildAgentHostSessionWorkspace(project, workingDirectories, { providerLabel, fallbackIcon: Codicon.remote, requiresWorkspaceTrust: true, description, group: SESSION_WORKSPACE_GROUP_REMOTE, typeIcon }, gitHubInfo, gitState);
	}

	private _buildWorkspaceFromUri(uri: URI): ISessionWorkspace {
		const folderName = basename(uri) || uri.path;
		const hostLabel = this._workspaceHostLabel;
		return {
			uri,
			label: hostLabel ? `${folderName} [${hostLabel}]` : folderName,
			description: this._labelService.getUriLabel(dirname(uri), { relative: false }),
			group: SESSION_WORKSPACE_GROUP_REMOTE,
			icon: Codicon.remote,
			folders: [{
				root: uri,
				workingDirectory: uri,
				name: folderName,
				description: undefined,
				gitRepository: { uri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined) },
			}],
			requiresWorkspaceTrust: true,
			isVirtualWorkspace: false,
		};
	}

	resolveWorkspace(repositoryUri: URI): ISessionWorkspace | undefined {
		return this._isOnThisHost(repositoryUri) ? this._buildWorkspaceFromUri(repositoryUri) : undefined;
	}

	protected override _isResourceOfThisHost(resource: URI): boolean {
		return this._isOnThisHost(resource);
	}

	/**
	 * Whether a URI is a resource of this connection. Every agent-host provider shares the
	 * agent-host scheme, so without the authority check the workspace picker's first-match-wins
	 * lookup would attribute a folder picked on one host to whichever provider is iterated first.
	 */
	private _isOnThisHost(uri: URI): boolean {
		return uri.scheme === AGENT_HOST_SCHEME && uri.authority === this._connectionAuthority;
	}

	/**
	 * Whether this host clones repositories: a cloud sandbox's agent host, which manages projects, as
	 * {@link cloneRepository} requires.
	 */
	get canCloneRepository(): boolean {
		const connection = this.connection;
		const root = connection instanceof AgentHostProtocolClient ? connection.rootState.value : undefined;
		return !!root && !(root instanceof Error) && readCloudSandboxProjects(root) !== undefined;
	}

	async cloneRepository(repository: URI, token: CancellationToken): Promise<ISessionWorkspace> {
		const connection = this.connection;
		if (!connection) {
			throw new Error(localize('cloneRepository.disconnected', "Connect to {0} before cloning a repository.", this.label));
		}
		if (!(connection instanceof AgentHostProtocolClient)) {
			throw new Error(localize('cloneRepository.unsupported', "Repository cloning is not supported by {0}.", this.label));
		}
		const store = this._connectionListeners.add(new DisposableStore());
		try {
			store.add(Event.once(connection.onDidClose)(() => store.dispose()));
			const prepare = createCloudSandboxSessionPreparation(
				connection.rootState,
				(method, params) => connection.traceRepositoryPreparation('repository.clone', () => connection.sendHostExtensionRequest(method, params)),
				store,
				operation => connection.traceRepositoryPreparation('repository.prepare', operation),
			);
			const directory = await prepare(repository, token);
			if (!directory) {
				throw new Error(localize('cloneRepository.unsupported', "Repository cloning is not supported by {0}.", this.label));
			}
			return this._buildWorkspaceFromUri(connection.resourceUris.fromAgentHost(directory));
		} finally {
			this._connectionListeners.delete(store);
		}
	}

	canonicalizeWorkspaceUri(workspaceUri: URI): URI {
		return this._devContainerSourceWorkspaceUri ?? workspaceUri;
	}

	// -- Browse --------------------------------------------------------------

	/**
	 * Where folder browsing starts: the host's default directory, or else a folder of one of its
	 * sessions. Folders outside this connection, such as the repository URL a host reports as a
	 * session's project, are not on the host, and the file dialog would fall back to local files for
	 * them; a session with such a project still offers its working directory.
	 */
	private _folderBrowseUri(): URI | undefined {
		if (this._defaultDirectory) {
			return agentHostUri(this._connectionAuthority, this._defaultDirectory);
		}
		for (const session of this.getSessions()) {
			const folder = session.workspace.get()?.folders[0];
			const start = [folder?.root, folder?.workingDirectory].find(uri => uri && this._isOnThisHost(uri));
			if (start) {
				return start;
			}
		}
		return undefined;
	}

	private async _browseForFolder(): Promise<ISessionWorkspace | undefined> {
		// Establish connection on demand if a hook is provided (e.g. tunnel relay)
		if (!this._connection && this._connectOnDemand) {
			try {
				await this._connectOnDemand();
			} catch (err) {
				this._notificationService.error(localize('connectFailed', "Failed to connect to remote agent host '{0}': {1}", this.label, err instanceof Error ? err.message : String(err)));
				return undefined;
			}
		}

		if (!this._connection) {
			this._notificationService.error(localize('notConnected', "Unable to connect to remote agent host '{0}'.", this.label));
			return undefined;
		}

		if (!this._folderBrowseUri()) {
			await this._refreshSessions();
		}
		const defaultUri = this._folderBrowseUri();
		if (!defaultUri) {
			this._notificationService.info(localize('noRemoteFolders', "'{0}' does not offer folders to browse.", this.label));
			return undefined;
		}

		try {
			const selected = await this._fileDialogService.showOpenDialog({
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
				title: localize('selectRemoteFolder', "Select Folder on {0}", this.label),
				availableFileSystems: [AGENT_HOST_SCHEME],
				defaultUri,
			});
			if (selected?.[0]) {
				return this._buildWorkspaceFromUri(selected[0]);
			}
		} catch (err) {
			this._notificationService.error(localize('browseRemoteFolderFailed', "Failed to browse folders on '{0}': {1}", this.label, err instanceof Error ? err.message : String(err)));
		}
		return undefined;
	}

	/**
	 * Enumerate subdirectories below {@link _defaultDirectory}, filtered
	 * by a case-insensitive substring query. Backs the inline folder
	 * list rendered by the mobile workspace picker sheet so users can
	 * pick a folder without opening a separate file-dialog.
	 *
	 * The query supports light path navigation: a `/` in the query is
	 * treated as a path delimiter, listing children of `<default>/<prefix>`
	 * and matching the part after the last slash. So typing `projects/`
	 * drills into the `projects` directory, and `projects/foo` lists
	 * children of `projects` whose name contains `foo`.
	 *
	 * Hidden directories (those starting with `.`) are omitted, results
	 * are sorted by name, and the cancellation token is honored before
	 * and after the network round-trip so stale queries don't surface
	 * after the user has typed more characters.
	 */
	private async _listRemoteFolders(query: string, token: CancellationToken): Promise<readonly ISessionWorkspace[]> {
		// Establish a connection on demand if a hook is available; if it
		// fails or is unavailable, return empty so the sheet renders an
		// empty result rather than throwing.
		if (!this._connection && this._connectOnDemand) {
			try {
				await this._connectOnDemand();
			} catch {
				return [];
			}
		}
		if (!this._connection || token.isCancellationRequested) {
			return [];
		}

		const rootAgentHostUri = this._folderBrowseUri();
		if (!rootAgentHostUri) {
			return [];
		}

		// Parse path navigation out of the query. Anything before the
		// last `/` is a relative directory we descend into; the part
		// after is the filter we apply to that directory's children.
		const trimmed = query.trim();
		const lastSlash = trimmed.lastIndexOf('/');
		let listingAgentHostUri = rootAgentHostUri;
		let filter = trimmed;
		if (lastSlash >= 0) {
			const subPath = trimmed.slice(0, lastSlash).replace(/^\/+|\/+$/g, '');
			filter = trimmed.slice(lastSlash + 1);
			if (subPath) {
				listingAgentHostUri = URI.joinPath(rootAgentHostUri, subPath);
			}
		}
		// eslint-disable-next-line local/code-agent-host-uri-mapping -- unwraps this remote-only provider's filesystem browse URI for resourceList
		const listingOriginalUri = fromAgentHostUri(listingAgentHostUri);

		let entries;
		try {
			const result = await this._connection.resourceList(listingOriginalUri);
			entries = result.entries;
		} catch {
			return [];
		}
		if (token.isCancellationRequested) {
			return [];
		}

		const lowerFilter = filter.toLocaleLowerCase();
		const folders: ISessionWorkspace[] = [];
		for (const entry of entries) {
			if (entry.type !== 'directory') {
				continue;
			}
			if (entry.name.startsWith('.')) {
				continue;
			}
			if (lowerFilter && !entry.name.toLocaleLowerCase().includes(lowerFilter)) {
				continue;
			}
			const childUri = URI.joinPath(listingAgentHostUri, entry.name);
			// Use a folder icon for inline list rows — `Codicon.remote`
			// is the right choice for the host-level browse action,
			// but per-folder rows read better as folder glyphs.
			folders.push({ ...this._buildWorkspaceFromUri(childUri), icon: Codicon.folder });
		}
		folders.sort((a, b) => a.label.localeCompare(b.label));
		return folders;
	}
}
