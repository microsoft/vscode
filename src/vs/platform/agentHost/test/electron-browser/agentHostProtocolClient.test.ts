/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { agentHostConnectionKinds } from '../common/testAgentHostResourceUriMappers.js';
import { LoadClientCertificatesExtensionMethod, type IAgentHostClientCertificatesProvider } from '../../common/clientCertificatesProtocol.js';
import sinon from 'sinon';
import { CancelablePromise, DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationError, errorHandler, getErrorCode, setUnexpectedErrorHandler, transformErrorForSerialization, transformErrorFromSerialization } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import type { ArtifactIntegrationRequest, ArtifactIntegrationUpdate } from '../../../artifactIntegrations/common/artifactIntegrationProtocol.js';
import { ArtifactIntegrationsSettingId, type ArtifactIntegrationDescriptor } from '../../../artifactIntegrations/common/artifactIntegration.js';
import { AgentHostClientState, AgentHostProtocolClient, RetryableAuthenticationError, type IAgentHostProtocolClientOptions } from '../../browser/agentHostProtocolClient.js';
import { AgentHostClientProxyCapabilityMetaKey } from '../../common/meta/agentHostClientProxyMeta.js';
import { ClientProxyChangedExtensionMethod, LookupClientProxyBasicAuthorizationExtensionMethod, LookupClientProxyKerberosAuthorizationExtensionMethod, ResolveClientProxyExtensionMethod, type IAgentHostClientProxyProvider } from '../../common/clientProxyProtocol.js';
import { ClientForwardingDataNotification, ClientGitConfigExtensionMethod, ClientGitCredentialExtensionMethod, ClientGpgKeysExtensionMethod, DescribeClientForwardingExtensionMethod, OpenClientForwardingExtensionMethod, type IAgentHostClientForwardingProvider } from '../../common/clientForwardingProtocol.js';
import { AgentHostClientForwardingCapabilityMetaKey } from '../../common/meta/agentHostClientForwardingMeta.js';
import { AgentHostClientRecentFoldersCapabilityMetaKey } from '../../common/meta/agentHostClientRecentFoldersMeta.js';
import { WebPubSubRelayTransport, type IWebSocketLike } from '../../browser/webPubSubRelayTransport.js';
import { AgentHostSessionMoveUnsupportedError, DevContainerConnectExtensionMethod, DevContainerIsDockerAvailableExtensionMethod, DevContainerOutputNotification, DevContainerRelayMessageNotification, DevContainerRelaySendExtensionMethod, DevContainerRemoveExtensionMethod, DevContainerStopExtensionMethod, getAgentHostExtensionInitializeResultMeta, ListClientRecentFoldersExtensionMethod, RequestAgentHostMcpAuthenticationExtensionMethod, RequestAgentHostWorkspaceTrustExtensionMethod, type IAgentHostMcpAuthenticationRequest, ArtifactIntegrationUpdateNotification, ClientArtifactIntegrationExtensionMethod, ClientArtifactIntegrationUpdateExtensionMethod, RegisterClientArtifactIntegrationsExtensionMethod, GitHubEnvironmentChangedNotification, DevTunnelChangedNotification, StopDevTunnelExtensionMethod } from '../../common/agentHostExtensionProtocol.js';
import { AgentHostDevTunnelCapabilityMetaKey } from '../../common/meta/agentHostDevTunnelMeta.js';
import { AgentHostGitHubEnvironmentCapabilityMetaKey, type IAgentHostGitHubEnvironmentStatus } from '../../common/meta/agentHostGitHubEnvironmentMeta.js';
import { McpAuthRequiredReason } from '../../common/state/protocol/channels-session/state.js';
import { AgentPolicyError, AuthenticateParams, type AuthenticateResult } from '../../common/agent.js';
import { readAgentSandboxCertificate, withAgentSandboxCertificate, type IAgentSandboxCertificateStatus } from '../../common/meta/agentSandboxCertificate.js';
import { getAgentHostArtifactIntegrationsCapability } from '../../common/meta/agentHostArtifactIntegrationMeta.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, createAgentHostResourceUriMapper, createEditorRemoteAgentHostResourceUriMapper, LOCAL_AGENT_HOST_AUTHORITY, registerLocalAgentHostWindowScheme, toAgentHostUri } from '../../common/agentHostUri.js';
import { AgentHostFileSystemProvider } from '../../common/agentHostFileSystemProvider.js';
import { ChatProvidersConfigKey, ChatProvidersSettingId } from '../../common/agentHostChatProviders.js';
import { agentHostStateReceiveLimits } from '../../common/agentHostChannel.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../common/agentHostCustomizationUri.js';
import { negotiateAgentHostProtocolVersion } from '../../common/agentHostProtocolCompatibility.js';
import { AgentHostPermissionMode, AgentHostResourceIdentity, AgentHostResourcePermissionError, IAgentHostResourceService, LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from '../../common/agentHostResourceService.js';
import { buildAnnotationsUri } from '../../common/annotationsUri.js';
import { CODEX_SESSION_MODEL_META_KEY, withCodexSessionModel } from '../../common/meta/codexSessionModel.js';
import { toAgentPermissionResponseMeta } from '../../common/meta/agentPermissionResponseMeta.js';
import { ConfigurationTarget, type IConfigurationValue } from '../../../configuration/common/configuration.js';
import { CompletionItemKind, ContentEncoding, ReconnectResultType, type InitializeParams, type ReconnectParams } from '../../common/state/protocol/commands.js';
import { ChatSourceKind } from '../../common/state/protocol/channels-chat/commands.js';
import { ChatInteractivity, ResourceChangeType, ResponsePartKind, SessionLifecycle } from '../../common/state/protocol/state.js';
import { AhpErrorCodes, JsonRpcErrorCodes } from '../../common/state/protocol/errors.js';
import { deriveLegacyDefaultChat } from '../../common/agentHostLegacyDefaultChat.js';
import { isActionKnownToVersion, PROTOCOL_VERSION } from '../../common/state/protocol/version/registry.js';
import { ActionType, AuthRequiredReason, type ActionEnvelope, type ChatTurnCompleteAction, type ChatTurnStartedAction, type SessionActiveClientSetAction, type SessionActiveClientRemovedAction, type SessionTitleChangedAction } from '../../common/state/sessionActions.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { chatReducer } from '../../common/state/sessionReducers.js';
import { AuthenticateTargetKind, ClientProtocolError, ProtocolError, type AhpServerNotification, type JsonRpcNotification, type JsonRpcRequest, type JsonRpcResponse, type ProtocolMessage, type IStateSnapshot, isMcpServerAuthenticateTarget } from '../../common/state/sessionProtocol.js';
import { hasKey } from '../../../../base/common/types.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { AUTOMATION_CATALOG_URI, buildChatUri, buildDefaultChatUri, createChatState, createSessionState, CustomizationType, MessageAttachmentKind, MessageKind, PendingMessageKind, readSessionExternal, readSessionWorkspaceless, ROOT_STATE_URI, SessionStatus, StateComponents, ToolCallConfirmationReason, ToolCallStatus, TurnState, customizationId, withSessionExternal, withSessionWorkspaceless, type AgentInfo, type ChatState, type Message, type SessionState } from '../../common/state/sessionState.js';
import { AgentHostTransportFailureReason, NonReconnectableTransportError, parseProtocolMessage, type IClientTransport, type IProtocolTransport, type ITransportCloseDetails } from '../../common/state/sessionTransport.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { LegacyDynamicAutoTiersConfigKey } from '../../common/copilotCliConfig.js';
import { ITelemetryService, TelemetryConfiguration, TelemetryLevel, TELEMETRY_SETTING_ID } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import type { IAssignmentService } from '../../../assignment/common/assignment.js';
import { AgentHostClientAssignmentContextMetaKey, ClientAssignmentContextChangedNotification } from '../../common/meta/agentHostClientAssignmentContextMeta.js';
import { AgentHostSecondaryAssignmentContextMetaKey, SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, SecondaryAssignmentContextChangedNotification } from '../../common/meta/agentHostSecondaryAssignmentContextMeta.js';
import { AgentHostArtifactIntegrationsConfigKey, AgentHostDisableRepoInfoTelemetryConfigKey, AgentHostTelemetryLevelConfigKey, AgentHostTerminalAutoApproveEnabledConfigKey, AgentHostWorkspaceTrustConfigKey, DISABLE_REPO_INFO_TELEMETRY_SETTING_ID, ELIGIBLE_FOR_AUTO_APPROVAL_SETTING_ID, GLOBAL_AUTO_APPROVE_SETTING_ID, telemetryLevelToAgentHostConfigValue, TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID, type IAgentHostWorkspaceTrust } from '../../common/agentHostSchema.js';
import { AgentSandboxSettingId } from '../../../sandbox/common/settings.js';
import { AgentHostConfigurationSyncScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../configuration/common/configurationRegistry.js';
import { Registry } from '../../../registry/common/platform.js';
import { AgentMergeConfigKey, AgentMergeSettingId } from '../../common/agentMerge.js';
import { artifactToolsConfigurationProperties } from '../../common/artifactToolsConfiguration.js';
import type { IConnectionDiagnosticEvent } from '../../common/connectionDiagnostics.js';
import type { IAgentHostFirstResponseDiagnostic } from '../../common/otel/agentHostTiming.js';
import { AgentHostAuthenticationPendingError } from '../../common/agentHostAdvertisedAuthentication.js';
import type { IMissionControlCredentialSealingRequest } from '../../common/agentService.js';
import { getModelSourceRegistrationDigest } from '../../common/agentHostCredentialSealing.js';
import { AgentHostPluginManagementCapability, supportsAgentHostPluginManagement, AgentHostCatalogManagementCapability, AgentHostSessionMcpEnablementCapability } from '../../common/meta/agentHostCustomizationManagementMeta.js';
import { SetSessionMcpServerEnabledMethod } from '../../common/agentHostCustomizationManagement.js';
import { McpServerType } from '../../../mcp/common/mcpPlatformTypes.js';

// Settings used to exercise declarative agent-host mirroring. Registered by this
// suite rather than pulling in a product configuration contribution: the
// configuration registry is a process-wide singleton, so a side-effect import
// here would leak its registrations (and their `managedSettings` policies) into
// every other suite in the run.
const SYNC_SETTING_A = 'test.agentHostProtocolClient.syncA';
const SYNC_CONFIG_KEY_A = 'testSyncValueA';
const SYNC_SETTING_B = 'test.agentHostProtocolClient.syncB';
const SYNC_CONFIG_KEY_B = 'testSyncValueB';
const SYNC_LOCAL_SETTING = 'test.agentHostProtocolClient.syncLocal';
const SYNC_LOCAL_CONFIG_KEY = 'testSyncLocal';
const SYNC_AMBIENT_SETTING = 'test.agentHostProtocolClient.syncAmbient';
const SYNC_AMBIENT_CONFIG_KEY = 'testSyncAmbient';

const syncTestConfigurationNode = {
	id: 'testAgentHostProtocolClientSync',
	type: 'object' as const,
	properties: {
		[ArtifactIntegrationsSettingId]: artifactToolsConfigurationProperties[ArtifactIntegrationsSettingId],
		[AgentMergeSettingId.Enabled]: { type: 'boolean' as const, default: false, agentHost: { key: AgentMergeConfigKey.Enabled } },
		[SYNC_SETTING_A]: {
			type: 'boolean' as const,
			default: false,
			agentHost: { key: SYNC_CONFIG_KEY_A },
		},
		[SYNC_SETTING_B]: {
			type: 'boolean' as const,
			default: false,
			agentHost: { key: SYNC_CONFIG_KEY_B },
		},
		[SYNC_LOCAL_SETTING]: {
			type: 'boolean' as const,
			default: true,
			agentHost: { key: SYNC_LOCAL_CONFIG_KEY, scope: AgentHostConfigurationSyncScope.Local },
		},
		[SYNC_AMBIENT_SETTING]: {
			type: 'boolean' as const,
			default: true,
			agentHost: { key: SYNC_AMBIENT_CONFIG_KEY, scope: AgentHostConfigurationSyncScope.Ambient },
		},
	},
};
import type { DispatchActionParams, Implementation } from '../../common/state/protocol/common/commands.js';
import { agentsWindowAgentHostClientInfo, editorWindowAgentHostClientInfo } from '../../common/agentHostClientInfo.js';
import { AgentHostChatUrisCapabilityMetaKey, AgentHostSessionUrisCapabilityMetaKey } from '../../common/meta/agentHostSessionUrisMeta.js';
import { AgentHostClientConnectionKind } from '../../common/agentHostTelemetry.js';
import { DEFAULT_RECONNECT_POLICY, type IRemoteAgentHostReconnectPolicy } from '../../common/reconnectPolicy.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService, type ResourceTrustRequestOptions } from '../../../workspace/common/workspaceTrust.js';

type ProtocolTransportMessage = ProtocolMessage | AhpServerNotification | JsonRpcNotification | JsonRpcResponse | JsonRpcRequest;
type RootConfigValue = boolean | string | IAgentHostWorkspaceTrust | undefined;

class TestClientIdentityTelemetryService implements ITelemetryService {
	declare readonly _serviceBrand: undefined;
	readonly telemetryLevel = TelemetryLevel.USAGE;
	readonly sessionId = 'client-session-id';
	readonly machineId = 'client-machine-id';
	readonly sqmId = 'client-sqm-id';
	readonly devDeviceId = 'client-dev-device-id';
	readonly firstSessionDate = '2026-08-14';
	readonly sendErrorTelemetry = true;
	readonly experimentProperties: { readonly name: string; readonly value: string }[] = [];
	publicLog(): void { }
	publicLog2(): void { }
	publicLogError(): void { }
	publicLogError2(): void { }
	setExperimentProperty(name: string, value: string): void {
		this.experimentProperties.push({ name, value });
	}
	setCommonProperty(): void { }
}

const workspaceTrustEnablementService: IWorkspaceTrustEnablementService = { _serviceBrand: undefined, isWorkspaceTrustEnabled: () => true };

const nullAssignmentService: IAssignmentService = {
	_serviceBrand: undefined,
	onDidRefetchAssignments: Event.None,
	getTreatment: async () => undefined,
	getCurrentExperiments: async () => undefined,
};

class TestAssignmentService extends Disposable implements IAssignmentService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidRefetchAssignments = this._register(new Emitter<void>());
	readonly onDidRefetchAssignments = this._onDidRefetchAssignments.event;

	constructor(private _experiments: string[] | undefined) {
		super();
	}

	async getTreatment<T extends string | number | boolean>(): Promise<T | undefined> {
		return undefined;
	}

	async getCurrentExperiments(): Promise<string[] | undefined> {
		return this._experiments;
	}

	refetch(experiments: string[]): void {
		this._experiments = experiments;
		this._onDidRefetchAssignments.fire();
	}
}

class TestWorkspaceTrustManagementService extends mock<IWorkspaceTrustManagementService>() {
	override onDidChangeTrust = Event.None;
	override onDidChangeTrustedFolders = Event.None;
	trustedUris: URI[] = [];
	override getTrustedUris(): URI[] { return this.trustedUris; }
}

interface ITestRootConfigNotificationParams {
	readonly action?: {
		readonly type?: string;
		readonly config?: Record<string, RootConfigValue>;
	};
}

function isPingRequest(msg: ProtocolTransportMessage): msg is JsonRpcRequest & { method: 'ping' } {
	return hasKey(msg, { method: true, id: true }) && msg.method === 'ping';
}

/**
 * Locate the `dispatchAction` notification that forwards a particular root
 * config key. The connect flow sends several `RootConfigChanged` notifications
 * (telemetry, session sync, terminal auto-approve), so matching on the config
 * key is more robust than indexing into `sentMessages` by position.
 */
function findRootConfigNotification(messages: readonly ProtocolTransportMessage[], configKey: string): JsonRpcNotification {
	const match = messages.find((msg): msg is JsonRpcNotification => {
		if (!hasKey(msg, { method: true }) || msg.method !== 'dispatchAction') {
			return false;
		}
		const params = (msg as JsonRpcNotification).params as ITestRootConfigNotificationParams | undefined;
		return params?.action?.type === ActionType.RootConfigChanged && !!params.action.config && configKey in params.action.config;
	});
	assert.ok(match, `Expected a RootConfigChanged notification carrying '${configKey}'`);
	return match;
}

function getRootConfig(notification: JsonRpcNotification): Record<string, RootConfigValue> {
	const params = notification.params as ITestRootConfigNotificationParams | undefined;
	assert.ok(params?.action?.config);
	return params.action.config;
}

function findLastRootConfigNotification(messages: readonly ProtocolTransportMessage[], configKey: string): JsonRpcNotification {
	return findRootConfigNotification([...messages].reverse(), configKey);
}

function getDynamicAutoTiersUpdates(messages: readonly ProtocolTransportMessage[]): RootConfigValue[] {
	return messages.flatMap(message => {
		if (!hasKey(message, { method: true }) || message.method !== 'dispatchAction') {
			return [];
		}
		const params = (message as JsonRpcNotification).params as ITestRootConfigNotificationParams | undefined;
		const config = params?.action?.config;
		return params?.action?.type === ActionType.RootConfigChanged && config && Object.hasOwn(config, LegacyDynamicAutoTiersConfigKey)
			? [config[LegacyDynamicAutoTiersConfigKey]]
			: [];
	});
}

function findLastManagedSettingsNotification(messages: readonly ProtocolTransportMessage[]): ProtocolTransportMessage {
	const match = [...messages].reverse().find(message => hasKey(message, { method: true }) && message.method === 'setClientManagedSettingsPermissions');
	assert.ok(match, 'Expected a setClientManagedSettingsPermissions notification');
	return match;
}

/** The value forwarded for `configKey` in the first root-config notification carrying it. */
function findRootConfigValue(messages: readonly ProtocolTransportMessage[], configKey: string): RootConfigValue {
	return getRootConfig(findRootConfigNotification(messages, configKey))[configKey];
}

function findOptionalRootConfigValue(messages: readonly ProtocolTransportMessage[], configKey: string): RootConfigValue {
	for (const message of messages) {
		if (!hasKey(message, { method: true }) || message.method !== 'dispatchAction') {
			continue;
		}
		const params = (message as JsonRpcNotification).params as ITestRootConfigNotificationParams | undefined;
		if (params?.action?.type === ActionType.RootConfigChanged && params.action.config && hasKey(params.action.config, { [configKey]: true })) {
			return params.action.config[configKey];
		}
	}
	return undefined;
}

class TestProtocolTransport extends Disposable implements IProtocolTransport {
	constructor(readonly clientConnectionKind?: AgentHostClientConnectionKind) {
		super();
	}

	private readonly _onMessage = this._register(new Emitter<ProtocolMessage>());
	readonly onMessage = this._onMessage.event;

	private readonly _onDidReceiveData = this._register(new Emitter<void>());
	readonly onDidReceiveData = this._onDidReceiveData.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose = this._onClose.event;

	private readonly _onDidSend = this._register(new Emitter<void>());
	readonly onDidSend = this._onDidSend.event;

	readonly sentMessages: ProtocolTransportMessage[] = [];

	send(message: ProtocolTransportMessage): void {
		this.sentMessages.push(message);
		this._onDidSend.fire();
	}

	fireMessage(message: ProtocolMessage): void {
		this._onMessage.fire(message);
	}

	fireWireMessage(message: ProtocolTransportMessage): void {
		this.fireMessage(parseProtocolMessage(JSON.stringify(message)));
	}

	fireData(): void {
		this._onDidReceiveData.fire();
	}

	fireExtensionNotification(message: JsonRpcNotification): void {
		this._onMessage.fire(message as ProtocolMessage);
	}

	fireExtensionRequest(id: number, method: string, params: Record<string, unknown>): void {
		// VS Code-private reverse requests intentionally are not part of the public AHP ProtocolMessage union.
		this._onMessage.fire({ jsonrpc: '2.0', id, method, params } as unknown as ProtocolMessage);
	}

	fireClose(): void {
		this._onClose.fire();
	}
}

class TestClientProtocolTransport extends TestProtocolTransport implements IClientTransport {
	readonly connectDeferred = new DeferredPromise<void>();

	connect(): Promise<void> {
		return this.connectDeferred.p;
	}
}

class CloseOnDisposeProtocolTransport extends TestProtocolTransport {
	override dispose(): void {
		this.fireClose();
		super.dispose();
	}
}

class CountingLogService extends NullLogService {
	warnCount = 0;

	override warn(_message: string, ..._args: unknown[]): void {
		this.warnCount++;
	}
}

class ManagedPermissionsConfigurationService extends TestConfigurationService {
	private globalAutoApprovePolicyValue: boolean | undefined = false;
	private eligibleForAutoApprovalPolicyValue: Record<string, boolean> | undefined;

	override inspect<T>(key: string): IConfigurationValue<T> {
		if (key === GLOBAL_AUTO_APPROVE_SETTING_ID) {
			return {
				...super.inspect<T>(key),
				policyValue: this.globalAutoApprovePolicyValue as T | undefined,
			};
		}
		if (key === ELIGIBLE_FOR_AUTO_APPROVAL_SETTING_ID) {
			return {
				...super.inspect<T>(key),
				policyValue: this.eligibleForAutoApprovalPolicyValue as T | undefined,
			};
		}
		return super.inspect<T>(key);
	}

	clearGlobalAutoApprovePolicy(): void {
		this.globalAutoApprovePolicyValue = undefined;
	}

	setEligibleForAutoApprovalPolicy(value: Record<string, boolean> | undefined): void {
		this.eligibleForAutoApprovalPolicyValue = value;
	}
}

suite('AgentHostProtocolClient', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	suiteSetup(() => configurationRegistry.registerConfiguration(syncTestConfigurationNode));
	suiteTeardown(() => configurationRegistry.deregisterConfigurations([syncTestConfigurationNode]));

	function createPermissionService(allow = true): IAgentHostResourceService {
		return createResourceServiceStub({ granted: () => allow });
	}

	function syncedBundle(name: string) {
		const uri = URI.from({ scheme: SYNCED_CUSTOMIZATION_SCHEME, path: `/${name}` }).toString();
		return { type: CustomizationType.Plugin as const, id: customizationId(uri), uri, name };
	}

	function trackBundleHolds() {
		const resources = createPermissionService();
		const held = new Map<URI, string>();
		resources.retainSyncedCustomization = uri => {
			held.set(uri, uri.path);
			return toDisposable(() => held.delete(uri));
		};
		return { resources, held: () => [...held.values()] };
	}

	interface IResourceServiceStubOpts {
		granted?: (identity: AgentHostResourceIdentity, uri: URI, mode: AgentHostPermissionMode) => boolean;
		onRequest?: (identity: AgentHostResourceIdentity, params: { uri: string; read?: boolean; write?: boolean }) => Promise<void>;
		onGrantImplicitRead?: (identity: AgentHostResourceIdentity, uri: URI) => void;
		/** Test hook that observes disposal of the implicit-read grant. */
		onRevokeImplicitRead?: (identity: AgentHostResourceIdentity, uri: URI) => void;
		onRead?: (identity: AgentHostResourceIdentity, uri: URI) => Promise<{ bytes: VSBuffer }>;
		readBytes?: VSBuffer;
	}

	/**
	 * Stub for {@link IAgentHostResourceService}: each FS method runs the
	 * `granted` predicate and either throws {@link AgentHostResourcePermissionError}
	 * (carrying the same `resourceRequest` payload the real service would
	 * advertise) or resolves with a minimal placeholder result. Sufficient to
	 * drive the protocol client's reverse-RPC permission-gating paths.
	 */
	function createResourceServiceStub(opts: IResourceServiceStubOpts = {}): IAgentHostResourceService {
		const grant = opts.granted ?? (() => true);
		const empty = observableValue<readonly never[]>('test', []);
		const denyRead = (uri: string) => new AgentHostResourcePermissionError({ channel: 'ahp-root://', uri, read: true });
		const denyWrite = (uri: string) => new AgentHostResourcePermissionError({ channel: 'ahp-root://', uri, write: true });
		const gateRead = async (identity: AgentHostResourceIdentity, uri: URI) => {
			if (!grant(identity, uri, AgentHostPermissionMode.Read)) { throw denyRead(uri.toString()); }
		};
		const gateWrite = async (identity: AgentHostResourceIdentity, uri: URI) => {
			if (!grant(identity, uri, AgentHostPermissionMode.Write)) { throw denyWrite(uri.toString()); }
		};
		return {
			_serviceBrand: undefined,
			check: async (addr, uri, mode) => grant(addr, uri, mode),
			async list(addr, uri) { await gateRead(addr, uri); return { entries: [] }; },
			async read(addr, uri) {
				await gateRead(addr, uri);
				if (opts.onRead) {
					return await opts.onRead(addr, uri);
				}
				if (opts.readBytes) {
					return { bytes: opts.readBytes };
				}
				throw new Error('Not implemented in stub');
			},
			async write(addr, params) { await gateWrite(addr, URI.parse(params.uri)); },
			async del(addr, params) { await gateWrite(addr, URI.parse(params.uri)); },
			async move(addr, params) { await gateWrite(addr, URI.parse(params.source)); await gateWrite(addr, URI.parse(params.destination)); },
			async copy(addr, params) { await gateRead(addr, URI.parse(params.source)); await gateWrite(addr, URI.parse(params.destination)); },
			async resolve(addr, params) { await gateRead(addr, URI.parse(params.uri)); throw new Error('Not implemented in stub'); },
			async mkdir(addr, params) { await gateWrite(addr, URI.parse(params.uri)); },
			request: async (addr, params) => opts.onRequest ? opts.onRequest(addr, params) : undefined,
			pendingFor: () => empty,
			allPending: empty,
			findPending: () => undefined,
			grantImplicitRead: (address, uri) => {
				opts.onGrantImplicitRead?.(address, uri);
				return opts.onRevokeImplicitRead ? toDisposable(() => opts.onRevokeImplicitRead?.(address, uri)) : Disposable.None;
			},
			retainSyncedCustomization: () => undefined,
			connectionClosed: () => { },
		};
	}

	function createWorkspaceTrustServices(config?: { readonly trusted?: readonly URI[]; readonly requestResult?: boolean }) {
		const trusted = new Set((config?.trusted ?? []).map(uri => uri.toString()));
		const requests: URI[] = [];
		const grants: URI[] = [];
		const management = new class extends TestWorkspaceTrustManagementService {
			override getTrustedUris(): URI[] {
				return [...trusted].map(uri => URI.parse(uri));
			}

			override async getUriTrustInfo(uri: URI) {
				return { uri, trusted: trusted.has(uri.toString()) };
			}

			override async setUrisTrust(uris: URI[], isTrusted: boolean): Promise<void> {
				for (const uri of uris) {
					if (isTrusted) {
						trusted.add(uri.toString());
						grants.push(uri);
					} else {
						trusted.delete(uri.toString());
					}
				}
			}
		}();
		const request = new class extends mock<IWorkspaceTrustRequestService>() {
			override async requestResourcesTrust(options: ResourceTrustRequestOptions): Promise<boolean> {
				requests.push(options.uri);
				return config?.requestResult ?? true;
			}
		}();
		return { management, request, requests, grants };
	}

	function createClientForIdentity(identity: AgentHostResourceIdentity, transport = disposables.add(new TestProtocolTransport()), permissionService = createPermissionService(), loadEstimator?: { hasHighLoad(): boolean }, logService: ILogService = new NullLogService(), configurationService = new TestConfigurationService(), clientId?: string, clientInfo?: Implementation, telemetryService: ITelemetryService = NullTelemetryService, reconnectPolicy?: IRemoteAgentHostReconnectPolicy, workspaceTrust = createWorkspaceTrustServices(), assignmentService: IAssignmentService = nullAssignmentService): { client: AgentHostProtocolClient; transport: TestProtocolTransport; configurationService: TestConfigurationService } {
		const options = loadEstimator !== undefined || clientId !== undefined || clientInfo !== undefined || reconnectPolicy !== undefined
			? { loadEstimator, clientId, clientInfo, reconnectPolicy }
			: undefined;
		const client = disposables.add(new AgentHostProtocolClient(identity, transport, options, logService, permissionService, configurationService, telemetryService, workspaceTrustEnablementService, workspaceTrust.management, workspaceTrust.request, assignmentService));
		return { client, transport, configurationService };
	}

	function createClient(transport = disposables.add(new TestProtocolTransport()), permissionService = createPermissionService(), loadEstimator?: { hasHighLoad(): boolean }, logService: ILogService = new NullLogService(), configurationService = new TestConfigurationService(), clientId?: string, clientInfo?: Implementation): { client: AgentHostProtocolClient; transport: TestProtocolTransport; configurationService: TestConfigurationService } {
		return createClientForIdentity('test.example:1234', transport, permissionService, loadEstimator, logService, configurationService, clientId, clientInfo);
	}

	async function connectClient(client: AgentHostProtocolClient, transport: TestProtocolTransport, meta?: Record<string, unknown>): Promise<void> {
		const connectPromise = client.connect();
		while (transport.sentMessages.length === 0) {
			await Promise.resolve();
		}
		const sent = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [], _meta: meta },
		});
		await connectPromise;
	}

	/** Sends a reverse request from the host and returns the client's result or error message. */
	async function sendRequest(transport: TestProtocolTransport, id: number, method: string, params: Record<string, unknown>): Promise<unknown> {
		transport.fireExtensionRequest(id, method, params);
		await timeout(0);
		const response = transport.sentMessages.at(-1) as { result?: unknown; error?: { message: string } };
		return response.error ? response.error.message : response.result;
	}

	for (const nativeHost of [true, false]) {
		test(`normalizes legacy skill completions only for VS Code hosts (native=${nativeHost})`, async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, nativeHost ? { 'vscode.agentHost': true } : {});
			const legacy = {
				insertText: '/review ', rangeStart: 0, rangeEnd: 1,
				attachment: {
					type: MessageAttachmentKind.Simple, label: '/review',
					_meta: { uri: 'file:///skills/review/SKILL.md', argumentHint: 'Files', description: 'Review changes' },
				},
			};
			const resource = {
				insertText: '/current ',
				attachment: {
					type: MessageAttachmentKind.Resource, label: '/current', displayKind: 'skill', uri: 'custom-skill:/current',
					_meta: { uri: 'file:///not-the-resource/SKILL.md' },
				},
			};
			const sent = Event.toPromise(Event.filter(transport.onDidSend, () => transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'completions')));
			const chat = URI.parse('ahp-chat:/session-chat');
			const completion = client.completions(chat, { kind: CompletionItemKind.UserMessage, text: '/', offset: 1 });
			await sent;
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { id: true, method: true }) && message.method === 'completions')!;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { items: [legacy, resource] } });
			assert.deepStrictEqual({ params: request.params, result: await completion }, {
				params: { kind: CompletionItemKind.UserMessage, channel: chat.toString(), text: '/', offset: 1 },
				result: {
					items: [nativeHost ? {
						...legacy,
						attachment: { ...legacy.attachment, type: MessageAttachmentKind.Resource, displayKind: 'skill', uri: legacy.attachment._meta.uri },
					} : legacy, resource],
				},
			});
		});
	}

	test('artifact integration capability is independent of timing and session import', async () => {
		const capabilities: ReturnType<typeof getAgentHostArtifactIntegrationsCapability>[] = [];
		for (const enabled of [false, true]) {
			const { client, transport } = createClient();
			await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, true, true, false, false, false, enabled));
			capabilities.push(getAgentHostArtifactIntegrationsCapability(client.initializeResult.get()));
		}
		assert.deepStrictEqual(capabilities, ['unsupported', 'supported']);
	});

	test('validates private artifact integration notifications outside the upstream AHP shape', async () => {
		const log = new NullLogService();
		const errors = sinon.spy(log, 'error');
		const { client, transport } = createClient(undefined, undefined, undefined, log);
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, true));
		const received: ArtifactIntegrationUpdate[] = [];
		disposables.add(client.artifactIntegrationTransport.onDidUpdate(update => received.push(update)));
		const update: ArtifactIntegrationUpdate = {
			kind: 'details', subscription: 'checks', revision: 0, canLoadMore: false,
			details: { title: 'Checks', availability: { kind: 'available' }, links: [], items: [], completeness: 'complete' },
		};
		transport.fireExtensionNotification({ jsonrpc: '2.0', method: ArtifactIntegrationUpdateNotification, params: update });
		transport.fireExtensionNotification({ jsonrpc: '2.0', method: ArtifactIntegrationUpdateNotification, params: { ...update, revision: -1 } });
		assert.deepStrictEqual({ received, errors: errors.args }, {
			received: [update], errors: [['[ArtifactIntegrations] Invalid update from the agent host']],
		});
	});

	test('tracks the GitHub environment status the host reports', async () => {
		const log = new NullLogService();
		const errors = sinon.spy(log, 'error');
		const statuses: (IAgentHostGitHubEnvironmentStatus | undefined)[] = [];
		const unsupported = createClient();
		await connectClient(unsupported.client, unsupported.transport);
		statuses.push(unsupported.client.gitHubEnvironment.get());
		const { client, transport } = createClient(undefined, undefined, undefined, log);
		await connectClient(client, transport, { [AgentHostGitHubEnvironmentCapabilityMetaKey]: { instanceId: 'instance' } });
		statuses.push(client.gitHubEnvironment.get());
		const registered: IAgentHostGitHubEnvironmentStatus = { instanceId: 'instance', registration: { accountId: 'account', environmentId: 'environment', name: 'Remote' } };
		transport.fireExtensionNotification({ jsonrpc: '2.0', method: GitHubEnvironmentChangedNotification, params: registered });
		statuses.push(client.gitHubEnvironment.get());
		transport.fireExtensionNotification({ jsonrpc: '2.0', method: GitHubEnvironmentChangedNotification, params: { registration: registered.registration } });
		statuses.push(client.gitHubEnvironment.get());
		assert.deepStrictEqual({ statuses, errors: errors.args.length }, {
			statuses: [undefined, { instanceId: 'instance' }, registered, registered],
			errors: 1,
		});
	});

	test('stops a Dev Tunnel the host reports as shared, also while it reconnects', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, { [AgentHostDevTunnelCapabilityMetaKey]: {} });
		const stopRequests = () => transport.sentMessages.filter((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === StopDevTunnelExtensionMethod);
		await client.stopDevTunnel();
		const whileNotShared = stopRequests().length;
		transport.fireExtensionNotification({ jsonrpc: '2.0', method: DevTunnelChangedNotification, params: { shared: true } });
		const stopping = client.stopDevTunnel();
		await flushMicrotasks();
		const request = stopRequests().at(-1);
		assert.ok(request);
		transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
		await stopping;
		assert.deepStrictEqual({ whileNotShared, status: client.devTunnel.get(), whileReconnecting: stopRequests().length }, {
			whileNotShared: 0,
			status: { shared: true },
			whileReconnecting: 1,
		});
	});

	test('serves its own artifact integrations to the host until withdrawn', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, true));
		const updates = disposables.add(new Emitter<ArtifactIntegrationUpdate>());
		const requests: ArtifactIntegrationRequest[] = [];
		let disposed = 0;
		const integrations = observableValue<readonly ArtifactIntegrationDescriptor[]>('integrations', [{ id: 'exp', label: 'ExP', automationOptions: [] }]);
		const sent = () => {
			const message = transport.sentMessages.at(-1) as { readonly method?: string; readonly params?: unknown; readonly id?: number; readonly result?: unknown; readonly error?: { readonly message: string } };
			return message.method ? { method: message.method, params: message.params } : { id: message.id, result: message.result, error: message.error?.message };
		};
		const serving = client.serveArtifactIntegrations(() => ({
			onDidUpdate: updates.event,
			request: async request => { requests.push(request); return { kind: 'ok' }; },
			dispose: () => disposed++,
		}), integrations);
		const offered = sent();
		const update: ArtifactIntegrationUpdate = {
			kind: 'details', subscription: 'checks', revision: 0, canLoadMore: false,
			details: { title: 'Checks', availability: { kind: 'available' }, links: [], items: [], completeness: 'complete' },
		};
		updates.fire(update);
		const forwarded = sent();
		transport.fireExtensionRequest(61, ClientArtifactIntegrationExtensionMethod, { kind: 'release', subscription: 'checks' });
		await timeout(0);
		const answered = sent();
		integrations.set([{ id: 'exp', label: 'Experiments', automationOptions: [] }], undefined);
		const reoffered = sent();
		serving.dispose();
		const withdrawn = sent();
		transport.fireExtensionRequest(62, ClientArtifactIntegrationExtensionMethod, { kind: 'release', subscription: 'checks' });
		await timeout(0);

		assert.deepStrictEqual({ offered, forwarded, requests, answered, reoffered, withdrawn, disposed, rejected: sent() }, {
			offered: { method: RegisterClientArtifactIntegrationsExtensionMethod, params: { integrations: [{ id: 'exp', label: 'ExP', automationOptions: [] }] } },
			forwarded: { method: ClientArtifactIntegrationUpdateExtensionMethod, params: update },
			requests: [{ kind: 'release', subscription: 'checks' }],
			answered: { id: 61, result: { kind: 'ok' }, error: undefined },
			reoffered: { method: RegisterClientArtifactIntegrationsExtensionMethod, params: { integrations: [{ id: 'exp', label: 'Experiments', automationOptions: [] }] } },
			withdrawn: { method: RegisterClientArtifactIntegrationsExtensionMethod, params: { integrations: [] } },
			disposed: 1,
			rejected: { id: 62, result: undefined, error: 'This client is not serving artifact integrations' },
		});
	});

	suite('client certificates', () => {
		function createCertificateClient(provider?: IAgentHostClientCertificatesProvider) {
			const transports: TestProtocolTransport[] = [];
			const transportFactory = () => {
				const transport = disposables.add(new class extends TestProtocolTransport implements IClientTransport {
					readonly responses = new Map<number, DeferredPromise<ProtocolTransportMessage>>();
					async connect(): Promise<void> { }
					override send(message: ProtocolTransportMessage): void {
						super.send(message);
						if (hasKey(message, { id: true }) && typeof message.id === 'number') {
							this.responses.get(message.id)?.complete(message);
						}
						if (hasKey(message, { id: true, method: true }) && typeof message.id === 'number') {
							const result = message.method === 'initialize'
								? { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] }
								: message.method === 'reconnect'
									? { type: ReconnectResultType.Replay, actions: [], missing: [] }
									: message.method === 'authenticate' ? { authenticated: true } : {};
							queueMicrotask(() => this.fireMessage({ jsonrpc: '2.0', id: message.id, result }));
						}
					}
					requestCertificates(id: number): Promise<ProtocolTransportMessage> {
						const response = new DeferredPromise<ProtocolTransportMessage>();
						this.responses.set(id, response);
						this.fireExtensionRequest(id, LoadClientCertificatesExtensionMethod, {});
						return response.p;
					}
				}());
				transports.push(transport);
				return transport;
			};
			const connections: ReturnType<typeof transportFactory>[] = [];
			const trust = createWorkspaceTrustServices();
			const client = disposables.add(new AgentHostProtocolClient(
				'test.example:1234', () => {
					const transport = transportFactory();
					connections.push(transport);
					return transport;
				},
				{
					clientCertificates: provider,
					resolveInitialAuthentication: async () => ({ resource: 'https://api.github.com', token: 'test-token' }),
					reconnectPolicy: { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 },
				},
				new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService,
				workspaceTrustEnablementService, trust.management, trust.request,
				nullAssignmentService,
			));
			return { client, connections };
		}

		for (const enabled of [false, true]) {
			test(`advertises eligible certificate serving without loading on connect or reconnect (enabled=${enabled})`, async () => {
				let loads = 0;
				const { client, connections } = createCertificateClient({
					isEnabled: () => enabled,
					loadCertificates: async () => { loads++; return ['CLIENT CA']; },
				});
				await client.connect();
				const reconnected = Event.toPromise(client.onDidReconnect);
				connections[0].fireClose();
				await reconnected;
				assert.strictEqual(loads, 0);
				const handshakes = connections.map(connection => connection.sentMessages[0]);
				const response = await connections[1].requestCertificates(1000);
				assert.deepStrictEqual({
					loads,
					capabilities: handshakes.map(message => hasKey(message, { params: true }) ? (message.params as { _meta: Record<string, unknown> })._meta['vscode.clientCertificates'] : undefined),
					result: hasKey(response, { result: true }) ? response.result : undefined,
				}, {
					loads: enabled ? 1 : 0,
					capabilities: [enabled ? true : undefined, enabled ? true : undefined],
					result: { certificates: enabled ? ['CLIENT CA'] : [] },
				});
			});
		}

		test('does not serve certificates after forwarding is disabled', async () => {
			let enabled = true;
			const { client, connections } = createCertificateClient({
				isEnabled: () => enabled,
				loadCertificates: async () => { assert.fail('Disabled provider must not run'); },
			});
			await client.connect();
			enabled = false;
			const response = await connections[0].requestCertificates(1000);
			assert.deepStrictEqual(hasKey(response, { result: true }) ? response.result : undefined, { certificates: [] });
		});

		test('a failed certificate request does not close the connection', async () => {
			const { client, connections } = createCertificateClient({
				isEnabled: () => true,
				loadCertificates: async () => { throw new Error('Certificate loading failed'); },
			});
			await client.connect();
			const response = await connections[0].requestCertificates(1000);
			assert.deepStrictEqual({
				state: client.connectionState,
				message: hasKey(response, { error: true }) ? response.error.message : undefined,
			}, { state: AgentHostClientState.Connected, message: 'Certificate loading failed' });
		});

		test('a delayed certificate response is not sent on a replacement transport', async () => {
			const result = new DeferredPromise<readonly string[]>();
			const started = new DeferredPromise<void>();
			const { client, connections } = createCertificateClient({
				isEnabled: () => true,
				loadCertificates: async () => { started.complete(); return result.p; },
			});
			await client.connect();
			connections[0].fireExtensionRequest(1000, LoadClientCertificatesExtensionMethod, {});
			await started.p;
			const reconnected = Event.toPromise(client.onDidReconnect);
			connections[0].fireClose();
			await reconnected;
			result.complete(['STALE CA']);
			await timeout(0);
			assert.deepStrictEqual(connections.map(connection => connection.sentMessages.some(message => hasKey(message, { id: true }) && message.id === 1000)), [true, false]);
		});
	});

	suite('worktree cleanup', () => {
		test('never sends force cleanup to hosts without the explicit capability', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.worktreeCleanup': true, 'vscode.managedWorktrees': true });
			const before = transport.sentMessages.length;
			await assert.rejects(client.sessionWorktreeCleanup(URI.parse('opaque-session://tenant/session'), true, true), /does not support forced/);
			await assert.rejects(client.cleanupManagedWorktree(URI.file('/repo'), URI.file('/repo.worktrees/recovered'), 'agents/recovered', true), /does not support forced/);
			assert.deepStrictEqual(transport.sentMessages.slice(before), []);
		});

		test('forwards force cleanup without changing an opaque host session identity', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.worktreeCleanup': true, 'vscode.forceWorktreeCleanup': true });
			const cleanup = client.sessionWorktreeCleanup(URI.parse('opaque-session://tenant/exact-id'), true, true);
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { state: 'unknown' } });
			await cleanup;
			assert.deepStrictEqual(request.params, { session: 'opaque-session://tenant/exact-id', retry: true, force: true });
		});

		test('does not send managed cleanup requests without the capability', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const before = transport.sentMessages.length;
			const worktrees = await client.listManagedWorktrees([URI.file('/repo')]);
			await assert.rejects(client.cleanupManagedWorktree(URI.file('/repo'), URI.file('/repo.worktrees/session'), 'agents/session'), /does not support/);
			assert.deepStrictEqual({ worktrees, requests: transport.sentMessages.slice(before) }, { worktrees: [], requests: [] });
		});

		test('validates managed inventory and forwards an explicit branch-bound cleanup', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.managedWorktrees': true });
			const inventory = client.listManagedWorktrees([URI.file('/repo')]);
			const listRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: listRequest.id, result: [{ repository: 'file:///repo', worktree: 'file:///repo.worktrees/recovered', branch: 'agents/recovered', cleanupStatus: { state: 'unknown' } }] });
			const worktrees = await inventory;
			const cleanup = client.cleanupManagedWorktree(URI.parse(worktrees[0].repository), URI.parse(worktrees[0].worktree), worktrees[0].branch);
			const cleanupRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: cleanupRequest.id, result: null });
			await cleanup;
			assert.deepStrictEqual({
				list: { method: listRequest.method, params: listRequest.params },
				cleanup: { method: cleanupRequest.method, params: cleanupRequest.params },
			}, {
				list: { method: 'vscode/listManagedWorktrees', params: { repositories: ['file:///repo'] } },
				cleanup: { method: 'vscode/cleanupManagedWorktree', params: { repository: 'file:///repo', worktree: 'file:///repo.worktrees/recovered', branch: 'agents/recovered' } },
			});
		});

		test('rejects malformed managed inventory', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.managedWorktrees': true });
			const inventory = client.listManagedWorktrees([URI.file('/repo')]);
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: [{ worktree: 'file:///repo.worktrees/recovered' }] });
			await assert.rejects(inventory, /invalid worktree inventory/);
		});

		for (const capability of [undefined, false, 'true', {}]) {
			test(`does not offer retry without a valid capability (${JSON.stringify(capability)})`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.worktreeCleanup': capability });
				const before = transport.sentMessages.length;
				const status = await client.sessionWorktreeCleanup(URI.parse('opaque-session://host/session'), false);
				await assert.rejects(client.sessionWorktreeCleanup(URI.parse('opaque-session://host/session'), true), /does not support/);
				assert.deepStrictEqual({ status, requests: transport.sentMessages.slice(before) }, { status: undefined, requests: [] });
			});
		}

		for (const retry of [false, true]) {
			test(`preserves the advertised opaque session URI for retry=${retry}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.worktreeCleanup': true });
				const status = client.sessionWorktreeCleanup(URI.parse('opaque-session://tenant/exact-id'), retry);
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { state: 'failed', message: 'permission denied' } });
				assert.deepStrictEqual({
					method: request.method, params: request.params, status: await status,
				}, {
					method: 'vscode/sessionWorktreeCleanup',
					params: { session: 'opaque-session://tenant/exact-id', retry },
					status: { state: 'failed', message: 'permission denied' },
				});
			});
		}

		test('rejects malformed cleanup outcomes', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.worktreeCleanup': true });
			const status = client.sessionWorktreeCleanup(URI.parse('opaque-session://tenant/session'), false);
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { state: 'failed', message: 123 } });
			await assert.rejects(status, /invalid worktree cleanup status/);
		});

		test('requires explicit preparation support and preserves opaque session identities', async () => {
			const unsupported = createClient();
			await connectClient(unsupported.client, unsupported.transport, { 'vscode.worktreeCleanup': true });
			await assert.rejects(unsupported.client.prepareSessionWorktreeCleanup(URI.parse('opaque-session://tenant/exact-id')), /does not support preparing/);
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.prepareSessionWorktreeCleanup': true });
			const preparation = client.prepareSessionWorktreeCleanup(URI.parse('opaque-session://tenant/exact-id'));
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await preparation;
			assert.deepStrictEqual({ method: request.method, params: request.params }, {
				method: 'vscode/prepareSessionWorktreeCleanup', params: { session: 'opaque-session://tenant/exact-id' },
			});
		});
	});

	suite('worktree disk usage', () => {
		test('forwards an opaque host-advertised session identity for persistent caching', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.worktreeDiskUsage': true });
			const session = URI.parse('other-host:/opaque/session');
			const measurement = client.measureWorktreeDiskUsage(URI.file('/worktree'), CancellationToken.None, session);
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { sizeBytes: 1234 } });
			assert.deepStrictEqual({ size: await measurement, session: (request.params as { session: string }).session }, {
				size: 1234, session: session.toString(),
			});
		});

		for (const capability of [undefined, false, 'true', {}]) {
			test(`does not fall back to filesystem RPCs without a valid capability (${JSON.stringify(capability)})`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.worktreeDiskUsage': capability });
				const before = transport.sentMessages.length;
				assert.deepStrictEqual({
					size: await client.measureWorktreeDiskUsage(URI.file('/worktree'), CancellationToken.None),
					requests: transport.sentMessages.slice(before),
				}, { size: undefined, requests: [] });
			});
		}

		for (const identity of [LOCAL_AGENT_HOST_RESOURCE_IDENTITY, 'test.example:1234'] as const) {
			test(`uses one aggregate request on ${typeof identity === 'string' ? 'remote' : 'local'} hosts`, async () => {
				const { client, transport } = createClientForIdentity(identity);
				await connectClient(client, transport, { 'vscode.worktreeDiskUsage': true });
				const root = URI.file('/worktree with spaces');
				const before = transport.sentMessages.length;
				const measurement = client.measureWorktreeDiskUsage(
					typeof identity === 'string' ? toAgentHostUri(root, agentHostAuthority(identity)) : root, CancellationToken.None);
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { sizeBytes: 1234 } });
				assert.deepStrictEqual({
					size: await measurement,
					requests: transport.sentMessages.slice(before),
				}, {
					size: 1234,
					requests: [{
						jsonrpc: '2.0', id: request.id, method: 'vscode/measureWorktreeDiskUsage',
						params: { uri: root.toString(), requestId: (request.params as { requestId: string }).requestId },
					}],
				});
			});
		}

		test('cancellation sends a single host cancellation and rejects immediately', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.worktreeDiskUsage': true });
			const cancellation = disposables.add(new CancellationTokenSource());
			const measurement = client.measureWorktreeDiskUsage(URI.file('/worktree'), cancellation.token);
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			cancellation.cancel();
			await assert.rejects(measurement, error => error instanceof CancellationError);
			const cancel = transport.sentMessages.at(-1) as JsonRpcRequest;
			assert.deepStrictEqual({ method: cancel.method, params: cancel.params }, {
				method: 'vscode/cancelWorktreeDiskUsage',
				params: { requestId: (request.params as { requestId: string }).requestId },
			});
			transport.fireMessage({ jsonrpc: '2.0', id: cancel.id, result: null });
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
		});

		test('preserves a conforming hosts opaque worktree URI', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.worktreeDiskUsage': true });
			const root = URI.parse('custom-worktree://tenant/opaque-checkout');
			const measurement = client.measureWorktreeDiskUsage(root, CancellationToken.None);
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
			assert.deepStrictEqual({ uri: (request.params as { uri: string }).uri, size: await measurement }, {
				uri: root.toString(), size: undefined,
			});
		});

		for (const sizeBytes of [-1, NaN, 1.5, '123']) {
			test(`rejects an invalid host size (${sizeBytes})`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.worktreeDiskUsage': true });
				const measurement = client.measureWorktreeDiskUsage(URI.file('/worktree'), CancellationToken.None);
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { sizeBytes } });
				await assert.rejects(measurement, /invalid worktree size/);
			});
		}
	});

	suite('Web PubSub receiver capabilities', () => {
		const prefix = 'user.owner.env.remote.client.client';

		class RelaySocket implements IWebSocketLike {
			onopen: (() => void) | null = null;
			onmessage: ((event: { data: unknown }) => void) | null = null;
			onclose: ((event: { code: number; reason: string }) => void) | null = null;
			onerror: ((event: unknown) => void) | null = null;
			readonly sent: { type: string; group?: string; ackId?: number; data?: { kind: string; accepts?: string[]; data?: JsonRpcRequest } }[] = [];

			constructor(readonly rejectAdvertisement: boolean) {
				queueMicrotask(() => this.receive({ type: 'system', event: 'connected' }));
			}

			receive(frame: object): void {
				this.onmessage?.({ data: JSON.stringify(frame) });
			}

			send(data: string): void {
				const frame = JSON.parse(data) as typeof this.sent[number];
				this.sent.push(frame);
				if (frame.ackId !== undefined) {
					queueMicrotask(() => this.receive({ type: 'ack', ackId: frame.ackId, success: !(this.rejectAdvertisement && frame.data?.kind === 'capabilities') }));
				}
				const request = frame.data?.data;
				if (request?.id !== undefined) {
					const result = request.method === 'initialize'
						? { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] }
						: request.method === 'reconnect' ? { type: ReconnectResultType.Replay, actions: [], missing: [] } : {};
					queueMicrotask(() => this.receive({
						type: 'message', from: 'group', group: `${prefix}.to-client`, dataType: 'json',
						data: { kind: 'message', generation: 7, data: { jsonrpc: '2.0', id: request.id, result } },
					}));
				}
			}

			close(): void { }
		}

		function createRelayClient(rejectAdvertisement = false) {
			const sockets: RelaySocket[] = [];
			const logService = new NullLogService();
			const factory = () => new WebPubSubRelayTransport({
				clientId: 'client',
				url: 'wss://relay.example',
				toHostGroup: `${prefix}.to-host`,
				joinGroups: [`${prefix}.broadcast`, `${prefix}.to-client`],
				webSocketFactory: () => {
					const socket = new RelaySocket(rejectAdvertisement);
					sockets.push(socket);
					return socket;
				},
			}, logService);
			const client = disposables.add(new AgentHostProtocolClient('relay.example', factory, {
				clientId: 'client',
				reconnectPolicy: { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 },
			}, logService, createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService,
				new TestWorkspaceTrustManagementService(), new class extends mock<IWorkspaceTrustRequestService>() { }(), nullAssignmentService));
			return { client, sockets };
		}

		test('advertises before initialization and re-establishes negotiation on a replacement transport', async () => {
			const { client, sockets } = createRelayClient();
			await client.connect();
			const recovered = Event.toPromise(client.onDidReconnect);
			sockets[0].onclose?.({ code: 1006, reason: '' });
			await recovered;
			const expectedControl = { kind: 'capabilities', accepts: ['batch'] };
			assert.deepStrictEqual({
				state: client.connectionState,
				publications: sockets.map(socket => socket.sent.filter(frame => frame.type === 'sendToGroup').map(frame => ({
					group: frame.group,
					control: frame.data?.kind === 'capabilities' ? frame.data : undefined,
					method: frame.data?.data?.method,
				}))),
			}, {
				state: AgentHostClientState.Connected,
				publications: ['initialize', 'reconnect'].map(method => [
					{ group: `${prefix}.to-host`, control: expectedControl, method: undefined },
					{ group: `${prefix}.to-host`, control: undefined, method },
					{ group: `${prefix}.to-host`, control: expectedControl, method: undefined },
				]),
			});
		});

		test('reports the initiating relay close before reconnecting and does not report disposal', async () => {
			const { client, sockets } = createRelayClient();
			await client.connect();
			const observations: object[] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase === 'transport.closed') {
					observations.push({ reason: event.closeReason, state: client.connectionState });
				}
			}));
			disposables.add(client.onDidChangeConnectionState(state => observations.push({ state })));
			const recovered = Event.toPromise(client.onDidReconnect);
			sockets[0].receive({
				type: 'message', from: 'group', group: `${prefix}.to-client`, dataType: 'json',
				data: { kind: 'closed', generation: 7 },
			});
			sockets[0].onclose?.({ code: 1006, reason: 'private remote text' });
			await recovered;
			client.dispose();
			assert.deepStrictEqual(observations, [
				{ reason: 'hostLaneClosed', state: AgentHostClientState.Connected },
				{ state: AgentHostClientState.Reconnecting },
				{ state: AgentHostClientState.Connected },
				{ state: AgentHostClientState.Closed },
			]);
		});

		test('fails the client connection before AHP initialization when capability publication is rejected', async () => {
			const { client, sockets } = createRelayClient(true);
			const reasons: IConnectionDiagnosticEvent['closeReason'][] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase === 'transport.connect' && event.outcome === 'failed') {
					reasons.push(event.closeReason);
				}
			}));
			await assert.rejects(client.connect(), /WPS publish failed/);
			assert.deepStrictEqual({
				reasons, frames: sockets[0].sent.filter(frame => frame.type === 'sendToGroup').map(frame => frame.data),
			}, { reasons: ['publishRejected'], frames: [{ kind: 'capabilities', accepts: ['batch'] }] });
		});
	});

	suite('windowed state delivery', () => {
		const channel = 'session-store://tenant/sessions/windowed?generation%3D2';
		const flowControl = {
			clientReceive: agentHostStateReceiveLimits,
			hostReceive: { windowBytes: 64 * 1024, maxFrameBytes: 1024 },
		};
		const state: SessionState = {
			provider: 'other-agent', title: 'Initial', status: SessionStatus.Idle,
			lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
		};

		test('offers windowing only for non-root state subscriptions and accepts an ordinary snapshot', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const offered: unknown[] = [];
			const snapshots: IStateSnapshot[] = [];
			for (const snapshot of [
				{ resource: channel, state, fromSeq: 5 },
				{ resource: ROOT_STATE_URI, state: { agents: [] }, fromSeq: 6 },
			]) {
				const pending = client.subscribe(URI.parse(snapshot.resource));
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				offered.push(request.params);
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { snapshot } });
				snapshots.push(await pending);
			}
			const stateless = client.subscribeStateless(URI.parse('ahp-otlp://host/opaque-logs'));
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			offered.push(request.params);
			transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
			await stateless;
			client.dispatch(channel, { type: ActionType.SessionTitleChanged, title: 'Ordinary' });
			assert.deepStrictEqual({ offered, snapshots, dispatch: transport.sentMessages.at(-1) }, {
				offered: [
					{ channel, flowControl: { receive: agentHostStateReceiveLimits } },
					{ channel: URI.parse(ROOT_STATE_URI).toString() },
					{ channel: 'ahp-otlp://host/opaque-logs' },
				],
				snapshots: [{ resource: channel, state, fromSeq: 5 }, { resource: ROOT_STATE_URI, state: { agents: [] }, fromSeq: 6 }],
				dispatch: { jsonrpc: '2.0', method: 'dispatchAction', params: { channel, clientSeq: 1, action: { type: ActionType.SessionTitleChanged, title: 'Ordinary' } } },
			});
		});

		test('offers only a window to a tunnel host without combined paging support and accepts ordinary delivery', async () => {
			const { client, transport } = createClient(disposables.add(new TestProtocolTransport(AgentHostClientConnectionKind.DevTunnel)));
			await connectClient(client, transport);
			const chat = URI.parse('store://other-host/conversations/opaque');
			const resource = chat.toString();
			const ref = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, chat, 'test'));
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			const state = createChatState({ resource, title: 'History', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() });
			transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { snapshot: { resource, state, fromSeq: 5 } } });
			await flushMicrotasks();
			assert.deepStrictEqual([request.params, ref.object.verifiedValue?.resource, ref.object.verifiedValue?.title], [
				{ channel: resource, flowControl: { receive: agentHostStateReceiveLimits } }, resource, 'History',
			]);
		});

		test('offers both frame-limit spellings to a pre-sync host and accepts its legacy-only limits', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const pending = client.subscribe(URI.parse(channel));
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireWireMessage({
				jsonrpc: '2.0', id: request.id,
				result: JSON.parse('{"flowControl":{"clientReceive":{"windowBytes":1048576,"maximumFrameBytes":16777216},"hostReceive":{"windowBytes":65536,"maximumFrameBytes":1024}}}'),
			});
			const snapshot = { resource: channel, state, fromSeq: 5 };
			transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot } });
			assert.deepStrictEqual({ offered: request.params, snapshot: await pending }, {
				offered: { channel, flowControl: { receive: { windowBytes: 1048576, maxFrameBytes: 16777216, maximumFrameBytes: 16777216 } } },
				snapshot,
			});
		});

		test('cancels a late subscribe reply after unsubscribe and starts fresh counters', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const closed = sinon.spy(transport, 'dispose');
			const resource = URI.parse(AUTOMATION_CATALOG_URI);
			const automationChannel = resource.toString();
			const stale = assert.rejects(client.subscribe(resource), error => error instanceof CancellationError);
			const first = transport.sentMessages.at(-1) as JsonRpcRequest;
			client.unsubscribe(resource);
			const fresh = client.subscribe(resource);
			const second = transport.sentMessages.at(-1) as JsonRpcRequest;
			const snapshot = { resource: automationChannel, state: { entries: [] }, fromSeq: 2 };
			const text = JSON.stringify({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel: automationChannel, snapshot } });
			transport.fireWireMessage({ jsonrpc: '2.0', id: first.id, result: { flowControl } });
			transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/frame', params: { channel: automationChannel, data: text.slice(0, 40), final: false } });
			transport.fireWireMessage({ jsonrpc: '2.0', id: second.id, result: { flowControl } });
			const frames = [text.slice(0, 40), text.slice(40)].map((data, index) => ({
				jsonrpc: '2.0' as const, method: 'channel/frame', params: { channel: automationChannel, data, final: index === 1 },
			}));
			const credited = Event.toPromise(Event.filter(transport.onDidSend, () => transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'channel/credit')));
			for (const frame of frames) {
				transport.fireWireMessage(frame);
			}
			await stale;
			const result = await fresh;
			client['_windowedChannels'].get(automationChannel)?.flushCredit();
			await credited;
			assert.deepStrictEqual({ result, closed: closed.called, credit: transport.sentMessages.at(-1) }, {
				result: snapshot, closed: false,
				credit: { jsonrpc: '2.0', method: 'channel/credit', params: { channel: automationChannel, consumedBytes: frames.reduce((bytes, frame) => bytes + JSON.stringify(frame).length * 2, 0) } },
			});
		});

		for (const reply of ['accepted', 'declined', 'failed'] as const) {
			test(`holds dispatches until a windowed subscribe is ${reply}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport);
				const closed = sinon.spy(transport, 'dispose');
				const chat = 'chat-store://tenant/conversations/opaque';
				const pending = client.subscribe(URI.parse(chat));
				const rejected = reply === 'failed' ? assert.rejects(pending, /Subscription failed/) : undefined;
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				// Equal sizes: the window fits exactly one whole dispatch, so the second waits for credit.
				const dispatches = [1, 2].map(clientSeq => ({
					jsonrpc: '2.0' as const, method: 'dispatchAction',
					params: { channel: chat, clientSeq, action: { type: ActionType.ChatIsReadChanged, isRead: true } },
				} as const));
				for (const message of dispatches) {
					client.dispatch(chat, message.params.action);
				}
				const getDispatches = () => transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'dispatchAction' && (message.params as DispatchActionParams).channel === chat);
				const beforeReply = getDispatches();
				const snapshot = { resource: chat, state: createChatState({ resource: chat, title: 'Chat', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() }), fromSeq: 0 };
				if (reply === 'failed') {
					transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, error: { code: JsonRpcErrorCodes.InternalError, message: 'Subscription failed' } });
				} else {
					transport.fireWireMessage({
						jsonrpc: '2.0', id: request.id, result: reply === 'accepted'
							? { flowControl: { ...flowControl, hostReceive: { ...flowControl.hostReceive, windowBytes: JSON.stringify(dispatches[0]).length * 2 } } }
							: { snapshot }
					});
				}
				await flushMicrotasks();
				const afterReply = getDispatches();
				if (reply === 'accepted') {
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/credit', params: { channel: chat, consumedBytes: JSON.stringify(dispatches[0]).length * 2 } });
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel: chat, snapshot } });
				}
				await (rejected ?? pending);
				await flushMicrotasks();
				assert.deepStrictEqual({ beforeReply, afterReply, dispatches: getDispatches(), closed: closed.called }, {
					beforeReply: [], afterReply: reply === 'accepted' ? dispatches.slice(0, 1) : dispatches, dispatches, closed: false,
				});
			});
		}

		test('unsubscribing releases bundles waiting for credit but preserves sent and shared roots', async () => {
			const { resources, held } = trackBundleHolds();
			const { client, transport } = createClient(undefined, resources);
			await connectClient(client, transport);
			const resource = URI.parse(channel);
			const pending = client.subscribe(resource);
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			const publication = (...names: string[]): SessionActiveClientSetAction => ({
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: client.clientId, tools: [], customizations: names.map(syncedBundle) },
			});
			const first = publication('sent', 'shared');
			const windowBytes = JSON.stringify({ jsonrpc: '2.0', method: 'dispatchAction', params: { channel, clientSeq: 1, action: first } }).length * 2;
			client.dispatch(channel, first);
			client.dispatch(channel, publication('queued', 'shared'));
			transport.fireWireMessage({
				jsonrpc: '2.0', id: request.id,
				result: { flowControl: { ...flowControl, hostReceive: { windowBytes, maxFrameBytes: 4096 } } },
			});
			transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state, fromSeq: 5 } } });
			await pending;
			await flushMicrotasks();
			const sent = transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'dispatchAction' && (message.params as DispatchActionParams).channel === channel);
			const before = [...new Set(held())].sort();
			client.unsubscribe(resource);
			await flushMicrotasks();
			const after = held().sort();
			client.dispose();
			assert.deepStrictEqual({ sent: sent.length, before, after, closed: held() }, {
				sent: 1, before: ['/queued', '/sent', '/shared'], after: ['/sent', '/shared'], closed: [],
			});
		});

		test('drops dispatches held by a subscribe when the transport closes', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const rejected = assert.rejects(client.subscribe(URI.parse(channel)), error => error instanceof ProtocolError && error.code === -32000);
			client.dispatch(channel, { type: ActionType.SessionTitleChanged, title: 'Lost' });
			transport.fireClose();
			await rejected;
			assert.deepStrictEqual({
				state: client.connectionState,
				dispatches: transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'dispatchAction' && (message.params as DispatchActionParams).channel === channel),
			}, { state: AgentHostClientState.Closed, dispatches: [] });
		});

		test('reports a throwing notification handler without closing the windowed transport', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const closed = sinon.spy(transport, 'dispose');
			const pending = client.subscribe(URI.parse(channel));
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { flowControl } });
			transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state, fromSeq: 5 } } });
			await pending;
			const error = new Error('Notification handler failed');
			const errors: Error[] = [];
			const previousHandler = errorHandler.getUnexpectedErrorHandler();
			const handler = sinon.stub(client['_devContainerService'], 'handleNotification').throws(error);
			setUnexpectedErrorHandler(error => errors.push(error));
			try {
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 6, action: { type: ActionType.SessionTitleChanged, title: 'Throwing' } } });
			} finally {
				handler.restore();
				setUnexpectedErrorHandler(previousHandler);
			}
			const actions: ActionEnvelope[] = [];
			disposables.add(client.onDidAction(action => actions.push(action)));
			const next = { channel, serverSeq: 7, action: { type: ActionType.SessionTitleChanged, title: 'Still connected' } } as const;
			transport.fireWireMessage({ jsonrpc: '2.0', method: 'action', params: next });
			assert.deepStrictEqual({ errors, actions, closed: closed.called }, { errors: [error], actions: [next], closed: false });
		});

		for (const fragmented of [false, true]) {
			test(`waits for ${fragmented ? 'a fragmented' : 'an immediate same-batch'} snapshot and credits subsequent actions`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport);
				const subscription = disposables.add(client.getSubscription<SessionState>(StateComponents.Session, URI.parse(channel), 'test'));
				await flushMicrotasks();
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { flowControl } });
				const beforeSnapshot = subscription.object.verifiedValue;
				const snapshot = { resource: channel, state: { ...state, title: 'Snapshot' }, fromSeq: 5 };
				const message = { jsonrpc: '2.0' as const, method: 'channel/snapshot', params: { channel, snapshot } };
				const messages: JsonRpcNotification[] = [];
				if (fragmented) {
					const text = JSON.stringify(message);
					for (let offset = 0; offset < text.length; offset += 100) {
						messages.push({ jsonrpc: '2.0', method: 'channel/frame', params: { channel, data: text.slice(offset, offset + 100), final: offset + 100 >= text.length } });
					}
				} else {
					messages.push(message);
				}
				messages.push({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 6, action: { type: ActionType.SessionTitleChanged, title: 'Updated' } } });
				const credited = Event.toPromise(Event.filter(transport.onDidSend, () => transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'channel/credit')));
				for (const message of messages) {
					transport.fireWireMessage(message);
				}
				client['_windowedChannels'].get(channel)?.flushCredit();
				await credited;
				await flushMicrotasks();
				const credit = transport.sentMessages.findLast(message => hasKey(message, { method: true }) && message.method === 'channel/credit');
				assert.deepStrictEqual({ beforeSnapshot, state: subscription.object.verifiedValue, credit }, {
					beforeSnapshot: undefined,
					state: { ...state, title: 'Updated' },
					credit: { jsonrpc: '2.0', method: 'channel/credit', params: { channel, consumedBytes: messages.reduce((bytes, message) => bytes + JSON.stringify(message).length * 2, 0) } },
				});
			});
		}

		test('waits after acceptance, resolves all snapshot waiters, and fragments outgoing dispatches', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			let completed = 0;
			const pending = [0, 1].map(async () => {
				const snapshot = await client.subscribe(URI.parse(channel));
				completed++;
				return snapshot;
			});
			for (const request of transport.sentMessages.filter((message): message is JsonRpcRequest => 'method' in message && message.method === 'subscribe' && 'id' in message)) {
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { flowControl } });
			}
			await flushMicrotasks();
			const beforeSnapshot = completed;
			const snapshot = { resource: channel, state, fromSeq: 5 };
			transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot } });
			const snapshots = await Promise.all(pending);
			const action = { type: ActionType.SessionTitleChanged, title: 'x'.repeat(1000) } as const;
			client.dispatch(channel, action);
			await flushMicrotasks();
			const frames = transport.sentMessages.filter((message): message is JsonRpcNotification => 'method' in message && message.method === 'channel/frame');
			assert.deepStrictEqual({ beforeSnapshot, snapshots, fragmented: frames.length > 1, dispatch: JSON.parse(frames.map(frame => (frame.params as { data: string }).data).join('')) }, {
				beforeSnapshot: 0, snapshots: [snapshot, snapshot], fragmented: true,
				dispatch: { jsonrpc: '2.0', method: 'dispatchAction', params: { channel, clientSeq: 1, action } },
			});
		});

		for (const connectionKind of [AgentHostClientConnectionKind.WebPubSub, AgentHostClientConnectionKind.MissionControl]) {
			test(`does not offer state windows on ${connectionKind}`, async () => {
				const { client, transport } = createClient(disposables.add(new TestProtocolTransport(connectionKind)));
				await connectClient(client, transport);
				const pending = client.subscribe(URI.parse(channel));
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				const snapshot = { resource: channel, state, fromSeq: 5 };
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { snapshot } });
				assert.deepStrictEqual({ params: request.params, snapshot: await pending }, { params: { channel }, snapshot });
			});
		}

		for (const limit of ['windowBytes', 'maxFrameBytes'] as const) {
			test(`rejects a host that increases the offered ${limit}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport);
				const rejected = assert.rejects(client.subscribe(URI.parse(channel)), /Host increased requested state receive limits/);
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { flowControl: { ...flowControl, clientReceive: { ...agentHostStateReceiveLimits, [limit]: agentHostStateReceiveLimits[limit] + 1 } } } });
				await rejected;
			});
		}

		for (const unsubscribe of [false, true]) {
			test(`${unsubscribe ? 'unsubscribe' : 'transport loss'} rejects a pending channel snapshot`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport);
				const rejected = assert.rejects(client.subscribe(URI.parse(channel)), error => unsubscribe ? error instanceof CancellationError : error instanceof ProtocolError && error.code === -32000);
				const request = transport.sentMessages.at(-1) as JsonRpcRequest;
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { flowControl } });
				await flushMicrotasks();
				if (unsubscribe) {
					client.unsubscribe(URI.parse(channel));
				} else {
					transport.fireClose();
				}
				await rejected;
			});
		}
	});

	suite('confirmed dispatch', () => {
		const channel = 'session-store://tenant/sessions/draft?generation%3D2';
		const action = { type: ActionType.SessionConfigChanged, config: { isolation: 'worktree' } } as const;

		async function createSubscribedClient(initialized = true) {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const ref = disposables.add(client.getSubscription<SessionState>(StateComponents.Session, URI.parse(channel), 'confirmed dispatch test'));
			await flushMicrotasks();
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'subscribe' && (message.params as { channel: string }).channel === channel);
			assert.ok(request);
			const snapshot = {
				resource: channel, fromSeq: 0,
				state: createSessionState({
					resource: channel, provider: 'third-party', title: 'Draft', status: SessionStatus.Idle,
					createdAt: '2026-10-02T00:00:00.000Z', modifiedAt: '2026-10-02T00:00:00.000Z',
				}),
			};
			const initialize = async () => {
				transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { snapshot } });
				await flushMicrotasks();
			};
			if (initialized) {
				await initialize();
			}
			return { client, transport, ref, initialize, request };
		}

		function getDispatch(transport: TestProtocolTransport): DispatchActionParams | undefined {
			const message = transport.sentMessages.findLast((message): message is JsonRpcNotification => hasKey(message, { method: true }) && message.method === 'dispatchAction' && (message.params as DispatchActionParams).channel === channel);
			return message?.params as DispatchActionParams | undefined;
		}

		function echo(client: AgentHostProtocolClient, transport: TestProtocolTransport, dispatch: DispatchActionParams, overrides: Partial<ActionEnvelope> = {}): ActionEnvelope {
			const envelope: ActionEnvelope = {
				channel, action: dispatch.action, serverSeq: dispatch.clientSeq,
				origin: { clientId: client.clientId, clientSeq: dispatch.clientSeq },
				...overrides,
			};
			transport.fireMessage({ jsonrpc: '2.0', method: 'action', params: envelope });
			return envelope;
		}

		test('waits for the held snapshot before dispatching and preserves opaque host identity', async () => {
			const { client, transport, ref, initialize } = await createSubscribedClient(false);
			const confirmed = client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None);
			assert.strictEqual(getDispatch(transport), undefined);
			await initialize();
			const dispatch = getDispatch(transport);
			assert.ok(dispatch);
			const envelope = echo(client, transport, dispatch);
			assert.deepStrictEqual({ dispatch, confirmed: await confirmed }, {
				dispatch: { channel, clientSeq: dispatch.clientSeq, action }, confirmed: envelope,
			});
		});

		for (const rejectionReason of [undefined, 'Configuration was rejected']) {
			test(`returns the matching ${rejectionReason ? 'rejection' : 'acceptance'} and ignores unrelated echoes`, async () => {
				const { client, transport, ref } = await createSubscribedClient();
				let settled = false;
				const confirmed = client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None).then(result => { settled = true; return result; });
				const dispatch = getDispatch(transport);
				assert.ok(dispatch);
				echo(client, transport, dispatch, { origin: { clientId: 'other-client', clientSeq: dispatch.clientSeq } });
				echo(client, transport, dispatch, { origin: { clientId: client.clientId, clientSeq: dispatch.clientSeq + 1 } });
				echo(client, transport, dispatch, { channel: 'session-store:/other' });
				await flushMicrotasks();
				assert.strictEqual(settled, false);
				const envelope = echo(client, transport, dispatch, { rejectionReason });
				assert.deepStrictEqual(await confirmed, envelope);
			});
		}

		test('correlates simultaneous dispatches acknowledged out of order', async () => {
			const { client, transport, ref } = await createSubscribedClient();
			const first = client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None);
			const firstDispatch = getDispatch(transport);
			assert.ok(firstDispatch);
			const second = client.dispatchConfirmed(channel, ref.object, { ...action, config: { isolation: 'folder' } }, CancellationToken.None);
			const secondDispatch = getDispatch(transport);
			assert.ok(secondDispatch);
			const secondEnvelope = echo(client, transport, secondDispatch, { rejectionReason: 'Rejected' });
			const firstEnvelope = echo(client, transport, firstDispatch);
			assert.deepStrictEqual(await Promise.all([first, second]), [firstEnvelope, secondEnvelope]);
		});

		test('rejects a subscription belonging to another channel without dispatching', async () => {
			const { client, transport } = await createSubscribedClient();
			await assert.rejects(client.dispatchConfirmed(channel, client.rootState, action, CancellationToken.None), /No matching held subscription/);
			assert.strictEqual(getDispatch(transport), undefined);
		});

		test('propagates subscription failure without sending a config action', async () => {
			const { client, transport, ref, request } = await createSubscribedClient(false);
			const failure = assert.rejects(client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None), /Session not found/);
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, error: { code: AhpErrorCodes.NotFound, message: 'Session not found' } });
			await failure;
			assert.strictEqual(getDispatch(transport), undefined);
		});

		for (const dispose of [false, true]) {
			test(`rejects pending and subsequent confirmations on ${dispose ? 'disposal' : 'transport loss'}`, async () => {
				const { client, transport, ref } = await createSubscribedClient();
				const failure = assert.rejects(client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None), /connection|transport/i);
				if (dispose) {
					client.dispose();
				} else {
					transport.fireClose();
				}
				await failure;
				await assert.rejects(client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None), /connection|transport/i);
			});
		}

		for (const initialized of [false, true]) {
			test(`waits for cancellation, not a timeout, during a stalled ${initialized ? 'acknowledgement' : 'subscription'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const { client, transport, ref, initialize } = await createSubscribedClient(initialized);
				const cancellation = disposables.add(new CancellationTokenSource());
				const started = Date.now();
				const confirmed = client.dispatchConfirmed(channel, ref.object, action, cancellation.token);
				let settled = false;
				void confirmed.then(() => { settled = true; }, () => { settled = true; });
				for (let i = 0; i < 12; i++) {
					transport.fireData();
					await timeout(5_000);
				}
				assert.deepStrictEqual({ settled, elapsed: Date.now() - started }, { settled: false, elapsed: 60_000 });
				const failure = assert.rejects(confirmed, error => error instanceof CancellationError);
				cancellation.cancel();
				await failure;
				if (!initialized) {
					await initialize();
					assert.strictEqual(getDispatch(transport), undefined);
				}
			}));
		}

		test('does not dispatch when the token is already cancelled', async () => {
			const { client, transport, ref } = await createSubscribedClient();
			await assert.rejects(client.dispatchConfirmed(channel, ref.object, action, CancellationToken.Cancelled), error => error instanceof CancellationError);
			assert.strictEqual(getDispatch(transport), undefined);
		});

		test('propagates synchronous send failure and releases its confirmation listeners', async () => {
			const { client, transport, ref } = await createSubscribedClient();
			const stub = sinon.stub(transport, 'send').throws(new Error('send failed'));
			try {
				await assert.rejects(client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None), /send failed/);
			} finally {
				stub.restore();
			}
			const confirmed = client.dispatchConfirmed(channel, ref.object, action, CancellationToken.None);
			const dispatch = getDispatch(transport);
			assert.ok(dispatch);
			const envelope = echo(client, transport, dispatch);
			assert.deepStrictEqual(await confirmed, envelope);
		});
	});

	test('creation addressing negotiates native host skew without requiring an extension on conforming hosts', async () => {
		const results = [];
		for (const provider of ['copilotcli', 'codex', 'claude']) {
			for (const meta of [
				{ 'vscode.agentHost': true },
				{ 'vscode.agentHost': true, [AgentHostSessionUrisCapabilityMetaKey]: 'true' },
				{ [AgentHostSessionUrisCapabilityMetaKey]: true, [AgentHostChatUrisCapabilityMetaKey]: true },
				{},
			]) {
				const { client, transport } = createClient();
				await connectClient(client, transport, meta);
				const creating = client.createSession({ provider });
				await flushMicrotasks();
				const sent = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'createSession' && typeof message.id === 'number');
				assert.ok(sent);
				const params = sent.params as { channel: string; provider: string };
				transport.fireMessage({ jsonrpc: '2.0', id: sent.id, result: null });
				const session = await creating;
				results.push([params.provider, URI.parse(params.channel).scheme, session.toString() === params.channel]);
			}
		}
		assert.deepStrictEqual(results, ['copilotcli', 'codex', 'claude'].flatMap(provider => [
			[provider, provider, true], [provider, provider, true], [provider, 'ahp-session', true], [provider, 'ahp-session', true],
		]));
	});

	test('a historical native root snapshot selects legacy creation at the client boundary', async () => {
		const results = [];
		for (const provider of ['copilotcli', 'codex', 'claude']) {
			const { client, transport } = createClient();
			const connecting = client.connect();
			await flushMicrotasks();
			const initialize = transport.sentMessages[0] as JsonRpcRequest;
			transport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: '0.9.0', serverSeq: 0,
					snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 0, state: { agents: [], _meta: { hostBuild: { version: 'older-native-build' } } } }],
				},
			});
			await connecting;
			const creating = client.createSession({ provider });
			await flushMicrotasks();
			const sent = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'createSession' && typeof message.id === 'number');
			assert.ok(sent);
			const params = sent.params as { channel: string; provider: string };
			transport.fireMessage({ jsonrpc: '2.0', id: sent.id, result: null });
			const resource = await creating;
			results.push([params.provider, resource.scheme, resource.toString() === params.channel]);
		}
		assert.deepStrictEqual(results, ['copilotcli', 'codex', 'claude'].map(provider => [provider, provider, true]));
	});
	for (const connectionKind of [AgentHostClientConnectionKind.WebPubSub, AgentHostClientConnectionKind.MissionControl]) {
		test(`${connectionKind} relay keep-alive continues during sixteen minutes of uninterrupted inbound traffic`, () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const transport = disposables.add(new TestProtocolTransport(connectionKind));
			const { client } = createClient(transport, undefined, { hasHighLoad: () => false });
			try {
				await connectClient(client, transport, { 'copilot.keepAliveTimeoutMs': 90_000 });
				let answered = 0;
				for (let second = 0; second < 16 * 60; second++) {
					transport.fireMessage({ jsonrpc: '2.0', id: -1, result: null });
					await timeout(1000);
					const requests = transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'ping');
					for (const request of requests.slice(answered)) {
						assert.ok(hasKey(request, { id: true }));
						transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
					}
					answered = requests.length;
				}
				assert.strictEqual(answered, 32);
				assert.strictEqual(client.connectionState, AgentHostClientState.Connected);
			} finally {
				client.dispose();
			}
		}));
	}

	test('Dev Container facade is capability gated for old and malformed hosts', async () => {
		const supported: boolean[] = [];
		for (const meta of [undefined, { 'vscode.devContainers': 'true' }, { 'vscode.devContainers': false }, getAgentHostExtensionInitializeResultMeta(true, true)]) {
			const { client, transport } = createClient();
			assert.strictEqual(client.devContainerService, undefined);
			await connectClient(client, transport, meta);
			supported.push(client.devContainerService !== undefined);
		}
		assert.deepStrictEqual(supported, [false, false, false, true]);
	});

	test('Dev Container facade uses the parent transport and validates notifications', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, true));
		const service = client.devContainerService;
		assert.ok(service);
		const output: string[] = [];
		const frames: string[] = [];
		const closed: string[] = [];
		const closeStates: AgentHostClientState[] = [];
		disposables.add(service.onDidOutput(event => output.push(event.data)));
		disposables.add(service.onDidRelayMessage(event => frames.push(event.data)));
		disposables.add(service.onDidCloseConnection(id => {
			closed.push(id);
			closeStates.push(client.connectionState);
		}));
		const docker = service.isDockerAvailable();
		await flushMicrotasks();
		const dockerRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
		assert.strictEqual(dockerRequest.method, DevContainerIsDockerAvailableExtensionMethod);
		transport.fireMessage({ jsonrpc: '2.0', id: dockerRequest.id, result: true });
		assert.strictEqual(await docker, true);
		const config = { connectionId: 'container', workspaceFolder: '/repo', name: 'Project' };
		const connecting = service.connect(config);
		await flushMicrotasks();
		const connectRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
		assert.deepStrictEqual({ method: connectRequest.method, params: connectRequest.params }, { method: DevContainerConnectExtensionMethod, params: config });
		const result = { connectionId: config.connectionId, address: 'devcontainer:test', name: config.name, remoteWorkspaceFolder: '/workspaces/project', hostWorkspaceFolder: '/repo' };
		transport.fireMessage({ jsonrpc: '2.0', id: connectRequest.id, result });
		assert.deepStrictEqual(await connecting, result);
		for (const [method, params] of [
			[DevContainerOutputNotification, { connectionId: 'container', data: 'output' }],
			[DevContainerRelayMessageNotification, { connectionId: 'container', data: 'frame' }],
			[DevContainerRelayMessageNotification, { connectionId: 'other-client', data: 'ignored' }],
			[DevContainerRelayMessageNotification, { connectionId: 'container', data: 1 }],
		] as const) {
			transport.fireExtensionNotification({ jsonrpc: '2.0', method, params });
		}
		const sending = service.relaySend('container', 'outbound frame');
		await flushMicrotasks();
		const sendRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
		assert.deepStrictEqual({ method: sendRequest.method, params: sendRequest.params }, { method: DevContainerRelaySendExtensionMethod, params: { connectionId: 'container', data: 'outbound frame' } });
		transport.fireMessage({ jsonrpc: '2.0', id: sendRequest.id, result: null });
		await sending;
		const stopping = service.stopContainer('/repo');
		await flushMicrotasks();
		const stopRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
		assert.deepStrictEqual({ method: stopRequest.method, params: stopRequest.params }, { method: DevContainerStopExtensionMethod, params: { workspaceFolder: '/repo' } });
		transport.fireMessage({ jsonrpc: '2.0', id: stopRequest.id, result: true });
		assert.strictEqual(await stopping, true);
		const removing = service.removeContainer('/repo');
		await flushMicrotasks();
		const removeRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
		assert.deepStrictEqual({ method: removeRequest.method, params: removeRequest.params }, { method: DevContainerRemoveExtensionMethod, params: { workspaceFolder: '/repo' } });
		transport.fireMessage({ jsonrpc: '2.0', id: removeRequest.id, result: false });
		assert.strictEqual(await removing, false);
		client.dispose();
		assert.deepStrictEqual({ output, frames, closed, closeStates }, { output: ['output'], frames: ['frame'], closed: ['container'], closeStates: [AgentHostClientState.Closed] });
	});

	test('Dev Container pending launches close with their parent', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, true));
		const service = client.devContainerService;
		assert.ok(service);
		const closed: string[] = [];
		disposables.add(service.onDidCloseConnection(id => closed.push(id)));
		const connecting = service.connect({ connectionId: 'pending', workspaceFolder: '/repo', name: 'Project' });
		await flushMicrotasks();
		const rejected = assert.rejects(connecting);
		client.dispose();
		await rejected;
		assert.deepStrictEqual(closed, ['pending']);
		assert.strictEqual(client.devContainerService, undefined);
		await assert.rejects(service.isDockerAvailable());
	});

	test('Dev Container facade rejects malformed host responses', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, true));
		const service = client.devContainerService;
		assert.ok(service);
		const docker = service.isDockerAvailable();
		await flushMicrotasks();
		const dockerRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
		transport.fireMessage({ jsonrpc: '2.0', id: dockerRequest.id, result: 'true' });
		await assert.rejects(docker, /Invalid Dev Container Docker availability response/);
		for (const result of [
			null,
			{ connectionId: 'other', address: 'address', name: 'Project', remoteWorkspaceFolder: '/repo' },
			{ connectionId: 'container', address: 'address', name: 'Project', remoteWorkspaceFolder: '/repo', hostWorkspaceFolder: 42 },
			{ connectionId: 'container', address: 'address', name: 'Project', remoteWorkspaceFolder: '/repo', hostWorkspaceFolder: '' },
		]) {
			const connecting = service.connect({ connectionId: 'container', workspaceFolder: '/repo', name: 'Project' });
			await flushMicrotasks();
			const request = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result });
			await assert.rejects(connecting, /Invalid Dev Container connection response/);
		}
	});

	for (const identity of [LOCAL_AGENT_HOST_RESOURCE_IDENTITY, 'test.example:1234', 'vscode-remote://ssh-remote+test'] as const) {
		test(`workspace trust forwards only the target host's trusted roots (${String(identity)})`, async () => {
			const transport = disposables.add(new TestProtocolTransport());
			const trustService = new TestWorkspaceTrustManagementService();
			trustService.trustedUris = [
				URI.file('/local/trusted'),
				toAgentHostUri(URI.file('/remote/trusted'), agentHostAuthority('test.example:1234')),
				toAgentHostUri(URI.file('/other/trusted'), agentHostAuthority('other.example:1234')),
				URI.parse('vscode-remote://ssh-remote+test/ssh/trusted'),
				URI.parse('vscode-remote://ssh-remote+other/other/trusted'),
			];
			const options = identity === 'vscode-remote://ssh-remote+test'
				? { resourceUris: createEditorRemoteAgentHostResourceUriMapper('ssh-remote+test', agentHostAuthority(identity)) }
				: undefined;
			const client = disposables.add(new AgentHostProtocolClient(identity, transport, options, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, trustService, createWorkspaceTrustServices().request, nullAssignmentService));
			await connectClient(client, transport);
			const path = identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY ? '/local/trusted' : identity === 'test.example:1234' ? '/remote/trusted' : '/ssh/trusted';
			assert.deepStrictEqual(findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey), { enabled: true, trustedUris: [URI.file(path).toString()] });
		});
	}

	test('workspace trust sends current grants and revocations, not workspace configuration', async () => {
		const transport = disposables.add(new TestProtocolTransport());
		const trustService = new TestWorkspaceTrustManagementService();
		const changed = disposables.add(new Emitter<void>());
		trustService.onDidChangeTrustedFolders = changed.event;
		const client = disposables.add(new AgentHostProtocolClient(LOCAL_AGENT_HOST_RESOURCE_IDENTITY, transport, undefined, new NullLogService(), createPermissionService(), new TestConfigurationService({ 'security.workspace.trust.enabled': false }), NullTelemetryService, workspaceTrustEnablementService, trustService, createWorkspaceTrustServices().request, nullAssignmentService));
		await connectClient(client, transport);
		const states = [findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey)];
		for (const trustedUris of [[URI.file('/repo')], []]) {
			transport.sentMessages.length = 0;
			trustService.trustedUris = trustedUris;
			changed.fire();
			states.push(findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey));
		}
		assert.deepStrictEqual(states, [
			{ enabled: true, trustedUris: [] },
			{ enabled: true, trustedUris: [URI.file('/repo').toString()] },
			{ enabled: true, trustedUris: [] },
		]);
	});

	test('workspace trust forwards explicit disablement from the enablement service', async () => {
		const transport = disposables.add(new TestProtocolTransport());
		const client = disposables.add(new AgentHostProtocolClient(LOCAL_AGENT_HOST_RESOURCE_IDENTITY, transport, undefined, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, { _serviceBrand: undefined, isWorkspaceTrustEnabled: () => false }, new TestWorkspaceTrustManagementService(), createWorkspaceTrustServices().request, nullAssignmentService));
		await connectClient(client, transport);
		assert.deepStrictEqual(findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey), { enabled: false, trustedUris: [] });
	});

	test('workspace trust evaluates remote workspace candidates via getUriTrustInfo for Dev Containers', async () => {
		const transport = disposables.add(new TestProtocolTransport());
		const authority = 'dev-container+2f55736572732f616c65782f7265706f';
		const identity = `vscode-remote://${authority}`;
		const containerFolder = URI.from({ scheme: Schemas.vscodeRemote, authority, path: '/workspaces/repo' });
		const secondFolder = URI.from({ scheme: Schemas.vscodeRemote, authority, path: '/workspaces/other' });
		const onDidChangeTrustedFolders = disposables.add(new Emitter<void>());
		const onDidChangeFolders = disposables.add(new Emitter<void>());
		let folders: URI[] = [containerFolder];
		const trustedFolders = new Set<string>([containerFolder.toString()]);
		const trustService = new class extends TestWorkspaceTrustManagementService {
			override onDidChangeTrustedFolders = onDidChangeTrustedFolders.event;
			override getTrustedUris() { return [URI.file('/Users/alex/repo')]; }
			override async getUriTrustInfo(uri: URI) {
				return { uri, trusted: trustedFolders.has(uri.toString()) };
			}
		};
		const client = disposables.add(new AgentHostProtocolClient(
			identity,
			transport,
			{
				resourceUris: createEditorRemoteAgentHostResourceUriMapper(authority, agentHostAuthority(identity)),
				workspaceTrustCandidates: { getUris: () => folders, onDidChange: onDidChangeFolders.event },
			},
			new NullLogService(),
			createPermissionService(),
			new TestConfigurationService(),
			NullTelemetryService,
			workspaceTrustEnablementService,
			trustService,
			createWorkspaceTrustServices().request,
			nullAssignmentService,
		));
		await connectClient(client, transport);
		await timeout(0);
		const afterConnect = findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey);

		// Unrelated folder trust change must not transiently revoke the Dev Container folder.
		transport.sentMessages.length = 0;
		onDidChangeTrustedFolders.fire();
		await timeout(0);
		const messagesAfterUnrelatedChange = transport.sentMessages.length;

		// Adding a second trusted folder updates the forwarded list; revoking trust clears it.
		folders = [containerFolder, secondFolder];
		trustedFolders.add(secondFolder.toString());
		onDidChangeFolders.fire();
		await timeout(0);
		const afterAddFolder = findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey);

		transport.sentMessages.length = 0;
		trustedFolders.clear();
		onDidChangeTrustedFolders.fire();
		await timeout(0);
		const afterRevoke = findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey);

		assert.deepStrictEqual({ afterConnect, messagesAfterUnrelatedChange, afterAddFolder, afterRevoke }, {
			afterConnect: { enabled: true, trustedUris: [URI.file('/workspaces/repo').toString()] },
			messagesAfterUnrelatedChange: 0,
			afterAddFolder: { enabled: true, trustedUris: [URI.file('/workspaces/repo').toString(), URI.file('/workspaces/other').toString()] },
			afterRevoke: { enabled: true, trustedUris: [] },
		});
	});

	test('workspace trust matches remote trust authorities and canonical SSH authorities from getTrustedUris', async () => {
		const hexPlainMybox = 'ssh-remote+7b22686f73744e616d65223a226d79626f78227d';
		const mappedTransport = disposables.add(new TestProtocolTransport());
		const mappedTrust = new TestWorkspaceTrustManagementService();
		mappedTrust.trustedUris = [
			URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+mybox', path: '/home/dev/repo' }),
			URI.from({ scheme: Schemas.vscodeRemote, authority: hexPlainMybox, path: '/home/dev/hex' }),
			URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+other', path: '/other' }),
		];
		const mappedClient = disposables.add(new AgentHostProtocolClient('ssh://mybox', mappedTransport, undefined, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, mappedTrust, createWorkspaceTrustServices().request, nullAssignmentService));
		mappedClient.setRemoteTrustAuthorities(['ssh-remote+mybox']);
		await connectClient(mappedClient, mappedTransport);

		const hexEditorTransport = disposables.add(new TestProtocolTransport());
		const hexEditorIdentity = `vscode-remote://${hexPlainMybox}`;
		const hexEditorClient = disposables.add(new AgentHostProtocolClient(
			hexEditorIdentity,
			hexEditorTransport,
			{ resourceUris: createEditorRemoteAgentHostResourceUriMapper(hexPlainMybox, agentHostAuthority(hexEditorIdentity)) },
			new NullLogService(),
			createPermissionService(),
			new TestConfigurationService(),
			NullTelemetryService,
			workspaceTrustEnablementService,
			mappedTrust,
			createWorkspaceTrustServices().request,
			nullAssignmentService,
		));
		await connectClient(hexEditorClient, hexEditorTransport);

		assert.deepStrictEqual({
			mapped: findRootConfigValue(mappedTransport.sentMessages, AgentHostWorkspaceTrustConfigKey),
			hexEditor: findRootConfigValue(hexEditorTransport.sentMessages, AgentHostWorkspaceTrustConfigKey),
		}, {
			mapped: { enabled: true, trustedUris: [URI.file('/home/dev/repo').toString(), URI.file('/home/dev/hex').toString()] },
			hexEditor: { enabled: true, trustedUris: [URI.file('/home/dev/repo').toString(), URI.file('/home/dev/hex').toString()] },
		});
	});

	test('workspace trust tracks folders approved via RequestAgentHostWorkspaceTrustExtensionMethod for canonical-backed remotes', async () => {
		const transport = disposables.add(new TestProtocolTransport());
		const authority = 'dev-container+2f55736572732f616c65782f7265706f';
		const identity = `vscode-remote://${authority}`;
		const approved = new Set<string>();
		const trustService = new class extends TestWorkspaceTrustManagementService {
			override getTrustedUris() { return []; }
			override async getUriTrustInfo(uri: URI) { return { uri, trusted: approved.has(uri.toString()) }; }
		};
		const requestService = new class extends mock<IWorkspaceTrustRequestService>() {
			override async requestResourcesTrust(options: ResourceTrustRequestOptions) {
				approved.add(options.uri.toString());
				return true;
			}
		};
		const client = disposables.add(new AgentHostProtocolClient(
			identity,
			transport,
			{ resourceUris: createEditorRemoteAgentHostResourceUriMapper(authority, agentHostAuthority(identity)) },
			new NullLogService(),
			createPermissionService(),
			new TestConfigurationService(),
			NullTelemetryService,
			workspaceTrustEnablementService,
			trustService,
			requestService,
			nullAssignmentService,
		));
		await connectClient(client, transport);
		transport.sentMessages.length = 0;

		transport.fireExtensionRequest(91, RequestAgentHostWorkspaceTrustExtensionMethod, {
			workspace: URI.file('/workspaces/extra').toString(),
		});
		await timeout(0);

		assert.deepStrictEqual({
			forwardedTrust: findRootConfigValue(transport.sentMessages, AgentHostWorkspaceTrustConfigKey),
			response: transport.sentMessages.at(-1),
		}, {
			forwardedTrust: { enabled: true, trustedUris: [URI.file('/workspaces/extra').toString()] },
			response: { jsonrpc: '2.0', id: 91, result: { trusted: true } },
		});
	});

	test('exposes client-owned connection kind independently of host identity', async () => {
		const kinds = [undefined, AgentHostClientConnectionKind.WebPubSub, AgentHostClientConnectionKind.MissionControl, AgentHostClientConnectionKind.SSH];
		const actual = [];
		for (const kind of kinds) {
			const transport = disposables.add(new TestProtocolTransport(kind));
			const { client } = createClient(transport);
			const beforeConnect = client.clientConnectionKind;
			await connectClient(client, transport, { 'vscode.clientConnectionKind': 'private-host-name' });
			transport.fireClose();
			actual.push([beforeConnect, client.clientConnectionKind]);
		}
		assert.deepStrictEqual(actual, kinds.map(kind => [kind, kind]));
	});

	test('initialize sends the local client telemetry identity only for usage telemetry', async () => {
		const transport = disposables.add(new TestProtocolTransport(AgentHostClientConnectionKind.RemoteExtensionHost));
		const { client } = createClientForIdentity('test.example:1234', transport, createPermissionService(), undefined, new NullLogService(), new TestConfigurationService(), undefined, agentsWindowAgentHostClientInfo, new TestClientIdentityTelemetryService());
		const connectPromise = client.connect();
		const initialize = transport.sentMessages[0] as JsonRpcRequest;

		assert.deepStrictEqual((initialize.params as { _meta?: Record<string, unknown> })._meta, {
			[AgentHostSessionUrisCapabilityMetaKey]: true,
			[AgentHostChatUrisCapabilityMetaKey]: true,
			[AgentHostClientRecentFoldersCapabilityMetaKey]: true,
			'vscode.clientConnectionKind': AgentHostClientConnectionKind.RemoteExtensionHost,
			'vscode.telemetryLevel': 'all',
			'vscode.clientMachineId': 'client-machine-id',
			'vscode.clientDevDeviceId': 'client-dev-device-id',
		});

		transport.fireMessage({
			jsonrpc: '2.0',
			id: initialize.id,
			result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
		});
		await connectPromise;

		const noTelemetryTransport = disposables.add(new TestProtocolTransport());
		const noTelemetryClient = createClient(noTelemetryTransport).client;
		const noTelemetryConnectPromise = noTelemetryClient.connect();
		const noTelemetryInitialize = noTelemetryTransport.sentMessages[0] as JsonRpcRequest;
		assert.deepStrictEqual((noTelemetryInitialize.params as { _meta?: Record<string, unknown> })._meta, {
			[AgentHostSessionUrisCapabilityMetaKey]: true,
			[AgentHostChatUrisCapabilityMetaKey]: true,
			[AgentHostClientRecentFoldersCapabilityMetaKey]: true,
			'vscode.telemetryLevel': 'off',
		});
		noTelemetryTransport.fireMessage({
			jsonrpc: '2.0',
			id: noTelemetryInitialize.id,
			result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
		});
		await noTelemetryConnectPromise;
	});

	/** The assignment context in the initialize meta, followed by every update notification. */
	function getSentAssignmentContexts(transport: TestProtocolTransport): unknown[] {
		return transport.sentMessages.flatMap(message => {
			if (!hasKey(message, { method: true })) {
				return [];
			}
			if (message.method === 'initialize') {
				return [{ initialize: ((message as JsonRpcRequest).params as { _meta?: Record<string, unknown> })._meta?.[AgentHostClientAssignmentContextMetaKey] }];
			}
			return message.method === ClientAssignmentContextChangedNotification ? [(message as JsonRpcNotification).params] : [];
		});
	}

	test('sends its assignment context for usage telemetry, and its updates only to hosts that accept them', async () => {
		const assignmentService = disposables.add(new TestAssignmentService(['exp-a:1']));
		const connect = async (hostMeta: Record<string, unknown> | undefined, telemetryService: ITelemetryService) => {
			const transport = disposables.add(new TestProtocolTransport());
			const { client } = createClientForIdentity('test.example:1234', transport, createPermissionService(), undefined, new NullLogService(), new TestConfigurationService(), undefined, undefined, telemetryService, undefined, undefined, assignmentService);
			await flushMicrotasks();
			await connectClient(client, transport, hostMeta);
			return transport;
		};
		const accepting = await connect({ [AgentHostClientAssignmentContextMetaKey]: true }, new TestClientIdentityTelemetryService());
		const older = await connect(undefined, new TestClientIdentityTelemetryService());
		const noTelemetry = await connect({ [AgentHostClientAssignmentContextMetaKey]: true }, NullTelemetryService);

		assignmentService.refetch(['exp-a:2', 'exp-b:1']);
		await flushMicrotasks();
		assignmentService.refetch(['exp-a:2', 'exp-b:1']);
		await flushMicrotasks();

		assert.deepStrictEqual({
			accepting: getSentAssignmentContexts(accepting),
			older: getSentAssignmentContexts(older),
			noTelemetry: getSentAssignmentContexts(noTelemetry),
		}, {
			accepting: [{ initialize: 'exp-a:1' }, { assignmentContext: 'exp-a:2;exp-b:1' }],
			older: [{ initialize: 'exp-a:1' }],
			noTelemetry: [{ initialize: undefined }],
		});
	});

	for (const connectionKind of [undefined, AgentHostClientConnectionKind.WebPubSub]) {
		test(`sends an assignment context that arrives during the handshake ahead of queued actions (${connectionKind ?? 'direct'})`, async () => {
			const assignmentService = disposables.add(new TestAssignmentService(undefined));
			const transport = disposables.add(new TestClientProtocolTransport(connectionKind));
			const { client } = createClientForIdentity('test.example:1234', transport, createPermissionService(), undefined, new NullLogService(), new TestConfigurationService(), undefined, undefined, new TestClientIdentityTelemetryService(), undefined, undefined, assignmentService);
			const connectPromise = client.connect();
			transport.connectDeferred.complete();
			while (transport.sentMessages.length === 0) {
				await Promise.resolve();
			}
			const initialize = transport.sentMessages[0] as JsonRpcRequest;

			client.dispatch(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { queuedDuringHandshake: true } });
			assignmentService.refetch(['exp-a:1']);
			await flushMicrotasks();
			transport.fireMessage({
				jsonrpc: '2.0',
				id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [], _meta: { [AgentHostClientAssignmentContextMetaKey]: true } },
			});
			await connectPromise;

			const notificationIndex = transport.sentMessages.findIndex(message => hasKey(message, { method: true }) && message.method === ClientAssignmentContextChangedNotification);
			const queuedActionIndex = transport.sentMessages.indexOf(findRootConfigNotification(transport.sentMessages, 'queuedDuringHandshake'));
			assert.deepStrictEqual({
				assignmentContexts: getSentAssignmentContexts(transport),
				sentBeforeQueuedAction: notificationIndex < queuedActionIndex,
			}, {
				assignmentContexts: [{ initialize: undefined }, { assignmentContext: 'exp-a:1' }],
				sentBeforeQueuedAction: true,
			});
		});
	}

	test('sends an assignment context that changed while telemetry was off once telemetry is back on', async () => {
		const assignmentService = disposables.add(new TestAssignmentService(['exp-a:1']));
		const transport = disposables.add(new TestProtocolTransport());
		const configurationService = new TestConfigurationService();
		const { client } = createClientForIdentity('test.example:1234', transport, createPermissionService(), undefined, new NullLogService(), configurationService, undefined, undefined, new TestClientIdentityTelemetryService(), undefined, undefined, assignmentService);
		await flushMicrotasks();
		await connectClient(client, transport, { [AgentHostClientAssignmentContextMetaKey]: true });

		await configurationService.setUserConfiguration(TELEMETRY_SETTING_ID, TelemetryConfiguration.OFF);
		fireConfigurationChange(configurationService, TELEMETRY_SETTING_ID);
		assignmentService.refetch(['exp-a:2']);
		await flushMicrotasks();
		const whileOff = getSentAssignmentContexts(transport);
		await configurationService.setUserConfiguration(TELEMETRY_SETTING_ID, TelemetryConfiguration.ON);
		fireConfigurationChange(configurationService, TELEMETRY_SETTING_ID);

		assert.deepStrictEqual({ whileOff, afterOn: getSentAssignmentContexts(transport) }, {
			whileOff: [{ initialize: 'exp-a:1' }],
			afterOn: [{ initialize: 'exp-a:1' }, { assignmentContext: 'exp-a:2' }],
		});
	});

	async function flushMicrotasks(): Promise<void> {
		// `await Promise.resolve()` only advances one microtask; loop to drain chained handlers.
		for (let i = 0; i < 10; i++) {
			await Promise.resolve();
		}
	}

	function fireConfigurationChange(configurationService: TestConfigurationService, settingId: string, source = ConfigurationTarget.USER): void {
		configurationService.onDidChangeConfigurationEmitter.fire({
			source,
			affectedKeys: new Set([settingId]),
			change: { keys: [settingId], overrides: [] },
			affectsConfiguration: configuration => configuration === settingId,
		});
	}

	async function assertRemoteProtocolError(promise: Promise<unknown>, expected: { code: number; message: string; data?: unknown }): Promise<void> {
		try {
			await promise;
			assert.fail('Expected promise to reject');
		} catch (error) {
			if (!(error instanceof ProtocolError)) {
				assert.fail(`Expected ProtocolError, got ${String(error)}`);
			}
			assert.strictEqual(error.code, expected.code);
			assert.strictEqual(error.message, expected.message);
			assert.deepStrictEqual(error.data, expected.data);
		}
	}

	test('completes matching response and removes it from pending requests', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.resourceList(URI.file('/workspace'));

		assert.deepStrictEqual(transport.sentMessages[0], {
			jsonrpc: '2.0',
			id: 1,
			method: 'resourceList',
			params: { channel: 'ahp-root://', uri: URI.file('/workspace').toString() },
		});

		transport.fireMessage({ jsonrpc: '2.0', id: 1, result: { entries: [] } });
		assert.deepStrictEqual(await resultPromise, { entries: [] });

		transport.fireMessage({ jsonrpc: '2.0', id: 1, result: { entries: [{ name: 'late', type: 'file' }] } });
		assert.strictEqual(transport.sentMessages.length, 1);
	});

	test('restores retryable policy errors from JSON-RPC and preserves them over IPC', async () => {
		const { client, transport } = createClient();
		const request = client.resolveSessionConfig({ provider: 'copilotcli' });
		const rejected = assert.rejects(request, error => {
			assert.ok(error instanceof AgentPolicyError);
			const forwarded = transformErrorFromSerialization(JSON.parse(JSON.stringify(transformErrorForSerialization(error))));
			assert.deepStrictEqual({ message: forwarded.message, code: getErrorCode(forwarded) }, { message: 'Policy unavailable', code: 'policyResolutionFailed' });
			return true;
		});
		transport.fireMessage(JSON.parse(JSON.stringify({
			jsonrpc: '2.0', id: 1, error: {
				code: -32603, message: 'Policy unavailable', data: { _meta: { 'vscode.policyResolutionFailed': true } },
			}
		})));
		await rejected;
	});

	test('does not retain revoked authentication for reconnect replay', async () => {
		const { client, transport } = createClient();
		const authenticate = client.authenticate({ resource: 'https://api.github.com', scopes: ['write:user', 'read:user', 'write:user'], token: 'token' });
		const authenticateRequest = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({ jsonrpc: '2.0', id: authenticateRequest.id, result: { authenticated: true } });
		await authenticate;
		assert.deepStrictEqual(authenticateRequest.params, {
			channel: ROOT_STATE_URI,
			resource: 'https://api.github.com',
			scopes: ['read:user', 'write:user'],
			token: 'token',
		});

		const revoke = client.authenticate({ resource: 'https://api.github.com', scopes: ['write:user', 'read:user'], token: '' });
		const revokeRequest = transport.sentMessages[1] as JsonRpcRequest;
		transport.fireMessage({ jsonrpc: '2.0', id: revokeRequest.id, result: { authenticated: true } });
		await revoke;

		assert.deepStrictEqual([...client['_authentication'].values()], []);
	});

	test('retains targeted MCP authentication independently for reconnect replay', async () => {
		const { client, transport } = createClient();
		const resource = 'https://mcp.slack.com';
		const target = (customizationId: string) => ({ kind: AuthenticateTargetKind.McpServer as const, session: 'other-agent://tenant/session', customizationId });
		const send = async (params: AuthenticateParams) => {
			const pending = client.authenticate(params);
			const request = transport.sentMessages[transport.sentMessages.length - 1] as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { authenticated: true } });
			await pending;
		};
		await send({ resource, scopes: ['read'], token: 'provider-token' });
		await send({ resource, scopes: ['read'], token: 'first-token', target: target('first') });
		await send({ resource, scopes: ['read'], token: 'second-token', target: target('second') });
		await send({ resource, scopes: ['read'], token: '', target: target('first') });

		assert.deepStrictEqual([...client['_authentication'].values()].map(entry => [entry.params.token, isMcpServerAuthenticateTarget(entry.params.target) ? entry.params.target.customizationId : undefined]), [
			['provider-token', undefined],
			['second-token', 'second'],
		]);
	});

	suite('authentication encryption', () => {
		const resource = 'https://identity.example.test';
		const challenge = '0123456789abcdef0123456789abcdef';
		const keys = ['auth-token', 'mcp-auth-token'].map(use => ({ keyId: use, publicKey: `${use}-public-key`, use, algorithm: 'x25519-sealedbox' }));
		const rootMeta = { 'copilot.encryptionKeys': keys };
		const handshakeMeta = { 'copilot.encryptionRequired': ['auth-token', 'mcp-auth-token'], 'copilot.authChallenge': { challenge, required: true } };

		async function initialize(client: AgentHostProtocolClient, transport: TestProtocolTransport, root = rootMeta, meta: Record<string, unknown> = handshakeMeta): Promise<void> {
			const connecting = client.connect();
			if (transport instanceof TestClientProtocolTransport) {
				transport.connectDeferred.complete();
			}
			await flushMicrotasks();
			const request = transport.sentMessages.find((message): message is JsonRpcRequest => hasKey(message, { id: true, method: true }) && message.method === 'initialize');
			assert.ok(request);
			transport.fireMessage({
				jsonrpc: '2.0', id: request.id,
				result: {
					protocolVersion: PROTOCOL_VERSION, serverSeq: 0, _meta: meta,
					snapshots: [{
						resource: ROOT_STATE_URI, fromSeq: 0,
						state: { agents: [{ provider: 'other-provider', displayName: 'Other', description: '', models: [], protectedResources: [{ resource }] }], activeSessions: 0, _meta: root },
					}],
				},
			});
			await connecting;
		}

		async function acknowledgeAuthentication(transport: TestProtocolTransport, work: Promise<AuthenticateResult>): Promise<AuthenticateParams> {
			await flushMicrotasks();
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { id: true, method: true }) && message.method === 'authenticate');
			assert.ok(request);
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
			await work;
			return request.params as AuthenticateParams;
		}

		test('seals provider and targeted MCP credentials with separate keys without changing scopes, addressing or the ID token', async () => {
			const { client, transport } = createClient();
			const sealed: IMissionControlCredentialSealingRequest[] = [];
			disposables.add(client.registerAuthenticationTokenSealer(async request => {
				sealed.push(request);
				return `copilot-sealed.v1.${request.key.key_id}.ciphertext`;
			}));
			await initialize(client, transport);
			const target = { kind: AuthenticateTargetKind.McpServer as const, session: 'opaque-session://tenant/id', customizationId: 'server/one' };
			const provider = await acknowledgeAuthentication(transport, client.authenticate({ resource, token: 'provider-token', scopes: ['write', 'read'], expiresIn: 300, idToken: 'id-token' }));
			const mcp = await acknowledgeAuthentication(transport, client.authenticate({ resource, token: 'mcp-token', scopes: ['read'], target }));
			assert.deepStrictEqual({
				sealed: sealed.map(request => [request.token, request.resource, request.key.use, request.challenge]),
				provider, mcp,
			}, {
				sealed: [['provider-token', resource, 'auth-token', challenge], ['mcp-token', resource, 'mcp-auth-token', challenge]],
				provider: { channel: ROOT_STATE_URI, resource, token: 'copilot-sealed.v1.auth-token.ciphertext', scopes: ['read', 'write'], expiresIn: 300, idToken: 'id-token' },
				mcp: { channel: ROOT_STATE_URI, resource, token: 'copilot-sealed.v1.mcp-auth-token.ciphertext', scopes: ['read'], target },
			});
		});

		test('preserves already sealed credentials and the empty revocation sentinel', async () => {
			const { client, transport } = createClient();
			disposables.add(client.registerAuthenticationTokenSealer(async () => { throw new Error('Must not encrypt twice'); }));
			await initialize(client, transport);
			const encrypted = 'copilot-sealed.v1.external.ciphertext';
			const authenticate = await acknowledgeAuthentication(transport, client.authenticate({ resource, token: encrypted }));
			const revoke = await acknowledgeAuthentication(transport, client.authenticate({ resource, token: '' }));
			assert.deepStrictEqual([authenticate.token, revoke.token], [encrypted, '']);
		});

		test('waits for initialization before encrypting an early authentication request', async () => {
			const transport = disposables.add(new TestClientProtocolTransport());
			const { client } = createClient(transport);
			const sealed: IMissionControlCredentialSealingRequest[] = [];
			disposables.add(client.registerAuthenticationTokenSealer(async request => {
				sealed.push(request);
				return 'copilot-sealed.v1.key.ciphertext';
			}));
			const connecting = initialize(client, transport);
			const authenticating = client.authenticate({ resource, token: 'early-token' });
			await connecting;
			const request = await acknowledgeAuthentication(transport, authenticating);
			assert.deepStrictEqual({ token: request.token, challenge: sealed[0]?.challenge }, { token: 'copilot-sealed.v1.key.ciphertext', challenge });
		});

		test('does not send credentials if the connection is disposed while encryption is pending', async () => {
			const { client, transport } = createClient();
			const encryption = new DeferredPromise<string>();
			disposables.add(client.registerAuthenticationTokenSealer(() => encryption.p));
			await initialize(client, transport);
			const rejected = assert.rejects(client.authenticate({ resource, token: 'must-not-leak' }), /disposed/i);
			client.dispose();
			await rejected;
			encryption.complete('copilot-sealed.v1.key.ciphertext');
			await flushMicrotasks();
			assert.strictEqual(transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'authenticate'), false);
		});

		test('revocation cancels pending sealing without restoring the credential or cache', async () => {
			const { client, transport } = createClient();
			const encryption = new DeferredPromise<string>();
			disposables.add(client.registerAuthenticationTokenSealer(() => encryption.p));
			await initialize(client, transport);
			const canceled = assert.rejects(client.authenticate({ resource, token: 'old-token', scopes: ['write', 'read', 'read'] }), CancellationError);
			const revoking = client.authenticate({ resource, token: '', scopes: ['read', 'write'] });
			await acknowledgeAuthentication(transport, revoking);
			await canceled;
			encryption.complete('copilot-sealed.v1.key.ciphertext');
			await flushMicrotasks();
			assert.deepStrictEqual({
				tokens: transport.sentMessages.filter((message): message is JsonRpcRequest => hasKey(message, { id: true, method: true }) && message.method === 'authenticate')
					.map(message => (message.params as AuthenticateParams).token),
				cached: [...client['_authentication'].values()],
			}, { tokens: [''], cached: [] });
		});

		test('revocation remains last on the wire across sealing-completion microtasks', async () => {
			const results: { turns: number; lastToken: string | undefined; cached: number }[] = [];
			for (let turns = 0; turns <= 8; turns++) {
				const { client, transport } = createClient();
				const encryption = new DeferredPromise<string>();
				disposables.add(client.registerAuthenticationTokenSealer(() => encryption.p));
				await initialize(client, transport);
				const tokens: string[] = [];
				disposables.add(transport.onDidSend(() => {
					const request = transport.sentMessages.at(-1);
					if (request && hasKey(request, { method: true, id: true }) && request.method === 'authenticate') {
						tokens.push((request.params as AuthenticateParams).token);
						queueMicrotask(() => transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: {} }));
					}
				}));
				const authenticating = client.authenticate({ resource, token: 'old-token' }).catch(error => {
					assert.ok(error instanceof CancellationError);
				});
				encryption.complete('copilot-sealed.v1.key.ciphertext');
				for (let turn = 0; turn < turns; turn++) {
					await Promise.resolve();
				}
				await Promise.all([authenticating, client.authenticate({ resource, token: '' })]);
				results.push({ turns, lastToken: tokens.at(-1), cached: client['_authentication'].size });
			}
			assert.deepStrictEqual(results, Array.from({ length: 9 }, (_, turns) => ({ turns, lastToken: '', cached: 0 })));
		});

		test('a late revocation acknowledgement cannot remove a newer credential', async () => {
			const { client, transport } = createClient();
			disposables.add(client.registerAuthenticationTokenSealer(async () => 'copilot-sealed.v1.key.ciphertext'));
			await initialize(client, transport);
			const revoked = client.authenticate({ resource, token: '' });
			const canceled = assert.rejects(revoked, CancellationError);
			const revokeRequest = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { id: true, method: true }) && message.method === 'authenticate');
			assert.ok(revokeRequest);
			await acknowledgeAuthentication(transport, client.authenticate({ resource, token: 'new-token' }));
			transport.fireMessage({ jsonrpc: '2.0', id: revokeRequest.id, result: {} });
			await canceled;
			assert.deepStrictEqual([...client['_authentication'].values()].map(value => value.params.token), ['new-token']);
		});

		test('a late authentication acknowledgement cannot repopulate a revoked cache', async () => {
			const { client, transport } = createClient();
			disposables.add(client.registerAuthenticationTokenSealer(async () => 'copilot-sealed.v1.key.ciphertext'));
			await initialize(client, transport);
			const authenticating = client.authenticate({ resource, token: 'old-token' });
			const canceled = assert.rejects(authenticating, CancellationError);
			await flushMicrotasks();
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { id: true, method: true }) && message.method === 'authenticate');
			assert.ok(request);
			await acknowledgeAuthentication(transport, client.authenticate({ resource, token: '' }));
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
			await canceled;
			assert.deepStrictEqual([...client['_authentication'].values()], []);
		});

		for (const failure of ['missing-key', 'invalid-recipient', 'invalid-challenge', 'encryption-failed', 'invalid-envelope']) {
			test(`fails closed without sending a plaintext request: ${failure}`, async () => {
				const { client, transport } = createClient();
				if (failure !== 'invalid-recipient') {
					disposables.add(client.registerAuthenticationTokenSealer(async () => {
						if (failure === 'encryption-failed') {
							throw new Error('Encryption failed');
						}
						return 'plaintext-result';
					}));
				}
				await initialize(client, transport,
					{ 'copilot.encryptionKeys': failure === 'missing-key' ? [] : keys },
					failure === 'invalid-challenge' ? { ...handshakeMeta, 'copilot.authChallenge': { required: true } } : handshakeMeta,
				);
				await assert.rejects(client.authenticate({ resource, token: 'must-not-leak' }), /encryption|challenge|sealed token|recipient key/i);
				assert.strictEqual(transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'authenticate'), false);
			});
		}

		test('does not trust relay-advertised keys instead of independently authenticated recipient keys', async () => {
			const transport = disposables.add(new TestProtocolTransport(AgentHostClientConnectionKind.MissionControl));
			const { client } = createClient(transport);
			disposables.add(client.registerAuthenticationTokenSealer(async () => { throw new Error('Must not seal to an untrusted relay key'); }));
			await initialize(client, transport);
			await assert.rejects(client.authenticate({ resource, token: 'must-not-leak' }), /independently trusted recipient key/);
			assert.strictEqual(transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'authenticate'), false);
		});
	});

	suite('connection resource URI mappers', () => {
		test('local host-only skill sources are routed through the agent host filesystem', async () => {
			const { client, transport } = createClientForIdentity(LOCAL_AGENT_HOST_RESOURCE_IDENTITY);
			const source = URI.parse('agent-builtin-skill:/troubleshoot/SKILL.md');
			const wrapped = client.resourceUris.fromAgentHost(source);
			assert.deepStrictEqual({ scheme: wrapped.scheme, authority: wrapped.authority }, { scheme: AGENT_HOST_SCHEME, authority: LOCAL_AGENT_HOST_AUTHORITY });

			const provider = disposables.add(new AgentHostFileSystemProvider());
			disposables.add(provider.registerAuthority(LOCAL_AGENT_HOST_AUTHORITY, client));
			const reading = provider.readFile(wrapped);
			await flushMicrotasks();
			const request = transport.sentMessages.find((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'resourceRead');
			assert.ok(request);
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { data: '# Troubleshoot', encoding: ContentEncoding.Utf8, contentType: 'text/markdown' } });

			assert.deepStrictEqual({
				request: request.params,
				content: VSBuffer.wrap(await reading).toString(),
				hostUri: client.resourceUris.toAgentHost(wrapped).toString(),
			}, {
				request: { channel: ROOT_STATE_URI, uri: source.toString(), encoding: ContentEncoding.Base64 },
				content: '# Troubleshoot',
				hostUri: source.toString(),
			});
		});

		test('local files and registered window schemes stay directly readable', () => {
			const { client } = createClientForIdentity(LOCAL_AGENT_HOST_RESOURCE_IDENTITY);
			disposables.add(registerLocalAgentHostWindowScheme('vscode-vfs'));
			const resources = [URI.file('/workspace/SKILL.md'), URI.parse('vscode-remote://ssh-remote+test/workspace/SKILL.md'), URI.parse('vscode-vfs://github/repo/SKILL.md')];
			assert.deepStrictEqual(resources.map(uri => client.resourceUris.fromAgentHost(uri)), resources);
		});

		for (const kind of agentHostConnectionKinds) {
			function createMappedClient(permissionService = createPermissionService()) {
				const identity = 'vscode-remote://ssh-remote+test';
				const transport = disposables.add(new TestProtocolTransport());
				const resourceUris = kind.resourceUris;
				const trust = createWorkspaceTrustServices();
				const client = disposables.add(new AgentHostProtocolClient(identity, transport, { resourceUris }, new NullLogService(), permissionService, new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
				return { client, transport };
			}

			test(`branch source completions preserve metadata and map the directory exactly once (${kind.name})`, async () => {
				const { client, transport } = createMappedClient();
				await connectClient(client, transport);
				const directory = URI.file('/workspace');
				const _meta = { 'vscode.branchCreationSources': true };
				const pending = client.sessionConfigCompletions({
					provider: 'other-agent', workingDirectory: kind.toClient(directory), property: 'branch', _meta,
				});
				const sent = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'sessionConfigCompletions');
				assert.ok(sent);
				const result = { items: [{ value: 'HEAD', label: 'HEAD (main, abc1234)', description: 'Author, commit subject' }] };
				transport.fireMessage({ jsonrpc: '2.0', id: sent.id, result });
				assert.deepStrictEqual({ params: sent.params, result: await pending }, {
					params: { channel: ROOT_STATE_URI, provider: 'other-agent', workingDirectory: directory.toString(), config: undefined, property: 'branch', query: undefined, _meta },
					result,
				});
			});

			test(`lists the registered recent folders once each in host space, without folders elsewhere (${kind.name})`, async () => {
				const { client, transport } = createMappedClient();
				const folder = URI.file('/work/vscode');
				const other = URI.file('/work/other');
				disposables.add(client.registerRecentFoldersProvider(() => [kind.toClient(folder), URI.parse('https://github.com/microsoft/vscode')]));
				disposables.add(client.registerRecentFoldersProvider(() => [kind.toClient(other), kind.toClient(folder)]));
				transport.fireExtensionRequest(81, ListClientRecentFoldersExtensionMethod, {});
				await flushMicrotasks();
				assert.deepStrictEqual(transport.sentMessages.at(-1), { jsonrpc: '2.0', id: 81, result: { folders: [folder.toString(), other.toString()] } });
			});

			test(`createSession maps working directories but retains client customization URIs and implicit grants (${kind.name})`, async () => {
				const granted = new Set<string>();
				const reads: string[] = [];
				const permissionService = createResourceServiceStub({
					granted: (_identity, uri, mode) => mode === AgentHostPermissionMode.Read && granted.has(uri.toString()),
					onGrantImplicitRead: (_identity, uri) => granted.add(uri.toString()),
					onRead: async (_identity, uri) => {
						reads.push(uri.toString());
						return { bytes: VSBuffer.fromString('plugin') };
					},
				});
				const { client, transport } = createMappedClient(permissionService);
				await connectClient(client, transport);
				const customization = {
					type: CustomizationType.Plugin as const,
					id: customizationId(kind.toClient(URI.file('/plugins/foo')).toString()),
					uri: kind.toClient(URI.file('/plugins/foo')).toString(),
					name: 'Foo',
				};
				const session = URI.parse('session-store://tenant/editor-remote');
				const creation = client.createSession({
					provider: 'other-agent', session,
					workingDirectories: [kind.toClient(URI.parse('file:///workspace?query=value#fragment'))],
					activeClient: { clientId: 'c1', tools: [], customizations: [customization] },
				});
				const sent = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'createSession');
				assert.ok(sent);
				transport.fireMessage({ jsonrpc: '2.0', id: sent.id, result: null });
				await creation;
				transport.fireMessage({ jsonrpc: '2.0', id: 42, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: customization.uri } });
				await flushMicrotasks();

				assert.deepStrictEqual({
					params: sent.params,
					granted: [...granted],
					reads,
					response: transport.sentMessages.at(-1),
				}, {
					params: {
						channel: session.toString(), _meta: undefined, provider: 'other-agent',
						workingDirectories: [URI.parse('file:///workspace?query=value#fragment').toString()], config: undefined,
						activeClient: { clientId: 'c1', tools: [], customizations: [customization] }, progressToken: undefined,
					},
					granted: [URI.parse(customization.uri).toString()],
					reads: [URI.parse(customization.uri).toString()],
					response: { jsonrpc: '2.0', id: 42, result: { data: 'cGx1Z2lu', encoding: ContentEncoding.Base64 } },
				});
			});

			test(`listSessions returns client identities for host working directories and projects (${kind.name})`, async () => {
				const { client, transport } = createMappedClient();
				const listing = client.listSessions();
				const sent = transport.sentMessages[0] as JsonRpcRequest;
				const directorySets = [undefined, [], ['file:///workspace'], ['file:///workspace', 'file:///second']];
				const annotations = { resource: 'ahp-annotations://another-host/reviews?scope=one', annotationCount: 2, entryCount: 3 };
				transport.fireMessage({
					jsonrpc: '2.0', id: sent.id, result: {
						items: directorySets.map((workingDirectories, index) => ({
							resource: `session-store://tenant/session-${index}`, provider: 'other-agent', title: 'Session',
							status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
							workingDirectories, project: { uri: 'file:///workspace', displayName: 'Workspace' }, annotations,
						})),
					}
				});

				const workspace = kind.toClient(URI.file('/workspace')).toString();
				const secondDirectory = kind.toClient(URI.file('/second')).toString();

				assert.deepStrictEqual((await listing).map(session => ({
					workingDirectory: session.workingDirectory?.toString(),
					workingDirectories: session.workingDirectories?.map(uri => uri.toString()),
					project: session.project?.uri.toString(),
					annotations: session.annotations,
				})), [
					{ workingDirectory: undefined, workingDirectories: undefined, project: workspace, annotations },
					{ workingDirectory: undefined, workingDirectories: [], project: workspace, annotations },
					{ workingDirectory: workspace, workingDirectories: [workspace], project: workspace, annotations },
					{ workingDirectory: workspace, workingDirectories: [workspace, secondDirectory], project: workspace, annotations },
				]);
			});
		}

		test('lists the client\'s own files as recent folders only for a local host', async () => {
			const own = URI.file('/client/vscode');
			const listed: Record<string, unknown> = {};
			for (const [name, resourceUris] of [
				['local', createAgentHostResourceUriMapper(LOCAL_AGENT_HOST_AUTHORITY)],
				['remote agent host', createAgentHostResourceUriMapper('remote-test')],
				['editor remote', createEditorRemoteAgentHostResourceUriMapper('ssh-remote+test', 'editor-remote-test')],
			] as const) {
				const transport = disposables.add(new TestProtocolTransport());
				const trust = createWorkspaceTrustServices();
				const client = disposables.add(new AgentHostProtocolClient('vscode-remote://ssh-remote+test', transport, { resourceUris }, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
				disposables.add(client.registerRecentFoldersProvider(() => [own]));
				transport.fireExtensionRequest(81, ListClientRecentFoldersExtensionMethod, {});
				await flushMicrotasks();
				listed[name] = transport.sentMessages.at(-1);
			}
			assert.deepStrictEqual(listed, {
				'local': { jsonrpc: '2.0', id: 81, result: { folders: [own.toString()] } },
				'remote agent host': { jsonrpc: '2.0', id: 81, result: { folders: [] } },
				'editor remote': { jsonrpc: '2.0', id: 81, result: { folders: [] } },
			});
		});
	});

	for (const identity of [LOCAL_AGENT_HOST_RESOURCE_IDENTITY, 'test.example:1234'] as const) {
		test(`resource mapping preserves wrapped inputs and non-file summaries (${String(identity)})`, async () => {
			const { client, transport } = createClientForIdentity(identity);
			const file = URI.file('/workspace');
			const remote = URI.parse('vscode-remote://ssh-remote+other/workspace');
			const opaque = URI.parse('workspace-store://tenant/project');
			// The local client unwraps any legacy wrapper; remote clients unwrap only their own connection's resources.
			const wrapped = toAgentHostUri(file, identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY ? 'other-host' : agentHostAuthority(identity));
			const creation = client.createSession({
				provider: 'other-agent', session: URI.parse('session-store://tenant/session'),
				workingDirectories: [wrapped, remote, opaque],
			});
			const createRequest = transport.sentMessages[0] as JsonRpcRequest;
			transport.fireMessage({ jsonrpc: '2.0', id: createRequest.id, result: null });
			await creation;
			const listing = client.listSessions();
			const listRequest = transport.sentMessages.at(-1) as JsonRpcRequest;
			transport.fireMessage({
				jsonrpc: '2.0', id: listRequest.id, result: {
					items: [{
						resource: 'session-store://tenant/session', provider: 'other-agent', title: 'Session',
						status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(),
						workingDirectories: [file.toString(), remote.toString(), opaque.toString()],
						project: { uri: opaque.toString(), displayName: 'Project' },
					}]
				}
			});
			const [session] = await listing;

			assert.deepStrictEqual({
				workingDirectories: (createRequest.params as { workingDirectories: string[] }).workingDirectories,
				summaryDirectories: session.workingDirectories?.map(uri => uri.toString()),
				project: session.project?.uri.toString(),
			}, {
				workingDirectories: [file.toString(), remote.toString(), opaque.toString()],
				summaryDirectories: [identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY ? file.toString() : toAgentHostUri(file, agentHostAuthority(identity)).toString(), remote.toString(), opaque.toString()],
				project: opaque.toString(),
			});
		});
	}

	test('listSessions carries the workspace-less marker and compatible working directories', async () => {
		// Regression: the sessions provider resolves a session's kind (quick
		// chat vs. workspace) from `_meta.workspaceless`, and after a window
		// reload a listing is what materializes it.
		// Dropping `_meta` on the way back made every restored quick chat look
		// workspace-bound and leak the host's scratch cwd as a workspace folder.
		const { client, transport } = createClient();
		const resultPromise = client.listSessions();

		const sent = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: {
				items: [{
					resource: 'agent-session://copilotcli/quick-1',
					provider: 'copilotcli',
					title: 'Quick Chat',
					status: SessionStatus.Idle,
					createdAt: new Date(1000).toISOString(),
					modifiedAt: new Date(2000).toISOString(),
					workingDirectories: [URI.file('/home/user/.copilot/chats/quick-1').toString()],
					chats: [
						{ resource: 'agent-chat://copilotcli/quick-1/default', title: 'Quick Chat' },
						{ resource: 'agent-chat://copilotcli/quick-1/peer', title: 'Peer Chat', status: SessionStatus.Idle | SessionStatus.IsArchived, interactivity: ChatInteractivity.Hidden },
					],
					defaultChat: 'agent-chat://copilotcli/quick-1/default',
					_meta: withSessionWorkspaceless(undefined, true),
				}],
			},
		});

		const sessions = await resultPromise;
		assert.deepStrictEqual(sessions.map(s => ({
			workspaceless: readSessionWorkspaceless(s._meta),
			workingDirectory: s.workingDirectory,
			workingDirectories: s.workingDirectories,
			chats: s.chats?.map(chat => ({ ...chat, chat: chat.chat.toString() })),
		})), [{
			workspaceless: true,
			workingDirectory: toAgentHostUri(URI.file('/home/user/.copilot/chats/quick-1'), agentHostAuthority('test.example:1234')),
			workingDirectories: [toAgentHostUri(URI.file('/home/user/.copilot/chats/quick-1'), agentHostAuthority('test.example:1234'))],
			chats: [
				{ chat: 'agent-chat://copilotcli/quick-1/default', summary: 'Quick Chat', kind: 'default', origin: undefined },
				{ chat: 'agent-chat://copilotcli/quick-1/peer', summary: 'Peer Chat', kind: 'peer', origin: undefined, interactivity: ChatInteractivity.Hidden, archived: true, status: SessionStatus.Idle | SessionStatus.IsArchived, isRead: false },
			],
		}]);
	});

	test('listSessions preserves legacy chat archive flags without requiring them on current summaries', async () => {
		const { client, transport } = createClient();
		const listing = client.listSessions();
		const sent = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: {
				items: [{
					resource: 'session-store://tenant/session',
					provider: 'other-agent',
					title: 'Session',
					status: SessionStatus.Idle,
					createdAt: new Date(1000).toISOString(),
					modifiedAt: new Date(2000).toISOString(),
					chats: [
						{ resource: 'conversation://tenant/legacy', title: 'Legacy', archived: true },
						{ resource: 'conversation://tenant/current', title: 'Current', status: SessionStatus.Idle | SessionStatus.IsArchived },
						{ resource: 'conversation://tenant/absent', title: 'Absent' },
						{ resource: 'conversation://tenant/invalid', title: 'Invalid', archived: 'true' },
					],
				}],
			},
		});
		const sessions = await listing;
		assert.deepStrictEqual(sessions[0].chats?.map(chat => ({ resource: chat.chat.toString(), archived: chat.archived })), [
			{ resource: 'conversation://tenant/legacy', archived: true },
			{ resource: 'conversation://tenant/current', archived: true },
			{ resource: 'conversation://tenant/absent', archived: undefined },
			{ resource: 'conversation://tenant/invalid', archived: undefined },
		]);
	});

	test('unmarked conforming hosts retain opaque session and chat resources through listing, subscription and dispatch', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport);
		const session = 'session-store://tenant/sessions/one?generation%3D2';
		const chat = 'conversation://tenant/history/one?revision%3D3#entry';
		const listing = client.listSessions();
		const listRequest = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'listSessions');
		assert.ok(listRequest);
		transport.fireMessage({
			jsonrpc: '2.0', id: listRequest.id,
			result: {
				items: [{
					resource: session, provider: 'third-party', title: 'Conversation', status: SessionStatus.Idle,
					createdAt: new Date(1000).toISOString(), modifiedAt: new Date(2000).toISOString(),
					defaultChat: chat, chats: [{ resource: chat, title: 'Default' }],
				}]
			},
		});
		const [metadata] = await listing;
		const subscription = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, URI.parse(chat), 'test'));
		await flushMicrotasks();
		const subscribeRequest = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'subscribe');
		assert.ok(subscribeRequest);
		transport.fireMessage({
			jsonrpc: '2.0', id: subscribeRequest.id,
			result: { snapshot: { resource: chat, fromSeq: 0, state: createChatState({ resource: chat, title: 'Default', status: SessionStatus.Idle, modifiedAt: new Date(2000).toISOString() }) } },
		});
		await flushMicrotasks();
		client.dispatch(chat, { type: ActionType.SessionTitleChanged, title: 'Renamed' });
		const dispatch = transport.sentMessages.findLast((message): message is JsonRpcNotification => hasKey(message, { method: true }) && message.method === 'dispatchAction');
		assert.ok(dispatch);
		const state = subscription.object.value;
		assert.ok(state && !(state instanceof Error));
		assert.deepStrictEqual({
			session: metadata.session.toString(), provider: metadata.provider, meta: metadata._meta,
			chats: metadata.chats?.map(entry => [entry.chat.toString(), entry.kind]),
			subscribe: subscribeRequest.params,
			stateResource: state.resource,
			dispatchChannel: (dispatch.params as { channel: string }).channel,
		}, {
			session, provider: 'third-party', meta: undefined,
			chats: [[chat, 'default']],
			subscribe: { channel: chat, flowControl: { receive: agentHostStateReceiveLimits } },
			stateResource: chat,
			dispatchChannel: chat,
		});
	});

	suite('sandbox certificate transport', () => {
		for (const fails of [false, true]) {
			test(`refresh forwards the exact chat and scope and propagates ${fails ? 'failure' : 'success'}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.sandboxCertificate.refresh': true });
				const refreshing = client.refreshSandboxCertificate('conversation://tenant/a%2Fb?revision%3D2#entry', 'runtime');
				const completion = fails ? assert.rejects(refreshing, /Check failed/) : refreshing;
				await flushMicrotasks();
				const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'vscode/refreshSandboxCertificate');
				assert.ok(request);
				transport.fireMessage(fails
					? { jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'Check failed' } }
					: { jsonrpc: '2.0', id: request.id, result: null });
				await completion;
				assert.deepStrictEqual({
					supported: client.sandboxCertificateRefreshSupported.get(), installationSupported: client.sandboxCertificateInstallationSupported.get(), params: request.params,
				}, { supported: true, installationSupported: false, params: { chat: 'conversation://tenant/a%2Fb?revision%3D2#entry', scopeId: 'runtime' } });
			});
		}

		for (const capability of [undefined, false, 'true']) {
			test(`does not infer refresh support from installation when refresh capability is ${capability}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.sandboxCertificate.install': true, 'vscode.sandboxCertificate.refresh': capability });
				await assert.rejects(client.refreshSandboxCertificate('conversation://tenant/opaque', 'runtime'), /does not support/);
				assert.deepStrictEqual({
					supported: client.sandboxCertificateRefreshSupported.get(),
					sent: transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'vscode/refreshSandboxCertificate'),
				}, { supported: false, sent: false });
			});
		}

		test('rotation uses its own capability and forwards the exact chat and scope', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.sandboxCertificate.rotate': true });
			const rotating = client.rotateSandboxCertificate('conversation://tenant/a%2Fb?revision%3D2#entry', 'runtime');
			await flushMicrotasks();
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'vscode/rotateSandboxCertificate');
			assert.ok(request);
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await rotating;
			assert.deepStrictEqual({
				supported: client.sandboxCertificateRotationSupported.get(), installationSupported: client.sandboxCertificateInstallationSupported.get(), params: request.params,
			}, { supported: true, installationSupported: false, params: { chat: 'conversation://tenant/a%2Fb?revision%3D2#entry', scopeId: 'runtime' } });
		});

		for (const capability of [undefined, false, 'true']) {
			test(`does not infer rotation support from installation when rotation capability is ${capability}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.sandboxCertificate.install': true, 'vscode.sandboxCertificate.rotate': capability });
				await assert.rejects(client.rotateSandboxCertificate('conversation://tenant/opaque', 'runtime'), /does not support/);
				assert.deepStrictEqual({
					supported: client.sandboxCertificateRotationSupported.get(),
					sent: transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'vscode/rotateSandboxCertificate'),
				}, { supported: false, sent: false });
			});
		}

		test('removal uses its own capability and forwards the exact chat and scope', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.sandboxCertificate.remove': true });
			const removing = client.removeSandboxCertificate('conversation://tenant/a%2Fb?revision%3D2#entry', 'runtime');
			await flushMicrotasks();
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'vscode/removeSandboxCertificate');
			assert.ok(request);
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await removing;
			assert.deepStrictEqual({
				supported: client.sandboxCertificateRemovalSupported.get(), installationSupported: client.sandboxCertificateInstallationSupported.get(), params: request.params,
			}, { supported: true, installationSupported: false, params: { chat: 'conversation://tenant/a%2Fb?revision%3D2#entry', scopeId: 'runtime' } });
		});

		for (const capability of [undefined, false, 'true']) {
			test(`does not infer removal support from installation when removal capability is ${capability}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.sandboxCertificate.install': true, 'vscode.sandboxCertificate.remove': capability });
				await assert.rejects(client.removeSandboxCertificate('conversation://tenant/opaque', 'runtime'), /does not support/);
				assert.deepStrictEqual({
					supported: client.sandboxCertificateRemovalSupported.get(),
					sent: transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'vscode/removeSandboxCertificate'),
				}, { supported: false, sent: false });
			});
		}

		test('installation requires explicit capability and sends only the chat identity and runtime scope', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.sandboxCertificate.install': true });
			assert.strictEqual(client.sandboxCertificateInstallationSupported.get(), true);
			const installing = client.installSandboxCertificate('conversation://tenant/a%2Fb?revision%3D2#entry', 'runtime');
			await flushMicrotasks();
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'vscode/installSandboxCertificate');
			assert.ok(request);
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await installing;
			assert.deepStrictEqual(request.params, { chat: 'conversation://tenant/a%2Fb?revision%3D2#entry', scopeId: 'runtime' });
		});

		for (const capability of [undefined, false, 'true']) {
			test(`does not send installation requests for capability ${capability}`, async () => {
				const { client, transport } = createClient();
				await connectClient(client, transport, { 'vscode.sandboxCertificate.install': capability });
				assert.strictEqual(client.sandboxCertificateInstallationSupported.get(), false);
				await assert.rejects(client.installSandboxCertificate('conversation://tenant/opaque', 'runtime'), /does not support/);
				assert.strictEqual(transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'vscode/installSandboxCertificate'), false);
			});
		}

		const session = 'session-store://tenant/sessions/certificate?generation%3D2';
		const chat = 'conversation://tenant/history/certificate?revision%3D3#entry';
		const peer = 'conversation://tenant/independent-peer';
		const certificate: IAgentSandboxCertificateStatus = {
			scopeId: 'remote-runtime', state: 'notInstalled', canInstall: true, requiresRotation: false,
		};

		async function subscribe(meta?: Record<string, unknown>) {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const ref = disposables.add(client.getSubscription<SessionState>(StateComponents.Session, URI.parse(session), 'certificate-test'));
			await flushMicrotasks();
			const request = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'subscribe');
			assert.ok(request);
			const state: SessionState = {
				...createSessionState({
					resource: session, provider: 'third-party', title: 'Certificate transport', status: SessionStatus.Idle,
					createdAt: '2026-10-15T00:00:00.000Z', modifiedAt: '2026-10-15T00:00:00.000Z', _meta: meta,
				}),
				defaultChat: chat,
				chats: [chat, peer].map(resource => ({ resource, title: 'Chat', status: SessionStatus.Idle, modifiedAt: '2026-10-15T00:00:00.000Z' })),
			};
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { snapshot: { resource: session, fromSeq: 0, state } } });
			await flushMicrotasks();
			const read = () => {
				const current = ref.object.value;
				assert.ok(current && !(current instanceof Error));
				return {
					subscription: request.params,
					chat: current.defaultChat,
					certificate: readAgentSandboxCertificate(current, chat),
					peer: readAgentSandboxCertificate(current, peer),
					unrelated: current._meta?.unrelated,
				};
			};
			return { transport, ref, read };
		}

		test('hydrates opaque host identities and pushes status changes without polling', async () => {
			const peerStatus: IAgentSandboxCertificateStatus = { ...certificate, state: 'error', canInstall: false, detail: 'Peer check failed' };
			const initialMeta = withAgentSandboxCertificate(withAgentSandboxCertificate({ unrelated: 'preserved' }, chat, certificate), peer, peerStatus);
			const { transport, ref, read } = await subscribe(initialMeta);
			const initial = read();
			const requestsBefore = transport.sentMessages.length;
			const updates: ReturnType<typeof read>[] = [];
			disposables.add(ref.object.onDidChange(() => updates.push(read())));
			const installed: IAgentSandboxCertificateStatus = { ...certificate, state: 'installed' };
			const updatedMeta = withAgentSandboxCertificate(initialMeta, chat, installed);
			for (const [index, meta] of [updatedMeta, withAgentSandboxCertificate(updatedMeta, chat, undefined)].entries()) {
				const envelope: ActionEnvelope = {
					channel: session, serverSeq: index + 1, origin: undefined, action: { type: ActionType.SessionMetaChanged, _meta: meta },
				};
				transport.fireMessage({ jsonrpc: '2.0', method: 'action', params: envelope });
				await flushMicrotasks();
			}
			const expected = { subscription: { channel: session, flowControl: { receive: agentHostStateReceiveLimits } }, chat, peer: peerStatus, unrelated: 'preserved' };
			assert.deepStrictEqual({ initial, updates, extraRequests: transport.sentMessages.length - requestsBefore }, {
				initial: { ...expected, certificate },
				updates: [{ ...expected, certificate: installed }, { ...expected, certificate: undefined }],
				extraRequests: 0,
			});
		});

		for (const [name, meta] of [
			['absent', undefined],
			['malformed', { 'vscode.sandboxCertificate': { version: 1, chats: { [chat]: { ...certificate, canInstall: 'yes' } } } }],
			['future', { 'vscode.sandboxCertificate': { version: 2, chats: { [chat]: certificate } } }],
		] as const) {
			test(`treats ${name} optional metadata as unavailable without failing the subscription`, async () => {
				const { read } = await subscribe(meta);
				assert.deepStrictEqual(read(), { subscription: { channel: session, flowControl: { receive: agentHostStateReceiveLimits } }, chat, certificate: undefined, peer: undefined, unrelated: undefined });
			});
		}
	});

	test('chat read-state actions require AHP 0.9', () => {
		const action = { type: ActionType.ChatIsReadChanged, isRead: true } as const;
		assert.deepStrictEqual({
			v08: isActionKnownToVersion(action, '0.8.0'),
			v09: isActionKnownToVersion(action, '0.9.0'),
			v1: isActionKnownToVersion(action, '1.0.0'),
		}, {
			v08: false,
			v09: true,
			v1: true,
		});
	});

	test('listSessions derives the compatibility directory from the primary root', async () => {
		const { client, transport } = createClient();
		const directories = [URI.file('/workspace/primary'), URI.file('/workspace/secondary')];
		const directorySets = [undefined, [], directories];
		const resultPromise = client.listSessions();
		const sent = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: {
				items: directorySets.map((workingDirectories, index) => ({
					resource: `agent-session://copilotcli/session-${index}`,
					provider: 'copilotcli',
					title: 'Session',
					status: SessionStatus.Idle,
					createdAt: new Date(1000).toISOString(),
					modifiedAt: new Date(2000).toISOString(),
					workingDirectories: workingDirectories?.map(directory => directory.toString()),
				})),
			},
		});

		const sessions = await resultPromise;
		const wrappedDirectories = directories.map(directory => toAgentHostUri(directory, agentHostAuthority('test.example:1234')));
		assert.deepStrictEqual(sessions.map(s => ({
			workingDirectory: s.workingDirectory,
			workingDirectories: s.workingDirectories,
		})), [
			{ workingDirectory: undefined, workingDirectories: undefined },
			{ workingDirectory: undefined, workingDirectories: [] },
			{ workingDirectory: wrappedDirectories[0], workingDirectories: wrappedDirectories },
		]);
	});

	test('listSessions carries external provenance back on _meta', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.listSessions();

		const sent = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: {
				items: [{
					resource: 'agent-session://copilotcli/native-1',
					provider: 'copilotcli',
					title: 'Native Chat',
					status: SessionStatus.Idle,
					createdAt: new Date(1000).toISOString(),
					modifiedAt: new Date(2000).toISOString(),
					_meta: withSessionExternal(undefined, true),
				}],
			},
		});

		const sessions = await resultPromise;
		assert.deepStrictEqual(sessions.map(s => readSessionExternal(s._meta)), [true]);
	});

	test('listSessions reads only valid provider-qualified Codex models from namespaced metadata', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.listSessions();
		const sent = transport.sentMessages[0] as JsonRpcRequest;
		const summary = (id: string, _meta?: Record<string, unknown>) => ({
			resource: `agent-session://codex/${id}`,
			provider: 'codex',
			title: id,
			status: SessionStatus.Idle,
			createdAt: new Date(1000).toISOString(),
			modifiedAt: new Date(2000).toISOString(),
			...(_meta ? { _meta } : {}),
		});
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: {
				items: [
					summary('valid', withCodexSessionModel(undefined, { id: '@provider=openai:gpt-5.6-sol' })),
					summary('malformed', { [CODEX_SESSION_MODEL_META_KEY]: { id: 'gpt-5.6-sol' } }),
					summary('absent'),
				],
			},
		});

		assert.deepStrictEqual((await resultPromise).map(session => session.model), [
			{ id: '@provider=openai:gpt-5.6-sol' },
			undefined,
			undefined,
		]);
	});

	test('listSessions preserves client-addressed remote working directories across reload', async () => {
		const { client, transport } = createClient();
		const remoteDirectory = URI.parse('vscode-remote://ssh-remote+host/workspace');
		const hostDirectory = URI.file('/workspace');
		const summary = {
			resource: 'agent-session://copilotcli/remote-1',
			provider: 'copilotcli',
			title: 'Remote Chat',
			status: SessionStatus.Idle,
			createdAt: new Date(1000).toISOString(),
			modifiedAt: new Date(2000).toISOString(),
			workingDirectories: [remoteDirectory.toString(), hostDirectory.toString()],
		};
		let liveWorkingDirectories: readonly string[] | undefined;
		disposables.add(client.onDidNotification(notification => {
			if (notification.type === 'root/sessionAdded') {
				liveWorkingDirectories = notification.summary.workingDirectories;
			}
		}));
		transport.fireMessage({
			jsonrpc: '2.0',
			method: 'root/sessionAdded',
			params: { channel: ROOT_STATE_URI, summary },
		});

		const resultPromise = client.listSessions();
		const sent = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: {
				items: [summary],
			},
		});

		const [session] = await resultPromise;
		assert.deepStrictEqual({
			liveWorkingDirectories,
			liveVisibleInWorkspace: liveWorkingDirectories?.some(directory => extUriBiasedIgnorePathCase.isEqualOrParent(URI.parse(directory), remoteDirectory)),
			workingDirectories: session.workingDirectories?.map(uri => uri.toString()),
			restoredVisibleInWorkspace: session.workingDirectories?.some(directory => extUriBiasedIgnorePathCase.isEqualOrParent(directory, remoteDirectory)),
		}, {
			liveWorkingDirectories: summary.workingDirectories,
			liveVisibleInWorkspace: true,
			workingDirectories: [
				remoteDirectory.toString(),
				client.resourceUris.fromAgentHost(hostDirectory).toString(),
			],
			restoredVisibleInWorkspace: true,
		});
	});

	test('queues requests and notifications until a client transport initializes', async () => {
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport);
		const resource = URI.file('/workspace');
		const request = client.resourceList(resource);
		client.dispatch(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { preInitialize: true } });
		assert.strictEqual(transport.sentMessages.length, 0);
		disposables.add(client.onDidChangeConnectionState(state => {
			if (state === AgentHostClientState.Connected) {
				client.dispatch(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { onConnected: true } });
			}
		}));

		const connect = client.connect();
		await Promise.resolve();
		assert.strictEqual(transport.sentMessages.length, 0);

		transport.connectDeferred.complete();
		while (transport.sentMessages.length === 0) {
			await Promise.resolve();
		}
		const initialize = transport.sentMessages[0] as JsonRpcRequest;
		assert.strictEqual(initialize.method, 'initialize');
		transport.fireMessage({
			jsonrpc: '2.0',
			id: initialize.id,
			result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
		});
		await connect;

		const resourceList = transport.sentMessages.find((message): message is JsonRpcRequest =>
			hasKey(message, { method: true }) && message.method === 'resourceList');
		assert.ok(resourceList);
		const actions = transport.sentMessages.filter((message): message is JsonRpcNotification =>
			hasKey(message, { method: true }) && message.method === 'dispatchAction');
		const preInitialize = actions.find(action => (action.params as ITestRootConfigNotificationParams).action?.config?.preInitialize === true);
		const onConnected = actions.find(action => (action.params as ITestRootConfigNotificationParams).action?.config?.onConnected === true);
		assert.ok(preInitialize);
		assert.ok(onConnected);
		assert.ok(transport.sentMessages.indexOf(resourceList) < transport.sentMessages.indexOf(preInitialize));
		assert.ok(transport.sentMessages.indexOf(preInitialize) < transport.sentMessages.indexOf(onConnected));
		transport.fireMessage({ jsonrpc: '2.0', id: resourceList.id, result: { entries: [] } });
		assert.deepStrictEqual(await request, { entries: [] });
	});

	test('rejects queued requests and drops queued notifications when initialization fails', async () => {
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport);
		const request = client.resourceList(URI.file('/workspace'));
		client.dispatch(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { preInitialize: true } });
		assert.strictEqual(transport.sentMessages.length, 0);

		const connect = client.connect();
		transport.connectDeferred.complete();
		while (transport.sentMessages.length === 0) {
			await Promise.resolve();
		}
		const initialize = transport.sentMessages[0] as JsonRpcRequest;
		const expected = { code: -32001, message: 'Initialization failed' };
		const requestError = assertRemoteProtocolError(request, expected);
		const connectError = assertRemoteProtocolError(connect, expected);
		transport.fireMessage({ jsonrpc: '2.0', id: initialize.id, error: expected });

		await Promise.all([requestError, connectError]);
		assert.deepStrictEqual(transport.sentMessages, [initialize]);
	});

	test('waits for initialization before returning completion trigger characters', async () => {
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport);
		const completionTriggerCharacters = client.getCompletionTriggerCharacters();
		let settled = false;
		void completionTriggerCharacters.then(() => settled = true);
		await Promise.resolve();
		assert.strictEqual(settled, false);

		const connect = client.connect();
		transport.connectDeferred.complete();
		while (transport.sentMessages.length === 0) {
			await Promise.resolve();
		}
		const initialize = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: initialize.id,
			result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [], completionTriggerCharacters: ['.', '@'] },
		});

		await connect;
		assert.deepStrictEqual(await completionTriggerCharacters, ['.', '@']);
	});

	test('rejects completion trigger characters after an incompatible initialization', async () => {
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport);
		const completionTriggerCharacters = assertRemoteProtocolError(client.getCompletionTriggerCharacters(), {
			code: AhpErrorCodes.UnsupportedProtocolVersion,
			message: 'Protocol versions do not match',
		});
		const connect = client.connect();
		transport.connectDeferred.complete();
		while (transport.sentMessages.length === 0) {
			await Promise.resolve();
		}
		const initialize = transport.sentMessages[0] as JsonRpcRequest;
		const connectError = assertRemoteProtocolError(connect, {
			code: AhpErrorCodes.UnsupportedProtocolVersion,
			message: 'Protocol versions do not match',
		});
		transport.fireMessage({
			jsonrpc: '2.0',
			id: initialize.id,
			error: { code: AhpErrorCodes.UnsupportedProtocolVersion, message: 'Protocol versions do not match' },
		});

		await Promise.all([completionTriggerCharacters, connectError]);
	});

	test('maps create session metadata and progress token', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport);
		const session = URI.parse('ahp-session:/new');
		const creation = client.createSession({
			provider: 'copilot',
			session,
			_meta: { multiRoot: { workspaceFile: 'file:///demo.code-workspace' } },
			progressToken: 'progress-token',
		});

		const request = transport.sentMessages.find((message): message is JsonRpcRequest =>
			hasKey(message, { method: true }) && message.method === 'createSession');
		assert.deepStrictEqual(request?.params, {
			channel: session.toString(),
			_meta: { multiRoot: { workspaceFile: 'file:///demo.code-workspace' } },
			provider: 'copilot',
			workingDirectories: undefined,
			config: undefined,
			activeClient: undefined,
			progressToken: 'progress-token',
		});
		assert.strictEqual(client.getInflightSessionCreate(session), creation);
		assert.ok(request);
		transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
		assert.strictEqual(await creation, session);
	});

	test('rejects an imported conversation it cannot carry instead of creating an empty session', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport);
		assert.strictEqual(client.supportsConversationImport, false);
		assert.throws(() => client.createSession({
			provider: 'copilot',
			session: URI.parse('ahp-session:/imported'),
			importConversation: { turns: [] },
		}), /Cannot import a conversation/);
		assert.strictEqual(transport.sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'createSession'), false);
	});

	test('maps an imported conversation into createSession metadata when the host advertises support', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta());
		assert.strictEqual(client.supportsConversationImport, true);
		const session = URI.parse('ahp-session:/imported');
		const importConversation = {
			title: 'Imported title',
			model: { id: 'gpt-5' },
			turns: [{
				id: '11111111-1111-4111-8111-111111111111',
				message: { text: 'Hello', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown as const, id: 'm-1', content: 'Hi' }],
				usage: undefined,
				state: TurnState.Complete,
			}],
		};
		const creation = client.createSession({
			provider: 'copilot',
			session,
			_meta: { existing: true },
			importConversation,
		});

		const request = transport.sentMessages.find((message): message is JsonRpcRequest =>
			hasKey(message, { method: true }) && message.method === 'createSession');
		assert.deepStrictEqual(request?.params, {
			channel: session.toString(),
			_meta: {
				existing: true,
				'vscode.importConversation': {
					title: 'Imported title',
					model: { id: 'gpt-5' },
					turns: [{
						id: '11111111-1111-4111-8111-111111111111',
						message: { text: 'Hello', origin: { kind: MessageKind.User } },
						responseParts: [{ kind: ResponsePartKind.Markdown, id: 'm-1', content: 'Hi' }],
						state: TurnState.Complete,
					}],
				},
			},
			provider: 'copilot',
			workingDirectories: undefined,
			config: undefined,
			activeClient: undefined,
			progressToken: undefined,
		});
		assert.ok(request);
		transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
		assert.strictEqual(await creation, session);
	});

	test('initialization sends a queued create and keeps its bundles until close', async () => {
		const { resources, held } = trackBundleHolds();
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport, resources);
		const creation = client.createSession({
			provider: 'copilot',
			activeClient: { clientId: client.clientId, tools: [], customizations: [syncedBundle('queued')] },
		});
		const queued = held();
		transport.connectDeferred.complete();
		await connectClient(client, transport);
		const request = transport.sentMessages.find((m): m is JsonRpcRequest => 'method' in m && m.method === 'createSession');
		assert.ok(request);
		transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
		await creation;
		const published = held();
		client.dispose();
		assert.deepStrictEqual({ queued, published, closed: held() }, { queued: ['/queued'], published: ['/queued'], closed: [] });
	});

	test('incompatible initialization releases an unsent create without closing the client', async () => {
		const { resources, held } = trackBundleHolds();
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport, resources);
		const creation = client.createSession({
			provider: 'copilot',
			activeClient: { clientId: client.clientId, tools: [], customizations: [syncedBundle('queued')] },
		});
		const queued = held();
		const connecting = client.connect();
		transport.connectDeferred.complete();
		while (!transport.sentMessages.length) {
			await Promise.resolve();
		}
		const initialize = transport.sentMessages[0] as JsonRpcRequest;
		const error = { code: AhpErrorCodes.UnsupportedProtocolVersion, message: 'Unsupported protocol' };
		const rejected = Promise.all([assertRemoteProtocolError(connecting, error), assertRemoteProtocolError(creation, error)]);
		transport.fireMessage({ jsonrpc: '2.0', id: initialize.id, error });
		await rejected;
		assert.deepStrictEqual({ queued, state: client.connectionState, after: held(), sent: transport.sentMessages }, {
			queued: ['/queued'], state: AgentHostClientState.Incompatible, after: [], sent: [initialize],
		});
	});

	test('a rejected import chunk releases only the bundles held for staging', async () => {
		const { resources, held } = trackBundleHolds();
		const { client, transport } = createClient(undefined, resources);
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta());
		client.retainManagementCustomizations([syncedBundle('published')]);
		const creation = client.createSession({
			provider: 'copilot',
			activeClient: { clientId: client.clientId, tools: [], customizations: [syncedBundle('published'), syncedBundle('staging')] },
			importConversation: {
				title: 'Imported',
				turns: [{
					id: '11111111-1111-4111-8111-111111111111',
					message: { text: 'Hello', origin: { kind: MessageKind.User } },
					responseParts: [{ kind: ResponsePartKind.Markdown, id: 'm-1', content: 'x'.repeat(1_200_000) }],
					usage: undefined,
					state: TurnState.Complete,
				}],
			},
		});
		const duringStaging = held();
		const chunk = transport.sentMessages.find((m): m is JsonRpcRequest => 'method' in m && m.method === 'vscode/stageCreateSessionImportChunk');
		assert.ok(chunk);
		transport.fireMessage({ jsonrpc: '2.0', id: chunk.id, error: { code: -32603, message: 'Staging failed' } });
		await assert.rejects(creation, /Staging failed/);
		assert.deepStrictEqual({ duringStaging, after: held() }, { duringStaging: ['/published', '/staging'], after: ['/published'] });
	});

	test('stages large imported conversations in bounded chunks before sending createSession', async () => {
		const { resources, held } = trackBundleHolds();
		const { client, transport } = createClient(undefined, resources);
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta());
		transport.sentMessages.length = 0;

		const largeContent = 'x'.repeat(1_200_000);
		const session = URI.parse('ahp-session:/large-imported');
		const activeClient = { clientId: client.clientId, tools: [], customizations: [syncedBundle('staged')] };
		const creation = client.createSession({
			provider: 'copilot',
			session,
			activeClient,
			_meta: { existing: true },
			importConversation: {
				title: 'Large imported title',
				turns: [{
					id: '11111111-1111-4111-8111-111111111111',
					message: { text: 'Hello', origin: { kind: MessageKind.User } },
					responseParts: [{ kind: ResponsePartKind.Markdown as const, id: 'm-1', content: largeContent }],
					usage: undefined,
					state: TurnState.Complete,
				}],
			},
		});
		assert.strictEqual(client.getInflightSessionCreate(session), creation);

		const stagedChunks: string[] = [];
		let transferId: string | undefined;
		while (true) {
			const lastMsg = transport.sentMessages.at(-1) as JsonRpcRequest | undefined;
			assert.ok(lastMsg && hasKey(lastMsg, { method: true }));
			if (lastMsg.method === 'vscode/stageCreateSessionImportChunk') {
				const params = lastMsg.params as { transferId: string; chunk: string };
				transferId ??= params.transferId;
				assert.strictEqual(params.transferId, transferId);
				assert.ok(params.chunk.length <= 1024 * 1024);
				stagedChunks.push(params.chunk);
				// Acknowledging the chunk makes the client send the next chunk or `createSession`.
				const nextSend = Event.toPromise(transport.onDidSend);
				transport.fireMessage({ jsonrpc: '2.0', id: lastMsg.id, result: null });
				await nextSend;
				continue;
			}
			assert.strictEqual(lastMsg.method, 'createSession');
			assert.deepStrictEqual(lastMsg.params, {
				channel: session.toString(),
				_meta: {
					existing: true,
					'vscode.importConversation': { transferId },
				},
				provider: 'copilot',
				workingDirectories: undefined,
				config: undefined,
				activeClient,
				progressToken: undefined,
			});
			transport.fireMessage({ jsonrpc: '2.0', id: lastMsg.id, result: null });
			break;
		}

		assert.strictEqual(await creation, session);
		assert.deepStrictEqual(held(), ['/staged']);
		assert.strictEqual(stagedChunks.length, 2);
		assert.strictEqual(JSON.parse(stagedChunks.join('')).turns[0].responseParts[0].content.length, largeContent.length);
	});

	suite('createChat', () => {
		const sessionUri = URI.parse('ahp-session:/test');
		const chatUri = URI.parse('ahp-session:/test/chat-1');
		const sourceUri = URI.parse('ahp-session:/test/chat-0');
		const workingDirectory = toAgentHostUri(URI.file('/workspace'), agentHostAuthority('test.example:1234'));

		test('forwards an exact title and fork source while ignoring working directories', async () => {
			const { client, transport } = createClient();

			const resultPromise = client.createChat(sessionUri, chatUri, {
				fork: { source: sourceUri, turnId: 'turn-1' },
				title: '  Exact title  ',
				workingDirectories: [workingDirectory],
			});

			assert.deepStrictEqual(transport.sentMessages[0], {
				jsonrpc: '2.0',
				id: 1,
				method: 'createChat',
				params: {
					channel: sessionUri.toString(),
					chat: chatUri.toString(),
					title: '  Exact title  ',
					source: { kind: ChatSourceKind.Fork, chat: sourceUri.toString(), turnId: 'turn-1' },
				},
			});

			transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
			await resultPromise;
		});

		test('forwards the initial message snapshot and inherits missing message selections', async () => {
			const { client, transport } = createClient();
			const initialMessage: Message = {
				text: 'Summarize the attached image',
				origin: { kind: MessageKind.User },
				attachments: [{
					type: MessageAttachmentKind.Resource,
					uri: 'file:///workspace/screenshot.png',
					label: 'screenshot.png',
				}],
				model: { id: 'message-model' },
			};

			const resultPromise = client.createChat(sessionUri, chatUri, {
				fork: { source: sourceUri, turnId: 'turn-1' },
				title: 'Fork title',
				model: { id: 'request-model' },
				agent: { uri: 'agent://test/reviewer' },
				initialMessage,
			});

			assert.deepStrictEqual(transport.sentMessages[0], {
				jsonrpc: '2.0',
				id: 1,
				method: 'createChat',
				params: {
					channel: sessionUri.toString(),
					chat: chatUri.toString(),
					title: 'Fork title',
					initialMessage: {
						...initialMessage,
						agent: { uri: 'agent://test/reviewer' },
					},
					source: { kind: ChatSourceKind.Fork, chat: sourceUri.toString(), turnId: 'turn-1' },
				},
			});

			transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
			await resultPromise;
		});

		test('inherits a request model when the initial message has none', async () => {
			const { client, transport } = createClient();
			const resultPromise = client.createChat(sessionUri, chatUri, {
				model: { id: 'request-model' },
				initialMessage: { text: 'Continue', origin: { kind: MessageKind.User } },
			});

			assert.deepStrictEqual(transport.sentMessages[0], {
				jsonrpc: '2.0',
				id: 1,
				method: 'createChat',
				params: {
					channel: sessionUri.toString(),
					chat: chatUri.toString(),
					initialMessage: {
						text: 'Continue',
						origin: { kind: MessageKind.User },
						model: { id: 'request-model' },
					},
				},
			});

			transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
			await resultPromise;
		});

		test('preserves chat creation failure data', async () => {
			const { client, transport } = createClient();
			const resultPromise = client.createChat(sessionUri, chatUri, {
				initialMessage: { text: 'Continue', origin: { kind: MessageKind.User } },
			});
			const data = {
				chat: chatUri.toString(),
			};

			transport.fireMessage({
				jsonrpc: '2.0',
				id: 1,
				error: { code: AhpErrorCodes.AlreadyExists, message: 'Chat already exists', data },
			});

			await assertRemoteProtocolError(resultPromise, {
				code: AhpErrorCodes.AlreadyExists,
				message: 'Chat already exists',
				data,
			});
		});

		test('forwards a side chat source and maps its working directories', async () => {
			const { client, transport } = createClient();

			const selection = { text: '  selected text  ', responsePartId: 'response-part-1' };
			const resultPromise = client.createChat(sessionUri, chatUri, {
				sideChat: { source: sourceUri, turnId: 'turn-1', selection },
				workingDirectories: [workingDirectory],
			});

			assert.deepStrictEqual(transport.sentMessages[0], {
				jsonrpc: '2.0',
				id: 1,
				method: 'createChat',
				params: {
					channel: sessionUri.toString(),
					chat: chatUri.toString(),
					workingDirectories: [URI.file('/workspace').toString()],
					source: { kind: ChatSourceKind.SideChat, chat: sourceUri.toString(), turnId: 'turn-1', selection },
				},
			});

			transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
			await resultPromise;
		});

		test('maps working directories without a source', async () => {
			const { client, transport } = createClient();

			const resultPromise = client.createChat(sessionUri, chatUri, { workingDirectories: [workingDirectory] });

			assert.deepStrictEqual(transport.sentMessages[0], {
				jsonrpc: '2.0',
				id: 1,
				method: 'createChat',
				params: {
					channel: sessionUri.toString(),
					chat: chatUri.toString(),
					workingDirectories: [URI.file('/workspace').toString()],
				},
			});

			transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
			await resultPromise;
		});

		test('requests context exclusion without dropping the side-chat source', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { 'vscode.sideChatWithoutContext': true });
			transport.sentMessages.length = 0;
			const created = client.createChat(sessionUri, chatUri, {
				sideChat: { source: sourceUri, turnId: 'turn-1', includeSourceContext: false },
			});
			const request = transport.sentMessages[0];
			assert.ok(hasKey(request, { id: true, params: true }));
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await created;

			assert.deepStrictEqual(request.params, {
				channel: sessionUri.toString(),
				chat: chatUri.toString(),
				source: { kind: ChatSourceKind.SideChat, chat: sourceUri.toString(), turnId: 'turn-1' },
				_meta: { 'vscode.sideChatWithoutContext': true },
			});
		});

		test('rejects context exclusion on hosts without the capability rather than inheriting context', async () => {
			for (const capability of [undefined, false, 'true']) {
				const { client, transport } = createClient();
				await connectClient(client, transport, capability === undefined ? {} : { 'vscode.sideChatWithoutContext': capability });
				transport.sentMessages.length = 0;

				await assert.rejects(client.createChat(sessionUri, chatUri, {
					sideChat: { source: sourceUri, turnId: 'turn-1', includeSourceContext: false },
				}), /can't create a side chat without source context/);
				assert.deepStrictEqual(transport.sentMessages, []);
			}
		});

		test('sends a requested chat workspace only to a host that advertises it', async () => {
			const unsupported = createClient();
			await connectClient(unsupported.client, unsupported.transport, { 'vscode.detachedWorktrees': true });
			unsupported.transport.sentMessages.length = 0;
			const refusal = await unsupported.client.createChat(sessionUri, chatUri, { workspace: { kind: 'scratch' } }).then(() => undefined, error => error instanceof Error);

			const supported = createClient();
			await connectClient(supported.client, supported.transport, getAgentHostExtensionInitializeResultMeta());
			supported.transport.sentMessages.length = 0;
			const created = supported.client.createChat(sessionUri, chatUri, { workspace: { kind: 'folder', folder: workingDirectory, isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' } });
			const request = supported.transport.sentMessages[0];
			assert.ok(hasKey(request, { id: true, params: true }));
			supported.transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await created;

			assert.deepStrictEqual({ refusal, unsupportedRequests: unsupported.transport.sentMessages, params: request.params }, {
				refusal: true,
				unsupportedRequests: [],
				params: {
					channel: sessionUri.toString(),
					chat: chatUri.toString(),
					_meta: { 'vscode.chatWorkspace': { kind: 'folder', folder: URI.file('/workspace').toString(), isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' } },
				},
			});
		});

		test('applies a chat workspace through the extension request only on a host that advertises it, mapping the folder to the host', async () => {
			const unsupported = createClient();
			await connectClient(unsupported.client, unsupported.transport, { 'vscode.detachedWorktrees': true });
			unsupported.transport.sentMessages.length = 0;
			const refusal = await unsupported.client.setChatWorkspace(chatUri, { kind: 'scratch' }).then(() => undefined, error => error instanceof Error ? error.message : String(error));

			const supported = createClient();
			await connectClient(supported.client, supported.transport, getAgentHostExtensionInitializeResultMeta());
			supported.transport.sentMessages.length = 0;
			const applied = supported.client.setChatWorkspace(chatUri, { kind: 'folder', folder: workingDirectory, isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' });
			const request = supported.transport.sentMessages[0];
			assert.ok(hasKey(request, { id: true, method: true, params: true }));
			supported.transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await applied;

			assert.deepStrictEqual({ refusal, unsupportedRequests: unsupported.transport.sentMessages, method: request.method, params: request.params }, {
				refusal: 'This agent host can\'t move a chat into its own workspace.',
				unsupportedRequests: [],
				method: 'vscode/setChatWorkspace',
				params: {
					chat: chatUri.toString(),
					workspace: { kind: 'folder', folder: URI.file('/workspace').toString(), isolation: 'worktree', baseBranch: 'dev', prompt: 'Task' },
				},
			});
		});

		test('omits source entirely when neither fork nor sideChat is requested', async () => {
			const { client, transport } = createClient();

			const resultPromise = client.createChat(sessionUri, chatUri);

			assert.deepStrictEqual(transport.sentMessages[0], {
				jsonrpc: '2.0',
				id: 1,
				method: 'createChat',
				params: { channel: sessionUri.toString(), chat: chatUri.toString() },
			});

			transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
			await resultPromise;
		});
	});

	test('subscribes to an opaque host-advertised canvas channel', async () => {
		const { client, transport } = createClient();
		const resource = URI.parse('ahp-canvas://other-host/document/preview');
		const reference = disposables.add(client.getSubscription(StateComponents.Canvas, resource, 'canvas-test'));
		await timeout(0);
		const request = transport.sentMessages.find((message): message is JsonRpcRequest =>
			hasKey(message, { method: true, id: true }) && message.method === 'subscribe');
		assert.ok(request);
		transport.fireMessage({
			jsonrpc: '2.0', id: request.id,
			result: {
				snapshot: {
					resource: resource.toString(), state: {
						instanceId: 'preview', extensionId: 'example:provider', canvasId: 'preview',
						uri: 'https://example.test/preview',
					}, fromSeq: 1
				}
			},
		});
		await timeout(0);
		assert.deepStrictEqual({ params: request.params, state: reference.object.value }, {
			params: { channel: resource.toString(), flowControl: { receive: agentHostStateReceiveLimits } },
			state: { instanceId: 'preview', extensionId: 'example:provider', canvasId: 'preview', uri: 'https://example.test/preview' },
		});
	});

	test('delivers both bare and wrapped resource watch batches to action observers', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport);
		const channel = 'ahp-resource-watch:/opaque-watch';
		const added = { uri: 'file:///workspace/new.txt', type: ResourceChangeType.Added };
		const deleted = { uri: 'file:///workspace/old.txt', type: ResourceChangeType.Deleted };
		const actions: ActionEnvelope['action'][] = [];
		disposables.add(client.onDidAction(envelope => actions.push(envelope.action)));

		transport.fireWireMessage({
			jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 1, action: { type: ActionType.ResourceWatchChanged, changes: [added, deleted] } },
		});
		transport.fireWireMessage({
			jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 2, action: { type: ActionType.ResourceWatchChanged, changes: { items: [deleted] } } },
		});

		assert.deepStrictEqual(actions, [
			{ type: ActionType.ResourceWatchChanged, changes: { items: [added, deleted] } },
			{ type: ActionType.ResourceWatchChanged, changes: { items: [deleted] } },
		]);
	});

	test('preserves JSON-RPC error code and data', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.resourceRead(URI.file('/missing'));
		const data = { uri: URI.file('/missing').toString() };

		transport.fireMessage({ jsonrpc: '2.0', id: 1, error: { code: AhpErrorCodes.NotFound, message: 'Missing resource', data } });

		await assertRemoteProtocolError(resultPromise, { code: AhpErrorCodes.NotFound, message: 'Missing resource', data });
	});

	test('does not warn for missing file resource reads', async () => {
		const logService = new CountingLogService();
		const { client, transport } = createClient(undefined, undefined, undefined, logService);
		const resultPromise = client.resourceRead(URI.file('/workspace/src/missing.ts'));

		transport.fireMessage({ jsonrpc: '2.0', id: 1, error: { code: AhpErrorCodes.NotFound, message: 'Content not found' } });

		await assertRemoteProtocolError(resultPromise, { code: AhpErrorCodes.NotFound, message: 'Content not found' });
		assert.strictEqual(logService.warnCount, 0);
	});

	test('warns for non-file resource read NotFound errors', async () => {
		const logService = new CountingLogService();
		const { client, transport } = createClient(undefined, undefined, undefined, logService);
		const resultPromise = client.resourceRead(URI.parse('session-db:/missing'));

		transport.fireMessage({ jsonrpc: '2.0', id: 1, error: { code: AhpErrorCodes.NotFound, message: 'Missing snapshot' } });

		await assertRemoteProtocolError(resultPromise, { code: AhpErrorCodes.NotFound, message: 'Missing snapshot' });
		assert.strictEqual(logService.warnCount, 1);
	});

	test('warns for non-read NotFound errors', async () => {
		const logService = new CountingLogService();
		const { client, transport } = createClient(undefined, undefined, undefined, logService);
		const resultPromise = client.resourceResolve({ channel: ROOT_STATE_URI, uri: URI.file('/workspace/src/missing.ts').toString() });

		transport.fireMessage({ jsonrpc: '2.0', id: 1, error: { code: AhpErrorCodes.NotFound, message: 'Missing resource' } });

		await assertRemoteProtocolError(resultPromise, { code: AhpErrorCodes.NotFound, message: 'Missing resource' });
		assert.strictEqual(logService.warnCount, 1);
	});

	test('ignores response for unknown request id', () => {
		const { transport } = createClient();

		transport.fireMessage({ jsonrpc: '2.0', id: 99, result: null });

		assert.strictEqual(transport.sentMessages.length, 0);
	});

	test('rejects all pending requests on transport close', async () => {
		const { client, transport } = createClient();
		const first = client.resourceList(URI.file('/one'));
		const second = client.resourceRead(URI.file('/two'));
		let closeCount = 0;
		disposables.add(client.onDidClose(() => closeCount++));
		const firstRejected = assertRemoteProtocolError(first, { code: -32000, message: 'Connection closed: test.example:1234' });
		const secondRejected = assertRemoteProtocolError(second, { code: -32000, message: 'Connection closed: test.example:1234' });

		transport.fireClose();
		transport.fireClose();

		await firstRejected;
		await secondRejected;
		assert.strictEqual(closeCount, 1);
	});

	test('records late close details without repeating the protocol close', async () => {
		const transport = disposables.add(new class extends TestProtocolTransport {
			readonly closeDetailsEmitter = this._register(new Emitter<ITransportCloseDetails>());
			readonly onDidCloseDetails = this.closeDetailsEmitter.event;
		}());
		const { client } = createClient(transport);
		await connectClient(client, transport);
		let closeCount = 0;
		const diagnostics: IConnectionDiagnosticEvent[] = [];
		disposables.add(client.onDidClose(() => closeCount++));
		disposables.add(client.onDidConnectionDiagnostic(event => diagnostics.push(event)));
		transport.fireClose();
		transport.closeDetailsEmitter.fire({ code: 4001, reason: 'token=private', wasClean: false });
		assert.deepStrictEqual({
			closeCount,
			state: client.connectionState,
			details: diagnostics.filter(event => event.phase === 'transport.closeDetails').map(event => event.detail),
		}, {
			closeCount: 1,
			state: AgentHostClientState.Closed,
			details: ['code=4001; wasClean=false; reason=token=[redacted]'],
		});
	});

	test('rejects pending requests on dispose', async () => {
		const { client } = createClient();
		const resultPromise = client.resourceList(URI.file('/workspace'));
		const rejected = assertRemoteProtocolError(resultPromise, { code: -32000, message: 'Connection disposed: test.example:1234' });

		client.dispose();

		await rejected;
	});

	test('a throwing dispose callback still closes the client and disposes its transport', async () => {
		let transportDisposed = false;
		const transport = disposables.add(new class extends TestProtocolTransport {
			override dispose(): void {
				transportDisposed = true;
				super.dispose();
			}
		}());
		const logService = new CountingLogService();
		let callbackCount = 0;
		const trust = createWorkspaceTrustServices();
		const client = disposables.add(new AgentHostProtocolClient(
			'test.example:1234', transport,
			{ onDispose: () => { callbackCount++; throw new Error('release failed'); } },
			logService, createPermissionService(), new TestConfigurationService(), NullTelemetryService,
			workspaceTrustEnablementService, trust.management, trust.request,
			nullAssignmentService,
		));
		let closeCount = 0;
		disposables.add(client.onDidClose(() => closeCount++));
		const pending = client.resourceList(URI.file('/workspace'));
		const rejected = assertRemoteProtocolError(pending, { code: -32000, message: 'Connection disposed: test.example:1234' });

		client.dispose();
		client.dispose();
		await rejected;

		assert.deepStrictEqual({
			callbackCount,
			closeCount,
			warnings: logService.warnCount,
			state: client.connectionState,
			transportDisposed,
		}, {
			callbackCount: 1,
			closeCount: 1,
			warnings: 1,
			state: AgentHostClientState.Closed,
			transportDisposed: true,
		});
	});

	test('dispose rejection wins when transport emits close while disposing', async () => {
		const transport = disposables.add(new CloseOnDisposeProtocolTransport());
		const { client } = createClient(transport);
		const resultPromise = client.resourceList(URI.file('/workspace'));
		const rejected = assertRemoteProtocolError(resultPromise, { code: -32000, message: 'Connection disposed: test.example:1234' });

		client.dispose();

		await rejected;
	});

	test('late response after close does not complete rejected request', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.resourceList(URI.file('/workspace'));
		const rejected = assertRemoteProtocolError(resultPromise, { code: -32000, message: 'Connection closed: test.example:1234' });

		transport.fireClose();
		transport.fireMessage({ jsonrpc: '2.0', id: 1, result: { entries: [] } });

		await rejected;
	});

	test('rejects requests started after transport close', async () => {
		const { client, transport } = createClient();

		transport.fireClose();

		await assertRemoteProtocolError(client.resourceList(URI.file('/workspace')), { code: -32000, message: 'Connection closed: test.example:1234' });
		assert.strictEqual(transport.sentMessages.length, 0);
	});

	test('rejects requests started after dispose', async () => {
		const { client, transport } = createClient();

		client.dispose();

		await assertRemoteProtocolError(client.resourceList(URI.file('/workspace')), { code: -32000, message: 'Connection disposed: test.example:1234' });
		assert.strictEqual(transport.sentMessages.length, 0);
	});

	test('liveness sends a ping when idle and force-closes after the ping ages out', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const lowLoad = { hasHighLoad: () => false };
			const { client, transport } = createClient(undefined, undefined, lowLoad);
			let closeCount = 0;
			disposables.add(client.onDidClose(() => closeCount++));

			// First idle tick (t=5s) sends a ping; that ping then ages out
			// over the next ~20s and triggers a close at ~t=25s.
			await timeout(30_000);

			const pings = transport.sentMessages.filter(isPingRequest);
			assert.ok(pings.length >= 1, `expected at least 1 ping, got ${pings.length}`);
			assert.strictEqual(closeCount, 1);
			client.dispose();
		});
	});

	test('a request pending as liveness force-closes the connection fails with the client\'s own error rather than one its host answered with', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const { client } = createClient(undefined, undefined, { hasHighLoad: () => false });
			const pending = client.resolveSessionConfig({ provider: 'copilot', config: { branch: 'gone' } }).then(() => undefined, (error: unknown) => error);

			// The ping sent when idle ages out, which closes the connection with the request pending
			await timeout(30_000);

			const error = await pending;
			assert.deepStrictEqual({ client: error instanceof ClientProtocolError, code: error instanceof ProtocolError ? error.code : undefined }, { client: true, code: -32000 });
			client.dispose();
		});
	});

	test('liveness keeps the connection open while pings are answered', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const lowLoad = { hasHighLoad: () => false };
			const { client, transport } = createClient(undefined, undefined, lowLoad);
			let closeCount = 0;
			disposables.add(client.onDidClose(() => closeCount++));

			// Auto-respond to every outgoing ping.
			let answered = 0;
			const dispose = mainWindow.setInterval(() => {
				for (const msg of transport.sentMessages) {
					if (isPingRequest(msg) && msg.id > answered) {
						answered = msg.id;
						transport.fireMessage({ jsonrpc: '2.0', id: msg.id, result: null });
					}
				}
			}, 1_000);

			await timeout(60_000);
			mainWindow.clearInterval(dispose);

			assert.strictEqual(closeCount, 0);
			assert.ok(answered >= 4, `expected several pings to have been answered, got ${answered}`);
			client.dispose();
		});
	});

	test('liveness keeps the connection open while a large message is still arriving', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const lowLoad = { hasHighLoad: () => false };
			const { client, transport } = createClient(undefined, undefined, lowLoad);
			let closeCount = 0;
			disposables.add(client.onDidClose(() => closeCount++));

			// A message that takes a minute to download: bytes keep arriving, but none completes.
			for (let second = 0; second < 60; second++) {
				await timeout(1_000);
				transport.fireData();
			}
			const whileDownloading = { closeCount, pings: transport.sentMessages.filter(isPingRequest).length };

			// Once the bytes stop, the usual liveness window applies.
			await timeout(30_000);

			assert.deepStrictEqual({ whileDownloading, afterDownloadStalls: closeCount }, {
				whileDownloading: { closeCount: 0, pings: 0 },
				afterDownloadStalls: 1,
			});
			client.dispose();
		});
	});

	test('liveness is suppressed while local load is high', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const highLoad = { hasHighLoad: () => true };
			const { client } = createClient(undefined, undefined, highLoad);
			let closeCount = 0;
			disposables.add(client.onDidClose(() => closeCount++));

			// 60s of silence — would normally trigger the timeout — but
			// high local load means we attribute the silence to ourselves
			// and stay quiet.
			await timeout(60_000);

			assert.strictEqual(closeCount, 0);
			client.dispose();
		});
	});

	for (const [label, connectionKind] of [
		['local child-process', AgentHostClientConnectionKind.Local],
		['remote extension host', AgentHostClientConnectionKind.RemoteExtensionHost],
	] as const) {
		test(`liveness watchdog does not time out ${label} connections`, async () => {
			const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			const transport = disposables.add(new TestProtocolTransport(connectionKind));
			const { client } = createClient(transport, undefined, { hasHighLoad: () => false });
			let closeCount = 0;
			disposables.add(client.onDidClose(() => closeCount++));
			disposables.add(toDisposable(() => {
				client.dispose();
				clock.restore();
			}));
			await clock.tickAsync(60_000);

			assert.deepStrictEqual({
				sentPing: transport.sentMessages.some(isPingRequest),
				closeCount,
			}, {
				sentPing: true,
				closeCount: 0,
			});
		});
	}

	test('liveness stops after the connection is closed', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const lowLoad = { hasHighLoad: () => false };
			const { client, transport } = createClient(undefined, undefined, lowLoad);
			let closeCount = 0;
			disposables.add(client.onDidClose(() => closeCount++));

			// Wait for the first force-close.
			await timeout(30_000);
			assert.strictEqual(closeCount, 1, 'should have force-closed once');

			const pingsAtClose = transport.sentMessages.filter(isPingRequest).length;

			// Wait much longer; no further pings, no further closes.
			await timeout(60_000);
			assert.strictEqual(closeCount, 1, 'should not fire again after close');
			const pingsLater = transport.sentMessages.filter(isPingRequest).length;
			assert.strictEqual(pingsLater, pingsAtClose, 'no further pings should be sent after close');
			client.dispose();
		});
	});

	test('inbound messages are dropped after close', async () => {
		return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
			const { client, transport } = createClient();
			let actionCount = 0;
			disposables.add(client.onDidAction(() => actionCount++));

			// Issue a request, then force close via the watchdog timeout.
			const pending = client.resourceList(URI.file('/workspace'));
			const rejected = pending.catch(err => err);
			await timeout(30_000);
			const err = await rejected;
			assert.ok(err instanceof ProtocolError);

			// Late response for the same request id — the shared
			// The SSH relay transport feeds both old and new clients for the
			// same connectionId, so this can happen in production. The
			// pending request was already rejected; if _handleMessage
			// processed the response it would log a "unknown request id"
			// warning at best, or settle a request the caller no longer
			// owns at worst. Either way, after close it must be a no-op.
			transport.fireMessage({ jsonrpc: '2.0', id: 1, result: { entries: [] } });

			// Late notification — must not fan out as an action event.
			const lateAction: SessionActiveClientRemovedAction = {
				type: ActionType.SessionActiveClientRemoved,
				clientId: 'c1',
			};
			transport.fireMessage({
				jsonrpc: '2.0',
				method: 'action',
				params: { channel: 'ahp-session:/test', action: lateAction, serverSeq: 1, origin: undefined }
			});

			assert.strictEqual(actionCount, 0, 'late action notifications must be ignored after close');
			client.dispose();
		});
	});

	test('rejects connect when transport closes before connect completes', async () => {
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport);
		const rejected = assertRemoteProtocolError(client.connect(), { code: -32000, message: 'Connection closed: test.example:1234' });

		transport.fireClose();
		transport.connectDeferred.complete();

		await rejected;
		assert.strictEqual(transport.sentMessages.length, 0);
	});

	test('rejects connect when disposed before transport connect completes', async () => {
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport);
		const rejected = assertRemoteProtocolError(client.connect(), { code: -32000, message: 'Connection disposed: test.example:1234' });

		client.dispose();

		await rejected;
		assert.strictEqual(transport.sentMessages.length, 0);
	});

	for (const succeeds of [true, false]) {
		test(`logs the initialize request identity and ${succeeds ? 'completion' : 'failed stage'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const infos: string[] = [];
			const warnings: string[] = [];
			const logService = new class extends NullLogService {
				override info(message: string): void { infos.push(message); }
				override warn(message: string): void { warnings.push(message); }
			}();
			const transport = disposables.add(new TestClientProtocolTransport());
			const { client } = createClient(transport, undefined, undefined, logService, undefined, 'client-1');
			const connecting = client.connect();
			const completed = succeeds ? connecting : assert.rejects(connecting, /Connection closed/);
			await transport.connectDeferred.complete();
			while (transport.sentMessages.length === 0) {
				await Promise.resolve();
			}
			const request = transport.sentMessages[0];
			assert.ok(hasKey(request, { id: true, method: true }) && request.method === 'initialize');
			await timeout(10);
			if (succeeds) {
				transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] } });
			} else {
				transport.fireClose();
			}
			await completed;
			assert.deepStrictEqual({ infos, warnings }, {
				infos: [
					`[RemoteAgentHostProtocol] Sending initialize: address=test.example:1234 clientId=client-1 requestId=${request.id}`,
					...(succeeds ? ['[RemoteAgentHostProtocol] Initialized: address=test.example:1234 clientId=client-1 durationMs=10'] : []),
				],
				warnings: succeeds ? [] : ['[RemoteAgentHostProtocol] Connection failed: address=test.example:1234 clientId=client-1 stage=initialize durationMs=10 pendingRequests=0'],
			});
		}));
	}

	test('initialize offers the current protocol version first only while chats may use their own agents', async () => {
		const offer = async (enabled: boolean) => {
			const transport = disposables.add(new TestClientProtocolTransport());
			const { client } = createClientForIdentity('test.example:1234', transport, createPermissionService(), undefined, new NullLogService(), new TestConfigurationService({ [ChatProvidersSettingId.Enabled]: enabled }));
			const connectPromise = client.connect();
			transport.connectDeferred.complete();
			while (transport.sentMessages.length === 0) {
				await Promise.resolve();
			}
			const sent = transport.sentMessages[0] as JsonRpcRequest;
			const offered = (sent.params as { protocolVersions: string[] }).protocolVersions;
			transport.fireMessage({ jsonrpc: '2.0', id: sent.id, result: { protocolVersion: negotiateAgentHostProtocolVersion(offered)!, serverSeq: 0, snapshots: [] } });
			await connectPromise;
			return { offered, negotiated: negotiateAgentHostProtocolVersion(offered) };
		};
		assert.deepStrictEqual({ off: await offer(false), on: await offer(true) }, {
			off: { offered: ['1.0.0', '0.10.0', '0.9.0'], negotiated: '1.0.0' },
			on: { offered: [PROTOCOL_VERSION, '1.0.0', '0.10.0', '0.9.0'], negotiated: PROTOCOL_VERSION },
		});
	});

	test('initialize handshake includes protocol version and client info', async () => {
		const transport = disposables.add(new TestClientProtocolTransport(AgentHostClientConnectionKind.DevTunnel));
		const clientInfo = agentsWindowAgentHostClientInfo;
		const { client } = createClientForIdentity('test.example:1234', transport, createPermissionService(), undefined, new NullLogService(), new TestConfigurationService(), 'renderer-client-id', clientInfo, new TestClientIdentityTelemetryService());
		const connectPromise = client.connect();

		transport.connectDeferred.complete();
		// `connect()` chains through several awaits before posting the
		// initialize request — yield until it shows up.
		while (transport.sentMessages.length === 0) {
			await Promise.resolve();
		}

		const sent = transport.sentMessages[0] as JsonRpcRequest;
		assert.strictEqual(sent.method, 'initialize');
		const params = sent.params as { protocolVersions: readonly string[]; clientId: string; clientInfo?: Implementation; _meta?: Record<string, unknown> };
		assert.deepStrictEqual({
			protocolVersions: params.protocolVersions,
			clientId: params.clientId,
			clientInfo: params.clientInfo,
			_meta: params._meta,
		}, {
			protocolVersions: ['1.0.0', '0.10.0', '0.9.0'],
			clientId: 'renderer-client-id',
			clientInfo,
			_meta: {
				[AgentHostSessionUrisCapabilityMetaKey]: true,
				[AgentHostChatUrisCapabilityMetaKey]: true,
				[AgentHostClientRecentFoldersCapabilityMetaKey]: true,
				'vscode.clientConnectionKind': 'dev_tunnel',
				'vscode.telemetryLevel': 'all',
				'vscode.clientMachineId': 'client-machine-id',
				'vscode.clientDevDeviceId': 'client-dev-device-id',
			},
		});
		assert.strictEqual(params.protocolVersions[0], '1.0.0');
		assert.ok(!params.protocolVersions.includes('0.8.0'));

		// Reply with a successful handshake so `connect()` resolves and the
		// test can finish cleanly.
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			result: { protocolVersion: '0.10.0', serverSeq: 0, snapshots: [] },
		});
		await connectPromise;
		assert.strictEqual(client.initializeResult.get()?.protocolVersion, '0.10.0');
		const telemetryLevel = findRootConfigNotification(transport.sentMessages, AgentHostTelemetryLevelConfigKey);
		assert.deepStrictEqual(telemetryLevel, {
			jsonrpc: '2.0',
			method: 'dispatchAction',
			params: {
				channel: ROOT_STATE_URI,
				clientSeq: 0,
				action: {
					type: ActionType.RootConfigChanged,
					config: { [AgentHostTelemetryLevelConfigKey]: telemetryLevelToAgentHostConfigValue(TelemetryLevel.USAGE) },
				},
			},
		});
	});

	test('forwards the actual telemetry service restriction during initialization and config sync', async () => {
		const transport = disposables.add(new TestProtocolTransport(AgentHostClientConnectionKind.RemoteExtensionHost));
		const configurationService = new TestConfigurationService();
		const workspaceTrust = createWorkspaceTrustServices();
		const client = disposables.add(new AgentHostProtocolClient(
			'test.example:1234',
			transport,
			{ clientId: 'telemetry-disabled-client', clientInfo: editorWindowAgentHostClientInfo },
			new NullLogService(),
			createPermissionService(),
			configurationService,
			NullTelemetryService,
			workspaceTrustEnablementService,
			workspaceTrust.management,
			workspaceTrust.request,
			nullAssignmentService,
		));

		const connectPromise = client.connect();
		const initialize = transport.sentMessages[0] as JsonRpcRequest;
		assert.deepStrictEqual((initialize.params as { _meta?: Record<string, unknown> })._meta, {
			'vscode.clientConnectionKind': AgentHostClientConnectionKind.RemoteExtensionHost,
			'vscode.telemetryLevel': 'off',
			[AgentHostSessionUrisCapabilityMetaKey]: true,
			[AgentHostChatUrisCapabilityMetaKey]: true,
			[AgentHostClientRecentFoldersCapabilityMetaKey]: true,
		});
		transport.fireMessage({
			jsonrpc: '2.0',
			id: initialize.id,
			result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
		});
		await connectPromise;

		assert.strictEqual(
			findRootConfigValue(transport.sentMessages, AgentHostTelemetryLevelConfigKey),
			'off',
		);
	});

	test('forwards telemetry setting changes to the local agent host after initialization', async () => {
		const transport = disposables.add(new TestProtocolTransport(AgentHostClientConnectionKind.Local));
		const configurationService = new TestConfigurationService();
		const { client } = createClientForIdentity(
			LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
			transport,
			createPermissionService(),
			undefined,
			new NullLogService(),
			configurationService,
			undefined,
			editorWindowAgentHostClientInfo,
			new TestClientIdentityTelemetryService(),
		);
		await connectClient(client, transport);
		transport.sentMessages.length = 0;

		await configurationService.setUserConfiguration(TELEMETRY_SETTING_ID, TelemetryConfiguration.OFF);
		fireConfigurationChange(configurationService, TELEMETRY_SETTING_ID);

		assert.strictEqual(findRootConfigValue(transport.sentMessages, AgentHostTelemetryLevelConfigKey), 'off');
	});

	test('forwards every setting declaring `agentHost` on connect and when one changes', async () => {
		const configurationService = new TestConfigurationService({
			[SYNC_SETTING_A]: true,
			[SYNC_SETTING_B]: false,
		});
		const { client, transport } = createClient(disposables.add(new TestProtocolTransport()), createPermissionService(), undefined, new NullLogService(), configurationService);

		await connectClient(client, transport);

		assert.deepStrictEqual({
			a: findRootConfigValue(transport.sentMessages, SYNC_CONFIG_KEY_A),
			b: findRootConfigValue(transport.sentMessages, SYNC_CONFIG_KEY_B),
		}, {
			a: true,
			b: false,
		});

		transport.sentMessages.length = 0;
		await configurationService.setUserConfiguration(SYNC_SETTING_A, false);
		fireConfigurationChange(configurationService, SYNC_SETTING_A);

		// Only the affected setting is re-forwarded.
		assert.deepStrictEqual(getRootConfig(findLastRootConfigNotification(transport.sentMessages, SYNC_CONFIG_KEY_A)), {
			[SYNC_CONFIG_KEY_A]: false,
		});
	});

	test('switching artifact integrations updates Agent Merge in the same root patch for older hosts', async () => {
		const configurationService = new TestConfigurationService({ [AgentMergeSettingId.Enabled]: true });
		const { client, transport } = createClient(undefined, undefined, undefined, undefined, configurationService);
		await connectClient(client, transport);
		const patches: unknown[] = [];
		for (const enabled of [true, false]) {
			transport.sentMessages.length = 0;
			await configurationService.setUserConfiguration(ArtifactIntegrationsSettingId, enabled);
			fireConfigurationChange(configurationService, ArtifactIntegrationsSettingId);
			patches.push(getRootConfig(findLastRootConfigNotification(transport.sentMessages, AgentHostArtifactIntegrationsConfigKey)));
		}
		assert.deepStrictEqual({ patches, preference: configurationService.getValue(AgentMergeSettingId.Enabled) }, {
			patches: [
				{ [AgentHostArtifactIntegrationsConfigKey]: true, [AgentMergeConfigKey.Enabled]: false },
				{ [AgentHostArtifactIntegrationsConfigKey]: false, [AgentMergeConfigKey.Enabled]: true },
			],
			preference: true,
		});
	});

	test('mirrors the artifact integrations value that an experiment assigns, also when it is assigned after connecting', async () => {
		const configurationService = new TestExperimentConfigurationService({ [ArtifactIntegrationsSettingId]: false, [AgentMergeSettingId.Enabled]: true });
		const { client, transport } = createClient(undefined, undefined, undefined, undefined, configurationService);
		await connectClient(client, transport);
		const onConnect = findRootConfigValue(transport.sentMessages, AgentHostArtifactIntegrationsConfigKey);

		transport.sentMessages.length = 0;
		await configurationService.setUserConfiguration(ArtifactIntegrationsSettingId, true);
		fireConfigurationChange(configurationService, ArtifactIntegrationsSettingId, ConfigurationTarget.DEFAULT);

		assert.deepStrictEqual({ onConnect, afterAssignment: getRootConfig(findLastRootConfigNotification(transport.sentMessages, AgentHostArtifactIntegrationsConfigKey)) }, {
			onConnect: false,
			afterAssignment: { [AgentHostArtifactIntegrationsConfigKey]: true, [AgentMergeConfigKey.Enabled]: false },
		});
	});

	test('tells a tunnel to take Auto\'s tiers from the service, for hosts that still read the legacy key', async () => {
		const { client, transport } = createClientForIdentity('tunnel:host');

		await connectClient(client, transport);

		assert.deepStrictEqual(getDynamicAutoTiersUpdates(transport.sentMessages), [true]);
	});

	test('ignores configuration changes from layers excluded by global mirroring', async () => {
		const configurationService = new TestConfigurationService({ [SYNC_SETTING_A]: true });
		const { client, transport } = createClient(disposables.add(new TestProtocolTransport()), createPermissionService(), undefined, new NullLogService(), configurationService);
		await connectClient(client, transport);
		transport.sentMessages.length = 0;

		fireConfigurationChange(configurationService, SYNC_SETTING_A, ConfigurationTarget.WORKSPACE);
		fireConfigurationChange(configurationService, SYNC_SETTING_A, ConfigurationTarget.WORKSPACE_FOLDER);
		fireConfigurationChange(configurationService, SYNC_SETTING_A, ConfigurationTarget.MEMORY);

		assert.deepStrictEqual(transport.sentMessages, []);
	});

	test('applies local and ambient configuration scopes to the target Agent Host', async () => {
		const local = createClientForIdentity(LOCAL_AGENT_HOST_RESOURCE_IDENTITY);
		const remoteExtensionHost = createClientForIdentity('vscode-remote://ssh-remote+host');
		const remote = createClient();

		await Promise.all([
			connectClient(local.client, local.transport),
			connectClient(remoteExtensionHost.client, remoteExtensionHost.transport),
			connectClient(remote.client, remote.transport),
		]);

		assert.deepStrictEqual({
			local: {
				local: findRootConfigValue(local.transport.sentMessages, SYNC_LOCAL_CONFIG_KEY),
				ambient: findRootConfigValue(local.transport.sentMessages, SYNC_AMBIENT_CONFIG_KEY),
			},
			remoteExtensionHost: {
				local: findOptionalRootConfigValue(remoteExtensionHost.transport.sentMessages, SYNC_LOCAL_CONFIG_KEY),
				ambient: findRootConfigValue(remoteExtensionHost.transport.sentMessages, SYNC_AMBIENT_CONFIG_KEY),
			},
			remote: {
				local: findOptionalRootConfigValue(remote.transport.sentMessages, SYNC_LOCAL_CONFIG_KEY),
				ambient: findOptionalRootConfigValue(remote.transport.sentMessages, SYNC_AMBIENT_CONFIG_KEY),
			},
		}, {
			local: { local: true, ambient: true },
			remoteExtensionHost: { local: undefined, ambient: true },
			remote: { local: undefined, ambient: undefined },
		});
	});

	test('mirrors the local proxy to a remote extension host on connect only when its server uses the host proxy', async () => {
		const mirroredProxy = async (useHostProxy: boolean) => {
			const transport = disposables.add(new TestProtocolTransport());
			const trust = createWorkspaceTrustServices();
			const configurationService = new TestConfigurationService({ 'http.proxy': 'http://127.0.0.1:8888' });
			const client = disposables.add(new AgentHostProtocolClient('vscode-remote://ssh-remote+host', transport, { useHostProxy: () => useHostProxy }, new NullLogService(), createPermissionService(), configurationService, NullTelemetryService, workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
			await connectClient(client, transport);
			return findRootConfigValue(transport.sentMessages, 'http.proxy');
		};

		assert.deepStrictEqual({ useHostProxy: await mirroredProxy(true), remoteProxy: await mirroredProxy(false) }, { useHostProxy: 'http://127.0.0.1:8888', remoteProxy: '' });
	});

	test('forwards the repo-info telemetry debug switch on connect and change', async () => {
		const configurationService = new TestConfigurationService({ [DISABLE_REPO_INFO_TELEMETRY_SETTING_ID]: true });
		const { client, transport } = createClient(disposables.add(new TestProtocolTransport()), createPermissionService(), undefined, new NullLogService(), configurationService);

		await connectClient(client, transport);

		const disabled = findRootConfigNotification(transport.sentMessages, AgentHostDisableRepoInfoTelemetryConfigKey);
		assert.deepStrictEqual(getRootConfig(disabled), { [AgentHostDisableRepoInfoTelemetryConfigKey]: true });

		transport.sentMessages.length = 0;
		await configurationService.setUserConfiguration(DISABLE_REPO_INFO_TELEMETRY_SETTING_ID, false);
		fireConfigurationChange(configurationService, DISABLE_REPO_INFO_TELEMETRY_SETTING_ID);

		const enabled = findLastRootConfigNotification(transport.sentMessages, AgentHostDisableRepoInfoTelemetryConfigKey);
		assert.deepStrictEqual(getRootConfig(enabled), { [AgentHostDisableRepoInfoTelemetryConfigKey]: false });
	});

	test('forwards global approval through root policy instead of flattening it into a bypass ban', async () => {
		const configurationService = new ManagedPermissionsConfigurationService({
			[TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID]: false,
		});
		const { client, transport } = createClientForIdentity(
			LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
			disposables.add(new TestProtocolTransport()),
			createPermissionService(),
			undefined,
			new NullLogService(),
			configurationService,
		);

		await connectClient(client, transport);

		assert.deepStrictEqual({
			restricted: findRootConfigValue(transport.sentMessages, 'autoApprovePolicyRestricted'),
			notification: findLastManagedSettingsNotification(transport.sentMessages),
		}, {
			restricted: true,
			notification: { jsonrpc: '2.0', method: 'setClientManagedSettingsPermissions', params: { permissions: {} } },
		});

		transport.sentMessages.length = 0;
		configurationService.clearGlobalAutoApprovePolicy();
		await configurationService.setUserConfiguration(GLOBAL_AUTO_APPROVE_SETTING_ID, true);
		fireConfigurationChange(configurationService, GLOBAL_AUTO_APPROVE_SETTING_ID);
		await configurationService.setUserConfiguration(TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID, true);
		fireConfigurationChange(configurationService, TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID);

		assert.deepStrictEqual(findLastManagedSettingsNotification(transport.sentMessages), {
			jsonrpc: '2.0',
			method: 'setClientManagedSettingsPermissions',
			params: { permissions: {} },
		});
	});

	for (const identity of [LOCAL_AGENT_HOST_RESOURCE_IDENTITY, 'remote.example:1234'] as const) {
		test(`does not forward a legacy sandbox policy requirement (${String(identity)})`, async () => {
			const setting = AgentSandboxSettingId.AgentSandboxEnabled;
			const configurationService = new class extends TestConfigurationService {
				policyActive = false;
				override inspect<T>(key: string) {
					const inspected = super.inspect<T>(key);
					return { ...inspected, policyValue: key === setting && this.policyActive ? inspected.value : undefined };
				}
			}({ [setting]: 'on' });
			const { client, transport } = createClientForIdentity(identity, undefined, undefined, undefined, undefined, configurationService);
			const contributions = () => transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'setClientSandboxRequired');
			await connectClient(client, transport);
			assert.deepStrictEqual(contributions(), []);

			for (const policyActive of [true, false]) {
				transport.sentMessages.length = 0;
				configurationService.policyActive = policyActive;
				fireConfigurationChange(configurationService, setting);
				assert.deepStrictEqual(contributions(), []);
			}
			configurationService.policyActive = true;
			for (const value of [true, false, 'off', 'on']) {
				transport.sentMessages.length = 0;
				await configurationService.setUserConfiguration(setting, value);
				fireConfigurationChange(configurationService, setting);
				assert.deepStrictEqual(contributions(), []);
			}
		});
	}

	test('keeps the personal terminal approval toggle on the bypassable root-config path', async () => {
		const configurationService = new TestConfigurationService({
			[TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID]: false,
		});
		const { client, transport } = createClientForIdentity(
			LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
			disposables.add(new TestProtocolTransport()),
			createPermissionService(),
			undefined,
			new NullLogService(),
			configurationService,
		);

		await connectClient(client, transport);

		const initial = {
			managed: findLastManagedSettingsNotification(transport.sentMessages),
			terminalEnabled: findRootConfigValue(transport.sentMessages, AgentHostTerminalAutoApproveEnabledConfigKey),
		};

		transport.sentMessages.length = 0;
		await configurationService.setUserConfiguration(TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID, true);
		fireConfigurationChange(configurationService, TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID);

		const updated = {
			managed: findLastManagedSettingsNotification(transport.sentMessages),
			terminalEnabled: findRootConfigValue(transport.sentMessages, AgentHostTerminalAutoApproveEnabledConfigKey),
		};
		const emptyManagedSettings = {
			jsonrpc: '2.0',
			method: 'setClientManagedSettingsPermissions',
			params: { permissions: {} },
		};

		assert.deepStrictEqual({ initial, updated }, {
			initial: {
				managed: emptyManagedSettings,
				terminalEnabled: false,
			},
			updated: {
				managed: emptyManagedSettings,
				terminalEnabled: true,
			},
		});
	});

	test('forwards and clears the mapped per-tool auto-approval policy for the local host', async () => {
		const configurationService = new ManagedPermissionsConfigurationService({});
		// Isolate this setting's notification path from the global auto-approve mapping.
		configurationService.clearGlobalAutoApprovePolicy();
		configurationService.setEligibleForAutoApprovalPolicy({ runTask: false });
		const { client, transport } = createClientForIdentity(
			LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
			disposables.add(new TestProtocolTransport()),
			createPermissionService(),
			undefined,
			new NullLogService(),
			configurationService,
		);

		await connectClient(client, transport);

		assert.deepStrictEqual(findLastManagedSettingsNotification(transport.sentMessages), {
			jsonrpc: '2.0',
			method: 'setClientManagedSettingsPermissions',
			params: { permissions: { disableBypassPermissionsMode: 'disable' } },
		});

		transport.sentMessages.length = 0;
		configurationService.setEligibleForAutoApprovalPolicy(undefined);
		fireConfigurationChange(configurationService, ELIGIBLE_FOR_AUTO_APPROVAL_SETTING_ID);

		assert.deepStrictEqual(findLastManagedSettingsNotification(transport.sentMessages), {
			jsonrpc: '2.0',
			method: 'setClientManagedSettingsPermissions',
			params: { permissions: {} },
		});
	});

	test('rejects normal traffic but retains the transport for an incompatible protocol upgrade', async () => {
		const transport = disposables.add(new TestClientProtocolTransport());
		const { client } = createClient(transport);
		const connectPromise = client.connect();

		transport.connectDeferred.complete();
		while (transport.sentMessages.length === 0) {
			await Promise.resolve();
		}

		const sent = transport.sentMessages[0] as JsonRpcRequest;
		transport.fireMessage({
			jsonrpc: '2.0',
			id: sent.id,
			error: {
				code: AhpErrorCodes.UnsupportedProtocolVersion,
				message: 'Client offered protocol versions [0.1.0], but this server only supports 0.2.0.',
				data: { supportedVersions: ['0.2.0'], _meta: { vscodeUpgradeMethod: '_vscodeUpgrade' } },
			},
		});

		await assertRemoteProtocolError(connectPromise, {
			code: AhpErrorCodes.UnsupportedProtocolVersion,
			message: 'Client offered protocol versions [0.1.0], but this server only supports 0.2.0.',
			data: { supportedVersions: ['0.2.0'], _meta: { vscodeUpgradeMethod: '_vscodeUpgrade' } },
		});
		assert.strictEqual(client.connectionState, AgentHostClientState.Incompatible);
		await assertRemoteProtocolError(client.resourceList(URI.file('/workspace')), {
			code: AhpErrorCodes.UnsupportedProtocolVersion,
			message: 'Client offered protocol versions [0.1.0], but this server only supports 0.2.0.',
			data: { supportedVersions: ['0.2.0'], _meta: { vscodeUpgradeMethod: '_vscodeUpgrade' } },
		});
		client.dispatch(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { dropped: true } });
		assert.strictEqual(transport.sentMessages.length, 1);

		const upgrade = client.triggerVscodeUpgrade('_vscodeUpgrade');
		const request = transport.sentMessages[1] as JsonRpcRequest;
		assert.deepStrictEqual(request, {
			jsonrpc: '2.0',
			id: 2,
			method: '_vscodeUpgrade',
			params: {},
		});
		transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { ok: true, upgradeStarted: true } });
		assert.deepStrictEqual(await upgrade, { ok: true, upgradeStarted: true });
		transport.fireClose();
		assert.strictEqual(client.connectionState, AgentHostClientState.Closed);
	});

	test('sends shutdown as a JSON-RPC request shape', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.shutdown();

		assert.deepStrictEqual(transport.sentMessages[0], {
			jsonrpc: '2.0',
			id: 1,
			method: 'shutdown',
			params: undefined,
		});

		transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
		await resultPromise;
	});

	test('rejects shutdown with structured JSON-RPC error', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.shutdown();

		transport.fireMessage({ jsonrpc: '2.0', id: 1, error: { code: AhpErrorCodes.TurnInProgress, message: 'Turn in progress' } });

		await assertRemoteProtocolError(resultPromise, { code: AhpErrorCodes.TurnInProgress, message: 'Turn in progress' });
	});

	test('collectDebugLogs maps the returned host resource', async () => {
		const { client, transport } = createClient();
		const session = URI.parse('copilotcli:/session-1');
		const chat = URI.parse(buildChatUri(session, 'peer-1'));
		const resultPromise = client.collectDebugLogs(session, 'archive', chat);

		assert.deepStrictEqual(transport.sentMessages[0], {
			jsonrpc: '2.0',
			id: 1,
			method: 'vscode/collectAgentHostDebugLogs',
			params: { session: session.toString(), chat: chat.toString(), kind: 'archive' },
		});

		transport.fireMessage({
			jsonrpc: '2.0',
			id: 1,
			result: { kind: 'archive', resource: 'file:///tmp/agent-host-debug.zip', providerLogsIncluded: true, size: 1024, uncompressedSize: 2048, entries: [{ path: 'agenthost.log', size: 2048 }] },
		});
		const result = await resultPromise;
		assert.deepStrictEqual({
			kind: result.kind,
			providerLogsIncluded: result.providerLogsIncluded,
			size: result.size,
			uncompressedSize: result.uncompressedSize,
			scheme: result.resource.scheme,
			authority: result.resource.authority,
			path: result.resource.path,
			entries: result.entries,
		}, {
			kind: 'archive',
			providerLogsIncluded: true,
			size: 1024,
			uncompressedSize: 2048,
			scheme: 'vscode-agent-host',
			authority: 'test.example__1234',
			path: '/tmp/agent-host-debug.zip',
			entries: [{ path: 'agenthost.log', size: 2048 }],
		});
	});

	test('collectDebugLogs preserves opaque session and chat resources and includes a progress token', async () => {
		const { client, transport } = createClient();
		const session = URI.parse('custom-session://host/opaque');
		const chat = URI.parse('custom-chat://host/opaque-chat');
		const collection = client.collectDebugLogs(session, 'archive', chat, 'export-progress');
		assert.deepStrictEqual(transport.sentMessages[0], {
			jsonrpc: '2.0', id: 1, method: 'vscode/collectAgentHostDebugLogs',
			params: { session: session.toString(), chat: chat.toString(), kind: 'archive', progressToken: 'export-progress' },
		});
		transport.fireMessage({
			jsonrpc: '2.0', id: 1,
			result: { kind: 'archive', resource: 'file:///tmp/host.zip', providerLogsIncluded: true, size: 10, uncompressedSize: 20, entries: [{ path: 'events.jsonl', size: 20 }] },
		});
		await collection;
	});

	test('cancelDebugLogs only sends a request when the host advertises support', async () => {
		const unsupported = createClient();
		await connectClient(unsupported.client, unsupported.transport);
		unsupported.transport.sentMessages.length = 0;
		await unsupported.client.cancelDebugLogs('export-progress');
		assert.deepStrictEqual(unsupported.transport.sentMessages, []);

		const supported = createClient();
		await connectClient(supported.client, supported.transport, getAgentHostExtensionInitializeResultMeta());
		supported.transport.sentMessages.length = 0;
		const cancelled = supported.client.cancelDebugLogs('export-progress');
		const request = supported.transport.sentMessages[0];
		assert.ok(hasKey(request, { id: true, method: true, params: true }));
		supported.transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
		await cancelled;
		assert.deepStrictEqual({ method: request.method, params: request.params }, {
			method: 'vscode/cancelAgentHostDebugLogs', params: { progressToken: 'export-progress' },
		});
	});

	test('sendHostExtensionRequest uses normal request correlation', async () => {
		const { client, transport } = createClient();
		const params = { url: 'https://github.com/microsoft/vscode', depth: 1 };
		const result = { project: { id: 'checkout', status: 'cloning' } };
		const request = client.sendHostExtensionRequest('extensions/cloneProject', params);
		assert.deepStrictEqual(transport.sentMessages[0], { jsonrpc: '2.0', id: 1, method: 'extensions/cloneProject', params });
		transport.fireMessage({ jsonrpc: '2.0', id: 1, result });
		assert.deepStrictEqual(await request, result);
	});

	test('sendHostExtensionRequest propagates unsupported host errors', async () => {
		const { client, transport } = createClient();
		const request = client.sendHostExtensionRequest('extensions/cloneProject', { url: 'https://github.com/microsoft/vscode', depth: 1 });
		const error = { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found' };
		transport.fireMessage({ jsonrpc: '2.0', id: 1, error });
		await assertRemoteProtocolError(request, error);
	});

	test('first-response diagnostics require an enabled host capability, not product telemetry', async () => {
		const diagnostic: IAgentHostFirstResponseDiagnostic = {
			provider: 'copilot', requestId: 'request-1', outcome: 'notDispatched',
			sessionTurnKind: 'unknown', invocationKind: 'unknown',
			trustInteractionRequired: true, totalElapsedMs: 0, hasResponseText: false,
		};
		for (const enabled of [false, true]) {
			const { client, transport } = createClient();
			await client.reportFirstResponse(diagnostic);
			assert.strictEqual(transport.sentMessages.length, 0);
			await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, enabled));
			transport.sentMessages.length = 0;
			const report = client.reportFirstResponse(diagnostic);
			if (enabled) {
				assert.deepStrictEqual(transport.sentMessages, [{
					jsonrpc: '2.0', id: 2, method: 'vscode/reportAgentHostFirstResponse', params: diagnostic,
				}]);
				transport.fireMessage({ jsonrpc: '2.0', id: 2, result: null });
			} else {
				assert.deepStrictEqual(transport.sentMessages, []);
			}
			await report;
		}
	});

	test('UI timing uses its own capability and waits for the host acknowledgement', async () => {
		const timing = {
			schemaVersion: 1, rendererId: 'renderer', interactionOrdinal: 1,
			result: 'hidden' as const, requestPhase: 'unknown' as const,
			timeToTermination: 0, windowVisible: false, windowFocused: false,
		};
		for (const enabled of [false, true]) {
			const { client, transport } = createClient();
			await connectClient(client, transport, enabled
				? getAgentHostExtensionInitializeResultMeta(true, false, true)
				: { 'vscode.agentHostTiming': true });
			transport.sentMessages.length = 0;
			const report = client.reportUserInteraction(timing);
			if (enabled) {
				assert.deepStrictEqual(transport.sentMessages, [{
					jsonrpc: '2.0', id: 2, method: 'vscode/reportChatUserInteraction', params: timing,
				}]);
				transport.fireMessage({ jsonrpc: '2.0', id: 2, result: null });
			} else {
				assert.deepStrictEqual(transport.sentMessages, []);
			}
			await report;
		}
	});

	test('saved continuation requires its own capability and forwards exact identities', async () => {
		const request = { session: URI.parse('ahp-session:/saved'), chat: URI.parse('ahp-chat:/opaque-peer'), identity: 'saved-snapshot', destination: URI.parse('copilotcli:/copy') };
		for (const supported of [false, true]) {
			const { client, transport } = createClient();
			await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, true, supported));
			transport.sentMessages.length = 0;
			const completion = client.completeSavedChatContinuation(request);
			if (supported) {
				assert.deepStrictEqual(transport.sentMessages, [{ jsonrpc: '2.0', id: 2, method: 'vscode/completeSavedChatContinuation', params: { session: 'ahp-session:/saved', chat: 'ahp-chat:/opaque-peer', identity: 'saved-snapshot', destination: 'copilotcli:/copy' } }]);
				transport.fireMessage({ jsonrpc: '2.0', id: 2, result: { archived: false } });
				assert.deepStrictEqual(await completion, { archived: false });
			} else {
				await assert.rejects(completion, /cannot complete saved chat continuations/);
				assert.deepStrictEqual(transport.sentMessages, []);
			}
		}
	});

	test('saved reads revive a completed destination and tolerate an older saved response', async () => {
		for (const current of [false, true]) {
			const { client, transport } = createClient();
			await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, true));
			const pending = client.readSavedChat(URI.parse('ahp-session:/saved'));
			transport.fireMessage({
				jsonrpc: '2.0', id: 2, result: {
					session: 'ahp-session:/saved', chat: 'ahp-chat:/saved', provider: 'claude', title: 'Saved', turns: [], workspace: { kind: 'none' },
					...(current ? { identity: 'read-identity', availability: { kind: 'continued', destination: 'ahp-session:/copy' } } : {}),
				}
			});
			const saved = await pending;
			assert.deepStrictEqual(saved.availability, current ? { kind: 'continued', destination: URI.parse('ahp-session:/copy') } : undefined);
		}
	});

	test('moveSession requires its capability and sends every parameter, `after` as null when absent', async () => {
		const sessions = { session: URI.parse('copilotcli:/single'), destination: URI.parse('copilotcli:/target'), after: URI.parse('ahp-chat:/anchor') };
		for (const supported of [false, true]) {
			const { client, transport } = createClient();
			await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, supported));
			transport.sentMessages.length = 0;
			if (!supported) {
				await assert.rejects(client.moveSession(sessions.session, sessions.destination, undefined), error => error instanceof AgentHostSessionMoveUnsupportedError);
				assert.deepStrictEqual(transport.sentMessages, []);
				continue;
			}
			const first = client.moveSession(sessions.session, sessions.destination, undefined);
			transport.fireMessage({ jsonrpc: '2.0', id: 2, result: { session: 'copilotcli:/target' } });
			const anchored = client.moveSession(sessions.session, sessions.destination, sessions.after);
			transport.fireMessage({ jsonrpc: '2.0', id: 3, result: { session: 'copilotcli:/target' } });
			assert.deepStrictEqual({ results: [(await first).toString(), (await anchored).toString()], sent: transport.sentMessages }, {
				results: ['copilotcli:/target', 'copilotcli:/target'],
				sent: [
					{ jsonrpc: '2.0', id: 2, method: 'vscode/moveSession', params: { session: 'copilotcli:/single', destination: 'copilotcli:/target', after: null } },
					{ jsonrpc: '2.0', id: 3, method: 'vscode/moveSession', params: { session: 'copilotcli:/single', destination: 'copilotcli:/target', after: 'ahp-chat:/anchor' } },
				],
			});
		}
	});

	test('importSession sends the VS Code extension request without a turn', async () => {
		const { client, transport } = createClient();
		const result = client.importSession(URI.parse('copilotcli:/session-1'));
		const takeOver = client.importSession(URI.parse('copilotcli:/session-2'), { takeOver: true });
		assert.deepStrictEqual(transport.sentMessages, [{
			jsonrpc: '2.0', id: 1, method: 'vscode/importSession',
			params: { session: 'copilotcli:/session-1' },
		}, {
			jsonrpc: '2.0', id: 2, method: 'vscode/importSession',
			params: { session: 'copilotcli:/session-2', takeOver: true },
		}]);
		transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
		transport.fireMessage({ jsonrpc: '2.0', id: 2, result: null });
		await Promise.all([result, takeOver]);
	});

	test('importSession resolves to the session address the host reports, if any', async () => {
		const { client, transport } = createClient();
		const responses = [
			{ session: 'ahp-session:/session-1' },
			{ session: 'other-host://tenant/opaque' },
			{},
			null,
			{ session: 42 },
		];
		const results = responses.map(() => client.importSession(URI.parse('copilotcli:/session-1')));
		responses.forEach((result, index) => transport.fireMessage({ jsonrpc: '2.0', id: index + 1, result }));
		assert.deepStrictEqual((await Promise.all(results)).map(uri => uri?.toString()), [
			'ahp-session:/session-1',
			'other-host://tenant/opaque',
			undefined,
			undefined,
			undefined,
		]);
	});

	test('importSession propagates unsupported host errors', async () => {
		const { client, transport } = createClient();
		const result = client.importSession(URI.parse('copilotcli:/session-1'));
		const error = { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found' };
		transport.fireMessage({ jsonrpc: '2.0', id: 1, error });
		await assertRemoteProtocolError(result, error);
	});

	test('deleteAutomation sends exact session identities through the supported extension', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, false, true));
		const before = transport.sentMessages.length;
		const result = client.deleteAutomation('ahp-automation:/a', true, [URI.parse('ahp-session://tenant/opaque')], 'delete-request');
		const sent = transport.sentMessages.at(-1) as JsonRpcRequest;
		transport.fireMessage({ jsonrpc: '2.0', id: sent.id, result: ['ahp-session://tenant/opaque'] });
		assert.deepStrictEqual(await result, ['ahp-session://tenant/opaque']);
		assert.deepStrictEqual({ count: transport.sentMessages.length - before, method: sent.method, params: sent.params }, {
			count: 1, method: 'vscode/deleteAutomation',
			params: { automation: 'ahp-automation:/a', deleteHistory: true, legacySessions: ['ahp-session://tenant/opaque'], requestId: 'delete-request' },
		});

		const acknowledgement = client.acknowledgeAutomationDeletion('delete-request');
		const acknowledgementSent = transport.sentMessages.at(-1) as JsonRpcRequest;
		transport.fireMessage({ jsonrpc: '2.0', id: acknowledgementSent.id, result: null });
		await acknowledgement;
		assert.deepStrictEqual({ method: acknowledgementSent.method, params: acknowledgementSent.params }, {
			method: 'vscode/acknowledgeAutomationDeletion',
			params: { requestId: 'delete-request' },
		});
	});

	test('deleteAutomation sends nothing without the history capability', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport);
		const before = transport.sentMessages.length;
		await assert.rejects(() => client.deleteAutomation('ahp-automation:/a', true));
		assert.strictEqual(transport.sentMessages.length, before);
	});

	test('sends only scoped MCP intent and confirms or rejects the host response', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, { [AgentHostSessionMcpEnablementCapability]: true });
		transport.sentMessages.length = 0;
		const session = URI.parse('vendor-session://host/opaque');
		const outcomes: boolean[] = [];
		for (const [index, enabled] of [false, true].entries()) {
			let settled = false;
			const pending = client.setSessionMcpServerEnabled!(session, 'opaque server', enabled).finally(() => { settled = true; });
			await Promise.resolve();
			outcomes.push(settled);
			transport.fireMessage({ jsonrpc: '2.0', id: index + 2, result: null });
			await pending;
			outcomes.push(settled);
		}
		const rejected = client.setSessionMcpServerEnabled!(session, 'opaque server', false);
		transport.fireMessage({ jsonrpc: '2.0', id: 4, error: { code: JsonRpcErrorCodes.InvalidRequest, message: 'Host refused' } });
		await assert.rejects(rejected, /Host refused/);
		assert.deepStrictEqual({ requests: transport.sentMessages, outcomes }, {
			requests: [false, true, false].map((enabled, index) => ({
				jsonrpc: '2.0', id: index + 2, method: SetSessionMcpServerEnabledMethod,
				params: { session: session.toString(), id: 'opaque server', enabled },
			})),
			outcomes: [false, true, false, true],
		});
	});

	test('routes typed catalog transactions and native MCP requests without replaying failures', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, { [AgentHostCatalogManagementCapability]: true });
		transport.sentMessages.length = 0;
		const session = URI.parse('other-agent://host/opaque');
		const scope = { provider: 'copilotcli', session: session.toString() };
		const handle = { hostGeneration: 'generation', ownershipToken: 'owner-token', operationId: 'operation' };
		const preparation = { kind: 'review', hostGeneration: 'generation', ownershipToken: 'owner-token', review: { operationId: 'operation', kind: 'skill', action: 'install', displayName: 'skill', source: 'catalog', target: '/skills', fileCount: 1, totalBytes: 10 } };
		const operations = [
			{ method: 'vscode/searchCustomizationMarketplace', invoke: () => client.searchCustomizationMarketplace!('copilotcli', session, { query: '', limit: 30 }), params: { ...scope, request: { query: '', limit: 30 } }, result: { kind: 'page', items: [] } },
			{ method: 'vscode/listCustomizationInstallations', invoke: () => client.listCustomizationInstallations!('copilotcli', session), params: scope, result: [] },
			{ method: 'vscode/prepareCustomizationInstallation', invoke: () => client.prepareCustomizationInstallation!('copilotcli', session, { installationId: 'receipt' }), params: { ...scope, request: { installationId: 'receipt' } }, result: preparation },
			{ method: 'vscode/applyCustomizationInstallation', invoke: () => client.applyCustomizationInstallation!('copilotcli', handle), params: { provider: 'copilotcli', request: handle }, result: null },
			{ method: 'vscode/recoverCustomizationInstallations', invoke: () => client.recoverCustomizationInstallations!('copilotcli', session), params: scope, result: [] },
			{ method: 'vscode/addMcpServerConfiguration', invoke: () => client.addMcpServerConfiguration!('copilotcli', 'docs', { type: McpServerType.REMOTE, url: 'https://example.com' }), params: { provider: 'copilotcli', name: 'docs', config: { type: 'http', url: 'https://example.com' } }, result: null },
		];
		const results: unknown[] = [];
		for (const [index, operation] of operations.entries()) {
			const pending = operation.invoke();
			transport.fireMessage({ jsonrpc: '2.0', id: index + 2, result: operation.result });
			results.push(await pending);
		}
		const failed = client.applyCustomizationInstallation!('copilotcli', handle);
		transport.fireMessage({ jsonrpc: '2.0', id: 8, error: { code: -32603, message: 'Expired operation' } });
		await assert.rejects(failed, /Expired operation/);
		assert.deepStrictEqual({ requests: transport.sentMessages, results }, {
			requests: [...operations.map((operation, index) => ({ jsonrpc: '2.0', id: index + 2, method: operation.method, params: operation.params })),
			{ jsonrpc: '2.0', id: 8, method: 'vscode/applyCustomizationInstallation', params: { provider: 'copilotcli', request: handle } }],
			results: [{ kind: 'page', items: [] }, [], preparation, undefined, [], null],
		});
	});

	test('preserves owned MCP configuration choices and submitted answers across catalog requests', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, { [AgentHostCatalogManagementCapability]: true });
		const session = URI.parse('other-agent://host/opaque');
		const preparation = {
			kind: 'configuration', hostGeneration: 'generation', ownershipToken: 'owner-token',
			operationId: 'operation', displayName: 'Docs', serverName: 'docs', target: '/remote/mcp-config.json', recommendedChoiceId: 'http',
			choices: [{
				choiceId: 'http', transport: 'http', endpointSummary: 'https://example.com', configurationFields: ['url', 'headers'],
				values: [{ key: 'region', category: 'url-variable', valueType: 'enum', required: true, isRepeated: false, enumValues: ['east', 'west'], defaultValue: 'east' }],
				secrets: [{ key: 'auth', placeholder: '${input:auth}', title: 'Authorization' }],
			}],
		};
		const requested = client.prepareCustomizationInstallation!('copilotcli', session, {
			mediaType: 'application/mcp-server+json', identifier: 'docs', displayName: 'Docs', description: '',
			installation: { kind: 'mcp', source: { kind: 'url', mediaType: 'application/mcp-server+json', url: 'https://example.com/card' } },
		});
		transport.fireMessage({ jsonrpc: '2.0', id: 2, result: preparation });
		assert.deepStrictEqual(await requested, preparation);
		const request = {
			hostGeneration: 'generation', ownershipToken: 'owner-token', operationId: 'operation',
			answers: { choiceId: 'http', inputs: [{ key: 'region', category: 'url-variable' as const, value: 'east' }], secrets: [{ placeholder: '${input:auth}', value: 'secret-value' }] },
		};
		const applied = client.applyCustomizationInstallation!('copilotcli', request);
		transport.fireMessage({ jsonrpc: '2.0', id: 3, result: { kind: 'receipt', installationId: 'receipt' } });
		assert.deepStrictEqual({ request: transport.sentMessages.at(-1), result: await applied }, {
			request: { jsonrpc: '2.0', id: 3, method: 'vscode/applyCustomizationInstallation', params: { provider: 'copilotcli', request } },
			result: { kind: 'receipt', installationId: 'receipt' },
		});
	});

	test('a connection channel takes the actions after each snapshot, apart from every other action, and subscribes again after a reconnect or relay re-authentication', async () => {
		const connections: TestProtocolTransport[] = [];
		const trust = createWorkspaceTrustServices();
		const client = disposables.add(new AgentHostProtocolClient('test.example:1234', () => {
			const transport = disposables.add(new class extends TestProtocolTransport implements IClientTransport {
				async connect(): Promise<void> { }
				override send(message: ProtocolTransportMessage): void {
					super.send(message);
					if (hasKey(message, { id: true, method: true }) && typeof message.id === 'number') {
						const result = message.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [], _meta: { 'vscode.customChannels': ['x-test'] } }
							: message.method === 'reconnect' ? { type: ReconnectResultType.Replay, actions: [], missing: [] }
								: message.method === 'subscribe' && (message.params as { channel?: string }).channel?.startsWith('x-test:') ? { snapshot: { resource: 'x-test:/c', state: { connection: connections.indexOf(this) }, fromSeq: 10 } } : {};
						queueMicrotask(() => this.fireMessage({ jsonrpc: '2.0', id: message.id, result }));
					}
				}
			}());
			connections.push(transport);
			return transport;
		}, { reconnectPolicy: { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 } },
			new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService,
			workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
		await client.connect();
		const received: unknown[] = [];
		const subscription = client.subscribeConnectionChannel('x-test:/c');
		disposables.add(subscription.onDidSnapshot(state => received.push(state)));
		disposables.add(subscription.onDidAction(action => received.push(action.type)));
		const others: string[] = [];
		disposables.add(client.onDidAction(envelope => others.push(envelope.channel)));
		const action = (serverSeq: number, type: string, channel = 'x-test:/c') => connections.at(-1)!.fireExtensionNotification({ jsonrpc: '2.0', method: 'action', params: { channel, action: { type }, serverSeq } });
		subscription.dispatch({ type: 'x-test/early' });
		action(9, 'x-test/stale');
		action(11, 'x-test/first');
		await timeout(0);
		action(12, 'x-test/live');
		action(13, 'x-test/other', 'x-test:/other');
		subscription.dispatch({ type: 'x-test/ping' });
		const reconnected = Event.toPromise(client.onDidReconnect);
		connections[0].fireClose();
		// A subscription made while the client reconnects subscribes once.
		disposables.add(client.subscribeConnectionChannel('x-test:/d'));
		await reconnected;
		await timeout(0);
		// A relay client re-authenticates on the same connection, after the host closed its channels.
		client['_onDidReconnect'].fire();
		await timeout(0);
		subscription.dispose();
		// The host can still send an action while the unsubscribe is on its way.
		action(14, 'x-test/late');
		const serverSeq = client['_serverSeq'];
		const sent = (transport: TestProtocolTransport) => transport.sentMessages.flatMap(message => {
			const params = (message as { params?: { channel?: string; action?: { type: string } } }).params;
			return hasKey(message, { method: true }) && params?.channel?.startsWith('x-test:') ? [`${message.method} ${params.action?.type ?? params.channel}`] : [];
		});
		assert.deepStrictEqual({ received, others, serverSeq, sent: connections.map(sent) }, {
			received: [{ connection: 0 }, 'x-test/first', 'x-test/live', { connection: 1 }, { connection: 1 }],
			others: [],
			serverSeq: 0,
			sent: [['subscribe x-test:/c', 'dispatchAction x-test/ping'], ['subscribe x-test:/d', 'subscribe x-test:/c', 'subscribe x-test:/c', 'subscribe x-test:/d', 'unsubscribe x-test:/c']],
		});
	});

	test('routes all nine plugin management operations over the existing AHP connection', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, { [AgentHostPluginManagementCapability]: true });
		transport.sentMessages.length = 0;
		const session = URI.parse('vendor-session://host/opaque');
		const chat = URI.parse('vendor-chat://host/peer');
		const scope = { provider: 'copilotcli', session: session.toString(), chat: chat.toString() };
		const marketplace = { name: 'test', source: 'owner/repo', isDefault: false, managed: false, available: true, autoUpdate: true };
		const operations = [
			{ method: 'vscode/installPlugin', invoke: () => client.installPlugin!('copilotcli', { source: 'sample@test' }, session, chat), params: { ...scope, source: 'sample@test' }, result: null },
			{ method: 'vscode/listPluginInstallations', invoke: () => client.listPluginInstallations!('copilotcli', session, chat), params: scope, result: [] },
			{ method: 'vscode/uninstallPlugin', invoke: () => client.uninstallPlugin!('copilotcli', { name: 'sample', marketplace: 'test' }, session, chat), params: { ...scope, name: 'sample', marketplace: 'test' }, result: null },
			{ method: 'vscode/setPluginEnabled', invoke: () => client.setPluginEnabled!('copilotcli', 'sample@test', null, 'repository', session, chat), params: { ...scope, plugin: 'sample@test', enabled: null, scope: 'repository' }, result: null },
			{ method: 'vscode/listPluginMarketplaces', invoke: () => client.listPluginMarketplaces!('copilotcli'), params: { provider: 'copilotcli' }, result: [marketplace] },
			{ method: 'vscode/addPluginMarketplace', invoke: () => client.addPluginMarketplace!('copilotcli', session, 'owner/repo', chat), params: { ...scope, source: 'owner/repo' }, result: marketplace },
			{ method: 'vscode/browsePluginMarketplace', invoke: () => client.browsePluginMarketplace!('copilotcli', session, 'test', chat), params: { ...scope, name: 'test' }, result: [{ name: 'sample', managedDesiredEnabled: true, assignment: { state: 'futureState' }, futureField: 1 }] },
			{ method: 'vscode/removePluginMarketplace', invoke: () => client.removePluginMarketplace!('copilotcli', session, 'test', true, chat), params: { ...scope, name: 'test', force: true }, result: { removed: true } },
			{ method: 'vscode/refreshPluginMarketplaces', invoke: () => client.refreshPluginMarketplaces!('copilotcli', session, 'test', chat), params: { ...scope, name: 'test' }, result: [{ name: 'test', success: true }] },
		];
		const results: unknown[] = [];
		for (const [index, operation] of operations.entries()) {
			const pending = operation.invoke();
			transport.fireMessage({ jsonrpc: '2.0', id: index + 2, result: operation.result });
			results.push(await pending);
		}
		assert.deepStrictEqual({
			requests: transport.sentMessages,
			results,
		}, {
			requests: operations.map((operation, index) => ({ jsonrpc: '2.0', id: index + 2, method: operation.method, params: operation.params })),
			// Organization information passes through; fields a newer host adds are dropped.
			results: [null, [], null, null, [marketplace], marketplace, [{ name: 'sample', managedDesiredEnabled: true, assignment: { state: 'futureState' } }], { removed: true }, [{ name: 'test', success: true }]],
		});
	});

	for (const { name, resourceUris, toClient } of agentHostConnectionKinds) {
		test(`maps catalog receipt URIs to ${name} exactly once and rejects malformed responses`, async () => {
			const transport = disposables.add(new TestProtocolTransport());
			const trust = createWorkspaceTrustServices();
			const client = disposables.add(new AgentHostProtocolClient('catalog-test', transport, { resourceUris }, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
			await connectClient(client, transport, { [AgentHostCatalogManagementCapability]: true });
			const session = URI.parse('other-agent://host/opaque');
			const receipt = { kind: 'skill', installationId: 'receipt', mediaType: 'text/markdown', name: 'skill', state: 'installed', targetUri: 'file:///skills/SKILL.md' };
			const list = client.listCustomizationInstallations!('copilotcli', session);
			transport.fireMessage({ jsonrpc: '2.0', id: 2, result: [receipt] });
			const installations = await list;
			const invalid = client.prepareCustomizationInstallation!('copilotcli', session, { installationId: 'receipt' });
			transport.fireMessage({ jsonrpc: '2.0', id: 3, result: { kind: 'review', review: {} } });
			await assert.rejects(invalid, /Invalid vscode\/prepareCustomizationInstallation response/);
			assert.deepStrictEqual(installations.map(installation => installation.kind === 'skill' ? installation.targetUri?.toString() : undefined), [toClient(URI.file('/skills/SKILL.md')).toString()]);
		});
		test(`maps plugin inventory to ${name} resources exactly once`, async () => {
			const transport = disposables.add(new TestProtocolTransport());
			const trust = createWorkspaceTrustServices();
			const client = disposables.add(new AgentHostProtocolClient('plugins-test', transport, { resourceUris }, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
			await connectClient(client, transport, { [AgentHostPluginManagementCapability]: true });
			const resource = URI.file('/plugins/sample');
			const inventory = client.listPluginInstallations!('copilotcli');
			transport.fireMessage({ jsonrpc: '2.0', id: 2, result: [{ name: 'sample', marketplace: 'test', resource: resource.toString(), enabled: false, repositoryEnabled: null }] });
			assert.deepStrictEqual((await inventory).map(plugin => ({ ...plugin, resource: plugin.resource?.toString() })), [{ name: 'sample', marketplace: 'test', resource: toClient(resource).toString(), enabled: false, repositoryEnabled: null }]);
		});
	}

	for (const capability of [undefined, false, 'true', {}]) {
		test(`keeps scoped MCP writes unavailable without a valid capability (${JSON.stringify(capability)})`, async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { [AgentHostSessionMcpEnablementCapability]: capability });
			assert.strictEqual(client.setSessionMcpServerEnabled, undefined);
		});
		test(`keeps catalog management unavailable without a valid capability (${JSON.stringify(capability)})`, async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, { [AgentHostPluginManagementCapability]: true, [AgentHostCatalogManagementCapability]: capability });
			assert.deepStrictEqual([
				client.searchCustomizationMarketplace, client.listCustomizationInstallations, client.prepareCustomizationInstallation,
				client.applyCustomizationInstallation, client.recoverCustomizationInstallations, client.addMcpServerConfiguration,
			], Array(6).fill(undefined));
		});
		test(`keeps plugin management unavailable for an absent or malformed capability (${JSON.stringify(capability)})`, async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport, capability === undefined ? undefined : { [AgentHostPluginManagementCapability]: capability });
			assert.deepStrictEqual([client.searchCustomizationMarketplace, client.prepareCustomizationInstallation, client.applyCustomizationInstallation, client.addMcpServerConfiguration], [undefined, undefined, undefined, undefined]);
			transport.sentMessages.length = 0;
			assert.deepStrictEqual({
				supported: supportsAgentHostPluginManagement(client.initializeResult.get()),
				methods: [client.installPlugin, client.listPluginInstallations, client.uninstallPlugin, client.setPluginEnabled, client.listPluginMarketplaces, client.addPluginMarketplace, client.browsePluginMarketplace, client.removePluginMarketplace, client.refreshPluginMarketplaces],
				requests: transport.sentMessages,
			}, { supported: false, methods: Array(9).fill(undefined), requests: [] });
		});
	}

	test('rejects malformed plugin management responses and propagates runtime refusal', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, { [AgentHostPluginManagementCapability]: true });
		const inventory = client.listPluginInstallations!('copilotcli');
		transport.fireMessage({ jsonrpc: '2.0', id: 2, result: [{ name: 'sample', marketplace: 'test', enabled: 'true' }] });
		await assert.rejects(inventory, /Invalid vscode\/listPluginInstallations response/);
		const marketplaces = client.listPluginMarketplaces!('copilotcli');
		transport.fireMessage({ jsonrpc: '2.0', id: 3, result: { marketplaces: [] } });
		await assert.rejects(marketplaces, /Invalid vscode\/listPluginMarketplaces response/);
		const install = client.installPlugin!('copilotcli', { source: 'sample@test' });
		transport.fireMessage({ jsonrpc: '2.0', id: 4, error: { code: JsonRpcErrorCodes.InvalidRequest, message: 'Disabled by runtime policy' } });
		await assert.rejects(install, /Disabled by runtime policy/);
	});

	test('manages Copilot extensions through advertised extension methods', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, true));
		transport.sentMessages.length = 0;

		const session = URI.parse('copilotcli:/session-1');
		const chat = URI.parse('vendor-chat://opaque.example/threads/chat-1');
		const extensionInventory = client.listAgentExtensions(session, chat);
		assert.deepStrictEqual(transport.sentMessages[0], {
			jsonrpc: '2.0',
			id: 2,
			method: 'vscode/listAgentExtensions',
			params: { session: session.toString(), chat: chat.toString() },
		});
		transport.fireMessage({
			jsonrpc: '2.0',
			id: 2,
			result: {
				mode: 'load_and_augment',
				extensions: [{
					id: 'user:preview',
					name: 'Preview',
					resource: 'file:///home/test/.copilot/extensions/preview/extension.mjs',
					source: 'user',
					status: 'running',
				}],
			},
		});

		const toggle = client.setAgentExtensionEnabled('user:preview', false, session, chat);
		assert.deepStrictEqual(transport.sentMessages[1], {
			jsonrpc: '2.0',
			id: 3,
			method: 'vscode/setAgentExtensionEnabled',
			params: { extensionId: 'user:preview', enabled: false, session: session.toString(), chat: chat.toString() },
		});
		transport.fireMessage({ jsonrpc: '2.0', id: 3, result: null });

		const inventory = await extensionInventory;
		await toggle;
		assert.deepStrictEqual({
			mode: inventory.mode,
			extensions: inventory.extensions.map(extension => ({
				id: extension.id,
				resourceScheme: extension.resource?.scheme,
				resourcePath: extension.resource?.path,
				source: extension.source,
				status: extension.status,
			})),
		}, {
			mode: 'load_and_augment',
			extensions: [{
				id: 'user:preview',
				resourceScheme: 'vscode-agent-host',
				resourcePath: '/home/test/.copilot/extensions/preview/extension.mjs',
				source: 'user',
				status: 'running',
			}],
		});
	});

	test('does not call Copilot extension methods without the advertised capability', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta());
		transport.sentMessages.length = 0;
		const session = URI.parse('copilotcli:/session-1');

		await assert.rejects(client.listAgentExtensions(), /does not support Copilot extension inventory/);
		await assert.rejects(client.setAgentExtensionEnabled('user:preview', false, session), /does not support Copilot extension management/);
		assert.strictEqual(transport.sentMessages.length, 0);
	});

	test('normalizes future Copilot extension inventory values and preserves entries with unsupported resources', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, true));
		transport.sentMessages.length = 0;

		const inventory = client.listAgentExtensions();
		transport.fireMessage({
			jsonrpc: '2.0',
			id: 2,
			result: {
				mode: 'future_mode',
				extensions: [{
					id: 'user:future',
					name: 'Future',
					resource: 'file:///home/test/.copilot/extensions/future/extension.mjs',
					source: 'user',
					status: 'paused',
				}, {
					id: 'user:preview',
					name: 'Preview',
					resource: 'https://example.test/extension.mjs',
					source: 'user',
					status: 'running',
				}, {
					id: 'user:lazy',
					name: 'Lazy',
					source: 'user',
					status: 'dormant',
				}, {
					id: 'session:preview',
					name: 'Session Preview',
					source: 'session',
					status: 'running',
				}, {
					id: 'user:malformed',
					name: '',
					source: 'user',
					status: 'running',
				}, {
					id: 'plugin:dashboard',
					name: 'Dashboard',
					source: 'plugin',
					status: 'disabled',
					pluginName: 'dashboard',
				}],
			},
		});

		const result = await inventory;
		assert.deepStrictEqual({
			mode: result.mode,
			extensions: result.extensions.map(extension => ({
				id: extension.id,
				name: extension.name,
				resourceScheme: extension.resource?.scheme,
				resourcePath: extension.resource?.path,
				source: extension.source,
				status: extension.status,
				pluginName: extension.pluginName,
			})),
		}, {
			mode: 'unknown',
			extensions: [{
				id: 'user:future',
				name: 'Future',
				resourceScheme: 'vscode-agent-host',
				resourcePath: '/home/test/.copilot/extensions/future/extension.mjs',
				source: 'user',
				status: 'unknown',
				pluginName: undefined,
			}, {
				id: 'user:preview',
				name: 'Preview',
				resourceScheme: undefined,
				resourcePath: undefined,
				source: 'user',
				status: 'running',
				pluginName: undefined,
			}, {
				id: 'user:lazy',
				name: 'Lazy',
				resourceScheme: undefined,
				resourcePath: undefined,
				source: 'user',
				status: 'dormant',
				pluginName: undefined,
			}, {
				id: 'plugin:dashboard',
				name: 'Dashboard',
				resourceScheme: undefined,
				resourcePath: undefined,
				source: 'plugin',
				status: 'disabled',
				pluginName: 'dashboard',
			}],
		});
	});

	test('rejects invalid top-level Copilot extension inventory responses', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta(true, false, false, false, false, false, false, false, true));
		transport.sentMessages.length = 0;

		const inventory = client.listAgentExtensions();
		transport.fireMessage({
			jsonrpc: '2.0',
			id: 2,
			result: {
				mode: 1,
				extensions: [],
			},
		});

		await assert.rejects(inventory, /invalid extension inventory/);
	});

	test('removeSessionArtifact sends the VS Code extension request', async () => {
		const { client, transport } = createClient();
		const session = URI.parse('copilotcli:/session-1');
		const resultPromise = client.removeSessionArtifact(session, 'artifact-1');
		assert.deepStrictEqual(transport.sentMessages[0], {
			jsonrpc: '2.0',
			id: 1,
			method: 'vscode/removeSessionArtifact',
			params: { session: session.toString(), artifactId: 'artifact-1' },
		});
		transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });
		await resultPromise;
	});

	test('removeSessionArtifact propagates unsupported host errors', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.removeSessionArtifact(URI.parse('copilotcli:/session-1'), 'artifact-1');
		const error = { code: JsonRpcErrorCodes.MethodNotFound, message: 'Method not found' };
		transport.fireMessage({ jsonrpc: '2.0', id: 1, error });
		await assertRemoteProtocolError(resultPromise, error);
	});

	test('getSessionStateFile maps the returned host resource', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport, getAgentHostExtensionInitializeResultMeta());
		transport.sentMessages.length = 0;
		const session = URI.parse('copilotcli:/session-1');
		const chat = URI.parse(buildChatUri(session, 'peer-1'));
		const resultPromise = client.getSessionStateFile(session, chat);

		assert.deepStrictEqual(transport.sentMessages[0], {
			jsonrpc: '2.0',
			id: 2,
			method: 'vscode/getAgentHostSessionStateFile',
			params: { session: session.toString(), chat: chat.toString() },
		});

		transport.fireMessage({
			jsonrpc: '2.0',
			id: 2,
			result: { resource: 'file:///state/sdk-session/events.jsonl' },
		});

		assert.strictEqual(
			(await resultPromise)?.toString(),
			'vscode-agent-host://test.example__1234/state/sdk-session/events.jsonl?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0',
		);
	});

	test('getSessionStateFile returns undefined when the host does not advertise chat targeting', async () => {
		const { client, transport } = createClient();
		await connectClient(client, transport);
		transport.sentMessages.length = 0;
		const session = URI.parse('copilotcli:/session-1');
		const result = await client.getSessionStateFile(session, URI.parse(buildChatUri(session, 'peer-1')));

		assert.deepStrictEqual({ result, sentMessages: transport.sentMessages }, { result: undefined, sentMessages: [] });
	});

	test('getSessionStateFile rejects a non-file host resource', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.getSessionStateFile(URI.parse('copilotcli:/session-1'));
		transport.fireMessage({
			jsonrpc: '2.0',
			id: 1,
			result: { resource: 'vscode-userdata:/User/settings.json' },
		});

		await assertRemoteProtocolError(resultPromise, {
			code: JsonRpcErrorCodes.InvalidParams,
			message: 'Agent Host returned a non-file session state resource: vscode-userdata:/User/settings.json',
		});
	});

	test('getSessionStateFile returns undefined when the host has no state file', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.getSessionStateFile(URI.parse('copilotcli:/session-1'));
		transport.fireMessage({
			jsonrpc: '2.0',
			id: 1,
			result: {},
		});

		assert.strictEqual(await resultPromise, undefined);
	});

	test('collectDebugLogs accepts an archive with a larger uncompressed size', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.collectDebugLogs(URI.parse('copilotcli:/session-1'), 'archive');
		const entrySize = 10 * 1024 * 1024;
		transport.fireMessage({
			jsonrpc: '2.0', id: 1,
			result: {
				kind: 'archive', resource: 'file:///tmp/agent-host-debug.zip', providerLogsIncluded: true,
				size: 1024, uncompressedSize: entrySize * 2,
				entries: [{ path: 'process.log', size: entrySize }, { path: 'events.jsonl', size: entrySize }],
			},
		});

		assert.strictEqual((await resultPromise).uncompressedSize, entrySize * 2);
	});

	test('collectDebugLogs accepts a directory larger than the previous 256 MiB limit', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.collectDebugLogs(URI.parse('copilotcli:/session-1'), 'directory');
		const entrySize = 50 * 1024 * 1024;
		const entries = Array.from({ length: 6 }, (_, index) => ({
			path: index === 0 ? 'agenthost.log' : `agenthost.${index}.log`,
			size: entrySize,
		}));
		transport.fireMessage({
			jsonrpc: '2.0', id: 1,
			result: {
				kind: 'directory', resource: 'file:///tmp/agent-host-debug-logs', providerLogsIncluded: true,
				size: entrySize * entries.length, uncompressedSize: entrySize * entries.length, entries,
			},
		});

		assert.strictEqual((await resultPromise).uncompressedSize, 300 * 1024 * 1024);
	});

	test('collectDebugLogs rejects an unsafe or inconsistent artifact manifest', async () => {
		const unsafe = createClient();
		const unsafeResult = unsafe.client.collectDebugLogs(URI.parse('copilotcli:/session-1'), 'archive');
		unsafe.transport.fireMessage({
			jsonrpc: '2.0', id: 1,
			result: { kind: 'archive', resource: 'file:///tmp/agent-host-debug.zip', providerLogsIncluded: true, size: 10, uncompressedSize: 10, entries: [{ path: '../secret', size: 10 }] },
		});

		const inconsistent = createClient();
		const inconsistentResult = inconsistent.client.collectDebugLogs(URI.parse('copilotcli:/session-1'), 'archive');
		inconsistent.transport.fireMessage({
			jsonrpc: '2.0', id: 1,
			result: { kind: 'archive', resource: 'file:///tmp/agent-host-debug.zip', providerLogsIncluded: true, size: 10, uncompressedSize: 10, entries: [{ path: 'agenthost.log', size: 9 }] },
		});

		assert.deepStrictEqual({
			unsafe: await unsafeResult.then(() => 'resolved', error => error.message),
			inconsistent: await inconsistentResult.then(() => 'resolved', error => error.message),
		}, {
			unsafe: 'Agent Host returned an invalid debug log artifact manifest entry',
			inconsistent: 'Agent Host debug log artifact manifest size does not match its declared size',
		});
	});

	test('collectDebugLogs rejects a non-file host resource', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.collectDebugLogs(URI.parse('copilotcli:/session-1'), 'archive');
		transport.fireMessage({
			jsonrpc: '2.0',
			id: 1,
			result: { kind: 'archive', resource: 'vscode-userdata:/User/settings.json', providerLogsIncluded: true, size: 10, uncompressedSize: 10, entries: [{ path: 'agenthost.log', size: 10 }] },
		});

		await assertRemoteProtocolError(resultPromise, {
			code: JsonRpcErrorCodes.InvalidParams,
			message: 'Agent Host returned a non-file debug log resource: vscode-userdata:/User/settings.json',
		});
	});

	test('responds to host liveness pings without requiring a negotiated extension', () => {
		const { transport } = createClient();
		transport.fireMessage({ jsonrpc: '2.0', id: 100, method: 'ping', params: { channel: ROOT_STATE_URI } });
		assert.deepStrictEqual(transport.sentMessages, [{ jsonrpc: '2.0', id: 100, result: null }]);
	});

	test('ping sends a JSON-RPC request and resolves on response', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.ping();

		const sent = transport.sentMessages[0] as JsonRpcRequest;
		assert.strictEqual(sent.method, 'ping');
		assert.strictEqual(sent.id, 1);

		transport.fireMessage({ jsonrpc: '2.0', id: 1, result: null });

		assert.strictEqual(await resultPromise, undefined);
	});

	test('ping rejects with ProtocolError when the connection closes', async () => {
		const { client, transport } = createClient();
		const resultPromise = client.ping();
		const rejected = assertRemoteProtocolError(resultPromise, { code: -32000, message: 'Connection closed: test.example:1234' });
		transport.fireClose();
		await rejected;
	});

	suite('client proxy', () => {
		function createProxyClient(calls: string[][], enabled = true) {
			const transport = disposables.add(new TestProtocolTransport());
			const trust = createWorkspaceTrustServices();
			const onDidChange = disposables.add(new Emitter<void>());
			const clientProxy: IAgentHostClientProxyProvider = {
				isEnabled: () => enabled,
				onDidChange: onDidChange.event,
				resolveProxy: async url => {
					calls.push(['resolveProxy', url]);
					return 'PROXY proxy.example:8080';
				},
				lookupKerberosAuthorization: async proxyUrl => {
					calls.push(['lookupKerberosAuthorization', proxyUrl]);
					if (proxyUrl.includes('failing')) {
						throw new Error('secret failure detail');
					}
					return 'Negotiate ticket';
				},
				lookupBasicAuthorization: async (proxyUrl, realm, attempt) => {
					calls.push(['lookupBasicAuthorization', proxyUrl, String(realm), String(attempt)]);
					if (proxyUrl.includes('failing')) {
						throw new Error('secret failure detail');
					}
					return proxyUrl.includes('unknown') ? undefined : { username: 'user', password: 'secret' };
				},
			};
			const client = disposables.add(new AgentHostProtocolClient('wsl-test', transport, { clientProxy }, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
			return { client, transport, onDidChange };
		}

		test('advertises the capability and serves proxy resolution and Kerberos lookups', async () => {
			const calls: string[][] = [];
			const { client, transport } = createProxyClient(calls);
			await connectClient(client, transport);
			const initialize = transport.sentMessages[0] as JsonRpcRequest;
			const results = [
				await sendRequest(transport, 51, ResolveClientProxyExtensionMethod, { url: 'https://example.com/path' }),
				await sendRequest(transport, 52, LookupClientProxyKerberosAuthorizationExtensionMethod, { proxyUrl: 'http://proxy.example:8080' }),
				await sendRequest(transport, 53, LookupClientProxyKerberosAuthorizationExtensionMethod, { proxyUrl: 'http://failing.example:8080' }),
			];
			assert.deepStrictEqual({
				advertised: (initialize.params as { _meta: Record<string, unknown> })._meta[AgentHostClientProxyCapabilityMetaKey],
				calls,
				results,
			}, {
				advertised: true,
				calls: [
					['resolveProxy', 'https://example.com/path'],
					['lookupKerberosAuthorization', 'http://proxy.example:8080'],
					['lookupKerberosAuthorization', 'http://failing.example:8080'],
				],
				results: [{ proxy: 'PROXY proxy.example:8080' }, { authorization: 'Negotiate ticket' }, 'Kerberos credential lookup failed'],
			});
		});

		test('rejects Kerberos lookups for non-HTTP proxy URLs without invoking the provider', async () => {
			const calls: string[][] = [];
			const { client, transport } = createProxyClient(calls);
			await connectClient(client, transport);
			const proxyUrls = ['socks5://proxy.example:1080', 'HTTP/proxy.example', 'http://', ''];
			const errors: unknown[] = [];
			for (const [index, proxyUrl] of proxyUrls.entries()) {
				errors.push(await sendRequest(transport, 60 + index, LookupClientProxyKerberosAuthorizationExtensionMethod, { proxyUrl }));
			}
			assert.deepStrictEqual({ calls, errors }, { calls: [], errors: Array(proxyUrls.length).fill('Unsupported proxy URL') });
		});

		test('serves Basic credential lookups and rejects unsupported proxy URLs and attempts', async () => {
			const calls: string[][] = [];
			const { client, transport } = createProxyClient(calls);
			await connectClient(client, transport);
			const results = [
				await sendRequest(transport, 70, LookupClientProxyBasicAuthorizationExtensionMethod, { proxyUrl: 'http://proxy.example:8080', realm: 'Corp', attempt: 1 }),
				await sendRequest(transport, 71, LookupClientProxyBasicAuthorizationExtensionMethod, { proxyUrl: 'http://unknown.example:8080', attempt: 2 }),
				await sendRequest(transport, 72, LookupClientProxyBasicAuthorizationExtensionMethod, { proxyUrl: 'http://failing.example:8080', attempt: 1 }),
				await sendRequest(transport, 73, LookupClientProxyBasicAuthorizationExtensionMethod, { proxyUrl: 'socks5://proxy.example:1080', attempt: 1 }),
				await sendRequest(transport, 74, LookupClientProxyBasicAuthorizationExtensionMethod, { proxyUrl: 'http://proxy.example:8080', attempt: 0 }),
				await sendRequest(transport, 75, LookupClientProxyBasicAuthorizationExtensionMethod, { proxyUrl: 'http://proxy.example:8080', attempt: 1.5 }),
			];
			assert.deepStrictEqual({ calls, results }, {
				calls: [
					['lookupBasicAuthorization', 'http://proxy.example:8080', 'Corp', '1'],
					['lookupBasicAuthorization', 'http://unknown.example:8080', 'undefined', '2'],
					['lookupBasicAuthorization', 'http://failing.example:8080', 'undefined', '1'],
				],
				results: [
					{ username: 'user', password: 'secret' },
					{},
					'Proxy credential lookup failed',
					'Unsupported proxy URL',
					'Unsupported attempt',
					'Unsupported attempt',
				],
			});
		});

		test('neither advertises nor serves proxy lookups when disabled or not supplied', async () => {
			const calls: string[][] = [];
			const disabled = createProxyClient(calls, false);
			await connectClient(disabled.client, disabled.transport);
			const ordinary = createClient();
			await connectClient(ordinary.client, ordinary.transport);
			const meta = (transport: TestProtocolTransport) => ((transport.sentMessages[0] as JsonRpcRequest).params as { _meta: Record<string, unknown> })._meta[AgentHostClientProxyCapabilityMetaKey];
			assert.deepStrictEqual({
				advertised: [meta(disabled.transport), meta(ordinary.transport)],
				errors: [
					await sendRequest(disabled.transport, 51, ResolveClientProxyExtensionMethod, { url: 'https://example.com' }),
					await sendRequest(ordinary.transport, 52, LookupClientProxyKerberosAuthorizationExtensionMethod, { proxyUrl: 'http://proxy.example:8080' }),
					await sendRequest(disabled.transport, 53, LookupClientProxyBasicAuthorizationExtensionMethod, { proxyUrl: 'http://proxy.example:8080', attempt: 1 }),
				],
				calls,
			}, {
				advertised: [undefined, undefined],
				errors: ['This client does not resolve proxies for this agent host', 'This client does not provide Kerberos credentials for this agent host', 'This client does not provide proxy credentials for this agent host'],
				calls: [],
			});
		});

		test('reports proxy changes only to hosts that confirm serving the client proxy', async () => {
			const sentChanges = (transport: TestProtocolTransport) => transport.sentMessages.filter(message => (message as JsonRpcRequest).method === ClientProxyChangedExtensionMethod).length;
			const confirmed = createProxyClient([]);
			await connectClient(confirmed.client, confirmed.transport, { [AgentHostClientProxyCapabilityMetaKey]: true });
			const unconfirmed = createProxyClient([]);
			await connectClient(unconfirmed.client, unconfirmed.transport);

			confirmed.onDidChange.fire();
			unconfirmed.onDidChange.fire();

			assert.deepStrictEqual({ confirmed: sentChanges(confirmed.transport), unconfirmed: sentChanges(unconfirmed.transport) }, { confirmed: 1, unconfirmed: 0 });
		});
	});
	suite('client forwarding', () => {
		function createForwardingClient(enabled: boolean, opened?: Promise<void>) {
			const transport = disposables.add(new TestProtocolTransport());
			const trust = createWorkspaceTrustServices();
			const onDidReceiveData = disposables.add(new Emitter<VSBuffer>());
			const events: string[] = [];
			const clientForwarding: IAgentHostClientForwardingProvider = {
				isEnabled: () => enabled,
				describe: async () => ({ gitConfig: true, gitCredentials: true, sshAgent: true, gpgAgent: false, keyboxd: false }),
				open: async socket => {
					await opened;
					return {
						onDidReceiveData: onDidReceiveData.event,
						onDidClose: Event.None,
						write: data => events.push(`write ${socket}: ${data.toString()}`),
						dispose: () => events.push(`dispose ${socket}`),
					};
				},
				gitCredential: async (operation, input) => `${operation} ${input}`,
				gpgKeys: async () => ({ ownertrust: 'dHJ1c3Q=' }),
				gitConfig: async () => ({ user: { name: 'Client User' } }),
			};
			const client = disposables.add(new AgentHostProtocolClient('dev-container-test', transport, { clientForwarding }, new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService, workspaceTrustEnablementService, trust.management, trust.request, nullAssignmentService));
			return { client, transport, onDidReceiveData, events };
		}

		const advertised = (transport: TestProtocolTransport) => ((transport.sentMessages[0] as JsonRpcRequest).params as { _meta: Record<string, unknown> })._meta[AgentHostClientForwardingCapabilityMetaKey];

		test('advertises client forwarding and connects agents for the host until the transport closes', async () => {
			const { client, transport, onDidReceiveData, events } = createForwardingClient(true);
			await connectClient(client, transport);
			const results = [
				await sendRequest(transport, 51, DescribeClientForwardingExtensionMethod, {}),
				await sendRequest(transport, 52, OpenClientForwardingExtensionMethod, { connection: 3, socket: 'ssh-agent' }),
				await sendRequest(transport, 53, ClientGitCredentialExtensionMethod, { operation: 'get', input: 'host=example.com\n' }),
				await sendRequest(transport, 54, ClientGpgKeysExtensionMethod, {}),
				await sendRequest(transport, 55, ClientGitConfigExtensionMethod, {}),
			];
			transport.fireExtensionNotification({ jsonrpc: '2.0', method: ClientForwardingDataNotification, params: { connection: 3, data: encodeBase64(VSBuffer.fromString('request')) } });
			onDidReceiveData.fire(VSBuffer.fromString('reply'));
			const sent = transport.sentMessages.filter(message => (message as JsonRpcNotification).method === ClientForwardingDataNotification).map(message => (message as JsonRpcNotification).params);
			transport.fireClose();

			assert.deepStrictEqual({ advertised: advertised(transport), results, sent, events }, {
				advertised: true,
				results: [{ gitConfig: true, gitCredentials: true, sshAgent: true, gpgAgent: false, keyboxd: false }, {}, { gitCredential: 'get host=example.com\n' }, { ownertrust: 'dHJ1c3Q=' }, { user: { name: 'Client User' } }],
				sent: [{ connection: 3, data: encodeBase64(VSBuffer.fromString('reply')) }],
				events: ['write ssh-agent: request', 'dispose ssh-agent'],
			});
		});

		test('closes a connection that opens only after the transport closed', async () => {
			const opened = new DeferredPromise<void>();
			const { client, transport, onDidReceiveData, events } = createForwardingClient(true, opened.p);
			await connectClient(client, transport);
			transport.fireExtensionRequest(51, OpenClientForwardingExtensionMethod, { connection: 3, socket: 'ssh-agent' });
			await timeout(0);
			transport.fireClose();
			opened.complete();
			await timeout(0);
			onDidReceiveData.fire(VSBuffer.fromString('reply'));
			const sent = transport.sentMessages.filter(message => (message as JsonRpcNotification).method === ClientForwardingDataNotification);

			assert.deepStrictEqual({ sent, events }, { sent: [], events: ['dispose ssh-agent'] });
		});

		test('neither advertises nor serves client forwarding when disabled', async () => {
			const { client, transport, events } = createForwardingClient(false);
			await connectClient(client, transport);
			assert.deepStrictEqual({
				advertised: advertised(transport),
				errors: [
					await sendRequest(transport, 51, OpenClientForwardingExtensionMethod, { connection: 3, socket: 'ssh-agent' }),
					await sendRequest(transport, 52, ClientGitCredentialExtensionMethod, { operation: 'get', input: 'host=example.com\n' }),
				],
				events,
			}, {
				advertised: undefined,
				errors: ['This client does not forward its agents to this agent host', 'This client does not forward its Git credentials to this agent host'],
				events: [],
			});
		});
	});
	suite('reverse MCP authentication', () => {
		const request = {
			serverName: 'Docs',
			auth: {
				reason: McpAuthRequiredReason.Required,
				resource: {
					resource: 'https://docs.example/mcp',
					authorization_servers: ['https://issuer.example'],
					scopes_supported: ['read', 'write'],
				},
				oauthClient: { clientId: 'docs-client' },
				requiredScopes: ['read'],
			},
		};

		test('routes the challenge to the registered handler and returns its result', async () => {
			const requests: IAgentHostMcpAuthenticationRequest[] = [];
			const responses: ProtocolTransportMessage[] = [];
			for (const authenticated of [true, false]) {
				const { client, transport } = createClient();
				disposables.add(client.registerMcpAuthenticationHandler(async challenge => {
					requests.push(challenge);
					return authenticated;
				}));
				transport.fireExtensionRequest(51, RequestAgentHostMcpAuthenticationExtensionMethod, request);
				await timeout(0);
				responses.push(...transport.sentMessages);
			}
			assert.deepStrictEqual({ requests, responses }, {
				requests: [request, request],
				responses: [
					{ jsonrpc: '2.0', id: 51, result: { authenticated: true } },
					{ jsonrpc: '2.0', id: 51, result: { authenticated: false } },
				],
			});
		});

		test('returns false without a handler or after disposing the registration', async () => {
			const { client, transport } = createClient();
			transport.fireExtensionRequest(51, RequestAgentHostMcpAuthenticationExtensionMethod, request);
			await timeout(0);
			const registration = disposables.add(client.registerMcpAuthenticationHandler(async () => true));
			registration.dispose();
			transport.fireExtensionRequest(52, RequestAgentHostMcpAuthenticationExtensionMethod, request);
			await timeout(0);
			assert.deepStrictEqual(transport.sentMessages, [
				{ jsonrpc: '2.0', id: 51, result: { authenticated: false } },
				{ jsonrpc: '2.0', id: 52, result: { authenticated: false } },
			]);
		});

		test('logs handler errors and returns false', async () => {
			const errors: string[] = [];
			const logService = new class extends NullLogService {
				override error(message: string): void {
					errors.push(message);
				}
			}();
			const { client, transport } = createClient(undefined, undefined, undefined, logService);
			disposables.add(client.registerMcpAuthenticationHandler(async () => {
				throw new Error('Authentication failed');
			}));
			transport.fireExtensionRequest(51, RequestAgentHostMcpAuthenticationExtensionMethod, request);
			await timeout(0);
			assert.deepStrictEqual({ errors, responses: transport.sentMessages }, {
				errors: ['[AgentHostProtocolClient] Failed to silently authenticate MCP server'],
				responses: [{ jsonrpc: '2.0', id: 51, result: { authenticated: false } }],
			});
		});

		test('rejects invalid parameters before invoking the handler', async () => {
			const { client, transport } = createClient();
			let calls = 0;
			disposables.add(client.registerMcpAuthenticationHandler(async () => {
				calls++;
				return true;
			}));
			const invalidRequests = [
				{},
				{ ...request, serverName: 1 },
				{ ...request, auth: null },
				{ ...request, auth: { ...request.auth, reason: 'invalid' } },
				{ ...request, auth: { ...request.auth, resource: { resource: 1 } } },
				{ ...request, auth: { ...request.auth, requiredScopes: [1] } },
				{ ...request, auth: { ...request.auth, oauthClient: { clientId: 1 } } },
			];
			for (const params of invalidRequests) {
				transport.fireExtensionRequest(51, RequestAgentHostMcpAuthenticationExtensionMethod, params);
			}
			await timeout(0);
			assert.deepStrictEqual({
				calls,
				responses: transport.sentMessages.map(message => {
					assert.ok(hasKey(message, { error: true, id: true }));
					return { id: message.id, code: message.error.code };
				}),
			}, {
				calls: 0,
				responses: invalidRequests.map(() => ({ id: 51, code: -32000 })),
			});
		});
	});

	suite('reverse workspace trust', () => {

		test('uses the standard workspace trust request', async () => {
			const workspaceTrust = createWorkspaceTrustServices({ requestResult: false });
			const { transport } = createClientForIdentity(
				LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				workspaceTrust,
			);
			const workspace = URI.file('/workspace/project');

			transport.fireExtensionRequest(51, RequestAgentHostWorkspaceTrustExtensionMethod, {
				workspace: workspace.toString(),
			});
			await timeout(0);

			assert.deepStrictEqual({
				requests: workspaceTrust.requests.map(uri => uri.toString()),
				response: transport.sentMessages.pop(),
			}, {
				requests: [workspace.toString()],
				response: {
					jsonrpc: '2.0',
					id: 51,
					result: { trusted: false },
				},
			});
		});

		test('inherits trust for a validated managed worktree', async () => {
			const parent = URI.file('/workspace/project');
			const worktree = URI.file('/workspace/project.worktrees/feature');
			const workspaceTrust = createWorkspaceTrustServices({ trusted: [parent] });
			const { transport } = createClientForIdentity(
				LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				workspaceTrust,
			);

			transport.fireExtensionRequest(52, RequestAgentHostWorkspaceTrustExtensionMethod, {
				workspace: worktree.toString(),
				trustedParent: parent.toString(),
			});
			await timeout(0);

			assert.deepStrictEqual({
				requests: workspaceTrust.requests,
				grants: workspaceTrust.grants.map(uri => uri.toString()),
				response: transport.sentMessages.pop(),
			}, {
				requests: [],
				grants: [worktree.toString()],
				response: {
					jsonrpc: '2.0',
					id: 52,
					result: { trusted: true },
				},
			});
		});

		test('rejects invalid workspace trust resources', async () => {
			const workspaceTrust = createWorkspaceTrustServices({ trusted: [URI.file('/workspace/project')] });
			const { transport } = createClientForIdentity(
				LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				workspaceTrust,
			);

			transport.fireExtensionRequest(53, RequestAgentHostWorkspaceTrustExtensionMethod, {
				workspace: 'https://example.com/project',
			});
			transport.fireExtensionRequest(54, RequestAgentHostWorkspaceTrustExtensionMethod, {
				workspace: URI.file('/workspace/unrelated').toString(),
				trustedParent: URI.file('/workspace/project').toString(),
			});
			await timeout(0);

			assert.deepStrictEqual({
				requests: workspaceTrust.requests,
				grants: workspaceTrust.grants,
				responses: transport.sentMessages.splice(-2),
			}, {
				requests: [],
				grants: [],
				responses: [{
					jsonrpc: '2.0',
					id: 53,
					error: {
						code: -32000,
						message: 'Workspace must be an absolute file URI',
					},
				}, {
					jsonrpc: '2.0',
					id: 54,
					error: {
						code: -32000,
						message: 'Workspace is not a managed worktree under the trusted parent',
					},
				}],
			});
		});
	});

	suite('reverse permission gating', () => {

		test('remote local address does not receive trusted local access', async () => {
			const permissionService = createResourceServiceStub({
				granted: identity => identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
			});
			const { client, transport } = createClientForIdentity('local', undefined, permissionService);
			const uri = URI.file('/etc/passwd').toString();

			transport.fireMessage({ jsonrpc: '2.0', id: 41, method: 'resourceRead', params: { channel: 'ahp-root://', uri } });
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual({
				address: client.address,
				response: transport.sentMessages.pop(),
			}, {
				address: 'local',
				response: {
					jsonrpc: '2.0',
					id: 41,
					error: {
						code: AhpErrorCodes.PermissionDenied,
						message: `Access to ${uri} is not granted.`,
						data: { request: { channel: ROOT_STATE_URI, uri, read: true } },
					},
				},
			});
		});

		test('trusted local identity retains local resource access', async () => {
			const permissionService = createResourceServiceStub({
				granted: identity => identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
				readBytes: VSBuffer.fromString('trusted'),
			});
			const { client, transport } = createClientForIdentity(LOCAL_AGENT_HOST_RESOURCE_IDENTITY, undefined, permissionService);
			const uri = URI.file('/etc/passwd').toString();

			transport.fireMessage({ jsonrpc: '2.0', id: 40, method: 'resourceRead', params: { channel: 'ahp-root://', uri } });
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual({
				address: client.address,
				response: transport.sentMessages.pop(),
			}, {
				address: 'local',
				response: {
					jsonrpc: '2.0',
					id: 40,
					result: { data: 'dHJ1c3RlZA==', encoding: ContentEncoding.Base64 },
				},
			});
		});

		test('resourceRead is denied with PermissionDeniedErrorData when not granted', async () => {
			const { transport } = createClient(undefined, createPermissionService(false));
			const uri = URI.file('/etc/passwd').toString();

			transport.fireMessage({ jsonrpc: '2.0', id: 42, method: 'resourceRead', params: { channel: 'ahp-root://', uri } });
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual(transport.sentMessages.pop(), {
				jsonrpc: '2.0',
				id: 42,
				error: {
					code: AhpErrorCodes.PermissionDenied,
					message: `Access to ${uri} is not granted.`,
					data: { request: { channel: ROOT_STATE_URI, uri, read: true } },
				},
			});
		});

		test('resourceWrite is denied with PermissionDeniedErrorData when not granted', async () => {
			const { transport } = createClient(undefined, createPermissionService(false));
			const uri = URI.file('/etc/passwd').toString();

			transport.fireMessage({ jsonrpc: '2.0', id: 7, method: 'resourceWrite', params: { channel: 'ahp-root://', uri, data: 'aGVsbG8=', encoding: ContentEncoding.Base64 } });
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual(transport.sentMessages.pop(), {
				jsonrpc: '2.0',
				id: 7,
				error: {
					code: AhpErrorCodes.PermissionDenied,
					message: `Access to ${uri} is not granted.`,
					data: { request: { channel: ROOT_STATE_URI, uri, write: true } },
				},
			});
		});

		test('resourceList is denied with PermissionDeniedErrorData when not granted', async () => {
			const { transport } = createClient(undefined, createPermissionService(false));
			const uri = URI.file('/etc').toString();

			transport.fireMessage({ jsonrpc: '2.0', id: 5, method: 'resourceList', params: { channel: 'ahp-root://', uri } });
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual(transport.sentMessages.pop(), {
				jsonrpc: '2.0',
				id: 5,
				error: {
					code: AhpErrorCodes.PermissionDenied,
					message: `Access to ${uri} is not granted.`,
					data: { request: { channel: ROOT_STATE_URI, uri, read: true } },
				},
			});
		});

		test('resourceDelete is denied with PermissionDeniedErrorData when not granted', async () => {
			const { transport } = createClient(undefined, createPermissionService(false));
			const uri = URI.file('/etc/passwd').toString();

			transport.fireMessage({ jsonrpc: '2.0', id: 8, method: 'resourceDelete', params: { channel: 'ahp-root://', uri } });
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual(transport.sentMessages.pop(), {
				jsonrpc: '2.0',
				id: 8,
				error: {
					code: AhpErrorCodes.PermissionDenied,
					message: `Access to ${uri} is not granted.`,
					data: { request: { channel: ROOT_STATE_URI, uri, write: true } },
				},
			});
		});

		test('resourceMove is denied when destination lacks write access', async () => {
			const sourceUri = URI.file('/grant/foo').toString();
			const destUri = URI.file('/no-grant/bar').toString();
			const stub = createResourceServiceStub({
				granted: (_addr, uri) => uri.toString() === sourceUri,
			});
			const { transport } = createClient(undefined, stub);

			transport.fireMessage({ jsonrpc: '2.0', id: 9, method: 'resourceMove', params: { channel: 'ahp-root://', source: sourceUri, destination: destUri } });
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual(transport.sentMessages.pop(), {
				jsonrpc: '2.0',
				id: 9,
				error: {
					code: AhpErrorCodes.PermissionDenied,
					message: `Access to ${destUri} is not granted.`,
					data: { request: { channel: ROOT_STATE_URI, uri: destUri, write: true } },
				},
			});
		});

		test('reverse resourceRequest delegates to permission service and replies with empty result', async () => {
			let lastRequest: { address: AgentHostResourceIdentity; params: { uri: string; read?: boolean; write?: boolean } } | undefined;
			const stub = createResourceServiceStub({
				granted: () => false,
				onRequest: async (address, params) => { lastRequest = { address, params }; },
			});
			const { transport } = createClient(undefined, stub);

			const uri = URI.file('/etc/foo').toString();
			transport.fireMessage({ jsonrpc: '2.0', id: 11, method: 'resourceRequest', params: { channel: 'ahp-root://', uri, read: true } });

			// Allow the awaited request promise to resolve.
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual(lastRequest, { address: 'test.example:1234', params: { channel: 'ahp-root://', uri, read: true } });
			assert.deepStrictEqual(transport.sentMessages.pop(), { jsonrpc: '2.0', id: 11, result: {} });
		});

		test('reverse resourceRequest replies with PermissionDenied on cancellation', async () => {
			const stub = createResourceServiceStub({
				granted: () => false,
				onRequest: async () => { throw new CancellationError(); },
			});
			const { transport } = createClient(undefined, stub);

			const uri = URI.file('/etc/foo').toString();
			transport.fireMessage({ jsonrpc: '2.0', id: 12, method: 'resourceRequest', params: { channel: 'ahp-root://', uri, read: true } });

			await new Promise(resolve => setTimeout(resolve, 0));

			assert.deepStrictEqual(transport.sentMessages.pop(), {
				jsonrpc: '2.0',
				id: 12,
				error: {
					code: AhpErrorCodes.PermissionDenied,
					message: 'Access to the requested resource is not granted.',
					data: undefined,
				},
			});
		});
	});

	suite('implicit grants for outgoing actions', () => {

		function createCapturingPermissionService(): { service: IAgentHostResourceService; calls: { address: AgentHostResourceIdentity; uri: URI }[] } {
			const calls: { address: AgentHostResourceIdentity; uri: URI }[] = [];
			const service = createResourceServiceStub({
				onGrantImplicitRead: (address, uri) => calls.push({ address, uri }),
			});
			return { service, calls };
		}

		test('SessionActiveClientSet dispatches implicit reads for each customization', () => {
			const { service, calls } = createCapturingPermissionService();
			const { client } = createClient(undefined, service);
			const sessionUri = URI.parse('ahp-session:/test');

			client.dispatch(sessionUri.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'c1',
					tools: [],
					customizations: [
						{ type: CustomizationType.Plugin, id: customizationId('file:///plugins/foo'), uri: 'file:///plugins/foo', name: 'Foo', },
						{ type: CustomizationType.Plugin, id: customizationId('file:///other/bar'), uri: 'file:///other/bar', name: 'Bar', },
					]
				},
			});

			assert.deepStrictEqual(
				calls.map(c => ({ address: c.address, uri: c.uri.toString() })),
				[
					{ address: 'test.example:1234', uri: 'file:///plugins/foo' },
					{ address: 'test.example:1234', uri: 'file:///other/bar' },
				],
			);
		});

		test('automation create and update dispatch implicit reads for customizations', () => {
			const { service, calls } = createCapturingPermissionService();
			const { client } = createClient(undefined, service);

			client.dispatch(AUTOMATION_CATALOG_URI, {
				type: ActionType.AutomationCreateRequested,
				resource: 'ahp-automation:/test',
				definition: {
					title: 'Review issues',
					message: { text: 'Review issues', origin: { kind: MessageKind.Automation } },
					session: {
						customizations: [
							{ type: CustomizationType.Plugin, id: customizationId('file:///plugins/create'), uri: 'file:///plugins/create', name: 'Create' },
						],
					},
					enabled: true,
					triggers: [],
				},
			});
			client.dispatch(AUTOMATION_CATALOG_URI, {
				type: ActionType.AutomationUpdateRequested,
				resource: 'ahp-automation:/test',
				changes: {
					session: {
						customizations: [
							{ type: CustomizationType.Plugin, id: customizationId('file:///plugins/update'), uri: 'file:///plugins/update', name: 'Update' },
						],
					},
				},
			});

			assert.deepStrictEqual(
				calls.map(call => call.uri.toString()),
				['file:///plugins/create', 'file:///plugins/update'],
			);
		});

		test('ChatTurnStarted grants attachment access before reverse resourceRead', async () => {
			const granted = new Set<string>();
			const attachmentUri = URI.file('/attachments/example.txt');
			const service = createResourceServiceStub({
				granted: (_address, uri, mode) => mode === AgentHostPermissionMode.Read && granted.has(uri.toString()),
				onGrantImplicitRead: (_address, uri) => granted.add(uri.toString()),
				readBytes: VSBuffer.fromString('attachment'),
			});
			const { client, transport } = createClient(undefined, service);
			const action: ChatTurnStartedAction = {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2026-07-23T00:00:00.000Z',
				message: {
					text: 'Review this file',
					origin: { kind: MessageKind.User },
					attachments: [{
						type: MessageAttachmentKind.Resource,
						uri: attachmentUri.toString(),
						label: 'example.txt',
					}],
				},
			};

			client.dispatch('copilot-chat:/test', action);
			transport.fireMessage({
				jsonrpc: '2.0',
				id: 42,
				method: 'resourceRead',
				params: { channel: ROOT_STATE_URI, uri: attachmentUri.toString() },
			});
			await flushMicrotasks();

			assert.deepStrictEqual(transport.sentMessages.at(-1), {
				jsonrpc: '2.0',
				id: 42,
				result: { data: 'YXR0YWNobWVudA==', encoding: ContentEncoding.Base64 },
			});
		});

		test('ChatPendingMessageSet grants resource attachments only', () => {
			const { service, calls } = createCapturingPermissionService();
			const { client } = createClient(undefined, service);

			client.dispatch('copilot-chat:/test', {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Queued,
				id: 'queued-1',
				message: {
					text: 'Review these attachments',
					origin: { kind: MessageKind.User },
					attachments: [
						{ type: MessageAttachmentKind.Resource, uri: 'file:///attachments/queued.txt', label: 'queued.txt' },
						{ type: MessageAttachmentKind.EmbeddedResource, data: '', contentType: 'text/plain', label: 'inline.txt' },
					],
				},
			});

			assert.deepStrictEqual(calls.map(call => call.uri.toString()), ['file:///attachments/queued.txt']);
		});

		test('multiple customizations in the same directory receive individual grants', () => {
			const { service, calls } = createCapturingPermissionService();
			const { client } = createClient(undefined, service);
			const sessionUri = URI.parse('ahp-session:/test');

			client.dispatch(sessionUri.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'c1',
					tools: [],
					customizations: [
						{ type: CustomizationType.Plugin, id: customizationId('file:///plugins/foo'), uri: 'file:///plugins/foo', name: 'Foo', },
						{ type: CustomizationType.Plugin, id: customizationId('file:///plugins/bar'), uri: 'file:///plugins/bar', name: 'Bar', },
					]
				},
			});

			assert.deepStrictEqual(
				calls.map(c => c.uri.toString()),
				['file:///plugins/foo', 'file:///plugins/bar'],
			);
		});

		test('repeat dispatch dedupes per URI', () => {
			const { service, calls } = createCapturingPermissionService();
			const { client } = createClient(undefined, service);
			const sessionUri = URI.parse('ahp-session:/test');

			const action: SessionActiveClientSetAction = {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId: 'c1',
					tools: [],
					customizations: [
						{ type: CustomizationType.Plugin, id: customizationId('file:///plugins/foo'), uri: 'file:///plugins/foo', name: 'Foo', },
					]
				},
			};

			client.dispatch(sessionUri.toString(), action);
			client.dispatch(sessionUri.toString(), action);

			assert.strictEqual(calls.length, 1);
		});

		test('session and automation publications retain each synced bundle once until close without adding grants', () => {
			const { service, calls } = createCapturingPermissionService();
			const retained: string[] = [];
			const released: string[] = [];
			service.retainSyncedCustomization = uri => {
				retained.push(uri.path);
				return toDisposable(() => released.push(uri.path));
			};
			const { client, transport } = createClient(undefined, service);
			const session = URI.parse('ahp-session:/test');
			const set: SessionActiveClientSetAction = {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: client.clientId, tools: [], customizations: [syncedBundle('active')] },
			};
			client.dispatch(session.toString(), set);
			client.dispatch(session.toString(), set);
			client.dispatch(session.toString(), { type: ActionType.SessionActiveClientRemoved, clientId: client.clientId });
			client.dispatch(AUTOMATION_CATALOG_URI, {
				type: ActionType.AutomationCreateRequested,
				resource: 'ahp-automation:/example',
				definition: {
					title: 'Example',
					message: { text: 'Run', origin: { kind: MessageKind.Automation } },
					session: { customizations: [syncedBundle('create')] },
					enabled: true,
					triggers: [],
				},
			});
			client.dispatch(AUTOMATION_CATALOG_URI, {
				type: ActionType.AutomationUpdateRequested,
				resource: 'ahp-automation:/example',
				changes: { session: { customizations: [syncedBundle('update')] } },
			});
			client.retainManagementCustomizations([syncedBundle('management')]);

			const beforeClose = [...released];
			transport.fireClose();
			assert.deepStrictEqual({ retained, beforeClose, released, grants: calls.map(c => c.uri.path) }, {
				retained: ['/active', '/create', '/update', '/management'],
				beforeClose: [],
				released: ['/active', '/create', '/update', '/management'],
				grants: ['/active'],
			});
		});

		test('connection close disposes implicit read grants', async () => {
			const didGrant = new DeferredPromise<void>();
			const revoked: string[] = [];
			const service = createResourceServiceStub({
				onGrantImplicitRead: () => didGrant.complete(),
				onRevokeImplicitRead: (_address, uri) => revoked.push(uri.toString()),
			});
			const { client, transport } = createClient(undefined, service);

			client.dispatch('copilot-chat:/test', {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Queued,
				id: 'queued-1',
				message: {
					text: 'Review this attachment',
					origin: { kind: MessageKind.User },
					attachments: [
						{ type: MessageAttachmentKind.Resource, uri: 'file:///attachments/queued.txt', label: 'queued.txt' },
					],
				},
			});
			await didGrant.p;
			transport.fireClose();

			assert.deepStrictEqual(revoked, ['file:///attachments/queued.txt']);
		});

		test('active client removal does not crash', () => {
			const { service, calls } = createCapturingPermissionService();
			const { client } = createClient(undefined, service);
			const sessionUri = URI.parse('ahp-session:/test');

			client.dispatch(sessionUri.toString(), {
				type: ActionType.SessionActiveClientRemoved,
				clientId: 'c1',
			});

			assert.strictEqual(calls.length, 0);
		});

		test('createSession with active-client customizations grants implicit reads', async () => {
			const { service, calls } = createCapturingPermissionService();
			const { client, transport } = createClient(undefined, service);

			void client.createSession({
				provider: 'copilot',
				activeClient: {
					clientId: 'c1',
					tools: [],
					customizations: [
						{ type: CustomizationType.Plugin, id: customizationId('file:///plugins/foo'), uri: 'file:///plugins/foo', name: 'Foo', },
					],
				},
			});

			// Resolve the in-flight createSession request for cleanup.
			const sent = transport.sentMessages.find(
				(m): m is JsonRpcRequest => 'method' in m && m.method === 'createSession');
			assert.ok(sent);
			transport.fireMessage({ jsonrpc: '2.0', id: sent.id, result: null });

			assert.deepStrictEqual(
				calls.map(c => c.uri.toString()),
				['file:///plugins/foo'],
			);
		});
	});

	suite('ordinary working-directory dispatch', () => {

		function workingDirectorySetAction(directory: string) {
			return { type: ActionType.SessionWorkingDirectorySet as const, directory };
		}

		/** Connect `client`, subscribe to `sessionUri`, and answer the `subscribe` request with an empty session snapshot. */
		async function subscribeToSession(client: AgentHostProtocolClient, transport: TestProtocolTransport, sessionUri: URI): Promise<void> {
			client.getSubscription(StateComponents.Session, sessionUri, 'test');
			let subscribeReq: JsonRpcRequest | undefined;
			while (!subscribeReq) {
				subscribeReq = transport.sentMessages.find(
					(m): m is JsonRpcRequest => hasKey(m, { method: true, id: true }) && (m as JsonRpcRequest).method === 'subscribe',
				);
				if (!subscribeReq) {
					await Promise.resolve();
				}
			}
			transport.fireMessage({
				jsonrpc: '2.0', id: subscribeReq.id,
				result: { snapshot: { resource: sessionUri.toString(), state: { turns: [] }, fromSeq: 5 } },
			});
			await flushMicrotasks();
		}

		function findLastDispatchAction(transport: TestProtocolTransport): JsonRpcNotification {
			const match = [...transport.sentMessages].reverse().find(
				(m): m is JsonRpcNotification => hasKey(m, { method: true }) && (m as JsonRpcNotification).method === 'dispatchAction' && !('id' in m),
			);
			assert.ok(match, 'expected a dispatchAction notification to have been sent');
			return match;
		}

		test('optimistically applies and confirms an accepted action', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const sessionUri = URI.parse('copilot:/test-session');
			const sub = client.getSubscription<{ workingDirectories?: readonly string[] }>(StateComponents.Session, sessionUri, 'test');
			await subscribeToSession(client, transport, sessionUri);

			client.dispatch(sessionUri.toString(), workingDirectorySetAction('file:///ws2'));
			const sent = findLastDispatchAction(transport);
			const { clientSeq, action } = sent.params as { clientSeq: number; action: ReturnType<typeof workingDirectorySetAction> };
			assert.deepStrictEqual((sub.object.value as { workingDirectories?: readonly string[] }).workingDirectories, ['file:///ws2']);
			assert.strictEqual(sub.object.verifiedValue?.workingDirectories, undefined);

			transport.fireMessage({
				jsonrpc: '2.0',
				method: 'action',
				params: { channel: sessionUri.toString(), action, serverSeq: 6, origin: { clientId: client.clientId, clientSeq } },
			});

			assert.deepStrictEqual(sub.object.verifiedValue?.workingDirectories, ['file:///ws2']);
			assert.strictEqual(sub.object.value, sub.object.verifiedValue);
			sub.dispose();
		});

		test('rolls optimistic state back when the server rejects an action', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const sessionUri = URI.parse('copilot:/test-session');
			const sub = client.getSubscription<{ workingDirectories?: readonly string[] }>(StateComponents.Session, sessionUri, 'test');
			await subscribeToSession(client, transport, sessionUri);

			client.dispatch(sessionUri.toString(), workingDirectorySetAction('file:///ws2'));
			const sent = findLastDispatchAction(transport);
			const { clientSeq, action } = sent.params as { clientSeq: number; action: ReturnType<typeof workingDirectorySetAction> };
			assert.deepStrictEqual((sub.object.value as { workingDirectories?: readonly string[] }).workingDirectories, ['file:///ws2']);

			transport.fireMessage({
				jsonrpc: '2.0',
				method: 'action',
				params: { channel: sessionUri.toString(), action, serverSeq: 6, origin: { clientId: client.clientId, clientSeq }, rejectionReason: 'denied' },
			});

			assert.strictEqual(sub.object.verifiedValue?.workingDirectories, undefined);
			assert.strictEqual((sub.object.value as { workingDirectories?: readonly string[] }).workingDirectories, undefined);
			sub.dispose();
		});
	});

	suite('permission feedback dispatch', () => {

		test('sends Assisted permissions feedback to the host without applying it to client state', async () => {
			const { client, transport } = createClient();
			await connectClient(client, transport);
			const chat = 'copilot:/test-session/chat';
			const subscription = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, URI.parse(chat), 'test'));
			await flushMicrotasks();
			const subscribeRequest = transport.sentMessages.findLast((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === 'subscribe');
			assert.ok(subscribeRequest);
			transport.fireMessage({
				jsonrpc: '2.0', id: subscribeRequest.id,
				result: {
					snapshot: {
						resource: chat, fromSeq: 0,
						state: {
							...createChatState({ resource: chat, title: 'Chat', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() }),
							activeTurn: {
								id: 'turn-1', startedAt: new Date(0).toISOString(), message: { text: 'Push the branch', origin: { kind: MessageKind.User } },
								responseParts: [{
									kind: ResponsePartKind.ToolCall,
									toolCall: { status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc-push', toolName: 'shell', displayName: 'Shell', invocationMessage: 'Run git push', confirmationTitle: 'Allow git push?' },
								}],
								usage: undefined,
							},
						},
					},
				},
			});
			await flushMicrotasks();

			client.dispatch(chat, {
				type: ActionType.ChatToolCallConfirmed, turnId: 'turn-1', toolCallId: 'tc-push', approved: true, confirmed: ToolCallConfirmationReason.UserAction,
				_meta: toAgentPermissionResponseMeta({ decisionSource: 'human_response', userFeedback: 'Pushes to feature branches are fine.' }),
			});
			const dispatch = transport.sentMessages.findLast((message): message is JsonRpcNotification => hasKey(message, { method: true }) && message.method === 'dispatchAction');
			assert.ok(dispatch);
			const state = subscription.object.value;
			assert.ok(state && !(state instanceof Error));
			const part = state.activeTurn?.responseParts[0];
			assert.deepStrictEqual({
				sent: (dispatch.params as { action: { _meta?: Record<string, unknown> } }).action._meta,
				optimistic: part?.kind === ResponsePartKind.ToolCall ? { status: part.toolCall.status, _meta: part.toolCall._meta } : undefined,
			}, {
				sent: toAgentPermissionResponseMeta({ decisionSource: 'human_response', userFeedback: 'Pushes to feature branches are fine.' }),
				optimistic: { status: ToolCallStatus.Running, _meta: toAgentPermissionResponseMeta({ decisionSource: 'human_response' }) },
			});
		});
	});

	suite('soft reconnect (transport factory)', () => {

		async function createExpiringRelayClient(connectionKind: AgentHostClientConnectionKind) {
			const transport = disposables.add(new TestProtocolTransport(connectionKind));
			const workspaceTrust = createWorkspaceTrustServices();
			const client = disposables.add(new AgentHostProtocolClient(
				'relay.example', transport,
				{ resolveInitialAuthentication: async () => ({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.initial' }) },
				new NullLogService(), createPermissionService(), new TestConfigurationService(), NullTelemetryService,
				workspaceTrustEnablementService, workspaceTrust.management, workspaceTrust.request,
				nullAssignmentService,
			));
			const root = { snapshot: { resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [] } } };
			const connecting = client.connect();
			const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [root.snapshot] },
			});
			const authentication = await waitForRequestAtWithin(transport, 'authenticate', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
			const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: root });
			await connecting;
			return { client, transport, root };
		}

		for (const connectionKind of [AgentHostClientConnectionKind.WebPubSub, AgentHostClientConnectionKind.MissionControl]) {
			test(`${connectionKind} restores open sessions, chats and filesystem watches despite duplicate expiry during restoration`, async () => {
				const { client, transport, root } = await createExpiringRelayClient(connectionKind);
				const sessionUri = URI.parse('other-agent://tenant/conversations/opaque-session');
				const chatUri = URI.parse('other-chat://tenant/opaque-thread');
				const sessionState = createSessionState({
					resource: sessionUri.toString(), provider: 'other-agent', title: 'Before expiry', status: SessionStatus.Idle,
					createdAt: '2026-10-02T00:00:00.000Z', modifiedAt: '2026-10-02T00:00:00.000Z',
				});
				const chatState = createChatState({
					resource: chatUri.toString(), title: 'Before expiry', status: SessionStatus.Idle, modifiedAt: '2026-10-02T00:00:00.000Z',
				});
				const snapshots = [
					{ resource: sessionUri.toString(), state: sessionState },
					{ resource: chatUri.toString(), state: chatState },
				];
				const session = disposables.add(client.getSubscription<SessionState>(StateComponents.Session, sessionUri, 'test'));
				const chat = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, chatUri, 'test'));
				for (const [index, snapshot] of snapshots.entries()) {
					const subscribe = await waitForRequestAtWithin(transport, 'subscribe', index + 1);
					transport.fireMessage({
						jsonrpc: '2.0', id: subscribe.id,
						result: { snapshot: { ...snapshot, fromSeq: 2 } },
					});
				}
				const provider = disposables.add(new AgentHostFileSystemProvider());
				disposables.add(provider.registerAuthority('relay', client));
				disposables.add(provider.watch(toAgentHostUri(URI.file('/workspace'), 'relay'), { recursive: true, excludes: [] }));
				const watch = await waitForRequestAtWithin(transport, 'createResourceWatch', 0);
				transport.fireMessage({ jsonrpc: '2.0', id: watch.id, result: { channel: 'ahp-resource-watch:/initial' } });
				const watchSubscription = await waitForRequestAtWithin(transport, 'subscribe', 3);
				transport.fireMessage({ jsonrpc: '2.0', id: watchSubscription.id, result: {} });
				await flushMicrotasks();

				const start = chatTurnStarted('delivery', 'Continue', '2026-10-02T00:01:00Z');
				client.dispatch(chatUri.toString(), start);
				transport.fireMessage({
					jsonrpc: '2.0', method: 'auth/required',
					params: { channel: ROOT_STATE_URI, resource: { resource: 'https://api.github.com' }, reason: AuthRequiredReason.Expired },
				});
				const renewed = client.authenticate({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.fresh' });
				const authentication = await waitForRequestAtWithin(transport, 'authenticate', 1);
				transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
				const rootSubscription = await waitForRequestAtWithin(transport, 'subscribe', 4);
				transport.fireMessage({ jsonrpc: '2.0', id: rootSubscription.id, result: root });
				for (const [index, snapshot] of snapshots.entries()) {
					const subscribe = await waitForRequestAtWithin(transport, 'subscribe', index + 5);
					assert.deepStrictEqual(subscribe.params, { channel: snapshot.resource, ...(index === 1 ? { view: { turns: 10 } } : {}) });
					if (index === 0) {
						transport.fireMessage({
							jsonrpc: '2.0', method: 'auth/required',
							params: { channel: ROOT_STATE_URI, resource: { resource: 'https://api.github.com' }, reason: AuthRequiredReason.Expired },
						});
					}
					transport.fireMessage({
						jsonrpc: '2.0', id: subscribe.id,
						result: { snapshot: { ...snapshot, state: { ...snapshot.state, title: 'After expiry', ...(index === 1 && connectionKind === AgentHostClientConnectionKind.WebPubSub ? { activeTurn: chatReducer(chatState, start).activeTurn } : {}) }, fromSeq: 3 } },
					});
				}
				await renewed;
				assert.strictEqual(transport.sentMessages.filter(m => hasKey(m, { method: true }) && m.method === 'dispatchAction').length, connectionKind === AgentHostClientConnectionKind.WebPubSub ? 1 : 2);
				const restoredWatch = await waitForRequestAtWithin(transport, 'createResourceWatch', 1);
				transport.fireMessage({ jsonrpc: '2.0', id: restoredWatch.id, result: { channel: 'ahp-resource-watch:/restored' } });
				const restoredWatchSubscription = await waitForRequestAtWithin(transport, 'subscribe', 7);
				transport.fireMessage({ jsonrpc: '2.0', id: restoredWatchSubscription.id, result: {} });
				await flushMicrotasks();
				assert.deepStrictEqual({
					sessionTitle: session.object.verifiedValue?.title,
					chatTitle: chat.object.verifiedValue?.title,
					state: client.connectionState,
					watch: restoredWatch.params,
					watchSubscription: restoredWatchSubscription.params,
					initializations: transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'initialize').length,
				}, {
					sessionTitle: 'After expiry', chatTitle: 'After expiry', state: AgentHostClientState.Connected,
					watch: watch.params,
					watchSubscription: { channel: 'ahp-resource-watch:/restored' },
					initializations: 1,
				});
			});
		}

		for (const kind of [StateComponents.Session, StateComponents.Chat]) {
			test(`restores a ${kind === StateComponents.Session ? 'session' : 'chat'} opened while relay identity renewal is pending`, async () => {
				const { client, transport, root } = await createExpiringRelayClient(AgentHostClientConnectionKind.MissionControl);
				transport.fireMessage({
					jsonrpc: '2.0', method: 'auth/required',
					params: { channel: ROOT_STATE_URI, resource: { resource: 'https://api.github.com' }, reason: AuthRequiredReason.Expired },
				});
				const renewed = client.authenticate({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.fresh' });
				const authentication = await waitForRequestAtWithin(transport, 'authenticate', 1);
				const resource = kind === StateComponents.Session
					? 'other-agent://tenant/conversations/late-session'
					: 'other-chat://tenant/late-thread';
				const subscription = disposables.add(client.getSubscription<SessionState | ChatState>(kind, URI.parse(resource), 'test'));
				const initialError = Event.toPromise(subscription.object.onDidError!);
				const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 1);
				transport.fireMessage({
					jsonrpc: '2.0', id: subscribe.id,
					error: { code: AhpErrorCodes.AuthRequired, message: 'Relay identity authentication is required' },
				});
				await initialError;
				transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
				const rootSubscription = await waitForRequestAtWithin(transport, 'subscribe', 2);
				transport.fireMessage({ jsonrpc: '2.0', id: rootSubscription.id, result: root });
				const restored = await waitForRequestAtWithin(transport, 'subscribe', 3);
				const state = kind === StateComponents.Session
					? createSessionState({
						resource, provider: 'other-agent', title: 'After expiry', status: SessionStatus.Idle,
						createdAt: '2026-10-02T00:00:00.000Z', modifiedAt: '2026-10-02T00:00:00.000Z',
					})
					: createChatState({
						resource, title: 'After expiry', status: SessionStatus.Idle, modifiedAt: '2026-10-02T00:00:00.000Z',
					});
				transport.fireMessage({ jsonrpc: '2.0', id: restored.id, result: { snapshot: { resource, state, fromSeq: 2 } } });
				await renewed;
				assert.deepStrictEqual({ request: restored.params, state: subscription.object.value }, {
					request: { channel: resource, ...(kind === StateComponents.Chat ? { view: { turns: 10 } } : {}) }, state,
				});
			});
		}

		test('failed identity renewal and revocation do not announce recovery; a later successful renewal does', async () => {
			const { client, transport, root } = await createExpiringRelayClient(AgentHostClientConnectionKind.MissionControl);
			let recovered = 0;
			disposables.add(client.onDidReconnect(() => recovered++));
			transport.fireMessage({
				jsonrpc: '2.0', method: 'auth/required',
				params: { channel: ROOT_STATE_URI, resource: { resource: 'https://api.github.com' }, reason: AuthRequiredReason.Expired },
			});
			const denied = assert.rejects(client.authenticate({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.denied' }), /renewal refused/);
			const authentication = await waitForRequestAtWithin(transport, 'authenticate', 1);
			transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, error: { code: AhpErrorCodes.AuthRequired, message: 'renewal refused' } });
			await denied;
			for (const [index, token] of ['', 'copilot-sealed.v1.test.fresh'].entries()) {
				const work = client.authenticate({ resource: 'https://api.github.com', token });
				const authenticate = await waitForRequestAtWithin(transport, 'authenticate', index + 2);
				transport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
				const subscribe = await waitForRequestAtWithin(transport, 'subscribe', index + 1);
				transport.fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: root });
				await work;
				assert.strictEqual(recovered, index);
			}
		});

		test('provider expiry does not restore subscriptions or announce relay recovery', async () => {
			const { client, transport, root } = await createExpiringRelayClient(AgentHostClientConnectionKind.MissionControl);
			let recovered = 0;
			disposables.add(client.onDidReconnect(() => recovered++));
			transport.fireMessage({
				jsonrpc: '2.0', method: 'auth/required',
				params: { channel: ROOT_STATE_URI, resource: { resource: 'https://provider.example' }, reason: AuthRequiredReason.Expired },
			});
			const renewed = client.authenticate({ resource: 'https://provider.example', token: 'copilot-sealed.v1.test.fresh' });
			const authentication = await waitForRequestAtWithin(transport, 'authenticate', 1);
			transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
			const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 1);
			transport.fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: root });
			await renewed;
			assert.strictEqual(recovered, 0);
		});

		test('revocation during identity renewal prevents subscription recovery', async () => {
			const { client, transport, root } = await createExpiringRelayClient(AgentHostClientConnectionKind.MissionControl);
			let recovered = 0;
			disposables.add(client.onDidReconnect(() => recovered++));
			transport.fireMessage({
				jsonrpc: '2.0', method: 'auth/required',
				params: { channel: ROOT_STATE_URI, resource: { resource: 'https://api.github.com' }, reason: AuthRequiredReason.Expired },
			});
			const renewed = assert.rejects(client.authenticate({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.fresh' }), CancellationError);
			const authentication = await waitForRequestAtWithin(transport, 'authenticate', 1);
			transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
			const rootSubscription = await waitForRequestAtWithin(transport, 'subscribe', 1);
			const revoked = client.authenticate({ resource: 'https://api.github.com', token: '' });
			const revocation = await waitForRequestAtWithin(transport, 'authenticate', 2);
			transport.fireMessage({ jsonrpc: '2.0', id: revocation.id, result: {} });
			transport.fireMessage({ jsonrpc: '2.0', id: rootSubscription.id, result: root });
			await Promise.all([renewed, revoked]);
			assert.strictEqual(recovered, 0);
		});

		test('WPS root refresh has a bounded hold and ignores a late response after timeout', async () => {
			const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			disposables.add(toDisposable(() => clock.restore()));
			const transport = disposables.add(new TestProtocolTransport(AgentHostClientConnectionKind.WebPubSub));
			const { client } = createClient(transport);
			const connecting = client.connect();
			const initialize = await waitForRequest(transport, 'initialize');
			transport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [], activeSessions: 0 } }] },
			});
			await connecting;
			const work = client.authenticate({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.ciphertext' });
			const rejected = assert.rejects(work, /subscribe response timed out/);
			let finished = false;
			void work.then(() => { finished = true; }, () => { finished = true; });
			const authentication = await waitForRequest(transport, 'authenticate');
			transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
			const rootSubscription = await waitForRequest(transport, 'subscribe');
			await clock.tickAsync(20_000);
			transport.fireMessage({
				jsonrpc: '2.0', method: 'action',
				params: { channel: ROOT_STATE_URI, serverSeq: 3, origin: undefined, action: { type: ActionType.RootActiveSessionsChanged, activeSessions: 4 } },
			});
			await clock.tickAsync(9_999);
			assert.strictEqual(finished, false);
			await clock.tickAsync(1);
			await rejected;
			transport.fireMessage({
				jsonrpc: '2.0', id: rootSubscription.id,
				result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: 2, state: { agents: [], activeSessions: 0 } } },
			});
			const root = client.rootState.value;
			assert.ok(root && !(root instanceof Error));
			assert.strictEqual(root.activeSessions, 4);
		});

		for (const connectionKind of [AgentHostClientConnectionKind.WebPubSub, AgentHostClientConnectionKind.MissionControl]) {
			test(`${connectionKind} authenticates before refreshing its minimal root snapshot and never forwards host configuration`, async () => {
				const transport = disposables.add(new TestProtocolTransport(connectionKind));
				const workspaceTrust = createWorkspaceTrustServices();
				const trustedFoldersChanged = disposables.add(new Emitter<void>());
				workspaceTrust.management.onDidChangeTrustedFolders = trustedFoldersChanged.event;
				const configurationService = new TestConfigurationService();
				const client = disposables.add(new AgentHostProtocolClient(
					'test.example:1234', transport,
					{ resolveInitialAuthentication: async () => ({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.ciphertext' }) },
					new NullLogService(), createPermissionService(), configurationService, NullTelemetryService,
					workspaceTrustEnablementService, workspaceTrust.management, workspaceTrust.request,
					nullAssignmentService,
				));
				const connecting = client.connect();
				const initialize = await waitForRequest(transport, 'initialize');
				transport.fireMessage({
					jsonrpc: '2.0', id: initialize.id, result: {
						protocolVersion: PROTOCOL_VERSION, serverSeq: 1,
						snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [] } }],
					},
				});
				const authentication = await waitForRequest(transport, 'authenticate');
				assert.strictEqual(findRequest(transport, 'subscribe'), undefined);
				transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
				const rootSubscription = await waitForRequest(transport, 'subscribe');
				transport.fireMessage({
					jsonrpc: '2.0', method: 'action', params: {
						channel: ROOT_STATE_URI, serverSeq: 4, origin: undefined, action: {
							type: ActionType.RootAgentsChanged,
							agents: [{ provider: 'updated-provider', displayName: 'Updated', description: '', models: [] }],
						},
					},
				});
				transport.fireMessage({
					jsonrpc: '2.0', id: rootSubscription.id, result: {
						snapshot: {
							resource: ROOT_STATE_URI, fromSeq: 3,
							state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { hostOwned: 'preserved' } } },
						},
					},
				});
				await connecting;
				await configurationService.setUserConfiguration(SYNC_SETTING_A, false);
				fireConfigurationChange(configurationService, SYNC_SETTING_A);
				await configurationService.setUserConfiguration(TELEMETRY_SETTING_ID, TelemetryConfiguration.OFF);
				fireConfigurationChange(configurationService, TELEMETRY_SETTING_ID);
				await configurationService.setUserConfiguration(GLOBAL_AUTO_APPROVE_SETTING_ID, false);
				fireConfigurationChange(configurationService, GLOBAL_AUTO_APPROVE_SETTING_ID);
				trustedFoldersChanged.fire();
				await flushMicrotasks();
				const root = client.rootState.value;
				assert.ok(root && !(root instanceof Error));
				assert.deepStrictEqual({
					connection: client.connectionState,
					rootValues: root.config?.values,
					providers: root.agents.map(agent => agent.provider),
					configDispatch: findDispatchAction(transport, ActionType.RootConfigChanged),
					managedPermissions: findNotification(transport, 'setClientManagedSettingsPermissions'),
				}, {
					connection: AgentHostClientState.Connected,
					rootValues: { hostOwned: 'preserved' },
					providers: ['updated-provider'],
					configDispatch: undefined,
					managedPermissions: undefined,
				});
				const firstRefresh = client.authenticate({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.refreshed' });
				const secondRefresh = client.authenticate({ resource: 'https://mcp.example.test', token: 'copilot-sealed.v1.test.mcp' });
				const firstAuthentication = await waitForRequestAt(transport, 'authenticate', 1);
				const secondAuthentication = await waitForRequestAt(transport, 'authenticate', 2);
				transport.fireMessage({ jsonrpc: '2.0', id: firstAuthentication.id, result: {} });
				transport.fireMessage({ jsonrpc: '2.0', id: secondAuthentication.id, result: {} });
				const sharedRootRefresh = await waitForRequestAt(transport, 'subscribe', 1);
				await Promise.resolve();
				assert.strictEqual(transport.sentMessages.filter(message => hasKey(message, { method: true, id: true }) && message.method === 'subscribe').length, 2);
				transport.fireMessage({
					jsonrpc: '2.0', method: 'action', params: {
						channel: ROOT_STATE_URI, serverSeq: 5, origin: undefined, action: { type: ActionType.RootActiveSessionsChanged, activeSessions: 2 },
					},
				});
				transport.fireMessage({ jsonrpc: '2.0', id: sharedRootRefresh.id, error: { code: JsonRpcErrorCodes.InternalError, message: 'Root refresh failed' } });
				await Promise.all([assert.rejects(firstRefresh, /Root refresh failed/), assert.rejects(secondRefresh, /Root refresh failed/)]);
				const retained = client.rootState.value;
				assert.ok(retained && !(retained instanceof Error));
				assert.strictEqual(retained.activeSessions, 2);
			});
		}

		function findRequest(transport: TestProtocolTransport, method: string): JsonRpcRequest | undefined {
			return transport.sentMessages.find(
				(m): m is JsonRpcRequest => 'method' in m && (m as JsonRpcRequest).method === method && 'id' in m,
			);
		}

		function findNotification(transport: TestProtocolTransport, method: string): JsonRpcNotification | undefined {
			return transport.sentMessages.find(
				(m): m is JsonRpcNotification => 'method' in m && (m as JsonRpcNotification).method === method && !('id' in m),
			);
		}

		function findDispatchAction(transport: TestProtocolTransport, actionType: ActionType): JsonRpcNotification | undefined {
			return transport.sentMessages.find(
				(m): m is JsonRpcNotification => 'method' in m
					&& (m as JsonRpcNotification).method === 'dispatchAction'
					&& !('id' in m)
					&& ((m as JsonRpcNotification).params as { action?: { type?: unknown } } | undefined)?.action?.type === actionType,
			);
		}

		/**
		 * The default retry budget without its real-time backoff, for recovery tests
		 * that do not assert on reconnect timing.
		 */
		const immediateReconnectPolicy: IRemoteAgentHostReconnectPolicy = { ...DEFAULT_RECONNECT_POLICY, initialDelayMs: 1, maxDelayMs: 1 };

		/** Wait until the client transitions into the {@link AgentHostClientState.Reconnecting} state. */
		async function waitForReconnecting(client: AgentHostProtocolClient): Promise<void> {
			if (client.connectionState === AgentHostClientState.Reconnecting) {
				return;
			}
			await Event.toPromise(Event.filter(client.onDidChangeConnectionState, s => s === AgentHostClientState.Reconnecting));
		}

		/** Wait until a method-named request appears in the transport's outbox, re-checking after each send. */
		async function waitForRequest(transport: TestProtocolTransport, method: string): Promise<JsonRpcRequest> {
			let request = findRequest(transport, method);
			while (!request) {
				await Event.toPromise(transport.onDidSend);
				request = findRequest(transport, method);
			}
			return request;
		}

		/** Wait until the `index`th method-named request appears in the transport's outbox, re-checking after each send. */
		async function waitForRequestAt(transport: TestProtocolTransport, method: string, index: number): Promise<JsonRpcRequest> {
			const requestAt = () => transport.sentMessages.filter(
				(message): message is JsonRpcRequest => 'method' in message && message.method === method && 'id' in message,
			).at(index);
			let request = requestAt();
			while (!request) {
				await Event.toPromise(transport.onDidSend);
				request = requestAt();
			}
			return request;
		}

		/**
		 * Await `signal`, but fail with `describeTimeout()` instead of Mocha's
		 * timeout if it has not fired within `timeoutMs` (virtual time in
		 * faked-timer tests).
		 */
		async function awaitWithin(signal: CancelablePromise<unknown>, timeoutMs: number, describeTimeout: () => string): Promise<void> {
			if (!await raceTimeout(signal.then(() => true), timeoutMs, () => signal.cancel())) {
				throw new Error(describeTimeout());
			}
		}

		/**
		 * Like {@link waitForRequestAt}, but waits for the transport to send the
		 * request instead of spinning, and fails with a readable assertion if it
		 * is not sent within `timeoutMs`.
		 */
		async function waitForRequestAtWithin(transport: TestProtocolTransport, method: string, index: number, timeoutMs = 8_000): Promise<JsonRpcRequest> {
			const requests = () => transport.sentMessages.filter(
				(message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === method,
			);
			if (!requests()[index]) {
				await awaitWithin(Event.toPromise(Event.filter(transport.onDidSend, () => !!requests()[index])), timeoutMs, () => {
					const sent = transport.sentMessages.map(m => hasKey(m, { method: true }) ? m.method : 'response').join(', ');
					return `Timed out waiting for '${method}' request #${index}; saw ${requests().length}. Sent: [${sent}]`;
				});
			}
			return requests()[index];
		}

		/** Wait for the client to reach {@link AgentHostClientState.Connected}, bounded. */
		async function waitForConnectedWithin(client: AgentHostProtocolClient, timeoutMs = 8_000): Promise<void> {
			if (client.connectionState !== AgentHostClientState.Connected) {
				const connected = Event.toPromise(Event.filter(client.onDidChangeConnectionState, state => state === AgentHostClientState.Connected));
				await awaitWithin(connected, timeoutMs, () => `Timed out waiting for Connected; state is ${client.connectionState}`);
			}
		}

		/** Fires whenever a {@link createFactoryClient} factory hands out a transport. */
		let onDidCreateTransport: Emitter<void>;
		setup(() => {
			onDidCreateTransport = disposables.add(new Emitter<void>());
		});

		/** Wait for the factory to hand out the transport at `index`. */
		async function waitForTransport(transports: TestClientProtocolTransport[], index: number): Promise<TestClientProtocolTransport> {
			if (transports.length <= index) {
				await Event.toPromise(Event.filter(onDidCreateTransport.event, () => transports.length > index));
			}
			return transports[index];
		}

		/**
		 * Build a client wired to a transport factory that hands out fresh
		 * `TestClientProtocolTransport`s on each invocation. Returns the
		 * client plus a `transports` array recording each transport handed
		 * out, so tests can drive handshake/reconnect interactions.
		 */
		function createFactoryClient(permissionService = createPermissionService(), clientInfo?: Implementation, telemetryService: ITelemetryService = NullTelemetryService, reconnectPolicy?: IRemoteAgentHostReconnectPolicy, loadEstimator?: { hasHighLoad(): boolean }, prepareReconnect?: () => Promise<void>, authentication?: Pick<IAgentHostProtocolClientOptions, 'prepareAuthentication' | 'resolveInitialAuthentication' | 'resolveAdvertisedAuthentication' | 'sealAuthenticationToken'>, power?: { onDidSuspend: Event<void>; onDidResume: Event<void> }, connectionKind?: AgentHostClientConnectionKind, assignmentService: IAssignmentService = nullAssignmentService): { client: AgentHostProtocolClient; transports: TestClientProtocolTransport[]; configurationService: TestConfigurationService } {
			const transports: TestClientProtocolTransport[] = [];
			const factory = () => {
				const t = disposables.add(new TestClientProtocolTransport(connectionKind));
				transports.push(t);
				onDidCreateTransport.fire();
				return t;
			};
			const workspaceTrust = createWorkspaceTrustServices();
			const configurationService = new TestConfigurationService();
			const client = disposables.add(new AgentHostProtocolClient(
				'test.example:1234', factory, clientInfo !== undefined || reconnectPolicy !== undefined || loadEstimator !== undefined || prepareReconnect !== undefined || authentication !== undefined || power !== undefined ? { clientInfo, reconnectPolicy, loadEstimator, prepareReconnect, ...authentication, ...power } : undefined, new NullLogService(), permissionService, configurationService, telemetryService, workspaceTrustEnablementService, workspaceTrust.management, workspaceTrust.request,
				assignmentService,
			));
			return { client, transports, configurationService };
		}

		async function completeHandshake(transport: TestClientProtocolTransport, connectPromise: Promise<void>, meta?: Record<string, unknown>): Promise<void> {
			transport.connectDeferred.complete();
			while (findRequest(transport, 'initialize') === undefined) {
				await Promise.resolve();
			}
			const init = findRequest(transport, 'initialize')!;
			transport.fireMessage({
				jsonrpc: '2.0', id: init.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 5, snapshots: [], _meta: meta },
			});
			await connectPromise;
		}

		async function beginTunnelChatSubscription() {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, AgentHostClientConnectionKind.DevTunnel);
			await completeHandshake(transports[0], client.connect(), { 'vscode.windowedChatHistory': true });
			const chat = URI.parse('store://other-host/conversations/tunnel');
			const channel = chat.toString();
			const ref = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, chat, 'test'));
			const first = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
			const flowControl = { clientReceive: agentHostStateReceiveLimits, hostReceive: agentHostStateReceiveLimits };
			transports[0].fireWireMessage({ jsonrpc: '2.0', id: first.id, result: { flowControl } });
			const state = createChatState({ resource: channel, title: 'Chat', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() });
			return { client, transports, channel, ref, flowControl, state };
		}

		test('an interrupted tunnel chat subscribe leaves reconnect in sole ownership of the new cursor', async () => {
			const { client, transports, channel, ref, flowControl, state } = await beginTunnelChatSubscription();
			await flushMicrotasks();

			const { transport, request } = await beginRecovery(client, transports);
			transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			const restore = await waitForRequestAtWithin(transport, 'subscribe', 0);
			const snapshot = { resource: channel, fromSeq: 6, state: { ...state, turnsNextCursor: 'fresh' } };
			transport.fireWireMessage({ jsonrpc: '2.0', id: restore.id, result: { flowControl } });
			transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot } });
			await waitForConnectedWithin(client);
			await flushMicrotasks();
			assert.deepStrictEqual({
				requests: transport.sentMessages.filter(m => hasKey(m, { method: true }) && m.method === 'subscribe'),
				cursor: ref.object.verifiedValue?.turnsNextCursor,
			}, { requests: [restore], cursor: 'fresh' });
		});

		for (const active of [false, true]) {
			test(active ? 'retries only Stop when the tunnel host is still running the cancelled turn' : 'does not resend a cancelled prompt after a tunnel reconnect', async () => {
				const { client, transports, channel, flowControl, state } = await beginTunnelChatSubscription();
				const snapshot = { resource: channel, fromSeq: 5, state };
				transports[0].fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot } });
				await flushMicrotasks();
				const start = chatTurnStarted('pending', 'Continue');
				client.dispatch(channel, start);
				client.dispatch(channel, { type: ActionType.ChatTurnCancelled, turnId: start.turnId, duration: 1 });
				await flushMicrotasks();
				const cancel = findDispatchAction(transports[0], ActionType.ChatTurnCancelled);

				const { transport, request } = await beginRecovery(client, transports);
				const baseline = { ...snapshot, fromSeq: 8, state: active ? chatReducer(state, start) : state };
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], windows: { items: [{ channel, flowControl, recovery: 'snapshot' }] } } });
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: baseline } });
				await waitForConnectedWithin(client);
				await flushMicrotasks();
				const retries = transport.sentMessages.filter(m => hasKey(m, { method: true }) && m.method === 'dispatchAction' && (m.params as DispatchActionParams).channel === channel);
				assert.deepStrictEqual(retries, active ? [cancel] : []);
			});
		}

		for (const recovery of ['fresh', 'oversize', 'replayLostRequest', 'replayLostEcho', 'snapshotHiddenEcho', 'snapshotLostRequest', 'tunnelWindow'] as const) {
			test(`pages an opaque chat and reconciles its pending prompt on ${recovery}`, async () => {
				const fresh = recovery === 'fresh';
				const tunnel = recovery === 'tunnelWindow';
				const kind = tunnel ? AgentHostClientConnectionKind.DevTunnel : fresh ? AgentHostClientConnectionKind.MissionControl : AgentHostClientConnectionKind.WebPubSub;
				const flowControl = { clientReceive: agentHostStateReceiveLimits, hostReceive: agentHostStateReceiveLimits };
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 }, undefined, undefined, undefined, undefined, kind);
				const connecting = client.connect();
				await completeHandshake(transports[0], connecting, tunnel ? { 'vscode.windowedChatHistory': true } : undefined);
				const chat = URI.parse('store://other-host/conversations/not-a-local-id');
				const channel = chat.toString();
				const state = createChatState({ resource: channel, title: 'Recent messages', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() });
				const snapshot = { resource: channel, fromSeq: 5, state };
				const ref = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, chat, 'test'));
				const first = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
				const initial = { ...snapshot, state: { ...state, turnsNextCursor: 'opaque previous page' } };
				if (tunnel) {
					transports[0].fireWireMessage({ jsonrpc: '2.0', id: first.id, result: { flowControl } });
					transports[0].fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: initial } });
				} else {
					transports[0].fireWireMessage({ jsonrpc: '2.0', id: first.id, result: { snapshot: initial } });
				}
				await flushMicrotasks();
				const tail = ref.object.value;
				assert.ok(tail && !(tail instanceof Error) && tail.turnsNextCursor);
				const fetching = client.fetchTurns(chat, tail.turnsNextCursor);
				const page = await waitForRequestAtWithin(transports[0], 'fetchTurns', 0);
				const start = chatTurnStarted('pending', 'Continue', '2026-01-02T00:00:00.000Z');
				const prior = chatReducer(chatReducer(state, { ...start, turnId: 'earlier' }), chatTurnComplete('earlier', 1)).turns;
				transports[0].fireWireMessage({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 6, action: { type: ActionType.ChatTurnsLoaded, turns: prior, turnsNextCursor: 'older' } } });
				transports[0].fireWireMessage({ jsonrpc: '2.0', id: page.id, result: {} });
				await fetching;
				client.dispatch(channel, start);
				await flushMicrotasks();
				const original = findDispatchAction(transports[0], ActionType.ChatTurnStarted)!;
				const origin = { clientId: client.clientId, clientSeq: (original.params as { clientSeq: number }).clientSeq };

				const recovered = Event.toPromise(client.onDidReconnect);
				transports[0].fireClose();
				const transport = await waitForTransport(transports, 1);
				transport.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(transport, 'reconnect', 0);
				if (fresh) {
					transport.fireWireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'Client not found' } });
					const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
					assert.deepStrictEqual((initialize.params as InitializeParams).initialSubscriptions, [ROOT_STATE_URI]);
					transport.fireWireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 6, snapshots: [] } });
					const root = await waitForRequestAtWithin(transport, 'subscribe', 0);
					assert.deepStrictEqual(root.params, { channel: ROOT_STATE_URI });
					transport.fireWireMessage({ jsonrpc: '2.0', id: root.id, result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: 6, state: { agents: [] } } } });
					const restore = await waitForRequestAtWithin(transport, 'subscribe', 1);
					assert.deepStrictEqual(restore.params, { channel, view: { turns: 10 } });
					// A host that ignores the advisory view is also valid.
					transport.fireWireMessage({ jsonrpc: '2.0', id: restore.id, result: { snapshot } });
				} else if (recovery === 'oversize') {
					transport.fireWireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: -32603, message: 'Handshake does not fit' } });
					const reduced = await waitForRequestAtWithin(transport, 'reconnect', 1);
					assert.deepStrictEqual((reduced.params as ReconnectParams).subscriptions, [ROOT_STATE_URI]);
					transport.fireWireMessage({ jsonrpc: '2.0', id: reduced.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
					const restore = await waitForRequestAtWithin(transport, 'subscribe', 0);
					assert.deepStrictEqual(restore.params, { channel, view: { turns: 10 } });
					transport.fireWireMessage({ jsonrpc: '2.0', id: restore.id, result: { snapshot: { ...snapshot, state: { ...state, turns: prior, turnsNextCursor: 'older' } } } });
				} else if (recovery === 'snapshotHiddenEcho' || recovery === 'snapshotLostRequest' || tunnel) {
					const cursor = recovery === 'snapshotHiddenEcho' ? '' : 'check';
					const baseline = { ...snapshot, fromSeq: 8, state: { ...state, turnsNextCursor: cursor } };
					if (tunnel) {
						assert.deepStrictEqual((reconnect.params as ReconnectParams).windows, { items: [{ channel, flowControl: { receive: agentHostStateReceiveLimits } }] });
						transport.fireWireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], windows: { items: [{ channel, flowControl, recovery: 'snapshot' }] } } });
						transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: baseline } });
					} else {
						transport.fireWireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Snapshot, snapshots: [baseline] } });
					}
					const check = await waitForRequestAtWithin(transport, 'fetchTurns', 0);
					assert.deepStrictEqual(check.params, { channel, cursor });
					const turns = recovery === 'snapshotLostRequest' ? prior : chatReducer(chatReducer(state, start), chatTurnComplete(start.turnId, 1)).turns;
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 9, action: { type: ActionType.ChatTurnsLoaded, turns, turnsNextCursor: 'older' } } });
					transport.fireWireMessage({ jsonrpc: '2.0', id: check.id, result: {} });
				} else {
					const actions = recovery === 'replayLostEcho' ? [{ channel, serverSeq: 7, origin, action: start }] : [];
					transport.fireWireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions, missing: [] } });
				}
				await recovered;
				const restored = ref.object.value;
				assert.ok(restored && !(restored instanceof Error));
				assert.deepStrictEqual({
					first: first.params, previous: page.params, handshake: (reconnect.params as ReconnectParams).subscriptions,
					retries: transport.sentMessages.filter(m => hasKey(m, { method: true }) && m.method === 'dispatchAction' && (m.params as DispatchActionParams).channel === channel),
					resource: restored.resource, cursor: restored.turnsNextCursor, turns: restored.turns.map(t => t.id),
				}, {
					first: { channel, view: { turns: 10 }, ...(tunnel && { flowControl: { receive: agentHostStateReceiveLimits } }) }, previous: { channel, cursor: 'opaque previous page' }, handshake: [ROOT_STATE_URI, channel],
					retries: fresh || recovery === 'oversize' || recovery === 'replayLostRequest' || recovery === 'snapshotLostRequest' ? [original] : [],
					resource: channel, cursor: fresh ? undefined : 'older', turns: fresh ? [] : recovery === 'snapshotHiddenEcho' || tunnel ? ['pending'] : ['earlier'],
				});
			});
		}

		/**
		 * Connects a client whose host's `multipleChatProviders` gate is off at the handshake (no capability), then turns
		 * the gate on through a root config action, as this client's own mirror does. Returns the requests each transport sent.
		 */
		async function connectWithHostGateTurningOn(clientSetting: boolean) {
			const { client, transports, configurationService } = createFactoryClient(undefined, undefined, undefined, { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 3 });
			const reasons: IConnectionDiagnosticEvent['closeReason'][] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase === 'transport.closed') {
					reasons.push(event.closeReason);
				}
			}));
			configurationService.setUserConfiguration(ChatProvidersSettingId.Enabled, clientSetting);
			const connecting = client.connect();
			transports[0].connectDeferred.complete();
			const initialize = await waitForRequest(transports[0], 'initialize');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { [ChatProvidersConfigKey.Enabled]: false } } } }] },
			});
			await connecting;
			transports[0].fireMessage({
				jsonrpc: '2.0', method: 'action', params: {
					channel: ROOT_STATE_URI, serverSeq: 2, origin: undefined, action: { type: ActionType.RootConfigChanged, config: { [ChatProvidersConfigKey.Enabled]: true } },
				},
			});
			await flushMicrotasks();
			return { client, transports, reasons };
		}

		test('re-initializes once when the host enables chats with their own agents after the handshake', async () => {
			const { client, transports, reasons } = await connectWithHostGateTurningOn(true);
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const initialize = await waitForRequest(replacement, 'initialize');
			replacement.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 3, multipleChatProviders: {}, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 3, state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { [ChatProvidersConfigKey.Enabled]: true } } } }] },
			});
			await waitForConnectedWithin(client);
			// Another config change on the re-initialized connection does not re-initialize again.
			replacement.fireMessage({
				jsonrpc: '2.0', method: 'action', params: {
					channel: ROOT_STATE_URI, serverSeq: 4, origin: undefined, action: { type: ActionType.RootConfigChanged, config: { other: 1 } },
				},
			});
			await timeout(10);

			assert.deepStrictEqual({
				transports: transports.length,
				replacementMethods: replacement.sentMessages.filter((message): message is JsonRpcRequest => 'id' in message && 'method' in message).map(message => message.method).filter(method => method === 'initialize' || method === 'reconnect'),
				capability: client.initializeResult.get()?.multipleChatProviders,
				reasons,
			}, { transports: 2, replacementMethods: ['initialize'], capability: {}, reasons: ['protocolReinitialize'] });
		});

		test('a subscribe in flight when the host enables chats with their own agents succeeds after the re-initialize', async () => {
			const { client, transports, configurationService } = createFactoryClient(undefined, undefined, undefined, { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 3 });
			configurationService.setUserConfiguration(ChatProvidersSettingId.Enabled, true);
			const connecting = client.connect();
			transports[0].connectDeferred.complete();
			const initialize = await waitForRequest(transports[0], 'initialize');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { [ChatProvidersConfigKey.Enabled]: false } } } }] },
			});
			await connecting;
			const session = URI.parse('copilot:/in-flight');
			const subscribed = client.subscribe(session);
			await waitForRequest(transports[0], 'subscribe');
			// The re-initialize drops the transport before the host answers the subscribe.
			transports[0].fireMessage({
				jsonrpc: '2.0', method: 'action', params: {
					channel: ROOT_STATE_URI, serverSeq: 2, origin: undefined, action: { type: ActionType.RootConfigChanged, config: { [ChatProvidersConfigKey.Enabled]: true } },
				},
			});
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reinitialize = await waitForRequest(replacement, 'initialize');
			replacement.fireMessage({
				jsonrpc: '2.0', id: reinitialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 3, multipleChatProviders: {}, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 3, state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { [ChatProvidersConfigKey.Enabled]: true } } } }] },
			});
			const retried = await waitForRequest(replacement, 'subscribe');
			replacement.fireMessage({ jsonrpc: '2.0', id: retried.id, result: { snapshot: { resource: session.toString(), fromSeq: 3, state: { title: 'restored' } } } });

			const snapshot = await subscribed;
			assert.deepStrictEqual({ resource: snapshot.resource, title: (snapshot.state as { title?: string }).title, retriedChannel: (retried.params as { channel: string }).channel }, { resource: session.toString(), title: 'restored', retriedChannel: session.toString() });
		});

		test('does not re-initialize when the first handshake already advertises chats with their own agents (a local host seeded by its starter)', async () => {
			const { client, transports, configurationService } = createFactoryClient(undefined, undefined, undefined, { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 3 });
			configurationService.setUserConfiguration(ChatProvidersSettingId.Enabled, true);
			const connecting = client.connect();
			transports[0].connectDeferred.complete();
			const initialize = await waitForRequest(transports[0], 'initialize');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, multipleChatProviders: {}, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { [ChatProvidersConfigKey.Enabled]: true } } } }] },
			});
			await connecting;
			// The client's own mirror of the setting confirms the host's gate.
			transports[0].fireMessage({
				jsonrpc: '2.0', method: 'action', params: {
					channel: ROOT_STATE_URI, serverSeq: 2, origin: undefined, action: { type: ActionType.RootConfigChanged, config: { [ChatProvidersConfigKey.Enabled]: true } },
				},
			});
			await timeout(10);

			assert.deepStrictEqual({ transports: transports.length, capability: client.initializeResult.get()?.multipleChatProviders }, { transports: 1, capability: {} });
		});

		test('does not re-initialize for chats with their own agents with the setting off', async () => {
			const { transports } = await connectWithHostGateTurningOn(false);
			await timeout(10);
			assert.strictEqual(transports.length, 1);
		});

		/**
		 * Connects a client with the `multipleChatProviders` setting off, so the handshake negotiates `1.0.0`, then turns
		 * the setting on and lets the host echo the mirrored gate (unless it was already on). Returns the offered versions.
		 */
		async function connectBelowChatProvidersVersionThenEnable(hostGateAlreadyOn = false) {
			const { client, transports, configurationService } = createFactoryClient(undefined, undefined, undefined, { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 3 });
			configurationService.setUserConfiguration(ChatProvidersSettingId.Enabled, false);
			const connecting = client.connect();
			transports[0].connectDeferred.complete();
			const initialize = await waitForRequest(transports[0], 'initialize');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: '1.0.0', serverSeq: 1, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { [ChatProvidersConfigKey.Enabled]: hostGateAlreadyOn } } } }] },
			});
			await connecting;
			configurationService.setUserConfiguration(ChatProvidersSettingId.Enabled, true);
			fireConfigurationChange(configurationService, ChatProvidersSettingId.Enabled);
			if (!hostGateAlreadyOn) {
				transports[0].fireMessage({
					jsonrpc: '2.0', method: 'action', params: {
						channel: ROOT_STATE_URI, serverSeq: 2, origin: undefined, action: { type: ActionType.RootConfigChanged, config: { [ChatProvidersConfigKey.Enabled]: true } },
					},
				});
			}
			await flushMicrotasks();
			return { client, transports, configurationService, firstOffered: (initialize.params as { protocolVersions: string[] }).protocolVersions };
		}

		async function completeChatProvidersReinitialize(transports: TestClientProtocolTransport[], client: AgentHostProtocolClient, advertise: boolean) {
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const initialize = await waitForRequest(replacement, 'initialize');
			replacement.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 3, ...(advertise ? { multipleChatProviders: {} } : {}), snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 3, state: { agents: [], config: { schema: { type: 'object', properties: {} }, values: { [ChatProvidersConfigKey.Enabled]: true } } } }] },
			});
			await waitForConnectedWithin(client);
			return { replacement, offered: (initialize.params as { protocolVersions: string[] }).protocolVersions };
		}

		for (const hostGateAlreadyOn of [false, true]) {
			test(`re-initializes once offering ${PROTOCOL_VERSION} when the setting turns on after an older handshake (host gate already on: ${hostGateAlreadyOn})`, async () => {
				const { client, transports, firstOffered } = await connectBelowChatProvidersVersionThenEnable(hostGateAlreadyOn);
				const { offered } = await completeChatProvidersReinitialize(transports, client, true);

				assert.deepStrictEqual({
					transports: transports.length,
					firstOffered: firstOffered.includes(PROTOCOL_VERSION),
					offered: offered.includes(PROTOCOL_VERSION),
					capability: client.initializeResult.get()?.multipleChatProviders,
				}, { transports: 2, firstOffered: false, offered: true, capability: {} });
			});
		}

		test('re-initializes at most once when the host still does not advertise chats with their own agents', async () => {
			const { client, transports, configurationService } = await connectBelowChatProvidersVersionThenEnable();
			const { replacement } = await completeChatProvidersReinitialize(transports, client, false);
			replacement.fireMessage({
				jsonrpc: '2.0', method: 'action', params: {
					channel: ROOT_STATE_URI, serverSeq: 4, origin: undefined, action: { type: ActionType.RootConfigChanged, config: { other: 1 } },
				},
			});
			fireConfigurationChange(configurationService, ChatProvidersSettingId.Enabled);
			await timeout(10);

			assert.deepStrictEqual({ transports: transports.length, capability: client.initializeResult.get()?.multipleChatProviders }, { transports: 2, capability: undefined });
		});

		test('does not reconnect when the setting turns off', async () => {
			const { client, transports, configurationService } = await connectBelowChatProvidersVersionThenEnable();
			await completeChatProvidersReinitialize(transports, client, true);
			configurationService.setUserConfiguration(ChatProvidersSettingId.Enabled, false);
			fireConfigurationChange(configurationService, ChatProvidersSettingId.Enabled);
			transports[1].fireMessage({
				jsonrpc: '2.0', method: 'action', params: {
					channel: ROOT_STATE_URI, serverSeq: 4, origin: undefined, action: { type: ActionType.RootConfigChanged, config: { [ChatProvidersConfigKey.Enabled]: false } },
				},
			});
			await timeout(10);

			assert.deepStrictEqual({ transports: transports.length, state: client.connectionState }, { transports: 2, state: AgentHostClientState.Connected });
		});

		const advertisedAgent = {
			provider: 'copilot' as const, displayName: 'Test', description: 'test', models: [],
			protectedResources: [
				{ resource: 'https://api.example.com', authorization_servers: ['https://example.com'], scopes_supported: ['read'] },
				{ resource: 'https://api.example.com/repos', authorization_servers: ['https://example.com'], scopes_supported: ['repo'] },
			],
		};

		async function initializeAdvertised(transport: TestClientProtocolTransport, rootMeta?: Record<string, unknown>, handshakeMeta?: Record<string, unknown>, agents: readonly AgentInfo[] = [advertisedAgent]): Promise<void> {
			transport.connectDeferred.complete();
			const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: PROTOCOL_VERSION, serverSeq: 0,
					_meta: handshakeMeta,
					snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 0, state: { agents, activeSessions: 1, _meta: rootMeta } }],
				},
			});
		}

		for (const encryption of ['mcp-key', 'missing-key', 'provider-key-only'] as const) {
			test(`untargeted non-GitHub MCP credentials require trusted relay encryption: ${encryption}`, async () => {
				const sealed: IMissionControlCredentialSealingRequest[] = [];
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined, {
					sealAuthenticationToken: async request => {
						sealed.push(request);
						return 'copilot-sealed.v1.key.ciphertext';
					},
				}, undefined, AgentHostClientConnectionKind.MissionControl);
				const key = { keyId: 'key', publicKey: 'public-key', algorithm: 'x25519-sealedbox', use: encryption === 'mcp-key' ? 'mcp-auth-token' : 'auth-token' };
				const connecting = client.connect();
				await initializeAdvertised(transports[0], { 'copilot.encryptionKeys': encryption === 'missing-key' ? [] : [key] });
				await connecting;
				const resource = 'https://mcp.example.test';
				const authenticating = client.authenticate({ resource, scopes: ['read'], token: 'mcp-token' });
				if (encryption === 'mcp-key') {
					const request = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
					transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
					const subscription = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
					transports[0].fireMessage({ jsonrpc: '2.0', id: subscription.id, result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: 0, state: client.rootState.value } } });
					await authenticating;
					assert.deepStrictEqual({
						sealed: sealed.map(request => [request.token, request.resource, request.key.use]),
						params: request.params,
					}, {
						sealed: [['mcp-token', resource, 'mcp-auth-token']],
						params: { channel: ROOT_STATE_URI, resource, scopes: ['read'], token: 'copilot-sealed.v1.key.ciphertext' },
					});
				} else {
					await assert.rejects(authenticating, /no supported credential encryption key/);
					assert.deepStrictEqual({
						sealed, authenticationSent: transports[0].sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'authenticate'),
					}, { sealed: [], authenticationSent: false });
				}
			});
		}

		for (const scenario of ['sealed', 'missing-key', 'untrusted', 'unbound'] as const) {
			test(`model source credentials cross a relay only sealed to a trusted key, bound to their source and registration: ${scenario}`, async () => {
				const sealed: IMissionControlCredentialSealingRequest[] = [];
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined, scenario === 'untrusted' ? {} : {
					sealAuthenticationToken: async request => {
						sealed.push(request);
						return 'copilot-sealed.v1.key.ciphertext';
					},
				}, undefined, AgentHostClientConnectionKind.MissionControl);
				const challenge = 'a'.repeat(32);
				const key = { keyId: 'key', publicKey: 'public-key', algorithm: 'x25519-sealedbox', use: 'model-source-token' };
				const connecting = client.connect();
				await initializeAdvertised(transports[0], { 'copilot.encryptionKeys': scenario === 'missing-key' ? [] : [key] }, { 'copilot.authChallenge': { challenge } });
				await connecting;
				const resource = 'https://models.example.test';
				const target = { kind: AuthenticateTargetKind.ModelSource as const, modelSourceId: 'source' };
				const modelSource = { provider: 'copilotcli', registration: { format: 'format', definition: { endpoint: resource } } };
				const capable = client.canSendModelSourceCredentials();
				const authenticating = client.authenticate({ resource, token: 'api-key', target }, scenario === 'unbound' ? undefined : modelSource);
				if (scenario === 'sealed') {
					const request = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
					transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
					const subscription = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
					transports[0].fireMessage({ jsonrpc: '2.0', id: subscription.id, result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: 0, state: client.rootState.value } } });
					await authenticating;
					const params = request.params as { token: string; target: unknown };
					assert.deepStrictEqual({ capable, sealed, sent: { token: params.token, target: params.target } }, {
						capable: true,
						sealed: [{
							token: 'api-key', resource, key: { key_id: 'key', public_key: 'public-key', algorithm: 'x25519-sealedbox', use: 'model-source-token' }, challenge,
							registration: await getModelSourceRegistrationDigest('source', modelSource),
						}],
						sent: { token: 'copilot-sealed.v1.key.ciphertext', target },
					});
				} else {
					await assert.rejects(authenticating, scenario === 'unbound' ? /only bound to the registration/ : /only sealed to an independently trusted host key/);
					assert.deepStrictEqual({
						capable, sealed, authenticationSent: transports[0].sentMessages.some(message => hasKey(message, { method: true }) && message.method === 'authenticate'),
					}, { capable: scenario === 'unbound', sealed: [], authenticationSent: false });
				}
			});
		}

		test('initial encryption failures do not publish a ready connection or release protected requests', async () => {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => [{ resource: advertisedAgent.protectedResources[0].resource, token: 'must-not-leak' }],
			});
			const connecting = assert.rejects(client.connect(), /requires authentication encryption/);
			const subscription = client.subscribe(URI.parse('opaque-session://tenant/private'));
			const rejectedSubscription = assert.rejects(subscription, /requires authentication encryption/);
			await initializeAdvertised(transports[0], undefined, { 'copilot.encryptionRequired': ['auth-token'] });
			await Promise.all([connecting, rejectedSubscription]);
			assert.deepStrictEqual({
				state: client.connectionState,
				requests: transports[0].sentMessages.filter(message => hasKey(message, { method: true, id: true })).map(message => message.method),
			}, { state: AgentHostClientState.Closed, requests: ['initialize'] });
		});

		test('retries a transient trusted-key lookup without sending unencrypted credentials', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			let lookups = 0;
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
				resolveInitialAuthentication: async () => ({ resource: advertisedAgent.protectedResources[0].resource, token: 'must-not-leak' }),
				sealAuthenticationToken: async () => {
					if (++lookups === 1) {
						throw new RetryableAuthenticationError(new Error('key lookup offline'));
					}
					return 'copilot-sealed.v1.key.ciphertext';
				},
			});
			const metadata = { 'copilot.authChallenge': { challenge: 'a'.repeat(32), required: true } };
			const connecting = assert.rejects(client.connect(), /key lookup offline/);
			await initializeAdvertised(transports[0], {
				'copilot.encryptionKeys': [{ keyId: 'key', publicKey: 'public-key', use: 'auth-token', algorithm: 'x25519-sealedbox' }],
			}, metadata);
			await connecting;
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequest(replacement, 'reconnect');
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], _meta: metadata } });
			const authenticate = await waitForRequest(replacement, 'authenticate');
			replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
			await waitForConnectedWithin(client);
			assert.deepStrictEqual({
				lookups, state: client.connectionState,
				initialAuthentication: findRequest(transports[0], 'authenticate'),
				token: (authenticate.params as { token: string }).token,
			}, {
				lookups: 2, state: AgentHostClientState.Connected,
				initialAuthentication: undefined, token: 'copilot-sealed.v1.key.ciphertext',
			});
			client.dispose();
		}));

		test('reconnect encrypts cached credentials again with the replacement host key and challenge', async function () {
			this.timeout(20_000);
			const resource = advertisedAgent.protectedResources[0].resource;
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => [{ resource, token: 'raw-provider-token' }],
			});
			const sealed: IMissionControlCredentialSealingRequest[] = [];
			disposables.add(client.registerAuthenticationTokenSealer(async request => {
				sealed.push(request);
				return `copilot-sealed.v1.${request.key.key_id}.ciphertext`;
			}));
			const rootMeta = (keyId: string) => ({ 'copilot.encryptionKeys': [{ keyId, publicKey: 'public-key', use: 'auth-token', algorithm: 'x25519-sealedbox' }] });
			const handshakeMeta = (challenge: string) => ({ 'copilot.encryptionRequired': ['auth-token'], 'copilot.authChallenge': { challenge, required: true } });
			const firstChallenge = '0123456789abcdef0123456789abcdef';
			const nextChallenge = 'abcdef0123456789abcdef0123456789';
			const connecting = client.connect();
			await initializeAdvertised(transports[0], rootMeta('first-key'), handshakeMeta(firstChallenge));
			const authenticate = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
			transports[0].fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
			await connecting;
			transports[0].fireClose();
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'Host restarted' } });
			const initialize = await waitForRequestAtWithin(replacement, 'initialize', 0);
			replacement.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: PROTOCOL_VERSION, serverSeq: 0, _meta: handshakeMeta(nextChallenge),
					snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 0, state: { agents: [advertisedAgent], activeSessions: 0, _meta: rootMeta('replacement-key') } }],
				},
			});
			const restored = await waitForRequestAtWithin(replacement, 'authenticate', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: restored.id, result: {} });
			await waitForConnectedWithin(client);
			assert.deepStrictEqual({
				sealed: sealed.map(request => [request.token, request.key.key_id, request.challenge]),
				tokens: [authenticate, restored].map(request => (request.params as AuthenticateParams).token),
			}, {
				sealed: [['raw-provider-token', 'first-key', firstChallenge], ['raw-provider-token', 'replacement-key', nextChallenge]],
				tokens: ['copilot-sealed.v1.first-key.ciphertext', 'copilot-sealed.v1.replacement-key.ciphertext'],
			});
		});

		for (const resultType of [ReconnectResultType.Replay, ReconnectResultType.Snapshot]) {
			test(`${resultType} recovery seals cached credentials with the new connection challenge`, async function () {
				this.timeout(20_000);
				const resource = advertisedAgent.protectedResources[0].resource;
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
					resolveAdvertisedAuthentication: async () => [{ resource, token: 'cached-raw-token' }],
				});
				const challenges: (string | undefined)[] = [];
				disposables.add(client.registerAuthenticationTokenSealer(async request => {
					challenges.push(request.challenge);
					return 'copilot-sealed.v1.key.ciphertext';
				}));
				const firstChallenge = '0123456789abcdef0123456789abcdef';
				const nextChallenge = 'abcdef0123456789abcdef0123456789';
				const metadata = (challenge: string) => ({ 'copilot.encryptionRequired': ['auth-token'], 'copilot.authChallenge': { challenge, required: true } });
				const rootMeta = { 'copilot.encryptionKeys': [{ keyId: 'key', publicKey: 'public-key', use: 'auth-token', algorithm: 'x25519-sealedbox' }] };
				const connecting = client.connect();
				await initializeAdvertised(transports[0], rootMeta, metadata(firstChallenge));
				const authenticate = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
				transports[0].fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
				await connecting;
				transports[0].fireClose();
				const replacement = await waitForTransport(transports, 1);
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
				replacement.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: resultType === ReconnectResultType.Replay
						? { type: resultType, actions: [], missing: [], _meta: metadata(nextChallenge) }
						: { type: resultType, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 0, state: { agents: [advertisedAgent], activeSessions: 0, _meta: rootMeta } }], _meta: metadata(nextChallenge) },
				});
				const restored = await waitForRequestAtWithin(replacement, 'authenticate', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: restored.id, result: {} });
				await waitForConnectedWithin(client);
				assert.deepStrictEqual(challenges, [firstChallenge, nextChallenge]);
			});
		}

		for (const recovery of ['replay', 'snapshot', 'fresh initialize'] as const) {
			test(`Mission Control ${recovery} reseals provider and targeted MCP credentials with the current challenge`, async function () {
				this.timeout(20_000);
				const resource = advertisedAgent.protectedResources[0].resource;
				const sealed: IMissionControlCredentialSealingRequest[] = [];
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
					resolveInitialAuthentication: async () => ({ resource, token: 'identity-token' }),
					sealAuthenticationToken: async request => {
						sealed.push(request);
						return `copilot-sealed.v1.${request.key.key_id}.ciphertext`;
					},
				}, undefined, AgentHostClientConnectionKind.MissionControl);
				const firstChallenge = '0123456789abcdef0123456789abcdef';
				const nextChallenge = 'abcdef0123456789abcdef0123456789';
				const metadata = (challenge: string) => ({ 'copilot.encryptionRequired': ['auth-token', 'mcp-auth-token'], 'copilot.authChallenge': { challenge, required: true } });
				const rootMeta = { 'copilot.encryptionKeys': ['auth-token', 'mcp-auth-token'].map(use => ({ keyId: use, publicKey: 'public-key', use, algorithm: 'x25519-sealedbox' })) };
				const root = { agents: [advertisedAgent], activeSessions: 0, _meta: rootMeta };
				const acknowledgeRoot = async (transport: TestClientProtocolTransport, index: number) => {
					const subscription = await waitForRequestAtWithin(transport, 'subscribe', index);
					transport.fireMessage({ jsonrpc: '2.0', id: subscription.id, result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: 0, state: root } } });
				};
				const connecting = client.connect();
				await initializeAdvertised(transports[0], rootMeta, metadata(firstChallenge));
				const first = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
				transports[0].fireMessage({ jsonrpc: '2.0', id: first.id, result: {} });
				await acknowledgeRoot(transports[0], 0);
				await connecting;
				const target = { kind: AuthenticateTargetKind.McpServer as const, session: 'opaque-session://tenant/id', customizationId: 'mcp/server' };
				const authenticatingMcp = client.authenticate({ resource, target, token: 'mcp-token' });
				const mcp = await waitForRequestAtWithin(transports[0], 'authenticate', 1);
				transports[0].fireMessage({ jsonrpc: '2.0', id: mcp.id, result: {} });
				await acknowledgeRoot(transports[0], 1);
				await authenticatingMcp;
				transports[0].fireClose();
				const replacement = await waitForTransport(transports, 1);
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
				if (recovery === 'fresh initialize') {
					replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'Host restarted' } });
					const initialize = await waitForRequestAtWithin(replacement, 'initialize', 0);
					replacement.fireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, _meta: metadata(nextChallenge), snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 0, state: root }] } });
				} else {
					replacement.fireMessage({
						jsonrpc: '2.0', id: reconnect.id,
						result: recovery === 'replay'
							? { type: ReconnectResultType.Replay, actions: [], missing: [], _meta: metadata(nextChallenge) }
							: { type: ReconnectResultType.Snapshot, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 0, state: root }], _meta: metadata(nextChallenge) },
					});
				}
				const provider = await waitForRequestAtWithin(replacement, 'authenticate', 0);
				assert.strictEqual(replacement.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'authenticate').length, 1);
				replacement.fireMessage({ jsonrpc: '2.0', id: provider.id, result: {} });
				const restoredMcp = await waitForRequestAtWithin(replacement, 'authenticate', 1);
				replacement.fireMessage({ jsonrpc: '2.0', id: restoredMcp.id, result: {} });
				await acknowledgeRoot(replacement, 0);
				await waitForConnectedWithin(client);
				assert.deepStrictEqual({
					sealed: sealed.map(request => [request.token, request.key.use, request.challenge]),
					target: (restoredMcp.params as AuthenticateParams).target,
				}, {
					sealed: [
						['identity-token', 'auth-token', firstChallenge], ['mcp-token', 'mcp-auth-token', firstChallenge],
						['identity-token', 'auth-token', nextChallenge], ['mcp-token', 'mcp-auth-token', nextChallenge],
					],
					target,
				});
			});
		}

		test('transport closure during reconnect sealing retries without waiting for encryption', async function () {
			this.timeout(20_000);
			const resource = advertisedAgent.protectedResources[0].resource;
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => [{ resource, token: 'raw-token' }],
			});
			const blocked = new DeferredPromise<string>();
			const sealing = new DeferredPromise<void>();
			let calls = 0;
			disposables.add(client.registerAuthenticationTokenSealer(() => {
				if (++calls === 2) {
					sealing.complete();
					return blocked.p;
				}
				return Promise.resolve('copilot-sealed.v1.key.ciphertext');
			}));
			const rootMeta = { 'copilot.encryptionKeys': [{ keyId: 'key', publicKey: 'public-key', use: 'auth-token', algorithm: 'x25519-sealedbox' }] };
			const metadata = { 'copilot.encryptionRequired': ['auth-token'], 'copilot.authChallenge': { challenge: '0123456789abcdef0123456789abcdef', required: true } };
			const connecting = client.connect();
			await initializeAdvertised(transports[0], rootMeta, metadata);
			const first = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
			transports[0].fireMessage({ jsonrpc: '2.0', id: first.id, result: {} });
			await connecting;
			transports[0].fireClose();
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], _meta: metadata } });
			await sealing.p;
			replacement.fireClose();
			const retry = await waitForTransport(transports, 2);
			retry.connectDeferred.complete();
			const retried = await waitForRequestAtWithin(retry, 'reconnect', 0);
			retry.fireMessage({ jsonrpc: '2.0', id: retried.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], _meta: metadata } });
			const authentication = await waitForRequestAtWithin(retry, 'authenticate', 0);
			retry.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
			await waitForConnectedWithin(client);
			blocked.complete('copilot-sealed.v1.key.stale');
			await flushMicrotasks();
			assert.deepStrictEqual({
				closedTransportAuthentications: replacement.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'authenticate').length,
				state: client.connectionState,
			}, { closedTransportAuthentications: 0, state: AgentHostClientState.Connected });
		});

		test('an optional cached credential encryption failure does not abort reconnect', async function () {
			this.timeout(20_000);
			const resource = advertisedAgent.protectedResources[0].resource;
			const optionalResource = 'https://optional.example.test';
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => [{ resource, token: 'required-token' }],
			});
			let failOptional = false;
			disposables.add(client.registerAuthenticationTokenSealer(async request => {
				if (failOptional && request.resource === optionalResource) {
					throw new Error('Optional encryption failed');
				}
				return 'copilot-sealed.v1.key.ciphertext';
			}));
			const rootMeta = { 'copilot.encryptionKeys': ['auth-token', 'mcp-auth-token'].map(use => ({ keyId: 'key', publicKey: 'public-key', use, algorithm: 'x25519-sealedbox' })) };
			const metadata = { 'copilot.encryptionRequired': ['auth-token', 'mcp-auth-token'] };
			const connecting = client.connect();
			await initializeAdvertised(transports[0], rootMeta, metadata, [{
				...advertisedAgent,
				protectedResources: [...advertisedAgent.protectedResources, { resource: optionalResource, required: false }],
			}]);
			const first = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
			transports[0].fireMessage({ jsonrpc: '2.0', id: first.id, result: {} });
			await connecting;
			const optional = client.authenticate({ resource: optionalResource, token: 'optional-token' });
			const optionalRequest = await waitForRequestAtWithin(transports[0], 'authenticate', 1);
			transports[0].fireMessage({ jsonrpc: '2.0', id: optionalRequest.id, result: {} });
			await optional;
			failOptional = true;
			transports[0].fireClose();
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], _meta: metadata } });
			const required = await waitForRequestAtWithin(replacement, 'authenticate', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: required.id, result: {} });
			await waitForConnectedWithin(client);
			assert.deepStrictEqual({
				state: client.connectionState,
				cached: [...client['_authentication'].values()].map(value => value.params.resource),
			}, { state: AgentHostClientState.Connected, cached: [resource] });
		});

		test('revocation during reconnect sealing cancels restore before the old credential is sent', async function () {
			this.timeout(20_000);
			const resource = advertisedAgent.protectedResources[0].resource;
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => [{ resource, token: 'old-token' }],
			});
			const blocked = new DeferredPromise<string>();
			const sealing = new DeferredPromise<void>();
			let calls = 0;
			disposables.add(client.registerAuthenticationTokenSealer(() => {
				if (++calls > 1) {
					sealing.complete();
					return blocked.p;
				}
				return Promise.resolve('copilot-sealed.v1.key.ciphertext');
			}));
			const rootMeta = { 'copilot.encryptionKeys': [{ keyId: 'key', publicKey: 'public-key', use: 'auth-token', algorithm: 'x25519-sealedbox' }] };
			const metadata = { 'copilot.encryptionRequired': ['auth-token'] };
			const connecting = client.connect();
			await initializeAdvertised(transports[0], rootMeta, metadata);
			const first = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
			transports[0].fireMessage({ jsonrpc: '2.0', id: first.id, result: {} });
			await connecting;
			transports[0].fireClose();
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], _meta: metadata } });
			await sealing.p;
			const revoking = client.authenticate({ resource, token: '' });
			const request = await waitForRequestAtWithin(replacement, 'authenticate', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
			await revoking;
			blocked.complete('copilot-sealed.v1.key.stale');
			await flushMicrotasks();
			assert.deepStrictEqual({
				tokens: replacement.sentMessages.filter((message): message is JsonRpcRequest => hasKey(message, { id: true, method: true }) && message.method === 'authenticate')
					.map(message => (message.params as AuthenticateParams).token),
				cached: [...client['_authentication'].values()],
				state: client.connectionState,
			}, { tokens: [''], cached: [], state: AgentHostClientState.Connected });
		});

		test('advertised authentication gates all protected requests until every credential is acknowledged', async () => {
			const credentials = new DeferredPromise<readonly AuthenticateParams[]>();
			const resolving = new DeferredPromise<void>();
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined, {
				resolveAdvertisedAuthentication: async agents => {
					assert.deepStrictEqual(agents, [advertisedAgent]);
					resolving.complete();
					return credentials.p;
				},
			});
			const transport = transports[0];
			const connecting = client.connect();
			await initializeAdvertised(transport);
			await resolving.p;
			const subscribing = client.subscribe(URI.parse('ahp-session:/ordinary-session'));
			const stateBeforeCredentials = client.connectionState;
			await credentials.complete(advertisedAgent.protectedResources.map(resource => ({
				resource: resource.resource, scopes: resource.scopes_supported, token: 'existing-token',
			})));
			const first = await waitForRequestAtWithin(transport, 'authenticate', 0);
			const second = await waitForRequestAtWithin(transport, 'authenticate', 1);
			transport.fireMessage({ jsonrpc: '2.0', id: first.id, result: {} });
			await flushMicrotasks();
			const stateAfterOneCredential = client.connectionState;
			const subscribedBeforeAuthentication = findRequest(transport, 'subscribe') !== undefined;
			transport.fireMessage({ jsonrpc: '2.0', id: second.id, result: {} });
			await connecting;
			const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { snapshot: { resource: 'ahp-session:/ordinary-session', fromSeq: 0, state: {} } } });
			await subscribing;
			assert.deepStrictEqual({ stateBeforeCredentials, stateAfterOneCredential, subscribedBeforeAuthentication, state: client.connectionState }, {
				stateBeforeCredentials: AgentHostClientState.Connecting,
				stateAfterOneCredential: AgentHostClientState.Connecting,
				subscribedBeforeAuthentication: false,
				state: AgentHostClientState.Connected,
			});
		});

		test('unavailable advertised authentication retries without publishing a ready or incompatible connection', async () => {
			let ready = false;
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => {
					if (!ready) {
						throw new AgentHostAuthenticationPendingError('https://api.example.com');
					}
					return [{ resource: 'https://api.example.com', token: 'available-token' }];
				},
			});
			const connecting = assert.rejects(client.connect(), AgentHostAuthenticationPendingError);
			await initializeAdvertised(transports[0]);
			await connecting;
			const pendingState = client.connectionState;
			ready = true;
			const reconnected = Event.toPromise(client.onDidReconnect);
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			const authenticate = await waitForRequestAtWithin(replacement, 'authenticate', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
			await reconnected;
			assert.deepStrictEqual({ pendingState, state: client.connectionState }, {
				pendingState: AgentHostClientState.Reconnecting, state: AgentHostClientState.Connected,
			});
		});

		for (const lateCredentials of [false, true]) {
			test(`replacement transport loss aborts advertised credential lookup (lateCredentials=${lateCredentials})`, async () => {
				const blocked = new DeferredPromise<readonly AuthenticateParams[]>();
				const resolving = new DeferredPromise<void>();
				let resolutions = 0;
				const credential = { resource: advertisedAgent.protectedResources[0].resource, scopes: ['read'], token: 'fresh-token' };
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
					resolveAdvertisedAuthentication: async () => {
						if (++resolutions === 1) {
							return [];
						}
						if (resolutions === 2) {
							resolving.complete();
							return blocked.p;
						}
						return [credential];
					},
				});
				const connecting = client.connect();
				await initializeAdvertised(transports[0]);
				await connecting;
				const reconnected = Event.toPromise(client.onDidReconnect);
				const firstRecovery = await beginRecovery(client, transports);
				firstRecovery.transport.fireMessage({ jsonrpc: '2.0', id: firstRecovery.request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await resolving.p;
				firstRecovery.transport.fireClose();
				try {
					const replacement = await raceTimeout(waitForTransport(transports, 2), 1_000);
					assert.ok(replacement, 'Transport loss must release credential lookup and schedule another attempt');
					await blocked.complete(lateCredentials ? [{ ...credential, token: 'stale-token' }] : []);
					replacement.connectDeferred.complete();
					const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
					replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
					const authenticate = await waitForRequestAtWithin(replacement, 'authenticate', 0);
					replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
					await reconnected;
					assert.deepStrictEqual({
						oldAuthenticate: findRequest(firstRecovery.transport, 'authenticate'),
						token: (authenticate.params as AuthenticateParams).token,
						state: client.connectionState,
					}, { oldAuthenticate: undefined, token: 'fresh-token', state: AgentHostClientState.Connected });
				} finally {
					client.dispose();
					await blocked.complete([]);
				}
			});
		}

		test('watchdog invalidation aborts a pending advertised credential lookup and retries', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const blocked = new DeferredPromise<readonly AuthenticateParams[]>();
			const resolving = new DeferredPromise<void>();
			let resolutions = 0;
			const credential = { resource: advertisedAgent.protectedResources[0].resource, scopes: ['read'], token: 'fresh-token' };
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, { hasHighLoad: () => false }, undefined, {
				resolveAdvertisedAuthentication: async () => {
					if (++resolutions === 1) {
						return [];
					}
					if (resolutions === 2) {
						resolving.complete();
						return blocked.p;
					}
					return [credential];
				},
			});
			try {
				const connecting = client.connect();
				await initializeAdvertised(transports[0]);
				await connecting;
				const reconnected = Event.toPromise(client.onDidReconnect);
				const recovery = await beginRecovery(client, transports);
				recovery.transport.fireMessage({ jsonrpc: '2.0', id: recovery.request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await resolving.p;
				await timeout(30_000);
				assert.strictEqual(transports.length, 3, 'Watchdog invalidation must release credential lookup without waiting for the provider');
				await blocked.complete([{ ...credential, token: 'stale-token' }]);
				const replacement = transports[2];
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				const authenticate = await waitForRequestAtWithin(replacement, 'authenticate', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
				await reconnected;
				assert.deepStrictEqual({ token: (authenticate.params as AuthenticateParams).token, state: client.connectionState }, {
					token: 'fresh-token', state: AgentHostClientState.Connected,
				});
			} finally {
				client.dispose();
				await blocked.complete([]);
			}
		}));

		for (const cached of [false, true]) {
			test(`required advertised authentication host faults retry before readiness (cached=${cached})`, async () => {
				const credential = { resource: advertisedAgent.protectedResources[0].resource, scopes: ['read'], token: 'existing-token' };
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
					resolveAdvertisedAuthentication: async () => [credential],
				});
				const connecting = client.connect();
				const initialRejected = cached ? undefined : assert.rejects(connecting, /transient authentication fault/);
				await initializeAdvertised(transports[0]);
				const initialAuthenticate = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
				let failedTransport = transports[0];
				let failedRequest = initialAuthenticate;
				if (cached) {
					transports[0].fireMessage({ jsonrpc: '2.0', id: initialAuthenticate.id, result: {} });
					await connecting;
					const recovery = await beginRecovery(client, transports);
					recovery.transport.fireMessage({ jsonrpc: '2.0', id: recovery.request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
					failedTransport = recovery.transport;
					failedRequest = await waitForRequestAtWithin(failedTransport, 'authenticate', 0);
				}
				failedTransport.fireMessage({ jsonrpc: '2.0', id: failedRequest.id, error: { code: JsonRpcErrorCodes.InternalError, message: 'transient authentication fault' } });
				await initialRejected;
				await flushMicrotasks();
				const stateAfterFault = client.connectionState;
				const reconnected = Event.toPromise(client.onDidReconnect);
				const replacement = await raceTimeout(waitForTransport(transports, cached ? 2 : 1), 1_000);
				assert.ok(replacement, 'Authentication host faults must schedule another attempt');
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				const authentication = await waitForRequestAtWithin(replacement, 'authenticate', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
				await reconnected;
				assert.deepStrictEqual({ stateAfterFault, token: (authentication.params as AuthenticateParams).token, state: client.connectionState }, {
					stateAfterFault: AgentHostClientState.Reconnecting, token: credential.token, state: AgentHostClientState.Connected,
				});
			});
		}

		test('required credentials that expire during another resource lookup are refreshed before recovery becomes ready', async () => {
			const clock = sinon.useFakeTimers({ toFake: ['Date'] });
			const blocked = new DeferredPromise<readonly AuthenticateParams[]>();
			const resolving = new DeferredPromise<void>();
			let resolutions = 0;
			const first = { resource: advertisedAgent.protectedResources[0].resource, scopes: ['read'], token: 'expiring-token', expiresIn: 1 };
			const second = { resource: advertisedAgent.protectedResources[1].resource, scopes: ['repo'], token: 'second-token' };
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => {
					if (++resolutions === 1) {
						return [first];
					}
					if (resolutions === 2) {
						resolving.complete();
						return blocked.p;
					}
					return [{ ...first, token: 'refreshed-token', expiresIn: 60 }];
				},
			});
			try {
				const connecting = client.connect();
				await initializeAdvertised(transports[0]);
				const initial = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
				transports[0].fireMessage({ jsonrpc: '2.0', id: initial.id, result: {} });
				await connecting;
				const reconnected = Event.toPromise(client.onDidReconnect);
				const recovery = await beginRecovery(client, transports);
				recovery.transport.fireMessage({ jsonrpc: '2.0', id: recovery.request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await resolving.p;
				clock.tick(1_500);
				await blocked.complete([second]);
				await flushMicrotasks();
				const pendingAuthentication = findRequest(recovery.transport, 'authenticate');
				if (pendingAuthentication) {
					recovery.transport.fireMessage({ jsonrpc: '2.0', id: pendingAuthentication.id, result: {} });
					await flushMicrotasks();
				}
				const stateAfterExpiry = client.connectionState;
				const replacement = await raceTimeout(waitForTransport(transports, 2), 1_000);
				assert.ok(replacement, 'Expired required credentials must restart authentication before readiness');
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				const tokens: string[] = [];
				for (let index = 0; index < 2; index++) {
					const authentication = await waitForRequestAtWithin(replacement, 'authenticate', index);
					tokens.push((authentication.params as AuthenticateParams).token);
					replacement.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
				}
				await reconnected;
				assert.deepStrictEqual({ stateAfterExpiry, tokens: tokens.sort(), state: client.connectionState }, {
					stateAfterExpiry: AgentHostClientState.Reconnecting,
					tokens: ['refreshed-token', 'second-token'],
					state: AgentHostClientState.Connected,
				});
			} finally {
				client.dispose();
				await blocked.complete([]);
				clock.restore();
			}
		});

		for (const closeTransport of [false, true]) {
			test(`a stalled required authentication lookup is released by client disposal (closeTransport=${closeTransport})`, async () => {
				const blocked = new DeferredPromise<readonly AuthenticateParams[]>();
				const started = new DeferredPromise<void>();
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
					resolveAdvertisedAuthentication: () => {
						started.complete();
						return blocked.p;
					},
				});
				const connecting = assert.rejects(client.connect());
				await initializeAdvertised(transports[0]);
				await started.p;
				const subscribing = assert.rejects(client.subscribe(URI.parse('ahp-session:/blocked-authentication')));
				const beforeClose = client.connectionState;
				if (closeTransport) {
					transports[0].fireClose();
				}
				const beforeDispose = client.connectionState;
				client.dispose();
				await Promise.all([connecting, subscribing]);
				await blocked.complete([]);
				assert.deepStrictEqual({
					beforeClose, beforeDispose, finalState: client.connectionState,
					subscribeSent: transports.some(transport => findRequest(transport, 'subscribe') !== undefined),
				}, {
					beforeClose: AgentHostClientState.Connecting,
					beforeDispose: closeTransport ? AgentHostClientState.Reconnecting : AgentHostClientState.Connecting,
					finalState: AgentHostClientState.Closed,
					subscribeSent: false,
				});
			});
		}

		test('unavailable required authentication exhausts the retry budget without issuing protected requests', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const policy = { ...immediateReconnectPolicy, maxAttempts: 2 };
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, undefined, undefined, {
				resolveAdvertisedAuthentication: async () => { throw new AgentHostAuthenticationPendingError('https://api.example.com'); },
			});
			const closed = Event.toPromise(client.onDidFatalClose);
			const connecting = assert.rejects(client.connect(), AgentHostAuthenticationPendingError);
			const subscribing = assert.rejects(client.subscribe(URI.parse('ahp-session:/unavailable-authentication')));
			await initializeAdvertised(transports[0]);
			await connecting;
			for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
				const replacement = await waitForTransport(transports, attempt);
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			}
			const error = await closed;
			await subscribing;
			assert.deepStrictEqual({
				error: error.message, state: client.connectionState, transports: transports.length,
				subscribeSent: transports.some(transport => findRequest(transport, 'subscribe') !== undefined),
			}, {
				error: 'Automatic reconnect gave up after 2 attempts.',
				state: AgentHostClientState.Closed, transports: 3, subscribeSent: false,
			});
		}));

		for (const rejected of [false, true]) {
			test(`advertised authentication preserves reconnect credentials and removes rejected entries (rejected=${rejected})`, async () => {
				let resolutions = 0;
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy, undefined, undefined, {
					resolveAdvertisedAuthentication: async agents => {
						resolutions++;
						return agents.flatMap(agent => agent.protectedResources ?? []).map(resource => ({
							resource: resource.resource, scopes: resource.scopes_supported, token: 'resolved-token',
						}));
					},
				});
				const connecting = client.connect();
				await initializeAdvertised(transports[0]);
				for (let index = 0; index < 2; index++) {
					const request = await waitForRequestAtWithin(transports[0], 'authenticate', index);
					transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, ...(rejected ? { error: { code: -32602, message: 'credential rejected' } } : { result: {} }) });
				}
				await connecting;
				const readyState = client.connectionState;
				const rotating = client.authenticate({ resource: advertisedAgent.protectedResources[0].resource, scopes: ['read'], token: 'rotated-token' });
				const rotation = await waitForRequestAtWithin(transports[0], 'authenticate', 2);
				transports[0].fireMessage({ jsonrpc: '2.0', id: rotation.id, result: {} });
				await rotating;
				const reconnected = Event.toPromise(client.onDidReconnect);
				transports[0].fireClose();
				const replacement = await waitForTransport(transports, 1);
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
				replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				const tokens: string[] = [];
				for (let index = 0; index < 2; index++) {
					const request = await waitForRequestAtWithin(replacement, 'authenticate', index);
					tokens.push((request.params as AuthenticateParams).token);
					replacement.fireMessage({ jsonrpc: '2.0', id: request.id, result: {} });
				}
				await reconnected;
				assert.deepStrictEqual({ readyState, resolutions, tokens: tokens.sort() }, {
					readyState: AgentHostClientState.Connected,
					resolutions: rejected ? 2 : 1,
					tokens: ['resolved-token', 'rotated-token'],
				});
			});
		}

		test('late authentication does not retry an existing session subscription that failed before authentication', async () => {
			const { client, transports } = createFactoryClient();
			const transport = transports[0];
			await completeHandshake(transport, client.connect());
			const resource = URI.parse('ahp-session:/ordinary-existing-session');
			const reference = disposables.add(client.getSubscription(StateComponents.Session, resource, 'test'));
			const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: subscribe.id,
				error: { code: -32007, message: 'authentication required for https://api.github.com' },
			});
			await flushMicrotasks();
			const authentication = client.authenticate({ resource: 'https://api.github.com', token: 'test-token' });
			const authenticate = await waitForRequestAtWithin(transport, 'authenticate', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
			await authentication;
			await flushMicrotasks();
			assert.deepStrictEqual({
				connectionState: client.connectionState,
				subscriptionError: reference.object.value instanceof Error ? reference.object.value.message : undefined,
				subscriptions: transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'subscribe').length,
			}, {
				connectionState: AgentHostClientState.Connected,
				subscriptionError: 'authentication required for https://api.github.com',
				subscriptions: 1,
			});
		});

		test('initial authentication gates existing session subscriptions until authentication succeeds', async () => {
			const credentials = new DeferredPromise<AuthenticateParams>();
			const resolving = new DeferredPromise<void>();
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined, {
				resolveInitialAuthentication: () => {
					resolving.complete();
					return credentials.p;
				},
			});
			const transport = transports[0];
			const connecting = client.connect();
			transport.connectDeferred.complete();
			const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
			});
			await resolving.p;
			const subscribing = client.subscribe(URI.parse('ahp-session:/ordinary-existing-session'));
			const stateBeforeAuthentication = client.connectionState;
			const subscriptionBeforeAuthentication = findRequest(transport, 'subscribe') !== undefined;
			await credentials.complete({ resource: 'https://api.github.com', token: 'test-token' });
			const authenticate = await waitForRequestAtWithin(transport, 'authenticate', 0);
			const subscriptionBeforeAcknowledgement = findRequest(transport, 'subscribe') !== undefined;
			transport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
			await connecting;
			const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: subscribe.id,
				result: { snapshot: { resource: 'ahp-session:/ordinary-existing-session', fromSeq: 0, state: {} } },
			});
			await subscribing;
			assert.deepStrictEqual({
				stateBeforeAuthentication,
				subscriptionBeforeAuthentication,
				subscriptionBeforeAcknowledgement,
				state: client.connectionState,
			}, {
				stateBeforeAuthentication: AgentHostClientState.Connecting,
				subscriptionBeforeAuthentication: false,
				subscriptionBeforeAcknowledgement: false,
				state: AgentHostClientState.Connected,
			});
		});

		test('refreshes the brokered ticket before opening a replacement transport', async () => {
			const prepared = new DeferredPromise<void>();
			const release = new DeferredPromise<void>();
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 }, undefined, async () => {
				await prepared.complete();
				await release.p;
			});
			await completeHandshake(transports[0], client.connect());
			transports[0].fireClose();
			await prepared.p;
			assert.strictEqual(transports.length, 1);
			await release.complete();
			const recovered = await waitForTransport(transports, 1);
			recovered.connectDeferred.complete();
			const request = await waitForRequest(recovered, 'reconnect');
			recovered.fireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client);
			assert.strictEqual(transports.length, 2);
		});

		test('disposing during ticket preparation cannot create another transport', async () => {
			const prepared = new DeferredPromise<void>();
			const release = new DeferredPromise<void>();
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 }, undefined, async () => {
				await prepared.complete();
				await release.p;
			});
			await completeHandshake(transports[0], client.connect());
			transports[0].fireClose();
			await prepared.p;
			client.dispose();
			await release.complete();
			await timeout(0);
			assert.strictEqual(transports.length, 1);
		});
		async function beginRecovery(client: AgentHostProtocolClient, transports: TestClientProtocolTransport[]) {
			const index = transports.length;
			transports[index - 1].fireClose();
			assert.ok(client.reconnectNow());
			await flushMicrotasks();
			assert.strictEqual(transports.length, index + 1);
			const transport = transports[index];
			transport.connectDeferred.complete();
			const request = await waitForRequestAtWithin(transport, 'reconnect', 0);
			return { transport, request };
		}

		test('re-forwards the latest requested configuration after reconnect', async () => {
			const { client, transports, configurationService } = createFactoryClient();
			await configurationService.setUserConfiguration(SYNC_SETTING_A, true);
			await completeHandshake(transports[0], client.connect());

			const { transport, request } = await beginRecovery(client, transports);
			await configurationService.setUserConfiguration(SYNC_SETTING_A, false);
			fireConfigurationChange(configurationService, SYNC_SETTING_A);
			const whileDisconnected = findOptionalRootConfigValue(transport.sentMessages, SYNC_CONFIG_KEY_A);
			const reconnected = Event.toPromise(Event.filter(client.onDidChangeConnectionState, state => state === AgentHostClientState.Connected));
			transport.fireMessage({
				jsonrpc: '2.0', id: request.id,
				result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
			});
			await reconnected;

			assert.deepStrictEqual({
				initialConnection: findRootConfigValue(transports[0].sentMessages, SYNC_CONFIG_KEY_A),
				whileDisconnected,
				reconnected: findRootConfigValue(transport.sentMessages, SYNC_CONFIG_KEY_A),
			}, {
				initialConnection: true,
				whileDisconnected: undefined,
				reconnected: false,
			});
		});

		test('mirrors configuration that changes after initialize while the handshake is still authenticating', async () => {
			// A remote window rescopes the proxy settings once it knows the remote environment, which can be mid-handshake.
			const credentials = new DeferredPromise<AuthenticateParams>();
			const resolving = new DeferredPromise<void>();
			const { client, transports, configurationService } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined, {
				resolveInitialAuthentication: () => {
					resolving.complete();
					return credentials.p;
				},
			});
			await configurationService.setUserConfiguration(SYNC_SETTING_A, true);
			const transport = transports[0];
			const connecting = client.connect();
			transport.connectDeferred.complete();
			const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
			});
			await resolving.p;
			const pushedOnInitialize = findRootConfigValue(transport.sentMessages, SYNC_CONFIG_KEY_A);
			await configurationService.setUserConfiguration(SYNC_SETTING_A, false);
			fireConfigurationChange(configurationService, SYNC_SETTING_A);
			const duringHandshake = { state: client.connectionState, mirrored: getRootConfig(findLastRootConfigNotification(transport.sentMessages, SYNC_CONFIG_KEY_A))[SYNC_CONFIG_KEY_A] };
			await credentials.complete({ resource: 'https://api.github.com', token: 'test-token' });
			const authenticate = await waitForRequestAtWithin(transport, 'authenticate', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
			await connecting;

			assert.deepStrictEqual({ pushedOnInitialize, duringHandshake, state: client.connectionState }, {
				pushedOnInitialize: true,
				duringHandshake: { state: AgentHostClientState.Connecting, mirrored: false },
				state: AgentHostClientState.Connected,
			});
		});

		test('reports the current availability to connection state listeners', async () => {
			const { client, transports } = createFactoryClient();
			await completeHandshake(transports[0], client.connect());
			const observed: { state: AgentHostClientState; available: boolean }[] = [];
			// Registered before anything observes the availability, like the remote host service that rewires sessions providers.
			disposables.add(client.onDidChangeConnectionState(state => observed.push({ state, available: client.connectionAvailable.get() })));
			disposables.add(autorun(reader => client.connectionAvailable.read(reader)));

			const { transport, request } = await beginRecovery(client, transports);
			const reconnected = Event.toPromise(Event.filter(client.onDidChangeConnectionState, state => state === AgentHostClientState.Connected));
			transport.fireMessage({
				jsonrpc: '2.0', id: request.id,
				result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
			});
			await reconnected;

			assert.deepStrictEqual(observed, [
				{ state: AgentHostClientState.Reconnecting, available: false },
				{ state: AgentHostClientState.Connected, available: true },
			]);
		});

		test('re-forwards the legacy Dynamic Auto Tiers value to a remote after reconnect', async () => {
			const { client, transports } = createFactoryClient();
			await completeHandshake(transports[0], client.connect());

			const { transport, request } = await beginRecovery(client, transports);
			const whileDisconnected = getDynamicAutoTiersUpdates(transport.sentMessages);
			const reconnected = Event.toPromise(Event.filter(client.onDidChangeConnectionState, state => state === AgentHostClientState.Connected));
			transport.fireMessage({
				jsonrpc: '2.0', id: request.id,
				result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
			});
			await reconnected;

			assert.deepStrictEqual({
				initialConnection: getDynamicAutoTiersUpdates(transports[0].sentMessages),
				whileDisconnected,
				reconnected: getDynamicAutoTiersUpdates(transport.sentMessages),
			}, {
				initialConnection: [true],
				whileDisconnected: [],
				reconnected: [true],
			});
		});

		for (const recovery of ['replay', 'snapshot', 'freshInitialize'] as const) {
			for (const supported of [false, true]) {
				test(`session addressing survives ${recovery} and only new allocations use renegotiated support (${supported})`, async () => {
					const { client, transports } = createFactoryClient();
					const meta = { 'vscode.agentHost': true, [AgentHostSessionUrisCapabilityMetaKey]: supported };
					await completeHandshake(transports[0], client.connect(), meta);
					const originalCreation = client.createSession({ provider: 'codex' });
					const createRequest = await waitForRequestAtWithin(transports[0], 'createSession', 0);
					transports[0].fireMessage({ jsonrpc: '2.0', id: createRequest.id, result: null });
					const original = await originalCreation;
					const originalDefaultChat = buildDefaultChatUri(original);
					const state = { provider: 'codex', lifecycle: 'ready', defaultChat: originalDefaultChat };
					const ref = disposables.add(client.getSubscription<{ defaultChat: string }>(StateComponents.Session, original, 'test'));
					const subscribe = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
					transports[0].fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { snapshot: { resource: original.toString(), fromSeq: 5, state } } });
					await flushMicrotasks();

					const { transport, request } = await beginRecovery(client, transports);
					const snapshots = [{ resource: original.toString(), fromSeq: 5, state }];
					let initializeSubscriptions: string[] | undefined;
					const reconnected = Event.toPromise(Event.filter(client.onDidChangeConnectionState, value => value === AgentHostClientState.Connected));
					if (recovery === 'freshInitialize') {
						transport.fireMessage({ jsonrpc: '2.0', id: request.id, error: { code: AhpErrorCodes.NotFound, message: 'client not found' } });
						const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
						initializeSubscriptions = (initialize.params as { initialSubscriptions: string[] }).initialSubscriptions;
						transport.fireMessage({
							jsonrpc: '2.0', id: initialize.id,
							result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 5, snapshots: snapshots.filter(snapshot => initializeSubscriptions?.includes(snapshot.resource)), _meta: { ...meta, [AgentHostSessionUrisCapabilityMetaKey]: !supported } },
						});
					} else {
						transport.fireMessage({
							jsonrpc: '2.0', id: request.id,
							result: recovery === 'replay' ? { type: ReconnectResultType.Replay, actions: [], missing: [] } : { type: ReconnectResultType.Snapshot, snapshots },
						});
					}
					await reconnected;
					const nextCreation = client.createSession({ provider: 'codex' });
					const nextRequest = await waitForRequestAtWithin(transport, 'createSession', 0);
					transport.fireMessage({ jsonrpc: '2.0', id: nextRequest.id, result: null });
					const next = await nextCreation;
					const retained = ref.object.value;
					assert.ok(retained && !(retained instanceof Error));
					assert.deepStrictEqual({
						originalScheme: original.scheme,
						retainedDefaultChat: retained.defaultChat,
						reconnectSubscriptions: (request.params as { subscriptions: string[] }).subscriptions,
						initializeSubscriptions,
						nextScheme: next.scheme,
					}, {
						originalScheme: supported ? 'ahp-session' : 'codex',
						retainedDefaultChat: originalDefaultChat,
						reconnectSubscriptions: [ROOT_STATE_URI, original.toString()],
						initializeSubscriptions: recovery === 'freshInitialize' ? [ROOT_STATE_URI, original.toString()] : undefined,
						nextScheme: (recovery === 'freshInitialize' ? !supported : supported) ? 'ahp-session' : 'codex',
					});
				});
			}
		}

		test('lifecycle diagnostic state distinguishes failed responses and resets on replacement transport', () => runWithFakedTimers({}, async () => {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
			const initial = client.getConnectionDiagnosticState();
			await completeHandshake(transports[0], client.connect());
			await timeout(25);
			const beforeFailure = client.getConnectionDiagnosticState();
			const failed = assert.rejects(client.listSessions(), /authorization unavailable/);
			const request = await waitForRequestAtWithin(transports[0], 'listSessions', 0);
			transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, error: { code: -32007, message: 'authorization unavailable' } });
			await failed;
			const afterFailure = client.getConnectionDiagnosticState();
			transports[0].fireClose();
			client.reconnectNow();
			const replacement = await waitForTransport(transports, 1);
			const whileReconnecting = client.getConnectionDiagnosticState();
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client);
			const recovered = client.getConnectionDiagnosticState();
			client.dispose();
			assert.deepStrictEqual({
				initial: [initial.connectionState, initial.lastSuccessfulResponseAgeMs, initial.authenticationRestorePending],
				before: [beforeFailure.connectionState, beforeFailure.lastSuccessfulResponseAgeMs],
				after: [afterFailure.connectionState, afterFailure.lastSuccessfulResponseAgeMs],
				reconnecting: [whileReconnecting.connectionState, whileReconnecting.lastSuccessfulResponseAgeMs, whileReconnecting.reconnectAttempt],
				recovered: [recovered.connectionState, recovered.lastSuccessfulResponseAgeMs, recovered.reconnectScheduled],
				requests: transports.flatMap(transport => transport.sentMessages).filter(message => hasKey(message, { method: true }) && message.method === 'listSessions').length,
			}, {
				initial: ['connecting', undefined, false], before: ['connected', 25], after: ['connected', 25],
				reconnecting: ['reconnecting', undefined, 1], recovered: ['connected', 0, false], requests: 1,
			});
		}));

		test('lifecycle diagnostics preserve opaque session and chat resources without extra protocol requests', () => runWithFakedTimers({}, async () => {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
			const transport = transports[0];
			const diagnostics: IConnectionDiagnosticEvent[] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase.startsWith('session.') || event.phase === 'chat.binding') {
					diagnostics.push(event);
				}
			}));
			await completeHandshake(transport, client.connect());
			const session = URI.parse('other-host:/opaque-session');
			const chat = 'other-chat:/unrelated-chat';
			const creation = client.createSession({ session, provider: 'other' });
			const create = await waitForRequestAtWithin(transport, 'createSession', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: create.id, result: {} });
			const created = await creation;
			const subscription = disposables.add(client.getSubscription(StateComponents.Session, session, 'lifecycle-test'));
			const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: subscribe.id,
				result: {
					snapshot: {
						resource: session.toString(), fromSeq: 0,
						state: {
							...createSessionState({ resource: session.toString(), provider: 'other', title: 'private title', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString() }),
							lifecycle: SessionLifecycle.Ready,
							defaultChat: chat,
							chats: [{ resource: chat, title: 'private chat', origin: { kind: 'user' }, status: SessionStatus.Idle }],
						},
					},
				},
			});
			await flushMicrotasks();
			subscription.dispose();
			const disposal = client.disposeSession(session);
			const dispose = await waitForRequestAtWithin(transport, 'disposeSession', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: dispose.id, result: {} });
			await disposal;
			client.dispose();
			assert.deepStrictEqual({
				created: created.toString(),
				diagnostics: diagnostics.map(event => [event.phase, event.outcome, event.sessionResource, event.chatResource, event.sessionState]),
				logicalOperationsHaveNoAttempt: diagnostics.filter(event => ['session.create', 'session.subscribe', 'session.dispose'].includes(event.phase)).every(event => event.attemptId === undefined),
				privateContent: JSON.stringify(diagnostics).includes('private'),
				requests: transport.sentMessages.filter(message => hasKey(message, { method: true }) && ['createSession', 'subscribe', 'disposeSession'].includes(message.method)).length,
			}, {
				created: session.toString(),
				diagnostics: [
					['session.create', 'started', session.toString(), undefined, undefined],
					['session.create', 'succeeded', session.toString(), undefined, undefined],
					['session.subscribe', 'started', session.toString(), undefined, undefined],
					['session.snapshot', 'info', session.toString(), undefined, 'ready'],
					['chat.binding', 'info', session.toString(), chat, undefined],
					['session.subscribe', 'succeeded', session.toString(), undefined, undefined],
					['session.dispose', 'started', session.toString(), undefined, undefined],
					['session.dispose', 'succeeded', session.toString(), undefined, undefined],
				],
				logicalOperationsHaveNoAttempt: true, privateContent: false, requests: 3,
			});
		}));

		test('observes only the first post-readiness session request per recovery without issuing extra requests', () => runWithFakedTimers({}, async () => {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
			const diagnostics: IConnectionDiagnosticEvent[] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase === 'protocol.firstSessionRequest') {
					diagnostics.push(event);
				}
			}));
			await completeHandshake(transports[0], client.connect());
			for (let index = 0; index < 2; index++) {
				const listing = client.listSessions();
				const request = await waitForRequestAtWithin(transports[0], 'listSessions', index);
				await timeout(10);
				transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, result: { items: [] } });
				await listing;
			}
			transports[0].fireClose();
			client.reconnectNow();
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client);
			const failed = assert.rejects(client.listSessions(), /session list unavailable/);
			const request = await waitForRequestAtWithin(replacement, 'listSessions', 0);
			await timeout(15);
			replacement.fireMessage({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'session list unavailable' } });
			await failed;
			client.dispose();

			assert.deepStrictEqual({
				diagnostics: diagnostics.map(event => ({ outcome: event.outcome, durationMs: event.durationMs, requestKind: event.requestKind, connectionOperation: event.connectionOperation })),
				requests: transports.flatMap(transport => transport.sentMessages).filter(message => hasKey(message, { method: true }) && message.method === 'listSessions').length,
			}, {
				diagnostics: [
					{ outcome: 'started', durationMs: undefined, requestKind: 'listSessions', connectionOperation: 'connect' }, { outcome: 'succeeded', durationMs: 10, requestKind: 'listSessions', connectionOperation: 'connect' },
					{ outcome: 'started', durationMs: undefined, requestKind: 'listSessions', connectionOperation: 'recover' }, { outcome: 'failed', durationMs: 15, requestKind: 'listSessions', connectionOperation: 'recover' },
				],
				requests: 3,
			});
		}));

		test('samples a real session snapshot independently of listing and only once per ready cycle', () => runWithFakedTimers({}, async () => {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
			const diagnostics: IConnectionDiagnosticEvent[] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase === 'protocol.sessionOpen') {
					diagnostics.push(event);
				}
			}));
			await completeHandshake(transports[0], client.connect());
			const listing = client.listSessions();
			const list = await waitForRequestAtWithin(transports[0], 'listSessions', 0);
			transports[0].fireMessage({ jsonrpc: '2.0', id: list.id, result: { items: [] } });
			await listing;

			for (const [index, kind] of [StateComponents.Chat, StateComponents.Session, StateComponents.Session].entries()) {
				const resource = URI.parse(`other-host-resource:/opaque-${index}`);
				disposables.add(client.getSubscription(kind, resource, 'test'));
				const request = await waitForRequestAtWithin(transports[0], 'subscribe', index);
				await timeout(10);
				transports[0].fireMessage({
					jsonrpc: '2.0', id: request.id,
					result: {
						snapshot: {
							resource: resource.toString(), fromSeq: 0,
							state: kind === StateComponents.Chat
								? createChatState({ resource: resource.toString(), title: 'Chat', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() })
								: createSessionState({ resource: resource.toString(), provider: 'other', title: 'Session', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString() }),
						},
					},
				});
				await flushMicrotasks();
			}
			const { transport, request } = await beginRecovery(client, transports);
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client);
			disposables.add(client.getSubscription(StateComponents.Session, URI.parse('other-host-resource:/missing'), 'test'));
			const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
			await timeout(15);
			transport.fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: {} });
			await flushMicrotasks();
			client.dispose();

			assert.deepStrictEqual(diagnostics.map(event => ({
				outcome: event.outcome, duration: event.durationMs, kind: event.requestKind, operation: event.connectionOperation,
			})), [
				{ outcome: 'started', duration: undefined, kind: 'subscribeSession', operation: 'connect' },
				{ outcome: 'succeeded', duration: 10, kind: 'subscribeSession', operation: 'connect' },
				{ outcome: 'started', duration: undefined, kind: 'subscribeSession', operation: 'recover' },
				{ outcome: 'failed', duration: 15, kind: 'subscribeSession', operation: 'recover' },
			]);
		}));

		test('classifies an opaque managed chat as the first post-readiness request', async () => {
			const { client, transports } = createFactoryClient();
			const diagnostics: IConnectionDiagnosticEvent[] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase === 'protocol.firstSessionRequest') {
					diagnostics.push(event);
				}
			}));
			await completeHandshake(transports[0], client.connect());
			const resource = URI.parse('other-host-resource:/opaque-chat');
			disposables.add(client.getSubscription(StateComponents.Chat, resource, 'test'));
			const request = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
			transports[0].fireMessage({
				jsonrpc: '2.0', id: request.id,
				result: { snapshot: { resource: resource.toString(), fromSeq: 0, state: createChatState({ resource: resource.toString(), title: 'Chat', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() }) } },
			});
			await flushMicrotasks();
			assert.deepStrictEqual(diagnostics.map(event => [event.outcome, event.requestKind, event.connectionOperation]), [
				['started', 'subscribeChat', 'connect'], ['succeeded', 'subscribeChat', 'connect'],
			]);
		});

		for (const stage of ['preparation', 'transport', 'protocol', 'authentication preparation', 'authentication resolution', 'authenticate', 'subscriptions'] as const) {
			test(`the recovery deadline bounds a stalled ${stage}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const blocked = new DeferredPromise<void>();
				let restoring = false;
				const policy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 100,
				};
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false },
					stage === 'preparation' ? () => blocked.p : undefined, {
					prepareAuthentication: async () => {
						if (restoring && stage === 'authentication preparation') {
							await blocked.p;
						}
					},
					resolveInitialAuthentication: async () => {
						if (restoring && stage === 'authentication resolution') {
							await blocked.p;
						}
						return restoring ? { resource: 'https://api.example.com', token: 'restored' } : undefined;
					},
				});
				await completeHandshake(transports[0], client.connect());
				const subscription = stage === 'subscriptions' ? disposables.add(client.getSubscription(StateComponents.Session, URI.parse('copilot:/stalled-restore'), 'test')) : undefined;
				if (subscription) {
					const subscribe = await waitForRequestAtWithin(transports[0], 'subscribe', 0, 50);
					transports[0].fireMessage({
						jsonrpc: '2.0', id: subscribe.id,
						result: { snapshot: { resource: 'copilot:/stalled-restore', state: { lifecycle: 'ready' }, fromSeq: 5 } },
					});
					await flushMicrotasks();
				}
				restoring = true;
				const started = Date.now();
				const closed = Event.toPromise(client.onDidFatalClose);
				transports[0].fireClose();
				client.reconnectNow();
				if (stage !== 'preparation') {
					const replacement = await waitForTransport(transports, 1);
					if (stage !== 'transport') {
						replacement.connectDeferred.complete();
						const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0, 50);
						if (stage !== 'protocol') {
							replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'client not found' } });
							const initialize = await waitForRequestAtWithin(replacement, 'initialize', 0, 50);
							replacement.fireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [] } });
							if (stage === 'authenticate' || stage === 'subscriptions') {
								const authenticate = await waitForRequestAtWithin(replacement, 'authenticate', 0, 50);
								if (stage === 'subscriptions') {
									replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
									await waitForRequestAtWithin(replacement, 'subscribe', 0, 50);
								}
							}
						}
					}
				}
				const error = await closed;
				const elapsed = Date.now() - started;
				await blocked.complete();
				transports[1]?.connectDeferred.complete();
				await timeout(0);
				const state = client.connectionState;
				subscription?.dispose();
				client.dispose();

				assert.deepStrictEqual({ elapsed, state, error: error.message, transports: transports.length }, {
					elapsed: 100, state: AgentHostClientState.Closed,
					error: 'Automatic reconnect timed out after 100ms.', transports: stage === 'preparation' ? 1 : 2,
				});
			}));
		}

		for (const recover of [false, true]) {
			test(`OS sleep does not consume the recovery budget (${recover ? 'network resumes' : 'network stays unavailable'})`, async () => {
				const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const suspend = disposables.add(new Emitter<void>());
				const resume = disposables.add(new Emitter<void>());
				const policy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 100,
				};
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false }, undefined, undefined,
					{ onDidSuspend: suspend.event, onDidResume: resume.event });
				await completeHandshake(transports[0], client.connect());
				transports[0].fireClose();
				await clock.tickAsync(40);
				suspend.fire();
				clock.setSystemTime(Date.now() + 600_000);
				resume.fire();
				await clock.tickAsync(20);
				suspend.fire();
				clock.setSystemTime(Date.now() + 600_000);
				resume.fire();
				resume.fire();
				const stateAfterWake = client.connectionState;
				if (recover) {
					transports[1].connectDeferred.complete();
					await flushMicrotasks();
					const reconnect = findRequest(transports[1], 'reconnect')!;
					assert.ok(reconnect, 'replacement transport must get a chance to recover after wake');
					transports[1].fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				}
				await clock.tickAsync(39);
				const stateBeforeDeadline = client.connectionState;
				await clock.tickAsync(1);
				assert.deepStrictEqual({ stateAfterWake, stateBeforeDeadline, stateAtDeadline: client.connectionState, transports: transports.length }, {
					stateAfterWake: AgentHostClientState.Reconnecting,
					stateBeforeDeadline: recover ? AgentHostClientState.Connected : AgentHostClientState.Reconnecting,
					stateAtDeadline: recover ? AgentHostClientState.Connected : AgentHostClientState.Closed,
					transports: 2,
				});
				client.dispose();
			});
		}

		for (const suspendBeforeDrop of [false, true]) {
			test(`OS sleep pauses retries until Wi-Fi recovers (suspend before drop: ${suspendBeforeDrop})`, async () => {
				const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const suspend = disposables.add(new Emitter<void>());
				const resume = disposables.add(new Emitter<void>());
				let preparations = 0;
				const policy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true, initialDelayMs: 10, maxDelayMs: 20, maxAttempts: 3, maxElapsedTimeMs: 100,
				};
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false }, async () => {
					if (++preparations === 1) {
						throw new Error('Wi-Fi is not ready');
					}
				}, undefined, { onDidSuspend: suspend.event, onDidResume: resume.event });
				await completeHandshake(transports[0], client.connect());
				const reasons: IConnectionDiagnosticEvent['closeReason'][] = [];
				disposables.add(client.onDidConnectionDiagnostic(event => {
					if (event.phase === 'transport.closed') {
						reasons.push(event.closeReason);
					}
				}));
				if (suspendBeforeDrop) {
					suspend.fire();
				}
				transports[0].fireClose();
				if (!suspendBeforeDrop) {
					suspend.fire();
				}
				await clock.tickAsync(600_000);
				const whileAsleep = { preparations, transports: transports.length, state: client.connectionState };
				resume.fire();
				await clock.tickAsync(30);
				const replacement = transports[1];
				replacement.connectDeferred.complete();
				await flushMicrotasks();
				const reconnect = findRequest(replacement, 'reconnect')!;
				replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await flushMicrotasks();
				assert.deepStrictEqual({ whileAsleep, preparations, state: client.connectionState, reasons }, {
					whileAsleep: { preparations: 0, transports: 1, state: AgentHostClientState.Reconnecting },
					preparations: 2, state: AgentHostClientState.Connected,
					reasons: [suspendBeforeDrop ? 'osSuspend' : 'unknown'],
				});
				client.dispose();
			});
		}

		for (const stage of ['preparation', 'transport', 'protocol', 'authentication'] as const) {
			test(`a successful last reconnect attempt finishing ${stage} during sleep continues after wake`, async () => {
				const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const suspend = disposables.add(new Emitter<void>());
				const resume = disposables.add(new Emitter<void>());
				const preparation = new DeferredPromise<void>();
				let restoring = false;
				const policy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 1, maxElapsedTimeMs: 60_000,
				};
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false },
					stage === 'preparation' ? () => preparation.p : undefined, {
					resolveInitialAuthentication: async () => restoring && stage === 'authentication'
						? { resource: 'https://api.example.com', token: 'fresh-credential' } : undefined,
				}, { onDidSuspend: suspend.event, onDidResume: resume.event });
				await completeHandshake(transports[0], client.connect());
				restoring = true;
				transports[0].fireClose();
				client.reconnectNow();
				if (stage === 'preparation') {
					suspend.fire();
					await preparation.complete();
				} else {
					const replacement = transports[1];
					if (stage === 'transport') {
						suspend.fire();
						replacement.connectDeferred.complete();
					} else {
						replacement.connectDeferred.complete();
						await flushMicrotasks();
						const reconnect = findRequest(replacement, 'reconnect')!;
						if (stage === 'protocol') {
							suspend.fire();
							replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
						} else {
							replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
							await flushMicrotasks();
							const authentication = findRequest(replacement, 'authenticate')!;
							suspend.fire();
							replacement.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: { authenticated: true } });
						}
					}
				}
				await clock.tickAsync(600_000);
				const whileAsleep = { state: client.connectionState, transports: transports.length };
				resume.fire();
				await clock.tickAsync(0);
				const replacement = transports[1];
				if (stage === 'preparation') {
					replacement.connectDeferred.complete();
					await flushMicrotasks();
				}
				if (stage === 'preparation' || stage === 'transport') {
					const reconnect = findRequest(replacement, 'reconnect')!;
					replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
					await flushMicrotasks();
				}
				await clock.tickAsync(100);
				assert.deepStrictEqual({ whileAsleep, state: client.connectionState, transports: transports.length }, {
					whileAsleep: { state: AgentHostClientState.Reconnecting, transports: stage === 'preparation' ? 1 : 2 },
					state: AgentHostClientState.Connected, transports: 2,
				});
				client.dispose();
			});
		}

		for (const failure of ['authentication', 'protocol'] as const) {
			test(`preserves a terminal ${failure} rejection received during sleep`, async () => {
				const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const suspend = disposables.add(new Emitter<void>());
				const resume = disposables.add(new Emitter<void>());
				let restoring = false;
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
					resolveInitialAuthentication: async () => restoring && failure === 'authentication'
						? { resource: 'https://api.example.com', token: 'rejected-credential' } : undefined,
				}, { onDidSuspend: suspend.event, onDidResume: resume.event });
				await completeHandshake(transports[0], client.connect());
				restoring = true;
				transports[0].fireClose();
				client.reconnectNow();
				const replacement = transports[1];
				replacement.connectDeferred.complete();
				await flushMicrotasks();
				const reconnect = findRequest(replacement, 'reconnect')!;
				replacement.fireMessage(failure === 'protocol'
					? { jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'host restarted' } }
					: { jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await flushMicrotasks();
				const request = findRequest(replacement, failure === 'protocol' ? 'initialize' : 'authenticate')!;
				suspend.fire();
				replacement.fireMessage({
					jsonrpc: '2.0', id: request.id, error: {
						code: failure === 'protocol' ? AhpErrorCodes.UnsupportedProtocolVersion : JsonRpcErrorCodes.InvalidParams,
						message: `${failure} rejected`,
					},
				});
				await clock.tickAsync(600_000);
				const stateBeforeWake = client.connectionState;
				resume.fire();
				await clock.tickAsync(1000);
				assert.deepStrictEqual({ stateBeforeWake, stateAfterWake: client.connectionState, transports: transports.length }, {
					stateBeforeWake: failure === 'protocol' ? AgentHostClientState.Incompatible : AgentHostClientState.Closed,
					stateAfterWake: failure === 'protocol' ? AgentHostClientState.Incompatible : AgentHostClientState.Closed,
					transports: 2,
				});
				client.dispose();
			});
		}

		for (const teardown of ['transport loss', 'disposal'] as const) {
			test(`a reconnect response held for wake does not survive ${teardown}`, async () => {
				const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const suspend = disposables.add(new Emitter<void>());
				const resume = disposables.add(new Emitter<void>());
				const policy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 2, maxElapsedTimeMs: 60_000,
				};
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false }, undefined, undefined,
					{ onDidSuspend: suspend.event, onDidResume: resume.event });
				await completeHandshake(transports[0], client.connect());
				transports[0].fireClose();
				client.reconnectNow();
				transports[1].connectDeferred.complete();
				await flushMicrotasks();
				const reconnect = findRequest(transports[1], 'reconnect')!;
				suspend.fire();
				transports[1].fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await clock.tickAsync(0);
				if (teardown === 'disposal') {
					client.dispose();
				} else {
					transports[1].fireClose();
				}
				await clock.tickAsync(600_000);
				const whileAsleep = { state: client.connectionState, transports: transports.length };
				resume.fire();
				await clock.tickAsync(10);
				if (teardown === 'transport loss') {
					transports[2].connectDeferred.complete();
					await flushMicrotasks();
					const retry = findRequest(transports[2], 'reconnect')!;
					transports[2].fireMessage({ jsonrpc: '2.0', id: retry.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
					await waitForConnectedWithin(client, 100);
				}
				assert.deepStrictEqual({ whileAsleep, state: client.connectionState, transports: transports.length }, {
					whileAsleep: { state: teardown === 'disposal' ? AgentHostClientState.Closed : AgentHostClientState.Reconnecting, transports: 2 },
					state: teardown === 'disposal' ? AgentHostClientState.Closed : AgentHostClientState.Connected,
					transports: teardown === 'disposal' ? 2 : 3,
				});
				client.dispose();
			});
		}

		test('recovery begun during OS sleep gets its bounded budget on resume', async () => {
			const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			disposables.add(toDisposable(() => clock.restore()));
			const suspend = disposables.add(new Emitter<void>());
			const resume = disposables.add(new Emitter<void>());
			const policy: IRemoteAgentHostReconnectPolicy = {
				autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 100,
			};
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false }, undefined, undefined,
				{ onDidSuspend: suspend.event, onDidResume: resume.event });
			await completeHandshake(transports[0], client.connect());
			resume.fire();
			suspend.fire();
			transports[0].fireClose();
			clock.setSystemTime(Date.now() + 600_000);
			resume.fire();
			await clock.tickAsync(99);
			const stateBeforeDeadline = client.connectionState;
			await clock.tickAsync(1);
			assert.deepStrictEqual({ stateBeforeDeadline, stateAtDeadline: client.connectionState, transports: transports.length }, {
				stateBeforeDeadline: AgentHostClientState.Reconnecting, stateAtDeadline: AgentHostClientState.Closed, transports: 2,
			});
			client.dispose();
		});

		test('a real protocol mismatch during recovery retains the transport for upgrading the server', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { client, transports } = createFactoryClient();
			await completeHandshake(transports[0], client.connect());
			transports[0].fireClose();
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequest(replacement, 'reconnect');
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'host restarted' } });
			const initialize = await waitForRequest(replacement, 'initialize');
			const mismatch = {
				code: AhpErrorCodes.UnsupportedProtocolVersion, message: 'version mismatch',
				data: { supportedVersions: ['2.0.0'], _meta: { vscodeUpgradeMethod: '_vscodeUpgrade' } },
			};
			replacement.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				error: mismatch,
			});
			await flushMicrotasks();
			const upgrade = client.triggerVscodeUpgrade('_vscodeUpgrade');
			const request = await waitForRequest(replacement, '_vscodeUpgrade');
			replacement.fireMessage({ jsonrpc: '2.0', id: request.id, result: { ok: true, upgradeStarted: true } });
			const result = await raceTimeout(upgrade, 100);
			assert.deepStrictEqual({ result, state: client.connectionState, transports: transports.length, errorData: client.connectionError?.data }, {
				result: { ok: true, upgradeStarted: true }, state: AgentHostClientState.Incompatible, transports: 2,
				errorData: mismatch.data,
			});
			client.dispose();
		}));

		test('a credential fetch interrupted by sleep cannot stop recovery before wake', async () => {
			const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			disposables.add(toDisposable(() => clock.restore()));
			const suspend = disposables.add(new Emitter<void>());
			const resume = disposables.add(new Emitter<void>());
			const pending = new DeferredPromise<void>();
			const resolving = new DeferredPromise<void>();
			let resolutions = 0;
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
				resolveInitialAuthentication: async () => {
					if (++resolutions === 1) {
						return undefined;
					}
					if (resolutions === 2) {
						resolving.complete();
						await pending.p;
					}
					return { resource: 'https://api.example.com', token: 'fresh-credential' };
				},
			}, { onDidSuspend: suspend.event, onDidResume: resume.event });
			await completeHandshake(transports[0], client.connect());
			transports[0].fireClose();
			client.reconnectNow();
			transports[1].connectDeferred.complete();
			await flushMicrotasks();
			const first = findRequest(transports[1], 'reconnect')!;
			transports[1].fireMessage({ jsonrpc: '2.0', id: first.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await resolving.p;
			suspend.fire();
			await pending.error(new Error('identity request interrupted'));
			await clock.tickAsync(600_000);
			const whileAsleep = { resolutions, transports: transports.length, state: client.connectionState };
			resume.fire();
			await clock.tickAsync(2000);
			const replacement = transports[2];
			replacement.connectDeferred.complete();
			await flushMicrotasks();
			const reconnect = findRequest(replacement, 'reconnect')!;
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await flushMicrotasks();
			const authenticate = findRequest(replacement, 'authenticate')!;
			replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
			await flushMicrotasks();
			assert.deepStrictEqual({ whileAsleep, state: client.connectionState }, {
				whileAsleep: { resolutions: 2, transports: 2, state: AgentHostClientState.Reconnecting },
				state: AgentHostClientState.Connected,
			});
			client.dispose();
		});

		for (const pendingRequest of ['reconnect', 'initialize', 'authenticate'] as const) {
			test(`rearms the watchdog after sleep during an unanswered ${pendingRequest}`, async () => {
				const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const suspend = disposables.add(new Emitter<void>());
				const resume = disposables.add(new Emitter<void>());
				let resolvingAuthentication = false;
				const policy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 60_000,
				};
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false }, undefined, {
					resolveInitialAuthentication: async () => resolvingAuthentication ? { resource: 'https://api.example.com', token: 'fresh-credential' } : undefined,
				}, { onDidSuspend: suspend.event, onDidResume: resume.event });
				await completeHandshake(transports[0], client.connect());
				transports[0].fireClose();
				client.reconnectNow();
				transports[1].connectDeferred.complete();
				await flushMicrotasks();
				const reconnect = findRequest(transports[1], 'reconnect')!;
				if (pendingRequest === 'initialize') {
					transports[1].fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'host restarted' } });
				} else if (pendingRequest === 'authenticate') {
					resolvingAuthentication = true;
					transports[1].fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				}
				await flushMicrotasks();
				assert.ok(findRequest(transports[1], pendingRequest));
				suspend.fire();
				await clock.tickAsync(600_000);
				const whileAsleep = { state: client.connectionState, transports: transports.length };
				resume.fire();
				await clock.tickAsync(25_010);
				assert.deepStrictEqual({ whileAsleep, afterWake: { state: client.connectionState, transports: transports.length } }, {
					whileAsleep: { state: AgentHostClientState.Reconnecting, transports: 2 },
					afterWake: { state: AgentHostClientState.Reconnecting, transports: 3 },
				});
				resolvingAuthentication = false;
				const replacement = transports[2];
				replacement.connectDeferred.complete();
				await flushMicrotasks();
				const retry = findRequest(replacement, 'reconnect')!;
				replacement.fireMessage({ jsonrpc: '2.0', id: retry.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await flushMicrotasks();
				const authenticate = findRequest(replacement, 'authenticate');
				if (authenticate) {
					replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
					await flushMicrotasks();
				}
				await waitForConnectedWithin(client, 100);
				assert.strictEqual(client.connectionState, AgentHostClientState.Connected);
				client.dispose();
			});
		}

		test('failed attempts and immediate retries do not restart the recovery deadline', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const policy: IRemoteAgentHostReconnectPolicy = {
				autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 100,
			};
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false });
			await completeHandshake(transports[0], client.connect());
			const started = Date.now();
			const closed = Event.toPromise(client.onDidFatalClose);
			transports[0].fireClose();
			client.reconnectNow();
			const first = await waitForTransport(transports, 1);
			await timeout(40);
			first.connectDeferred.error(new Error('first dial failed'));
			await timeout(0);
			client.reconnectNow();
			await waitForTransport(transports, 2);
			await closed;
			const elapsed = Date.now() - started;
			client.dispose();
			assert.deepStrictEqual({ elapsed, transports: transports.length }, { elapsed: 100, transports: 3 });
		}));

		test('successful recovery cancels its deadline and a later outage gets a new budget', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const policy: IRemoteAgentHostReconnectPolicy = {
				autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 100,
			};
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false });
			await completeHandshake(transports[0], client.connect());
			transports[0].fireClose();
			client.reconnectNow();
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0, 50);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client, 50);
			await timeout(150);
			const stateAfterOldDeadline = client.connectionState;
			const closed = Event.toPromise(client.onDidFatalClose);
			const started = Date.now();
			replacement.fireClose();
			await closed;
			const elapsed = Date.now() - started;
			client.dispose();
			assert.deepStrictEqual({ stateAfterOldDeadline, elapsed }, {
				stateAfterOldDeadline: AgentHostClientState.Connected, elapsed: 100,
			});
		}));

		test('a timed-out attempt cannot report failure for a restarted recovery', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const policy: IRemoteAgentHostReconnectPolicy = {
				autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 100,
			};
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false });
			await completeHandshake(transports[0], client.connect());
			let failedAttempts = 0;
			disposables.add(client.onDidConnectionDiagnostic(event => {
				if (event.phase === 'reconnect' && event.outcome === 'failed') {
					failedAttempts++;
				}
			}));
			disposables.add(Event.once(client.onDidClose)(() => {
				client.reconnectFromClosed();
				client.reconnectNow();
				transports[2].connectDeferred.complete();
			}));
			const closed = Event.toPromise(client.onDidFatalClose);
			transports[0].fireClose();
			client.reconnectNow();
			await closed;
			await timeout(0);
			const replacement = transports[2];
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0, 50);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client, 50);
			await transports[1].connectDeferred.error(new Error('late dial failure'));
			await timeout(0);
			const state = client.connectionState;
			client.dispose();
			assert.deepStrictEqual({ state, failedAttempts, transports: transports.length }, {
				state: AgentHostClientState.Connected, failedAttempts: 0, transports: 3,
			});
		}));

		for (const outcome of ['resolve', 'reject'] as const) {
			test(`a timed-out authentication resolver cannot affect a restarted recovery: ${outcome}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const blocked = new DeferredPromise<{ resource: string; token: string }>();
				const resolving = new DeferredPromise<void>();
				let resolutions = 0;
				const policy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 10, maxElapsedTimeMs: 100,
				};
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, policy, { hasHighLoad: () => false }, undefined, {
					resolveInitialAuthentication: async () => {
						if (++resolutions === 1) {
							return undefined;
						}
						if (resolutions === 2) {
							resolving.complete();
							return blocked.p;
						}
						return { resource: 'https://api.example.com', token: 'fresh-credential' };
					},
				});
				async function initializeReplacement(index: number): Promise<TestClientProtocolTransport> {
					const replacement = await waitForTransport(transports, index);
					replacement.connectDeferred.complete();
					const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0, 50);
					replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'client not found' } });
					const initialize = await waitForRequestAtWithin(replacement, 'initialize', 0, 50);
					replacement.fireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [] } });
					return replacement;
				}
				try {
					await completeHandshake(transports[0], client.connect());
					const authenticationOutcomes: IConnectionDiagnosticEvent['outcome'][] = [];
					disposables.add(client.onDidConnectionDiagnostic(event => {
						if (event.phase === 'protocol.authentication' && event.outcome !== 'started') {
							authenticationOutcomes.push(event.outcome);
						}
					}));
					const closed = Event.toPromise(client.onDidFatalClose);
					transports[0].fireClose();
					client.reconnectNow();
					await initializeReplacement(1);
					await resolving.p;
					await closed;
					await timeout(0);
					const outcomesAtClose = [...authenticationOutcomes];

					client.reconnectFromClosed();
					client.reconnectNow();
					const replacement = await initializeReplacement(2);
					const authenticate = await waitForRequestAtWithin(replacement, 'authenticate', 0, 50);
					replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
					await waitForConnectedWithin(client, 50);
					if (outcome === 'resolve') {
						await blocked.complete({ resource: 'https://api.example.com', token: 'stale-credential' });
					} else {
						await blocked.error(new Error('late credential failure'));
					}
					await timeout(0);

					assert.deepStrictEqual({
						outcomesAtClose,
						authenticationOutcomes,
						tokens: [...client['_authentication'].values()].map(authentication => authentication.params.token),
						state: client.connectionState,
					}, {
						outcomesAtClose: ['failed'],
						authenticationOutcomes: ['failed', 'succeeded'],
						tokens: ['fresh-credential'],
						state: AgentHostClientState.Connected,
					});
				} finally {
					client.dispose();
				}
			}));
		}

		test('retries initial authentication preparation on replay recovery without losing the initial root snapshot', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			let preparations = 0;
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
				prepareAuthentication: async () => {
					if (++preparations === 1) {
						throw new Error('credential service unavailable');
					}
				},
				resolveInitialAuthentication: async () => ({ resource: 'https://api.example.com', token: 'fresh-credential' }),
			});
			const connecting = assert.rejects(client.connect(), /credential service unavailable/);
			transports[0].connectDeferred.complete();
			const initialize = await waitForRequestAtWithin(transports[0], 'initialize', 0);
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialize.id, result: {
					protocolVersion: PROTOCOL_VERSION, serverSeq: 1,
					snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [], activeSessions: 3 } }],
				},
			});
			await connecting;
			client.reconnectNow();
			const retry = await waitForTransport(transports, 1);
			retry.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(retry, 'reconnect', 0, 100);
			retry.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			const authenticate = await waitForRequestAtWithin(retry, 'authenticate', 0, 100);
			retry.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
			await waitForConnectedWithin(client, 100);
			const root = client.rootState.value;
			const activeSessions = root instanceof Error ? root : root?.activeSessions;
			client.dispose();

			assert.deepStrictEqual({ preparations, activeSessions }, { preparations: 2, activeSessions: 3 });
		}));

		for (const code of [JsonRpcErrorCodes.InternalError, JsonRpcErrorCodes.InvalidParams]) {
			test(`initial authentication ${code} distinguishes a retryable host fault from rejected credentials`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
					resolveInitialAuthentication: async () => ({ resource: 'https://api.example.com', token: 'fresh-credential' }),
				});
				const connecting = assert.rejects(client.connect(), /identity validation failed/);
				transports[0].connectDeferred.complete();
				const initialize = await waitForRequestAtWithin(transports[0], 'initialize', 0);
				transports[0].fireMessage({
					jsonrpc: '2.0', id: initialize.id,
					result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [] }
				});
				const firstAuthentication = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
				transports[0].fireMessage({ jsonrpc: '2.0', id: firstAuthentication.id, error: { code, message: 'identity validation failed' } });
				await connecting;
				const afterFailure = client.connectionState;
				if (code === JsonRpcErrorCodes.InternalError) {
					const retry = await waitForTransport(transports, 1);
					retry.connectDeferred.complete();
					const reconnect = await waitForRequestAtWithin(retry, 'reconnect', 0, 100);
					retry.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
					const authenticate = await waitForRequestAtWithin(retry, 'authenticate', 0, 100);
					retry.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
					await waitForConnectedWithin(client, 100);
				}
				const final = client.connectionState;
				client.dispose();
				assert.deepStrictEqual({ afterFailure, final }, code === JsonRpcErrorCodes.InternalError
					? { afterFailure: AgentHostClientState.Reconnecting, final: AgentHostClientState.Connected }
					: { afterFailure: AgentHostClientState.Closed, final: AgentHostClientState.Closed });
			}));
		}

		for (const duringRecovery of [false, true]) {
			test(`retries credential acquisition without reporting protocol incompatibility (recovery: ${duringRecovery})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				let resolutions = 0;
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
					resolveInitialAuthentication: async () => {
						if (++resolutions === (duringRecovery ? 2 : 1)) {
							throw new Error('identity-token request failed');
						}
						return duringRecovery && resolutions === 1 ? undefined : { resource: 'https://api.example.com', token: 'fresh-credential' };
					},
				});
				const states: AgentHostClientState[] = [];
				disposables.add(client.onDidChangeConnectionState(state => states.push(state)));
				if (duringRecovery) {
					await completeHandshake(transports[0], client.connect());
					transports[0].fireClose();
				} else {
					const connecting = assert.rejects(client.connect(), /identity-token request failed/);
					transports[0].connectDeferred.complete();
					const initialize = await waitForRequest(transports[0], 'initialize');
					transports[0].fireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [] } });
					await connecting;
				}
				const firstRetry = await waitForTransport(transports, 1);
				firstRetry.connectDeferred.complete();
				const firstReconnect = await waitForRequest(firstRetry, 'reconnect');
				firstRetry.fireMessage({ jsonrpc: '2.0', id: firstReconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				const replacement = duringRecovery ? await waitForTransport(transports, 2) : firstRetry;
				if (duringRecovery) {
					replacement.connectDeferred.complete();
					const reconnect = await waitForRequest(replacement, 'reconnect');
					replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				}
				const authenticate = await waitForRequest(replacement, 'authenticate');
				replacement.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: { authenticated: true } });
				await waitForConnectedWithin(client);
				assert.deepStrictEqual({ states, resolutions }, {
					states: duringRecovery ? [AgentHostClientState.Connected, AgentHostClientState.Reconnecting, AgentHostClientState.Connected]
						: [AgentHostClientState.Reconnecting, AgentHostClientState.Connected],
					resolutions: duringRecovery ? 3 : 2,
				});
				client.dispose();
			}));
		}

		for (const outcome of ['success', 'transient failure', 'disposed'] as const) {
			test(`prepares initial authentication before sending credentials: ${outcome}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const preparing = new DeferredPromise<void>();
				const started = new DeferredPromise<void>();
				let resolutions = 0;
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
					prepareAuthentication: () => {
						started.complete();
						return preparing.p;
					},
					resolveInitialAuthentication: async () => {
						resolutions++;
						return { resource: 'https://api.example.com', token: 'fresh-credential' };
					},
				});
				const transport = transports[0];
				const connecting = client.connect();
				const rejected = outcome === 'success' ? undefined : assert.rejects(connecting);
				transport.connectDeferred.complete();
				const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
				transport.fireMessage({
					jsonrpc: '2.0', id: initialize.id,
					result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [] },
				});
				await started.p;
				const sentBeforePreparation = findRequest(transport, 'authenticate') !== undefined;
				if (outcome === 'transient failure') {
					await preparing.error(new Error('credential service unavailable'));
					await rejected;
				} else if (outcome === 'disposed') {
					client.dispose();
					await preparing.complete();
					await rejected;
				} else {
					await preparing.complete();
					const authenticate = await waitForRequestAtWithin(transport, 'authenticate', 0);
					transport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
					await connecting;
				}
				const state = client.connectionState;
				client.dispose();

				assert.deepStrictEqual({ sentBeforePreparation, resolutions, state }, {
					sentBeforePreparation: false,
					resolutions: outcome === 'success' ? 1 : 0,
					state: outcome === 'success' ? AgentHostClientState.Connected
						: outcome === 'disposed' ? AgentHostClientState.Closed : AgentHostClientState.Reconnecting,
				});
			}));
		}

		for (const initiallyConnected of [false, true]) {
			test(`awaits reconnect preparation before replacing a transport after ${initiallyConnected ? 'a connected transport closes' : 'an initial connection failure'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const preparation = new DeferredPromise<void>();
				const started = new DeferredPromise<void>();
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, () => {
					started.complete();
					return preparation.p;
				});
				if (initiallyConnected) {
					await completeHandshake(transports[0], client.connect());
					transports[0].fireClose();
				} else {
					const connecting = client.connect();
					transports[0].connectDeferred.error(new Error('initial failure'));
					await assert.rejects(connecting, /initial failure/);
				}
				client.reconnectNow();
				await started.p;
				const transportsBeforePreparation = transports.length;
				const clientId = client.clientId;
				await preparation.complete();
				const replacement = await waitForTransport(transports, 1);
				replacement.connectDeferred.complete();
				const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0, 100);
				if (initiallyConnected) {
					replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				} else {
					replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'client not found' } });
					const initialize = await waitForRequestAtWithin(replacement, 'initialize', 0, 100);
					replacement.fireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] } });
				}
				await waitForConnectedWithin(client, 100);
				const state = client.connectionState;
				client.dispose();

				assert.deepStrictEqual({ transportsBeforePreparation, transportCount: transports.length, clientId: client.clientId, state }, {
					transportsBeforePreparation: 1, transportCount: 2, clientId, state: AgentHostClientState.Connected,
				});
			}));
		}

		test('does not create a replacement transport when reconnect preparation fails', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const reconnectPolicy: IRemoteAgentHostReconnectPolicy = { autoRestore: true, initialDelayMs: 1, maxDelayMs: 1, maxAttempts: 1 };
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, reconnectPolicy, { hasHighLoad: () => false }, async () => {
				throw new Error('No unexpired credentials');
			});
			await completeHandshake(transports[0], client.connect());
			const closed = Event.toPromise(client.onDidFatalClose);
			transports[0].fireClose();
			client.reconnectNow();
			const error = await closed;
			client.dispose();

			assert.deepStrictEqual({ transportCount: transports.length, error: error.message }, {
				transportCount: 1, error: 'Automatic reconnect gave up after 1 attempts.',
			});
		}));

		test('does not install a transport after disposal during reconnect preparation', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const preparation = new DeferredPromise<void>();
			const started = new DeferredPromise<void>();
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, () => {
				started.complete();
				return preparation.p;
			});
			await completeHandshake(transports[0], client.connect());
			transports[0].fireClose();
			client.reconnectNow();
			await started.p;
			client.dispose();
			await preparation.complete();
			await flushMicrotasks();

			assert.deepStrictEqual({ transportCount: transports.length, state: client.connectionState }, {
				transportCount: 1, state: AgentHostClientState.Closed,
			});
		}));

		test('Dev Container facade survives parent reconnection and closes its old relay', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			await completeHandshake(transports[0], client.connect(), getAgentHostExtensionInitializeResultMeta(true, true));
			const service = client.devContainerService;
			assert.ok(service);
			const config = { connectionId: 'container', workspaceFolder: '/repo', name: 'Project' };
			const result = { connectionId: config.connectionId, address: 'devcontainer:test', name: config.name, remoteWorkspaceFolder: '/workspaces/project' };
			const connecting = service.connect(config);
			const initialRequest = await waitForRequestAtWithin(transports[0], DevContainerConnectExtensionMethod, 0);
			transports[0].fireMessage({ jsonrpc: '2.0', id: initialRequest.id, result });
			await connecting;

			let retry: Promise<typeof result> | undefined;
			const closed: { id: string; state: AgentHostClientState }[] = [];
			const relayCloseListener = disposables.add(Event.once(service.onDidRelayClose)(id => {
				closed.push({ id, state: client.connectionState });
				retry = service.connect(config);
			}));
			transports[0].fireClose();
			assert.strictEqual(client.devContainerService, service);
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			assert.strictEqual(findRequest(replacement, DevContainerConnectExtensionMethod), undefined);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			const containerRequest = await waitForRequestAtWithin(replacement, DevContainerConnectExtensionMethod, 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: containerRequest.id, result });
			assert.ok(retry);
			assert.deepStrictEqual({ result: await retry, closed, sameFacade: client.devContainerService === service }, {
				result,
				closed: [{ id: config.connectionId, state: AgentHostClientState.Reconnecting }],
				sameFacade: true,
			});
			relayCloseListener.dispose();
			client.dispose();
			assert.strictEqual(client.devContainerService, undefined);
		});

		test('serves each connection a fresh artifact integration server', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient();
			await completeHandshake(transports[0], client.connect());
			const servers: { readonly requests: ArtifactIntegrationRequest['kind'][]; disposed: boolean }[] = [];
			const integrations = observableValue<readonly ArtifactIntegrationDescriptor[]>('integrations', [{ id: 'exp', label: 'ExP', automationOptions: [] }]);
			const serving = client.serveArtifactIntegrations(() => {
				const server = { requests: [] as ArtifactIntegrationRequest['kind'][], disposed: false };
				servers.push(server);
				return {
					onDidUpdate: Event.None,
					request: async request => { server.requests.push(request.kind); return { kind: 'ok' }; },
					dispose: () => { server.disposed = true; },
				};
			}, integrations);
			transports[0].fireClose();
			const disposedOnDisconnect = servers.map(server => server.disposed);
			assert.ok(client.reconnectNow());
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequestAtWithin(replacement, 'reconnect', 0);
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client);
			replacement.fireExtensionRequest(71, ClientArtifactIntegrationExtensionMethod, { kind: 'release', subscription: 'checks' });
			await timeout(0);
			serving.dispose();
			const offerMethod: string = RegisterClientArtifactIntegrationsExtensionMethod;
			const offers = (transport: TestProtocolTransport) => transport.sentMessages
				.filter((message): message is JsonRpcRequest => hasKey(message, { method: true, id: true }) && message.method === offerMethod)
				.map(message => message.params);

			assert.deepStrictEqual({ disposedOnDisconnect, servers, offers: transports.map(offers) }, {
				disposedOnDisconnect: [true],
				servers: [{ requests: [], disposed: true }, { requests: ['release'], disposed: true }],
				offers: [
					[{ integrations: [{ id: 'exp', label: 'ExP', automationOptions: [] }] }],
					[{ integrations: [{ id: 'exp', label: 'ExP', automationOptions: [] }] }, { integrations: [] }],
				],
			});
		});

		test('retries an initial transport failure with a fresh initialization', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const diagnostics: IConnectionDiagnosticEvent[] = [];
			disposables.add(client.onDidConnectionDiagnostic(event => diagnostics.push(event)));
			const connectPromise = client.connect();
			transports[0].connectDeferred.error(new Error('initial transport failed'));
			await assert.rejects(connectPromise, /initial transport failed/);
			await waitForReconnecting(client);

			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [], _meta: { [AgentHostPluginManagementCapability]: true } },
			});
			while (client.connectionState !== AgentHostClientState.Connected) {
				await Promise.resolve();
			}

			const listing = client.listSessions();
			const listRequest = await waitForRequest(reconnectTransport, 'listSessions');
			reconnectTransport.fireMessage({ jsonrpc: '2.0', id: listRequest.id, result: { items: [] } });
			await listing;
			const installation = client.installPlugin!('copilotcli', { source: 'sample@test' });
			const installRequest = await waitForRequest(reconnectTransport, 'vscode/installPlugin');
			reconnectTransport.fireMessage({ jsonrpc: '2.0', id: installRequest.id, result: null });
			await installation;
			assert.deepStrictEqual({
				installation: installRequest.params,
				state: client.connectionState,
				transportCount: transports.length,
				transportFailure: diagnostics.find(event => event.phase === 'transport.connect' && event.outcome === 'failed')?.error?.message,
				handshakeMode: diagnostics.find(event => event.phase === 'protocol.reconnect.result')?.detail,
				retrySucceeded: diagnostics.some(event => event.phase === 'reconnect.succeeded'),
				firstRequestOperations: diagnostics.filter(event => event.phase === 'protocol.firstSessionRequest').map(event => event.connectionOperation),
			}, {
				installation: { provider: 'copilotcli', source: 'sample@test' },
				state: AgentHostClientState.Connected,
				transportCount: 2,
				transportFailure: 'initial transport failed',
				handshakeMode: 'mode=freshInitialize',
				retrySucceeded: true,
				firstRequestOperations: ['connect', 'connect'],
			});
		});

		test('does not retry a non-reconnectable initial transport failure', async () => {
			const { client, transports } = createFactoryClient();
			const fatalErrors: string[] = [];
			const closeReason = Event.toPromise(client.onDidClose);
			disposables.add(client.onDidFatalClose(error => fatalErrors.push(error.message)));
			const connectPromise = client.connect();
			transports[0].connectDeferred.error(new NonReconnectableTransportError('terminal failure'));

			await assert.rejects(connectPromise, /terminal failure/);

			assert.deepStrictEqual({
				state: client.connectionState,
				transportCount: transports.length,
				fatalErrors,
				closeReason: await closeReason,
			}, {
				state: AgentHostClientState.Closed,
				transportCount: 1,
				fatalErrors: ['terminal failure'],
				closeReason: AgentHostTransportFailureReason.Unknown,
			});
		});

		test('reports a host-not-running terminal transport failure when it closes', async () => {
			const { client, transports } = createFactoryClient();
			const closeReason = Event.toPromise(client.onDidClose);
			const connectPromise = client.connect();
			transports[0].connectDeferred.error(new NonReconnectableTransportError('WSL distro is not running.', AgentHostTransportFailureReason.HostNotRunning));

			await assert.rejects(connectPromise, /not running/);

			assert.deepStrictEqual({
				state: client.connectionState,
				closeReason: await closeReason,
			}, {
				state: AgentHostClientState.Closed,
				closeReason: AgentHostTransportFailureReason.HostNotRunning,
			});
		});

		test('surfaces a non-reconnectable failure reached during initial reconnect', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const fatalError = Event.toPromise(client.onDidFatalClose);
			const connectPromise = client.connect();
			transports[0].connectDeferred.error(new Error('transient failure'));
			await assert.rejects(connectPromise, /transient failure/);

			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.error(new NonReconnectableTransportError('terminal failure'));

			assert.deepStrictEqual({
				fatalError: (await fatalError).message,
				state: client.connectionState,
				transportCount: transports.length,
			}, {
				fatalError: 'terminal failure',
				state: AgentHostClientState.Closed,
				transportCount: 2,
			});
		});

		test('stops after exhausting automatic reconnect attempts and permits an explicit reconnect', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const reconnectPolicy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true,
					initialDelayMs: 1,
					maxDelayMs: 1,
					maxAttempts: 1,
				};
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, reconnectPolicy);
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				const fatalError = Event.toPromise(client.onDidFatalClose);
				transports[0].fireClose();
				await waitForReconnecting(client);
				const failedReconnect = await waitForTransport(transports, 1);
				failedReconnect.connectDeferred.error(new Error('reconnect failed'));

				assert.deepStrictEqual({
					fatalError: (await fatalError).message,
					state: client.connectionState,
					transportCount: transports.length,
				}, {
					fatalError: 'Automatic reconnect gave up after 1 attempts.',
					state: AgentHostClientState.Closed,
					transportCount: 2,
				});

				assert.strictEqual(client.reconnectFromClosed(), true);
				const explicitReconnect = await waitForTransport(transports, 2);
				explicitReconnect.connectDeferred.complete();
				const reconnect = await waitForRequest(explicitReconnect, 'reconnect');
				explicitReconnect.fireMessage({
					jsonrpc: '2.0',
					id: reconnect.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});
				await flushMicrotasks();

				assert.strictEqual(client.connectionState, AgentHostClientState.Connected);
			});
		});

		test('reports the deadline for each scheduled reconnect backoff', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const reconnectPolicy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true,
					initialDelayMs: 60_000,
					maxDelayMs: 60_000,
					maxAttempts: 3,
				};
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, reconnectPolicy);
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);
				const reconnectDeadlines: (number | undefined)[] = [];
				// The client stays `reconnecting` across rounds, so the schedule
				// event — not the state event — reports each new deadline.
				const stateListener = client.onDidScheduleReconnect(() => {
					reconnectDeadlines.push(client.nextReconnectAt);
				});

				transports[0].fireClose();
				const firstDeadline = client.nextReconnectAt;
				assert.ok(firstDeadline !== undefined);
				await timeout(reconnectPolicy.initialDelayMs);
				transports[1].connectDeferred.error(new Error('reconnect failed'));
				await flushMicrotasks();
				const secondDeadline = client.nextReconnectAt;
				assert.ok(secondDeadline !== undefined);

				assert.deepStrictEqual(reconnectDeadlines, [firstDeadline, secondDeadline]);
				stateListener.dispose();
				client.dispose();
			});
		});

		test('reconnectNow clears a pending backoff and retries immediately', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const reconnectPolicy: IRemoteAgentHostReconnectPolicy = {
					autoRestore: true,
					initialDelayMs: 60_000,
					maxDelayMs: 60_000,
					maxAttempts: 3,
				};
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, reconnectPolicy);
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				transports[0].fireClose();
				assert.strictEqual(client.reconnectNow(), true);
				await timeout(reconnectPolicy.initialDelayMs - 1);

				assert.deepStrictEqual({
					nextReconnectAt: client.nextReconnectAt,
					transportCount: transports.length,
				}, {
					nextReconnectAt: undefined,
					transportCount: 2,
				});
				client.dispose();
			});
		});

		test('reconnectNow returns false when no reconnect backoff is pending', () => {
			const { client } = createFactoryClient();

			assert.strictEqual(client.reconnectNow(), false);
		});

		test('does not automatically reconnect when the policy disables automatic restore', async () => {
			const reconnectPolicy: IRemoteAgentHostReconnectPolicy = {
				autoRestore: false,
				initialDelayMs: 1,
				maxDelayMs: 1,
				maxAttempts: 1,
			};
			const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, reconnectPolicy);
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);

			const fatalError = Event.toPromise(client.onDidFatalClose);
			transports[0].fireClose();

			assert.deepStrictEqual({
				fatalError: (await fatalError).message,
				state: client.connectionState,
				transportCount: transports.length,
			}, {
				fatalError: 'Connection closed: test.example:1234',
				state: AgentHostClientState.Closed,
				transportCount: 1,
			});
		});

		test('explicit disconnect closes the transport and waits for re-enablement before reconnecting', async () => {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			await completeHandshake(transports[0], client.connect());
			const disposed = sinon.spy(transports[0], 'dispose');
			client.disconnect();
			assert.deepStrictEqual({
				closed: client.connectionState,
				disposed: disposed.calledOnce,
				retryScheduled: client.nextReconnectAt,
			}, { closed: AgentHostClientState.Closed, disposed: true, retryScheduled: undefined });
			assert.strictEqual(client.reconnectFromClosed(), true);
			await waitForTransport(transports, 1);
		});

		test('disconnecting as initialize completes cannot publish a connected client', async () => {
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const connecting = client.connect();
			const transport = transports[0];
			transport.connectDeferred.complete();
			const initialize = await waitForRequest(transport, 'initialize');
			transport.fireMessage({
				jsonrpc: '2.0',
				id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
			});
			client.disconnect();
			await assert.rejects(connecting);
			assert.deepStrictEqual({ state: client.connectionState, retry: client.nextReconnectAt }, { state: AgentHostClientState.Closed, retry: undefined });
		});

		test('can reconnect a terminal connection after an explicit host restart', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const connectPromise = client.connect();
			transports[0].connectDeferred.error(new NonReconnectableTransportError('terminal failure'));
			await assert.rejects(connectPromise, /terminal failure/);

			assert.strictEqual(client.reconnectFromClosed(), true);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
			});
			while (client.connectionState !== AgentHostClientState.Connected) {
				await Promise.resolve();
			}

			assert.deepStrictEqual({
				state: client.connectionState,
				transportCount: transports.length,
			}, {
				state: AgentHostClientState.Connected,
				transportCount: 2,
			});
		});

		suite('windowed state recovery', () => {
			const channel = 'session-store://tenant/sessions/windowed?generation%3D2';
			const flowControl = { clientReceive: agentHostStateReceiveLimits, hostReceive: { windowBytes: 64 * 1024, maxFrameBytes: 1024 } };
			const window = { channel, flowControl, recovery: 'snapshot' };
			const offer = { channel, flowControl: { receive: agentHostStateReceiveLimits } };
			const state: SessionState = {
				provider: 'other-agent', title: 'Initial', status: SessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
			};

			async function fixture() {
				const { client, transports } = createFactoryClient();
				await completeHandshake(transports[0], client.connect());
				const subscription = disposables.add(client.getSubscription<SessionState>(StateComponents.Session, URI.parse(channel), 'test'));
				const request = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
				transports[0].fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { flowControl } });
				transports[0].fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state, fromSeq: 6 } } });
				await flushMicrotasks();
				return { client, transports, subscription };
			}

			for (const type of [ReconnectResultType.Replay, ReconnectResultType.Snapshot]) {
				test(`recovers kept state windows with a snapshot alongside an ordinary ${type} result`, async () => {
					const { client, transports, subscription } = await fixture();
					const { transport, request } = await beginRecovery(client, transports);
					const queued = { type: ActionType.SessionTitleChanged, title: 'x'.repeat(1000) } as const;
					client.dispatch(channel, queued);
					transport.fireWireMessage({
						jsonrpc: '2.0', id: request.id,
						result: type === ReconnectResultType.Replay
							? { type, actions: [], missing: [], windows: { items: [window] } }
							: { type, snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [] }, fromSeq: 7 }], windows: { items: [window] } },
					});
					if (type === ReconnectResultType.Snapshot) {
						await flushMicrotasks();
					}
					const waiting = client.connectionState;
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { ...state, title: 'Recovered' }, fromSeq: 8 } } });
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 9, action: { type: ActionType.SessionTitleChanged, title: 'After snapshot' } } });
					await waitForConnectedWithin(client);
					await flushMicrotasks();
					const frames = transport.sentMessages.filter((message): message is JsonRpcNotification => 'method' in message && message.method === 'channel/frame');
					assert.deepStrictEqual({
						offered: (request.params as { windows?: unknown }).windows,
						waiting, title: subscription.object.verifiedValue?.title,
						resubscribed: findRequest(transport, 'subscribe') !== undefined,
						dispatch: JSON.parse(frames.map(frame => (frame.params as { data: string }).data).join('')),
					}, {
						offered: { items: [offer] }, waiting: AgentHostClientState.Reconnecting, title: 'After snapshot', resubscribed: false,
						dispatch: { jsonrpc: '2.0', method: 'dispatchAction', params: { channel, clientSeq: 1, action: queued } },
					});
				});
			}

			test('reconnect sends both frame limits and accepts legacy-only window recovery', async () => {
				const { client, transports, subscription } = await fixture();
				const { transport, request } = await beginRecovery(client, transports);
				transport.fireWireMessage({
					jsonrpc: '2.0', id: request.id,
					result: {
						type: ReconnectResultType.Replay, actions: [], missing: [],
						windows: {
							items: [{
								channel, recovery: 'snapshot',
								flowControl: JSON.parse('{"clientReceive":{"windowBytes":1048576,"maximumFrameBytes":16777216},"hostReceive":{"windowBytes":65536,"maximumFrameBytes":1024}}'),
							}]
						},
					},
				});
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { ...state, title: 'Legacy recovery' }, fromSeq: 8 } } });
				await waitForConnectedWithin(client);
				assert.deepStrictEqual({ offered: (request.params as { windows?: unknown }).windows, title: subscription.object.verifiedValue?.title }, {
					offered: { items: [{ channel, flowControl: { receive: { windowBytes: 1048576, maxFrameBytes: 16777216, maximumFrameBytes: 16777216 } } }] },
					title: 'Legacy recovery',
				});
			});

			test('does not resend an optimistic action whose echo was missed before windowed snapshot recovery', async () => {
				const { client, transports, subscription } = await fixture();
				const action = { type: ActionType.SessionTitleChanged, title: 'Already processed' } as const;
				client.dispatch(channel, action);
				await flushMicrotasks();
				const pendingBefore = client['_subscriptionManager'].getPendingActions().map(entry => entry.action);
				const { transport, request } = await beginRecovery(client, transports);
				transport.fireWireMessage({
					jsonrpc: '2.0', id: request.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [], windows: { items: [window] } },
				});
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { ...state, title: 'Newer change from another client' }, fromSeq: 8 } } });
				await waitForConnectedWithin(client);
				await flushMicrotasks();
				assert.deepStrictEqual({
					pendingBefore,
					pendingAfter: client['_subscriptionManager'].getPendingActions(),
					resent: findDispatchAction(transport, ActionType.SessionTitleChanged),
					title: subscription.object.verifiedValue?.title,
				}, {
					pendingBefore: [action], pendingAfter: [], resent: undefined, title: 'Newer change from another client',
				});
			});

			for (const reacquireDuringReconnect of [false, true]) {
				test(`does not resume a window released during reconnect and starts fresh counters (reacquireDuringReconnect=${reacquireDuringReconnect})`, async () => {
					const { client, transports, subscription } = await fixture();
					const { transport, request } = await beginRecovery(client, transports);
					const closed = sinon.spy(transport, 'dispose');
					subscription.dispose();
					const reacquired = reacquireDuringReconnect
						? disposables.add(client.getSubscription<SessionState>(StateComponents.Session, URI.parse(channel), 'reacquired'))
						: undefined;
					transport.fireWireMessage({
						jsonrpc: '2.0', id: request.id,
						result: { type: ReconnectResultType.Replay, actions: [], missing: [], windows: { items: [window] } },
					});
					const installed = client['_windowedChannels'].has(channel);
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state, fromSeq: 8 } } });
					await waitForConnectedWithin(client);
					const awaitingRestore = client['_subscriptionsAwaitingRestore'].has(channel);
					const fresh = reacquired ?? disposables.add(client.getSubscription<SessionState>(StateComponents.Session, URI.parse(channel), 'reacquired'));
					const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
					const snapshot = { jsonrpc: '2.0' as const, method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { ...state, title: 'Fresh subscription' }, fromSeq: 9 } } };
					transport.fireWireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { flowControl } });
					transport.fireWireMessage(snapshot);
					await flushMicrotasks();
					client['_windowedChannels'].get(channel)?.flushCredit();
					await flushMicrotasks();
					assert.deepStrictEqual({
						installed, awaitingRestore, closed: closed.called, title: fresh.object.verifiedValue?.title,
						methods: transport.sentMessages.filter((message): message is JsonRpcNotification | JsonRpcRequest => 'method' in message && (message.method === 'unsubscribe' || message.method === 'subscribe')).map(message => message.method),
						credits: transport.sentMessages.filter((message): message is JsonRpcNotification => 'method' in message && message.method === 'channel/credit').map(message => message.params),
					}, {
						installed: false, awaitingRestore: false, closed: false, title: 'Fresh subscription', methods: ['unsubscribe', 'subscribe'],
						credits: [{ channel, consumedBytes: JSON.stringify(snapshot).length * 2 }],
					});
				});
			}

			for (const recovery of ['live', 'replay']) {
				test(`accepts an action in the same batch as a ${recovery} recovery reconnect response`, async () => {
					const { client, transports, subscription } = await fixture();
					const { transport, request } = await beginRecovery(client, transports);
					const closed = sinon.spy(transport, 'dispose');
					transport.fireWireMessage({
						jsonrpc: '2.0', id: request.id,
						result: { type: ReconnectResultType.Replay, actions: [], missing: [], windows: { items: [{ ...window, recovery }] } },
					});
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 9, action: { type: ActionType.SessionTitleChanged, title: 'Same-batch action' } } });
					const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
					transport.fireWireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { flowControl } });
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { ...state, title: 'Older snapshot' }, fromSeq: 8 } } });
					await waitForConnectedWithin(client);
					assert.deepStrictEqual({ closed: closed.called, state: client.connectionState, title: subscription.object.verifiedValue?.title, params: subscribe.params }, {
						closed: false, state: AgentHostClientState.Connected, title: 'Same-batch action', params: offer,
					});
				});
			}

			for (const freshInitialize of [false, true]) {
				test(`${freshInitialize ? 'a fresh initialize' : 'a reconnect without windows'} restores ordinary delivery`, async () => {
					const { client, transports, subscription } = await fixture();
					const { transport, request } = await beginRecovery(client, transports);
					const snapshot = { resource: channel, state: { ...state, title: 'Ordinary' }, fromSeq: 8 };
					if (freshInitialize) {
						transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, error: { code: AhpErrorCodes.NotFound, message: 'Client forgotten' } });
						const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
						transport.fireWireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 8, snapshots: [snapshot] } });
					} else {
						transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Snapshot, snapshots: [snapshot] } });
					}
					await waitForConnectedWithin(client);
					const next = await beginRecovery(client, transports);
					next.transport.fireWireMessage({ jsonrpc: '2.0', id: next.request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
					await waitForConnectedWithin(client);
					assert.deepStrictEqual({
						title: subscription.object.verifiedValue?.title,
						windows: (next.request.params as { windows?: unknown }).windows,
						resubscribed: findRequest(transport, 'subscribe') !== undefined,
					}, { title: 'Ordinary', windows: undefined, resubscribed: false });
				});
			}

			for (const kept of [false, true]) {
				test(kept ? 're-subscribes a kept live window before finishing reconnect' : 're-subscribes a window the host did not keep without waiting on the reconnect gate', async () => {
					const { client, transports, subscription } = await fixture();
					const { transport, request } = await beginRecovery(client, transports);
					transport.fireWireMessage({
						jsonrpc: '2.0', id: request.id,
						result: { type: ReconnectResultType.Replay, actions: [], missing: [], windows: { items: kept ? [{ ...window, recovery: 'live' }] : [] } },
					});
					const subscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
					const waiting = client.connectionState;
					transport.fireWireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { flowControl } });
					transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { ...state, title: 'Resubscribed' }, fromSeq: 8 } } });
					await waitForConnectedWithin(client);
					assert.deepStrictEqual({ params: subscribe.params, waiting, title: subscription.object.verifiedValue?.title, state: client.connectionState }, {
						params: offer, waiting: AgentHostClientState.Reconnecting, title: 'Resubscribed', state: AgentHostClientState.Connected,
					});
				});
			}

			test('recovers kept state windows from snapshots after restoring authentication', async () => {
				const { client, transports, subscription } = await fixture();
				const authenticating = client.authenticate({ resource: 'https://auth.example.com', token: 'cached-credential' });
				const initialAuthentication = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
				transports[0].fireWireMessage({ jsonrpc: '2.0', id: initialAuthentication.id, result: {} });
				await authenticating;
				const { transport, request } = await beginRecovery(client, transports);
				transport.fireWireMessage({
					jsonrpc: '2.0', id: request.id,
					result: { type: ReconnectResultType.Snapshot, snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [] }, fromSeq: 7 }], windows: { items: [window] } },
				});
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot: { resource: channel, state: { ...state, title: 'Recovered' }, fromSeq: 8 } } });
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq: 9, action: { type: ActionType.SessionTitleChanged, title: 'After snapshot' } } });
				const authenticate = await waitForRequestAtWithin(transport, 'authenticate', 0);
				const waiting = client.connectionState;
				transport.fireWireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
				await waitForConnectedWithin(client);
				assert.deepStrictEqual({ waiting, state: client.connectionState, title: subscription.object.verifiedValue?.title, resubscribed: findRequest(transport, 'subscribe') !== undefined }, {
					waiting: AgentHostClientState.Reconnecting, state: AgentHostClientState.Connected, title: 'After snapshot', resubscribed: false,
				});
			});

			test('retries a subscribe whose accepted snapshot was lost with the transport', async () => {
				const { client, transports } = await fixture();
				const pending = client.subscribe(URI.parse(channel));
				const subscribe = await waitForRequestAtWithin(transports[0], 'subscribe', 1);
				transports[0].fireWireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { flowControl } });
				await flushMicrotasks();
				const { transport, request } = await beginRecovery(client, transports);
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [], windows: { items: [window] } } });
				const snapshot = { resource: channel, state: { ...state, title: 'Recovered' }, fromSeq: 8 };
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot } });
				const retry = await waitForRequestAtWithin(transport, 'subscribe', 0);
				transport.fireWireMessage({ jsonrpc: '2.0', id: retry.id, result: { flowControl } });
				transport.fireWireMessage({ jsonrpc: '2.0', method: 'channel/snapshot', params: { channel, snapshot } });
				assert.deepStrictEqual({ params: retry.params, snapshot: await pending }, { params: offer, snapshot });
			});

			test('does not send a subscribe released while waiting for a reconnect', async () => {
				const { client, transports } = await fixture();
				const { transport, request } = await beginRecovery(client, transports);
				const chat = URI.parse('ahp-chat://tenant/released');
				client.getSubscription(StateComponents.Chat, chat, 'test').dispose();
				transport.fireWireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await waitForConnectedWithin(client);
				await flushMicrotasks();
				assert.deepStrictEqual({ subscribed: findRequest(transport, 'subscribe') !== undefined, unsubscribed: findNotification(transport, 'unsubscribe')?.params }, { subscribed: false, unsubscribed: { channel: chat.toString() } });
			});
		});

		test('includes the required root channel in reconnect requests', () => runWithFakedTimers({}, async () => {
			const { client, transports } = createFactoryClient();
			await completeHandshake(transports[0], client.connect());

			const { transport, request } = await beginRecovery(client, transports);
			assert.deepStrictEqual(request.params, {
				channel: ROOT_STATE_URI,
				clientId: client.clientId,
				lastSeenServerSeq: 5,
				subscriptions: [ROOT_STATE_URI],
				_meta: { 'vscode.telemetryLevel': 'off', [AgentHostSessionUrisCapabilityMetaKey]: true, [AgentHostChatUrisCapabilityMetaKey]: true, [AgentHostClientRecentFoldersCapabilityMetaKey]: true },
			});
			transport.fireMessage({
				jsonrpc: '2.0', id: request.id,
				result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
			});
			await waitForConnectedWithin(client);
			client.dispose();
		}));

		test('reuses clientId across transport reconnects', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);
				const originalClientId = client.clientId;

				// Drop the transport; the client should attach a fresh one and
				// reconnect with the same clientId rather than restart from scratch.
				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');

				const params = reconnect.params as { clientId: string; lastSeenServerSeq: number; subscriptions: unknown[] };
				assert.strictEqual(params.clientId, originalClientId);
				assert.strictEqual(params.lastSeenServerSeq, 5);
				assert.ok(Array.isArray(params.subscriptions));

				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});

				await flushMicrotasks();
				assert.deepStrictEqual(findRootConfigValue(reconnectTransport.sentMessages, AgentHostWorkspaceTrustConfigKey), { enabled: true, trustedUris: [] });
				client.dispose();
			});
		});

		test('awaits deferred canonical workspace trust lookup before releasing queued requests on connect and reconnect', async function () {
			this.timeout(10_000);
			const authority = 'dev-container+2f55736572732f616c65782f7265706f';
			const identity = `vscode-remote://${authority}`;
			const folder = URI.from({ scheme: Schemas.vscodeRemote, authority, path: '/workspaces/repo' });
			const transports: TestClientProtocolTransport[] = [];
			let pendingTrust = new DeferredPromise<boolean>();
			const trustService = new class extends TestWorkspaceTrustManagementService {
				override getTrustedUris() { return []; }
				override async getUriTrustInfo(uri: URI) { return { uri, trusted: await pendingTrust.p }; }
			};
			const client = disposables.add(new AgentHostProtocolClient(
				identity,
				() => {
					const t = disposables.add(new TestClientProtocolTransport());
					transports.push(t);
					onDidCreateTransport.fire();
					return t;
				},
				{
					reconnectPolicy: immediateReconnectPolicy,
					resourceUris: createEditorRemoteAgentHostResourceUriMapper(authority, agentHostAuthority(identity)),
					workspaceTrustCandidates: { getUris: () => [folder] },
				},
				new NullLogService(),
				createPermissionService(),
				new TestConfigurationService(),
				NullTelemetryService,
				workspaceTrustEnablementService,
				trustService,
				createWorkspaceTrustServices().request,
				nullAssignmentService,
			));

			// Initial connect: queue a session request while connecting; neither Connected nor the queued request may release until trust resolves.
			let connectResolved = false;
			const connectPromise = client.connect().then(() => { connectResolved = true; });
			const initialListPromise = client.listSessions();
			transports[0].connectDeferred.complete();
			const initReq = await waitForRequest(transports[0], 'initialize');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initReq.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 5, agents: [] },
			});
			await flushMicrotasks();
			const beforeConnectTrust = {
				connectResolved,
				state: client.connectionState,
				listSent: findRequest(transports[0], 'listSessions') !== undefined,
			};

			pendingTrust.complete(true);
			await connectPromise;
			const initialListReq = await waitForRequest(transports[0], 'listSessions');
			transports[0].fireMessage({ jsonrpc: '2.0', id: initialListReq.id, result: { items: [] } });
			await initialListPromise;
			const connectTrustIndex = transports[0].sentMessages.indexOf(findRootConfigNotification(transports[0].sentMessages, AgentHostWorkspaceTrustConfigKey));
			const connectListIndex = transports[0].sentMessages.indexOf(initialListReq);

			// Reconnect: defer canonical trust again and queue a request while reconnecting.
			pendingTrust = new DeferredPromise<boolean>();
			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectListPromise = client.listSessions();
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnectReq = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: reconnectReq.id,
				result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
			});
			await flushMicrotasks();
			const beforeReconnectTrust = {
				state: client.connectionState,
				listSent: findRequest(reconnectTransport, 'listSessions') !== undefined,
			};

			pendingTrust.complete(true);
			await waitForConnectedWithin(client);
			const reconnectListReq = await waitForRequest(reconnectTransport, 'listSessions');
			reconnectTransport.fireMessage({ jsonrpc: '2.0', id: reconnectListReq.id, result: { items: [] } });
			await reconnectListPromise;
			const reconnectTrustIndex = reconnectTransport.sentMessages.indexOf(findRootConfigNotification(reconnectTransport.sentMessages, AgentHostWorkspaceTrustConfigKey));
			const reconnectListIndex = reconnectTransport.sentMessages.indexOf(reconnectListReq);

			assert.deepStrictEqual({
				beforeConnectTrust,
				connectTrustValue: findRootConfigValue(transports[0].sentMessages, AgentHostWorkspaceTrustConfigKey),
				connectTrustBeforeList: connectTrustIndex >= 0 && connectTrustIndex < connectListIndex,
				beforeReconnectTrust,
				reconnectTrustValue: findRootConfigValue(reconnectTransport.sentMessages, AgentHostWorkspaceTrustConfigKey),
				reconnectTrustBeforeList: reconnectTrustIndex >= 0 && reconnectTrustIndex < reconnectListIndex,
			}, {
				beforeConnectTrust: { connectResolved: false, state: AgentHostClientState.Connecting, listSent: false },
				connectTrustValue: { enabled: true, trustedUris: [URI.file('/workspaces/repo').toString()] },
				connectTrustBeforeList: true,
				beforeReconnectTrust: { state: AgentHostClientState.Reconnecting, listSent: false },
				reconnectTrustValue: { enabled: true, trustedUris: [URI.file('/workspaces/repo').toString()] },
				reconnectTrustBeforeList: true,
			});
		});

		test('retries with a fresh initialize when the factory transport closes during initial connect', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const connectPromise = assert.rejects(client.connect());

			client.notifyTransportClosed();
			await waitForReconnecting(client);
			transports[0].connectDeferred.error(new Error('Initial transport closed'));
			await connectPromise;

			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});

			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
			});
			await flushMicrotasks();

			assert.strictEqual(client.connectionState, AgentHostClientState.Connected);
		});

		test('sends an assignment context that changes during a reconnect ahead of actions queued during it', async () => {
			const assignmentService = disposables.add(new TestAssignmentService(['exp-a:1']));
			const { client, transports } = createFactoryClient(createPermissionService(), undefined, new TestClientIdentityTelemetryService(), immediateReconnectPolicy, undefined, undefined, undefined, undefined, undefined, assignmentService);
			await flushMicrotasks();
			await completeHandshake(transports[0], client.connect(), { [AgentHostClientAssignmentContextMetaKey]: true });

			transports[0].fireClose();
			await waitForReconnecting(client);
			client.dispatch(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { queuedDuringReconnect: true } });
			const replacement = await waitForTransport(transports, 1);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequest(replacement, 'reconnect');
			assignmentService.refetch(['exp-a:2']);
			await flushMicrotasks();
			replacement.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			await waitForConnectedWithin(client);

			const notificationIndex = replacement.sentMessages.findIndex(message => hasKey(message, { method: true }) && message.method === ClientAssignmentContextChangedNotification);
			const queuedActionIndex = replacement.sentMessages.indexOf(findRootConfigNotification(replacement.sentMessages, 'queuedDuringReconnect'));
			assert.deepStrictEqual({
				reconnectMeta: (reconnect.params as { _meta?: Record<string, unknown> })._meta?.[AgentHostClientAssignmentContextMetaKey],
				notification: (replacement.sentMessages[notificationIndex] as JsonRpcNotification | undefined)?.params,
				sentBeforeQueuedAction: notificationIndex !== -1 && notificationIndex < queuedActionIndex,
			}, {
				reconnectMeta: 'exp-a:1',
				notification: { assignmentContext: 'exp-a:2' },
				sentBeforeQueuedAction: true,
			});
		});

		test('registers validated secondary assignment context across initialize, notifications, and reconnect', async () => {
			const telemetry = new TestClientIdentityTelemetryService();
			const { client, transports } = createFactoryClient(createPermissionService(), undefined, telemetry, immediateReconnectPolicy);

			// Deliver initialize response (v1) and a live notification (v2) synchronously before microtask continuation: v1 must not overwrite v2.
			const connectPromise = client.connect();
			transports[0].connectDeferred.complete();
			const init = await waitForRequest(transports[0], 'initialize');
			transports[0].fireMessage({
				jsonrpc: '2.0',
				id: init.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 5, snapshots: [], _meta: { [AgentHostSecondaryAssignmentContextMetaKey]: 'secondary:1;flight:a' } },
			});
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: { assignmentContext: 'secondary:2' } });
			await connectPromise;

			// Malformed, non-string/non-object, and path/email/whitespace payloads are ignored without throwing or registering a trusted property.
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: { assignmentContext: '' } });
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: { assignmentContext: 'bad value with spaces' } });
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: { assignmentContext: 'user:a@b.com' } });
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: { assignmentContext: 'path:/home/user' } });
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: { assignmentContext: 42 } });
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: null });
			transports[0].fireExtensionNotification({ jsonrpc: '2.0', method: SecondaryAssignmentContextChangedNotification, params: {} });

			// Reconnect with invalid _meta is ignored.
			transports[0].fireClose();
			await waitForReconnecting(client);
			const badReconnectTransport = await waitForTransport(transports, 1);
			badReconnectTransport.connectDeferred.complete();
			const badReconnect = await waitForRequest(badReconnectTransport, 'reconnect');
			badReconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: badReconnect.id,
				result: {
					type: ReconnectResultType.Replay,
					actions: [],
					missing: [],
					_meta: { [AgentHostSecondaryAssignmentContextMetaKey]: 'not valid' },
				},
			});
			await waitForConnectedWithin(client);

			// Reconnect with valid _meta applies it synchronously.
			badReconnectTransport.fireClose();
			await waitForReconnecting(client);
			const replacement = await waitForTransport(transports, 2);
			replacement.connectDeferred.complete();
			const reconnect = await waitForRequest(replacement, 'reconnect');
			replacement.fireMessage({
				jsonrpc: '2.0',
				id: reconnect.id,
				result: {
					type: ReconnectResultType.Replay,
					actions: [],
					missing: [],
					_meta: { [AgentHostSecondaryAssignmentContextMetaKey]: 'secondary:3;flight:b' },
				},
			});
			await waitForConnectedWithin(client);

			// Malformed _meta on initialize (including non-string) is ignored.
			const invalidTelemetry = new TestClientIdentityTelemetryService();
			const invalid = createFactoryClient(createPermissionService(), undefined, invalidTelemetry, immediateReconnectPolicy);
			await completeHandshake(invalid.transports[0], invalid.client.connect(), { [AgentHostSecondaryAssignmentContextMetaKey]: 123 });

			assert.deepStrictEqual({
				experimentProperties: telemetry.experimentProperties,
				invalidExperimentProperties: invalidTelemetry.experimentProperties,
			}, {
				experimentProperties: [
					{ name: SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, value: 'secondary:1;flight:a' },
					{ name: SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, value: 'secondary:2' },
					{ name: SECONDARY_ASSIGNMENT_CONTEXT_PROPERTY, value: 'secondary:3;flight:b' },
				],
				invalidExperimentProperties: [],
			});
		});

		test('falls back to initialize with client info when the server forgot the client', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient(createPermissionService(), agentsWindowAgentHostClientInfo, new TestClientIdentityTelemetryService(), immediateReconnectPolicy);
			let connectedRequest = Disposable.None;
			disposables.add(toDisposable(() => {
				connectedRequest.dispose();
				client.dispose();
			}));
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);
			connectedRequest = Event.once(Event.filter(client.onDidChangeConnectionState, state => state === AgentHostClientState.Connected))(() => {
				void client.listSessions().catch(() => { });
			});

			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			assert.deepStrictEqual((reconnect.params as { _meta?: Record<string, unknown> })._meta, {
				[AgentHostSessionUrisCapabilityMetaKey]: true,
				[AgentHostChatUrisCapabilityMetaKey]: true,
				[AgentHostClientRecentFoldersCapabilityMetaKey]: true,
				'vscode.telemetryLevel': 'all',
				'vscode.clientMachineId': 'client-machine-id',
				'vscode.clientDevDeviceId': 'client-dev-device-id',
			});
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});

			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			assert.deepStrictEqual({
				clientInfo: (initialize.params as { clientInfo?: Implementation }).clientInfo,
				protocolVersions: (initialize.params as { protocolVersions: readonly string[] }).protocolVersions,
				meta: (initialize.params as { _meta?: Record<string, unknown> })._meta,
			}, {
				clientInfo: agentsWindowAgentHostClientInfo,
				protocolVersions: ['1.0.0', '0.10.0', '0.9.0'],
				meta: {
					[AgentHostSessionUrisCapabilityMetaKey]: true,
					[AgentHostChatUrisCapabilityMetaKey]: true,
					[AgentHostClientRecentFoldersCapabilityMetaKey]: true,
					'vscode.telemetryLevel': 'all',
					'vscode.clientMachineId': 'client-machine-id',
					'vscode.clientDevDeviceId': 'client-dev-device-id',
				},
			});
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				id: initialize.id,
				result: { protocolVersion: '0.10.0', serverSeq: 0, snapshots: [] },
			});
			await flushMicrotasks();
			const managedSettingsIndex = reconnectTransport.sentMessages.findIndex(message => hasKey(message, { method: true }) && message.method === 'setClientManagedSettingsPermissions');
			const sandboxPolicyIndex = reconnectTransport.sentMessages.findIndex(message => hasKey(message, { method: true }) && message.method === 'setClientSandboxRequired');
			const listSessionsIndex = reconnectTransport.sentMessages.findIndex(message => hasKey(message, { method: true }) && message.method === 'listSessions');
			assert.strictEqual(client.connectionState, AgentHostClientState.Connected);
			assert.ok(managedSettingsIndex >= 0 && managedSettingsIndex < listSessionsIndex, 'managed settings must be sent before requests triggered by the connected transition');
			assert.strictEqual(sandboxPolicyIndex, -1, 'legacy sandbox policy must not be forwarded on reconnect');
		});

		for (const connectionKind of [AgentHostClientConnectionKind.WebPubSub, AgentHostClientConnectionKind.MissionControl]) {
			test(`${connectionKind} restores relay identity before cached scoped credentials without concurrent authentication`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				const resource = 'https://identity.example.test';
				let resolutions = 0;
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false }, undefined, {
					resolveInitialAuthentication: async () => ({ resource, token: `identity-${++resolutions}` }),
				}, undefined, connectionKind);
				const initialTransport = transports[0];
				const connecting = completeHandshake(initialTransport, client.connect());
				const identity = await waitForRequestAtWithin(initialTransport, 'authenticate', 0);
				initialTransport.fireMessage({ jsonrpc: '2.0', id: identity.id, result: {} });
				const root = { snapshot: { resource: ROOT_STATE_URI, fromSeq: 5, state: { agents: [] } } };
				const initialRoot = await waitForRequestAtWithin(initialTransport, 'subscribe', 0);
				initialTransport.fireMessage({ jsonrpc: '2.0', id: initialRoot.id, result: root });
				await connecting;

				for (const [index, scopes] of [['read'], ['write']].entries()) {
					const authenticating = client.authenticate({ resource, scopes, token: `cached-${index}` });
					const authenticate = await waitForRequestAtWithin(initialTransport, 'authenticate', index + 1);
					initialTransport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
					const subscribe = await waitForRequestAtWithin(initialTransport, 'subscribe', index + 1);
					initialTransport.fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: root });
					await authenticating;
				}

				const { transport, request } = await beginRecovery(client, transports);
				transport.fireMessage({ jsonrpc: '2.0', id: request.id, error: { code: AhpErrorCodes.NotFound, message: 'Fresh relay initialization required' } });
				const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
				transport.fireMessage({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 5, snapshots: [] } });

				const checkpoints: { sent: number; params: JsonRpcRequest['params'] }[] = [];
				for (let index = 0; index < 3; index++) {
					const authentication = await waitForRequestAtWithin(transport, 'authenticate', index);
					await flushMicrotasks();
					const requests = transport.sentMessages.filter(message => hasKey(message, { method: true }) && message.method === 'authenticate');
					checkpoints.push({ sent: requests.length, params: authentication.params });
					transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
				}
				const restoredRoot = await waitForRequestAtWithin(transport, 'subscribe', 0);
				transport.fireMessage({ jsonrpc: '2.0', id: restoredRoot.id, result: root });
				await waitForConnectedWithin(client);
				assert.deepStrictEqual({ checkpoints, state: client.connectionState }, {
					checkpoints: [
						{ sent: 1, params: { channel: ROOT_STATE_URI, resource, scopes: undefined, token: 'identity-2' } },
						{ sent: 2, params: { channel: ROOT_STATE_URI, resource, scopes: ['read'], token: 'cached-0' } },
						{ sent: 3, params: { channel: ROOT_STATE_URI, resource, scopes: ['write'], token: 'cached-1' } },
					],
					state: AgentHostClientState.Connected,
				});
				client.dispose();
			}));
		}

		for (const resultType of [ReconnectResultType.Replay, ReconnectResultType.Snapshot]) {
			for (const credentials of ['cached', 'resolved'] as const) {
				test(`restores ${credentials} authentication and protected subscriptions after ${resultType} reconnect`, () => runWithFakedTimers({}, async () => {
					let resolutions = 0;
					const resource = 'https://auth.example.com';
					const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, undefined, undefined,
						credentials === 'resolved' ? {
							resolveInitialAuthentication: async () => ({ resource, token: `credential-${++resolutions}` }),
						} : undefined);
					const initialTransport = transports[0];
					const connecting = completeHandshake(initialTransport, client.connect());
					if (credentials === 'resolved') {
						const authenticate = await waitForRequestAtWithin(initialTransport, 'authenticate', 0);
						initialTransport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
					}
					await connecting;
					if (credentials === 'cached') {
						const authenticating = client.authenticate({ resource, token: 'credential-1' });
						const authenticate = await waitForRequestAtWithin(initialTransport, 'authenticate', 0);
						initialTransport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
						await authenticating;
					}

					const sessionUri = URI.parse('ahp-session:/host-session');
					const chatUri = URI.parse('ahp-chat:/host-chat');
					const sessionState: SessionState = {
						...createSessionState({
							resource: sessionUri.toString(), provider: 'remote-agent', title: 'Session', status: SessionStatus.Idle,
							createdAt: '2026-10-02T00:00:00.000Z', modifiedAt: '2026-10-02T00:00:00.000Z',
						}),
						lifecycle: SessionLifecycle.Ready,
						defaultChat: chatUri.toString(),
					};
					const chatState = createChatState({
						resource: chatUri.toString(), title: 'Chat', status: SessionStatus.Idle, modifiedAt: '2026-10-02T00:00:00.000Z',
					});
					const session = disposables.add(client.getSubscription<SessionState>(StateComponents.Session, sessionUri, 'test'));
					const chat = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, chatUri, 'test'));
					const subscriptionErrors: Error[] = [];
					disposables.add(session.object.onDidError!(error => subscriptionErrors.push(error)));
					disposables.add(chat.object.onDidError!(error => subscriptionErrors.push(error)));
					for (const [index, snapshot] of [
						{ resource: sessionUri.toString(), state: sessionState, fromSeq: 5 },
						{ resource: chatUri.toString(), state: chatState, fromSeq: 5 },
					].entries()) {
						const subscribe = await waitForRequestAtWithin(initialTransport, 'subscribe', index);
						initialTransport.fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { snapshot } });
					}
					await flushMicrotasks();

					const { transport, request } = await beginRecovery(client, transports);
					client.dispatch(sessionUri.toString(), { type: ActionType.SessionTitleChanged, title: 'Queued title' });
					transport.fireMessage({
						jsonrpc: '2.0', id: request.id,
						result: resultType === ReconnectResultType.Replay
							? { type: resultType, actions: [], missing: [sessionUri.toString(), chatUri.toString()] }
							: { type: resultType, snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 1 }, fromSeq: 6 }] },
					});
					await flushMicrotasks();
					assert.deepStrictEqual({
						state: client.connectionState,
						subscriptionErrors,
						subscribe: findRequest(transport, 'subscribe'),
						dispatch: findDispatchAction(transport, ActionType.SessionTitleChanged),
					}, {
						state: AgentHostClientState.Reconnecting, subscriptionErrors: [], subscribe: undefined, dispatch: undefined,
					});

					const authenticate = await waitForRequestAtWithin(transport, 'authenticate', 0);
					assert.deepStrictEqual(authenticate.params, {
						channel: ROOT_STATE_URI, resource, token: credentials === 'resolved' ? 'credential-2' : 'credential-1', scopes: undefined,
					});
					transport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
					const sessionSubscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
					assert.deepStrictEqual(sessionSubscribe.params, { channel: sessionUri.toString(), flowControl: { receive: agentHostStateReceiveLimits } });
					transport.fireMessage({
						jsonrpc: '2.0', id: sessionSubscribe.id,
						result: { snapshot: { resource: sessionUri.toString(), state: sessionState, fromSeq: 7 } },
					});
					const chatSubscribe = await waitForRequestAtWithin(transport, 'subscribe', 1);
					assert.deepStrictEqual({
						params: chatSubscribe.params,
						state: client.connectionState,
						dispatch: findDispatchAction(transport, ActionType.SessionTitleChanged),
					}, { params: { channel: chatUri.toString(), flowControl: { receive: agentHostStateReceiveLimits } }, state: AgentHostClientState.Reconnecting, dispatch: undefined });
					const restoredChat: ChatState = {
						...chatState,
						activeTurn: {
							id: 'resumed-turn', startedAt: '2026-10-02T00:01:00.000Z',
							message: { text: 'Are you still there?', origin: { kind: MessageKind.User } },
							responseParts: [{ kind: ResponsePartKind.Markdown, id: 'reply', content: 'Still' }],
							usage: undefined,
						},
					};
					transport.fireMessage({
						jsonrpc: '2.0', id: chatSubscribe.id,
						result: { snapshot: { resource: chatUri.toString(), state: restoredChat, fromSeq: 8 } },
					});
					await waitForConnectedWithin(client);
					transport.fireMessage({
						jsonrpc: '2.0', method: 'action',
						params: { channel: chatUri.toString(), serverSeq: 9, origin: undefined, action: { type: ActionType.ChatDelta, turnId: 'resumed-turn', partId: 'reply', content: ' here.' } },
					});
					transport.fireMessage({
						jsonrpc: '2.0', method: 'action',
						params: { channel: chatUri.toString(), serverSeq: 10, origin: undefined, action: chatTurnComplete('resumed-turn', 1000) },
					});
					const state = chat.object.value;
					assert.ok(state && !(state instanceof Error));
					assert.deepStrictEqual({
						state: client.connectionState, subscriptionErrors, resolutions,
						dispatch: findDispatchAction(transport, ActionType.SessionTitleChanged)?.method,
						response: state.turns.at(-1)?.responseParts, activeTurn: state.activeTurn,
					}, {
						state: AgentHostClientState.Connected, subscriptionErrors: [], resolutions: credentials === 'resolved' ? 2 : 0,
						dispatch: 'dispatchAction',
						response: [{ kind: ResponsePartKind.Markdown, id: 'reply', content: 'Still here.' }], activeTurn: undefined,
					});
					client.dispose();
				}));
			}
		}

		for (const code of [AhpErrorCodes.NotFound, AhpErrorCodes.PermissionDenied]) {
			test(`keeps a subscription unavailable when post-authentication restore fails with ${code}`, () => runWithFakedTimers({}, async () => {
				const { client, transports } = createFactoryClient();
				await completeHandshake(transports[0], client.connect());
				const authenticating = client.authenticate({ resource: 'https://auth.example.com', token: 'credential' });
				const initialAuthenticate = await waitForRequestAtWithin(transports[0], 'authenticate', 0);
				transports[0].fireMessage({ jsonrpc: '2.0', id: initialAuthenticate.id, result: {} });
				await authenticating;

				const chatUri = URI.parse('ahp-chat:/unavailable-chat');
				const chat = disposables.add(client.getSubscription<ChatState>(StateComponents.Chat, chatUri, 'test'));
				const subscribe = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
				transports[0].fireMessage({
					jsonrpc: '2.0', id: subscribe.id,
					result: {
						snapshot: {
							resource: chatUri.toString(), fromSeq: 5,
							state: createChatState({ resource: chatUri.toString(), title: 'Chat', status: SessionStatus.Idle, modifiedAt: '2026-10-02T00:00:00.000Z' }),
						},
					},
				});
				await flushMicrotasks();
				client.dispatch(chatUri.toString(), chatTurnStarted('pending-turn', 'Continue', '2026-10-02T00:01:00.000Z'));
				const { transport, request } = await beginRecovery(client, transports);
				transport.fireMessage({
					jsonrpc: '2.0', id: request.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [chatUri.toString()] },
				});
				const authenticate = await waitForRequestAtWithin(transport, 'authenticate', 0);
				transport.fireMessage({ jsonrpc: '2.0', id: authenticate.id, result: {} });
				const restoredSubscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
				transport.fireMessage({ jsonrpc: '2.0', id: restoredSubscribe.id, error: { code, message: 'Resource unavailable' } });
				await waitForConnectedWithin(client);

				assert.deepStrictEqual({
					state: client.connectionState,
					unavailable: chat.object.value instanceof Error,
					replayedTurn: findDispatchAction(transport, ActionType.ChatTurnStarted),
				}, {
					state: AgentHostClientState.Connected, unavailable: true, replayedTurn: undefined,
				});
				client.dispose();
			}));
		}

		test('restores subscriptions before replaying pending actions when the server forgot the client', async function () {
			this.timeout(10_000);
			const { client, transports, configurationService } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, 'on');
			const inspect = configurationService.inspect.bind(configurationService);
			configurationService.inspect = <T>(key: string) => {
				const inspected = inspect<T>(key);
				return { ...inspected, policyValue: key === AgentSandboxSettingId.AgentSandboxEnabled ? inspected.value : undefined };
			};
			const sessionUri = URI.parse('copilot:/test-session');
			const chatUri = URI.parse('ahp-chat://default/test-session');
			const annotationsUri = URI.parse(buildAnnotationsUri(sessionUri.toString()));
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);

			const sessionRef = client.getSubscription(StateComponents.Session, sessionUri, 'test');
			const initialSessionSubscribe = await waitForRequestAt(transports[0], 'subscribe', 0);
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialSessionSubscribe.id,
				result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 5 } },
			});
			const chatRef = client.getSubscription(StateComponents.Chat, chatUri, 'test');
			const initialChatSubscribe = await waitForRequestAt(transports[0], 'subscribe', 1);
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialChatSubscribe.id,
				result: { snapshot: { resource: chatUri.toString(), state: { turns: [] }, fromSeq: 5 } },
			});
			const annotationsRef = client.getSubscription(StateComponents.Annotations, annotationsUri, 'test');
			const initialAnnotationsSubscribe = await waitForRequestAt(transports[0], 'subscribe', 2);
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialAnnotationsSubscribe.id,
				result: { snapshot: { resource: annotationsUri.toString(), state: { annotations: [] }, fromSeq: 5 } },
			});
			const meta = { 'example.other': true };
			const accountId = '["github","account",null]';
			const authentication = client.authenticate({ resource: 'https://api.github.com', token: 'token', expiresIn: 3600, accountId, _meta: meta });
			const initialAuthenticate = await waitForRequest(transports[0], 'authenticate');
			const initialParams = initialAuthenticate.params as AuthenticateParams;
			assert.deepStrictEqual({ accountId: initialParams.accountId, _meta: initialParams._meta }, { accountId, _meta: meta });
			transports[0].fireMessage({ jsonrpc: '2.0', id: initialAuthenticate.id, result: {} });
			await authentication;
			await flushMicrotasks();

			client.dispatch(chatUri.toString(), chatTurnStarted('turn-after-restart', 'Continue', '2026-08-09T00:00:00.000Z'));
			const initialDispatch = findDispatchAction(transports[0], ActionType.ChatTurnStarted);
			assert.ok(initialDispatch);
			client.dispatch(annotationsUri.toString(), {
				type: ActionType.AnnotationsSet,
				annotation: {
					id: 'feedback-1',
					origin: { session: sessionUri.toString(), turnId: 'turn-after-restart' },
					resource: 'file:///reviewed.ts',
					resolved: false,
					entries: [{ id: 'feedback-1:0', text: 'Please revisit this.' }],
				},
			});
			assert.ok(findDispatchAction(transports[0], ActionType.AnnotationsSet));

			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: PROTOCOL_VERSION,
					serverSeq: 0,
					snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 0 }, fromSeq: 0 }],
				},
			});

			const restoredAuthenticate = await waitForRequestAt(reconnectTransport, 'authenticate', 0);
			const restoredParams = restoredAuthenticate.params as AuthenticateParams;
			assert.deepStrictEqual({ accountId: restoredParams.accountId, _meta: restoredParams._meta }, { accountId, _meta: meta });
			const restoredExpiresIn = (restoredAuthenticate.params as { expiresIn?: number }).expiresIn;
			assert.ok(restoredExpiresIn !== undefined && restoredExpiresIn > 0 && restoredExpiresIn <= 3600);
			const managedSettings = reconnectTransport.sentMessages.find(message => hasKey(message, { method: true }) && message.method === 'setClientManagedSettingsPermissions');
			const sandboxPolicy = reconnectTransport.sentMessages.find(message => hasKey(message, { method: true }) && message.method === 'setClientSandboxRequired');
			assert.strictEqual(sandboxPolicy, undefined, 'legacy sandbox policy must not be restored after fresh initialization');
			assert.ok(managedSettings, 'managed settings should be restored after fresh initialization');
			assert.ok(
				reconnectTransport.sentMessages.indexOf(managedSettings) < reconnectTransport.sentMessages.indexOf(restoredAuthenticate),
				'managed settings should be restored before authentication and subscriptions',
			);
			reconnectTransport.fireMessage({ jsonrpc: '2.0', id: restoredAuthenticate.id, result: {} });
			const restoredSessionSubscribe = await waitForRequestAt(reconnectTransport, 'subscribe', 0);
			assert.strictEqual((restoredSessionSubscribe.params as { channel: string }).channel, sessionUri.toString());
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoredSessionSubscribe.id,
				result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 1 } },
			});
			const restoredChatSubscribe = await waitForRequestAt(reconnectTransport, 'subscribe', 1);
			assert.strictEqual((restoredChatSubscribe.params as { channel: string }).channel, chatUri.toString());
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoredChatSubscribe.id,
				result: { snapshot: { resource: chatUri.toString(), state: { turns: [] }, fromSeq: 2 } },
			});
			const restoredAnnotationsSubscribe = await waitForRequestAt(reconnectTransport, 'subscribe', 2);
			assert.strictEqual((restoredAnnotationsSubscribe.params as { channel: string }).channel, annotationsUri.toString());
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoredAnnotationsSubscribe.id,
				result: { snapshot: { resource: annotationsUri.toString(), state: { annotations: [] }, fromSeq: 2 } },
			});
			await flushMicrotasks();

			const replayed = findDispatchAction(reconnectTransport, ActionType.ChatTurnStarted);
			assert.ok(replayed, 'pending turn should replay after the session and chat are restored');
			assert.ok(
				reconnectTransport.sentMessages.indexOf(replayed) > reconnectTransport.sentMessages.indexOf(restoredChatSubscribe),
				'pending turn should be sent after subscription restoration',
			);
			const replayedAnnotation = findDispatchAction(reconnectTransport, ActionType.AnnotationsSet);
			assert.ok(replayedAnnotation, 'pending annotation should replay after its subscription is restored');
			assert.ok(
				reconnectTransport.sentMessages.indexOf(replayedAnnotation) > reconnectTransport.sentMessages.indexOf(restoredAnnotationsSubscribe),
				'pending annotation should be sent after subscription restoration',
			);

			annotationsRef.dispose();
			chatRef.dispose();
			sessionRef.dispose();
			client.dispose();
		});

		test('restores subscriptions when a cached resource authentication is rejected after a host restart', async function () {
			this.timeout(20_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const sessionUri = URI.parse('codex:/stuck-session');
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);

			const sessionRef = client.getSubscription(StateComponents.Session, sessionUri, 'test');
			const initialSubscribe = await waitForRequest(transports[0], 'subscribe');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialSubscribe.id,
				result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 5 } },
			});
			const authentication = client.authenticate({ resource: 'https://mcp.example.com', token: 'token' });
			const initialAuthenticate = await waitForRequest(transports[0], 'authenticate');
			transports[0].fireMessage({ jsonrpc: '2.0', id: initialAuthenticate.id, result: {} });
			await authentication;
			await flushMicrotasks();

			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: PROTOCOL_VERSION,
					serverSeq: 0,
					snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 0 }, fromSeq: 0 }],
				},
			});

			// The restarted host no longer accepts this cached third-party token.
			// That must not abort the restart recovery: the session channel still
			// holds pre-restart state and would otherwise never be reseated.
			const restoredAuthenticate = await waitForRequestAt(reconnectTransport, 'authenticate', 0);
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoredAuthenticate.id,
				error: { code: AhpErrorCodes.AuthRequired, message: 'Authentication failed for resource: https://mcp.example.com' },
			});

			const restoredSubscribe = await waitForRequestAtWithin(reconnectTransport, 'subscribe', 0);
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoredSubscribe.id,
				result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 3 } },
			});
			await waitForConnectedWithin(client);

			assert.deepStrictEqual({
				channel: (restoredSubscribe.params as { channel: string }).channel,
				state: client.connectionState,
			}, {
				channel: sessionUri.toString(),
				state: AgentHostClientState.Connected,
			});

			sessionRef.dispose();
			client.dispose();
		});

		test('finishes an interrupted post-restart subscription restore on the next reconnect', async function () {
			this.timeout(20_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const sessionUri = URI.parse('codex:/stuck-session');
			const chatUri = URI.parse('ahp-chat://default/stuck-session');
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);

			const sessionRef = client.getSubscription(StateComponents.Session, sessionUri, 'test');
			const initialSessionSubscribe = await waitForRequestAt(transports[0], 'subscribe', 0);
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialSessionSubscribe.id,
				result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 5 } },
			});
			const chatRef = client.getSubscription(StateComponents.Chat, chatUri, 'test');
			const initialChatSubscribe = await waitForRequestAt(transports[0], 'subscribe', 1);
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialChatSubscribe.id,
				result: { snapshot: { resource: chatUri.toString(), state: { turns: [] }, fromSeq: 5 } },
			});
			await flushMicrotasks();

			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: PROTOCOL_VERSION,
					serverSeq: 22,
					snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 0 }, fromSeq: 22 }],
				},
			});

			// The session is reseated, then the transport drops before the chat
			// channel gets its snapshot.
			const restoredSessionSubscribe = await waitForRequestAtWithin(reconnectTransport, 'subscribe', 0);
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoredSessionSubscribe.id,
				result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 23 } },
			});
			await flushMicrotasks();
			reconnectTransport.fireClose();
			await waitForReconnecting(client);

			// The host now remembers the client, so this reconnect resolves to a
			// replay — which carries no snapshot for the chat channel.
			const secondTransport = await waitForTransport(transports, 2);
			secondTransport.connectDeferred.complete();
			const secondReconnect = await waitForRequest(secondTransport, 'reconnect');
			secondTransport.fireMessage({
				jsonrpc: '2.0', id: secondReconnect.id,
				result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
			});

			const restoredChatSubscribe = await waitForRequestAtWithin(secondTransport, 'subscribe', 0);
			secondTransport.fireMessage({
				jsonrpc: '2.0', id: restoredChatSubscribe.id,
				result: { snapshot: { resource: chatUri.toString(), state: { turns: [] }, fromSeq: 40 } },
			});
			await waitForConnectedWithin(client);

			assert.deepStrictEqual({
				resubscribedAfterReplay: (restoredChatSubscribe.params as { channel: string }).channel,
				sessionResubscribedAgain: secondTransport.sentMessages.filter(
					message => hasKey(message, { method: true }) && message.method === 'subscribe'
						&& (message.params as { channel: string }).channel === sessionUri.toString(),
				).length,
				state: client.connectionState,
			}, {
				resubscribedAfterReplay: chatUri.toString(),
				sessionResubscribedAgain: 0,
				state: AgentHostClientState.Connected,
			});

			chatRef.dispose();
			sessionRef.dispose();
			client.dispose();
		});

		test('keeps an action that arrives before the post-restart restore snapshot', async function () {
			this.timeout(20_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const chatUri = URI.parse('ahp-chat://default/racing-session');
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);

			const chatRef = client.getSubscription<{ turns: { id: string; state?: TurnState }[] }>(StateComponents.Chat, chatUri, 'test');
			const initialSubscribe = await waitForRequest(transports[0], 'subscribe');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialSubscribe.id,
				result: { snapshot: { resource: chatUri.toString(), state: { turns: [] }, fromSeq: 5 } },
			});
			await flushMicrotasks();

			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: PROTOCOL_VERSION,
					serverSeq: 22,
					snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 0 }, fromSeq: 22 }],
				},
			});

			// The channel is already live server-side, so an action newer than
			// the snapshot being computed can reach the client first. It must
			// survive the older snapshot that follows.
			const restoreSubscribe = await waitForRequestAtWithin(reconnectTransport, 'subscribe', 0);
			const completion: ChatTurnCompleteAction = chatTurnComplete('turn-1', 10);
			reconnectTransport.fireMessage({
				jsonrpc: '2.0',
				method: 'action',
				params: {
					channel: chatUri.toString(),
					action: completion,
					serverSeq: 24,
					origin: undefined,
				},
			});
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoreSubscribe.id,
				result: {
					snapshot: {
						resource: chatUri.toString(),
						// An in-flight turn lives in `activeTurn`; this is exactly the
						// stale shape that left the UI spinning forever.
						state: {
							turns: [],
							activeTurn: {
								id: 'turn-1',
								startedAt: '2026-09-02T00:00:00.000Z',
								message: { text: 'hi', origin: { kind: MessageKind.User } },
								responseParts: [],
								usage: undefined,
							},
						},
						fromSeq: 23,
					},
				},
			});
			await waitForConnectedWithin(client);

			const value = chatRef.object.value as { turns: { id: string; state?: TurnState }[]; activeTurn?: { id: string } };
			assert.deepStrictEqual({
				turnStates: value.turns.map(turn => turn.state),
				stillActive: value.activeTurn?.id,
			}, {
				turnStates: [TurnState.Complete],
				stillActive: undefined,
			});

			chatRef.dispose();
			client.dispose();
		});

		test('finishes an interrupted authentication restore on the next reconnect', async function () {
			this.timeout(20_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);

			const authentication = client.authenticate({ resource: 'https://sandbox.example.com', token: 'sealed' });
			const initialAuthenticate = await waitForRequest(transports[0], 'authenticate');
			transports[0].fireMessage({ jsonrpc: '2.0', id: initialAuthenticate.id, result: {} });
			await authentication;
			await flushMicrotasks();

			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
			});

			// The transport dies after the authenticate frame goes out but before
			// the host answers, so the credential may never have landed.
			await waitForRequestAtWithin(reconnectTransport, 'authenticate', 0);
			reconnectTransport.fireClose();
			await waitForReconnecting(client);

			// The host remembers the client now, so this reconnect is a replay —
			// which historically never revisited authentication.
			const secondTransport = await waitForTransport(transports, 2);
			secondTransport.connectDeferred.complete();
			const secondReconnect = await waitForRequest(secondTransport, 'reconnect');
			secondTransport.fireMessage({
				jsonrpc: '2.0', id: secondReconnect.id,
				result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
			});

			const retriedAuthenticate = await waitForRequestAtWithin(secondTransport, 'authenticate', 0);
			secondTransport.fireMessage({ jsonrpc: '2.0', id: retriedAuthenticate.id, result: {} });
			await waitForConnectedWithin(client);

			assert.deepStrictEqual({
				resource: (retriedAuthenticate.params as { resource: string }).resource,
				state: client.connectionState,
			}, {
				resource: 'https://sandbox.example.com',
				state: AgentHostClientState.Connected,
			});

			client.dispose();
		});

		test('marks an Automation catalogue subscription missing when restore fails', async function () {
			this.timeout(10_000);
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, immediateReconnectPolicy);
			const connectPromise = client.connect();
			await completeHandshake(transports[0], connectPromise);

			const catalogRef = client.getSubscription(StateComponents.AutomationCatalog, URI.parse(AUTOMATION_CATALOG_URI), 'test');
			const initialSubscribe = await waitForRequest(transports[0], 'subscribe');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: initialSubscribe.id,
				result: { snapshot: { resource: AUTOMATION_CATALOG_URI, state: { entries: [] }, fromSeq: 5 } },
			});
			await flushMicrotasks();

			transports[0].fireClose();
			await waitForReconnecting(client);
			const reconnectTransport = await waitForTransport(transports, 1);
			reconnectTransport.connectDeferred.complete();
			const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: reconnect.id,
				error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
			});
			const initialize = await waitForRequest(reconnectTransport, 'initialize');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: initialize.id,
				result: {
					protocolVersion: PROTOCOL_VERSION,
					serverSeq: 0,
					snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 0 }, fromSeq: 0 }],
				},
			});

			const restoredSubscribe = await waitForRequest(reconnectTransport, 'subscribe');
			reconnectTransport.fireMessage({
				jsonrpc: '2.0', id: restoredSubscribe.id,
				error: { code: JsonRpcErrorCodes.InternalError, message: 'Catalogue unavailable' },
			});
			await flushMicrotasks();

			assert.deepStrictEqual({
				initialChannel: (initialSubscribe.params as { channel: string }).channel,
				restoredChannel: (restoredSubscribe.params as { channel: string }).channel,
				valueIsError: catalogRef.object.value instanceof Error,
			}, {
				initialChannel: URI.parse(AUTOMATION_CATALOG_URI).toString(),
				restoredChannel: URI.parse(AUTOMATION_CATALOG_URI).toString(),
				valueIsError: true,
			});

			catalogRef.dispose();
			client.dispose();
		});

		test('replays pending optimistic actions after reconnect', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				// Establish a session subscription so dispatch() can apply optimistically.
				const sessionUri = URI.parse('copilot:/test-session');
				const subRef = client.getSubscription(StateComponents.Session, sessionUri, 'test');
				const subscribeReq = await waitForRequest(transports[0], 'subscribe');
				transports[0].fireMessage({
					jsonrpc: '2.0', id: subscribeReq.id,
					result: { snapshot: { resource: sessionUri.toString(), state: { turns: [] }, fromSeq: 5 } },
				});
				await Promise.resolve();

				// Dispatch an optimistic action right before the transport drops.
				const action: SessionTitleChangedAction = {
					type: ActionType.SessionTitleChanged,
					title: 'Renamed by user',
				};
				client.dispatch(sessionUri.toString(), action);
				const initialDispatch = findDispatchAction(transports[0], ActionType.SessionTitleChanged);
				assert.ok(initialDispatch, 'optimistic dispatch should reach the original transport');
				const initialSeq = (initialDispatch.params as { clientSeq: number }).clientSeq;

				// Drop the transport mid-flight. The new transport receives a
				// reconnect RPC plus a replay of the unconfirmed dispatch.
				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});
				await flushMicrotasks();

				const replayed = findDispatchAction(reconnectTransport, ActionType.SessionTitleChanged);
				assert.ok(replayed, 'pending optimistic action should be re-sent after reconnect');
				assert.strictEqual((replayed.params as { clientSeq: number }).clientSeq, initialSeq, 'replayed dispatch must reuse the original clientSeq');

				subRef.dispose();
				client.dispose();
			});
		});

		test('background artifact prompts are never replayed after losing their acknowledgement', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connecting = client.connect();
				await completeHandshake(transports[0], connecting);
				let resets = 0;
				const listener = disposables.add(client.artifactIntegrationTransport.onDidReset!(() => resets++));
				const pending = client.dispatchBackgroundChatAction(buildChatUri(URI.parse('copilot:/session'), 'default'), {
					type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Queued, id: 'artifact-run',
					message: { text: 'Analyse', origin: { kind: MessageKind.User } },
				});
				const rejected = assert.rejects(pending, /uncertain/);
				transports[0].fireClose();
				await rejected;
				await waitForReconnecting(client);
				const next = await waitForTransport(transports, 1);
				next.connectDeferred.complete();
				const reconnect = await waitForRequest(next, 'reconnect');
				next.fireMessage({ jsonrpc: '2.0', id: reconnect.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
				await flushMicrotasks();
				assert.deepStrictEqual({ replayed: findDispatchAction(next, ActionType.ChatPendingMessageSet), resets }, { replayed: undefined, resets: 1 });
				listener.dispose();
				client.dispose();
			});
		});

		test('reconnecting keeps published bundles available until the client is disposed', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const resources = createPermissionService();
			let releases = 0;
			resources.retainSyncedCustomization = () => toDisposable(() => releases++);
			const { client, transports } = createFactoryClient(resources);
			await completeHandshake(transports[0], client.connect());
			const create = client.createSession({
				provider: 'copilot',
				activeClient: {
					clientId: client.clientId,
					tools: [],
					customizations: [syncedBundle('published')],
				},
			});
			const request = await waitForRequest(transports[0], 'createSession');
			transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, result: null });
			await create;
			transports[0].fireClose();
			await waitForReconnecting(client);
			const duringReconnect = releases;
			client.dispose();
			assert.deepStrictEqual({ duringReconnect, releases }, { duringReconnect: 0, releases: 1 });
		}));

		test('attachment grant remains available when a pending turn is replayed after reconnect', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const attachmentUri = URI.file('/attachments/replayed.txt');
				const granted = new Set<string>();
				const permissionService = createResourceServiceStub({
					granted: (_address, uri, mode) => mode === AgentHostPermissionMode.Read && granted.has(uri.toString()),
					onGrantImplicitRead: (_address, uri) => granted.add(uri.toString()),
					readBytes: VSBuffer.fromString('replayed'),
				});
				const { client, transports } = createFactoryClient(permissionService);
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				const chatUri = URI.parse('copilot-chat:/test-chat');
				const subRef = client.getSubscription(StateComponents.Chat, chatUri, 'test');
				const subscribeReq = await waitForRequest(transports[0], 'subscribe');
				transports[0].fireMessage({
					jsonrpc: '2.0', id: subscribeReq.id,
					result: { snapshot: { resource: chatUri.toString(), state: { turns: [] }, fromSeq: 5 } },
				});
				await Promise.resolve();

				client.dispatch(chatUri.toString(), {
					type: ActionType.ChatTurnStarted,
					turnId: 'turn-1',
					startedAt: '2026-07-23T00:00:00.000Z',
					message: {
						text: 'Review this file',
						origin: { kind: MessageKind.User },
						attachments: [{
							type: MessageAttachmentKind.Resource,
							uri: attachmentUri.toString(),
							label: 'replayed.txt',
						}],
					},
				});

				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});
				await flushMicrotasks();

				assert.ok(findDispatchAction(reconnectTransport, ActionType.ChatTurnStarted));
				reconnectTransport.fireMessage({
					jsonrpc: '2.0',
					id: 42,
					method: 'resourceRead',
					params: { channel: ROOT_STATE_URI, uri: attachmentUri.toString() },
				});
				await flushMicrotasks();
				assert.deepStrictEqual(reconnectTransport.sentMessages.at(-1), {
					jsonrpc: '2.0',
					id: 42,
					result: { data: 'cmVwbGF5ZWQ=', encoding: ContentEncoding.Base64 },
				});

				subRef.dispose();
				client.dispose();
			});
		});

		test('skips replay when server already echoed the action in the replay buffer', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				const sessionUri = URI.parse('copilot:/test-session');
				const subRef = client.getSubscription(StateComponents.Session, sessionUri, 'test');
				const subscribeReq = await waitForRequest(transports[0], 'subscribe');
				transports[0].fireMessage({
					jsonrpc: '2.0', id: subscribeReq.id,
					result: { snapshot: { resource: sessionUri.toString(), state: { turns: [] }, fromSeq: 5 } },
				});
				await Promise.resolve();

				const action: SessionTitleChangedAction = {
					type: ActionType.SessionTitleChanged,
					title: 'Echoed back',
				};
				client.dispatch(sessionUri.toString(), action);
				const initialDispatch = findDispatchAction(transports[0], ActionType.SessionTitleChanged)!;
				const initialSeq = (initialDispatch.params as { clientSeq: number }).clientSeq;

				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				// Reply with a replay buffer that already contains our action,
				// echoed back with origin = { clientId, clientSeq }.
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: {
						type: ReconnectResultType.Replay,
						actions: [{
							channel: sessionUri.toString(),
							action,
							serverSeq: 6,
							origin: { clientId: client.clientId, clientSeq: initialSeq },
							rejectionReason: undefined,
						}],
						missing: [],
					},
				});
				await flushMicrotasks();

				assert.strictEqual(findDispatchAction(reconnectTransport, ActionType.SessionTitleChanged), undefined,
					'action echoed back via replay buffer must not be re-sent');

				subRef.dispose();
				client.dispose();
			});
		});

		for (const recovery of ['replay', 'snapshot', 'freshInitialize'] as const) {
			for (const completed of [false, true]) {
				test(`accepted ${completed ? 'completed' : 'active'} turn survives ${recovery} after its acknowledgement is lost`, () => runWithFakedTimers({}, async () => {
					const store = disposables.add(new DisposableStore());
					const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
					store.add(client);
					try {
						await completeHandshake(transports[0], client.connect());
						const chatUri = URI.parse('ahp-chat:/accepted-turn');
						const initial = createChatState({
							resource: chatUri.toString(), title: 'Chat', status: SessionStatus.Idle, modifiedAt: '2026-09-25T00:00:00.000Z',
						});
						const chat = store.add(client.getSubscription<ChatState>(StateComponents.Chat, chatUri, 'test'));
						const subscribe = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
						transports[0].fireMessage({
							jsonrpc: '2.0', id: subscribe.id,
							result: { snapshot: { resource: chatUri.toString(), state: initial, fromSeq: 5 } },
						});
						await flushMicrotasks();

						const start: ChatTurnStartedAction = chatTurnStarted('accepted-turn', 'Continue this session', '2026-09-25T00:00:01.000Z');
						client.dispatch(chatUri.toString(), start);
						const dispatch = findDispatchAction(transports[0], ActionType.ChatTurnStarted)!;
						const origin = { clientId: client.clientId, clientSeq: (dispatch.params as { clientSeq: number }).clientSeq };
						const actions: ActionEnvelope[] = [{ channel: chatUri.toString(), action: start, serverSeq: 6, origin }];
						let authoritative = chatReducer(initial, start);
						if (completed) {
							const finish: ChatTurnCompleteAction = chatTurnComplete(start.turnId, 1000);
							actions.push({ channel: chatUri.toString(), action: finish, serverSeq: 7, origin: undefined });
							authoritative = chatReducer(authoritative, finish);
						}

						const { transport, request } = await beginRecovery(client, transports);
						const fromSeq = recovery === 'freshInitialize' ? 0 : completed ? 7 : 6;
						const snapshots = [
							{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 1 }, fromSeq },
							{ resource: chatUri.toString(), state: authoritative, fromSeq },
						];
						if (recovery === 'freshInitialize') {
							transport.fireMessage({
								jsonrpc: '2.0', id: request.id,
								error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
							});
							const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
							transport.fireMessage({
								jsonrpc: '2.0', id: initialize.id,
								result: { protocolVersion: PROTOCOL_VERSION, serverSeq: fromSeq, snapshots },
							});
						} else {
							transport.fireMessage({
								jsonrpc: '2.0', id: request.id,
								result: recovery === 'replay'
									? { type: ReconnectResultType.Replay, actions, missing: [] }
									: { type: ReconnectResultType.Snapshot, snapshots },
							});
						}
						await waitForConnectedWithin(client);

						assert.deepStrictEqual({
							value: chat.object.value,
							confirmed: chat.object.verifiedValue,
							repeatedTurn: findDispatchAction(transport, ActionType.ChatTurnStarted),
							clientId: (request.params as { clientId: string }).clientId,
						}, {
							value: authoritative,
							confirmed: authoritative,
							repeatedTurn: undefined,
							clientId: origin.clientId,
						});
					} finally {
						store.dispose();
					}
				}));
			}
		}

		test('lost create and write replies reject without repeating mutations and allow authoritative read-back', () => runWithFakedTimers({}, async () => {
			const store = disposables.add(new DisposableStore());
			const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
			store.add(client);
			try {
				await completeHandshake(transports[0], client.connect());
				const session = URI.parse('ahp-session:/accepted-session');
				const file = URI.file('/workspace/accepted.txt');
				const creation = client.createSession({ provider: 'copilot', session });
				const writing = client.resourceWrite({
					channel: ROOT_STATE_URI, uri: file.toString(), data: 'accepted content', encoding: ContentEncoding.Utf8,
				});
				const rejectedCreation = assert.rejects(creation, ProtocolError);
				const rejectedWrite = assert.rejects(writing, ProtocolError);
				await waitForRequestAtWithin(transports[0], 'createSession', 0);
				await waitForRequestAtWithin(transports[0], 'resourceWrite', 0);

				const { transport, request } = await beginRecovery(client, transports);
				await Promise.all([rejectedCreation, rejectedWrite]);
				transport.fireMessage({
					jsonrpc: '2.0', id: request.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});
				await waitForConnectedWithin(client);

				const listing = client.listSessions();
				const reading = client.resourceRead(file);
				const listRequest = await waitForRequestAtWithin(transport, 'listSessions', 0);
				const readRequest = await waitForRequestAtWithin(transport, 'resourceRead', 0);
				transport.fireMessage({
					jsonrpc: '2.0', id: listRequest.id,
					result: {
						items: [{
							resource: session.toString(), provider: 'copilot', title: 'Accepted session', status: SessionStatus.Idle,
							createdAt: '2026-09-25T00:00:00.000Z', modifiedAt: '2026-09-25T00:00:00.000Z',
						}],
					},
				});
				transport.fireMessage({
					jsonrpc: '2.0', id: readRequest.id,
					result: { data: 'accepted content', encoding: ContentEncoding.Utf8 },
				});

				assert.deepStrictEqual({
					sessions: (await listing).map(item => item.session.toString()),
					file: (readRequest.params as { uri: string }).uri,
					content: await reading,
					repeatedCreate: findRequest(transport, 'createSession'),
					repeatedWrite: findRequest(transport, 'resourceWrite'),
					inflightCreate: client.getInflightSessionCreate(session),
				}, {
					sessions: [session.toString()],
					file: file.toString(),
					content: { data: 'accepted content', encoding: ContentEncoding.Utf8 },
					repeatedCreate: undefined,
					repeatedWrite: undefined,
					inflightCreate: undefined,
				});
			} finally {
				store.dispose();
			}
		}));

		test('a joining client reads authoritative session state without acknowledging another client sequence', () => runWithFakedTimers({}, async () => {
			const store = disposables.add(new DisposableStore());
			const first = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
			const second = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
			store.add(first.client);
			store.add(second.client);
			try {
				await completeHandshake(first.transports[0], first.client.connect());
				const session = URI.parse('ahp-session:/shared-session');
				const initial: SessionState = {
					...createSessionState({
						resource: session.toString(), provider: 'copilot', title: 'Shared session', status: SessionStatus.Idle,
						createdAt: '2026-09-25T00:00:00.000Z', modifiedAt: '2026-09-25T00:00:00.000Z',
						workingDirectories: [URI.file('/workspace/shared').toString()],
					}),
					chats: [{
						resource: 'ahp-chat:/shared-chat', title: 'Shared chat', status: SessionStatus.Idle, modifiedAt: '2026-09-25T00:00:00.000Z',
					}],
					defaultChat: 'ahp-chat:/shared-chat',
				};
				const firstSession = store.add(first.client.getSubscription<SessionState>(StateComponents.Session, session, 'test'));
				const firstSubscribe = await waitForRequestAtWithin(first.transports[0], 'subscribe', 0);
				first.transports[0].fireMessage({
					jsonrpc: '2.0', id: firstSubscribe.id,
					result: { snapshot: { resource: session.toString(), state: initial, fromSeq: 5 } },
				});
				await flushMicrotasks();
				const firstAction: SessionTitleChangedAction = { type: ActionType.SessionTitleChanged, title: 'Unconfirmed local title' };
				first.client.dispatch(session.toString(), firstAction);
				const original = findDispatchAction(first.transports[0], ActionType.SessionTitleChanged)!;
				const firstSeq = (original.params as { clientSeq: number }).clientSeq;
				const { transport, request } = await beginRecovery(first.client, first.transports);

				await completeHandshake(second.transports[0], second.client.connect());
				const secondSession = store.add(second.client.getSubscription<SessionState>(StateComponents.Session, session, 'test'));
				const secondSubscribe = await waitForRequestAtWithin(second.transports[0], 'subscribe', 0);
				second.transports[0].fireMessage({
					jsonrpc: '2.0', id: secondSubscribe.id,
					result: { snapshot: { resource: session.toString(), state: initial, fromSeq: 5 } },
				});
				await flushMicrotasks();
				const joinedState = secondSession.object.value;
				const peerAction: SessionTitleChangedAction = { type: ActionType.SessionTitleChanged, title: 'Peer title' };
				second.client.dispatch(session.toString(), peerAction);
				const peerDispatch = findDispatchAction(second.transports[0], ActionType.SessionTitleChanged)!;
				const peerSeq = (peerDispatch.params as { clientSeq: number }).clientSeq;
				const peerEnvelope: ActionEnvelope = {
					channel: session.toString(), action: peerAction, serverSeq: 6,
					origin: { clientId: second.client.clientId, clientSeq: peerSeq },
				};
				second.transports[0].fireMessage({ jsonrpc: '2.0', method: 'action', params: peerEnvelope });
				transport.fireMessage({
					jsonrpc: '2.0', id: request.id,
					result: { type: ReconnectResultType.Replay, actions: [peerEnvelope], missing: [] },
				});
				await waitForConnectedWithin(first.client);
				const replay = findDispatchAction(transport, ActionType.SessionTitleChanged);
				const accepted: ActionEnvelope = {
					channel: session.toString(), action: firstAction, serverSeq: 7,
					origin: { clientId: first.client.clientId, clientSeq: firstSeq },
				};
				transport.fireMessage({ jsonrpc: '2.0', method: 'action', params: accepted });
				second.transports[0].fireMessage({ jsonrpc: '2.0', method: 'action', params: accepted });

				assert.deepStrictEqual({
					joinedState,
					distinctClients: first.client.clientId !== second.client.clientId,
					collidingSequences: firstSeq === peerSeq,
					replayed: replay?.params,
					first: firstSession.object.value,
					second: secondSession.object.value,
					peerCreatedSession: findRequest(second.transports[0], 'createSession'),
				}, {
					joinedState: initial,
					distinctClients: true,
					collidingSequences: true,
					replayed: { channel: session.toString(), clientSeq: firstSeq, action: firstAction },
					first: { ...initial, title: firstAction.title },
					second: { ...initial, title: firstAction.title },
					peerCreatedSession: undefined,
				});
			} finally {
				store.dispose();
			}
		}));

		for (const freshInitialize of [false, true]) {
			test(`filesystem watches resume after ${freshInitialize ? 'fresh initialize' : 'replay'} on the same logical client`, () => runWithFakedTimers({}, async () => {
				const store = disposables.add(new DisposableStore());
				const { client, transports } = createFactoryClient(undefined, undefined, undefined, undefined, { hasHighLoad: () => false });
				store.add(client);
				const provider = store.add(new AgentHostFileSystemProvider());
				try {
					await completeHandshake(transports[0], client.connect());
					const authority = agentHostAuthority('test.example:1234');
					const root = URI.file('/workspace/watched');
					const file = URI.file('/workspace/watched/file.txt');
					store.add(provider.registerAuthority(authority, client));
					const changes: string[] = [];
					store.add(provider.onDidChangeFile(events => changes.push(...events.map(event => event.resource.toString()))));
					const watch = store.add(provider.watch(toAgentHostUri(root, authority), { recursive: true, excludes: [] }));
					const create = await waitForRequestAtWithin(transports[0], 'createResourceWatch', 0);
					const originalChannel = 'ahp-resource-watch:/original';
					transports[0].fireMessage({ jsonrpc: '2.0', id: create.id, result: { channel: originalChannel } });
					const subscribe = await waitForRequestAtWithin(transports[0], 'subscribe', 0);
					transports[0].fireMessage({
						jsonrpc: '2.0', id: subscribe.id,
						result: { snapshot: { resource: originalChannel, state: { root: root.toString(), recursive: true }, fromSeq: 5 } },
					});
					await flushMicrotasks();
					const changed: ActionEnvelope['action'] = { type: ActionType.ResourceWatchChanged, changes: { items: [{ uri: file.toString(), type: ResourceChangeType.Updated }] } };
					transports[0].fireMessage({
						jsonrpc: '2.0', method: 'action', params: { channel: originalChannel, action: changed, serverSeq: 6, origin: undefined },
					});

					const { transport, request } = await beginRecovery(client, transports);
					if (freshInitialize) {
						transport.fireMessage({
							jsonrpc: '2.0', id: request.id,
							error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
						});
						const initialize = await waitForRequestAtWithin(transport, 'initialize', 0);
						transport.fireMessage({
							jsonrpc: '2.0', id: initialize.id,
							result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
						});
					} else {
						transport.fireMessage({
							jsonrpc: '2.0', id: request.id,
							result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
						});
					}
					await waitForConnectedWithin(client);
					const recreated = await waitForRequestAtWithin(transport, 'createResourceWatch', 0, 100);
					const recoveredChannel = 'ahp-resource-watch:/recovered';
					transport.fireMessage({ jsonrpc: '2.0', id: recreated.id, result: { channel: recoveredChannel } });
					const resubscribe = await waitForRequestAtWithin(transport, 'subscribe', 0);
					transport.fireMessage({
						jsonrpc: '2.0', id: resubscribe.id,
						result: { snapshot: { resource: recoveredChannel, state: { root: root.toString(), recursive: true }, fromSeq: 7 } },
					});
					await flushMicrotasks();
					transport.fireMessage({
						jsonrpc: '2.0', method: 'action', params: { channel: originalChannel, action: changed, serverSeq: 8, origin: undefined },
					});
					transport.fireMessage({
						jsonrpc: '2.0', method: 'action', params: { channel: recoveredChannel, action: changed, serverSeq: 9, origin: undefined },
					});
					watch.dispose();

					assert.deepStrictEqual({
						params: recreated.params,
						subscribed: resubscribe.params,
						changes,
						unsubscribed: transport.sentMessages
							.filter((message): message is JsonRpcNotification => hasKey(message, { method: true }) && message.method === 'unsubscribe')
							.map(message => message.params),
					}, {
						params: create.params,
						subscribed: { channel: recoveredChannel, flowControl: { receive: agentHostStateReceiveLimits } },
						changes: [toAgentHostUri(file, authority).toString(), toAgentHostUri(file, authority).toString()],
						unsubscribed: [{ channel: originalChannel }, { channel: recoveredChannel }],
					});
				} finally {
					store.dispose();
				}
			}));
		}

		test('outgoing requests wait for reconnect to complete', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				// Drop the transport, then issue a new request while the
				// soft-reconnect is in flight. The request must land on the new
				// transport rather than racing the dead one or being dropped.
				transports[0].fireClose();
				const inFlight = client.resourceList(URI.file('/workspace')).catch(err => err);

				// Hold off the new transport's connect() so the request stays gated.
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				assert.strictEqual(findRequest(reconnectTransport, 'resourceList'), undefined,
					'request must NOT be sent before reconnect completes');

				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});

				const resourceList = await waitForRequest(reconnectTransport, 'resourceList');
				reconnectTransport.fireMessage({ jsonrpc: '2.0', id: resourceList.id, result: { entries: [] } });

				const value = await inFlight;
				assert.deepStrictEqual(value, { entries: [] });
				client.dispose();
			});
		});

		test('rejected action echoed in replay buffer is not applied to confirmed state', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				const sessionUri = URI.parse('copilot:/test-session');
				const subRef = client.getSubscription<{ summary: { title: string } }>(StateComponents.Session, sessionUri, 'test');
				const subscribeReq = await waitForRequest(transports[0], 'subscribe');
				transports[0].fireMessage({
					jsonrpc: '2.0', id: subscribeReq.id,
					result: { snapshot: { resource: sessionUri.toString(), state: { summary: { title: 'Original' }, turns: [] }, fromSeq: 5 } },
				});
				await Promise.resolve();

				const action: SessionTitleChangedAction = {
					type: ActionType.SessionTitleChanged,
					title: 'Rejected change',
				};
				client.dispatch(sessionUri.toString(), action);
				const initialDispatch = findDispatchAction(transports[0], ActionType.SessionTitleChanged)!;
				const initialSeq = (initialDispatch.params as { clientSeq: number }).clientSeq;

				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				// Server echoes back the action with a rejectionReason — the
				// confirmed state must NOT advance to 'Rejected change'.
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: {
						type: ReconnectResultType.Replay,
						actions: [{
							channel: sessionUri.toString(),
							action,
							serverSeq: 6,
							origin: { clientId: client.clientId, clientSeq: initialSeq },
							rejectionReason: 'unauthorized',
						}],
						missing: [],
					},
				});
				await flushMicrotasks();

				const sessionState = subRef.object.verifiedValue;
				assert.ok(sessionState, 'session state should be hydrated');
				assert.strictEqual(sessionState.summary.title, 'Original',
					'rejected action must not have been applied to confirmed state');
				assert.strictEqual(findDispatchAction(reconnectTransport, ActionType.SessionTitleChanged), undefined,
					'rejected action must not be re-dispatched');

				subRef.dispose();
				client.dispose();
			});
		});

		suite('older VS Code host default chat', () => {
			const olderVSCodeHost = { 'vscode.agentHost': true };
			const session = 'copilot:/older-host-session';
			const legacyDefault = deriveLegacyDefaultChat(session);
			const peer = buildChatUri(session, 'peer');
			const summary = (defaultChat: string | undefined) => ({
				resource: session, provider: 'copilot', title: 'Older', status: SessionStatus.Idle,
				createdAt: '2026-10-02T00:00:00.000Z', modifiedAt: '2026-10-02T00:00:00.000Z',
				chats: [{ resource: legacyDefault, title: '', status: SessionStatus.Idle, modifiedAt: '2026-10-02T00:00:00.000Z' }, { resource: peer, title: 'Peer', status: SessionStatus.Idle, modifiedAt: '2026-10-02T00:00:00.000Z' }],
				...(defaultChat !== undefined ? { defaultChat } : {}),
			});
			const sessionState = (defaultChat: string | undefined) => ({
				...createSessionState(summary(undefined)),
				lifecycle: SessionLifecycle.Ready,
				chats: summary(undefined).chats,
				defaultChat,
			});

			async function connected(meta: Record<string, unknown>) {
				const { client, transports } = createFactoryClient();
				await completeHandshake(transports[0], client.connect(), meta);
				return { client, transports };
			}

			async function subscribed(meta: Record<string, unknown>, advertised: string | undefined) {
				const { client, transports } = await connected(meta);
				const ref = client.getSubscription(StateComponents.Session, URI.parse(session), 'test');
				const subscribe = await waitForRequest(transports[0], 'subscribe');
				transports[0].fireMessage({ jsonrpc: '2.0', id: subscribe.id, result: { snapshot: { resource: session, state: sessionState(advertised), fromSeq: 5 } } });
				await flushMicrotasks();
				return { client, transports, ref };
			}

			async function listed(meta: Record<string, unknown>, advertised: string | undefined) {
				const { client, transports } = await connected(meta);
				const listing = client.listSessions();
				const request = await waitForRequest(transports[0], 'listSessions');
				transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, result: { items: [summary(advertised), { ...summary(advertised), resource: 'copilot:/no-chats', chats: undefined }] } });
				const [withChats, withoutChats] = await listing;
				client.dispose();
				return {
					chats: withChats.chats?.map(chat => ({ chat: chat.chat.toString(), kind: chat.kind })),
					noChats: withoutChats.chats?.map(chat => ({ chat: chat.chat.toString(), kind: chat.kind })),
				};
			}

			test('a subscribe snapshot gets the legacy default chat, an advertised one passes through, and an unmarked host gets none', async () => {
				const results = [];
				for (const [meta, advertised] of [[olderVSCodeHost, undefined], [olderVSCodeHost, peer], [{}, undefined]] as const) {
					const { client, ref } = await subscribed(meta, advertised);
					results.push((ref.object.value as SessionState | undefined)?.defaultChat);
					ref.dispose();
					client.dispose();
				}
				assert.deepStrictEqual(results, [legacyDefault, peer, undefined]);
			});

			test('a reconnect snapshot gets the legacy default chat', async function () {
				this.timeout(10_000);
				return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
					const { client, transports, ref } = await subscribed(olderVSCodeHost, peer);
					transports[0].fireClose();
					await waitForReconnecting(client);
					const reconnectTransport = await waitForTransport(transports, 1);
					reconnectTransport.connectDeferred.complete();
					const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
					reconnectTransport.fireMessage({
						jsonrpc: '2.0', id: reconnect.id,
						result: { type: ReconnectResultType.Snapshot, snapshots: [{ resource: session, state: sessionState(undefined), fromSeq: 9 }] },
					});
					await flushMicrotasks();
					assert.strictEqual((ref.object.value as SessionState | undefined)?.defaultChat, legacyDefault);
					ref.dispose();
					client.dispose();
				});
			});

			test('a subscription restored after a fresh initialize gets the legacy default chat', async function () {
				this.timeout(10_000);
				return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
					const { client, transports, ref } = await subscribed(olderVSCodeHost, peer);
					transports[0].fireClose();
					await waitForReconnecting(client);
					const reconnectTransport = await waitForTransport(transports, 1);
					reconnectTransport.connectDeferred.complete();
					const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
					reconnectTransport.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' } });
					const initialize = await waitForRequest(reconnectTransport, 'initialize');
					reconnectTransport.fireMessage({
						jsonrpc: '2.0', id: initialize.id,
						result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 0 }, fromSeq: 0 }], _meta: olderVSCodeHost },
					});
					const restore = await waitForRequest(reconnectTransport, 'subscribe');
					reconnectTransport.fireMessage({ jsonrpc: '2.0', id: restore.id, result: { snapshot: { resource: session, state: sessionState(undefined), fromSeq: 1 } } });
					await flushMicrotasks();
					assert.strictEqual((ref.object.value as SessionState | undefined)?.defaultChat, legacyDefault);
					ref.dispose();
					client.dispose();
				});
			});

			test('a fresh initialize that returns the session snapshot gets the legacy default chat', async function () {
				this.timeout(10_000);
				return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
					const { client, transports, ref } = await subscribed(olderVSCodeHost, peer);
					transports[0].fireClose();
					await waitForReconnecting(client);
					const reconnectTransport = await waitForTransport(transports, 1);
					reconnectTransport.connectDeferred.complete();
					const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
					reconnectTransport.fireMessage({ jsonrpc: '2.0', id: reconnect.id, error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' } });
					const initialize = await waitForRequest(reconnectTransport, 'initialize');
					reconnectTransport.fireMessage({
						jsonrpc: '2.0', id: initialize.id,
						result: {
							protocolVersion: PROTOCOL_VERSION, serverSeq: 0, _meta: olderVSCodeHost,
							snapshots: [{ resource: ROOT_STATE_URI, state: { agents: [], activeSessions: 0 }, fromSeq: 0 }, { resource: session, state: sessionState(undefined), fromSeq: 0 }],
						},
					});
					await flushMicrotasks();
					assert.strictEqual((ref.object.value as SessionState | undefined)?.defaultChat, legacyDefault);
					ref.dispose();
					client.dispose();
				});
			});

			test('listSessions marks the legacy default chat as the default and lists it for a summary without chats', async () => {
				assert.deepStrictEqual({
					older: await listed(olderVSCodeHost, undefined),
					advertised: await listed(olderVSCodeHost, peer),
					unmarked: await listed({}, undefined),
				}, {
					older: { chats: [{ chat: legacyDefault, kind: 'default' }, { chat: peer, kind: 'peer' }], noChats: [{ chat: deriveLegacyDefaultChat('copilot:/no-chats'), kind: 'default' }] },
					advertised: { chats: [{ chat: legacyDefault, kind: 'peer' }, { chat: peer, kind: 'default' }], noChats: [{ chat: peer, kind: 'default' }] },
					unmarked: { chats: [{ chat: legacyDefault, kind: 'peer' }, { chat: peer, kind: 'peer' }], noChats: undefined },
				});
			});

			async function listedDefaultKinds(client: AgentHostProtocolClient, transport: TestProtocolTransport, index: number) {
				const listing = client.listSessions();
				const request = await waitForRequestAt(transport, 'listSessions', index);
				transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { items: [summary(undefined)] } });
				return (await listing)[0].chats?.map(chat => ({ chat: chat.chat.toString(), kind: chat.kind }));
			}
			const olderRootState = { agents: [], activeSessions: 0, _meta: { hostBuild: { version: '1.100.0' } } };

			test('a host identified only by its root state build gets the legacy default chat', async () => {
				const transport = disposables.add(new TestProtocolTransport());
				const { client } = createClient(transport);
				const connecting = client.connect();
				const initialize = await waitForRequest(transport, 'initialize');
				transport.fireMessage({
					jsonrpc: '2.0', id: initialize.id,
					result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: olderRootState }] },
				});
				await connecting;
				assert.deepStrictEqual(await listedDefaultKinds(client, transport, 0), [{ chat: legacyDefault, kind: 'default' }, { chat: peer, kind: 'peer' }]);
			});

			test('a relay host identified by the root state it sends after authentication gets the legacy default chat', async () => {
				const transport = disposables.add(new TestProtocolTransport(AgentHostClientConnectionKind.WebPubSub));
				const { client } = createClient(transport);
				const connecting = client.connect();
				const initialize = await waitForRequest(transport, 'initialize');
				// The relay's handshake root is minimal; the host build arrives with the root it re-reads after authentication.
				transport.fireMessage({
					jsonrpc: '2.0', id: initialize.id,
					result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 1, snapshots: [{ resource: ROOT_STATE_URI, fromSeq: 1, state: { agents: [], activeSessions: 0 } }] },
				});
				await connecting;
				const beforeAuthentication = await listedDefaultKinds(client, transport, 0);
				const authenticated = client.authenticate({ resource: 'https://api.github.com', token: 'copilot-sealed.v1.test.ciphertext' });
				const authentication = await waitForRequest(transport, 'authenticate');
				transport.fireMessage({ jsonrpc: '2.0', id: authentication.id, result: {} });
				const rootSubscription = await waitForRequest(transport, 'subscribe');
				transport.fireMessage({ jsonrpc: '2.0', id: rootSubscription.id, result: { snapshot: { resource: ROOT_STATE_URI, fromSeq: 2, state: olderRootState } } });
				await authenticated;
				assert.deepStrictEqual({ beforeAuthentication, afterAuthentication: await listedDefaultKinds(client, transport, 1) }, {
					beforeAuthentication: [{ chat: legacyDefault, kind: 'peer' }, { chat: peer, kind: 'peer' }],
					afterAuthentication: [{ chat: legacyDefault, kind: 'default' }, { chat: peer, kind: 'peer' }],
				});
			});

			test('a session-added notification gets the legacy default chat without changing the host payload', async () => {
				const results = [];
				for (const [meta, advertised] of [[olderVSCodeHost, undefined], [olderVSCodeHost, peer], [{}, undefined]] as const) {
					const { client, transports } = await connected(meta);
					const added: (string | undefined)[] = [];
					disposables.add(client.onDidNotification(notification => {
						if (notification.type === 'root/sessionAdded') {
							added.push(notification.summary.defaultChat);
						}
					}));
					const params = { channel: ROOT_STATE_URI, summary: summary(advertised) };
					transports[0].fireMessage({ jsonrpc: '2.0', method: 'root/sessionAdded', params });
					results.push({ added: added[0], payload: params.summary.defaultChat });
					client.dispose();
				}
				assert.deepStrictEqual(results, [
					{ added: legacyDefault, payload: undefined },
					{ added: peer, payload: peer },
					{ added: undefined, payload: undefined },
				]);
			});
		});

		for (const recovery of [ReconnectResultType.Replay, ReconnectResultType.Snapshot]) {
			test(`sandbox certificate status is refreshed by ${recovery} reconnect recovery`, async function () {
				this.timeout(10_000);
				return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
					const { client, transports } = createFactoryClient();
					await completeHandshake(transports[0], client.connect());
					const resource = 'session-store://tenant/certificate-reconnect';
					const chat = 'conversation://tenant/certificate-reconnect';
					const initial: IAgentSandboxCertificateStatus = {
						scopeId: 'remote-runtime', state: 'notInstalled', canInstall: true, requiresRotation: false,
					};
					const state = createSessionState({
						resource, provider: 'third-party', title: 'Certificate', status: SessionStatus.Idle,
						createdAt: '2026-10-15T00:00:00.000Z', modifiedAt: '2026-10-15T00:00:00.000Z',
						_meta: withAgentSandboxCertificate(undefined, chat, initial),
					});
					const ref = disposables.add(client.getSubscription<SessionState>(StateComponents.Session, URI.parse(resource), 'certificate-reconnect'));
					const request = await waitForRequest(transports[0], 'subscribe');
					transports[0].fireMessage({ jsonrpc: '2.0', id: request.id, result: { snapshot: { resource, state, fromSeq: 1 } } });
					await flushMicrotasks();
					const before = ref.object.value;
					assert.ok(before && !(before instanceof Error));
					const beforeStatus = readAgentSandboxCertificate(before, chat);

					transports[0].fireClose();
					await waitForReconnecting(client);
					const replacement = await waitForTransport(transports, 1);
					replacement.connectDeferred.complete();
					const reconnect = await waitForRequest(replacement, 'reconnect');
					const installed: IAgentSandboxCertificateStatus = { ...initial, state: 'installed' };
					const meta = withAgentSandboxCertificate(undefined, chat, installed);
					const envelope: ActionEnvelope = { channel: resource, serverSeq: 2, origin: undefined, action: { type: ActionType.SessionMetaChanged, _meta: meta } };
					replacement.fireMessage({
						jsonrpc: '2.0', id: reconnect.id,
						result: recovery === ReconnectResultType.Replay
							? { type: recovery, actions: [envelope], missing: [] }
							: { type: recovery, snapshots: [{ resource, fromSeq: 2, state: { ...state, _meta: meta } }] },
					});
					await flushMicrotasks();
					const after = ref.object.value;
					assert.ok(after && !(after instanceof Error));
					assert.deepStrictEqual([beforeStatus, readAgentSandboxCertificate(after, chat)], [initial, installed]);
					client.dispose();
				});
			});
		}

		test('snapshot reconnect result reseats the root state', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: {
						type: ReconnectResultType.Snapshot,
						snapshots: [{
							resource: ROOT_STATE_URI,
							state: { agents: [{ provider: 'copilot', displayName: 'Copilot', models: [], tools: [] }], activeSessions: 0, terminals: [] },
							fromSeq: 42,
						}],
					},
				});
				await flushMicrotasks();

				const root = client.rootState.value;
				assert.ok(root && !(root instanceof Error), 'root state should be hydrated from snapshot');
				assert.strictEqual(root.agents[0]?.provider, 'copilot');
				client.dispose();
			});
		});

		test('reconnect snapshot replaces pending optimistic working-directory state', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				const sessionUri = URI.parse('copilot:/test-session');
				const subRef = client.getSubscription(StateComponents.Session, sessionUri, 'test');
				const subscribeReq = await waitForRequest(transports[0], 'subscribe');
				transports[0].fireMessage({
					jsonrpc: '2.0', id: subscribeReq.id,
					result: { snapshot: { resource: sessionUri.toString(), state: { turns: [] }, fromSeq: 5 } },
				});
				await flushMicrotasks();

				client.dispatch(sessionUri.toString(), {
					type: ActionType.SessionWorkingDirectorySet,
					directory: 'file:///ws2',
				});
				assert.deepStrictEqual((subRef.object.value as { workingDirectories?: string[] }).workingDirectories, ['file:///ws2']);

				// Drop the transport before the server ever echoes the action back.
				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				// Server reports the replay buffer no longer covers our gap, so it
				// sends a fresh snapshot instead — rebasing confirmed state before
				// the dispatched action's echo ever arrived.
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: {
						type: ReconnectResultType.Snapshot,
						snapshots: [{ resource: sessionUri.toString(), state: { turns: [], workingDirectories: ['file:///fresh'] }, fromSeq: 9 }],
					},
				});
				await flushMicrotasks();

				assert.deepStrictEqual((subRef.object.value as { workingDirectories?: string[] }).workingDirectories, ['file:///fresh']);
				assert.strictEqual(findDispatchAction(reconnectTransport, ActionType.SessionWorkingDirectorySet), undefined,
					'action cleared by a fresh snapshot must not be replayed');

				subRef.dispose();
				client.dispose();
			});
		});

		test('a create waiting for reconnect holds its bundle until the request can be sent', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { resources, held } = trackBundleHolds();
			const { client, transports } = createFactoryClient(resources);
			await completeHandshake(transports[0], client.connect());
			const { transport, request } = await beginRecovery(client, transports);
			const creation = client.createSession({
				provider: 'copilot',
				activeClient: { clientId: client.clientId, tools: [], customizations: [syncedBundle('waiting')] },
			});
			const waiting = held();
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [] } });
			const create = await waitForRequestAtWithin(transport, 'createSession', 0);
			transport.fireMessage({ jsonrpc: '2.0', id: create.id, result: null });
			await creation;
			const published = held();
			client.dispose();
			assert.deepStrictEqual({ waiting, published, closed: held() }, { waiting: ['/waiting'], published: ['/waiting'], closed: [] });
		}));

		test('a dropped windowed subscribe holds bundles only through replay of surviving publications', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { resources, held } = trackBundleHolds();
			const { client, transports } = createFactoryClient(resources);
			await completeHandshake(transports[0], client.connect());
			const session = URI.parse('ahp-session:/lost');
			const live = URI.parse('ahp-session:/live');
			const publish = (channel: URI, ...names: string[]) => client.dispatch(channel.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: client.clientId, tools: [], customizations: names.map(syncedBundle) },
			});
			publish(live, 'published');
			disposables.add(client.getSubscription(StateComponents.Session, session, 'test'));
			await waitForRequest(transports[0], 'subscribe');
			publish(session, 'published', 'unsent', 'shared');
			const beforeDrop = held();
			const { transport, request } = await beginRecovery(client, transports);
			const reconnecting = held();
			publish(live, 'shared');
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [session.toString()] } });
			await waitForConnectedWithin(client);
			const retry = await waitForRequestAtWithin(transport, 'subscribe', 0);
			transport.fireMessage({
				jsonrpc: '2.0', id: retry.id,
				result: { snapshot: { resource: session.toString(), state: { activeClients: [] }, fromSeq: 6 } },
			});
			await flushMicrotasks();
			const recovered = held();
			client.dispose();
			assert.deepStrictEqual({ beforeDrop, reconnecting, recovered, closed: held() }, {
				beforeDrop: ['/published', '/unsent', '/shared'],
				reconnecting: ['/published', '/unsent', '/shared'],
				recovered: ['/published', '/shared'],
				closed: [],
			});
		}));

		test('reconnect drops only unpublished bundles from a missing subscription', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { resources, held } = trackBundleHolds();
			const { client, transports } = createFactoryClient(resources);
			await completeHandshake(transports[0], client.connect());
			const session = URI.parse('ahp-session:/lost');
			disposables.add(client.getSubscription(StateComponents.Session, session, 'test'));
			const subscribe = await waitForRequest(transports[0], 'subscribe');
			transports[0].fireMessage({
				jsonrpc: '2.0', id: subscribe.id,
				result: { snapshot: { resource: session.toString(), state: { activeClients: [] }, fromSeq: 5 } },
			});
			await flushMicrotasks();
			const publish = (channel: string, ...names: string[]) => client.dispatch(channel, {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId: client.clientId, tools: [], customizations: names.map(syncedBundle) },
			});
			publish(session.toString(), 'published');
			const { transport, request } = await beginRecovery(client, transports);
			publish(session.toString(), 'published', 'lost', 'shared');
			publish('ahp-session:/live', 'shared');
			const queued = held();
			transport.fireMessage({ jsonrpc: '2.0', id: request.id, result: { type: ReconnectResultType.Replay, actions: [], missing: [session.toString()] } });
			await waitForConnectedWithin(client);
			const drained = held();
			client.dispose();
			assert.deepStrictEqual({ queued, drained, closed: held() }, {
				queued: ['/published', '/lost', '/shared'],
				drained: ['/published', '/shared'],
				closed: [],
			});
		}));

		test('reconnect missing result clears pending optimistic working-directory state', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				const sessionUri = URI.parse('copilot:/test-session');
				const subRef = client.getSubscription(StateComponents.Session, sessionUri, 'test');
				const subscribeReq = await waitForRequest(transports[0], 'subscribe');
				transports[0].fireMessage({
					jsonrpc: '2.0', id: subscribeReq.id,
					result: { snapshot: { resource: sessionUri.toString(), state: { turns: [] }, fromSeq: 5 } },
				});
				await Promise.resolve();

				client.dispatch(sessionUri.toString(), {
					type: ActionType.SessionWorkingDirectorySet,
					directory: 'file:///ws2',
				});

				transports[0].fireClose();
				await waitForReconnecting(client);
				const reconnectTransport = await waitForTransport(transports, 1);
				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				// Server replays with no actions but reports our session
				// subscription as no-longer-resumable.
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [sessionUri.toString()] },
				});
				await flushMicrotasks();

				assert.ok(subRef.object.value instanceof Error);
				assert.strictEqual(findDispatchAction(reconnectTransport, ActionType.SessionWorkingDirectorySet), undefined,
					'action for a missing subscription must not be replayed');

				subRef.dispose();
				client.dispose();
			});
		});

		test('transport drop during reconnect RPC re-schedules instead of hanging', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				transports[0].fireClose();
				await waitForReconnecting(client);
				const attempt1 = await waitForTransport(transports, 1);
				attempt1.connectDeferred.complete();
				await waitForRequest(attempt1, 'reconnect');

				// Second drop mid-handshake. The attempt's pending RPC must be rejected
				// so the retry path fires; without that the await stays pending and
				// every subsequent request deadlocks on the reconnect gate.
				attempt1.fireClose();

				const attempt2 = await waitForTransport(transports, 2);
				attempt2.connectDeferred.complete();
				const reconnect2 = await waitForRequest(attempt2, 'reconnect');
				attempt2.fireMessage({
					jsonrpc: '2.0', id: reconnect2.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});
				await flushMicrotasks();

				assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
					'client must recover to Connected after a mid-reconnect drop');
				client.dispose();
			});
		});

		test('non-session dispatch issued during reconnect rides retries until success', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				// Drop transport before any successful reconnect so the gate stays
				// engaged across the failed attempt.
				transports[0].fireClose();
				await waitForReconnecting(client);

				// A terminal action dispatched while reconnecting. There is no
				// optimistic replay path for terminal/root actions; the only way
				// these reach the server is via the notification gate.
				const terminalUri = URI.parse('agenthost-terminal:/term-1');
				client.dispatch(terminalUri.toString(), {
					type: ActionType.TerminalInput,
					data: 'echo hello\n',
				});

				// First attempt fails. The notification must NOT be dropped; the
				// rejection handler should re-queue it onto the new gate.
				const attempt1 = await waitForTransport(transports, 1);
				attempt1.connectDeferred.error(new Error('connect failed'));

				const attempt2 = await waitForTransport(transports, 2);
				attempt2.connectDeferred.complete();
				const reconnect2 = await waitForRequest(attempt2, 'reconnect');
				attempt2.fireMessage({
					jsonrpc: '2.0', id: reconnect2.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});
				await flushMicrotasks();

				const dispatched = findNotification(attempt2, 'dispatchAction');
				assert.ok(dispatched, 'terminal dispatch must ride the failed attempt through to the next successful one');
				client.dispose();
			});
		});

		test('request issued during reconnect rides retries until success', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				transports[0].fireClose();
				await waitForReconnecting(client);

				// Issue a request while the gate is engaged. The first reconnect
				// attempt will fail; the request must NOT surface the transient
				// failure to its caller, it should stay gated until the next
				// successful handshake.
				const inFlight = client.resourceList(URI.file('/workspace')).catch(err => err);

				const attempt1 = await waitForTransport(transports, 1);
				attempt1.connectDeferred.error(new Error('connect failed'));

				const attempt2 = await waitForTransport(transports, 2);
				assert.strictEqual(findRequest(attempt2, 'resourceList'), undefined,
					'request must not slip through to the new transport before its handshake completes');

				attempt2.connectDeferred.complete();
				const reconnect2 = await waitForRequest(attempt2, 'reconnect');
				attempt2.fireMessage({
					jsonrpc: '2.0', id: reconnect2.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});

				const resourceList = await waitForRequest(attempt2, 'resourceList');
				attempt2.fireMessage({ jsonrpc: '2.0', id: resourceList.id, result: { entries: [] } });

				const value = await inFlight;
				assert.deepStrictEqual(value, { entries: [] },
					'request must resolve once a later reconnect attempt succeeds');
				client.dispose();
			});
		});

		test('_sendExtensionRequest waits for the reconnect gate', async function () {
			this.timeout(10_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient();
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				transports[0].fireClose();
				await waitForReconnecting(client);
				const shutdown = client.shutdown().catch(err => err);

				const reconnectTransport = await waitForTransport(transports, 1);
				// Extension requests must not race the dead transport — nothing
				// should be on the wire yet.
				assert.strictEqual(findRequest(reconnectTransport, 'shutdown'), undefined,
					'shutdown extension request must NOT be sent before reconnect completes');

				reconnectTransport.connectDeferred.complete();
				const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
				reconnectTransport.fireMessage({
					jsonrpc: '2.0', id: reconnect.id,
					result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
				});

				const shutdownReq = await waitForRequest(reconnectTransport, 'shutdown');
				reconnectTransport.fireMessage({ jsonrpc: '2.0', id: shutdownReq.id, result: null });
				await shutdown;
				client.dispose();
			});
		});

		test('watchdog dead-transport detection triggers soft reconnect', async function () {
			this.timeout(60_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				// Inject a no-load estimator: the shared LoadEstimator singleton
				// installs a 1s interval that never drains under fake timers.
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				const reasons: IConnectionDiagnosticEvent['closeReason'][] = [];
				disposables.add(client.onDidConnectionDiagnostic(event => {
					if (event.phase === 'transport.closed') {
						reasons.push(event.closeReason);
					}
				}));
				const connectPromise = client.connect();
				await completeHandshake(transports[0], connectPromise);

				// Issue a request the server never answers. After WATCHDOG_TIMEOUT_MS
				// of silence the watchdog must route through the soft-reconnect
				// path — *not* rely on the transport's onClose firing (it never
				// will for a silent dead socket, see WebSocketClientTransport.dispose).
				const pending = client.resourceList(URI.file('/workspace')).catch(err => err);
				await timeout(30_000);

				assert.strictEqual(client.connectionState, AgentHostClientState.Reconnecting,
					'watchdog must drive the client into Reconnecting via soft reconnect rather than firing onDidClose');

				const err = await pending;
				assert.ok(err instanceof ProtocolError);
				assert.match((err as ProtocolError).message, /Connection appears dead/);
				assert.deepStrictEqual(reasons, ['watchdog']);
			});
		});

		test('watchdog fails a silent initial handshake instead of waiting on it indefinitely', async function () {
			this.timeout(60_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				// A relay can be up and acknowledging publishes while the host behind it never
				// answers `initialize`; relay acks are not host data, so the transport stays silent.
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				const connectError = client.connect().catch(err => err);
				transports[0].connectDeferred.complete();
				await waitForRequest(transports[0], 'initialize');

				await timeout(30_000);

				const err = await connectError;
				const pings = transports[0].sentMessages.filter(isPingRequest);
				assert.deepStrictEqual({
					failed: err instanceof ProtocolError && /Connection appears dead/.test(err.message),
					pinged: pings.length >= 1,
					state: client.connectionState,
					retrying: transports.length >= 2,
				}, {
					failed: true,
					pinged: true,
					state: AgentHostClientState.Reconnecting,
					retrying: true,
				});
			});
		});

		for (const stalledMethod of ['reconnect', 'initialize', 'subscribe']) {
			test(`watchdog retries a silent ${stalledMethod} and hydrates a waiting session`, async () => {
				return runWithFakedTimers({ useFakeTimers: true }, async () => {
					const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
					try {
						await completeHandshake(transports[0], client.connect());
						transports[0].fireClose();

						const sessionUri = URI.parse('copilot:/waiting-session');
						const sessionRef = disposables.add(client.getSubscription<{ lifecycle: string }>(StateComponents.Session, sessionUri, 'test'));
						const stalledTransport = await waitForTransport(transports, 1);
						stalledTransport.connectDeferred.complete();
						const reconnect = await waitForRequest(stalledTransport, 'reconnect');
						if (stalledMethod !== 'reconnect') {
							stalledTransport.fireMessage({
								jsonrpc: '2.0', id: reconnect.id,
								error: { code: AhpErrorCodes.NotFound, message: 'Reconnect client not found' },
							});
							const initialize = await waitForRequest(stalledTransport, 'initialize');
							if (stalledMethod === 'subscribe') {
								stalledTransport.fireMessage({
									jsonrpc: '2.0', id: initialize.id,
									result: { protocolVersion: PROTOCOL_VERSION, serverSeq: 5, snapshots: [] },
								});
								await waitForRequest(stalledTransport, 'subscribe');
							}
						}

						await timeout(24_999);
						assert.strictEqual(transports.length, 2, 'recovery must receive the full 25-second liveness window');
						await timeout(5_001);
						assert.deepStrictEqual({
							pingSent: stalledTransport.sentMessages.some(isPingRequest),
							transports: transports.length,
							session: sessionRef.object.value,
						}, { pingSent: true, transports: 3, session: undefined });

						const recoveredTransport = transports[2];
						recoveredTransport.connectDeferred.complete();
						const recoveredReconnect = await waitForRequest(recoveredTransport, 'reconnect');
						recoveredTransport.fireMessage({
							jsonrpc: '2.0', id: recoveredReconnect.id,
							result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
						});
						const subscribe = await waitForRequest(recoveredTransport, 'subscribe');
						recoveredTransport.fireMessage({
							jsonrpc: '2.0', id: subscribe.id,
							result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 5 } },
						});
						if (stalledMethod === 'subscribe') {
							const gatedSubscribe = await waitForRequestAt(recoveredTransport, 'subscribe', 1);
							recoveredTransport.fireMessage({
								jsonrpc: '2.0', id: gatedSubscribe.id,
								result: { snapshot: { resource: sessionUri.toString(), state: { lifecycle: 'ready' }, fromSeq: 5 } },
							});
						}
						await flushMicrotasks();
						assert.deepStrictEqual({
							connection: client.connectionState,
							session: sessionRef.object.value,
						}, { connection: AgentHostClientState.Connected, session: { lifecycle: 'ready' } });
					} finally {
						client.dispose();
					}
				});
			});
		}

		test('watchdog waits for reconnect transport establishment and keeps a responsive recovery alive', async () => {
			return runWithFakedTimers({ useFakeTimers: true }, async () => {
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				try {
					await completeHandshake(transports[0], client.connect());
					transports[0].fireClose();
					const reconnectTransport = await waitForTransport(transports, 1);

					await timeout(30_000);
					assert.deepStrictEqual({ transports: transports.length, messages: reconnectTransport.sentMessages }, { transports: 2, messages: [] });

					reconnectTransport.connectDeferred.complete();
					const reconnect = await waitForRequest(reconnectTransport, 'reconnect');
					for (let i = 0; i < 6; i++) {
						await timeout(5_000);
						const ping = reconnectTransport.sentMessages.filter(isPingRequest).at(-1);
						assert.ok(ping, 'recovery pings must bypass the reconnect gate');
						reconnectTransport.fireMessage({ jsonrpc: '2.0', id: ping.id, result: {} });
					}
					assert.deepStrictEqual({
						transports: transports.length,
						connection: client.connectionState,
						pings: reconnectTransport.sentMessages.filter(isPingRequest).length,
					}, { transports: 2, connection: AgentHostClientState.Reconnecting, pings: 6 });

					reconnectTransport.fireMessage({
						jsonrpc: '2.0', id: reconnect.id,
						result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
					});
					await flushMicrotasks();
					assert.strictEqual(client.connectionState, AgentHostClientState.Connected);
				} finally {
					client.dispose();
				}
			});
		});

		test('watchdog keeps a reconnect alive while its large response is still arriving', async () => {
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				try {
					await completeHandshake(transports[0], client.connect());
					transports[0].fireClose();
					const reconnectTransport = await waitForTransport(transports, 1);
					reconnectTransport.connectDeferred.complete();
					const reconnect = await waitForRequest(reconnectTransport, 'reconnect');

					// The host answers promptly, but the response takes a minute to download.
					for (let second = 0; second < 60; second++) {
						await timeout(1_000);
						reconnectTransport.fireData();
					}
					const whileDownloading = {
						transports: transports.length,
						connection: client.connectionState,
						pings: reconnectTransport.sentMessages.filter(isPingRequest).length,
					};

					reconnectTransport.fireMessage({
						jsonrpc: '2.0', id: reconnect.id,
						result: { type: ReconnectResultType.Replay, actions: [], missing: [] },
					});
					await flushMicrotasks();

					assert.deepStrictEqual({ whileDownloading, afterDownload: client.connectionState }, {
						whileDownloading: { transports: 2, connection: AgentHostClientState.Reconnecting, pings: 0 },
						afterDownload: AgentHostClientState.Connected,
					});
				} finally {
					client.dispose();
				}
			});
		});

		test('watchdog grants a full liveness window after a pending reverse request is answered', async function () {
			this.timeout(60_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const readDeferred = new DeferredPromise<{ bytes: VSBuffer }>();
				const { client, transports } = createFactoryClient(createResourceServiceStub({
					onRead: () => readDeferred.p,
				}), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				try {
					const connectPromise = client.connect();
					await completeHandshake(transports[0], connectPromise);

					transports[0].fireMessage({
						jsonrpc: '2.0',
						id: 1,
						method: 'resourceRead',
						params: { channel: 'ahp-root://', uri: URI.file('/workspace/customization.json').toString() },
					});

					await timeout(25_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
						'watchdog must not close while the host awaits a reverse-request response');

					readDeferred.complete({ bytes: VSBuffer.fromString('{}') });
					await flushMicrotasks();

					// The window now runs from the moment the response was handed
					// to the transport, so it expires at ~t+25s rather than at the
					// next 5s poll plus 25s.
					await timeout(20_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
						'watchdog must grant a full liveness window once the pending reverse request is answered');

					await timeout(10_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Reconnecting,
						'watchdog must close after the fresh liveness window expires without inbound traffic');
				} finally {
					client.dispose();
				}
			});
		});

		test('watchdog grants a full liveness window when a reverse request is answered before the first close tick', async function () {
			this.timeout(60_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const readDeferred = new DeferredPromise<{ bytes: VSBuffer }>();
				const { client, transports } = createFactoryClient(createResourceServiceStub({
					onRead: () => readDeferred.p,
				}), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				try {
					const connectPromise = client.connect();
					await completeHandshake(transports[0], connectPromise);

					transports[0].fireMessage({
						jsonrpc: '2.0',
						id: 1,
						method: 'resourceRead',
						params: { channel: 'ahp-root://', uri: URI.file('/workspace/customization.json').toString() },
					});

					// Answer just before the close timer armed by the inbound
					// request fires, so no deferral is ever observed. The peer is
					// still owed the drain plus its own post-response work, so the
					// close must not fire moments later.
					await timeout(24_000);
					readDeferred.complete({ bytes: VSBuffer.fromString('{}') });
					await flushMicrotasks();

					await timeout(5_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
						'watchdog must not close right after a response it never observed as deferred');

					await timeout(15_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
						'the granted window must run from the response, not from the last inbound message');

					await timeout(10_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Reconnecting,
						'watchdog must still close once the granted window expires');
				} finally {
					client.dispose();
				}
			});
		});

		test('watchdog retains deferral until all concurrent reverse requests are answered', async function () {
			this.timeout(60_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const firstRead = new DeferredPromise<{ bytes: VSBuffer }>();
				const secondRead = new DeferredPromise<{ bytes: VSBuffer }>();
				const { client, transports } = createFactoryClient(createResourceServiceStub({
					onRead: (_identity, uri) => uri.path === '/workspace/one.json' ? firstRead.p : secondRead.p,
				}), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				try {
					const connectPromise = client.connect();
					await completeHandshake(transports[0], connectPromise);

					transports[0].fireMessage({ jsonrpc: '2.0', id: 1, method: 'resourceRead', params: { channel: 'ahp-root://', uri: URI.file('/workspace/one.json').toString() } });
					transports[0].fireMessage({ jsonrpc: '2.0', id: 2, method: 'resourceRead', params: { channel: 'ahp-root://', uri: URI.file('/workspace/two.json').toString() } });

					await timeout(25_000);
					firstRead.complete({ bytes: VSBuffer.fromString('{}') });
					await flushMicrotasks();
					await timeout(5_000);

					assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
						'watchdog must remain deferred while another reverse request is outstanding');

					secondRead.complete({ bytes: VSBuffer.fromString('{}') });
					await flushMicrotasks();

					// The window runs from the final response, so it expires ~25s
					// after this point rather than after the next poll.
					await timeout(20_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
						'watchdog must grant a fresh liveness window after the final reverse request completes');

					await timeout(10_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Reconnecting,
						'watchdog must close once every concurrent reverse request has completed and the fresh window expires');
				} finally {
					client.dispose();
				}
			});
		});

		test('watchdog clears reverse-request deferral after an error response', async function () {
			this.timeout(60_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				const { client, transports } = createFactoryClient(createResourceServiceStub({
					onRead: async () => { throw new Error('resource read failed'); },
				}), undefined, NullTelemetryService, undefined, { hasHighLoad: () => false });
				try {
					const connectPromise = client.connect();
					await completeHandshake(transports[0], connectPromise);

					transports[0].fireMessage({ jsonrpc: '2.0', id: 1, method: 'resourceRead', params: { channel: 'ahp-root://', uri: URI.file('/workspace/error.json').toString() } });
					await flushMicrotasks();

					assert.deepStrictEqual(transports[0].sentMessages.at(-1), {
						jsonrpc: '2.0',
						id: 1,
						error: { code: -32000, message: 'resource read failed' },
					});

					await timeout(25_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Reconnecting,
						'watchdog must close when a reverse request has completed with an error');
				} finally {
					client.dispose();
				}
			});
		});

		test('watchdog grants a full liveness window after high load clears', async function () {
			this.timeout(60_000);
			return runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
				let hasHighLoad = true;
				const { client, transports } = createFactoryClient(createPermissionService(), undefined, NullTelemetryService, undefined, { hasHighLoad: () => hasHighLoad });
				try {
					const connectPromise = client.connect();
					await completeHandshake(transports[0], connectPromise);

					await timeout(25_000);
					hasHighLoad = false;
					await timeout(5_000);
					await timeout(20_000);

					assert.strictEqual(client.connectionState, AgentHostClientState.Connected,
						'watchdog must grant a fresh liveness window once high load clears');

					await timeout(5_000);
					assert.strictEqual(client.connectionState, AgentHostClientState.Reconnecting,
						'watchdog must close after the fresh liveness window expires without inbound traffic');
				} finally {
					client.dispose();
				}
			});
		});
	});
});
