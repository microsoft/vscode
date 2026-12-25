/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler, Throttler, timeout } from '../../../../../base/common/async.js';
import { equals } from '../../../../../base/common/arrays.js';
import { CancellationToken, cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { asGitHubAccount, IDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { autorun, derived, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { getConnectionDiagnosticError } from '../../../../../platform/agentHost/common/connectionDiagnostics.js';
import { getConnectionTelemetryError } from '../../../../../platform/agentHost/common/connectionTelemetry.js';
import { AgentHostDefaultCloneDirectorySettingId, AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, GitHubEnvironmentSharingError, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService, isGitHubEnvironmentBackend, MissionControlOwnerMismatchErrorCode, MissionControlPolicyDisabledErrorCode, MissionControlUseLocalCredentialsSettingId } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { isGitHubEnvironmentsHostPolicyDenied } from '../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { FileOperationResult, FileSystemProviderErrorCode, IFileService, toFileOperationResult, toFileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IPathService } from '../../../../../platform/path/common/pathService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { getGitHubEnvironmentAuthentication, getGitHubEnvironmentSessions } from './gitHubEnvironmentAccount.js';

const sharingStorageKey = 'agentHost.missionControl.sharing';
const sharingNextToDevTunnelStorageKey = 'agentHost.missionControl.sharingNextToDevTunnel';
const gitDefaultCloneDirectorySetting = 'git.defaultCloneDirectory';
const environmentNameStorageKey = 'agentHost.missionControl.environmentName';
const missionControlDisableRepositoryMetadata = 'chat.agentHost.experimentalMissionControl.disableRepositoryMetadata';

/** Keeps the original message, so the notification is unchanged, and adds the file system error code. */
function toFileSharingError(error: unknown, reason: 'fileSystemRoot' | 'projectFolder'): GitHubEnvironmentSharingError {
	return new GitHubEnvironmentSharingError(getErrorMessage(error), reason, {
		cause: error,
		fileErrorCode: error instanceof Error ? toFileSystemProviderErrorCode(error) : FileSystemProviderErrorCode.Unknown,
	});
}

export class MissionControlSharingService extends Disposable implements IMissionControlSharingService {
	declare readonly _serviceBrand: undefined;
	readonly state = observableValue<'disabled' | 'connecting' | 'enabled'>(this, 'disabled');
	readonly environmentName = observableValue<string | undefined>(this, undefined);
	private readonly _enabledValue = observableValue<boolean>(this, false);
	readonly enabled: IObservable<boolean> = derived(this, reader =>
		this._enabledValue.read(reader)
		&& !isGitHubEnvironmentsHostPolicyDenied(this._availabilityService.hostPolicy.read(reader))
	);
	/** The user's choice to share, as remembered across restarts. */
	private get _enabled(): boolean { return this._enabledValue.get(); }
	private set _enabled(enabled: boolean) { this._enabledValue.set(enabled, undefined); }
	private readonly _nextToDevTunnelValue = observableValue<boolean>(this, false);
	readonly nextToDevTunnel: IObservable<boolean> = this._nextToDevTunnelValue;
	/** The Remote Connections method last seen, to tell when GitHub Environments becomes the method. */
	private _method: AgentHostRemoteConnectionsBackend;
	private _configured = false;
	private _generation = 0;
	private _accountId: string | undefined;
	get accountId(): string | undefined { return this._accountId; }
	private _defaultAccount: IDefaultAccount | null | undefined;
	private _accountSessionIds = new Set<string>();
	private _projectFolders: readonly URI[] | undefined;
	protected get isWindowsPlatform(): boolean { return isWindows; }
	private readonly _enablement = this._register(new MutableDisposable<DisposableStore>());
	private readonly _updates = this._register(new Throttler());
	private readonly _update = this._register(new RunOnceScheduler(() => {
		if (this._enablement.value) {
			return;
		}
		void this._updates.queue(() => this._configure()).catch(error => {
			this._logService.error('Mission Control configuration failed', error);
		});
	}, 0));

	constructor(
		@IAgentHostService private readonly _agentHost: IAgentHostService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@IAuthenticationService private readonly _authentication: IAuthenticationService,
		@IChatEntitlementService private readonly _entitlement: IChatEntitlementService,
		@IWorkspaceContextService private readonly _workspace: IWorkspaceContextService,
		@IProductService private readonly _product: IProductService,
		@ILogService private readonly _logService: ILogService,
		@IStorageService private readonly _storage: IStorageService,
		@IPathService private readonly _pathService: IPathService,
		@IFileService private readonly _fileService: IFileService,
		@IDefaultAccountService private readonly _defaultAccountService: IDefaultAccountService,
		@IMissionControlAvailabilityService private readonly _availabilityService: IMissionControlAvailabilityService,
	) {
		super();
		this.environmentName.set(this._storage.get(environmentNameStorageKey, StorageScope.APPLICATION), undefined);
		this._method = this._configuration.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId);
		if (!this._agentHost.configureMissionControl) {
			return;
		}
		this._nextToDevTunnelValue.set(this._readNextToDevTunnel(), undefined);
		this._enabled = this._sharesThisComputer() && this._configuration.getValue<boolean>(GitHubEnvironmentsEnabledSettingId) === true && this._storage.getBoolean(sharingStorageKey, StorageScope.APPLICATION, false);
		this._register(autorun(reader => {
			this._availabilityService.hostPolicy.read(reader);
			this._generation++;
			this._update.schedule();
		}));
		this._register(this._configuration.onDidChangeConfiguration(e => {
			const disablesGitHubEnvironments = e.affectsConfiguration(GitHubEnvironmentsEnabledSettingId) && !this._configuration.getValue<boolean>(GitHubEnvironmentsEnabledSettingId);
			if (e.affectsConfiguration(AgentHostRemoteConnectionsSettingId) || disablesGitHubEnvironments) {
				const previous = this._method;
				this._method = this._configuration.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId);
				if (!disablesGitHubEnvironments && this._enabled && !isGitHubEnvironmentBackend(previous) && this._usesMissionControl()) {
					// A GitHub environment shared next to the Dev Tunnel stays shared as GitHub Environments become the method.
					// This doesn't depend on the stored flag, which another window can clear before this window reads the method.
					this._setNextToDevTunnel(false);
				} else if (disablesGitHubEnvironments || isGitHubEnvironmentBackend(previous) || this._usesMissionControl()) {
					void this.setEnabled(false).catch(error => this._reportWithdrawalError(error));
				}
			} else if (e.affectsConfiguration(MissionControlUseLocalCredentialsSettingId)) {
				void this._withdraw().catch(error => this._reportWithdrawalError(error));
				this._update.schedule();
			} else if (e.affectsConfiguration(AgentHostDefaultCloneDirectorySettingId) || e.affectsConfiguration(gitDefaultCloneDirectorySetting) || e.affectsConfiguration(missionControlDisableRepositoryMetadata)) {
				this._generation++;
				this._update.schedule();
			}
		}));
		this._register(this._storage.onDidChangeValue(StorageScope.APPLICATION, sharingStorageKey, this._store)(e => {
			if (e.external) {
				const enabled = this._storage.getBoolean(sharingStorageKey, StorageScope.APPLICATION, false);
				if (enabled === this._enabled) {
					return;
				}
				this._enabled = enabled;
				if (!enabled) {
					void this._withdraw().catch(error => this._reportWithdrawalError(error));
				}
				this._update.schedule();
			}
		}));
		this._register(this._storage.onDidChangeValue(StorageScope.APPLICATION, sharingNextToDevTunnelStorageKey, this._store)(e => {
			if (e.external) {
				// The sharing key withdraws the environment; this only follows how it is shared.
				this._nextToDevTunnelValue.set(this._readNextToDevTunnel(), undefined);
				this._update.schedule();
			}
		}));
		this._register(this._storage.onDidChangeValue(StorageScope.APPLICATION, environmentNameStorageKey, this._store)(e => {
			if (e.external) {
				const name = this._storage.get(environmentNameStorageKey, StorageScope.APPLICATION);
				if (name !== this.environmentName.get()) {
					this.environmentName.set(name, undefined);
					void this._applyEnvironmentName().catch(error => this._logService.error('Failed to update GitHub environment name', error));
				}
			}
		}));
		this._register(this._workspace.onDidChangeWorkspaceFolders(() => {
			this._generation++;
			this._update.schedule();
		}));
		this._register(this._defaultAccountService.onDidChangeDefaultAccount(defaultAccount => {
			if (!this._enabled || this._defaultAccount === undefined) {
				return;
			}
			const account = asGitHubAccount(defaultAccount);
			const previous = asGitHubAccount(this._defaultAccount);
			if (account?.authenticationProvider.id !== previous?.authenticationProvider.id
				|| account?.accountName !== previous?.accountName) {
				void this.setEnabled(false).catch(error => this._reportWithdrawalError(error));
			} else if (account?.sessionId !== previous?.sessionId) {
				this._defaultAccount = defaultAccount;
				this._generation++;
				this._update.schedule();
			}
		}));
		this._register(this._authentication.onDidChangeSessions(e => {
			const providerId = this._product.defaultChatAgent?.provider?.default?.id ?? 'github';
			if (e.providerId !== providerId) {
				return;
			}
			const removed = e.event.removed?.filter(session => session.account.id === this._accountId) ?? [];
			for (const session of removed) {
				this._accountSessionIds.delete(session.id);
			}
			for (const session of e.event.added ?? []) {
				if (session.account.id === this._accountId && this._getScopes().every(scope => session.scopes.includes(scope))) {
					this._accountSessionIds.add(session.id);
				}
			}
			if (removed.length && !this._accountSessionIds.size) {
				void this._withdraw().catch(error => this._reportWithdrawalError(error));
			} else {
				this._generation++;
			}
			this._update.schedule();
		}));
		this._register(this._entitlement.onDidChangeSentiment(() => {
			if (this._entitlement.sentiment.hidden) {
				void this.setEnabled(false).catch(error => this._reportWithdrawalError(error));
			}
			this._update.schedule();
		}));
		this._register(this._agentHost.onAgentHostStart(() => {
			if (this._configured) {
				this._generation++;
				this._configured = false;
				this.state.set('connecting', undefined);
				this._update.schedule();
			}
		}));
		this._update.schedule();
	}

	setProjectFolders(folders: readonly URI[]): void {
		const localFolders = [...new ResourceSet(folders.filter(folder => folder.scheme === Schemas.file), folder => extUriBiasedIgnorePathCase.getComparisonKey(folder))];
		if (this._projectFolders && equals(this._projectFolders, localFolders, (a, b) => extUriBiasedIgnorePathCase.isEqual(a, b))) {
			return;
		}
		this._projectFolders = localFolders;
		this._generation++;
		this._update.schedule();
	}

	async setEnabled(enabled: boolean, options?: { readonly nextToDevTunnel?: boolean }): Promise<void> {
		const nextToDevTunnel = enabled && !!options?.nextToDevTunnel && !this._usesMissionControl();
		if (enabled && !this._canShare(nextToDevTunnel || this._usesMissionControl())) {
			throw new GitHubEnvironmentSharingError(localize('missionControlSharing.unavailable', "GitHub environment sharing is unavailable."), 'unavailable');
		}
		this._setNextToDevTunnel(nextToDevTunnel);
		this._enabled = enabled;
		this._generation++;
		this._update.cancel();
		this._enablement.clear();
		if (!enabled) {
			this._storage.store(sharingStorageKey, false, StorageScope.APPLICATION, StorageTarget.MACHINE);
			await this._withdraw();
			return;
		}
		this.state.set('connecting', undefined);
		const enablement = new DisposableStore();
		this._enablement.value = enablement;
		try {
			await this._updates.queue(() => this._configure(enablement));
		} finally {
			if (this._enablement.value === enablement) {
				this._enablement.clear();
			}
		}
	}

	async setEnvironmentName(name: string): Promise<void> {
		name = name.trim();
		if (!name || /[\r\n\x00-\x1f\x7f]/.test(name)) {
			throw new Error(localize('missionControlSharing.invalidName', "Enter an environment name without control characters."));
		}
		if (!this._agentHost.configureMissionControl || this._entitlement.sentiment.hidden) {
			throw new Error(localize('missionControlSharing.unavailable', "GitHub environment sharing is unavailable."));
		}
		if (name === this.environmentName.get()) {
			return;
		}
		this.environmentName.set(name, undefined);
		this._storage.store(environmentNameStorageKey, name, StorageScope.APPLICATION, StorageTarget.MACHINE);
		await this._applyEnvironmentName();
	}

	private async _applyEnvironmentName(): Promise<void> {
		this._generation++;
		this._update.cancel();
		await this._withdraw();
		if (this._enabled) {
			this.state.set('connecting', undefined);
			if (!this._enablement.value) {
				await this._updates.queue(() => this._configure());
			}
		}
	}

	private _canShare(sharesThisComputer = this._sharesThisComputer()): boolean {
		return !!this._agentHost.configureMissionControl && sharesThisComputer
			&& this._configuration.getValue<boolean>(GitHubEnvironmentsEnabledSettingId) && !this._entitlement.sentiment.hidden
			&& !isGitHubEnvironmentsHostPolicyDenied(this._availabilityService.hostPolicy.get());
	}

	private _usesMissionControl(): boolean {
		return isGitHubEnvironmentBackend(this._configuration.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId));
	}

	/** Whether this computer is shared as a GitHub environment, either as the Remote Connections method or next to its Dev Tunnel. */
	private _sharesThisComputer(): boolean {
		return this._usesMissionControl() || this._nextToDevTunnelValue.get();
	}

	private _readNextToDevTunnel(): boolean {
		return !this._usesMissionControl() && this._storage.getBoolean(sharingNextToDevTunnelStorageKey, StorageScope.APPLICATION, false);
	}

	private _setNextToDevTunnel(nextToDevTunnel: boolean): void {
		this._nextToDevTunnelValue.set(nextToDevTunnel, undefined);
		this._storage.store(sharingNextToDevTunnelStorageKey, nextToDevTunnel, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private _reportWithdrawalError(error: Error): void {
		this._logService.error('Mission Control withdrawal failed', error);
	}

	private async _withdraw(): Promise<void> {
		const generation = ++this._generation;
		this._configured = false;
		this._accountSessionIds.clear();
		this.state.set('disabled', undefined);
		let accountId = this._accountId;
		if (accountId === undefined && await this._agentHost.getMissionControlEnvironmentId?.()) {
			const providerId = this._product.defaultChatAgent?.provider?.default?.id ?? 'github';
			const defaultAccount = await this._defaultAccountService.getDefaultAccount();
			const sessions = await this._authentication.getSessions(providerId, undefined, undefined, true);
			if (defaultAccount) {
				const gitHubAccount = asGitHubAccount(defaultAccount);
				accountId = gitHubAccount?.authenticationProvider.id === providerId ? sessions.find(session => session.id === gitHubAccount.sessionId)?.account.id : undefined;
			} else {
				accountId = new Set(sessions.map(session => session.account.id)).size === 1 ? sessions[0].account.id : undefined;
			}
			if (accountId === undefined) {
				this._logService.warn('Cannot withdraw existing Mission Control sharing without an unambiguous signed-in owner');
			}
		}
		if (accountId !== undefined && generation === this._generation && !this._store.isDisposed) {
			await this._agentHost.configureMissionControl?.(undefined, accountId);
		}
	}

	private _getScopes(): readonly string[] {
		return getGitHubEnvironmentAuthentication(this._product).scopes;
	}

	private async _getFileSystemRoots(): Promise<URI[]> {
		if (!this.isWindowsPlatform) {
			return [URI.file('/')];
		}
		const drives = Array.from({ length: 26 }, (_, index) => URI.from({ scheme: Schemas.file, path: `/${String.fromCharCode(65 + index)}:/` }));
		const checks = await Promise.all(drives.map(async (drive): Promise<{ readonly root?: URI; readonly failure?: { readonly drive: URI; readonly error: unknown } }> => {
			try {
				return (await this._fileService.stat(drive)).isDirectory ? { root: drive } : {};
			} catch (error) {
				return error instanceof Error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND ? {} : { failure: { drive, error } };
			}
		}));
		const roots = checks.flatMap(check => check.root ? [check.root] : []);
		const failures = checks.flatMap(check => check.failure ? [check.failure] : []);
		// A drive that cannot be read (e.g. an empty card reader or a locked volume) is not shared. When no drive can be read,
		// report the failure instead of granting little more than the home folder. The host excludes network-backed drives.
		if (failures.length && !roots.length) {
			throw toFileSharingError(failures[0].error, 'fileSystemRoot');
		}
		for (const { drive, error } of failures) {
			this._logService.warn('[Mission Control] Excluding a drive that cannot be read from local filesystem sharing', drive.toString(), getErrorMessage(error));
		}
		return roots;
	}

	private async _configure(enablement?: DisposableStore): Promise<void> {
		let retries = 0;
		let retryDelay = 0;
		const token = enablement ? cancelOnDispose(enablement) : CancellationToken.None;
		while (!this._store.isDisposed && !token.isCancellationRequested && enablement === this._enablement.value) {
			if (isGitHubEnvironmentsHostPolicyDenied(this._availabilityService.hostPolicy.get())
				|| !this._configuration.getValue<boolean>(GitHubEnvironmentsEnabledSettingId)) {
				await this._withdraw();
				return;
			}
			const generation = this._generation;
			try {
				if (retryDelay) {
					await timeout(retryDelay, token);
				}
				if (generation !== this._generation) {
					retryDelay = 0;
					continue;
				}
				await this._configureOnce(!!enablement);
			} catch (error) {
				if (this._store.isDisposed || token.isCancellationRequested || !this._enabled || enablement !== this._enablement.value) {
					this._logService.debug('Mission Control configuration cancelled', error);
					return;
				}
				if (generation !== this._generation) {
					this._logService.warn('Mission Control configuration superseded', error);
					retryDelay = 0;
					continue;
				}
				const diagnostic = error instanceof GitHubEnvironmentSharingError ? error.diagnostic ?? getConnectionDiagnosticError(error.cause) : getConnectionDiagnosticError(error);
				const { errorCategory } = getConnectionTelemetryError(diagnostic);
				if (enablement && retries < 2 && (errorCategory === 'timeout' || errorCategory === 'network' || errorCategory === 'dns')) {
					this._logService.warn('Retrying GitHub environment connection', error);
					retryDelay = 500 * 2 ** retries++;
					continue;
				}
				if (enablement) {
					this._enabled = false;
					this._setNextToDevTunnel(false);
					this._storage.store(sharingStorageKey, false, StorageScope.APPLICATION, StorageTarget.MACHINE);
				}
				await this._withdraw().catch(withdrawalError => this._reportWithdrawalError(withdrawalError));
				throw error;
			}
			if (generation === this._generation || !this._enabled || !this._canShare()) {
				return;
			}
			retryDelay = 0;
		}
	}

	private async _configureOnce(interactive: boolean): Promise<void> {
		const generation = this._generation;
		if (!this._enabled || !this._sharesThisComputer() || this._entitlement.sentiment.hidden) {
			return;
		}
		if (!this._configured) {
			this.state.set('connecting', undefined);
		}
		const defaultAccount = await this._defaultAccountService.getDefaultAccount();
		if (generation !== this._generation || this._store.isDisposed) {
			return;
		}
		this._defaultAccount = defaultAccount;
		const sessions = await getGitHubEnvironmentSessions(this._authentication, this._product, defaultAccount, () => interactive && generation === this._generation && !this._store.isDisposed);
		if (generation !== this._generation || this._store.isDisposed) {
			return;
		}
		const accountCount = new Set(sessions.map(session => session.account.id)).size;
		if (accountCount !== 1) {
			throw new GitHubEnvironmentSharingError(localize('missionControlSharing.accountRequired', "Select a GitHub account for Copilot and sign in with the required permissions to enable environment sharing."), accountCount ? 'multipleAccounts' : 'signInRequired');
		}
		const home = this._pathService.userHome({ preferLocal: true });
		const fileSystemRoots = await this._getFileSystemRoots();
		const folders = this._projectFolders ?? this._workspace.getWorkspace().folders.map(folder => folder.uri);
		const projects = (await Promise.all(folders.filter(folder => folder.scheme === Schemas.file).map(async folder => {
			try {
				if ((await this._fileService.stat(folder)).isDirectory) {
					return folder.fsPath;
				}
				this._logService.warn('[Mission Control] Ignoring a recent project path that is not a directory', folder.toString());
			} catch (error) {
				const result = error instanceof Error ? toFileOperationResult(error) : undefined;
				if (result !== FileOperationResult.FILE_NOT_FOUND && result !== FileOperationResult.FILE_NOT_DIRECTORY) {
					throw toFileSharingError(error, 'projectFolder');
				}
				this._logService.warn('[Mission Control] Ignoring a missing or invalid recent project directory', folder.toString());
			}
			return undefined;
		}))).filter(project => project !== undefined);
		if (generation !== this._generation || this._store.isDisposed) {
			return;
		}
		this._agentHost.startAgentHost();
		if (generation !== this._generation) {
			return;
		}
		this._accountId = sessions[0].account.id;
		this._accountSessionIds = new Set(sessions.map(session => session.id));
		const useLocalCredentials = this._configuration.getValue<boolean>(MissionControlUseLocalCredentialsSettingId) === true;
		if (useLocalCredentials) {
			this._logService.warn('[Mission Control] Local credential delegation enabled: same-owner remote clients will run GitHub and Copilot work with the desktop credentials and their permissions');
		}
		let cloneRoot: string | undefined;
		for (const settingId of [AgentHostDefaultCloneDirectorySettingId, gitDefaultCloneDirectorySetting]) {
			const setting = this._configuration.inspect<string | null>(settingId);
			const value = setting.userLocalValue !== undefined ? setting.userLocalValue : setting.applicationValue;
			if (value) {
				cloneRoot = value;
				break;
			}
		}
		const repositoryMetadataSetting = this._configuration.inspect<boolean>(missionControlDisableRepositoryMetadata);
		const disableRepositoryMetadata = (repositoryMetadataSetting.userLocalValue ?? repositoryMetadataSetting.applicationValue) === true;
		await this._agentHost.configureMissionControl?.({
			baseUrl: 'https://api.github.com',
			accountId: sessions[0].account.id,
			credential: sessions[0].accessToken,
			roots: [...new Set([...fileSystemRoots.map(root => root.fsPath), home.fsPath, ...projects])],
			projects,
			defaultDirectory: home.fsPath,
			...(cloneRoot ? { cloneRoot } : {}),
			live: true,
			...(this.environmentName.get() ? { name: this.environmentName.get() } : {}),
			useLocalCredentials,
			...(disableRepositoryMetadata ? { disableRepositoryMetadata: true } : {}),
		}).catch(error => {
			if (!interactive || isCancellationError(error)) {
				throw error;
			}
			this._logService.warn('GitHub environment connection failed', error);
			const diagnostic = getConnectionDiagnosticError(error);
			if (diagnostic.code === MissionControlOwnerMismatchErrorCode) {
				throw new GitHubEnvironmentSharingError(localize('missionControlSharing.ownerMismatch', "This Agent Host belongs to a different GitHub account. Restart Velocity to share it with another account."), 'ownerMismatch', { cause: error, diagnostic });
			}
			if (diagnostic.code === MissionControlPolicyDisabledErrorCode) {
				throw new GitHubEnvironmentSharingError(localize('missionControlSharing.policyDisabled', "Your organization does not allow sharing this computer as a GitHub environment."), 'policyDisabled', { cause: error, diagnostic });
			}
			const { errorCategory } = getConnectionTelemetryError(diagnostic);
			// Only an account that can sign up for Copilot Free is known to have no plan. Unavailable is also the fallback for plans the client does not recognize.
			if (errorCategory === 'authorization' && this._entitlement.entitlement === ChatEntitlement.Available) {
				throw new GitHubEnvironmentSharingError(localize('missionControlSharing.copilotRequired', "Sharing this computer as a GitHub environment requires GitHub Copilot. Set up Copilot or use a Dev Tunnel."), 'copilotRequired', { cause: error, diagnostic });
			}
			let message: string;
			switch (errorCategory) {
				case 'timeout':
					message = localize('missionControlSharing.connectionTimeout', "The connection timed out. Please try again.");
					break;
				case 'authentication':
					message = localize('missionControlSharing.connectionAuthentication', "Sign in to GitHub again and try enabling remote connections.");
					break;
				case 'authorization':
					message = localize('missionControlSharing.connectionAuthorization', "GitHub did not allow this connection. Check your account and organization settings.");
					break;
				case 'throttled':
					message = localize('missionControlSharing.connectionThrottled', "GitHub is limiting requests right now. Please try again later.");
					break;
				case 'network':
				case 'dns':
					message = localize('missionControlSharing.connectionFailed', "Could not connect to GitHub. Please try again. See the Agent Host log for details.");
					break;
				default:
					message = localize('missionControlSharing.configurationFailed', "Could not set up GitHub environment sharing. See the Agent Host log for details.");
			}
			throw new GitHubEnvironmentSharingError(message, 'connection', { cause: error, diagnostic });
		});
		if (generation === this._generation && !this._store.isDisposed) {
			this._configured = true;
			this._storage.store(sharingStorageKey, true, StorageScope.APPLICATION, StorageTarget.MACHINE);
			this.state.set('enabled', undefined);
		}
	}
}
