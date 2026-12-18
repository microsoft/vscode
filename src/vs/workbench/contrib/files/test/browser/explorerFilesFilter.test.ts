/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { TreeVisibility } from '../../../../../base/browser/ui/tree/tree.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IExpression } from '../../../../../base/common/glob.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileChangesEvent, FileChangeType, FileSystemProviderCapabilities, IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IWorkspaceContextService, toWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { NullFilesConfigurationService, TestContextService, TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { IExplorerService } from '../../browser/files.js';
import { FilesFilter } from '../../browser/views/explorerViewer.js';
import { ExplorerItem, ExplorerModel } from '../../common/explorerModel.js';

suite('Files - FilesFilter', () => {

	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	function createFilter(exclude: IExpression, fileService: IFileService = ds.add(new TestFileService()), excludeGitIgnore = false) {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ files: { exclude }, explorer: { excludeGitIgnore } }),
			fileService: () => fileService,
		}, ds);
		// FilesFilter can be the first consumer of the delayed URI identity service.
		const identity = new Lazy(() => ds.add(new UriIdentityService(fileService)));
		instantiationService.stub(IUriIdentityService, { get extUri() { return identity.value.extUri; } });
		instantiationService.stub(IExplorerService, {
			getEditableData: () => undefined,
			findClosest: () => null,
			findClosestRoot: () => null,
		});

		const configurationService = instantiationService.get(IConfigurationService);
		const root = new ExplorerItem(instantiationService.get(IWorkspaceContextService).getWorkspace().folders[0].uri, fileService, configurationService, NullFilesConfigurationService, undefined, true);
		const createItem = (parent: ExplorerItem, name: string, isDirectory: boolean) => new ExplorerItem(joinPath(parent.resource, name), fileService, configurationService, NullFilesConfigurationService, parent, isDirectory);
		const filter = ds.add(instantiationService.createInstance(FilesFilter));

		return { root, createItem, filter };
	}

	function createGitIgnoreFilter(exclude: IExpression) {
		const fileService = ds.add(new TestFileService());
		const { root, createItem, filter } = createFilter(exclude, fileService, true);
		const loadIgnoreFile = async (parent: ExplorerItem, contents: string) => {
			const item = createItem(parent, '.gitignore', false);
			fileService.setContent(contents);
			const loaded = Event.toPromise(filter.onDidChange);
			filter.filter(item, TreeVisibility.Visible);
			await loaded;
			return item;
		};

		return { root, createItem, filter, fileService, loadIgnoreFile };
	}

	test('matches exclude patterns and exceptions using the workspace file system casing', () => {
		const fileService = ds.add(new FileService(new NullLogService()));
		const { root, createItem, filter } = createFilter({ 'F*': true, '!FAVORITE': true }, fileService);
		const identity = ds.add(new UriIdentityService(fileService));
		const registered = joinPath(root.resource.with({ path: root.resource.path.toLowerCase() }), 'App');
		const context = new TestContextService(new Workspace('test', [root.resource, registered].map(toWorkspaceFolder), null, uri => identity.extUri.ignorePathCasing(uri)));
		const model = (layout: 'nested' | 'topLevel') => ds.add(new ExplorerModel(context, identity, fileService, new TestConfigurationService({ explorer: { workspaceFolderLayout: layout } }), NullFilesConfigurationService));
		const nested = model('nested');
		const topLevel = model('topLevel');
		const folders = ['foo', 'Folder', 'Favorite', 'other'].map(name => createItem(root, name, true));
		const visible = () => ({
			folders: folders.filter(folder => filter.filter(folder, TreeVisibility.Visible)).map(folder => folder.name),
			owner: topLevel.findClosestRoot(joinPath(registered, 'file.txt'))?.resource,
			registered: createItem(nested.roots[0], 'app', true).isWorkspaceFolder,
			duplicate: filter.filter(createItem(topLevel.roots[0], 'app', true), TreeVisibility.Visible)
		});

		const beforeRegistration = visible();
		const changes = ds.add(new Emitter<void>());
		let caseSensitive = false;
		const registration = ds.add(fileService.registerProvider(root.resource.scheme, ds.add(new class extends InMemoryFileSystemProvider {
			override readonly onDidChangeCapabilities = changes.event;
			override get capabilities() { return caseSensitive ? super.capabilities : super.capabilities & ~FileSystemProviderCapabilities.PathCaseSensitive; }
		})));
		const caseInsensitive = visible();
		caseSensitive = true;
		changes.fire();
		const afterCapabilityChange = visible();
		caseSensitive = false;
		changes.fire();
		registration.dispose();
		const sensitive = { folders: ['foo', 'other'], owner: registered, registered: false, duplicate: true };
		assert.deepStrictEqual({ beforeRegistration, caseInsensitive, afterCapabilityChange, afterRemoval: visible().folders }, {
			beforeRegistration: sensitive, afterCapabilityChange: sensitive, afterRemoval: ['foo', 'other'],
			caseInsensitive: { folders: ['Favorite', 'other'], owner: registered, registered: true, duplicate: false }
		});
	});

	test('shows exclude exceptions and the folders that lead to them without marking those folders as excluded', () => {
		const { root, createItem, filter } = createFilter({ 'node_modules': true, '*.js': true, '!node_modules/@types': true, '!gulpfile.js': true });
		const nodeModules = createItem(root, 'node_modules', true);
		const types = createItem(nodeModules, '@types', true);
		const tree = [
			nodeModules,
			types,
			createItem(types, 'index.d.ts', false),
			createItem(nodeModules, 'react', true),
			createItem(root, 'gulpfile.js', false),
			createItem(root, 'index.js', false),
		];

		const visibility = new Map<ExplorerItem, TreeVisibility>();
		const result: Record<string, { visible: boolean; isExcluded: boolean }> = {};
		for (const item of tree) {
			const visible = filter.filter(item, visibility.get(item.parent!) ?? TreeVisibility.Visible);
			visibility.set(item, visible ? TreeVisibility.Visible : TreeVisibility.Hidden);
			result[item.resource.path.substring(root.resource.path.length + 1)] = { visible, isExcluded: item.isExcluded };
		}

		assert.deepStrictEqual(result, {
			'node_modules': { visible: true, isExcluded: false },
			'node_modules/@types': { visible: true, isExcluded: false },
			'node_modules/@types/index.d.ts': { visible: true, isExcluded: false },
			'node_modules/react': { visible: false, isExcluded: true },
			'gulpfile.js': { visible: true, isExcluded: false },
			'index.js': { visible: false, isExcluded: true },
		});
	});

	test('gitignored folders that lead to an exception are not ignored', async () => {
		const { root, createItem, filter, loadIgnoreFile } = createGitIgnoreFilter({ '!build/keep.txt': true });
		await loadIgnoreFile(root, 'build/\nout/\n');

		const build = createItem(root, 'build', true);
		assert.deepStrictEqual({
			folderLeadingToException: filter.isIgnored(build.resource, root.resource, true),
			exception: filter.isIgnored(createItem(build, 'keep.txt', false).resource, root.resource, false),
			ignoredFolder: filter.isIgnored(createItem(root, 'out', true).resource, root.resource, true),
		}, {
			folderLeadingToException: false,
			exception: false,
			ignoredFolder: true,
		});
	});

	test('saving a repeatedly visited ignore file replaces its previous rules', async () => {
		const { root, createItem, filter, fileService } = createGitIgnoreFilter({});
		const ignoreFile = createItem(root, '.gitignore', false);
		const file = createItem(root, 'test.txt', false);
		fileService.setContent('test.txt');
		const loaded = Event.toPromise(filter.onDidChange);
		filter.filter(ignoreFile, TreeVisibility.Visible);
		filter.filter(ignoreFile, TreeVisibility.Visible);
		await loaded;
		const before = filter.filter(file, TreeVisibility.Visible);

		fileService.setContent('\nnode_modules');
		const updated = Event.toPromise(filter.onDidChange);
		fileService.fireFileChanges(new FileChangesEvent([{ resource: ignoreFile.resource, type: FileChangeType.UPDATED }], false));
		await updated;
		assert.deepStrictEqual([before, filter.filter(file, TreeVisibility.Visible)], [false, true]);
	});

	test('a nested ignore file inherits rules discovered later and stops inheriting deleted rules', async () => {
		const { root, createItem, filter, fileService, loadIgnoreFile } = createGitIgnoreFilter({});
		const nested = createItem(root, 'Node_Modules', true);
		const file = createItem(nested, 'test.txt', false);
		await loadIgnoreFile(nested, '');
		const rootIgnore = await loadIgnoreFile(root, 'test.txt');
		const before = filter.filter(file, TreeVisibility.Visible);
		fileService.fireFileChanges(new FileChangesEvent([{ resource: rootIgnore.resource, type: FileChangeType.DELETED }], false));
		assert.deepStrictEqual([before, filter.filter(file, TreeVisibility.Visible)], [false, true]);
	});

	test('notifies once after removing all deleted ignore rules and reconnecting surviving rules', async () => {
		const { root, createItem, filter, fileService, loadIgnoreFile } = createGitIgnoreFilter({});
		const parent = createItem(root, 'parent', true);
		const kept = createItem(parent, 'kept', true);
		const removed = createItem(parent, 'removed', true);
		const nested = createItem(removed, 'nested', true);
		await loadIgnoreFile(root, 'root.txt');
		const parentIgnore = await loadIgnoreFile(parent, 'parent.txt');
		await loadIgnoreFile(kept, 'kept.txt');
		await loadIgnoreFile(removed, 'removed.txt');
		await loadIgnoreFile(nested, 'nested.txt');

		const files = [
			createItem(kept, 'root.txt', false),
			createItem(kept, 'parent.txt', false),
			createItem(kept, 'kept.txt', false),
			createItem(nested, 'removed.txt', false),
			createItem(nested, 'nested.txt', false),
		];
		const visible = () => files.filter(file => filter.filter(file, TreeVisibility.Visible)).map(file => file.name);
		const before = visible();
		const notifications: string[][] = [];
		ds.add(filter.onDidChange(() => notifications.push(visible())));
		fileService.fireFileChanges(new FileChangesEvent([
			{ resource: removed.resource, type: FileChangeType.DELETED },
			{ resource: parentIgnore.resource, type: FileChangeType.DELETED },
		], false));

		assert.deepStrictEqual({ before, notifications }, { before: [], notifications: [['parent.txt', 'removed.txt', 'nested.txt']] });
	});
});
