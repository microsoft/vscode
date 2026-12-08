/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Contracts for connecting to Copilot cloud "sandbox" sessions (agent slug
// `copilot-developer-cli`), which run the Copilot agent runtime (`copilotd`) inside a Mission
// Control managed sandbox and speak the Agent Host Protocol over an Azure Web PubSub relay.
//
// Like `tunnelAgentHost.ts` / `sshRemoteAgentHost.ts` / `wslRemoteAgentHost.ts`, this describes how
// to reach an agent host over one transport; it does not define a new kind of agent host.

import { decodeHex } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { URI } from '../../../base/common/uri.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { AgentSession, type AuthenticateParams } from './agent.js';
import { agentHostAuthority } from './agentHostUri.js';
import { RemoteAgentHostsEnabledSettingId } from './remoteAgentHostService.js';
import { IReplayedTaskHistory } from './taskEventReplay.js';
import { SessionStatus } from './state/sessionState.js';
import { SessionModelInfo } from './state/protocol/state.js';
import { isRetryableMissionControlError, MissionControlErrorMetadata } from '../../github/common/missionControl/missionControlError.js';
import { CLOUD_SANDBOX_TASK_SCHEME } from './agentHostSessionType.js';
export { CLOUD_SANDBOX_TASK_SCHEME } from './agentHostSessionType.js';

export const CloudSandboxAutoConnectOnOpenSettingId = 'chat.agentHost.cloudSandbox.autoConnectOnOpen';

export const CloudSandboxSessionFeedEnabledSettingId = 'chat.agentHost.cloudSandbox.sessionFeed.enabled';

/**
 * Configuration key showing the Ports panel of a cloud sandbox in the Agents Window. Disabled by
 * default, because GitHub enables port forwarding per account.
 */
export const CloudSandboxPortForwardingEnabledSettingId = 'chat.agentHost.cloudSandbox.portForwarding.enabled';

/**
 * Whether cloud sandbox sessions can be created or connected to. A sandbox is reached over the
 * remote-agent-host relay, so it needs that setting too.
 */
export function isCloudSandboxEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId) === true;
}

/** Prefix for the synthesized display address of a cloud sandbox connection. */
export const CLOUD_SANDBOX_ADDRESS_PREFIX = 'cloudsandbox:';

/**
 * Session URI scheme the Copilot host uses when it creates and lists sessions
 * (`ahp-session:/<uuid>`). Differs from its agent provider ({@link CLOUD_SANDBOX_AGENT_PROVIDER}):
 * the UI routes by provider, but backend calls must address sessions under this scheme because the
 * host's session registry is keyed by the exact URI.
 */
export const CLOUD_SANDBOX_SESSION_SCHEME = 'ahp-session';

/** The agent provider advertised by the Copilot host inside the sandbox. */
export const CLOUD_SANDBOX_AGENT_PROVIDER = 'copilot';

/**
 * Whether a title the sandbox host reports is its stand-in for an untitled session. AHP gives
 * `title` no "untitled" meaning, and this host fills it with the session id until the agent names
 * the session; the local agent host publishes an empty title instead. Remove once the sandbox host
 * does the same or the protocol defines the untitled case.
 */
export function isCloudSandboxPlaceholderTitle(title: string | undefined, session: URI | string): title is string {
	return title !== undefined && title === AgentSession.id(session);
}

/** The Mission Control environment id encoded in a cloud sandbox connection address, if any. */
export function cloudSandboxEnvironmentId(address: string): string | undefined {
	return address.startsWith(CLOUD_SANDBOX_ADDRESS_PREFIX)
		? address.slice(CLOUD_SANDBOX_ADDRESS_PREFIX.length)
		: undefined;
}

/**
 * The Mission Control environment id whose cloud sandbox connection address encodes to the given
 * `vscode-agent-host` URI authority (see {@link agentHostAuthority}), if any. Only the canonical
 * encoding of a cloud sandbox address is accepted.
 */
export function cloudSandboxEnvironmentIdFromAuthority(authority: string): string | undefined {
	authority = authority.toLowerCase();
	let address: string;
	if (authority.startsWith('hex-')) {
		try {
			address = decodeHex(authority.slice('hex-'.length)).toString();
		} catch {
			return undefined;
		}
	} else {
		address = authority.replaceAll('__', ':');
	}
	const environmentId = cloudSandboxEnvironmentId(address);
	return environmentId && agentHostAuthority(address) === authority ? environmentId : undefined;
}

/**
 * Historical sandbox agent slug, retained for discovery diagnostics rather than filtering.
 * Keep sandbox discovery opt-in until overlap with the Copilot extension's cloud provider is resolved.
 */
export const CLOUD_SANDBOX_AGENT_SLUG = 'copilot-developer-cli';

/**
 * Sentinel environment id asking Mission Control to provision a fresh sandbox VM. Never a real
 * environment: the concrete id comes back on the created session and everything must address that
 * one — see {@link ICloudSandboxCreatedSession.environmentId}.
 */
export const CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID = 'github-sandbox';

/** What to provision a sandbox session for. */
export interface ICloudSandboxCreateSessionRequest {
	/** Repository to bind the sandbox to, as `owner/name`. Omitted for a repo-less sandbox. */
	readonly repoNwo?: string;
	/** Existing online environment to reuse. Omit to provision a new environment. */
	readonly environmentId?: string;
	/** Reservation to consume on submission; requires expectedAccountKey and excludes environmentId. */
	readonly reservedTaskId?: string;
	/** Expected account identity, checked locally before sending the request. */
	readonly expectedAccountKey?: string;
	/** First user turn. Mission Control starts no run, so the client sends it over the relay. */
	readonly prompt: string;
}

/** A sandbox task/session pair, bound to a concrete environment. */
export interface ICloudSandboxCreatedSession {
	/** Mission Control task id owning the session; the key its persisted AHP history is under. */
	readonly taskId: string;
	/** Session id, issued as `ahp-session:/<sessionId>` and listed back by the host under that id. */
	readonly sessionId: string;
	/** The sandbox VM Mission Control bound, never {@link CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID}. */
	readonly environmentId: string;
	/** Present for reservation submissions: true when reused, false when the server created a fresh task. */
	readonly claimed?: boolean;
}

/** Client task-creation provenance, not a claim about environment readiness. */
export const cloudSandboxTaskCreationPaths = ['newEnvironment', 'existingEnvironment', 'reservationClaimed', 'reservationFallback', 'reservationUnconfirmed', 'unknown'] as const;
export type CloudSandboxTaskCreationPath = typeof cloudSandboxTaskCreationPaths[number];

/** The draft configuration to reserve without submitting a user turn. */
export interface ICloudSandboxReserveSessionRequest {
	readonly repoNwo?: string;
	/** Renew this reservation when compatible, or accept its replacement. */
	readonly reservedTaskId?: string;
	readonly expectedAccountKey: string;
}

/** A hidden task reservation; its environment is not necessarily ready. */
export interface ICloudSandboxReservedSession extends ICloudSandboxCreatedSession {
	/** Server lease expiry in milliseconds since the Unix epoch. */
	readonly reservationExpiresAt: number;
}

export interface ICloudSandboxPreparedReservation extends ICloudSandboxReservedSession {
	readonly expectedAccountKey: string;
}

/** A confirmed reservation submission retained until its logical draft is disposed. */
export interface ICloudSandboxSubmittedDraft {
	readonly reservation: ICloudSandboxPreparedReservation;
	readonly created: ICloudSandboxCreatedSession;
	readonly repoNwo: string | undefined;
}

export const ICloudSandboxDraftPreparationService = createDecorator<ICloudSandboxDraftPreparationService>('cloudSandboxDraftPreparationService');

/** Owns draft reservations and confirmed submission identities independently of either chat UI. */
export interface ICloudSandboxDraftPreparationService {
	readonly _serviceBrand: undefined;

	/** Start at most one reservation for an eligible draft, without submitting its prompt or publishing a session. */
	prepare(draftResource: URI, repoNwo?: string): void;

	/** Release unused preparation when the resolved repository changes, without starting or replacing it. */
	updateRepository(draftResource: URI, repoNwo: string | undefined): void;

	/** Take preparation once for Send and wait for its receipt, not environment readiness. Missing or failed optional preparation returns undefined. */
	take(draftResource: URI, token: CancellationToken): Promise<ICloudSandboxPreparedReservation | undefined>;

	/** Get a confirmed submission for retry without claiming or creating another task. */
	getSubmittedDraft(draftResource: URI): ICloudSandboxSubmittedDraft | undefined;

	/** Retain the confirmed response for a handed-off reservation; this never restores deletion ownership. */
	markSubmitted(reservation: ICloudSandboxPreparedReservation, created: ICloudSandboxCreatedSession, repoNwo: string | undefined): void;

	/** Return the receipt from take for cleanup only when task creation was not dispatched. */
	release(prepared: ICloudSandboxPreparedReservation): Promise<void>;

	/** Release unused preparation without allowing subsequent typing to replace it. */
	discard(draftResource: URI): Promise<void>;

	/** Release all unused preparations, retaining one-shot draft records and leaving Send's claims alone. */
	clear(): Promise<void>;

	/** Forget the logical draft, including confirmed submission identities, while releasing only unused preparation. */
	forget(draftResource: URI): Promise<void>;
}

/** A cloud work item that can be listed without resolving its execution. */
export interface ICloudSandboxTask {
	readonly eventType?: string;
	/** The creating application's slug from the owning task, not a participating session client. */
	readonly application?: string;
	/** Learned execution environment, absent until the task's binding has been resolved. */
	readonly environmentId?: string;
	/**
	 * Session id, used as the native session's raw id. Mission Control creates the session as
	 * `ahp-session:/<sessionId>` and the host lists it back under the same id, so seeded entries
	 * reconcile with the host's `listSessions()` on connect.
	 */
	readonly sessionId?: string;
	/**
	 * Mission Control task id owning the session. Persisted AHP history is addressed per task, so
	 * this is what makes a session's conversation readable after its sandbox is gone.
	 */
	readonly taskId: string;
	/** Display name for the session/host. */
	readonly name: string;
	/** Owning repository as `owner/name`, when known. */
	readonly repoName?: string;
	/** Whether discovery identified a repository association, independent of name resolution. */
	readonly hasRepository?: boolean;
	/** Last-updated timestamp (ISO 8601), when known, for ordering. */
	readonly updatedAt?: string;
	/** Whether the task list reports a queued task, rather than an in-progress execution. */
	readonly isQueued?: boolean;
	/** Last reported activity; this does not establish environment availability or session flags. */
	readonly status?: SessionStatus;
	/** Mission Control's archive state, independent of the sandbox's AHP session flags. */
	readonly isArchived?: boolean;
}

/** A task whose actual session and environment have been resolved. */
export interface ICloudSandboxDiscoveredSession extends ICloudSandboxTask {
	readonly environmentId: string;
	readonly sessionId: string;
}

export function cloudSandboxTaskResource(taskId: string): URI {
	return URI.from({ scheme: CLOUD_SANDBOX_TASK_SCHEME, path: `/${taskId}` });
}

/** The ID of the task a {@link cloudSandboxTaskResource} names, or `undefined` for any other resource. */
export function getCloudSandboxTaskId(resource: URI | undefined): string | undefined {
	if (resource?.scheme !== CLOUD_SANDBOX_TASK_SCHEME) {
		return undefined;
	}
	const taskId = resource.path.slice(1);
	return taskId && !taskId.includes('/') ? taskId : undefined;
}

/** The task's page on GitHub, where it can be followed and steered. GitHub Mobile opens these pages in the app. */
export function cloudSandboxTaskWebUrl(taskId: string): URI {
	return URI.from({ scheme: 'https', authority: 'github.com', path: `/copilot/tasks/${taskId}` });
}

/** A task page as VS Code shares it with GitHub Mobile, tagged so the app can tell where it was opened from. */
export function cloudSandboxTaskMobileUrl(webUrl: URI): URI {
	return webUrl.with({ query: webUrl.query ? `${webUrl.query}&source=vscode` : 'source=vscode' });
}

/** The task page of a session that an environment mirrors to Mission Control, showing that session. */
export function environmentSessionTaskWebUrl(task: ICloudSandboxEnvironmentSessionTask): URI {
	return cloudSandboxTaskWebUrl(task.taskId).with({ query: new URLSearchParams({ session_id: task.sessionId }).toString() });
}

/** Whether a default-titled task has remained queued and unmodified for at least 24 hours. */
export function isStaleQueuedCloudSandboxTask(task: ICloudSandboxTask, now = Date.now()): boolean {
	return task.isQueued === true && task.name === 'New remote session'
		&& task.updatedAt !== undefined && now - Date.parse(task.updatedAt) >= 24 * 60 * 60_000;
}

/** Build the synthesized remote-agent-host address for a sandbox environment. */
export function cloudSandboxAddress(environmentId: string): string {
	return `${CLOUD_SANDBOX_ADDRESS_PREFIX}${environmentId}`;
}

/** Build the Web PubSub URL for a client token. The scheme is forced to `wss://`. */
export function buildWpsUrl(token: ICloudSandboxClientToken): string {
	const base = token.wps_endpoint.replace(/^ws:\/\//i, 'wss://').replace(/^http:\/\//i, 'wss://').replace(/^https:\/\//i, 'wss://');
	const withScheme = /^wss:\/\//i.test(base) ? base : `wss://${base}`;
	const separator = withScheme.includes('?') ? '&' : '?';
	return `${withScheme}${separator}access_token=${encodeURIComponent(token.access_token)}&clientId=${encodeURIComponent(token.client_id)}`;
}

/**
 * The three per-client Web PubSub group "lanes". The client joins {@link broadcast} and
 * {@link to_client} (inbound) and publishes to {@link to_host} (outbound).
 */
export interface IWebPubSubClientGroups {
	/** Host → this-client broadcast lane the client subscribes to. */
	readonly broadcast: string;
	/** Host → this-client lane the client subscribes to. */
	readonly to_client: string;
	/** This-client → host lane the client publishes to. */
	readonly to_host: string;
}

/** A public sealing key advertised by the sandbox host. */
export interface IHostEncryptionKey {
	/** Stateless key fingerprint; names the key in a sealed value's envelope. */
	readonly key_id: string;
	/** Trust domain the key serves (e.g. `auth-token`). */
	readonly use: string;
	/** Sealing scheme, such as `x25519-sealedbox` or `hpke-x25519-hkdf-sha256-aes256gcm`. */
	readonly algorithm: string;
	/** Recipient public key in standard (padded) base64. */
	readonly public_key: string;
}

/** A credential to seal for an environment; resource binding is optional and connection binding is not supported. */
export interface ICloudSandboxSealTokenRequest {
	readonly environmentId: string;
	readonly token: string;
	readonly resource?: string;
}

/** The server-sealed credential and the recipient key returned over authenticated HTTPS. */
export interface ICloudSandboxSealedToken {
	readonly encrypted_github_token: string;
	readonly host_encryption_key: IHostEncryptionKey;
}

/**
 * A client Web PubSub connection token (`/connect` and `/reconnect`, HTTP 200). Field names mirror
 * the wire shape so the extension can pass them through the bridge without remapping.
 */
export interface ICloudSandboxClientToken {
	/** Short-lived Web PubSub JWT. Never persisted. */
	readonly access_token: string;
	/** ISO-8601 expiry of {@link access_token}. */
	readonly expires_at: string;
	/** Web PubSub endpoint URL (without the access-token query param). */
	readonly wps_endpoint: string;
	/** Web PubSub hub name. */
	readonly hub: string;
	/** WebSocket subprotocol to negotiate (e.g. the reliable JSON subprotocol). */
	readonly subprotocol: string;
	/** MC-issued stable client identity used for group lanes, `initialize`, and reconnect. */
	readonly client_id: string;
	/** The per-client group lanes. */
	readonly groups: IWebPubSubClientGroups;
	/** Opaque `copilot-sealed.v1.<key_id>.<b64url>` envelope, when MC sealed a token. */
	readonly encrypted_github_token?: string;
	/** The host key the {@link encrypted_github_token} was sealed to, when present. */
	readonly host_encryption_key?: IHostEncryptionKey;
}

/**
 * Mission Control signalled that the environment is waking (HTTP 202). The
 * client must retry `/connect` after {@link retryAfterSeconds} until it gets a
 * token (HTTP 200).
 */
export interface ICloudSandboxWaking {
	/** Seconds to wait before retrying, from the `Retry-After` header. */
	readonly retryAfterSeconds: number;
}

/** Result of a credentials mint: either a usable token or a "waking" retry signal. */
export type CloudSandboxConnectResult =
	| { readonly kind: 'token'; readonly token: ICloudSandboxClientToken }
	| { readonly kind: 'waking'; readonly waking: ICloudSandboxWaking };

/**
 * Operational state of a sandbox environment. Only `online` has a daemon listening on the relay;
 * connecting to any other state leaves the AHP `initialize` unanswered.
 */
export type CloudSandboxEnvironmentStatus = 'online' | 'offline' | 'degraded' | 'waking' | 'draining';

/** A sandbox environment's current record, as reported by Mission Control. */
export interface ICloudSandboxEnvironment {
	readonly id: string;
	readonly status: CloudSandboxEnvironmentStatus;
	readonly capabilities?: {
		/** The copilotd **host** version (e.g. `0.6.3`), not the AHP wire protocol version. */
		readonly ahp_version?: string;
		readonly features?: readonly string[];
	};
	/** Public recipient keys obtained through authenticated MC HTTPS, not through the relay. */
	readonly encryption_keys?: readonly IHostEncryptionKey[];
}

/** A sandbox environment port forwarded to a private preview URL. */
export interface ICloudSandboxForwardedPort {
	readonly port: number;
	/** Private preview address. Browser links must not include credentials. */
	readonly url: string;
}

/** Credential-free discovery metadata for a Mission Control environment. */
export interface IMissionControlEnvironment {
	readonly id: string;
	/** Open vocabulary; only online permits attachment without a warning. */
	readonly status: string;
	readonly kind: string;
	readonly name: string;
	/** Service-reported heartbeat time, not the client's discovery time. */
	readonly lastHeartbeatAt?: number;
	/** Host session count at the last heartbeat, not a current activity measurement. */
	readonly reportedSessionCount?: number;
}

/** Identifies which sandbox environment/session credentials are being minted for. */
export interface ICloudSandboxConnectionRequest {
	/** Local reporting scope; user-local hosts must not emit cloud sandbox lifecycle events. Never sent to the server. */
	readonly environmentKind?: 'user-local';
	/** Stable environment identifier (`env_<uuid>`) of the sandbox. */
	readonly environmentId: string;
	/**
	 * The cloud session/task id the client is connecting to. Mission Control
	 * uses it to resolve the repository when minting the token.
	 */
	readonly sessionId?: string;
	/** Reports a credential operation submitted to the shared client or a pending response, not physical HTTP dispatch. */
	readonly onRequest?: (event: 'issued' | 'waking') => void;
}

export const ICloudSandboxApiService = createDecorator<ICloudSandboxApiService>('cloudSandboxApiService');

export interface ICloudSandboxModelCatalog {
	readonly models: readonly SessionModelInfo[];
	readonly defaultModel?: string;
}

/** An identity-only credential for sandbox host authentication; never persist it or send it unsealed over the relay. */
export interface ICloudSandboxIdentityToken {
	readonly token: string;
	/** Expiry in Unix milliseconds, absent when the issuer supplies no lifetime. */
	readonly expiresAt?: number;
}

/** A sandbox whose recipient key is ready for the server-side sealing operation. */
export interface ICloudSandboxAuthenticationTarget {
	readonly environmentId: string;
	readonly resource: string;
}

/** A sealed identity credential; its original expiry must still be checked before authentication. */
export interface ICloudSandboxPreparedAuthentication extends ICloudSandboxSealedToken, ICloudSandboxAuthenticationTarget {
	readonly expiresAt?: number;
}

/** Receive-only discovery credentials. The URL contains a bearer token and must not be logged. */
export interface ICloudSandboxSessionFeedConnection {
	readonly url: string;
	readonly subprotocol: 'json.webpubsub.azure.v1';
	readonly group: string;
	readonly expires_at: string;
	readonly reconnect_after: string;
	/** Server-relative milliseconds; omitted together by older servers. */
	readonly expires_in?: number;
	readonly reconnect_in?: number;
	readonly frame_schema_version: 1;
}

/** The task of a session that an environment mirrors to Mission Control. */
export interface ICloudSandboxEnvironmentSessionTask {
	/** The task whose GitHub page shows the session. */
	readonly taskId: string;
	/** The session's ID in Mission Control, which differs from its ID on its agent host. */
	readonly sessionId: string;
}

/** Account identity and control-plane APIs for sandbox credentials, discovery, and persisted history. */
export interface ICloudSandboxApiService {
	readonly _serviceBrand: undefined;

	/** Account identity after authentication changes, or undefined when signed out. */
	readonly onDidChangeAccount: Event<string | undefined>;

	/** Resolves an opaque, credential-free account key using the same identity as task requests. */
	getAccountKey(): Promise<string | undefined>;

	/** Acquire an identity credential for the expected account, sharing requests and optionally replacing the cached token. */
	getIdentityToken(accountKey: string, token: CancellationToken, forceRefresh?: boolean): Promise<ICloudSandboxIdentityToken>;

	/** Seal a supplied credential without caching or local encryption fallback; disposing the service cancels pending sealing. */
	sealToken(request: ICloudSandboxSealTokenRequest, token: CancellationToken): Promise<ICloudSandboxSealedToken>;

	/** Start minting immediately and seal when the target is ready; errors remain observable even when awaited later. */
	prepareSandboxAuthentication(accountKey: string, target: Promise<ICloudSandboxAuthenticationTarget>, token: CancellationToken, forceRefresh?: boolean): Promise<ICloudSandboxPreparedAuthentication>;

	/** Negotiate the account's task feed; undefined means the server has not enabled it. */
	connectSessionFeed(token: CancellationToken): Promise<ICloudSandboxSessionFeedConnection | undefined>;

	/** Account-authorized cloud model catalog, available before a sandbox is provisioned. */
	listModels(token: CancellationToken): Promise<ICloudSandboxModelCatalog>;

	/**
	 * Mint a fresh client Web PubSub connection token for a new logical connection. May resolve to a
	 * "waking" result the caller should retry.
	 */
	connect(request: ICloudSandboxConnectionRequest, token: CancellationToken): Promise<CloudSandboxConnectResult>;

	/**
	 * Refresh the credentials for an existing logical connection identified by {@link clientId}
	 * (e.g. after the access token expired).
	 */
	reconnect(request: ICloudSandboxConnectionRequest, clientId: string, token: CancellationToken): Promise<CloudSandboxConnectResult>;

	/**
	 * Read an environment's current record. `status` is derived from heartbeat age, so it says
	 * whether the environment is running — not whether a dormant one can be woken, which Mission
	 * Control only discovers by attempting the resume behind `/connect`.
	 */
	getEnvironment(environmentId: string, token: CancellationToken): Promise<ICloudSandboxEnvironment>;
	/** Lists the authenticated account's environments without attaching or provisioning compute. */
	listEnvironments(token: CancellationToken, options?: { readonly refresh?: boolean }): Promise<readonly IMissionControlEnvironment[]>;
	/** Hard-delete an environment owned by the expected account; managed sandboxes also delete backing compute and storage. */
	deleteEnvironment(environmentId: string, token: CancellationToken, expectedAccountKey: string): Promise<void>;
	/**
	 * Read an environment's forwarded ports without waking it.
	 *
	 * TODO: The live session feed doesn't advertise port changes yet. Read when a session opens and on demand,
	 * never on a timer. Once the feed advertises port changes, read again when it does.
	 */
	listPorts(environmentId: string, token: CancellationToken): Promise<readonly ICloudSandboxForwardedPort[]>;
	/** Forward an environment port privately, or return its existing forwarding. */
	forwardPort(environmentId: string, port: number, token: CancellationToken): Promise<ICloudSandboxForwardedPort>;
	/** Stop forwarding an environment port without stopping the server listening on it. */
	stopForwardingPort(environmentId: string, port: number, token: CancellationToken): Promise<void>;
	/** Returns a credential only if this exact private forward is still listed for the environment and account. */
	getForwardedPortAccessToken(environmentId: string, forwarded: ICloudSandboxForwardedPort, token: CancellationToken): Promise<string | undefined>;
	/** Returns fresh credential-free inventory for the current account without issuing a request. */
	getCachedEnvironments(): readonly IMissionControlEnvironment[] | undefined;

	/** List sandbox task summaries without execution reads, or refresh tasks named by feed notifications. */
	listSessions(token: CancellationToken, options?: ICloudSandboxDiscoveryOptions): Promise<ICloudSandboxDiscoveryResult>;

	/** Resolve one task's execution when opening it, reusing a previously learned binding. */
	resolveSession(taskId: string, token: CancellationToken): Promise<ICloudSandboxDiscoveredSession>;

	/**
	 * Find the task of a session that an environment, such as this computer shared as a GitHub environment, mirrors to
	 * Mission Control, by the session's resource on its agent host. `undefined` until Mission Control lists the session.
	 */
	findEnvironmentSessionTask(environmentId: string, backendSession: string, token: CancellationToken): Promise<ICloudSandboxEnvironmentSessionTask | undefined>;

	/** Reserve or renew an unsubmitted task for the draft's repository or default compute scope. */
	reserveSession(request: ICloudSandboxReserveSessionRequest, token: CancellationToken): Promise<ICloudSandboxReservedSession>;

	/**
	 * Create a sandbox task and bound session, optionally consuming a reservation or reusing an online environment.
	 * The optional callback reports submission to the typed client after local validation and authentication, not physical HTTP dispatch.
	 */
	createSession(request: ICloudSandboxCreateSessionRequest, token: CancellationToken, onRequest?: () => void): Promise<ICloudSandboxCreatedSession>;

	/** Soft-delete the task without waking the sandbox, optionally requiring the account that created it. */
	deleteTask(taskId: string, token: CancellationToken, expectedAccountKey?: string): Promise<void>;

	/** Rename the Mission Control task without waking the sandbox. */
	renameTask(taskId: string, title: string, token: CancellationToken): Promise<void>;

	/** Archive or unarchive the Mission Control task without waking the sandbox. */
	setTaskArchived(taskId: string, archived: boolean, token: CancellationToken): Promise<void>;

	/**
	 * Reads fresh recorded history without a live sandbox (`undefined` when absent); `diagnosticId` remains local.
	 * Optional callbacks preview authenticated cached history and validate snapshots before cache replacement.
	 */
	getSessionHistory(taskId: string, token: CancellationToken, diagnosticId?: string, onCachedHistory?: (history: IReplayedTaskHistory) => void, canCacheHistory?: (history: IReplayedTaskHistory | undefined) => boolean): Promise<IReplayedTaskHistory | undefined>;

	/** Prevent in-flight reads from refilling the cache; preserve stored data only when live history matches. */
	invalidateSessionHistory(taskId: string, preserveCached?: boolean): void;

	/** Drop recorded data and cancel reads for an account/feature lifetime or a removed task. */
	clearSessionHistory(taskId?: string): void;
}

export const cloudSandboxDiscoveryTriggers = ['startup', 'automatic', 'poll', 'focus', 'selection', 'accountChange', 'configurationChange', 'manual', 'feedChange', 'feedRenewal', 'feedReconnect'] as const;
export type CloudSandboxDiscoveryTrigger = typeof cloudSandboxDiscoveryTriggers[number];

export const cloudSandboxFullScanReasons = ['notFull', 'initial', 'reconciliationDue', 'requestedFull', 'reconnectPolicy', 'accountChange', 'configurationChange', 'noCheckpoint', 'scopeInitialization'] as const;
export type CloudSandboxFullScanReason = typeof cloudSandboxFullScanReasons[number];

/** Coordinator decisions carried to the existing per-read telemetry event. */
export interface ICloudSandboxDiscoveryDiagnostics {
	readonly intentMode?: 'full' | 'incremental';
	readonly fullScanReason?: CloudSandboxFullScanReason;
	readonly previousInventoryAgeMs?: number;
	readonly lastFullAgeMs?: number;
	readonly queued?: boolean;
	readonly coalescedRequestCount?: number;
	readonly coalescedTrigger?: CloudSandboxDiscoveryTrigger | 'multiple';
}

export interface ICloudSandboxDiscoveryOptions {
	readonly incremental?: boolean;
	/** Defaults to including archived inventory. False omits archived discovery, not targeted reads of known tasks. */
	readonly includeArchived?: boolean;
	readonly taskIds?: readonly string[];
	readonly trigger?: CloudSandboxDiscoveryTrigger;
	readonly diagnostics?: ICloudSandboxDiscoveryDiagnostics;
}

/** Successful recent-window refreshes permit eviction only within their requested scope; removal IDs report confirmed changes. */
export type ICloudSandboxDiscoveryResult =
	/** A successful recent-window refresh; absent cached sessions may be evicted. Removal IDs report confirmed changes, not window eviction. */
	| { readonly kind: 'complete'; readonly sessions: readonly ICloudSandboxTask[]; readonly removedTaskIds?: readonly string[] }
	/** A successful non-archived recent-window refresh; absent cached archives must be retained. */
	| { readonly kind: 'scoped'; readonly sessions: readonly ICloudSandboxTask[]; readonly removedTaskIds: readonly string[] }
	/** Changes only; sessions absent from this result must be retained. */
	| { readonly kind: 'incremental'; readonly sessions: readonly ICloudSandboxTask[]; readonly removedTaskIds: readonly string[] }
	/** Some tasks could not be resolved; only explicitly removed tasks may be dropped. */
	| {
		readonly kind: 'partial';
		readonly sessions: readonly ICloudSandboxTask[];
		readonly removedTaskIds?: readonly string[];
		readonly failedTaskIds?: readonly string[];
		/** The recent inventory window was enumerated; unresolved details are retained for per-task retries. Does not authorize absence pruning. */
		readonly inventoryComplete?: boolean;
	}
	/** Discovery could not run (auth not ready, request failed). Existing state must be left alone. */
	| { readonly kind: 'failed'; readonly reason: string };

/** Thrown when no GitHub session with the required scopes is available. */
export class CloudSandboxAuthenticationRequiredError extends Error {
	constructor() {
		super('Connecting to a cloud sandbox requires a signed-in GitHub account.');
		this.name = 'CloudSandboxAuthenticationRequiredError';
	}
}

/** A connection request failed without receiving an HTTP response. */
export class CloudSandboxNetworkError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'CloudSandboxNetworkError';
	}
}

/**
 * A Mission Control request failure or local request validation failure.
 * Carries the {@link statusCode} when a response was received and available error metadata.
 */
export class CloudSandboxRequestError extends Error {
	readonly code: string | undefined;
	readonly limitedResource: string | undefined;
	readonly requestId: string | undefined;
	/** The service may have applied the mutation before returning the failure. */
	readonly outcome: 'indeterminate' | undefined;

	constructor(readonly statusCode: number | undefined, message: string, readonly retryAfterSeconds?: number, metadata?: MissionControlErrorMetadata, outcome?: 'indeterminate') {
		super(message);
		this.name = 'CloudSandboxRequestError';
		this.code = metadata?.code;
		this.limitedResource = metadata?.limitedResource;
		this.requestId = metadata?.requestId;
		this.outcome = outcome;
	}
}

/** Whether credential recovery can succeed without changing its inputs. Semantic codes override HTTP status. */
export function isRetryableCloudSandboxError(error: unknown): boolean {
	if (!(error instanceof CloudSandboxRequestError) || error.statusCode === undefined) {
		return true;
	}
	return isRetryableMissionControlError(error.statusCode, error.code);
}

export const ICloudSandboxAgentHostService = createDecorator<ICloudSandboxAgentHostService>('cloudSandboxAgentHostService');

/** Options for establishing a live AHP relay to a cloud sandbox environment. */
export interface ICloudSandboxConnectOptions {
	/** Selects the generic native-host path rather than sandbox checkout preparation. */
	readonly environmentKind?: 'user-local';
	/** Stable Mission Control environment identifier (`env_<uuid>`). */
	readonly environmentId: string;
	/** The cloud session/task id this connection is for, used for token minting. */
	readonly sessionId?: string;
	/** Human-readable display name for the connection. */
	readonly name: string;
	/** Local identity that owns this staged user-local connection; never sent to MC. */
	readonly accountKey?: string;
	/** Recipient keys from this account's environment descriptor, fetched over authenticated HTTPS. */
	readonly trustedEncryptionKeys?: readonly IHostEncryptionKey[];
	/** Caller provenance, not a claim about warm or cold compute. */
	readonly connectionSource?: 'created' | 'existing';
	/** Local task-creation start time for end-to-end provisioning telemetry; never persisted or sent to MC. */
	readonly provisioningStartedAt?: number;
	/** Local startup provenance for timing telemetry; never persisted or sent to MC. */
	readonly taskCreationPath?: CloudSandboxTaskCreationPath;
	/** Time spent awaiting the draft reservation during submission; a subset of provisioning time, not an additional stage. */
	readonly reservationWaitMs?: number;
}

/**
 * Renderer-side coordinator that establishes and manages live Agent Host
 * Protocol relay connections to Copilot cloud sandbox environments. Mints
 * credentials via {@link ICloudSandboxApiService}, opens a
 * {@link WebPubSubRelayTransport}, drives the AHP handshake (including the
 * sealed-token `authenticate`), and registers the connection with
 * {@link IRemoteAgentHostService} so it surfaces as a native agent-host session.
 */
export interface ICloudSandboxAgentHostService {
	readonly _serviceBrand: undefined;

	/**
	 * Establish (or reuse) a live AHP relay connection to the given sandbox
	 * environment. Resolves with the connection's display address once the
	 * connection is registered with {@link IRemoteAgentHostService}.
	 *
	 * Retries while the environment is waking (bounded), honoring the
	 * server-provided Retry-After delay.
	 */
	connect(options: ICloudSandboxConnectOptions, token: CancellationToken): Promise<string>;
	/** Disconnect a sandbox address and discard its staged credentials. */
	disconnect(addressOrEnvironmentId: string): Promise<void>;

	/**
	 * The sealed GitHub token for a live connection to the given environment, as minted by
	 * `/connect` and refreshed by `/reconnect`, or `undefined` when there is no connection.
	 */
	getSealedGitHubToken(environmentId: string): string | undefined;

	/** Resolves identity-only authentication for a user-local host; the protocol client seals it for each handshake. */
	resolveUserLocalAuthentication(environmentId: string, resource: string, forceRefresh?: boolean): Promise<AuthenticateParams>;

	/** Renew a live connection's sealed credential, rejecting missing or reused envelopes while sharing its refresh and retry budget. */
	refreshSealedGitHubToken(environmentId: string): Promise<string | undefined>;
}
