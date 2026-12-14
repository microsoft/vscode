/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { rejectIfNotCanceled, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableMap, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IReader, observableSignalFromEvent, observableValue, runOnChange, waitForState } from '../../../../../base/common/observable.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { findRemoteAgentHostSessionTypeAuthority } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, agentHostConnectionLabelFormatter } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress, cloudSandboxEnvironmentIdFromAuthority, CloudSandboxRequestError } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { isPassiveRelayConnection } from '../../../../../platform/agentHost/common/meta/relayConnectionMeta.js';
import { GitHubEnvironmentsEnabledSettingId, IMissionControlEnvironmentService, MissionControlConnectBlockedError, MissionControlConnectBlockedReason } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { EditorActivation } from '../../../../../platform/editor/common/editor.js';
import { isRetryableMissionControlError, missionControlRetryDelay } from '../../../../../platform/github/common/missionControl/missionControlError.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, IPromptChoice, Severity } from '../../../../../platform/notification/common/notification.js';
import { NotificationActionTelemetryId, NotificationTelemetryId } from '../../../../../platform/notification/common/notificationTelemetry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ErrorPlaceholderEditor } from '../../../../browser/parts/editor/editorPlaceholder.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../../common/editor.js';
import { IAgentHostFileSystemService } from '../../../../services/agentHost/common/agentHostFileSystemService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IVirtualWorkspaceConnectionStatus, IVirtualWorkspaceConnectionStatusService } from '../../../../services/remote/common/virtualWorkspaceConnectionStatus.js';
import { ChatSessionsExtensions, IAsyncChatSessionActivationRegistry } from '../../common/chatSessionsService.js';

/**
 * How long reads of a workspace folder on a GitHub Environment wait for its
 * connection. Longer than a Mission Control connect, which includes listing
 * the account's environments.
 */
const CONNECT_RESERVATION_MS = 90_000;

/** Longer server-requested pauses are left to the user's Retry. */
const MAX_AUTOMATIC_RETRY_DELAY_MS = 15_000;

const REFRESH_EXPLORER_COMMAND_ID = 'workbench.files.action.refreshFilesExplorer';

export const IGitHubEnvironmentWorkspaceService = createDecorator<IGitHubEnvironmentWorkspaceService>('gitHubEnvironmentWorkspaceService');

/**
 * Connects an editor window to the GitHub Environments that its workspace
 * folders are on, such as a window opened from a chat in the Agents window.
 */
export interface IGitHubEnvironmentWorkspaceService {
	readonly _serviceBrand: undefined;
	/**
	 * Resolves `true` once this window is connected to the environment of the
	 * given `vscode-agent-host` authority, and `false` when its connection
	 * attempt ends without a connection, when no workspace folder is on that
	 * environment, or when `token` is cancelled.
	 */
	whenConnected(authority: string, token: CancellationToken): Promise<boolean>;
	/**
	 * Like {@link whenConnected}, but first connects this window to the
	 * environment again if its last attempt failed or its connection was lost,
	 * for a terminal requested on that environment.
	 */
	connect(authority: string, token: CancellationToken): Promise<boolean>;
	/**
	 * Whether this window is connected to the environment of the given
	 * `vscode-agent-host` authority. A connection that another part of the
	 * window made doesn't count until Mission Control admits this window too.
	 */
	isConnected(authority: string): boolean;
}

/**
 * Returns the first workspace folder on each GitHub Environment, keyed by
 * environment id, in workspace folder order.
 */
export function getGitHubEnvironmentWorkspaceFolders(workspaceContextService: IWorkspaceContextService): Map<string, URI> {
	const folders = new Map<string, URI>();
	for (const folder of workspaceContextService.getWorkspace().folders) {
		const environmentId = folder.uri.scheme === AGENT_HOST_SCHEME ? cloudSandboxEnvironmentIdFromAuthority(folder.uri.authority) : undefined;
		if (environmentId !== undefined && !folders.has(environmentId)) {
			folders.set(environmentId, folder.uri);
		}
	}
	return folders;
}

type ConnectTrigger = 'startup' | 'folderAdded' | 'retry' | 'hostOnline' | 'connectedElsewhere' | 'terminal' | 'turnedOff';
type ConnectState = 'connecting' | 'connected' | 'failed';

type WorkspaceRestoreEvent = {
	trigger: ConnectTrigger;
	outcome: 'success' | 'blocked' | 'failure' | 'cancelled';
	reason: MissionControlConnectBlockedReason | 'none';
	retried: boolean;
	durationMs: number;
};

type WorkspaceRestoreClassification = {
	trigger: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What started the attempt: the window opening, a workspace folder on the environment added after the window opened, the user, the environment coming online after a failed attempt, another part of the window connecting to the environment after a failed attempt, a terminal requested on the environment after a failed attempt or a lost connection, or GitHub Environments turned off while connected, which names the reason.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether the window connected, was blocked by a precondition, failed, or was cancelled.' };
	reason: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The precondition that blocked the attempt, or none.' };
	retried: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the attempt connected again by itself after a transient service failure.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time from the start of the attempt until it ended, in milliseconds.' };
	owner: 'federicobrancasi';
	comment: 'Tracks how an editor window whose workspace folder is on a GitHub Environment connects to that environment.';
};

export class GitHubEnvironmentWorkspaceService extends Disposable implements IGitHubEnvironmentWorkspaceService {
	declare readonly _serviceBrand: undefined;

	private readonly _environments = this._register(new DisposableMap<string, GitHubEnvironmentWorkspaceConnection>());

	constructor(
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		this._update(false);
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._update(true)));

		// Opening a chat of a workspace environment right after the window
		// opens must wait for the connection that registers its chat sessions.
		// Until then, the connection's own activators find no connection and
		// let the open fail; afterwards, they finish the activation. Priority 2
		// puts this before them: activators run in descending priority.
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
		const workspaceFolders = getGitHubEnvironmentWorkspaceFolders(this._workspaceContextService);
		for (const environmentId of [...this._environments.keys()]) {
			if (!workspaceFolders.has(environmentId)) {
				this._environments.deleteAndDispose(environmentId);
			}
		}
		for (const environmentId of workspaceFolders.keys()) {
			if (!this._environments.has(environmentId)) {
				this._environments.set(environmentId, this._instantiationService.createInstance(GitHubEnvironmentWorkspaceConnection, environmentId, folderAdded));
			}
		}
	}
}

/**
 * Connects to one GitHub Environment that a workspace folder is on: once when
 * the window opens, again when the user asks or the environment comes online
 * after a failed attempt, and explains why when it can't.
 */
class GitHubEnvironmentWorkspaceConnection extends Disposable {

	private readonly _address: string;
	private readonly _authority: string;
	private readonly _state = observableValue<ConnectState>(this, 'connecting');
	private _attempt: CancellationTokenSource | undefined;
	/** Why Mission Control turned down the last attempt, if it did. */
	private _blockedReason: MissionControlConnectBlockedReason | undefined;
	private readonly _reservation = this._register(new MutableDisposable());
	private readonly _notification = this._register(new MutableDisposable());

	/**
	 * @param folderAdded Whether a workspace folder change, not the window
	 * opening, brought the environment's first folder. The window read that
	 * folder's settings before this connection reserved its authority.
	 */
	constructor(
		private readonly _environmentId: string,
		folderAdded: boolean,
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
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IVirtualWorkspaceConnectionStatusService private readonly _connectionStatusService: IVirtualWorkspaceConnectionStatusService,
	) {
		super();
		this._address = cloudSandboxAddress(_environmentId);
		this._authority = agentHostAuthority(this._address);

		// Waiters must not outlive the folder that this connection is for.
		this._register(toDisposable(() => {
			this._attempt?.dispose(true);
			this._state.set('failed', undefined);
		}));

		// Signing in, turning on a setting, a policy allowing GitHub Environments
		// again and a peer window listing the environment all update the hosts;
		// only an outside refresh changes this value, so retrying on it can't loop.
		const online = derived(reader => this._missionControlService.hosts.read(reader).some(host => host.id === _environmentId && host.status === 'online'));
		this._register(runOnChange(online, isOnline => {
			if (isOnline && this._state.get() === 'failed') {
				this._connect('hostOnline');
			}
		}));
		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._onDidChangeConnections()));

		// Lets the remote indicator show the state of the window's connection.
		const connectionsChanged = observableSignalFromEvent(this, this._remoteAgentHostService.onDidChangeConnections);
		this._register(autorun(reader => {
			connectionsChanged.read(reader);
			this._connectionStatusService.setStatus(AGENT_HOST_SCHEME, this._authority, this._connectionStatus(this._state.read(reader), reader));
		}));
		this._register(toDisposable(() => this._connectionStatusService.setStatus(AGENT_HOST_SCHEME, this._authority, undefined)));

		this._connect(folderAdded ? 'folderAdded' : 'startup');
	}

	async whenConnected(token: CancellationToken): Promise<boolean> {
		const state = await waitForState(this._state, state => state !== 'connecting', undefined, token).catch(rejectIfNotCanceled);
		return state === 'connected';
	}

	connect(token: CancellationToken): Promise<boolean> {
		if (this._state.get() === 'failed') {
			// Sets the state to connecting before it returns, so this waits for the new attempt.
			this._connect('terminal');
		}
		return this.whenConnected(token);
	}

	isConnected(): boolean {
		return this._state.get() === 'connected';
	}

	private async _connect(trigger: ConnectTrigger): Promise<void> {
		if (this._attempt) {
			return;
		}
		this._blockedReason = undefined;
		const attempt = this._attempt = new CancellationTokenSource();
		const stopWatch = StopWatch.create();
		this._state.set('connecting', undefined);
		this._notification.clear();
		// Reads of the folder wait for the connection instead of failing.
		this._reservation.value = this._fileSystemService.reserveAuthority(this._authority, CONNECT_RESERVATION_MS);
		let error = await this._tryConnect(attempt.token);
		let retried = false;
		const retryDelay = transientRetryDelay(error);
		if (retryDelay !== undefined && !this._store.isDisposed && !this._isConnected()) {
			retried = true;
			this._logService.info(`[GitHubEnvironmentWorkspace] Connecting to ${this._address} again in ${retryDelay} ms after a transient failure`, error);
			// A new reservation, taken before the old one is released, keeps reads waiting.
			this._reservation.value = this._fileSystemService.reserveAuthority(this._authority, CONNECT_RESERVATION_MS);
			error = await this._tryConnect(attempt.token, retryDelay);
		}
		if (this._store.isDisposed) {
			return;
		}
		attempt.dispose();
		this._attempt = undefined;

		// Another part of the window may have connected to it, such as the chat
		// sessions of a managed sandbox, but Mission Control turning the window
		// down still wins.
		if (error === undefined || (!(error instanceof MissionControlConnectBlockedError) && this._isConnected())) {
			// The connection's registration releases the reservation.
			this._logWorkspaceRestore(trigger, 'success', 'none', retried, stopWatch);
			this._onConnected(trigger !== 'startup');
			return;
		}

		// Reads fail now instead of waiting for a connection that is not coming.
		this._reservation.clear();
		this._state.set('failed', undefined);
		if (error instanceof MissionControlConnectBlockedError) {
			this._blockedReason = error.reason;
			this._logWorkspaceRestore(trigger, 'blocked', error.reason, retried, stopWatch);
			this._notifyBlocked(error.reason);
		} else if (isCancellationError(error)) {
			this._logWorkspaceRestore(trigger, 'cancelled', 'none', retried, stopWatch);
		} else {
			this._logService.warn(`[GitHubEnvironmentWorkspace] Could not connect to ${this._address}`, error);
			this._logWorkspaceRestore(trigger, 'failure', 'none', retried, stopWatch);
			this._notifyFailed(error);
		}
	}

	/** Returns the error that ended the attempt, or `undefined` once connected. */
	private async _tryConnect(token: CancellationToken, delayMs = 0): Promise<unknown> {
		try {
			if (delayMs > 0) {
				await timeout(delayMs, token);
			}
			await this._missionControlService.connect(this._environmentId, token);
			return undefined;
		} catch (error) {
			return error;
		}
	}

	private _onConnected(afterStartup: boolean): void {
		this._state.set('connected', undefined);
		this._cacheLabel();
		this._reopenFailedEditors();
		if (afterStartup) {
			// What the window read before it connected failed.
			this._commandService.executeCommand(REFRESH_EXPLORER_COMMAND_ID).catch(onUnexpectedError);
			for (const folder of this._workspaceContextService.getWorkspace().folders) {
				if (folder.uri.scheme === AGENT_HOST_SCHEME && cloudSandboxEnvironmentIdFromAuthority(folder.uri.authority) === this._environmentId) {
					this._configurationService.reloadConfiguration(folder).catch(onUnexpectedError);
				}
			}
		}
	}

	private _onDidChangeConnections(): void {
		// Another part of the window, such as the remote picker, connected after
		// a failed attempt. Mission Control admits the window before it uses
		// that connection; after turning it down, only a change it reports
		// through the hosts, or the user, starts another attempt.
		if (this._state.get() === 'failed' && !this._attempt && this._blockedReason === undefined && this._isConnected()) {
			this._connect('connectedElsewhere');
			return;
		}
		if (this._state.get() !== 'connected') {
			return;
		}
		const status = this._remoteAgentHostService.connections.find(connection => connection.address === this._address)?.status;
		// The protocol client restores dropped transports itself.
		if (RemoteAgentHostConnectionStatus.isConnected(status) || RemoteAgentHostConnectionStatus.isConnecting(status) || RemoteAgentHostConnectionStatus.isReconnecting(status)) {
			return;
		}
		// While GitHub Environments are turned off, connecting fails at once
		// with the reason, which tells more than a Reconnect that can't succeed.
		if (!this._missionControlService.enabled) {
			this._connect('turnedOff');
			return;
		}
		// Reconnecting here would undo a disconnect the user asked for.
		this._reservation.clear();
		this._state.set('failed', undefined);
		this._showNotification(Severity.Warning, localize('gitHubEnvironmentWorkspace.connectionLost', "Lost the connection to the GitHub Environment '{0}' that this window's folder is on.", this._displayName()), [this._retryChoice(localize('gitHubEnvironmentWorkspace.reconnect', "Reconnect"))], NotificationTelemetryId.RemoteAgentHostGitHubEnvironmentConnectionLost);
	}

	private _connectionStatus(state: ConnectState, reader: IReader): IVirtualWorkspaceConnectionStatus {
		switch (state) {
			case 'connecting':
				return { state: 'connecting' };
			case 'failed':
				return { state: 'disconnected' };
		}
		const status = this._remoteAgentHostService.connections.find(connection => connection.address === this._address)?.status;
		if (RemoteAgentHostConnectionStatus.isReconnecting(status)) {
			return { state: 'reconnecting' };
		}
		return { state: 'connected', readOnly: isPassiveRelayConnection(this._remoteAgentHostService.getConnection(this._address)?.initializeResult.read(reader)) };
	}

	private _isConnected(): boolean {
		return RemoteAgentHostConnectionStatus.isConnected(this._remoteAgentHostService.connections.find(connection => connection.address === this._address)?.status);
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
		return { label, run: () => this._connect('retry') };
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
		return label && label !== this._authority ? label : this._environmentId;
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

	/**
	 * Opens again, without moving focus, the visible editors on this
	 * environment that show an error because their files could not be read
	 * before it connected. Editors that are not visible read their files when
	 * they are shown.
	 */
	private _reopenFailedEditors(): void {
		for (const pane of this._editorService.visibleEditorPanes) {
			const resource = EditorResourceAccessor.getOriginalUri(pane.input, { supportSideBySide: SideBySideEditor.PRIMARY });
			if (pane.getId() === ErrorPlaceholderEditor.DESCRIPTOR.typeId && resource?.scheme === AGENT_HOST_SCHEME && cloudSandboxEnvironmentIdFromAuthority(resource.authority) === this._environmentId) {
				// The pane's own group, because `IEditorService` moves an editor out of an open modal part.
				pane.group.openEditor(pane.input, { ...pane.options, preserveFocus: true, activation: EditorActivation.PRESERVE }).catch(onUnexpectedError);
			}
		}
	}

	private _logWorkspaceRestore(trigger: ConnectTrigger, outcome: WorkspaceRestoreEvent['outcome'], reason: WorkspaceRestoreEvent['reason'], retried: boolean, stopWatch: StopWatch): void {
		this._telemetryService.publicLog2<WorkspaceRestoreEvent, WorkspaceRestoreClassification>('missionControlEditorWorkspaceRestore', {
			trigger,
			outcome,
			reason,
			retried,
			durationMs: Math.round(stopWatch.elapsed()),
		});
	}
}

/**
 * The pause before connecting again by itself after a failure that the
 * service reported as temporary, such as HTTP 503
 * `environment_connection_unavailable`; `undefined` when the user should
 * decide instead. The connect request is not retried by the transport.
 */
function transientRetryDelay(error: unknown): number | undefined {
	if (!(error instanceof CloudSandboxRequestError) || error.statusCode === undefined || error.statusCode < 500
		|| error.outcome === 'indeterminate' || !isRetryableMissionControlError(error.statusCode, error.code)) {
		return undefined;
	}
	const delay = missionControlRetryDelay(error.code, error.retryAfterSeconds, 1);
	return delay <= MAX_AUTOMATIC_RETRY_DELAY_MS ? delay : undefined;
}

/** Starts the connections before the window restores its editors, so their reads wait for them. */
export class GitHubEnvironmentWorkspaceContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.gitHubEnvironmentWorkspace';

	constructor(
		@IGitHubEnvironmentWorkspaceService _service: IGitHubEnvironmentWorkspaceService,
	) { }
}
