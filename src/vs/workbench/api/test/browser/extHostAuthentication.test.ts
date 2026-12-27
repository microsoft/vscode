/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { ProgressOptions } from 'vscode';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { IAuthorizationServerMetadata, IAuthorizationTokenResponse, TOKEN_TYPE_ID_TOKEN, TOKEN_TYPE_REFRESH_TOKEN } from '../../../../base/common/oauth.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionLockQueue } from '../../../../platform/extensions/common/extensionLock.js';
import { ILogger, ILoggerService, NullLogger } from '../../../../platform/log/common/log.js';
import { INotificationSource } from '../../../../platform/notification/common/notification.js';
import { Progress } from '../../../../platform/progress/common/progress.js';
import { IAuthenticationProviderSessionOptions } from '../../../services/authentication/common/authentication.js';
import { DynamicAuthProvider, IAuthorizationToken, reviveAccountIcon, TokenStore } from '../../common/extHostAuthentication.js';
import { IProgressStepDto, MainThreadAuthenticationShape } from '../../common/extHost.protocol.js';
import { IExtHostInitDataService } from '../../common/extHostInitDataService.js';
import { IExtHostProgress } from '../../common/extHostProgress.js';
import { IExtHostUrlsService } from '../../common/extHostUrls.js';
import { IExtHostWindow } from '../../common/extHostWindow.js';
import { getXaaAuthProviderId, XaaifyAuthProvider } from '../../common/extHostXaaAuthProvider.js';
import { Proxied } from '../../../services/extensions/common/proxyIdentifier.js';
import { createRemoteTestExtensionLocks, createTestExtensionLocks } from '../common/testExtensionLocks.js';
import { IExtHostExtensionLocks } from '../../common/extHostExtensionLock.js';

/** Builds a structurally-valid JWT carrying the given claims. */
function jwt(claims: object): string {
	const segment = (value: object) => encodeBase64(VSBuffer.fromString(JSON.stringify(value)));
	return `${segment({ alg: 'none', typ: 'JWT' })}.${segment(claims)}.signature`;
}

suite('TokenStore', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createStore(initialTokens: IAuthorizationToken[]): TokenStore {
		const proxy = new class extends mock<Proxied<MainThreadAuthenticationShape>>() { }();
		return disposables.add(new TokenStore('provider', proxy, initialTokens, new NullLogger()));
	}

	// Regression for the MCP sign-in loop: an explicit empty `token.scope` must derive empty session scopes, not the granted scopes from the JWT claims, else empty-scope lookups never match their own session.
	test('derives session scopes from the stored token.scope, falling back to JWT claims only when scope is absent', () => {
		const store = createStore([
			// Explicit empty scope must win over the scopes embedded in the JWT claims.
			{ access_token: jwt({ sub: 'a', scope: 'menu:read orders:create orders:cancel' }), token_type: 'Bearer', scope: '', created_at: 0 },
			// Absent scope (undefined) falls back to the JWT claims.
			{ access_token: jwt({ sub: 'b', scope: 'menu:read orders:create' }), token_type: 'Bearer', created_at: 0 },
			// A non-empty scope is authoritative over the JWT claims.
			{ access_token: jwt({ sub: 'c', scope: 'ignored:claim' }), token_type: 'Bearer', scope: 'read write', created_at: 0 },
		]);

		assert.deepStrictEqual(
			store.sessions.map(session => session.scopes),
			[[], ['menu:read', 'orders:create'], ['read', 'write']]
		);
	});
});

suite('DynamicAuthProvider', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class TestDynamicAuthProvider extends DynamicAuthProvider {
		generateNewClientIdCalls = 0;

		readonly onDidGenerateNewClientId = new Emitter<void>();

		protected override async _generateNewClientId(): Promise<void> {
			this.generateNewClientIdCalls++;
			this._clientId = `client-id-${this.generateNewClientIdCalls}`;
			this.onDidGenerateNewClientId.fire();
		}

		/**
		 * Lets the next `createSession` succeed with this token, without a browser.
		 */
		signInWith(token: IAuthorizationTokenResponse): void {
			this._createFlows.unshift({ label: 'Test', handler: async () => token });
		}

		override dispose(): void {
			this.onDidGenerateNewClientId.dispose();
			super.dispose();
		}
	}

	const TestXaaAuthProvider = XaaifyAuthProvider(TestDynamicAuthProvider);

	interface ITestServer {
		readonly authorizationServer: string;
		readonly serverMetadata: IAuthorizationServerMetadata;
	}

	const resource = 'https://workiq.example.com/mcp';

	const servers: Record<string, ITestServer> = {
		entra: {
			authorizationServer: 'https://login.microsoftonline.com/organizations/v2.0',
			serverMetadata: {
				issuer: 'https://login.microsoftonline.com/organizations/v2.0',
				authorization_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize',
				token_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token',
				response_types_supported: ['code'],
				scopes_supported: ['openid', 'profile', 'offline_access'],
			},
		},
		nonMicrosoft: {
			authorizationServer: 'https://auth.example.com',
			serverMetadata: {
				issuer: 'https://auth.example.com',
				authorization_endpoint: 'https://auth.example.com/authorize',
				token_endpoint: 'https://auth.example.com/token',
				response_types_supported: ['code'],
				scopes_supported: ['openid', 'profile', 'offline_access'],
			},
		},
		// A Microsoft authorization endpoint must not opt a non-Microsoft token endpoint into Microsoft behavior.
		entraWithForeignTokenEndpoint: {
			authorizationServer: 'https://login.microsoftonline.com/organizations/v2.0',
			serverMetadata: {
				issuer: 'https://login.microsoftonline.com/organizations/v2.0',
				authorization_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize',
				token_endpoint: 'https://auth.example.com/token',
				response_types_supported: ['code'],
				scopes_supported: ['openid', 'profile', 'offline_access'],
			},
		},
	};

	/**
	 * What the windows of one application share: the stored tokens of a provider, and its lock.
	 */
	interface ITestApplication {
		/**
		 * The stored tokens of the client id that every window starts with.
		 */
		tokens: IAuthorizationToken[];
		/**
		 * The stored tokens of other client ids. The tokens of a provider are stored per client id.
		 */
		readonly tokensOfOtherClients: Map<string, IAuthorizationToken[]>;
		/**
		 * Whether storing tokens fails from now on.
		 */
		failsToStore: boolean;
		/**
		 * Called every time a window reads the stored tokens.
		 */
		onDidReadTokens?: () => void;
		readonly lockQueue: ExtensionLockQueue;
	}

	function createApplication(tokens: IAuthorizationToken[]): ITestApplication {
		return { tokens, tokensOfOtherClients: new Map(), failsToStore: false, lockQueue: disposables.add(new ExtensionLockQueue()) };
	}

	/**
	 * Creates the provider of one window. A window is never told that the stored tokens have
	 * changed: in production it is told some time after the change, which is too late for a
	 * window that changes the tokens right after another one did.
	 *
	 * @param options.application The application the window belongs to, a new one by default.
	 */
	function createProvider(options: ITestServer & {
		readonly resource: string;
		readonly initialTokens?: IAuthorizationToken[];
		readonly application?: ITestApplication;
		/**
		 * The extension locks of the window. By default, the window gets its own.
		 */
		readonly extensionLocks?: IExtHostExtensionLocks;
		/**
		 * Tells the window that the stored tokens of a provider have changed.
		 */
		readonly onDidChangeStoredTokens?: Emitter<{ authProviderId: string; clientId: string; tokens: IAuthorizationToken[] }>;
		readonly providerId?: string;
		/**
		 * Whether the provider is the enterprise-managed (XAA) provider of the authorization server.
		 */
		readonly enterpriseManaged?: boolean;
		readonly fetcher?: typeof fetch;
		readonly onDidOpenUri?: (uri: string) => void;
	}): TestDynamicAuthProvider {
		const application = options.application ?? createApplication(options.initialTokens ?? []);
		const loggerService = new class extends mock<ILoggerService>() {
			override createLogger(): ILogger {
				return new NullLogger();
			}
		}();
		const proxy = new class extends mock<Proxied<MainThreadAuthenticationShape>>() {
			override $getSessionsForDynamicAuthProvider = async (_authProviderId: string, clientId: string): Promise<IAuthorizationToken[] | undefined> => {
				application.onDidReadTokens?.();
				const tokens = clientId === 'client-id' ? application.tokens : application.tokensOfOtherClients.get(clientId);
				return tokens?.map(token => ({ ...token }));
			};
			override $setSessionsForDynamicAuthProvider = async (_authProviderId: string, clientId: string, tokens: IAuthorizationToken[]): Promise<void> => {
				await timeout(0); // the tokens are stored in another process
				if (application.failsToStore) {
					throw new Error('Failed to store');
				}
				if (clientId === 'client-id') {
					application.tokens = tokens;
				} else {
					application.tokensOfOtherClients.set(clientId, tokens);
				}
			};
			// Never settles, so an abandoned authorization flow leaves no rejected promise behind.
			override $waitForUriHandler = (): Promise<UriComponents> => new Promise<UriComponents>(() => { });
		}();
		const extHostWindow = new class extends mock<IExtHostWindow>() {
			override async openUri(uri: string | URI): Promise<boolean> {
				options.onDidOpenUri?.(uri.toString());
				return false;
			}
		}();
		const extHostUrls = new class extends mock<IExtHostUrlsService>() {
			override async createAppUri(uri: URI): Promise<URI> {
				return uri;
			}
		}();
		const initData = new class extends mock<IExtHostInitDataService>() {
			override environment = { appUriScheme: 'vscode', appName: 'Test' } as IExtHostInitDataService['environment'];
		}();
		const extHostProgress = new class extends mock<IExtHostProgress>() {
			override async withProgressFromSource<R>(_source: string | INotificationSource, _options: ProgressOptions, task: (progress: Progress<IProgressStepDto>, token: CancellationToken) => Thenable<R>): Promise<R> {
				return task(new Progress<IProgressStepDto>(() => { }), CancellationToken.None);
			}
		}();
		const providerCtor = options.enterpriseManaged ? TestXaaAuthProvider : TestDynamicAuthProvider;
		return disposables.add(new providerCtor(
			extHostWindow,
			extHostUrls,
			initData,
			extHostProgress,
			loggerService,
			options.extensionLocks ?? createTestExtensionLocks(application.lockQueue),
			proxy,
			URI.parse(options.authorizationServer),
			options.serverMetadata,
			{ resource: options.resource },
			'client-id',
			undefined,
			options.onDidChangeStoredTokens ?? disposables.add(new Emitter()),
			application.tokens,
			options.providerId,
			options.fetcher,
		));
	}

	test('honors an explicit provider ID without changing the default identity', () => {
		const providerId = 'https://auth.example.com/ https://workiq.example.com/mcp client:client-id';
		const scoped = createProvider({ ...servers.nonMicrosoft, resource, providerId });
		const legacy = createProvider({ ...servers.nonMicrosoft, resource });

		assert.deepStrictEqual([scoped.id, legacy.id], [providerId, 'https://auth.example.com/ https://workiq.example.com/mcp']);
	});

	test('does not rotate the client while silently refreshing a token', async () => {
		let fetchCalls = 0;
		const fetcher: typeof fetch = async () => {
			fetchCalls++;
			return new Response(JSON.stringify({ error: 'invalid_client' }), {
				status: 400,
				headers: { 'Content-Type': 'application/json' },
			});
		};
		const provider = createProvider({
			authorizationServer: 'https://mcp.example.com',
			serverMetadata: {
				issuer: 'https://mcp.example.com',
				response_types_supported: ['code'],
				token_endpoint: 'https://mcp.example.com/token',
			},
			resource: 'https://mcp.example.com/resource',
			initialTokens: [{
				access_token: jwt({ sub: 'account' }),
				token_type: 'Bearer',
				scope: '',
				expires_in: 1,
				refresh_token: 'refresh-token',
				created_at: 0,
			}],
			fetcher,
		});

		const sessions = await provider.getSessions([], { silent: true } satisfies IAuthenticationProviderSessionOptions);

		assert.deepStrictEqual({
			sessions,
			fetchCalls,
			generateNewClientIdCalls: provider.generateNewClientIdCalls,
			clientId: provider.clientId,
		}, {
			sessions: [],
			fetchCalls: 1,
			generateNewClientIdCalls: 0,
			clientId: 'client-id',
		});
	});

	test('limits the refresh window for short-lived tokens', async () => {
		const cases = [
			{ lifetime: 60, age: 1, expectedRefreshes: 0 },
			{ lifetime: 300, age: 1, expectedRefreshes: 0 },
			{ lifetime: 300, age: 180, expectedRefreshes: 1 },
			{ lifetime: 3600, age: 3240, expectedRefreshes: 0 },
			{ lifetime: 3600, age: 3301, expectedRefreshes: 1 },
		];
		const results: { refreshes: number; sessions: number }[] = [];
		for (const { lifetime, age } of cases) {
			let refreshes = 0;
			const provider = createProvider({
				...servers.nonMicrosoft,
				resource,
				initialTokens: [{
					access_token: jwt({ sub: 'account' }),
					token_type: 'Bearer',
					scope: '',
					expires_in: lifetime,
					refresh_token: 'refresh-token',
					created_at: Date.now() - age * 1000,
				}],
				fetcher: async () => {
					refreshes++;
					return Response.json({
						access_token: jwt({ sub: 'account', jti: 'new' }),
						token_type: 'Bearer',
						expires_in: lifetime,
						refresh_token: 'new-refresh',
					});
				},
			});

			const sessions = await provider.getSessions([], { silent: true } satisfies IAuthenticationProviderSessionOptions);
			results.push({ refreshes, sessions: sessions.length });
		}

		assert.deepStrictEqual(results, cases.map(({ expectedRefreshes }) => ({ refreshes: expectedRefreshes, sessions: 1 })));
	});

	test('refresh sends scope without resource for Microsoft auth, and resource without scope otherwise', async () => {
		const results: Record<string, { body: Record<string, string>; scopes: (readonly string[])[] }> = {};
		for (const [name, server] of Object.entries(servers)) {
			const bodies: Record<string, string>[] = [];
			const fetcher: typeof fetch = async (_input, init) => {
				bodies.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
				return new Response(JSON.stringify({
					access_token: jwt({ sub: 'account' }),
					token_type: 'Bearer',
					expires_in: 3600,
					refresh_token: 'new-refresh',
				}), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				});
			};
			const provider = createProvider({
				...server,
				resource,
				initialTokens: [{
					access_token: jwt({ sub: 'account', jti: 'expired' }),
					token_type: 'Bearer',
					scope: 'api://res/Read',
					expires_in: 1,
					refresh_token: 'refresh-token',
					created_at: 0,
				}],
				fetcher,
			});

			const sessions = await provider.getSessions(['api://res/Read'], { silent: true } satisfies IAuthenticationProviderSessionOptions);
			results[name] = { body: bodies[0], scopes: sessions.map(session => session.scopes) };
		}

		const refreshBase = { client_id: 'client-id', grant_type: 'refresh_token', refresh_token: 'refresh-token' };
		assert.deepStrictEqual(results, {
			entra: {
				body: { ...refreshBase, scope: 'api://res/Read offline_access' },
				scopes: [['api://res/Read']],
			},
			nonMicrosoft: {
				body: { ...refreshBase, resource },
				scopes: [['api://res/Read']],
			},
			entraWithForeignTokenEndpoint: {
				body: { ...refreshBase, resource },
				scopes: [['api://res/Read']],
			},
		});
	});

	test('authorization URL requests offline_access when advertised and omits resource for Microsoft auth', async () => {
		const results: Record<string, { scope: string | null; resource: string | null; prompt: string | null }> = {};
		for (const [name, server] of Object.entries(servers)) {
			const openedUris: string[] = [];
			const provider = createProvider({
				...server,
				resource,
				onDidOpenUri: uri => openedUris.push(uri),
			});

			await assert.rejects(provider.createSession(['api://res/Read'], {}), isCancellationError);

			const params = new URL(openedUris[0]).searchParams;
			results[name] = {
				scope: params.get('scope'),
				resource: params.get('resource'),
				prompt: params.get('prompt'),
			};
		}

		assert.deepStrictEqual(results, {
			entra: { scope: 'api://res/Read offline_access', resource: null, prompt: null },
			nonMicrosoft: { scope: 'api://res/Read offline_access', resource, prompt: null },
			entraWithForeignTokenEndpoint: { scope: 'api://res/Read offline_access', resource, prompt: null },
		});
	});

	suite('windows that share the stored tokens', () => {

		const accessToken = (id: number) => jwt({ sub: 'account', jti: `access-${id}` });

		/**
		 * A server that hands out a new refresh token with every refresh, and that accepts
		 * each refresh token once.
		 */
		class RotatingServer {

			readonly refreshTokensUsed: string[] = [];

			readonly fetcher: typeof fetch = async (_input, init) => {
				const refreshToken = new URLSearchParams(String(init?.body)).get('refresh_token');
				const issued = this.refreshTokensUsed.length;
				this.refreshTokensUsed.push(String(refreshToken));
				const body = refreshToken === `refresh-${issued}`
					? { access_token: accessToken(issued + 1), token_type: 'Bearer', expires_in: 3600, refresh_token: `refresh-${issued + 1}` }
					: { error: 'invalid_grant', error_description: 'Invalid refresh token' };
				return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
			};
		}

		const expiredToken: IAuthorizationToken = { access_token: accessToken(0), token_type: 'Bearer', scope: 'read', expires_in: 1, refresh_token: 'refresh-0', created_at: 0 };
		const silent = { silent: true } satisfies IAuthenticationProviderSessionOptions;

		test('two windows that need the same expired session at the same time use its refresh token once', async () => {
			const application = createApplication([expiredToken]);
			const server = new RotatingServer();
			const windows = [1, 2].map(() => createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: server.fetcher }));

			const sessions = await Promise.all(windows.map(window => window.getSessions(['read'], silent)));

			assert.deepStrictEqual({
				refreshTokensUsed: server.refreshTokensUsed,
				accessTokens: sessions.map(sessionsOfWindow => sessionsOfWindow.map(session => session.accessToken)),
				storedRefreshTokens: application.tokens.map(token => token.refresh_token),
			}, {
				refreshTokensUsed: ['refresh-0'],
				accessTokens: [[accessToken(1)], [accessToken(1)]],
				storedRefreshTokens: ['refresh-1'],
			});
		});

		test('a window refreshes with the refresh token another window stored, not with the one it started with', async () => {
			const application = createApplication([expiredToken]);
			const server = new RotatingServer();
			const [first, second] = [1, 2].map(() => createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: server.fetcher }));

			await first.getSessions(['read'], silent);
			// The token the first window got expires as well. The second window still only knows the token it started with.
			application.tokens = application.tokens.map(token => ({ ...token, expires_in: 1, created_at: 0 }));
			const sessions = await second.getSessions(['read'], silent);

			assert.deepStrictEqual({
				refreshTokensUsed: server.refreshTokensUsed,
				accessTokens: sessions.map(session => session.accessToken),
				storedRefreshTokens: application.tokens.map(token => token.refresh_token),
			}, {
				refreshTokensUsed: ['refresh-0', 'refresh-1'],
				accessTokens: [accessToken(2)],
				storedRefreshTokens: ['refresh-2'],
			});
		});

		// A server may let a refresh token work many times. It then answers a refresh with the same
		// refresh token, or without a refresh token.
		for (const answersWithRefreshToken of [true, false]) {
			test(`a refresh token that works many times is used for every refresh (the server ${answersWithRefreshToken ? 'answers with the same refresh token' : 'answers without a refresh token'})`, () => runWithFakedTimers({ startTime: 60 * 1000 }, async () => {
				const application = createApplication([expiredToken]);
				let refreshes = 0;
				const fetcher: typeof fetch = async (_input, init) => {
					const isKnown = new URLSearchParams(String(init?.body)).get('refresh_token') === 'refresh-0';
					const body = isKnown
						? { access_token: accessToken(++refreshes), token_type: 'Bearer', expires_in: 3600, refresh_token: answersWithRefreshToken ? 'refresh-0' : undefined }
						: { error: 'invalid_grant' };
					return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
				};
				const windows = [1, 2].map(() => createProvider({ ...servers.nonMicrosoft, resource, application, fetcher }));

				const accessTokens: string[][] = [];
				for (let round = 0; round < 2; round++) {
					const sessions = await Promise.all(windows.map(window => window.getSessions(['read'], silent)));
					accessTokens.push(sessions.map(sessionsOfWindow => sessionsOfWindow.map(session => session.accessToken).join()));
					await timeout(3600 * 1000); // the new token expires as well
				}

				assert.deepStrictEqual({ accessTokens, refreshes, storedRefreshTokens: application.tokens.map(token => token.refresh_token) }, {
					accessTokens: [[accessToken(1), accessToken(1)], [accessToken(2), accessToken(2)]],
					refreshes: 2,
					storedRefreshTokens: ['refresh-0'],
				});
			}));
		}

		test('a window that is told that its stored tokens have changed has the new sessions', async () => {
			const onDidChangeStoredTokens = disposables.add(new Emitter<{ authProviderId: string; clientId: string; tokens: IAuthorizationToken[] }>());
			const window = createProvider({ ...servers.nonMicrosoft, resource, onDidChangeStoredTokens });
			const changed: string[][] = [];
			disposables.add(window.onDidChangeSessions(e => changed.push((e.added ?? []).map(session => session.scopes.join()))));

			const tokens: IAuthorizationToken[] = [{ access_token: accessToken(1), token_type: 'Bearer', scope: 'read', created_at: 0 }];
			onDidChangeStoredTokens.fire({ authProviderId: 'another provider', clientId: 'client-id', tokens });
			onDidChangeStoredTokens.fire({ authProviderId: window.id, clientId: 'another client', tokens });
			const before = (await window.getSessions(undefined, {})).length;
			onDidChangeStoredTokens.fire({ authProviderId: window.id, clientId: 'client-id', tokens });

			assert.deepStrictEqual({ before, sessions: (await window.getSessions(undefined, {})).map(session => session.scopes), changed }, {
				before: 0,
				sessions: [['read']],
				changed: [['read']],
			});
		});

		test('two windows that sign in at the same time both keep their session', async () => {
			const application = createApplication([]);
			const windows = [1, 2].map(() => createProvider({ ...servers.nonMicrosoft, resource, application }));
			windows[0].signInWith({ access_token: accessToken(1), token_type: 'Bearer', scope: 'read' });
			windows[1].signInWith({ access_token: accessToken(2), token_type: 'Bearer', scope: 'write' });

			const created = await Promise.all([windows[0].createSession(['read'], {}), windows[1].createSession(['write'], {})]);

			assert.deepStrictEqual({
				created: created.map(session => session.scopes),
				stored: application.tokens.map(token => token.scope),
			}, {
				created: [['read'], ['write']],
				stored: ['read', 'write'],
			});
		});

		test('two windows that each remove a session at the same time both remove theirs', async () => {
			const application = createApplication([
				{ access_token: accessToken(1), token_type: 'Bearer', scope: 'read', created_at: 0 },
				{ access_token: accessToken(2), token_type: 'Bearer', scope: 'write', created_at: 0 },
				{ access_token: accessToken(3), token_type: 'Bearer', scope: 'admin', created_at: 0 },
			]);
			const windows = [1, 2].map(() => createProvider({ ...servers.nonMicrosoft, resource, application }));
			const [read, write] = await windows[0].getSessions(undefined, {});

			await Promise.all([windows[0].removeSession(read.id), windows[1].removeSession(write.id)]);

			assert.deepStrictEqual(application.tokens.map(token => token.scope), ['admin']);
		});

		test('a session that another window refreshed is removed when a window that does not know of the refresh yet removes it', async () => {
			const application = createApplication([expiredToken, { access_token: accessToken(10), token_type: 'Bearer', scope: 'write', created_at: 0 }]);
			const server = new RotatingServer();
			const [refreshing, removing] = [1, 2].map(() => createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: server.fetcher }));
			const [expired] = await removing.getSessions(undefined, {});

			await refreshing.getSessions(['read'], silent);
			await removing.removeSession(expired.id);

			assert.deepStrictEqual({
				stored: application.tokens.map(token => token.scope),
				sessionsOfRemovingWindow: (await removing.getSessions(undefined, {})).map(session => session.scopes),
			}, {
				stored: ['write'],
				sessionsOfRemovingWindow: [['write']],
			});
		});

		test('a refresh that fails because the server does not know the client keeps the other sessions, and gets a new client once the tokens are stored', async () => {
			const application = createApplication([expiredToken, { access_token: accessToken(10), token_type: 'Bearer', scope: 'write', created_at: 0 }]);
			const window = createProvider({
				...servers.nonMicrosoft, resource, application,
				fetcher: async () => new Response(JSON.stringify({ error: 'invalid_client' }), { status: 400, headers: { 'Content-Type': 'application/json' } }),
			});
			let storedWhenClientChanged: (string | undefined)[] | undefined;
			disposables.add(window.onDidGenerateNewClientId.event(() => storedWhenClientChanged = application.tokens.map(token => token.scope)));

			const sessions = await window.getSessions(['read'], {});

			assert.deepStrictEqual({
				sessions,
				generateNewClientIdCalls: window.generateNewClientIdCalls,
				storedWhenClientChanged,
				sessionsOfWindow: (await window.getSessions(undefined, {})).map(session => session.scopes),
			}, {
				sessions: [],
				generateNewClientIdCalls: 1,
				storedWhenClientChanged: ['write'],
				sessionsOfWindow: [['write']],
			});
		});

		test('a window that got a new client id keeps its other sessions, and can remove one of them', async () => {
			const application = createApplication([
				expiredToken,
				{ access_token: accessToken(10), token_type: 'Bearer', scope: 'write', created_at: 0 },
				{ access_token: accessToken(11), token_type: 'Bearer', scope: 'admin', created_at: 0 },
			]);
			const window = createProvider({
				...servers.nonMicrosoft, resource, application,
				fetcher: async () => new Response(JSON.stringify({ error: 'invalid_client' }), { status: 400, headers: { 'Content-Type': 'application/json' } }),
			});
			const admin = (await window.getSessions(['admin'], {}))[0];

			await window.getSessions(['read'], {}); // the server rejects the client, the window gets a new client id
			const afterNewClient = (await window.getSessions(undefined, {})).map(session => session.scopes[0]);
			await window.removeSession(admin.id);
			const afterRemove = (await window.getSessions(undefined, {})).map(session => session.scopes[0]);

			assert.deepStrictEqual({
				afterNewClient,
				afterRemove,
				storedForNewClient: application.tokensOfOtherClients.get('client-id-1')?.map(token => token.scope),
			}, {
				afterNewClient: ['write', 'admin'],
				afterRemove: ['write'],
				storedForNewClient: ['write'],
			});
		});

		// The refresh token is used up when the answer comes, so the new tokens are the only ones that
		// work. They are stored, also when another window removed the session in the meantime.
		for (const other of ['refreshes', 'removes the session'] as const) {
			test(`a window that loses the lock during a refresh request still stores the tokens it gets, also when another window ${other}`, async () => {
				const application = createApplication([expiredToken]);
				const server = new RotatingServer();
				const used = new DeferredPromise<void>();
				const answer = new DeferredPromise<void>();
				// The server uses the refresh token at once, and answers the first request late
				let isFirst = true;
				const slowFirst: typeof fetch = async (input, init) => {
					const response = await server.fetcher(input, init);
					if (isFirst) {
						isFirst = false;
						used.complete();
						await answer.p;
					}
					return response;
				};
				const remote = createRemoteTestExtensionLocks(application.lockQueue);
				const first = createProvider({ ...servers.nonMicrosoft, resource, application, extensionLocks: remote.extensionLocks, fetcher: slowFirst });
				const second = createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: server.fetcher });
				const [session] = await second.getSessions(undefined, {});

				const refreshed = first.getSessions(['read'], silent);
				await used.p;
				remote.loseConnection();
				if (other === 'refreshes') {
					await second.getSessions(['read'], silent); // fails, because the refresh token is used up
				} else {
					await second.removeSession(session.id);
				}
				const storedMeanwhile = application.tokens.map(token => token.refresh_token);
				answer.complete();

				assert.deepStrictEqual({
					storedMeanwhile,
					accessTokensOfFirst: (await refreshed).map(session => session.accessToken),
					storedAtEnd: application.tokens.map(token => token.refresh_token),
				}, {
					storedMeanwhile: [],
					accessTokensOfFirst: [accessToken(1)],
					storedAtEnd: ['refresh-1'],
				});
			});
		}

		test('a window that loses the lock before it uses a refresh token does not use it', async () => {
			const application = createApplication([expiredToken]);
			const server = new RotatingServer();
			const extensionLocks = createTestExtensionLocks(application.lockQueue);
			const window = createProvider({ ...servers.nonMicrosoft, resource, application, extensionLocks, fetcher: server.fetcher });

			// The window holds the lock and reads the stored tokens. At that moment its extension host shuts down.
			application.onDidReadTokens = () => void extensionLocks.closeAll();
			const result = await window.getSessions(['read'], silent).then(() => 'resolved', error => isCancellationError(error) ? 'cancelled' : String(error));

			assert.deepStrictEqual({
				result,
				refreshTokensUsed: server.refreshTokensUsed,
				storedRefreshTokens: application.tokens.map(token => token.refresh_token),
			}, {
				result: 'cancelled',
				refreshTokensUsed: [],
				storedRefreshTokens: ['refresh-0'],
			});
		});

		test('a window gives up a refresh request that gets no answer after 30 seconds, and the next window gets the lock', () => runWithFakedTimers({ startTime: 60 * 1000 }, async () => {
			const application = createApplication([expiredToken, { access_token: accessToken(10), token_type: 'Bearer', scope: 'write', created_at: 0 }]);
			// The server never answers. The request only ends when it is aborted.
			const unanswered: typeof fetch = (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
			const [refreshing, waiting] = [1, 2].map(() => createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: unanswered }));
			const [, write] = await waiting.getSessions(undefined, {});

			// The first window holds the lock while it waits for the server. Removing a session needs the lock too.
			const start = Date.now();
			const refreshed = refreshing.getSessions(['read'], silent);
			await waiting.removeSession(write.id);
			const waitedForLock = Date.now() - start;

			assert.deepStrictEqual({
				waitedForLock,
				sessionsOfRefreshingWindow: await refreshed,
				stored: application.tokens.map(token => token.scope),
			}, {
				waitedForLock: 30000,
				// The token has expired, so there is no session. It stays stored for a later refresh.
				sessionsOfRefreshingWindow: [],
				stored: ['read'],
			});
		}));

		// What a refresh request can end with, other than new tokens
		const failedRefreshes: Record<string, typeof fetch> = {
			'the request fails (no network)': async () => { throw new TypeError('fetch failed'); },
			'the answer is not JSON (an error page)': async () => new Response('<html>Bad Gateway</html>', { status: 502 }),
			'the server says: server_error': async () => new Response(JSON.stringify({ error: 'server_error' }), { status: 500 }),
			'the server says: invalid_grant': async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
		};
		for (const [name, fetcher] of Object.entries(failedRefreshes)) {
			test(`a refresh that fails: ${name}`, () => runWithFakedTimers({}, async () => {
				const token: IAuthorizationToken = { access_token: accessToken(0), token_type: 'Bearer', scope: 'read', expires_in: 3600, refresh_token: 'refresh-0', created_at: Date.now() };
				const application = createApplication([token]);
				const stored = application.tokens;
				const window = createProvider({ ...servers.nonMicrosoft, resource, application, fetcher });

				await timeout(3500 * 1000); // the token expires in 100 seconds: it still works, and it is time to refresh it
				const whileStillValid = (await window.getSessions(['read'], silent)).length;
				await timeout(200 * 1000); // the token has expired
				const afterExpiry = (await window.getSessions(['read'], silent)).length;

				// Only a refresh that the server rejects changes what is stored
				assert.deepStrictEqual({ whileStillValid, afterExpiry, stored: application.tokens.length, isStoredUnchanged: application.tokens === stored }, name.endsWith('invalid_grant')
					? { whileStillValid: 0, afterExpiry: 0, stored: 0, isStoredUnchanged: false }
					: { whileStillValid: 1, afterExpiry: 0, stored: 1, isStoredUnchanged: true });
			}));
		}

		test('after a refresh that failed, a window does not ask the server again for 30 seconds, and the session is back once the server answers', () => runWithFakedTimers({ startTime: 60 * 1000 }, async () => {
			const application = createApplication([expiredToken]);
			const server = new RotatingServer();
			let isReachable = false;
			let requests = 0;
			const fetcher: typeof fetch = async (input, init) => {
				requests++;
				if (!isReachable) {
					throw new TypeError('fetch failed');
				}
				return server.fetcher(input, init);
			};
			const window = createProvider({ ...servers.nonMicrosoft, resource, application, fetcher });
			// Two lookups at the same time: the second one waits for the lock while the first one refreshes
			const getAccessTokens = async () => (await Promise.all([1, 2].map(() => window.getSessions(['read'], silent)))).map(sessions => sessions.map(session => session.accessToken).join());

			const whileNotReachable = await getAccessTokens();
			isReachable = true;
			await timeout(29 * 1000);
			const after29Seconds = await getAccessTokens();
			const requestsAfter29Seconds = requests;
			await timeout(1000);
			const after30Seconds = await getAccessTokens();

			assert.deepStrictEqual({ whileNotReachable, after29Seconds, requestsAfter29Seconds, after30Seconds, requests, storedRefreshTokens: application.tokens.map(token => token.refresh_token) }, {
				whileNotReachable: ['', ''],
				after29Seconds: ['', ''],
				requestsAfter29Seconds: 1,
				after30Seconds: [accessToken(1), accessToken(1)],
				requests: 2,
				storedRefreshTokens: ['refresh-1'],
			});
		}));

		test('the wait after a failed refresh doubles with every failure, up to 5 minutes', () => runWithFakedTimers({ startTime: 60 * 1000, maxTaskCount: 1000 }, async () => {
			const application = createApplication([expiredToken]);
			const start = Date.now();
			const requestsAfterSeconds: number[] = [];
			const window = createProvider({
				...servers.nonMicrosoft, resource, application, fetcher: async () => {
					requestsAfterSeconds.push((Date.now() - start) / 1000);
					throw new TypeError('fetch failed');
				}
			});

			// Something asks for the session every 30 seconds, for 18 minutes
			for (let lookup = 0; lookup <= 36; lookup++) {
				await window.getSessions(['read'], silent);
				await timeout(30 * 1000);
			}

			assert.deepStrictEqual({ requestsAfterSeconds, stored: application.tokens.length }, { requestsAfterSeconds: [0, 30, 90, 210, 450, 750, 1050], stored: 1 });
		}));

		test('a refresh that fails for one session does not delay the refresh of another session', async () => {
			const application = createApplication([expiredToken, { ...expiredToken, access_token: accessToken(10), scope: 'write', refresh_token: 'refresh-write' }]);
			const refreshTokensUsed: string[] = [];
			// The server fails for one of the two sessions, every time
			const fetcher: typeof fetch = async (_input, init) => {
				const refreshToken = String(new URLSearchParams(String(init?.body)).get('refresh_token'));
				refreshTokensUsed.push(refreshToken);
				return refreshToken === 'refresh-0'
					? new Response(JSON.stringify({ error: 'server_error' }), { status: 500 })
					: new Response(JSON.stringify({ access_token: accessToken(11), token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-write-1' }));
			};
			const window = createProvider({ ...servers.nonMicrosoft, resource, application, fetcher });

			const read = await window.getSessions(['read'], silent);
			const write = await window.getSessions(['write'], silent);
			await window.getSessions(['read'], silent);

			assert.deepStrictEqual({ read: read.length, write: write.map(session => session.accessToken), refreshTokensUsed }, {
				read: 0,
				write: [accessToken(11)],
				// The session whose refresh failed is not refreshed again right away
				refreshTokensUsed: ['refresh-0', 'refresh-write'],
			});
		});

		/**
		 * A server whose refresh tokens work many times, and whose access tokens are valid for a short time.
		 */
		class ShortLivedServer {

			refreshes = 0;

			constructor(private readonly _expiresIn: number) { }

			readonly fetcher: typeof fetch = async () => {
				const body = { access_token: accessToken(++this.refreshes), token_type: 'Bearer', expires_in: this._expiresIn, refresh_token: 'refresh-0' };
				// Reading a real `Response` is not under the faked clock: the clock would run on to the
				// next timer meanwhile, and a refresh would seem to take 30 seconds.
				return new class extends mock<Response>() {
					override json = async () => body;
				}();
			};
		}

		for (const expiresIn of [60, 300]) {
			test(`a token that is valid for ${expiresIn} seconds is not refreshed right after it was issued`, () => runWithFakedTimers({ startTime: 3600 * 1000, maxTaskCount: 10000 }, async () => {
				const token: IAuthorizationToken = { access_token: accessToken(0), token_type: 'Bearer', scope: 'read', expires_in: expiresIn, refresh_token: 'refresh-0', created_at: Date.now() };
				const application = createApplication([token]);
				const server = new ShortLivedServer(expiresIn);
				const window = createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: server.fetcher });
				// Like the code that runs an MCP server: when the sessions change, it asks for the session
				// again. It runs in another process, so it asks a moment later.
				const lookups: Promise<unknown>[] = [];
				disposables.add(window.onDidChangeSessions(() => {
					if (lookups.length < 20) {
						lookups.push(timeout(1).then(() => window.getSessions(['read'], silent)));
					}
				}));

				await timeout(1000);
				const sessions = await window.getSessions(['read'], silent);
				for (const lookup of lookups) { // a lookup can add another one
					await lookup;
				}

				assert.deepStrictEqual({ refreshes: server.refreshes, accessTokens: sessions.map(session => session.accessToken), stored: application.tokens.length }, {
					refreshes: 0,
					accessTokens: [accessToken(0)],
					stored: 1,
				});
			}));
		}

		test('five windows that keep asking for a session that is valid for 300 seconds have one stored session', () => runWithFakedTimers({ startTime: 3600 * 1000, maxTaskCount: 10000 }, async () => {
			const token: IAuthorizationToken = { access_token: accessToken(0), token_type: 'Bearer', scope: 'read', expires_in: 300, refresh_token: 'refresh-0', created_at: Date.now() };
			const application = createApplication([token]);
			const server = new ShortLivedServer(300);
			const windows = [1, 2, 3, 4, 5].map(() => createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: server.fetcher }));

			// Every window asks every 20 seconds, for 20 minutes
			const sessionCounts = new Set<number>();
			for (let round = 0; round < 60; round++) {
				const sessions = await Promise.all(windows.map(window => window.getSessions(['read'], silent)));
				sessions.forEach(sessionsOfWindow => sessionCounts.add(sessionsOfWindow.length));
				await timeout(20 * 1000);
			}

			assert.deepStrictEqual({ sessionCounts: [...sessionCounts], stored: application.tokens.length, refreshes: server.refreshes }, { sessionCounts: [1], stored: 1, refreshes: 7 });
		}));

		test('a sign-in replaces the expired session of the same account with the same scopes', async () => {
			const application = createApplication([
				expiredToken,
				{ ...expiredToken, access_token: accessToken(10), scope: 'write', refresh_token: 'other scopes' },
				{ ...expiredToken, access_token: jwt({ sub: 'another account', jti: 'access-20' }), refresh_token: 'another account' },
				{ access_token: accessToken(30), token_type: 'Bearer', scope: 'read', refresh_token: 'not expired', created_at: 0 },
			]);
			const window = createProvider({ ...servers.nonMicrosoft, resource, application });

			window.signInWith({ access_token: accessToken(1), token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1' });
			const session = await window.createSession(['read'], {});

			assert.deepStrictEqual({
				accessToken: session.accessToken,
				storedRefreshTokens: application.tokens.map(token => token.refresh_token),
				sessions: (await window.getSessions(undefined, {})).length,
			}, {
				accessToken: accessToken(1),
				storedRefreshTokens: ['other scopes', 'another account', 'not expired', 'refresh-1'],
				sessions: 4,
			});
		});

		test('a window that cannot store the tokens it got for a refresh token has them until it reads the stored tokens again', async () => {
			const application = createApplication([expiredToken, { access_token: accessToken(10), token_type: 'Bearer', scope: 'write', created_at: 0 }]);
			application.failsToStore = true;
			const server = new RotatingServer();
			const window = createProvider({ ...servers.nonMicrosoft, resource, application, fetcher: server.fetcher });
			const [, write] = await window.getSessions(undefined, {});

			const accessTokens = (await window.getSessions(['read'], silent)).map(session => session.accessToken);
			application.failsToStore = false;
			await window.removeSession(write.id); // every change reads the stored tokens again
			const accessTokensLater = (await window.getSessions(['read'], silent)).map(session => session.accessToken);

			assert.deepStrictEqual({ accessTokens, accessTokensLater, refreshTokensUsed: server.refreshTokensUsed }, {
				accessTokens: [accessToken(1)],
				// The stored token has the refresh token that is used up. The refresh fails, and the session is removed.
				accessTokensLater: [],
				refreshTokensUsed: ['refresh-0', 'refresh-0'],
			});
		});
	});

	test('refreshes a token with the global fetch when it is given no other', async () => {
		const refreshed = { access_token: jwt({ sub: 'account', jti: 'refreshed' }), token_type: 'Bearer', expires_in: 3600 };
		const provider = createProvider({
			authorizationServer: 'https://auth.example.com',
			serverMetadata: {
				issuer: 'https://auth.example.com',
				response_types_supported: ['code'],
				// A data URL, so that the global fetch answers without a network
				token_endpoint: `data:application/json,${encodeURIComponent(JSON.stringify(refreshed))}`,
			},
			resource,
			initialTokens: [{ access_token: jwt({ sub: 'account' }), token_type: 'Bearer', scope: 'read', expires_in: 1, refresh_token: 'refresh-token', created_at: 0 }],
		});

		const sessions = await provider.getSessions(['read'], { silent: true } satisfies IAuthenticationProviderSessionOptions);

		assert.deepStrictEqual(sessions.map(session => session.accessToken), [refreshed.access_token]);
	});

	suite('an enterprise-managed (XAA) provider', () => {

		const audience = 'https://auth.resource.example.com';
		const options = { resource, audience } satisfies IAuthenticationProviderSessionOptions;
		const idpToken: IAuthorizationToken = { access_token: 'idp-access', token_type: 'Bearer', scope: 'openid offline_access', id_token: 'id-token', refresh_token: 'refresh-token', created_at: 0 };

		/**
		 * The IdP of the provider, and the authorization server of the resource. The IdP exchanges
		 * a subject token it accepts for an ID-JAG, which the authorization server of the resource
		 * redeems for an access token.
		 */
		class XaaServers {

			/**
			 * The `subject_token_type` of every exchange that was requested from the IdP.
			 */
			readonly exchangedSubjectTokenTypes: (string | null)[] = [];

			constructor(private readonly _acceptedSubjectTokens: readonly string[]) { }

			readonly fetcher: typeof fetch = async (input, init) => {
				const answer = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
				if (String(input) === servers.nonMicrosoft.serverMetadata.token_endpoint) {
					const request = new URLSearchParams(String(init?.body));
					this.exchangedSubjectTokenTypes.push(request.get('subject_token_type'));
					return this._acceptedSubjectTokens.includes(String(request.get('subject_token')))
						? answer({ access_token: 'id-jag', issued_token_type: 'urn:ietf:params:oauth:token-type:id-jag', token_type: 'N_A' })
						: answer({ error: 'invalid_grant' }, 400);
				}
				return init?.method === 'POST'
					? answer({ access_token: 'resource-access', token_type: 'Bearer', expires_in: 3600 })
					: answer({ issuer: audience, token_endpoint: `${audience}/token`, response_types_supported: ['code'] });
			};
		}

		function createXaaProvider(xaaServers: XaaServers, application: ITestApplication): TestDynamicAuthProvider {
			return createProvider({
				...servers.nonMicrosoft,
				resource,
				application,
				enterpriseManaged: true,
				providerId: getXaaAuthProviderId(URI.parse(servers.nonMicrosoft.authorizationServer)),
				fetcher: xaaServers.fetcher,
			});
		}

		test('gets a session with the refresh token of the IdP session, whose id_token the IdP no longer accepts', async () => {
			const xaaServers = new XaaServers(['refresh-token']);
			const provider = createXaaProvider(xaaServers, createApplication([idpToken]));

			const sessions = await provider.getSessions(['read'], { ...options, silent: true });

			assert.deepStrictEqual({
				accessTokens: sessions.map(session => session.accessToken),
				exchangedSubjectTokenTypes: xaaServers.exchangedSubjectTokenTypes,
			}, {
				accessTokens: ['resource-access'],
				exchangedSubjectTokenTypes: [TOKEN_TYPE_REFRESH_TOKEN],
			});
		});

		test('gets a session with the refresh token of an IdP session that has no id_token', async () => {
			const xaaServers = new XaaServers(['refresh-token']);
			const provider = createXaaProvider(xaaServers, createApplication([{ ...idpToken, id_token: undefined }]));

			const sessions = await provider.getSessions(['read'], { ...options, silent: true });

			assert.deepStrictEqual({
				accessTokens: sessions.map(session => session.accessToken),
				exchangedSubjectTokenTypes: xaaServers.exchangedSubjectTokenTypes,
			}, {
				accessTokens: ['resource-access'],
				exchangedSubjectTokenTypes: [TOKEN_TYPE_REFRESH_TOKEN],
			});
		});

		test('gets a session with the id_token when the IdP does not accept a refresh token', async () => {
			const xaaServers = new XaaServers(['id-token']);
			const provider = createXaaProvider(xaaServers, createApplication([idpToken]));

			const sessions = await provider.getSessions(['read'], { ...options, silent: true });

			assert.deepStrictEqual({
				accessTokens: sessions.map(session => session.accessToken),
				exchangedSubjectTokenTypes: xaaServers.exchangedSubjectTokenTypes,
			}, {
				accessTokens: ['resource-access'],
				exchangedSubjectTokenTypes: [TOKEN_TYPE_REFRESH_TOKEN, TOKEN_TYPE_ID_TOKEN],
			});
		});

		test('a sign-in signs in to the IdP again when the IdP session has no id_token, as the IdP may not accept its refresh token', async () => {
			const xaaServers = new XaaServers(['new-id-token']);
			const application = createApplication([{ ...idpToken, id_token: undefined }]);
			const provider = createXaaProvider(xaaServers, application);

			provider.signInWith({ access_token: 'new-idp-access', token_type: 'Bearer', id_token: 'new-id-token', refresh_token: 'new-refresh-token' });
			const session = await provider.createSession(['read'], options);

			assert.deepStrictEqual({
				accessToken: session.accessToken,
				storedRefreshTokens: application.tokens.map(token => token.refresh_token),
				exchangedSubjectTokenTypes: xaaServers.exchangedSubjectTokenTypes,
			}, {
				accessToken: 'resource-access',
				// A sign-in only replaces a session that has expired
				storedRefreshTokens: ['refresh-token', 'new-refresh-token'],
				exchangedSubjectTokenTypes: [TOKEN_TYPE_REFRESH_TOKEN, TOKEN_TYPE_ID_TOKEN],
			});
		});
	});

	for (const failure of [new CancellationError(), new Error('Browser authorization failed')]) {
		test(`preserves the final authentication flow error: ${failure.message}`, async () => {
			const provider = createProvider({
				...servers.nonMicrosoft,
				resource,
				onDidOpenUri: () => { throw failure; },
			});
			await assert.rejects(provider.createSession(['read'], {}), error => error === failure);
		});
	}
});

suite('Account Icon Revival', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const iconComponents: UriComponents = { scheme: 'https', authority: 'example.com', path: '/avatar.png', query: '', fragment: '' };

	test('reviveAccountIcon revives a present icon into a URI and leaves a missing icon undefined', () => {
		const withIcon: { id: string; label: string; icon?: UriComponents } = { id: 'account-with-icon', label: 'Has Icon', icon: iconComponents };
		const withoutIcon: { id: string; label: string; icon?: UriComponents } = { id: 'account-without-icon', label: 'No Icon' };

		assert.deepStrictEqual(
			[reviveAccountIcon(withIcon), reviveAccountIcon(withoutIcon)],
			[
				{ ...withIcon, icon: URI.from(iconComponents) },
				{ ...withoutIcon, icon: undefined }
			]
		);
	});
});
