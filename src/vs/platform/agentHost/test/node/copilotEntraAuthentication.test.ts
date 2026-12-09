/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { EntraTokenProvider, EntraTokenProviderArgs } from '@microsoft/copilot-sdk';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { autorun } from '../../../../base/common/observable.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/index.js';
import { NullLogService } from '../../../log/common/log.js';
import type { AuthenticateParams, IAgent } from '../../common/agent.js';
import { copilotEntraAuthorizationServer, copilotEntraClientId, copilotEntraDiscoveryResource, copilotEntraEmuAudience, copilotEntraM365Audience, copilotEntraResources, createCopilotEntraNoCredentialAnswer } from '../../common/copilotEntraAuthentication.js';
import { AuthRequiredReason } from '../../common/state/sessionActions.js';
import { AuthenticateTargetKind } from '../../common/state/sessionProtocol.js';
import { AgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { acceptEntraDiscoveryCredential, CopilotEntraAuthentication, copilotEntraDiscoveryMetadata } from '../../node/copilot/copilotEntraAuthentication.js';

suite('Copilot Entra authentication', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const identity: EntraTokenProviderArgs = { kind: 'identity', clientId: copilotEntraClientId, reason: 'signIn' };
	const idToken = (claims: unknown) => `${encodeBase64(VSBuffer.fromString('{}'))}.${encodeBase64(VSBuffer.fromString(JSON.stringify(claims)))}.signature`;

	function tokenRequest(audience = copilotEntraEmuAudience): Extract<EntraTokenProviderArgs, { kind: 'token' }> {
		return { kind: 'token', clientId: copilotEntraClientId, reason: 'renewal', accountId: 'selected', audience, scopes: [`${audience}/.default`], skipCachedAccessToken: false };
	}

	function fixture() {
		const authentication = store.add(new AgentHostAuthenticationService(new NullLogService()));
		const bridge = store.add(new CopilotEntraAuthentication(authentication));
		const provider = new class extends mock<IAgent>() {
			override readonly id = 'copilotcli';
			override getProtectedResources() { return bridge.getProtectedResources(); }
			override async authenticate() { return false; }
			override validateAuthentication(params: AuthenticateParams) { bridge.validateAuthentication(params); }
			override handleAuthenticationToken(params: AuthenticateParams) { return bridge.authenticate(params); }
		}();
		const tokenProvider = bridge.options.tokenProvider;
		assert.ok(tokenProvider);
		const acquire = (request: EntraTokenProviderArgs, token = CancellationToken.None) => tokenProvider(request, token as Parameters<EntraTokenProvider>[1]);
		const credential = (resource = copilotEntraDiscoveryResource, scopes = ['User.Read'], accountId = 'selected'): AuthenticateParams => ({
			resource, scopes, token: 'synthetic-resource-credential', expiresIn: 3600, accountId,
			...(resource === copilotEntraDiscoveryResource ? { idToken: idToken({ tid: 'tenant' }) } : {}),
		});
		const authenticate = (params: AuthenticateParams) => authentication.authenticate(params, [provider]);
		const signIn = async () => {
			assert.deepStrictEqual(await acquire(identity), { kind: 'unavailable' });
			assert.deepStrictEqual(await authenticate(credential()), { authenticated: true });
			return acquire(identity);
		};
		return { bridge, authentication, provider, acquire, credential, authenticate, signIn };
	}

	test('a missing identity returns synchronously and advertises Graph without waiting for a client', async () => {
		const f = fixture();
		const result = f.acquire(identity);
		assert.deepStrictEqual({ result, requirement: f.bridge.authenticationRequired.get() }, {
			result: { kind: 'unavailable' },
			requirement: {
				resource: { resource: copilotEntraDiscoveryResource, authorization_servers: [copilotEntraAuthorizationServer], scopes_supported: ['User.Read'], required: false },
				reason: AuthRequiredReason.Required,
			},
		});
	});

	test('discovery requires canonical acceptance rather than provider delivery alone', async () => {
		const f = fixture();
		await f.acquire(identity);
		const credential = f.credential();
		await f.bridge.authenticate(credential);
		assert.throws(() => f.bridge.authorizeDiscovery(credential), /authority is unavailable/);
		await f.authenticate(credential);
		assert.deepStrictEqual({
			accountId: f.bridge.authorizeDiscovery(credential),
			identity: await f.acquire(identity),
		}, { accountId: 'selected', identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' } });
	});

	test('discovery authority returns the identity on sign-in and cached renewal', async () => {
		const f = fixture();
		await f.signIn();
		const accountId = f.bridge.authorizeDiscovery(f.credential());
		assert.deepStrictEqual({
			accountId,
			initial: await f.acquire(identity),
			renewed: await f.acquire({ ...identity, reason: 'renewal', accountId }),
			pending: f.bridge.authenticationRequired.get(),
		}, {
			accountId: 'selected',
			initial: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' },
			renewed: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' },
			pending: undefined,
		});
	});

	test('an account whose tenant is unknown gets no identity until an ID token names the tenant', async () => {
		const f = fixture();
		await f.acquire(identity);
		const { idToken: tenantToken, ...withoutTenant } = f.credential();
		await f.authenticate(withoutTenant);
		const pending = { identity: await f.acquire(identity), reason: f.bridge.authenticationRequired.get()?.reason };
		await f.authenticate({ ...withoutTenant, idToken: tenantToken });
		assert.deepStrictEqual({ pending, identity: await f.acquire(identity) }, {
			pending: { identity: { kind: 'unavailable' }, reason: AuthRequiredReason.Required },
			identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' },
		});
	});

	test('discovery and selection require the original account ID', async () => {
		const f = fixture();
		await f.signIn();
		f.bridge.authorizeDiscovery(f.credential());
		assert.throws(() => f.bridge.authorizeDiscovery(f.credential(undefined, undefined, 'other')), /original account/);
		assert.throws(() => f.bridge.validateSelection(f.credential(undefined, undefined, 'other'), copilotEntraDiscoveryMetadata), /original account/);
		f.bridge.validateSelection(f.credential(), copilotEntraDiscoveryMetadata);
		assert.deepStrictEqual(await f.acquire({ ...identity, reason: 'renewal', accountId: 'selected' }), { kind: 'identity', accountId: 'selected', tenantId: 'tenant' });
	});

	test('another client supplies a credential for the bound account by sending the same identifier', async () => {
		const f = fixture();
		assert.deepStrictEqual(await f.acquire(identity), { kind: 'unavailable' });
		await f.authentication.authenticate(f.credential(), [f.provider], undefined, 'first-window');
		const request = tokenRequest();
		await f.acquire(request);
		const resource = copilotEntraResources.get(copilotEntraEmuAudience)!;
		await f.authentication.authenticate({ ...f.credential(resource, request.scopes), token: 'from-second-window' }, [f.provider], undefined, 'second-window');
		assert.deepStrictEqual(await f.acquire(request), { kind: 'token', accountId: 'selected', accessToken: 'from-second-window' });
	});

	test('sign-out drops the identity so a replacement account can be established', async () => {
		const f = fixture();
		const before = await f.acquire({ ...identity, reason: 'renewal', accountId: 'selected' });
		await f.signIn();
		f.bridge.authorizeDiscovery(f.credential());
		await f.authenticate({ resource: copilotEntraDiscoveryResource, token: '' });
		const after = await f.acquire({ ...identity, reason: 'renewal', accountId: 'selected' });
		await f.acquire(identity);
		await f.authenticate(f.credential(undefined, undefined, 'replacement'));
		f.bridge.authorizeDiscovery(f.credential(undefined, undefined, 'replacement'));
		assert.deepStrictEqual({ before, after, replacement: await f.acquire(identity) }, {
			before: { kind: 'unavailable' }, after: { kind: 'unavailable' },
			replacement: { kind: 'identity', accountId: 'replacement', tenantId: 'tenant' },
		});
	});

	test('an opaque standard account identifier is accepted as given', async () => {
		const f = fixture();
		await f.acquire(identity);
		const params = f.credential(undefined, undefined, 'opaque:account/selection');
		await f.authenticate(params);
		assert.deepStrictEqual(await f.acquire(identity), { kind: 'identity', accountId: params.accountId, tenantId: 'tenant' });
	});

	test('a credential without the standard account identifier is rejected', async () => {
		const f = fixture();
		await f.acquire(identity);
		await assert.rejects(f.authenticate({ ...f.credential(), accountId: undefined }), /account identifier/);
	});

	test('replays the standard account selection without account metadata', async () => {
		const f = fixture();
		await f.signIn();
		const replayed: { accountId: string | undefined; metadata: Record<string, unknown> | undefined }[] = [];
		const observer = new class extends mock<IAgent>() {
			override getProtectedResources() { return []; }
			override async handleAuthenticationToken(params: AuthenticateParams) {
				replayed.push({ accountId: params.accountId, metadata: params._meta });
				return true;
			}
		}();
		await f.authentication.replay(observer);
		assert.deepStrictEqual(replayed, [{ accountId: 'selected', metadata: undefined }]);
	});

	test('the discovery credential keeps its ID token for the host and through replay', async () => {
		const f = fixture();
		await f.acquire(identity);
		await assert.rejects(f.authenticate({ ...f.credential(), idToken: '' }), /idToken must be a nonempty string/);
		await f.authenticate({ ...f.credential(), idToken: 'synthetic-id-token' });
		const replayed: (string | undefined)[] = [];
		await f.authentication.replay(new class extends mock<IAgent>() {
			override getProtectedResources() { return []; }
			override async handleAuthenticationToken(params: AuthenticateParams) {
				replayed.push(params.idToken);
				return true;
			}
		}());
		assert.deepStrictEqual({
			stored: f.authentication.getAuthCredential({ resource: copilotEntraDiscoveryResource, scopes: ['User.Read'] })?.idToken,
			replayed,
		}, { stored: 'synthetic-id-token', replayed: ['synthetic-id-token'] });
	});

	test('the first discovery credential fixes the account, and its tenant is learned once from an ID token', () => {
		const tenant = { accountId: 'selected', idToken: idToken({ tid: 'tenant' }) };
		const withoutTenant = { accountId: 'selected', tenantId: undefined };
		const withTenant = { accountId: 'selected', tenantId: 'tenant' };
		assert.deepStrictEqual({
			first: acceptEntraDiscoveryCredential(undefined, tenant),
			unreadable: [undefined, 'not-a-jwt', idToken({}), idToken({ tid: ' ' }), idToken({ tid: 7 }), idToken(null)]
				.map(idToken => acceptEntraDiscoveryCredential(undefined, { accountId: 'selected', idToken })),
			learnedLater: acceptEntraDiscoveryCredential(withoutTenant, tenant),
			kept: [
				acceptEntraDiscoveryCredential(withTenant, { accountId: 'selected', idToken: idToken({ tid: 'other-tenant' }) }),
				acceptEntraDiscoveryCredential(withTenant, { accountId: 'selected' }),
				acceptEntraDiscoveryCredential(withoutTenant, { accountId: 'other', idToken: tenant.idToken }),
				acceptEntraDiscoveryCredential(withTenant, undefined),
			],
			noAccount: acceptEntraDiscoveryCredential(undefined, { idToken: tenant.idToken }),
		}, {
			first: withTenant,
			unreadable: new Array(6).fill(withoutTenant),
			learnedLater: withTenant,
			kept: [withTenant, withTenant, withoutTenant, withTenant],
			noAccount: undefined,
		});
	});

	for (const audience of [copilotEntraEmuAudience, copilotEntraM365Audience]) {
		test(`returns unavailable without revocation, then consumes a later credential for ${audience}`, async () => {
			const f = fixture();
			await f.signIn();
			let revoked = 0;
			store.add(f.bridge.onDidRevoke(() => revoked++));
			const request = tokenRequest(audience);
			const missing = f.acquire(request);
			const requirement = f.bridge.authenticationRequired.get();
			assert.ok(requirement);
			await f.authenticate(f.credential(requirement.resource.resource, request.scopes));
			assert.deepStrictEqual({
				missing, resource: requirement.resource.resource, result: await f.acquire(request), revoked,
				identity: await f.acquire({ ...identity, reason: 'renewal', accountId: 'selected' }),
				current: f.bridge.authenticationRequired.get(),
			}, {
				missing: { kind: 'unavailable' }, resource: copilotEntraResources.get(audience),
				result: { kind: 'token', accountId: 'selected', accessToken: 'synthetic-resource-credential' },
				revoked: 0, identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' }, current: undefined,
			});
		});
	}

	test('retains simultaneous resource requirements so either supplied credential can be retried', async () => {
		const f = fixture();
		await f.signIn();
		const emu = tokenRequest();
		const m365 = tokenRequest(copilotEntraM365Audience);
		await f.acquire(emu);
		await f.acquire(m365);
		const resources = f.bridge.getProtectedResources();
		await f.authenticate(f.credential(copilotEntraResources.get(copilotEntraM365Audience), m365.scopes));
		assert.deepStrictEqual({
			resources: resources.map(resource => resource.resource),
			emu: await f.acquire(emu), m365: await f.acquire(m365),
		}, {
			resources: [copilotEntraDiscoveryResource, ...copilotEntraResources.values()],
			emu: { kind: 'unavailable' },
			m365: { kind: 'token', accountId: 'selected', accessToken: 'synthetic-resource-credential' },
		});
	});

	test('rejects mismatched account, scopes and expiry', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		await f.acquire(request);
		const resource = copilotEntraResources.get(copilotEntraEmuAudience)!;
		const valid = f.credential(resource, request.scopes);
		const invalid = [
			f.credential(resource, request.scopes, 'other'),
			f.credential(resource, ['different']),
			{ ...valid, expiresIn: -1 },
		];
		for (const params of invalid) {
			await assert.rejects(f.authenticate(params), /Microsoft credential|original account/i);
		}
		await f.authenticate(valid);
		assert.deepStrictEqual(await f.acquire({ ...identity, reason: 'renewal', accountId: 'selected' }), { kind: 'identity', accountId: 'selected', tenantId: 'tenant' });
	});

	test('never uses unscoped, expired or foreign-account credentials from the shared store', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		const resource = copilotEntraResources.get(copilotEntraEmuAudience)!;
		const otherProvider = new class extends mock<IAgent>() {
			override getProtectedResources() { return [{ resource }]; }
			override async authenticate() { return true; }
		}();
		const params = f.credential(resource, request.scopes);
		const outcomes = [];
		for (const stored of [{ ...params, scopes: undefined }, { ...params, expiresIn: -1 }, f.credential(resource, request.scopes, 'other')]) {
			f.authentication.invalidateAuthTokens(resource);
			await f.authentication.authenticate(stored, [otherProvider]);
			outcomes.push(await f.acquire(request));
		}
		assert.deepStrictEqual(outcomes, outcomes.map(() => ({ kind: 'unavailable' })));
	});

	test('cache bypass advertises expired without replaying the old token or revoking identity', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		await f.acquire(request);
		const credential = f.credential(copilotEntraResources.get(copilotEntraEmuAudience), request.scopes);
		await f.authenticate(credential);
		const refresh = await f.acquire({ ...request, skipCachedAccessToken: true });
		const requirement = f.bridge.authenticationRequired.get();
		assert.ok(requirement);
		const missing = await f.acquire(request);
		await assert.rejects(f.authenticate(credential), /replacement credential/i);
		await f.authenticate({ ...f.credential(requirement.resource.resource, request.scopes), token: 'renewed-credential' });
		assert.deepStrictEqual({ refresh, missing, reason: requirement.reason, renewed: await f.acquire(request), identity: await f.acquire(identity) }, {
			refresh: { kind: 'unavailable' }, missing: { kind: 'unavailable' }, reason: AuthRequiredReason.Expired,
			renewed: { kind: 'token', accountId: 'selected', accessToken: 'renewed-credential' }, identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' },
		});
	});

	test('a normal retry cannot downgrade an expired requirement and authorize replay', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		await f.acquire({ ...request, skipCachedAccessToken: true });
		await f.acquire(request);
		assert.strictEqual(f.bridge.authenticationRequired.get()?.reason, AuthRequiredReason.Expired);
	});

	test('a client cannot replay the token challenged at the host', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		await f.acquire(request);
		const credential = f.credential(copilotEntraResources.get(copilotEntraEmuAudience), request.scopes);
		await f.authenticate(credential);
		await f.acquire({ ...request, skipCachedAccessToken: true });
		await assert.rejects(f.authenticate(credential), /replacement credential/i);
		assert.deepStrictEqual({
			retry: await f.acquire(request),
			reason: f.bridge.authenticationRequired.get()?.reason,
			identity: await f.acquire(identity),
		}, {
			retry: { kind: 'unavailable' },
			reason: AuthRequiredReason.Expired, identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' },
		});
	});

	test('an unchanged cache-bypass flag accepts a replacement once, then challenges a later rejection', async () => {
		const f = fixture();
		await f.signIn();
		const request = { ...tokenRequest(), skipCachedAccessToken: true };
		const resource = copilotEntraResources.get(copilotEntraEmuAudience)!;
		await f.acquire(request);
		await f.authenticate({ ...f.credential(resource, request.scopes), token: 'first-replacement' });
		const first = await f.acquire(request);
		const challengedAgain = await f.acquire(request);
		await f.authenticate({ ...f.credential(resource, request.scopes), token: 'second-replacement' });
		assert.deepStrictEqual({ first, challengedAgain, second: await f.acquire(request) }, {
			first: { kind: 'token', accountId: 'selected', accessToken: 'first-replacement' },
			challengedAgain: { kind: 'unavailable' },
			second: { kind: 'token', accountId: 'selected', accessToken: 'second-replacement' },
		});
	});

	test('a withdrawal from any client clears authority and advertises the loss so a credential can be re-supplied', async () => {
		const f = fixture();
		await f.signIn();
		let revoked = 0;
		store.add(f.bridge.onDidRevoke(() => revoked++));
		const observed: string[] = [];
		const observer = new class extends mock<IAgent>() {
			override getProtectedResources() { return []; }
			override async handleAuthenticationToken(params: AuthenticateParams) { observed.push(params.token); return false; }
		}();
		await f.authentication.authenticate({
			resource: copilotEntraDiscoveryResource, scopes: ['User.Read'], token: '',
		}, [f.provider, observer]);
		assert.deepStrictEqual({
			revoked, observed,
			identity: await f.acquire({ ...identity, accountId: 'selected', reason: 'renewal' }),
			stored: f.authentication.getAuthToken({ resource: copilotEntraDiscoveryResource, scopes: ['User.Read'] }),
			requirement: f.bridge.authenticationRequired.get(),
		}, {
			revoked: 1, observed: [''],
			identity: { kind: 'unavailable' },
			stored: undefined,
			requirement: {
				resource: { resource: copilotEntraDiscoveryResource, authorization_servers: [copilotEntraAuthorizationServer], scopes_supported: ['User.Read'], required: false },
				reason: AuthRequiredReason.Expired,
			},
		});
	});

	test('a repeated withdrawal keeps the advertised requirement, and another account can then sign in', async () => {
		const f = fixture();
		await f.signIn();
		await f.authenticate({ resource: copilotEntraDiscoveryResource, token: '' });
		await f.authenticate({ resource: copilotEntraDiscoveryResource, token: '' });
		const reason = f.bridge.authenticationRequired.get()?.reason;
		await f.authenticate(f.credential(undefined, undefined, 'replacement'));
		assert.deepStrictEqual({
			reason,
			identity: await f.acquire(identity),
			storedAccount: f.authentication.getAuthCredential({ resource: copilotEntraDiscoveryResource, scopes: ['User.Read'] })?.accountId,
		}, { reason: AuthRequiredReason.Expired, identity: { kind: 'identity', accountId: 'replacement', tenantId: 'tenant' }, storedAccount: 'replacement' });
	});

	test('an empty token keeps the account signed in only when it names the host\'s account and the host is waiting for that service credential', async () => {
		const emu = tokenRequest();
		const m365 = tokenRequest(copilotEntraM365Audience);
		const emuResource = copilotEntraResources.get(copilotEntraEmuAudience)!;
		const m365Resource = copilotEntraResources.get(copilotEntraM365Audience)!;
		const signedIn = async () => {
			const f = fixture();
			await f.signIn();
			let revoked = 0;
			store.add(f.bridge.onDidRevoke(() => revoked++));
			let authenticated = 0;
			store.add(f.authentication.onDidAuthenticate(() => authenticated++));
			const state = async () => ({
				revoked, identity: (await f.acquire({ ...identity, accountId: 'selected', reason: 'renewal' })).kind,
				askedFor: f.bridge.getProtectedResources().map(resource => resource.resource),
			});
			const refused = (params: AuthenticateParams) => f.authenticate(params).then(() => ({ refused: undefined, authenticated }), error => ({ refused: error.message, authenticated }));
			return { ...f, state, refused };
		};

		const askedFor = await signedIn();
		askedFor.acquire(emu);
		const declined = await askedFor.authenticate(createCopilotEntraNoCredentialAnswer(emuResource, emu.scopes, 'selected'));

		// The host rejects an empty token that names another account, and keeps the credential it holds.
		const otherAccount = await signedIn();
		otherAccount.acquire(emu);
		otherAccount.acquire(m365);
		await otherAccount.authenticate(otherAccount.credential(m365Resource, m365.scopes));
		const otherAccountRefused = [
			await otherAccount.refused(createCopilotEntraNoCredentialAnswer(emuResource, emu.scopes, 'other')),
			await otherAccount.refused(createCopilotEntraNoCredentialAnswer(m365Resource, m365.scopes, 'other')),
		];

		// An empty token that names no account still signs the account out.
		const unidentified = await signedIn();
		unidentified.acquire(emu);
		await unidentified.authenticate({ resource: emuResource, scopes: emu.scopes, token: '' });

		// The host is also waiting for the identity credential here, and its empty token still signs the account out.
		const identityEnded = await signedIn();
		identityEnded.acquire(emu);
		identityEnded.acquire({ ...identity, reason: 'forceInteractive' });
		await identityEnded.authenticate({ resource: copilotEntraDiscoveryResource, scopes: ['User.Read'], token: '' });

		const held = await signedIn();
		held.acquire(m365);
		await held.authenticate(held.credential(m365Resource, m365.scopes));
		await held.authenticate(createCopilotEntraNoCredentialAnswer(m365Resource, m365.scopes, 'selected'));

		const signedOut = await signedIn();
		signedOut.acquire(emu);
		await signedOut.authenticate({ resource: copilotEntraDiscoveryResource, scopes: ['User.Read'], token: '' });
		await signedOut.authenticate({ resource: emuResource, scopes: emu.scopes, token: '' });

		const ended = { revoked: 1, identity: 'unavailable', askedFor: [copilotEntraDiscoveryResource] };
		const refused = { refused: 'Microsoft authentication requires the original account.', authenticated: 1 };
		assert.deepStrictEqual({
			declined, askedFor: await askedFor.state(), stillAnswered: askedFor.acquire(emu),
			otherAccountRefused, otherAccount: await otherAccount.state(), otherAccountHeld: otherAccount.acquire(m365),
			unidentified: await unidentified.state(), identityEnded: await identityEnded.state(), held: await held.state(), signedOut: await signedOut.state(),
		}, {
			declined: { authenticated: true },
			askedFor: { revoked: 0, identity: 'identity', askedFor: [copilotEntraDiscoveryResource, emuResource] },
			stillAnswered: { kind: 'unavailable' },
			otherAccountRefused: [refused, refused],
			otherAccount: { revoked: 0, identity: 'identity', askedFor: [copilotEntraDiscoveryResource, emuResource] },
			otherAccountHeld: { kind: 'token', accountId: 'selected', accessToken: 'synthetic-resource-credential' },
			unidentified: ended, identityEnded: ended, held: ended, signedOut: ended,
		});
	});

	test('an expired credential stays quarantined until the same account supplies a replacement', async () => {
		await runWithFakedTimers({}, async () => {
			const f = fixture();
			await f.signIn();
			let revoked = 0;
			store.add(f.bridge.onDidRevoke(() => revoked++));
			const request = tokenRequest();
			await f.acquire(request);
			const credential = f.credential(copilotEntraResources.get(copilotEntraEmuAudience), request.scopes);
			await f.authenticate({ ...credential, expiresIn: 1 });
			await timeout(1_001);
			const expired = f.acquire(request);
			const reason = f.bridge.authenticationRequired.get()?.reason;
			await assert.rejects(f.authenticate(credential), /replacement credential/i);
			await assert.rejects(f.authenticate(f.credential(credential.resource, request.scopes, 'other')), /original account/i);
			await f.authenticate({ ...credential, token: 'renewed-credential' });
			assert.deepStrictEqual({
				expired, reason, revoked,
				renewed: f.acquire(request),
				identity: f.acquire({ ...identity, accountId: 'selected', reason: 'renewal' }),
			}, {
				expired: { kind: 'unavailable' }, reason: AuthRequiredReason.Expired,
				revoked: 0,
				renewed: { kind: 'token', accountId: 'selected', accessToken: 'renewed-credential' },
				identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' },
			});
		});
	});

	test('forceInteractive does not silently reuse the established identity', async () => {
		const f = fixture();
		await f.signIn();
		assert.deepStrictEqual(await f.acquire({ ...identity, reason: 'forceInteractive' }), { kind: 'unavailable' });
		assert.strictEqual(f.bridge.authenticationRequired.get()?.resource.resource, copilotEntraDiscoveryResource);
	});

	test('cancellation returns immediately without clearing the established authority or advertising work', async () => {
		const f = fixture();
		await f.signIn();
		const cancellation = store.add(new CancellationTokenSource());
		cancellation.cancel();
		assert.deepStrictEqual({
			result: await f.acquire(tokenRequest(), cancellation.token),
			requirement: f.bridge.authenticationRequired.get(),
			identity: await f.acquire(identity),
		}, { result: { kind: 'cancelled' }, requirement: undefined, identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' } });
	});

	test('replay re-validates stored credentials without mutating anything: the bound identity passes, another account or an unadvertised scope is rejected', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		await f.acquire(request);
		const resource = copilotEntraResources.get(copilotEntraEmuAudience)!;
		await f.authenticate({ ...f.credential(resource, request.scopes), token: 'satisfied-resource' });
		const m365 = copilotEntraResources.get(copilotEntraM365Audience)!;
		const foreignStore = new class extends mock<IAgent>() {
			override getProtectedResources() { return [{ resource: m365 }]; }
			override async authenticate() { return true; }
		}();
		await f.authentication.authenticate({ ...f.credential(m365, [`${copilotEntraM365Audience}/.default`], 'other'), token: 'other-account' }, [foreignStore]);
		await f.authentication.authenticate({ ...f.credential(m365, ['unrequested']), token: 'unrequested-scope' }, [foreignStore]);
		await f.acquire(tokenRequest(copilotEntraM365Audience));
		const replayed: Record<string, string> = {};
		const changes: string[] = [];
		store.add(f.authentication.onDidChangeAuthToken(event => changes.push(event.resource)));
		await f.authentication.replay(new class extends mock<IAgent>() {
			override readonly id = 'copilotcli';
			override getProtectedResources() { return f.bridge.getProtectedResources(); }
			override async authenticate() { return false; }
			override async handleAuthenticationToken(params: AuthenticateParams) {
				try {
					const accepted = await f.bridge.authenticate(params);
					replayed[params.token] = accepted ? 'accepted' : 'ignored';
					return accepted;
				} catch (error) {
					replayed[params.token] = error instanceof Error ? error.message : 'rejected';
					throw error;
				}
			}
		}());
		assert.deepStrictEqual({
			replayed, changes,
			identity: await f.acquire({ ...identity, accountId: 'selected', reason: 'renewal' }),
			token: await f.acquire(request),
			foreign: await f.acquire(tokenRequest(copilotEntraM365Audience)),
		}, {
			replayed: {
				'synthetic-resource-credential': 'accepted',
				// A satisfied resource is no longer advertised, so its stored credential stays in the canonical store untouched.
				'satisfied-resource': 'Microsoft credential does not satisfy the advertised requirement.',
				'other-account': 'Microsoft authentication requires the original account.',
				'unrequested-scope': 'Microsoft credential does not satisfy the advertised requirement.',
			},
			changes: [],
			identity: { kind: 'identity', accountId: 'selected', tenantId: 'tenant' },
			token: { kind: 'token', accountId: 'selected', accessToken: 'satisfied-resource' },
			foreign: { kind: 'unavailable' },
		});
	});

	test('explicit sign-out forgets accepted credentials and rejects late replies', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		await f.acquire(request);
		const credential = f.credential(copilotEntraResources.get(copilotEntraEmuAudience), request.scopes);
		await f.authenticate(credential);
		let revoked = 0;
		store.add(f.bridge.onDidRevoke(() => revoked++));
		await f.authenticate({ resource: copilotEntraDiscoveryResource, token: '' });
		await assert.rejects(f.authenticate(credential), /advertised requirement/i);
		assert.deepStrictEqual({
			revoked,
			renewal: await f.acquire({ ...identity, accountId: 'selected', reason: 'renewal' }),
			stored: f.authentication.getAuthToken({ resource: credential.resource, scopes: request.scopes }),
			resources: f.bridge.getProtectedResources().map(resource => resource.resource),
		}, { revoked: 1, renewal: { kind: 'unavailable' }, stored: undefined, resources: [copilotEntraDiscoveryResource] });
	});

	test('a delayed initial identity cannot overwrite another account accepted before it commits', async () => {
		const f = fixture();
		await f.acquire(identity);
		const gate = new DeferredPromise<void>();
		const started = new DeferredPromise<void>();
		const delayed = new class extends mock<IAgent>() {
			override getProtectedResources() { return []; }
			override async handleAuthenticationToken() { started.complete(); await gate.p; return false; }
		}();
		const params = { ...f.credential(), scopes: ['User.Read', 'additional'] };
		const write = f.authentication.authenticate(params, [f.provider, delayed]);
		const rejected = assert.rejects(write, /original account/i);
		await started.p;
		await f.authenticate(f.credential(undefined, undefined, 'replacement'));
		gate.complete();
		await rejected;
		assert.deepStrictEqual({
			identity: await f.acquire(identity),
			stale: f.authentication.getAuthCredential({ resource: params.resource, scopes: params.scopes }),
			account: f.authentication.getAuthCredential({ resource: copilotEntraDiscoveryResource, scopes: ['User.Read'] })?.accountId,
		}, { identity: { kind: 'identity', accountId: 'replacement', tenantId: 'tenant' }, stale: undefined, account: 'replacement' });
	});

	test('invalidating a resource preserves unrelated credentials and targeted MCP tokens', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		await f.acquire(request);
		const resource = copilotEntraResources.get(copilotEntraEmuAudience)!;
		await f.authenticate(f.credential(resource, request.scopes));
		const replayed: string[] = [];
		const other = new class extends mock<IAgent>() {
			override getProtectedResources() { return [{ resource: 'https://api.github.com' }]; }
			override async authenticate() { return true; }
			override async handleAuthenticationToken(params: AuthenticateParams) {
				replayed.push(params.token);
				return params.target !== undefined;
			}
		}();
		await f.authentication.authenticate({ resource: 'https://api.github.com', token: 'github-credential' }, [other]);
		await f.authentication.authenticate({
			resource, token: 'mcp-credential', scopes: request.scopes,
			target: { kind: AuthenticateTargetKind.McpServer, session: 'other-agent:/opaque-session', customizationId: 'mcp' },
		}, [other]);
		replayed.length = 0;
		f.authentication.invalidateAuthTokens(resource);
		await f.authentication.replay(other);
		assert.deepStrictEqual({
			graph: f.authentication.getAuthToken({ resource: copilotEntraDiscoveryResource, scopes: ['User.Read'] }),
			github: f.authentication.getAuthToken({ resource: 'https://api.github.com' }),
			emu: f.authentication.getAuthToken({ resource, scopes: request.scopes }),
			targetRetained: replayed.includes('mcp-credential'),
		}, { graph: 'synthetic-resource-credential', github: 'github-credential', emu: undefined, targetRetained: true });
	});

	test('unsupported client, tenant, account or resource returns unavailable without changing the identity', async () => {
		const f = fixture();
		await f.signIn();
		const request = tokenRequest();
		const requests: EntraTokenProviderArgs[] = [
			{ ...identity, accountId: 'other' }, { ...request, clientId: 'other-client' }, { ...request, tenant: 'other-tenant' },
			{ ...request, audience: copilotEntraM365Audience }, { ...request, scopes: [] },
		];
		assert.deepStrictEqual(await Promise.all(requests.map(request => f.acquire(request))), requests.map(() => ({ kind: 'unavailable' })));
	});

	test('resource publication follows credentials and authority rather than a pending SDK callback', async () => {
		const f = fixture();
		let resources: string[] = [];
		store.add(autorun(reader => { resources = f.bridge.getProtectedResources(reader).map(resource => resource.resource); }));
		await f.signIn();
		await f.acquire(tokenRequest());
		assert.deepStrictEqual(resources, [copilotEntraDiscoveryResource, copilotEntraResources.get(copilotEntraEmuAudience)]);
		await f.authenticate({ resource: copilotEntraDiscoveryResource, token: '' });
		assert.deepStrictEqual(resources, [copilotEntraDiscoveryResource]);
	});
});
