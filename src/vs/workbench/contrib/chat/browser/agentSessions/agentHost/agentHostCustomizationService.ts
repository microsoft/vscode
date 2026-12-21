/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../base/common/uri.js';
import { equals } from '../../../../../../base/common/arrays.js';
import { UriTemplate } from '../../../../../../base/common/uriTemplate.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { disposableTimeout, raceCancellation, raceCancellationError } from '../../../../../../base/common/async.js';
import { cancelOnDispose, CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../../../../base/common/errors.js';
import { StringSHA1 } from '../../../../../../base/common/hash.js';
import { Disposable, DisposableResourceMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { AgentHostMcpServers, AgentHostMcpServersConfigKey, IPermissionsValue } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import { readMcpServerLogsChannelTemplate } from '../../../../../../platform/agentHost/common/otlp/mcpServerLogsChannel.js';
import { iterateOtlpLogRecords, logLevelToOtlpLevelName, severityNumberToLogLevel, type IOtlpLogRecord } from '../../../../../../platform/agentHost/common/otlp/otlpLogEmitter.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { affectsAgentHostProviderPreference, IAgentConnection, isLocalAgentHostProviderDisabledByPolicy } from '../../../../../../platform/agentHost/common/agentService.js';
import { type AgentProvider, type IAgentPluginInstallation } from '../../../../../../platform/agentHost/common/agent.js';
import { readRuntimePluginEnablement, withRuntimePluginEnablement } from '../../../../../../platform/agentHost/common/meta/pluginEnablementMeta.js';
import { withCustomizationTeamProvided } from '../../../../../../platform/agentHost/common/meta/customizationTeamMeta.js';
import { getAgentHostCustomizationUri } from '../../../common/agentHostSessionCustomizations.js';
import { IAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { hasReadableCustomizationContent } from '../../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService, IAgentHostSessionResolution } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { getEffectiveAgents } from '../../../../../../platform/agentHost/common/customAgents.js';
import { readMcpServerConnectorName, readMcpServerControllingSetting, readMcpServerDisplayName, readMcpServerSource, readMcpServerSourcePlugin } from '../../../../../../platform/agentHost/common/meta/mcpCustomizationMeta.js';
import { readAgentToolFullReferenceName } from '../../../../../../platform/agentHost/common/meta/agentToolDefinitionMeta.js';
import { getCustomizationDisabledReason, isCustomizationEnabled, withCustomizationEnablement } from '../../../../../../platform/agentHost/common/customizationEnablement.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { AuthenticateTargetKind } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { CustomizationEnablementKind, CustomizationLoadStatus, CustomizationType, McpServerCustomization, McpServerStatus, type Customization, type CustomizationEnablement, type McpServerState, type PluginCustomization, type RootConfigState, type SessionState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { AgentCustomization, DEFAULT_CHAT_ID, ROOT_STATE_URI, StateComponents, getSessionChatResource, readSessionFolderPickerDecision, type ISessionFolderPickerDecision } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerConfiguration } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { canLog, ILogger, ILoggerService, ILogService, log, LogLevel } from '../../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { CopilotConnectorsError, ICopilotConnectorsService } from '../../aiCustomization/copilotConnectorsService.js';
import { getConnectorRowPresentation, isConnectorConnectAction } from '../../aiCustomization/connectorPresentation.js';
import { AuthenticationSession } from '../../../../../services/authentication/common/authentication.js';
import { localize } from '../../../../../../nls.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import type { IAgentFileToolInventoryEntry } from '../../../common/customizationHarnessService.js';
import { isUntitledChatSession } from '../../../common/model/chatUri.js';
import { IAgentHostUntitledProvisionalSessionService } from './agentHostUntitledProvisionalSessionService.js';
import { IAgentHostActiveClientService } from './agentHostActiveClientService.js';
import { IAgentHostMcpServer, setSessionMcpServerEnabled } from '../../../../sessions/common/agentHostSessionsProvider.js';
import { resolveMcpServerAuthentication, agentHostMcpServerId, autoAuthenticateMcpServer, authenticateCopilotConnectorCredential, type IAgentHostAuthenticateRequest } from './agentHostAuth.js';
import { IOutputService } from '../../../../../services/output/common/output.js';
import { IMcpService } from '../../../../../contrib/mcp/common/mcpTypes.js';
import { MCP } from '../../../../mcp/common/modelContextProtocol.js';
import { ContributionEnablementState } from '../../../common/enablement.js';
import { getLocalAgentHostSessionProvider, isLocalCopilotAgentHostSession } from './agentHostSessionUri.js';

export const IAgentHostCustomizationService = createDecorator<IAgentHostCustomizationService>('agentHostCustomizationService');

function scopedMcpServerId(sessionResource: URI, rawId: string): string {
	return `${sessionResource.authority}/${rawId}`;
}

export function getMcpServerDisplayLabel(server: Pick<IAgentHostMcpServer, 'name' | 'displayName'>): string {
	return server.displayName
		? localize('agentHost.mcpServer.connectorDisplayName', "{0} (Connector)", server.displayName)
		: server.name;
}

export interface IAgentHostCustomizationService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeCustomAgents: Event<void>;
	readonly onDidChangeCustomizations: Event<void>;
	getAgentFileToolInventory?(sessionResource: URI): readonly IAgentFileToolInventoryEntry[] | undefined;

	getCustomAgents(sessionResource: URI): readonly AgentCustomization[];

	getCustomizations(sessionResource: URI): readonly Customization[];
	/** Projects runtime plugin activation for the selected, host-advertised chat rather than the default chat. */
	resolveRuntimePluginEnablement?(sessionResource: URI, customizations: readonly Customization[]): Promise<readonly Customization[]>;
	/** Returns this client's plugin source, never a foreign client's filesystem resource. */
	getClientPluginUri(sessionResource: URI, plugin: Pick<PluginCustomization, 'uri' | 'clientId'>): URI | undefined;
	/** Maps a resource that the host published, such as a host plugin or a plugin's child, to the client's URI space. */
	getHostCustomizationUri(sessionResource: URI, uri: string): URI | undefined;

	/**
	 * Waits for {@link getCustomizations} to reflect the session's first state snapshot, or until the caller cancels or the subscription fails.
	 * The readiness wait is shared per session; callers choose their own cancellation or timeout policy.
	 * Returns whether a session-state snapshot is available.
	 */
	whenCustomizationsReady(sessionResource: URI, token?: CancellationToken): Promise<boolean>;

	/** The host's Folder picker decision, with its primary root in client URI space. Changes fire {@link onDidChangeCustomizations}. */
	getFolderPickerDecision(sessionResource: URI): ISessionFolderPickerDecision | undefined;

	/** The primary session root in host URI space. */
	getWorkingDirectory(sessionResource: URI): string | undefined;

	/** Ordered session roots in host URI space for protocol values and comparisons. */
	getWorkingDirectories(sessionResource: URI): readonly string[];

	/** The ordered roots in the client's URI space for filesystem access. */
	getClientWorkingDirectoryUris(sessionResource: URI): readonly URI[];

	/** Returns the host-advertised chat URI for the selected client chat resource. */
	getBackendChatResource?(sessionResource: URI): URI | undefined;

	/**
	 * Returns the MCP servers exposed by an agent-host session. Each entry
	 * carries the current status, a {@link IAgentHostMcpServer.setEnabled}
	 * method that dispatches the protocol-level toggle on behalf of the
	 * caller, and lifecycle actions. Per-server diagnostics are revealed via
	 * {@link showMcpServerLog}. Returns an empty array for sessions not
	 * backed by an agent host, or that don't expose any MCP servers.
	 */
	getMcpServers(sessionResource: URI): readonly IAgentHostMcpServer[];

	/** Returns host-wide permissions, or undefined when the host does not advertise writable permissions. */
	getHostPermissions(sessionResource: URI): IPermissionsValue | undefined;

	/** Updates host-wide permissions on the connection backing the session. */
	setHostPermissions(sessionResource: URI, permissions: IPermissionsValue): void;

	/**
	 * Adds (or replaces) an agent-host-level MCP server in the root config of
	 * the agent host backing `sessionResource`. The write is routed to the
	 * correct connection (local or remote) for that session. No-op for
	 * sessions not backed by an agent host.
	 */
	addMcpServer(sessionResource: URI, name: string, config: IMcpServerConfiguration): void;

	/**
	 * Runs interactive authentication for an auth-required MCP server in an
	 * agent-host session. A Copilot Connector-owned server is authorized through
	 * Copilot Connectors for the session account instead of an MCP token.
	 * Returns true only once the server leaves the authentication-required
	 * state; false when the session/server cannot be resolved, authentication
	 * did not complete, or the server asks for the same authentication again.
	 */
	authenticateMcpServer(sessionResource: URI, serverId: string): Promise<boolean>;

	/** Changes one scope while preserving all other explicit decisions. `null` removes the scope's decision so it inherits. */
	setCustomizationEnablement(sessionResource: URI, customizationId: string, currentEnablement: readonly CustomizationEnablement[] | undefined, kind: CustomizationEnablementKind, enabled: boolean | null): void;
	canSetRuntimePluginEnablement?(sessionResource: URI): boolean;
	setRuntimePluginEnablement?(sessionResource: URI, customizationId: string, scope: 'global' | 'repository', enabled: boolean | null): Promise<void>;

	/**
	 * Reveals the per-server MCP diagnostics Output channel for the server
	 * `serverId` in the agent-host session `sessionResource`, making its hidden
	 * logger visible first. The channel is an internal detail of this service --
	 * callers identify the server the same way they do for
	 * {@link authenticateMcpServer}. No-op when the session/server cannot be
	 * resolved.
	 */
	showMcpServerLog(sessionResource: URI, serverId: string, beforeShow?: () => Promise<void>): Promise<void>;
}

export class NullAgentHostCustomizationService implements IAgentHostCustomizationService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChangeCustomAgents = Event.None;
	readonly onDidChangeCustomizations = Event.None;
	getAgentFileToolInventory(_sessionResource: URI): readonly IAgentFileToolInventoryEntry[] | undefined {
		return undefined;
	}
	getCustomAgents(_sessionResource: URI): readonly AgentCustomization[] {
		return [];
	}
	getClientPluginUri(_sessionResource: URI, _plugin: Pick<PluginCustomization, 'uri' | 'clientId'>): URI | undefined {
		return undefined;
	}
	getHostCustomizationUri(_sessionResource: URI, _uri: string): URI | undefined {
		return undefined;
	}

	getCustomizations(_sessionResource: URI): readonly Customization[] {
		return [];
	}
	whenCustomizationsReady(_sessionResource: URI, _token?: CancellationToken): Promise<boolean> {
		return Promise.resolve(true);
	}
	getFolderPickerDecision(_sessionResource: URI): ISessionFolderPickerDecision | undefined {
		return undefined;
	}
	getWorkingDirectory(sessionResource: URI): string | undefined {
		return undefined;
	}
	getWorkingDirectories(_sessionResource: URI): readonly string[] {
		return [];
	}
	getClientWorkingDirectoryUris(_sessionResource: URI): readonly URI[] {
		return [];
	}
	getMcpServers(_sessionResource: URI): readonly IAgentHostMcpServer[] {
		return [];
	}
	getHostPermissions(_sessionResource: URI): IPermissionsValue | undefined {
		return undefined;
	}
	setHostPermissions(_sessionResource: URI, _permissions: IPermissionsValue): void {
		// no-op
	}

	addMcpServer(_sessionResource: URI, _name: string, _config: IMcpServerConfiguration): void {
		// no-op
	}
	authenticateMcpServer(_sessionResource: URI, _serverId: string): Promise<boolean> {
		return Promise.resolve(false);
	}
	setCustomizationEnablement(_sessionResource: URI, _customizationId: string, _currentEnablement: readonly CustomizationEnablement[] | undefined, _kind: CustomizationEnablementKind, _enabled: boolean | null): void {
		// no-op
	}
	async showMcpServerLog(_sessionResource: URI, _serverId: string, beforeShow?: () => Promise<void>): Promise<void> {
		await beforeShow?.();
	}
}

export interface IAgentHostCustomizationTarget {
	readonly backendSession: URI;
	readonly connection?: IAgentConnection;
	readonly defaultChatResource?: URI;
	readonly clientId?: string;
	readonly customizations: readonly Customization[];
	readonly resourceUris: IAgentHostResourceUriMapper;
	readonly folderPickerDecision?: ISessionFolderPickerDecision;
	readonly workingDirectory?: string;
	/** Host-space session roots used in protocol enablement decisions. */
	readonly workingDirectories?: readonly string[];
	/** Client-space roots, including provisional roots. */
	readonly clientWorkingDirectories?: readonly URI[];
	readonly rootConfig?: RootConfigState;
	isBundledMcpServer(pluginUri: string, serverName: string): boolean;
	authenticate(request: IAgentHostAuthenticateRequest): Promise<unknown>;
	handleMcpRequest?(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown>;
	setCustomizationEnablement(rawId: string, enablement: readonly CustomizationEnablement[]): void;
	setPluginEnabled?(provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI): Promise<void>;
	listPluginInstallations?(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginInstallation[]>;
	startMcpServer(rawId: string): Promise<void>;
	stopMcpServer(rawId: string): Promise<void>;
	backgroundMcpServer(rawId: string): Promise<void>;
	setRootConfigValue(property: string, value: unknown): void;
}

/** How an auth-required MCP server settled after authentication was supplied. */
const enum McpAuthenticationOutcome {
	Authenticated,
	/** The server asked for the same authentication again. */
	Rejected,
	Failed,
	TimedOut,
}

interface IMcpAuthenticationVerification {
	/** Marks the point after which an unchanged challenge is a verdict rather than a stale state. */
	settle(): void;
	readonly outcome: Promise<McpAuthenticationOutcome>;
}

const MCP_AUTHENTICATION_VERIFICATION_TIMEOUT_MS = 60_000;

interface IMcpAutoAuthenticationAttempt {
	readonly sessionResource: URI;
	readonly serverId: string;
	readonly challenge: string;
	tokenForwarded: boolean | undefined;
	restarted: boolean;
	rejected: boolean;
}

export abstract class AbstractAgentHostCustomizationService extends Disposable implements IAgentHostCustomizationService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeCustomAgents = this._register(new Emitter<void>());
	private readonly _onDidChangeCustomizations = this._register(new Emitter<void>());
	readonly onDidChangeCustomAgents: Event<void> = this._onDidChangeCustomAgents.event;
	readonly onDidChangeCustomizations: Event<void> = this._onDidChangeCustomizations.event;

	private readonly _mcpLogRegistry: AgentHostMcpServerLogRegistry;
	/** Sessions with advertised diagnostic logs or a revealed per-server Output channel. */
	private readonly _mcpDiagnosticSessions = new ResourceSet();
	private readonly _mcpAutoAuthentication = new Map<string, IMcpAutoAuthenticationAttempt>();
	private _copilotConnectorAuthorizationInstance: AgentHostCopilotConnectorAuthorization | undefined;
	private readonly _mcpAuthenticationVerifications = this._register(new DisposableStore());
	/** Connector sign-ins that can wait on browser consent, ended when their session or this service goes away. */
	private readonly _connectorSignIns = this._register(new DisposableResourceMap<DisposableStore>());
	/** Bounds how long Sign In waits for a server to leave the authentication-required state. */
	protected _mcpAuthenticationVerificationTimeoutMs = MCP_AUTHENTICATION_VERIFICATION_TIMEOUT_MS;

	protected constructor(
		protected readonly _instantiationService: IInstantiationService,
		protected readonly _logService: ILogService,
		private readonly _notificationService: INotificationService,
	) {
		super();
		this._mcpLogRegistry = this._register(this._instantiationService.createInstance(AgentHostMcpServerLogRegistry));
		this._register(this.onDidChangeCustomizations(() => this._recordMcpDiagnostics()));
	}

	protected abstract _resolveTarget(sessionResource: URI): IAgentHostCustomizationTarget | undefined;

	getCustomAgents(sessionResource: URI): readonly AgentCustomization[] {
		return getEffectiveAgents(this._resolveTarget(sessionResource)?.customizations);
	}

	getCustomizations(sessionResource: URI): readonly Customization[] {
		return this._resolveTarget(sessionResource)?.customizations ?? [];
	}

	/**
	 * Targets resolved by this base are backed by already-materialized provider
	 * state, so a snapshot is available as soon as the target resolves.
	 */
	whenCustomizationsReady(_sessionResource: URI, _token?: CancellationToken): Promise<boolean> {
		return Promise.resolve(false);
	}

	getFolderPickerDecision(sessionResource: URI): ISessionFolderPickerDecision | undefined {
		const target = this._resolveTarget(sessionResource);
		const decision = target?.folderPickerDecision;
		return decision?.primary && target
			? { ...decision, primary: target.resourceUris.fromAgentHost(URI.parse(decision.primary)).toString() }
			: decision;
	}

	getWorkingDirectory(sessionResource: URI): string | undefined {
		return this._resolveTarget(sessionResource)?.workingDirectory;
	}

	getWorkingDirectories(sessionResource: URI): readonly string[] {
		return this._resolveTarget(sessionResource)?.workingDirectories ?? [];
	}

	getClientWorkingDirectoryUris(sessionResource: URI): readonly URI[] {
		const target = this._resolveTarget(sessionResource);
		if (!target) {
			return [];
		}
		if (target.clientWorkingDirectories !== undefined) {
			return target.clientWorkingDirectories;
		}
		return target.workingDirectories?.map(root => target.resourceUris.fromAgentHost(URI.parse(root))) ?? [];
	}

	getClientPluginUri(sessionResource: URI, plugin: Pick<PluginCustomization, 'uri' | 'clientId'>): URI | undefined {
		const target = this._resolveTarget(sessionResource);
		return target && plugin.clientId !== undefined ? getAgentHostCustomizationUri(URI.parse(plugin.uri), target, plugin) : undefined;
	}

	getHostCustomizationUri(sessionResource: URI, uri: string): URI | undefined {
		const target = this._resolveTarget(sessionResource);
		return target ? getAgentHostCustomizationUri(URI.parse(uri), target) : undefined;
	}

	getMcpServers(sessionResource: URI): readonly IAgentHostMcpServer[] {
		const target = this._resolveTarget(sessionResource);
		if (!target) {
			return [];
		}
		this._trackMcpDiagnostics(sessionResource, target);
		return getPresentableMcpServerCustomizations(target.customizations)
			.map(({ server, plugin, isTopLevel }): IAgentHostMcpServer => {
				const source = URI.parse(server.uri);
				const clientPluginUri = plugin?.clientId !== undefined ? getAgentHostCustomizationUri(URI.parse(plugin.uri), target, plugin) : undefined;
				const channel = server.channel;
				const handleMcpRequest = target.handleMcpRequest;
				const runtimePlugin = plugin && readRuntimePluginEnablement(plugin);
				const waitingForSessionStart = runtimePlugin !== undefined && runtimePlugin.globalEnabled !== false
					&& runtimePlugin.effectiveEnabled === undefined && plugin?.load?.kind === CustomizationLoadStatus.Loading
					&& isCustomizationEnabled(server);
				return {
					id: scopedMcpServerId(sessionResource, server.id),
					name: server.name,
					skillBundle: server.children?.length && isCustomizationEnabled(server) && (!plugin || isCustomizationEnabled(plugin))
						? { id: server.id, count: server.children.length } : undefined,
					displayName: readMcpServerDisplayName(server),
					connectorName: readMcpServerConnectorName(server),
					source: readMcpServerSource(server),
					sourcePluginName: readMcpServerSourcePlugin(server),
					hostConfiguration: isTopLevel ? getHostMcpServerConfiguration(target.rootConfig, server.name) : undefined,
					controllingSettingId: readMcpServerControllingSetting(server),
					enabled: isCustomizationEnabled(server) && (!plugin || isCustomizationEnabled(plugin)),
					enablement: server.enablement,
					isPluginProvided: plugin !== undefined,
					pluginId: plugin?.id,
					isClientBundled: clientPluginUri !== undefined && target.isBundledMcpServer(clientPluginUri.toString(), server.name),
					owningPluginClientId: plugin?.clientId,
					disabledReason: getCustomizationDisabledReason(server, plugin),
					...(waitingForSessionStart ? { waitingForSessionStart: true } : {}),
					status: server.state.kind,
					authenticating: this._isAutoAuthenticatingMcpServer(sessionResource, target, server),
					state: server.state,
					sourceUri: source.scheme === 'mcp-top-level' || !hasReadableCustomizationContent(source) ? undefined : target.resourceUris.fromAgentHost(source),
					sourceRange: source.scheme === 'mcp-top-level' || !hasReadableCustomizationContent(source) ? undefined : server.range,
					logOutputChannelId: channelIdForMcpServer(sessionResource.toString(), server.id),
					setEnabled: enabled => setSessionMcpServerEnabled(target.connection, target.backendSession, server, enabled),
					start: () => target.startMcpServer(server.id),
					stop: () => target.stopMcpServer(server.id),
					...(server.state.kind === McpServerStatus.Starting && server.state.blocking ? { background: () => target.backgroundMcpServer(server.id) } : {}),
					...(channel && handleMcpRequest ? { listTools: () => listMcpServerTools(handleMcpRequest, channel) } : {}),
				};
			});
	}

	private _isAutoAuthenticatingMcpServer(sessionResource: URI, target: IAgentHostCustomizationTarget, server: McpServerCustomization): boolean {
		const key = `${sessionResource.toString()}\n${server.id}`;
		const state = server.state;
		let entry = this._mcpAutoAuthentication.get(key);
		if (entry) {
			this._updateMcpAutoAuthenticationAttempt(key, entry, state);
			entry = this._mcpAutoAuthentication.get(key);
		}
		if (state.kind !== McpServerStatus.AuthRequired) {
			return false;
		}
		if (isCopilotConnectorMcpServer(server)) {
			// Connector-owned servers use the session credential; only an explicit Connector authorization helps.
			return false;
		}
		const challenge = this._mcpAuthenticationChallenge(state);
		if (!entry || entry.challenge !== challenge) {
			entry = { sessionResource, serverId: server.id, challenge, tokenForwarded: undefined, restarted: false, rejected: false };
			this._mcpAutoAuthentication.set(key, entry);
			const currentEntry = entry;
			this._instantiationService.invokeFunction(autoAuthenticateMcpServer, {
				authenticate: request => target.authenticate(request) as ReturnType<IAgentConnection['authenticate']>,
			}, { scheme: sessionResource.scheme, authority: sessionResource.authority }, server.name, state, { kind: AuthenticateTargetKind.McpServer, session: target.backendSession.toString(), customizationId: server.id }).catch(err => {
				this._logService.warn(`[AgentHost] Failed to silently authenticate MCP server '${server.name}'`, err);
				return false;
			}).then(result => {
				if (!this._store.isDisposed && this._mcpAutoAuthentication.get(key) === currentEntry) {
					currentEntry.tokenForwarded = result;
					this._fireCustomizationsChanged();
				}
			});
		}
		return !entry.rejected && entry.tokenForwarded !== false;
	}

	private _reconcileMcpAutoAuthenticationAttempts(): void {
		for (const [key, entry] of this._mcpAutoAuthentication) {
			const target = this._resolveTarget(entry.sessionResource);
			if (!target) {
				continue;
			}
			const server = this._findMcpServer(target.customizations, entry.serverId);
			if (server) {
				this._updateMcpAutoAuthenticationAttempt(key, entry, server.state);
			} else {
				this._mcpAutoAuthentication.delete(key);
			}
		}
	}

	private _updateMcpAutoAuthenticationAttempt(key: string, entry: IMcpAutoAuthenticationAttempt, state: McpServerState): void {
		if (state.kind === McpServerStatus.AuthRequired) {
			if (!entry.restarted) {
				return;
			}
			if (entry.challenge === this._mcpAuthenticationChallenge(state)) {
				entry.rejected = true;
			} else {
				this._mcpAutoAuthentication.delete(key);
			}
		} else if (state.kind === McpServerStatus.Starting && entry.tokenForwarded !== false) {
			entry.restarted = true;
		} else {
			this._mcpAutoAuthentication.delete(key);
		}
	}

	private _mcpAuthenticationChallenge(state: Extract<McpServerState, { kind: McpServerStatus.AuthRequired }>): string {
		return JSON.stringify([
			state.reason,
			state.resource.resource,
			state.resource.resource_name,
			[...(state.resource.authorization_servers ?? [])].sort(),
			[...(state.resource.scopes_supported ?? [])].sort(),
			[...(state.requiredScopes ?? [])].sort(),
			state.oauthClient?.clientId,
			state.oauthClient?.clientSecret,
		]);
	}

	protected _getMcpLogSessionResource(resource: URI): URI {
		return resource;
	}

	showMcpServerLog(resource: URI, serverId: string, beforeShow?: () => Promise<void>): Promise<void> {
		const sessionResource = this._getMcpLogSessionResource(resource);
		const target = this._resolveTarget(sessionResource);
		if (!target) {
			return Promise.resolve();
		}
		const entry = flattenMcpServerCustomizations(target.customizations).find(({ server }) => scopedMcpServerId(resource, server.id) === serverId);
		if (!entry) {
			return Promise.resolve();
		}
		const { server } = entry;
		// Ensure the session is tracked and its channels exist, then reveal.
		this._trackMcpDiagnostics(sessionResource, target, true);
		const channelId = channelIdForMcpServer(sessionResource.toString(), server.id);
		return this._mcpLogRegistry.show(channelId, beforeShow);
	}

	/** Retains local Copilot MCP failures even if the server recovers before Output is opened. */
	protected _trackMcpDiagnostics(sessionResource: URI, target: Pick<IAgentHostCustomizationTarget, 'connection' | 'customizations'>, revealed = false): void {
		const servers = flattenMcpServerCustomizations(target.customizations);
		if (!revealed && !this._mcpDiagnosticSessions.has(sessionResource) && !servers.some(({ server }) => readMcpServerLogsChannelTemplate(server._meta) || (isLocalCopilotAgentHostSession(sessionResource) && server.state.kind === McpServerStatus.Error))) {
			return;
		}
		this._mcpDiagnosticSessions.add(sessionResource);
		// Containers republish without children while loading; only retire entries once the snapshot settles.
		const settled = target.customizations.every(customization => customization.type === CustomizationType.McpServer
			|| customization.children !== undefined && customization.load?.kind !== CustomizationLoadStatus.Loading);
		if (settled) {
			this._mcpLogRegistry.retainForSession(sessionResource, servers.map(({ server }) => server.id));
		}
		for (const { server, plugin } of servers) {
			this._mcpLogRegistry.record({ sessionResource, rawId: server.id, name: server.name, enabled: isCustomizationEnabled(server) && (!plugin || isCustomizationEnabled(plugin)), state: server.state, connection: target.connection, logsTemplate: readMcpServerLogsChannelTemplate(server._meta) });
		}
	}

	/** Re-records every tracked session's MCP server states (on any customizations change). */
	private _recordMcpDiagnostics(): void {
		for (const sessionResource of this._mcpDiagnosticSessions) {
			const target = this._resolveTarget(sessionResource);
			if (target) {
				this._trackMcpDiagnostics(sessionResource, target);
			}
		}
	}

	/** Stops mirroring and disposes all MCP diagnostics channels for a session that is going away. */
	protected _disposeMcpDiagnostics(sessionResource: URI): void {
		this._mcpDiagnosticSessions.delete(sessionResource);
		this._mcpLogRegistry.disposeForSession(sessionResource);
		this._connectorSignIns.deleteAndDispose(sessionResource);
		// Also drop the session's auth attempts.
		const prefix = `${sessionResource.toString()}\n`;
		for (const key of this._mcpAutoAuthentication.keys()) {
			if (key.startsWith(prefix)) {
				this._mcpAutoAuthentication.delete(key);
			}
		}
	}

	getHostPermissions(sessionResource: URI): IPermissionsValue | undefined {
		const rootConfig = this._resolveTarget(sessionResource)?.rootConfig;
		const permissionsSchema = rootConfig?.schema.properties[SessionConfigKey.Permissions];
		if (!rootConfig || !permissionsSchema || permissionsSchema.readOnly) {
			return undefined;
		}
		// The host validates permissions when it reads them, so use the published value as is.
		const value = rootConfig.values[SessionConfigKey.Permissions] as Partial<IPermissionsValue> | undefined;
		return { ...value, allow: value?.allow ?? [], deny: value?.deny ?? [] };
	}

	setHostPermissions(sessionResource: URI, permissions: IPermissionsValue): void {
		this._resolveTarget(sessionResource)?.setRootConfigValue(SessionConfigKey.Permissions, permissions);
	}

	addMcpServer(sessionResource: URI, name: string, config: IMcpServerConfiguration): void {
		const target = this._resolveTarget(sessionResource);
		const existingServers = target?.rootConfig?.values?.[AgentHostMcpServersConfigKey];
		if (!target || !target.rootConfig) {
			return;
		}
		const servers: AgentHostMcpServers = existingServers && typeof existingServers === 'object' && !Array.isArray(existingServers)
			? existingServers as AgentHostMcpServers
			: {};
		target.setRootConfigValue(AgentHostMcpServersConfigKey, {
			...servers,
			[name]: config,
		});
	}

	async authenticateMcpServer(sessionResource: URI, serverId: string): Promise<boolean> {
		const target = this._resolveTarget(sessionResource);
		if (!target) {
			this._logService.warn(`[AgentHost] Cannot authenticate MCP server '${serverId}': the session ${sessionResource.toString()} is not available`);
			status(localize('agentHost.mcpAuthenticationUnavailable', "The MCP server is no longer available for authentication."));
			return false;
		}
		const server = this._findMcpServer(target.customizations, serverId);
		if (!server || server.state.kind !== McpServerStatus.AuthRequired) {
			if (server) {
				this._logService.info(`[AgentHost] Not authenticating MCP server '${server.name}': it no longer requires authentication (${server.state.kind})`);
			} else {
				this._logService.warn(`[AgentHost] Cannot authenticate MCP server '${serverId}': the session no longer has this server`);
			}
			status(localize('agentHost.mcpAuthenticationNotPending', "The MCP server is no longer awaiting authentication."));
			return false;
		}
		const displayName = readMcpServerDisplayName(server);
		const label = getMcpServerDisplayLabel({ name: server.name, displayName });
		const challenge = this._mcpAuthenticationChallenge(server.state);
		status(localize('agentHost.mcpAuthenticating', "Authenticating {0}...", label));
		if (isCopilotConnectorMcpServer(server)) {
			return this._authorizeCopilotConnectorMcpServer(sessionResource, target, server, label, challenge);
		}
		try {
			await target.startMcpServer(server.id);
			const forwarded = await this._instantiationService.invokeFunction(resolveMcpServerAuthentication, server.state.resource, {
				target: { kind: AuthenticateTargetKind.McpServer, session: target.backendSession.toString(), customizationId: server.id },
				allowInteraction: true,
				logPrefix: '[AgentHost]',
				mcpServerId: agentHostMcpServerId(sessionResource.authority, server.name, server.state.resource.resource),
				mcpServerName: label,
				mcpServerUrl: server.state.resource.resource,
				oauthClient: server.state.oauthClient,
				scopes: server.state.requiredScopes ?? [],
				agentHost: { scheme: sessionResource.scheme, authority: sessionResource.authority },
				authenticate: request => target.authenticate(request),
			});
			if (!forwarded) {
				this._logService.info(`[AgentHost] No MCP token was forwarded for '${server.name}'; authentication was cancelled or no session could be resolved for ${server.state.resource.resource}`);
				status(localize('agentHost.mcpAuthenticationIncomplete', "Authentication for {0} did not complete.", label));
				return false;
			}
			// The token was handed over; the server has accepted it only once it leaves the auth-required state.
			const verification = this._verifyMcpAuthentication(sessionResource, server.id, challenge, false);
			verification.settle();
			return this._reportMcpAuthenticationOutcome(server, await verification.outcome);
		} catch (err) {
			if (isCancellationError(err)) {
				status(localize('agentHost.mcpAuthenticationCancelled', "Authentication for {0} was cancelled.", label));
			} else {
				this._logService.error(`[AgentHost] Failed to authenticate MCP server '${server.name}'`, err);
				this._notificationService.error(localize('agentHost.mcpAuthenticationFailed', "Unable to sign in to {0}: {1}", label, getErrorMessage(err)));
			}
			return false;
		}
	}

	/**
	 * Authorizes Copilot Connectors for the session account, rebinds the session credential that Connector-owned
	 * servers use, and restarts the Connector. Never creates a narrow session or forwards an MCP token.
	 */
	private async _authorizeCopilotConnectorMcpServer(sessionResource: URI, target: IAgentHostCustomizationTarget, server: McpServerCustomization, label: string, challenge: string): Promise<boolean> {
		const connectorName = readMcpServerConnectorName(server);
		let sessionSignIns = this._connectorSignIns.get(sessionResource);
		if (!sessionSignIns) {
			sessionSignIns = new DisposableStore();
			this._connectorSignIns.set(sessionResource, sessionSignIns);
		}
		const signIn = sessionSignIns.add(new DisposableStore());
		try {
			if (!await this._copilotConnectorAuthorization.authorize(label, connectorName, request => target.authenticate(request), cancelOnDispose(signIn))) {
				return false;
			}
		} finally {
			sessionSignIns.delete(signIn);
		}
		const verification = this._verifyMcpAuthentication(sessionResource, server.id, challenge, true);
		// Refresh queues behind work in every live session; the verification deadline and disposal still release Sign In.
		await Promise.race([this._copilotConnectorAuthorization.refresh(connectorName), verification.outcome]);
		verification.settle();
		const outcome = await verification.outcome;
		return this._reportMcpAuthenticationOutcome(server, outcome);
	}

	/** Created on first use, so hosts without Copilot Connectors never resolve its services. */
	private get _copilotConnectorAuthorization(): AgentHostCopilotConnectorAuthorization {
		this._copilotConnectorAuthorizationInstance ??= this._instantiationService.createInstance(AgentHostCopilotConnectorAuthorization);
		return this._copilotConnectorAuthorizationInstance;
	}

	private _reportMcpAuthenticationOutcome(server: McpServerCustomization, outcome: McpAuthenticationOutcome): boolean {
		const serverName = server.name;
		const label = getMcpServerDisplayLabel({ name: serverName, displayName: readMcpServerDisplayName(server) });
		switch (outcome) {
			case McpAuthenticationOutcome.Authenticated:
				this._logService.info(`[AgentHost] MCP server '${serverName}' accepted its authentication`);
				status(localize('agentHost.mcpAuthenticationSucceeded', "Authenticated {0}.", label));
				return true;
			case McpAuthenticationOutcome.Rejected:
				this._logService.warn(`[AgentHost] MCP server '${serverName}' asked for the same authentication again`);
				if (isCopilotConnectorMcpServer(server)) {
					this._copilotConnectorAuthorization.notifyStillUnauthorized(label);
				} else {
					status(localize('agentHost.mcpAuthenticationRejected', "{0} still requires authentication. Try authenticating again.", label));
				}
				return false;
			case McpAuthenticationOutcome.TimedOut:
				this._logService.info(`[AgentHost] MCP server '${serverName}' is still connecting; not reporting authentication success`);
				status(localize('agentHost.mcpAuthenticationConnecting', "{0} is still connecting. Authentication has not been confirmed.", label));
				return false;
			default:
				this._logService.info(`[AgentHost] MCP server '${serverName}' did not become available after authentication`);
				status(localize('agentHost.mcpAuthenticationIncomplete', "Authentication for {0} did not complete.", label));
				return false;
		}
	}

	/**
	 * Observes a server until it settles after authentication. Until {@link IMcpAuthenticationVerification.settle}
	 * the host may still be applying the authentication, so only readiness is conclusive. Afterwards a server that
	 * restarted and asks for the same authentication again rejected it; an unchanged challenge without a restart
	 * keeps waiting, because the host can defer applying it. Connector-owned servers can restart and fail again
	 * with the same credential, so they report success only once ready.
	 */
	private _verifyMcpAuthentication(sessionResource: URI, serverId: string, challenge: string, requireReady: boolean): IMcpAuthenticationVerification {
		const store = this._mcpAuthenticationVerifications.add(new DisposableStore());
		let done = false;
		let settled = false;
		let restarted = false;
		let evaluate: () => void = () => { };
		const outcome = new Promise<McpAuthenticationOutcome>(resolve => {
			const finish = (value: McpAuthenticationOutcome) => {
				if (!done) {
					done = true;
					resolve(value);
					this._mcpAuthenticationVerifications.delete(store);
				}
			};
			store.add(toDisposable(() => finish(McpAuthenticationOutcome.Failed)));
			evaluate = () => {
				if (done) {
					return;
				}
				const target = this._resolveTarget(sessionResource);
				const state = target && this._findMcpServer(target.customizations, serverId)?.state;
				if (state?.kind === McpServerStatus.Ready) {
					finish(McpAuthenticationOutcome.Authenticated);
				} else if (state?.kind === McpServerStatus.Starting) {
					restarted = true;
					if (settled && !requireReady) {
						finish(McpAuthenticationOutcome.Authenticated);
					}
				} else if (!settled) {
					return;
				} else if (state?.kind !== McpServerStatus.AuthRequired || this._mcpAuthenticationChallenge(state) !== challenge) {
					finish(McpAuthenticationOutcome.Failed);
				} else if (restarted) {
					finish(McpAuthenticationOutcome.Rejected);
				}
			};
			store.add(this.onDidChangeCustomizations(() => evaluate()));
			store.add(disposableTimeout(() => finish(McpAuthenticationOutcome.TimedOut), this._mcpAuthenticationVerificationTimeoutMs));
		});
		return {
			settle: () => {
				settled = true;
				evaluate();
			},
			outcome,
		};
	}

	setCustomizationEnablement(sessionResource: URI, customizationId: string, currentEnablement: readonly CustomizationEnablement[] | undefined, kind: CustomizationEnablementKind, enabled: boolean | null): void {
		const target = this._resolveTarget(sessionResource);
		if (!target) {
			this._logService.warn(`[AgentHostCustomizationService] Cannot change enablement for '${customizationId}' because its session is unavailable.`);
			return;
		}
		const customization = this._findCustomization(target.customizations, customizationId);
		if (!customization) {
			this._logService.warn(`[AgentHostCustomizationService] Cannot change enablement for unavailable customization '${customizationId}'.`);
			return;
		}
		if (readRuntimePluginEnablement(customization)) {
			throw new Error(localize('runtimePluginEnablementRequired', "Change this plugin through its owning runtime."));
		}
		if (enabled === null) {
			if (kind === CustomizationEnablementKind.Global) {
				throw new Error(localize('globalEnablementInheritanceUnsupported', "Global enablement must be enabled or disabled."));
			}
			target.setCustomizationEnablement(customization.id, withCustomizationEnablement(currentEnablement, kind, undefined));
			return;
		}
		const entry = kind === CustomizationEnablementKind.Workspace
			? this._workspaceEnablementEntry(target, enabled)
			: { kind, enabled };
		if (!entry) {
			this._logService.warn(`[AgentHostCustomizationService] Cannot set workspace enablement for '${customizationId}' without a working directory.`);
			return;
		}
		target.setCustomizationEnablement(customization.id, withCustomizationEnablement(currentEnablement, kind, entry));
	}

	canSetRuntimePluginEnablement(sessionResource: URI): boolean {
		return this._resolveTarget(sessionResource)?.setPluginEnabled !== undefined;
	}

	async resolveRuntimePluginEnablement(sessionResource: URI, customizations: readonly Customization[]): Promise<readonly Customization[]> {
		const providers = new Set(customizations.map(customization => readRuntimePluginEnablement(customization)?.provider).filter(provider => provider !== undefined));
		if (providers.size === 0) {
			return customizations;
		}
		const target = this._resolveTarget(sessionResource);
		const chat = this.getBackendChatResource(sessionResource);
		const failedProviders = new Set<string>();
		const inventories = new Map(await Promise.all([...providers].map(async provider => {
			try {
				return [provider, await target?.listPluginInstallations?.(provider, target.backendSession, chat)] as const;
			} catch (error) {
				this._logService.warn(`[AgentHostCustomizationService] Failed to read runtime plugin inventory for '${provider}'`, error);
				failedProviders.add(provider);
				return [provider, undefined] as const;
			}
		})));
		return customizations.map(customization => {
			const runtime = readRuntimePluginEnablement(customization);
			if (customization.type !== CustomizationType.Plugin || !runtime) {
				return customization;
			}
			if (target && !target.listPluginInstallations && chat && target.defaultChatResource
				&& isEqual(chat, target.defaultChatResource) && runtime.effectiveEnabled !== undefined) {
				return customization;
			}
			const matches = inventories.get(runtime.provider)?.filter(installation =>
				(installation.directSourceId ?? `${installation.name}@${installation.marketplace}`) === runtime.plugin);
			const installation = matches?.length === 1 ? matches[0] : undefined;
			const effectiveEnabled = chat ? installation?.effectiveEnabled : undefined;
			const load = failedProviders.has(runtime.provider)
				? { kind: CustomizationLoadStatus.Error, message: localize('runtimePluginInventoryFailed', "Plugin activation could not be determined because runtime plugin inventory is unavailable.") } as const
				: matches?.length === 0
					? { kind: CustomizationLoadStatus.Error, message: localize('runtimePluginMissing', "This plugin is no longer installed.") } as const
					: customization.load?.kind === CustomizationLoadStatus.Error ? customization.load
						: { kind: effectiveEnabled === undefined ? CustomizationLoadStatus.Loading : CustomizationLoadStatus.Loaded } as const;
			const meta = withRuntimePluginEnablement(customization._meta, {
				...runtime,
				globalEnabled: installation?.enabled ?? runtime.globalEnabled,
				managedDesiredEnabled: installation ? installation.managedDesiredEnabled : runtime.managedDesiredEnabled,
				effectiveEnabled,
				repositoryEnabled: installation?.repositoryEnabled,
			});
			return {
				...customization,
				load,
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: effectiveEnabled ?? false }],
				// The inventory is newer than the published customization, so it decides Team provenance when it lists the plugin.
				_meta: installation ? withCustomizationTeamProvided(meta, installation.team) : meta,
			};
		});
	}

	async setRuntimePluginEnablement(sessionResource: URI, customizationId: string, scope: 'global' | 'repository', enabled: boolean | null): Promise<void> {
		if (scope === 'global' && enabled === null) {
			throw new Error(localize('runtimePluginGlobalInheritanceUnsupported', "Global plugin enablement must be enabled or disabled."));
		}
		const target = this._resolveTarget(sessionResource);
		const customization = target?.customizations.find(customization => customization.type === CustomizationType.Plugin && customization.id === customizationId);
		const runtime = customization && readRuntimePluginEnablement(customization);
		if (!target?.setPluginEnabled || !customization || !runtime) {
			throw new Error(localize('runtimePluginEnablementUnavailable', "Plugin enablement is unavailable on this host."));
		}
		if (runtime.managedDesiredEnabled !== undefined) {
			throw new Error(localize('runtimePluginEnablementManaged', "This plugin is managed by your organization."));
		}
		const [resolved] = await this.resolveRuntimePluginEnablement(sessionResource, [customization]);
		const currentRuntime = readRuntimePluginEnablement(resolved);
		if (currentRuntime?.effectiveEnabled === undefined) {
			throw new Error(localize('runtimePluginEnablementPending', "Plugin enablement is unavailable until this chat's session is ready."));
		}
		if (currentRuntime.managedDesiredEnabled !== undefined) {
			throw new Error(localize('runtimePluginEnablementManaged', "This plugin is managed by your organization."));
		}
		const chat = this.getBackendChatResource?.(sessionResource);
		if (scope === 'repository' && (!currentRuntime.repositorySupported || !chat || enabled === null && currentRuntime.repositoryEnabled === undefined)) {
			throw new Error(localize('runtimePluginRepositoryUnavailable', "Repository plugin enablement requires a supported plugin and an initialized chat."));
		}
		await target.setPluginEnabled(runtime.provider, runtime.plugin, enabled, scope, target.backendSession, chat);
	}

	getBackendChatResource(_sessionResource: URI): URI | undefined {
		return undefined;
	}

	private _workspaceEnablementEntry(target: IAgentHostCustomizationTarget, enabled: boolean): CustomizationEnablement | undefined {
		const workingDirectory = target.workingDirectories?.[0] ?? target.workingDirectory;
		return workingDirectory ? { kind: CustomizationEnablementKind.Workspace, uri: workingDirectory, enabled } : undefined;
	}

	protected _fireCustomAgentsChanged(): void {
		this._onDidChangeCustomAgents.fire();
	}

	protected _fireCustomizationsChanged(): void {
		this._reconcileMcpAutoAuthenticationAttempts();
		this._onDidChangeCustomizations.fire();
	}

	private _findMcpServer(customizations: readonly Customization[], serverId: string): McpServerCustomization | undefined {
		for (const { server } of flattenMcpServerCustomizations(customizations)) {
			if (server.id === serverId || this._isScopedMcpServerIdForRawId(serverId, server.id)) {
				return server;
			}
		}
		return undefined;
	}

	private _findCustomization(customizations: readonly Customization[], customizationId: string): { readonly id: string; readonly _meta?: Record<string, unknown> } | undefined {
		for (const customization of customizations) {
			if (customization.id === customizationId || this._isScopedMcpServerIdForRawId(customizationId, customization.id)) {
				return customization;
			}
			const child = (customization.type !== CustomizationType.McpServer ? customization.children : undefined)?.find(child => child.id === customizationId || this._isScopedMcpServerIdForRawId(customizationId, child.id));
			if (child) {
				return child;
			}
		}
		return undefined;
	}

	private _isScopedMcpServerIdForRawId(serverId: string, rawId: string): boolean {
		const separator = serverId.indexOf('/');
		return separator >= 0 && serverId.slice(separator + 1) === rawId;
	}
}

/**
 * Whether the host reports a server as owned by a Copilot Connector. Only the host can tell, from the runtime's
 * Connector state: a challenge that asks for the Connector scope may come from any server given a
 * Connector-authorized credential, such as the built-in GitHub MCP server asking to step up that credential.
 */
function isCopilotConnectorMcpServer(server: McpServerCustomization): boolean {
	return readMcpServerConnectorName(server) !== undefined;
}

/** Runs Copilot Connector authorization for a Connector-owned MCP server on behalf of its Sign In. */
class AgentHostCopilotConnectorAuthorization {

	constructor(
		@ICopilotConnectorsService private readonly _copilotConnectorsService: ICopilotConnectorsService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) { }

	/**
	 * Authorizes Connectors for the same account and forwards the resulting Copilot credential to the host, so it
	 * is the credential Connector requests use before the Connector restarts. A Connector whose own connection the
	 * catalog reports as broken or missing is connected again first, because no credential can repair that.
	 */
	async authorize(label: string, connectorName: string | undefined, authenticate: Parameters<typeof authenticateCopilotConnectorCredential>[2], token: CancellationToken): Promise<boolean> {
		// `authorize` rejects with a CancellationError when connectors are disabled, which would otherwise look like
		// a dismissed sign-in. Offer to enable them instead (#346107).
		while (this._configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) !== true) {
			if (this._configurationService.inspect<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled).policyValue === false) {
				// Locked off by policy: enabling cannot work, so explain instead of offering the action.
				this._notificationService.notify({
					severity: Severity.Warning,
					message: localize('agentHost.mcpConnectorsPolicyDisabled', "{0} requires Copilot connectors, but Copilot connectors are disabled by your organization's policy.", label),
				});
				this._logService.info(`[AgentHost] Copilot Connector authorization for ${label} was blocked by policy`);
				return false;
			}
			if (!await this._promptToEnableConnectors(label)) {
				status(localize('agentHost.mcpAuthenticationCancelled', "Authentication for {0} was cancelled.", label));
				this._logService.info(`[AgentHost] Copilot Connector authorization for ${label} was cancelled`);
				return false;
			}
		}
		let authorized: AuthenticationSession;
		try {
			// Each step can wait on work that does not observe the token, such as session reconciliation.
			authorized = await raceCancellationError(this._copilotConnectorsService.authorize(CancellationToken.None), token);
			const connector = connectorName === undefined ? undefined : (await raceCancellationError(this._copilotConnectorsService.refresh(token), token)).find(connector => connector.name === connectorName);
			if (connector && isConnectorConnectAction(getConnectorRowPresentation(connector).action)) {
				await raceCancellationError(this._copilotConnectorsService.connect(connector.name, token), token);
			}
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
		} catch (error) {
			if (isCancellationError(error)) {
				status(localize('agentHost.mcpAuthenticationCancelled', "Authentication for {0} was cancelled.", label));
				this._logService.info(`[AgentHost] Copilot Connector authorization for ${label} was cancelled`);
			} else {
				this._logService.warn(`[AgentHost] Copilot Connector authorization for ${label} failed`, error);
				this._notificationService.notify({
					severity: Severity.Error,
					message: error instanceof CopilotConnectorsError
						? error.message
						: localize('agentHost.mcpConnectorAuthorizationFailed', "Could not authorize Copilot connectors for {0}: {1}", label, getErrorMessage(error)),
				});
			}
			return false;
		}
		try {
			await this._instantiationService.invokeFunction(authenticateCopilotConnectorCredential, authorized.id, authenticate);
		} catch (error) {
			// Session change handling forwards the credential as well; the restart below still applies it.
			this._logService.warn(`[AgentHost] Failed to forward the Copilot credential after authorizing connectors for ${label}`, error);
		}
		return true;
	}

	private _promptToEnableConnectors(label: string): Promise<boolean> {
		return new Promise<boolean>(resolve => {
			this._notificationService.prompt(
				Severity.Warning,
				localize('agentHost.mcpConnectorsDisabled', "{0} requires Copilot connectors, but Copilot connectors are disabled.", label),
				[{
					label: localize('agentHost.mcpConnectorsEnable', "Enable Copilot Connectors"),
					run: async () => {
						try {
							await this._configurationService.updateValue(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled, true);
							resolve(this._configurationService.getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) === true);
						} catch (error) {
							this._notificationService.error(getErrorMessage(error));
							resolve(false);
						}
					},
				}],
				{ onCancel: () => resolve(false) });
		});
	}

	async refresh(connectorName: string | undefined): Promise<void> {
		try {
			await this._copilotConnectorsService.refreshAgentHostSessions(connectorName);
		} catch (error) {
			this._logService.warn(`[AgentHost] Failed to refresh Copilot Connector sessions`, error);
		}
	}

	notifyStillUnauthorized(label: string): void {
		this._notificationService.notify({
			severity: Severity.Warning,
			message: localize('agentHost.mcpConnectorStillUnauthorized', "{0} still cannot access Copilot connectors. Authorize Copilot connectors with the same GitHub account that you use for GitHub Copilot, then sign in again.", label),
		});
	}
}

async function listMcpServerTools(handleMcpRequest: NonNullable<IAgentHostCustomizationTarget['handleMcpRequest']>, channel: string): Promise<readonly MCP.Tool[]> {
	const tools: MCP.Tool[] = [];
	let cursor: string | undefined;
	do {
		const result = await handleMcpRequest(channel, 'tools/list', cursor ? { cursor } : {}) as MCP.ListToolsResult;
		tools.push(...result.tools);
		cursor = result.nextCursor;
	} while (cursor);
	return tools;
}

/** One MCP server customization, with the position it was published at. */
export interface IMcpServerCustomizationEntry {
	readonly server: McpServerCustomization;
	/**
	 * The plugin that declares this server. Absent both for a server published at the top level
	 * and for one declared by a {@link CustomizationType.Directory} container, so it says nothing
	 * about where in the tree the server sits -- use {@link isTopLevel} for that.
	 */
	readonly plugin?: PluginCustomization;
	/** Whether the agent host published this server as a customization of the session itself. */
	readonly isTopLevel: boolean;
}

/** Every MCP server customization in a session, including duplicates of the same server. */
export function flattenMcpServerCustomizations(customizations: readonly Customization[]): readonly IMcpServerCustomizationEntry[] {
	return customizations.flatMap((customization): IMcpServerCustomizationEntry[] => customization.type === CustomizationType.McpServer
		? [{ server: customization, isTopLevel: true }]
		: customization.children?.filter(child => child.type === CustomizationType.McpServer).map(server => ({
			server,
			plugin: customization.type === CustomizationType.Plugin ? customization : undefined,
			isTopLevel: false,
		})) ?? []);
}

/**
 * The MCP servers to *show* for a session: one entry per server.
 *
 * A session can carry two customizations for one server: the declaration, published as a child of
 * whatever declared it, and a top-level entry the agent host mints for a server the SDK reports
 * before that child resolves by name. A child is dropped when a top-level customization already
 * speaks for its name, because the top-level copy is the one the host keeps live and resolves for
 * lifecycle and enablement.
 *
 * Tree position is the signal, not the shape of the minted id and not the absence of an owning
 * plugin -- a directory-declared child has none either. Only presentation dedupes; lookups
 * elsewhere walk every customization, so an id from either copy still resolves. Servers of the
 * same name from different containers are left alone, because they are different servers.
 */
export function getPresentableMcpServerCustomizations(customizations: readonly Customization[]): readonly IMcpServerCustomizationEntry[] {
	const entries = flattenMcpServerCustomizations(customizations);
	const topLevelNames = new Set<string>();
	for (const entry of entries) {
		if (entry.isTopLevel) {
			topLevelNames.add(entry.server.name);
		}
	}
	if (topLevelNames.size === 0) {
		return entries;
	}
	return entries.filter(entry => entry.isTopLevel || !topLevelNames.has(entry.server.name));
}

/**
 * Reads the definition the agent host's own MCP server configuration holds for `serverName`. Such
 * servers have no configuration file, so the runtime reports no source for them.
 */
function getHostMcpServerConfiguration(rootConfig: RootConfigState | undefined, serverName: string): IMcpServerConfiguration | undefined {
	const servers = rootConfig?.values[AgentHostMcpServersConfigKey];
	if (!servers || typeof servers !== 'object' || Array.isArray(servers) || !Object.hasOwn(servers, serverName)) {
		return undefined;
	}
	const configuration: unknown = (servers as Record<string, unknown>)[serverName];
	return configuration && typeof configuration === 'object' && !Array.isArray(configuration) ? configuration as IMcpServerConfiguration : undefined;
}

function hasSessionSnapshot(subscription: IAgentSubscription<SessionState>): boolean {
	return subscription.value !== undefined && !(subscription.value instanceof Error);
}

/**
 * A live session-state subscription plus the memoized readiness wait shared by
 * every {@link WorkbenchAgentHostCustomizationService.whenCustomizationsReady}
 * caller for that subscription.
 */
interface ISessionStateSubscriptionEntry extends IDisposable {
	readonly connection: IAgentConnection;
	readonly backendSession: URI;
	readonly sub: IAgentSubscription<SessionState>;
	readonly token: CancellationToken;
	readiness?: Promise<void>;
}

export class WorkbenchAgentHostCustomizationService extends AbstractAgentHostCustomizationService {

	private readonly _sessionStateSubscriptions = this._register(new DisposableResourceMap<ISessionStateSubscriptionEntry>());

	constructor(
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@IAgentHostUntitledProvisionalSessionService private readonly _provisionalSessionService: IAgentHostUntitledProvisionalSessionService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService logService: ILogService,
		@IChatService private readonly _chatService: IChatService,
		@IAgentHostActiveClientService private readonly _activeClientService: IAgentHostActiveClientService,
		@IMcpService private readonly _mcpService: IMcpService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INotificationService notificationService: INotificationService,
	) {
		super(instantiationService, logService, notificationService);

		this._register(this._connectionsService.ambientConnection.onDidAction(envelope => {
			switch (envelope.action.type) {
				case ActionType.SessionCustomizationsChanged:
				case ActionType.SessionCustomizationUpdated:
				case ActionType.SessionMcpServerStateChanged:
					this._fireCustomizationsChanged();
					this._fireCustomAgentsChanged();
					break;
				case ActionType.SessionCustomizationToggled:
					if (!envelope.rejectionReason) {
						this._syncClientMcpEnablement(envelope.channel, envelope.action.id, envelope.action.enablement);
					}
					this._fireCustomizationsChanged();
					this._fireCustomAgentsChanged();
					break;
			}
		}));
		this._register(this._provisionalSessionService.onDidChange(sessionResource => {
			const existing = this._sessionStateSubscriptions.get(sessionResource);
			const currentBackend = this._provisionalSessionService.get(sessionResource);
			if (existing && existing.backendSession.toString() !== currentBackend?.toString()) {
				this._disposeMcpDiagnostics(sessionResource);
			}
			this._sessionStateSubscriptions.deleteAndDispose(sessionResource);
			this._fireCustomizationsChanged();
			this._fireCustomAgentsChanged();
		}));
		this._register(this._chatService.onDidDisposeSession(e => {
			for (const sessionResource of e.sessionResources) {
				this._sessionStateSubscriptions.deleteAndDispose(sessionResource);
				this._disposeMcpDiagnostics(sessionResource);
			}
			this._fireCustomizationsChanged();
			this._fireCustomAgentsChanged();
		}));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (!affectsAgentHostProviderPreference(e, false)) {
				return;
			}
			for (const sessionResource of this._sessionStateSubscriptions.keys()) {
				if (this._isDisabledByPolicy(sessionResource)) {
					this._sessionStateSubscriptions.deleteAndDispose(sessionResource);
					this._disposeMcpDiagnostics(sessionResource);
				}
			}
			this._fireCustomizationsChanged();
			this._fireCustomAgentsChanged();
		}));
	}

	private _syncClientMcpEnablement(channel: string, customizationId: string, enablement: readonly CustomizationEnablement[]): void {
		const global = enablement.find(entry => entry.kind === CustomizationEnablementKind.Global);
		if (!global) {
			return;
		}
		const subscription = [...this._sessionStateSubscriptions.values()]
			.find(entry => entry.backendSession.toString() === channel);
		const value = subscription?.sub.value;
		const state = value && !(value instanceof Error) ? value : subscription?.sub.verifiedValue;
		const entry = flattenMcpServerCustomizations(state?.customizations ?? [])
			.find(candidate => candidate.server.id === customizationId);
		const pluginUri = entry?.plugin && subscription ? getAgentHostCustomizationUri(URI.parse(entry.plugin.uri), subscription.connection, entry.plugin) : undefined;
		if (!entry || (entry.plugin && (entry.plugin.clientId !== subscription?.connection.clientId || !pluginUri || !this._activeClientService.isBundledMcpServer(pluginUri.toString(), entry.server.name)))) {
			return;
		}
		const localServers = this._mcpService.servers.get()
			.filter(server => server.definition.id === entry.server.name || server.definition.label === entry.server.name);
		if (localServers.length === 0) {
			return;
		}
		if (localServers.length > 1) {
			this._logService.warn(`[AgentHostCustomizationService] Cannot synchronize global enablement for '${entry.server.name}' because multiple local MCP servers match.`);
			return;
		}
		// Every toggle carries the global decision, so only mirror a change, and only the global
		// level: a profile state would also clear the local workspace decision and select a collision winner.
		const model = this._mcpService.enablementModel;
		const id = localServers[0].definition.id;
		if (model.readProfileEnabled(id) === global.enabled) {
			return;
		}
		if (model.setGlobalEnabled) {
			model.setGlobalEnabled(id, global.enabled);
		} else {
			model.setEnabled(id, global.enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile);
		}
	}

	protected override _resolveTarget(sessionResource: URI): IAgentHostCustomizationTarget | undefined {
		const target = this._resolveSessionTarget(sessionResource);
		if (!target) {
			return undefined;
		}
		const subscription = this._ensureSessionStateSubscription(sessionResource, target)?.sub;
		const subscriptionValue = subscription?.value;
		const sessionState = subscriptionValue && !(subscriptionValue instanceof Error) ? subscriptionValue : subscription?.verifiedValue;
		const provisionalWorkingDirectories = sessionState ? undefined : this._provisionalSessionService.getProvisionalWorkingDirectories(sessionResource);
		const workingDirectories = sessionState?.workingDirectories ?? provisionalWorkingDirectories?.map(root => target.connection.resourceUris.toAgentHost(root).toString()) ?? [];
		const clientWorkingDirectories = provisionalWorkingDirectories ?? workingDirectories.map(directory => target.connection.resourceUris.fromAgentHost(URI.parse(directory)));
		const rootState = target.connection.rootState.value;
		const channel = target.backendSession.toString();
		const defaultChatResource = sessionState && getSessionChatResource(sessionState, DEFAULT_CHAT_ID, sessionState.defaultChat);
		return {
			backendSession: target.backendSession,
			connection: target.connection,
			defaultChatResource: defaultChatResource ? URI.parse(defaultChatResource.toString()) : undefined,
			clientId: target.connection.clientId,
			customizations: sessionState?.customizations ?? [],
			resourceUris: target.connection.resourceUris,
			folderPickerDecision: readSessionFolderPickerDecision(sessionState?._meta),
			workingDirectory: workingDirectories[0],
			workingDirectories,
			clientWorkingDirectories,
			rootConfig: rootState && !(rootState instanceof Error) ? rootState.config : undefined,
			isBundledMcpServer: (pluginUri, serverName) => this._activeClientService.isBundledMcpServer(pluginUri, serverName),
			authenticate: request => target.connection.authenticate(request),
			handleMcpRequest: (channel, method, params) => target.connection.handleMcpRequest(channel, method, params),
			setCustomizationEnablement: (rawId, enablement) => {
				target.connection.dispatch(channel, {
					type: ActionType.SessionCustomizationToggled,
					id: rawId,
					enablement: enablement.map(entry => entry.kind === CustomizationEnablementKind.Workspace
						? { ...entry, uri: target.connection.resourceUris.toAgentHost(URI.parse(entry.uri)).toString() }
						: entry),
				});
			},
			setPluginEnabled: target.connection.setPluginEnabled
				? (provider, plugin, enabled, scope, session, chat) => target.connection.setPluginEnabled!(provider, plugin, enabled, scope, session, chat)
				: undefined,
			listPluginInstallations: target.connection.listPluginInstallations
				? (provider, session, chat) => target.connection.listPluginInstallations!(provider, session, chat)
				: undefined,
			startMcpServer: rawId => {
				target.connection.dispatch(channel, {
					type: ActionType.SessionMcpServerStartRequested,
					id: rawId,
				});
				return Promise.resolve();
			},
			stopMcpServer: rawId => {
				target.connection.dispatch(channel, {
					type: ActionType.SessionMcpServerStopRequested,
					id: rawId,
				});
				return Promise.resolve();
			},
			backgroundMcpServer: rawId => {
				target.connection.dispatch(channel, {
					type: ActionType.SessionMcpServerBackgroundRequested,
					id: rawId,
				});
				return Promise.resolve();
			},
			setRootConfigValue: (property, value) => {
				target.connection.dispatch(ROOT_STATE_URI, {
					type: ActionType.RootConfigChanged,
					config: { [property]: value },
				});
			}
		};
	}

	/**
	 * Session state arrives asynchronously over the protocol, so a freshly
	 * created subscription reports `undefined` until its first snapshot lands.
	 *
	 * The wait is memoized per subscription so that callers can apply their own
	 * cancellation or timeout policy without affecting other consumers.
	 */
	override async whenCustomizationsReady(sessionResource: URI, token: CancellationToken = CancellationToken.None): Promise<boolean> {
		const target = this._resolveSessionTarget(sessionResource);
		if (!target) {
			return false;
		}

		const entry = this._ensureSessionStateSubscription(sessionResource, target);
		if (!entry || entry.sub.value !== undefined) {
			return !!entry && hasSessionSnapshot(entry.sub);
		}

		// Each caller races the shared wait against its own token, so one
		// cancellation cannot settle the wait for the others.
		entry.readiness ??= this._awaitFirstSnapshot(entry.sub, entry.token);
		await raceCancellation(entry.readiness, token);
		return this._sessionStateSubscriptions.get(sessionResource) === entry && hasSessionSnapshot(entry.sub);
	}

	getAgentFileToolInventory(sessionResource: URI): readonly IAgentFileToolInventoryEntry[] | undefined {
		const target = this._resolveSessionTarget(sessionResource);
		const entry = target ? this._ensureSessionStateSubscription(sessionResource, target) : undefined;
		const value = entry?.sub.value;
		const state = value && !(value instanceof Error) ? value : entry?.sub.verifiedValue;
		if (!state) {
			return undefined;
		}
		const tools = new Map<string, IAgentFileToolInventoryEntry>();
		for (const client of state.activeClients) {
			for (const tool of client.tools) {
				const referenceName = readAgentToolFullReferenceName(tool) ?? tool.name;
				tools.set(referenceName, {
					name: referenceName,
					...(tool.description ? { description: tool.description } : {}),
					availability: 'available',
				});
			}
		}
		for (const server of this.getMcpServers(sessionResource)) {
			tools.set(`${server.name}/*`, {
				name: `${server.name}/*`,
				availability: !server.enabled
					? 'disabled'
					: server.status === McpServerStatus.Ready ? 'available' : 'unavailable',
			});
		}
		return [...tools.values()];
	}

	override getBackendChatResource(sessionResource: URI): URI | undefined {
		const owningSession = sessionResource.with({ fragment: null });
		const target = this._resolveSessionTarget(owningSession);
		const entry = target ? this._ensureSessionStateSubscription(owningSession, target) : undefined;
		if (!entry) {
			return undefined;
		}
		const value = entry.sub.value;
		const state = value && !(value instanceof Error) ? value : entry.sub.verifiedValue;
		const resource = state && getSessionChatResource(state, sessionResource.fragment || DEFAULT_CHAT_ID, state.defaultChat);
		return resource ? URI.parse(resource.toString()) : undefined;
	}

	private async _awaitFirstSnapshot(subscription: IAgentSubscription<SessionState>, token: CancellationToken): Promise<void> {
		const store = new DisposableStore();
		try {
			const firstSnapshot = new Promise<void>(resolve => {
				store.add(subscription.onDidChange(() => resolve()));
				const onDidError = subscription.onDidError;
				if (onDidError) {
					store.add(onDidError(() => resolve()));
				}
			});
			await raceCancellation(firstSnapshot, token);
		} finally {
			store.dispose();
		}
	}

	private _ensureSessionStateSubscription(sessionResource: URI, target: IAgentHostSessionResolution): ISessionStateSubscriptionEntry | undefined {
		const existing = this._sessionStateSubscriptions.get(sessionResource);
		if (existing?.backendSession.toString() === target.backendSession.toString() && existing.connection === target.connection) {
			return existing;
		}

		const store = new DisposableStore();
		const ref = store.add(target.connection.getSubscription(StateComponents.Session, target.backendSession, 'AgentHostCustomizationService'));
		const sub = ref.object;
		const recordMcpDiagnostics = () => {
			const value = sub.value;
			const state = value && !(value instanceof Error) ? value : sub.verifiedValue;
			this._trackMcpDiagnostics(sessionResource, { connection: target.connection, customizations: state?.customizations ?? [] });
		};
		let previousState = sub.value instanceof Error ? sub.verifiedValue : sub.value;
		store.add(Event.any(sub.onDidChange, sub.onDidError ?? Event.None)(() => {
			const state = sub.value instanceof Error ? sub.verifiedValue : sub.value;
			if (state === previousState || (state && previousState
				&& state.customizations === previousState.customizations
				&& state.workingDirectories === previousState.workingDirectories
				&& state.activeClients === previousState.activeClients
				&& state.defaultChat === previousState.defaultChat
				&& equals(state.chats, previousState.chats, (a, b) => a.resource === b.resource)
				&& state._meta === previousState._meta)) {
				return;
			}
			previousState = state;
			recordMcpDiagnostics();
			this._fireCustomizationsChanged();
			this._fireCustomAgentsChanged();
		}));
		// A new generation starts with no memoized readiness, so the untitled →
		// real rebind that backs a first send always gets a full wait.
		const entry: ISessionStateSubscriptionEntry = {
			connection: target.connection,
			backendSession: target.backendSession,
			sub,
			token: cancelOnDispose(store),
			dispose: () => store.dispose(),
		};
		this._sessionStateSubscriptions.set(sessionResource, entry);
		recordMcpDiagnostics();
		return entry;
	}

	/**
	 * Resolves a chat session resource to the backend agent-session URI plus
	 * the {@link IAgentConnection} (local or remote) that owns it. Returns
	 * `undefined` for sessions not backed by an agent host.
	 */
	private _resolveSessionTarget(sessionResource: URI): IAgentHostSessionResolution | undefined {
		if (this._isDisabledByPolicy(sessionResource)) {
			return undefined;
		}
		const provisionalSession = this._provisionalSessionService.get(sessionResource);
		if (provisionalSession) {
			// Provisional (untitled) sessions are always backed by the ambient host.
			return {
				connection: this._connectionsService.ambientConnection,
				connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY,
				backendSession: provisionalSession,
			};
		}

		if (isUntitledChatSession(sessionResource)) {
			return undefined;
		}

		return this._connectionsService.resolveSessionResource(sessionResource);
	}

	private _isDisabledByPolicy(sessionResource: URI): boolean {
		const provider = getLocalAgentHostSessionProvider(sessionResource);
		return provider !== undefined && isLocalAgentHostProviderDisabledByPolicy(provider, this._configurationService);
	}
}

registerSingleton(IAgentHostCustomizationService, WorkbenchAgentHostCustomizationService, InstantiationType.Delayed);

interface IMcpServerLogEntry {
	readonly logger: ILogger;
	readonly store: DisposableStore;
	readonly connectionStore: MutableDisposable<DisposableStore>;
	readonly subscription: MutableDisposable<DisposableStore>;
	connection?: IAgentConnection;
	logsTemplate?: string;
	channel?: string;
	revealed: boolean;
	lastSignature?: string;
}

/**
 * Owns one hidden Output channel per (agent-host session, MCP server) pair.
 * {@link record} appends a line whenever a server's observable state changes,
 * and, when the host advertises a diagnostic logs channel in the server's
 * `_meta`, subscribes to it: eagerly while the channel's log level is Debug or
 * Trace, otherwise once the user reveals the channel via {@link show}.
 * {@link disposeForSession} tears down every channel belonging to a session.
 */
class AgentHostMcpServerLogRegistry extends Disposable {

	private readonly _entries = new Map<string, IMcpServerLogEntry>();
	private readonly _bySession = new Map<string, Set<string>>();
	/** Log channel subscriptions shared by entries for the same server, per connection and channel. */
	private readonly _channelSubscriptions = new Map<IAgentConnection, Map<string, { refs: number; readonly subscribed: Promise<void> }>>();

	constructor(
		@ILoggerService private readonly _loggerService: ILoggerService,
		@IOutputService private readonly _outputService: IOutputService,
	) {
		super();
		this._register(toDisposable(() => {
			for (const key of [...this._bySession.keys()]) {
				this._disposeSessionKey(key);
			}
		}));
	}

	record(server: { readonly sessionResource: URI; readonly rawId: string; readonly name: string; readonly enabled: boolean; readonly state: McpServerState; readonly connection?: IAgentConnection; readonly logsTemplate?: string }): string {
		const sessionKey = server.sessionResource.toString();
		const channelId = channelIdForMcpServer(sessionKey, server.rawId);
		let entry = this._entries.get(channelId);
		if (!entry) {
			const store = new DisposableStore();
			const logger = store.add(this._loggerService.createLogger(channelId, {
				hidden: true,
				name: localize('agentHost.mcpServer.outputChannel', "MCP: {0}", server.name),
			}));
			// Disposed loggers must also be deregistered, or createLogger reuses a no-op instance.
			store.add(toDisposable(() => this._loggerService.deregisterLogger(channelId)));
			entry = {
				logger, store, revealed: false,
				connectionStore: store.add(new MutableDisposable<DisposableStore>()),
				subscription: store.add(new MutableDisposable<DisposableStore>()),
			};
			this._entries.set(channelId, entry);
			const currentEntry = entry;
			store.add(logger.onDidChangeLogLevel(() => this._updateSubscription(currentEntry)));
			let group = this._bySession.get(sessionKey);
			if (!group) {
				group = new Set();
				this._bySession.set(sessionKey, group);
			}
			group.add(channelId);
		}

		entry.logsTemplate = server.logsTemplate;
		if (entry.connection !== server.connection) {
			entry.subscription.clear();
			entry.connectionStore.clear();
			entry.connection = server.connection;
			const connection = server.connection;
			if (connection?.onDidReceiveOtlpLogs) {
				const store = new DisposableStore();
				entry.connectionStore.value = store;
				const currentEntry = entry;
				store.add(connection.onDidReceiveOtlpLogs(params => {
					if (!currentEntry.channel || URI.parse(params.channel).toString() !== currentEntry.channel) {
						return;
					}
					for (const record of iterateOtlpLogRecords(params.payload)) {
						const level = severityNumberToLogLevel(record.severityNumber);
						if (canLog(currentEntry.logger.getLevel(), level)) {
							log(currentEntry.logger, level, formatMcpServerLogRecord(record));
						}
					}
				}));
				if (connection.connectionAvailable) {
					store.add(autorun(reader => {
						connection.connectionAvailable?.read(reader);
						this._updateSubscription(currentEntry);
					}));
				}
			}
		}
		this._updateSubscription(entry);

		const { signature, message, isError } = describeMcpServerState(server.name, server.enabled, server.state);
		if (entry.lastSignature !== signature) {
			entry.lastSignature = signature;
			if (isError) {
				entry.logger.error(message);
			} else {
				entry.logger.info(message);
			}
		}
		return channelId;
	}

	private _updateSubscription(entry: IMcpServerLogEntry): void {
		const connection = entry.connection;
		const level = entry.logger.getLevel();
		if (!entry.logsTemplate || !connection?.subscribeStateless || !connection.unsubscribe || !connection.onDidReceiveOtlpLogs
			|| connection.connectionAvailable?.get() === false || level === LogLevel.Off
			|| (!entry.revealed && level !== LogLevel.Debug && level !== LogLevel.Trace)) {
			entry.subscription.clear();
			return;
		}
		let channel: URI;
		try {
			channel = URI.parse(UriTemplate.parse(entry.logsTemplate).resolve({ level: logLevelToOtlpLevelName(level) ?? 'info' }));
		} catch {
			entry.subscription.clear();
			return;
		}
		if (entry.channel === channel.toString()) {
			return;
		}
		const store = new DisposableStore();
		entry.subscription.value = store;
		entry.channel = channel.toString();
		const subscription = this._acquireChannel(connection, channel);
		store.add(toDisposable(() => {
			entry.channel = undefined;
			subscription.dispose();
		}));
		subscription.subscribed.catch(error => {
			if (entry.subscription.value === store) {
				entry.subscription.clear();
				entry.logger.warn(localize('agentHost.mcpServer.logsSubscriptionFailed', "Failed to subscribe to server diagnostics: {0}", getErrorMessage(error)));
			}
		});
	}

	private _acquireChannel(connection: IAgentConnection, channel: URI): { readonly subscribed: Promise<void>; dispose(): void } {
		const key = channel.toString();
		let byChannel = this._channelSubscriptions.get(connection);
		if (!byChannel) {
			byChannel = new Map();
			this._channelSubscriptions.set(connection, byChannel);
		}
		let shared = byChannel.get(key);
		if (!shared) {
			shared = { refs: 0, subscribed: connection.subscribeStateless?.(channel) ?? Promise.resolve() };
			byChannel.set(key, shared);
		}
		shared.refs++;
		const acquired = shared;
		let disposed = false;
		return {
			subscribed: acquired.subscribed,
			dispose: () => {
				if (disposed) {
					return;
				}
				disposed = true;
				if (--acquired.refs > 0) {
					return;
				}
				byChannel.delete(key);
				if (!byChannel.size) {
					this._channelSubscriptions.delete(connection);
				}
				try {
					connection.unsubscribe?.(channel);
				} catch {
					// Unsubscribing after disconnection is best-effort.
				}
			},
		};
	}

	async show(channelId: string, beforeShow?: () => Promise<void>): Promise<void> {
		const entry = this._entries.get(channelId);
		if (!entry) {
			return;
		}
		entry.revealed = true;
		this._updateSubscription(entry);
		this._loggerService.setVisibility(channelId, true);
		await beforeShow?.();
		await this._outputService.showChannel(channelId);
	}

	retainForSession(sessionResource: URI, rawIds: readonly string[]): void {
		const sessionKey = sessionResource.toString();
		const retained = new Set(rawIds.map(rawId => channelIdForMcpServer(sessionKey, rawId)));
		const group = this._bySession.get(sessionKey);
		for (const channelId of group ?? []) {
			if (!retained.has(channelId)) {
				this._entries.get(channelId)?.store.dispose();
				this._entries.delete(channelId);
				group?.delete(channelId);
			}
		}
	}

	disposeForSession(sessionResource: URI): void {
		this._disposeSessionKey(sessionResource.toString());
	}

	private _disposeSessionKey(sessionKey: string): void {
		const group = this._bySession.get(sessionKey);
		if (!group) {
			return;
		}
		this._bySession.delete(sessionKey);
		for (const channelId of group) {
			this._entries.get(channelId)?.store.dispose();
			this._entries.delete(channelId);
		}
	}
}

/**
 * Renders a diagnostic record for an Output channel. Subscriptions replay retained history,
 * so records that are not current keep their original time ahead of the logger's own timestamp.
 */
function formatMcpServerLogRecord(record: IOtlpLogRecord): string {
	const timestamp = record.timeUnixNano.length > 6 ? Number(record.timeUnixNano.slice(0, -6)) : NaN;
	return Number.isFinite(timestamp) && Date.now() - timestamp > 1000 ? `[${new Date(timestamp).toISOString()}] ${record.body}` : record.body;
}

/**
 * Stable, injective, filesystem-safe Output/logger id for the MCP server
 * `rawId` in the session keyed by `sessionKey`. The composite key is SHA1-hashed
 * to hex: hex characters are never touched by the logger service's own reserved-
 * character stripping (so distinct servers can't collapse onto one channel), and
 * hashing keeps the id bounded regardless of how long the session URI or raw id
 * is.
 */
function channelIdForMcpServer(sessionKey: string, rawId: string): string {
	const sha = new StringSHA1();
	sha.update(sessionKey);
	sha.update('\0');
	sha.update(rawId);
	return `agentHostMcpServer.${sha.digest()}`;
}

/**
 * Renders an MCP server's current state into a diagnostics log line, a change
 * signature (used to suppress duplicate records), and whether it is an error.
 */
function describeMcpServerState(name: string, enabled: boolean, state: McpServerState): { signature: string; message: string; isError: boolean } {
	if (!enabled) {
		return { signature: 'disabled', message: localize('agentHost.mcpServer.disabled', "Server '{0}' is disabled", name), isError: false };
	}
	switch (state.kind) {
		case McpServerStatus.Ready:
			return { signature: 'ready', message: localize('agentHost.mcpServer.ready', "Server '{0}' is running", name), isError: false };
		case McpServerStatus.Starting:
			return { signature: 'starting', message: localize('agentHost.mcpServer.starting', "Server '{0}' is starting", name), isError: false };
		case McpServerStatus.AuthRequired:
			return { signature: `authRequired:${state.resource.resource}`, message: localize('agentHost.mcpServer.authRequired', "Server '{0}' requires authentication ({1})", name, state.resource.resource), isError: false };
		case McpServerStatus.Error:
			return { signature: `error:${state.error.errorType}:${state.error.message}`, message: localize('agentHost.mcpServer.error', "Server '{0}' failed: {1}", name, state.error.message), isError: true };
		case McpServerStatus.Stopped:
		default:
			return { signature: 'stopped', message: localize('agentHost.mcpServer.stopped', "Server '{0}' is stopped", name), isError: false };
	}
}
