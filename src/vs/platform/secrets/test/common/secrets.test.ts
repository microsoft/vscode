/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IEncryptionService, KEYRING_DECRYPTION_ERROR, KnownStorageProvider } from '../../../encryption/common/encryptionService.js';
import { NullLogService } from '../../../log/common/log.js';
import { BaseSecretStorageService, CROSS_APP_SHARED_SECRET_KEYS, secretStorageKey } from '../../common/secrets.js';
import { StorageValue } from '../../../../base/parts/storage/common/storage.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../storage/common/storage.js';

class TestEncryptionService implements IEncryptionService {
	_serviceBrand: undefined;
	private encryptedPrefix = 'encrypted+'; // prefix to simulate encryption
	setUsePlainTextEncryption(): Promise<void> {
		return Promise.resolve();
	}
	getKeyStorageProvider(): Promise<KnownStorageProvider> {
		return Promise.resolve(KnownStorageProvider.basicText);
	}
	encrypt(value: string): Promise<string> {
		return Promise.resolve(this.encryptedPrefix + value);
	}
	decrypt(value: string): Promise<string> {
		return Promise.resolve(value.substring(this.encryptedPrefix.length));
	}
	isEncryptionAvailable(): Promise<boolean> {
		return Promise.resolve(true);
	}
}

class TestFailingEncryptionService extends TestEncryptionService {
	decryptCalls = 0;

	override decrypt(_value: string): Promise<string> {
		this.decryptCalls++;
		return Promise.reject(new Error('Cannot decrypt stale secret'));
	}
}

class TestNoEncryptionService implements IEncryptionService {
	_serviceBrand: undefined;
	setUsePlainTextEncryption(): Promise<void> {
		throw new Error('Method not implemented.');
	}
	getKeyStorageProvider(): Promise<KnownStorageProvider> {
		throw new Error('Method not implemented.');
	}
	encrypt(value: string): Promise<string> {
		throw new Error('Method not implemented.');
	}
	decrypt(value: string): Promise<string> {
		throw new Error('Method not implemented.');
	}
	isEncryptionAvailable(): Promise<boolean> {
		return Promise.resolve(false);
	}
}

class TestSharedSecretStorageService extends BaseSecretStorageService {
	protected override useSharedStorage(key: string): boolean {
		return CROSS_APP_SHARED_SECRET_KEYS.includes(key);
	}
}

suite('secrets', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('BaseSecretStorageService useInMemoryStorage=true', () => {
		let service: BaseSecretStorageService;
		let spyEncryptionService: sinon.SinonSpiedInstance<TestEncryptionService>;
		let sandbox: sinon.SinonSandbox;

		setup(() => {
			sandbox = sinon.createSandbox();
			spyEncryptionService = sandbox.spy(new TestEncryptionService());
			service = store.add(new BaseSecretStorageService(
				true,
				store.add(new InMemoryStorageService()),
				spyEncryptionService,
				store.add(new NullLogService())
			));
		});

		teardown(() => {
			sandbox.restore();
		});

		test('type', async () => {
			assert.strictEqual(service.type, 'unknown');
			// trigger lazy initialization
			await service.set('my-secret', 'my-secret-value');

			assert.strictEqual(service.type, 'in-memory');
		});

		test('set and get', async () => {
			const key = 'my-secret';
			const value = 'my-secret-value';
			await service.set(key, value);
			const result = await service.get(key);
			assert.strictEqual(result, value);

			// Additionally ensure the encryptionservice was not used
			assert.strictEqual(spyEncryptionService.encrypt.callCount, 0);
			assert.strictEqual(spyEncryptionService.decrypt.callCount, 0);
		});

		test('delete', async () => {
			const key = 'my-secret';
			const value = 'my-secret-value';
			await service.set(key, value);
			await service.delete(key);
			const result = await service.get(key);
			assert.strictEqual(result, undefined);
		});

		test('onDidChangeSecret', async () => {
			const key = 'my-secret';
			const value = 'my-secret-value';
			let eventFired = false;
			store.add(service.onDidChangeSecret((changedKey) => {
				assert.strictEqual(changedKey, key);
				eventFired = true;
			}));
			await service.set(key, value);
			assert.strictEqual(eventFired, true);
		});
	});

	suite('BaseSecretStorageService useInMemoryStorage=false', () => {
		let service: BaseSecretStorageService;
		let spyEncryptionService: sinon.SinonSpiedInstance<TestEncryptionService>;
		let sandbox: sinon.SinonSandbox;

		setup(() => {
			sandbox = sinon.createSandbox();
			spyEncryptionService = sandbox.spy(new TestEncryptionService());
			service = store.add(new BaseSecretStorageService(
				false,
				store.add(new InMemoryStorageService()),
				spyEncryptionService,
				store.add(new NullLogService()))
			);
		});

		teardown(() => {
			sandbox.restore();
		});

		test('type', async () => {
			assert.strictEqual(service.type, 'unknown');
			// trigger lazy initialization
			await service.set('my-secret', 'my-secret-value');

			assert.strictEqual(service.type, 'persisted');
		});

		test('set and get', async () => {
			const key = 'my-secret';
			const value = 'my-secret-value';
			await service.set(key, value);
			const result = await service.get(key);
			assert.strictEqual(result, value);

			// Additionally ensure the encryptionservice was not used
			assert.strictEqual(spyEncryptionService.encrypt.callCount, 1);
			assert.strictEqual(spyEncryptionService.decrypt.callCount, 1);
		});

		test('delete', async () => {
			const key = 'my-secret';
			const value = 'my-secret-value';
			await service.set(key, value);
			await service.delete(key);
			const result = await service.get(key);
			assert.strictEqual(result, undefined);
		});

		test('get preserves a secret across a canceled keyring unlock and relaunch', async () => {
			const storageService = store.add(new InMemoryStorageService());
			const createService = (encryption: IEncryptionService) => store.add(new BaseSecretStorageService(false, storageService, encryption, store.add(new NullLogService())));
			const locked = new TestEncryptionService();
			sandbox.stub(locked, 'decrypt').rejects(KEYRING_DECRYPTION_ERROR);

			const key = 'my-secret';
			await createService(new TestEncryptionService()).set(key, 'value');
			const whileLocked = await createService(locked).get(key);
			const afterUnlock = await createService(new TestEncryptionService()).get(key);

			assert.deepStrictEqual({ whileLocked, afterUnlock }, { whileLocked: undefined, afterUnlock: 'value' });
		});

		test('get removes stale persisted secret when decryption fails', async () => {
			const key = 'my-secret';
			const fullKey = secretStorageKey(key);
			const storageService = store.add(new InMemoryStorageService());
			const encryptionService = new TestFailingEncryptionService();
			const failingService = store.add(new BaseSecretStorageService(
				false,
				storageService,
				encryptionService,
				store.add(new NullLogService()))
			);

			storageService.store(fullKey, 'encrypted+my-secret-value', StorageScope.APPLICATION, StorageTarget.MACHINE);
			assert.strictEqual(await failingService.get(key), undefined);
			assert.strictEqual(encryptionService.decryptCalls, 1);
			assert.strictEqual(storageService.get(fullKey, StorageScope.APPLICATION), undefined);

			assert.strictEqual(await failingService.get(key), undefined);
			assert.strictEqual(encryptionService.decryptCalls, 1);
		});

		test('get returns undefined when a stale persisted secret cannot be removed', async () => {
			const key = 'my-secret';
			const storageService = store.add(new class extends InMemoryStorageService {
				override async storeImmediately(): Promise<void> {
					throw new Error('failed');
				}
			});
			const failingService = store.add(new BaseSecretStorageService(
				false,
				storageService,
				new TestFailingEncryptionService(),
				store.add(new NullLogService()))
			);

			storageService.store(secretStorageKey(key), 'encrypted+my-secret-value', StorageScope.APPLICATION, StorageTarget.MACHINE);
			const result = await failingService.get(key).then(value => ({ value }), () => 'rejected');

			assert.deepStrictEqual(result, { value: undefined });
		});

		test('onDidChangeSecret', async () => {
			const key = 'my-secret';
			const value = 'my-secret-value';
			let eventFired = false;
			store.add(service.onDidChangeSecret((changedKey) => {
				assert.strictEqual(changedKey, key);
				eventFired = true;
			}));
			await service.set(key, value);
			assert.strictEqual(eventFired, true);
		});
	});

	suite('BaseSecretStorageService useInMemoryStorage=false, encryption not available', () => {
		let service: BaseSecretStorageService;
		let spyNoEncryptionService: sinon.SinonSpiedInstance<TestEncryptionService>;
		let sandbox: sinon.SinonSandbox;

		setup(() => {
			sandbox = sinon.createSandbox();
			spyNoEncryptionService = sandbox.spy(new TestNoEncryptionService());
			service = store.add(new BaseSecretStorageService(
				false,
				store.add(new InMemoryStorageService()),
				spyNoEncryptionService,
				store.add(new NullLogService()))
			);
		});

		teardown(() => {
			sandbox.restore();
		});

		test('type', async () => {
			assert.strictEqual(service.type, 'unknown');
			// trigger lazy initialization
			await service.set('my-secret', 'my-secret-value');

			assert.strictEqual(service.type, 'in-memory');
		});

		test('set and get', async () => {
			const key = 'my-secret';
			const value = 'my-secret-value';
			await service.set(key, value);
			const result = await service.get(key);
			assert.strictEqual(result, value);

			// Additionally ensure the encryptionservice was not used
			assert.strictEqual(spyNoEncryptionService.encrypt.callCount, 0);
			assert.strictEqual(spyNoEncryptionService.decrypt.callCount, 0);
		});
	});

	suite('BaseSecretStorageService cross-app shared secrets', () => {

		let service: BaseSecretStorageService;
		let storageService: InMemoryStorageService;
		let sandbox: sinon.SinonSandbox;

		setup(() => {
			sandbox = sinon.createSandbox();
			storageService = store.add(new InMemoryStorageService());
			service = store.add(new TestSharedSecretStorageService(
				false,
				storageService,
				sandbox.spy(new TestEncryptionService()),
				store.add(new NullLogService()))
			);
		});

		teardown(() => {
			sandbox.restore();
		});

		test('shared keys are stored and read from APPLICATION_SHARED', async () => {
			const sharedKey = CROSS_APP_SHARED_SECRET_KEYS[0];
			const value = 'shared-secret-value';
			await service.set(sharedKey, value);
			const result = await service.get(sharedKey);
			assert.strictEqual(result, value);

			// Non-shared key should still work via APPLICATION scope
			const regularKey = 'regular-secret';
			await service.set(regularKey, 'regular-value');
			assert.strictEqual(await service.get(regularKey), 'regular-value');
		});

		test('onDidChangeSecret fires for APPLICATION_SHARED changes', async () => {
			const sharedKey = CROSS_APP_SHARED_SECRET_KEYS[0];
			let eventFired = false;
			store.add(service.onDidChangeSecret(changedKey => {
				assert.strictEqual(changedKey, sharedKey);
				eventFired = true;
			}));
			await service.set(sharedKey, 'value');
			assert.strictEqual(eventFired, true);
		});

		test('deleting a shared key removes it', async () => {
			const sharedKey = CROSS_APP_SHARED_SECRET_KEYS[0];
			await service.set(sharedKey, 'value');
			assert.strictEqual(await service.get(sharedKey), 'value');
			await service.delete(sharedKey);
			assert.strictEqual(await service.get(sharedKey), undefined);
		});
	});

	suite('BaseSecretStorageService waits for the write', () => {

		/**
		 * A storage service whose `storeImmediately` call waits until the test lets it continue.
		 */
		class TestStoreImmediatelyStorageService extends InMemoryStorageService {

			readonly pendingWrites: { readonly scope: StorageScope; readonly written: DeferredPromise<void> }[] = [];

			override async storeImmediately(key: string, value: StorageValue, scope: StorageScope, target: StorageTarget): Promise<void> {
				const written = new DeferredPromise<void>();
				this.pendingWrites.push({ scope, written });
				await written.p;
				return super.storeImmediately(key, value, scope, target);
			}
		}

		const cases = [
			{ name: 'application', key: 'my-secret', scope: StorageScope.APPLICATION },
			{ name: 'application shared', key: CROSS_APP_SHARED_SECRET_KEYS[0], scope: StorageScope.APPLICATION_SHARED },
		];

		for (const { name, key, scope } of cases) {
			test(`set and delete use storeImmediately and resolve when it resolves (${name})`, async () => {
				const storageService = store.add(new TestStoreImmediatelyStorageService());
				const service = store.add(new TestSharedSecretStorageService(false, storageService, new TestEncryptionService(), store.add(new NullLogService())));

				const resolved: string[] = [];
				const whileWriting = async (operation: string, promise: Promise<void>) => {
					promise.then(() => resolved.push(operation));
					await timeout(0); // let everything before the write finish
					const state = { resolved: [...resolved], writingTo: storageService.pendingWrites.map(write => write.scope), stored: storageService.get(secretStorageKey(key), scope) };
					storageService.pendingWrites.shift()?.written.complete();
					await promise;
					return state;
				};

				assert.deepStrictEqual({
					set: await whileWriting('set', service.set(key, 'value')),
					delete: await whileWriting('delete', service.delete(key)),
					resolved
				}, {
					// Only `storeImmediately` puts the secret into storage
					set: { resolved: [], writingTo: [scope], stored: undefined },
					delete: { resolved: ['set'], writingTo: [scope], stored: 'encrypted+value' },
					resolved: ['set', 'delete']
				});
			});
		}
	});
});
