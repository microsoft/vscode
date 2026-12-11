/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, notStrictEqual, strictEqual } from 'assert';
import { timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { IEncryptionService, KnownStorageProvider } from '../../../encryption/common/encryptionService.js';
import { OPTIONS, parseArgs } from '../../../environment/node/argv.js';
import { NativeEnvironmentService } from '../../../environment/node/environmentService.js';
import { FileService } from '../../../files/common/fileService.js';
import { IRemoteService } from '../../../ipc/common/services.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { BaseSecretStorageService, CROSS_APP_SHARED_SECRET_KEYS } from '../../../secrets/common/secrets.js';
import { SaveStrategy, StateService } from '../../../state/node/stateService.js';
import { IS_NEW_KEY, StorageScope } from '../../common/storage.js';
import { IBaseSerializableStorageRequest, ISerializableCompareAndSwapRequest, ISerializableCompareAndSwapResult, ISerializableItemsChangeEvent, ISerializableUpdateRequest } from '../../common/storageIpc.js';
import { RemoteStorageService } from '../../common/storageService.js';
import { IStorageChangeEvent, IStorageMain, IStorageMainOptions } from '../../electron-main/storageMain.js';
import { StorageDatabaseChannel } from '../../electron-main/storageIpc.js';
import { StorageMainService } from '../../electron-main/storageMainService.js';
import { currentSessionDateStorageKey, firstSessionDateStorageKey } from '../../../telemetry/common/telemetry.js';
import { UriIdentityService } from '../../../uriIdentity/common/uriIdentityService.js';
import { IUserDataProfile } from '../../../userDataProfile/common/userDataProfile.js';
import { UserDataProfilesMainService } from '../../../userDataProfile/electron-main/userDataProfile.js';
import { TestLifecycleMainService } from '../../../test/electron-main/workbenchTestServices.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';

suite('StorageMainService', function () {

	const disposables = new DisposableStore();

	const productService: IProductService = { _serviceBrand: undefined, ...product };

	const inMemoryProfileRoot = URI.file('/location').with({ scheme: Schemas.inMemory });
	const inMemoryProfile: IUserDataProfile = {
		id: 'id',
		name: 'inMemory',
		isDefault: false,
		location: inMemoryProfileRoot,
		globalStorageHome: joinPath(inMemoryProfileRoot, 'globalStorageHome'),
		settingsResource: joinPath(inMemoryProfileRoot, 'settingsResource'),
		keybindingsResource: joinPath(inMemoryProfileRoot, 'keybindingsResource'),
		tasksResource: joinPath(inMemoryProfileRoot, 'tasksResource'),
		mcpResource: joinPath(inMemoryProfileRoot, 'mcp.json'),
		languageModelsResource: joinPath(inMemoryProfileRoot, 'chatLanguageModels.json'),
		snippetsHome: joinPath(inMemoryProfileRoot, 'snippetsHome'),
		promptsHome: joinPath(inMemoryProfileRoot, 'promptsHome'),
		extensionsResource: joinPath(inMemoryProfileRoot, 'extensionsResource'),
		cacheHome: joinPath(inMemoryProfileRoot, 'cache'),
		agentPluginsHome: joinPath(inMemoryProfileRoot, 'agentPluginsHome'),
	};

	class TestStorageMainService extends StorageMainService {

		protected override getStorageOptions(): IStorageMainOptions {
			return {
				useInMemoryStorage: true
			};
		}
	}

	async function testStorage(storage: IStorageMain, scope: StorageScope): Promise<void> {
		strictEqual(storage.isInMemory(), true);

		// Telemetry: added after init unless workspace/profile scoped
		if (scope === StorageScope.APPLICATION) {
			strictEqual(storage.items.size, 0);
			await storage.init();
			strictEqual(typeof storage.get(firstSessionDateStorageKey), 'string');
			strictEqual(typeof storage.get(currentSessionDateStorageKey), 'string');
		} else {
			await storage.init();
		}

		let storageChangeEvent: IStorageChangeEvent | undefined = undefined;
		disposables.add(storage.onDidChangeStorage(e => {
			storageChangeEvent = e;
		}));

		let storageDidClose = false;
		disposables.add(storage.onDidCloseStorage(() => storageDidClose = true));

		// Basic store/get/remove
		const size = storage.items.size;

		storage.set('bar', 'foo');
		strictEqual(storageChangeEvent!.key, 'bar');
		storage.set('barNumber', 55);
		storage.set('barBoolean', true);

		strictEqual(storage.get('bar'), 'foo');
		strictEqual(storage.get('barNumber'), '55');
		strictEqual(storage.get('barBoolean'), 'true');

		strictEqual(storage.items.size, size + 3);

		storage.delete('bar');
		strictEqual(storage.get('bar'), undefined);

		strictEqual(storage.items.size, size + 2);

		// IS_NEW
		strictEqual(storage.get(IS_NEW_KEY), 'true');

		// Close
		await storage.close();

		strictEqual(storageDidClose, true);
	}

	const storageMainServices: TestStorageMainService[] = [];

	teardown(async () => {

		// The storage main service warms up application storage in the background once
		// a window has opened, which `TestLifecycleMainService` reports immediately. Await
		// that warm-up before disposing, otherwise it can complete after the service is
		// disposed and leak disposables into whatever test runs next.
		await Promise.all(storageMainServices.splice(0).flatMap(service => [service.applicationStorage.init(), service.applicationSharedStorage.init()]));

		disposables.clear();
	});

	function createStorageService(lifecycleMainService: ILifecycleMainService = new TestLifecycleMainService()): TestStorageMainService {
		const environmentService = new NativeEnvironmentService(parseArgs(process.argv, OPTIONS), productService);
		const fileService = disposables.add(new FileService(new NullLogService()));
		const uriIdentityService = disposables.add(new UriIdentityService(fileService));
		const testStorageService = disposables.add(new TestStorageMainService(new NullLogService(), environmentService, disposables.add(new UserDataProfilesMainService(disposables.add(new StateService(SaveStrategy.DELAYED, environmentService, new NullLogService(), fileService)), disposables.add(uriIdentityService), environmentService, fileService, new NullLogService(), productService)), lifecycleMainService, fileService, uriIdentityService));
		storageMainServices.push(testStorageService);

		disposables.add(testStorageService.applicationStorage);

		return testStorageService;
	}

	test('basics (application)', function () {
		const storageMainService = createStorageService();

		return testStorage(storageMainService.applicationStorage, StorageScope.APPLICATION);
	});

	test('basics (profile)', function () {
		const storageMainService = createStorageService();
		const profile = inMemoryProfile;

		return testStorage(storageMainService.profileStorage(profile), StorageScope.PROFILE);
	});

	test('basics (application shared)', function () {
		const storageMainService = createStorageService();

		return testStorage(storageMainService.applicationSharedStorage, StorageScope.APPLICATION_SHARED);
	});

	test('basics (workspace)', function () {
		const workspace = { id: generateUuid() };
		const storageMainService = createStorageService();

		return testStorage(storageMainService.workspaceStorage(workspace), StorageScope.WORKSPACE);
	});

	test('storage channel compareAndSwap isolates keys and storage scopes', async function () {
		const storageMainService = createStorageService();
		const channel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const workspace = { id: generateUuid() };
		const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
		const profileStorage = disposables.add(storageMainService.profileStorage(inMemoryProfile));
		const workspaceStorage = disposables.add(storageMainService.workspaceStorage(workspace));
		const cases: Array<{ readonly name: string; readonly request: IBaseSerializableStorageRequest; readonly storage: IStorageMain }> = [
			{
				name: 'application',
				request: { profile: undefined, workspace: undefined },
				storage: storageMainService.applicationStorage,
			},
			{
				name: 'applicationShared',
				request: { profile: undefined, workspace: undefined, applicationShared: true },
				storage: applicationSharedStorage,
			},
			{
				name: 'profile',
				request: { profile: inMemoryProfile, workspace: undefined },
				storage: profileStorage,
			},
			{
				name: 'workspace',
				request: { profile: undefined, workspace },
				storage: workspaceStorage,
			},
		];
		for (const testCase of cases) {
			const request: ISerializableUpdateRequest = {
				...testCase.request,
				insert: [
					['key', `${testCase.name}-first`],
					['unrelated', `${testCase.name}-sentinel`],
				],
			};
			await channel.call(undefined, 'updateItems', request);
		}

		const compareAndSwap = (request: ISerializableCompareAndSwapRequest): Promise<ISerializableCompareAndSwapResult> => channel.call(undefined, 'compareAndSwap', request);
		const results: ISerializableCompareAndSwapResult[] = [];
		for (const testCase of cases) {
			const request: ISerializableCompareAndSwapRequest = {
				...testCase.request,
				key: 'key',
				expectedValue: `${testCase.name}-first`,
				newValue: `${testCase.name}-second`,
			};
			results.push(await compareAndSwap(request));
		}
		const rejectedRequest: ISerializableCompareAndSwapRequest = {
			...cases[0].request,
			key: 'key',
			expectedValue: 'stale',
			newValue: 'should-not-write',
		};
		const rejected = await compareAndSwap(rejectedRequest);
		const stored = cases.map(testCase => ({
			name: testCase.name,
			value: testCase.storage.get('key'),
			unrelated: testCase.storage.get('unrelated'),
		}));
		await Promise.all([
			applicationSharedStorage.close(),
			profileStorage.close(),
			workspaceStorage.close(),
		]);

		deepStrictEqual({
			results,
			rejected,
			stored,
		}, {
			results: cases.map(testCase => ({ swapped: true, currentValue: `${testCase.name}-second` })),
			rejected: { swapped: false, currentValue: 'application-second' },
			stored: cases.map(testCase => ({
				name: testCase.name,
				value: `${testCase.name}-second`,
				unrelated: `${testCase.name}-sentinel`,
			})),
		});
	});

	const sharedStorageRequests: ReadonlyArray<{ readonly name: string; readonly request: IBaseSerializableStorageRequest }> = [
		{ name: 'application', request: { profile: undefined, workspace: undefined } },
		{ name: 'applicationShared', request: { profile: undefined, workspace: undefined, applicationShared: true } },
		{ name: 'profile', request: { profile: inMemoryProfile, workspace: undefined } },
	];

	test('storage channel announces the changes of a storage in one message, 100ms after the last change', () => runWithFakedTimers({ maxTaskCount: 1000 }, async () => {
		const storageMainService = createStorageService();
		const channel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
		const profileStorage = disposables.add(storageMainService.profileStorage(inMemoryProfile));
		const steps: ReadonlyArray<{ readonly at: number } & Pick<ISerializableUpdateRequest, 'insert' | 'delete'>> = [
			{ at: 0, insert: [['a', '1']] },
			{ at: 60, insert: [['b', '1']] },
			{ at: 120, insert: [['a', '2']] },
			{ at: 1000, insert: [['c', '1']] },
			{ at: 1050, delete: ['c'] },
			{ at: 2000, delete: ['b'] },
			{ at: 3000, insert: [['a', '2']] }, // the value it has already
		];

		const announced: Array<{ readonly name: string; readonly at: number } & ISerializableItemsChangeEvent> = [];
		for (const { name, request } of sharedStorageRequests) {
			const onDidChangeStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', request);
			await channel.call(undefined, 'getItems', request);
			await timeout(1000); // what initializing the storage changed is announced by then

			const start = Date.now();
			const listener = onDidChangeStorage(e => announced.push({ name, at: Date.now() - start, changed: e.changed, deleted: e.deleted }));
			for (const { at, ...update } of steps) {
				await timeout(start + at - Date.now());
				await channel.call(undefined, 'updateItems', { ...request, ...update });
			}
			await timeout(1000);
			listener.dispose();
		}
		await Promise.all([applicationSharedStorage.close(), profileStorage.close()]);

		deepStrictEqual(announced, sharedStorageRequests.flatMap(({ name }) => [
			{ name, at: 220, changed: [['a', '2'], ['b', '1']], deleted: [] },
			{ name, at: 1150, changed: [], deleted: ['c'] },
			{ name, at: 2100, changed: [], deleted: ['b'] },
		]));
	}));

	test('storage channel announces a change to every listener of that storage, and to no other', () => runWithFakedTimers({}, async () => {
		const storageMainService = createStorageService();
		const channel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
		const profileStorage = disposables.add(storageMainService.profileStorage(inMemoryProfile));
		const [application, applicationShared, profile] = sharedStorageRequests.map(({ request }) => request);
		for (const request of [application, applicationShared, profile]) {
			await channel.call(undefined, 'getItems', request);
		}

		const received: Record<string, ISerializableItemsChangeEvent[]> = { firstWindow: [], secondWindow: [], applicationShared: [], profile: [] };
		const listen = (name: string, request: IBaseSerializableStorageRequest) => {
			const onDidChangeStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', request);
			return onDidChangeStorage(e => received[name].push(e));
		};
		await timeout(1000); // what initializing the storages changed is announced by then
		const listeners = [listen('firstWindow', application), listen('secondWindow', application), listen('applicationShared', applicationShared), listen('profile', profile)];

		const update: ISerializableUpdateRequest = { ...application, insert: [['key', 'value']] };
		await channel.call(undefined, 'updateItems', update);
		await timeout(1000);

		listeners.forEach(listener => listener.dispose());
		await Promise.all([applicationSharedStorage.close(), profileStorage.close()]);

		const message: ISerializableItemsChangeEvent = { changed: [['key', 'value']], deleted: [] };
		deepStrictEqual(received, { firstWindow: [message], secondWindow: [message], applicationShared: [], profile: [] });
	}));

	test('storage channel sends changes after a delay, or at once when asked to', () => runWithFakedTimers({}, async () => {
		const storageMainService = createStorageService();
		const channel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
		const profileStorage = disposables.add(storageMainService.profileStorage(inMemoryProfile));
		const sent: Array<{ readonly name: string; readonly after: number; readonly changed: ISerializableItemsChangeEvent['changed'] }> = [];
		for (const { name, request } of sharedStorageRequests) {
			const onDidChangeStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', request);
			await channel.call(undefined, 'getItems', request);
			await channel.call(undefined, 'flushChangeEvents', request); // what initializing the storage changed is not of interest

			let stored = Date.now();
			const listener = onDidChangeStorage(e => sent.push({ name, after: Date.now() - stored, changed: e.changed }));
			const store = (key: string) => {
				stored = Date.now();
				const update: ISerializableUpdateRequest = { ...request, insert: [[key, 'value']] };
				return channel.call(undefined, 'updateItems', update);
			};

			await store('delayed');
			await timeout(1000);

			await store('requested');
			await channel.call(undefined, 'flushChangeEvents', request);
			await timeout(1000);

			listener.dispose();
		}
		await Promise.all([applicationSharedStorage.close(), profileStorage.close()]);

		deepStrictEqual(sent, sharedStorageRequests.flatMap(({ name }) => [
			{ name, after: 100, changed: [['delayed', 'value']] },
			{ name, after: 0, changed: [['requested', 'value']] },
		]));
	}));

	test('a secret stored in one window can be read in another window as soon as it is stored', () => runWithFakedTimers({}, async () => {
		const storageMainService = createStorageService();
		const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
		const storageChannel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const channel: IChannel = {
			call: (command, arg) => storageChannel.call(undefined, command, arg),
			listen: (event, arg) => storageChannel.listen(undefined, event, arg)
		};
		const remoteService: IRemoteService = { _serviceBrand: undefined, getChannel: () => channel, registerChannel: () => { } };
		const environmentService = new NativeEnvironmentService(parseArgs(process.argv, OPTIONS), productService);
		const defaultProfile: IUserDataProfile = { ...inMemoryProfile, isDefault: true };
		const encryptionService: IEncryptionService = {
			_serviceBrand: undefined,
			encrypt: async value => value,
			decrypt: async value => value,
			isEncryptionAvailable: async () => true,
			getKeyStorageProvider: async () => KnownStorageProvider.basicText,
			setUsePlainTextEncryption: async () => { }
		};

		class TestSecretStorageService extends BaseSecretStorageService {
			protected override useSharedStorage(key: string): boolean {
				return CROSS_APP_SHARED_SECRET_KEYS.includes(key);
			}
		}

		const windows = disposables.add(new DisposableStore());
		const openWindow = async () => {
			const storageService = windows.add(new RemoteStorageService(undefined, { defaultProfile, currentProfile: defaultProfile }, remoteService, environmentService));
			await storageService.initialize();
			const secretStorageService = windows.add(new TestSecretStorageService(false, storageService, encryptionService, new NullLogService()));
			await secretStorageService.keys(); // a window reports changes once it has used its secrets

			return secretStorageService;
		};
		const windowA = await openWindow();
		const windowB = await openWindow();

		const changedInWindowB: string[] = [];
		windows.add(windowB.onDidChangeSecret(key => changedInWindowB.push(key)));

		// No time may pass: a change that is sent after the regular delay comes too late
		const keys = ['secret', CROSS_APP_SHARED_SECRET_KEYS[0]];
		const start = Date.now();
		const steps: Array<{ readonly changed: string[]; readonly value: string | undefined }> = [];
		for (const key of keys) {
			await windowA.set(key, 'value');
			steps.push({ changed: changedInWindowB.splice(0), value: await windowB.get(key) });

			await windowA.delete(key);
			steps.push({ changed: changedInWindowB.splice(0), value: await windowB.get(key) });
		}
		const elapsed = Date.now() - start;

		windows.dispose(); // an open window flushes its storage periodically, which would never end with faked timers
		await applicationSharedStorage.close();

		deepStrictEqual({ steps, elapsed }, {
			steps: keys.flatMap(key => [
				{ changed: [key], value: 'value' },
				{ changed: [key], value: undefined },
			]),
			elapsed: 0
		});
	}));

	test('storage closed onWillShutdown', async function () {
		const lifecycleMainService = new TestLifecycleMainService();
		const storageMainService = createStorageService(lifecycleMainService);

		const profile = inMemoryProfile;
		const workspace = { id: generateUuid() };

		const workspaceStorage = storageMainService.workspaceStorage(workspace);
		let didCloseWorkspaceStorage = false;
		disposables.add(workspaceStorage.onDidCloseStorage(() => {
			didCloseWorkspaceStorage = true;
		}));

		const profileStorage = storageMainService.profileStorage(profile);
		let didCloseProfileStorage = false;
		disposables.add(profileStorage.onDidCloseStorage(() => {
			didCloseProfileStorage = true;
		}));

		const applicationStorage = storageMainService.applicationStorage;
		let didCloseApplicationStorage = false;
		disposables.add(applicationStorage.onDidCloseStorage(() => {
			didCloseApplicationStorage = true;
		}));

		strictEqual(applicationStorage, storageMainService.applicationStorage); // same instance as long as not closed
		strictEqual(profileStorage, storageMainService.profileStorage(profile)); // same instance as long as not closed
		strictEqual(workspaceStorage, storageMainService.workspaceStorage(workspace)); // same instance as long as not closed

		await applicationStorage.init();
		await profileStorage.init();
		await workspaceStorage.init();

		await lifecycleMainService.fireOnWillShutdown();

		strictEqual(didCloseApplicationStorage, true);
		strictEqual(didCloseProfileStorage, true);
		strictEqual(didCloseWorkspaceStorage, true);

		const profileStorage2 = storageMainService.profileStorage(profile);
		notStrictEqual(profileStorage, profileStorage2);

		const workspaceStorage2 = storageMainService.workspaceStorage(workspace);
		notStrictEqual(workspaceStorage, workspaceStorage2);

		await profileStorage2.close();
		await workspaceStorage2.close();
	});

	test('storage closed before init works', async function () {
		const storageMainService = createStorageService();
		const profile = inMemoryProfile;
		const workspace = { id: generateUuid() };

		const workspaceStorage = storageMainService.workspaceStorage(workspace);
		let didCloseWorkspaceStorage = false;
		disposables.add(workspaceStorage.onDidCloseStorage(() => {
			didCloseWorkspaceStorage = true;
		}));

		const profileStorage = storageMainService.profileStorage(profile);
		let didCloseProfileStorage = false;
		disposables.add(profileStorage.onDidCloseStorage(() => {
			didCloseProfileStorage = true;
		}));

		const applicationStorage = storageMainService.applicationStorage;
		let didCloseApplicationStorage = false;
		disposables.add(applicationStorage.onDidCloseStorage(() => {
			didCloseApplicationStorage = true;
		}));

		await applicationStorage.close();
		await profileStorage.close();
		await workspaceStorage.close();

		strictEqual(didCloseApplicationStorage, true);
		strictEqual(didCloseProfileStorage, true);
		strictEqual(didCloseWorkspaceStorage, true);
	});

	test('storage closed before init awaits works', async function () {
		const storageMainService = createStorageService();
		const profile = inMemoryProfile;
		const workspace = { id: generateUuid() };

		const workspaceStorage = storageMainService.workspaceStorage(workspace);
		let didCloseWorkspaceStorage = false;
		disposables.add(workspaceStorage.onDidCloseStorage(() => {
			didCloseWorkspaceStorage = true;
		}));

		const profileStorage = storageMainService.profileStorage(profile);
		let didCloseProfileStorage = false;
		disposables.add(profileStorage.onDidCloseStorage(() => {
			didCloseProfileStorage = true;
		}));

		const applicationtorage = storageMainService.applicationStorage;
		let didCloseApplicationStorage = false;
		disposables.add(applicationtorage.onDidCloseStorage(() => {
			didCloseApplicationStorage = true;
		}));

		applicationtorage.init();
		profileStorage.init();
		workspaceStorage.init();

		await applicationtorage.close();
		await profileStorage.close();
		await workspaceStorage.close();

		strictEqual(didCloseApplicationStorage, true);
		strictEqual(didCloseProfileStorage, true);
		strictEqual(didCloseWorkspaceStorage, true);
	});

	test('application shared storage closed onWillShutdown', async function () {
		const lifecycleMainService = new TestLifecycleMainService();
		const storageMainService = createStorageService(lifecycleMainService);

		const applicationSharedStorage = storageMainService.applicationSharedStorage;
		let didCloseApplicationSharedStorage = false;
		disposables.add(applicationSharedStorage.onDidCloseStorage(() => {
			didCloseApplicationSharedStorage = true;
		}));

		await applicationSharedStorage.init();
		await lifecycleMainService.fireOnWillShutdown();

		strictEqual(didCloseApplicationSharedStorage, true);
	});

	test('disposing the service before warm-up completes does not leak', async function () {
		const storageMainService = createStorageService();

		const applicationStorage = storageMainService.applicationStorage;
		const applicationSharedStorage = storageMainService.applicationSharedStorage;

		storageMainService.dispose();

		await Promise.all([applicationStorage.init(), applicationSharedStorage.init()]);
		await Promise.all([applicationStorage.whenInit, applicationSharedStorage.whenInit]);
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
