/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IIdentityProvider, IKeyboardNavigationLabelProvider, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider } from '../../../../../base/browser/ui/list/listWidget.js';
import { TreeFindMatchType, TreeFindMode } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { ITreeCompressionDelegate } from '../../../../../base/browser/ui/tree/asyncDataTree.js';
import { ICompressedTreeNode } from '../../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { ICompressibleTreeRenderer } from '../../../../../base/browser/ui/tree/objectTree.js';
import { IAsyncDataSource, ITreeFilter, ITreeNode, TreeFilterResult } from '../../../../../base/browser/ui/tree/tree.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { FuzzyScore } from '../../../../../base/common/filters.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { basename, isEqual, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IWorkbenchCompressibleAsyncDataTreeOptions, WorkbenchCompressibleAsyncDataTree } from '../../../../../platform/list/browser/listService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IWorkspaceContextService, toWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace, Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IFileMatch, IFileQuery, ISearchComplete, ISearchService } from '../../../../services/search/common/search.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { createFileStat, NullFilesConfigurationService, TestContextService, TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { IExplorerService } from '../../browser/files.js';
import { ExplorerFindProvider, FilesFilter } from '../../browser/views/explorerViewer.js';
import { ExplorerItem, ExplorerModel } from '../../common/explorerModel.js';

function find(element: ExplorerItem, id: string): ExplorerItem | undefined {
	if (element.name === id) {
		return element;
	}

	if (!element.children) {
		return undefined;
	}

	for (const child of element.children.values()) {
		const result = find(child, id);

		if (result) {
			return result;
		}
	}

	return undefined;
}

class Renderer implements ICompressibleTreeRenderer<ExplorerItem, FuzzyScore, HTMLElement> {
	readonly templateId = 'default';
	renderTemplate(container: HTMLElement): HTMLElement {
		return container;
	}
	renderElement(element: ITreeNode<ExplorerItem, FuzzyScore>, index: number, templateData: HTMLElement): void {
		templateData.textContent = element.element.name;
	}
	disposeTemplate(templateData: HTMLElement): void {
		// noop
	}
	renderCompressedElements(node: ITreeNode<ICompressedTreeNode<ExplorerItem>, FuzzyScore>, index: number, templateData: HTMLElement): void {
		const result: string[] = [];

		for (const element of node.element.elements) {
			result.push(element.name);
		}

		templateData.textContent = result.join('/');
	}
}

class IdentityProvider implements IIdentityProvider<ExplorerItem> {
	getId(element: ExplorerItem) {
		return {
			toString: () => { return element.name; }
		};
	}
}

class VirtualDelegate implements IListVirtualDelegate<ExplorerItem> {
	getHeight() { return 20; }
	getTemplateId(element: ExplorerItem): string { return 'default'; }
}

class DataSource implements IAsyncDataSource<ExplorerItem | ExplorerItem[], ExplorerItem> {
	hasChildren(element: ExplorerItem | ExplorerItem[]): boolean {
		return Array.isArray(element) || element.children.size > 0;
	}
	getChildren(element: ExplorerItem | ExplorerItem[]): Promise<ExplorerItem[]> {
		return Promise.resolve(Array.isArray(element) ? element : Array.from(element.children.values()));
	}
	getParent(element: ExplorerItem): ExplorerItem {
		return element.parent!;
	}

}

class AccessibilityProvider implements IListAccessibilityProvider<ExplorerItem> {
	getWidgetAriaLabel(): string {
		return '';
	}
	getAriaLabel(stat: ExplorerItem): string {
		return stat.name;
	}
}

class KeyboardNavigationLabelProvider implements IKeyboardNavigationLabelProvider<ExplorerItem> {
	getKeyboardNavigationLabel(stat: ExplorerItem): string {
		return stat.name;
	}
	getCompressedNodeKeyboardNavigationLabel(stats: ExplorerItem[]): string {
		return stats.map(stat => stat.name).join('/');
	}
}

class CompressionDelegate implements ITreeCompressionDelegate<ExplorerItem> {
	constructor(private dataSource: DataSource) { }
	isIncompressible(element: ExplorerItem): boolean {
		return !this.dataSource.hasChildren(element);
	}
}

class TestFilesFilter implements ITreeFilter<ExplorerItem> {
	filter(): TreeFilterResult<void> { return true; }
	isIgnored(): boolean { return false; }
	dispose() { }
}

suite('Find Provider - ExplorerView', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const fileService = new class extends TestFileService {
		override async stat(resource: URI) { return createFileStat(resource, false, false, true); }
	};
	const configService = new TestConfigurationService();

	function createStat(this: any, path: string, isFolder: boolean): ExplorerItem {
		return new ExplorerItem(URI.from({ scheme: 'file', path }), fileService, configService, NullFilesConfigurationService, undefined, isFolder);
	}

	let root: ExplorerItem;

	let instantiationService: TestInstantiationService;

	const searchMappings = new Map<string, URI[]>([
		['bb', [URI.file('/root/b/bb/bbb.txt'), URI.file('/root/a/ab/abb.txt'), URI.file('/root/b/bb/bba.txt')]],
	]);

	setup(() => {
		root = createStat.call(this, '/root', true);
		const a = createStat.call(this, '/root/a', true);
		const aa = createStat.call(this, '/root/a/aa', true);
		const ab = createStat.call(this, '/root/a/ab', true);
		const aba = createStat.call(this, '/root/a/ab/aba.txt', false);
		const abb = createStat.call(this, '/root/a/ab/abb.txt', false);
		const b = createStat.call(this, '/root/b', true);
		const ba = createStat.call(this, '/root/b/ba', true);
		const baa = createStat.call(this, '/root/b/ba/baa.txt', false);
		const bab = createStat.call(this, '/root/b/ba/bab.txt', false);
		const bb = createStat.call(this, '/root/b/bb', true);

		root.addChild(a);
		a.addChild(aa);
		a.addChild(ab);
		ab.addChild(aba);
		ab.addChild(abb);
		root.addChild(b);
		b.addChild(ba);
		ba.addChild(baa);
		ba.addChild(bab);
		b.addChild(bb);

		instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IExplorerService, {
			roots: [root],
			refresh: () => Promise.resolve(),
			findClosest: (resource: URI) => {
				return find(root, basename(resource)) ?? null;
			},
		});
		instantiationService.stub(ISearchService, {
			fileSearch(query: IFileQuery, token?: CancellationToken): Promise<ISearchComplete> {
				const filePattern = query.filePattern?.replace(/\//g, '')
					.replace(/\*/g, '')
					.replace(/\[/g, '')
					.replace(/\]/g, '')
					.replace(/[A-Z]/g, '') ?? '';
				const fileMatches: IFileMatch[] = (searchMappings.get(filePattern) ?? []).map(u => ({ resource: u }));
				return Promise.resolve({ results: fileMatches, messages: [] });
			},
			schemeHasFileSearchProvider(): boolean {
				return true;
			}
		});
	});

	async function createFindTree(workspace: Workspace, search: ISearchService['fileSearch'], files: IFileService = fileService) {
		const configuration = new TestConfigurationService({ explorer: { workspaceFolderLayout: 'nested' } });
		const context = new TestContextService(workspace);
		const identity = disposables.add(new UriIdentityService(files));
		const model = disposables.add(new ExplorerModel(context, identity, files, configuration, NullFilesConfigurationService));
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(IWorkspaceContextService, context);
		instantiationService.stub(IUriIdentityService, identity);
		instantiationService.stub(IFileService, files);
		instantiationService.stub(ISearchService, { schemeHasFileSearchProvider: () => true, fileSearch: search });
		instantiationService.stub(IExplorerService, {
			get roots() { return model.roots; },
			getWorkspaceFolder: resource => model.getWorkspaceFolder(resource),
			refresh: async () => { }, isEditable: () => false
		});
		const dataSource = new DataSource();
		const filter = disposables.add(instantiationService.createInstance(FilesFilter));
		const provider = instantiationService.createInstance(ExplorerFindProvider, filter, (): WorkbenchCompressibleAsyncDataTree<ExplorerItem | ExplorerItem[], ExplorerItem, FuzzyScore> => tree);
		const tree = disposables.add(instantiationService.createInstance(WorkbenchCompressibleAsyncDataTree<ExplorerItem | ExplorerItem[], ExplorerItem, FuzzyScore>,
			'test', document.createElement('div'), new VirtualDelegate(), new CompressionDelegate(dataSource), [new Renderer()], dataSource, {
			identityProvider: new IdentityProvider(),
			accessibilityProvider: new AccessibilityProvider(),
			keyboardNavigationLabelProvider: new KeyboardNavigationLabelProvider(),
			findProvider: provider,
			defaultFindMode: TreeFindMode.Filter,
			compressionEnabled: false
		}));
		await tree.setInput(model.roots);
		const startFilter = async (pattern: string) => {
			tree.openFind();
			const input = tree.getHTMLElement().querySelector<HTMLInputElement>('.monaco-tree-type-filter-input input')!;
			input.value = pattern;
			input.dispatchEvent(new InputEvent('input'));
			await timeout(300);
		};
		return { tree, provider, model, configuration, startFilter };
	}

	test('filtering a file named like its project preserves the project boundary across layouts', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const child = joinPath(root.resource, 'packages', 'app');
		const file = joinPath(child, 'app');
		const { model, tree, configuration, startFilter } = await createFindTree(testWorkspace(root.resource, child), async query => ({
			results: isEqual(query.folderQueries[0].folder, child) ? [{ resource: file }] : [], messages: []
		}));
		await startFilter('app');
		const project = model.findClosest(child);
		const nested = { directory: project?.isDirectory, protected: project?.isWorkspaceFolder, file: model.findClosest(file)?.isDirectory };

		await configuration.setUserConfiguration('explorer.workspaceFolderLayout', 'topLevel');
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'explorer.workspaceFolderLayout' }));
		await tree.setInput(model.roots);
		await timeout(300);
		const topLevel = model.roots.map(folder => !!folder.find(file)?.isMarkedAsFiltered());
		tree.closeFind();
		await timeout(300);
		assert.deepStrictEqual({ nested, topLevel, restored: tree.getInput() === model.roots }, {
			nested: { directory: true, protected: true, file: false }, topLevel: [false, true], restored: true
		});
	}));

	test('finds the project and its intermediate directories without matching files', async () => {
		const packages = joinPath(root.resource, 'packages');
		const child = joinPath(packages, 'frontend');
		const { model, provider, tree, configuration } = await createFindTree(testWorkspace(root.resource, child, joinPath(packages, 'api')), async query => ({
			results: isEqual(query.folderQueries[0].folder, root.resource) && query.filePattern?.endsWith('/**') && query.excludePattern?.['!packages/keep.txt']
				? [{ resource: joinPath(packages, 'keep.txt') }] : [],
			messages: []
		}));
		await configuration.setUserConfiguration('files', { exclude: { packages: true } });
		provider.startSession();
		const parents = await provider.find('pack', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Highlight }, CancellationToken.None);
		const result = await provider.find('Front', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Filter }, CancellationToken.None);
		const match = model.findClosest(child);
		const actual = { parents: parents?.matchCount, placeholder: match?.parent?.isPlaceholder, count: result?.matchCount, directory: match?.isDirectory, marked: match?.isMarkedAsFiltered() };
		await provider.endSession();
		await configuration.setUserConfiguration('explorer.workspaceFolderLayout', 'topLevel');
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'explorer.workspaceFolderLayout' }));
		await tree.setInput(model.roots);
		provider.startSession();
		await configuration.setUserConfiguration('files', { exclude: {} });
		const hidden = await provider.find('pack', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Filter }, CancellationToken.None);
		await configuration.setUserConfiguration('files', { exclude: { packages: true, '!packages/keep.txt': true } });
		const exception = await provider.find('pack', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Filter }, CancellationToken.None);
		await provider.endSession();
		assert.deepStrictEqual({ ...actual, hidden: hidden?.matchCount, exception: exception?.matchCount }, {
			parents: 1, placeholder: false, count: 1, directory: true, marked: true, hidden: 0, exception: 1
		});
	});

	test('filter and highlight use the displayed path for a case-insensitive nested workspace', async () => {
		const files = disposables.add(new class extends TestFileService {
			override hasCapability() { return false; }
		});
		const registered = URI.file('/Repo/Constructor').with({ query: 'ref=one' });
		const workspace = new Workspace('test', [URI.file('/repo').with({ query: 'ref=one' }), registered].map(toWorkspaceFolder), null, () => true);
		const { model, provider } = await createFindTree(workspace, async () => ({
			results: [{ resource: URI.file('/Repo/Constructor/site.txt') }], messages: []
		}), files);
		const repo = model.roots[0];
		const app = new ExplorerItem(joinPath(repo.resource, 'constructor'), files, configService, NullFilesConfigurationService, repo, true);
		repo.addChild(app);
		provider.startSession();
		await provider.find('site', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Highlight }, CancellationToken.None);
		const highlights = provider.highlightTree.get(app);
		const matches = await provider.find('site', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Filter }, CancellationToken.None);
		const match = app.getChild('site.txt');
		const result = { highlights, count: matches?.matchCount, path: match?.resource.toString(), marked: match?.isMarkedAsFiltered(), parents: [...repo.children.keys()] };
		await provider.endSession();
		assert.deepStrictEqual(result, { highlights: 1, count: 1, path: joinPath(app.resource, 'site.txt').toString(), marked: true, parents: ['constructor'] });
	});

	test('default Find maps native matches back to roots with dot segments and queries', async () => {
		const registered = URI.parse('file:///other/../root?ref=one');
		const { model, provider, tree, configuration } = await createFindTree(testWorkspace(registered), async () => ({
			results: [{ resource: URI.file('/root/packages/main.ts') }], messages: []
		}));
		await configuration.setUserConfiguration('explorer.workspaceFolderLayout', 'default');
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'explorer.workspaceFolderLayout' }));
		await tree.setInput(model.roots);
		provider.startSession();
		await provider.find('main', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Filter }, CancellationToken.None);
		const match = model.roots[0].getChild('packages')?.getChild('main.ts');
		assert.strictEqual(match?.resource.toString(), 'file:///root/packages/main.ts?ref%3Done');
		await provider.endSession();
	});

	test('Find keeps matches when a project is unavailable but never infers children below a file', async () => {
		const file = joinPath(root.resource, 'file.txt');
		const unavailable = joinPath(root.resource, 'file-project');
		const files = disposables.add(new TestFileService());
		files.stat = async resource => {
			if (isEqual(resource, file)) {
				return createFileStat(file);
			}
			if (isEqual(resource, unavailable)) {
				throw new Error('ENAMETOOLONG');
			}
			throw new FileOperationError('Missing project', FileOperationResult.FILE_NOT_FOUND);
		};
		const { model, provider } = await createFindTree(testWorkspace(root.resource, file.with({ path: `${file.path}/` }), joinPath(file, 'app'), unavailable), async query => {
			if (isEqual(query.folderQueries[0].folder, file)) {
				throw new Error('spawn ENOTDIR');
			}
			return { results: query.filePattern === '**/*file*' && isEqual(query.folderQueries[0].folder, root.resource) ? [{ resource: file }] : [], messages: [] };
		}, files);
		provider.startSession();
		const counts = [];
		for (const name of ['app', 'file']) {
			const result = await provider.find(name, { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Filter }, CancellationToken.None);
			counts.push(result?.matchCount);
		}
		assert.deepStrictEqual({ counts, directory: model.findClosest(file)?.isDirectory, unavailable: model.findClosest(unavailable)?.isWorkspaceFolderLink }, {
			counts: [0, 2], directory: false, unavailable: true
		});
		await provider.endSession();
	});

	for (const changeInput of [false, true]) {
		test(`disposal cancels ${changeInput ? 'a queued Find rerun after changing layout' : 'an in-flight Find query'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const pending = new DeferredPromise<void>();
			const tokens: CancellationToken[] = [];
			const { tree, provider, startFilter } = await createFindTree(testWorkspace(root.resource), async (_query, token = CancellationToken.None) => {
				tokens.push(token);
				await pending.p;
				return { results: [], messages: [] };
			});
			await startFilter('file');
			if (changeInput) {
				await tree.setInput([root]);
			}
			tree.dispose();
			await pending.complete();
			await timeout(300);
			assert.deepStrictEqual({ cancelled: tokens.map(t => t.isCancellationRequested), active: provider.isShowingFilterResults() }, {
				cancelled: [true, true], active: false
			});
		}));
	}

	test('find provider', async function () {
		const disposables = new DisposableStore();

		// Tree Stuff
		const container = document.createElement('div');

		const dataSource = new DataSource();
		const compressionDelegate = new CompressionDelegate(dataSource);
		const keyboardNavigationLabelProvider = new KeyboardNavigationLabelProvider();
		const accessibilityProvider = new AccessibilityProvider();
		const filter = instantiationService.createInstance(TestFilesFilter) as unknown as FilesFilter;

		const options: IWorkbenchCompressibleAsyncDataTreeOptions<ExplorerItem, FuzzyScore> = { identityProvider: new IdentityProvider(), keyboardNavigationLabelProvider, accessibilityProvider };
		const tree = disposables.add(instantiationService.createInstance(WorkbenchCompressibleAsyncDataTree<ExplorerItem | ExplorerItem[], ExplorerItem, FuzzyScore>, 'test', container, new VirtualDelegate(), compressionDelegate, [new Renderer()], dataSource, options));
		tree.layout(200);

		await tree.setInput(root);

		const findProvider = instantiationService.createInstance(ExplorerFindProvider, filter, () => tree);

		findProvider.startSession();

		assert.strictEqual(find(root, 'abb.txt') !== undefined, true);
		assert.strictEqual(find(root, 'bba.txt') !== undefined, false);
		assert.strictEqual(find(root, 'bbb.txt') !== undefined, false);

		assert.strictEqual(find(root, 'abb.txt')?.isMarkedAsFiltered(), false);
		assert.strictEqual(find(root, 'a')?.isMarkedAsFiltered(), false);
		assert.strictEqual(find(root, 'ab')?.isMarkedAsFiltered(), false);

		await findProvider.find('bb', { matchType: TreeFindMatchType.Contiguous, findMode: TreeFindMode.Filter }, new CancellationTokenSource().token);

		assert.strictEqual(find(root, 'abb.txt') !== undefined, true);
		assert.strictEqual(find(root, 'bba.txt') !== undefined, true);
		assert.strictEqual(find(root, 'bbb.txt') !== undefined, true);

		assert.strictEqual(find(root, 'abb.txt')?.isMarkedAsFiltered(), true);
		assert.strictEqual(find(root, 'bba.txt')?.isMarkedAsFiltered(), true);
		assert.strictEqual(find(root, 'bbb.txt')?.isMarkedAsFiltered(), true);

		assert.strictEqual(find(root, 'a')?.isMarkedAsFiltered(), true);
		assert.strictEqual(find(root, 'ab')?.isMarkedAsFiltered(), true);
		assert.strictEqual(find(root, 'b')?.isMarkedAsFiltered(), true);
		assert.strictEqual(find(root, 'bb')?.isMarkedAsFiltered(), true);

		assert.strictEqual(find(root, 'aa')?.isMarkedAsFiltered(), false);
		assert.strictEqual(find(root, 'ba')?.isMarkedAsFiltered(), false);
		assert.strictEqual(find(root, 'aba.txt')?.isMarkedAsFiltered(), false);

		await findProvider.endSession();

		assert.strictEqual(find(root, 'abb.txt') !== undefined, true);
		assert.strictEqual(find(root, 'baa.txt') !== undefined, true);
		assert.strictEqual(find(root, 'baa.txt') !== undefined, true);
		assert.strictEqual(find(root, 'bba.txt') !== undefined, false);
		assert.strictEqual(find(root, 'bbb.txt') !== undefined, false);

		assert.strictEqual(find(root, 'a')?.isMarkedAsFiltered(), false);
		assert.strictEqual(find(root, 'ab')?.isMarkedAsFiltered(), false);
		assert.strictEqual(find(root, 'b')?.isMarkedAsFiltered(), false);
		assert.strictEqual(find(root, 'bb')?.isMarkedAsFiltered(), false);

		disposables.dispose();
	});
});
