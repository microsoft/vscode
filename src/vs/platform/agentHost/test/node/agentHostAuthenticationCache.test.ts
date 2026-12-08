/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFile, type ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import sinon from 'sinon';
import { DeferredPromise, raceCancellationError, Sequencer, timeout } from '../../../../base/common/async.js';
import { cancelOnDispose, CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableValue, type IReader } from '../../../../base/common/observable.js';
import { join } from '../../../../base/common/path.js';
import { mock } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgent } from '../../common/agent.js';
import { AuthRequiredReason } from '../../common/state/sessionActions.js';
import type { ModelSelection, ProtectedResourceMetadata } from '../../common/state/protocol/state.js';
import { AuthenticateTargetKind } from '../../common/state/sessionProtocol.js';
import { AgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { AgentHostAuthenticationCache, type IAgentHostAuthenticationCache } from '../../node/agentHostAuthenticationCache.js';
import { AgentHostAuthenticationScope } from '../../node/agentHostAuthenticationScope.js';

class TestKeychain implements IAgentHostAuthenticationCache {
	readonly type = 'persisted';
	value: string | undefined;
	reads = 0;
	writes = 0;
	deletes = 0;
	readGate: Promise<void> | undefined;
	writeGate: Promise<void> | undefined;
	deleteGate: Promise<void> | undefined;
	fail = false;
	pendingCleanup = false;

	async get(_key?: string, token = CancellationToken.None): Promise<string | undefined> {
		this.reads++;
		const value = this.value;
		await raceCancellationError(Promise.resolve(this.readGate), token);
		if (this.fail) { throw new Error('keychain locked'); }
		return value;
	}
	async set(_key: string, value: string, token = CancellationToken.None): Promise<void> {
		this.writes++;
		this.pendingCleanup = true;
		await raceCancellationError(Promise.resolve(this.writeGate), token);
		if (this.fail) { throw new Error('keychain locked'); }
		this.value = value;
	}
	async delete(_key?: string, token = CancellationToken.None): Promise<void> {
		if (!this.pendingCleanup && this.value === undefined) {
			return;
		}
		this.deletes++;
		await raceCancellationError(Promise.resolve(this.deleteGate), token);
		if (this.fail) { throw new Error('keychain locked'); }
		this.value = undefined;
		this.pendingCleanup = false;
	}
}

suite('AgentHostAuthenticationCache', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = 'https://api.github.com';
	const credential = { resource, token: 'synthetic-access-token', scopes: ['read:user'], expiresIn: 60 };

	function create<T extends IAgentHostAuthenticationCache = TestKeychain>(enabled = false, storage?: T, accepts = true) {
		const cache = storage ?? new TestKeychain();
		const changed = store.add(new Emitter<void>());
		const calls: string[] = [];
		const errors: string[] = [];
		const provider = new class extends mock<IAgent>() {
			override getProtectedResources() { return [{ resource, scopes_supported: credential.scopes }]; }
			override async authenticate(_resource: string, token: string) { calls.push(token); return accepts; }
		}();
		const log = store.add(new class extends NullLogService {
			override error(...args: unknown[]): void { errors.push(args.map(String).join(' ')); }
		}());
		const service = store.add(new AgentHostAuthenticationService(log, fetch, undefined, {
			storage: cache, isEnabled: () => enabled, getResource: () => ({ resource, scopes_supported: credential.scopes }), onDidChange: changed.event,
		}));
		return {
			service, provider, storage: cache, calls, errors,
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

	test('model-specific cache eligibility overrides optional auth and observes the selected requirement', () => {
		const { service } = create(true);
		const requirement = observableValue<ProtectedResourceMetadata | undefined>('automation requirement', { resource });
		const model = { id: 'selected-model' };
		const selections: (ModelSelection | undefined)[] = [];
		const provider = new class extends mock<IAgent>() {
			override getProtectedResources() { return [{ resource, required: false }]; }
			override getAuthenticationResourceForAutomation(selection: ModelSelection | undefined, reader?: IReader) {
				selections.push(selection);
				return requirement.read(reader);
			}
		}();
		const eligible: boolean[] = [];
		store.add(autorun(reader => eligible.push(service.canRecoverCachedAuthentication(provider, reader, model))));
		requirement.set(undefined, undefined);
		requirement.set({ resource: 'https://other.example.test' }, undefined);
		requirement.set({ resource }, undefined);
		assert.deepStrictEqual({ eligible, selections }, {
			eligible: [true, false, false, true], selections: [model, model, model, model],
		});
	});

	for (const requirement of [undefined, { resource: 'https://other.example.test' }]) {
		test(`model-specific cache eligibility does not fall through for ${requirement?.resource ?? 'no requirement'}`, () => {
			const { service } = create(true);
			const provider = new class extends mock<IAgent>() {
				override readonly authenticationRequired = observableValue('challenge', { resource: { resource }, reason: AuthRequiredReason.Expired });
				override getProtectedResources() { return [{ resource }]; }
				override getAuthenticationResourceForAutomation() { return requirement; }
			}();
			assert.strictEqual(service.canRecoverCachedAuthentication(provider, undefined, { id: 'external-model' }), false);
		});
	}

	for (const cache of ['absent', 'disabled'] as const) {
		test(`cache-off eligibility never calls the model requirement with cache ${cache}`, async () => {
			const fixture = create();
			const service = cache === 'absent' ? store.add(new AgentHostAuthenticationService(new NullLogService())) : fixture.service;
			let requirements = 0;
			fixture.provider.getAuthenticationResourceForAutomation = () => {
				requirements++;
				return { resource };
			};
			const eligible = service.canRecoverCachedAuthentication(fixture.provider, undefined, { id: 'selected-model' });
			const recovered = eligible && await service.recoverCachedAuthentication([fixture.provider]);
			const connected = await service.authenticate(credential, [fixture.provider]);
			assert.deepStrictEqual({ eligible, recovered, connected, requirements, reads: fixture.storage.reads, writes: fixture.storage.writes }, {
				eligible: false, recovered: false, connected: { authenticated: true }, requirements: 0, reads: 0, writes: 0,
			});
		});
	}

	test('legacy cache eligibility preserves usable credentials and explicit authentication challenges', async () => {
		const { service, provider } = create(true);
		const initially = service.canRecoverCachedAuthentication(provider);
		await service.authenticate(credential, [provider]);
		const authenticated = service.canRecoverCachedAuthentication(provider);
		const challenged = new class extends mock<IAgent>() {
			override readonly authenticationRequired = observableValue('challenge', { resource: { resource }, reason: AuthRequiredReason.Expired });
		}();
		const legacyChallenge = service.canRecoverCachedAuthentication(challenged);
		challenged.getAuthenticationResourceForAutomation = () => ({ resource });
		assert.deepStrictEqual({ initially, authenticated, legacyChallenge, modelChallenge: service.canRecoverCachedAuthentication(challenged, undefined, { id: 'selected-model' }) }, {
			initially: true, authenticated: false, legacyChallenge: true, modelChallenge: true,
		});
	});

	for (const cache of ['absent', 'disabled', 'enabled'] as const) {
		test(`ordinary overlapping authentication preserves different scopes with cache ${cache}`, async () => {
			const fixture = create(cache === 'enabled');
			const service = cache === 'absent'
				? store.add(new AgentHostAuthenticationService(new NullLogService()))
				: fixture.service;
			const entered = new DeferredPromise<void>();
			const accepted = new DeferredPromise<void>();
			fixture.provider.authenticate = async (_resource, token) => {
				if (token === credential.token) {
					await entered.complete();
					await accepted.p;
				}
				return true;
			};
			const replacement = { ...credential, token: 'new-client-token', scopes: [...credential.scopes, 'repo'] };
			const pending = service.authenticate(credential, [fixture.provider]);
			await entered.p;
			const newer = await service.authenticate(replacement, [fixture.provider]);
			await accepted.complete();
			assert.deepStrictEqual({
				earlier: await pending, newer,
				originalScope: service.getAuthCredential(credential)?.token,
				newerScope: service.getAuthCredential(replacement)?.token,
				reads: fixture.storage.reads, writes: fixture.storage.writes,
			}, {
				earlier: { authenticated: true }, newer: { authenticated: true },
				originalScope: credential.token, newerScope: replacement.token,
				reads: 0, writes: cache === 'enabled' ? 2 : 0,
			});
		});
	}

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

	test('disposing the host cancels an in-flight cache read before provider authentication', async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		const second = create(true, first.storage);
		const read = new DeferredPromise<void>();
		first.storage.readGate = read.p;
		const recovery = second.service.recoverCachedAuthentication([second.provider]);
		const cancelled = assert.rejects(recovery, CancellationError);
		await timeout(0);
		second.service.dispose();
		await read.complete();
		await cancelled;
		assert.deepStrictEqual({ calls: second.calls, writes: first.storage.writes }, { calls: [], writes: 1 });
	});

	test('shutdown drains a settings-triggered write and preserves it for a fresh host', async () => {
		const first = create();
		await first.service.authenticate(credential, [first.provider]);
		const written = new DeferredPromise<void>();
		first.storage.writeGate = written.p;
		await first.configure(true);
		let finished = false;
		const shutdown = first.service.shutdown().then(() => { finished = true; });
		await timeout(0);
		const finishedBeforeWrite = finished;
		await written.complete();
		await shutdown;
		const second = create(true, first.storage);
		const recovered = await second.service.recoverCachedAuthentication([second.provider]);
		assert.deepStrictEqual({ finishedBeforeWrite, recovered, calls: second.calls }, {
			finishedBeforeWrite: false, recovered: true, calls: [credential.token],
		});
	});

	for (const operation of ['disable', 'sign-out'] as const) {
		test(`shutdown drains pending ${operation} deletion before a fresh host starts`, async () => {
			const first = create(true);
			await first.service.authenticate(credential, [first.provider]);
			const deleted = new DeferredPromise<void>();
			first.storage.deleteGate = deleted.p;
			const cleanup = operation === 'disable'
				? first.configure(false)
				: first.service.authenticate({ ...credential, token: '' }, [first.provider]);
			let finished = false;
			const shutdown = first.service.shutdown().then(() => { finished = true; });
			await timeout(0);
			const finishedBeforeDeletion = finished;
			await deleted.complete();
			await Promise.all([cleanup, shutdown]);
			const second = create(false, first.storage);
			await second.service.shutdown();
			assert.deepStrictEqual({ finishedBeforeDeletion, cached: first.storage.value, pending: first.storage.pendingCleanup }, {
				finishedBeforeDeletion: false, cached: undefined, pending: false,
			});
		});
	}

	test('shutdown cancels stalled deletion within the host budget and a fresh host retries cleanup', () => runWithFakedTimers({}, async () => {
		const first = create(true);
		await first.service.authenticate(credential, [first.provider]);
		const deleted = new DeferredPromise<void>();
		first.storage.deleteGate = deleted.p;
		await first.configure(false);
		const started = Date.now();
		await first.service.shutdown();
		const elapsed = Date.now() - started;
		const pendingBeforeRestart = first.storage.pendingCleanup;
		await deleted.complete();
		const second = create(false, first.storage);
		await second.service.shutdown();
		assert.deepStrictEqual({ elapsed, pendingBeforeRestart, cached: first.storage.value, pending: first.storage.pendingCleanup }, {
			elapsed: 1_000, pendingBeforeRestart: true, cached: undefined, pending: false,
		});
	}));

	test('shutdown prevents late cached provider acceptance from rewriting the keychain', async () => {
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
		const recovery = second.service.recoverCachedAuthentication([second.provider]);
		const cancelled = assert.rejects(recovery, CancellationError);
		await entered.p;
		await second.service.shutdown();
		await accepted.complete();
		await cancelled;
		await assert.rejects(second.service.recoverCachedAuthentication([second.provider]), CancellationError);
		assert.deepStrictEqual({ writes: first.storage.writes, deletes: first.storage.deletes }, { writes: 1, deletes: 0 });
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

	for (const action of ['sign-out', 'replacement'] as const) {
		for (const phase of ['provider', 'handler', 'completion'] as const) {
			test(`different scopes ${action} supersedes cached recovery during ${phase}`, async () => {
				const first = create(true);
				await first.service.authenticate(credential, [first.provider]);
				const second = create(true, first.storage);
				const entered = new DeferredPromise<void>();
				const accepted = new DeferredPromise<void>();
				const pause = async (stage: typeof phase, token: string) => {
					if (stage === phase && token === credential.token) {
						await entered.complete();
						await accepted.p;
					}
				};
				let providerGeneration = 0;
				let providerToken: string | undefined;
				second.provider.authenticate = async (_resource, token) => {
					second.calls.push(token);
					const generation = ++providerGeneration;
					await pause('provider', token);
					if (generation === providerGeneration) {
						providerToken = token || undefined;
					}
					return true;
				};
				second.provider.handleAuthenticationToken = async params => {
					await pause('handler', params.token);
					return false;
				};
				second.provider.completeAuthentication = async params => {
					await pause('completion', params.token);
				};
				const recovery = second.service.recoverCachedAuthentication([second.provider]);
				await entered.p;
				const token = action === 'replacement' ? 'new-client-token' : '';
				await second.service.authenticate({ ...credential, token, scopes: [...credential.scopes, 'repo'] }, [second.provider]);
				const beforeOldCompletion = second.service.getAuthCredential(credential)?.token;
				await accepted.complete();
				const recovered = await recovery;
				const current = second.service.getAuthCredential(credential)?.token;
				const cached = first.storage.value ? JSON.parse(first.storage.value).token : undefined;
				const writes = first.storage.writes;
				const restarted = create(true, first.storage);
				const recoveredAfterRestart = await restarted.service.recoverCachedAuthentication([restarted.provider]);
				assert.deepStrictEqual({
					recovered, beforeOldCompletion, current, cached, writes, providerToken,
					calls: second.calls, recoveredAfterRestart,
					restarted: restarted.service.getAuthCredential(credential)?.token,
				}, {
					recovered: false, beforeOldCompletion: token || undefined,
					current: token || undefined, cached: token || undefined,
					writes: token ? 2 : 1, providerToken: token || undefined,
					calls: [credential.token, token], recoveredAfterRestart: !!token,
					restarted: token || undefined,
				});
			});
		}
	}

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

	suite('native bridge', () => {
		let directory: string;
		let storagePath: string;

		setup(async () => {
			directory = await fs.mkdtemp(join(tmpdir(), 'vscode-agent-auth-cache-'));
			storagePath = join(directory, 'configuration.json');
		});

		teardown(async () => {
			await fs.rm(directory, { recursive: true, force: true });
		});

		function nativeFixture(afterOperation?: (operation: string) => void) {
			const keychainPath = join(directory, 'synthetic-keychain');
			const operations: string[] = [];
			let failure: string | undefined;
			const createStorage = (fileSystem?: ConstructorParameters<typeof AgentHostAuthenticationCache>[3]) => new AgentHostAuthenticationCache('test-cli', storagePath, (_command, args, options, callback) => {
				const operation = args[2];
				operations.push(operation);
				return execFile(process.execPath, ['-e', `
					const fs = require('fs');
					const [operation, file, fail] = process.argv.slice(1);
					let input = '';
					process.stdin.setEncoding('utf8');
					process.stdin.on('data', chunk => input += chunk);
					process.stdin.on('end', () => {
						if (fail === 'true') { process.exitCode = 1; return; }
						if (operation === 'set') { fs.writeFileSync(file, input); }
						if (operation === 'get' && fs.existsSync(file)) { process.stdout.write(fs.readFileSync(file)); }
						if (operation === 'delete') { fs.rmSync(file, { force: true }); }
					});
				`, operation, keychainPath, String(failure === operation)], {
					...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
				}, (error, stdout) => {
					callback(error, stdout);
					if (!error) {
						afterOperation?.(operation);
					}
				});
			}, fileSystem);
			return { createStorage, operations, fail: (operation?: string) => { failure = operation; } };
		}

		for (const operation of ['sign-out', 'disable'] as const) {
			test(`durable revocation blocks failed ${operation} deletion across enabled restarts`, async () => {
				const native = nativeFixture();
				const first = create(true, native.createStorage());
				await first.service.authenticate(credential, [first.provider]);
				native.fail('delete');
				if (operation === 'sign-out') {
					await assert.rejects(first.service.authenticate({ ...credential, token: '' }, [first.provider]), /cache could not be cleared/);
				} else {
					await first.configure(false);
				}
				await first.service.shutdown();
				first.service.dispose();

				const retry = create(true, native.createStorage());
				await assert.rejects(retry.service.recoverCachedAuthentication([retry.provider]), /Unable to read/);
				const retained = JSON.parse(await fs.readFile(`${storagePath}.auth-cache`, 'utf8'));
				native.fail();
				const restarted = create(true, native.createStorage());
				const recovered = await restarted.service.recoverCachedAuthentication([restarted.provider]);
				assert.deepStrictEqual({
					recovered, retained, providerCalls: [...retry.calls, ...restarted.calls],
					operations: native.operations, files: await fs.readdir(directory), errors: first.errors.length,
				}, {
					recovered: false, retained: { version: 1, state: 'revoked' }, providerCalls: [],
					operations: ['set', 'delete', 'delete', 'delete'], files: [], errors: 1,
				});
			});
		}

		test('durable revocation blocks a failed replacement but permits a later accepted credential', async () => {
			const native = nativeFixture();
			const first = create(true, native.createStorage());
			await first.service.authenticate(credential, [first.provider]);
			native.fail('set');
			const replacement = { ...credential, token: 'synthetic-replacement' };
			const accepted = await first.service.authenticate(replacement, [first.provider]);
			await first.service.shutdown();
			first.service.dispose();
			native.fail();

			const restarted = create(true, native.createStorage());
			const recoveredOld = await restarted.service.recoverCachedAuthentication([restarted.provider]);
			const callsBeforeSignIn = [...restarted.calls];
			await restarted.service.authenticate(replacement, [restarted.provider]);
			await restarted.service.shutdown();
			restarted.service.dispose();
			const final = create(true, native.createStorage());
			assert.deepStrictEqual({
				accepted, recoveredOld, callsBeforeSignIn,
				recoveredNew: await final.service.recoverCachedAuthentication([final.provider]),
				calls: final.calls, errors: first.errors.length, operations: native.operations,
				record: await fs.readFile(`${storagePath}.auth-cache`, 'utf8'),
			}, {
				accepted: { authenticated: true }, recoveredOld: false, callsBeforeSignIn: [],
				recoveredNew: true, calls: [replacement.token], errors: 1,
				operations: ['set', 'set', 'delete', 'set', 'get', 'set'], record: JSON.stringify({ version: 1, state: 'usable' }),
			});
		});

		test('durable revocation treats legacy empty records as cleanup-only', async () => {
			const native = nativeFixture();
			await native.createStorage().set('test-key', 'synthetic-value');
			await fs.writeFile(`${storagePath}.auth-cache`, '');
			const recovered = await native.createStorage().get();
			assert.deepStrictEqual({ recovered, operations: native.operations, files: await fs.readdir(directory) }, {
				recovered: undefined, operations: ['set', 'delete'], files: [],
			});
		});

		test('durable revocation rejects malformed, unsupported and oversized records without native reads', async () => {
			const native = nativeFixture();
			for (const record of ['{', 'null', '{"version":2,"state":"usable"}', '{"version":1,"state":"pending"}', '{"version":1,"state":"usable","extra":true}', `${' '.repeat(1024)}{"version":1,"state":"usable"}`]) {
				await fs.writeFile(`${storagePath}.auth-cache`, record);
				await assert.rejects(native.createStorage().get(), /authentication cache/);
			}
			assert.deepStrictEqual(native.operations, []);
		});

		test('durable revocation invalidates existing credentials even when the bridge is unavailable', async () => {
			const native = nativeFixture();
			await native.createStorage().set('test-key', 'synthetic-value');
			const unavailable = new AgentHostAuthenticationCache(undefined, storagePath);
			await assert.rejects(unavailable.set('test-key', 'synthetic-replacement'), /requires a keychain-capable VS Code CLI/);
			const recovered = await native.createStorage().get();
			assert.deepStrictEqual({ recovered, operations: native.operations, files: await fs.readdir(directory) }, {
				recovered: undefined, operations: ['set', 'delete'], files: [],
			});
		});

		test('durable revocation never publishes a native write cancelled at completion', async () => {
			const lifetime = store.add(new DisposableStore());
			const token = cancelOnDispose(lifetime);
			const native = nativeFixture(operation => {
				if (operation === 'set') {
					lifetime.dispose();
				}
			});
			await assert.rejects(native.createStorage().set('test-key', 'synthetic-value', token), CancellationError);
			const recovered = await native.createStorage().get();
			assert.deepStrictEqual({ recovered, operations: native.operations, files: await fs.readdir(directory) }, {
				recovered: undefined, operations: ['set', 'delete'], files: [],
			});
		});

		for (const afterKeychain of [false, true]) {
			for (const failure of ['create', 'write', 'flush', 'rename'] as const) {
				test(`cache state ${failure} failure ${afterKeychain ? 'after' : 'before'} keychain replacement preserves the previous record`, async () => {
					const native = nativeFixture();
					await native.createStorage().set('test-key', 'synthetic-original');
					const failingPhase = () => (native.operations.length > 1) === afterKeychain;
					const cache = native.createStorage({
						...fs,
						open: async (...args) => {
							const fail = args[1] === 'wx' && failingPhase();
							if (fail && failure === 'create') {
								throw new Error('Synthetic private file error');
							}
							const file = await fs.open(...args);
							if (fail && (failure === 'write' || failure === 'flush')) {
								const stub = sinon.stub(file, failure === 'write' ? 'writeFile' : 'sync').rejects(new Error('Synthetic private file error'));
								store.add(toDisposable(() => stub.restore()));
							}
							return file;
						},
						rename: async (...args) => {
							if (failingPhase() && failure === 'rename') {
								throw new Error('Synthetic private file error');
							}
							await fs.rename(...args);
						},
					});
					await assert.rejects(cache.set('test-key', 'synthetic-replacement'), /^Error: Unable to persist the Agent Host authentication cache state\.$/);
					const record = JSON.parse(await fs.readFile(`${storagePath}.auth-cache`, 'utf8'));
					const temporaryFiles = (await fs.readdir(directory)).filter(file => file.endsWith('.tmp'));
					const recovered = await native.createStorage().get();
					assert.deepStrictEqual({ record, temporaryFiles, recovered, operations: native.operations }, {
						record: { version: 1, state: afterKeychain ? 'revoked' : 'usable' }, temporaryFiles: [],
						recovered: afterKeychain ? undefined : 'synthetic-original',
						operations: afterKeychain ? ['set', 'set', 'delete'] : ['set', 'get'],
					});
				});
			}
		}

		for (const duringRename of [false, true]) {
			test(`cancellation ${duringRename ? 'during' : 'before'} usable record publication retains revocation`, async () => {
				const lifetime = store.add(new DisposableStore());
				const token = cancelOnDispose(lifetime);
				const native = nativeFixture();
				const cache = native.createStorage({
					...fs,
					open: async (...args) => {
						const file = await fs.open(...args);
						if (!duringRename && native.operations.length > 0) {
							lifetime.dispose();
						}
						return file;
					},
					rename: async (...args) => {
						await fs.rename(...args);
						if (duringRename && native.operations.length > 0) {
							lifetime.dispose();
						}
					},
				});
				await assert.rejects(cache.set('test-key', 'synthetic-value', token), CancellationError);
				const record = JSON.parse(await fs.readFile(`${storagePath}.auth-cache`, 'utf8'));
				const recovered = await native.createStorage().get();
				assert.deepStrictEqual({ record, recovered, operations: native.operations, files: await fs.readdir(directory) }, {
					record: { version: 1, state: 'revoked' }, recovered: undefined, operations: ['set', 'delete'], files: [],
				});
			});
		}

		test('exclusive cache state creation never removes an unowned temporary file', async () => {
			const native = nativeFixture();
			let collision: string | undefined;
			const cache = native.createStorage({
				...fs,
				open: async (...args) => {
					collision = String(args[0]);
					await fs.writeFile(collision, 'unowned temporary file', { flag: 'wx' });
					throw new Error('Synthetic exclusive creation collision');
				},
			});
			await assert.rejects(cache.set('test-key', 'synthetic-value'), /Unable to persist/);
			assert.ok(collision);
			assert.deepStrictEqual({ contents: await fs.readFile(collision, 'utf8'), operations: native.operations }, {
				contents: 'unowned temporary file', operations: [],
			});
		});

		test('cache state reads fail explicitly without native access when the record is unreadable', async () => {
			const native = nativeFixture();
			await native.createStorage().set('test-key', 'synthetic-value');
			const cache = native.createStorage({
				...fs,
				open: async () => { throw new Error('Synthetic private file error'); },
			});
			await assert.rejects(cache.get(), /^Error: Unable to read the Agent Host authentication cache state\.$/);
			assert.deepStrictEqual(native.operations, ['set']);
		});

		test('cache state reads accept at most 1024 bytes', async () => {
			const native = nativeFixture();
			await native.createStorage().set('test-key', 'synthetic-value');
			const record = JSON.stringify({ version: 1, state: 'usable' }).padEnd(1024);
			await fs.writeFile(`${storagePath}.auth-cache`, record);
			const recovered = await native.createStorage().get();
			await fs.writeFile(`${storagePath}.auth-cache`, `${record} `);
			await assert.rejects(native.createStorage().get(), /Unable to read/);
			assert.deepStrictEqual({ recovered, operations: native.operations }, {
				recovered: 'synthetic-value', operations: ['set', 'get'],
			});
		});

		test('reset profiles do not restore credentials without their cleanup marker', async () => {
			let reads = 0;
			const createCache = () => new AgentHostAuthenticationCache('test-cli', storagePath, (_command, _args, options, callback) => {
				reads++;
				return execFile(process.execPath, ['-e', 'process.stdout.write("synthetic-cached-value")'], {
					...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
				}, callback);
			});
			await fs.writeFile(`${storagePath}.auth-cache`, JSON.stringify({ version: 1, state: 'usable' }));
			const beforeReset = await createCache().get();
			await fs.rm(`${storagePath}.auth-cache`);
			const afterReset = await createCache().get();
			assert.deepStrictEqual({ beforeReset, afterReset, reads }, {
				beforeReset: 'synthetic-cached-value', afterReset: undefined, reads: 1,
			});
		});

		test('marker inspection errors do not fall through to a keychain read', async () => {
			const cache = new AgentHostAuthenticationCache('test-cli', `${storagePath}\0`, () => {
				throw new Error('Unexpected keychain read');
			});
			await assert.rejects(cache.get(), /Unable to check.*cleanup marker/);
		});

		test('an unavailable bridge does not create cleanup work for a failed first write', async () => {
			const cache = new AgentHostAuthenticationCache(undefined, storagePath);
			await assert.rejects(cache.set('test-key', 'synthetic-value'), /requires a keychain-capable VS Code CLI/);
			await cache.delete();
			assert.deepStrictEqual(await fs.readdir(directory), []);
		});

		test('an unavailable native keychain bridge preserves existing cleanup intent without a fallback', async () => {
			await fs.writeFile(`${storagePath}.auth-cache`, '');
			const cache = new AgentHostAuthenticationCache(undefined, storagePath);
			await assert.rejects(cache.get(), /requires a keychain-capable VS Code CLI/);
			await assert.rejects(cache.set('test-key', 'synthetic-value'), /requires a keychain-capable VS Code CLI/);
			await assert.rejects(cache.delete(), /requires a keychain-capable VS Code CLI/);
			assert.deepStrictEqual(await fs.readdir(directory), ['configuration.json.auth-cache']);
		});

		for (const failure of ['cancellation', 'input failure'] as const) {
			test(`native ${failure} waits for the helper process to close`, async () => {
				await fs.writeFile(`${storagePath}.auth-cache`, JSON.stringify({ version: 1, state: 'usable' }));
				const lifetime = store.add(new DisposableStore());
				const token = cancelOnDispose(lifetime);
				const started = new DeferredPromise<ChildProcess>();
				const exited = new DeferredPromise<void>();
				let closed = false;
				const cache = new AgentHostAuthenticationCache('test-cli', storagePath, (_command, _args, options, callback) => {
					const child = execFile(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
						...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
					}, callback);
					child.once('spawn', () => { void started.complete(child); });
					child.once('error', error => { void started.error(error); });
					child.once('close', () => {
						closed = true;
						void exited.complete();
					});
					return child;
				});
				const operation = cache.get('test-key', token);
				const rejected = assert.rejects(operation, failure === 'cancellation' ? CancellationError : /keychain input failed/);
				try {
					const child = await started.p;
					if (failure === 'cancellation') {
						lifetime.dispose();
					} else {
						child.stdin?.emit('error', new Error('synthetic input failure'));
					}
					await rejected;
					assert.strictEqual(closed, true);
				} finally {
					lifetime.dispose();
					await exited.p;
				}
			});
		}
	});
});
