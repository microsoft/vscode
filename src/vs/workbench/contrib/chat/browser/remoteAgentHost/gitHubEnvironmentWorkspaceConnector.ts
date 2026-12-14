/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { rejectIfNotCanceled, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, observableValue, runOnChange, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { findRemoteAgentHostSessionTypeAuthority } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import type { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, agentHostConnectionLabelFormatter, isAgentHostUriOnAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress, cloudSandboxEnvironmentIdFromAuthority, CloudSandboxRequestError } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { GitHubEnvironmentsEnabledSettingId, IMissionControlEnvironmentService, MissionControlConnectBlockedError, MissionControlConnectBlockedReason } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { EditorActivation } from '../../../../../platform/editor/common/editor.js';
import { isRetryableMissionControlError, missionControlRetryDelay } from '../../../../../platform/github/common/missionControl/missionControlError.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, IPromptChoice, Severity } from '../../../../../platform/notification/common/notification.js';
import { NotificationActionTelemetryId, NotificationTelemetryId } from '../../../../../platform/notification/common/notificationTelemetry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ErrorPlaceholderEditor } from '../../../../browser/parts/editor/editorPlaceholder.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../../common/editor.js';
import { IAgentHostFileSystemService } from '../../../../services/agentHost/common/agentHostFileSystemService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { ChatSessionsExtensions, IAsyncChatSessionActivationRegistry } from '../../common/chatSessionsService.js';

/** Covers both environment discovery and connection. */
const CONNECT_RESERVATION_MS = 90_000;

/** Longer server-requested pauses are left to the user's Retry. */
const MAX_AUTOMATIC_RETRY_DELAY_MS = 15_000;

const REFRESH_EXPLORER_COMMAND_ID = 'workbench.files.action.refreshFilesExplorer';

export const IGitHubEnvironmentWorkspaceService = createDecorator<IGitHubEnvironmentWorkspaceService>('gitHubEnvironmentWorkspaceService');

/** Connects a desktop editor to the GitHub Environments hosting its workspace. */
export interface IGitHubEnvironmentWorkspaceService {
	readonly _serviceBrand: undefined;
	/** Only desktop editors own their workspace connections. */
	readonly enabled: boolean;
	/** Fires when the window's admission state for an environment changes. */
	readonly onDidChangeConnectionState: Event<string>;
	/** Wait for the current attempt. Returns false on cancellation, failure or an unknown authority. */
	whenConnected(authority: string, token: CancellationToken): Promise<boolean>;
	/** Like {@link whenConnected}, but retry a failed or lost connection for a user request. */
	connect(authority: string, token: CancellationToken): Promise<boolean>;
	/** A peer's connection doesn't count until Mission Control admits this window. */
	isConnected(authority: string): boolean;
}

function workspaceEnvironmentId(resource: URI, entries: readonly IRemoteAgentHostEntry[]): string | undefined {
	const id = resource.scheme === AGENT_HOST_SCHEME ? cloudSandboxEnvironmentIdFromAuthority(resource.authority) : undefined;
	if (id === undefined) {
		return undefined;
	}
	const address = cloudSandboxAddress(id);
	return entries.some(entry => entry.connection.type === RemoteAgentHostEntryType.CloudSandbox
		&& entry.connection.address === address && entry.connection.environmentKind !== 'user-local') ? undefined : id;
}

/** The first folder on each GitHub Environment, in workspace order. */
export function getGitHubEnvironmentWorkspaceFolders(workspaceContextService: IWorkspaceContextService, configuredEntries: readonly IRemoteAgentHostEntry[] = []): Map<string, URI> {
	const folders = new Map<string, URI>();
	for (const folder of workspaceContextService.getWorkspace().folders) {
		const environmentId = workspaceEnvironmentId(folder.uri, configuredEntries);
		if (environmentId !== undefined && !folders.has(environmentId)) {
			folders.set(environmentId, folder.uri);
		}
	}
	return folders;
}

type ConnectState = 'connecting' | 'connected' | 'failed' | 'disconnected';

export class GitHubEnvironmentWorkspaceService extends Disposable implements IGitHubEnvironmentWorkspaceService {
	declare readonly _serviceBrand: undefined;
	readonly enabled: boolean;

	private readonly _onDidChangeConnectionState = this._register(new Emitter<string>());
	readonly onDidChangeConnectionState = this._onDidChangeConnectionState.event;
	private readonly _environments = this._register(new DisposableMap<string, GitHubEnvironmentWorkspaceConnection>());

	constructor(
		isWeb: boolean,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
	) {
		super();
		this.enabled = !isWeb && !environmentService.isSessionsWindow;
		if (!this.enabled) {
			return;
		}

		this._update(false);
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._update(true)));
		this._register(this._remoteAgentHostService.onDidChangeConfiguredEntries(() => this._update(false)));

		// Wait before the lower-priority chat activators look up this connection.
		this._register(Registry.as<IAsyncChatSessionActivationRegistry>(ChatSessionsExtensions.AsyncActivation).register({
			priority: 2,
			matchSessionType: sessionType => this._authorityForSessionType(sessionType) !== undefined,
			waitForActivation: async (_accessor, sessionType) => {
				const authority = this._authorityForSessionType(sessionType);
				if (authority !== undefined) {
					await this.whenConnected(authority, CancellationToken.None);
				}
				return false;
			},
		}));
	}

	whenConnected(authority: string, token: CancellationToken): Promise<boolean> {
		return this._getEnvironment(authority)?.whenConnected(token) ?? Promise.resolve(false);
	}

	connect(authority: string, token: CancellationToken): Promise<boolean> {
		return this._getEnvironment(authority)?.connect(token) ?? Promise.resolve(false);
	}

	isConnected(authority: string): boolean {
		return this._getEnvironment(authority)?.isConnected() ?? false;
	}

	private _getEnvironment(authority: string): GitHubEnvironmentWorkspaceConnection | undefined {
		const environmentId = cloudSandboxEnvironmentIdFromAuthority(authority);
		return environmentId === undefined ? undefined : this._environments.get(environmentId);
	}

	private _authorityForSessionType(sessionType: string): string | undefined {
		return findRemoteAgentHostSessionTypeAuthority(sessionType, [...this._environments.keys()].map(environmentId => agentHostAuthority(cloudSandboxAddress(environmentId))));
	}

	private _update(folderAdded: boolean): void {
		const { folders, configuration } = this._workspaceContextService.getWorkspace();
		const entries = this._remoteAgentHostService.configuredEntries;
		const environments = new Set(folders.map(folder => workspaceEnvironmentId(folder.uri, entries)));
		// On first open the workspace file itself may be the only known resource.
		if (configuration) {
			environments.add(workspaceEnvironmentId(configuration, entries));
		}
		for (const environmentId of this._environments.keys()) {
			if (!environments.has(environmentId)) {
				this._environments.deleteAndDispose(environmentId);
			}
		}
		for (const environmentId of environments) {
			if (environmentId !== undefined && !this._environments.has(environmentId)) {
				this._environments.set(environmentId, this._instantiationService.createInstance(
					GitHubEnvironmentWorkspaceConnection, environmentId, folderAdded,
					address => this._onDidChangeConnectionState.fire(address),
				));
			}
		}
	}
}

/** Owns one environment's connection attempts, filesystem registration and recovery UI. */
class GitHubEnvironmentWorkspaceConnection extends Disposable {

	private readonly _address: string;
	private readonly _authority: string;
	private readonly _state = observableValue<ConnectState>(this, 'connecting');
	private readonly _token = cancelOnDispose(this._store);
	private _blocked = false;
	private readonly _reservation = this._register(new MutableDisposable());
	private readonly _fileSystemRegistration = this._register(new MutableDisposable());
	private _registeredConnection: IAgentConnection | undefined;
	private readonly _notification = this._register(new MutableDisposable());

	constructor(
		private readonly _environmentId: string,
		folderAdded: boolean,
		private readonly _onDidChangeConnectionState: (address: string) => void,
		@IAgentHostFileSystemService private readonly _fileSystemService: IAgentHostFileSystemService,
		@IMissionControlEnvironmentService private readonly _missionControlService: IMissionControlEnvironmentService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IDefaultAccountService private readonly _defaultAccountService: IDefaultAccountService,
		@IPreferencesService private readonly _preferencesService: IPreferencesService,
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IEditorService private readonly _editorService: IEditorService,
		@ILabelService private readonly _labelService: ILabelService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._address = cloudSandboxAddress(_environmentId);
		this._authority = agentHostAuthority(this._address);

		// Waiters must not outlive the folder that this connection is for.
		this._register(toDisposable(() => this._setState('failed')));

		// Only an external refresh changes online status, so this can't loop.
		const online = derived(reader => this._missionControlService.hosts.read(reader).some(host => host.id === _environmentId && host.status === 'online'));
		this._register(runOnChange(online, isOnline => {
			if (isOnline && this._state.get() === 'failed') {
				this._connect(true);
			}
		}));
		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._onDidChangeConnections()));

		this._connect(folderAdded);
	}

	async whenConnected(token: CancellationToken): Promise<boolean> {
		const state = await waitForState(this._state, state => state !== 'connecting', undefined, token).catch(rejectIfNotCanceled);
		return state === 'connected' && !token.isCancellationRequested;
	}

	connect(token: CancellationToken): Promise<boolean> {
		if (this._store.isDisposed || token.isCancellationRequested) {
			return Promise.resolve(false);
		}
		if (this._state.get() === 'failed' || this._state.get() === 'disconnected') {
			this._connect(true);
		}
		return this.whenConnected(token);
	}

	isConnected(): boolean {
		return this._state.get() === 'connected';
	}

	private async _connect(afterStartup: boolean): Promise<void> {
		this._blocked = false;
		this._setState('connecting');
		this._notification.clear();
		try {
			await this._connectWithRetry();
		} catch (error) {
			if (this._store.isDisposed) {
				return;
			}
			this._reservation.clear();
			this._blocked = error instanceof MissionControlConnectBlockedError;
			this._setState('failed');
			if (error instanceof MissionControlConnectBlockedError) {
				this._notifyBlocked(error.reason);
			} else if (!isCancellationError(error)) {
				this._logService.warn(`[GitHubEnvironmentWorkspace] Could not connect to ${this._address}`, error);
				this._notifyFailed(error);
			}
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		this._updateFileSystemAuthority();
		const { configuration } = this._workspaceContextService.getWorkspace();
		if (configuration && isAgentHostUriOnAuthority(configuration, this._authority)) {
			await this._configurationService.reloadConfiguration(ConfigurationTarget.WORKSPACE).catch(onUnexpectedError);
			if (this._store.isDisposed) {
				return;
			}
			this._updateFileSystemAuthority();
		}
		if (!this._registeredConnection) {
			this._onConnectionLost();
			return;
		}
		this._setState('connected');
		this._cacheLabel();
		this._reopenFailedEditors();
		if (afterStartup) {
			this._commandService.executeCommand(REFRESH_EXPLORER_COMMAND_ID).catch(onUnexpectedError);
			for (const folder of this._workspaceContextService.getWorkspace().folders) {
				if (isAgentHostUriOnAuthority(folder.uri, this._authority)) {
					this._configurationService.reloadConfiguration(folder).catch(onUnexpectedError);
				}
			}
		}
	}

	private async _connectWithRetry(): Promise<void> {
		this._reservation.value = this._fileSystemService.reserveAuthority(this._authority, CONNECT_RESERVATION_MS);
		try {
			await this._missionControlService.connect(this._environmentId, this._token);
		} catch (error) {
			const delay = transientRetryDelay(error);
			if (delay === undefined || this._token.isCancellationRequested) {
				throw error;
			}
			this._logService.info(`[GitHubEnvironmentWorkspace] Retrying ${this._address} in ${delay} ms`, error);
			// Renew before releasing the old reservation so reads keep waiting during the retry.
			this._reservation.value = this._fileSystemService.reserveAuthority(this._authority, CONNECT_RESERVATION_MS);
			await timeout(delay, this._token);
			await this._missionControlService.connect(this._environmentId, this._token);
		}
	}

	private _onDidChangeConnections(): void {
		const state = this._state.get();
		if (state === 'connecting') {
			return;
		}
		const status = this._remoteAgentHostService.connections.find(connection => connection.address === this._address)?.status;
		if (state !== 'connected') {
			// A peer connection must still go through workspace admission.
			if (!this._blocked && RemoteAgentHostConnectionStatus.isConnected(status)) {
				this._connect(true);
			}
			return;
		}
		this._updateFileSystemAuthority();
		// The protocol client restores dropped transports itself.
		if (RemoteAgentHostConnectionStatus.isConnected(status) || RemoteAgentHostConnectionStatus.isConnecting(status) || RemoteAgentHostConnectionStatus.isReconnecting(status)) {
			return;
		}
		this._onConnectionLost();
	}

	private _onConnectionLost(): void {
		// Ask Mission Control for the reason instead of offering a futile reconnect.
		if (!this._missionControlService.enabled) {
			this._connect(true);
			return;
		}
		// Reconnecting here would undo a disconnect the user asked for.
		this._reservation.clear();
		this._setState('disconnected');
		this._showNotification(Severity.Warning, localize('gitHubEnvironmentWorkspace.connectionLost', "Lost the connection to the GitHub Environment '{0}' that this window's folder is on.", this._displayName()), [this._retryChoice(localize('gitHubEnvironmentWorkspace.reconnect', "Reconnect"))], NotificationTelemetryId.RemoteAgentHostGitHubEnvironmentConnectionLost);
	}

	private _setState(state: ConnectState): void {
		if (this._state.get() !== state) {
			this._state.set(state, undefined);
			this._onDidChangeConnectionState(this._address);
		}
	}

	private _updateFileSystemAuthority(): void {
		const connection = this._remoteAgentHostService.getConnection(this._address);
		if (connection === this._registeredConnection) {
			return;
		}
		this._fileSystemRegistration.clear();
		this._registeredConnection = connection;
		if (connection) {
			this._fileSystemRegistration.value = this._fileSystemService.registerAuthority(this._authority, connection);
		}
	}

	private _notifyBlocked(reason: MissionControlConnectBlockedReason): void {
		const name = this._displayName();
		switch (reason) {
			case 'signedOut':
				this._showNotification(Severity.Warning, localize('gitHubEnvironmentWorkspace.signedOut', "Sign in to GitHub to open the files of this window's folder on the GitHub Environment '{0}'.", name), [{
					label: localize('gitHubEnvironmentWorkspace.signIn', "Sign In"),
					run: () => this._defaultAccountService.signIn().catch(onUnexpectedError),
				}]);
				return;
			case 'disabled':
				this._showNotification(Severity.Warning, localize('gitHubEnvironmentWorkspace.disabled', "Turn on GitHub Environments to open the files of this window's folder on '{0}'.", name), [{
					label: localize('gitHubEnvironmentWorkspace.openSettings', "Open Settings"),
					telemetryId: NotificationActionTelemetryId.Configure,
					run: () => this._preferencesService.openSettings({ query: `@id:${GitHubEnvironmentsEnabledSettingId},${RemoteAgentHostsEnabledSettingId},chat.disableAIFeatures` }),
				}]);
				return;
			case 'policyDisabled':
				this._showNotification(Severity.Warning, localize('gitHubEnvironmentWorkspace.policyDisabled', "Your organization has turned off GitHub Environments, so this window can't open the files of its folder on '{0}'.", name), []);
				return;
			case 'requireSSOUnsatisfied':
				this._showNotification(Severity.Warning, localize('gitHubEnvironmentWorkspace.requireSSOUnsatisfied', "GitHub Environments requires an account in an organization approved by your administrator, so this window can't open the files of its folder on '{0}'.", name), []);
				return;
			case 'notFound':
				this._showNotification(Severity.Warning, localize('gitHubEnvironmentWorkspace.notFound', "The signed-in GitHub account has no GitHub Environment '{0}', so this window can't open the files of its folder.", name), []);
				return;
		}
	}

	private _notifyFailed(error: unknown): void {
		const message = error instanceof Error ? error.message : String(error);
		this._showNotification(Severity.Error, localize('gitHubEnvironmentWorkspace.failed', "Couldn't connect to the GitHub Environment '{0}' that this window's folder is on: {1}", this._displayName(), message), [this._retryChoice(localize('gitHubEnvironmentWorkspace.retry', "Retry"))]);
	}

	private _retryChoice(label: string): IPromptChoice {
		return { label, run: () => this.connect(CancellationToken.None) };
	}

	private _showNotification(severity: Severity, message: string, choices: IPromptChoice[], telemetry = NotificationTelemetryId.RemoteAgentHostGitHubEnvironmentConnectError): void {
		const handle = this._notificationService.prompt(severity, message, choices, { telemetry });
		this._notification.value = toDisposable(() => handle.close());
	}

	private _displayName(): string {
		const host = this._missionControlService.hosts.get().find(host => host.id === this._environmentId);
		if (host) {
			return host.displayName ?? host.name;
		}
		const label = this._labelService.getHostLabel(AGENT_HOST_SCHEME, this._authority);
		return label && label !== this._authority ? label : localize('gitHubEnvironmentWorkspace.environment', "GitHub Environment");
	}

	/** Remember the environment's name and path style so the next window shows them before it connects. */
	private _cacheLabel(): void {
		const connection = this._remoteAgentHostService.connections.find(connection => connection.address === this._address);
		const name = this._remoteAgentHostService.getDisplayNameOverride(this._address) ?? connection?.name;
		if (name) {
			// The connection registers the live formatter; only the cached copy is kept.
			this._labelService.registerCachedFormatter(agentHostConnectionLabelFormatter(this._authority, name, connection?.pathStyle)).dispose();
		}
	}

	/** Hidden editors read on reveal; retry only visible placeholders on this host. */
	private _reopenFailedEditors(): void {
		for (const pane of this._editorService.visibleEditorPanes) {
			const resource = EditorResourceAccessor.getOriginalUri(pane.input, { supportSideBySide: SideBySideEditor.PRIMARY });
			if (pane.getId() === ErrorPlaceholderEditor.DESCRIPTOR.typeId && resource && isAgentHostUriOnAuthority(resource, this._authority)) {
				// The pane's own group, because `IEditorService` moves an editor out of an open modal part.
				pane.group.openEditor(pane.input, { ...pane.options, preserveFocus: true, activation: EditorActivation.PRESERVE }).catch(onUnexpectedError);
			}
		}
	}
}

/** Only retry definite, temporary service failures. */
function transientRetryDelay(error: unknown): number | undefined {
	if (!(error instanceof CloudSandboxRequestError) || error.statusCode === undefined || error.statusCode < 500
		|| error.outcome === 'indeterminate' || !isRetryableMissionControlError(error.statusCode, error.code)) {
		return undefined;
	}
	const delay = missionControlRetryDelay(error.code, error.retryAfterSeconds, 1);
	return delay <= MAX_AUTOMATIC_RETRY_DELAY_MS ? delay : undefined;
}
