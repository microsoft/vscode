/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomUUID } from 'crypto';
import { link, mkdir, open, readFile, realpath, stat } from 'fs/promises';
import { basename, dirname, join } from '../../../../base/common/path.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { disposableLongTimeout, raceTimeout, Sequencer, timeout } from '../../../../base/common/async.js';
import { CancellationToken, cancelOnDispose } from '../../../../base/common/cancellation.js';
import { combinedDisposable, Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { Promises as FSPromises } from '../../../../base/node/pfs.js';
import { CloudSandboxRequestError } from '../../common/cloudSandboxAgentHost.js';
import { emitConnectionDiagnostic, getConnectionDiagnosticError, traceConnectionOperation, type ConnectionDiagnosticObserver, type IConnectionDiagnosticEvent } from '../../common/connectionDiagnostics.js';
import { parseGitHubRequestId, parseRetryAfter } from '../../../github/common/client/headers.js';
import { getNextPagePath } from '../../../github/common/client/pagination.js';
import { isRetryableMissionControlError, MISSION_CONTROL_RETRY_BUDGET_MS, missionControlMaxRetries, missionControlRetryDelay, parseMissionControlError } from '../../../github/common/missionControl/missionControlError.js';
import type { IMissionControlOptions } from '../../common/agentService.js';
import { parseGroupName, type ParsedGroup } from '../../common/webPubSub/groups.js';
import { RELIABLE_JSON_SUBPROTOCOL } from '../../common/webPubSub/framing.js';
import { PROTOCOL_VERSION } from '../../common/state/protocol/version/registry.js';
import { MissionControlControlVerifier, type IMissionControlSigningKey } from './missionControlControl.js';
import { MissionControlProtocolServer, type IMissionControlRelayDetails, type IMissionControlSocket, type MissionControlPublishDiagnosticObserver } from './missionControlProtocolServer.js';
import { MissionControlAuthentication, MissionControlSealing, resolveMissionControlOwner } from './missionControlAuthentication.js';
import { MissionControlSessionMirror } from './missionControlSessionMirror.js';
import type { AhpJsonlLogger } from '../../common/ahpJsonlLogger.js';
import { type IMissionControlWorkspaceProject, MissionControlOwnerMismatchError, MissionControlPolicyDisabledError } from '../../common/missionControlEnvironment.js';
import { AGENTS_WORKSPACES_FOLDER, hasWorkspaceFileExtension } from '../../../workspace/common/workspace.js';
import { CategorizedConnectionError, type CategorizedConnectionErrorCode } from '../../common/connectionTelemetry.js';

interface IEnvironmentResponse {
	readonly id: string;
	readonly user_id: string;
	readonly owner_id: string;
	readonly owner_type: 'user';
	readonly kind: 'user-local';
	readonly webpubsub: {
		readonly url: string;
		readonly subprotocol: string;
		readonly access_token: string;
		readonly expires_at?: string;
		readonly hub?: string;
		readonly session_events_formats?: readonly string[];
		readonly groups: { readonly control: string; readonly ingest_ack?: string };
	};
}

const heartbeatInterval = 60_000;

/** A relay loss or recovery, with bounded details for telemetry. */
export interface IMissionControlRelayDiagnostic extends IConnectionDiagnosticEvent {
	readonly relay?: IMissionControlRelayDetails;
}
const registrationMetadataTimeout = 60_000;

export interface IMissionControlEnvironmentHost {
	readonly userDataPath: string;
	readonly name: string;
	readonly fetch: typeof fetch;
	readonly attach: (server: MissionControlProtocolServer, initialRoots: readonly string[], getRoots: () => readonly string[], getProjects: () => readonly string[], defaultDirectory?: string) => IDisposable;
	/** Applies an owner-validated credential choice and reports whether the effective mode changed. */
	readonly configureExecutionAuthentication?: (useLocalCredentials: boolean) => boolean;
	readonly updateProjects?: () => Promise<void>;
	/** Resolves a shared root, project or default directory. Defaults to the native `realpath`. */
	readonly realpath?: (path: string) => Promise<string>;
	/** Reports a resolved root or project that is not shared because it is network-backed. */
	readonly onExcludedDirectory?: (path: string) => void;
	readonly onError: (error: unknown) => void;
	readonly onDiagnostic?: ConnectionDiagnosticObserver;
	readonly onPublishDiagnostic?: MissionControlPublishDiagnosticObserver;
	readonly socketFactory?: (url: string, protocol: string) => IMissionControlSocket;
	readonly getSessionCount?: () => Promise<number>;
	/** Effective device and account remote-control policy for the registering credential; rejects when it cannot be established. */
	readonly getRemoteControlPolicy?: (credential: string) => Promise<Record<string, unknown> | undefined>;
	/** Whether account policy prohibits GitHub environments for the registering account. */
	readonly isDisabledByAccountPolicy?: (apiBase: string, accountId: string, credential: string) => Promise<boolean>;
	readonly onReady?: (environmentId: string) => void;
	readonly getIdentityApiBase?: () => string;
	readonly onDidChangeIdentityAuthority?: Event<void>;
	readonly createMirror?: (environmentId: string) => { readonly mirror: MissionControlSessionMirror; readonly source: IDisposable };
	/** Creates a lane-owned wire logger, independent of the desktop client's logging setting. */
	readonly createAhpLogger?: (clientId: string, generation: number) => AhpJsonlLogger;
	readonly onDidChangeRemoteControlPolicy?: Event<void>;
}

interface IEnvironmentCapabilities {
	readonly ahp_version: string;
	readonly features: readonly string[];
	readonly current_sessions: number;
}

/** A Mission Control API response; `nextPath` is the base-relative path of an advertised next page. */
export interface IMissionControlApiResponse {
	readonly data: unknown;
	readonly nextPath?: string;
}

async function readResponse(response: Response, allowEmptyBody = false): Promise<unknown> {
	if (!response.ok) {
		const metadata = parseMissionControlError(await response.text().catch(() => undefined), response.headers.get('x-github-request-id'));
		const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'), Date.now());
		throw new CloudSandboxRequestError(response.status,
			`Mission Control request failed (${response.status})${metadata.code ? ` code=${metadata.code}` : ''}${metadata.requestId ? ` (requestId=${metadata.requestId})` : ''}`,
			retryAfterSeconds, metadata);
	}
	try {
		if (allowEmptyBody) {
			const text = await response.text();
			return text.trim() ? JSON.parse(text) : undefined;
		}
		return await response.json();
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned invalid JSON', { cause: error });
		}
		throw error;
	}
}

/** Resolves a base-relative Mission Control API path, or `undefined` if it leaves the API base's origin or path. */
function resolveApiUrl(baseUrl: string, path: string): URL | undefined {
	try {
		const base = new URL(baseUrl);
		const url = new URL(path, base);
		return url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url : undefined;
	} catch {
		return undefined;
	}
}

function heartbeatRetryAfter(value: string, now: number): number | undefined {
	const trimmed = value.trim();
	const delay = /^\d+$/.test(trimmed)
		? Number(trimmed) * 1000
		: /^[a-z]/i.test(trimmed) ? Date.parse(trimmed) - now : NaN;
	if (!Number.isFinite(delay) || !Number.isSafeInteger(delay) || !Number.isSafeInteger(now + delay)) {
		return undefined;
	}
	return Math.max(0, delay);
}

/** Categorizes an operation's failure at its source; raw causes such as errno codes are not specific enough to categorize globally. */
async function withErrorCategory<T>(code: CategorizedConnectionErrorCode, message: string, operation: () => Promise<T>): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		throw new CategorizedConnectionError(code, message, { cause: error });
	}
}

type MissionControlDirectories = Pick<IMissionControlOptions, 'roots' | 'projects' | 'defaultDirectory'>;

function isLocalDirectory(path: string): boolean {
	return path.startsWith('/') || /^[A-Za-z]:\\/.test(path);
}

/**
 * Keeps the resolved directories that are local. Network-backed (UNC) roots and projects are
 * excluded instead of failing the configuration, but the default directory must be local and at
 * least one requested root must remain.
 */
export function selectLocalMissionControlDirectories(directories: MissionControlDirectories): MissionControlDirectories & { readonly excluded: readonly string[] } {
	const { roots, projects, defaultDirectory } = directories;
	if (defaultDirectory !== undefined && !isLocalDirectory(defaultDirectory)) {
		throw new CategorizedConnectionError('AgentHostInvalidConfiguration', 'Mission Control default directory must be a local directory');
	}
	const localRoots = roots.filter(isLocalDirectory);
	if (roots.length && !localRoots.length) {
		throw new CategorizedConnectionError('AgentHostInvalidConfiguration', 'Mission Control requires at least one local root directory');
	}
	return {
		roots: localRoots,
		projects: projects?.filter(isLocalDirectory),
		defaultDirectory,
		excluded: [...new Set([...roots, ...projects ?? []].filter(path => !isLocalDirectory(path)))],
	};
}

function parseLane(name: string, uid: string, eid: string): ParsedGroup {
	try {
		return parseGroupName(name, { expected: { uid, eid } });
	} catch (error) {
		throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid lane', { cause: error });
	}
}

function parseEnvironment(value: unknown): IEnvironmentResponse {
	if (!value || typeof value !== 'object') {
		throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid environment');
	}
	const environment = value as Partial<IEnvironmentResponse>;
	const wps = environment.webpubsub;
	const owner = environment.owner_id ?? environment.user_id;
	if (typeof environment.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(environment.id)
		|| typeof owner !== 'string' || !/^[A-Za-z0-9_-]+$/.test(owner) || owner.startsWith('org_')
		|| (environment.owner_id !== undefined && (typeof environment.owner_id !== 'string' || !environment.owner_id))
		|| (environment.owner_type !== undefined && environment.owner_type !== 'user')
		|| ((environment.owner_id === undefined) !== (environment.owner_type === undefined))
		|| (environment.user_id !== undefined && environment.user_id !== owner) || environment.kind !== 'user-local'
		|| typeof wps?.url !== 'string' || typeof wps.access_token !== 'string' || !wps.access_token
		|| wps.subprotocol !== RELIABLE_JSON_SUBPROTOCOL || typeof wps.groups?.control !== 'string') {
		throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid user-local environment');
	}
	if (wps.session_events_formats !== undefined && (!Array.isArray(wps.session_events_formats)
		|| wps.session_events_formats.length > 256 || wps.session_events_formats.some(value => typeof value !== 'string'))) {
		throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned invalid session-event formats');
	}
	return { ...environment, id: environment.id, kind: 'user-local', user_id: owner, owner_id: owner, owner_type: 'user', webpubsub: wps };
}

/**
 * Process-owned Mission Control registration and WPS lifetime.
 * The first account owns the process; a different window cannot rebind it.
 */
export class MissionControlEnvironment extends Disposable {
	private readonly _server = this._register(new MutableDisposable<MissionControlProtocolServer>());
	private readonly _handler = this._register(new MutableDisposable<IDisposable>());
	private readonly _sealing = this._register(new MutableDisposable<MissionControlSealing>());
	private readonly _mirror = this._register(new MutableDisposable<MissionControlSessionMirror>());
	private readonly _mirrorAttachment = this._register(new MutableDisposable<IDisposable>());
	private readonly _mirrorSource = this._register(new MutableDisposable<IDisposable>());
	private _mirrorEnvironment: string | undefined;
	private readonly _configuration = new Sequencer();
	private readonly _configurationWait = this._register(new MutableDisposable<DisposableStore>());
	private readonly _heartbeat = this._register(new MutableDisposable<IDisposable>());
	private _heartbeatNotBefore = 0;
	/** When {@link requestApi} may send again, after an API response asked to wait with `Retry-After`. */
	private _apiNotBefore = 0;
	private _nextHeartbeatAt = 0;
	private _ownerAccount: string | undefined;
	private _canonicalOwner: string | undefined;
	private _identityApiBase: string | undefined;
	private _policy: string | undefined;
	private _options: IMissionControlOptions | undefined;
	private _roots: readonly string[] = [];
	private _initialRoots: readonly string[] | undefined;
	private _environment: IEnvironmentResponse | undefined;
	private _currentCheckIn: { readonly generation: number; readonly operation: Promise<boolean> } | undefined;
	private _generation = 0;
	private _configurationEpoch = 0;
	private _policyRefresh = 0;
	private _appliedPolicyRefresh = 0;
	private _retryDelay = 500;
	private _requestNotBefore = 0;
	private _recoveryNotBefore = 0;
	private _requestFailures = 0;
	private _failureStartedAt: number | undefined;
	private _signingKeys: readonly IMissionControlSigningKey[] | undefined;
	private _signingKeysFetchedAt = 0;
	private _verifier: MissionControlControlVerifier | undefined;
	private _tokenExpiresAt: number | undefined;
	private _requiresBootstrap = false;

	private readonly _onDidWithdrawForPolicy = this._register(new Emitter<string>());
	/** Fires with the reason when enterprise policy withdraws an existing registration. */
	readonly onDidWithdrawForPolicy = this._onDidWithdrawForPolicy.event;

	constructor(private readonly _host: IMissionControlEnvironmentHost) {
		super();
		this._register(toDisposable(() => {
			this._withdraw();
		}));
		if (_host.onDidChangeIdentityAuthority) {
			this._register(_host.onDidChangeIdentityAuthority(() => {
				if (this._options?.live && this._identityApiBase !== this._getIdentityApiBase()) {
					void this.configure(undefined).catch(this._host.onError);
				}
			}));
		}
		if (_host.onDidChangeRemoteControlPolicy) {
			this._register(_host.onDidChangeRemoteControlPolicy(() => {
				this._policyRefresh++;
				if (this._options?.live) {
					void this._checkIn().catch(this._host.onError);
				}
			}));
		}
	}

	/** Renderer withdrawals identify their requested account; unbound withdrawal is reserved for process-owned cleanup. */
	configure(options: IMissionControlOptions | undefined, withdrawingAccountId?: string): Promise<void> {
		if (!options) {
			if (withdrawingAccountId !== undefined && this._ownerAccount !== undefined && withdrawingAccountId !== this._ownerAccount) {
				return Promise.reject(new CategorizedConnectionError('AgentHostConflict', 'Only the Agent Host owner can withdraw Mission Control registration'));
			}
			const registered = this._environment;
			const previous = this._options;
			this._withdraw();
			return this._configuration.queue(async () => {
				if (registered && previous && Date.now() >= this._heartbeatNotBefore) {
					await this._request(
						`cmc_internal/api/agents/environments/${encodeURIComponent(registered.id)}/heartbeat`,
						this._createHeartbeat('offline', undefined, previous),
						previous,
					);
				}
			});
		}
		const epoch = this._configurationEpoch;
		return this._configuration.queue(() => traceConnectionOperation(this._host.onDiagnostic, 'configure', () => this._configure(options, epoch)));
	}

	get environmentId(): string | undefined { return this._environment?.id; }
	get environmentName(): string { return this._options?.name ?? this._host.name; }
	get isEnabled(): boolean { return this._options?.live === true; }
	/** The GitHub account the environment is configured for. */
	get accountId(): string | undefined { return this._options?.accountId; }
	get isRepositoryMetadataEnabled(): boolean { return this._options?.disableRepositoryMetadata !== true; }

	get cloneRoot(): string | undefined { return this._options?.cloneRoot; }
	get workspaceProjects(): readonly IMissionControlWorkspaceProject[] { return this._options?.workspaceProjects ?? []; }

	private _getIdentityApiBase(): string {
		return this._host.getIdentityApiBase?.() ?? 'https://api.github.com';
	}

	private _createHeartbeat(status: 'online' | 'offline', capabilities?: IEnvironmentCapabilities, options = this._options): Record<string, unknown> {
		return {
			name: options?.name ?? this._host.name,
			status,
			...(capabilities ? { capabilities } : {}),
			...(this._sealing.value ? { encryption_keys: this._sealing.value.advertisedKeys } : {}),
		};
	}

	private async _createRegistration(capabilities: IEnvironmentCapabilities, remoteControl: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
		return {
			name: this._options?.name ?? this._host.name,
			kind: 'user-local',
			compute_id: await withErrorCategory('AgentHostFileSystem', 'Mission Control could not persist its compute identity', () => this._computeId()),
			capabilities,
			labels: { embedder: 'vscode' },
			...(this._sealing.value ? { encryption_keys: this._sealing.value.advertisedKeys } : {}),
			...(remoteControl ? { managed_settings: { remoteControl } } : {}),
		};
	}

	/** Returns the remote-control policy to forward, or throws when either policy prohibits this registration. */
	private async _enforcePolicy(options: IMissionControlOptions): Promise<Record<string, unknown> | undefined> {
		if (!this._host.getRemoteControlPolicy) {
			throw new CategorizedConnectionError('AgentHostUnavailable', 'Cannot register before reading remote-control policy');
		}
		const [remoteControl, account] = await Promise.allSettled([
			this._boundedRegistrationWork(this._host.getRemoteControlPolicy(options.credential), 'remote-control policy'),
			this._boundedRegistrationWork(this._host.isDisabledByAccountPolicy?.(this._identityApiBase ?? this._getIdentityApiBase(), options.accountId, options.credential) ?? Promise.resolve(false), 'account policy'),
		]);
		if (this._options !== options || this._store.isDisposed) {
			return undefined;
		}
		// An explicit denial from either source takes precedence over the other source failing.
		const reason = account.status === 'fulfilled' && account.value
			? 'GitHub environments are disabled because your organization has disabled preview features'
			: remoteControl.status === 'fulfilled' && remoteControl.value?.mode === 'disabled'
				? 'GitHub environments are disabled by your organization\'s remote-control policy'
				: undefined;
		if (reason) {
			this._withdrawForPolicy(reason);
			throw new MissionControlPolicyDisabledError(reason);
		}
		if (remoteControl.status === 'rejected') {
			throw remoteControl.reason;
		}
		if (account.status === 'rejected') {
			throw account.reason;
		}
		// Mission Control enforces the other remote-control modes.
		return remoteControl.value;
	}

	private _withdrawForPolicy(reason: string): void {
		const registered = this._environment !== undefined;
		void this.configure(undefined).catch(this._host.onError);
		if (registered) {
			this._onDidWithdrawForPolicy.fire(reason);
		}
	}

	private _withdraw(): void {
		this._configurationEpoch++;
		this._generation++;
		this._options = undefined;
		this._configurationWait.clear();
		this._environment = undefined;
		this._roots = [];
		this._initialRoots = undefined;
		this._heartbeat.clear();
		this._handler.clear();
		this._mirrorAttachment.clear();
		this._server.clear();
		this._sealing.clear();
		this._mirror.value?.detach();
		this._verifier = undefined;
		this._signingKeys = undefined;
		this._tokenExpiresAt = undefined;
		this._requiresBootstrap = false;
		this._nextHeartbeatAt = 0;
		this._requestFailures = 0;
		this._failureStartedAt = undefined;
		this._recoveryNotBefore = 0;
	}

	/** A workspace is a selection, not a grant. Never advertise a partial workspace or follow its file outside the owned directory. */
	private async _resolveWorkspaceProjects(workspaces: readonly IMissionControlWorkspaceProject[], roots: readonly string[]): Promise<IMissionControlWorkspaceProject[]> {
		const result: IMissionControlWorkspaceProject[] = [];
		const home = URI.file(join(this._host.userDataPath, AGENTS_WORKSPACES_FOLDER));
		const grants = roots.filter(isLocalDirectory).map(root => URI.file(root));
		const resolvePath = this._host.realpath ?? realpath;
		for (const workspace of workspaces) {
			const file = workspace.workspaceFile;
			if (!workspace.name.trim() || !workspace.folders.length || !workspace.folders.every(isLocalDirectory)
				|| !isLocalDirectory(file) || !hasWorkspaceFileExtension(file) || !isUUID(basename(dirname(file)))
				|| !extUriBiasedIgnorePathCase.isEqual(URI.file(dirname(dirname(file))), home)) {
				continue;
			}
			try {
				if (!extUriBiasedIgnorePathCase.isEqual(URI.file(await resolvePath(file)), URI.file(file)) || !(await stat(file)).isFile()) {
					continue;
				}
				const folders = await Promise.all(workspace.folders.map(async folder => {
					const path = await resolvePath(folder);
					const uri = URI.file(path);
					return isLocalDirectory(path) && grants.some(root => extUriBiasedIgnorePathCase.isEqualOrParent(uri, root))
						&& !extUriBiasedIgnorePathCase.isEqualOrParent(uri, home) && (await stat(path)).isDirectory();
				}));
				if (folders.every(Boolean)) {
					result.push(workspace);
				}
			} catch (error) {
				// One stale workspace must not take the environment offline.
				this._host.onError(error);
			}
		}
		return result;
	}

	private async _configure(options: IMissionControlOptions, epoch: number): Promise<void> {
		if (this._store.isDisposed) {
			throw new CategorizedConnectionError('AgentHostUnavailable', 'Mission Control environment service is disposed');
		}
		if (epoch !== this._configurationEpoch) {
			return;
		}
		const endpoint = URL.canParse(options.baseUrl) ? new URL(options.baseUrl) : undefined;
		if (!endpoint || (options.live ? endpoint.protocol !== 'https:' : endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))
			|| (options.live && endpoint.pathname !== '/')
			|| endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !options.credential || !options.accountId || (!options.live && options.roots.length === 0)
			|| (options.useLocalCredentials !== undefined && typeof options.useLocalCredentials !== 'boolean')
			|| (options.name !== undefined && !options.name.trim())) {
			throw new CategorizedConnectionError('AgentHostInvalidConfiguration', 'Mission Control requires a safe origin, credential, account, and project roots');
		}
		if (this._ownerAccount && this._ownerAccount !== options.accountId) {
			throw new MissionControlOwnerMismatchError('Agent Host already belongs to another local account; restart the process to change owners');
		}
		const identityApiBase = this._getIdentityApiBase();
		if (options.live && (!URL.canParse(identityApiBase) || new URL(identityApiBase).protocol !== 'https:' || (this._identityApiBase && this._identityApiBase !== identityApiBase))) {
			throw new CategorizedConnectionError('AgentHostInvalidConfiguration', 'Mission Control requires a stable HTTPS GitHub identity authority');
		}
		const owner = options.live ? await resolveMissionControlOwner(this._host.fetch, identityApiBase, options.credential) : options.accountId;
		if (epoch !== this._configurationEpoch || this._store.isDisposed) {
			return;
		}
		if (options.live && identityApiBase !== this._getIdentityApiBase()) {
			throw new CategorizedConnectionError('AgentHostConflict', 'GitHub identity authority changed during Mission Control configuration');
		}
		if (this._canonicalOwner && this._canonicalOwner !== owner) {
			throw new MissionControlOwnerMismatchError('Credential does not match the Agent Host owner');
		}
		const resolveDirectory = (path: string) => withErrorCategory('AgentHostFileSystem', 'Mission Control could not resolve a shared directory', () => this._host.realpath ? this._host.realpath(path) : realpath(path));
		const resolved = {
			roots: await Promise.all(options.roots.map(resolveDirectory)),
			projects: options.projects === undefined ? undefined : await Promise.all(options.projects.map(resolveDirectory)),
			defaultDirectory: options.defaultDirectory === undefined ? undefined : await resolveDirectory(options.defaultDirectory),
		};
		const workspaceProjects = options.workspaceProjects === undefined
			? this._options?.workspaceProjects
			: await this._resolveWorkspaceProjects(options.workspaceProjects, resolved.roots);
		if (epoch !== this._configurationEpoch || this._store.isDisposed) {
			return;
		}
		if (options.live && identityApiBase !== this._getIdentityApiBase()) {
			throw new CategorizedConnectionError('AgentHostConflict', 'GitHub identity authority changed during Mission Control configuration');
		}
		const { roots, projects, defaultDirectory, excluded } = selectLocalMissionControlDirectories(resolved);
		for (const path of excluded) {
			this._host.onExcludedDirectory?.(path);
		}
		options = { ...options, projects, workspaceProjects, defaultDirectory };
		if (this._options && (this._options.baseUrl !== options.baseUrl || this._options.name !== options.name || this._options.live !== options.live || this._options.requireConnectionBinding !== options.requireConnectionBinding
			|| (!options.live && JSON.stringify(this._roots) !== JSON.stringify(roots)))) {
			throw new CategorizedConnectionError('AgentHostConflict', 'Mission Control is already configured; disable it before changing its scope');
		}
		let executionAuthenticationChanged = false;
		if (options.useLocalCredentials !== undefined) {
			if (!this._host.configureExecutionAuthentication) {
				throw new CategorizedConnectionError('AgentHostInvalidConfiguration', 'Host execution authentication configuration is unavailable');
			}
			executionAuthenticationChanged = this._host.configureExecutionAuthentication(options.useLocalCredentials);
		} else if (this._options?.useLocalCredentials !== undefined) {
			options = { ...options, useLocalCredentials: this._options.useLocalCredentials };
		}
		if (this._options) {
			this._roots = [...new Set([...this._roots, ...roots])];
			if (this._options.credential !== options.credential
				|| this._options.defaultDirectory !== options.defaultDirectory
				|| executionAuthenticationChanged
				|| (this._options.useLocalCredentials === true) !== (options.useLocalCredentials === true)) {
				this._generation++;
				this._handler.clear();
				this._mirrorAttachment.clear();
				this._server.clear();
				this._heartbeat.clear();
				this._options = { ...options, roots: this._roots };
				this._requestFailures = 0;
				this._failureStartedAt = undefined;
				this._recoveryNotBefore = 0;
				await this._checkInForConfiguration(epoch);
			} else {
				this._options = { ...options, roots: this._roots };
				if (!this._server.value || this._server.value.isClosed) {
					await this._checkInForConfiguration(epoch);
				}
			}
			await this._host.updateProjects?.();
			return;
		}
		this._ownerAccount = options.accountId;
		this._canonicalOwner = owner;
		this._identityApiBase = identityApiBase;
		this._generation++;
		this._initialRoots ??= roots;
		this._roots = [...new Set([...this._roots, ...roots])];
		this._options = { ...options, roots: this._roots };
		try {
			// Local sessions can start mirroring before the first relay client initializes the catalogue.
			if (workspaceProjects?.length) {
				await this._host.updateProjects?.();
				if (epoch !== this._configurationEpoch || this._store.isDisposed) {
					return;
				}
			}
			if (options.live) {
				await withErrorCategory('AgentHostUnavailable', 'Mission Control credential sealing is unavailable', () => MissionControlSealing.ready());
				if (epoch !== this._configurationEpoch || this._store.isDisposed) {
					return;
				}
				this._sealing.value = new MissionControlSealing();
			}
			await this._checkInForConfiguration(epoch);
		} catch (error) {
			if (epoch !== this._configurationEpoch || this._store.isDisposed) {
				throw error;
			}
			try {
				const registered = this._environment;
				const previous = this._options;
				this._withdraw();
				if (registered && previous && Date.now() >= this._heartbeatNotBefore) {
					await this._request(`cmc_internal/api/agents/environments/${encodeURIComponent(registered.id)}/heartbeat`, this._createHeartbeat('offline', undefined, previous), previous);
				}
			} catch (offlineError) {
				this._host.onError(offlineError);
			}
			throw error;
		}
	}

	/** Concurrent hosts publish one complete initialization record that any host can finish after a crash. */
	private async _computeId(): Promise<string> {
		await mkdir(this._host.userDataPath, { recursive: true });
		const directory = await realpath(this._host.userDataPath);
		const path = join(directory, 'agent-host-mission-control-id');
		// Directory-scoped staging cannot adopt an unfinished initialization copied from another profile.
		const initializationPath = `${path}.${createHash('sha256').update(directory).digest('hex')}.init`;
		const existing = await this._readComputeIdentity(path);
		if (existing?.userDataDirectory === directory) {
			// Concurrent readers can briefly deny deletion on Windows.
			await FSPromises.rm(initializationPath);
			return existing.id;
		}
		await this._writeComputeIdentity(initializationPath, {
			id: existing && existing.userDataDirectory === undefined ? existing.id : randomUUID(),
			userDataDirectory: directory,
		}, false);
		const initialized = await this._readComputeIdentity(initializationPath);
		const current = await this._readComputeIdentity(path);
		let id: string;
		if (current?.userDataDirectory === directory) {
			id = current.id;
		} else {
			if (initialized?.userDataDirectory !== directory) {
				throw new Error('Mission Control compute identity initialization record is unavailable');
			}
			id = initialized.id;
			await this._writeComputeIdentity(path, { id, userDataDirectory: directory }, true);
		}
		await FSPromises.rm(initializationPath);
		return id;
	}

	private async _readComputeIdentity(path: string): Promise<{ id: string; userDataDirectory?: string } | undefined> {
		let contents: string;
		try {
			contents = (await readFile(path, 'utf8')).trim();
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				throw error;
			}
			return undefined;
		}
		if (/^[0-9a-f-]{36}$/.test(contents)) {
			return { id: contents };
		}
		let record: { version?: number; id?: string; userDataDirectory?: string } | null;
		try {
			record = JSON.parse(contents);
		} catch (error) {
			if (error instanceof SyntaxError) {
				throw new Error('Invalid persisted Mission Control compute identity');
			}
			throw error;
		}
		if (!record || typeof record !== 'object'
			|| record.version !== 1 || typeof record.id !== 'string' || !/^[0-9a-f-]{36}$/.test(record.id)
			|| typeof record.userDataDirectory !== 'string' || !record.userDataDirectory) {
			throw new Error('Invalid persisted Mission Control compute identity');
		}
		return { id: record.id, userDataDirectory: record.userDataDirectory };
	}

	private async _writeComputeIdentity(path: string, record: { id: string; userDataDirectory: string }, overwrite: boolean): Promise<void> {
		const temporaryPath = `${path}.${randomUUID()}.tmp`;
		const file = await open(temporaryPath, 'wx', 0o600);
		try {
			try {
				await file.writeFile(JSON.stringify({ version: 1, ...record }));
				await file.sync();
			} finally {
				await file.close();
			}
			if (overwrite) {
				await FSPromises.rename(temporaryPath, path, 5_000);
			} else {
				try {
					await link(temporaryPath, path);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
						throw error;
					}
				}
			}
		} finally {
			await FSPromises.rm(temporaryPath);
		}
	}

	private async _request(path: string, body?: Record<string, unknown>, options = this._options): Promise<unknown> {
		const operation = path.endsWith('/register') ? 'register' : path.endsWith('/heartbeat') ? 'heartbeat' : path.endsWith('/token') ? 'token' : 'signingKeys';
		return traceConnectionOperation(this._host.onDiagnostic, operation, () => this._doRequest(path, body, options));
	}

	private async _doRequest(path: string, body: Record<string, unknown> | undefined, options: IMissionControlOptions | undefined): Promise<unknown> {
		if (!options) {
			throw new CategorizedConnectionError('AgentHostUnavailable', 'Mission Control is disabled');
		}
		const response = await this._host.fetch(new URL(path, `${options.baseUrl.replace(/\/$/, '')}/`), {
			method: body ? 'POST' : 'GET',
			headers: { Authorization: `Bearer ${options.credential}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
			body: body ? JSON.stringify(body) : undefined,
			redirect: 'error',
			signal: AbortSignal.timeout(15_000),
		});
		if (path.endsWith('/heartbeat')) {
			if (response.ok) {
				this._nextHeartbeatAt = Date.now() + heartbeatInterval;
			}
			const retryAfter = response.headers.get('Retry-After');
			if (retryAfter !== null) {
				const now = Date.now();
				const delay = heartbeatRetryAfter(retryAfter, now);
				if (delay === undefined) {
					this._host.onError(new Error('Mission Control heartbeat returned an invalid Retry-After header'));
				} else {
					this._heartbeatNotBefore = Math.max(this._heartbeatNotBefore, now + delay);
				}
			}
			const status = body?.status;
			const advertisedStatus = status === 'online' || status === 'offline' ? status : 'unknown';
			emitConnectionDiagnostic(this._host.onDiagnostic, {
				operationId: '', phase: 'heartbeatResponse', timestamp: Date.now(), outcome: 'info',
				detail: `environmentId=${path.split('/').at(-2)}; advertisedStatus=${advertisedStatus}; httpStatus=${response.status}; relayConnected=${!!this._server.value && !this._server.value.isClosed}; nextHeartbeatInMs=${Math.max(0, this._nextHeartbeatAt - Date.now())}; retryAfterMs=${Math.max(0, this._heartbeatNotBefore - Date.now())}; requestId=${parseGitHubRequestId(response.headers.get('x-github-request-id')) ?? 'none'}`,
			});
		}
		return readResponse(response);
	}

	/**
	 * Sends a GET or body-less POST to a Mission Control API route with the live registration's credential, without the
	 * registration side effects of heartbeats. An empty success body reads as `undefined`. Rejects with a
	 * {@link CloudSandboxRequestError} for an error response, and without sending while an earlier response's
	 * `Retry-After` has not passed.
	 */
	async requestApi(method: 'GET' | 'POST', path: string): Promise<IMissionControlApiResponse> {
		const options = this._options;
		if (!options?.live) {
			throw new CategorizedConnectionError('AgentHostUnavailable', 'Mission Control is disabled');
		}
		const wait = Math.ceil((this._apiNotBefore - Date.now()) / 1000);
		if (wait > 0) {
			throw new CloudSandboxRequestError(undefined, `Mission Control asked to wait ${wait}s before the next request`, wait);
		}
		const baseUrl = `${options.baseUrl.replace(/\/$/, '')}/`;
		const url = resolveApiUrl(baseUrl, path);
		if (!url) {
			throw new CategorizedConnectionError('AgentHostInvalidConfiguration', 'Mission Control API paths must stay within the API base');
		}
		const response = await this._host.fetch(url, {
			method,
			headers: { Authorization: `Bearer ${options.credential}` },
			redirect: 'error',
			signal: AbortSignal.timeout(15_000),
		});
		let data: unknown;
		try {
			data = await readResponse(response, true);
		} catch (error) {
			if (error instanceof CloudSandboxRequestError && error.retryAfterSeconds) {
				this._apiNotBefore = Math.max(this._apiNotBefore, Date.now() + error.retryAfterSeconds * 1000);
			}
			throw error;
		}
		const nextPage = getNextPagePath(baseUrl, url.toString(), response.headers.get('Link') ?? undefined);
		const nextPath = nextPage?.slice(1);
		// A continuation such as `//host/page` passes the link check but would resolve to another origin.
		if (nextPage === null || (nextPath !== undefined && !resolveApiUrl(baseUrl, nextPath))) {
			throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid pagination link');
		}
		return { data, nextPath };
	}

	private async _checkInForConfiguration(epoch: number): Promise<void> {
		const wait = new DisposableStore();
		this._configurationWait.value = wait;
		const token = cancelOnDispose(wait);
		try {
			await this._checkIn(token);
		} catch (error) {
			// A policy refusal withdraws, and so cancels, this configuration; the caller still needs to see it.
			if (error instanceof MissionControlPolicyDisabledError || !token.isCancellationRequested || epoch === this._configurationEpoch && !this._store.isDisposed) {
				throw error;
			}
		} finally {
			if (this._configurationWait.value === wait) {
				this._configurationWait.clear();
			}
		}
	}

	private async _checkIn(waitForRetry?: CancellationToken): Promise<void> {
		const notBefore = Math.max(this._requestNotBefore, waitForRetry ? 0 : this._recoveryNotBefore);
		if (Date.now() < notBefore) {
			// Pacing applies to Mission Control requests; a policy denial withdraws locally without waiting for it.
			const options = this._options;
			if (options?.live) {
				await this._enforcePolicy(options);
				if (this._options !== options || this._store.isDisposed) {
					return;
				}
			}
			if (waitForRetry) {
				await timeout(notBefore - Date.now(), waitForRetry);
				return this._checkIn(waitForRetry);
			}
			this._heartbeat.value = disposableLongTimeout(() => {
				this._heartbeat.clear();
				this._checkIn().catch(this._host.onError);
			}, notBefore - Date.now());
			return;
		}
		const generation = this._generation;
		if (this._currentCheckIn?.generation === generation) {
			await this._currentCheckIn.operation;
			if (generation === this._generation && this._options && this._appliedPolicyRefresh !== this._policyRefresh) {
				return this._checkIn(waitForRetry);
			}
			return;
		}
		const operation = traceConnectionOperation(this._host.onDiagnostic, 'checkIn', () => this._doCheckIn());
		const current = { generation, operation };
		this._currentCheckIn = current;
		try {
			const completed = await operation;
			if (completed && generation === this._generation) {
				this._retryDelay = 500;
				this._requestFailures = 0;
				this._failureStartedAt = undefined;
				this._requestNotBefore = 0;
				this._recoveryNotBefore = 0;
			}
		} catch (error) {
			if (generation === this._generation) {
				this._retryDelay = Math.min(30_000, this._retryDelay * 2);
				if (error instanceof CloudSandboxRequestError) {
					this._failureStartedAt ??= Date.now();
					const retryable = isRetryableMissionControlError(error.statusCode, error.code);
					this._requestFailures++;
					const delay = retryable || error.retryAfterSeconds !== undefined
						? missionControlRetryDelay(error.code, error.retryAfterSeconds, this._requestFailures) : 0;
					const slowRecovery = !retryable
						|| this._requestFailures > missionControlMaxRetries(error.code)
						|| Date.now() + delay - this._failureStartedAt >= MISSION_CONTROL_RETRY_BUDGET_MS;
					this._requestNotBefore = Date.now() + delay;
					this._recoveryNotBefore = slowRecovery ? Date.now() + heartbeatInterval : 0;
				}
			}
			throw error;
		} finally {
			if (this._currentCheckIn === current) {
				this._currentCheckIn = undefined;
			}
			if (generation === this._generation && this._options && !this._store.isDisposed) {
				const recovering = this._environment !== undefined && (!this._server.value || this._server.value.isClosed);
				const heartbeatDelay = Math.max(1000, this._nextHeartbeatAt - Date.now(), this._heartbeatNotBefore - Date.now());
				const tokenDelay = this._tokenExpiresAt === undefined ? heartbeatDelay : Math.max(1000, this._tokenExpiresAt - Date.now() - 30_000);
				const refreshingPolicy = this._options.live && this._appliedPolicyRefresh !== this._policyRefresh;
				this._heartbeat.value = disposableLongTimeout(() => {
					this._heartbeat.clear();
					this._checkIn().catch(this._host.onError);
				}, Math.max(this._requestNotBefore - Date.now(), this._recoveryNotBefore - Date.now(), refreshingPolicy ? this._retryDelay : this._requiresBootstrap ? Math.max(this._retryDelay, heartbeatDelay) : recovering ? this._retryDelay : Math.min(heartbeatDelay, tokenDelay)));
			}
		}
	}

	/** Returns false when no remote work completed, so a no-op cannot reset recovery budgets. */
	private async _doCheckIn(): Promise<boolean> {
		const options = this._options;
		const generation = this._generation;
		const policyRefresh = this._policyRefresh;
		if (!options) {
			return false;
		}
		const waiting = this._environment && Date.now() < Math.max(this._heartbeatNotBefore, this._nextHeartbeatAt);
		const recovering = this._environment && (!this._server.value || this._server.value.isClosed);
		const refreshToken = !this._requiresBootstrap && this._environment && (recovering || (this._tokenExpiresAt !== undefined && Date.now() >= this._tokenExpiresAt - 30_000));
		if (waiting && !refreshToken && this._appliedPolicyRefresh === policyRefresh) {
			return false;
		}
		// Policy gates relay recovery and credential refreshes too, not only registration and heartbeats.
		const remoteControl = options.live ? await this._enforcePolicy(options) : undefined;
		if (generation !== this._generation || this._options !== options || this._store.isDisposed) {
			return false;
		}
		const policy = JSON.stringify(remoteControl ?? null);
		// A changed policy must reach Mission Control through registration before the relay reconnects.
		const policyChanged = !!options.live && this._environment !== undefined && policy !== this._policy;
		if (refreshToken && this._environment && !policyChanged) {
			const reply = await this._request(`cmc_internal/api/agents/environments/${encodeURIComponent(this._environment.id)}/token`, {}, options);
			if (generation !== this._generation || this._options !== options || this._store.isDisposed) {
				return false;
			}
			if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
				throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid token bootstrap');
			}
			const token = reply as { url?: unknown; wps_endpoint?: unknown; expires_at?: unknown };
			const cached = this._environment.webpubsub;
			const bootstrap = parseEnvironment({
				...this._environment,
				webpubsub: { ...reply, url: token.wps_endpoint ?? token.url, session_events_formats: cached.session_events_formats },
			}).webpubsub;
			if (bootstrap.url !== cached.url || bootstrap.subprotocol !== cached.subprotocol || bootstrap.hub !== cached.hub
				|| JSON.stringify(Object.entries(bootstrap.groups).sort()) !== JSON.stringify(Object.entries(cached.groups).sort())) {
				this._requiresBootstrap = true;
				throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control token refresh changed the environment bootstrap');
			}
			if (typeof token.expires_at !== 'string' || !Number.isFinite(Date.parse(token.expires_at)) || Date.parse(token.expires_at) <= Date.now()) {
				throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid token expiry');
			}
			this._tokenExpiresAt = Date.parse(token.expires_at);
			this._environment = { ...this._environment, webpubsub: bootstrap };
			if ((waiting || recovering) && this._appliedPolicyRefresh === policyRefresh) {
				if (recovering) {
					await this._connectRelay(options, generation);
				}
				return true;
			}
		}
		const capabilities = { ahp_version: PROTOCOL_VERSION, features: [], current_sessions: await this._boundedRegistrationWork(this._host.getSessionCount?.() ?? Promise.resolve(0), 'session count') };
		if (generation !== this._generation || this._options !== options || this._store.isDisposed) {
			return false;
		}
		const register = !this._environment || policyChanged;
		if (waiting && !register) {
			this._appliedPolicyRefresh = policyRefresh;
			if (recovering) {
				await this._connectRelay(options, generation);
			}
			return !!recovering;
		}
		const path = !register && this._environment
			? `cmc_internal/api/agents/environments/${encodeURIComponent(this._environment.id)}/heartbeat`
			: 'cmc_internal/api/agents/environments/register';
		const body = !register
			? this._createHeartbeat(options.live && (!this._server.value || this._server.value.isClosed) ? 'offline' : 'online', capabilities)
			: await this._createRegistration(capabilities, remoteControl);
		if (generation !== this._generation || this._options !== options || this._store.isDisposed) {
			return false;
		}
		const reply = await this._request(path, body, options);
		if (generation !== this._generation || this._options !== options || this._store.isDisposed) {
			return false;
		}
		const response = parseEnvironment(reply);
		if (response.user_id !== this._canonicalOwner || (this._environment && (response.id !== this._environment.id || response.owner_id !== this._environment.owner_id))) {
			throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control environment owner changed');
		}
		parseLane(response.webpubsub.groups.control, response.user_id, response.id);
		if (!response.webpubsub.groups.control.endsWith('.control')) {
			throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid control lane');
		}
		this._environment = response;
		if (options.live && this._host.createMirror && (!this._mirror.value || this._mirrorEnvironment !== response.id)) {
			if (!response.webpubsub.groups.ingest_ack) {
				throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned no durable ingest acknowledgement lane');
			}
			const group = parseLane(response.webpubsub.groups.ingest_ack, response.user_id, response.id);
			if (group.scope !== 'env' || group.lane !== 'ingest-ack') {
				throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid ingest acknowledgement lane');
			}
			this._mirrorAttachment.clear();
			this._mirrorSource.clear();
			this._mirror.clear();
			const created = this._host.createMirror(response.id);
			this._mirror.value = created.mirror;
			this._mirrorSource.value = created.source;
			this._mirrorEnvironment = response.id;
		}
		this._requiresBootstrap = false;
		if (response.webpubsub.expires_at !== undefined) {
			const expiry = Date.parse(response.webpubsub.expires_at);
			if (!Number.isFinite(expiry) || expiry <= Date.now()) {
				throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned an invalid token expiry');
			}
			this._tokenExpiresAt = expiry;
		}
		this._policy = policy;
		this._appliedPolicyRefresh = policyRefresh;
		await this._connectRelay(options, generation);
		return true;
	}

	private async _connectRelay(options: IMissionControlOptions, generation: number): Promise<void> {
		const response = this._environment;
		if (!response || generation !== this._generation || this._store.isDisposed) {
			return;
		}
		if (!this._signingKeys || Date.now() - this._signingKeysFetchedAt >= 5 * 60_000) {
			const jwks = await this._request('cmc_internal/api/agents/environments/.well-known/jwks.json', undefined, options);
			if (generation !== this._generation || this._store.isDisposed) {
				return;
			}
			const keys = (jwks as { keys?: IMissionControlSigningKey[] } | null)?.keys;
			if (!Array.isArray(keys) || keys.length === 0 || keys.length > 64) {
				throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control returned no usable signing keys');
			}
			if (this._verifier) {
				this._verifier.updateKeys(keys);
			} else {
				this._verifier = new MissionControlControlVerifier(response.id, response.user_id, keys);
			}
			this._signingKeys = keys;
			this._signingKeysFetchedAt = Date.now();
		}
		if (this._server.value?.isClosed) {
			this._handler.clear();
			this._server.clear();
		}
		if (this._server.value) {
			this._server.value.setSessionEventsFormats(response.webpubsub.session_events_formats);
			return;
		}
		const sealing = this._sealing.value;
		const verifier = this._verifier;
		if (!verifier) {
			throw new CategorizedConnectionError('AgentHostUnavailable', 'Mission Control signing keys are unavailable');
		}
		const identityApiBase = this._identityApiBase;
		if (sealing && !identityApiBase) {
			throw new CategorizedConnectionError('AgentHostUnavailable', 'Mission Control identity authority is unavailable');
		}
		const server = new MissionControlProtocolServer(
			response.webpubsub, response.user_id, response.id,
			verifier,
			this._host.socketFactory,
			error => this._host.onError(error),
			sealing && identityApiBase ? () => new MissionControlAuthentication(
				sealing, response.user_id, identityApiBase, this._host.fetch, options.requireConnectionBinding === true,
				() => identityApiBase === this._getIdentityApiBase() && generation === this._generation,
			) : undefined,
			sealing?.rootMeta,
			this._mirror.value,
			this._host.createAhpLogger,
			event => {
				if (this._server.value === server) {
					this._host.onPublishDiagnostic?.(event);
				}
			},
		);
		this._server.value = server;
		const connectionWatch = StopWatch.create(false);
		let relayReady = false;
		this._handler.value = combinedDisposable(this._host.attach(server, this._initialRoots ?? [], () => this._roots, () => this._options?.projects ?? this._roots, options.defaultDirectory), server.onClose(() => {
			if (generation === this._generation && !this._store.isDisposed && this._server.value === server && this._options) {
				if (relayReady) {
					const close = server.closeInfo;
					emitConnectionDiagnostic<IMissionControlRelayDiagnostic>(this._host.onDiagnostic, {
						operationId: '', phase: 'relayDisconnected', timestamp: Date.now(), outcome: 'info', durationMs: connectionWatch.elapsed(),
						error: close?.error ? getConnectionDiagnosticError(close.error) : undefined,
						relay: close ? { reason: close.reason, closeCode: close.closeCode, activeClients: close.activeClients, attempts: close.attempts } : undefined,
					});
				}
				this._heartbeat.value = disposableLongTimeout(() => {
					this._checkIn().catch(this._host.onError);
				}, Math.max(this._retryDelay, this._requestNotBefore - Date.now(), this._recoveryNotBefore - Date.now()));
			}
		}), server.onDidRecover(recovery => {
			if (this._server.value === server) {
				emitConnectionDiagnostic<IMissionControlRelayDiagnostic>(this._host.onDiagnostic, {
					operationId: '', phase: 'relayRecovery', timestamp: Date.now(), outcome: 'succeeded', durationMs: recovery.durationMs,
					relay: { reason: recovery.reason, closeCode: recovery.closeCode, activeClients: recovery.activeClients, attempts: recovery.attempts, interruptedClients: recovery.interruptedClients },
				});
			}
		}));
		await traceConnectionOperation(this._host.onDiagnostic, 'relay', () => server.connect());
		connectionWatch.reset();
		relayReady = true;
		if (generation !== this._generation) {
			if (this._server.value === server) {
				this._handler.clear();
				this._server.clear();
			}
			return;
		}
		if (this._mirror.value) {
			const attachment = this._mirror.value.attach(event => {
				try {
					return server.publishMirrorEvent(event);
				} catch (error) {
					server.dispose();
					throw error;
				}
			});
			const onClose = server.onClose(() => attachment.dispose());
			this._mirrorAttachment.value = combinedDisposable(attachment, onClose);
		}
		if (options.live && Date.now() >= this._heartbeatNotBefore) {
			const reply = await this._request(`cmc_internal/api/agents/environments/${encodeURIComponent(response.id)}/heartbeat`, this._createHeartbeat('online'), options);
			if (generation === this._generation && this._options === options && this._server.value === server) {
				const refreshed = parseEnvironment(reply);
				if (refreshed.id !== response.id || refreshed.owner_id !== response.owner_id) {
					throw new CategorizedConnectionError('AgentHostInvalidResponse', 'Mission Control environment owner changed');
				}
				this._environment = {
					...this._environment!,
					webpubsub: { ...this._environment!.webpubsub, session_events_formats: refreshed.webpubsub.session_events_formats },
				};
				server.setSessionEventsFormats(refreshed.webpubsub.session_events_formats);
			}
		}
		if (generation === this._generation && this._options === options && !this._store.isDisposed) {
			this._host.onReady?.(response.id);
		}
	}

	private async _boundedRegistrationWork<T>(operation: Promise<T>, metadata: string): Promise<T> {
		const result = await raceTimeout(operation.then(value => ({ value })), registrationMetadataTimeout);
		if (!result) {
			// Not `timeout`: the client retries timeouts, and slow local metadata would delay setup by minutes.
			throw new CategorizedConnectionError('AgentHostUnavailable', `Mission Control registration metadata timed out (${metadata})`);
		}
		return result.value;
	}
}
