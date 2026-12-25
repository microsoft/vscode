/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { getConnectionDiagnosticError, IConnectionDiagnosticError } from '../../../../platform/agentHost/common/connectionDiagnostics.js';
import { ConnectionTelemetryErrorClassification, getConnectionTelemetryError, IConnectionTelemetryError, toConnectionTelemetryError } from '../../../../platform/agentHost/common/connectionTelemetry.js';
import { AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, GitHubEnvironmentSharingError, GitHubEnvironmentSharingFailureReason, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService, isGitHubEnvironmentBackend } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { isGitHubEnvironmentsHostPolicyDenied, type GitHubEnvironmentsHostPolicyState } from '../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { FileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { parseMissionControlErrorCode } from '../../../../platform/github/common/missionControl/missionControlError.js';
import { INotificationService, NotificationMessage } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ActiveTunnelMode, CONFIGURATION_KEY_HOST_NAME, INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { promptToRenameRemoteTunnel, validateRemoteTunnelName } from '../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';

export const TUNNEL_ACCESS_DOCS_URL = 'https://aka.ms/vscode-agent-tunnel-access';

export interface IRemoteTunnelAccessState {
	readonly isSharing: boolean;
	readonly isConnecting: boolean;
	readonly tunnelName: string | undefined;
}

export function getRemoteTunnelAccessState(mode: TunnelMode, status: TunnelStatus): IRemoteTunnelAccessState {
	return {
		isSharing: status.type === 'connected',
		isConnecting: status.type === 'connecting' || (mode.active && status.type === 'uninitialized'),
		tunnelName: status.type === 'connected' ? status.info.tunnelName : undefined,
	};
}

/** How this computer is shared for remote connections. */
export type RemoteConnectionsMethod = 'off' | 'devTunnel' | 'githubEnvironment';

function validateSharingName(method: Exclude<RemoteConnectionsMethod, 'off'>, name: string): string | undefined {
	if (!name.trim()) {
		return localize('remoteConnections.nameRequired', "Enter a sharing name.");
	}
	if (/[\r\n\x00-\x1f\x7f]/.test(name)) {
		return localize('remoteConnections.invalidName', "Enter a sharing name without control characters.");
	}
	return method === 'devTunnel' ? validateRemoteTunnelName(name) : undefined;
}

/** Shows the Remote Connections menu's methods as single lines, with their explanations on hover. */
export const RemoteConnectionsCompactMenuSettingId = 'chat.remoteConnections.compactMenu';

/** Shows how many other devices are connected on the Remote Connections button while this computer is shared. */
export const RemoteConnectionsShowConnectedDevicesSettingId = 'chat.remoteConnections.showConnectedDevices';

/** Offers Dev Tunnel as a connection method next to GitHub Environment, otherwise sharing is a switch, see {@link RemoteConnectionsSharing.usesSharingSwitch}. */
export const RemoteConnectionsOfferDevTunnelSettingId = 'chat.remoteConnections.offerDevTunnel';

/** Whether GitHub Environments can be chosen, is shown disabled by organization policy or because the account has no GitHub Copilot plan, or is not offered. */
export type GitHubEnvironmentsAvailability = 'enabled' | 'policyDisabled' | 'copilotRequired' | 'unavailable';

/** Where the connection method is chosen: the Agents window title bar, the chat input, the Remote Environments editor, or to continue a session on the web or in GitHub Mobile. */
export type RemoteConnectionsSource = 'titleBar' | 'chatInput' | 'remotesEditor' | 'continueOn';

/**
 * Why a choice did not change sharing as requested: `canceled` when sign-in was canceled, the failed step
 * (`settingsUpdate`, `stopDevTunnel`, `devTunnel`), why GitHub environment sharing could not be enabled, or `unknown`.
 */
export type RemoteConnectionsFailureReason = GitHubEnvironmentSharingFailureReason | 'canceled' | 'settingsUpdate' | 'stopDevTunnel' | 'devTunnel' | 'unknown';

/** Describes a reported failure with structured error metadata only, never with error messages. */
export interface IRemoteConnectionsToggleFailure extends IConnectionTelemetryError {
	readonly failureReason: RemoteConnectionsFailureReason;
	readonly fileErrorCode?: FileSystemProviderErrorCode;
	/** An allowlisted error code that GitHub's Mission Control API reported, or `other`. */
	readonly missionControlErrorCode?: string;
}

/** The outcome of toggling sharing: `canceled` when sign-in was canceled, a failure when an error was reported, otherwise `completed`. */
export type RemoteConnectionsToggleResult = 'completed' | 'canceled' | IRemoteConnectionsToggleFailure;

export function getRemoteConnectionsToggleFailure(error: unknown, fallbackReason: RemoteConnectionsFailureReason): IRemoteConnectionsToggleFailure {
	if (error instanceof GitHubEnvironmentSharingError) {
		return {
			failureReason: error.reason,
			...getConnectionTelemetryError(error.diagnostic),
			...getMissionControlErrorCode(error.diagnostic),
			...(error.fileErrorCode === undefined ? {} : { fileErrorCode: error.fileErrorCode }),
		};
	}
	const diagnostic = getConnectionDiagnosticError(error);
	return { failureReason: fallbackReason, ...getConnectionTelemetryError(diagnostic), ...getMissionControlErrorCode(diagnostic) };
}

const remoteConnectionsFailureReasons: Record<RemoteConnectionsFailureReason, true> = {
	unavailable: true, nonGitHubAccount: true, accountUnavailable: true, signInRequired: true, multipleAccounts: true, accountMismatch: true, signInFailed: true,
	fileSystemRoot: true, projectFolder: true, ownerMismatch: true, policyDisabled: true, copilotRequired: true, connection: true, canceled: true, settingsUpdate: true, stopDevTunnel: true, devTunnel: true, unknown: true,
};
const fileSystemProviderErrorCodes = new Set<unknown>(Object.values(FileSystemProviderErrorCode));
/** Mission Control error codes reported as they are, others are reported as `other`. */
const missionControlErrorCodes = new Set<unknown>([
	'forbidden', 'resource_access_denied', 'actor_blocked', 'issuance_denied', 'environment_provisioning_forbidden', 'environment_connection_forbidden',
	'unauthenticated', 'authentication_required', 'token_required',
	'not_found', 'session_not_found', 'task_not_found', 'environment_not_found',
	'feature_disabled', 'rate_limit_exceeded', 'bad_request', 'validation_failed', 'invalid_request', 'session_id_conflict', 'internal_error', 'service_unavailable',
	'other',
]);

function isRemoteConnectionsFailureReason(value: unknown): value is RemoteConnectionsFailureReason {
	return typeof value === 'string' && Object.hasOwn(remoteConnectionsFailureReasons, value);
}

function isFileSystemProviderErrorCode(value: unknown): value is FileSystemProviderErrorCode {
	return fileSystemProviderErrorCodes.has(value);
}

function toMissionControlErrorCode(value: unknown): string | undefined {
	return typeof value !== 'string' ? undefined : missionControlErrorCodes.has(value) ? value : 'other';
}

/** Reads the first Mission Control error code in the bounded cause chain, skipping protocol, Node.js and categorized codes. */
function getMissionControlErrorCode(error: IConnectionDiagnosticError | undefined): Pick<IRemoteConnectionsToggleFailure, 'missionControlErrorCode'> {
	for (let current = error, depth = 0; current && depth < 3; current = current.cause, depth++) {
		const missionControlErrorCode = toMissionControlErrorCode(parseMissionControlErrorCode(current.code));
		if (missionControlErrorCode) {
			return { missionControlErrorCode };
		}
	}
	return {};
}

/** Copies only allowlisted values from a failed toggle result, so telemetry never receives anything else the command returned. */
function toRemoteConnectionsToggleFailure(result: unknown): IRemoteConnectionsToggleFailure | undefined {
	if (typeof result !== 'object' || result === null) {
		return undefined;
	}
	const failure: { readonly failureReason?: unknown; readonly fileErrorCode?: unknown; readonly missionControlErrorCode?: unknown; readonly errorCategory?: unknown; readonly errorCode?: unknown; readonly statusCode?: unknown } = result;
	if (failure.failureReason === undefined) {
		return undefined;
	}
	const missionControlErrorCode = toMissionControlErrorCode(failure.missionControlErrorCode);
	return {
		failureReason: isRemoteConnectionsFailureReason(failure.failureReason) ? failure.failureReason : 'unknown',
		...toConnectionTelemetryError(failure),
		...(isFileSystemProviderErrorCode(failure.fileErrorCode) ? { fileErrorCode: failure.fileErrorCode } : {}),
		...(missionControlErrorCode ? { missionControlErrorCode } : {}),
	};
}

type RemoteConnectionsSelectionResult = 'applied' | 'unchanged' | 'disabled' | 'failed';

interface IRemoteConnectionsSelectionOutcome {
	readonly result: RemoteConnectionsSelectionResult;
	readonly failure?: IRemoteConnectionsToggleFailure;
	/** Local feedback only; telemetry uses the allowlisted failure metadata. */
	readonly errorMessage?: string;
	/** The connection method whose step produced the outcome, so its log explains a failure. */
	readonly backend?: Exclude<RemoteConnectionsMethod, 'off'>;
}

export interface IRemoteConnectionsSelectionFeedback {
	readonly error?: string;
	readonly canceled?: boolean;
}

/**
 * A choice that didn't change sharing as requested. A window keeps it, also while its Remote Environments editor
 * is closed, until the next choice is applied or this choice takes effect later.
 */
export interface IRemoteConnectionsFailure {
	/** The method that was chosen. */
	readonly method: RemoteConnectionsMethod;
	/** The connection method whose step failed, so its log explains the failure. */
	readonly backend: Exclude<RemoteConnectionsMethod, 'off'>;
	readonly message: string;
	/** The method that was active when the failure was reported. */
	readonly activeMethod: RemoteConnectionsMethod;
	/** Whether the sharing service reported the failure in a notification. */
	readonly notified: boolean;
}

type RemoteConnectionsSelectMethodEvent = IConnectionTelemetryError & {
	source: RemoteConnectionsSource;
	method: RemoteConnectionsMethod;
	previousMethod: RemoteConnectionsMethod;
	activeMethod: RemoteConnectionsMethod;
	result: RemoteConnectionsSelectionResult;
	gitHubEnvironments: GitHubEnvironmentsAvailability;
	failureReason?: RemoteConnectionsFailureReason;
	fileErrorCode?: FileSystemProviderErrorCode;
	missionControlErrorCode?: string;
};

type RemoteConnectionsSelectMethodClassification = ConnectionTelemetryErrorClassification & {
	source: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the method was chosen: titleBar (Agents window), chatInput, remotesEditor (This Computer section), or continueOn (to continue a local session on the web or in GitHub Mobile).' };
	method: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chosen connection method: off, devTunnel, or githubEnvironment.' };
	previousMethod: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The connection method sharing or starting to share this computer before the choice, or off.' };
	activeMethod: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The connection method sharing or starting to share this computer after the choice was applied, or off, e.g. when sign-in was canceled or failed.' };
	result: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the choice was applied, already in effect, disabled by settings or policy, or failed, including a start that completed without sharing.' };
	gitHubEnvironments: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether GitHub Environments could be chosen when the method was chosen: enabled, policyDisabled, copilotRequired (the account has no GitHub Copilot plan), or unavailable.' };
	failureReason?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Allowlisted reason when the choice failed, e.g. signInRequired, fileSystemRoot, copilotRequired, connection, settingsUpdate, or unknown; canceled when sign-in was canceled. Never error text.' };
	fileErrorCode?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Allowlisted file system error code, e.g. NoPermissions or Unknown, when a file system root or project folder to share could not be read.' };
	missionControlErrorCode?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Allowlisted error code that GitHub reported when registering or connecting the GitHub environment failed, e.g. forbidden or feature_disabled, or other. Never error text.' };
	owner: 'chrmarti';
	comment: 'Tracks how users choose how this computer is shared for remote connections, whether sharing is on afterwards, and why choices failed, to compare the entry points.';
};

export function getOffDetail(): string {
	return localize('remoteConnections.off.detail', "Sharing through this app is off. Agent tasks keep running on this computer.");
}

export function getDevTunnelsDetail(): string {
	return localize('remoteConnections.devTunnel.detail', "Connect from Velocity or the browser-based Agents window.");
}

export function getGitHubEnvironmentsDetail(availability: GitHubEnvironmentsAvailability, hostPolicy?: GitHubEnvironmentsHostPolicyState): string {
	if (availability === 'policyDisabled') {
		return hostPolicy === 'requireSSOUnsatisfied'
			? localize('remoteConnections.githubEnvironment.requireSSOUnsatisfied', "Requires an account in an organization approved by your administrator to enable GitHub Environments.")
			: localize('remoteConnections.githubEnvironment.policyDisabled', "Disabled by your organization. Contact your administrator to enable GitHub Environments.");
	}
	if (availability === 'copilotRequired') {
		return localize('remoteConnections.githubEnvironment.copilotRequired', "Requires GitHub Copilot. Set up Copilot to enable GitHub Environments, or use Dev Tunnels.");
	}
	return localize('remoteConnections.githubEnvironment.detail', "Connect from Velocity, the browser-based Agents window, or supported Copilot clients. Make this computer discoverable through your GitHub account.");
}

/** Explains the switch that shares this computer, see {@link RemoteConnectionsSharing.usesSharingSwitch}, given the method that shares it or is being chosen. */
export function getSharingSwitchDetail(method: RemoteConnectionsMethod): string {
	return method === 'devTunnel'
		? localize('remoteConnections.switch.devTunnelDetail', "Shared through a Dev Tunnel. Turning this off stops it. Turning it on again shares as a GitHub environment.")
		: localize('remoteConnections.switch.githubEnvironmentDetail', "Share as a GitHub environment. Connect from Velocity, the browser-based Agents window, or supported Copilot clients.");
}

/** Sets up GitHub Copilot without revealing the Chat view, so GitHub Environments can be chosen where it is {@link GitHubEnvironmentsAvailability copilotRequired}. */
export async function setUpCopilot(commandService: ICommandService): Promise<void> {
	await commandService.executeCommand('workbench.action.chat.triggerSetup', undefined, { disableChatViewReveal: true });
}

export interface IRemoteConnectionsStateSource {
	readonly onDidChangeState: Event<void>;
	getState(): IRemoteTunnelAccessState;
	/** Whether the Dev Tunnel state is known. Until then, sharing through a Dev Tunnel reads as off. */
	readonly isDevTunnelStateLoaded: boolean;
}

/**
 * Tracks whether this application shares this computer through its configured connection method.
 */
export class RemoteConnectionsState extends Disposable implements IRemoteConnectionsStateSource {

	private readonly _onDidChangeState = this._register(new Emitter<void>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private _mode: TunnelMode = INACTIVE_TUNNEL_MODE;
	private _status: TunnelStatus = { type: 'uninitialized' };
	private _hasReceivedMode = false;
	private _hasReceivedStatus = false;
	private _hasLoaded = false;

	constructor(
		@IRemoteTunnelService private readonly _remoteTunnelService: IRemoteTunnelService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IMissionControlSharingService private readonly _missionControlSharingService: IMissionControlSharingService,
	) {
		super();

		this._register(autorun(reader => {
			this._missionControlSharingService.state.read(reader);
			this._onDidChangeState.fire();
		}));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AgentHostRemoteConnectionsSettingId)) {
				this._onDidChangeState.fire();
			}
		}));
		this._register(this._remoteTunnelService.onDidChangeTunnelStatus(status => {
			this._hasReceivedStatus = true;
			this._status = status;
			this._onDidChangeState.fire();
		}));
		this._register(this._remoteTunnelService.onDidChangeMode(mode => {
			this._hasReceivedMode = true;
			this._mode = mode;
			this._onDidChangeState.fire();
		}));
		void this._loadState();
	}

	get usesGitHubEnvironment(): boolean {
		return isGitHubEnvironmentBackend(this._configurationService.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId));
	}

	get isDevTunnelStateLoaded(): boolean {
		return this._hasLoaded || this._hasReceivedStatus;
	}

	getState(): IRemoteTunnelAccessState {
		if (this.usesGitHubEnvironment) {
			const state = this._missionControlSharingService.state.get();
			return { isSharing: state === 'enabled', isConnecting: state === 'connecting', tunnelName: undefined };
		}
		return getRemoteTunnelAccessState(this._mode, this._status);
	}

	private async _loadState(): Promise<void> {
		const [mode, status] = await Promise.all([
			this._remoteTunnelService.getMode(),
			this._remoteTunnelService.getTunnelStatus(),
		]);
		if (this._store.isDisposed) {
			return;
		}
		this._hasLoaded = true;
		if (!this._hasReceivedMode) {
			this._mode = mode;
		}
		if (!this._hasReceivedStatus) {
			this._status = status;
		}
		this._onDidChangeState.fire();
	}
}

/**
 * Applies the connection methods chosen in a window one at a time, so each choice acts on the state the
 * previous one left rather than a transitional one, and skips choices superseded while they waited, so
 * the last choice wins.
 */
class RemoteConnectionsSelections {

	private readonly _sequencer = new Sequencer();
	private _latest = 0;
	private _unresolved = 0;
	private readonly _pendingMethod = observableValue<RemoteConnectionsMethod | undefined>(this, undefined);
	/** The method chosen last while choices are being applied, otherwise `undefined`. */
	readonly pendingMethod: IObservable<RemoteConnectionsMethod | undefined> = this._pendingMethod;
	private readonly _failure = observableValue<IRemoteConnectionsFailure | undefined>(this, undefined);
	/** How the last applied choice failed, otherwise `undefined`. */
	readonly failure: IObservable<IRemoteConnectionsFailure | undefined> = this._failure;
	/**
	 * Whether withdrawing a GitHub Environment failed, which can leave it shared while it reads as off. Kept until a
	 * withdrawal succeeds, also when a later choice reports its own outcome.
	 */
	failedWithdrawal = false;

	/** @param apply Applies the choice and resolves to its failure, or to `canceled` when sign-in was canceled. */
	async select(method: RemoteConnectionsMethod, apply: () => Promise<IRemoteConnectionsFailure | 'canceled' | undefined>): Promise<IRemoteConnectionsSelectionFeedback | undefined> {
		const selection = ++this._latest;
		this._unresolved++;
		this._pendingMethod.set(method, undefined);
		try {
			return await this._sequencer.queue(async () => {
				if (selection !== this._latest) {
					return undefined;
				}
				this._failure.set(undefined, undefined);
				const result = await apply();
				// A later choice reports its own outcome.
				if (selection === this._latest) {
					this._failure.set(typeof result === 'object' ? result : undefined, undefined);
				}
				return result === 'canceled' ? { canceled: true } : result ? { error: result.message } : undefined;
			});
		} finally {
			if (--this._unresolved === 0) {
				this._pendingMethod.set(undefined, undefined);
			}
		}
	}

	/**
	 * Forgets the failure once its choice takes effect later, for example after choosing it in another window.
	 * A failed stop can already read as off when it is reported, so only a later change clears it.
	 */
	resolveFailure(activeMethod: RemoteConnectionsMethod): void {
		const failure = this._failure.get();
		if (failure && activeMethod === failure.method && activeMethod !== failure.activeMethod) {
			this._failure.set(undefined, undefined);
		}
	}
}

// Keyed by a window-scoped service, so the Remote Connections menus and the Remote Environments editor of a window share one.
const selectionsByWindow = new WeakMap<IRemoteTunnelService, RemoteConnectionsSelections>();

function getSelections(remoteTunnelService: IRemoteTunnelService): RemoteConnectionsSelections {
	let selections = selectionsByWindow.get(remoteTunnelService);
	if (!selections) {
		selections = new RemoteConnectionsSelections();
		selectionsByWindow.set(remoteTunnelService, selections);
	}
	return selections;
}

/**
 * Chooses how this computer is shared and names it for other clients. Shared by the
 * Remote Connections menu and the Remote Environments editor.
 */
export class RemoteConnectionsSharing extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	/** Fires when the sharing state, the connection method, its availability, or this computer's sharing names change. */
	readonly onDidChange = this._onDidChange.event;
	private _environmentName: string | undefined;
	private _tunnelName: string | undefined;
	private readonly _namesLoaded = { githubEnvironment: false, devTunnel: false };
	private readonly _nameRequests = { githubEnvironment: 0, devTunnel: 0 };
	private readonly _selections: RemoteConnectionsSelections;

	/**
	 * @param _toggle Toggles sharing with the configured connection method and resolves to its {@link RemoteConnectionsToggleResult}.
	 */
	constructor(
		private readonly _state: IRemoteConnectionsStateSource,
		private readonly _toggle: () => Promise<unknown>,
		private readonly _source: RemoteConnectionsSource,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IRemoteTunnelService private readonly _remoteTunnelService: IRemoteTunnelService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IMissionControlSharingService private readonly _missionControlSharingService: IMissionControlSharingService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@IMissionControlAvailabilityService private readonly _availabilityService: IMissionControlAvailabilityService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
	) {
		super();

		this._selections = getSelections(this._remoteTunnelService);
		this._register(autorun(reader => {
			this._selections.pendingMethod.read(reader);
			this._selections.failure.read(reader);
			this._onDidChange.fire();
		}));
		this._register(this._state.onDidChangeState(() => {
			this._selections.resolveFailure(this.activeMethod);
			this._onDidChange.fire();
		}));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(CONFIGURATION_KEY_HOST_NAME)) {
				void this._loadName('devTunnel');
			} else if (e.affectsConfiguration(AgentHostRemoteConnectionsSettingId) || e.affectsConfiguration(GitHubEnvironmentsEnabledSettingId) || e.affectsConfiguration(RemoteConnectionsOfferDevTunnelSettingId)) {
				this._onDidChange.fire();
			}
		}));
		this._register(autorun(reader => {
			this._availabilityService.hostPolicy.read(reader);
			this._chatEntitlementService.entitlementObs.read(reader);
			this._missionControlSharingService.nextToDevTunnel.read(reader);
			this._missionControlSharingService.state.read(reader);
			this._onDidChange.fire();
		}));
		this._register(autorun(reader => {
			this._missionControlSharingService.environmentName.read(reader);
			void this._loadName('githubEnvironment');
		}));
		void this._loadName('devTunnel');
	}

	get usesGitHubEnvironment(): boolean {
		return isGitHubEnvironmentBackend(this._configurationService.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId));
	}

	getState(): IRemoteTunnelAccessState {
		return this._state.getState();
	}

	/** The method that is sharing or starting to share this computer, or `off`. */
	get activeMethod(): RemoteConnectionsMethod {
		const state = this.getState();
		return !state.isSharing && !state.isConnecting ? 'off' : this.usesGitHubEnvironment ? 'githubEnvironment' : 'devTunnel';
	}

	/** Whether this computer is also shared as a GitHub environment next to the Dev Tunnel that shares it, e.g. for Continue on GitHub Mobile. */
	get sharesGitHubEnvironmentNextToDevTunnel(): boolean {
		return this.activeMethod === 'devTunnel' && this._missionControlSharingService.nextToDevTunnel.get() && this._missionControlSharingService.state.get() === 'enabled';
	}

	/** The method chosen last in this window while choices are being applied, so it can be shown instead of the transitional {@link activeMethod}. */
	get pendingMethod(): RemoteConnectionsMethod | undefined {
		return this._selections.pendingMethod.get();
	}

	/** How the last choice applied in this window failed, otherwise `undefined`. */
	get failure(): IRemoteConnectionsFailure | undefined {
		return this._selections.failure.get();
	}

	/** The name other clients see for this computer with the {@link nameMethod}. */
	get name(): string | undefined {
		return this.nameMethod === 'githubEnvironment' ? this._environmentName : this.getState().tunnelName ?? this._tunnelName;
	}

	get namesLoaded(): boolean {
		return this._namesLoaded[this.nameMethod];
	}

	/**
	 * The connection method this computer is shared or would be shared with: the configured one, or GitHub Environment when
	 * the {@link usesSharingSwitch sharing switch} shares it, unless a Dev Tunnel shares it or is being chosen.
	 */
	get nameMethod(): Exclude<RemoteConnectionsMethod, 'off'> {
		return this.usesGitHubEnvironment || this.usesSharingSwitch() && (this.pendingMethod ?? this.activeMethod) !== 'devTunnel' ? 'githubEnvironment' : 'devTunnel';
	}

	get gitHubEnvironmentsHostPolicy(): GitHubEnvironmentsHostPolicyState | undefined {
		return this._availabilityService.hostPolicy.get();
	}

	get gitHubEnvironmentsAvailability(): GitHubEnvironmentsAvailability {
		if (this._configurationService.inspect<boolean>(GitHubEnvironmentsEnabledSettingId).policyValue === false
			|| isGitHubEnvironmentsHostPolicyDenied(this.gitHubEnvironmentsHostPolicy)) {
			return 'policyDisabled';
		}
		if (this._configurationService.getValue<boolean>(GitHubEnvironmentsEnabledSettingId) !== true) {
			return 'unavailable';
		}
		// GitHub only registers environments for accounts with a Copilot plan. One that is already shared or being shared stays chosen.
		return this._chatEntitlementService.entitlement === ChatEntitlement.Available && this._missionControlSharingService.state.get() === 'disabled'
			? 'copilotRequired'
			: 'enabled';
	}

	/**
	 * Whether to show a switch that shares this computer as a GitHub environment instead of a choice of connection methods.
	 * Where GitHub Environments can be chosen, {@link RemoteConnectionsOfferDevTunnelSettingId} can leave Dev Tunnel out of
	 * the Agents window's Remote Connections menu and the Remote Environments editor, since Open in Editor shares a Dev Tunnel
	 * next to the GitHub environment when one is needed. A Dev Tunnel that shares this computer turns the switch on, and
	 * turning it off stops the Dev Tunnel. Surfaces that show the methods or the sharing name call
	 * {@link logOfferDevTunnelExperimentTrigger} as they do.
	 */
	usesSharingSwitch(): boolean {
		return this._mayUseSharingSwitch() && this._configurationService.getValue<boolean>(RemoteConnectionsOfferDevTunnelSettingId) === false;
	}

	/** Logs the experiment trigger if {@link usesSharingSwitch} depends on the experiment, to call as the methods or the sharing name are shown. */
	logOfferDevTunnelExperimentTrigger(): void {
		if (this._mayUseSharingSwitch()) {
			logUnconfiguredSettingExperimentTrigger(this._telemetryService, this._configurationService, RemoteConnectionsOfferDevTunnelSettingId);
		}
	}

	private _mayUseSharingSwitch(): boolean {
		return this._source !== 'chatInput' && this.gitHubEnvironmentsAvailability === 'enabled';
	}

	/**
	 * Applies choices in order, skipping superseded choices that haven't started. Choosing Off again retries a
	 * failed stop, even when sharing already reads as off.
	 */
	selectMethod(method: RemoteConnectionsMethod): Promise<IRemoteConnectionsSelectionFeedback | undefined> {
		return this._selections.select(method, () => this._applySelection(method));
	}

	private async _applySelection(method: RemoteConnectionsMethod): Promise<IRemoteConnectionsFailure | 'canceled' | undefined> {
		const previousMethod = await this._readActiveMethod();
		// Read once the choice is applied, because an earlier choice can change the connection method while this one waits.
		const backend = method !== 'off' ? method : this.usesGitHubEnvironment ? 'githubEnvironment' : 'devTunnel';
		const gitHubEnvironments = this.gitHubEnvironmentsAvailability;
		let outcome: IRemoteConnectionsSelectionOutcome;
		let errorMessage: string | undefined;
		try {
			outcome = await this._applyMethod(method, previousMethod !== 'off');
		} catch (error) {
			outcome = { result: 'failed', failure: getRemoteConnectionsToggleFailure(error, 'unknown') };
			this._notificationService.error(error);
			errorMessage = toErrorMessage(error);
		}
		const activeMethod = await this._readActiveMethod();
		// Starting can complete without sharing, e.g. when Dev Tunnel startup fails after reporting its own error.
		const notStarted = outcome.result === 'applied' && !outcome.failure && method !== 'off' && activeMethod !== method;
		if (notStarted) {
			outcome = {
				result: 'failed',
				failure: { failureReason: method === 'devTunnel' ? 'devTunnel' : 'unknown' },
				errorMessage: localize('remoteConnections.notStarted', "See the sharing log for details."),
				backend: outcome.backend,
			};
		}
		// Logged in every arm of the This Computer experiment, so sharing changes can be compared across them.
		this._telemetryService.publicLog2<RemoteConnectionsSelectMethodEvent, RemoteConnectionsSelectMethodClassification>('remoteConnections.selectMethod', {
			source: this._source,
			method,
			previousMethod,
			activeMethod,
			result: outcome.result,
			gitHubEnvironments,
			...outcome.failure,
		});
		if (outcome.failure?.failureReason === 'canceled') {
			return 'canceled';
		}
		const error = errorMessage ?? outcome.errorMessage ?? (outcome.result === 'failed' || outcome.result === 'disabled'
			? localize('remoteConnections.setupFailed', "Couldn't change sharing. Check your settings and try again.") : undefined);
		return error ? { method, backend: outcome.backend ?? backend, message: error, activeMethod, notified: !notStarted } : undefined;
	}

	/** Reads sharing services directly because the state source can lag or be replaced while a choice waits. */
	private async _readActiveMethod(): Promise<RemoteConnectionsMethod> {
		if (this.usesGitHubEnvironment) {
			return this._missionControlSharingService.state.get() === 'disabled' ? 'off' : 'githubEnvironment';
		}
		try {
			const [mode, status] = await Promise.all([
				this._remoteTunnelService.getMode(),
				this._remoteTunnelService.getTunnelStatus(),
			]);
			const state = getRemoteTunnelAccessState(mode, status);
			return state.isSharing || state.isConnecting ? 'devTunnel' : 'off';
		} catch {
			return this.activeMethod;
		}
	}

	private async _applyMethod(method: RemoteConnectionsMethod, enabled: boolean): Promise<IRemoteConnectionsSelectionOutcome> {
		const gitHubEnvironments = this.gitHubEnvironmentsAvailability;
		if (method === 'githubEnvironment' && gitHubEnvironments !== 'enabled') {
			this._notificationService.error(new Error(gitHubEnvironments === 'copilotRequired'
				? localize('remoteConnections.githubEnvironment.copilotRequiredError', "Sharing through GitHub Environments requires GitHub Copilot. Set up Copilot or use a Dev Tunnel.")
				: localize('remoteConnections.githubEnvironment.disabled', "Sharing through GitHub Environments is disabled by your settings or your organization.")));
			return { result: 'disabled' };
		}
		if (method === 'off') {
			// A GitHub Environment reads as off before it is withdrawn, so choosing Off retries a failed withdrawal until one succeeds.
			// One shared next to the Dev Tunnel turns off with it.
			const withdraw = this._selections.failedWithdrawal || !this.usesGitHubEnvironment && this._missionControlSharingService.nextToDevTunnel.get();
			if (enabled) {
				const usesGitHubEnvironment = this.usesGitHubEnvironment;
				const stop = await this._toggleSharing();
				if (usesGitHubEnvironment) {
					// Toggling a GitHub Environment off withdraws it.
					this._selections.failedWithdrawal = stop.result === 'failed';
					return stop.result === 'failed' ? stop : await this._stopSecondaryTunnel() ?? stop;
				}
				if (stop.result === 'failed' || !withdraw) {
					return stop;
				}
			} else if (!withdraw) {
				// A Dev Tunnel shared next to the GitHub environment can outlive it, e.g. when it was withdrawn for policy.
				return await this._stopSecondaryTunnel() ?? { result: 'unchanged' };
			}
			const withdrawal = await this._withdrawGitHubEnvironment();
			return withdrawal.result === 'failed' ? withdrawal : await this._stopSecondaryTunnel() ?? withdrawal;
		}
		const switching = this.usesGitHubEnvironment !== isGitHubEnvironmentBackend(method);
		// A Dev Tunnel shared next to the GitHub environment keeps running and becomes the method, only the GitHub environment turns off.
		const secondaryTunnel = switching && method === 'devTunnel' ? await this._getSecondaryTunnelMode() : undefined;
		if (switching) {
			try {
				await this._configurationService.updateValue(AgentHostRemoteConnectionsSettingId, method, ConfigurationTarget.USER);
			} catch (error) {
				return this._fail(error, 'settingsUpdate');
			}
		} else if (enabled) {
			return { result: 'unchanged' };
		}
		if (secondaryTunnel) {
			try {
				// Changes only a tunnel still shared next to the GitHub environment, so it can't undo a later Off.
				await this._remoteTunnelService.promoteSecondaryTunnel();
			} catch (error) {
				return this._fail(error, 'devTunnel', 'devTunnel');
			}
			return { result: 'applied', backend: 'devTunnel' };
		}
		if (switching && isGitHubEnvironmentBackend(method) && this._missionControlSharingService.enabled.get()) {
			// A GitHub environment shared next to the Dev Tunnel stays shared as the method changes, only the tunnel stops.
			try {
				await this._remoteTunnelService.stopTunnel();
			} catch (error) {
				return this._fail(error, 'stopDevTunnel', 'devTunnel');
			}
			return { result: 'applied', backend: 'githubEnvironment' };
		}
		// Sharing a GitHub Environment also stops a Dev Tunnel that failed to stop before, e.g. when the choice is tried again.
		if (switching || isGitHubEnvironmentBackend(method)) {
			try {
				await this._remoteTunnelService.stopTunnel();
			} catch (error) {
				return this._fail(error, 'stopDevTunnel', 'devTunnel');
			}
		}
		return this._toggleSharing();
	}

	private async _toggleSharing(): Promise<IRemoteConnectionsSelectionOutcome> {
		const backend = this.usesGitHubEnvironment ? 'githubEnvironment' : 'devTunnel';
		let toggleResult: unknown;
		try {
			toggleResult = await this._toggle();
		} catch (error) {
			return this._fail(error, backend === 'githubEnvironment' ? 'unknown' : 'devTunnel', backend);
		}
		if (toggleResult === 'canceled') {
			return { result: 'applied', failure: { failureReason: 'canceled' }, backend };
		}
		const failure = toRemoteConnectionsToggleFailure(toggleResult);
		// Sharing a GitHub Environment first stops a Dev Tunnel, whose log explains why that failed.
		return failure ? { result: 'failed', failure, backend: failure.failureReason === 'stopDevTunnel' ? 'devTunnel' : backend } : { result: 'applied', backend };
	}

	private async _withdrawGitHubEnvironment(): Promise<IRemoteConnectionsSelectionOutcome> {
		try {
			await this._missionControlSharingService.setEnabled(false);
		} catch (error) {
			this._selections.failedWithdrawal = true;
			return this._fail(error, 'unknown', 'githubEnvironment');
		}
		this._selections.failedWithdrawal = false;
		return { result: 'applied', backend: 'githubEnvironment' };
	}

	/** The mode of a Dev Tunnel shared next to this computer's GitHub environment, if there is one. */
	private async _getSecondaryTunnelMode(): Promise<ActiveTunnelMode | undefined> {
		try {
			const mode = await this._remoteTunnelService.getMode();
			return mode.active && mode.secondary ? mode : undefined;
		} catch {
			return undefined;
		}
	}

	/** Stops a Dev Tunnel shared next to this computer's GitHub environment, or resolves to `undefined` if there is none. */
	private async _stopSecondaryTunnel(): Promise<IRemoteConnectionsSelectionOutcome | undefined> {
		if (!await this._getSecondaryTunnelMode()) {
			return undefined;
		}
		try {
			await this._remoteTunnelService.stopTunnel();
		} catch (error) {
			return this._fail(error, 'stopDevTunnel', 'devTunnel');
		}
		return { result: 'applied', backend: 'devTunnel' };
	}

	private _fail(error: NotificationMessage, reason: RemoteConnectionsFailureReason, backend?: Exclude<RemoteConnectionsMethod, 'off'>): IRemoteConnectionsSelectionOutcome {
		this._notificationService.error(error);
		return { result: 'failed', failure: getRemoteConnectionsToggleFailure(error, reason), errorMessage: toErrorMessage(error), backend };
	}

	async rename(): Promise<void> {
		const method = this.nameMethod;
		const currentName = this.name;
		if (!currentName || this.getState().isConnecting) {
			return;
		}
		try {
			if (method === 'githubEnvironment') {
				const name = await this._quickInputService.input({
					title: localize('remoteConnections.rename', "Change Sharing Name"),
					prompt: localize('remoteConnections.renamePrompt', "Enter the name your other devices will see."),
					value: currentName,
					validateInput: async value => validateSharingName('githubEnvironment', value),
				});
				if (name !== undefined && name.trim() !== currentName && !this._store.isDisposed && this.nameMethod === 'githubEnvironment') {
					await this._missionControlSharingService.setEnvironmentName(name);
				}
			} else {
				await promptToRenameRemoteTunnel(this._quickInputService, this._configurationService, currentName, () => !this._store.isDisposed && this.nameMethod === 'devTunnel');
			}
			await this._loadName(method);
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	private async _loadName(method: Exclude<RemoteConnectionsMethod, 'off'>): Promise<void> {
		const request = ++this._nameRequests[method];
		try {
			const name = await (method === 'githubEnvironment'
				? this._agentHostService.getMissionControlEnvironmentName?.()
				: this._remoteTunnelService.getTunnelName());
			if (!this._store.isDisposed && request === this._nameRequests[method]) {
				if (method === 'githubEnvironment') {
					this._environmentName = this._missionControlSharingService.environmentName.get() ?? name;
				} else {
					this._tunnelName = name;
				}
				this._namesLoaded[method] = true;
				this._onDidChange.fire();
			}
		} catch (error) {
			if (!this._store.isDisposed && request === this._nameRequests[method]) {
				this._namesLoaded[method] = true;
				this._onDidChange.fire();
				this._notificationService.error(error);
			}
		}
	}
}
