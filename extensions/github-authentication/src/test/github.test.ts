/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { AccountLinks, IAccountLink } from '../common/accountLinks';
import { SecretStorageMemento } from '../common/secretStorageMemento';
import { IGitHubUserInfo } from '../common/gitHubAccount';
import { Log } from '../common/logger';
import { EntraTokenExchangeError, EntraTokenExchangeFailure, IEntraExchangedToken, IEntraLoginOptions, IEntraRenewal, IEntraRenewedToken } from '../entraTokenExchange';
import { GitHubSignInProvider } from '../flows';
import { AuthProviderType, gitHubAccountsNamedBy, GitHubSessionEngine, UriEventHandler } from '../github';
import { IGitHubServer } from '../githubServer';
import { createTestExtensionContext } from './testExtensionContext';
import { TestMemento } from './testMemento';
import { holdNextRead, holdNextWrite, rewriteSameValue, spyOnWrites, TestSecretStorage } from './testSecretStorage';

interface TestGitHubAuthenticationProvider {
	readonly _keychain: {
		getToken(): Promise<string>;
		deleteToken(): Promise<void>;
	};
	readonly _githubServer: {
		getFallbackBaseUri(): vscode.Uri;
		getUserInfo(token: string): Promise<{ id: string; accountName: string; avatarUrl: string | undefined }>;
	};
	readonly _logger: {
		error(message: string): void;
		info(message: string): void;
		trace(message: string): void;
	};
	readSessions(): Promise<vscode.AuthenticationSession[]>;
	storeSessions(sessions: vscode.AuthenticationSession[]): Promise<void>;
}

suite('GitHub session persistence', () => {
	test('does not loop when Codespaces secret storage drops hydrated account data', async () => {
		const storedSessions = JSON.stringify([{
			id: 'session-id',
			scopes: ['repo'],
			accessToken: 'access-token'
		}]);
		let userInfoRequests = 0;
		let secretWrites = 0;
		const secretChangeReads: Promise<vscode.AuthenticationSession[]>[] = [];

		const provider: TestGitHubAuthenticationProvider = Object.assign(Object.create(GitHubSessionEngine.prototype), {
			_keychain: {
				getToken: async () => storedSessions,
				deleteToken: async () => { }
			},
			_githubServer: {
				getFallbackBaseUri: () => vscode.Uri.parse('https://github.com'),
				getUserInfo: async _token => {
					userInfoRequests++;
					return {
						id: 'account-id',
						accountName: 'octocat',
						avatarUrl: 'https://avatars.githubusercontent.com/u/1'
					};
				}
			},
			_logger: {
				error: _message => { },
				info: _message => { },
				trace: _message => { }
			},
			readSessions: GitHubSessionEngine.prototype['readSessions'],
			storeSessions: async _sessions => {
				secretWrites++;
				// Browser secret storage fires a change event for every write. The Codespaces
				// provider then exposes the original accountless session on the next read.
				if (secretWrites === 1) {
					secretChangeReads.push(provider.readSessions());
				}
			}
		} satisfies TestGitHubAuthenticationProvider);

		const sessions = await provider.readSessions();
		await Promise.all(secretChangeReads);

		assert.deepStrictEqual({
			authorizationServer: sessions[0].authorizationServer?.toString(),
			account: {
				id: sessions[0].account.id,
				label: sessions[0].account.label,
				icon: sessions[0].account.icon?.toString()
			},
			userInfoRequests,
			secretWrites
		}, {
			authorizationServer: 'https://github.com/login/oauth',
			account: {
				id: 'account-id',
				label: 'octocat',
				icon: 'https://avatars.githubusercontent.com/u/1'
			},
			userInfoRequests: 1,
			secretWrites: 0
		});
	});
});

/**
 * The sessions brokered through Microsoft, which only ever live in this process: rebuilding them in
 * a window that never had them, renewing them when their token runs out, and letting go of them.
 *
 * Driven through the real `getSessions`, over the real account-link table, with the provider's own
 * state assigned onto its prototype. Constructing one for real needs a full `ExtensionContext`, and
 * calling the private methods one at a time would test the pieces rather than the order they run in,
 * which is where every one of these bugs lives.
 */
function registerMicrosoftBrokeredSessionTests(type: AuthProviderType, baseUri: vscode.Uri, authorizationServer: string): void {

	const STORAGE_KEY = 'github.auth.microsoftAccountLinks';
	const SCOPES = ['read:user', 'repo'];
	const MICROSOFT_ACCOUNT: vscode.AuthenticationSessionAccountInformation = { id: 'entra-oid', label: 'mona@contoso.com' };
	const GITHUB_ACCOUNT: IGitHubUserInfo = { id: '42', accountName: 'mona_contoso', avatarUrl: undefined };
	/** The secret mona's account link is kept under. */
	const MONA_LINK_KEY = `${STORAGE_KEY}/${GITHUB_ACCOUNT.accountName}`;
	const ACCOUNT_LABEL_SUFFIX = type === AuthProviderType.githubEnterprise ? ` - ${baseUri.authority}${baseUri.path.replace(/\/+$/, '')}` : '';
	const GITHUB_ACCOUNT_LABEL = `${GITHUB_ACCOUNT.accountName}${ACCOUNT_LABEL_SUFFIX}`;

	interface ITransientSession {
		readonly session: vscode.AuthenticationSession;
		readonly expiresAt: number;
	}

	/** Just enough of the provider's own state for the paths under test to run against. */
	interface IProviderState {
		_logger: Log;
		_accountLabelSuffix: string | undefined;
		_accountLinks: AccountLinks;
		_accountsSeen: Set<string>;
		_persistedSessionsPromise: Promise<vscode.AuthenticationSession[]>;
		_transientSessions: Map<string, ITransientSession>;
		_renewals: Map<string, Promise<vscode.AuthenticationSession | undefined>>;
		_restores: Map<string, Promise<vscode.AuthenticationSession | undefined>>;
		_restoresTried: Set<string>;
		_microsoftGeneration: number;
		_microsoft: { getAccounts(): Promise<vscode.AuthenticationSessionAccountInformation[]> };
		_githubServer: {
			getFallbackBaseUri(): vscode.Uri;
			loginWithMicrosoft: IGitHubServer['loginWithMicrosoft'];
			renewWithMicrosoft: IGitHubServer['renewWithMicrosoft'];
			sendAdditionalTelemetryInfo(session: vscode.AuthenticationSession): Promise<void>;
		};
		_sessionChangeEmitter: { fire(e: vscode.AuthenticationProviderAuthenticationSessionsChangeEvent): void };
	}

	/** The provider's own methods a test runs directly, the way the provider's events run them. */
	interface IProviderMethods {
		evictUnreachable(): Promise<void>;
	}

	interface IHarness {
		readonly provider: GitHubSessionEngine;
		readonly state: IProviderState & IProviderMethods;
		readonly secrets: TestSecretStorage;
		readonly accountLinks: AccountLinks;
		/** Every renewal the provider put on the wire, in order. */
		readonly renewals: IEntraRenewal[];
		/** Every interactive Microsoft exchange the provider put on the wire, in order. */
		readonly logins: Array<{ readonly scopes: readonly string[]; readonly options: IEntraLoginOptions | undefined }>;
		/** What the provider told VS Code changed, as `verb account` for each session. */
		readonly announced: string[];
		/** The sessions still held in memory, as `account until` for each. */
		heldSessions(): string[];
	}

	let logger: Log;

	suiteSetup(() => {
		logger = new Log(type);
	});

	function sessionFor(account: string, id: string, accessToken: string): vscode.AuthenticationSession {
		return { id, accessToken, account: { id: '42', label: `${account}${ACCOUNT_LABEL_SUFFIX}` }, scopes: SCOPES, authorizationServer: vscode.Uri.parse(authorizationServer) };
	}

	function createHarness(overrides: {
		/** Rows already remembered, as `[Microsoft account, GitHub account]`. */
		links?: readonly (readonly [string, vscode.AuthenticationSessionAccountInformation])[];
		persisted?: readonly vscode.AuthenticationSession[];
		/** Sessions already held in memory, and how long each has left in milliseconds. */
		transient?: readonly (readonly [vscode.AuthenticationSession, number])[];
		serverBaseUri?: vscode.Uri;
		microsoftAccounts?: (call: number) => vscode.AuthenticationSessionAccountInformation[];
		login?: (call: number, scopes: readonly string[], options: IEntraLoginOptions | undefined) => Promise<IEntraExchangedToken>;
		renew?: (call: number, renewal: IEntraRenewal) => Promise<IEntraRenewedToken>;
	} = {}): IHarness {
		const logins: Array<{ scopes: readonly string[]; options: IEntraLoginOptions | undefined }> = [];
		const renewals: IEntraRenewal[] = [];
		const announced: string[] = [];
		const secrets = new TestSecretStorage();
		const accountLinks = new AccountLinks(new SecretStorageMemento(secrets, `${STORAGE_KEY}/`, logger), logger);
		const transientSessions = new Map<string, ITransientSession>(
			(overrides.transient ?? []).map(([session, remaining]) => [session.id, { session, expiresAt: Date.now() + remaining }]));
		let microsoftReads = 0;

		const state: IProviderState = {
			_logger: logger,
			_accountLabelSuffix: ACCOUNT_LABEL_SUFFIX || undefined,
			_accountLinks: accountLinks,
			_accountsSeen: new Set<string>(),
			_persistedSessionsPromise: Promise.resolve([...overrides.persisted ?? []]),
			_transientSessions: transientSessions,
			_renewals: new Map(),
			_restores: new Map(),
			_restoresTried: new Set(),
			_microsoftGeneration: 0,
			_microsoft: {
				getAccounts: async () => overrides.microsoftAccounts?.(microsoftReads++) ?? [MICROSOFT_ACCOUNT]
			},
			_githubServer: {
				getFallbackBaseUri: () => overrides.serverBaseUri ?? baseUri,
				loginWithMicrosoft: async (scopes, options) => {
					logins.push({ scopes, options });
					const exchanged = overrides.login
						? await overrides.login(logins.length - 1, scopes, options)
						: { token: `gho_login_${logins.length}`, expiresAfter: 7_200_000, account: GITHUB_ACCOUNT };
					return { ...exchanged, authorizationServer: vscode.Uri.parse(authorizationServer) };
				},
				renewWithMicrosoft: async renewal => {
					renewals.push(renewal);
					const renewed = overrides.renew
						? await overrides.renew(renewals.length - 1, renewal)
						: { token: `gho_${renewals.length}`, expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
					return { ...renewed, authorizationServer: vscode.Uri.parse(authorizationServer) };
				},
				sendAdditionalTelemetryInfo: async () => { }
			},
			_sessionChangeEmitter: {
				fire: e => {
					for (const [verb, sessions] of [['added', e.added], ['removed', e.removed], ['changed', e.changed]] as const) {
						assert.deepStrictEqual(sessions?.map(session => session.authorizationServer?.toString()), sessions?.map(() => authorizationServer));
						announced.push(...(sessions ?? []).map(session => `${verb} ${session.account.label}`));
					}
				}
			}
		};

		// One object, reached two ways: the provider's own methods run against exactly the state a
		// test reads and writes, rather than against a copy of it.
		const provider = Object.assign(Object.create(GitHubSessionEngine.prototype), state);
		return {
			provider: provider as GitHubSessionEngine,
			state: provider as IProviderState & IProviderMethods,
			secrets,
			accountLinks,
			logins,
			renewals,
			announced,
			heldSessions: () => [...transientSessions.values()]
				.map(held => `${held.session.account.label} ${held.expiresAt > Date.now() ? 'live' : 'expired'}`)
				.sort()
		};
	}

	test('host labels preserve broker identity, restoration and native account-link names', async () => {
		const harness = createHarness({
			renew: async (_call, renewal) => ({
				token: 'gho_restored', expiresAfter: 7_200_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES
			})
		});
		await harness.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
		const [restored] = await harness.provider.getSessions([...SCOPES], {});
		const [queried] = await harness.provider.getSessions([...SCOPES], { account: restored.account });
		const [cached] = await harness.provider.getCachedSessions();
		const links = await harness.accountLinks.linkedAccounts();
		await harness.provider.removeSession(restored.id);
		assert.deepStrictEqual({
			accountId: restored.account.id,
			label: restored.account.label,
			queriedId: queried.id,
			cachedId: cached.id,
			cachedLabel: cached.account.label,
			restores: harness.renewals.length,
			linkedNames: links?.map(link => link.gitHubAccountLabel),
			remainingLinks: await harness.accountLinks.linkedAccounts()
		}, {
			accountId: GITHUB_ACCOUNT.id,
			label: GITHUB_ACCOUNT_LABEL,
			queriedId: restored.id,
			cachedId: restored.id,
			cachedLabel: GITHUB_ACCOUNT_LABEL,
			restores: 1,
			linkedNames: [GITHUB_ACCOUNT.accountName],
			remainingLinks: []
		});
	});

	test('host labels do not interfere with renewing expired broker sessions', async () => {
		const oldSession = sessionFor(GITHUB_ACCOUNT.accountName, 'native-session-id', 'expired-token');
		const harness = createHarness({ transient: [[oldSession, -1]] });
		await harness.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
		const [renewed] = await harness.provider.getSessions([...SCOPES], { account: { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT_LABEL } });
		assert.deepStrictEqual({
			id: renewed.id,
			account: renewed.account,
			renewals: harness.renewals.map(request => ({ id: request.gitHubAccountId, microsoftAccount: request.microsoftAccount.label }))
		}, {
			id: 'native-session-id',
			account: { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT_LABEL },
			renewals: [{ id: GITHUB_ACCOUNT.id, microsoftAccount: MICROSOFT_ACCOUNT.label }]
		});
	});

	test('publishes the lifetime reported by an interactive Microsoft exchange', async () => {
		const harness = createHarness();

		const session = await harness.provider.createSession(SCOPES, { provider: GitHubSignInProvider.Microsoft });

		assert.deepStrictEqual({
			token: session.accessToken,
			authorizationServer: session.authorizationServer?.toString(),
			expiresAfter: session.expiresAfter,
			logins: harness.logins,
			announced: harness.announced,
		}, {
			token: 'gho_login_1',
			authorizationServer,
			expiresAfter: 7_200_000,
			logins: [{ scopes: SCOPES, options: { microsoftAccount: undefined } }],
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`],
		});
	});

	async function withLink(harness: IHarness): Promise<IHarness> {
		await harness.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
		// Storage tells of the write, so the link is read back once, as the window that confirmed it does.
		await harness.accountLinks.linkedAccounts();
		return harness;
	}

	test('cached session inventory does not renew or restore Microsoft sessions', async () => {
		const cached = sessionFor('cached', 'cached-session', 'cached-token');
		const expired = sessionFor(GITHUB_ACCOUNT.accountName, 'expired-session', 'expired-token');
		const harness = await withLink(createHarness({ persisted: [cached], transient: [[expired, -1]] }));
		const sessions = await harness.provider.getCachedSessions();
		assert.deepStrictEqual({
			sessions: sessions.map(session => ({ id: session.id, accessToken: session.accessToken })),
			renewals: harness.renewals,
			logins: harness.logins,
			announced: harness.announced
		}, {
			sessions: [{ id: 'cached-session', accessToken: 'cached-token' }, { id: 'expired-session', accessToken: 'expired-token' }],
			renewals: [], logins: [], announced: []
		});
	});

	test('uses the issuer returned with Microsoft tokens during creation, restoration, and renewal', async () => {
		const serverBaseUri = vscode.Uri.parse('https://unrelated.example');
		const interactive = createHarness({ serverBaseUri });
		const created = await interactive.provider.createSession(SCOPES, { provider: GitHubSignInProvider.Microsoft });
		const restored = await (await withLink(createHarness({ serverBaseUri }))).provider.getSessions(SCOPES);
		const oldSession = { ...sessionFor('mona_contoso', 'expiring', 'gho_stale'), authorizationServer: vscode.Uri.parse('https://old.example/login/oauth') };
		const renewed = await (await withLink(createHarness({ serverBaseUri, transient: [[oldSession, 0]] }))).provider.getSessions(SCOPES);

		assert.deepStrictEqual([created, ...restored, ...renewed].map(session => session.authorizationServer?.toString()), [
			authorizationServer, authorizationServer, authorizationServer
		]);
	});

	test('creates Microsoft sessions with provenance and retains it on sign-out', async () => {
		const harness = await withLink(createHarness());
		const session = await harness.provider.createSession(SCOPES, { provider: GitHubSignInProvider.Microsoft });
		const native = harness.state._transientSessions.get(session.id)!.session;
		await harness.provider.removeSession(session.id);
		assert.deepStrictEqual({
			authorizationServer: session.authorizationServer?.toString(),
			nativeAuthorizationServer: native.authorizationServer?.toString(),
			sameSession: session === native,
			account: session.account,
			nativeAccount: native.account,
			announced: harness.announced,
			links: await harness.accountLinks.linkedAccounts(),
			remaining: await harness.provider.getSessions(SCOPES)
		}, {
			authorizationServer,
			nativeAuthorizationServer: authorizationServer,
			sameSession: true,
			account: native.account,
			nativeAccount: native.account,
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`, `removed ${GITHUB_ACCOUNT_LABEL}`],
			links: [],
			remaining: []
		});
	});

	test('expired Microsoft sessions publish removal provenance without erasing account links', async () => {
		const harness = await withLink(createHarness({
			transient: [[sessionFor('mona_contoso', 'expired', 'gho_expired'), -1]],
			renew: async () => { throw new EntraTokenExchangeError(EntraTokenExchangeFailure.Network, 'offline'); }
		}));
		assert.deepStrictEqual({
			sessions: await harness.provider.getSessions(SCOPES),
			announced: harness.announced,
			held: harness.heldSessions(),
			links: (await harness.accountLinks.linkedAccounts())?.length
		}, {
			sessions: [],
			announced: [`removed ${GITHUB_ACCOUNT_LABEL}`],
			held: [],
			links: 1
		});
	});

	test('rebuilds a remembered account in a window that never had the session', async () => {
		const harness = await withLink(createHarness());

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			// The token never survives a reload; the row recording what the user agreed to does, and
			// that is enough to mint the session again with nothing shown to them.
			accounts: sessions.map(session => session.account.label),
			authorizationServers: sessions.map(session => session.authorizationServer?.toString()),
			scopes: sessions.map(session => session.scopes),
			renewals: harness.renewals,
			announced: harness.announced,
			held: harness.heldSessions(),
			hasUsableLifetime: sessions.every(session => session.expiresAfter !== undefined && session.expiresAfter > 0 && session.expiresAfter <= 3_600_000),
		}, {
			accounts: [GITHUB_ACCOUNT_LABEL],
			authorizationServers: [authorizationServer],
			scopes: [SCOPES],
			renewals: [{ scopes: SCOPES, gitHubAccountId: '42', microsoftAccount: MICROSOFT_ACCOUNT }],
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`],
			held: [`${GITHUB_ACCOUNT_LABEL} live`],
			hasUsableLifetime: true
		});
	});

	test('recomputes the remaining lifetime of a cached Microsoft-brokered session', async () => {
		const session = sessionFor('mona_contoso', 'cached', 'gho_cached');
		const harness = await withLink(createHarness({
			transient: [[session, 2 * 60 * 60 * 1000]]
		}));

		const [resolved] = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			authorizationServer: resolved.authorizationServer?.toString(),
			hasUsableLifetime: resolved.expiresAfter !== undefined && resolved.expiresAfter > 3_600_000 && resolved.expiresAfter <= 7_200_000
		}, { authorizationServer, hasUsableLifetime: true });
	});

	test('keeps what the user agreed to when a restore fails for a reason that says nothing about who they are', async () => {
		const ambiguous = async (failure: EntraTokenExchangeFailure) => {
			const harness = await withLink(createHarness({
				renew: async () => { throw new EntraTokenExchangeError(failure, 'nope'); }
			}));
			await harness.provider.getSessions(SCOPES);
			// A read happens constantly and from several callers at once, so a failure that cannot be
			// acted on must not put two round trips on the wire every time.
			await harness.provider.getSessions(SCOPES);
			return { rows: (await harness.accountLinks.linkedAccounts())?.length, attempts: harness.renewals.length };
		};

		assert.deepStrictEqual({
			unmappedOrUnreachable: await ambiguous(EntraTokenExchangeFailure.Identity),
			network: await ambiguous(EntraTokenExchangeFailure.Network)
		}, {
			// `Identity` covers an unmapped account, a rejected grant and a `GET /user` that could not
			// be reached. None of them say the row points at the wrong person, and the row is shared
			// by every window, so dropping it on one would sign the user out everywhere for good.
			unmappedOrUnreachable: { rows: 1, attempts: 1 },
			network: { rows: 1, attempts: 1 }
		});
	});

	test('forgets what the user agreed to only when GitHub answers for somebody else', async () => {
		const harness = await withLink(createHarness({
			renew: async () => { throw new EntraTokenExchangeError(EntraTokenExchangeFailure.AccountMismatch, 'somebody else'); }
		}));

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			sessions: sessions.length,
			// The one failure that positively names a different account. The row describes an identity
			// the user never agreed to, so keeping it would leave every later restore reaching for the
			// wrong person.
			rows: await harness.accountLinks.linkedAccounts()
		}, {
			sessions: 0,
			rows: []
		});
	});

	/** Mona's GitHub account, renamed since the link was confirmed: the same id under a new login. */
	const RENAMED: IGitHubUserInfo = { id: GITHUB_ACCOUNT.id, accountName: 'mona_renamed', avatarUrl: 'https://avatars.example/42' };

	/** A link for mona, whose exchange answers with her account under its new login. */
	function renamedSinceAgreed(): Promise<IHarness> {
		return withLink(createHarness({
			renew: async (_call, renewal) => ({ token: 'gho_renamed', expiresAfter: 7_200_000, account: RENAMED, scopes: renewal.scopes ?? SCOPES })
		}));
	}

	/** The keys under the links prefix the double was asked to store or delete. */
	function linkWrites(harness: IHarness): () => string[] {
		const writes = spyOnWrites(harness.secrets);
		return () => writes().filter(key => key.startsWith(STORAGE_KEY));
	}

	test('a session restored for an account renamed since its link was confirmed keeps the login of its link', async () => {
		const harness = await renamedSinceAgreed();
		const writes = linkWrites(harness);

		const first = await harness.provider.getSessions(SCOPES);
		const second = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			first: first.map(session => ({ id: session.account.id, label: session.account.label, icon: session.account.icon?.toString() })),
			secondIsTheSame: second.length === 1 && second[0].id === first[0]?.id,
			renewals: harness.renewals.length,
			announced: harness.announced,
			held: harness.heldSessions(),
			linkWrites: writes()
		}, {
			// The id and the avatar are GitHub's answer; only the name is the link's.
			first: [{ id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT_LABEL, icon: RENAMED.avatarUrl }],
			secondIsTheSame: true,
			renewals: 1,
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`],
			held: [`${GITHUB_ACCOUNT_LABEL} live`],
			linkWrites: []
		});
	});

	test('signing out of a session restored for a renamed account removes its link', async () => {
		const harness = await renamedSinceAgreed();
		const restored = await harness.provider.getSessions(SCOPES);
		const writes = linkWrites(harness);

		await Promise.all(restored.map(session => harness.provider.removeSession(session.id)));
		const next = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			signedOut: restored.length,
			linkWrites: writes(),
			link: await harness.secrets.get(MONA_LINK_KEY),
			next: next.length,
			renewals: harness.renewals.length
		}, {
			signedOut: 1,
			linkWrites: [MONA_LINK_KEY],
			link: undefined,
			next: 0,
			renewals: 1
		});
	});

	test('a request naming a renamed account by the login of its link is answered with the restored session', async () => {
		const harness = await renamedSinceAgreed();
		// As VS Code asks for an account it remembers being preferred.
		const account = { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT_LABEL };

		const first = await harness.provider.getSessions(SCOPES, { account });
		const second = await harness.provider.getSessions(SCOPES, { account });

		assert.deepStrictEqual({
			first: first.map(session => session.account.label),
			secondIsTheSame: second.length === 1 && second[0].id === first[0]?.id,
			renewals: harness.renewals.length,
			announced: harness.announced
		}, {
			first: [GITHUB_ACCOUNT_LABEL],
			secondIsTheSame: true,
			renewals: 1,
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`]
		});
	});

	test('a request naming a Microsoft account is answered with the GitHub account linked through it and no other, restored with nothing shown', async () => {
		const harness = createHarness({
			microsoftAccounts: () => [MICROSOFT_ACCOUNT, HUBOT_MICROSOFT_ACCOUNT],
			// Longer than the renewal window, so that the second request is answered without one.
			renew: async (_call, renewal) => ({ token: 'gho_restored', expiresAfter: 7_200_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES })
		});
		// A link through another Microsoft account, which the request does not name.
		await harness.accountLinks.link(HUBOT_MICROSOFT_ACCOUNT.label, { id: HUBOT.id, label: HUBOT.accountName });
		await withLink(harness);

		const first = await harness.provider.getSessions(SCOPES, { account: MICROSOFT_ACCOUNT });
		const second = await harness.provider.getSessions(SCOPES, { account: MICROSOFT_ACCOUNT });

		assert.deepStrictEqual({
			first: first.map(session => session.account.label),
			secondIsTheSame: second.length === 1 && second[0].id === first[0]?.id,
			renewals: harness.renewals.length,
			announced: harness.announced
		}, {
			first: [GITHUB_ACCOUNT_LABEL],
			secondIsTheSame: true,
			renewals: 1,
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`]
		});
	});

	test('a request naming a Microsoft account is answered with the held session of the GitHub account linked through it', async () => {
		const harness = await withLink(createHarness({
			transient: [[sessionFor(GITHUB_ACCOUNT.accountName, 'usable', 'gho_usable'), 2 * 60 * 60 * 1000]]
		}));

		const sessions = await harness.provider.getSessions(SCOPES, { account: MICROSOFT_ACCOUNT });

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			renewals: harness.renewals.length,
			announced: harness.announced
		}, {
			sessions: ['gho_usable'],
			renewals: 0,
			announced: []
		});
	});

	test('a request naming a signed out Microsoft account is answered with a stored sign in of the GitHub account linked through it', async () => {
		const harness = await withLink(createHarness({
			persisted: [sessionFor(GITHUB_ACCOUNT.accountName, 'stored', 'gho_stored')],
			microsoftAccounts: () => []
		}));

		const sessions = await harness.provider.getSessions(SCOPES, { account: MICROSOFT_ACCOUNT });

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			renewals: harness.renewals.length,
			announced: harness.announced
		}, {
			sessions: ['gho_stored'],
			renewals: 0,
			announced: []
		});
	});

	test('a request naming a Microsoft account is answered with nothing when the account links cannot be read', async () => {
		const harness = await withLink(createHarness({
			transient: [[sessionFor(GITHUB_ACCOUNT.accountName, 'usable', 'gho_usable'), 2 * 60 * 60 * 1000]]
		}));
		// Another window writes the same link, so it is read again, and that read fails.
		await rewriteSameValue(harness.secrets, MONA_LINK_KEY);
		sinon.stub(harness.secrets, 'get').withArgs(MONA_LINK_KEY).rejects(new Error('the keychain is locked'));

		const sessions = await harness.provider.getSessions(SCOPES, { account: MICROSOFT_ACCOUNT });

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			renewals: harness.renewals.length,
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			sessions: [],
			renewals: 0,
			announced: [],
			held: [`${GITHUB_ACCOUNT_LABEL} live`]
		});
	});

	test('a Microsoft sign in naming a signed in Microsoft account exchanges with that account', async () => {
		const harness = createHarness();

		await harness.provider.createSession(SCOPES, { provider: GitHubSignInProvider.Microsoft, account: MICROSOFT_ACCOUNT });

		assert.deepStrictEqual({
			logins: harness.logins,
			announced: harness.announced
		}, {
			logins: [{ scopes: SCOPES, options: { microsoftAccount: MICROSOFT_ACCOUNT } }],
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`]
		});
	});

	test('a Microsoft sign in naming a GitHub account exchanges with the Microsoft account it is linked through', async () => {
		const harness = await withLink(createHarness());

		await harness.provider.createSession(SCOPES, { provider: GitHubSignInProvider.Microsoft, account: { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT_LABEL } });

		assert.deepStrictEqual({
			logins: harness.logins,
			announced: harness.announced
		}, {
			logins: [{ scopes: SCOPES, options: { microsoftAccount: MICROSOFT_ACCOUNT } }],
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`]
		});
	});

	test('throws away a restored token when its Microsoft account was signed out while it was in flight', async () => {
		const harness: IHarness = await withLink(createHarness({
			// Signed in when the restore reads the list, gone by the time it has a token to publish.
			microsoftAccounts: call => call === 0 ? [MICROSOFT_ACCOUNT] : [],
			// The sign out lands while the exchange is on the wire, which is exactly the window the
			// eviction it triggers cannot see, because the session does not exist yet.
			renew: async (_call, renewal) => {
				harness.state._microsoftGeneration++;
				return { token: 'gho_late', expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
			}
		}));

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			// Publishing it would hand back an account the user has just removed the only way in to,
			// and that nothing can renew.
			sessions: sessions.length,
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			sessions: 0,
			announced: [],
			held: []
		});
	});

	test('throws away a token minted from an account link that was removed while it was in flight', async () => {
		// The sign out can happen in any window, so the only thing this one can rely on is the link
		// itself having gone by the time the token arrives.
		const restoring: IHarness = await withLink(createHarness({
			renew: async (call, renewal) => {
				if (call === 0) {
					await restoring.accountLinks.unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
				}
				return { token: 'gho_late', expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
			}
		}));
		const restored = await restoring.provider.getSessions(SCOPES);
		const restoredAnnounced = [...restoring.announced];
		// Not a restore that failed, so confirming the account again is enough to mint it.
		await withLink(restoring);
		const afterAgreeingAgain = await restoring.provider.getSessions(SCOPES);

		const renewing: IHarness = await withLink(createHarness({
			transient: [[sessionFor(GITHUB_ACCOUNT.accountName, 'expired', 'gho_stale'), -1]],
			renew: async (_call, renewal) => {
				await renewing.accountLinks.unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
				return { token: 'gho_late', expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
			}
		}));
		const renewed = await renewing.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			restore: { sessions: restored.length, announced: restoredAnnounced, afterAgreeingAgain: afterAgreeingAgain.map(session => session.account.label) },
			renewal: { sessions: renewed.length, announced: renewing.announced, held: renewing.heldSessions() }
		}, {
			restore: { sessions: 0, announced: [], afterAgreeingAgain: [GITHUB_ACCOUNT_LABEL] },
			renewal: { sessions: 0, announced: [`removed ${GITHUB_ACCOUNT_LABEL}`], held: [] }
		});
	});

	/** The account links as another window has them: its own memento over the same storage. */
	function anotherWindowsLinks(harness: IHarness): AccountLinks {
		return new AccountLinks(new SecretStorageMemento(harness.secrets, `${STORAGE_KEY}/`, logger), logger);
	}

	const HUBOT_MICROSOFT_ACCOUNT = { id: 'hubot-oid', label: 'hubot@contoso.com' };
	const HUBOT: IGitHubUserInfo = { id: '7', accountName: 'hubot_contoso', avatarUrl: undefined };

	/** Mona's session, usable for longer than the renewal window, and a link for hubot with no session, so a request restores hubot. */
	async function monaHeldWhileHubotRestores(renew: (harness: IHarness) => Promise<void>): Promise<IHarness> {
		const harness: IHarness = createHarness({
			microsoftAccounts: () => [MICROSOFT_ACCOUNT, HUBOT_MICROSOFT_ACCOUNT],
			transient: [[sessionFor(GITHUB_ACCOUNT.accountName, 'usable', 'gho_usable'), 2 * 60 * 60 * 1000]],
			renew: async (_call, renewal) => {
				await renew(harness);
				return { token: 'gho_hubot', expiresAfter: 7_200_000, account: HUBOT, scopes: renewal.scopes ?? SCOPES };
			}
		});
		await harness.accountLinks.link(HUBOT_MICROSOFT_ACCOUNT.label, { id: HUBOT.id, label: HUBOT.accountName });
		return withLink(harness);
	}

	test('nothing but a confirmation stores an account link: not a restore, a renewal, a sign out or a proven mismatch', async () => {
		const harness: IHarness = createHarness({
			microsoftAccounts: () => [MICROSOFT_ACCOUNT, HUBOT_MICROSOFT_ACCOUNT],
			renew: async (_call, renewal) => {
				if (renewal.microsoftAccount.label === HUBOT_MICROSOFT_ACCOUNT.label) {
					throw new EntraTokenExchangeError(EntraTokenExchangeFailure.AccountMismatch, 'somebody else');
				}
				// Inside the renewal window, so that the next request renews it.
				return { token: `gho_${harness.renewals.length}`, expiresAfter: 30 * 60 * 1000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
			}
		});
		await harness.accountLinks.link(HUBOT_MICROSOFT_ACCOUNT.label, { id: HUBOT.id, label: HUBOT.accountName });
		await withLink(harness);
		const stores = sinon.spy(harness.secrets, 'store');

		// Restores mona, and proves that hubot's link points at somebody else.
		const [restored] = await harness.provider.getSessions(SCOPES);
		// Renews mona.
		await harness.provider.getSessions(SCOPES);
		await harness.provider.removeSession(restored.id);

		assert.deepStrictEqual({
			renewals: harness.renewals.map(renewal => renewal.gitHubAccountId).sort(),
			linkStores: stores.getCalls().filter(call => call.args[0].startsWith(STORAGE_KEY)).length,
			links: await harness.accountLinks.linkedAccounts()
		}, {
			renewals: [GITHUB_ACCOUNT.id, GITHUB_ACCOUNT.id, HUBOT.id],
			linkStores: 0,
			links: []
		});
	});

	test('a session whose renewal was refused because another window removed its link is not answered, even with time left', async () => {
		const harness: IHarness = await withLink(createHarness({
			// Inside the renewal window, and not run out.
			transient: [[sessionFor(GITHUB_ACCOUNT.accountName, 'expiring', 'gho_expiring'), 30 * 60 * 1000]],
			renew: async (_call, renewal) => {
				await anotherWindowsLinks(harness).unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
				return { token: 'gho_late', expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
			}
		}));

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			sessions: [],
			announced: [`removed ${GITHUB_ACCOUNT_LABEL}`],
			held: []
		});
	});

	test('a usable session whose link another window removes while a restore for another account is under way is not answered', async () => {
		const harness = await monaHeldWhileHubotRestores(async harness => {
			await anotherWindowsLinks(harness).unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
		});

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			sessions: ['gho_hubot'],
			announced: [`added hubot_contoso${ACCOUNT_LABEL_SUFFIX}`, `removed ${GITHUB_ACCOUNT_LABEL}`],
			held: [`hubot_contoso${ACCOUNT_LABEL_SUFFIX} live`]
		});
	});

	test('a usable session whose link another window removes while the request reads another account\'s link at its end is not answered', async () => {
		const harness = await monaHeldWhileHubotRestores(async () => { });
		const hubotLinkKey = `${STORAGE_KEY}/${HUBOT.accountName}`;
		const announce = harness.state._sessionChangeEmitter.fire;
		const announcing = sinon.stub(harness.state._sessionChangeEmitter, 'fire').callsFake(e => {
			announce(e);
			announcing.restore();
			// As the restore is announced another window writes hubot's link again, so the request's
			// last look at the links reads it from storage.
			void harness.secrets.store(hubotLinkKey, JSON.stringify({ microsoftAccountLabel: HUBOT_MICROSOFT_ACCOUNT.label, gitHubAccountLabel: HUBOT.accountName, gitHubAccountId: HUBOT.id }, undefined, 1));
		});
		const held = holdNextRead(harness.secrets, hubotLinkKey);

		const request = harness.provider.getSessions(SCOPES);
		await held.started;
		// While that read is under way, another window signs out of mona.
		await harness.secrets.delete(MONA_LINK_KEY);
		held.release();
		const sessions = await request;

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			sessions: ['gho_hubot'],
			announced: [`added hubot_contoso${ACCOUNT_LABEL_SUFFIX}`, `removed ${GITHUB_ACCOUNT_LABEL}`],
			held: [`hubot_contoso${ACCOUNT_LABEL_SUFFIX} live`]
		});
	});

	test('account links that cannot be read once a request has done its work drop nothing from the answer', async () => {
		const harness = await monaHeldWhileHubotRestores(async harness => {
			// Another window writes the same link, so it is read again, and from now on that read fails.
			await rewriteSameValue(harness.secrets, MONA_LINK_KEY);
			sinon.stub(harness.secrets, 'get').withArgs(MONA_LINK_KEY).rejects(new Error('the keychain is locked'));
		});

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			// The restore cannot show its link still holds, so it is not published; mona's session stays.
			sessions: ['gho_usable'],
			announced: [],
			held: [`${GITHUB_ACCOUNT_LABEL} live`]
		});
	});

	test('a session dropped while a request does its work is not answered, even when the account links cannot be read at the end', async () => {
		const signedIn = [MICROSOFT_ACCOUNT, HUBOT_MICROSOFT_ACCOUNT];
		const harness: IHarness = createHarness({
			microsoftAccounts: () => [...signedIn],
			transient: [[sessionFor(GITHUB_ACCOUNT.accountName, 'usable', 'gho_usable'), 2 * 60 * 60 * 1000]],
			renew: async (_call, renewal) => {
				// Mona's Microsoft account is signed out while hubot is restored, the way the
				// provider's own event does it, which drops her session; from then on the links cannot be read.
				signedIn.splice(signedIn.indexOf(MICROSOFT_ACCOUNT), 1);
				harness.state._microsoftGeneration++;
				await harness.state.evictUnreachable();
				await rewriteSameValue(harness.secrets, MONA_LINK_KEY);
				sinon.stub(harness.secrets, 'get').withArgs(MONA_LINK_KEY).rejects(new Error('the keychain is locked'));
				return { token: 'gho_hubot', expiresAfter: 7_200_000, account: HUBOT, scopes: renewal.scopes ?? SCOPES };
			}
		});
		await harness.accountLinks.link(HUBOT_MICROSOFT_ACCOUNT.label, { id: HUBOT.id, label: HUBOT.accountName });
		await withLink(harness);

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			sessions: sessions.map(session => session.accessToken),
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			// What is still held does not depend on the links, so the dropped session is not answered.
			sessions: [],
			announced: [`removed ${GITHUB_ACCOUNT_LABEL}`],
			held: []
		});
	});

	test('a session from an ordinary sign in is answered whether or not the account links change during the request', async () => {
		const persisted = sessionFor('octocat', 'persisted', 'gho_persisted');
		const quiet = createHarness({ persisted: [persisted] });
		const changing: IHarness = await withLink(createHarness({
			persisted: [persisted],
			renew: async (_call, renewal) => {
				await anotherWindowsLinks(changing).unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
				return { token: 'gho_late', expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
			}
		}));

		const answered = {
			quiet: (await quiet.provider.getSessions(SCOPES)).map(session => session.accessToken),
			changing: (await changing.provider.getSessions(SCOPES)).map(session => session.accessToken)
		};

		assert.deepStrictEqual({ answered, renewals: changing.renewals.length, announced: changing.announced }, {
			answered: { quiet: ['gho_persisted'], changing: ['gho_persisted'] },
			// The restore for mona was made, and refused because her link went while it was under way.
			renewals: 1,
			announced: []
		});
	});

	/**
	 * Holds the next read of the account links open and, while it is, signs out of the Microsoft
	 * account the way the provider's own event does. The read then answers with the link still
	 * there, because signing out of Microsoft removes no link. Resolves once the eviction has run.
	 */
	function signOutOfMicrosoftDuringNextLinksRead(harness: IHarness, signedIn: vscode.AuthenticationSessionAccountInformation[]): Promise<void> {
		return new Promise<void>(resolve => {
			const read = sinon.stub(harness.secrets, 'get').callsFake(async key => {
				read.restore();
				const stored = await harness.secrets.get(key);
				signedIn.length = 0;
				harness.state._microsoftGeneration++;
				harness.state._restoresTried.clear();
				resolve(harness.state.evictUnreachable());
				return stored;
			});
		});
	}

	/** An exchange after which the account links are read again, as after another window writes the same links. */
	function renewThenForgetLinks(harness: () => IHarness) {
		return async (_call: number, renewal: IEntraRenewal): Promise<IEntraRenewedToken> => {
			const links = await harness().accountLinks.linkedAccounts();
			for (const link of links ?? []) {
				await harness().secrets.store(`${STORAGE_KEY}/${link.gitHubAccountLabel}`, JSON.stringify(link, undefined, 1));
			}
			return { token: 'gho_late', expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
		};
	}

	test('throws away a restored token when its Microsoft account is signed out while its account link is read', async () => {
		const signedIn = [MICROSOFT_ACCOUNT];
		const harness: IHarness = await withLink(createHarness({
			microsoftAccounts: () => [...signedIn],
			renew: renewThenForgetLinks(() => harness)
		}));
		const signedOut = signOutOfMicrosoftDuringNextLinksRead(harness, signedIn);

		const sessions = await harness.provider.getSessions(SCOPES);
		await signedOut;

		assert.deepStrictEqual({
			sessions: sessions.length,
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			sessions: 0,
			announced: [],
			held: []
		});
	});

	test('throws away a renewed token when its Microsoft account is signed out while its account link is read', async () => {
		const signedIn = [MICROSOFT_ACCOUNT];
		const harness: IHarness = await withLink(createHarness({
			transient: [[sessionFor(GITHUB_ACCOUNT.accountName, 'expired', 'gho_stale'), -1]],
			microsoftAccounts: () => [...signedIn],
			renew: renewThenForgetLinks(() => harness)
		}));
		const signedOut = signOutOfMicrosoftDuringNextLinksRead(harness, signedIn);

		const sessions = await harness.provider.getSessions(SCOPES);
		await signedOut;

		assert.deepStrictEqual({
			sessions: sessions.length,
			announced: harness.announced,
			held: harness.heldSessions()
		}, {
			sessions: 0,
			// Gone, as the sign out said, and not brought back as a changed session.
			announced: [`removed ${GITHUB_ACCOUNT_LABEL}`],
			held: []
		});
	});

	test('a restored session whose account link is removed while the Microsoft account list is read is dropped before the request answers', async () => {
		const harness: IHarness = await withLink(createHarness({
			renew: async (_call, renewal) => {
				// The list moved while the exchange was on the wire, so the check after it reads the list.
				harness.state._microsoftGeneration++;
				return { token: 'gho_late', expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES };
			}
		}));
		let microsoftReads = 0;
		harness.state._microsoft = {
			getAccounts: async () => {
				// The first read is the restore's own; the second is the check after the exchange.
				if (microsoftReads++ === 1) {
					await harness.accountLinks.unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
				}
				return [MICROSOFT_ACCOUNT];
			}
		};

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			sessions: sessions.length,
			announced: harness.announced,
			held: harness.heldSessions(),
			microsoftReads
		}, {
			sessions: 0,
			// The link was checked before the list was read, so the session is published, and the
			// request's own check of the links at its end drops it again.
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`, `removed ${GITHUB_ACCOUNT_LABEL}`],
			held: [],
			microsoftReads: 2
		});
	});

	test('throws away a restored token when its account link cannot be read at the check, and restores it at the next request', async () => {
		const harness: IHarness = await withLink(createHarness({
			renew: async (call, renewal) => {
				const renewed = await renewThenForgetLinks(() => harness)(call, renewal);
				if (call === 0) {
					// The links are no longer held, so the check reads them, and that read fails.
					const read = sinon.stub(harness.secrets, 'get');
					read.withArgs(MONA_LINK_KEY).onFirstCall().rejects(new Error('the keychain is locked'));
					read.callThrough();
				}
				return renewed;
			}
		}));

		const sessions = await harness.provider.getSessions(SCOPES);
		const atFailedCheck = { sessions: sessions.length, announced: [...harness.announced], held: harness.heldSessions() };
		const next = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			atFailedCheck,
			next: next.map(session => session.account.label),
			renewals: harness.renewals.length,
			announced: harness.announced
		}, {
			// Links that cannot be read do not show the link still holds, so the token is not published.
			atFailedCheck: { sessions: 0, announced: [], held: [] },
			next: [GITHUB_ACCOUNT_LABEL],
			renewals: 2,
			announced: [`added ${GITHUB_ACCOUNT_LABEL}`]
		});
	});

	test('renews every session in the renewal window, not only when there is nothing else to hand back', async () => {
		const harness = await withLink(createHarness({
			// Another account, signed in the ordinary way, so it has no expiry and is always usable.
			persisted: [sessionFor('hubot', 'persisted', 'gho_persisted')],
			transient: [[sessionFor('mona_contoso', 'expiring', 'gho_stale'), 60 * 60 * 1000]]
		}));

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			accounts: sessions.map(session => session.account.label).sort(),
			authorizationServers: sessions.map(session => session.authorizationServer?.toString()),
			// A stale session left unprocessed is never handed out, never renewed and never
			// reported as removed, but stays a candidate on every read for the life of the window.
			held: harness.heldSessions(),
			// Renewed in place, so it keeps its id and is reported as changed rather than as one
			// account going away and another arriving.
			announced: harness.announced,
			tokens: sessions.map(session => session.accessToken).sort(),
			expirations: sessions.map(session => [session.account.label, session.expiresAfter]).sort(),
		}, {
			accounts: [`hubot${ACCOUNT_LABEL_SUFFIX}`, GITHUB_ACCOUNT_LABEL],
			authorizationServers: [authorizationServer, authorizationServer],
			held: [`${GITHUB_ACCOUNT_LABEL} live`],
			announced: [`changed ${GITHUB_ACCOUNT_LABEL}`],
			tokens: ['gho_1', 'gho_persisted'],
			expirations: [[`hubot${ACCOUNT_LABEL_SUFFIX}`, undefined], [GITHUB_ACCOUNT_LABEL, 3_600_000]]
		});
	});

	test('keeps a still-valid session when proactive renewal fails', async () => {
		const harness = await withLink(createHarness({
			transient: [[sessionFor('mona_contoso', 'expiring', 'gho_still_valid'), 60 * 60 * 1000]],
			renew: async () => { throw new EntraTokenExchangeError(EntraTokenExchangeFailure.Network, 'offline'); }
		}));

		const sessions = await harness.provider.getSessions(SCOPES);

		assert.deepStrictEqual({
			tokens: sessions.map(session => session.accessToken),
			hasUsableLifetime: sessions.every(session => session.expiresAfter !== undefined && session.expiresAfter > 0 && session.expiresAfter <= 3_600_000),
			held: harness.heldSessions(),
			announced: harness.announced,
			renewals: harness.renewals.length
		}, {
			tokens: ['gho_still_valid'],
			hasUsableLifetime: true,
			held: [`${GITHUB_ACCOUNT_LABEL} live`],
			announced: [],
			renewals: 1
		});
	});

	/**
	 * Two windows of one application, such as the editor and the Agents window: each its own engine,
	 * built through the real constructor, over global state of its own (the Agents window runs in a
	 * profile of its own) and the secret storage every window shares. Only the network and the
	 * Microsoft account list are replaced.
	 */
	suite('across windows', () => {

		const SERVICE_ID = 'test.auth';
		const LINKS_KEY = `${SERVICE_ID}.microsoftAccountLinks`;

		interface IWindow {
			readonly engine: GitHubSessionEngine;
			readonly accountLinks: AccountLinks;
			/** What this window's Microsoft account list reads. */
			microsoftAccounts: vscode.AuthenticationSessionAccountInformation[];
			readonly renewals: IEntraRenewal[];
			readonly server: IProviderState['_githubServer'];
			/** What this window told VS Code changed, as `verb account` for each session. */
			readonly announced: string[];
		}

		let disposables: vscode.Disposable[];
		let secrets: TestSecretStorage;

		setup(() => {
			disposables = [];
			secrets = new TestSecretStorage();
			const logLevels = new vscode.EventEmitter<vscode.LogLevel>();
			disposables.push(secrets, logLevels);
			// Each engine disposes its log, and a log channel is shared by name, so a real one would
			// close the channel every later suite logs to.
			sinon.stub(vscode.window, 'createOutputChannel').returns({
				name: 'Test',
				logLevel: vscode.LogLevel.Info,
				onDidChangeLogLevel: logLevels.event,
				trace: sinon.stub(), debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(),
				append: sinon.stub(), appendLine: sinon.stub(), replace: sinon.stub(), clear: sinon.stub(),
				show: () => { }, hide: sinon.stub(), dispose: sinon.stub()
			});
		});

		teardown(() => {
			disposables.splice(0).reverse().forEach(disposable => disposable.dispose());
			sinon.restore();
		});

		function openWindow(globalState = new TestMemento()): IWindow {
			const uriHandler = new UriEventHandler();
			const engine = new GitHubSessionEngine(
				createTestExtensionContext(disposables, secrets, globalState),
				uriHandler,
				type === AuthProviderType.githubEnterprise ? baseUri : undefined,
				SERVICE_ID);
			disposables.push(uriHandler, engine);
			const server: IProviderState['_githubServer'] = {
				getFallbackBaseUri: () => baseUri,
				loginWithMicrosoft: async () => { throw new Error('No interactive sign in is expected.'); },
				renewWithMicrosoft: async renewal => {
					window.renewals.push(renewal);
					return { token: `gho_${window.renewals.length}`, expiresAfter: 3_600_000, account: GITHUB_ACCOUNT, scopes: renewal.scopes ?? SCOPES, authorizationServer: vscode.Uri.parse(authorizationServer) };
				},
				sendAdditionalTelemetryInfo: async () => { }
			};
			const window: IWindow = {
				engine,
				accountLinks: (engine as unknown as Pick<IProviderState, '_accountLinks'>)._accountLinks,
				microsoftAccounts: [MICROSOFT_ACCOUNT],
				renewals: [],
				server,
				announced: []
			};
			Object.assign(engine, {
				_microsoft: { getAccounts: async () => window.microsoftAccounts },
				_githubServer: server
			});
			disposables.push(engine.onDidChangeSessions(e => {
				for (const [verb, sessions] of [['added', e.added], ['removed', e.removed], ['changed', e.changed]] as const) {
					window.announced.push(...(sessions ?? []).map(session => `${verb} ${session.account.label}`));
				}
			}));
			return window;
		}

		/** Lets a window finish reacting to a change another window made to the shared storage. */
		function settle(): Promise<void> {
			return new Promise(resolve => setTimeout(resolve, 0));
		}

		async function heldAccounts(window: IWindow): Promise<string[]> {
			return (await window.engine.getCachedSessions()).map(session => session.account.label);
		}

		test('an account confirmed in one window signs in silently in another', async () => {
			const editor = openWindow();
			const agents = openWindow();
			// The Agents window looks before anything is confirmed, so what it read then has no links,
			// and only learning that the account links changed lets it see the new one.
			const beforeAgreeing = await agents.engine.getSessions([...SCOPES]);

			await editor.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await settle();
			const sessions = await agents.engine.getSessions([...SCOPES]);

			assert.deepStrictEqual({
				beforeAgreeing,
				accounts: sessions.map(session => session.account.label),
				renewals: agents.renewals.map(renewal => ({ gitHubAccountId: renewal.gitHubAccountId, microsoftAccount: renewal.microsoftAccount.label })),
				announced: agents.announced
			}, {
				beforeAgreeing: [],
				accounts: [GITHUB_ACCOUNT_LABEL],
				renewals: [{ gitHubAccountId: GITHUB_ACCOUNT.id, microsoftAccount: MICROSOFT_ACCOUNT.label }],
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`]
			});
		});

		/** Has a window's exchanges answered with sessions that outlast the renewal window, so that a request renews nothing. */
		function answerWithLongSessions(window: IWindow, other?: typeof GITHUB_ACCOUNT): void {
			sinon.stub(window.server, 'renewWithMicrosoft').callsFake(async renewal => {
				window.renewals.push(renewal);
				const account = renewal.gitHubAccountId === other?.id ? other : GITHUB_ACCOUNT;
				return { token: `gho_of_${account.id}`, expiresAfter: 7_200_000, account, scopes: renewal.scopes ?? SCOPES, authorizationServer: vscode.Uri.parse(authorizationServer) };
			});
		}

		/** What a window answers a request with after another window has confirmed an account, as `account token`. */
		async function answerAfterConfirming(window: IWindow, elsewhere: IWindow, account: { id: string; accountName: string }): Promise<string[]> {
			await elsewhere.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: account.id, label: account.accountName });
			await settle();
			return (await window.engine.getSessions([...SCOPES])).map(session => `${session.account.label} ${session.accessToken}`);
		}

		test('a session whose login another window confirms for another GitHub id is dropped at the next request, and the confirmed account restored', async () => {
			const editor = openWindow();
			const agents = openWindow();
			const remade = { ...GITHUB_ACCOUNT, id: '99' };
			answerWithLongSessions(agents, remade);
			const before = await answerAfterConfirming(agents, editor, GITHUB_ACCOUNT);

			// The account was removed and made again under the same login, and is confirmed elsewhere.
			const after = await answerAfterConfirming(agents, editor, remade);

			assert.deepStrictEqual({ before, after, announced: agents.announced }, {
				before: [`${GITHUB_ACCOUNT_LABEL} gho_of_${GITHUB_ACCOUNT.id}`],
				// A link of the same login under another id is another account's.
				after: [`${GITHUB_ACCOUNT_LABEL} gho_of_${remade.id}`],
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`, `removed ${GITHUB_ACCOUNT_LABEL}`, `added ${GITHUB_ACCOUNT_LABEL}`]
			});
		});

		test('a session whose account another window confirms under a new login is dropped at the next request, and restored under that login', async () => {
			const editor = openWindow();
			const agents = openWindow();
			const renamedLabel = `mona_renamed${ACCOUNT_LABEL_SUFFIX}`;
			answerWithLongSessions(agents);
			const before = await answerAfterConfirming(agents, editor, GITHUB_ACCOUNT);

			// The account was renamed on GitHub, and is confirmed elsewhere under its new login.
			const after = await answerAfterConfirming(agents, editor, { id: GITHUB_ACCOUNT.id, accountName: 'mona_renamed' });

			assert.deepStrictEqual({ before, after, announced: agents.announced }, {
				before: [`${GITHUB_ACCOUNT_LABEL} gho_of_${GITHUB_ACCOUNT.id}`],
				after: [`${renamedLabel} gho_of_${GITHUB_ACCOUNT.id}`],
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`, `removed ${GITHUB_ACCOUNT_LABEL}`, `added ${renamedLabel}`]
			});
		});

		test('an account confirmed under a login whose earlier link could not be restored, because GitHub answered for another id, is restored at the next request', async () => {
			const editor = openWindow();
			const agents = openWindow();
			const remade = { ...GITHUB_ACCOUNT, id: '99' };
			// The account was removed and made again under the same login, so GitHub answers with it
			// whichever id is asked for.
			sinon.stub(agents.server, 'renewWithMicrosoft').callsFake(async renewal => {
				agents.renewals.push(renewal);
				if (renewal.gitHubAccountId !== remade.id) {
					throw new EntraTokenExchangeError(EntraTokenExchangeFailure.AccountMismatch, 'somebody else');
				}
				return { token: `gho_of_${remade.id}`, expiresAfter: 7_200_000, account: remade, scopes: renewal.scopes ?? SCOPES, authorizationServer: vscode.Uri.parse(authorizationServer) };
			});
			const mismatched = await answerAfterConfirming(agents, editor, GITHUB_ACCOUNT);

			const restored = await answerAfterConfirming(agents, editor, remade);

			assert.deepStrictEqual({ mismatched, restored, exchanges: agents.renewals.map(renewal => renewal.gitHubAccountId), announced: agents.announced }, {
				mismatched: [],
				restored: [`${GITHUB_ACCOUNT_LABEL} gho_of_${remade.id}`],
				exchanges: [GITHUB_ACCOUNT.id, remade.id],
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`]
			});
		});

		test('an account confirmed under a new login after its earlier link could not be restored is restored at the next request', async () => {
			const editor = openWindow();
			const agents = openWindow();
			const exchange = sinon.stub(agents.server, 'renewWithMicrosoft');
			exchange.onFirstCall().rejects(new EntraTokenExchangeError(EntraTokenExchangeFailure.Network, 'offline'));
			exchange.resolves({ token: 'gho_renamed', expiresAfter: 7_200_000, account: { ...GITHUB_ACCOUNT, accountName: 'mona_renamed' }, scopes: SCOPES, authorizationServer: vscode.Uri.parse(authorizationServer) });
			const givenUpOn = await answerAfterConfirming(agents, editor, GITHUB_ACCOUNT);

			// The account was renamed on GitHub, and is confirmed elsewhere under its new login.
			const restored = await answerAfterConfirming(agents, editor, { id: GITHUB_ACCOUNT.id, accountName: 'mona_renamed' });

			assert.deepStrictEqual({ givenUpOn, restored }, { givenUpOn: [], restored: [`mona_renamed${ACCOUNT_LABEL_SUFFIX} gho_renamed`] });
		});

		test('requests read the account links once until they change', async () => {
			const agents = openWindow();
			const lists = sinon.spy(secrets, 'keys');
			const reads = sinon.spy(secrets, 'get');

			// A signed-out window is asked for sessions hundreds of times as it starts, many of them
			// before the first answer.
			const together = await Promise.all([1, 2, 3].map(() => agents.engine.getSessions([...SCOPES])));
			const afterwards = [await agents.engine.getSessions([...SCOPES]), await agents.engine.getSessions([...SCOPES])];

			assert.deepStrictEqual({
				sessions: [...together, ...afterwards],
				// With no links, listing the keys is the whole read.
				linkReads: lists.callCount + reads.getCalls().filter(call => call.args[0].startsWith(`${LINKS_KEY}/`)).length
			}, {
				sessions: [[], [], [], [], []],
				linkReads: 1
			});
		});

		test('signing out of the GitHub account in one window ends it in the other at its next request for sessions', async () => {
			const editor = openWindow();
			const agents = openWindow();
			// Confirmed in both windows, so that each one holds the link wherever it is kept and the
			// only thing under test is whether the sign out reaches the other window.
			await editor.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await agents.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await agents.engine.getSessions([...SCOPES]);

			await editor.accountLinks.unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
			await settle();
			const beforeAsking = { announced: [...agents.announced], held: await heldAccounts(agents) };
			const answered = await agents.engine.getSessions([...SCOPES]);

			assert.deepStrictEqual({
				beforeAsking,
				answered: answered.map(session => session.account.label),
				announced: agents.announced,
				held: await heldAccounts(agents)
			}, {
				// Nothing tells the window; it finds out when it is next asked.
				beforeAsking: { announced: [`added ${GITHUB_ACCOUNT_LABEL}`], held: [GITHUB_ACCOUNT_LABEL] },
				// The link is what lets a window mint the account again with nothing shown, so an answer
				// with the session would hand out an account the user has just signed out of.
				answered: [],
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`, `removed ${GITHUB_ACCOUNT_LABEL}`],
				held: []
			});
		});

		test('once a window is told the account links changed, no request there is answered with a session whose link is gone', async () => {
			const editor = openWindow();
			const agents = openWindow();
			await editor.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await settle();
			await agents.engine.getSessions([...SCOPES]);
			await agents.engine.getSessions(['read:user']);
			const heldBefore = await heldAccounts(agents);

			await editor.accountLinks.unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
			await settle();
			const answered = await agents.engine.getSessions(['read:user']);

			assert.deepStrictEqual({
				heldBefore,
				answered: answered.map(session => session.account.label),
				announced: agents.announced,
				held: await heldAccounts(agents)
			}, {
				heldBefore: [GITHUB_ACCOUNT_LABEL, GITHUB_ACCOUNT_LABEL],
				answered: [],
				// The session for the scopes nobody asked about goes on the same request, so that no
				// later request for them can be answered with it either.
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`, `added ${GITHUB_ACCOUNT_LABEL}`, `removed ${GITHUB_ACCOUNT_LABEL}`, `removed ${GITHUB_ACCOUNT_LABEL}`],
				held: []
			});
		});

		test('a request at which the account links cannot be read drops nothing and restores nothing new', async () => {
			const editor = openWindow();
			const agents = openWindow();
			const hubotLabel = `${HUBOT.accountName}${ACCOUNT_LABEL_SUFFIX}`;
			// Signed in in the Agents window too, so that its link would be restored if it were read.
			editor.microsoftAccounts.push(HUBOT_MICROSOFT_ACCOUNT);
			agents.microsoftAccounts.push(HUBOT_MICROSOFT_ACCOUNT);
			// Sessions with more than the renewal window left, so that the request renews nothing.
			sinon.stub(agents.server, 'renewWithMicrosoft').callsFake(async renewal => {
				agents.renewals.push(renewal);
				const account = renewal.gitHubAccountId === HUBOT.id ? HUBOT : GITHUB_ACCOUNT;
				return { token: 'gho_long', expiresAfter: 7_200_000, account, scopes: renewal.scopes ?? SCOPES, authorizationServer: vscode.Uri.parse(authorizationServer) };
			});
			await editor.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await settle();
			await agents.engine.getSessions([...SCOPES]);
			// A second account confirmed elsewhere, which also makes the Agents window read the links again.
			await editor.accountLinks.link(HUBOT_MICROSOFT_ACCOUNT.label, { id: HUBOT.id, label: HUBOT.accountName });
			await settle();
			const read = sinon.stub(secrets, 'get');
			read.onFirstCall().rejects(new Error('the keychain is locked'));
			read.callThrough();

			const answered = await agents.engine.getSessions([...SCOPES]);
			const renewalsAtFailedRead = agents.renewals.map(renewal => renewal.gitHubAccountId);
			const next = await agents.engine.getSessions([...SCOPES]);

			assert.deepStrictEqual({
				failedRead: read.firstCall?.args[0],
				answered: answered.map(session => session.account.label),
				renewalsAtFailedRead,
				next: next.map(session => session.account.label).sort(),
				renewals: agents.renewals.map(renewal => renewal.gitHubAccountId),
				announced: agents.announced
			}, {
				// A change to one link reads them all again, the first listed first.
				failedRead: `${LINKS_KEY}/${GITHUB_ACCOUNT.accountName}`,
				// Links that cannot be read are not links that are gone, nor links to restore.
				answered: [GITHUB_ACCOUNT_LABEL],
				renewalsAtFailedRead: [GITHUB_ACCOUNT.id],
				// Once the links can be read, the second account is restored.
				next: [hubotLabel, GITHUB_ACCOUNT_LABEL].sort(),
				renewals: [GITHUB_ACCOUNT.id, HUBOT.id],
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`, `added ${hubotLabel}`]
			});
		});

		test('a sign in whose account link could not be written keeps its session at the next request', async () => {
			const agents = openWindow();
			const editor = openWindow();
			// What the exchange does once the user has confirmed the account.
			sinon.stub(agents.server, 'loginWithMicrosoft').callsFake(async () => {
				await agents.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
				return { token: 'gho_login', expiresAfter: 7_200_000, account: GITHUB_ACCOUNT, authorizationServer: vscode.Uri.parse(authorizationServer) };
			});
			secrets.writeError = new Error('the keychain is locked');

			await agents.engine.createSession([...SCOPES], { provider: GitHubSignInProvider.Microsoft });
			secrets.writeError = undefined;
			await settle();
			const answered = await agents.engine.getSessions([...SCOPES]);
			// The link never reached storage, so another window has nothing to restore from.
			const answeredElsewhere = await editor.engine.getSessions([...SCOPES]);

			assert.deepStrictEqual({
				stored: await secrets.get(`${LINKS_KEY}/${GITHUB_ACCOUNT.accountName}`),
				answered: answered.map(session => session.accessToken),
				announced: agents.announced,
				elsewhere: { answered: answeredElsewhere.length, renewals: editor.renewals.length, announced: editor.announced }
			}, {
				stored: undefined,
				answered: ['gho_login'],
				announced: [`added ${GITHUB_ACCOUNT_LABEL}`],
				elsewhere: { answered: 0, renewals: 0, announced: [] }
			});
		});

		test('a confirmation whose write lands after another window signed out does not sign that account back in anywhere', async () => {
			const editor = openWindow();
			const agents = openWindow();
			const hubotLabel = `${HUBOT.accountName}${ACCOUNT_LABEL_SUFFIX}`;
			for (const window of [editor, agents]) {
				window.microsoftAccounts.push(HUBOT_MICROSOFT_ACCOUNT);
				sinon.stub(window.server, 'renewWithMicrosoft').callsFake(async renewal => {
					window.renewals.push(renewal);
					const account = renewal.gitHubAccountId === HUBOT.id ? HUBOT : GITHUB_ACCOUNT;
					return { token: `gho_${account.accountName}`, expiresAfter: 7_200_000, account, scopes: renewal.scopes ?? SCOPES, authorizationServer: vscode.Uri.parse(authorizationServer) };
				});
			}
			await editor.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await settle();
			await editor.engine.getSessions([...SCOPES]);
			const [mona] = await agents.engine.getSessions([...SCOPES]);

			// The editor window confirms a second account, and its write reaches storage only after
			// the Agents window has signed out of the first.
			const held = holdNextWrite(secrets);
			const confirming = editor.accountLinks.link(HUBOT_MICROSOFT_ACCOUNT.label, { id: HUBOT.id, label: HUBOT.accountName });
			await held.started;
			await agents.engine.removeSession(mona.id);
			held.release();
			await confirming;
			await settle();

			const answered = {
				editor: (await editor.engine.getSessions([...SCOPES])).map(session => session.account.label).sort(),
				agents: (await agents.engine.getSessions([...SCOPES])).map(session => session.account.label).sort()
			};

			assert.deepStrictEqual({
				stored: (await secrets.keys()).filter(key => key.startsWith(`${LINKS_KEY}/`)).sort(),
				answered,
				monaRenewals: [...editor.renewals, ...agents.renewals].filter(renewal => renewal.gitHubAccountId === GITHUB_ACCOUNT.id).length
			}, {
				stored: [`${LINKS_KEY}/${HUBOT.accountName}`],
				answered: { editor: [hubotLabel], agents: [hubotLabel] },
				// One restore in each window before the sign out, and none after it.
				monaRenewals: 2
			});
		});

		test('a change to the account links drops nothing before a request and does not read the stored sessions again', async () => {
			const agents = openWindow();
			await agents.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await agents.engine.getSessions([...SCOPES]);
			// The account links as another window has them, without that window's own sessions read.
			const memento = new SecretStorageMemento(secrets, `${LINKS_KEY}/`, logger);
			disposables.push(memento);
			const elsewhere = new AccountLinks(memento, logger);
			const reads = sinon.spy(secrets, 'get');
			const sessionReads = () => reads.getCalls().filter(call => call.args[0] === SERVICE_ID).length;

			// Another window signing in to an ordinary session.
			await secrets.store(SERVICE_ID, '[]');
			await settle();
			const sessionsChange = { sessionReads: sessionReads(), held: await heldAccounts(agents), announced: [...agents.announced] };
			reads.resetHistory();
			await elsewhere.unlinkGitHubAccount(GITHUB_ACCOUNT.accountName);
			await settle();
			const linksChange = { sessionReads: sessionReads(), held: await heldAccounts(agents), announced: [...agents.announced] };

			assert.deepStrictEqual({ sessionsChange, linksChange }, {
				// A session stored elsewhere says nothing about the account links, so what this window
				// minted from them stays.
				sessionsChange: { sessionReads: 1, held: [GITHUB_ACCOUNT_LABEL], announced: [`added ${GITHUB_ACCOUNT_LABEL}`] },
				// And the account links say nothing about the stored sessions, which are not read again.
				// The session the link is gone for stays until this window is next asked.
				linksChange: { sessionReads: 0, held: [GITHUB_ACCOUNT_LABEL], announced: [`added ${GITHUB_ACCOUNT_LABEL}`] }
			});
		});

		test('a restore given up on is tried again when the account is confirmed through another Microsoft account', async () => {
			const editor = openWindow();
			const agents = openWindow();
			// The link names a Microsoft account that is not signed in in the Agents window, so its
			// restore there is given up on.
			await agents.accountLinks.link('other@contoso.com', { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			const withOtherAccount = await agents.engine.getSessions([...SCOPES]);

			// The editor confirms the same GitHub account through a Microsoft account that is signed
			// in in both windows. No Microsoft session event is raised; what was given up on is the
			// restore through the other Microsoft account, so the new link is one not tried yet.
			await editor.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
			await settle();
			const afterAgreeingAgain = await agents.engine.getSessions([...SCOPES]);

			assert.deepStrictEqual({
				withOtherAccount: withOtherAccount.map(session => session.account.label),
				afterAgreeingAgain: afterAgreeingAgain.map(session => session.account.label),
				renewals: agents.renewals.map(renewal => renewal.microsoftAccount.label)
			}, {
				withOtherAccount: [],
				afterAgreeingAgain: [GITHUB_ACCOUNT_LABEL],
				renewals: [MICROSOFT_ACCOUNT.label]
			});
		});

		test('ignores account links an earlier version left in global state', async () => {
			const globalState = new TestMemento();
			// Legacy data, written straight to global state on purpose: that is where an earlier
			// version kept the account links, and nothing moves them across.
			await globalState.update(`${SERVICE_ID}.microsoftAccountLinks`, [
				{ microsoftAccountLabel: MICROSOFT_ACCOUNT.label, gitHubAccountLabel: GITHUB_ACCOUNT.accountName, gitHubAccountId: GITHUB_ACCOUNT.id }
			]);
			const agents = openWindow(globalState);

			const sessions = await agents.engine.getSessions([...SCOPES]);

			assert.deepStrictEqual({ sessions, renewals: agents.renewals }, { sessions: [], renewals: [] });
		});

		for (const mismatch of [false, true]) {
			test(mismatch
				? 'a late mismatch for the old Microsoft account keeps the replacement link'
				: 'a late failure for the old Microsoft account does not mark the replacement tried', async () => {
				const editor = openWindow();
				const agents = openWindow();
				const replacement = { id: 'other-oid', label: 'other@contoso.com' };
				editor.microsoftAccounts.push(replacement);
				agents.microsoftAccounts.push(replacement);
				await editor.accountLinks.link(MICROSOFT_ACCOUNT.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
				await settle();
				let rejectExchange!: (error: Error) => void;
				let exchangeStarted!: () => void;
				const started = new Promise<void>(resolve => { exchangeStarted = resolve; });
				const exchange = new Promise<never>((_resolve, reject) => { rejectExchange = reject; });
				const renew = sinon.stub(agents.server, 'renewWithMicrosoft').callThrough();
				renew.onFirstCall().callsFake(renewal => {
					agents.renewals.push(renewal);
					exchangeStarted();
					return exchange;
				});

				const restoring = agents.engine.getSessions([...SCOPES]);
				await started;
				await editor.accountLinks.link(replacement.label, { id: GITHUB_ACCOUNT.id, label: GITHUB_ACCOUNT.accountName });
				await settle();
				rejectExchange(mismatch
					? new EntraTokenExchangeError(EntraTokenExchangeFailure.AccountMismatch, 'the mapping changed')
					: new Error('the exchange failed'));
				const first = await restoring;
				const current = await new AccountLinks(new SecretStorageMemento(secrets, `${SERVICE_ID}.microsoftAccountLinks/`, logger), logger)
					.microsoftAccountFor(GITHUB_ACCOUNT.accountName);
				const next = await agents.engine.getSessions([...SCOPES]);

				assert.deepStrictEqual({
					first: first.map(session => session.account.label),
					current,
					next: next.map(session => session.account.label),
					renewals: agents.renewals.map(renewal => renewal.microsoftAccount.label)
				}, {
					first: [],
					current: replacement.label,
					next: [GITHUB_ACCOUNT_LABEL],
					renewals: [MICROSOFT_ACCOUNT.label, replacement.label]
				});
			});
		}
	});
}

for (const { name, type, base, issuer } of [
	{ name: 'GitHub', type: AuthProviderType.github, base: 'https://github.com', issuer: 'https://github.com/login/oauth' },
	{ name: 'GitHub Enterprise', type: AuthProviderType.githubEnterprise, base: 'https://octocat.ghe.com:443/Team%20Space', issuer: 'https://octocat.ghe.com:443/Team%20Space/login/oauth' }
]) {
	suite(`${name} Microsoft-brokered sessions`, () => registerMicrosoftBrokeredSessionTests(type, vscode.Uri.parse(base), issuer));
}

suite('GitHub accounts named by a requested account', () => {

	test('a GitHub account names itself first, a Microsoft account names every GitHub account linked through it, and nothing else names any', () => {
		const links: IAccountLink[] = [
			{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'mona_contoso', gitHubAccountId: '42' },
			{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'hubot_contoso', gitHubAccountId: '7' },
			// A Microsoft account whose label is also the login of a held GitHub account.
			{ microsoftAccountLabel: 'octocat', gitHubAccountLabel: 'octocat_work', gitHubAccountId: '9' }
		];

		assert.deepStrictEqual({
			heldGitHubAccount: [...gitHubAccountsNamedBy('octocat', ['octocat'], links)],
			linkedGitHubAccount: [...gitHubAccountsNamedBy('hubot_contoso', [], links)],
			microsoftAccount: [...gitHubAccountsNamedBy('mona@contoso.com', ['mona_contoso'], links)],
			linksUnreadable: [...gitHubAccountsNamedBy('mona@contoso.com', ['mona_contoso'], undefined)],
			unknown: [...gitHubAccountsNamedBy('nobody', ['mona_contoso'], links)]
		}, {
			heldGitHubAccount: ['octocat'],
			linkedGitHubAccount: ['hubot_contoso'],
			microsoftAccount: ['mona_contoso', 'hubot_contoso'],
			linksUnreadable: [],
			unknown: []
		});
	});
});

suite('GitHub Microsoft link probe', () => {

	/** A provider with just the state the probe path touches: nothing that could persist or announce a session. */
	function createProvider(linkedToken: string | undefined) {
		const probed: string[] = [];
		const githubServer: Pick<IGitHubServer, 'probeMicrosoftLink'> = {
			probeMicrosoftLink: async subjectToken => {
				probed.push(subjectToken);
				return subjectToken === linkedToken ? { id: '42', accountName: 'mona_contoso', avatarUrl: undefined } : undefined;
			}
		};
		const provider = Object.assign(Object.create(GitHubSessionEngine.prototype), {
			_logger: new Log(AuthProviderType.github),
			_githubServer: githubServer
		}) as GitHubSessionEngine;
		return { provider, probed };
	}

	async function probe(linkedToken: string | undefined, value: unknown): Promise<{ result: unknown; probed: string[] }> {
		const { provider, probed } = createProvider(linkedToken);
		let result: unknown;
		try {
			result = await provider.getSessions([], { _workbenchEntraExchangeProbe: value } as vscode.AuthenticationProviderSessionOptions);
		} catch (e) {
			result = (e as Error).message;
		}
		return { result, probed };
	}

	test('stops at the first linked identity and describes the account without a token', async () => {
		assert.deepStrictEqual({
			linkedSecond: await probe('entra-2', { subjectTokens: ['entra-1', 'entra-2', 'entra-3'] }),
			unlinked: await probe(undefined, { subjectTokens: ['entra-1'] }),
		}, {
			linkedSecond: {
				result: [{ id: '42', accessToken: '', account: { id: '42', label: 'mona_contoso' }, scopes: [] }],
				probed: ['entra-1', 'entra-2'],
			},
			unlinked: { result: [], probed: ['entra-1'] },
		});
	});

	test('refuses a malformed probe without contacting GitHub', async () => {
		const malformed = 'The Microsoft link probe requires a list of subject tokens.';
		assert.deepStrictEqual({
			missing: await probe('entra-1', {}),
			notStrings: await probe('entra-1', { subjectTokens: ['entra-1', 42] }),
			empty: await probe('entra-1', { subjectTokens: [''] }),
		}, {
			missing: { result: malformed, probed: [] },
			notStrings: { result: malformed, probed: [] },
			empty: { result: malformed, probed: [] },
		});
	});
});
