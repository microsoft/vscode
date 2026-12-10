/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct, equals } from '../../../../../../base/common/arrays.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { raceTimeout } from '../../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { getErrorMessage } from '../../../../../../base/common/errors.js';
import { createCommandUri, escapeUntrustedMarkdown, MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { autorun, waitForState } from '../../../../../../base/common/observable.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { isAgentHostSandboxDisablingBlocked } from '../../../../../../platform/agentHost/browser/agentHostSandboxToggle.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isCustomizationEnabled } from '../../../../../../platform/agentHost/common/customizationEnablement.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID, type IAgentSandboxRequirementsReport } from '../../../../../../platform/agentHost/common/agent.js';
import { IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { readAgentSandboxCertificate } from '../../../../../../platform/agentHost/common/meta/agentSandboxCertificate.js';
import { readAgentSandboxDiagnostics, readAgentSandboxLocalNetworkRequired } from '../../../../../../platform/agentHost/common/meta/agentSandboxDiagnostics.js';
import { readSessionSandboxPolicy } from '../../../../../../platform/agentHost/common/meta/agentSandboxPolicyMeta.js';
import { assignHostSandboxProfile, readHostSandboxProfile, setHostSandboxProfileAssignment } from '../../../../../../platform/agentHost/common/sandboxProfiles.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { isSessionConfigWritable, validateChatPickerConfigWrite } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { SessionState, StateComponents, type SessionConfigState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { McpServerStatus } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { dispatchAgentHostConfigChange, getAgentHostBackendChat, getAgentHostChatConfig, hostPublishesCompleteChatConfig, readAgentHostChatSandboxState } from './applyAgentHostSessionConfig.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { updateSandboxProfile } from '../../../../../../platform/sandbox/common/sandboxProfiles.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IChatWidgetService } from '../../chat.js';
import { getPresentableMcpServerCustomizations, IAgentHostCustomizationService, scopedMcpServerId } from './agentHostCustomizationService.js';
import { isLocalCopilotAgentHostSession } from './agentHostSessionUri.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationAction, IChatInputNotificationService } from '../../widget/input/chatInputNotificationService.js';
import { IAgentHostSandboxRepairCommandRunner, IAgentHostSandboxRepairService } from './agentHostSandboxRepairService.js';

type CertificateOperation = 'install' | 'rotate' | 'remove';

/** What the sandbox warning shows while Repair runs, in place of the session's own sandbox state. */
type RepairPhase =
	| { readonly kind: 'checking' | 'verifying' }
	/** The packages to install and the host changes that do not lower security, shown before anything runs. */
	| { readonly kind: 'review'; readonly host: IAgentConnection; readonly install: IAgentSandboxRequirementsReport['install']; readonly fixes: readonly IRepairHostFix[]; readonly hostName: string | undefined }
	/** Host changes that lower security, which need consent of their own after the rest is fixed. */
	| { readonly kind: 'reviewSecurity'; readonly host: IAgentConnection; readonly fixes: readonly IRepairHostFix[]; readonly hostName: string | undefined }
	| { readonly kind: 'installing'; readonly packages: readonly string[]; readonly changes: readonly string[] }
	| { readonly kind: 'installed'; readonly host: IAgentConnection; readonly isLocal: boolean; readonly hostName: string | undefined; readonly restart: (() => Promise<void>) | undefined }
	| { readonly kind: 'restarting'; readonly isLocal: boolean; readonly hostName: string | undefined }
	| { readonly kind: 'failed'; readonly message?: string; readonly detail: string };

/** A manual requirement whose fix the runtime supplies as a command. */
interface IRepairHostFix {
	readonly id: string;
	readonly label: string;
	readonly detail: string | undefined;
	readonly argv: readonly string[];
}

function hostFixes(report: IAgentSandboxRequirementsReport, lowersSecurity: boolean): IRepairHostFix[] {
	return report.requirements.flatMap(requirement => requirement.fix === 'manual' && requirement.status !== 'ok'
		&& requirement.fixCommand?.argv.length && requirement.fixCommand.lowersSecurity === lowersSecurity
		? [{ id: requirement.id, label: requirement.label, detail: requirement.detail, argv: requirement.fixCommand.argv }]
		: []);
}

/** Shows a command as the terminal receives it, quoting each argument that needs it. */
function formatCommand(argv: readonly string[]): string {
	return argv.map(argument => /^[\w./=:@%+,-]+$/.test(argument) ? argument : `'${argument.replace(/'/g, `'\\''`)}'`).join(' ');
}

/** How long Restart waits for the agent host to come back before reporting a failure. */
const AGENT_HOST_RESTART_TIMEOUT_MS = 2 * 60 * 1000;

class CertificateNotices {
	readonly dismissedScopes = new Set<string>();
	readonly shownHosts = new Map<string, { session: URI; input: URI }>();
}

export class AgentHostSandboxNotification extends Disposable {
	/** Retains dismissals across chat recreation for the lifetime of the window's notification service. */
	private static readonly _dismissedSessions = new WeakMap<IChatInputNotificationService, ResourceSet>();
	private static readonly _certificateNotices = new WeakMap<IChatInputNotificationService, CertificateNotices>();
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
	private readonly _mcpErrors = new Map<string, string>();
	private readonly _showMcpOutputCommandId = `_chat.showFailedMcpOutput.${generateUuid()}`;
	private readonly _dismissedSessions: ResourceSet;
	private readonly _certificateNotices: CertificateNotices;
	private readonly _certificateMuteListener = this._register(new DisposableStore());
	private readonly _muteCertificateCommandId = `_chat.muteSandboxCertificate.${generateUuid()}`;
	private _certificateMuteKey: string | undefined;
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
	private readonly _repairCommandId = `_chat.repairSandbox.${generateUuid()}`;
	private _canDisable = false;
	private _canRepair = false;
	private _repairing = false;
	private _repairPhase: RepairPhase | undefined;
	/** The warning reasons a completed repair settled; the host may report them again until its new state arrives. */
	private _repairedReasons: readonly string[] | undefined;
	private readonly _restartCommandId = `_chat.restartAgentHostAfterRepair.${generateUuid()}`;
	private readonly _installDependenciesCommandId = `_chat.installSandboxDependencies.${generateUuid()}`;
	private readonly _cancelRepairCommandId = `_chat.cancelSandboxRepair.${generateUuid()}`;
	private readonly _checkInstallCommandId = `_chat.checkSandboxInstall.${generateUuid()}`;
	/** Stops waiting for the install terminal, which cannot report completion without shell integration. */
	private _installWait: CancellationTokenSource | undefined;
	/** Cancelled on disposal, so outstanding repair waits stop and their continuations do not run. */
	private readonly _repairLifetime = new CancellationTokenSource();
	/** Runs Repair's commands in a terminal; undefined in a window without terminals, which does not offer Repair. */
	private readonly _repairCommands: IAgentHostSandboxRepairCommandRunner | undefined;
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
		@IAgentHostSandboxRepairService repairService: IAgentHostSandboxRepairService,
		@IAgentHostCustomizationService mcpCustomizations: IAgentHostCustomizationService,
	) {
		super();
		this._repairCommands = repairService.createCommandRunner();
		this._register(CommandsRegistry.registerCommand(this._showMcpOutputCommandId, (_accessor, serverId: string) => mcpCustomizations.showMcpServerLog(this._sessionResource, serverId)));
		this._id = `agentHost.sandboxUnsupported.${_sessionResource.toString()}`;
		this._certificateId = `agentHost.sandboxCertificate.${_sessionResource.toString()}`;
		let dismissedSessions = AgentHostSandboxNotification._dismissedSessions.get(this._notificationService);
		if (!dismissedSessions) {
			dismissedSessions = new ResourceSet();
			AgentHostSandboxNotification._dismissedSessions.set(this._notificationService, dismissedSessions);
		}
		this._dismissedSessions = dismissedSessions;
		let notices = AgentHostSandboxNotification._certificateNotices.get(this._notificationService);
		if (!notices) {
			notices = new CertificateNotices();
			AgentHostSandboxNotification._certificateNotices.set(this._notificationService, notices);
		}
		this._certificateNotices = notices;
		this._register(CommandsRegistry.registerCommand(this._muteCertificateCommandId, (_accessor, authority: string) => {
			this._storageService.store(this._certificateMuteStorageKey(authority), true, StorageScope.PROFILE, StorageTarget.MACHINE);
		}));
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
		this._register(CommandsRegistry.registerCommand(this._repairCommandId, () => this._repairSandbox()));
		this._register(CommandsRegistry.registerCommand(this._restartCommandId, () => this._restartAfterRepair()));
		this._register(CommandsRegistry.registerCommand(this._installDependenciesCommandId, () => this._runReviewedFixes()));
		this._register(CommandsRegistry.registerCommand(this._cancelRepairCommandId, () => this._clearRepairPhase()));
		this._register(CommandsRegistry.registerCommand(this._checkInstallCommandId, () => this._installWait?.cancel()));
		this._register(toDisposable(() => this._installWait?.dispose(true)));
		this._register(toDisposable(() => this._repairLifetime.dispose(true)));
		this._register(_subscription.onDidChange(state => this._update(state)));
		this._register(this._chatWidgetService.onDidChangeFocusedSession(() => this._updateCertificate(this._subscription.value)));
		this._register(this._chatWidgetService.onDidChangeWidgetVisibility(() => this._updateCertificate(this._subscription.value)));
		this._register(this._chatEntitlementService.onDidChangeSentiment(() => this._update(this._subscription.value)));
		if (_subscription.onDidError) {
			this._register(_subscription.onDidError(error => this._update(error)));
		}
		this._register(this._configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AgentSandboxSettingId.AgentSandboxEnabled) || event.affectsConfiguration(AgentSandboxSettingId.AgentSandboxProfilesEnabled) || event.affectsConfiguration(AgentSandboxSettingId.AgentSandboxRepairEnabled)) {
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
			connection?.sandboxRequirementsSupported?.read(reader);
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

	private _certificateMuteStorageKey(authority: string): string {
		// The ambient authority is 'local' even when the editor is connected to a remote host.
		const remote = authority === AMBIENT_AGENT_HOST_AUTHORITY ? this._environmentService.remoteAuthority : undefined;
		const identity = JSON.stringify([authority, remote ?? null]);
		return `chat.agentHost.sandboxCertificateNotification.muted.${encodeURIComponent(identity)}`;
	}

	/** Shows optional certificate guidance only in the focused chat, independently of dependency warnings. */
	private _updateCertificate(state: SessionState | Error | undefined, force = false): void {
		let scope: string | undefined;
		let authority: string | undefined;
		let muteKey: string | undefined;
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
				authority = resolution.connectionAuthority;
				const host = this._certificateMuteStorageKey(authority);
				const key = JSON.stringify([host, certificate.scopeId, certificate.state]);
				if (certificate.state === 'notInstalled' && !this._certificateOperation && !this._certificateRefreshing) {
					muteKey = host;
				}
				const shown = this._certificateNotices.shownHosts.get(host);
				const ownerWidget = shown && isEqual(shown.session, this._sessionResource) && !isEqual(shown.input, widget.input.inputUri)
					? this._chatWidgetService.getWidgetByInputUri(shown.input)
					: undefined;
				const ownedElsewhere = !!shown && (!isEqual(shown.session, this._sessionResource)
					|| (!!ownerWidget?.visible && isEqual(ownerWidget.viewModel?.sessionResource, shown.session)));
				const suppressed = muteKey && (this._storageService.getBoolean(muteKey, StorageScope.PROFILE, false) || ownedElsewhere);
				if (!suppressed && (!this._certificateNotices.dismissedScopes.has(key) || this._certificateBusy)) {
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
		if (muteKey !== this._certificateMuteKey) {
			this._certificateMuteKey = muteKey;
			this._certificateMuteListener.clear();
			if (muteKey) {
				this._certificateMuteListener.add(this._storageService.onDidChangeValue(StorageScope.PROFILE, muteKey, this._certificateMuteListener)(() => this._updateCertificate(this._subscription.value)));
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
			placement: muteKey ? 'transcript' : undefined,
			mute: muteKey ? {
				commandId: this._muteCertificateCommandId,
				commandArgs: [authority],
				tooltip: localize('agentHost.sandboxCertificateMute', "Don't Show Again"),
			} : undefined,
			onDidShow: muteKey ? () => {
				if (inputUri) {
					const current = this._certificateNotices.shownHosts.get(muteKey);
					if (!current || isEqual(current.session, this._sessionResource)) {
						this._certificateNotices.shownHosts.set(muteKey, { session: this._sessionResource, input: inputUri });
					}
				}
			} : undefined,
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
				this._certificateNotices.dismissedScopes.add(scope);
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
		const updated = updateSandboxProfile(this._storageService, current.profile.id, saved => ({ ...saved, settings: { ...saved.settings, [key]: true } }));
		const connections = new Set([connection]);
		if (updated) {
			for (const info of this._connectionsService.connections) {
				if (info.connection) {
					connections.add(info.connection);
				}
			}
		}
		for (const host of connections) {
			const assigned = readHostSandboxProfile(host);
			if (assigned && assigned.id === profileId) {
				// Send the whole saved profile, so a host with an older copy catches up with this machine's other
				// settings too. A profile that is only on the host has nothing else to send, so only its setting changes.
				if (updated) {
					assignHostSandboxProfile(host, updated);
				} else {
					setHostSandboxProfileAssignment(host, { ...assigned, sandbox: { ...assigned.sandbox, allowLocalNetwork: true }, updatedAt: Date.now() });
				}
			}
		}
	}

	private _updateMcpErrors(state: SessionState | Error | undefined): void {
		if (!isLocalCopilotAgentHostSession(this._sessionResource)) {
			return;
		}
		const active = new Set<string>();
		if (state && !(state instanceof Error) && !this._chatEntitlementService.sentiment.hidden) {
			for (const { server, plugin } of getPresentableMcpServerCustomizations(state.customizations ?? [])) {
				if (server.state.kind !== McpServerStatus.Error || !isCustomizationEnabled(server) || (plugin && !isCustomizationEnabled(plugin))) {
					continue;
				}
				const detail = server.state.error.message;
				const id = `agentHost.mcpServerFailed.${JSON.stringify([this._sessionResource.toString(), server.id])}`;
				active.add(id);
				if (this._mcpErrors.get(id) === detail) {
					continue;
				}
				this._mcpErrors.set(id, detail);
				this._notificationService.setNotification({
					id,
					severity: ChatInputNotificationSeverity.Warning,
					message: localize('agentHost.mcpServerFailed', "MCP server '{0}' failed", server.name),
					description: detail,
					actions: [{ kind: ChatInputNotificationActionKind.Command, label: localize('agentHost.showMcpOutput', "Show Output"), commandId: this._showMcpOutputCommandId, commandArgs: [scopedMcpServerId(this._sessionResource, server.id)], keepOpen: true }],
					dismissible: true,
					autoDismissOnMessage: false,
					sessionResources: [this._sessionResource],
				});
			}
		}
		for (const id of this._mcpErrors.keys()) {
			if (!active.has(id)) {
				this._notificationService.deleteNotification(id);
				this._mcpErrors.delete(id);
			}
		}
	}

	private _update(state: SessionState | Error | undefined, force = false): void {
		this._updateMcpErrors(state);
		this._updateCertificate(state);
		if (this._dismissedSessions.has(this._sessionResource) || this._repairPhase) {
			return;
		}
		const diagnostics = state && !(state instanceof Error) ? readAgentSandboxDiagnostics(state) : undefined;
		const reported = diagnostics ? distinct(diagnostics) : undefined;
		const reasons = reported && !(this._repairedReasons && equals(reported, this._repairedReasons)) ? reported : undefined;
		const localNetworkMessage = !reasons && state && !(state instanceof Error) && readAgentSandboxLocalNetworkRequired(state)
			? this._getLocalNetworkMessage(state)
			: undefined;
		const { required, canDisable } = this._readSandboxControl(state);
		const canRepair = !!reasons && !this._repairing && this._isRepairAvailable();
		if (!force && equals(this._reasons ?? [], reasons ?? []) && this._canDisable === canDisable && this._canRepair === canRepair && this._required === required && this._localNetworkMessage === localNetworkMessage?.value) {
			return;
		}
		this._reasons = reasons;
		this._canDisable = canDisable;
		this._canRepair = canRepair;
		this._required = required;
		this._localNetworkMessage = localNetworkMessage?.value;
		if (!reasons && !localNetworkMessage) {
			this._notificationService.deleteNotification(this._id);
			return;
		}
		const actions: IChatInputNotificationAction[] = [];
		if (reasons) {
			if (canRepair) {
				actions.push({
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.repairSandbox', "Repair"),
					tooltip: localize('agentHost.repairSandboxDetail', "Install the missing sandbox dependencies in a terminal, then check that sandboxing works. You may be asked for your password."),
					commandId: this._repairCommandId,
					primary: true,
					filled: true,
					keepOpen: true,
				});
			}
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
					tooltip: localize('agentHost.disableSandboxingDetail', "Disable sandboxing for this session and in settings. Commands and tools may run without sandbox restrictions. Organization policy still applies."),
					commandId: this._disableCommandId,
					primary: false,
					filled: true,
					keepOpen: true,
				});
			}
		}
		const requiredButUnavailable = reasons !== undefined && required;
		const repairHost = canRepair ? this._connectionsService.resolveSessionResource(this._sessionResource)?.connection : undefined;
		const repairHostName = repairHost && !this._isLocalCertificateHost(repairHost) ? this._getHostName(repairHost) : undefined;
		this._notificationService.setNotification({
			id: this._id,
			severity: localNetworkMessage ? ChatInputNotificationSeverity.Info : ChatInputNotificationSeverity.Warning,
			message: localNetworkMessage ?? (requiredButUnavailable
				? localize('agentHost.sandboxRequiredUnavailable', "Sandboxing is required by your organization but isn't available on this machine")
				: canRepair
					? repairHostName
						? localize('agentHost.sandboxMissingDependenciesRemote', "Sandboxing isn't set up on {0}", repairHostName)
						: localize('agentHost.sandboxMissingDependencies', "Sandboxing isn't set up on this machine")
					: localize('agentHost.sandboxMayNotWorkAsExpected', "Sandboxing might not work as expected")),
			description: requiredButUnavailable
				? localize('agentHost.sandboxRequiredUnavailableDetail', "Terminal commands can't run until this machine meets the sandbox requirements or your admin changes the policy. {0}", reasons[0])
				: canRepair
					? localize('agentHost.sandboxRepairDetail', "Terminal commands can't run in the sandbox until this is fixed. Repair checks what's missing and shows you each change before it makes it.")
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

	/**
	 * Repair is offered, when enabled, for any agent host that serves the sandbox requirement
	 * methods, in a window that can show the terminal Repair runs in. The host's runtime decides
	 * what is missing on its own machine, so this does not check the operating system.
	 * The setting is hidden, so its registered default never applies: unset means enabled.
	 */
	private _isRepairAvailable(): boolean {
		if (!this._repairCommands || this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxRepairEnabled) === false) {
			return false;
		}
		const connection = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
		return !!connection?.checkSandboxRequirements && !!connection.verifySandboxRequirements
			&& connection.sandboxRequirementsSupported?.get() === true;
	}

	/** The session's primary working directory, mapped from the host's space into this window's. */
	private _sessionWorkingDirectory(connection: IAgentConnection): URI | undefined {
		const state = this._subscription.value;
		const primary = state && !(state instanceof Error) ? state.workingDirectories?.[0] : undefined;
		return primary ? connection.resourceUris.fromAgentHost(URI.parse(primary)) : undefined;
	}

	/**
	 * Checks the runtime's sandbox dependencies on the session's agent host. When packages
	 * are missing or the host needs a change the runtime has a command for, the notification
	 * lists them and their commands, and nothing runs until the user agrees.
	 */
	private async _repairSandbox(): Promise<void> {
		const host = this._connectionsService.resolveSessionResource(this._sessionResource)?.connection;
		if (this._repairing || !host?.checkSandboxRequirements || !host.verifySandboxRequirements) {
			return;
		}
		this._repairing = true;
		this._setRepairPhase({ kind: 'checking' });
		try {
			const report = await host.checkSandboxRequirements(COPILOT_CLI_AGENT_PROVIDER_ID);
			if (this._store.isDisposed) {
				return;
			}
			if (report.blockedReason) {
				this._setRepairPhase({ kind: 'failed', detail: report.blockedReason });
				return;
			}
			await this._reviewOrFinish(host, report, new Set());
		} catch (error) {
			this._setRepairPhase({ kind: 'failed', detail: getErrorMessage(error) });
		} finally {
			this._repairing = false;
		}
	}

	/**
	 * Asks before running anything: first the packages and the host changes that do not
	 * lower security, then, once those are done, each change that does. A change that
	 * already ran is never offered again, so one that did not take effect is reported.
	 */
	private async _reviewOrFinish(host: IAgentConnection, report: IAgentSandboxRequirementsReport, ran: ReadonlySet<string>): Promise<void> {
		const hostName = this._isLocalCertificateHost(host) ? undefined : this._getHostName(host);
		const fixes = hostFixes(report, false).filter(fix => !ran.has(fix.id));
		if (report.install || fixes.length) {
			this._setRepairPhase({ kind: 'review', host, install: report.install, fixes, hostName });
			return;
		}
		const securityFixes = hostFixes(report, true).filter(fix => !ran.has(fix.id));
		if (securityFixes.length) {
			this._setRepairPhase({ kind: 'reviewSecurity', host, fixes: securityFixes, hostName });
			return;
		}
		await this._finishRepair(host, report);
	}

	/**
	 * Runs the reviewed commands, one after another in one terminal on the session's agent
	 * host, then checks again. The runtime builds every command from its own tables; the
	 * only prompt is the one `sudo` shows in the terminal.
	 */
	private async _runReviewedFixes(): Promise<void> {
		const phase = this._repairPhase;
		const repairCommands = this._repairCommands;
		if (this._repairing || !repairCommands || (phase?.kind !== 'review' && phase?.kind !== 'reviewSecurity') || !phase.host.checkSandboxRequirements) {
			return;
		}
		const { host, fixes } = phase;
		const install = phase.kind === 'review' ? phase.install : undefined;
		const commands: { readonly argv: readonly string[]; readonly fix?: IRepairHostFix }[] = [
			...(install ? [{ argv: install.argv }] : []),
			...fixes.map(fix => ({ argv: fix.argv, fix })),
		];
		const ran = new Set<string>();
		this._repairing = true;
		this._setRepairPhase({ kind: 'installing', packages: install?.packages ?? [], changes: fixes.map(fix => fix.label) });
		try {
			for (const command of commands) {
				const installWait = this._installWait = new CancellationTokenSource(this._repairLifetime.token);
				let exitCode: number | undefined;
				try {
					// The Agents window shows only the session's terminals: one started in its folder is the session's.
					({ exitCode } = await repairCommands.run(host, command.argv, this._sessionWorkingDirectory(host), installWait.token));
				} finally {
					if (this._installWait === installWait) {
						this._installWait = undefined;
					}
					installWait.dispose();
				}
				// Disposal also cancels the wait above: type nothing more into the terminal.
				if (this._store.isDisposed) {
					return;
				}
				if (command.fix) {
					ran.add(command.fix.id);
				}
				if (exitCode !== undefined && exitCode !== 0) {
					this._setRepairPhase({
						kind: 'failed',
						detail: command.fix
							? localize('agentHost.repairSandbox.fixExited', "The command for {0} exited with code {1}. Check the terminal for details.", command.fix.label, exitCode)
							: localize('agentHost.repairSandbox.installExited', "The install command exited with code {0}. Check the terminal for details.", exitCode),
					});
					return;
				}
				// An unknown exit code (a host terminal without shell integration, a closed
				// terminal, or Check Again) means the command may still be running, so the
				// next one must not be typed into it; checking again settles what is left,
				// and a later attempt opens a fresh terminal.
				if (exitCode === undefined) {
					repairCommands.releaseTerminal();
					break;
				}
			}
			this._setRepairPhase({ kind: 'checking' });
			const report = await host.checkSandboxRequirements!(COPILOT_CLI_AGENT_PROVIDER_ID);
			if (this._store.isDisposed) {
				return;
			}
			if (report.install && install) {
				this._setRepairPhase({ kind: 'failed', detail: localize('agentHost.repairSandbox.stillMissing', "These packages are still missing: {0}. Check the terminal for details.", report.install.packages.join(', ')) });
				return;
			}
			await this._reviewOrFinish(host, report, ran);
		} catch (error) {
			this._setRepairPhase({ kind: 'failed', detail: getErrorMessage(error) });
		} finally {
			this._repairing = false;
		}
	}

	/** Verifies a host whose packages are installed and offers to restart it. */
	private async _finishRepair(host: IAgentConnection, report: IAgentSandboxRequirementsReport): Promise<void> {
		const manual = report.requirements.filter(requirement => requirement.fix === 'manual' && requirement.status !== 'ok');
		if (manual.length) {
			this._setRepairPhase({
				kind: 'failed',
				message: localize('agentHost.repairSandbox.manual', "Some sandbox requirements need a manual change on the agent host's machine"),
				detail: manual.map(requirement => requirement.detail ? `${requirement.label}: ${requirement.detail}` : requirement.label).join(' '),
			});
			return;
		}
		this._setRepairPhase({ kind: 'verifying' });
		const verification = await host.verifySandboxRequirements!(COPILOT_CLI_AGENT_PROVIDER_ID);
		if (this._store.isDisposed) {
			return;
		}
		if (!verification.passed) {
			this._setRepairPhase({
				kind: 'failed',
				detail: verification.checks.find(check => !check.passed)?.detail ?? localize('agentHost.repairSandbox.stillUnavailable', "Sandboxing still does not start."),
			});
			return;
		}
		// Always restart, even when the verification reports that no restart is required: the sandbox
		// caches its host support for the whole session, so the repair takes effect only after a restart.
		const isLocal = this._isLocalCertificateHost(host);
		const hostName = isLocal ? undefined : this._getHostName(host);
		const restart = isLocal
			? () => this._agentHostService.restartAgentHost()
			: host.requestAgentHostRestart && host.agentHostRestartSupported?.get()
				? () => host.requestAgentHostRestart!()
				: undefined;
		this._setRepairPhase({ kind: 'installed', host, isLocal, hostName, restart });
	}

	private _getHostName(host: IAgentConnection): string | undefined {
		return this._connectionsService.connections.find(entry => entry.connection === host)?.name
			?? this._environmentService.remoteAuthority
			?? this._connectionsService.resolveSessionResource(this._sessionResource)?.connectionAuthority;
	}

	private async _restartAfterRepair(): Promise<void> {
		const phase = this._repairPhase;
		if (phase?.kind !== 'installed' || !phase.restart) {
			return;
		}
		this._setRepairPhase({ kind: 'restarting', isLocal: phase.isLocal, hostName: phase.hostName });
		try {
			// A restarted host answers a new handshake, which replaces the connection's initialize result.
			const before = phase.host.initializeResult.get();
			await phase.restart();
			if (this._store.isDisposed) {
				return;
			}
			const cts = new CancellationTokenSource(this._repairLifetime.token);
			try {
				const restarted = waitForState(phase.host.initializeResult, result => !!result && result !== before, undefined, cts.token).catch(() => undefined);
				const result = await raceTimeout(restarted, AGENT_HOST_RESTART_TIMEOUT_MS);
				if (this._store.isDisposed) {
					return;
				}
				if (result === undefined) {
					this._setRepairPhase({ kind: 'failed', detail: localize('agentHost.repairSandbox.restartTimedOut', "The agent host did not restart within two minutes.") });
					return;
				}
			} finally {
				cts.dispose(true);
			}
			// The dependencies are installed, so the warning that asked for them is settled.
			this._repairedReasons = this._reasons;
			this._clearRepairPhase();
		} catch (error) {
			this._setRepairPhase({ kind: 'failed', detail: getErrorMessage(error) });
		}
	}

	private _setRepairPhase(phase: RepairPhase): void {
		// An outstanding repair step can finish after disposal, whose commands are unregistered.
		if (this._store.isDisposed) {
			return;
		}
		this._repairPhase = phase;
		const progress = phase.kind === 'checking' || phase.kind === 'installing' || phase.kind === 'verifying' || phase.kind === 'restarting';
		let message: string;
		let description: string | MarkdownString | undefined;
		const actions: IChatInputNotificationAction[] = [];
		switch (phase.kind) {
			case 'checking':
				message = localize('agentHost.repairSandbox.checking', "Checking sandbox dependencies");
				break;
			case 'review': {
				const { install, fixes } = phase;
				const changes = fixes.map(fix => fix.label).join(', ');
				message = install && fixes.length
					? localize('agentHost.repairSandbox.reviewBoth', "Sandboxing needs these packages: {0}, and these host changes: {1}", install.packages.join(', '), changes)
					: install
						? localize('agentHost.repairSandbox.review', "Sandboxing needs these packages: {0}", install.packages.join(', '))
						: localize('agentHost.repairSandbox.reviewChanges', "Sandboxing needs these host changes: {0}", changes);
				const commands = [...(install ? [install.argv] : []), ...fixes.map(fix => fix.argv)];
				const button = install
					? localize('agentHost.repairSandbox.install', "Install")
					: localize('agentHost.repairSandbox.apply', "Apply");
				description = new MarkdownString(commands.length === 1
					? phase.hostName
						? localize('agentHost.repairSandbox.reviewRemoteDetail', "{0} runs this command in a terminal on {1}. Enter your password there if asked.", button, phase.hostName)
						: localize('agentHost.repairSandbox.reviewLocalDetail', "{0} runs this command in a terminal on this machine. Enter your password there if asked.", button)
					: phase.hostName
						? localize('agentHost.repairSandbox.reviewRemoteDetailMany', "{0} runs these commands in a terminal on {1}. Enter your password there if asked.", button, phase.hostName)
						: localize('agentHost.repairSandbox.reviewLocalDetailMany', "{0} runs these commands in a terminal on this machine. Enter your password there if asked.", button))
					.appendCodeblock('sh', commands.map(formatCommand).join('\n'));
				actions.push({
					kind: ChatInputNotificationActionKind.Command,
					label: button,
					commandId: this._installDependenciesCommandId,
					primary: true,
					filled: true,
					keepOpen: true,
				}, {
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.repairSandbox.cancel', "Cancel"),
					commandId: this._cancelRepairCommandId,
					primary: false,
					filled: true,
					keepOpen: true,
				});
				break;
			}
			case 'reviewSecurity': {
				message = localize('agentHost.repairSandbox.reviewSecurity', "Sandboxing needs a security setting changed: {0}", phase.fixes.map(fix => fix.label).join(', '));
				const markdown = new MarkdownString();
				for (const fix of phase.fixes) {
					if (fix.detail) {
						markdown.appendMarkdown(escapeUntrustedMarkdown(fix.detail)).appendMarkdown('\n\n');
					}
				}
				description = markdown
					.appendMarkdown(phase.hostName
						? localize('agentHost.repairSandbox.reviewSecurityRemoteDetail', "This lowers a security setting for every program on {0}. Change Setting runs this in a terminal there. Enter your password there if asked.", phase.hostName)
						: localize('agentHost.repairSandbox.reviewSecurityLocalDetail', "This lowers a security setting for every program on this machine. Change Setting runs this in a terminal. Enter your password there if asked."))
					.appendCodeblock('sh', phase.fixes.map(fix => formatCommand(fix.argv)).join('\n'));
				actions.push({
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.repairSandbox.changeSetting', "Change Setting"),
					commandId: this._installDependenciesCommandId,
					primary: true,
					filled: true,
					keepOpen: true,
				}, {
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.repairSandbox.cancel', "Cancel"),
					commandId: this._cancelRepairCommandId,
					primary: false,
					filled: true,
					keepOpen: true,
				});
				break;
			}
			case 'installing':
				message = phase.packages.length
					? localize('agentHost.repairSandbox.installingPackages', "Installing {0}", phase.packages.join(', '))
					: localize('agentHost.repairSandbox.applyingChanges', "Applying host changes: {0}", phase.changes.join(', '));
				description = localize('agentHost.repairSandbox.installingDetail', "The install runs in a terminal. Enter your password there if asked, and select Check Again if the install finishes but this does not update.");
				actions.push({
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.repairSandbox.checkAgain', "Check Again"),
					commandId: this._checkInstallCommandId,
					primary: false,
					filled: true,
					keepOpen: true,
				});
				break;
			case 'verifying':
				message = localize('agentHost.repairSandbox.verifying', "Checking that sandboxing works");
				break;
			case 'installed':
				if (phase.restart) {
					message = phase.isLocal
						? localize('agentHost.repairSandbox.restartLocalConfirm', "All the dependencies are installed. Restart the local agent host to put the changes into effect.")
						: localize('agentHost.repairSandbox.restartRemoteConfirm', "All the dependencies are installed. Restart the remote agent host {0} to put the changes into effect.", phase.hostName);
					description = phase.isLocal
						? localize('agentHost.repairSandbox.restartLocalDetail', "Restarting stops the chats running in this window.")
						: localize('agentHost.repairSandbox.restartRemoteDetail', "Restarting stops the chats running on {0}.", phase.hostName);
					actions.push({
						kind: ChatInputNotificationActionKind.Command,
						label: phase.isLocal
							? localize('agentHost.repairSandbox.restartLocalButton', "Restart Local Agent Host")
							: localize('agentHost.repairSandbox.restartRemoteButton', "Restart Remote Agent Host"),
						commandId: this._restartCommandId,
						primary: true,
						filled: true,
						keepOpen: true,
					});
				} else {
					message = localize('agentHost.repairSandbox.installed', "All the dependencies are installed now");
					description = localize('agentHost.repairSandbox.restartManually', "Restart the agent host on {0} to use them, then reconnect.", phase.hostName);
				}
				break;
			case 'restarting':
				message = phase.isLocal
					? localize('agentHost.repairSandbox.restartingLocal', "Restarting the local agent host")
					: localize('agentHost.repairSandbox.restartingRemote', "Restarting the remote agent host {0}", phase.hostName);
				break;
			case 'failed':
				message = phase.message ?? localize('agentHost.repairSandbox.failed', "Could not repair sandboxing");
				description = phase.detail;
				actions.push({
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.repairSandbox.retry', "Try Again"),
					commandId: this._repairCommandId,
					primary: true,
					filled: true,
					keepOpen: true,
				}, {
					kind: ChatInputNotificationActionKind.Command,
					label: localize('agentHost.sandboxTroubleshooting', "Troubleshooting Guide"),
					commandId: 'vscode.open',
					commandArgs: ['https://aka.ms/vscode-sandboxing-troubleshoot'],
					primary: false,
					filled: true,
					keepOpen: true,
				});
				break;
		}
		this._notificationService.setNotification({
			id: this._id,
			severity: phase.kind === 'failed' ? ChatInputNotificationSeverity.Error : ChatInputNotificationSeverity.Info,
			message,
			description,
			actions,
			progress: progress ? {} : undefined,
			busy: progress,
			announcementKey: phase.kind,
			dismissible: !progress,
			onDismiss: () => {
				this._repairPhase = undefined;
				this._dismissedSessions.add(this._sessionResource);
				this._notificationService.deleteNotification(this._id);
			},
			autoDismissOnMessage: false,
			sessionResources: [this._sessionResource],
		}, { inPlace: true });
	}

	/** Returns the notification to what the session state reports. */
	private _clearRepairPhase(): void {
		if (this._store.isDisposed) {
			return;
		}
		this._repairPhase = undefined;
		this._update(this._subscription.value, true);
	}

	override dispose(): void {
		this._updateMcpErrors(undefined);
		this._notificationService.deleteNotification(this._certificateId);
		this._notificationService.deleteNotification(this._id);
		super.dispose();
	}
}
