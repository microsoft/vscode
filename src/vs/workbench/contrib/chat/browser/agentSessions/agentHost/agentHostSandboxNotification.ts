/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct, equals } from '../../../../../../base/common/arrays.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { getErrorMessage } from '../../../../../../base/common/errors.js';
import { createCommandUri, MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { isAgentHostSandboxDisablingBlocked } from '../../../../../../platform/agentHost/browser/agentHostSandboxToggle.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { readAgentSandboxCertificate } from '../../../../../../platform/agentHost/common/meta/agentSandboxCertificate.js';
import { readAgentSandboxDiagnostics, readAgentSandboxLocalNetworkRequired } from '../../../../../../platform/agentHost/common/meta/agentSandboxDiagnostics.js';
import { readSessionSandboxPolicy } from '../../../../../../platform/agentHost/common/meta/agentSandboxPolicyMeta.js';
import { readHostSandboxProfile, setHostSandboxProfileAssignment } from '../../../../../../platform/agentHost/common/sandboxProfiles.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { isSessionConfigWritable, validateChatPickerConfigWrite } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { SessionState, StateComponents, type SessionConfigState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { dispatchAgentHostConfigChange, getAgentHostBackendChat, getAgentHostChatConfig, hostPublishesCompleteChatConfig, readAgentHostChatSandboxState } from './applyAgentHostSessionConfig.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { readSandboxProfiles, writeSandboxProfiles } from '../../../../../../platform/sandbox/common/sandboxProfiles.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IChatWidgetService } from '../../chat.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationAction, IChatInputNotificationService } from '../../widget/input/chatInputNotificationService.js';

type CertificateOperation = 'install' | 'rotate' | 'remove';

export class AgentHostSandboxNotification extends Disposable {
	/** Retains dismissals across chat recreation for the lifetime of the window's notification service. */
	private static readonly _dismissedSessions = new WeakMap<IChatInputNotificationService, ResourceSet>();
	private static readonly _dismissedCertificateScopes = new WeakMap<IChatInputNotificationService, Set<string>>();
	private static readonly _instances = new WeakMap<IChatInputNotificationService, ResourceMap<AgentHostSandboxNotification>>();

	/** Reuses the live chat's consent flow. Returns false when no live controller is available. */
	static async tryRunCertificateOperation(sessionResource: URI, notificationService: IChatInputNotificationService, operation: CertificateOperation): Promise<boolean> {
		const instance = this._instances.get(notificationService)?.get(sessionResource);
		if (!instance) {
			return false;
		}
		await instance._runCertificateOperation(operation);
		return true;
	}

	private readonly _id: string;
	private readonly _certificateId: string;
	private readonly _dismissedSessions: ResourceSet;
	private readonly _dismissedCertificateScopes: Set<string>;
	private _certificateScope: string | undefined;
	private _certificateInputUri: URI | undefined;
	private _certificateCanInstall = false;
	private _certificateCanRefresh = false;
	private _certificateHasError = false;
	private _certificateIsRemote = false;
	private _certificateBusy = false;
	private _certificateRefreshing = false;
	private _certificateOperation: CertificateOperation | undefined;
	private readonly _installCommandId = `_chat.installSandboxCertificate.${generateUuid()}`;
	private readonly _refreshCommandId = `_chat.refreshSandboxCertificate.${generateUuid()}`;
	private _reasons: readonly string[] | undefined;
	private _localNetworkMessage: string | undefined;
	private readonly _enableNetworkCommandId = `_chat.enableLocalNetwork.${generateUuid()}`;
	private readonly _disableCommandId = `_chat.disableSandboxing.${generateUuid()}`;
	private _canDisable = false;
	private _required = false;

	constructor(
		private readonly _sessionResource: URI,
		private readonly _subscription: IAgentSubscription<SessionState>,
		@IChatInputNotificationService private readonly _notificationService: IChatInputNotificationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAgentHostEnablementService private readonly _enablementService: IAgentHostEnablementService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IDialogService private readonly _dialogService: IDialogService,
		@IProductService private readonly _productService: IProductService,
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super();
		this._id = `agentHost.sandboxUnsupported.${_sessionResource.toString()}`;
		this._certificateId = `agentHost.sandboxCertificate.${_sessionResource.toString()}`;
		let dismissedSessions = AgentHostSandboxNotification._dismissedSessions.get(this._notificationService);
		if (!dismissedSessions) {
			dismissedSessions = new ResourceSet();
			AgentHostSandboxNotification._dismissedSessions.set(this._notificationService, dismissedSessions);
		}
		this._dismissedSessions = dismissedSessions;
		let dismissedCertificateScopes = AgentHostSandboxNotification._dismissedCertificateScopes.get(this._notificationService);
		if (!dismissedCertificateScopes) {
			dismissedCertificateScopes = new Set();
			AgentHostSandboxNotification._dismissedCertificateScopes.set(this._notificationService, dismissedCertificateScopes);
		}
		this._dismissedCertificateScopes = dismissedCertificateScopes;
		let instances = AgentHostSandboxNotification._instances.get(this._notificationService);
		if (!instances) {
			instances = new ResourceMap();
			AgentHostSandboxNotification._instances.set(this._notificationService, instances);
		}
		instances.set(this._sessionResource, this);
		this._register(toDisposable(() => {
			if (instances.get(this._sessionResource) === this) {
				instances.delete(this._sessionResource);
			}
		}));
		this._register(CommandsRegistry.registerCommand(this._installCommandId, () => this._runCertificateOperation('install')));
		this._register(CommandsRegistry.registerCommand(this._refreshCommandId, () => this._refreshCertificate()));
		this._register(CommandsRegistry.registerCommand(this._enableNetworkCommandId, (_accessor, profileId: string | null) => this._enableLocalNetwork(profileId)));
		this._register(CommandsRegistry.registerCommand(this._disableCommandId, async () => {
			if (!this._canDisableSandboxing(this._subscription.value)) {
				throw new Error(localize('agentHost.sandboxDisableUnavailable', "Sandboxing cannot be disabled in settings for this session. It may be required by your organization."));
			}
			this._disableSessionSandboxing();
			await this._configurationService.updateValue(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off);
		}));
		this._register(_subscription.onDidChange(state => this._update(state)));
		this._register(this._chatWidgetService.onDidChangeFocusedSession(() => this._updateCertificate(this._subscription.value)));
		this._register(this._chatWidgetService.onDidChangeWidgetVisibility(() => this._updateCertificate(this._subscription.value)));
		this._register(this._chatEntitlementService.onDidChangeSentiment(() => this._updateCertificate(this._subscription.value)));
		if (_subscription.onDidError) {
			this._register(_subscription.onDidError(error => this._update(error)));
		}
		this._register(this._configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AgentSandboxSettingId.AgentSandboxEnabled) || event.affectsConfiguration(AgentSandboxSettingId.AgentSandboxProfilesEnabled)) {
				this._update(this._subscription.value);
			}
		}));
		this._register(autorun(reader => {
			this._enablementService.managedSandboxEnforced.read(reader);
			this._enablementService.managedSandboxAllowsBypass.read(reader);
			const connection = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
			if (connection?.rootState) {
				reader.store.add(connection.rootState.onDidChange(() => {
					if (this._localNetworkMessage) {
						this._update(this._subscription.value);
					}
				}));
			}
			if (connection?.installSandboxCertificate) {
				connection.sandboxCertificateInstallationSupported?.read(reader);
			}
			if (connection?.rotateSandboxCertificate) {
				connection.sandboxCertificateRotationSupported?.read(reader);
			}
			if (connection?.refreshSandboxCertificate) {
				connection.sandboxCertificateRefreshSupported?.read(reader);
			}
			this._update(this._subscription.value);
		}));
	}

	private _disableSessionSandboxing(): void {
		const state = this._subscription.value;
		if (!state || state instanceof Error) {
			throw new Error(localize('agentHost.sandboxSessionUnavailable', "Could not disable sandboxing because the session is unavailable."));
		}
		const { chat, config } = this._readChat(state);
		const value = config?.values[SessionConfigKey.SandboxEnabled] ?? config?.schema.properties[SessionConfigKey.SandboxEnabled]?.default;
		if (value !== AgentSandboxEnabledValue.On && readAgentHostChatSandboxState(state, chat)?.enabled !== true) {
			return;
		}
		const resolution = this._connectionsService.resolveSessionResource(this._sessionResource);
		if (!resolution || !config) {
			throw new Error(localize('agentHost.sandboxSessionConfigUnavailable', "Could not disable sandboxing because the session connection or configuration is unavailable."));
		}
		if (!isSessionConfigWritable(config.schema.properties[SessionConfigKey.SandboxEnabled], false)) {
			throw new Error(localize('agentHost.sandboxSessionReadOnly', "Sandboxing cannot be changed for this session."));
		}
		validateChatPickerConfigWrite(config.schema, config.values, SessionConfigKey.SandboxEnabled, AgentSandboxEnabledValue.Off, false);
		// Turns off this chat's sandboxing, which is its own when the host lets a chat set it.
		dispatchAgentHostConfigChange(resolution.connection, resolution.backendSession, chat, state, { [SessionConfigKey.SandboxEnabled]: AgentSandboxEnabledValue.Off }, config);
	}

	/** This notification's chat in its session's catalog, and that chat's effective config. */
	private _readChat(state: SessionState): { readonly chat: string | undefined; readonly config: SessionConfigState | undefined } {
		const chat = getAgentHostBackendChat(this._sessionResource, state);
		const connection = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
		return { chat, config: getAgentHostChatConfig(state, chat, chat => connection?.getSubscriptionUnmanaged(StateComponents.Chat, URI.parse(chat))?.value, hostPublishesCompleteChatConfig(connection?.rootState?.value)) };
	}

	private _canDisableSandboxing(state: SessionState | Error | undefined): boolean {
		return this._readSandboxControl(state).canDisable;
	}

	/** Mirrors the permissions picker: `required` is a managed floor without bypass, which locks the toggle on. */
	private _readSandboxControl(state: SessionState | Error | undefined): { readonly required: boolean; readonly canDisable: boolean } {
		if (!state || state instanceof Error) {
			return { required: false, canDisable: false };
		}
		const policy = readSessionSandboxPolicy(state);
		const connection = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
		const useLocalPolicy = !policy && !isWeb && !this._environmentService.remoteAuthority
			&& connection === this._agentHostService;
		const { chat, config } = this._readChat(state);
		const value = config?.values[SessionConfigKey.SandboxEnabled] ?? config?.schema.properties[SessionConfigKey.SandboxEnabled]?.default;
		const confirmedEnabled = readAgentHostChatSandboxState(state, chat)?.enabled;
		const required = isAgentHostSandboxDisablingBlocked({
			sessionEnabled: value === AgentSandboxEnabledValue.On ? true : value === AgentSandboxEnabledValue.Off ? false : confirmedEnabled,
			confirmedEnabled,
			managedEnabled: policy ? policy.enabled && !policy.failClosed : useLocalPolicy && this._enablementService.managedSandboxEnforced.get(),
			allowsBypass: policy ? policy.allowBypass === true : useLocalPolicy && this._enablementService.managedSandboxAllowsBypass.get(),
		});
		return {
			required,
			canDisable: !required && this._configurationService.inspect(AgentSandboxSettingId.AgentSandboxEnabled).policyValue === undefined,
		};
	}

	/** Shows optional certificate guidance only in the focused chat, independently of dependency warnings. */
	private _updateCertificate(state: SessionState | Error | undefined, force = false): void {
		let scope: string | undefined;
		let inputUri: URI | undefined;
		let canInstall = false;
		let canRefresh = false;
		let hasError = false;
		let isRemote = false;
		const widget = this._chatWidgetService.lastFocusedWidget;
		if (state && !(state instanceof Error) && !this._chatEntitlementService.sentiment.hidden
			&& widget?.visible && isEqual(widget.viewModel?.sessionResource, this._sessionResource)) {
			const chat = getAgentHostBackendChat(this._sessionResource, state);
			const certificate = chat !== undefined ? readAgentSandboxCertificate(state, chat) : undefined;
			const resolution = this._connectionsService.resolveSessionResource(this._sessionResource);
			const supportsRefresh = resolution && !this._isLocalCertificateHost(resolution.connection)
				&& !!resolution.connection.refreshSandboxCertificate && resolution.connection.sandboxCertificateRefreshSupported?.get() === true;
			if (certificate && ((certificate.state === 'notInstalled' && certificate.canInstall) || (supportsRefresh && certificate.state === 'error')
				|| this._certificateRefreshing || (this._certificateOperation !== undefined && certificate.state === 'installed')) && resolution
				&& readAgentHostChatSandboxState(state, chat)?.enabled !== false) {
				const key = JSON.stringify([resolution.connectionAuthority, certificate.scopeId]);
				if (!this._dismissedCertificateScopes.has(key) || this._certificateBusy) {
					scope = key;
					inputUri = widget.input.inputUri;
					isRemote = !this._isLocalCertificateHost(resolution.connection);
					canRefresh = supportsRefresh === true;
					hasError = certificate.state === 'error';
					canInstall = !isRemote && !!resolution.connection.installSandboxCertificate
						&& resolution.connection.sandboxCertificateInstallationSupported?.get() === true;
				}
			}
		}
		if (!force && this._certificateScope === scope && isEqual(this._certificateInputUri, inputUri) && this._certificateCanInstall === canInstall
			&& this._certificateCanRefresh === canRefresh && this._certificateHasError === hasError && this._certificateIsRemote === isRemote) {
			return;
		}
		this._certificateScope = scope;
		this._certificateInputUri = inputUri;
		this._certificateCanInstall = canInstall;
		this._certificateCanRefresh = canRefresh;
		this._certificateHasError = hasError;
		this._certificateIsRemote = isRemote;
		if (!scope) {
			this._notificationService.deleteNotification(this._certificateId);
			return;
		}
		const learnMore = new MarkdownString().appendLink(
			'https://aka.ms/vscode-sandboxing-certtrust',
			localize('agentHost.sandboxCertificateWhyTrust', "Learn more"),
		);
		const description = new MarkdownString();
		description.appendMarkdown(this._certificateRefreshing
			? localize('agentHost.sandboxCertificateRefreshingDetail', "Checking certificate status on the remote agent host without changing trust.")
			: hasError
				? localize('agentHost.sandboxCertificateRefreshErrorDetail', "The remote agent host could not check certificate status. Select Refresh to try again.")
				: this._certificateOperation === 'remove'
					? localize('agentHost.sandboxCertificateRemovingDetail', "Removing trust from the agent host's operating system trust store. The stored certificate authority is kept.")
					: this._certificateOperation === 'rotate'
						? localize('agentHost.sandboxCertificateRotatingDetail', "Replacing the certificate authority and establishing operating system trust. Running sandboxed tools may need to restart.")
						: isRemote
							? localize({
								key: 'agentHost.sandboxCertificateMissingRemoteDetail',
								comment: ['{0} and {1} are CLI commands. {2} is a Markdown link labeled "Learn more".'],
							}, "Install the sandbox certificate authority (CA) on the remote agent host so developer tools can connect securely through a proxy that adds credentials to outgoing requests without exposing them to agent tools. On the host, run `{0}`, then `{1}`. {2}.", `${this._productService.applicationName} agent sandbox ca create`, `${this._productService.applicationName} agent sandbox ca trust`, learnMore.value)
							: localize({
								key: 'agentHost.sandboxCertificateMissingDetail',
								comment: ['{0} is a Markdown link labeled "Learn more" that opens certificate trust documentation.'],
							}, "Install the sandbox certificate authority (CA) so developer tools can connect securely through a proxy that adds credentials to outgoing requests without exposing them to agent tools. You can install it later from the Command Palette with Sandbox: Manage Trusted CA. {0}.", learnMore.value));
		this._notificationService.setNotification({
			id: this._certificateId,
			placement: !hasError && !this._certificateOperation && !this._certificateRefreshing ? 'transcript' : undefined,
			inputUri,
			severity: ChatInputNotificationSeverity.Info,
			message: this._certificateRefreshing
				? localize('agentHost.sandboxCertificateRefreshing', "Checking sandbox certificate status")
				: hasError
					? localize('agentHost.sandboxCertificateStatusUnavailable', "Sandbox certificate status is unavailable")
					: this._certificateOperation === 'remove'
						? localize('agentHost.sandboxCertificateRemoving', "Removing sandbox certificate trust")
						: this._certificateOperation === 'rotate'
							? localize('agentHost.sandboxCertificateRotating', "Rotating sandbox certificate")
							: this._certificateOperation === 'install'
								? localize('agentHost.sandboxCertificateInstalling', "Installing sandbox certificate")
								: localize('agentHost.sandboxCertificateMissing', "Sandbox trusted CA is not installed (optional)"),
			description,
			actions: this._certificateBusy ? [] : canRefresh ? [{
				kind: ChatInputNotificationActionKind.Command,
				label: localize('agentHost.refreshSandboxCertificate', "Refresh"),
				commandId: this._refreshCommandId,
				keepOpen: true,
			}] : canInstall ? [{
				kind: ChatInputNotificationActionKind.Command,
				label: localize('agentHost.installSandboxCertificate', "Install"),
				tooltip: localize('agentHost.installSandboxCertificateTooltip', "Install the sandbox certificate on this chat's agent host"),
				commandId: this._installCommandId,
				primary: true,
				keepOpen: true,
			}] : [],
			...(this._certificateOperation || this._certificateRefreshing ? { progress: {} } : {}),
			dismissible: true,
			onDismiss: () => {
				this._dismissedCertificateScopes.add(scope);
				this._updateCertificate(this._subscription.value);
			},
			autoDismissOnMessage: false,
			sessionResources: [this._sessionResource],
		});
	}

	private async _refreshCertificate(): Promise<void> {
		if (this._certificateBusy) {
			return;
		}
		this._certificateBusy = true;
		try {
			const state = this._subscription.value;
			const chat = state && !(state instanceof Error) ? getAgentHostBackendChat(this._sessionResource, state) : undefined;
			const certificate = state && !(state instanceof Error) && chat !== undefined ? readAgentSandboxCertificate(state, chat) : undefined;
			const connection = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
			if (this._store.isDisposed || this._chatEntitlementService.sentiment.hidden || !chat || !certificate
				|| !connection?.refreshSandboxCertificate || connection.sandboxCertificateRefreshSupported?.get() !== true
				|| this._isLocalCertificateHost(connection) || !state || state instanceof Error
				|| readAgentHostChatSandboxState(state, chat)?.enabled === false) {
				throw new Error(localize('agentHost.sandboxCertificate.refreshUnavailable', "Certificate refresh is no longer available for this remote chat. Check the connection and try again."));
			}
			this._certificateRefreshing = true;
			this._updateCertificate(state, true);
			await connection.refreshSandboxCertificate(chat, certificate.scopeId);
			if (!this._store.isDisposed && !this._chatEntitlementService.sentiment.hidden
				&& this._connectionsService.resolveSessionResource(this._sessionResource)?.connection === connection) {
				status(localize('agentHost.sandboxCertificate.refreshed', "Sandbox certificate status refreshed."));
			}
		} catch (error) {
			if (!this._store.isDisposed) {
				await this._dialogService.error(localize('agentHost.sandboxCertificate.refreshFailed', "Could not refresh sandbox certificate status"), getErrorMessage(error));
			}
		} finally {
			this._certificateBusy = false;
			this._certificateRefreshing = false;
			if (!this._store.isDisposed) {
				this._updateCertificate(this._subscription.value, true);
			}
		}
	}

	/** Confirms the host trust-store change, then revalidates the original chat and runtime before sending it. */
	private async _runCertificateOperation(operation: CertificateOperation): Promise<void> {
		if (this._certificateBusy) {
			return;
		}
		this._certificateBusy = true;
		this._updateCertificate(this._subscription.value, true);
		try {
			const state = this._subscription.value;
			const chat = state && !(state instanceof Error) ? getAgentHostBackendChat(this._sessionResource, state) : undefined;
			const certificate = state && !(state instanceof Error) && chat !== undefined ? readAgentSandboxCertificate(state, chat) : undefined;
			if (operation === 'install' && !this._chatEntitlementService.sentiment.hidden && certificate?.state === 'installed' && !certificate.requiresRotation) {
				await this._dialogService.info(localize('agentHost.sandboxCertificate.alreadyInstalled', "The sandbox certificate is already trusted for this chat."));
				return;
			}
			const target = this._certificateTarget(operation);
			const hostName = this._connectionsService.connections.find(host => host.connection === target.connection)?.name
				?? this._environmentService.remoteAuthority
				?? (target.connection === this._agentHostService ? localize('agentHost.sandboxCertificate.localHost', "This Computer") : target.authority);
			const confirmation = await this._dialogService.confirm({
				type: 'warning',
				message: operation === 'install'
					? localize('agentHost.sandboxCertificate.confirm', "Install the sandbox certificate on {0}?", hostName)
					: operation === 'rotate'
						? localize('agentHost.sandboxCertificate.confirmRotate', "Rotate the sandbox certificate on {0}?", hostName)
						: localize('agentHost.sandboxCertificate.confirmRemove', "Remove sandbox certificate trust on {0}?", hostName),
				detail: operation === 'install'
					? localize('agentHost.sandboxCertificate.confirmDetail', "Adds the sandbox CA to this host's OS trust store, replacing it if needed. Running tools may need to restart.")
					: operation === 'rotate'
						? localize('agentHost.sandboxCertificate.confirmRotateDetail', "Replaces the shared sandbox CA and private key and trusts the new CA. Running tools may need to restart.")
						: localize('agentHost.sandboxCertificate.confirmRemoveDetail', "Removes OS trust for the shared sandbox CA but keeps its certificate and private key. Tools relying on OS trust may stop working."),
				primaryButton: operation === 'install'
					? localize('agentHost.sandboxCertificate.confirmInstall', "&&Install")
					: operation === 'rotate'
						? localize('agentHost.sandboxCertificate.rotate', "&&Rotate")
						: localize('agentHost.sandboxCertificate.remove', "&&Remove"),
			});
			if (!confirmation.confirmed || this._store.isDisposed) {
				return;
			}
			const current = this._certificateTarget(operation);
			if (current.connection !== target.connection || current.chat !== target.chat || current.scopeId !== target.scopeId) {
				throw new Error(localize('agentHost.sandboxCertificate.targetChanged', "The certificate target changed. Review the target and try again."));
			}
			this._certificateOperation = operation;
			this._updateCertificate(this._subscription.value, true);
			await current.run();
			if (operation === 'remove') {
				await this._dialogService.info(localize('agentHost.sandboxCertificate.removed', "The sandbox certificate was removed from OS trust. The stored certificate authority was kept."));
			} else if (operation === 'rotate') {
				await this._dialogService.info(localize('agentHost.sandboxCertificate.rotated', "The sandbox certificate was rotated and trusted. Running sandboxed tools may need to restart."));
			}
		} catch (error) {
			await this._dialogService.error(operation === 'install'
				? localize('agentHost.sandboxCertificate.installFailed', "Could not install the sandbox certificate")
				: operation === 'rotate'
					? localize('agentHost.sandboxCertificate.rotateFailed', "Could not rotate the sandbox certificate")
					: localize('agentHost.sandboxCertificate.removeFailed', "Could not remove sandbox certificate trust"), getErrorMessage(error));
		} finally {
			this._certificateBusy = false;
			this._certificateOperation = undefined;
			if (!this._store.isDisposed) {
				this._updateCertificate(this._subscription.value, true);
			}
		}
	}

	private _isLocalCertificateHost(connection: IAgentConnection): boolean {
		return !isWeb && !this._environmentService.remoteAuthority && connection === this._agentHostService;
	}

	private _certificateTarget(operation: CertificateOperation) {
		const state = this._subscription.value;
		const chat = state && !(state instanceof Error) ? getAgentHostBackendChat(this._sessionResource, state) : undefined;
		const certificate = chat !== undefined && state && !(state instanceof Error) ? readAgentSandboxCertificate(state, chat) : undefined;
		const resolution = this._connectionsService.resolveSessionResource(this._sessionResource);
		const method = operation === 'install' ? 'installSandboxCertificate' : operation === 'rotate' ? 'rotateSandboxCertificate' : 'removeSandboxCertificate';
		const supported = operation === 'install'
			? resolution?.connection.sandboxCertificateInstallationSupported
			: operation === 'rotate'
				? resolution?.connection.sandboxCertificateRotationSupported
				: resolution?.connection.sandboxCertificateRemovalSupported;
		if (!chat || !certificate || (certificate.state !== 'notInstalled' && certificate.state !== 'installed')
			|| this._chatEntitlementService.sentiment.hidden || !resolution?.connection[method]
			|| supported?.get() !== true || !state || state instanceof Error
			|| (operation !== 'remove' && (!certificate.canInstall || readAgentHostChatSandboxState(state, chat)?.enabled === false))
			|| (operation === 'rotate' && certificate.state !== 'installed')) {
			if (operation === 'remove') {
				throw new Error(localize('agentHost.sandboxCertificate.removalUnavailable', "Sandbox certificate removal is no longer available for this chat. Make sure the chat has certificate status and the host supports removal."));
			}
			if (operation === 'rotate') {
				throw new Error(localize('agentHost.sandboxCertificate.rotationUnavailable', "Sandbox certificate rotation is no longer available for this chat. Make sure the certificate is installed and the host supports rotation."));
			}
			throw new Error(localize('agentHost.sandboxCertificate.unavailable', "Sandbox certificate installation is no longer available for this chat."));
		}
		if (operation === 'install' && !this._isLocalCertificateHost(resolution.connection)) {
			throw new Error(localize('agentHost.sandboxCertificate.remoteInstallationUnavailable', "Install the sandbox certificate on the remote agent host. Open a local desktop window of VS Code on that computer and run Sandbox: Manage Trusted CA from the Command Palette."));
		}
		const connection = resolution.connection;
		return {
			connection, chat, scopeId: certificate.scopeId, authority: resolution.connectionAuthority,
			run: () => connection[method]!(chat, certificate.scopeId),
		};
	}
	private _getLocalNetworkMessage(state: SessionState): MarkdownString {
		if (readSessionSandboxPolicy(state)?.allowLocalNetwork === false) {
			return new MarkdownString().appendText(localize('agentHost.sandboxLocalNetworkManagedDetail', "Your organization blocks local network access on this agent host. Contact your administrator."));
		}
		const connection = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
		const profile = connection && readHostSandboxProfile(connection);
		const message = new MarkdownString().appendText(profile
			? localize('agentHost.sandboxLocalNetworkProfile', "Sandboxing requires local network access on this agent host, which uses the profile \"{0}\".", profile.name)
			: localize('agentHost.sandboxLocalNetworkRequiredDetail', "Sandboxing requires local network access on this agent host."));
		if (profile === undefined) {
			const root = connection?.rootState.value;
			if (root && !(root instanceof Error)) {
				const command = 'workbench.action.openSettings';
				message.isTrusted = { enabledCommands: [command] };
				return message.appendText(' ').appendLink(createCommandUri(command, `@id:${AgentSandboxSettingId.AgentSandboxAllowLocalNetwork}`).toString(), localize('agentHost.openLocalNetworkSettings', "Open Local Network Settings"));
			}
			return message;
		}
		if (profile && (!this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxProfilesEnabled) || profile.sandbox.allowLocalNetwork === true)) {
			return message;
		}
		message.isTrusted = { enabledCommands: [this._enableNetworkCommandId] };
		return message.appendText(' ').appendLink(createCommandUri(this._enableNetworkCommandId, profile?.id ?? null).toString(), localize('agentHost.enableLocalNetwork', "Enable Local Network Access"));
	}

	private async _enableLocalNetwork(profileId: string | null): Promise<void> {
		const key = AgentSandboxSettingId.AgentSandboxAllowLocalNetwork;
		const target = () => {
			const state = this._subscription.value;
			const connection = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
			const profile = connection && readHostSandboxProfile(connection);
			if (this._store.isDisposed || !state || state instanceof Error || !readAgentSandboxLocalNetworkRequired(state) || readSessionSandboxPolicy(state)?.allowLocalNetwork === false
				|| !connection || profile === undefined || (profile?.id ?? null) !== profileId || (profile && !this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxProfilesEnabled))) {
				throw new Error(localize('agentHost.localNetworkUnavailable', "The sandbox configuration changed. Review the current local network guidance before trying again."));
			}
			return { connection, profile };
		};
		const { connection, profile } = target();
		const { confirmed } = await this._dialogService.confirm({
			message: profile
				? localize('agentHost.confirmProfileLocalNetwork', "Enable local network access for sandbox profile \"{0}\"?", profile.name)
				: localize('agentHost.confirmUserLocalNetwork', "Enable local network access in your user settings?"),
			detail: profile
				? localize('agentHost.profileLocalNetworkScope', "Sandboxed processes can reach services on the host and its private network. This updates the assigned profile. If it is saved on this computer, connected hosts using that profile are updated too. Your user settings will not change.")
				: localize('agentHost.userLocalNetworkScope', "Sandboxed processes can reach services on the host and its private network. This applies to all agent hosts that inherit your user setting."),
			primaryButton: localize('agentHost.enableLocalNetwork', "Enable Local Network Access"),
		});
		if (!confirmed) {
			return;
		}
		const current = target();
		if (connection !== current.connection) {
			throw new Error(localize('agentHost.localNetworkHostChanged', "The agent host connection changed. Try again on the connected host."));
		}
		if (!current.profile) {
			await this._configurationService.updateValue(key, true, ConfigurationTarget.USER);
			return;
		}
		const library = readSandboxProfiles(this._storageService);
		const saved = library.find(p => p.id === profileId);
		const connections = new Set([connection]);
		if (saved) {
			writeSandboxProfiles(this._storageService, library.map(p => p === saved ? { ...p, settings: { ...p.settings, [key]: true } } : p));
			for (const info of this._connectionsService.connections) {
				if (info.connection) {
					connections.add(info.connection);
				}
			}
		}
		for (const host of connections) {
			const assigned = readHostSandboxProfile(host);
			if (assigned && assigned.id === profileId) {
				setHostSandboxProfileAssignment(host, { ...assigned, sandbox: { ...assigned.sandbox, allowLocalNetwork: true } });
			}
		}
	}

	private _update(state: SessionState | Error | undefined): void {
		this._updateCertificate(state);
		if (this._dismissedSessions.has(this._sessionResource)) {
			return;
		}
		const diagnostics = state && !(state instanceof Error) ? readAgentSandboxDiagnostics(state) : undefined;
		const reasons = diagnostics ? distinct(diagnostics) : undefined;
		const localNetworkMessage = !reasons && state && !(state instanceof Error) && readAgentSandboxLocalNetworkRequired(state)
			? this._getLocalNetworkMessage(state)
			: undefined;
		const { required, canDisable } = this._readSandboxControl(state);
		if (equals(this._reasons ?? [], reasons ?? []) && this._canDisable === canDisable && this._required === required && this._localNetworkMessage === localNetworkMessage?.value) {
			return;
		}
		this._reasons = reasons;
		this._canDisable = canDisable;
		this._required = required;
		this._localNetworkMessage = localNetworkMessage?.value;
		if (!reasons && !localNetworkMessage) {
			this._notificationService.deleteNotification(this._id);
			return;
		}
		const actions: IChatInputNotificationAction[] = [];
		if (reasons) {
			actions.push({
				kind: ChatInputNotificationActionKind.Command,
				label: localize('agentHost.sandboxTroubleshooting', "Troubleshooting Guide"),
				commandId: 'vscode.open',
				commandArgs: ['https://aka.ms/vscode-sandboxing-troubleshoot'],
				primary: false,
				filled: true,
				keepOpen: true,
			});
			if (canDisable) {
				actions.push({
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.disableSandboxing', "Disable Sandboxing"),
					tooltip: localize('agentHost.disableSandboxingDetail', "Disable sandboxing for this session and in settings. Terminal commands may run without sandbox restrictions. Organization policy still applies."),
					commandId: this._disableCommandId,
					primary: false,
					filled: true,
					keepOpen: true,
				});
			}
		}
		const requiredButUnavailable = reasons !== undefined && required;
		this._notificationService.setNotification({
			id: this._id,
			severity: localNetworkMessage ? ChatInputNotificationSeverity.Info : ChatInputNotificationSeverity.Warning,
			message: localNetworkMessage ?? (requiredButUnavailable
				? localize('agentHost.sandboxRequiredUnavailable', "Sandboxing is required by your organization but isn't available on this machine")
				: localize('agentHost.sandboxMayNotWorkAsExpected', "Sandboxing might not work as expected")),
			description: requiredButUnavailable
				? localize('agentHost.sandboxRequiredUnavailableDetail', "Terminal commands can't run until this machine meets the sandbox requirements or your admin changes the policy. {0}", reasons[0])
				: reasons?.[0],
			actions,
			dismissible: true,
			onDismiss: () => {
				this._dismissedSessions.add(this._sessionResource);
				this._notificationService.deleteNotification(this._id);
			},
			autoDismissOnMessage: false,
			sessionResources: [this._sessionResource],
		});
	}

	override dispose(): void {
		this._notificationService.deleteNotification(this._certificateId);
		this._notificationService.deleteNotification(this._id);
		super.dispose();
	}
}
