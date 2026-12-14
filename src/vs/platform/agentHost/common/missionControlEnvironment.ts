/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { IObservable } from '../../../base/common/observable.js';
import { URI } from '../../../base/common/uri.js';
import { RawContextKey } from '../../contextkey/common/contextkey.js';
import { FileSystemProviderErrorCode } from '../../files/common/files.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IMissionControlEnvironment } from './cloudSandboxAgentHost.js';
import { IConnectionDiagnosticError } from './connectionDiagnostics.js';
import { CategorizedConnectionError, type CategorizedConnectionErrorCode } from './connectionTelemetry.js';
import type { IAgentHostDevTunnel } from './meta/agentHostDevTunnelMeta.js';
import type { GitHubEnvironmentsHostPolicyState } from './missionControlRemoteControlPolicy.js';

export const AgentHostRemoteConnectionsSettingId = 'chat.agentHost.remoteConnections';
export const AgentHostDefaultCloneDirectorySettingId = 'chat.agentHost.defaultCloneDirectory';
export const GitHubEnvironmentsEnabledSettingId = 'chat.agentHost.githubEnvironments.enabled';
export const GITHUB_ENVIRONMENTS_DOCS_URL = 'https://aka.ms/vscode-agent-environments';
export const GitHubEnvironmentsAvailableContext = new RawContextKey<boolean>('githubEnvironmentsAvailable', true);

export const IMissionControlAvailabilityService = createDecorator<IMissionControlAvailabilityService>('missionControlAvailabilityService');

/** Exposes the local Agent Host's evaluated GitHub Environments policy to the workbench. */
export interface IMissionControlAvailabilityService {
	readonly _serviceBrand: undefined;
	/** Evaluated remote-control policy advertised by the local Agent Host, or `undefined` while unknown. */
	readonly hostPolicy: IObservable<GitHubEnvironmentsHostPolicyState | undefined>;
}
export const MissionControlUseLocalCredentialsSettingId = 'chat.agentHost.experimentalMissionControl.useLocalCredentials';
export const MissionControlUseLocalCredentialsConfigKey = 'missionControlUseLocalCredentials';
/** Logical identity for host-side Mission Control wire logs, including failed handshakes. */
export const MISSION_CONTROL_AHP_LOG_ID = 'mission-control';
export const MissionControlOwnerMismatchErrorCode = 'MissionControlOwnerMismatch' satisfies CategorizedConnectionErrorCode;
export const MissionControlPolicyDisabledErrorCode = 'MissionControlPolicyDisabled' satisfies CategorizedConnectionErrorCode;
export type AgentHostRemoteConnectionsBackend = 'devTunnel' | 'githubEnvironment' | 'missionControl';

export class MissionControlOwnerMismatchError extends CategorizedConnectionError {
	constructor(message: string) {
		super(MissionControlOwnerMismatchErrorCode, message);
	}
}

/** Enterprise policy prohibits registering this machine as a GitHub environment. */
export class MissionControlPolicyDisabledError extends CategorizedConnectionError {
	constructor(message: string) {
		super(MissionControlPolicyDisabledErrorCode, message);
	}
}

export function isGitHubEnvironmentBackend(backend: AgentHostRemoteConnectionsBackend): boolean {
	return backend === 'githubEnvironment' || backend === 'missionControl';
}

/** Why GitHub environment sharing could not be enabled. */
export type GitHubEnvironmentSharingFailureReason =
	/** Sharing is unavailable, e.g. because of settings or disabled AI features. */
	| 'unavailable'
	/** The Copilot account is not a GitHub.com account. */
	| 'nonGitHubAccount'
	/** The Copilot account has no session. */
	| 'accountUnavailable'
	/** No signed-in account has the required permissions. */
	| 'signInRequired'
	/** Several signed-in accounts could share and none is the Copilot account. */
	| 'multipleAccounts'
	/** Sign-in completed with an account other than the Copilot account. */
	| 'accountMismatch'
	/** Sign-in failed. */
	| 'signInFailed'
	/** The file system roots to share could not be read. */
	| 'fileSystemRoot'
	/** A project folder to share could not be read. */
	| 'projectFolder'
	/** The agent host is shared by another GitHub account. */
	| 'ownerMismatch'
	/** Enterprise policy prohibits sharing this machine. */
	| 'policyDisabled'
	/** Registering or connecting the environment failed. */
	| 'connection';

/** Explains why GitHub environment sharing could not be enabled, with structured details that do not identify the user. */
export class GitHubEnvironmentSharingError extends Error {
	/** Present for {@link GitHubEnvironmentSharingFailureReason} `connection`, `ownerMismatch`, and `signInFailed`. */
	readonly diagnostic: IConnectionDiagnosticError | undefined;
	/** Present for {@link GitHubEnvironmentSharingFailureReason} `fileSystemRoot` and `projectFolder`. */
	readonly fileErrorCode: FileSystemProviderErrorCode | undefined;

	constructor(message: string, readonly reason: GitHubEnvironmentSharingFailureReason, options?: { readonly cause?: unknown; readonly diagnostic?: IConnectionDiagnosticError; readonly fileErrorCode?: FileSystemProviderErrorCode }) {
		super(message, { cause: options?.cause });
		this.diagnostic = options?.diagnostic;
		this.fileErrorCode = options?.fileErrorCode;
	}
}

export const IMissionControlSharingService = createDecorator<IMissionControlSharingService>('missionControlSharingService');

/** Owns the local environment's explicit Mission Control sharing opt-in. */
export interface IMissionControlSharingService {
	readonly _serviceBrand: undefined;
	readonly state: IObservable<'disabled' | 'connecting' | 'enabled'>;
	/**
	 * Whether this computer is to be shared as a GitHub environment: the user chose to share it, as remembered across
	 * restarts, and the host policy does not prohibit sharing. Unlike {@link state}, it stays `true` while the environment
	 * connects or registers again, e.g. after a rename.
	 */
	readonly enabled: IObservable<boolean>;
	/**
	 * Whether this computer is to be shared as a GitHub environment next to the Dev Tunnel that is its Remote Connections
	 * method, e.g. so that its sessions can be continued in GitHub Mobile. The Dev Tunnel stays the method, and the GitHub
	 * environment turns off with it. Choosing GitHub Environments as the method keeps sharing the GitHub environment.
	 */
	readonly nextToDevTunnel: IObservable<boolean>;
	/** The ID of the GitHub account this computer is shared with as a GitHub environment, once that sharing was set up. */
	readonly accountId: string | undefined;
	/** Machine-local name override used when registering this environment. */
	readonly environmentName: IObservable<string | undefined>;
	setEnvironmentName(name: string): Promise<void>;
	/**
	 * Enabling waits for the latest configuration and bounded transient retries; disabling cancels pending enablement.
	 * Enabling rejects with a cancellation error when sign-in is canceled, and with a {@link GitHubEnvironmentSharingError} for known failures.
	 * With `nextToDevTunnel`, enabling shares this computer next to its Dev Tunnel (see {@link nextToDevTunnel}) unless
	 * GitHub Environments already is the method.
	 */
	setEnabled(enabled: boolean, options?: { readonly nextToDevTunnel?: boolean }): Promise<void>;
	/** Supplies the local folder catalogue from the window's workspace-selection surface. */
	setProjectFolders(folders: readonly URI[]): void;
}

export const IRemoteGitHubEnvironmentSharingService = createDecorator<IRemoteGitHubEnvironmentSharingService>('remoteGitHubEnvironmentSharingService');

export interface IRemoteGitHubEnvironmentShare {
	/**
	 * `enabled` is also reported while the remote is disconnected, because its agent host keeps the registration.
	 * `unavailable` means another GitHub account or the agent host itself registered it, so this window cannot change it.
	 */
	readonly state: 'connecting' | 'enabled' | 'error' | 'unavailable';
	readonly environmentId?: string;
	readonly error?: string;
	readonly unavailableReason?: 'account' | 'host';
}

/**
 * Shares directly connected remote agent hosts (SSH, WSL, tunnels, Dev Containers)
 * as GitHub environments with this window's GitHub account, so other applications
 * that support GitHub environments can use them.
 */
export interface IRemoteGitHubEnvironmentSharingService {
	readonly _serviceBrand: undefined;
	/** Addresses of connected remote agent hosts that can be shared now. */
	readonly shareable: IObservable<ReadonlySet<string>>;
	/** Remote agent hosts the user chose to share, keyed by address. */
	readonly shares: IObservable<ReadonlyMap<string, IRemoteGitHubEnvironmentShare>>;
	/** GitHub environment IDs of shared remote agent hosts, which are already listed by their direct connections. */
	readonly environmentIds: IObservable<ReadonlySet<string>>;
	setShared(address: string, shared: boolean): Promise<void>;
	/**
	 * Before the user disconnects from a remote shared as a GitHub environment, asks whether to keep sharing it and stops sharing it if not.
	 * Resolves to `false` if the user cancels the disconnect.
	 */
	confirmDisconnect(address: string, name: string): Promise<boolean>;
	/**
	 * Called when the user keeps sharing a remote on disconnect, before the remote disconnects, so that its sessions can continue through its GitHub environment.
	 * The environment has been discovered by then, unless discovering it timed out.
	 */
	registerKeepSharingHandler(handler: (address: string, environmentId: string) => void): IDisposable;
}

export interface IMissionControlHost extends IMissionControlEnvironment {
	readonly displayName?: string;
}

export const IGitHubEnvironmentDevTunnelService = createDecorator<IGitHubEnvironmentDevTunnelService>('gitHubEnvironmentDevTunnelService');

/**
 * Whether the computer of a GitHub environment can be shared through a Dev Tunnel: `available` while the environment is
 * connected and its agent host supports it, `disconnected` while it isn't connected, and `unsupported` while its agent
 * host doesn't support it.
 */
export type GitHubEnvironmentDevTunnelAvailability = 'available' | 'disconnected' | 'unsupported';

/**
 * Shares computers reached through their GitHub environments through Dev Tunnels as well, so that editor windows can
 * connect to them. Each computer uses its own Dev Tunnels sign-in. Such a Dev Tunnel is listed by its GitHub
 * environment rather than on its own, until the user disconnects the environment and keeps the tunnel.
 */
export interface IGitHubEnvironmentDevTunnelService {
	readonly _serviceBrand: undefined;
	/** IDs of the Dev Tunnels that their GitHub environments list instead. */
	readonly tunnelIds: IObservable<ReadonlySet<string>>;
	/**
	 * IDs of all Dev Tunnels shared next to GitHub environments, also of environments that are not listed now, until the
	 * user keeps or stops them when disconnecting their environments. These don't connect automatically, unless the
	 * user connects them.
	 */
	readonly pairedTunnelIds: IObservable<ReadonlySet<string>>;
	/**
	 * Whether the computer of a GitHub environment can be shared through a Dev Tunnel, or `undefined` if the address is
	 * not of a listed GitHub environment.
	 */
	getSharingAvailability(address: string): GitHubEnvironmentDevTunnelAvailability | undefined;
	/** The Dev Tunnel the computer of a connected GitHub environment is shared through, if any. */
	getTunnel(address: string): IAgentHostDevTunnel | undefined;
	/** Shares the computer of a connected GitHub environment through a Dev Tunnel, or resolves to the one it is shared through. */
	share(address: string): Promise<IAgentHostDevTunnel>;
	/**
	 * Asks the user of the computer of a connected GitHub environment to sign in to Dev Tunnels there, after {@link share}
	 * failed with an error whose data allows it. Resolves once that computer shows the request.
	 */
	requestSignIn(address: string): Promise<void>;
	/**
	 * Before the user disconnects from a GitHub environment whose computer is shared through a Dev Tunnel as well, asks
	 * whether to keep the Dev Tunnel and stops it if not. Until its computer confirms the stop, the tunnel stays listed by
	 * the environment, and the user can try again or disconnect without stopping it. Resolves to `false` if the user
	 * cancels the disconnect.
	 */
	confirmDisconnect(address: string, name: string): Promise<boolean>;
	/**
	 * Called when the user keeps the Dev Tunnel on disconnect, before the GitHub environment disconnects, so that its
	 * sessions can continue through the Dev Tunnel.
	 */
	registerKeepTunnelHandler(handler: (address: string, tunnelId: string) => void): IDisposable;
}

/** Why {@link IMissionControlEnvironmentService.connect} did not try to connect. */
export type MissionControlConnectBlockedReason =
	/** A setting turns off GitHub Environments, remote agent hosts or AI features, or the user hid AI features. */
	| 'disabled'
	/** An organization policy turns off one of those settings, or the agent host's policy disables GitHub Environments. */
	| 'policyDisabled'
	/** The agent host's policy requires an account in an organization approved by the administrator. */
	| 'requireSSOUnsatisfied'
	/** No GitHub account is signed in, or the account signed out while connecting. */
	| 'signedOut'
	/** The signed-in account has no user-shared environment with this id. */
	| 'notFound';

/**
 * {@link IMissionControlEnvironmentService.connect} did not try to connect
 * because a precondition does not hold. It is a {@link CancellationError},
 * so callers that ignore cancellation stay silent, and callers that explain
 * failures can read {@link reason}.
 */
export class MissionControlConnectBlockedError extends CancellationError {
	constructor(readonly reason: MissionControlConnectBlockedReason) {
		super();
	}
}

export const IMissionControlEnvironmentService = createDecorator<IMissionControlEnvironmentService>('missionControlEnvironmentService');

/** Account/profile-local inventory; discovery and local preferences never provision or attach compute. */
export interface IMissionControlEnvironmentService {
	readonly _serviceBrand: undefined;
	readonly hosts: IObservable<readonly IMissionControlHost[]>;
	/** Hosts confirmed online by this window's discovery in the current account and inventory lifetime; peer-window storage updates do not count. */
	readonly discoveredOnlineHostIds: IObservable<ReadonlySet<string>>;
	/** The registration of the computer running this window, if known; it is included in {@link hosts}. */
	readonly ownEnvironmentId: IObservable<string | undefined>;
	readonly accountKey: string | undefined;
	readonly enabled: boolean;
	initialize(): Promise<void>;
	refresh(token: CancellationToken): Promise<void>;
	/**
	 * Connect to a user-shared environment. Lists the account's environments
	 * when `id` is not in the cached inventory, so a window that just started
	 * can connect. Rejects with {@link MissionControlConnectBlockedError} when
	 * a precondition does not hold before connecting.
	 */
	connect(id: string, token: CancellationToken): Promise<void>;
	disconnect(id: string): Promise<void>;
	/** Delete a user-local registration and withdraw its connection without deleting the machine's files. */
	delete(id: string, token: CancellationToken): Promise<void>;
	setDisplayName(id: string, name: string | undefined): void;
}
