/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, Sequencer, timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { ISecretStorageProvider } from '../../../secrets/common/secrets.js';
import type { IAgent } from '../../common/agent.js';
import { AuthenticateTargetKind } from '../../common/state/sessionProtocol.js';
import { AgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { AgentHostAuthenticationCache } from '../../node/agentHostAuthenticationCache.js';
import { AgentHostAuthenticationScope } from '../../node/agentHostAuthenticationScope.js';

class TestKeychain implements ISecretStorageProvider {
	readonly type = 'persisted';
	value: string | undefined;
	reads = 0;
	writes = 0;
	deletes = 0;
	readGate: Promise<void> | undefined;
	deleteGate: Promise<void> | undefined;
	fail = false;
	pendingCleanup = false;

	async get(): Promise<string | undefined> {
		this.reads++;
		const value = this.value;
		await this.readGate;
		if (this.fail) { throw new Error('keychain locked'); }
		return value;
	}
	async set(_key: string, value: string): Promise<void> {
		this.writes++;
		this.pendingCleanup = true;
		if (this.fail) { throw new Error('keychain locked'); }
		this.value = value;
	}
	async delete(): Promise<void> {
		if (!this.pendingCleanup && this.value === undefined) {
			return;
		}
		this.deletes++;
		await this.deleteGate;
		if (this.fail) { throw new Error('keychain locked'); }
		this.value = undefined;
		this.pendingCleanup = false;
	}
}

suite('AgentHostAuthenticationCache', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = 'https://api.github.com';
	const credential = { resource, token: 'synthetic-access-token', scopes: ['read:user'], expiresIn: 60 };

	function create(enabled = false, storage = new TestKeychain(), accepts = true) {
		const changed = store.add(new Emitter<void>());
		const calls: string[] = [];
		const provider = new class extends mock<IAgent>() {
			override getProtectedResources() { return [{ resource, scopes_supported: credential.scopes }]; }
			override async authenticate(_resource: string, token: string) { calls.push(token); return accepts; }
		}();
		const service = store.add(new AgentHostAuthenticationService(new NullLogService(), fetch, undefined, {
			storage, isEnabled: () => enabled, getResource: () => ({ resource, scopes_supported: credential.scopes }), onDidChange: changed.event,
		}));
		return {
			service, provider, storage, calls,
			configure: async (value: boolean) => { enabled = value; changed.fire(); await timeout(0); },
		};
	}

	test('default off preserves connected authentication and sign-out without keychain access', async () => {
		const { service, provider, storage } = create();
		const accepted = await service.authenticate(credential, [provider]);
		const recovered = await service.recoverCachedAuthentication([provider]);
		await service.authenticate({ ...credential, token: '' }, [provider]);
		assert.deepStrictEqual({ accepted, recovered, reads: storage.reads, writes: storage.writes, deletes: storage.deletes }, {
			accepted: { authenticated: true }, recovered: false, reads: 0, writes: 0, deletes: 0,
		});
	});

	test('opt-in caches the current token and a fresh clientless host recovers it', async () => {
		const first = create();
		await first.service.authenticate(credential, [first.provider]);
		await first.configure(true);
		const second = create(true, first.storage);
		const recovered = await second.service.recoverCachedAuthentication([second.provider]);
		assert.deepStrictEqual({
			recovered, calls: second.calls, scopes: second.service.getAuthCredential(credential)?.scopes,
			cached: first.storage.value !== undefined,
		}, { recovered: true, calls: [credential.token], scopes: credential.scopes, cached: true });
	});

	test('concurrent clientless recoveries both wait for accepted provider authentication', async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		const second = create(true, first.storage);
		const entered = new DeferredPromise<void>();
		const accepted = new DeferredPromise<void>();
		second.provider.authenticate = async () => {
			await entered.complete();
			await accepted.p;
			return true;
		};
		let settled = 0;
		const recover = async () => {
			const result = await second.service.recoverCachedAuthentication([second.provider]);
			settled++;
			return result;
		};
		const recoveries = [recover(), recover()];
		await entered.p;
		await timeout(0);
		const settledBeforeAuthentication = settled;
		await accepted.complete();
		assert.deepStrictEqual({
			settledBeforeAuthentication, results: await Promise.all(recoveries), reads: first.storage.reads,
		}, { settledBeforeAuthentication: 0, results: [true, true], reads: 1 });
	});

	test('disabling during cached provider authentication revokes the pending credential', async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		const second = create(true, first.storage);
		const entered = new DeferredPromise<void>();
		const accepted = new DeferredPromise<void>();
		const authentication = new Sequencer();
		let providerToken: string | undefined;
		second.provider.authenticate = (_resource, token) => authentication.queue(async () => {
			if (token) {
				await entered.complete();
				await accepted.p;
			}
			providerToken = token || undefined;
			return true;
		});
		const recovery = second.service.recoverCachedAuthentication([second.provider]);
		await entered.p;
		await second.configure(false);
		await accepted.complete();
		const recovered = await recovery;
		const replay = create();
		await second.service.replay(replay.provider);
		assert.deepStrictEqual({
			recovered, cached: first.storage.value !== undefined,
			token: second.service.getAuthToken(credential), providerToken, replayed: replay.calls,
		}, { recovered: false, cached: false, token: undefined, providerToken: undefined, replayed: [] });
	});

	for (const beforeDisable of [true, false]) {
		test(`connected authentication ${beforeDisable ? 'before' : 'after'} disabling supersedes cached provider authentication`, async () => {
			const first = create(true);
			await first.service.authenticate(credential, [first.provider]);
			const second = create(true, first.storage);
			const entered = new DeferredPromise<void>();
			const accepted = new DeferredPromise<void>();
			const authentication = new Sequencer();
			let providerToken: string | undefined;
			second.provider.authenticate = (_resource, token) => authentication.queue(async () => {
				if (token === credential.token) {
					await entered.complete();
					await accepted.p;
				}
				providerToken = token || undefined;
				return true;
			});
			const recovery = second.service.recoverCachedAuthentication([second.provider]);
			await entered.p;
			const connect = () => second.service.authenticate({ ...credential, token: 'new-client-token' }, [second.provider]);
			const connectedBeforeDisable = beforeDisable ? connect() : undefined;
			await second.configure(false);
			const connected = connectedBeforeDisable ?? connect();
			await accepted.complete();
			const [recovered, result] = await Promise.all([recovery, connected]);
			assert.deepStrictEqual({
				recovered, result, cached: first.storage.value !== undefined,
				token: second.service.getAuthToken(credential), providerToken,
			}, { recovered: false, result: { authenticated: true }, cached: false, token: 'new-client-token', providerToken: 'new-client-token' });
		});
	}

	for (const state of ['missing', 'expired', 'malformed', 'rejected'] as const) {
		test(`${state} credentials cannot authenticate a clientless host`, async () => {
			const storage = new TestKeychain();
			if (state !== 'missing') {
				storage.value = state === 'malformed' ? '{"version":0}' : JSON.stringify({
					version: 1, resource, token: credential.token, scopes: credential.scopes,
					expiresAt: Date.now() + (state === 'expired' ? -1000 : 60_000),
				});
			}
			const { service, provider, calls } = create(true, storage, state !== 'rejected');
			assert.deepStrictEqual({
				recovered: await service.recoverCachedAuthentication([provider]),
				token: service.getAuthToken(credential), cached: storage.value !== undefined, calls: calls.length,
			}, { recovered: false, token: undefined, cached: false, calls: state === 'rejected' ? 1 : 0 });
		});
	}

	for (const action of ['sign-out', 'disable'] as const) {
		test(`${action} clears the keychain and prevents an in-flight read from restoring authentication`, async () => {
			const first = create(true);
			await first.service.authenticate(credential, [first.provider]);
			const second = create(true, first.storage);
			const read = new DeferredPromise<void>();
			first.storage.readGate = read.p;
			const recovery = second.service.recoverCachedAuthentication([second.provider]);
			await timeout(0);
			const clear = action === 'disable' ? second.configure(false) : second.service.authenticate({ ...credential, token: '' }, [second.provider]);
			await read.complete();
			await clear;
			assert.deepStrictEqual({
				recovered: await recovery, cached: first.storage.value !== undefined,
				token: second.service.getAuthToken(credential), nonemptyCalls: second.calls.filter(Boolean).length,
			}, { recovered: false, cached: false, token: undefined, nonemptyCalls: 0 });
		});
	}

	test('a connected client wins over an in-flight cached credential read', async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		const second = create(true, first.storage);
		const read = new DeferredPromise<void>();
		first.storage.readGate = read.p;
		const recovery = second.service.recoverCachedAuthentication([second.provider]);
		await timeout(0);
		const connected = second.service.authenticate({ ...credential, token: 'synthetic-new-token' }, [second.provider]);
		await read.complete();
		await connected;
		assert.deepStrictEqual({ recovered: await recovery, calls: second.calls }, { recovered: false, calls: ['synthetic-new-token'] });
	});

	test('rejected recovery cannot delete a newer connected-client cache entry', async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		const second = create(true, first.storage);
		const entered = new DeferredPromise<void>();
		const rejected = new DeferredPromise<void>();
		second.provider.authenticate = async (_resource: string, token: string) => {
			if (token === credential.token) {
				await entered.complete();
				await rejected.p;
				return false;
			}
			return true;
		};
		const recovery = second.service.recoverCachedAuthentication([second.provider]);
		await entered.p;
		await second.service.authenticate({ ...credential, token: 'new-client-token' }, [second.provider]);
		await rejected.complete();
		assert.deepStrictEqual({
			recovered: await recovery, cached: JSON.parse(first.storage.value!).token,
			current: second.service.getAuthToken(credential),
		}, { recovered: false, cached: 'new-client-token', current: 'new-client-token' });
	});

	test('disabled restart retries failed cache deletion and sign-out retries after unlock', async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		first.storage.fail = true;
		await first.configure(false);
		const second = create(false, first.storage);
		await timeout(0);
		first.storage.fail = false;
		await second.service.authenticate({ ...credential, token: '' }, [second.provider]);
		assert.deepStrictEqual({ cached: first.storage.value, pending: first.storage.pendingCleanup }, { cached: undefined, pending: false });
	});

	test('targeted tokens are not cached', async () => {
		const { service, provider, storage } = create(true);
		await service.authenticate({ ...credential, target: { kind: AuthenticateTargetKind.McpServer, session: 'mock:/session', customizationId: 'mcp:/server' } }, [provider]);
		assert.strictEqual(storage.writes, 0);
	});

	test('session-sponsored authentication never enters the shared cache', async () => {
		const { service, provider, storage } = create(true);
		const scope = store.add(new AgentHostAuthenticationScope(async params => params, () => { }, { apiOrigin: resource, userId: '1' }));
		await service.authenticate(credential, [provider], scope);
		assert.deepStrictEqual({ writes: storage.writes, shared: service.getAuthToken(credential) }, { writes: 0, shared: undefined });
	});

	test('sign-out supersedes cached provider authentication before slow keychain deletion finishes', async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		const second = create(true, first.storage);
		const entered = new DeferredPromise<void>();
		const authenticated = new DeferredPromise<void>();
		const deleted = new DeferredPromise<void>();
		second.provider.authenticate = async (_resource: string, token: string) => {
			if (token) {
				await entered.complete();
				await authenticated.p;
			}
			return true;
		};
		const recovery = second.service.recoverCachedAuthentication([second.provider]);
		await entered.p;
		first.storage.deleteGate = deleted.p;
		const signOut = second.service.authenticate({ ...credential, token: '' }, [second.provider]);
		await authenticated.complete();
		await timeout(0);
		await deleted.complete();
		await Promise.all([recovery, signOut]);
		assert.deepStrictEqual({ cached: first.storage.value, token: second.service.getAuthToken(credential) }, { cached: undefined, token: undefined });
	});

	test('keychain failures do not break connected authentication and are explicit on recovery and sign-out', async () => {
		const { service, provider, storage } = create(true);
		storage.fail = true;
		await service.authenticate(credential, [provider]);
		await assert.rejects(service.authenticate({ ...credential, token: '' }, [provider]), /cache could not be cleared/);
		await assert.rejects(service.recoverCachedAuthentication([provider]), /Unable to read/);
		assert.strictEqual(service.getAuthToken(credential), undefined);
	});

	test('an unavailable native keychain bridge fails without a storage fallback', async () => {
		const cache = new AgentHostAuthenticationCache(undefined, 'isolated-test-profile');
		await assert.rejects(cache.get(), /requires a keychain-capable VS Code CLI/);
	});
});
