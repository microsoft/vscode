/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, notStrictEqual, strictEqual } from 'assert';
import { timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ChannelClient, ChannelServer, IChannel, IMessagePassingProtocol, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { mock } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { IEncryptionService, KnownStorageProvider } from '../../../encryption/common/encryptionService.js';
import { OPTIONS, parseArgs } from '../../../environment/node/argv.js';
import { NativeEnvironmentService } from '../../../environment/node/environmentService.js';
import { IExtensionLockService, ipcExtensionLockChannelName } from '../../../extensions/common/extensionLock.js';
import { ExtensionLockMainService } from '../../../extensions/electron-main/extensionLockMainService.js';
import { FileService } from '../../../files/common/fileService.js';
import { IRemoteService } from '../../../ipc/common/services.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { BaseSecretStorageService, CROSS_APP_SHARED_SECRET_KEYS, secretStorageKey } from '../../../secrets/common/secrets.js';
import { SaveStrategy, StateService } from '../../../state/node/stateService.js';
import { IS_NEW_KEY, StorageScope, StorageTarget } from '../../common/storage.js';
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
import { IWindowsMainService } from '../../../windows/electron-main/windows.js';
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

	const encryptionService: IEncryptionService = {
		_serviceBrand: undefined,
		encrypt: async value => value,
		decrypt: async value => value,
		isEncryptionAvailable: async () => true,
		getKeyStorageProvider: async () => KnownStorageProvider.basicText,
		setUsePlainTextEncryption: async () => { }
	};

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

	test('storage channel sends nothing when asked to while there is nothing to send or nobody to send it to', () => runWithFakedTimers({}, async () => {
		const storageMainService = createStorageService();
		const channel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const application: IBaseSerializableStorageRequest = { profile: undefined, workspace: undefined };
		const workspace: IBaseSerializableStorageRequest = { profile: undefined, workspace: { id: generateUuid() } };
		const profileWithoutListener: IBaseSerializableStorageRequest = { profile: inMemoryProfile, workspace: undefined };

		const onDidChangeStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', application);
		await channel.call(undefined, 'getItems', application);
		await timeout(1000); // what initializing the storage changed is announced by then
		const announced: ISerializableItemsChangeEvent[] = [];
		const listener = onDidChangeStorage(e => announced.push(e));

		for (const request of [application, workspace, profileWithoutListener]) {
			const update: ISerializableUpdateRequest = { ...request, insert: request === application ? [] : [['key', 'value']] };
			await channel.call(undefined, 'updateItems', update);
			await channel.call(undefined, 'flushChangeEvents', request);
		}
		await timeout(1000);

		listener.dispose();
		await Promise.all([storageMainService.workspaceStorage(workspace.workspace!).close(), storageMainService.profileStorage(inMemoryProfile).close()]);

		deepStrictEqual(announced, []);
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
		const steps: Array<{ readonly changed: string[]; readonly value: string | undefined; readonly ownValue: string | undefined }> = [];
		for (const key of keys) {
			await windowA.set(key, 'value');
			steps.push({ changed: changedInWindowB.splice(0), value: await windowB.get(key), ownValue: await windowA.get(key) });

			await windowA.delete(key);
			steps.push({ changed: changedInWindowB.splice(0), value: await windowB.get(key), ownValue: await windowA.get(key) });
		}
		const elapsed = Date.now() - start;

		windows.dispose(); // an open window flushes its storage periodically, which would never end with faked timers
		await applicationSharedStorage.close();

		deepStrictEqual({ steps, elapsed }, {
			steps: keys.flatMap(key => [
				{ changed: [key], value: 'value', ownValue: 'value' },
				{ changed: [key], value: undefined, ownValue: undefined },
			]),
			elapsed: 0
		});
	}));

	test('a change that waits to be written does not replace a value that is written through after it', () => runWithFakedTimers({}, async () => {
		const storageMainService = createStorageService();
		const storageChannel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const channel: IChannel = {
			call: (command, arg) => storageChannel.call(undefined, command, arg),
			listen: (event, arg) => storageChannel.listen(undefined, event, arg)
		};
		const failingChannel: IChannel = { call: async () => { throw new Error('failed'); }, listen: () => Event.None };
		let failWriteThrough = false;
		const remoteService: IRemoteService = { _serviceBrand: undefined, getChannel: () => failWriteThrough ? failingChannel : channel, registerChannel: () => { } };
		const environmentService = new NativeEnvironmentService(parseArgs(process.argv, OPTIONS), productService);
		const defaultProfile: IUserDataProfile = { ...inMemoryProfile, isDefault: true };
		const window = new RemoteStorageService(undefined, { defaultProfile, currentProfile: defaultProfile }, remoteService, environmentService);
		await window.initialize();
		const scope = StorageScope.APPLICATION;

		// A value that waits to be written
		window.store('stored', 'old', scope, StorageTarget.MACHINE);
		await window.writeThrough('stored', 'new', scope, StorageTarget.MACHINE);

		// A removal that waits to be written
		await window.writeThrough('removed', 'old', scope, StorageTarget.MACHINE);
		window.remove('removed', scope);
		await window.writeThrough('removed', 'new', scope, StorageTarget.MACHINE);

		// The value cannot be written through: what waited is written as if nothing had happened
		window.store('failed', 'old', scope, StorageTarget.MACHINE);
		failWriteThrough = true;
		const error = await window.writeThrough('failed', 'new', scope, StorageTarget.MACHINE).then(() => undefined, error => error.message);
		failWriteThrough = false;

		await timeout(1000); // everything that waited is written by now
		const keys = ['stored', 'removed', 'failed'];
		const result = {
			mainProcess: keys.map(key => storageMainService.applicationStorage.get(key)),
			window: keys.map(key => window.get(key, scope)),
			error
		};
		window.dispose(); // an open window flushes its storage periodically, which would never end with faked timers

		deepStrictEqual(result, { mainProcess: ['new', 'new', 'old'], window: ['new', 'new', 'old'], error: 'failed' });
	}));

	test('a window that has closed its storage still writes a value through', () => runWithFakedTimers({}, async () => {
		const storageMainService = createStorageService();
		const storageChannel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const channel: IChannel = {
			call: (command, arg) => storageChannel.call(undefined, command, arg),
			listen: (event, arg) => storageChannel.listen(undefined, event, arg)
		};
		const remoteService: IRemoteService = { _serviceBrand: undefined, getChannel: () => channel, registerChannel: () => { } };
		const environmentService = new NativeEnvironmentService(parseArgs(process.argv, OPTIONS), productService);
		const defaultProfile: IUserDataProfile = { ...inMemoryProfile, isDefault: true };
		const windows = disposables.add(new DisposableStore());
		const openWindow = async () => {
			const window = windows.add(new RemoteStorageService(undefined, { defaultProfile, currentProfile: defaultProfile }, remoteService, environmentService));
			await window.initialize();
			return window;
		};
		const closingWindow = await openWindow();
		const otherWindow = await openWindow();

		// A window closes its storage when it starts to shut down. A task of an extension that holds
		// an extension lock gets time to finish after that, and what it stores last must not be lost.
		await closingWindow.close();
		closingWindow.store('stored', 'value', StorageScope.APPLICATION, StorageTarget.MACHINE);
		await closingWindow.writeThrough('writtenThrough', 'value', StorageScope.APPLICATION, StorageTarget.MACHINE);
		await timeout(1000);

		const keys = ['stored', 'writtenThrough'];
		const result = {
			mainProcess: keys.map(key => storageMainService.applicationStorage.get(key)),
			otherWindow: keys.map(key => otherWindow.get(key, StorageScope.APPLICATION)),
			// The storage of the closed window itself does not change anymore
			closingWindow: keys.map(key => closingWindow.get(key, StorageScope.APPLICATION)),
		};
		windows.dispose(); // an open window flushes its storage periodically, which would never end with faked timers

		deepStrictEqual(result, {
			mainProcess: [undefined, 'value'],
			otherWindow: [undefined, 'value'],
			closingWindow: [undefined, undefined],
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

	suite('across windows', () => {

		const extensionId = 'publisher.extension';

		/**
		 * One end of a connection on which every message takes a while to arrive.
		 * Messages arrive in the order they were sent.
		 */
		class DelayedProtocol implements IMessagePassingProtocol {

			private readonly _onMessage = new Emitter<VSBuffer>();
			readonly onMessage = this._onMessage.event;

			private readonly inTransit: VSBuffer[] = [];

			constructor(private readonly latency: number) { }

			send(buffer: VSBuffer): void {
				this.inTransit.push(buffer);
				setTimeout(() => this.other?._onMessage.fire(this.inTransit.shift()!), this.latency);
			}

			private other: DelayedProtocol | undefined;

			connect(other: DelayedProtocol): void {
				this.other = other;
				other.other = this;
			}

			dispose(): void {
				this.other = undefined;
				this._onMessage.dispose();
			}
		}

		/**
		 * A main process with its storage and its extension locks, and windows that talk to
		 * it through the IPC classes real windows use.
		 */
		function createApplication() {
			const storageMainService = createStorageService();
			const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
			const storageChannel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
			const extensionLockMainService = disposables.add(new ExtensionLockMainService(
				new class extends mock<IWindowsMainService>() {
					override readonly onDidDestroyWindow = Event.None;
				},
				new TestLifecycleMainService(),
				new NullLogService()
			));
			const extensionLockChannel = ProxyChannel.fromService<string>(extensionLockMainService, disposables);
			const environmentService = new NativeEnvironmentService(parseArgs(process.argv, OPTIONS), productService);
			const defaultProfile: IUserDataProfile = { ...inMemoryProfile, isDefault: true };
			const windows = disposables.add(new DisposableStore());
			let lastWindowId = 0;

			return {
				storageMainService,

				/**
				 * @param latency How long a message between the window and the main process takes, in milliseconds.
				 */
				async openWindow(latency: number) {
					const windowId = ++lastWindowId;
					const mainEnd = windows.add(new DelayedProtocol(latency));
					const windowEnd = windows.add(new DelayedProtocol(latency));
					mainEnd.connect(windowEnd);

					const server = windows.add(new ChannelServer<string>(mainEnd, `window:${windowId}`));
					server.registerChannel('storage', storageChannel);
					server.registerChannel(ipcExtensionLockChannelName, extensionLockChannel);
					const client = windows.add(new ChannelClient(windowEnd));
					const remoteService: IRemoteService = { _serviceBrand: undefined, getChannel: name => client.getChannel(name), registerChannel: () => { } };

					const storageService = windows.add(new RemoteStorageService(undefined, { defaultProfile, currentProfile: defaultProfile }, remoteService, environmentService));
					await storageService.initialize();

					return {
						storageService,
						secrets: windows.add(new BaseSecretStorageService(false, storageService, encryptionService, new NullLogService())),
						locks: ProxyChannel.toService<IExtensionLockService>(client.getChannel(ipcExtensionLockChannelName), { context: windowId }),
					};
				},

				async close(): Promise<void> {
					windows.dispose(); // an open window flushes its storage periodically, which would never end with faked timers
					await applicationSharedStorage.close();
				}
			};
		}

		const lockCases: ReadonlyArray<{ readonly name: string; readonly latencies: readonly [number, number] }> = [
			{ name: 'the next holder is slow', latencies: [1, 20] },
			{ name: 'the previous holder is slow', latencies: [20, 1] },
		];

		for (const { name, latencies } of lockCases) {
			test(`the next holder of an extension lock reads the secret the previous holder stored last (${name})`, () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
				const application = createApplication();
				let holder = await application.openWindow(latencies[0]);
				let next = await application.openWindow(latencies[1]);

				const firstReads: Array<string | undefined> = [];
				await holder.locks.acquire('request0', extensionId);
				for (let round = 1; round <= 6; round++) {
					const granted = next.locks.acquire(`request${round}`, extensionId);
					await timeout(100); // the next holder waits for the lock by now

					// The holder stores the secret as the last step of its task, then gives up the lock
					const previous = holder;
					const released = previous.secrets.set('token', `value${round}`).then(() => previous.locks.release(`request${round - 1}`));

					await granted;
					firstReads.push(await next.secrets.get('token'));
					await released;
					[holder, next] = [next, holder];
				}
				await application.close();

				deepStrictEqual(firstReads, ['value1', 'value2', 'value3', 'value4', 'value5', 'value6']);
			}));
		}

		test('storing a secret does not wait for the other changes of the window, and does not write them', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const window = await application.openWindow(5);
			await timeout(1000);

			// The window writes something else every 50ms for a second, from the moment the secret is stored.
			// Its changes that wait to be written are only written once there was no new one for 100ms.
			for (let i = 0; i < 20; i++) {
				setTimeout(() => window.storageService.store('other', String(i), StorageScope.APPLICATION, StorageTarget.MACHINE), i * 50);
			}
			const start = Date.now();
			await window.secrets.set('token', 'value');
			const storedAfter = Date.now() - start;
			const otherChangeWrittenByThen = application.storageMainService.applicationStorage.get('other');
			await timeout(2000);
			const otherChangeWrittenLater = application.storageMainService.applicationStorage.get('other');
			await application.close();

			// Two requests and their answers, 5ms each
			deepStrictEqual({ storedAfter, otherChangeWrittenByThen, otherChangeWrittenLater }, { storedAfter: 20, otherChangeWrittenByThen: undefined, otherChangeWrittenLater: '19' });
		}));

		test('a secret that another window stored later is not replaced when the changes of the first window are written', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const first = await application.openWindow(5);
			const second = await application.openWindow(5);
			await timeout(1000);

			await first.secrets.set('token', 'first');
			await second.secrets.set('token', 'second');
			// Makes the first window write its waiting changes, well after the second window stored the secret
			first.storageService.store('other', 'value', StorageScope.APPLICATION, StorageTarget.MACHINE);
			await timeout(1000);
			const values = {
				mainProcess: application.storageMainService.applicationStorage.get(secretStorageKey('token')),
				first: await first.secrets.get('token'),
				second: await second.secrets.get('token'),
			};
			await application.close();

			deepStrictEqual(values, { mainProcess: 'second', first: 'second', second: 'second' });
		}));

		test('secrets stored without waiting for one another are all there for the other window', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const windowA = await application.openWindow(5);
			const windowB = await application.openWindow(5);

			await Promise.all([
				windowA.secrets.set('first', '1'),
				windowA.secrets.set('second', '2'),
				windowA.secrets.set('first', '3'),
				windowA.secrets.delete('second'),
			]);
			const read = { first: await windowB.secrets.get('first'), second: await windowB.secrets.get('second') };
			await application.close();

			deepStrictEqual(read, { first: '3', second: undefined });
		}));

		test('two windows that store the same secret at the same time end up with the same value', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const windowA = await application.openWindow(1);
			const windowB = await application.openWindow(3);

			await Promise.all([windowA.secrets.set('token', 'A'), windowB.secrets.set('token', 'B')]);
			await timeout(1000);
			const values = {
				mainProcess: application.storageMainService.applicationStorage.get(secretStorageKey('token')),
				windowA: await windowA.secrets.get('token'),
				windowB: await windowB.secrets.get('token'),
			};
			await application.close();

			// The write of window B takes longer to arrive, so it is the last one
			deepStrictEqual(values, { mainProcess: 'B', windowA: 'B', windowB: 'B' });
		}));
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
