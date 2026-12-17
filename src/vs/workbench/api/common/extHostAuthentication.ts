/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import * as nls from '../../../nls.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { MainContext, MainThreadAuthenticationShape, ExtHostAuthenticationShape } from './extHost.protocol.js';
import { Proxied } from '../../services/extensions/common/proxyIdentifier.js';
import { Disposable, ProgressLocation } from './extHostTypes.js';
import { IExtensionDescription, ExtensionIdentifier } from '../../../platform/extensions/common/extensions.js';
import { getAuthenticationSessionRequestKey, IAuthenticationGetSessionsOptions, IAuthenticationProviderSessionOptions, INTERNAL_AUTH_PROVIDER_PREFIX } from '../../services/authentication/common/authentication.js';
import { createDecorator } from '../../../platform/instantiation/common/instantiation.js';
import { IExtHostRpcService } from './extHostRpcService.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { AuthorizationErrorType, fetchDynamicRegistration, getClaimsFromJWT, IAuthorizationJWTClaims, IAuthorizationProtectedResourceMetadata, IAuthorizationServerMetadata, IAuthorizationTokenResponse, isAuthorizationErrorResponse, isAuthorizationTokenResponse } from '../../../base/common/oauth.js';
import { IExtHostWindow } from './extHostWindow.js';
import { IExtHostInitDataService } from './extHostInitDataService.js';
import { ILogger, ILoggerService, ILogService } from '../../../platform/log/common/log.js';
import { autorun, derivedOpts, IObservable, ISettableObservable, observableValue } from '../../../base/common/observable.js';
import { stringHash } from '../../../base/common/hash.js';
import { DisposableStore, IDisposable } from '../../../base/common/lifecycle.js';
import { IExtHostUrlsService } from './extHostUrls.js';
import { encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { equals as arraysEqual } from '../../../base/common/arrays.js';
import { isDefined } from '../../../base/common/types.js';
import { IExtHostProgress } from './extHostProgress.js';
import { NotificationTelemetryId } from '../../../platform/notification/common/notificationTelemetry.js';
import { IProgressStep } from '../../../platform/progress/common/progress.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { disposableTimeout, raceCancellationError, SequencerByKey } from '../../../base/common/async.js';
import { getXaaAuthProviderId, XaaifyAuthProvider } from './extHostXaaAuthProvider.js';
import { ExtensionLock, IExtHostExtensionLocks } from './extHostExtensionLock.js';

export interface IExtHostAuthentication extends ExtHostAuthentication { }
export const IExtHostAuthentication = createDecorator<IExtHostAuthentication>('IExtHostAuthentication');

interface ProviderWithMetadata {
	label: string;
	provider: vscode.AuthenticationProvider;
	disposable?: vscode.Disposable;
	options: vscode.AuthenticationProviderOptions;
}

/**
 * The account icon is a {@link vscode.Uri} that does not survive being sent over the RPC boundary,
 * so it needs to be revived when an account is received from the main thread.
 */
export function reviveAccountIcon<T extends { readonly icon?: vscode.Uri | UriComponents }>(account: T): T & { readonly icon?: vscode.Uri } {
	return { ...account, icon: URI.revive(account.icon) };
}

function getInteractiveOptionsForRequestKey(options: boolean | vscode.AuthenticationGetSessionPresentationOptions | undefined) {
	return typeof options === 'object'
		? { detail: options.detail, learnMore: options.learnMore?.toString() }
		: options;
}

export class ExtHostAuthentication implements ExtHostAuthenticationShape {

	declare _serviceBrand: undefined;

	protected readonly _dynamicAuthProviderCtor = DynamicAuthProvider;
	protected readonly _xaaAuthProviderCtor = XaaifyAuthProvider(DynamicAuthProvider);

	private _proxy: Proxied<MainThreadAuthenticationShape>;
	private _authenticationProviders: Map<string, ProviderWithMetadata> = new Map<string, ProviderWithMetadata>();
	private _providerOperations = new SequencerByKey<string>();

	private _onDidChangeSessions = new Emitter<vscode.AuthenticationSessionsChangeEvent & { extensionIdFilter?: string[] }>();
	private _getSessionTaskSingler = new TaskSingler<vscode.AuthenticationSession | undefined>();

	private _onDidDynamicAuthProviderTokensChange = new Emitter<{ authProviderId: string; clientId: string; tokens: IAuthorizationToken[] }>();

	constructor(
		@IExtHostRpcService extHostRpc: IExtHostRpcService,
		@IExtHostInitDataService private readonly _initData: IExtHostInitDataService,
		@IExtHostWindow private readonly _extHostWindow: IExtHostWindow,
		@IExtHostUrlsService private readonly _extHostUrls: IExtHostUrlsService,
		@IExtHostProgress private readonly _extHostProgress: IExtHostProgress,
		@ILoggerService private readonly _extHostLoggerService: ILoggerService,
		@ILogService private readonly _logService: ILogService,
		@IExtHostExtensionLocks private readonly _extensionLocks: IExtHostExtensionLocks,
	) {
		this._proxy = extHostRpc.getProxy(MainContext.MainThreadAuthentication);
	}

	/**
	 * This sets up an event that will fire when the auth sessions change with a built-in filter for the extensionId
	 * if a session change only affects a specific extension.
	 * @param extensionId The extension that is interested in the event.
	 * @returns An event with a built-in filter for the extensionId
	 */
	getExtensionScopedSessionsEvent(extensionId: string): Event<vscode.AuthenticationSessionsChangeEvent> {
		const normalizedExtensionId = extensionId.toLowerCase();
		return Event.chain(this._onDidChangeSessions.event, ($) => $
			.filter(e => !e.extensionIdFilter || e.extensionIdFilter.includes(normalizedExtensionId))
			.map(e => ({ provider: e.provider }))
		);
	}

	async getSession(requestingExtension: IExtensionDescription, providerId: string, scopesOrRequest: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest, options: vscode.AuthenticationGetSessionOptions & ({ createIfNone: true } | { forceNewSession: true } | { forceNewSession: vscode.AuthenticationForceNewSessionOptions })): Promise<vscode.AuthenticationSession>;
	async getSession(requestingExtension: IExtensionDescription, providerId: string, scopesOrRequest: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest, options: vscode.AuthenticationGetSessionOptions & { forceNewSession: true }): Promise<vscode.AuthenticationSession>;
	async getSession(requestingExtension: IExtensionDescription, providerId: string, scopesOrRequest: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest, options: vscode.AuthenticationGetSessionOptions & { forceNewSession: vscode.AuthenticationForceNewSessionOptions }): Promise<vscode.AuthenticationSession>;
	async getSession(requestingExtension: IExtensionDescription, providerId: string, scopesOrRequest: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest, options: vscode.AuthenticationGetSessionOptions): Promise<vscode.AuthenticationSession | undefined>;
	async getSession(requestingExtension: IExtensionDescription, providerId: string, scopesOrRequest: readonly string[] | vscode.AuthenticationWwwAuthenticateRequest, options: vscode.AuthenticationGetSessionOptions = {}): Promise<vscode.AuthenticationSession | undefined> {
		const extensionId = ExtensionIdentifier.toKey(requestingExtension.identifier);
		const singlerKey = JSON.stringify([extensionId, providerId, getAuthenticationSessionRequestKey(scopesOrRequest, {
			...options,
			account: options.account && { id: options.account.id, label: options.account.label },
			authorizationServer: URI.revive(options.authorizationServer),
			createIfNone: getInteractiveOptionsForRequestKey(options.createIfNone),
			forceNewSession: getInteractiveOptionsForRequestKey(options.forceNewSession)
		})]);

		return await this._getSessionTaskSingler.getOrCreate(singlerKey, async () => {
			await this._proxy.$ensureProvider(providerId);
			const extensionName = requestingExtension.displayName || requestingExtension.name;
			const session = await this._proxy.$getSession(providerId, scopesOrRequest, extensionId, extensionName, options);
			return session && {
				...session,
				account: reviveAccountIcon(session.account),
				authorizationServer: URI.revive(session.authorizationServer)
			};
		});
	}

	async getAccounts(providerId: string) {
		await this._proxy.$ensureProvider(providerId);
		const accounts = await this._proxy.$getAccounts(providerId);
		return accounts.map(account => reviveAccountIcon(account));
	}

	registerAuthenticationProvider(id: string, label: string, provider: vscode.AuthenticationProvider, options?: vscode.AuthenticationProviderOptions): vscode.Disposable {
		const disposables = new DisposableStore();
		// Capture changes before queueing, but forward them only after the main thread acknowledges registration.
		const bufferedSessionChanges = Event.buffer<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>(
			listener => provider.onDidChangeSessions(listener), 'authentication provider registration', false, [], disposables);
		const providerData: ProviderWithMetadata = { label, provider, disposable: disposables, options: options ?? { supportsMultipleAccounts: false } };
		// register
		void this._providerOperations.queue(id, async () => {
			// This use to be synchronous, but that wasn't an accurate representation because the main thread
			// may have unregistered the provider in the meantime. I don't see how this could really be done
			// synchronously, so we just say first one wins.
			if (this._authenticationProviders.get(id)) {
				disposables.dispose();
				this._logService.error(`An authentication provider with id '${id}' is already registered. The existing provider will not be replaced.`);
				return;
			}
			this._authenticationProviders.set(id, providerData);
			try {
				await this._proxy.$registerAuthenticationProvider({
					id,
					label,
					supportsMultipleAccounts: options?.supportsMultipleAccounts ?? false,
					supportedAuthorizationServers: options?.supportedAuthorizationServers,
					supportsChallenges: options?.supportsChallenges
				});
				disposables.add(bufferedSessionChanges(e => this._proxy.$sendDidChangeSessions(id, e)));
			} catch (error) {
				disposables.dispose();
				this._authenticationProviders.delete(id);
				this._logService.error(`Failed to register authentication provider '${id}'.`, error);
			}
		});

		// unregister
		return new Disposable(() => {
			void this._providerOperations.queue(id, async () => {
				if (this._authenticationProviders.get(id) === providerData) {
					disposables.dispose();
					this._authenticationProviders.delete(id);
					await this._proxy.$unregisterAuthenticationProvider(id);
				}
			});
		});
	}

	$createSession(providerId: string, scopes: string[], options: vscode.AuthenticationProviderSessionOptions): Promise<vscode.AuthenticationSession> {
		return this._providerOperations.queue(providerId, async () => {
			const providerData = this._authenticationProviders.get(providerId);
			if (providerData) {
				options.authorizationServer = URI.revive(options.authorizationServer);
				if (options.account) {
					options.account = reviveAccountIcon(options.account);
				}
				return await providerData.provider.createSession(scopes, options);
			}

			throw new Error(`Unable to find authentication provider with handle: ${providerId}`);
		});
	}

	$removeSession(providerId: string, sessionId: string): Promise<void> {
		return this._providerOperations.queue(providerId, async () => {
			const providerData = this._authenticationProviders.get(providerId);
			if (providerData) {
				return await providerData.provider.removeSession(sessionId);
			}

			throw new Error(`Unable to find authentication provider with handle: ${providerId}`);
		});
	}

	$getSessions(providerId: string, scopes: ReadonlyArray<string> | undefined, options: IAuthenticationGetSessionsOptions): Promise<ReadonlyArray<vscode.AuthenticationSession>> {
		return this._providerOperations.queue(providerId, async () => {
			const providerData = this._authenticationProviders.get(providerId);
			if (providerData) {
				options.authorizationServer = URI.revive(options.authorizationServer);
				if (options.account) {
					options.account = reviveAccountIcon(options.account);
				}
				return await providerData.provider.getSessions(scopes, options);
			}

			throw new Error(`Unable to find authentication provider with handle: ${providerId}`);
		});
	}

	$getSessionsFromChallenges(providerId: string, constraint: vscode.AuthenticationConstraint, options: vscode.AuthenticationProviderSessionOptions): Promise<ReadonlyArray<vscode.AuthenticationSession>> {
		return this._providerOperations.queue(providerId, async () => {
			const providerData = this._authenticationProviders.get(providerId);
			if (providerData) {
				const provider = providerData.provider;
				// Check if provider supports challenges
				if (typeof provider.getSessionsFromChallenges === 'function') {
					options.authorizationServer = URI.revive(options.authorizationServer);
					if (options.account) {
						options.account = reviveAccountIcon(options.account);
					}
					return await provider.getSessionsFromChallenges(constraint, options);
				}
				throw new Error(`Authentication provider with handle: ${providerId} does not support getSessionsFromChallenges`);
			}

			throw new Error(`Unable to find authentication provider with handle: ${providerId}`);
		});
	}

	$createSessionFromChallenges(providerId: string, constraint: vscode.AuthenticationConstraint, options: vscode.AuthenticationProviderSessionOptions): Promise<vscode.AuthenticationSession> {
		return this._providerOperations.queue(providerId, async () => {
			const providerData = this._authenticationProviders.get(providerId);
			if (providerData) {
				const provider = providerData.provider;
				// Check if provider supports challenges
				if (typeof provider.createSessionFromChallenges === 'function') {
					options.authorizationServer = URI.revive(options.authorizationServer);
					if (options.account) {
						options.account = reviveAccountIcon(options.account);
					}
					return await provider.createSessionFromChallenges(constraint, options);
				}
				throw new Error(`Authentication provider with handle: ${providerId} does not support createSessionFromChallenges`);
			}

			throw new Error(`Unable to find authentication provider with handle: ${providerId}`);
		});
	}

	$onDidChangeAuthenticationSessions(id: string, label: string, extensionIdFilter?: string[]) {
		// Don't fire events for the internal auth providers
		if (!id.startsWith(INTERNAL_AUTH_PROVIDER_PREFIX)) {
			this._onDidChangeSessions.fire({ provider: { id, label }, extensionIdFilter });
		}
		return Promise.resolve();
	}

	$onDidUnregisterAuthenticationProvider(id: string): Promise<void> {
		return this._providerOperations.queue(id, async () => {
			const providerData = this._authenticationProviders.get(id);
			if (providerData) {
				providerData.disposable?.dispose();
				this._authenticationProviders.delete(id);
			}
		});
	}

	async $registerDynamicAuthProvider(
		authorizationServerComponents: UriComponents,
		serverMetadata: IAuthorizationServerMetadata,
		resourceMetadata: IAuthorizationProtectedResourceMetadata | undefined,
		clientId: string | undefined,
		clientSecret: string | undefined,
		initialTokens: IAuthorizationToken[] | undefined,
		providerId?: string
	): Promise<string> {
		if (!clientId) {
			const authorizationServer = URI.revive(authorizationServerComponents);
			if (serverMetadata.registration_endpoint) {
				try {
					const registration = await fetchDynamicRegistration(serverMetadata, this._initData.environment.appName, resourceMetadata?.scopes_supported);
					clientId = registration.client_id;
					clientSecret = registration.client_secret;
				} catch (err) {
					this._logService.warn(`Dynamic registration failed for ${authorizationServer.toString()}: ${err.message}. Prompting user for client ID and client secret...`);
				}
			}
			// Still no client id so dynamic client registration was either not supported or failed
			if (!clientId) {
				this._logService.info(`Prompting user for client registration details for ${authorizationServer.toString()}`);
				const clientDetails = await this._proxy.$promptForClientRegistration(authorizationServer.toString());
				if (!clientDetails) {
					throw new Error('User did not provide client details');
				}
				clientId = clientDetails.clientId;
				clientSecret = clientDetails.clientSecret;
				this._logService.info(`User provided client registration for ${authorizationServer.toString()}`);
				if (clientSecret) {
					this._logService.trace(`User provided client secret for ${authorizationServer.toString()}`);
				} else {
					this._logService.trace(`User did not provide client secret for ${authorizationServer.toString()}`);
				}
			}
		}
		const provider = new this._dynamicAuthProviderCtor(
			this._extHostWindow,
			this._extHostUrls,
			this._initData,
			this._extHostProgress,
			this._extHostLoggerService,
			this._extensionLocks,
			this._proxy,
			URI.revive(authorizationServerComponents),
			serverMetadata,
			resourceMetadata,
			clientId,
			clientSecret,
			this._onDidDynamicAuthProviderTokensChange,
			initialTokens || [],
			providerId
		);

		// Use the sequencer to ensure dynamic provider registration is serialized
		await this._providerOperations.queue(provider.id, async () => {
			this._authenticationProviders.set(
				provider.id,
				{
					label: provider.label,
					provider,
					disposable: Disposable.from(
						provider,
						provider.onDidChangeSessions(e => this._proxy.$sendDidChangeSessions(provider.id, e)),
						provider.onDidChangeClientId(() => this._proxy.$sendDidChangeDynamicProviderInfo({
							providerId: provider.id,
							clientId: provider.clientId,
							clientSecret: provider.clientSecret
						}))
					),
					options: { supportsMultipleAccounts: true }
				}
			);

			await this._proxy.$registerDynamicAuthenticationProvider({
				id: provider.id,
				label: provider.label,
				supportsMultipleAccounts: true,
				authorizationServer: authorizationServerComponents,
				resourceServer: resourceMetadata ? URI.parse(resourceMetadata.resource) : undefined,
				clientId: provider.clientId,
				clientSecret: provider.clientSecret
			});
		});




		return provider.id;
	}

	async $registerXaaAuthProvider(
		issuerComponents: UriComponents,
		serverMetadata: IAuthorizationServerMetadata,
		clientId: string | undefined,
		clientSecret: string | undefined,
		initialTokens: IAuthorizationToken[] | undefined
	): Promise<string> {
		const issuer = URI.revive(issuerComponents);
		// XAA does not use Dynamic Client Registration — the IdP must already trust the requesting
		// app for the target audience(s). Always require an admin-provisioned client_id (and
		// typically client_secret).
		if (!clientId) {
			this._logService.info(`Prompting user for client registration details for XAA issuer ${issuer.toString()}`);
			const clientDetails = await this._proxy.$promptForClientRegistration(issuer.toString());
			if (!clientDetails) {
				throw new Error('User did not provide client details');
			}
			clientId = clientDetails.clientId;
			clientSecret = clientDetails.clientSecret;
		}
		const provider = new this._xaaAuthProviderCtor(
			this._extHostWindow,
			this._extHostUrls,
			this._initData,
			this._extHostProgress,
			this._extHostLoggerService,
			this._extensionLocks,
			this._proxy,
			issuer,
			serverMetadata,
			/* resourceMetadata */ undefined,
			clientId,
			clientSecret,
			this._onDidDynamicAuthProviderTokensChange,
			initialTokens || [],
			getXaaAuthProviderId(issuer)
		);

		await this._providerOperations.queue(provider.id, async () => {
			this._authenticationProviders.set(
				provider.id,
				{
					label: provider.label,
					provider,
					disposable: Disposable.from(
						provider,
						provider.onDidChangeSessions(e => this._proxy.$sendDidChangeSessions(provider.id, e)),
						provider.onDidChangeClientId(() => this._proxy.$sendDidChangeDynamicProviderInfo({
							providerId: provider.id,
							clientId: provider.clientId,
							clientSecret: provider.clientSecret
						}))
					),
					options: { supportsMultipleAccounts: true }
				}
			);

			await this._proxy.$registerDynamicAuthenticationProvider({
				id: provider.id,
				label: provider.label,
				supportsMultipleAccounts: true,
				authorizationServer: issuerComponents,
				resourceServer: undefined,
				clientId: provider.clientId,
				clientSecret: provider.clientSecret
			});
		});

		return provider.id;
	}

	async $onDidChangeDynamicAuthProviderTokens(authProviderId: string, clientId: string, tokens: IAuthorizationToken[]): Promise<void> {
		this._onDidDynamicAuthProviderTokensChange.fire({ authProviderId, clientId, tokens });
	}
}

class TaskSingler<T> {
	private _inFlightPromises = new Map<string, Promise<T>>();
	getOrCreate(key: string, promiseFactory: () => Promise<T>) {
		const inFlight = this._inFlightPromises.get(key);
		if (inFlight) {
			return inFlight;
		}

		const promise = promiseFactory().finally(() => this._inFlightPromises.delete(key));
		this._inFlightPromises.set(key, promise);

		return promise;
	}
}

// Mirrors `MICROSOFT_AUTH_HOSTNAMES` and the `is_microsoft_authorization_server` / `is_microsoft_auth_endpoint_aware`
// matching in github/copilot-agent-runtime `src/runtime/src/auth_base/microsoft.rs`; keep them in sync.
const MICROSOFT_AUTH_HOSTS = [
	'login.microsoftonline.com',
	'login.microsoftonline.de',
	'login.microsoftonline.us',
	'login.partner.microsoftonline.cn',
	'login.microsoft.com',
	'login.windows.net',
	'sts.windows.net',
];

function isMicrosoftAuthUrl(url: string | undefined): boolean {
	if (!url) {
		return false;
	}
	let hostname: string;
	try {
		hostname = new URL(url).hostname;
	} catch {
		return false;
	}
	return MICROSOFT_AUTH_HOSTS.some(host => hostname === host || hostname.endsWith(`.${host}`));
}

const DYNAMIC_AUTH_PROVIDER_LOCK_PREFIX = 'vscode.dynamicAuthProvider/';

/**
 * How long a window waits for the answer to a refresh request. The window holds the lock of
 * the provider meanwhile, so every other window that needs the lock waits as well.
 */
const REFRESH_REQUEST_TIMEOUT = 30 * 1000;

/**
 * How long to wait after a refresh that failed before the same token is refreshed again.
 */
const REFRESH_RETRY_DELAY = 30 * 1000;

/**
 * The authorization server refuses to refresh a token, and it will refuse again: it does not
 * accept the refresh token, or it does not know the client id.
 */
class RefreshRejectedError extends Error {
	constructor(readonly error: AuthorizationErrorType.InvalidGrant | AuthorizationErrorType.InvalidClient, message: string) {
		super(message);
	}
}

export class DynamicAuthProvider implements vscode.AuthenticationProvider {
	/**
	 * The stored tokens and the lock of this provider are named after this id, so it never changes.
	 */
	readonly id: string;
	readonly label: string;

	private _onDidChangeSessions = new Emitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>();
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private readonly _onDidChangeClientId = new Emitter<void>();
	readonly onDidChangeClientId = this._onDidChangeClientId.event;

	private readonly _tokenStore: TokenStore;

	/**
	 * The tokens of this provider are one secret that every window reads and writes. Whoever
	 * changes it holds this lock meanwhile, so that no two windows change it at the same time.
	 */
	private readonly _lock: ExtensionLock;

	protected readonly _createFlows: Array<{
		label: string;
		handler: (scopes: string[], progress: vscode.Progress<{ message: string }>, token: vscode.CancellationToken) => Promise<IAuthorizationTokenResponse>;
	}>;

	protected readonly _logger: ILogger;
	protected readonly _isMicrosoftAuth: boolean;
	private readonly _disposable: DisposableStore;

	constructor(
		@IExtHostWindow protected readonly _extHostWindow: IExtHostWindow,
		@IExtHostUrlsService protected readonly _extHostUrls: IExtHostUrlsService,
		@IExtHostInitDataService protected readonly _initData: IExtHostInitDataService,
		@IExtHostProgress private readonly _extHostProgress: IExtHostProgress,
		@ILoggerService loggerService: ILoggerService,
		@IExtHostExtensionLocks extensionLocks: IExtHostExtensionLocks,
		protected readonly _proxy: Proxied<MainThreadAuthenticationShape>,
		readonly authorizationServer: URI,
		protected readonly _serverMetadata: IAuthorizationServerMetadata,
		protected readonly _resourceMetadata: IAuthorizationProtectedResourceMetadata | undefined,
		protected _clientId: string,
		protected _clientSecret: string | undefined,
		onDidDynamicAuthProviderTokensChange: Emitter<{ authProviderId: string; clientId: string; tokens: IAuthorizationToken[] }>,
		initialTokens: IAuthorizationToken[],
		providerId?: string,
		private readonly _fetch: typeof fetch = fetch,
	) {
		const stringifiedServer = authorizationServer.toString(true);
		// The default provider ID combines the authorization server and the resource, if provided.
		this.id = providerId ?? (_resourceMetadata?.resource
			? stringifiedServer + ' ' + _resourceMetadata?.resource
			: stringifiedServer);
		// Auth Provider label is just the resource name if provided, otherwise the authority of the authorization server.
		this.label = _resourceMetadata?.resource_name ?? this.authorizationServer.authority;
		// Metadata is untrusted, so the token endpoint must also be Microsoft to earn Microsoft-specific treatment.
		this._isMicrosoftAuth = (isMicrosoftAuthUrl(stringifiedServer) || isMicrosoftAuthUrl(_serverMetadata.authorization_endpoint))
			&& isMicrosoftAuthUrl(_serverMetadata.token_endpoint);

		this._logger = loggerService.createLogger(this.id, { name: `Auth: ${this.label}` });
		this._disposable = new DisposableStore();
		this._disposable.add(this._onDidChangeSessions);
		this._disposable.add(this._onDidChangeClientId);
		this._tokenStore = this._disposable.add(new TokenStore(this.id, _proxy, initialTokens, this._logger));
		this._disposable.add(onDidDynamicAuthProviderTokensChange.event(e => {
			if (e.authProviderId === this.id && e.clientId === _clientId) {
				this._tokenStore.acceptStoredTokens(e.tokens);
			}
		}));
		// This provider is not an extension, but it needs what the lock of an extension does: one
		// holder at a time across all windows. No extension can have this identifier.
		this._lock = extensionLocks.createLock(new ExtensionIdentifier(`${DYNAMIC_AUTH_PROVIDER_LOCK_PREFIX}${this.id}`));
		this._disposable.add(this._tokenStore.onDidChangeSessions(e => this._onDidChangeSessions.fire(e)));
		// Will be extended later to support other flows
		this._createFlows = [];
		if (_serverMetadata.authorization_endpoint) {
			this._createFlows.push({
				label: nls.localize('url handler', "URL Handler"),
				handler: (scopes, progress, token) => this._createWithUrlHandler(scopes, progress, token)
			});
		}
	}

	get clientId(): string {
		return this._clientId;
	}

	get clientSecret(): string | undefined {
		return this._clientSecret;
	}

	/**
	 * The RFC 8707 resource indicator to send in requests. Omitted for Microsoft auth.
	 */
	protected get _resourceIndicator(): string | undefined {
		return this._isMicrosoftAuth ? undefined : this._resourceMetadata?.resource;
	}

	/**
	 * The scopes to send to the server, adding `offline_access` when the server advertises it.
	 * Empty scopes are left empty so servers can still apply their default scopes.
	 */
	protected _getRequestScopes(scopes: readonly string[]): string[] {
		if (scopes.length && this._serverMetadata.scopes_supported?.includes('offline_access') && !scopes.includes('offline_access')) {
			return [...scopes, 'offline_access'];
		}
		return [...scopes];
	}

	async getSessions(scopes: readonly string[] | undefined, options: IAuthenticationProviderSessionOptions): Promise<vscode.AuthenticationSession[]> {
		this._logger.info(`Getting sessions for scopes: ${scopes?.join(' ') ?? 'all'}`);
		if (!scopes) {
			return this._tokenStore.sessions;
		}
		// The oauth spec says tthat order doesn't matter so we sort the scopes for easy comparison
		// https://datatracker.ietf.org/doc/html/rfc6749#section-3.3
		// TODO@TylerLeonhardt: Do this for all scope handling in the auth APIs
		const sortedScopes = [...scopes].sort();
		const scopeStr = scopes.join(' ');
		if (this._getSessionsToRefresh(sortedScopes).length) {
			const isClientInvalid = await this._lock.withLock(token => this._refreshExpiringSessions(sortedScopes, scopeStr, token));
			if (isClientInvalid) {
				// Not while the lock is held: getting a new client id can mean asking the user, and
				// every other window would wait for the answer.
				await this._recoverFromInvalidClient(options.silent !== true);
			}
		}
		// A token that has expired and could not be refreshed stays stored for a later refresh, but it is of no use now
		const now = Date.now();
		const sessions = this._getSessionsWithScopes(sortedScopes).filter(session => {
			const token = this._tokenStore.getToken(session);
			return !token || !isTokenExpired(token, now);
		});
		this._logger.info(`Found ${sessions.length} sessions for scopes: ${scopeStr}`);
		return sessions;
	}

	private _getSessionsWithScopes(sortedScopes: readonly string[]): vscode.AuthenticationSession[] {
		return this._tokenStore.sessions.filter(session => arraysEqual([...session.scopes].sort(), sortedScopes));
	}

	/**
	 * @returns The sessions with the given scopes whose token it is time to refresh, each with that token.
	 */
	private _getSessionsToRefresh(sortedScopes: readonly string[]): { readonly session: vscode.AuthenticationSession; readonly token: IAuthorizationToken }[] {
		const now = Date.now();
		const expiring: { readonly session: vscode.AuthenticationSession; readonly token: IAuthorizationToken }[] = [];
		for (const session of this._getSessionsWithScopes(sortedScopes)) {
			const token = this._tokenStore.getToken(session);
			if (token && isRefreshDue(token, now)) {
				expiring.push({ session, token });
			}
		}
		return expiring;
	}

	/**
	 * Runs while this window holds the lock of this provider.
	 *
	 * A session ends when it has no refresh token, or when the server rejects the refresh for good.
	 * After any other failure, for example when the server cannot be reached, the token stays stored
	 * and is refreshed again later.
	 *
	 * @param lockToken Is cancelled when this window loses the lock, or when its extension host shuts down.
	 * @returns Whether a session could not be refreshed because the server does not know the client id.
	 * @throws A {@link CancellationError} when this window lost the lock before all sessions were refreshed.
	 */
	private async _refreshExpiringSessions(sortedScopes: readonly string[], scopeStr: string, lockToken: vscode.CancellationToken): Promise<boolean> {
		// Another window may have refreshed the tokens while this one waited for the lock. Many servers
		// let a refresh token work only once, so this window must not use the one it knew before it waited.
		await this._tokenStore.reload(this._clientId);

		const added: IAuthorizationToken[] = [];
		const removed: IAuthorizationToken[] = [];
		const failed: IAuthorizationToken[] = [];
		let isClientInvalid = false;
		let isLockLost = false;
		for (const { session, token } of this._getSessionsToRefresh(sortedScopes)) {
			if (lockToken.isCancellationRequested) {
				// Another window may hold the lock now and use the same refresh token
				isLockLost = true;
				break;
			}
			this._logger.info(`Token for session ${session.id} is about to expire, refreshing...`);
			if (!token.refresh_token) {
				// No refresh token available, cannot refresh
				this._logger.warn(`No refresh token available for scopes ${session.scopes.join(' ')}. Throwing away token.`);
				removed.push(token);
				continue;
			}
			try {
				added.push(await this._refreshToken(token.refresh_token, session.scopes, scopeStr));
				removed.push(token);
			} catch (err) {
				this._logger.error(`Failed to refresh token: ${err}`);
				if (err instanceof RefreshRejectedError) {
					isClientInvalid ||= err.error === AuthorizationErrorType.InvalidClient;
					removed.push(token);
				} else {
					// The refresh token may still work. Every window reads when the refresh failed, and waits before the next one.
					failed.push({ ...token, refresh_failed_at: Date.now() });
				}
			}
		}
		// The lock is only given up once the new tokens are stored: the next window to hold it reads them first.
		// The new tokens are also stored when this window lost the lock during the last request. If the
		// refresh token works only once, they are the only ones that work.
		// A failure is only recorded while this window holds the lock. Without the lock, another window
		// may change the stored tokens at the same moment, and a failure is not worth overwriting its change.
		await this._tokenStore.update(this._clientId, { added, removed, changed: lockToken.isCancellationRequested ? [] : failed });
		if (isLockLost) {
			throw new CancellationError();
		}
		return isClientInvalid;
	}

	/**
	 * @returns The token that the server gives for the refresh token, for the requested scopes.
	 */
	private async _refreshToken(refreshToken: string, scopes: readonly string[], scopeStr: string): Promise<IAuthorizationToken> {
		const newToken = await this.exchangeRefreshTokenForToken(refreshToken, scopes);
		// TODO@TylerLeonhardt: When the core scope handling doesn't care about order, this check should be
		// updated to not care about order
		if (newToken.scope !== scopeStr) {
			this._logger.warn(`Token scopes '${newToken.scope}' do not match requested scopes '${scopeStr}'. Overwriting token with what was requested...`);
			newToken.scope = scopeStr;
		}
		this._logger.info(`Successfully created a new token for scopes ${scopes.join(' ')}.`);
		return newToken;
	}

	private async _recoverFromInvalidClient(allowClientRegistration: boolean): Promise<void> {
		if (!allowClientRegistration) {
			this._logger.warn(`Client ID (${this._clientId}) was invalid while silently refreshing the token.`);
			return;
		}
		this._logger.warn(`Client ID (${this._clientId}) was invalid, generating a new one.`);
		try {
			await this._registerNewClient();
		} catch (err) {
			this._logger.error(`Failed to generate a new client ID: ${err}`);
		}
	}

	async createSession(scopes: string[], _options: vscode.AuthenticationProviderSessionOptions): Promise<vscode.AuthenticationSession> {
		this._logger.info(`Creating session for scopes: ${scopes.join(' ')}`);
		let token: IAuthorizationTokenResponse | undefined;
		for (let i = 0; i < this._createFlows.length; i++) {
			const { handler } = this._createFlows[i];
			try {
				token = await this._extHostProgress.withProgressFromSource(
					{ label: this.label, id: this.id },
					{
						location: ProgressLocation.Notification,
						title: nls.localize('authenticatingTo', "Authenticating to '{0}'", this.label),
						cancellable: true
					},
					(progress, token) => handler(scopes, progress, token),
					NotificationTelemetryId.AuthenticationSignIn);
				if (token) {
					break;
				}
			} catch (err) {
				const nextMode = this._createFlows[i + 1]?.label;
				if (!nextMode) {
					throw err;
				}
				const message = isCancellationError(err)
					? nls.localize('userCanceledContinue', "Having trouble authenticating to '{0}'? Would you like to try a different way? ({1})", this.label, nextMode)
					: nls.localize('continueWith', "You have not yet finished authenticating to '{0}'. Would you like to try a different way? ({1})", this.label, nextMode);

				const result = await this._proxy.$showContinueNotification(message);
				if (!result) {
					throw new CancellationError();
				}
				this._logger.error(`Failed to create token via flow '${nextMode}': ${err}`);
			}
		}
		if (!token) {
			throw new Error('Failed to create authentication token');
		}
		if (token.scope !== scopes.join(' ')) {
			this._logger.warn(`Token scopes '${token.scope}' do not match requested scopes '${scopes.join(' ')}'. Overwriting token with what was requested...`);
			token.scope = scopes.join(' ');
		}

		// Store session for later retrieval
		const newToken: IAuthorizationToken = { ...token, created_at: Date.now() };
		await this._lock.withLock(async () => {
			await this._tokenStore.reload(this._clientId);
			// A session that expired and could not be refreshed is still stored. This sign-in takes its place.
			const now = Date.now();
			const replaced = this._getSessionsOfSameAccountAndScopes(this._tokenStore.getSession(newToken))
				.map(session => this._tokenStore.getToken(session))
				.filter(isDefined)
				.filter(token => isTokenExpired(token, now));
			await this._tokenStore.update(this._clientId, { added: [newToken], removed: replaced });
		});
		const session = this._tokenStore.sessions.find(t => t.accessToken === token.access_token)!;
		this._logger.info(`Created ${token.refresh_token ? 'refreshable' : 'non-refreshable'} session for scopes: ${token.scope}${token.expires_in ? ` that expires in ${token.expires_in} seconds` : ''}`);
		return session;
	}

	async removeSession(sessionId: string): Promise<void> {
		this._logger.info(`Removing session with id: ${sessionId}`);
		const session = this._tokenStore.sessions.find(session => session.id === sessionId);
		if (!session) {
			this._logger.error(`Session with id ${sessionId} not found`);
			return;
		}
		const removedCount = await this._lock.withLock(async () => {
			await this._tokenStore.reload(this._clientId);
			const tokens = this._getStoredSessions(session).map(session => this._tokenStore.getToken(session)).filter(isDefined);
			await this._tokenStore.update(this._clientId, { added: [], removed: tokens });
			return tokens.length;
		});
		if (!removedCount) {
			this._logger.error(`Failed to retrieve token for removed session: ${session.id}`);
			return;
		}
		this._logger.info(`Removed token for session: ${session.id} with scopes: ${session.scopes.join(' ')}`);
	}

	/**
	 * @returns What the token store has for a session this window knew before it read the stored
	 * tokens again. Another window may have refreshed the session meanwhile. It then has another
	 * token, and with that another id: it is the session of the same account with the same scopes.
	 */
	private _getStoredSessions(session: vscode.AuthenticationSession): vscode.AuthenticationSession[] {
		const sessions = this._tokenStore.sessions;
		const sameSession = sessions.filter(stored => stored.id === session.id);
		if (sameSession.length) {
			return sameSession;
		}
		return this._getSessionsOfSameAccountAndScopes(session);
	}

	private _getSessionsOfSameAccountAndScopes(session: vscode.AuthenticationSession): vscode.AuthenticationSession[] {
		const sortedScopes = [...session.scopes].sort();
		return this._tokenStore.sessions.filter(stored => stored.account.id === session.account.id && arraysEqual([...stored.scopes].sort(), sortedScopes));
	}

	dispose(): void {
		this._disposable.dispose();
	}

	private async _createWithUrlHandler(scopes: string[], progress: vscode.Progress<IProgressStep>, token: vscode.CancellationToken): Promise<IAuthorizationTokenResponse> {
		if (!this._serverMetadata.authorization_endpoint) {
			throw new Error('Authorization Endpoint required');
		}
		if (!this._serverMetadata.token_endpoint) {
			throw new Error('Token endpoint not available in server metadata');
		}

		// Generate PKCE code verifier (random string) and code challenge (SHA-256 hash of verifier)
		const codeVerifier = this.generateRandomString(64);
		const codeChallenge = await this.generateCodeChallenge(codeVerifier);

		// Generate a random state value to prevent CSRF
		const nonce = this.generateRandomString(32);
		const callbackUri = URI.parse(`${this._initData.environment.appUriScheme}://dynamicauthprovider/${this.authorizationServer.authority}/authorize?nonce=${nonce}`);
		let state: URI;
		try {
			state = await this._extHostUrls.createAppUri(callbackUri);
		} catch (error) {
			throw new Error(`Failed to create external URI: ${error}`);
		}

		// Prepare the authorization request URL
		const authorizationUrl = new URL(this._serverMetadata.authorization_endpoint);
		authorizationUrl.searchParams.append('client_id', this._clientId);
		authorizationUrl.searchParams.append('response_type', 'code');
		authorizationUrl.searchParams.append('state', state.toString());
		authorizationUrl.searchParams.append('code_challenge', codeChallenge);
		authorizationUrl.searchParams.append('code_challenge_method', 'S256');
		const scopeString = scopes.join(' ');
		const requestScopeString = this._getRequestScopes(scopes).join(' ');
		if (requestScopeString) {
			// If non-empty scopes are provided, include scope parameter in the request
			authorizationUrl.searchParams.append('scope', requestScopeString);
		}
		const resource = this._resourceIndicator;
		if (resource) {
			// If a resource is specified, include it in the request
			authorizationUrl.searchParams.append('resource', resource);
		}

		// Use a redirect URI that matches what was registered during dynamic registration
		const redirectUri = 'https://vscode.dev/redirect';
		authorizationUrl.searchParams.append('redirect_uri', redirectUri);

		const promise = this.waitForAuthorizationCode(callbackUri);

		// Open the browser for user authorization
		this._logger.info(`Opening authorization URL for scopes: ${scopeString}`);
		this._logger.trace(`Authorization URL: ${authorizationUrl.toString()}`);
		const opened = await this._extHostWindow.openUri(authorizationUrl.toString(), {});
		if (!opened) {
			throw new CancellationError();
		}
		progress.report({
			message: nls.localize('completeAuth', "Complete the authentication in the browser window that has opened."),
		});

		// Wait for the authorization code via a redirect
		let code: string | undefined;
		try {
			const response = await raceCancellationError(promise, token);
			code = response.code;
		} catch (err) {
			if (isCancellationError(err)) {
				this._logger.info('Authorization code request was cancelled by the user.');
				throw err;
			}
			this._logger.error(`Failed to receive authorization code: ${err}`);
			throw new Error(`Failed to receive authorization code: ${err}`);
		}
		this._logger.info(`Authorization code received for scopes: ${scopeString}`);

		// Exchange the authorization code for tokens
		const tokenResponse = await this.exchangeCodeForToken(code, codeVerifier, redirectUri);
		return tokenResponse;
	}

	protected generateRandomString(length: number): string {
		const array = new Uint8Array(length);
		crypto.getRandomValues(array);
		return Array.from(array)
			.map(b => b.toString(16).padStart(2, '0'))
			.join('')
			.substring(0, length);
	}

	protected async generateCodeChallenge(codeVerifier: string): Promise<string> {
		const encoder = new TextEncoder();
		const data = encoder.encode(codeVerifier);
		const digest = await crypto.subtle.digest('SHA-256', data);

		// Base64url encode the digest
		return encodeBase64(VSBuffer.wrap(new Uint8Array(digest)), false, false)
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '');
	}

	private async waitForAuthorizationCode(expectedState: URI): Promise<{ code: string }> {
		const result = await this._proxy.$waitForUriHandler(expectedState);
		// Extract the code parameter directly from the query string. NOTE, URLSearchParams does not work here because
		// it will decode the query string and we need to keep it encoded.
		const codeMatch = /[?&]code=([^&]+)/.exec(result.query || '');
		if (!codeMatch || codeMatch.length < 2) {
			// No code parameter found in the query string
			throw new Error('Authentication failed: No authorization code received');
		}
		return { code: codeMatch[1] };
	}

	protected async exchangeCodeForToken(code: string, codeVerifier: string, redirectUri: string): Promise<IAuthorizationTokenResponse> {
		if (!this._serverMetadata.token_endpoint) {
			throw new Error('Token endpoint not available in server metadata');
		}

		const tokenRequest = new URLSearchParams();
		tokenRequest.append('client_id', this._clientId);
		tokenRequest.append('grant_type', 'authorization_code');
		tokenRequest.append('code', code);
		tokenRequest.append('redirect_uri', redirectUri);
		tokenRequest.append('code_verifier', codeVerifier);

		// Add resource indicator if available (RFC 8707)
		const resource = this._resourceIndicator;
		if (resource) {
			tokenRequest.append('resource', resource);
		}

		// Add client secret if available
		if (this._clientSecret) {
			tokenRequest.append('client_secret', this._clientSecret);
		}

		this._logger.info('Exchanging authorization code for token...');
		this._logger.trace(`Url: ${this._serverMetadata.token_endpoint}`);
		this._logger.trace(`Token request body: ${tokenRequest.toString()}`);
		let response: Response;
		try {
			response = await this._fetch(this._serverMetadata.token_endpoint, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					'Accept': 'application/json'
				},
				body: tokenRequest.toString()
			});
		} catch (err) {
			this._logger.error(`Failed to exchange authorization code for token: ${err}`);
			throw new Error(`Failed to exchange authorization code for token: ${err}`);
		}

		if (!response.ok) {
			const text = await response.text();
			throw new Error(`Token exchange failed: ${response.status} ${response.statusText} - ${text}`);
		}

		const result = await response.json();
		if (isAuthorizationTokenResponse(result)) {
			this._logger.info(`Successfully exchanged authorization code for token.`);
			return result;
		} else if (isAuthorizationErrorResponse(result) && result.error === AuthorizationErrorType.InvalidClient) {
			this._logger.warn(`Client ID (${this._clientId}) was invalid, generated a new one.`);
			await this._registerNewClient();
			throw new Error(`Client ID was invalid, generated a new one. Please try again.`);
		}
		throw new Error(`Invalid authorization token response: ${JSON.stringify(result)}`);
	}

	/**
	 * @throws A {@link RefreshRejectedError} when the server does not accept the refresh token, or does not know the client id.
	 * @throws An error when the server does not answer within {@link REFRESH_REQUEST_TIMEOUT}.
	 */
	protected async exchangeRefreshTokenForToken(refreshToken: string, scopes: readonly string[]): Promise<IAuthorizationToken> {
		if (!this._serverMetadata.token_endpoint) {
			throw new Error('Token endpoint not available in server metadata');
		}

		const tokenRequest = new URLSearchParams();
		tokenRequest.append('client_id', this._clientId);
		tokenRequest.append('grant_type', 'refresh_token');
		tokenRequest.append('refresh_token', refreshToken);

		if (this._isMicrosoftAuth) {
			const requestScopeString = this._getRequestScopes(scopes).join(' ');
			if (requestScopeString) {
				tokenRequest.append('scope', requestScopeString);
			}
		}

		// Add resource indicator if available (RFC 8707)
		const resource = this._resourceIndicator;
		if (resource) {
			tokenRequest.append('resource', resource);
		}

		// Add client secret if available
		if (this._clientSecret) {
			tokenRequest.append('client_secret', this._clientSecret);
		}

		const result = await this._fetchJson(this._serverMetadata.token_endpoint, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				'Accept': 'application/json'
			},
			body: tokenRequest.toString()
		}, REFRESH_REQUEST_TIMEOUT);
		if (isAuthorizationTokenResponse(result)) {
			return {
				...result,
				// A server that lets a refresh token work many times may answer without one.
				// The refresh token that was sent is then still the one to use.
				refresh_token: result.refresh_token ?? refreshToken,
				created_at: Date.now(),
			};
		} else if (isAuthorizationErrorResponse(result) && (result.error === AuthorizationErrorType.InvalidGrant || result.error === AuthorizationErrorType.InvalidClient)) {
			throw new RefreshRejectedError(result.error, `The authorization server rejected the refresh for client ID (${this._clientId}): ${JSON.stringify(result)}`);
		}
		throw new Error(`Invalid authorization token response: ${JSON.stringify(result)}`);
	}

	/**
	 * @returns The JSON body of the response.
	 * @throws An error when the response is not complete after `timeout` milliseconds.
	 */
	private async _fetchJson(url: string, init: RequestInit, timeout: number): Promise<unknown> {
		const disposables = new DisposableStore();
		const timeoutSource = disposables.add(new CancellationTokenSource());
		disposableTimeout(() => timeoutSource.cancel(), timeout, disposables);
		try {
			const response = await this._fetch(url, { ...init, signal: CancellationToken.toAbortSignal(timeoutSource.token, disposables) });
			return await response.json();
		} catch (error) {
			if (timeoutSource.token.isCancellationRequested) {
				throw new Error(`No answer from ${url} within ${timeout / 1000} seconds`);
			}
			throw error;
		} finally {
			disposables.dispose();
		}
	}

	/**
	 * Gets a new client id for this provider. The tokens of a provider are stored per client id,
	 * so the tokens that this window has are stored again for the new client id.
	 */
	protected async _registerNewClient(): Promise<void> {
		await this._generateNewClientId();
		await this._lock.withLock(() => this._tokenStore.update(this._clientId, { added: this._tokenStore.tokens, removed: [] }));
	}

	protected async _generateNewClientId(): Promise<void> {
		try {
			const registration = await fetchDynamicRegistration(this._serverMetadata, this._initData.environment.appName, this._resourceMetadata?.scopes_supported);
			this._clientId = registration.client_id;
			this._clientSecret = registration.client_secret;
			this._onDidChangeClientId.fire();
		} catch (err) {
			// When DCR fails, try to prompt the user for a client ID and client secret
			this._logger.info(`Dynamic registration failed for ${this.authorizationServer.toString()}: ${err}. Prompting user for client ID and client secret.`);

			try {
				const clientDetails = await this._proxy.$promptForClientRegistration(this.authorizationServer.toString());
				if (!clientDetails) {
					throw new Error('User did not provide client details');
				}
				this._clientId = clientDetails.clientId;
				this._clientSecret = clientDetails.clientSecret;
				this._logger.info(`User provided client ID for ${this.authorizationServer.toString()}`);
				if (clientDetails.clientSecret) {
					this._logger.info(`User provided client secret for ${this.authorizationServer.toString()}`);
				} else {
					this._logger.info(`User did not provide client secret for ${this.authorizationServer.toString()} (optional)`);
				}

				this._onDidChangeClientId.fire();
			} catch (promptErr) {
				this._logger.error(`Failed to fetch new client ID and user did not provide one: ${err}`);
				throw new Error(`Failed to fetch new client ID and user did not provide one: ${err}`);
			}
		}
	}
}

export type IAuthorizationToken = IAuthorizationTokenResponse & {
	/**
	 * The time when the token was created, in milliseconds since the epoch.
	 */
	created_at: number;
	/**
	 * The time when the last refresh of this token failed, in milliseconds since the epoch. It is
	 * set when the failure says nothing about the refresh token, so the refresh is tried again later.
	 */
	refresh_failed_at?: number;
};

/**
 * @returns Whether the token has expired, or expires within the next five minutes.
 */
function isTokenExpiring(token: IAuthorizationToken, now: number): boolean {
	return !!token.expires_in && now > token.created_at + token.expires_in * 1000 - (5 * 60 * 1000);
}

function isTokenExpired(token: IAuthorizationToken, now: number): boolean {
	return !!token.expires_in && now >= token.created_at + token.expires_in * 1000;
}

/**
 * @returns Whether it is time to refresh the token: it has expired or is about to, and the last
 * refresh that failed, if any, is at least {@link REFRESH_RETRY_DELAY} ago.
 */
function isRefreshDue(token: IAuthorizationToken, now: number): boolean {
	if (!isTokenExpiring(token, now)) {
		return false;
	}
	if (token.refresh_failed_at === undefined) {
		return true;
	}
	// Only a failure within the last REFRESH_RETRY_DELAY delays the refresh. A failure that is
	// later than now does not: the clock was set back, and the delay cannot be measured.
	const sinceFailure = now - token.refresh_failed_at;
	return !(sinceFailure >= 0 && sinceFailure < REFRESH_RETRY_DELAY);
}

/**
 * @param added Tokens to add. A token with the same access token is replaced.
 * @param changed Tokens that replace the token with the same access token. A token that is not
 * in `tokens` is not added.
 * @returns The tokens with the change applied.
 */
function applyTokenChange(tokens: readonly IAuthorizationToken[], added: readonly IAuthorizationToken[], removed: readonly IAuthorizationToken[], changed: readonly IAuthorizationToken[]): IAuthorizationToken[] {
	const isRemoved = new Set(removed.map(token => token.access_token));
	const result = tokens.filter(token => !isRemoved.has(token.access_token));
	const indexOf = (token: IAuthorizationToken) => result.findIndex(t => t.access_token === token.access_token);
	for (const token of added) {
		const index = indexOf(token);
		if (index === -1) {
			result.push(token);
		} else {
			result[index] = token;
		}
	}
	for (const token of changed) {
		const index = indexOf(token);
		if (index !== -1) {
			result[index] = token;
		}
	}
	return result;
}

/**
 * The tokens of one provider, as this window knows them. The tokens are stored per client id,
 * and every window of the application reads and writes the same stored tokens.
 */
export class TokenStore implements Disposable {
	private readonly _tokensObservable: ISettableObservable<IAuthorizationToken[]>;
	private readonly _sessionsObservable: IObservable<vscode.AuthenticationSession[]>;

	private readonly _onDidChangeSessions = new Emitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>();
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private readonly _disposable: DisposableStore;

	constructor(
		private readonly _providerId: string,
		private readonly _proxy: Pick<Proxied<MainThreadAuthenticationShape>, '$getSessionsForDynamicAuthProvider' | '$setSessionsForDynamicAuthProvider'>,
		initialTokens: IAuthorizationToken[],
		private readonly _logger: ILogger
	) {
		this._disposable = new DisposableStore();
		this._tokensObservable = observableValue<IAuthorizationToken[]>('tokens', initialTokens);
		this._sessionsObservable = derivedOpts(
			{ equalsFn: (a, b) => arraysEqual(a, b, (a, b) => a.accessToken === b.accessToken) },
			(reader) => this._tokensObservable.read(reader).map(t => this.getSession(t))
		);
		this._disposable.add(this._registerChangeEventAutorun());
	}

	get tokens(): IAuthorizationToken[] {
		return this._tokensObservable.get();
	}

	get sessions(): vscode.AuthenticationSession[] {
		return this._sessionsObservable.get();
	}

	/**
	 * @returns The token of the session, when this store has it.
	 */
	getToken(session: vscode.AuthenticationSession): IAuthorizationToken | undefined {
		return this.tokens.find(token => token.access_token === session.accessToken);
	}

	dispose() {
		this._disposable.dispose();
	}

	/**
	 * Replaces the tokens this store knows with the stored tokens. The owner of this store calls
	 * this when it is told that the stored tokens have changed, in any window. It is told some time
	 * after the change.
	 */
	acceptStoredTokens(tokens: IAuthorizationToken[]): void {
		this._tokensObservable.set(tokens, undefined);
	}

	/**
	 * Replaces the tokens this store knows with the ones that are stored for the client id right now.
	 */
	async reload(clientId: string): Promise<void> {
		this._tokensObservable.set(await this._getStoredTokens(clientId), undefined);
	}

	private async _getStoredTokens(clientId: string): Promise<IAuthorizationToken[]> {
		return await this._proxy.$getSessionsForDynamicAuthProvider(this._providerId, clientId) ?? [];
	}

	/**
	 * Applies the change to the tokens that are stored for the client id right now, and stores the
	 * result. The caller makes sure that no other window changes the stored tokens meanwhile.
	 *
	 * @param change.added Tokens to store. A stored token with the same access token is replaced.
	 * @param change.changed Tokens that replace the stored token with the same access token. A
	 * token that is not stored is not added.
	 */
	async update(clientId: string, { added, removed, changed = [] }: { added: IAuthorizationToken[]; removed: IAuthorizationToken[]; changed?: IAuthorizationToken[] }): Promise<void> {
		if (!added.length && !removed.length && !changed.length) {
			return;
		}
		this._logger.trace(`Updating tokens: added ${added.length}, removed ${removed.length}, changed ${changed.length}`);
		const currentTokens = applyTokenChange(await this._getStoredTokens(clientId), added, removed, changed);
		try {
			await this._proxy.$setSessionsForDynamicAuthProvider(this._providerId, clientId, currentTokens);
		} catch (error) {
			// The refresh token that was exchanged may not work again, so this window keeps
			// the new tokens. It has them until it reads the stored tokens again.
			this._logger.error(`Failed to store tokens: ${error}`);
		}
		this._tokensObservable.set(currentTokens, undefined);
		this._logger.trace(`Tokens updated: ${currentTokens.length} tokens stored.`);
	}

	private _registerChangeEventAutorun(): IDisposable {
		let previousSessions: vscode.AuthenticationSession[] = [];
		return autorun((reader) => {
			this._logger.trace('Checking for session changes...');
			const currentSessions = this._sessionsObservable.read(reader);
			if (previousSessions === currentSessions) {
				this._logger.trace('No session changes detected.');
				return;
			}

			if (!currentSessions || currentSessions.length === 0) {
				// If currentSessions is undefined, all previous sessions are considered removed
				this._logger.trace('All sessions removed.');
				if (previousSessions.length > 0) {
					this._onDidChangeSessions.fire({
						added: [],
						removed: previousSessions,
						changed: []
					});
					previousSessions = [];
				}
				return;
			}

			const added: vscode.AuthenticationSession[] = [];
			const removed: vscode.AuthenticationSession[] = [];

			// Find added sessions
			for (const current of currentSessions) {
				const exists = previousSessions.some(prev => prev.accessToken === current.accessToken);
				if (!exists) {
					added.push(current);
				}
			}

			// Find removed sessions
			for (const prev of previousSessions) {
				const exists = currentSessions.some(current => current.accessToken === prev.accessToken);
				if (!exists) {
					removed.push(prev);
				}
			}

			// Fire the event if there are any changes
			if (added.length > 0 || removed.length > 0) {
				this._logger.trace(`Sessions changed: added ${added.length}, removed ${removed.length}`);
				this._onDidChangeSessions.fire({ added, removed, changed: [] });
			}

			// Update previous sessions reference
			previousSessions = currentSessions;
		});
	}

	/**
	 * @returns The session of the token, whether this store has the token or not.
	 */
	getSession(token: IAuthorizationTokenResponse): vscode.AuthenticationSession {
		let claims: IAuthorizationJWTClaims | undefined;
		if (token.id_token) {
			try {
				claims = getClaimsFromJWT(token.id_token);
			} catch (e) {
				// log
			}
		}
		if (!claims) {
			try {
				claims = getClaimsFromJWT(token.access_token);
			} catch (e) {
				// log
			}
		}
		// An explicit empty `token.scope` is authoritative (createSession/refresh stamp the requested scopes onto the token); only fall back to the JWT claims when scope is genuinely absent.
		const scopes = token.scope !== undefined
			? (token.scope ? token.scope.split(' ') : [])
			: (claims?.scope ? claims.scope.split(' ') : []);
		return {
			id: stringHash(token.access_token, 0).toString(),
			accessToken: token.access_token,
			account: {
				id: claims?.sub || 'unknown',
				// TODO: Don't say MCP...
				label: claims?.preferred_username || claims?.name || claims?.email || 'MCP',
			},
			scopes: scopes,
			idToken: token.id_token
		};
	}
}
