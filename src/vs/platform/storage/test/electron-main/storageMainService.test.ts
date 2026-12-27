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
import { IS_NEW_KEY, StorageScope, StorageTarget, TARGET_KEY } from '../../common/storage.js';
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
import { IAnyWorkspaceIdentifier } from '../../../workspace/common/workspace.js';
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

	test('storage channel sends one change event 100ms after the last change', () => runWithFakedTimers({ maxTaskCount: 1000 }, async () => {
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
			{ at: 3000, insert: [['a', '2']] }, // same value as before
		];

		const announced: Array<{ readonly name: string; readonly at: number } & ISerializableItemsChangeEvent> = [];
		for (const { name, request } of sharedStorageRequests) {
			const onDidChangeStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', request);
			await channel.call(undefined, 'getItems', request);
			await timeout(1000); // wait until the change events from initialization are sent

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

	test('storage channel sends the change event immediately when an update asks for it', () => runWithFakedTimers({ maxTaskCount: 1000 }, async () => {
		const storageMainService = createStorageService();
		const channel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
		const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
		const profileStorage = disposables.add(storageMainService.profileStorage(inMemoryProfile));
		const workspace = { id: generateUuid() };

		const announced: Array<{ readonly name: string; readonly after: number; readonly changed: ISerializableItemsChangeEvent['changed'] }> = [];
		for (const { name, request } of sharedStorageRequests) {
			const onDidChangeStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', request);
			await channel.call(undefined, 'getItems', request);
			await timeout(1000); // wait until the change events from initialization are sent

			let updated = Date.now();
			const listener = onDidChangeStorage(e => announced.push({ name, after: Date.now() - updated, changed: e.changed }));
			const update = async (key: string, notifyImmediately: boolean) => {
				updated = Date.now();
				const updateRequest: ISerializableUpdateRequest = { ...request, insert: [[key, 'value']], notifyImmediately };
				await channel.call(undefined, 'updateItems', updateRequest);
				await timeout(1000);
			};

			await update('afterTheDelay', false);
			await update('atOnce', true);
			await update('atOnce', true); // no change, so no event

			listener.dispose();
		}
		// Workspace storage has no change events. An update of it must not
		// send the change events of another storage immediately.
		const applicationRequest: IBaseSerializableStorageRequest = { profile: undefined, workspace: undefined };
		const onDidChangeApplicationStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', applicationRequest);
		const workspaceRequest: IBaseSerializableStorageRequest = { profile: undefined, workspace };
		await channel.call(undefined, 'getItems', workspaceRequest); // the workspace storage is initialized after this
		const updated = Date.now();
		const listener = onDidChangeApplicationStorage(e => announced.push({ name: 'application, during a workspace update', after: Date.now() - updated, changed: e.changed }));
		const applicationUpdate: ISerializableUpdateRequest = { ...applicationRequest, insert: [['duringWorkspaceUpdate', 'value']] };
		await channel.call(undefined, 'updateItems', applicationUpdate);
		const workspaceUpdate: ISerializableUpdateRequest = { ...workspaceRequest, insert: [['key', 'value']], notifyImmediately: true };
		await channel.call(undefined, 'updateItems', workspaceUpdate);
		await timeout(1000);
		listener.dispose();
		await Promise.all([applicationSharedStorage.close(), profileStorage.close(), storageMainService.workspaceStorage(workspace).close()]);

		deepStrictEqual(announced, [
			...sharedStorageRequests.flatMap(({ name }) => [
				{ name, after: 100, changed: [['afterTheDelay', 'value']] },
				{ name, after: 0, changed: [['atOnce', 'value']] },
			]),
			{ name: 'application, during a workspace update', after: 100, changed: [['duringWorkspaceUpdate', 'value']] },
		]);
	}));

	for (const notifyImmediately of [false, true]) {
		test(`storage channel reports a deleted key as deleted when the application storage still has the key (${notifyImmediately ? 'sent immediately' : 'sent after the delay'})`, () => runWithFakedTimers({ maxTaskCount: 1000 }, async () => {
			const storageMainService = createStorageService();
			const channel = disposables.add(new StorageDatabaseChannel(new NullLogService(), storageMainService));
			const applicationSharedStorage = disposables.add(storageMainService.applicationSharedStorage);
			const request: IBaseSerializableStorageRequest = { profile: undefined, workspace: undefined, applicationShared: true };

			// The key is in the application storage. It was stored there before the shared storage existed.
			await storageMainService.applicationStorage.init();
			storageMainService.applicationStorage.set('key', 'value');
			const onDidChangeStorage: Event<ISerializableItemsChangeEvent> = channel.listen(undefined, 'onDidChangeStorage', request);
			await channel.call(undefined, 'getItems', request);
			await timeout(1000); // wait until the change events from initialization are sent
			const announced: ISerializableItemsChangeEvent[] = [];
			const listener = onDidChangeStorage(e => announced.push(e));

			// A window moves the key to the shared storage and then deletes it there.
			// The delete from the application storage is not written yet.
			const moved: ISerializableUpdateRequest = { ...request, insert: [['key', 'value']], notifyImmediately };
			await channel.call(undefined, 'updateItems', moved);
			await timeout(1000);
			const removed: ISerializableUpdateRequest = { ...request, delete: ['key'], notifyImmediately };
			await channel.call(undefined, 'updateItems', removed);
			await timeout(1000);
			listener.dispose();
			const inTheEnd = applicationSharedStorage.items.get('key');
			await applicationSharedStorage.close();

			deepStrictEqual({ announced, inTheEnd }, {
				announced: [{ changed: [['key', 'value']], deleted: [] }, { changed: [], deleted: ['key'] }],
				inTheEnd: undefined
			});
		}));
	}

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
		 * One end of a connection where every message arrives after a delay.
		 * Messages arrive in the order in which they were sent.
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
		 * Uses the shared storage for the cross-app secret on every platform. In production, only Windows does this.
		 */
		class SharedSecretStorageService extends BaseSecretStorageService {
			protected override useSharedStorage(key: string): boolean {
				return CROSS_APP_SHARED_SECRET_KEYS.includes(key);
			}
		}

		/**
		 * A main process with storage and extension locks. Windows talk to it through
		 * the same IPC classes that real windows use.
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
			const workspaces: IAnyWorkspaceIdentifier[] = [];
			let lastWindowId = 0;

			const application = {
				storageMainService,

				/**
				 * If `true`, every request that a window sends fails from now on.
				 */
				failCalls: false,

				/**
				 * @param latency The time in milliseconds that a message takes between the window and the main process.
				 * @param workspace The workspace of the window. Without it, the window has no workspace storage.
				 */
				async openWindow(latency: number, workspace?: IAnyWorkspaceIdentifier) {
					const windowId = ++lastWindowId;
					const mainEnd = windows.add(new DelayedProtocol(latency));
					const windowEnd = windows.add(new DelayedProtocol(latency));
					mainEnd.connect(windowEnd);

					const server = windows.add(new ChannelServer<string>(mainEnd, `window:${windowId}`));
					server.registerChannel('storage', storageChannel);
					server.registerChannel(ipcExtensionLockChannelName, extensionLockChannel);
					const client = windows.add(new ChannelClient(windowEnd));
					const failable = (channel: IChannel): IChannel => ({
						call: <T>(command: string, arg?: unknown) => application.failCalls ? Promise.reject<T>(new Error('failed')) : channel.call<T>(command, arg),
						listen: <T>(event: string, arg?: unknown) => channel.listen<T>(event, arg),
					});
					const remoteService: IRemoteService = { _serviceBrand: undefined, getChannel: name => failable(client.getChannel(name)), registerChannel: () => { } };
					if (workspace) {
						workspaces.push(workspace);
					}

					const storageService = windows.add(new RemoteStorageService(workspace, { defaultProfile, currentProfile: defaultProfile }, remoteService, environmentService));
					await storageService.initialize();

					return {
						storageService,
						secrets: windows.add(new SharedSecretStorageService(false, storageService, encryptionService, new NullLogService())),
						locks: ProxyChannel.toService<IExtensionLockService>(client.getChannel(ipcExtensionLockChannelName), { context: windowId }),
					};
				},

				async close(): Promise<void> {
					windows.dispose(); // an open window flushes its storage periodically. With faked timers, that would never end.
					await Promise.all([applicationSharedStorage.close(), ...workspaces.map(workspace => storageMainService.workspaceStorage(workspace).close())]);
				}
			};

			return application;
		}

		test('another window can read a secret as soon as it is stored', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const windowA = await application.openWindow(0);
			const windowB = await application.openWindow(0);
			await windowB.secrets.keys(); // a window reports secret changes only after it has used its secrets
			const changedInWindowB: string[] = [];
			const listener = windowB.secrets.onDidChangeSecret(key => changedInWindowB.push(key));

			// No time may pass. A change event that is sent after the normal delay would arrive too late.
			const keys = ['secret', CROSS_APP_SHARED_SECRET_KEYS[0]];
			const start = Date.now();
			const steps: Array<{ readonly changed: string[]; readonly value: string | undefined; readonly listed: string[]; readonly ownValue: string | undefined }> = [];
			for (const key of keys) {
				await windowA.secrets.set(key, 'value');
				steps.push({ changed: changedInWindowB.splice(0), value: await windowB.secrets.get(key), listed: await windowB.secrets.keys(), ownValue: await windowA.secrets.get(key) });

				await windowA.secrets.delete(key);
				steps.push({ changed: changedInWindowB.splice(0), value: await windowB.secrets.get(key), listed: await windowB.secrets.keys(), ownValue: await windowA.secrets.get(key) });
			}
			const elapsed = Date.now() - start;
			listener.dispose();
			await application.close();

			// `keys()` of the secrets service only lists the secrets of the application storage
			deepStrictEqual({ steps, elapsed }, {
				steps: keys.flatMap(key => [
					{ changed: [key], value: 'value', listed: key === 'secret' ? [key] : [], ownValue: 'value' },
					{ changed: [key], value: undefined, listed: [], ownValue: undefined },
				]),
				elapsed: 0
			});
		}));

		test('storeImmediately writes the value and its key target immediately, in every scope', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const workspace: IAnyWorkspaceIdentifier = { id: generateUuid() };
			const window = await application.openWindow(0, workspace);
			const other = await application.openWindow(0);

			// The other window shares every storage with the window, except the workspace storage.
			// What the main process has is read from the other window, or from the main process itself.
			const workspaceStorage = application.storageMainService.workspaceStorage(workspace);
			const scopes: { readonly scope: StorageScope; readonly key: string; readonly read: () => { readonly value: string | undefined; readonly keys: string[] } }[] = [
				...[StorageScope.APPLICATION, StorageScope.APPLICATION_SHARED, StorageScope.PROFILE].map(scope => ({
					scope, key: `key${scope}`, read: () => ({ value: other.storageService.get(`key${scope}`, scope), keys: other.storageService.keys(scope, StorageTarget.MACHINE) })
				})),
				{ scope: StorageScope.WORKSPACE, key: 'key', read: () => ({ value: workspaceStorage.get('key'), keys: Object.keys(JSON.parse(workspaceStorage.get(TARGET_KEY, '{}'))) }) },
			];

			const start = Date.now();
			const written: ReturnType<typeof scopes[number]['read']>[] = [];
			for (const { scope, key, read } of scopes) {
				await window.storageService.storeImmediately(key, 'value', scope, StorageTarget.MACHINE);
				written.push(read());
			}
			// A window without a workspace has no workspace storage
			const withoutStorage = await other.storageService.storeImmediately('key', 'value', StorageScope.WORKSPACE, StorageTarget.MACHINE).then(() => 'resolved', () => 'rejected');
			const elapsed = Date.now() - start;
			await application.close();

			deepStrictEqual({ written, withoutStorage, elapsed }, {
				written: [
					{ value: 'value', keys: [`key${StorageScope.APPLICATION}`] },
					{ value: 'value', keys: [`key${StorageScope.APPLICATION_SHARED}`] },
					// The profile is the default profile, which uses the application storage
					{ value: 'value', keys: [`key${StorageScope.APPLICATION}`, `key${StorageScope.PROFILE}`] },
					{ value: 'value', keys: ['key'] },
				],
				withoutStorage: 'rejected',
				elapsed: 0
			});
		}));

		test('storeImmediately is not overwritten by an older pending change for the same key', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const { storageService } = await application.openWindow(0);
			const scope = StorageScope.APPLICATION;

			// A pending insert
			storageService.store('stored', 'old', scope, StorageTarget.MACHINE);
			await storageService.storeImmediately('stored', 'new', scope, StorageTarget.MACHINE);

			// A pending delete
			await storageService.storeImmediately('removed', 'old', scope, StorageTarget.MACHINE);
			storageService.remove('removed', scope);
			await storageService.storeImmediately('removed', 'new', scope, StorageTarget.MACHINE);

			// A pending insert that the main process never received
			storageService.store('neverWritten', 'old', scope, StorageTarget.MACHINE);
			await storageService.storeImmediately('neverWritten', undefined, scope, StorageTarget.MACHINE);

			// The call fails. The value is also not written later with the pending changes.
			storageService.store('failed', 'old', scope, StorageTarget.MACHINE);
			application.failCalls = true;
			const error = await storageService.storeImmediately('failed', 'new', scope, StorageTarget.MACHINE).then(() => undefined, error => error.message);
			application.failCalls = false;

			await timeout(1000); // all pending changes are written by now
			const keys = ['stored', 'removed', 'neverWritten', 'failed'];
			const result = {
				mainProcess: keys.map(key => application.storageMainService.applicationStorage.get(key)),
				window: keys.map(key => storageService.get(key, scope)),
				error
			};
			await application.close();

			deepStrictEqual(result, { mainProcess: ['new', 'new', undefined, undefined], window: ['new', 'new', undefined, 'new'], error: 'failed' });
		}));

		test('a value that storeImmediately could not write is not written later, so it cannot overwrite a newer value of another window', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const first = (await application.openWindow(0)).storageService;
			const second = (await application.openWindow(0)).storageService;
			const scope = StorageScope.APPLICATION;

			// The request of the first window fails. It also has a pending change of `store`.
			// Then the second window stores a value for the same key.
			first.store('pending', 'value', scope, StorageTarget.MACHINE);
			application.failCalls = true;
			const result = await first.storeImmediately('key', 'first', scope, StorageTarget.MACHINE).then(() => 'resolved', () => 'rejected');
			application.failCalls = false;
			await second.storeImmediately('key', 'second', scope, StorageTarget.MACHINE);

			await timeout(1000); // a normal flush of the first window would have happened by now
			const keys = ['key', 'pending'];
			const values = {
				result,
				mainProcess: keys.map(key => application.storageMainService.applicationStorage.get(key)),
				first: keys.map(key => first.get(key, scope)),
				second: keys.map(key => second.get(key, scope)),
			};
			await application.close();

			deepStrictEqual(values, { result: 'rejected', mainProcess: ['second', undefined], first: ['second', 'value'], second: ['second', undefined] });
		}));

		test('storeImmediately rejects after the window closed its storage', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const closingWindow = (await application.openWindow(0)).storageService;
			const otherWindow = (await application.openWindow(0)).storageService;
			const scope = StorageScope.APPLICATION;

			// A window closes its storage when shutdown starts. `store` is ignored after that.
			// `storeImmediately` cannot write the value either, so its promise rejects.
			await closingWindow.close();
			const result = await closingWindow.storeImmediately('key', 'value', scope, StorageTarget.MACHINE).then(() => 'resolved', () => 'rejected');
			await timeout(1000);
			const stored = { result, mainProcess: application.storageMainService.applicationStorage.get('key'), otherWindow: otherWindow.get('key', scope) };
			await application.close();

			deepStrictEqual(stored, { result: 'rejected', mainProcess: undefined, otherWindow: undefined });
		}));

		test('storeImmediately notifies the other windows immediately about a value that a normal flush wrote before', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const window = (await application.openWindow(0)).storageService;
			const other = (await application.openWindow(0)).storageService;
			const scope = StorageScope.APPLICATION;
			await timeout(1000);

			// The window flushes the value after 100ms. The main process sends the change event 100ms after that.
			const start = Date.now();
			window.store('key', 'value', scope, StorageTarget.MACHINE);
			await timeout(120);
			const beforeStoringImmediately = other.get('key', scope);
			await window.storeImmediately('key', 'value', scope, StorageTarget.MACHINE);
			const result = { beforeStoringImmediately, afterStoringImmediately: other.get('key', scope), elapsed: Date.now() - start };
			await application.close();

			deepStrictEqual(result, { beforeStoringImmediately: undefined, afterStoringImmediately: 'value', elapsed: 120 });
		}));

		const lockCases: ReadonlyArray<{ readonly name: string; readonly latencies: readonly [number, number] }> = [
			{ name: 'the next holder is slow', latencies: [1, 20] },
			{ name: 'the previous holder is slow', latencies: [20, 1] },
			{ name: 'a message takes longer than the flush delay', latencies: [120, 1] },
		];

		for (const { name, latencies } of lockCases) {
			test(`the next holder of an extension lock reads the secret that the previous holder stored (${name})`, () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
				const application = createApplication();
				let holder = await application.openWindow(latencies[0]);
				let next = await application.openWindow(latencies[1]);

				const firstReads: Array<string | undefined> = [];
				await holder.locks.acquire('request0', extensionId);
				for (let round = 1; round <= 6; round++) {
					const granted = next.locks.acquire(`request${round}`, extensionId);
					await timeout(100); // the next holder is waiting for the lock now

					// The holder stores the secret as its last step and then releases the lock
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

		test('storing a secret does not wait for the flush delay, and writes the other pending changes with it', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const window = await application.openWindow(5);
			await timeout(1000);

			// The window has a pending change, and stores another value every 50ms for one second.
			// A normal flush waits until there was no new change for 100ms.
			window.storageService.store('other', 'pending', StorageScope.APPLICATION, StorageTarget.MACHINE);
			for (let i = 1; i <= 20; i++) {
				setTimeout(() => window.storageService.store('other', String(i), StorageScope.APPLICATION, StorageTarget.MACHINE), i * 50);
			}
			const start = Date.now();
			await window.secrets.set('token', 'value');
			const storedAfter = Date.now() - start;
			const otherChangeWrittenByThen = application.storageMainService.applicationStorage.get('other');
			await timeout(2000);
			const otherChangeWrittenLater = application.storageMainService.applicationStorage.get('other');
			await application.close();

			// One request and one response, 5ms each
			deepStrictEqual({ storedAfter, otherChangeWrittenByThen, otherChangeWrittenLater }, { storedAfter: 10, otherChangeWrittenByThen: 'pending', otherChangeWrittenLater: '20' });
		}));

		test('a slow response does not cause a second write that overwrites a newer value from another window', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const slow = await application.openWindow(60);
			const fast = await application.openWindow(1);
			const scope = StorageScope.APPLICATION;
			await timeout(1000);

			// The slow window gets its response after 120ms. That is longer than the 100ms flush delay.
			const sawFirst = Event.toPromise(fast.storageService.onDidChangeValue(scope, 'key', disposables));
			const stored = slow.storageService.storeImmediately('key', 'first', scope, StorageTarget.MACHINE);
			await sawFirst;
			await fast.storageService.storeImmediately('key', 'second', scope, StorageTarget.MACHINE);
			await stored;
			await timeout(1000);
			const values = {
				mainProcess: application.storageMainService.applicationStorage.get('key'),
				slow: slow.storageService.get('key', scope),
				fast: fast.storageService.get('key', scope),
			};
			await application.close();

			deepStrictEqual(values, { mainProcess: 'second', slow: 'second', fast: 'second' });
		}));

		test('a later flush in the first window does not overwrite a secret that another window stored', () => runWithFakedTimers({ maxTaskCount: 10000 }, async () => {
			const application = createApplication();
			const first = await application.openWindow(5);
			const second = await application.openWindow(5);
			await timeout(1000);

			await first.secrets.set('token', 'first');
			await second.secrets.set('token', 'second');
			// Trigger a flush in the first window, long after the second window stored the secret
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

	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
