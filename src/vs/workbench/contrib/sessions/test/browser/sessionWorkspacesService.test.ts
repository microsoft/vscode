/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { autorun, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { extUri, extUriIgnorePathCase, IExtUri, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { StorageValue } from '../../../../../base/parts/storage/common/storage.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/runWithFakedTimers.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileChangesEvent, FileOperationError, FileOperationResult, FileSystemProviderCapabilities, IFileService, IFileSystemWatcher } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IRecentlyOpened, IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { ISessionsRecentWorkspacesService, IVSCodeRecentWorkspaceFile } from '../../browser/sessionsRecentWorkspacesService.js';
import { SessionWorkspacesContextKeys } from '../../browser/sessionWorkspacesContextKeys.js';
import { SessionWorkspacesService } from '../../browser/sessionWorkspacesService.js';
import { SessionWorkspacesEnabledContext } from '../../common/contextkeys.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../common/sessionConfig.js';
import { SessionWorkspaceFile } from '../../common/sessionWorkspaceFile.js';
import { IRecentSessionWorkspace, SessionWorkspaceError } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { localDrive, localFile, pathOf } from '../common/sessionWorkspaceTestPaths.js';

suite('SessionWorkspacesService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const vscode = localFile('/work/vscode');
	const chat = localFile('/work/vscode-copilot-chat');
	const docs = localFile('/work/vscode-docs');
	const ownedHome = localFile('/user/AgentsWorkspaces');

	/**
	 * A file service whose moves wait for {@link moveBarrier}, to run other work in the middle of a rename, that runs
	 * {@link beforeStat} before a stat, {@link beforeRead} before and {@link afterRead} after a read, and
	 * {@link beforeDelete} before a delete, and whose deletes fail with {@link deleteError}.
	 */
	class DelayedMoveFileService extends FileService {
		moveBarrier: DeferredPromise<void> | undefined;
		beforeStat: (() => Promise<void>) | undefined;
		deleteError: Error | undefined;
		beforeRead: (() => Promise<void>) | undefined;
		afterRead: (() => Promise<void>) | undefined;
		beforeDelete: (() => Promise<void>) | undefined;
		override async move(...args: Parameters<FileService['move']>): ReturnType<FileService['move']> {
			await this.moveBarrier?.p;
			return super.move(...args);
		}
		override async stat(...args: Parameters<FileService['stat']>): ReturnType<FileService['stat']> {
			await this.beforeStat?.();
			return super.stat(...args);
		}
		override async readFile(...args: Parameters<FileService['readFile']>): ReturnType<FileService['readFile']> {
			await this.beforeRead?.();
			const content = await super.readFile(...args);
			await this.afterRead?.();
			return content;
		}
		override async del(...args: Parameters<FileService['del']>): ReturnType<FileService['del']> {
			await this.beforeDelete?.();
			if (this.deleteError) {
				throw this.deleteError;
			}
			return super.del(...args);
		}
	}

	/** An in-memory file system with a trash, like the local disk. */
	class TrashInMemoryFileSystemProvider extends InMemoryFileSystemProvider {
		override get capabilities(): FileSystemProviderCapabilities { return super.capabilities | FileSystemProviderCapabilities.Trash; }
	}

	/** An in-memory file system with a trash whose paths ignore case, like the local disk on macOS and Windows. */
	class CaseInsensitiveInMemoryFileSystemProvider extends TrashInMemoryFileSystemProvider {
		override get capabilities(): FileSystemProviderCapabilities { return super.capabilities & ~FileSystemProviderCapabilities.PathCaseSensitive; }
	}

	async function createFileService(options?: { readonly trash?: boolean; readonly ignorePathCase?: boolean }): Promise<DelayedMoveFileService> {
		const fileService = disposables.add(new DelayedMoveFileService(new NullLogService()));
		const provider = disposables.add(options?.ignorePathCase ? new CaseInsensitiveInMemoryFileSystemProvider() : options?.trash === false ? new InMemoryFileSystemProvider() : new TrashInMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(Schemas.file, provider));
		if (isWindows) {
			// The file service assumes the drive root exists; seed it with the provider's own path
			await provider.mkdir(URI.from({ scheme: Schemas.inMemory, path: '/C:' }));
		}
		return fileService;
	}

	function changeConfiguration(configuration: TestConfigurationService, enabled: boolean): void {
		configuration.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, enabled);
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === SESSIONS_WORKSPACES_ENABLED_SETTING }));
	}

	interface ITestOptions {
		readonly storage?: TestStorageService;
		readonly fileService?: FileService;
		/** How the URI identity service compares files, with their case unless given. */
		readonly extUri?: IExtUri;
		/** The `.code-workspace` files VS Code opened recently, as the recent workspaces service reads them. */
		readonly recentWorkspaceFiles?: ReturnType<typeof observableValue<readonly IVSCodeRecentWorkspaceFile[]>>;
		/** The workspaces in VS Code's recently opened list, or the error reading it fails with. */
		readonly recentlyOpened?: IRecentlyOpened['workspaces'] | Error;
		/** Called as the recent workspaces service is asked to watch the workspace files of VS Code's history. */
		readonly watchWorkspaceFiles?: () => IDisposable;
		readonly configuration?: TestConfigurationService;
		/** The product quality, `insider` unless given. */
		readonly quality?: string;
	}

	/** Creates the service and waits for its first read of the workspace files. */
	async function createService(options: ITestOptions = {}) {
		const storage = options.storage ?? disposables.add(new TestStorageService());
		const fileService = options.fileService ?? await createFileService();
		const recentWorkspaceFiles = options.recentWorkspaceFiles ?? observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', []);
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(IStorageService, storage);
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri: options.extUri ?? extUri }));
		instantiationService.stub(IEnvironmentService, upcastPartial<IEnvironmentService>({ untitledWorkspacesHome: localFile('/user/Workspaces') }));
		instantiationService.stub(IConfigurationService, options.configuration ?? new TestConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: true }));
		instantiationService.stub(IProductService, upcastPartial<IProductService>({ quality: options.quality ?? 'insider' }));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ISessionsRecentWorkspacesService, upcastPartial<ISessionsRecentWorkspacesService>({ vsCodeRecentWorkspaceFiles: recentWorkspaceFiles, watchWorkspaceFiles: options.watchWorkspaceFiles ?? (() => Disposable.None) }));
		const recentlyOpened = { reads: 0 };
		instantiationService.stub(IWorkspacesService, upcastPartial<IWorkspacesService>({
			getRecentlyOpened: async () => {
				recentlyOpened.reads++;
				if (options.recentlyOpened instanceof Error) {
					throw options.recentlyOpened;
				}
				return { workspaces: options.recentlyOpened ?? [], files: [] };
			}
		}));
		const warnings: string[] = [];
		instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ warn: message => { warnings.push(String(message)); } }));
		const service = disposables.add(instantiationService.createInstance(SessionWorkspacesService));
		await service.refresh();
		return { service, fileService, storage, warnings, recentlyOpened };
	}

	function snapshot(workspaces: readonly IRecentSessionWorkspace[]) {
		return workspaces.map(workspace => ({ name: workspace.name, folders: workspace.folders.map(pathOf), owned: workspace.owned, missing: workspace.missing }));
	}

	/** The code of a {@link SessionWorkspaceError} that the call is refused with, or the message of another error. */
	async function refusal(promise: Promise<unknown>): Promise<string | undefined> {
		try {
			await promise;
			return undefined;
		} catch (error) {
			return error instanceof SessionWorkspaceError ? error.code : String(error);
		}
	}

	async function readFile(fileService: IFileService, uri: URI): Promise<string> {
		return (await fileService.readFile(uri)).value.toString();
	}

	test('creates a workspace of several folders as an owned workspace file with absolute folders, default folder first', async () => {
		const { service, fileService } = await createService();
		const workspace = await service.createWorkspace('VS Code Agents', [vscode, chat]);

		assert.deepStrictEqual({
			file: extUri.relativePath(ownedHome, workspace.uri)?.split('/')[1],
			content: JSON.parse(await readFile(fileService, workspace.uri)),
			workspaces: snapshot(service.managedWorkspaces.get()),
		}, {
			file: 'VS Code Agents.code-workspace',
			content: { folders: [{ path: `${localDrive}/work/vscode` }, { path: `${localDrive}/work/vscode-copilot-chat` }], name: 'VS Code Agents' },
			workspaces: [{ name: 'VS Code Agents', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, missing: undefined }],
		});
	});

	test('renaming renames an owned workspace file, which old sessions still find it by, but never a file the user opened', async () => {
		const fileService = await createFileService();
		const storage = disposables.add(new TestStorageService());
		const { service } = await createService({ storage, fileService });
		const owned = await service.createWorkspace('Agents', [vscode, chat]);
		const renamed = await service.updateWorkspace(owned.uri, { name: 'Platform' });
		const external = localFile('/work/external.code-workspace');
		await fileService.writeFile(external, VSBuffer.fromString('{ "folders": [{ "path": "/work/vscode" }, { "path": "/work/vscode-docs" }] }'));
		await service.openWorkspace(external);
		const externalRenamed = await service.updateWorkspace(external, { name: 'Renamed' });
		const { service: restarted } = await createService({ storage, fileService });

		assert.deepStrictEqual({
			file: extUri.relativePath(ownedHome, renamed.uri)?.split('/')[1],
			sameFolder: extUri.isEqual(extUri.dirname(renamed.uri), extUri.dirname(owned.uri)),
			oldFileExists: await fileService.exists(owned.uri),
			name: JSON.parse(await readFile(fileService, renamed.uri)).name,
			byOldFile: restarted.getWorkspace(owned.uri)?.name,
			previousUrisAfterRestart: restarted.getWorkspace(owned.uri)?.previousUris?.map(pathOf),
			externalKeepsItsFile: pathOf(externalRenamed.uri),
		}, {
			file: 'Platform.code-workspace',
			sameFolder: true,
			oldFileExists: false,
			name: 'Platform',
			byOldFile: 'Platform',
			previousUrisAfterRestart: [pathOf(owned.uri)],
			externalKeepsItsFile: '/work/external.code-workspace',
		});
	});

	test('renaming only the case of a workspace\'s name renames its owned file too, where paths ignore case', async () => {
		const fileService = await createFileService({ ignorePathCase: true });
		const { service } = await createService({ fileService, extUri: extUriIgnorePathCase });
		const owned = await service.createWorkspace('Agents', [vscode, chat]);
		const renamed = await service.updateWorkspace(owned.uri, { name: 'agents' });
		const folder = await fileService.resolve(extUri.dirname(owned.uri));

		assert.deepStrictEqual({
			files: folder.children?.map(child => child.name),
			file: extUri.basename(renamed.uri),
			name: JSON.parse(await readFile(fileService, renamed.uri)).name,
			byOldFile: service.getWorkspace(owned.uri)?.name,
		}, {
			files: ['agents.code-workspace'],
			file: 'agents.code-workspace',
			name: 'agents',
			byOldFile: 'agents',
		});
	});

	test('edits keep the rest of an existing workspace file', async () => {
		const { service, fileService } = await createService();
		const file = localFile('/work/platform.code-workspace');
		await fileService.writeFile(file, VSBuffer.fromString('{\n\t// my folders\n\t"folders": [{ "path": "vscode" }],\n\t"settings": { "a": 1 }\n}\n'));

		const opened = await service.openWorkspace(file);
		const edited = await service.updateWorkspace(file, { name: 'Platform', folders: [docs, vscode] });

		assert.deepStrictEqual({
			opened: snapshot([opened]),
			edited: snapshot([edited]),
			content: await readFile(fileService, file),
		}, {
			opened: [{ name: 'platform', folders: ['/work/vscode'], owned: false, missing: undefined }],
			edited: [{ name: 'Platform', folders: ['/work/vscode-docs', '/work/vscode'], owned: false, missing: undefined }],
			content: '{\n\t// my folders\n\t"folders": [\n\t\t{\n\t\t\t"path": "vscode-docs"\n\t\t},\n\t\t{\n\t\t\t"path": "vscode"\n\t\t}\n\t],\n\t"settings": {\n\t\t"a": 1\n\t},\n\t"name": "Platform"\n}\n',
		});
	});

	test('a read-only workspace file is refused as read-only, whether its file or its file system is, and keeps its workspace as it is', async () => {
		const { service, fileService } = await createService();
		const file = localFile('/work/platform.code-workspace');
		const content = '{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }';
		await fileService.writeFile(file, VSBuffer.fromString(content));
		await service.openWorkspace(file);
		const writeFile = fileService.writeFile.bind(fileService);
		const refuseWith = async (result: FileOperationResult) => {
			// A file without write permission on disk is write locked; a read-only file system denies permission
			fileService.writeFile = (resource, ...rest) => extUri.isEqual(resource, file) ? Promise.reject(new FileOperationError('Unable to write file', result)) : writeFile(resource, ...rest);
			try {
				await service.updateWorkspace(file, { name: 'Platform' });
				return undefined;
			} catch (error) {
				return error instanceof SessionWorkspaceError ? { code: error.code, message: error.message } : String(error);
			}
		};

		assert.deepStrictEqual({
			writeLocked: await refuseWith(FileOperationResult.FILE_WRITE_LOCKED),
			permissionDenied: await refuseWith(FileOperationResult.FILE_PERMISSION_DENIED),
			workspaces: snapshot(service.managedWorkspaces.get()),
			content: await readFile(fileService, file),
		}, {
			writeLocked: { code: 'readOnly', message: 'The workspace file \'platform.code-workspace\' is read-only.' },
			permissionDenied: { code: 'readOnly', message: 'The workspace file \'platform.code-workspace\' is read-only.' },
			workspaces: [{ name: 'platform', folders: ['/work/vscode', '/work/vscode-docs'], owned: false, missing: undefined }],
			content,
		});
	});

	test('records when workspaces are used apart from the catalogue, which older versions keep as it is, and orders those used without the time by their place', async () => {
		const fileService = await createFileService();
		const storage = disposables.add(new TestStorageService());
		const platform = localFile('/work/platform.code-workspace');
		const other = localFile('/work/other.code-workspace');
		const recentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', [
			{ uri: platform, name: 'platform', folders: [vscode, docs], historyIndex: 0 },
			{ uri: other, name: 'other', folders: [vscode, chat], historyIndex: 3 },
		]);
		const { service } = await createService({ storage, fileService, recentWorkspaceFiles });
		const now = Date.now();
		const owned = await service.createWorkspace('Owned', [vscode, chat]);
		const external = localFile('/work/external.code-workspace');
		await fileService.writeFile(external, VSBuffer.fromString('{ "folders": [{ "path": "/work/vscode-docs" }] }'));
		await service.openWorkspace(external);
		const recency = (target = service) => [owned.uri, external, platform, other].map(uri => {
			const { lastUsed, historyIndex } = target.getRecencies().get(uri) ?? {};
			return lastUsed === undefined ? `history ${historyIndex}` : lastUsed >= now ? 'now' : lastUsed;
		});
		const used = recency();
		// As a version that did not record when stored them
		storage.remove('sessions.workspacesLastUsed', StorageScope.APPLICATION);
		const usedWithoutTime = recency();
		service.touchWorkspace(platform);
		service.touchWorkspace(owned.uri);
		const touched = recency();
		// As a version that did not record when moves the external workspace first, keeping the catalogue's format
		const catalogue = JSON.parse(storage.get('sessions.workspaces', StorageScope.APPLICATION)!) as Record<string, unknown>[];
		storage.store('sessions.workspaces', JSON.stringify([...catalogue].reverse()), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const restarted = recency((await createService({ storage, fileService, recentWorkspaceFiles })).service);

		assert.deepStrictEqual({ used, usedWithoutTime, touched, restarted, catalogue: catalogue.map(entry => Object.keys(entry).sort()) }, {
			used: ['now', 'now', 'history 0', 'history 3'],
			usedWithoutTime: [0, 0, 'history 0', 'history 3'],
			touched: ['now', 0, 'now', 'history 3'],
			// The external workspace was used after the owned one
			restarted: ['now', 'now', 'now', 'history 3'],
			catalogue: [['folders', 'name', 'owned', 'uri'], ['folders', 'name', 'owned', 'uri']],
		});
	});

	test('keeps a recent workspace file used in the Agents window listed past the limit, and in its place when an edit adds it to the catalogue', async () => {
		const fileService = await createFileService();
		const storage = disposables.add(new TestStorageService());
		const history = (files: readonly URI[]) => files.map((uri, historyIndex) => ({ uri, name: extUri.basename(uri).replace('.code-workspace', ''), folders: [vscode, docs], historyIndex }));
		const files = Array.from({ length: 20 }, (_, index) => localFile(`/work/recent${index}.code-workspace`));
		const recentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', history(files));
		const { service } = await createService({ storage, fileService, recentWorkspaceFiles });
		const oldest = files[19];
		await fileService.writeFile(oldest, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		// Picked in the Agents window, then a workspace file opened only in an editor window pushes it past the limit of VS Code's history
		service.touchWorkspace(oldest);
		recentWorkspaceFiles.set(history([localFile('/work/newest.code-workspace'), ...files]), undefined);
		const listed = service.recentWorkspaceFiles.get().map(file => file.name);
		const managed = await service.createWorkspace('Managed', [vscode, chat]);
		// The recent file was used before the managed workspace, at times the test can tell apart
		storage.store('sessions.workspacesLastUsed', JSON.stringify({ [extUri.getComparisonKey(managed.uri)]: 2000, [extUri.getComparisonKey(oldest)]: 1000 }), StorageScope.APPLICATION, StorageTarget.MACHINE);

		const edited = await service.updateWorkspace(oldest, { icon: 'rocket' });
		const recencies = service.getRecencies();

		assert.deepStrictEqual({
			listed: [listed[0], listed[1], listed.length, listed.includes('recent18')],
			managed: service.managedWorkspaces.get().map(workspace => workspace.name),
			recencies: [recencies.get(managed.uri), recencies.get(edited.uri)],
		}, {
			listed: ['recent19', 'newest', 20, false],
			managed: ['Managed', 'recent19'],
			recencies: [{ lastUsed: 2000 }, { lastUsed: 1000 }],
		});
	});

	test('orders by the catalogue alone when the stored times cannot be read', async () => {
		const storage = disposables.add(new TestStorageService());
		storage.store('sessions.workspacesLastUsed', '{ not json', StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { service } = await createService({ storage });
		const older = await service.createWorkspace('Older', [vscode, docs]);
		storage.store('sessions.workspacesLastUsed', '{ not json', StorageScope.APPLICATION, StorageTarget.MACHINE);
		const newer = await service.createWorkspace('Newer', [vscode, chat]);
		const recencies = service.getRecencies();
		assert.deepStrictEqual({
			names: service.managedWorkspaces.get().map(workspace => workspace.name),
			newerFirst: (recencies.get(newer.uri)?.lastUsed ?? 0) >= (recencies.get(older.uri)?.lastUsed ?? 0),
			repaired: Object.keys(JSON.parse(storage.get('sessions.workspacesLastUsed', StorageScope.APPLICATION)!)).length,
		}, { names: ['Newer', 'Older'], newerFirst: true, repaired: 1 });
	});

	test('keeps when a workspace was last used as renaming changes its URI', async () => {
		const storage = disposables.add(new TestStorageService());
		const { service } = await createService({ storage });
		const older = await service.createWorkspace('Older', [vscode, docs]);
		const owned = await service.createWorkspace('Agents', [vscode, chat]);
		// At times the test can tell apart, in the catalogue's order: Agents, then Older
		storage.store('sessions.workspacesLastUsed', JSON.stringify({ [extUri.getComparisonKey(owned.uri)]: 5000, [extUri.getComparisonKey(older.uri)]: 1000 }), StorageScope.APPLICATION, StorageTarget.MACHINE);

		const renamed = await service.updateWorkspace(owned.uri, { name: 'Platform' });

		assert.deepStrictEqual({
			moved: !extUri.isEqual(renamed.uri, owned.uri),
			renamed: service.getRecencies().get(renamed.uri),
			older: service.getRecencies().get(older.uri),
			stored: (Object.values(JSON.parse(storage.get('sessions.workspacesLastUsed', StorageScope.APPLICATION)!)) as number[]).sort((a, b) => a - b),
		}, {
			moved: true,
			renamed: { lastUsed: 5000 },
			older: { lastUsed: 1000 },
			stored: [1000, 5000],
		});
	});

	test('keeps workspaces most recently used first across restarts, and removing one keeps its file unless asked to delete it', async () => {
		const fileService = await createFileService();
		const storage = disposables.add(new TestStorageService());
		const { service } = await createService({ storage, fileService });
		const owned = await service.createWorkspace('Owned', [vscode, chat]);
		const external = localFile('/work/external.code-workspace');
		await fileService.writeFile(external, VSBuffer.fromString('{ "folders": [{ "path": "/work/vscode-docs" }] }'));
		await service.openWorkspace(external);
		service.touchWorkspace(owned.uri);
		const restarted = (await createService({ storage, fileService })).service.managedWorkspaces.get().map(workspace => workspace.name);

		await service.removeWorkspace(owned.uri);
		await service.removeWorkspace(external, { deleteFile: true });

		assert.deepStrictEqual({
			restarted,
			afterRemove: service.managedWorkspaces.get().length,
			ownedExists: await fileService.exists(owned.uri),
			externalExists: await fileService.exists(external),
		}, {
			restarted: ['Owned', 'external'],
			afterRemove: 0,
			ownedExists: true,
			externalExists: false,
		});
	});

	test('keeps every owned workspace past fifty workspaces, dropping the least recently used workspace file the user opened instead', async () => {
		const { service, fileService } = await createService();
		const owned = Array.from({ length: 51 }, (_, index) => `Owned ${index}`);
		const opened = Array.from({ length: 51 }, (_, index) => `opened-${index}`);
		const open = async (name: string) => {
			const file = localFile(`/work/${name}.code-workspace`);
			await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "/work/vscode" }] }'));
			await service.openWorkspace(file);
		};
		await service.createWorkspace(owned[0], [vscode]);
		await open(opened[0]);
		for (const name of owned.slice(1)) {
			await service.createWorkspace(name, [vscode]);
		}
		for (const name of opened.slice(1)) {
			await open(name);
		}

		assert.deepStrictEqual(service.managedWorkspaces.get().map(workspace => workspace.name), [
			...opened.slice(1).reverse(),
			...owned.slice().reverse(),
		]);
	});

	/** The application values of the windows of all profiles, which the main process keeps for them. */
	class ApplicationStorage {
		readonly values = new Map<string, string>();
		readonly windows = new Set<ProfileWindowStorageService>();
	}

	/** The storage of a window of one profile, which sees what a window of another profile stores in its application values as an external change. */
	class ProfileWindowStorageService extends TestStorageService {
		constructor(private readonly application: ApplicationStorage) {
			super();
			application.windows.add(this);
			this.storeAll([...application.values].map(([key, value]) => ({ key, value, scope: StorageScope.APPLICATION, target: StorageTarget.MACHINE })), true);
		}
		override store(key: string, value: StorageValue, scope: StorageScope, target: StorageTarget, external = false): void {
			super.store(key, value, scope, target, external);
			if (scope === StorageScope.APPLICATION && !external && typeof value === 'string') {
				this.application.values.set(key, value);
				this.share(key, value);
			}
		}
		override remove(key: string, scope: StorageScope, external = false): void {
			super.remove(key, scope, external);
			if (scope === StorageScope.APPLICATION && !external) {
				this.application.values.delete(key);
				this.share(key, undefined);
			}
		}
		private share(key: string, value: string | undefined): void {
			for (const window of this.application.windows) {
				if (window !== this) {
					window.storeAll([{ key, value, scope: StorageScope.APPLICATION, target: StorageTarget.MACHINE }], true);
				}
			}
		}
		override dispose(): void {
			this.application.windows.delete(this);
			super.dispose();
		}
	}

	test('shares the workspaces with the windows of all profiles, which see a change at once', async () => {
		const application = new ApplicationStorage();
		const fileService = await createFileService();
		const work = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService });
		const personal = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService });
		const agents = await work.service.createWorkspace('Agents', [vscode]);
		await personal.service.createWorkspace('Tools', [vscode, chat]);
		const seenByWork = work.service.managedWorkspaces.get().map(workspace => workspace.name);
		await personal.service.removeWorkspace(agents.uri);
		const later = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService });

		assert.deepStrictEqual({
			seenByWork,
			afterRemove: work.service.managedWorkspaces.get().map(workspace => workspace.name),
			laterProfile: later.service.managedWorkspaces.get().map(workspace => workspace.name),
		}, {
			seenByWork: ['Tools', 'Agents'],
			afterRemove: ['Tools'],
			laterProfile: ['Tools'],
		});
	});

	test('checks the file before treating a folder list stored by another window as complete', async () => {
		const application = new ApplicationStorage();
		const fileService = await createFileService();
		const { service: editor } = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService });
		const { service: agents } = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService });
		const seen: (boolean | undefined)[] = [];
		disposables.add(autorun(reader => {
			const workspace = agents.managedWorkspaces.read(reader)[0];
			if (workspace) {
				seen.push(workspace.skippedFolders);
			}
		}));
		const created = await editor.createWorkspace('App', [vscode, docs]);
		await waitForState(agents.managedWorkspaces, entries => entries[0]?.skippedFolders === false);
		await fileService.writeFile(created.uri, VSBuffer.fromString(JSON.stringify({ name: 'App', folders: [{ path: 42 }, { path: docs.fsPath }] })));
		await editor.refresh();
		await waitForState(agents.managedWorkspaces, entries => entries[0]?.skippedFolders === true);
		assert.deepStrictEqual(seen, [undefined, false, undefined, true]);
	});

	test('stores the workspaces and the forgotten workspace files in the application storage, not in the profile\'s or the storage shared with other applications', async () => {
		const storage = disposables.add(new TestStorageService());
		const { service } = await createService({ storage });
		await service.createWorkspace('Agents', [vscode]);
		const removed = await service.createWorkspace('Removed', [chat]);
		await service.removeWorkspace(removed.uri);
		const keys = ['sessions.workspaces', 'sessions.forgottenRecentWorkspaceFiles'];

		assert.deepStrictEqual({
			application: keys.map(key => storage.get(key, StorageScope.APPLICATION) !== undefined),
			profile: keys.map(key => storage.get(key, StorageScope.PROFILE)),
			workspace: keys.map(key => storage.get(key, StorageScope.WORKSPACE)),
			applicationShared: storage.keys(StorageScope.APPLICATION_SHARED).filter(key => keys.includes(key)),
		}, {
			application: [true, true],
			profile: [undefined, undefined],
			workspace: [undefined, undefined],
			applicationShared: [],
		});
	});

	test('updates another profile\'s recent workspace files when an external workspace is forgotten and reopened', async () => {
		const application = new ApplicationStorage();
		const fileService = await createFileService();
		const platform = localFile('/work/platform.code-workspace');
		await fileService.writeFile(platform, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		const recentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', [{ uri: platform, name: 'platform', folders: [vscode, docs] }]);
		const work = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService, recentWorkspaceFiles });
		const personal = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService, recentWorkspaceFiles });
		const seenByPersonal: string[][] = [];
		disposables.add(autorun(reader => seenByPersonal.push(personal.service.recentWorkspaceFiles.read(reader).map(file => pathOf(file.uri)))));

		await work.service.removeWorkspace(platform);
		const seenAfterRemove = [...seenByPersonal];
		await work.service.openWorkspace(platform);

		assert.deepStrictEqual({
			seenAfterRemove,
			managedByPersonal: personal.service.managedWorkspaces.get().map(workspace => pathOf(workspace.uri)),
		}, {
			seenAfterRemove: [['/work/platform.code-workspace'], []],
			managedByPersonal: ['/work/platform.code-workspace'],
		});
	});

	test('lists a forgotten recent workspace file again when another window clears the forgotten workspace files', async () => {
		const application = new ApplicationStorage();
		const fileService = await createFileService();
		const platform = localFile('/work/platform.code-workspace');
		const recentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', [{ uri: platform, name: 'platform', folders: [vscode, docs] }]);
		const work = await createService({ storage: disposables.add(new ProfileWindowStorageService(application)), fileService, recentWorkspaceFiles });
		const personalStorage = disposables.add(new ProfileWindowStorageService(application));
		const personal = await createService({ storage: personalStorage, fileService, recentWorkspaceFiles });
		const names = () => personal.service.recentWorkspaceFiles.get().map(file => pathOf(file.uri));

		await work.service.removeWorkspace(platform);
		const forgotten = names();
		personalStorage.storeAll([{ key: 'sessions.forgottenRecentWorkspaceFiles', value: undefined, scope: StorageScope.APPLICATION, target: StorageTarget.MACHINE }], true);

		assert.deepStrictEqual({
			forgotten,
			cleared: names(),
			managedByPersonal: personal.service.managedWorkspaces.get().length,
		}, {
			forgotten: [],
			cleared: ['/work/platform.code-workspace'],
			managedByPersonal: 0,
		});
	});

	test('a workspace of one folder has an owned file of its own, so several can have the same folder, and keeps it when reduced to one folder until it is deleted', async () => {
		const { service, fileService } = await createService();
		const agents = await service.createWorkspace('Agents', [vscode]);
		const tools = await service.createWorkspace('Tools', [vscode]);
		const agentsContent = JSON.parse(await readFile(fileService, agents.uri));

		const grown = await service.updateWorkspace(agents.uri, { folders: [vscode, chat] });
		const shrunk = await service.updateWorkspace(grown.uri, { folders: [chat] });
		const shrunkContent = JSON.parse(await readFile(fileService, shrunk.uri));
		const workspacesAfterShrink = snapshot(service.managedWorkspaces.get());
		await service.removeWorkspace(shrunk.uri, { deleteFile: true });

		assert.deepStrictEqual({
			agents: { file: extUri.relativePath(ownedHome, agents.uri)?.split('/')[1], content: agentsContent },
			distinctFiles: !extUri.isEqual(agents.uri, tools.uri) && extUri.isEqualOrParent(tools.uri, ownedHome),
			sameFileThroughout: extUri.isEqual(grown.uri, agents.uri) && extUri.isEqual(shrunk.uri, agents.uri),
			shrunkContent,
			workspacesAfterShrink,
			deletedFileExists: await fileService.exists(agents.uri),
			workspaces: snapshot(service.managedWorkspaces.get()),
		}, {
			agents: { file: 'Agents.code-workspace', content: { folders: [{ path: `${localDrive}/work/vscode` }], name: 'Agents' } },
			distinctFiles: true,
			sameFileThroughout: true,
			shrunkContent: { folders: [{ path: `${localDrive}/work/vscode-copilot-chat` }], name: 'Agents' },
			workspacesAfterShrink: [
				{ name: 'Tools', folders: ['/work/vscode'], owned: true, missing: undefined },
				{ name: 'Agents', folders: ['/work/vscode-copilot-chat'], owned: true, missing: undefined },
			],
			deletedFileExists: false,
			workspaces: [{ name: 'Tools', folders: ['/work/vscode'], owned: true, missing: undefined }],
		});
	});

	test('an update waiting for another one is dropped when its workspace is removed meanwhile, and does not write its file again', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const removed = await service.createWorkspace('Removed', [vscode, chat]);
		const renamed = await service.createWorkspace('Agents', [vscode, docs]);

		fileService.moveBarrier = new DeferredPromise<void>();
		const renaming = service.updateWorkspace(renamed.uri, { name: 'Platform' });
		const waiting = service.updateWorkspace(removed.uri, { folders: [vscode, docs] }).then(() => 'updated', error => isCancellationError(error) ? 'dropped' : String(error));
		await service.removeWorkspace(removed.uri, { deleteFile: true });
		fileService.moveBarrier.complete();
		await renaming;

		assert.deepStrictEqual({
			waiting: await waiting,
			removedFileExists: await fileService.exists(removed.uri),
			workspaces: service.managedWorkspaces.get().map(workspace => workspace.name),
		}, { waiting: 'dropped', removedFileExists: false, workspaces: ['Platform'] });
	});

	test('an update of a workspace removed before it was asked for, as in another window, is refused, and neither writes its file again nor adds the workspace back', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const deleted = await service.createWorkspace('Deleted', [vscode, chat]);
		const kept = await service.createWorkspace('Kept', [vscode, docs]);
		await service.removeWorkspace(deleted.uri, { deleteFile: true });
		await service.removeWorkspace(kept.uri);
		const update = (uri: URI) => service.updateWorkspace(uri, { name: 'Stale', folders: [vscode, docs] }).then(() => 'updated', error => isCancellationError(error) ? 'refused' : String(error));

		assert.deepStrictEqual({
			deleted: await update(deleted.uri),
			kept: await update(kept.uri),
			deletedFileExists: await fileService.exists(deleted.uri),
			keptFileName: JSON.parse(await readFile(fileService, kept.uri)).name,
			workspaces: service.managedWorkspaces.get().map(workspace => workspace.name),
		}, { deleted: 'refused', kept: 'refused', deletedFileExists: false, keptFileName: 'Kept', workspaces: [] });
	});

	test('rejects a workspace without folders and a workspace file without folders', async () => {
		const { service, fileService } = await createService();
		const empty = localFile('/work/empty.code-workspace');
		await fileService.writeFile(empty, VSBuffer.fromString('{ "folders": [] }'));

		const errors = await Promise.all([
			service.createWorkspace('None', []).then(() => undefined, (error: Error) => error.message),
			service.openWorkspace(empty).then(() => undefined, (error: Error) => error.message),
		]);

		assert.deepStrictEqual({ errors, workspaces: service.managedWorkspaces.get().length }, {
			errors: ['A workspace needs at least one folder.', 'The workspace file has no folders.'],
			workspaces: 0,
		});
	});

	test('marks a workspace whose file is gone as missing and keeps its name and folders', async () => {
		const { service, fileService } = await createService();
		const workspace = await service.createWorkspace('Gone', [vscode, chat]);
		await fileService.del(workspace.uri);

		await service.refresh();

		assert.deepStrictEqual(snapshot(service.managedWorkspaces.get()), [{ name: 'Gone', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, missing: true }]);
	});

	test('tells a workspace file that cannot be read from one that is gone, until it can be read again', async () => {
		const { service, fileService } = await createService();
		const gone = await service.createWorkspace('Gone', [vscode]);
		const broken = await service.createWorkspace('Broken', [chat]);
		await fileService.del(gone.uri);
		await fileService.writeFile(broken.uri, VSBuffer.fromString('{ "folders": ['));
		await service.refresh();
		const flags = () => service.managedWorkspaces.get().map(workspace => `${workspace.name}: ${workspace.missing ? 'missing' : 'read'}${workspace.unreadable ? ', unreadable' : ''}`);
		const unreadable = flags();
		await fileService.writeFile(broken.uri, VSBuffer.fromString(`{ "folders": [{ "path": "${localDrive}/work/vscode-copilot-chat" }], "name": "Broken" }`));
		await service.refresh();

		assert.deepStrictEqual({ unreadable, fixed: flags() }, {
			unreadable: ['Broken: missing, unreadable', 'Gone: missing'],
			fixed: ['Broken: read', 'Gone: missing'],
		});
	});

	test('restores a missing workspace file from what is known of the workspace, keeps one that exists again as it is, and refuses one that cannot be read', async () => {
		const { service, fileService } = await createService();
		const gone = await service.createWorkspace('Gone', [vscode, chat], { color: 'charts.green' });
		const back = await service.createWorkspace('Back', [vscode, docs]);
		const broken = await service.createWorkspace('Broken', [vscode]);
		await fileService.del(gone.uri);
		await fileService.del(back.uri);
		await fileService.writeFile(broken.uri, VSBuffer.fromString('{ "folders": ['));
		await service.refresh();
		// Restored elsewhere, such as by git, before the workspaces service read it again
		const backContent = `{ "folders": [{ "path": "${localDrive}/work/vscode-docs" }], "name": "Back Again" }`;
		await fileService.writeFile(back.uri, VSBuffer.fromString(backContent));

		const restored = await service.restoreWorkspaceFile(gone.uri);
		const followed = await service.restoreWorkspaceFile(back.uri);
		const refused = await refusal(service.restoreWorkspaceFile(broken.uri));

		assert.deepStrictEqual({
			restored: snapshot([restored]),
			restoredColor: restored.color,
			goneFile: JSON.parse(await readFile(fileService, gone.uri)),
			followed: snapshot([followed]),
			backFile: await readFile(fileService, back.uri),
			refused,
			brokenFile: await readFile(fileService, broken.uri),
			workspaces: snapshot(service.managedWorkspaces.get()),
		}, {
			restored: [{ name: 'Gone', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, missing: undefined }],
			restoredColor: 'charts.green',
			goneFile: { folders: [{ path: `${localDrive}/work/vscode` }, { path: `${localDrive}/work/vscode-copilot-chat` }], name: 'Gone', color: 'charts.green' },
			followed: [{ name: 'Back Again', folders: ['/work/vscode-docs'], owned: true, missing: undefined }],
			backFile: backContent,
			refused: 'Error: \'Broken.code-workspace\' is not a valid workspace file.',
			brokenFile: '{ "folders": [',
			workspaces: [
				{ name: 'Broken', folders: ['/work/vscode'], owned: true, missing: true },
				{ name: 'Back Again', folders: ['/work/vscode-docs'], owned: true, missing: undefined },
				{ name: 'Gone', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, missing: undefined },
			],
		});
	});

	test('resolves a workspace file without adding it, naming it after its file when it has no name', async () => {
		const { service, fileService } = await createService();
		const file = localFile('/work/tools.code-workspace');
		await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "icon": "rocket" }'));
		// A local file of a remote workspace, whose folder paths are on the remote and are not read
		const mixed = localFile('/work/mixed.code-workspace');
		await fileService.writeFile(mixed, VSBuffer.fromString(`{ "remoteAuthority": "ssh-remote+box", "folders": [{ "uri": "${vscode.toString(true)}" }, { "uri": "${docs.toString(true)}" }, { "path": "/home/me/docs" }] }`));

		const resolved = await service.resolveWorkspaceFile(file);
		const resolvedMixed = await service.resolveWorkspaceFile(mixed);

		assert.deepStrictEqual({
			resolved: { ...snapshot([resolved])[0], icon: resolved.icon, skippedFolders: resolved.skippedFolders },
			mixed: { folders: resolvedMixed.folders.map(pathOf), skippedFolders: resolvedMixed.skippedFolders },
			workspaces: service.managedWorkspaces.get().length,
		}, {
			resolved: { name: 'tools', folders: ['/work/vscode', '/work/vscode-docs'], owned: false, missing: undefined, icon: 'rocket', skippedFolders: false },
			mixed: { folders: ['/work/vscode', '/work/vscode-docs'], skippedFolders: true },
			workspaces: 0,
		});
	});

	test('keeps the icon and color of a workspace file in the file, across edits and restarts, until they are reset', async () => {
		const fileService = await createFileService();
		const storage = disposables.add(new TestStorageService());
		const { service } = await createService({ storage, fileService });
		const multi = await service.createWorkspace('Docs', [docs, chat]);
		await service.updateWorkspace(multi.uri, { icon: 'beaker', color: '#ff8800' });
		const workspaceFile = new SessionWorkspaceFile(extUri);
		const multiFile = workspaceFile.parse(await readFile(fileService, multi.uri), multi.uri);
		const restarted = (await createService({ storage, fileService })).service.managedWorkspaces.get().map(workspace => [workspace.name, workspace.icon, workspace.color]);
		const reset = await service.updateWorkspace(multi.uri, { name: 'Renamed', icon: null, color: null });

		assert.deepStrictEqual({
			multiFile: [multiFile.icon, multiFile.color],
			restarted,
			afterReset: service.managedWorkspaces.get().map(workspace => [workspace.name, workspace.icon, workspace.color]),
			resetFileHasAppearance: /"icon"|"color"/.test(await readFile(fileService, reset.uri)),
		}, {
			multiFile: ['beaker', '#ff8800'],
			restarted: [['Docs', 'beaker', '#ff8800']],
			afterReset: [['Renamed', undefined, undefined]],
			resetFileHasAppearance: false,
		});
	});

	test('keeps the icon and color on this computer, and says so, when a workspace file cannot be written; the file\'s own icon and color win once it has them', async () => {
		const fileService = await createFileService();
		const storage = disposables.add(new TestStorageService());
		const { service, warnings } = await createService({ storage, fileService });
		const platform = localFile('/work/platform.code-workspace');
		await fileService.writeFile(platform, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		await service.openWorkspace(platform);
		const writeFile = fileService.writeFile.bind(fileService);
		fileService.writeFile = (resource, ...rest) => extUri.isEqual(resource, platform) ? Promise.reject(new Error('read-only')) : writeFile(resource, ...rest);

		await service.updateWorkspace(platform, { icon: 'rocket', color: 'charts.green' });
		const { service: restarted } = await createService({ storage, fileService });
		const afterRestart = restarted.managedWorkspaces.get().map(workspace => [workspace.icon, workspace.color]);
		await writeFile(platform, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "icon": "tools" }'));
		await restarted.refresh();
		const fileWins = restarted.managedWorkspaces.get().map(workspace => [workspace.icon, workspace.color]);

		// Writable again: an update writes only what it sets, so the color kept on this computer stays out of the file
		fileService.writeFile = writeFile;
		await restarted.updateWorkspace(platform, { icon: 'beaker' });

		assert.deepStrictEqual({
			workspace: service.managedWorkspaces.get().map(workspace => [workspace.icon, workspace.color]),
			afterRestart,
			fileWins,
			afterUpdate: restarted.managedWorkspaces.get().map(workspace => [workspace.icon, workspace.color]),
			file: JSON.parse((await fileService.readFile(platform)).value.toString()),
			warnings: warnings.length,
		}, {
			workspace: [['rocket', 'charts.green']],
			afterRestart: [['rocket', 'charts.green']],
			fileWins: [['tools', 'charts.green']],
			afterUpdate: [['beaker', 'charts.green']],
			file: { folders: [{ path: 'vscode' }, { path: 'vscode-docs' }], icon: 'beaker' },
			warnings: 1,
		});
	});

	test('changing only the icon of a workspace file takes the name and folders that the file has then, and marks a file that is gone as missing', async () => {
		const { service, fileService, warnings } = await createService();
		const platform = await service.createWorkspace('Platform', [vscode, chat]);
		const gone = await service.createWorkspace('Gone', [vscode, docs]);
		// Edited elsewhere, and deleted, before a refresh reads them
		await fileService.writeFile(platform.uri, VSBuffer.fromString(JSON.stringify({ name: 'Edited', folders: [{ uri: docs.toString() }] })));
		await fileService.del(gone.uri);

		const edited = await service.updateWorkspace(platform.uri, { icon: 'rocket' });
		const goneEdited = await service.updateWorkspace(gone.uri, { icon: 'rocket' });

		assert.deepStrictEqual({ edited: snapshot([edited]), gone: snapshot([goneEdited]), icons: [edited.icon, goneEdited.icon], warnings: warnings.length }, {
			edited: [{ name: 'Edited', folders: ['/work/vscode-docs'], owned: true, missing: undefined }],
			gone: [{ name: 'Gone', folders: ['/work/vscode', '/work/vscode-docs'], owned: true, missing: true }],
			icons: ['rocket', 'rocket'],
			warnings: 1,
		});
	});

	test('picks up a name, icon and color edited in a workspace file elsewhere', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fileService = await createFileService();
		const changed = disposables.add(new Emitter<FileChangesEvent>());
		fileService.createWatcher = () => upcastPartial<IFileSystemWatcher>({ onDidChange: changed.event, dispose: () => { } });
		const { service } = await createService({ fileService });
		const platform = localFile('/work/platform.code-workspace');
		await fileService.writeFile(platform, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		await service.openWorkspace(platform);

		await fileService.writeFile(platform, VSBuffer.fromString('{ "name": "Platform", "icon": "rocket", "color": "#00aa00", "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		changed.fire(upcastPartial<FileChangesEvent>({ affects: (resource: URI) => extUri.isEqual(resource, platform) }));
		await timeout(500);

		assert.deepStrictEqual(service.managedWorkspaces.get().map(workspace => [workspace.name, workspace.icon, workspace.color]), [['Platform', 'rocket', '#00aa00']]);
	}));

	test('deleting a file deletes the folder of an owned file when it is empty, never the owned workspaces folder', async () => {
		const { service, fileService } = await createService();
		const alone = await service.createWorkspace('Alone', [vscode, docs]);
		const created = await service.createWorkspace('Created', [vscode, chat]);
		const opened = joinPath(ownedHome, 'opened.code-workspace');
		await fileService.writeFile(opened, VSBuffer.fromString('{ "folders": [{ "path": "/work/vscode" }] }'));
		const openedWorkspace = await service.openWorkspace(opened);
		const sibling = joinPath(created.uri, '..', 'sibling.code-workspace');
		await fileService.writeFile(sibling, VSBuffer.fromString('{ "folders": [] }'));

		await service.removeWorkspace(opened, { deleteFile: true });
		await service.removeWorkspace(alone.uri, { deleteFile: true });
		await service.removeWorkspace(created.uri, { deleteFile: true });

		assert.deepStrictEqual({
			owned: [openedWorkspace.owned, alone.owned, created.owned],
			openedExists: await fileService.exists(opened),
			aloneFolderExists: await fileService.exists(extUri.dirname(alone.uri)),
			createdExists: await fileService.exists(created.uri),
			siblingExists: await fileService.exists(sibling),
			ownedHomeExists: await fileService.exists(ownedHome),
		}, { owned: [false, true, true], openedExists: false, aloneFolderExists: false, createdExists: false, siblingExists: true, ownedHomeExists: true });
	});

	test('lists the workspace files recently opened in VS Code after the managed workspaces, without duplicates, untitled workspaces, single folders or remote folders, at most twenty', async () => {
		const platform = localFile('/work/platform.code-workspace');
		const known = localFile('/work/known.code-workspace');
		const untitled = localFile('/user/Workspaces/1234/workspace.json');
		const single = localFile('/work/single.code-workspace');
		const remote = localFile('/work/remote.code-workspace');
		const many = Array.from({ length: 25 }, (_, index) => ({ uri: localFile(`/work/many-${index}.code-workspace`), name: `many-${index}`, folders: [vscode, docs] }));
		const recentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', []);
		const { service, fileService } = await createService({ recentWorkspaceFiles });
		await fileService.writeFile(known, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-copilot-chat" }] }'));
		await service.openWorkspace(known);
		// A workspace made and renamed since, whose old file VS Code still remembers
		const before = await service.createWorkspace('Before', [docs, chat]);
		await service.updateWorkspace(before.uri, { name: 'After' });
		recentWorkspaceFiles.set([
			{ uri: platform, name: 'Platform', folders: [vscode, docs], icon: 'rocket' },
			{ uri: known, name: 'known', folders: [vscode, chat] },
			{ uri: before.uri, name: 'Before', folders: [docs, chat] },
			{ uri: untitled, name: 'workspace', folders: [vscode, docs] },
			{ uri: single, name: 'single', folders: [vscode] },
			{ uri: remote, name: 'remote', folders: [vscode, URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/src' })] },
			...many,
		], undefined);

		const recent = service.recentWorkspaceFiles.get();

		assert.deepStrictEqual({
			recent: recent.slice(0, 2).map(file => ({ uri: pathOf(file.uri), name: file.name, owned: file.owned, icon: file.icon })),
			recentCount: recent.length,
			workspaces: service.workspaces.get().slice(0, 5).map(workspace => workspace.name),
			getWorkspace: service.getWorkspace(platform)?.name,
		}, {
			recent: [{ uri: '/work/platform.code-workspace', name: 'Platform', owned: false, icon: 'rocket' }, { uri: '/work/many-0.code-workspace', name: 'many-0', owned: false, icon: undefined }],
			recentCount: 20,
			workspaces: ['After', 'known', 'Platform', 'many-0', 'many-1'],
			getWorkspace: 'Platform',
		});
	});

	test('watches the recent workspace files of VS Code\'s only while workspaces are enabled', async () => {
		const configuration = new TestConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: false });
		let watching = 0;
		await createService({ configuration, watchWorkspaceFiles: () => { watching++; return toDisposable(() => watching--); } });
		const states = [watching];
		changeConfiguration(configuration, true);
		states.push(watching);
		changeConfiguration(configuration, false);
		states.push(watching);
		assert.deepStrictEqual(states, [0, 1, 0]);
	});

	test('lists no recent workspace files while workspaces are disabled, and follows the recent list as it changes', async () => {
		const platform = localFile('/work/platform.code-workspace');
		const tools = localFile('/work/tools.code-workspace');
		const configuration = new TestConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: false });
		const recentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', [{ uri: platform, name: 'platform', folders: [vscode, docs] }]);
		const { service } = await createService({ recentWorkspaceFiles, configuration });
		const names = () => service.recentWorkspaceFiles.get().map(file => file.name);

		const disabled = [service.enabled.get(), ...names()];
		changeConfiguration(configuration, true);
		const enabled = [service.enabled.get(), ...names()];
		recentWorkspaceFiles.set([{ uri: tools, name: 'tools', folders: [chat, docs] }, { uri: platform, name: 'platform', folders: [vscode, docs] }], undefined);

		assert.deepStrictEqual({ disabled, enabled, changed: names() }, { disabled: [false], enabled: [true, 'platform'], changed: ['tools', 'platform'] });
	});

	test('removing a recent workspace file forgets it, keeping its file, across restarts, until it is opened', async () => {
		const platform = localFile('/work/platform.code-workspace');
		const tools = localFile('/work/tools.code-workspace');
		const fileService = await createFileService();
		const storage = disposables.add(new TestStorageService());
		const recentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>('recentWorkspaceFiles', [
			{ uri: platform, name: 'platform', folders: [vscode, docs] },
			{ uri: tools, name: 'tools', folders: [chat, docs] },
		]);
		const { service } = await createService({ storage, fileService, recentWorkspaceFiles });
		await fileService.writeFile(platform, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		await fileService.writeFile(tools, VSBuffer.fromString('{ "folders": [{ "path": "vscode-copilot-chat" }, { "path": "vscode-docs" }] }'));

		await service.removeWorkspace(platform);
		await service.removeWorkspace(tools);
		const afterRemove = service.recentWorkspaceFiles.get().map(file => file.name);
		const { service: restarted } = await createService({ storage, fileService, recentWorkspaceFiles });
		const afterRestart = restarted.recentWorkspaceFiles.get().map(file => file.name);
		await restarted.openWorkspace(tools);
		await restarted.removeWorkspace(tools);

		assert.deepStrictEqual({
			afterRemove,
			afterRestart,
			// Opened, it is a managed workspace; removed as one, it is forgotten again
			afterOpenAndRemove: restarted.recentWorkspaceFiles.get().map(file => file.name),
			filesKept: [await fileService.exists(platform), await fileService.exists(tools)],
		}, {
			afterRemove: [],
			afterRestart: [],
			afterOpenAndRemove: [],
			filesKept: [true, true],
		});
	});

	test('edits never write an invalid workspace file, and leave the icon and color they do not change as they are in the file', async () => {
		const { service, fileService, warnings } = await createService();
		const file = localFile('/work/platform.code-workspace');
		const recent = localFile('/work/recent.code-workspace');
		await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "icon": "rocket", "color": "red" }'));
		await fileService.writeFile(recent, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "icon": "star", "color": "green" }'));
		await service.openWorkspace(file);

		// Edited in another editor after it was read
		await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "icon": "rocket", "color": "blue" }'));
		const iconChanged = await service.updateWorkspace(file, { icon: 'beaker' });
		const renamed = await service.updateWorkspace(file, { name: 'Platform' });
		// A recent workspace file that is not managed yet
		const recentRenamed = await service.updateWorkspace(recent, { name: 'Recent' });

		const invalid = '{ "folders": [';
		await fileService.writeFile(file, VSBuffer.fromString(invalid));
		const renameError = await service.updateWorkspace(file, { name: 'Other' }).then(() => undefined, error => String(error));
		await service.updateWorkspace(file, { color: 'yellow' });

		assert.deepStrictEqual({
			iconChanged: { icon: iconChanged.icon, color: iconChanged.color },
			renamed: { name: renamed.name, icon: renamed.icon, color: renamed.color },
			recentRenamed: { name: recentRenamed.name, icon: recentRenamed.icon, color: recentRenamed.color, file: JSON.parse(await readFile(fileService, recent)) },
			renameError,
			warnings: warnings.length,
			invalidFileKept: await readFile(fileService, file),
		}, {
			iconChanged: { icon: 'beaker', color: 'blue' },
			renamed: { name: 'Platform', icon: 'beaker', color: 'blue' },
			recentRenamed: { name: 'Recent', icon: 'star', color: 'green', file: { folders: [{ path: 'vscode' }, { path: 'vscode-docs' }], icon: 'star', color: 'green', name: 'Recent' } },
			renameError: 'Error: \'platform.code-workspace\' is not a valid workspace file.',
			warnings: 1,
			invalidFileKept: invalid,
		});
	});

	test('an owned workspace stays incomplete until its skipped default folder is repaired, even when the readable folders do not change', async () => {
		const { service, fileService } = await createService();
		const workspace = await service.createWorkspace('Client', [vscode, docs]);
		const write = (folders: { path: string | number }[], icon?: string) => fileService.writeFile(workspace.uri, VSBuffer.fromString(JSON.stringify({ name: workspace.name, icon, folders })));
		const readable = { path: docs.fsPath };
		await write([{ path: 42 }, readable]);
		await service.refresh();
		const partial = service.getWorkspace(workspace.uri)!;
		const edited = await service.updateWorkspace(workspace.uri, { icon: 'rocket' });
		const reopened = await service.openWorkspace(workspace.uri);
		await write([readable], 'rocket');
		await service.refresh();
		const repaired = service.getWorkspace(workspace.uri)!;

		assert.deepStrictEqual({
			partial: partial.folders.map(pathOf),
			skipped: [partial, edited, reopened, repaired].map(entry => entry.skippedFolders),
			repaired: repaired.folders.map(pathOf),
		}, {
			partial: ['/work/vscode-docs'],
			skipped: [true, true, true, false],
			repaired: ['/work/vscode-docs'],
		});
	});

	test('a refresh in the middle of renaming an owned workspace keeps the renamed workspace', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const owned = await service.createWorkspace('Agents', [vscode, chat]);
		// Edited in another editor, so that the refresh reads something new
		const content = JSON.parse(await readFile(fileService, owned.uri));
		await fileService.writeFile(owned.uri, VSBuffer.fromString(JSON.stringify({ ...content, color: 'blue' })));

		fileService.moveBarrier = new DeferredPromise<void>();
		const renaming = service.updateWorkspace(owned.uri, { name: 'Platform' });
		await service.refresh();
		fileService.moveBarrier.complete();
		const renamed = await renaming;

		assert.deepStrictEqual({
			file: extUri.basename(renamed.uri),
			workspaces: service.managedWorkspaces.get().map(workspace => ({ file: extUri.basename(workspace.uri), name: workspace.name, color: workspace.color })),
		}, {
			file: 'Platform.code-workspace',
			workspaces: [{ file: 'Platform.code-workspace', name: 'Platform', color: 'blue' }],
		});
	});

	test('a refresh that finds nothing changed keeps the catalogue and writes nothing', async () => {
		const storage = disposables.add(new TestStorageService());
		const { service } = await createService({ storage });
		await service.createWorkspace('Platform', [vscode, chat]);
		const before = service.managedWorkspaces.get();
		let writes = 0;
		const listeners = disposables.add(new DisposableStore());
		listeners.add(storage.onDidChangeValue(StorageScope.APPLICATION, undefined, listeners)(() => writes++));

		await service.refresh();

		assert.deepStrictEqual({ same: service.managedWorkspaces.get() === before, writes }, { same: true, writes: 0 });
	});

	test('an edit made elsewhere while a workspace file is written is kept, also when it keeps the size of the file', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const file = localFile('/work/platform.code-workspace');
		await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "color": "red" }'));
		await service.openWorkspace(file);

		let edited = false;
		fileService.beforeStat = async () => {
			if (!edited) {
				edited = true;
				await timeout(5);
				await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "color": "tan" }'));
			}
		};
		const updated = await service.updateWorkspace(file, { icon: 'beaker' });
		fileService.beforeStat = undefined;

		assert.deepStrictEqual({ icon: updated.icon, color: updated.color, file: JSON.parse(await readFile(fileService, file)) }, {
			icon: 'beaker',
			color: 'tan',
			file: { folders: [{ path: 'vscode' }, { path: 'vscode-docs' }], color: 'tan', icon: 'beaker' },
		});
	});

	test('a workspace file deleted while it is written is not written again', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const file = localFile('/work/platform.code-workspace');
		await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		await service.openWorkspace(file);

		fileService.beforeStat = async () => {
			fileService.beforeStat = undefined;
			await fileService.del(file);
		};
		const failed = await service.updateWorkspace(file, { name: 'Platform' }).then(() => false, () => true);

		assert.deepStrictEqual({ failed, exists: await fileService.exists(file) }, { failed: true, exists: false });
	});

	test('reads and edits a workspace file that VS Code opened in a remote, whose folders are all paths on the remote, keeping them', async () => {
		const file = localFile('/work/wsl.code-workspace');
		const { service, fileService } = await createService({ recentlyOpened: [{ workspace: { id: 'wsl', configPath: file }, remoteAuthority: 'wsl+Ubuntu' }] });
		await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "/home/me/vscode" }, { "path": "/home/me/docs" }] }'));

		const resolved = await service.resolveWorkspaceFile(file);
		const updated = await service.updateWorkspace(file, { folders: [vscode, chat] });

		assert.deepStrictEqual({ resolved: resolved.folders.map(pathOf), updated: updated.folders.map(pathOf), file: JSON.parse(await readFile(fileService, file)).folders }, {
			resolved: [],
			updated: ['/work/vscode', '/work/vscode-copilot-chat'],
			file: [{ uri: vscode.toString(true) }, { uri: chat.toString(true) }, { path: '/home/me/vscode' }, { path: '/home/me/docs' }],
		});
	});

	test('when VS Code\'s recently opened list cannot be read, the folder paths of a workspace file are never rewritten, and the list is read once per refresh', async () => {
		const file = localFile('/work/wsl.code-workspace');
		const content = '{ "folders": [{ "path": "/home/me/vscode" }, { "path": "/home/me/docs" }] }';
		const { service, fileService } = await createService({ recentlyOpened: new Error('unavailable') });
		await fileService.writeFile(file, VSBuffer.fromString(content));

		const foldersFailed = await refusal(service.updateWorkspace(file, { folders: [vscode, chat] }));
		const renameFailed = await refusal(service.updateWorkspace(file, { name: 'WSL' }));
		const unchanged = await readFile(fileService, file) === content;
		const managed = service.managedWorkspaces.get().length;

		const { service: other, fileService: otherFiles, recentlyOpened } = await createService();
		await other.createWorkspace('One', [vscode, chat]);
		await other.createWorkspace('Two', [vscode, docs]);
		await otherFiles.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		await other.openWorkspace(file);
		const before = recentlyOpened.reads;
		await other.refresh();

		assert.deepStrictEqual({ foldersFailed, renameFailed, unchanged, managed, readsPerRefresh: recentlyOpened.reads - before }, { foldersFailed: 'foldersUnknown', renameFailed: 'foldersUnknown', unchanged: true, managed: 0, readsPerRefresh: 1 });
	});

	test('removing a renamed workspace keeps the workspace that now has its former file', async () => {
		const { service, fileService } = await createService();
		const agents = await service.createWorkspace('Agents', [vscode, chat]);
		const platform = await service.updateWorkspace(agents.uri, { name: 'Platform' });
		await fileService.writeFile(agents.uri, VSBuffer.fromString(JSON.stringify({ folders: [{ path: vscode.fsPath }, { path: docs.fsPath }], name: 'Agents again' })));
		await service.openWorkspace(agents.uri);

		await service.removeWorkspace(platform.uri, { deleteFile: true });
		const afterRemove = snapshot(service.managedWorkspaces.get());
		const updated = await service.updateWorkspace(agents.uri, { folders: [vscode, chat] });

		assert.deepStrictEqual({ afterRemove, updated: updated.name, workspaces: snapshot(service.managedWorkspaces.get()), agentsExists: await fileService.exists(agents.uri) }, {
			afterRemove: [{ name: 'Agents again', folders: ['/work/vscode', '/work/vscode-docs'], owned: true, missing: undefined }],
			updated: 'Agents again',
			workspaces: [{ name: 'Agents again', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, missing: undefined }],
			agentsExists: true,
		});
	});

	test('when VS Code\'s recently opened list cannot be read, workspaces keep what is known about them, the list is read once per refresh, and an owned file is not reduced to one folder', async () => {
		const { service, fileService, recentlyOpened } = await createService({ recentlyOpened: new Error('unavailable') });
		const agents = await service.createWorkspace('Agents', [vscode, chat]);
		await service.createWorkspace('Docs', [vscode, docs]);
		const edited = '{ "name": "Agents", "folders": [{ "path": "/home/me/vscode" }, { "path": "/home/me/docs" }] }';
		await fileService.writeFile(agents.uri, VSBuffer.fromString(edited));
		const unknownFile = localFile('/work/wsl.code-workspace');
		await fileService.writeFile(unknownFile, VSBuffer.fromString('{ "folders": [{ "path": "/home/me/vscode" }] }'));

		const before = recentlyOpened.reads;
		await service.refresh();
		const readsPerRefresh = recentlyOpened.reads - before;
		const resolved = await service.resolveWorkspaceFile(agents.uri);
		const unknownFailed = await refusal(service.resolveWorkspaceFile(unknownFile));
		const reduceFailed = await refusal(service.updateWorkspace(agents.uri, { folders: [vscode] }));
		const unchanged = await readFile(fileService, agents.uri) === edited;
		const renamed = await service.updateWorkspace(agents.uri, { name: 'Platform' });

		assert.deepStrictEqual({ readsPerRefresh, resolved: resolved.folders.map(pathOf), unknownFailed, reduceFailed, unchanged, sameFile: renamed.uri.toString() === agents.uri.toString(), fileFolders: JSON.parse(await readFile(fileService, agents.uri)).folders, workspaces: snapshot(service.managedWorkspaces.get()) }, {
			readsPerRefresh: 1,
			resolved: ['/work/vscode', '/work/vscode-copilot-chat'],
			unknownFailed: 'foldersUnknown',
			reduceFailed: 'foldersUnknown',
			unchanged: true,
			sameFile: true,
			fileFolders: [{ path: '/home/me/vscode' }, { path: '/home/me/docs' }],
			workspaces: [
				{ name: 'Docs', folders: ['/work/vscode', '/work/vscode-docs'], owned: true, missing: undefined },
				{ name: 'Platform', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, missing: undefined },
			],
		});
	});

	test('an owned workspace file that only VS Code\'s recently opened list tells is on a remote keeps its file name when renamed, and so stays on the remote', async () => {
		const recentlyOpened: IRecentlyOpened['workspaces'] = [];
		const { service, fileService } = await createService({ recentlyOpened });
		const agents = await service.createWorkspace('Agents', [vscode, chat]);
		recentlyOpened.push({ workspace: { id: 'agents', configPath: agents.uri }, remoteAuthority: 'wsl+Ubuntu' });
		await fileService.writeFile(agents.uri, VSBuffer.fromString('{ "name": "Agents", "folders": [{ "path": "/home/me/vscode" }, { "path": "/home/me/docs" }] }'));
		await service.refresh();

		const renamed = await service.updateWorkspace(agents.uri, { name: 'Platform' });
		await service.refresh();

		assert.deepStrictEqual({ sameFile: renamed.uri.toString() === agents.uri.toString(), workspaces: snapshot(service.managedWorkspaces.get()), fileFolders: JSON.parse(await readFile(fileService, agents.uri)).folders }, {
			sameFile: true,
			workspaces: [{ name: 'Platform', folders: [], owned: true, missing: undefined }],
			fileFolders: [{ path: '/home/me/vscode' }, { path: '/home/me/docs' }],
		});
	});

	test('an owned workspace file with folders on a remote that are not shown keeps them when reduced to one folder', async () => {
		const { service, fileService } = await createService();
		const agents = await service.createWorkspace('Agents', [vscode, chat]);
		await fileService.writeFile(agents.uri, VSBuffer.fromString('{ "name": "Agents", "remoteAuthority": "wsl+Ubuntu", "folders": [{ "uri": "file:///work/vscode" }, { "uri": "file:///work/vscode-copilot-chat" }, { "path": "/home/me/docs" }] }'));
		await service.refresh();

		const updated = await service.updateWorkspace(agents.uri, { folders: [vscode] });

		assert.deepStrictEqual({ sameFile: updated.uri.toString() === agents.uri.toString(), folders: updated.folders.map(pathOf), file: JSON.parse(await readFile(fileService, agents.uri)).folders }, {
			sameFile: true,
			folders: ['/work/vscode'],
			file: [{ uri: vscode.toString(true) }, { path: '/home/me/docs' }],
		});
	});

	test('reducing an owned workspace file to one folder keeps the name the file gives that folder, and drops those of the others', async () => {
		const { service, fileService } = await createService();
		const named = await service.createWorkspace('Agents', [vscode, chat]);
		const droppedName = await service.createWorkspace('Docs', [vscode, docs]);
		for (const [workspace, index] of [[named, 0], [droppedName, 1]] as const) {
			const content = JSON.parse(await readFile(fileService, workspace.uri));
			content.folders[index].name = 'Core';
			await fileService.writeFile(workspace.uri, VSBuffer.fromString(JSON.stringify(content)));
		}

		const kept = await service.updateWorkspace(named.uri, { folders: [vscode] });
		const dropped = await service.updateWorkspace(droppedName.uri, { folders: [vscode] });
		const folderNames = async (uri: URI) => JSON.parse(await readFile(fileService, uri)).folders.map((folder: { name?: string }) => folder.name ?? null);

		assert.deepStrictEqual({
			kept: { sameFile: extUri.isEqual(kept.uri, named.uri), folders: await folderNames(named.uri) },
			dropped: { sameFile: extUri.isEqual(dropped.uri, droppedName.uri), folders: await folderNames(droppedName.uri) },
		}, {
			kept: { sameFile: true, folders: ['Core'] },
			dropped: { sameFile: true, folders: [null] },
		});
	});

	test('a workspace file deleted after a change made elsewhere is found while it is written stays deleted', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const file = localFile('/work/platform.code-workspace');
		await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		await service.openWorkspace(file);

		fileService.beforeStat = async () => {
			fileService.beforeStat = undefined;
			await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }], "color": "tan" }'));
			fileService.beforeRead = async () => {
				fileService.beforeRead = undefined;
				await fileService.del(file);
			};
		};
		const failed = await service.updateWorkspace(file, { name: 'Platform' }).then(() => false, () => true);

		assert.deepStrictEqual({ failed, exists: await fileService.exists(file) }, { failed: true, exists: false });
	});

	test('removing a workspace removes it also when a refresh replaces it while its file is deleted, and when its file is gone already', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const owned = await service.createWorkspace('Owned', [vscode, chat]);
		const gone = await service.createWorkspace('Gone', [vscode, docs]);
		await fileService.del(gone.uri);
		await service.refresh();

		fileService.beforeDelete = async () => {
			fileService.beforeDelete = undefined;
			await fileService.writeFile(owned.uri, VSBuffer.fromString(JSON.stringify({ folders: [{ path: vscode.fsPath }, { path: chat.fsPath }], name: 'Renamed elsewhere' })));
			await service.refresh();
		};
		await service.removeWorkspace(owned.uri, { deleteFile: true });
		await service.removeWorkspace(gone.uri, { deleteFile: true });

		assert.deepStrictEqual({ workspaces: service.managedWorkspaces.get().map(workspace => workspace.name), ownedExists: await fileService.exists(owned.uri) }, { workspaces: [], ownedExists: false });
	});

	test('a refresh started while another one runs reads the workspace file after it, so an older read never wins', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const file = localFile('/work/platform.code-workspace');
		await fileService.writeFile(file, VSBuffer.fromString('{ "name": "Zero", "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		await service.openWorkspace(file);
		await fileService.writeFile(file, VSBuffer.fromString('{ "name": "One", "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));

		const reads: DeferredPromise<void>[] = [];
		fileService.afterRead = () => {
			const read = new DeferredPromise<void>();
			reads.push(read);
			return read.p;
		};
		const first = service.refresh();
		await timeout(0);
		await fileService.writeFile(file, VSBuffer.fromString('{ "name": "Two", "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		const second = service.refresh();
		await timeout(0);
		fileService.afterRead = undefined;
		for (const read of reads) {
			read.complete();
		}
		await Promise.all([first, second]);

		assert.deepStrictEqual(service.managedWorkspaces.get().map(workspace => workspace.name), ['Two']);
	});

	test('a workspace whose file cannot be deleted stays, and removing another workspace does not drop an update in progress', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const owned = await service.createWorkspace('Owned', [vscode, chat]);
		fileService.deleteError = new Error('busy');
		const deleteError = await service.removeWorkspace(owned.uri, { deleteFile: true }).then(() => undefined, error => String(error));
		fileService.deleteError = undefined;
		const afterFailedDelete = service.managedWorkspaces.get().map(workspace => workspace.name);

		const recent = localFile('/work/recent.code-workspace');
		await fileService.writeFile(recent, VSBuffer.fromString('{ "folders": [{ "path": "vscode" }, { "path": "vscode-docs" }] }'));
		const barrier = new DeferredPromise<void>();
		fileService.beforeStat = () => barrier.p;
		const renaming = service.updateWorkspace(recent, { name: 'Recent' });
		await timeout(0);
		await service.removeWorkspace(owned.uri);
		barrier.complete();
		await renaming;
		fileService.beforeStat = undefined;

		assert.deepStrictEqual({ deleteError, afterFailedDelete, afterRename: service.managedWorkspaces.get().map(workspace => workspace.name) }, {
			deleteError: 'Error: busy',
			afterFailedDelete: ['Owned'],
			afterRename: ['Recent'],
		});
	});

	test('without a trash, refuses to delete a user\'s workspace file and keeps its workspace, but deletes an owned file', async () => {
		const fileService = await createFileService({ trash: false });
		const { service } = await createService({ fileService });
		const owned = await service.createWorkspace('Owned', [vscode, chat]);
		const external = localFile('/work/external.code-workspace');
		await fileService.writeFile(external, VSBuffer.fromString('{ "folders": [{ "path": "/work/vscode-docs" }] }'));
		await service.openWorkspace(external);

		const refused = await refusal(service.removeWorkspace(external, { deleteFile: true }));
		await service.removeWorkspace(owned.uri, { deleteFile: true });

		assert.deepStrictEqual({
			refused,
			workspaces: service.managedWorkspaces.get().map(workspace => workspace.name),
			externalExists: await fileService.exists(external),
			ownedExists: await fileService.exists(owned.uri),
		}, { refused: 'noTrash', workspaces: ['external'], externalExists: true, ownedExists: false });
	});

	test('never deletes a folder named like a workspace file', async () => {
		const fileService = await createFileService();
		const { service } = await createService({ fileService });
		const folder = localFile('/work/notes.code-workspace');
		await fileService.writeFile(URI.joinPath(folder, 'notes.md'), VSBuffer.fromString('notes'));

		const refusedFolder = await refusal(service.removeWorkspace(folder, { deleteFile: true }));

		assert.deepStrictEqual({
			refusedFolder,
			kept: await fileService.exists(URI.joinPath(folder, 'notes.md')),
		}, { refusedFolder: 'folderNotWorkspaceFile', kept: true });
	});

	test('names an owned workspace file after the workspace, falling back for names the file system reserves', () => {
		const workspaceFile = new SessionWorkspaceFile(extUri);
		assert.deepStrictEqual(
			['Platform', 'a/b', 'CON', 'nul', 'Lpt1', '...', ''].map(name => workspaceFile.toFileName(name, true)),
			['Platform.code-workspace', 'a-b.code-workspace', 'workspace.code-workspace', 'workspace.code-workspace', 'workspace.code-workspace', 'workspace.code-workspace', 'workspace.code-workspace']);
	});

	test('the workspaces context key follows its setting from startup, without the workspaces service', () => {
		const configuration = new TestConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: true });
		const contextKeyService = disposables.add(new MockContextKeyService());
		disposables.add(new SessionWorkspacesContextKeys(contextKeyService, configuration, upcastPartial<IProductService>({ quality: 'insider' })));
		const atStartup = contextKeyService.getContextKeyValue(SessionWorkspacesEnabledContext.key);

		changeConfiguration(configuration, false);

		assert.deepStrictEqual({ atStartup, afterChange: contextKeyService.getContextKeyValue(SessionWorkspacesEnabledContext.key) }, { atStartup: true, afterChange: false });
	});

	test('workspaces follow the setting in Stable as elsewhere, and are on by default except in Stable', async () => {
		const observe = async (quality: string) => {
			const configuration = new TestConfigurationService();
			const contextKeyService = disposables.add(new MockContextKeyService());
			disposables.add(new SessionWorkspacesContextKeys(contextKeyService, configuration, upcastPartial<IProductService>({ quality })));
			const { service } = await createService({ configuration, quality });
			const state = () => ({ contextKey: contextKeyService.getContextKeyValue(SessionWorkspacesEnabledContext.key), service: service.enabled.get() });
			const steps = [state()];
			changeConfiguration(configuration, true);
			steps.push(state());
			changeConfiguration(configuration, false);
			steps.push(state());
			return steps;
		};

		assert.deepStrictEqual({ stable: await observe('stable'), insider: await observe('insider') }, {
			stable: [{ contextKey: false, service: false }, { contextKey: true, service: true }, { contextKey: false, service: false }],
			insider: [{ contextKey: true, service: true }, { contextKey: true, service: true }, { contextKey: false, service: false }],
		});
	});

	test('drops a stored workspace whose folders are not all URIs and skips former files that are not, so the catalogue can be written again', async () => {
		const storage = disposables.add(new TestStorageService());
		const file = (name: string) => localFile(`/work/${name}.code-workspace`).toJSON();
		storage.store('sessions.workspaces', JSON.stringify([
			{ uri: file('null-folder'), name: 'Null Folder', folders: [vscode.toJSON(), null] },
			{ uri: file('empty-folder'), name: 'Empty Folder', folders: [{}, chat.toJSON()] },
			{ uri: file('agents'), name: 'Agents', folders: [vscode.toJSON(), chat.toJSON()], previousUris: [null, file('before'), {}, 'before'] },
		]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { service } = await createService({ storage });
		const loaded = service.managedWorkspaces.get().map(workspace => ({ name: workspace.name, folders: workspace.folders.map(pathOf), previousUris: workspace.previousUris?.map(pathOf) }));

		const created = await refusal(service.createWorkspace('Docs', [docs]));
		const stored: { name: string; previousUris?: unknown[] }[] = JSON.parse(storage.get('sessions.workspaces', StorageScope.APPLICATION)!);

		assert.deepStrictEqual({ loaded, created, stored: stored.map(({ name, previousUris }) => ({ name, previousUris: previousUris?.length })) }, {
			loaded: [{ name: 'Agents', folders: ['/work/vscode', '/work/vscode-copilot-chat'], previousUris: ['/work/before.code-workspace'] }],
			created: undefined,
			stored: [{ name: 'Docs', previousUris: undefined }, { name: 'Agents', previousUris: 1 }],
		});
	});

	test('a workspace file is owned when it is in a folder of its own in the owned home, whatever the URI identity service ignores', async () => {
		const fileService = await createFileService();
		const files = {
			owned: joinPath(ownedHome, '1', 'Agents.code-workspace'),
			inHome: joinPath(ownedHome, 'Agents.code-workspace'),
			nested: joinPath(ownedHome, '1', '2', 'Agents.code-workspace'),
			user: localFile('/work/agents.code-workspace'),
		};
		for (const file of Object.values(files)) {
			await fileService.writeFile(file, VSBuffer.fromString('{ "folders": [{ "path": "/work/vscode" }] }'));
		}
		const owned = async (comparer: IExtUri) => {
			const { service } = await createService({ fileService, extUri: comparer });
			const result: Record<string, boolean> = {};
			for (const [key, file] of Object.entries(files)) {
				result[key] = (await service.resolveWorkspaceFile(file)).owned;
			}
			return result;
		};

		assert.deepStrictEqual({ caseSensitive: await owned(extUri), ignorePathCase: await owned(extUriIgnorePathCase) }, {
			caseSensitive: { owned: true, inHome: false, nested: false, user: false },
			ignorePathCase: { owned: true, inHome: false, nested: false, user: false },
		});
	});

	test('finds a workspace by its file before by another workspace\'s former file, and by a former file compared as the URI identity service compares files', async () => {
		const lookup = async (comparer: IExtUri) => {
			const fileService = await createFileService({ ignorePathCase: comparer === extUriIgnorePathCase });
			const { service } = await createService({ fileService, extUri: comparer });
			const agents = await service.createWorkspace('Agents', [vscode, chat]);
			const platform = await service.updateWorkspace(agents.uri, { name: 'Platform' });
			const byFormerFileOtherCase = service.getWorkspace(agents.uri.with({ path: agents.uri.path.toUpperCase() }))?.name;
			await fileService.writeFile(agents.uri, VSBuffer.fromString(JSON.stringify({ folders: [{ path: vscode.fsPath }, { path: docs.fsPath }], name: 'Agents again' })));
			await service.openWorkspace(agents.uri);
			return { byFormerFileOtherCase, byFile: service.getWorkspace(platform.uri)?.name, byFileThatWasAnothersFormerFile: service.getWorkspace(agents.uri)?.name };
		};

		assert.deepStrictEqual({ caseSensitive: await lookup(extUri), ignorePathCase: await lookup(extUriIgnorePathCase) }, {
			caseSensitive: { byFormerFileOtherCase: undefined, byFile: 'Platform', byFileThatWasAnothersFormerFile: 'Agents again' },
			ignorePathCase: { byFormerFileOtherCase: 'Platform', byFile: 'Platform', byFileThatWasAnothersFormerFile: 'Agents again' },
		});
	});

	test('a refresh takes folders reordered elsewhere, and keeps folders that differ only in case where paths ignore case', async () => {
		const fileService = await createFileService({ ignorePathCase: true });
		const { service } = await createService({ fileService, extUri: extUriIgnorePathCase });
		const workspace = await service.createWorkspace('Agents', [vscode, chat]);
		const write = (folders: readonly string[]) => fileService.writeFile(workspace.uri, VSBuffer.fromString(JSON.stringify({ name: 'Agents', folders: folders.map(path => ({ path })) })));

		await write([chat.fsPath, vscode.fsPath]);
		await service.refresh();
		const reordered = service.managedWorkspaces.get()[0];
		await write([chat.fsPath.toUpperCase(), vscode.fsPath]);
		await service.refresh();

		assert.deepStrictEqual({
			reordered: reordered.folders.map(pathOf),
			otherCase: service.managedWorkspaces.get()[0].folders.map(pathOf),
			keptObject: service.managedWorkspaces.get()[0] === reordered,
		}, {
			reordered: ['/work/vscode-copilot-chat', '/work/vscode'],
			otherCase: ['/work/vscode-copilot-chat', '/work/vscode'],
			keptObject: true,
		});
	});

	test('drops a stored workspace entry that is not one, ignores stored fields of the wrong type, and loads the other entries', async () => {
		const storage = disposables.add(new TestStorageService());
		const file = (name: string) => localFile(`/work/${name}.code-workspace`).toJSON();
		const folders = [vscode.toJSON(), chat.toJSON()];
		storage.store('sessions.workspaces', JSON.stringify([
			{ uri: file('first'), name: 'First', folders, owned: true, icon: 'rocket', color: 'charts.green', local: { icon: 'beaker' }, previousUris: [file('before')] },
			null,
			'text',
			42,
			[],
			{ name: 'No URI', folders },
			{ uri: null, name: 'Null URI', folders },
			{ uri: 'file:///work/string.code-workspace', name: 'String URI', folders },
			{ uri: file('no-name'), folders },
			{ uri: file('number-name'), name: 42, folders },
			{ uri: file('no-folders'), name: 'No Folders' },
			{ uri: file('string-folders'), name: 'String Folders', folders: 'vscode' },
			{ uri: file('lenient'), name: 'Lenient', folders, owned: 'yes', icon: 42, color: {}, local: 'local', previousUris: 'before' },
			{ uri: file('last'), name: 'Last', folders: [], owned: false },
		]), StorageScope.APPLICATION, StorageTarget.MACHINE);

		const { service } = await createService({ storage });
		const loaded = service.managedWorkspaces.get().map(workspace => ({
			uri: pathOf(workspace.uri),
			name: workspace.name,
			folders: workspace.folders.map(pathOf),
			owned: workspace.owned,
			icon: workspace.icon,
			color: workspace.color,
			previousUris: workspace.previousUris?.map(pathOf),
		}));
		// Writing the catalogue again keeps what was loaded, and only that
		service.touchWorkspace(localFile('/work/last.code-workspace'));
		const stored: { name: string; owned: boolean; icon?: string; local?: unknown }[] = JSON.parse(storage.get('sessions.workspaces', StorageScope.APPLICATION)!);

		assert.deepStrictEqual({ loaded, stored: stored.map(({ name, owned, icon, local }) => ({ name, owned, icon, local })) }, {
			loaded: [
				{ uri: '/work/first.code-workspace', name: 'First', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, icon: 'rocket', color: 'charts.green', previousUris: ['/work/before.code-workspace'] },
				{ uri: '/work/lenient.code-workspace', name: 'Lenient', folders: ['/work/vscode', '/work/vscode-copilot-chat'], owned: true, icon: undefined, color: undefined, previousUris: undefined },
				{ uri: '/work/last.code-workspace', name: 'Last', folders: [], owned: false, icon: undefined, color: undefined, previousUris: undefined },
			],
			stored: [
				{ name: 'Last', owned: false, icon: undefined, local: undefined },
				{ name: 'First', owned: true, icon: 'rocket', local: { icon: 'beaker' } },
				{ name: 'Lenient', owned: true, icon: undefined, local: undefined },
			],
		});
	});
});
