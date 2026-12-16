/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { IObservable, IReader } from '../../../../base/common/observable.js';
import { equals } from '../../../../base/common/objects.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { AuthenticateParams, AuthenticateResult, IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { type AgentProvider, type IAgentPluginInstallation } from '../../../../platform/agentHost/common/agent.js';
import { RemoteAgentHostConnectionStatus } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ResolveSessionConfigResult, SessionConfigValueItem } from '../../../../platform/agentHost/common/state/protocol/commands.js';
import { AgentCustomization, Customization, CustomizationEnablementKind, McpServerStatus, RootConfigState, type CustomizationEnablement, type McpServerCustomization, type McpServerState, type RootState, type TextRange } from '../../../../platform/agentHost/common/state/protocol/state.js';
import { withCustomizationEnablement, type CustomizationDisabledReason } from '../../../../platform/agentHost/common/customizationEnablement.js';
import { isNativeAgentHost } from '../../../../platform/agentHost/common/meta/agentHostSessionUrisMeta.js';
import { ActionType } from '../../../../platform/agentHost/common/state/sessionActions.js';
import { StateComponents } from '../../../../platform/agentHost/common/state/sessionState.js';
import { type McpServerSource } from '../../../../platform/agentHost/common/meta/mcpCustomizationMeta.js';
import type { IMcpServerConfiguration } from '../../../../platform/mcp/common/mcpPlatformTypes.js';
import { ISessionConfigProvider, ISessionPermissionOption, ISessionsProvider } from './sessionsProvider.js';
import { ISession, ISessionAgentRef } from '../../../services/sessions/common/session.js';
import type { AgentMergeSessionOverrides, AgentMergeSessionState } from '../../../../platform/agentHost/common/agentMerge.js';
import type { ISessionSandboxPolicy } from '../../../../platform/agentHost/common/meta/agentSandboxPolicyMeta.js';

/**
 * Progress emitted while an agent-host provider is establishing a connection.
 */
export interface IAgentHostConnectProgress {
	readonly connectionKey: string;
	readonly message: string;
}

/** Agent Merge state that affects client-side presentation. */
export interface IAgentMergeClientState {
	readonly enabled: boolean;
	readonly overrides?: AgentMergeSessionOverrides;
}

/**
 * Opt-in policy offered on a remote host's recovery surface: when enabled,
 * opening a chat whose host is not running starts the host instead of
 * waiting for the user to click. Scoped to the host *kind* rather than an
 * individual host, so the label names the kind ("WSL", not "Ubuntu-24.04")
 * and toggling it from any one host applies to all hosts of that kind.
 * Providers choose how the value is backed.
 */
export interface IAgentHostAutoConnect {
	/** Checkbox label, e.g. "Automatically Start WSL When Opening Chats". */
	readonly label: string;
	readonly enabled: IObservable<boolean>;
	setEnabled(enabled: boolean): void;
}

/** Localized labels shared by connection banners and recovery screens. */
export interface IAgentHostConnectionLabels {
	readonly unavailableTitle: string;
	readonly unavailableDescription?: string;
	readonly unavailable: string;
	readonly connectingTitle: string;
	readonly connectingDescription?: string;
	readonly connecting: string;
	readonly reconnecting: string;
	reconnectingIn(seconds: number): string;
	readonly incompatibleTitle: string;
	readonly incompatible: string;
}

/**
 * Explains why a host that is not running was stopped, such as after a period of inactivity.
 * Replaces the generic not-running copy on connection banners and recovery screens.
 */
export interface IAgentHostStoppedState {
	/** Title of the empty state shown in place of a session that has no transcript. */
	readonly title: string;
	/** Empty-state description. The chat input is hidden there, so this points at the empty state's Start action. */
	readonly description: string;
	/** Banner shown above a visible transcript. This points at the banner's Start action. */
	readonly message: string;
	readonly icon: ThemeIcon;
}

/** How the computer running this window is registered for remote access. */
export type LocalAgentHostRegistration = 'devTunnel' | 'githubEnvironment';

export function getAgentHostConnectionStatusLabel(status: RemoteAgentHostConnectionStatus): string {
	return status.kind === 'connected' ? localize('agentHost.connected', "Connected")
		: status.kind === 'connecting' ? localize('agentHost.connecting', "Connecting")
			: status.kind === 'reconnecting' ? localize('agentHost.reconnecting', "Reconnecting")
				: status.kind === 'incompatible' ? localize('agentHost.updateRequired', "Update required")
					: localize('agentHost.disconnected', "Disconnected");
}

/**
 * Declares that a provider is one of many interchangeable members of a single
 * user-facing host. Members collapse into one `IAgentHostFilterEntry` that
 * scopes the sessions list to all of them; hosts that are a place of their own
 * (a tunnel machine, a WSL distro, an SSH target) leave this undefined.
 */
export interface IAgentHostGroup {
	/** Stable id shared by every member, and the filter key of the collapsed entry. */
	readonly id: string;
	/** Display name of the collapsed entry (e.g. "Cloud"). */
	readonly label: string;
	/** Icon for the collapsed entry. Falls back to the generic remote icon. */
	readonly icon?: ThemeIcon;
	/**
	 * Sort rank of the collapsed entry among host filter entries; lower comes
	 * first. Ungrouped hosts rank `0`. Defaults to `0`.
	 */
	readonly order?: number;
	/**
	 * Whether the collapsed entry offers a manual connect/disconnect toggle.
	 * `false` for groups whose members connect implicitly. Defaults to `true`.
	 */
	readonly connectable?: boolean;
	/** Provider that creates new environments for this group, without requiring an existing connection. */
	readonly sessionCreationProviderId?: string;
	/** Catalog providers whose rows belong to the group without representing a connected host. */
	readonly sessionProviderIds?: readonly string[];
}

/** A tool reported by an agent-host MCP server's `tools/list`. */
export type AgentHostMcpTool = {
	readonly name: string;
	readonly title?: string;
	readonly description?: string;
	readonly annotations?: { readonly title?: string };
};

/**
 * A rich view of a single MCP server exposed by an agent host session.
 * Encapsulates the dispatch plumbing so consumers can present and toggle
 * servers without depending on the low-level protocol action surface.
 */
export interface IAgentHostMcpServer {
	readonly id: string;
	readonly name: string;
	/** Optional Connector catalog name for presentation only. */
	readonly displayName?: string;
	/**
	 * Canonical Copilot Connector that owns this server. Connector-owned servers authenticate with the
	 * session's GitHub credential, so they are authorized through Copilot Connectors, not an MCP token.
	 */
	readonly connectorName?: string;
	readonly source?: McpServerSource;
	/**
	 * Plugin the host reports as the source of this server's configuration. Unlike
	 * {@link isPluginProvided}, the plugin may be one the client never published,
	 * such as a plugin bundled with the agent.
	 */
	readonly sourcePluginName?: string;
	/**
	 * Definition held by the agent host's own MCP server configuration, for a server configured there
	 * (for example with MCP: Add Server > Add to Current Agent Session) rather than in a file.
	 */
	readonly hostConfiguration?: IMcpServerConfiguration;
	/**
	 * VS Code setting the host declares as controlling whether it includes this server. Present only when
	 * the providing host says so; never inferred from the server's name.
	 */
	readonly controllingSettingId?: string;
	readonly enabled: boolean;
	readonly enablement?: readonly CustomizationEnablement[];
	readonly isPluginProvided?: boolean;
	/** Raw id of the plugin customization that declares this server, when it is published as a plugin child. */
	readonly pluginId?: string;
	readonly isClientBundled?: boolean;
	readonly owningPluginClientId?: string;
	readonly disabledReason?: CustomizationDisabledReason;
	/** The containing plugin's effective activation is unresolved until the session starts. */
	readonly waitingForSessionStart?: boolean;
	readonly status: McpServerStatus;
	/**
	 * True while the server is `AuthRequired` but VS Code is silently authenticating it (or has done so
	 * and is waiting for the host to pick up the token). Clients show progress instead of a sign-in prompt.
	 */
	readonly authenticating?: boolean;
	readonly state: McpServerState;
	readonly sourceUri?: URI;
	readonly sourceRange?: TextRange;
	readonly logOutputChannelId?: string;
	/**
	 * Skills this server serves in the session while it is effectively enabled. `id` is the server
	 * customization's raw id, which identifies the server's skill bundle in the Skills list.
	 */
	readonly skillBundle?: { readonly id: string; readonly count: number };
	/** Starts or restarts the server. Providers that cannot control lifecycle may no-op. */
	start(): Promise<void>;
	/** Stops the server. Providers that cannot control lifecycle may no-op. */
	stop(): Promise<void>;
	/** Continues a blocking startup in the background when the host supports it. */
	background?(): Promise<void>;
	/**
	 * Lists the server's tools with MCP `tools/list` over its AHP `mcp://` channel, following
	 * `nextCursor` pagination. Present only while the server advertises a channel and the host
	 * connection can route MCP requests.
	 */
	listTools?(): Promise<readonly AgentHostMcpTool[]>;
	/** Sets session enablement and resolves after the host confirms the change. */
	setEnabled(enabled: boolean): Promise<void>;
}

/** Changes session intent using a host-space customization snapshot only for standard AHP peers. */
export async function setSessionMcpServerEnabled(connection: IAgentConnection | undefined, session: URI | undefined, server: McpServerCustomization, enabled: boolean): Promise<void> {
	if (!connection || !session) {
		throw new Error(localize('mcpEnablementUnavailable', "Connect to this session's host to change MCP server enablement."));
	}
	if (connection.setSessionMcpServerEnabled) {
		return connection.setSessionMcpServerEnabled(session, server.id, enabled);
	}
	const initialize = connection.initializeResult.get();
	const root = connection.rootState.value;
	if (!initialize || isNativeAgentHost(initialize, root instanceof Error ? undefined : root)) {
		throw new Error(localize('mcpScopedEnablementUnavailable', "This Agent Host connection does not support session-only MCP server changes."));
	}
	// Standard AHP peers publish fully resolved decisions and accept a complete replacement.
	const subscription = connection.getSubscription(StateComponents.Session, session, 'mcpServerEnablement');
	try {
		const result = await connection.dispatchConfirmed(session.toString(), subscription.object, {
			type: ActionType.SessionCustomizationToggled,
			id: server.id,
			enablement: withCustomizationEnablement(server.enablement, CustomizationEnablementKind.Session, { kind: CustomizationEnablementKind.Session, enabled }),
		}, CancellationToken.None);
		if (result.rejectionReason) {
			throw new Error(result.rejectionReason);
		}
	} finally {
		subscription.dispose();
	}
}

/**
 * Another provider that continues an agent host provider's host
 * ({@link IAgentHostSessionsProvider.successor}).
 */
export interface IAgentHostSuccessor {
	/** The provider new session selections move to. */
	readonly providerId: string;
	/** Maps a resource, such as a folder or file, of the replaced provider to the same resource on {@link providerId}, or `undefined` when it is not one. */
	mapResource(resource: URI): URI | undefined;
}

/**
 * Another provider whose host an agent host provider takes over
 * ({@link IAgentHostSessionsProvider.predecessor}).
 */
export interface IAgentHostPredecessor {
	/** The provider whose new session selections move to the provider taking over. */
	readonly providerId: string;
	/** Maps a resource, such as a folder or file, of {@link providerId} to the same resource on the provider taking over, or `undefined` when it is not one. */
	mapResource(resource: URI): URI | undefined;
}

/**
 * Extended sessions provider for agent host providers (local and remote).
 * Adds remote connection properties and dynamic session configuration.
 */
export interface IAgentHostSessionsProvider extends ISessionsProvider {
	readonly setPluginEnabled?: (provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI) => Promise<void>;
	readonly listPluginInstallations?: (provider: AgentProvider, session?: URI, chat?: URI) => Promise<readonly IAgentPluginInstallation[]>;
	// -- Remote Connection (optional, used by remote agent host providers) --
	/** Connection status observable, present on remote providers. */
	readonly connectionStatus?: IObservable<RemoteAgentHostConnectionStatus>;
	/** Successful session-list revision for this connection; zero means the host list has not resolved. */
	readonly sessionListVersion?: IObservable<number>;
	/** Progress messages during on-demand connect. */
	readonly onDidReportConnectProgress?: Event<IAgentHostConnectProgress>;
	/** Opens this host's connection log, including while connecting. */
	readonly showConnectionLog?: () => Promise<void>;
	/** Remote address string, present on remote providers. */
	readonly remoteAddress?: string;
	/**
	 * Continues a session that another provider listed for the same agent host
	 * session, present on remote providers. `backendChats` maps the resources of
	 * `from`'s chats to their host chat resources, so that open chats move to
	 * this provider's chats. Returns `false` while this provider does not list
	 * that session.
	 */
	adoptSession?(from: ISession, backendSession: URI, backendChats?: ResourceMap<URI>): boolean;
	/**
	 * Set when this provider is one member of a larger user-facing host (see
	 * {@link IAgentHostGroup}). Members share one host filter entry instead of
	 * getting one each.
	 */
	readonly hostGroup?: IAgentHostGroup;
	/**
	 * Stable preference key used to persist/read a
	 * {@link IRemoteAgentHostLocationPreferenceService} choice for this
	 * host, present on remote providers. Distinct from {@link remoteAddress}
	 * for SSH hosts, whose live address is a forwarded local endpoint (e.g.
	 * `localhost:4321`) rather than the stable `ssh:<alias>` (or
	 * `user@host:port`) key `computeSSHConnectionKey()` and
	 * `SSHRemoteAgentHostService` key preferences by. Providers with no
	 * separate stable identity (tunnels, WSL, cloud sandbox) may omit this;
	 * consumers should fall back to {@link remoteAddress}.
	 */
	readonly remoteLocationPreferenceKey?: string;
	/**
	 * Establish (or re-establish) the connection for this host on demand.
	 * Tears down any existing connection first. Present on remote providers
	 * that manage their own transport (e.g. tunnel relay); providers that
	 * use the generic {@link IRemoteAgentHostService} reconnect flow may
	 * leave this undefined.
	 */
	connect?(): Promise<void>;
	/**
	 * Tear down the active connection for this host without forgetting the
	 * entry. A subsequent {@link connect} call should be able to re-establish
	 * it. Present on remote providers that manage their own transport.
	 */
	disconnect?(): Promise<void>;
	/** Permanently remove this host from the user-visible host inventory. */
	remove?(): Promise<void>;
	/** False when the host inventory is owned externally and cannot be removed locally. */
	readonly canRemove?: boolean;
	/** Inventory-owned local labels may reject a rename after this provider's lifetime ends. */
	setDisplayName?(name: string | undefined): void;
	/**
	 * Skips a pending reconnect backoff and retries at once. Present on remote
	 * providers whose transport is restored by a protocol client.
	 */
	reconnectNow?(): void;
	/**
	 * Kind-scoped auto-start policy surfaced on the recovery screen. Present
	 * on remote providers whose host can be started locally; omitted where
	 * starting is not something VS Code can do.
	 */
	readonly autoConnect?: IAgentHostAutoConnect;

	/** Optional labels for providers whose display name does not name the host. */
	readonly connectionLabels?: IAgentHostConnectionLabels;
	/** Set while the host is not running for a known reason that is not a failure. */
	readonly stoppedState?: IObservable<IAgentHostStoppedState | undefined>;
	readonly hostDescription?: IObservable<string>;
	/** Availability before applying a user's hidden preference. Defaults to available. */
	readonly isAvailableInEnvironmentPicker?: IObservable<boolean>;
	/** Set when this host is a sharing registration of the computer running this window. */
	readonly localRegistration?: IObservable<LocalAgentHostRegistration | undefined>;
	/** Controls environment and workspace picker visibility without withdrawing existing sessions. Defaults to visible. */
	readonly isVisibleInEnvironmentPicker?: IObservable<boolean>;
	/** Reveals this host after an explicit picker selection without changing its availability. */
	showInEnvironmentPicker?(): void;
	/**
	 * Set while another provider continues this host, such as a shared remote's direct connection once it is connected
	 * again: a new session selected on this provider moves to it.
	 */
	readonly successor?: IObservable<IAgentHostSuccessor | undefined>;
	/**
	 * Set while this provider takes over another provider's host, such as a shared remote's GitHub environment while
	 * the remote is disconnected with Keep Sharing: a new session selected on that provider moves to this one.
	 */
	readonly predecessor?: IObservable<IAgentHostPredecessor | undefined>;
	readonly removeLabel?: string;
	readonly disconnectLabel?: string;

	/**
	 * When `true`, the workspace picker keeps this provider's browse
	 * action(s) enabled even while {@link connectionStatus} reports
	 * `disconnected` — the assumption being that clicking the action
	 * itself triggers a connect attempt (e.g. booting a stopped WSL
	 * distro). The `incompatible` state is still treated as unavailable
	 * because the user can't recover from it via a click.
	 */
	readonly canConnectOnDemand?: boolean;

	// -- Dev Container drafts (optional, local provider only) --

	/** Source workspace for a container-backed provider, retained while disconnected or restored. */
	readonly devContainerSourceWorkspace?: URI;
	/** Address of the SSH, Tunnel, or WSL host, or `local` for this computer, that runs this provider's Dev Container environment, if it represents one. */
	readonly devContainerEnvironmentHost?: string;
	/** Fires when Dev Container workspace availability should be checked again. */
	readonly onDidChangeDevContainerAvailability?: Event<void>;
	/** Whether this workspace supports Dev Container execution. */
	isDevContainerWorkspaceAvailable?(workspaceUri: URI): Promise<boolean>;
	/** Whether this draft's workspace supports Dev Container execution. */
	isDevContainerAvailable?(sessionId: string): boolean;
	/** Whether this draft should be prepared on a Dev Container Agent Host. */
	isDevContainerEnabled?(sessionId: string): boolean;
	/** Whether this draft has selected Dev Container execution, including pending availability. */
	isDevContainerRequested?(sessionId: string): boolean;
	/** Set whether this draft should run on a Dev Container Agent Host. */
	setDevContainerEnabled?(sessionId: string, enabled: boolean): void;
	/** Enable Dev Container execution once availability resolves. Required selections fail rather than falling back to the host. */
	preferDevContainer?(sessionId: string, options?: { readonly required?: boolean }): void;

	// -- Dynamic Session Config --

	/** Fires when dynamic configuration for a session changes. */
	readonly onDidChangeSessionConfig: Event<string>;
	/** Returns the last resolved dynamic configuration of a session's chat: the session's, with the chat's own values applied. */
	getSessionConfig(sessionId: string, chat: URI): ResolveSessionConfigResult | undefined;
	/** Returns the session's own configuration, which {@link replaceSessionConfig} edits: the values of its chats that set none of their own. */
	getSessionOwnConfig(sessionId: string): ResolveSessionConfigResult | undefined;
	/** Waits for a draft's authentication and configuration resolution, rejecting if configuration is unavailable. */
	whenSessionConfigResolved(sessionId: string, token: CancellationToken): Promise<ResolveSessionConfigResult>;
	/** Retains and awaits the exact chat's configuration, rejecting unavailable state rather than using parent permissions. */
	acquireSessionConfig(sessionId: string, chat: URI, token: CancellationToken): Promise<IDisposable>;
	/** Resolves a harness's configuration for a new session in the target workspace, or for a quick chat without one, independently of existing sessions. */
	resolveSessionConfigForCreation(workspace: URI | undefined, sessionTypeId: string, token: CancellationToken): Promise<ResolveSessionConfigResult>;
	/** A harness's permission choices for a new session that a resolved configuration can apply and policy allows. */
	getPermissionOptionsForCreation(sessionTypeId: string, config: ResolveSessionConfigResult): readonly ISessionPermissionOption[];
	/** Canceled when the draft is disposed, including when its provider disconnects. */
	getNewSessionCancellationToken(sessionId: string): CancellationToken;
	/** Effective runtime sandbox policy, refreshed with session configuration notifications. */
	getSessionSandboxPolicy?(sessionId: string): ISessionSandboxPolicy | undefined;
	/** Last sandbox enablement successfully applied by the host for a session's chat. */
	getSessionSandboxEnabled?(sessionId: string, chat: URI): boolean | undefined;
	/** Whether the latest sandbox configuration change for a session's chat failed to apply. */
	hasSessionSandboxChangeError?(sessionId: string, chat: URI): boolean;
	/** Whether a rejected sandbox selection of a session's chat should remain visible during rollback synchronization. */
	hasSessionSandboxRejectedSelection?(sessionId: string, chat: URI): boolean;
	/** Docker prerequisites for sandboxing, undefined when the session does not target a known container. */
	getDevContainerSandboxSupported?(sessionId: string): boolean | undefined;
	/**
	 * Observable: `true` while a `resolveSessionConfig` round-trip is in
	 * flight. Pickers gate on this rather than `session.loading` so they
	 * stay interactive in the required-values-missing state.
	 */
	isSessionConfigResolving(sessionId: string, chat: URI): IObservable<boolean>;
	/** Sets one dynamic configuration property, for the chat when the chat may set it for itself, and re-resolves the schema. */
	setSessionConfigValue(sessionId: string, chat: URI, property: string, value: unknown): Promise<void>;
	/** Tracks a draft configuration side effect that must finish before the first request. */
	trackSessionConfigOperation(sessionId: string, operation: Promise<void>): void;
	/**
	 * Replaces the full set of running-session config values atomically.
	 *
	 * Dispatches a single `session/configChanged` action with replace
	 * semantics. Only user-editable properties (`sessionMutable: true` and
	 * not `readOnly`) are actually replaced from the caller-supplied values —
	 * for every other property the current value is carried through, so
	 * non-mutable / read-only properties (e.g. `isolation`, `branch`) can
	 * never be altered through this API even if included in the input.
	 * Unknown keys (no schema entry) are ignored.
	 *
	 * No-op for pre-creation (new) sessions — use {@link setSessionConfigValue}
	 * there since the schema is still being resolved.
	 */
	replaceSessionConfig(sessionId: string, values: Record<string, unknown>): Promise<void>;
	/**
	 * Returns dynamic completions; concurrent new-session branch requests share an in-flight load.
	 * Pass `workingDirectory`, a session folder, for the branches of the repository of that folder rather than of the default folder.
	 */
	getSessionConfigCompletions(sessionId: string, property: string, query?: string, workingDirectory?: URI): Promise<readonly SessionConfigValueItem[]>;
	/** Returns richer HEAD, branch, remote and tag descriptions for branch creation. */
	getBranchCreationSources(sessionId: string): Promise<readonly SessionConfigValueItem[]>;
	/** Returns the workspace of a draft, including drafts not listed in the session switcher. */
	getDraftWorkspaceUri(sessionId: string): URI | undefined;
	/**
	 * The base branch picked for the worktree of `folder`, a folder after the first of the new session `sessionId`, when
	 * it gets a worktree of its own; `undefined` when none was picked, and the worktree starts from its repository's
	 * default branch.
	 */
	getWorktreeFolderBranch(sessionId: string, folder: URI): string | undefined;
	/** Picks the base branch of the worktree of `folder`, a folder after the first of the new session `sessionId`. */
	setWorktreeFolderBranch(sessionId: string, chat: URI, folder: URI, branch: string): Promise<void>;
	/** Returns the resolved config that should be sent to createSession. */
	getCreateSessionConfig(sessionId: string): Record<string, unknown> | undefined;
	/**
	 * Whether the host can start a new session from a pull request picked after the session's draft was created: in a
	 * new worktree of it, taking the pull request with the first request, or by checking its head branch out in the
	 * session's folder with its Checkout changeset operation.
	 */
	readonly supportsPullRequestCheckout?: boolean;
	readonly supportsCreateBranch?: boolean;
	/** Clears dynamic configuration state for an abandoned new session. */
	clearSessionConfig(sessionId: string): void;
	/**
	 * Returns the persisted Agent Merge state of a running session's folder.
	 * Each folder a chat works in has its own Agent Merge; pass `chat` for the
	 * folder it works in, or omit it for the session folder (the main chat's).
	 * Each repository of a session of several (see `ISession.getRepositoryChangeset`)
	 * has its own as well: pass its root as `repository`, with the `chat` that
	 * turns it on.
	 */
	getAgentMergeSessionState(sessionId: string, chat?: URI, repository?: URI): AgentMergeSessionState | undefined;
	/**
	 * Whether a running session's repository (see {@link getAgentMergeSessionState}) has its own Agent Merge: only
	 * where the host serves the repository's own scope.
	 */
	supportsRepositoryAgentMerge(sessionId: string, repository: URI, reader?: IReader): boolean;
	/** Returns observable Agent Merge client state of a folder (see {@link getAgentMergeSessionState}) while retaining the required session subscription. */
	getAgentMergeClientStateObservable(sessionId: string, chat?: URI, repository?: URI): IObservable<IAgentMergeClientState | undefined>;
	/** Enables or disables Agent Merge for a folder (see {@link getAgentMergeSessionState}) while preserving its action overrides. */
	setAgentMergeEnabled(sessionId: string, enabled: boolean, chat?: URI, repository?: URI): Promise<void>;
	/** Replaces a folder's Agent Merge action overrides (see {@link getAgentMergeSessionState}); `undefined` follows global defaults. */
	setAgentMergeOverrides(sessionId: string, overrides: AgentMergeSessionOverrides | undefined, chat?: URI, repository?: URI): Promise<void>;

	// -- Root (agent host) Config --

	/** Fires when the root (agent host) configuration schema or values change. */
	readonly onDidChangeRootConfig: Event<void>;
	/** Returns the last-known root (agent host) configuration, or `undefined` if the host has not published any. */
	getRootConfig(): RootConfigState | undefined;
	getRootState(): RootState | undefined;
	mapAgentHostResource(uri: URI): URI;
	/** This window's client identity on the provider's connection. */
	getClientId?(): string | undefined;
	/**
	 * Sets one root configuration property.
	 *
	 * Optimistically updates local state and dispatches a
	 * `root/configChanged` action (non-replace) to the agent host.
	 */
	setRootConfigValue(property: string, value: unknown): Promise<void>;
	/**
	 * Replaces the full set of root configuration values atomically.
	 *
	 * Dispatches a single `root/configChanged` action with replace semantics.
	 * Unknown keys (no schema entry) are ignored.
	 */
	replaceRootConfig(values: Record<string, unknown>): Promise<void>;

	/** Authenticate against the backing agent-host connection. */
	authenticate(params: AuthenticateParams): Promise<AuthenticateResult>;

	// -- Custom Agents --

	/**
	 * Fires when the effective custom-agent set for any session may have
	 * changed (root state customizations or per-session customizations
	 * updated). The event has no payload — consumers re-read via
	 * {@link getCustomAgents}.
	 */
	readonly onDidChangeCustomAgents: Event<void>;
	/**
	 * Returns the merged, de-duped custom-agent list a session should see,
	 * computed from root, active-client, and session customizations. Returns
	 * an empty array when the session is unknown or no agents have been
	 * advertised.
	 */
	getCustomAgents(sessionId: string): readonly AgentCustomization[];

	/** Whether an untitled session is still restoring its remembered agent. */
	isRestoringAgent?(sessionId: string, reader?: IReader): boolean;

	/** Resolves a draft source or advertised URI to its current published agent, when known. */
	resolveCustomAgent?(sessionId: string, uri: string): AgentCustomization | undefined;

	/** Session whose customization snapshot changed, or void for a provider-wide change. */
	readonly onDidChangeCustomizations: Event<ISession | void>;

	/**
	 * Fires with an unsent draft once it is deleted, whatever deletes it: a composer or Automation draft that is discarded
	 * or replaced, a send that fails, or a connection that drops. A draft that graduates into the session it committed is
	 * reported as a replaced session instead.
	 */
	readonly onDidDeleteNewSession: Event<ISession>;

	/**
	 * Returns the full set of customizations.
	 */
	getCustomizations(sessionId: string): readonly Customization[];

	/** First customization snapshot readiness: `undefined` while pending, `false` if unavailable. */
	observeCustomizationSnapshot?(sessionId: string): IObservable<boolean | undefined>;

	/**
	 * Returns the host-provided working directory, tracking updates when a reader is supplied.
	 */
	getWorkingDirectory(sessionId: string, reader?: IReader): string | undefined;

	/**
	 * Returns the full ordered set of working-directory roots for the session
	 * (index 0 = primary), or an empty array when none are known.
	 */
	getWorkingDirectories(sessionId: string): readonly string[];

	/**
	 * Returns the MCP servers exposed by the session as rich objects whose
	 * methods dispatch protocol-level toggle and lifecycle actions.
	 * Returns an empty array when the session is unknown or exposes no MCP
	 * servers.
	 */
	getMcpServers(sessionId: string): readonly IAgentHostMcpServer[];
	/** Replaces an agent-host customization's explicit enablement decisions. */
	setCustomizationEnablement(sessionId: string, customizationId: string, enablement: readonly CustomizationEnablement[]): void;

	/**
	 * Set (or clear) the selected custom agent for a session. Optional so
	 * providers that don't expose custom agents can omit it.
	 * @param sessionId The ID of the session.
	 * @param agent The agent to select, or `undefined` to clear the selection
	 *              and use the provider's default behavior.
	 */
	setAgent?(sessionId: string, agent: ISessionAgentRef | undefined): void;

	/**
	 * Returns the agent-host annotations channel for a session so that
	 * sessions-layer features (e.g. agent feedback) can subscribe to and
	 * dispatch annotation actions against the session's
	 * advertised annotations channel. Returns `undefined` when the
	 * session is unknown or the host connection is unavailable.
	 */
	getFeedbackAnnotationsChannel(sessionId: string): { readonly connection: IAgentConnection; readonly annotationsUri: URI } | undefined;

	/** Returns this host's current connection, or `undefined` while disconnected. */
	getAgentConnection?(): IAgentConnection | undefined;

	/** Sends a request on an `mcp://` AHP side channel of this host's connection. */
	handleMcpRequest?(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown>;

	/**
	 * Resolves the sessions-window client chat resource ({@link IChat.resource})
	 * to the opaque **backend** chat URI the host uses on the wire (the value
	 * carried on `MessageChatAttachment.resource`). Used to fill the chat-reference
	 * drag payload with the backend URI a `#chat:` reference must carry.
	 *
	 * This is a pure **lookup** of host-supplied data (the authoritative
	 * `ChatSummary.resource` / `SessionState.defaultChat` the provider already
	 * receives), not a construction, so callers never derive an AHP chat URI.
	 * Returns `undefined` when the session's state has not been hydrated (e.g. the
	 * chat is not currently backed by known state), in which case the caller omits
	 * the chat-reference payload.
	 */
	getBackendChatResource(chatResource: URI): URI | undefined;

	/** Returns the host-advertised session URI owning this session's customizations. */
	getBackendSessionResource(sessionId: string): URI | undefined;

}

export { LOCAL_AGENT_HOST_PROVIDER_ID };

export const REMOTE_AGENT_HOST_PROVIDER_PREFIX = 'agenthost-';
export const REMOTE_AGENT_HOST_PROVIDER_RE = /^agenthost-/;
export const ANY_AGENT_HOST_PROVIDER_RE = /^(local-agent-host|agenthost-)/;

/**
 * Checks whether a provider is an agent host provider based on its
 * reserved provider ID (`local-agent-host` or `agenthost-*` prefix).
 */
export function isAgentHostProvider(provider: ISessionsProvider): provider is IAgentHostSessionsProvider {
	return isAgentHostProviderId(provider.id);
}

/** Whether this provider can appear as an individual remote environment, independent of visibility. */
export function isRemoteSessionCreationEnvironment(provider: ISessionsProvider): provider is IAgentHostSessionsProvider & { readonly connectionStatus: IObservable<RemoteAgentHostConnectionStatus> } {
	return isAgentHostProvider(provider) && provider.supportsWorkspaceSelection !== false && !!provider.connectionStatus && !provider.hostGroup;
}

/** Legacy providers may express availability through their visibility signal alone. */
export function isAgentHostEnvironmentAvailable(provider: IAgentHostSessionsProvider, reader?: IReader): boolean {
	return (provider.isAvailableInEnvironmentPicker ?? provider.isVisibleInEnvironmentPicker)?.read(reader) !== false;
}

export function getSessionConfigProvider(provider: ISessionsProvider): ISessionConfigProvider | undefined {
	return provider.sessionConfig ?? (isAgentHostProvider(provider) ? provider : undefined);
}

/**
 * Checks whether a provider ID is for an agent host provider
 * (`local-agent-host` or any `agenthost-*` provider).
 */
export function isAgentHostProviderId(providerId: string): boolean {
	return providerId === LOCAL_AGENT_HOST_PROVIDER_ID || providerId.startsWith(REMOTE_AGENT_HOST_PROVIDER_PREFIX);
}

/**
 * Structural equality for resolved session configs. Returns true when both
 * inputs have the same value-key set with deep-equal values and the same set
 * of schema property keys with identical (by-identity) property objects.
 * Schema property objects are compared by identity since they originate from
 * the same protocol snapshot in the providers that use this helper. Values
 * are deep-compared via {@link equals} so non-string entries (e.g. permission
 * objects) compare correctly.
 */
export function resolvedConfigsEqual(a: ResolveSessionConfigResult, b: ResolveSessionConfigResult): boolean {
	const aValueKeys = Object.keys(a.values);
	const bValueKeys = Object.keys(b.values);
	if (aValueKeys.length !== bValueKeys.length) {
		return false;
	}
	for (const key of aValueKeys) {
		if (!equals(a.values[key], b.values[key])) {
			return false;
		}
	}
	const aPropKeys = Object.keys(a.schema.properties);
	const bPropKeys = Object.keys(b.schema.properties);
	if (aPropKeys.length !== bPropKeys.length) {
		return false;
	}
	for (const key of aPropKeys) {
		if (a.schema.properties[key] !== b.schema.properties[key]) {
			return false;
		}
	}
	return true;
}

/** Known auto-approve config values. */
const AUTO_APPROVE_ENUM = ['default', 'autoApprove', 'autopilot'];

type MutableConfigSchemaItem =
	| { type: 'string'; title: string; sessionMutable: true; enum: string[] }
	| { type: 'number'; title: string; sessionMutable: true }
	| { type: 'boolean'; title: string; sessionMutable: true }
	| { type: 'array'; title: string; sessionMutable: true }
	| { type: 'object'; title: string; sessionMutable: true };

function buildMutableConfigSchemaItem(key: string, value: unknown): MutableConfigSchemaItem | undefined {
	if (typeof value === 'string') {
		return {
			type: 'string',
			title: key,
			sessionMutable: true,
			enum: key === 'autoApprove' ? AUTO_APPROVE_ENUM : [value],
		};
	}
	if (typeof value === 'number') {
		return { type: 'number', title: key, sessionMutable: true };
	}
	if (typeof value === 'boolean') {
		return { type: 'boolean', title: key, sessionMutable: true };
	}
	if (Array.isArray(value)) {
		return { type: 'array', title: key, sessionMutable: true };
	}
	if (value && typeof value === 'object') {
		return { type: 'object', title: key, sessionMutable: true };
	}
	return undefined;
}

/**
 * Builds a minimal session-mutable config schema from changed values.
 * Used when a restored session receives a ConfigChanged action before
 * the full schema has been hydrated. Properties whose value type isn't
 * representable in the config schema (e.g. `null`, `undefined`) are
 * omitted.
 */
export function buildMutableConfigSchema(config: Record<string, unknown>): Record<string, MutableConfigSchemaItem> {
	const properties: Record<string, MutableConfigSchemaItem> = {};
	for (const key of Object.keys(config)) {
		const property = buildMutableConfigSchemaItem(key, config[key]);
		if (property) {
			properties[key] = property;
		}
	}
	return properties;
}
