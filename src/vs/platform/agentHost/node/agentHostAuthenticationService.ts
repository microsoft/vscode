/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceTimeout, Sequencer } from '../../../base/common/async.js';
import { cancelOnDispose } from '../../../base/common/cancellation.js';
import { getExpirationTime, getRemainingTimeInSeconds, isExpired } from '../../../base/common/date.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { getComparisonKey } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import type { IReader } from '../../../base/common/observable.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { ILogService } from '../../log/common/log.js';
import type { AuthenticateParams, AuthenticateResult, IAgent, IAgentHostAuthTokenRequest } from '../common/agent.js';
import type { ModelSelection, ProtectedResourceMetadata } from '../common/state/protocol/state.js';
import { isScopedCredentialUsable, normalizeAuthenticationScopes, type IAgentHostAuthenticationScope, type IAgentHostCredentialPrincipal, type IAgentHostCredentialSource, type IAgentHostScopedCredential } from '../common/agentHostCredentials.js';
import { AhpErrorCodes, getAuthenticateTargetIdentity, isMcpServerAuthenticateTarget, JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';
import type { IAgentHostAuthenticationCache } from './agentHostAuthenticationCache.js';

export const SESSION_CREDENTIAL_PRINCIPAL_KEY = 'vscode.credentialPrincipal';

export interface IAgentHostAuthTokenChangeEvent {
	readonly resource: string;
	readonly scopes: readonly string[];
	readonly token: string | undefined;
}

export interface IAgentHostAuthCredential {
	readonly token: string;
	readonly scopes: readonly string[];
	readonly accountId?: string;
	/** The ID Token the client sent with this token, for reading identity claims the access token keeps opaque. */
	readonly idToken?: string;
	readonly expiresAt: number | undefined;
}

export const IAgentHostAuthenticationService = createDecorator<IAgentHostAuthenticationService>('agentHostAuthenticationService');
export const IAgentHostAuthenticationController = createDecorator<IAgentHostAuthenticationController>('agentHostAuthenticationController');

export interface IAgentHostAuthenticationService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeAuthToken: Event<IAgentHostAuthTokenChangeEvent>;
	/** Accepted authentication, including same-token reauthorization when the source supports it. */
	readonly onDidAuthenticate?: Event<IAgentHostAuthTokenRequest>;
	readonly onDidChangeSessionCredentials?: Event<void>;
	readonly useLocalCredentials?: boolean;
	getSharedCredential(request: IAgentHostAuthTokenRequest): IAgentHostScopedCredential | undefined;
	getAuthToken(request: IAgentHostAuthTokenRequest, source?: IAgentHostCredentialSource): string | undefined;
	/** Stable host-local comparison key, not the current wire hint or a verified identity. */
	getAuthAccountId(request: IAgentHostAuthTokenRequest): string | undefined;
	/** Reads a credential and its provenance without the legacy unscoped fallback; expired values are opt-in. */
	getAuthCredential(request: IAgentHostAuthTokenRequest, includeExpired?: boolean): IAgentHostAuthCredential | undefined;
	/** Forgets the resource's credentials and in-flight writes without signing out an external account. */
	invalidateAuthTokens(resource: string): void;
	/** Resolves once no untargeted authenticate request for the resource is in flight. The other members work without it; a caller about to act on a stored token while such a request may be in flight awaits it first. */
	whenAuthenticationSettled(resource: string): Promise<void>;
	getSessionCredentialBinding(session: string, usage?: 'execution' | 'agentMerge'): IAgentHostCredentialSource | undefined;
	getSessionCredentialSource(session: string, usage?: 'execution' | 'agentMerge'): IAgentHostCredentialSource | undefined;
	getSessionCredentialPrincipal(session: string): IAgentHostCredentialPrincipal | undefined;
	bindSessionCredentials(session: string, source: IAgentHostCredentialSource | undefined, chat?: string, usage?: 'execution' | 'agentMerge'): void;
	restoreSessionCredentialPrincipal(session: string, principal: IAgentHostCredentialPrincipal, chat?: string): void;
	restorePersistedCredentialPrincipal(session: string, principal: IAgentHostCredentialPrincipal): void;
	releaseSessionCredentials(session: string): void;
	hasSameCredentialOwner(first: string, second: string): boolean;
	holdSessionCredentialOwners(sessions: readonly string[]): IDisposable;
	moveChatCredentials(chat: string, previous: string, current: string): void;
	createLocalCredentialSource(principal: IAgentHostCredentialPrincipal, resources: readonly ProtectedResourceMetadata[]): Promise<IAgentHostCredentialSource>;
}

export interface IAgentHostAuthenticationController {
	readonly _serviceBrand: undefined;
	setHostExecutionCredentials(credentials: readonly AuthenticateParams[]): void;
	authenticate(params: AuthenticateParams, providers: Iterable<IAgent>, scope?: IAgentHostAuthenticationScope, clientId?: string): Promise<AuthenticateResult>;
	replay(provider: IAgent): Promise<void>;
	/** Stops cache admission and drains or cancels native work before the host exits. */
	shutdown(): Promise<void>;
}

interface IAccountSelectionHistory {
	readonly lastAccountId?: string;
	/** The first learned hint retains the bootstrap context established without a hint. */
	readonly unhintedAccountId?: string;
}

interface IStoredAuthToken extends IAgentHostAuthCredential, IAccountSelectionHistory {
	readonly target?: AuthenticateParams['target'];
	readonly resource: string;
	readonly clientId?: string;
	sharedCredential?: IAgentHostScopedCredential;
}

interface IAuthenticationRequest {
	readonly target?: AuthenticateParams['target'];
	readonly resource: string;
	readonly completed: DeferredPromise<void>;
}

interface ILocalCredentialsOptions {
	readonly isEnabled: () => boolean;
	readonly getResources: () => readonly ProtectedResourceMetadata[];
	readonly onDidChange: Event<void>;
}

interface IAgentHostAuthenticationCacheOptions {
	readonly storage: IAgentHostAuthenticationCache;
	readonly isEnabled: () => boolean;
	readonly getResource: () => ProtectedResourceMetadata;
	readonly onDidChange: Event<void>;
}

interface ICachedAuthToken extends IAgentHostAuthCredential {
	readonly version: 1;
	readonly resource: string;
}

interface ICacheAuthentication {
	readonly generation: number;
	readonly params: AuthenticateParams;
	readonly providers: readonly IAgent[];
	storedCredential?: IStoredAuthToken;
	revocation?: Promise<AuthenticateResult>;
}

const authenticationCacheKey = 'agentHost.authentication';

function isCachedAuthToken(value: unknown): value is ICachedAuthToken {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const candidate = value as Partial<ICachedAuthToken>;
	return candidate.version === 1 && typeof candidate.resource === 'string'
		&& typeof candidate.token === 'string' && candidate.token.length > 0
		&& Array.isArray(candidate.scopes) && candidate.scopes.every(scope => typeof scope === 'string')
		&& (candidate.expiresAt === undefined || typeof candidate.expiresAt === 'number' && Number.isFinite(candidate.expiresAt))
		&& (candidate.accountId === undefined || typeof candidate.accountId === 'string');
}

function assertOptionalNonemptyString(value: unknown, name: string): void {
	if (value !== undefined && (typeof value !== 'string' || value.length === 0)) {
		throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `${name} must be a nonempty string`);
	}
}

function isAccepted(result: PromiseSettledResult<boolean>): boolean {
	return result.status === 'fulfilled' && result.value;
}

export class AgentHostAuthenticationService extends Disposable implements IAgentHostAuthenticationService, IAgentHostAuthenticationController {

	declare readonly _serviceBrand: undefined;
	private readonly _tokens = new Map<string, IStoredAuthToken>();
	private _hostExecutionCredentials: ReadonlyMap<string, IStoredAuthToken> | undefined;
	private readonly _accountSelectionHistory = new Map<string, IAccountSelectionHistory>();
	private readonly _authenticationRequests = new Map<string, IAuthenticationRequest>();
	private readonly _sessionCredentials = new Map<string, IAgentHostCredentialSource>();
	private readonly _agentMergeCredentials = new Map<string, IAgentHostCredentialSource>();
	private readonly _resolvedSessionSources = new Map<string, IAgentHostCredentialSource>();
	private readonly _sessionPrincipals = new Map<string, IAgentHostCredentialPrincipal>();
	private readonly _credentialOwners = new Map<string, string>();
	private readonly _heldOwners = new Map<string, number>();
	private readonly _revocations = new Map<string, number>();
	private _localCredentialPolicyGeneration = 0;
	private readonly _cacheOperations = new Sequencer();
	private readonly _cacheLifetime = this._register(new DisposableStore());
	private readonly _cacheToken = cancelOnDispose(this._cacheLifetime);
	private _cacheShutdown: Promise<void> | undefined;
	private _cacheRecovery: Promise<boolean> | undefined;
	private _cacheAuthentication: ICacheAuthentication | undefined;
	private _cacheGeneration = 0;
	private _cacheNeedsClear = false;
	private readonly _onDidChangeSessionCredentials = this._register(new Emitter<void>());
	readonly onDidChangeSessionCredentials = this._onDidChangeSessionCredentials.event;
	private readonly _onDidChangeAuthToken = this._register(new Emitter<IAgentHostAuthTokenChangeEvent>());
	readonly onDidChangeAuthToken = this._onDidChangeAuthToken.event;
	private readonly _onDidAuthenticate = this._register(new Emitter<IAgentHostAuthTokenRequest>());
	/** Accepted authentication or revocation, including reauthorization of an unchanged token. */
	readonly onDidAuthenticate = this._onDidAuthenticate.event;

	constructor(
		private readonly _logService: ILogService,
		private readonly _fetch: typeof globalThis.fetch = globalThis.fetch,
		private readonly _localCredentials?: ILocalCredentialsOptions,
		private readonly _cache?: IAgentHostAuthenticationCacheOptions,
	) {
		super();
		if (_cache) {
			let configuration = JSON.stringify([_cache.isEnabled(), _cache.getResource().resource]);
			this._cacheNeedsClear = _cache.isEnabled();
			if (!_cache.isEnabled()) {
				void this._writeCache(undefined).catch(() => this._logService.error('[AgentHostAuthenticationService] Could not clear the authentication keychain cache on startup.'));
			}
			this._register(_cache.onDidChange(() => {
				const next = JSON.stringify([_cache.isEnabled(), _cache.getResource().resource]);
				if (next !== configuration) {
					configuration = next;
					const authentication = this._cacheAuthentication;
					if (authentication?.generation === this._cacheGeneration) {
						authentication.revocation = this.authenticate({ ...authentication.params, token: '' }, authentication.providers);
						void authentication.revocation.catch(() => this._logService.error('[AgentHostAuthenticationService] Could not revoke the pending cached authentication.'));
					}
					this._advanceCacheGeneration();
					if (!_cache.isEnabled() && !this._cacheNeedsClear) {
						return;
					}
					this._cacheNeedsClear = true;
					const credential = _cache.isEnabled() ? this._getCacheableCredential() : undefined;
					void this._writeCache(credential).catch(() => this._logService.error('[AgentHostAuthenticationService] Could not update the authentication keychain cache.'));
				}
			}));
		}
		if (_localCredentials) {
			let configuration = JSON.stringify([_localCredentials.isEnabled(), _localCredentials.getResources()]);
			this._register(_localCredentials.onDidChange(() => {
				const next = JSON.stringify([_localCredentials.isEnabled(), _localCredentials.getResources()]);
				if (next !== configuration) {
					configuration = next;
					this._localCredentialPolicyGeneration++;
					this._resolvedSessionSources.clear();
					this._onDidChangeSessionCredentials.fire();
				}
			}));
		}
		this._register(toDisposable(() => {
			this._tokens.clear();
			this._hostExecutionCredentials = undefined;
			this._accountSelectionHistory.clear();
			this._sessionCredentials.clear();
			this._agentMergeCredentials.clear();
			this._resolvedSessionSources.clear();
			this._sessionPrincipals.clear();
			this._credentialOwners.clear();
			this._revocations.clear();
			for (const request of this._authenticationRequests.values()) {
				request.completed.complete();
			}
			this._authenticationRequests.clear();
		}));
	}

	get authenticationCachingEnabled(): boolean {
		return this._cache?.isEnabled() === true;
	}

	/** Drains accepted cache work, then cancels any remaining helper before shutdown completes. */
	shutdown(): Promise<void> {
		return this._cacheShutdown ??= this._shutdownCache();
	}

	private async _shutdownCache(): Promise<void> {
		const drained = this._cacheOperations.queue(async () => { });
		try {
			await raceTimeout(drained, 1_000, () => {
				this._logService.warn('[AgentHostAuthenticationService] Authentication cache shutdown timed out; cancelling pending keychain work.');
				this._cacheLifetime.dispose();
			});
			await drained;
		} finally {
			this._cacheLifetime.dispose();
		}
	}

	private _throwIfCacheStopped(): void {
		if (this._cacheShutdown || this._cacheToken.isCancellationRequested) {
			throw new CancellationError();
		}
	}

	canRecoverCachedAuthentication(provider: IAgent, reader?: IReader, model?: ModelSelection): boolean {
		if (!this.authenticationCachingEnabled || !this._cache || this._cacheShutdown || this._cacheToken.isCancellationRequested) {
			return false;
		}
		const resource = this._cache.getResource().resource;
		const modelResource = provider.getAuthenticationResourceForAutomation?.(model, reader);
		if (provider.getAuthenticationResourceForAutomation && modelResource?.resource !== resource) {
			return false;
		}
		const required = provider.authenticationRequired?.read(reader);
		return required ? required.resource.resource === resource
			: (modelResource !== undefined || provider.getProtectedResources(reader).some(candidate => candidate.resource === resource && candidate.required !== false))
			&& !this._getCacheableCredential();
	}

	/** Retries only the host's unscoped credential; session-sponsored credentials never use this cache. */
	recoverCachedAuthentication(providers: Iterable<IAgent>): Promise<boolean> {
		return this._cacheRecovery ??= this._recoverCachedAuthentication(providers).finally(() => {
			this._cacheRecovery = undefined;
		});
	}

	private async _recoverCachedAuthentication(providers: Iterable<IAgent>): Promise<boolean> {
		const cache = this._cache;
		if (!cache?.isEnabled()) {
			return false;
		}
		this._throwIfCacheStopped();
		const generation = this._cacheGeneration;
		const resource = cache.getResource().resource;
		await this.whenAuthenticationSettled(resource);
		this._throwIfCacheStopped();
		if (this._getCacheableCredential()) {
			return false;
		}
		let cached: unknown;
		try {
			const raw = await this._cacheOperations.queue(() => cache.storage.get(authenticationCacheKey, this._cacheToken));
			cached = raw ? JSON.parse(raw) : undefined;
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			throw new Error('Unable to read the Agent Host authentication keychain cache.');
		}
		this._throwIfCacheStopped();
		if (!cache.isEnabled() || generation !== this._cacheGeneration || this._getCacheableCredential()) {
			return false;
		}
		if (!isCachedAuthToken(cached) || cached.resource !== resource || isExpired(cached.expiresAt)) {
			await this._writeCache(undefined, generation);
			return false;
		}
		const authentication: ICacheAuthentication = {
			generation: generation + 1,
			params: {
				resource, token: cached.token, scopes: cached.scopes, accountId: cached.accountId,
				expiresIn: getRemainingTimeInSeconds(cached.expiresAt),
			},
			providers: [...providers],
		};
		this._cacheAuthentication = authentication;
		try {
			const result = await this.authenticate(authentication.params, authentication.providers);
			this._throwIfCacheStopped();
			if (!result.authenticated) {
				await this._writeCache(undefined, generation + 1);
			}
			return result.authenticated && cache.isEnabled() && generation + 1 === this._cacheGeneration;
		} finally {
			this._cacheAuthentication = undefined;
			await authentication.revocation;
		}
	}

	private _getCacheableCredential(): IStoredAuthToken | undefined {
		const resource = this._cache?.getResource();
		return resource && this._getAuthToken({ resource: resource.resource, scopes: resource.scopes_supported }, false);
	}

	private _advanceCacheGeneration(): void {
		this._cacheGeneration++;
		const authentication = this._cacheAuthentication;
		const credential = authentication?.storedCredential;
		if (!authentication || authentication.generation === this._cacheGeneration || !credential) {
			return;
		}
		authentication.storedCredential = undefined;
		const key = this._key(credential.resource, credential.scopes, credential.target);
		if (this._tokens.get(key) === credential) {
			this._tokens.delete(key);
			this._revocations.set(key, (this._revocations.get(key) ?? 0) + 1);
			this._onDidChangeAuthToken.fire({ resource: credential.resource, scopes: credential.scopes, token: undefined });
		}
	}

	private async _writeCache(credential: IAgentHostAuthCredential | undefined, expectedGeneration?: number): Promise<void> {
		const cache = this._cache;
		if (!cache) {
			return;
		}
		this._throwIfCacheStopped();
		const generation = this._cacheGeneration;
		await this._cacheOperations.queue(async () => {
			if (this._cacheToken.isCancellationRequested) {
				throw new CancellationError();
			}
			if (expectedGeneration !== undefined && expectedGeneration !== this._cacheGeneration) {
				return;
			}
			if (credential && cache.isEnabled() && generation === this._cacheGeneration && !isExpired(credential.expiresAt)) {
				const value: ICachedAuthToken = {
					version: 1, resource: cache.getResource().resource, token: credential.token,
					scopes: credential.scopes, expiresAt: credential.expiresAt, accountId: credential.accountId,
				};
				this._cacheNeedsClear = true;
				await cache.storage.set(authenticationCacheKey, JSON.stringify(value), this._cacheToken);
			} else {
				await cache.storage.delete(authenticationCacheKey, this._cacheToken);
				this._cacheNeedsClear = false;
			}
		});
	}

	setHostExecutionCredentials(credentials: readonly AuthenticateParams[]): void {
		const resources = this._localCredentials?.getResources() ?? [];
		const stored = new Map<string, IStoredAuthToken>();
		for (const credential of credentials) {
			const metadata = resources.find(resource => resource.resource === credential.resource);
			const expiresAt = getExpirationTime(credential.expiresIn);
			if (credential.target || !metadata || !credential.token || stored.has(credential.resource)
				|| expiresAt !== undefined && (!Number.isFinite(expiresAt) || isExpired(expiresAt))) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Invalid host execution credential');
			}
			stored.set(credential.resource, {
				resource: credential.resource, token: credential.token,
				scopes: normalizeAuthenticationScopes(credential.scopes ?? metadata.scopes_supported),
				expiresAt, accountId: credential.accountId,
			});
		}
		this._hostExecutionCredentials = stored;
		this._resolvedSessionSources.clear();
		this._onDidChangeSessionCredentials.fire();
		for (const credential of stored.values()) {
			this._onDidAuthenticate.fire({ resource: credential.resource, scopes: credential.scopes });
		}
	}

	async authenticate(params: AuthenticateParams, providers: Iterable<IAgent>, scope?: IAgentHostAuthenticationScope, clientId?: string): Promise<AuthenticateResult> {
		assertOptionalNonemptyString(params.accountId, 'accountId');
		assertOptionalNonemptyString(params.idToken, 'idToken');
		const providerList = [...providers];
		if (scope) {
			const resources = [
				...providerList.flatMap(provider => provider.getProtectedResources().map(resource => resource.resource)),
				...(scope.principal ? [scope.principal.apiOrigin] : []),
			];
			if (!params.target && resources.includes(params.resource)) {
				await scope.authenticate(params, resources);
				return { authenticated: true };
			}
			const validated = await scope.validate(params);
			let authenticated = false;
			const handlers = providerList.filter(provider => provider.handleAuthenticationToken);
			const settled = await Promise.allSettled(handlers.map(provider => provider.handleAuthenticationToken?.(validated)));
			for (let index = 0; index < settled.length; index++) {
				const result = settled[index];
				if (result.status === 'fulfilled') {
					authenticated ||= result.value === true;
				} else {
					this._logService.error(result.reason, `[AgentHostAuthenticationService] Provider '${handlers[index].id}' rejected scoped resource authentication`);
				}
			}
			return { authenticated };
		}
		for (const provider of providerList) {
			provider.validateAuthentication?.(params);
		}
		const cacheAuthentication = this._cacheAuthentication?.params === params ? this._cacheAuthentication : undefined;
		let clearCache = false;
		if (!params.target && params.resource === this._cache?.getResource().resource) {
			this._advanceCacheGeneration();
			clearCache = !params.token;
		}
		const scopes = normalizeAuthenticationScopes(params.scopes);
		const key = this._key(params.resource, scopes, params.target);
		const previousRequest = this._authenticationRequests.get(key);
		const request: IAuthenticationRequest = { resource: params.resource, target: params.target, completed: new DeferredPromise<void>() };
		this._authenticationRequests.set(key, request);
		// Wake replayers only after the replacement request is visible.
		previousRequest?.completed.complete();
		let cacheClearFailed = false;
		const cacheCleared = clearCache ? this._writeCache(undefined).catch(() => {
			cacheClearFailed = true;
			this._logService.error('[AgentHostAuthenticationService] Could not clear the authentication keychain cache.');
		}) : undefined;
		try {
			const result = await this._authenticate(params, providerList, scopes, key, request, clientId, cacheAuthentication);
			await cacheCleared;
			if (cacheClearFailed) {
				throw new Error('Signed out of the Agent Host, but its OS keychain authentication cache could not be cleared.');
			}
			return result;
		} finally {
			await cacheCleared;
			if (this._authenticationRequests.get(key) === request) {
				this._authenticationRequests.delete(key);
			}
			request.completed.complete();
		}
	}

	private async _authenticate(params: AuthenticateParams, providers: Iterable<IAgent>, scopes: readonly string[], key: string, request: IAuthenticationRequest, clientId: string | undefined, cacheAuthentication: ICacheAuthentication | undefined): Promise<AuthenticateResult> {
		this._logService.trace(`[AgentHostAuthenticationService] authenticate called: resource=${params.resource}`);
		const expiresAt = getExpirationTime(params.expiresIn);
		const providerList = [...providers];
		// Multiple providers may share the same protected resource (e.g.
		// both Copilot CLI and Claude consume the Copilot-scoped OAuth credential).
		// Fan out to every matching provider in parallel; the request is
		// considered authenticated if at least one accepts. Provider
		// failures are isolated -- one provider rejecting (e.g. proxy
		// server bind failure) MUST NOT prevent another provider from
		// accepting the same token.
		const matching = providerList.filter(
			p => !params.target && p.getProtectedResources().some(r => r.resource === params.resource),
		);
		const settled = await Promise.allSettled(
			matching.map(p => p.authenticate(params.resource, params.token, params.expiresIn, params._meta)),
		);
		let authenticated = false;
		let rejected = false;
		for (let i = 0; i < settled.length; i++) {
			const result = settled[i];
			if (result.status === 'fulfilled') {
				authenticated ||= result.value;
			} else {
				rejected = true;
				this._logService.error(
					result.reason,
					`[AgentHostAuthenticationService] Provider '${matching[i].id}' authenticate threw for resource=${params.resource}`,
				);
			}
		}
		if (cacheAuthentication && cacheAuthentication.generation !== this._cacheGeneration) {
			return { authenticated: false };
		}
		const sessionResourceHandlers = providerList.filter(p => p.handleAuthenticationToken);
		const sessionResourceSettled = await Promise.allSettled(
			sessionResourceHandlers.map(p => p.handleAuthenticationToken ? p.handleAuthenticationToken(params) : Promise.resolve(false)),
		);
		for (let i = 0; i < sessionResourceSettled.length; i++) {
			const result = sessionResourceSettled[i];
			if (result.status === 'fulfilled') {
				authenticated ||= result.value;
			} else {
				rejected = true;
				this._logService.error(
					result.reason,
					`[AgentHostAuthenticationService] Provider '${sessionResourceHandlers[i].id}' handleAuthenticationToken threw for resource=${params.resource}`,
				);
			}
		}
		for (const provider of providerList) {
			provider.validateAuthentication?.(params);
		}
		if (cacheAuthentication && cacheAuthentication.generation !== this._cacheGeneration) {
			return { authenticated: false };
		}
		if (this._authenticationRequests.get(key) !== request) {
			return { authenticated };
		}
		const previous = this._tokens.get(key);
		const previousToken = previous?.token;
		if (!authenticated && !rejected) {
			authenticated = this._tokens.get(key)?.token === params.token;
		}
		if (!params.token) {
			// Revocation must never remain replayable, even when a provider rejects
			// while clearing its own live state.
			this._tokens.delete(key);
			this._revocations.set(key, (this._revocations.get(key) ?? 0) + 1);
		} else if (authenticated) {
			const selectionKey = JSON.stringify([clientId, this._key(params.resource, [], params.target)]);
			const history = this._accountSelectionHistory.get(selectionKey);
			const previousSelection = previous && previous.clientId === clientId ? previous : history;
			const lastAccountId = params.accountId ?? previousSelection?.lastAccountId;
			const unhintedAccountId = history?.unhintedAccountId
				?? (previousSelection && previousSelection.lastAccountId === undefined ? lastAccountId : undefined);
			const selection = { lastAccountId, unhintedAccountId };
			this._accountSelectionHistory.set(selectionKey, selection);
			this._tokens.set(key, {
				resource: params.resource, scopes, token: params.token, expiresAt, accountId: params.accountId, idToken: params.idToken,
				clientId, ...selection, ...(params.target ? { target: params.target } : {}),
			});
			if (cacheAuthentication) {
				cacheAuthentication.storedCredential = this._tokens.get(key);
			}
		}
		if (!params.target && this.useLocalCredentials) {
			this._resolvedSessionSources.clear();
		}
		const token = this._tokens.get(key)?.token;
		if (!params.target && (previousToken !== token || this._getAccountSelectionId(previous) !== this._getAccountSelectionId(this._tokens.get(key)))) {
			this._onDidChangeAuthToken.fire({ resource: params.resource, scopes, token });
		}
		if (authenticated || previousToken !== token) {
			this._onDidAuthenticate.fire({ resource: params.resource, scopes });
		}
		if (cacheAuthentication && cacheAuthentication.generation !== this._cacheGeneration) {
			return { authenticated: false };
		}
		const accepting = new Set([
			...matching.filter((_, index) => isAccepted(settled[index])),
			...sessionResourceHandlers.filter((_, index) => isAccepted(sessionResourceSettled[index])),
		]);
		if (accepting.size) {
			authenticated = await this._completeAuthentication(params, [...accepting]);
		}
		if (cacheAuthentication && cacheAuthentication.generation !== this._cacheGeneration) {
			return { authenticated: false };
		}
		if (authenticated && params.token && !params.target && this._cache?.isEnabled()
			&& params.resource === this._cache.getResource().resource && this._authenticationRequests.get(key) === request) {
			try {
				await this._writeCache(this._tokens.get(key), cacheAuthentication?.generation);
			} catch {
				this._logService.error('[AgentHostAuthenticationService] Could not cache authentication in the OS keychain.');
			}
		}
		return { authenticated };
	}

	/** Lets accepting providers finish setup from the stored credential and reports whether any still accepts it. */
	private async _completeAuthentication(params: AuthenticateParams, providers: readonly IAgent[]): Promise<boolean> {
		const completed = await Promise.allSettled(providers.map(provider => provider.completeAuthentication?.(params)));
		let accepted = false;
		for (let i = 0; i < completed.length; i++) {
			const result = completed[i];
			if (result.status === 'rejected') {
				this._logService.error(result.reason, `[AgentHostAuthenticationService] Provider '${providers[i].id}' failed to complete authentication`);
			} else {
				accepted = true;
			}
		}
		return accepted;
	}

	async replay(provider: IAgent): Promise<void> {
		while (true) {
			const pending = [...this._authenticationRequests.values()].filter(request =>
				provider.handleAuthenticationToken || (!request.target && provider.getProtectedResources().some(resource => resource.resource === request.resource)));
			if (pending.length === 0) {
				break;
			}
			await Promise.all(pending.map(request => request.completed.p));
		}
		const protectedResources = new Set(provider.getProtectedResources().map(resource => resource.resource));
		for (const [key, stored] of this._tokens) {
			if (this._authenticationRequests.has(key) || this._tokens.get(key) !== stored) {
				continue;
			}
			const now = Date.now();
			if (isExpired(stored.expiresAt, now)) {
				this._tokens.delete(key);
				continue;
			}
			const expiresIn = getRemainingTimeInSeconds(stored.expiresAt, now);
			const params: AuthenticateParams = {
				resource: stored.resource, scopes: stored.scopes, token: stored.token, expiresIn,
				...(stored.target ? { target: stored.target } : {}),
				...(stored.accountId !== undefined ? { accountId: stored.accountId } : {}),
				...(stored.idToken !== undefined ? { idToken: stored.idToken } : {}),
			};
			if (!stored.target && protectedResources.has(stored.resource)) {
				try {
					await provider.authenticate(stored.resource, stored.token, expiresIn);
				} catch (error) {
					this._logService.error(error, `[AgentHostAuthenticationService] Provider '${provider.id}' rejected replayed authentication for resource=${stored.resource}`);
				}
			}
			if (provider.handleAuthenticationToken) {
				try {
					await provider.handleAuthenticationToken(params);
				} catch (error) {
					this._logService.error(error, `[AgentHostAuthenticationService] Provider '${provider.id}' rejected replayed session authentication for resource=${stored.resource}`);
				}
			}
		}
	}

	getAuthToken(request: IAgentHostAuthTokenRequest, source?: IAgentHostCredentialSource): string | undefined {
		source ??= request.session ? this.getSessionCredentialSource(request.session) : undefined;
		if (source) {
			return source.getCredential(request)?.token;
		}
		return this._getAuthToken(request, false)?.token;
	}

	getAuthCredential(request: IAgentHostAuthTokenRequest, includeExpired = false): IAgentHostAuthCredential | undefined {
		const credential = this._getAuthToken(request, includeExpired);
		return credential && (request.scopes ?? []).every(scope => credential.scopes.includes(scope)) ? credential : undefined;
	}

	invalidateAuthTokens(resource: string): void {
		if (resource === this._cache?.getResource().resource && (this._cacheNeedsClear || this._cache.isEnabled())) {
			this._advanceCacheGeneration();
			void this._writeCache(undefined).catch(() => this._logService.error('[AgentHostAuthenticationService] Could not clear the authentication keychain cache.'));
		}
		for (const [key, request] of this._authenticationRequests) {
			if (!request.target && request.resource === resource) {
				this._authenticationRequests.delete(key);
				request.completed.complete();
			}
		}
		for (const [key, credential] of this._tokens) {
			if (!credential.target && credential.resource === resource) {
				this._tokens.delete(key);
				this._revocations.set(key, (this._revocations.get(key) ?? 0) + 1);
				this._onDidChangeAuthToken.fire({ resource, scopes: credential.scopes, token: undefined });
			}
		}
	}

	async whenAuthenticationSettled(resource: string): Promise<void> {
		const pendingRequests = () => [...this._authenticationRequests.values()].filter(request => !request.target && request.resource === resource);
		// A request is completed when it is replaced as well, so look again for the one that replaced it.
		for (let pending = pendingRequests(); pending.length > 0; pending = pendingRequests()) {
			await Promise.all(pending.map(request => request.completed.p));
		}
	}

	getAuthAccountId(request: IAgentHostAuthTokenRequest): string | undefined {
		const source = request.session ? this.getSessionCredentialSource(request.session) : undefined;
		if (source) {
			const credential = source.getCredential(request);
			return credential && source.principal ? JSON.stringify(['github', source.principal.userId, null]) : undefined;
		}
		return this._getAccountSelectionId(this._getAuthToken(request, false) ?? this._getAuthToken(request, true));
	}

	private _getAccountSelectionId(stored: IStoredAuthToken | undefined): string | undefined {
		if (!stored) {
			return undefined;
		}
		const accountId = stored.lastAccountId === stored.unhintedAccountId ? undefined : stored.lastAccountId;
		return stored.clientId === undefined ? accountId : JSON.stringify([
			stored.clientId, stored.resource,
			stored.target ? getAuthenticateTargetIdentity(stored.target) : null,
			accountId,
		]);
	}

	get useLocalCredentials(): boolean {
		return this._localCredentials?.isEnabled() === true;
	}

	getSessionCredentialSource(session: string, usage: 'execution' | 'agentMerge' = 'execution'): IAgentHostCredentialSource | undefined {
		const source = this.getSessionCredentialBinding(session, usage);
		if (usage === 'agentMerge' && !source) {
			return undefined;
		}
		const principal = this.getSessionCredentialPrincipal(session);
		if (!principal || source && !this.useLocalCredentials) {
			return source;
		}
		const key = usage === 'execution' ? session : `${session}\0${usage}`;
		let resolved = this._resolvedSessionSources.get(key);
		if (!resolved) {
			resolved = {
				principal,
				getCredential: request => {
					const current = (usage === 'agentMerge' ? this._agentMergeCredentials : this._sessionCredentials).get(session);
					if (this.useLocalCredentials) {
						return this._localCredentials?.getResources().some(resource => resource.resource === request.resource)
							? this.getSharedCredential(request)
							: current?.getCredential(request);
					}
					if (current) {
						return current.getCredential(request);
					}
					throw new ProtocolError(AhpErrorCodes.AuthRequired, 'An isolated session requires an authenticated sponsor');
				},
			};
			this._resolvedSessionSources.set(key, resolved);
		}
		return resolved;
	}

	getSessionCredentialPrincipal(session: string): IAgentHostCredentialPrincipal | undefined {
		return this._sessionPrincipals.get(this._credentialOwners.get(session) ?? session);
	}

	getSessionCredentialBinding(session: string, usage: 'execution' | 'agentMerge' = 'execution'): IAgentHostCredentialSource | undefined {
		return (usage === 'agentMerge' ? this._agentMergeCredentials : this._sessionCredentials).get(session);
	}

	bindSessionCredentials(session: string, source: IAgentHostCredentialSource | undefined, chat?: string, usage: 'execution' | 'agentMerge' = 'execution'): void {
		this._resolvedSessionSources.delete(usage === 'execution' ? chat ?? session : `${chat ?? session}\0${usage}`);
		if (!source && usage === 'agentMerge') {
			this._agentMergeCredentials.delete(chat ?? session);
			return;
		}
		if (!source?.principal) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Session sponsorship requires a validated GitHub owner');
		}
		this.restoreSessionCredentialPrincipal(session, source.principal);
		(usage === 'agentMerge' ? this._agentMergeCredentials : this._sessionCredentials).set(chat ?? session, source);
		this._credentialOwners.set(chat ?? session, session);
	}

	restoreSessionCredentialPrincipal(session: string, principal: IAgentHostCredentialPrincipal, chat?: string): void {
		if (!this._sessionPrincipals.has(session) && this._heldOwners.has(session)) {
			throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'The session credential owner cannot be set while chats move into or out of the session');
		}
		this.restorePersistedCredentialPrincipal(session, principal);
		if (chat !== undefined) {
			this._credentialOwners.set(chat, session);
		}
	}

	/**
	 * Restores a principal that was already persisted for the session. Unlike binding a new one it isn't blocked while the
	 * session is held by a move: a principal it reveals is caught by the move's re-check of the credential owners before it transfers anything.
	 */
	restorePersistedCredentialPrincipal(session: string, principal: IAgentHostCredentialPrincipal): void {
		const previous = this._sessionPrincipals.get(session);
		if (previous && (previous.apiOrigin !== principal.apiOrigin || previous.userId !== principal.userId)) {
			throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'The session credential owner cannot change');
		}
		this._sessionPrincipals.set(session, principal);
	}

	/**
	 * Whether two sessions have the same credential owner: both unsponsored, or both sponsored by the same principal.
	 * A session with only an agent-merge binding counts as sponsored (conservative: it is never combined with another owner).
	 */
	hasSameCredentialOwner(first: string, second: string): boolean {
		const a = this._sessionPrincipals.get(first);
		const b = this._sessionPrincipals.get(second);
		return a === b || (!!a && !!b && a.apiOrigin === b.apiOrigin && a.userId === b.userId);
	}

	/**
	 * Keeps unsponsored sessions unsponsored while a move validated their credential owners: setting a principal on a
	 * held session is refused until the returned handle is disposed. A session that already has one is unaffected.
	 */
	holdSessionCredentialOwners(sessions: readonly string[]): IDisposable {
		for (const session of sessions) {
			this._heldOwners.set(session, (this._heldOwners.get(session) ?? 0) + 1);
		}
		return toDisposable(() => {
			for (const session of sessions) {
				const count = (this._heldOwners.get(session) ?? 1) - 1;
				if (count > 0) {
					this._heldOwners.set(session, count);
				} else {
					this._heldOwners.delete(session);
				}
			}
		});
	}

	/**
	 * Makes a chat's credential binding follow the chat to its new owner, so releasing the previous owner no longer
	 * drops it. Moves between different credential owners are refused before they happen; a new session (a promotion)
	 * takes the chat's principal. Should one happen anyway, it fails closed: the chat's sponsored bindings are removed
	 * and it resolves under its new owner, never to the ambient token.
	 */
	moveChatCredentials(chat: string, previous: string, current: string): void {
		// A chat whose context hasn't been created yet has no recorded owner: it belongs to the previous one.
		if ((this._credentialOwners.get(chat) ?? previous) !== previous) {
			return;
		}
		this._resolvedSessionSources.delete(chat);
		this._resolvedSessionSources.delete(`${chat}\0agentMerge`);
		const principal = this._sessionPrincipals.get(previous);
		if (principal && !this.hasSameCredentialOwner(previous, current)) {
			if (this._sessionPrincipals.has(current)) {
				this._logService.error(`[AgentHostAuthenticationService] Chat ${chat} moved between sessions with different credential owners; its credentials were removed`);
				this._sessionCredentials.delete(chat);
				this._agentMergeCredentials.delete(chat);
			} else {
				this._sessionPrincipals.set(current, principal);
			}
		}
		this._credentialOwners.set(chat, current);
	}

	releaseSessionCredentials(session: string): void {
		for (const [resource, owner] of this._credentialOwners) {
			if (owner === session) {
				this._resolvedSessionSources.delete(resource);
				this._resolvedSessionSources.delete(`${resource}\0agentMerge`);
				this._sessionCredentials.delete(resource);
				this._agentMergeCredentials.delete(resource);
				this._credentialOwners.delete(resource);
			}
		}
		this._sessionPrincipals.delete(session);
		this._resolvedSessionSources.delete(session);
		this._resolvedSessionSources.delete(`${session}\0agentMerge`);
	}

	async createLocalCredentialSource(principal: IAgentHostCredentialPrincipal, resources: readonly ProtectedResourceMetadata[]): Promise<IAgentHostCredentialSource> {
		const { resolveMissionControlIdentity } = await import('./missionControl/missionControlAuthentication.js');
		const captured = new Map<string, IAgentHostScopedCredential>();
		for (const resource of resources) {
			const sameOrigin = new URL(resource.resource).origin === new URL(principal.apiOrigin).origin;
			if (resource.required === false && !sameOrigin) {
				continue;
			}
			if (this.useLocalCredentials && this._localCredentials?.getResources().some(candidate => candidate.resource === resource.resource)) {
				const credential = this.getSharedCredential({ resource: resource.resource, scopes: resource.scopes_supported });
				if (credential) {
					captured.set(resource.resource, credential);
				} else if (resource.required !== false) {
					throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Local authentication is required', { resources: [resource] });
				}
				continue;
			}
			if (!sameOrigin) {
				throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'Local credential origin does not match the isolated session owner');
			}
			const request = { resource: resource.resource, scopes: resource.scopes_supported };
			const stored = this._getAuthToken(request, false)
				?? [...this._tokens.values()].find(candidate => !candidate.target && candidate.resource === resource.resource && !isExpired(candidate.expiresAt));
			if (!stored) {
				if (resource.required !== false) {
					throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Local session continuation requires authentication', { resources: [resource] });
				}
				continue;
			}
			const validated = await resolveMissionControlIdentity(this._fetch, principal.apiOrigin, stored.token);
			if (validated.owner !== principal.userId || this._tokens.get(this._key(stored.resource, stored.scopes)) !== stored) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Local session credential changed or does not match its owner');
			}
			const expiresAt = stored.expiresAt === undefined ? validated.expiresAt
				: validated.expiresAt === undefined ? stored.expiresAt : Math.min(stored.expiresAt, validated.expiresAt);
			const key = this._key(stored.resource, stored.scopes);
			const revocation = this._revocations.get(key) ?? 0;
			captured.set(resource.resource, {
				resource: resource.resource, token: stored.token, expiresAt, revision: 0, scopes: stored.scopes,
				isUsable: () => (this._revocations.get(key) ?? 0) === revocation && !this._store.isDisposed,
			});
		}
		return {
			principal,
			getCredential: request => {
				const credential = captured.get(request.resource);
				if (!credential || !isScopedCredentialUsable(credential)
					|| (this._tokens.get(this._key(credential.resource, credential.scopes ?? []))?.token !== credential.token
						&& this.getSharedCredential({ resource: credential.resource, scopes: credential.scopes }) !== credential)) {
					return undefined;
				}
				return credential;
			},
		};
	}

	getSharedCredential(request: IAgentHostAuthTokenRequest): IAgentHostScopedCredential | undefined {
		const resource = this._localCredentials?.getResources().find(resource => resource.resource === request.resource);
		if (!this.useLocalCredentials || !resource) {
			return undefined;
		}
		const scopes = request.scopes ?? resource.scopes_supported ?? [];
		const hostCredentials = this._hostExecutionCredentials;
		const stored = hostCredentials === undefined
			? this._getAuthToken({ ...request, scopes }, false)
			: hostCredentials.get(request.resource);
		if (!stored || isExpired(stored.expiresAt) || hostCredentials !== undefined && !scopes.every(scope => stored.scopes.includes(scope))) {
			return undefined;
		}
		const generation = this._localCredentialPolicyGeneration;
		if (!stored.sharedCredential || stored.sharedCredential.revision !== generation) {
			const key = this._key(stored.resource, stored.scopes);
			const revocation = this._revocations.get(key) ?? 0;
			stored.sharedCredential = {
				resource: stored.resource, token: stored.token, scopes: stored.scopes, expiresAt: stored.expiresAt, revision: generation,
				isUsable: () => !this._store.isDisposed && this.useLocalCredentials
					&& generation === this._localCredentialPolicyGeneration
					&& this._hostExecutionCredentials === hostCredentials
					&& (hostCredentials !== undefined || (this._revocations.get(key) ?? 0) === revocation),
			};
		}
		return stored.sharedCredential;
	}

	private _getAuthToken(request: IAgentHostAuthTokenRequest, includeExpired: boolean): IStoredAuthToken | undefined {
		const scopes = normalizeAuthenticationScopes(request.scopes);
		const exact = this._tokens.get(this._key(request.resource, scopes));
		if (exact && (includeExpired || !isExpired(exact.expiresAt))) {
			return exact;
		}
		if (scopes.length === 0) {
			return undefined;
		}

		const requested = new Set(scopes);
		let best: IStoredAuthToken | undefined;
		for (const candidate of this._tokens.values()) {
			if (candidate.target || candidate.resource !== request.resource || candidate.scopes.length === 0 || (!includeExpired && isExpired(candidate.expiresAt))) {
				continue;
			}
			if (!this._containsAll(candidate.scopes, requested)) {
				continue;
			}
			if (!best || candidate.scopes.length < best.scopes.length) {
				best = candidate;
			}
		}
		if (best) {
			return best;
		}

		// Compatibility for clients that resolved the right token before scopes
		// were forwarded through the authenticate command.
		const unscoped = this._tokens.get(this._key(request.resource, []));
		return unscoped && (includeExpired || !isExpired(unscoped.expiresAt)) ? unscoped : undefined;
	}

	private _containsAll(scopes: readonly string[], requested: ReadonlySet<string>): boolean {
		for (const scope of requested) {
			if (!scopes.includes(scope)) {
				return false;
			}
		}
		return true;
	}

	private _key(resource: string, scopes: readonly string[], target?: AuthenticateParams['target']): string {
		if (!target) {
			return `${resource}\x00${scopes.join('\x00')}`;
		}
		return isMcpServerAuthenticateTarget(target)
			? JSON.stringify([resource, scopes, target.kind, getComparisonKey(URI.parse(target.session)), target.customizationId])
			: JSON.stringify([resource, scopes, ...getAuthenticateTargetIdentity(target)]);
	}

}
