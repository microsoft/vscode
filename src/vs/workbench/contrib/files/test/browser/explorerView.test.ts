/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { ITreeNode, TreeVisibility } from '../../../../../base/browser/ui/tree/tree.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { OS } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite, toResource } from '../../../../../base/test/common/utils.js';
import { ExplorerItem, ExplorerModel, LargeFolderExplorerItem, NewExplorerItem } from '../../common/explorerModel.js';
import { LexicographicOptions, SortOrder, WorkspaceFolderLayout } from '../../common/files.js';
import { ExplorerView, getContext, shouldPreserveWorkspaceNameCase } from '../../browser/views/explorerView.js';
import { listInvalidItemForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as ThemeServiceExtensions, IThemingRegistry } from '../../../../../platform/theme/common/themeService.js';
import { generateColorThemeCSS } from '../../../../services/themes/browser/colorThemeCss.js';
import { ColorThemeData } from '../../../../services/themes/common/colorThemeData.js';
import { CompressedNavigationController, ExplorerCompressionDelegate, ExplorerDataSource, ExplorerDelegate, ExplorerFindProvider, explorerRootErrorEmitter, FileDragAndDrop, FilesFilter, FilesRenderer, FileSorter, ICompressedNavigationController } from '../../browser/views/explorerViewer.js';
import { validateFileName } from '../../browser/fileActions.js';
import * as dom from '../../../../../base/browser/dom.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { provideDecorations } from '../../browser/views/explorerDecorationsProvider.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { createFileStat, NullFilesConfigurationService, TestContextService, TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { TestEnvironmentService, TestPathService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { FileOperationResult } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IWorkspaceFolderLocationService } from '../../../../../platform/workspace/common/folderLocations.js';
import { URI } from '../../../../../base/common/uri.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder, WorkbenchMode, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { isEqual, joinPath } from '../../../../../base/common/resources.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { FuzzyScore } from '../../../../../base/common/filters.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { getSelectionKeyboardEvent, WorkbenchCompressibleAsyncDataTree } from '../../../../../platform/list/browser/listService.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { isResourceEditorInput } from '../../../../common/editor.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IEditorResolverService } from '../../../../services/editor/common/editorResolverService.js';
import { IExplorerService } from '../../browser/files.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../../browser/labels.js';
import { DecorationsService } from '../../../../services/decorations/browser/decorationsService.js';
import { IDecorationData, IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { hasKey } from '../../../../../base/common/types.js';
import { testIWorkspace, testWorkspace, Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { LabelService } from '../../../../services/label/common/labelService.js';
import { IFilesConfigurationService } from '../../../../services/filesConfiguration/common/filesConfigurationService.js';
import { AgentsWorkspaceContextService } from '../../../../services/configuration/browser/agents/agentsWorkspaceContextService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import '../../browser/media/explorerviewlet.css';

class TestExplorerView extends ExplorerView {
	lastTreeInput: Promise<void> | undefined;

	renderForTesting(container: HTMLElement): void {
		this.renderBody(container);
	}

	renderHeaderForTesting(container: HTMLElement): void {
		this.renderHeader(container);
	}

	override setTreeInput(): Promise<void> {
		return this.lastTreeInput = super.setTreeInput();
	}
}

class SwitchingContextService extends TestContextService {
	state: WorkbenchState | undefined;
	switchedWorkspace: IWorkspace | undefined;
	mode = WorkbenchMode.Editor;

	constructor(readonly stateChange: Emitter<WorkbenchState>, readonly foldersChange: Emitter<IWorkspaceFoldersChangeEvent>) {
		super();
	}

	override get onDidChangeWorkbenchState(): Event<WorkbenchState> {
		return this.stateChange.event;
	}

	override get onDidChangeWorkspaceFolders(): Event<IWorkspaceFoldersChangeEvent> {
		return this.foldersChange.event;
	}

	readonly nameChange = new Emitter<void>();
	override get onDidChangeWorkspaceName(): Event<void> {
		return this.nameChange.event;
	}

	readonly modeChange = new Emitter<WorkbenchMode>();
	override readonly onDidChangeWorkbenchMode = this.modeChange.event;

	override getWorkbenchState(): WorkbenchState {
		return this.state ?? super.getWorkbenchState();
	}

	override getWorkspace(): IWorkspace {
		return this.switchedWorkspace ?? super.getWorkspace();
	}

	override getWorkbenchMode(): WorkbenchMode {
		return this.mode;
	}

	switchState(state: WorkbenchState, workspace?: IWorkspace, mode = WorkbenchMode.Editor): void {
		this.state = state;
		this.switchedWorkspace = workspace;
		this.mode = mode;
		this.stateChange.fire(state);
	}
}

suite('Files - ExplorerView', () => {

	const $ = dom.$;

	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	const fileService = new TestFileService();
	const configService = new TestConfigurationService();


	function createStat(this: any, path: string, name: string, isFolder: boolean, hasChildren: boolean, size: number, mtime: number, isSymLink = false, isUnknown = false): ExplorerItem {
		return new ExplorerItem(toResource.call(this, path), fileService, configService, NullFilesConfigurationService, undefined, isFolder, isSymLink, false, false, name, mtime, isUnknown);
	}

	suite('Workspace folder layout', () => {
		const repo = URI.file('/repo');
		const project = joinPath(repo, 'packages', 'app');
		const example = joinPath(project, 'example');
		const other = URI.file('/repo-other');

		function createExplorer(layout: WorkspaceFolderLayout = 'default', fileService = ds.add(new TestFileService())) {
			const context = new SwitchingContextService(ds.add(new Emitter<WorkbenchState>()), ds.add(new Emitter<IWorkspaceFoldersChangeEvent>()));
			context.setWorkspace(testWorkspace(example, other, project, repo));
			context.state = WorkbenchState.WORKSPACE;
			const configuration = new TestConfigurationService({ explorer: { workspaceFolderLayout: layout, fileNesting: { enabled: false } } });
			const instantiation = workbenchInstantiationService({ configurationService: () => configuration, fileService: () => fileService }, ds);
			instantiation.stub(IWorkspaceContextService, context);
			instantiation.stub(IExplorerService, {
				getEditableData: () => undefined,
				sortOrderConfiguration: { sortOrder: SortOrder.Default, lexicographicOptions: LexicographicOptions.Default, reverse: false }
			});
			const model = ds.add(new ExplorerModel(context, instantiation.get(IUriIdentityService), fileService, configuration, instantiation.get(IFilesConfigurationService)));
			const setLayout = async (layout: WorkspaceFolderLayout) => {
				await configuration.setUserConfiguration('explorer.workspaceFolderLayout', layout);
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'explorer.workspaceFolderLayout' }));
			};
			const add = (parent: ExplorerItem, name: string, directory = true) => {
				const item = new ExplorerItem(joinPath(parent.resource, name), fileService, configuration, NullFilesConfigurationService, parent, directory);
				parent.addChild(item);
				return item;
			};
			return { model, context, configuration, instantiation, setLayout, add, fileService, createFilter: () => ds.add(instantiation.createInstance(FilesFilter)) };
		}

		test('resolves through the displayed root and promotes children when a parent is removed', async () => {
			const { model, context, setLayout, add } = createExplorer();
			const roots = () => model.roots.map(root => root.resource);
			const changes: URI[][] = [roots()];
			ds.add(model.onDidChangeRoots(() => changes.push(roots())));
			await setLayout('nested');
			const app = add(add(model.roots[1], 'packages'), 'app');
			const file = add(add(app, 'example'), 'main.ts', false);
			const resolved = model.findClosest(file.resource.with({ fragment: 'L12' }));
			const removed = context.getWorkspace().folders[3];
			context.setWorkspace(testWorkspace(example, other, project));
			context.foldersChange.fire({ removed: [removed], added: [], changed: [] });
			await setLayout('topLevel');
			assert.deepStrictEqual({
				changes, found: resolved === file, displayed: resolved?.root.resource, owner: resolved?.workspaceFolder.resource,
				logical: context.getWorkspaceFolder(file.resource)?.uri
			}, {
				changes: [[example, other, project, repo], [other, repo], [other, project], [example, other, project]],
				found: true, displayed: repo, owner: example, logical: example
			});
		});

		test('a provider change retains distinct virtual roots sharing a path', async () => {
			const { model, context, fileService, setLayout, add } = createExplorer();
			const one = URI.parse('demo:/home?ref=one');
			const two = one.with({ query: 'ref=two' });
			const trailing = one.with({ path: '/home/' });
			const roots = [one, two, trailing, repo];
			context.setWorkspace(testWorkspace(...roots));
			await setLayout('default');
			fileService.fireFileSystemProviderCapabilitiesChangeEvent({ scheme: repo.scheme, provider: ds.add(new InMemoryFileSystemProvider()) });
			const displayed = model.roots.map(root => root.resource);
			const exact = roots.map(uri => model.getWorkspaceFolder(uri, 'exact')?.uri);
			const owner = model.findClosestRoot(joinPath(two, 'file'))?.resource;
			const otherRevision = model.resolveWorkspaceFolder(joinPath(one.with({ query: 'ref=three' }), 'file'));
			const child = joinPath(one, 'app');
			context.setWorkspace(testWorkspace(trailing, one, child, child.with({ path: '/home/app/' }), two));
			await setLayout('nested');
			const row = add(model.roots[0], 'app');
			const unrelated = model.findAll(one.with({ query: 'ref=three' }));
			const nested = model.roots.map(root => root.resource);
			const removal = model.getWorkspaceFolder(row.resource, 'exact')?.uri;
			await setLayout('topLevel');
			assert.deepStrictEqual({ displayed, exact, owner, otherRevision, nested, unrelated, label: row.workspaceFolderInfo?.uri, removal, topLevel: model.roots.map(root => root.resource) }, {
				displayed: roots, exact: roots, owner: two, otherRevision: null, nested: [one, two], unrelated: [], label: child, removal: child, topLevel: [one, child, two]
			});
		});

		test('a remote drive root owns its direct files and nested projects', async () => {
			const { context, model, setLayout } = createExplorer();
			const drive = URI.parse('vscode-remote://ssh-remote+test/C:/');
			const child = joinPath(drive, 'repo');
			context.setWorkspace(testWorkspace(drive, child));
			const owners = () => [child, joinPath(drive, 'file.txt')].map(uri => model.findClosestRoot(uri)?.resource.path);
			await setLayout('nested');
			const nested = owners();
			await setLayout('topLevel');
			assert.deepStrictEqual({ nested, topLevel: owners() }, { nested: ['/C:/', '/C:/'], topLevel: ['/C:/repo', '/C:/'] });
		});

		test('top level suppresses the duplicate in both the tree and file operations', async () => {
			const { model, createFilter, setLayout, add, configuration, fileService } = createExplorer();
			const filter = createFilter();
			const visible = () => {
				const root = model.roots[3];
				const packages = add(root, 'packages');
				const placeholder = new NewExplorerItem(fileService, configuration, NullFilesConfigurationService, root, true);
				root.addChild(placeholder);
				const rows = [model.roots[2], add(packages, 'app'), add(packages, 'app-other'), placeholder];
				return { visible: rows.map(item => filter.filter(item, TreeVisibility.Visible)), destinations: model.findAll(project).map(item => item.root.resource) };
			};
			const before = visible();
			await setLayout('topLevel');
			const topLevel = visible();
			const replacement = add(model.roots[3].getChild('packages')!, 'app', false);
			const sources = model.findAll(project).map(item => item === replacement);
			const promoted = model.roots[2];
			fileService.resolve = async resource => createFileStat(resource);
			await assert.rejects(async () => promoted.fetchChildren(SortOrder.Default), { fileOperationResult: FileOperationResult.FILE_NOT_DIRECTORY });
			model.roots[3].forgetChildren();
			const revealFrom = model.resolveWorkspaceFolder(project)?.resource;
			promoted.forgetChildren();
			const expandable = promoted.hasChildren(() => true);
			await setLayout('default');
			const defaults = { visible: [true, true, true, true], destinations: [project, repo] };
			assert.deepStrictEqual({ before, topLevel, sources, revealFrom, expandable, after: visible() }, {
				before: defaults, topLevel: { visible: [true, false, true, true], destinations: [project] }, sources: [true], revealFrom: repo, expandable: true, after: defaults
			});
		});

		test('renaming a folder into or out of a project invalidates its file nests and missing links', () => {
			const { model, add } = createExplorer('nested');
			const packages = add(model.roots[1], 'packages');
			const old = add(packages, 'old');
			const parent = add(old, 'a.ts', false);
			const sibling = add(old, 'a.js', false);
			parent.nestedChildren = [sibling];
			sibling.nestedParent = parent;
			old.rename({ name: 'app' });
			const restored = { project: isEqual(parent.workspaceFolder.resource, project), children: parent.nestedChildren, parent: sibling.nestedParent };
			old.ensureWorkspaceFolderChildren();
			packages.rename({ name: 'other' });
			assert.deepStrictEqual({ restored, children: [...old.children.keys()] }, {
				restored: { project: true, children: undefined, parent: undefined }, children: ['a.ts', 'a.js']
			});
		});

		test('nested folders retain excludes and ignore files when their registered casing differs', async () => {
			const { context, configuration, model, createFilter, setLayout, add, fileService } = createExplorer('default', ds.add(new class extends TestFileService {
				override hasCapability() { return false; }
			}));
			const registered = URI.parse('file:///Repo/./packages/App/');
			context.setWorkspace(new Workspace('test', [repo, registered].map(toWorkspaceFolder), null, () => true));
			await configuration.setUserConfiguration('files', { exclude: { 'local.txt': true } }, registered);
			await configuration.setUserConfiguration('explorer', { excludeGitIgnore: true }, registered);
			await setLayout('nested');
			const filter = createFilter();
			const app = add(add(model.roots[0], 'packages'), 'app');
			fileService.setContent('ignored.txt');
			const loaded = Event.toPromise(filter.onDidChange);
			filter.filter(add(app, '.gitignore', false), TreeVisibility.Visible);
			await loaded;
			const visible = ['local.txt', 'ignored.txt', 'main.txt'].filter(name => filter.filter(add(app, name, false), TreeVisibility.Visible));
			const children = app.ensureWorkspaceFolderChildren();
			await setLayout('topLevel');
			const duplicate = add(add(model.roots[0], 'packages'), 'app');
			assert.deepStrictEqual({
				visible, registered: app.workspaceFolderInfo?.uri, children, duplicate: filter.filter(duplicate, TreeVisibility.Visible)
			}, { visible: ['main.txt'], registered, children: [], duplicate: false });
		});

		test('nested projects remain reachable when ancestors omit children or reject enumeration', async () => {
			const { model, instantiation, createFilter, fileService, configuration, add } = createExplorer('nested');
			await configuration.setUserConfiguration('files', { exclude: { '**/*.zip': { when: '$(basename)' } } });
			const failure = new Error('Cannot list packages');
			let missing = true;
			fileService.resolve = async resource => {
				if (isEqual(resource, joinPath(repo, 'packages')) || (missing && isEqual(resource, project))) {
					throw failure;
				}
				const children = isEqual(resource, project) ? [{ resource: joinPath(project, 'main.ts') }] : [];
				return createFileStat(resource, false, false, true, false, children);
			};
			const filter = createFilter();
			const find = instantiation.createInstance(ExplorerFindProvider, filter, () => assert.fail('Not searching'));
			const source = instantiation.createInstance(ExplorerDataSource, filter, find);
			const [packages] = await source.getChildren(model.roots[1]);
			const [link] = await source.getChildren(packages);
			const archiveVisible = filter.filter(add(packages, 'app.zip', false), TreeVisibility.Visible);
			const newItem = new NewExplorerItem(fileService, configuration, NullFilesConfigurationService, packages, true);
			const validation = validateFileName(new TestPathService(), newItem, 'app', OS);
			const changes: string[] = [];
			ds.add(explorerRootErrorEmitter.event(item => changes.push(item.resource.toString())));
			await source.getChildren(link);
			const cachedError = provideDecorations(link);
			missing = false;
			packages.forgetChildren();
			const [app] = await source.getChildren(packages);
			const initiallyReadonly = !!app.isReadonly;
			const items = await source.getChildren(app);
			assert.deepStrictEqual({
				archiveVisible, cachedError, validation, changes, error: packages.error, project: app.resource.toString(), registered: app.isWorkspaceFolder,
				initiallyReadonly, resolvedReadonly: !!app.isReadonly,
				children: items.map(item => item.name).sort(), owner: model.findClosest(joinPath(project, 'main.ts'))?.workspaceFolder === app
			}, {
				archiveVisible: true, cachedError: undefined, validation: null, changes: [project.toString(), project.toString()], error: failure, project: project.toString(), registered: true,
				initiallyReadonly: true, resolvedReadonly: false, children: ['example', 'main.ts'], owner: true
			});
		});

		test('nested folders stay accessible through excluded ancestors and use their own exclusions', async () => {
			const { model, configuration, instantiation, createFilter, add } = createExplorer('nested');
			await configuration.setUserConfiguration('files', { exclude: { packages: true } });
			await configuration.setUserConfiguration('files', { exclude: { 'local.txt': true } }, project);
			await configuration.setUserConfiguration('explorer', {}, project);
			const filter = createFilter();
			const packages = add(model.roots[1], 'packages');
			const app = add(packages, 'app');
			const items = [packages, add(packages, 'other'), app, add(app, 'local.txt', false), add(app, 'main.ts', false)];
			const labels = ds.add(instantiation.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
			const renderer = ds.add(instantiation.createInstance(FilesRenderer, $('div'), labels, { get: () => 0, isMatch: () => false }, () => { }));
			assert.deepStrictEqual({
				visible: items.map(item => filter.filter(item, TreeVisibility.Visible)),
				label: renderer.getAriaLabel(app).get(),
				compressible: !new ExplorerCompressionDelegate().isIncompressible(app)
			}, { visible: [true, false, true, false, true], label: 'app, Workspace Folder', compressible: false });
		});
	});

	test('explorer root aria label follows the presented label while switched', () => {
		const primary = URI.file('/work/project');
		const alternate = URI.file('/work/project-alt');
		let switched = true;
		const renderer = ds.add(new FilesRenderer(
			dom.$('div'), undefined!, undefined!, () => { },
			undefined!, configService, undefined!,
			{ getFolderLocationLabel: (folder: URI) => switched && folder.toString() === alternate.toString() ? 'Alternate · feature/x' : undefined } as unknown as ILabelService,
			{ getWorkspace: () => ({ folders: [{ uri: alternate }] }) } as unknown as IWorkspaceContextService,
			undefined!));
		const root = new ExplorerItem(alternate, fileService, configService, NullFilesConfigurationService, undefined, true, false, false, false, 'project', 0, false);
		const child = new ExplorerItem(URI.file('/work/project-alt/a'), fileService, configService, NullFilesConfigurationService, root, false, false, false, false, 'a', 0, false);
		const staleRoot = new ExplorerItem(primary, fileService, configService, NullFilesConfigurationService, undefined, true, false, false, false, 'project', 0, false);
		const switchedLabels = [root, child, staleRoot].map(item => renderer.getAriaLabel(item).get());
		switched = false;
		assert.deepStrictEqual(
			[switchedLabels, renderer.getAriaLabel(root).get()],
			[['project (Alternate · feature/x)', 'a', 'project'], 'project']);
	});

	test('explorer root labels and aria labels are the plain folder names at the primary location in single and multi-root workspaces', () => {
		const folders = [URI.file('/work/project'), URI.file('/work/other')];
		const renderer = ds.add(new FilesRenderer(
			dom.$('div'), undefined!, undefined!, () => { },
			undefined!, configService, undefined!,
			{ getFolderLocationLabel: () => undefined } as unknown as ILabelService,
			{ getWorkspace: () => ({ folders: folders.map(uri => ({ uri })) }) } as unknown as IWorkspaceContextService,
			undefined!));
		const roots = folders.map((uri, index) => new ExplorerItem(uri, fileService, configService, NullFilesConfigurationService, undefined, true, false, false, false, `name${index}`, 0, false));

		assert.deepStrictEqual(roots.map(root => renderer.getAriaLabel(root).get()), ['name0', 'name1']);
	});

	test('large folder row announces both the expansion action and its warning', () => {
		const instantiationService = workbenchInstantiationService(undefined, ds);
		instantiationService.stub(IExplorerService, {});
		const labels = ds.add(instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const renderer = ds.add(instantiationService.createInstance(FilesRenderer, $('div'), labels, { get: () => 0, isMatch: () => false }, () => { }));
		const folder = new ExplorerItem(URI.file('/project'), fileService, configService, NullFilesConfigurationService, undefined, true);
		const warning = new LargeFolderExplorerItem(fileService, configService, NullFilesConfigurationService, folder);

		assert.strictEqual(renderer.getAriaLabel(warning).get(), `${warning.name}. ${warning.warning}`);
	});

	test('decoration changes update existing file rows and compact folder active descendants', async () => {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ explorer: { decorations: { badges: true, colors: true } } })
		}, ds);
		instantiationService.stub(IExplorerService, { isEditable: () => false, getEditableData: () => undefined, isCut: () => false });
		const decorations = ds.add(instantiationService.createInstance(DecorationsService));
		instantiationService.stub(IDecorationsService, decorations);
		const changes = ds.add(new Emitter<readonly URI[]>());
		const root = new ExplorerItem(URI.file('/project'), fileService, configService, NullFilesConfigurationService, undefined, true);
		const src = new ExplorerItem(joinPath(root.resource, 'src'), fileService, configService, NullFilesConfigurationService, root, true);
		const lib = new ExplorerItem(joinPath(src.resource, 'lib'), fileService, configService, NullFilesConfigurationService, src, true);
		const file = new ExplorerItem(joinPath(lib.resource, 'app.ts'), fileService, configService, NullFilesConfigurationService, lib);
		root.addChild(src);
		src.addChild(lib);
		lib.addChild(file);
		let decoration: IDecorationData | undefined;
		ds.add(decorations.registerDecorationsProvider({
			label: 'Test',
			onDidChange: changes.event,
			provideDecorations: uri => isEqual(uri, file.resource) ? decoration : undefined,
		}));

		const container = dom.append(document.body, $('div'));
		ds.add(toDisposable(() => container.remove()));
		const labels = ds.add(instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const renderer = ds.add(instantiationService.createInstance(FilesRenderer, container, labels, { get: () => 0, isMatch: () => false }, () => { }));
		const tree = ds.add(instantiationService.createInstance(WorkbenchCompressibleAsyncDataTree<ExplorerItem, ExplorerItem, FuzzyScore>,
			'ExplorerAriaTest', container, new ExplorerDelegate(), new ExplorerCompressionDelegate(), [renderer],
			{ hasChildren: item => item.isDirectory, getChildren: item => item.children.values() },
			{ compressionEnabled: true, collapseByDefault: () => false, accessibilityProvider: renderer }));
		tree.layout(300, 400);
		await tree.setInput(root);

		const rows = [...container.querySelectorAll('.monaco-list-row')];
		const snapshot = () => [...rows, ...renderer.getCompressedNavigationController(lib)![0].labels].map(element => element.getAttribute('aria-label'));
		const update = async (data: IDecorationData | undefined) => {
			const rendered = Event.toPromise(labels.onDidChangeDecorations);
			decoration = data;
			changes.fire([file.resource]);
			await rendered;
		};
		const plain = ['lib', 'app.ts', 'src', 'lib, compact, src'];
		const initial = snapshot();
		await update({ ariaLabel: '1 error', bubble: true, bubbleAriaLabel: 'contains errors' });
		const withError = snapshot();
		await update({ ariaLabel: '2 warnings', bubble: true, bubbleAriaLabel: 'contains warnings' });
		const withWarnings = snapshot();
		tree.collapse(lib);
		await update(undefined);
		const collapsed = rows[0].getAttribute('aria-label');
		await tree.expand(lib);
		const reopened = [...container.querySelectorAll('.monaco-list-row')].map(row => row.getAttribute('aria-label'));
		assert.deepStrictEqual([initial, withError, withWarnings, collapsed, reopened], [
			plain,
			['lib, contains errors', 'app.ts, 1 error', 'src, contains errors', 'lib, compact, src, contains errors'],
			['lib, contains warnings', 'app.ts, 2 warnings', 'src, contains warnings', 'lib, compact, src, contains warnings'],
			'lib',
			['lib', 'app.ts'],
		]);
	});

	test('renaming keeps masked and legacy file icons and a full-width input', async () => {
		const instantiationService = workbenchInstantiationService(undefined, ds);
		instantiationService.stub(IExplorerService, {
			getEditableData: () => ({ validationMessage: () => null, onFinish: async () => { } }),
		});
		const labels = ds.add(instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const container = dom.append(document.body, $('.show-file-icons.explorer-folders-view'));
		ds.add(toDisposable(() => container.remove()));
		container.style.width = '300px';
		const stylesheet = dom.append(container, $('style'));
		stylesheet.textContent = '.show-file-icons .monaco-file-icon { --file-icon-display: inline-block; }';
		const renderer = ds.add(instantiationService.createInstance(FilesRenderer, container, labels, undefined!, () => { }));
		const templateDisposables = ds.add(new DisposableStore());
		const template = {
			templateDisposables,
			elementDisposables: templateDisposables.add(new DisposableStore()),
			label: templateDisposables.add(labels.create(container)),
			container,
			contribs: [],
		};
		const parent = new ExplorerItem(URI.file('/project'), fileService, configService, NullFilesConfigurationService, undefined, true);
		const stat = new ExplorerItem(URI.file('/project/file.csv'), fileService, configService, NullFilesConfigurationService, parent, false, false, false, false, 'file.csv');
		const node = new class extends mock<ITreeNode<ExplorerItem, FuzzyScore>>() { override readonly element = stat; };
		renderer.renderElement(node, 0, template);
		const edited = container.querySelector<HTMLElement>('.explorer-item-edited')!;
		const icon = edited.querySelector<HTMLElement>('.monaco-file-icon')!;
		const label = edited.querySelector<HTMLElement>('.monaco-icon-label-container')!;
		const input = edited.querySelector<HTMLInputElement>('input')!;
		const snapshot = () => ({
			icon: mainWindow.getComputedStyle(icon).display,
			legacyIcon: mainWindow.getComputedStyle(edited, '::before').content,
			label: mainWindow.getComputedStyle(label).display,
			inputWidth: input.getBoundingClientRect().width > 250,
			extension: edited.classList.contains('svg-ext-file-icon'),
		});
		const before = snapshot();
		input.value = 'file.svg';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		const after = snapshot();
		stylesheet.textContent = '.show-file-icons .file-icon::before { content: "x"; }';
		const legacy = snapshot();
		stylesheet.textContent = '.show-file-icons .monaco-file-icon { --file-icon-display: inline-block; }';
		const restored = snapshot();
		assert.deepStrictEqual([before, after, legacy, restored], [
			{ icon: 'block', legacyIcon: 'none', label: 'none', inputWidth: true, extension: false },
			{ icon: 'block', legacyIcon: 'none', label: 'none', inputWidth: true, extension: true },
			{ icon: 'none', legacyIcon: '"x"', label: 'none', inputWidth: true, extension: true },
			{ icon: 'block', legacyIcon: 'none', label: 'none', inputWidth: true, extension: true },
		]);
		templateDisposables.dispose();
		await timeout(0);
	});

	test('getContext', async function () {
		const d = new Date().getTime();
		const s1 = createStat.call(this, '/', '/', true, false, 8096, d);
		const s2 = createStat.call(this, '/path', 'path', true, false, 8096, d);
		const s3 = createStat.call(this, '/path/to', 'to', true, false, 8096, d);
		const s4 = createStat.call(this, '/path/to/stat', 'stat', false, false, 8096, d);
		const noNavigationController = { getCompressedNavigationController: (stat: ExplorerItem) => undefined };

		assert.deepStrictEqual(getContext([s1], [s2, s3, s4], true, noNavigationController), [s2, s3, s4]);
		assert.deepStrictEqual(getContext([s1], [s1, s3, s4], true, noNavigationController), [s1, s3, s4]);
		assert.deepStrictEqual(getContext([s1], [s3, s1, s4], false, noNavigationController), [s1]);
		assert.deepStrictEqual(getContext([], [s3, s1, s4], false, noNavigationController), []);
		assert.deepStrictEqual(getContext([], [s3, s1, s4], true, noNavigationController), [s3, s1, s4]);
	});

	suite('Explorer tree', () => {
		let configuration: TestConfigurationService;
		let editorService: IEditorService;
		let view: TestExplorerView;
		let tree: WorkbenchCompressibleAsyncDataTree<ExplorerItem | ExplorerItem[], ExplorerItem, FuzzyScore>;
		let menu: IContextMenuMenuDelegate | undefined;
		let menuShown: Emitter<void>;
		let root: ExplorerItem;
		let folder: ExplorerItem;
		let first: ExplorerItem;
		let second: ExplorerItem;
		let target: ExplorerItem;
		let opened: ExplorerItem[];
		let controllers: Map<ExplorerItem, ICompressedNavigationController[]>;
		let refreshGate: DeferredPromise<void> | undefined;
		let contextService: SwitchingContextService;
		let uriIdentityService: IUriIdentityService;

		setup(async () => {
			const createItem = (path: string, isDirectory = false) => new ExplorerItem(URI.file(path), fileService, configService, NullFilesConfigurationService, undefined, isDirectory);
			root = createItem('/workspace', true);
			folder = createItem('/workspace/folder', true);
			first = createItem('/workspace/folder/first.txt');
			second = createItem('/workspace/folder/second.txt');
			target = createItem('/workspace/target.txt');
			root.addChild(folder);
			root.addChild(target);
			folder.addChild(first);
			folder.addChild(second);
			menu = undefined;
			menuShown = ds.add(new Emitter<void>());
			opened = [];
			controllers = new Map();
			refreshGate = undefined;

			configuration = new TestConfigurationService({ explorer: { autoReveal: false, compactFolders: false } });
			const instantiationService = workbenchInstantiationService({
				configurationService: () => configuration,
			}, ds);
			editorService = instantiationService.get(IEditorService);
			instantiationService.stub(IViewDescriptorService, {
				onDidChangeLocation: Event.None,
				getViewLocationById: () => ViewContainerLocation.Sidebar,
				getViewDescriptorById: () => null,
				getViewContainerByViewId: () => new class extends mock<ViewContainer>() { override id = 'testExplorerContainer'; },
				getViewContainerModel: () => new class extends mock<IViewContainerModel>() { override onDidChangeContainerInfo = Event.None; },
				getDefaultContainerById: () => null,
			});
			instantiationService.stub(IExplorerService, {
				roots: [root],
				registerView: () => { },
				findClosest: () => root,
				findClosestRoot: () => root,
				isEditable: () => false,
				getEditable: () => undefined,
			});
			instantiationService.stub(IClipboardService, new TestClipboardService());
			instantiationService.stub(IWorkspaceFolderLocationService, new class extends mock<IWorkspaceFolderLocationService>() { override readonly onDidChangeLocation = Event.None; });
			instantiationService.stub(IContextMenuService, {
				showContextMenu: delegate => {
					assert.ok(hasKey(delegate, { menuActionOptions: true }));
					menu = delegate;
					menuShown.fire();
				},
			});
			instantiationService.stub(IEditorResolverService, {
				getEditors: () => [],
			});
			instantiationService.stub(IOpenerService, {});
			contextService = new SwitchingContextService(ds.add(new Emitter<WorkbenchState>()), ds.add(new Emitter<IWorkspaceFoldersChangeEvent>()));
			instantiationService.stub(IWorkspaceContextService, contextService);
			uriIdentityService = instantiationService.get(IUriIdentityService);
			instantiationService.stub(ILabelService, ds.add(instantiationService.createInstance(LabelService)));

			view = ds.add(instantiationService.createInstance(TestExplorerView, {
				id: 'testExplorerContextMenu',
				title: 'Explorer',
				delegate: { willOpenElement: () => { }, didOpenElement: () => { } },
			}));

			const container = dom.append(document.body, $('.explorer-context-menu-test'));
			ds.add(toDisposable(() => container.remove()));
			tree = ds.add(instantiationService.createInstance(WorkbenchCompressibleAsyncDataTree<ExplorerItem | ExplorerItem[], ExplorerItem, FuzzyScore>,
				'ExplorerContextMenuTest', container,
				{ getHeight: () => 20, getTemplateId: () => 'test' },
				{ isIncompressible: item => !item.isDirectory },
				[{
					templateId: 'test',
					renderTemplate: container => container,
					renderElement: (node, _index, container) => {
						container.textContent = node.element.name;
						container.dataset.resource = node.element.resource.toString();
					},
					renderCompressedElements: (node, _index, container) => {
						container.textContent = node.element.elements.map(item => item.name).join('/');
						container.dataset.resource = node.element.elements.at(-1)!.resource.toString();
					},
					disposeTemplate: () => { },
				}],
				{
					hasChildren: item => Array.isArray(item) || item.children.size > 0,
					getChildren: async item => {
						await refreshGate?.p;
						return Array.isArray(item) ? item : [...item.children.values()];
					},
				},
				{
					compressionEnabled: false,
					collapseByDefault: () => false,
					accessibilityProvider: { getAriaLabel: item => item.name, getWidgetAriaLabel: () => 'Explorer' },
					identityProvider: { getId: item => item.resource.toString() },
				}));
			tree.layout(300, 400);
			await tree.setInput(root);
			await tree.expand(folder);
			ds.add(tree.onDidOpen(e => {
				if (e.element) {
					opened.push(e.element);
				}
			}));

			instantiationService.stubInstance(WorkbenchCompressibleAsyncDataTree<ExplorerItem | ExplorerItem[], ExplorerItem, FuzzyScore>, tree);
			instantiationService.stubInstance(ResourceLabels, { dispose: () => { } });
			instantiationService.stubInstance(FilesFilter, { onDidChange: Event.None, dispose: () => { } });
			instantiationService.stubInstance(ExplorerFindProvider, { isShowingFilterResults: () => false });
			instantiationService.stubInstance(ExplorerDataSource, {});
			instantiationService.stubInstance(FileSorter, {});
			instantiationService.stubInstance(FileDragAndDrop, {});
			instantiationService.stubInstance(FilesRenderer, {
				getCompressedNavigationController: item => controllers.get(item),
				dispose: () => { },
			});
			view.renderForTesting(container);
		});

		test('keeps focus visible without a selection fill after deselecting a focused row', () => {
			const list = tree.getHTMLElement();
			const container = list.parentElement!;
			container.classList.add('monaco-workbench');
			container.style.color = '#222222';
			container.querySelector('.explorer-folders-view')!.appendChild(list);
			// The hidden test window never matches :focus, so mirror the loaded production stylesheets with it mapped to a class.
			const emulateFocus = (css: string) => css.replace(/:focus(?![-\w])/g, '.explorer-test-focus');
			const productionSheets = [...mainWindow.document.styleSheets].filter(sheet => {
				try {
					return !sheet.disabled && !!sheet.cssRules;
				} catch {
					return false;
				}
			});
			const flatten = (sheet: CSSStyleSheet): string => [...sheet.cssRules].map(rule => rule instanceof CSSImportRule ? (rule.styleSheet ? flatten(rule.styleSheet) : '') : rule.cssText).join('\n');
			const production = document.head.appendChild($('style'));
			production.textContent = emulateFocus(productionSheets.map(flatten).join('\n'));
			productionSheets.forEach(sheet => sheet.disabled = true);
			const style = document.head.appendChild($('style'));
			ds.add(toDisposable(() => {
				style.remove();
				production.remove();
				productionSheets.forEach(sheet => sheet.disabled = false);
			}));
			const registry = Registry.as<IThemingRegistry>(ThemeServiceExtensions.ThemingContribution);
			const applyTheme = (colors: { focusBackground: string; focusOutline: string; sideBarBackground?: string }) => {
				const theme = ColorThemeData.createUnloadedTheme('vs', {
					'list.activeSelectionBackground': '#555555',
					'list.activeSelectionForeground': '#ffffff',
					'list.focusBackground': colors.focusBackground,
					'list.focusForeground': '#ffffff',
					'list.focusOutline': colors.focusOutline,
					'list.highlightForeground': '#0066bf',
					'list.focusHighlightForeground': '#aaddff',
					'list.inactiveSelectionIconForeground': '#ffffff',
					'sideBar.background': colors.sideBarBackground ?? '#f3f3f3',
					'panel.background': '#ffffff',
				});
				style.textContent = emulateFocus(generateColorThemeCSS(theme, '.explorer-context-menu-test', registry.getThemingParticipants(), TestEnvironmentService).code);
			};
			tree.setFocus([target]);
			tree.setSelection([target]);
			tree.domFocus();
			list.classList.add('explorer-test-focus');
			const row = list.querySelector<HTMLElement>('.monaco-list-row.focused')!;
			const highlight = row.appendChild($('span.monaco-highlighted-label')).appendChild($('span.highlight', undefined, 'tar'));
			const twistie = row.appendChild($('span.monaco-tl-twistie.codicon'));
			const read = () => {
				const { backgroundColor, color, outlineColor, outlineStyle, outlineWidth } = mainWindow.getComputedStyle(row);
				return { backgroundColor, color, outline: `${outlineColor} ${outlineStyle} ${outlineWidth}`, highlight: mainWindow.getComputedStyle(highlight).color, twistie: mainWindow.getComputedStyle(twistie).color };
			};

			applyTheme({ focusBackground: '#555555', focusOutline: '#007acc' });
			const selected = read();
			tree.setSelection([]);
			const deselected = read();
			applyTheme({ focusBackground: '#333333', focusOutline: '#007acc' });
			const distinctFocusFill = read();
			applyTheme({ focusBackground: '#555555', focusOutline: '#ffffff', sideBarBackground: '#ffffff' });
			const invisibleOutline = read();

			assert.deepStrictEqual({ selected, deselected, distinctFocusFill, invisibleOutline }, {
				selected: { backgroundColor: 'rgb(85, 85, 85)', color: 'rgb(255, 255, 255)', outline: 'rgb(0, 122, 204) solid 1px', highlight: 'rgb(170, 221, 255)', twistie: 'rgb(255, 255, 255)' },
				deselected: { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(34, 34, 34)', outline: 'rgb(0, 122, 204) solid 1px', highlight: 'rgb(0, 102, 191)', twistie: 'rgb(34, 34, 34)' },
				distinctFocusFill: { backgroundColor: 'rgb(51, 51, 51)', color: 'rgb(255, 255, 255)', outline: 'rgb(0, 122, 204) solid 1px', highlight: 'rgb(170, 221, 255)', twistie: 'rgb(255, 255, 255)' },
				invisibleOutline: { backgroundColor: 'rgb(85, 85, 85)', color: 'rgb(255, 255, 255)', outline: 'rgb(255, 255, 255) solid 1px', highlight: 'rgb(170, 221, 255)', twistie: 'rgb(255, 255, 255)' },
			});
		});

		test('shows the roots or the single folder when only the workbench state changes, as when a window shows another workspace of the same folder', async () => {
			view.setVisible(true);
			contextService.state = WorkbenchState.FOLDER;
			await view.setTreeInput();
			const inputs = () => {
				const input = tree.getInput();
				return Array.isArray(input) ? input.map(item => item.resource.path) : input?.resource.path;
			};
			const folderWindow = inputs();
			contextService.switchState(WorkbenchState.WORKSPACE);
			await view.lastTreeInput;
			const inMode = inputs();
			contextService.switchState(WorkbenchState.FOLDER);
			await view.lastTreeInput;
			assert.deepStrictEqual({ folderWindow, inMode, afterLeaving: inputs() }, { folderWindow: '/workspace', inMode: ['/workspace'], afterLeaving: '/workspace' });
		});

		test('shows the folder name in the header after leaving the mode with the same folder, also when only the workbench state changes', () => {
			const header = dom.append(document.body, $('.explorer-header-test'));
			ds.add(toDisposable(() => header.remove()));
			const folderWorkspace = new Workspace('folder', [toWorkspaceFolder(URI.file('/workspace'))]);
			const agentsWorkspace = new Workspace('agents', [toWorkspaceFolder(URI.file('/workspace'))], URI.file('/agents/agents.code-workspace'));
			contextService.switchState(WorkbenchState.FOLDER, folderWorkspace);
			view.renderHeaderForTesting(header);
			const title = () => header.querySelector('.title')?.textContent;
			const folderWindow = title();
			contextService.switchState(WorkbenchState.WORKSPACE, agentsWorkspace);
			const inMode = title();
			contextService.switchState(WorkbenchState.FOLDER, folderWorkspace);
			assert.deepStrictEqual({ folderWindow, inMode, afterLeaving: title() }, { folderWindow: 'workspace', inMode: 'agents (Workspace)', afterLeaving: 'workspace' });
		});

		test('in the Agents window, names the header by the single folder\'s mounted name, also after it changes as sessions load', async () => {
			const header = dom.append(document.body, $('.explorer-header-test'));
			ds.add(toDisposable(() => header.remove()));
			const headerLabels = () => ({ name: view.name, title: header.querySelector('.title')?.textContent, ariaLabel: header.querySelector('.title')?.getAttribute('aria-label') });
			// The folders are mounted in the Agents workspace with their session folders' names: a worktree with its
			// repository's name, a plain folder with its directory's name
			const mount = async (uri: URI, name: string) => {
				const agentsWorkspace = ds.add(new AgentsWorkspaceContextService({ id: 'agents', configPath: TestEnvironmentService.agentSessionsWorkspace }, uriIdentityService));
				ds.add(agentsWorkspace.onDidChangeWorkspaceFolders(e => contextService.foldersChange.fire(e)));
				await agentsWorkspace.addFolders([{ uri, name }]);
				contextService.switchState(WorkbenchState.WORKSPACE, agentsWorkspace.getWorkspace(), WorkbenchMode.Agents);
				return agentsWorkspace;
			};
			const worktree = URI.file('/work/agent-host-protocol.worktrees/isolate-the-workspace');
			const agentsWorkspace = await mount(worktree, 'isolate-the-workspace');
			view.renderHeaderForTesting(header);
			const beforeSessionsLoad = headerLabels();
			// Like the sessions folder management when the folder's session loads: the folder is mounted again with a new name
			await agentsWorkspace.updateFolders(0, 1, [{ uri: worktree, name: 'agent-host-protocol' }]);
			const afterSessionsLoad = headerLabels();
			// The project of /work/vscode2 is called vscode
			await mount(URI.file('/work/vscode2'), 'vscode2');
			const plainFolder = headerLabels();

			assert.deepStrictEqual({ beforeSessionsLoad, afterSessionsLoad, plainFolder }, {
				beforeSessionsLoad: { name: 'isolate-the-workspace', title: 'isolate-the-workspace', ariaLabel: 'Explorer Section: isolate-the-workspace' },
				afterSessionsLoad: { name: 'agent-host-protocol', title: 'agent-host-protocol', ariaLabel: 'Explorer Section: agent-host-protocol' },
				plainFolder: { name: 'vscode2', title: 'vscode2', ariaLabel: 'Explorer Section: vscode2' },
			});
		});

		test('names the header with 2 or more folders by the workspace file their session was created in, in the Agents window', async () => {
			const header = dom.append(document.body, $('.explorer-header-test'));
			ds.add(toDisposable(() => header.remove()));
			view.renderHeaderForTesting(header);
			const headerLabels = () => ({ name: view.name, title: header.querySelector('.title')?.textContent, ariaLabel: header.querySelector('.title')?.getAttribute('aria-label') });
			const labels = async () => {
				const agentsWorkspace = ds.add(new AgentsWorkspaceContextService({ id: 'agents', configPath: TestEnvironmentService.agentSessionsWorkspace }, uriIdentityService));
				ds.add(agentsWorkspace.onDidChangeWorkspaceName(() => contextService.nameChange.fire()));
				await agentsWorkspace.addFolders([{ uri: URI.file('/work/vscode'), name: 'vscode' }, { uri: URI.file('/work/agent-host-protocol'), name: 'agent-host-protocol' }]);
				contextService.switchState(WorkbenchState.WORKSPACE, agentsWorkspace.getWorkspace(), WorkbenchMode.Agents);
				const unnamed = headerLabels();
				// Like the sessions folder management when it mounts a session created in a workspace file
				agentsWorkspace.setWorkspaceName('VS Code Agent Host');
				const named = headerLabels();
				agentsWorkspace.setWorkspaceName(undefined);
				return { unnamed, named, unnamedAgain: headerLabels() };
			};

			assert.deepStrictEqual(await labels(), {
				unnamed: { name: 'Agents Window', title: 'Agents Window', ariaLabel: 'Explorer Section: Agents Window' },
				named: { name: 'VS Code Agent Host', title: 'VS Code Agent Host', ariaLabel: 'Explorer Section: VS Code Agent Host' },
				unnamedAgain: { name: 'Agents Window', title: 'Agents Window', ariaLabel: 'Explorer Section: Agents Window' },
			});
		});

		test('waits for a newly queued tree refresh before selecting a folder', async () => {
			view.setVisible(true);
			await view.setTreeInput();
			tree.setFocus([target]);
			tree.setSelection([target]);
			refreshGate = new DeferredPromise<void>();
			const refresh = view.setTreeInput();
			let selected = false;
			const selection = view.selectResource(folder.resource, 'force').then(() => { selected = true; });
			await timeout(0);
			const selectedBeforeRefresh = selected;
			await refreshGate.complete();
			await Promise.all([refresh, selection]);
			assert.deepStrictEqual({
				selectedBeforeRefresh,
				focus: tree.getFocus().map(item => item.resource),
				selection: tree.getSelection().map(item => item.resource),
			}, {
				selectedBeforeRefresh: false,
				focus: [folder.resource],
				selection: [folder.resource],
			});
		});

		test('preserves folder selection after reopening a hidden Explorer', async () => {
			view.setVisible(true);
			await view.setTreeInput();
			tree.setFocus([target]);
			tree.setSelection([target]);
			view.setVisible(false);
			refreshGate = new DeferredPromise<void>();
			view.setVisible(true);
			let selected = false;
			const selection = view.selectResource(folder.resource, 'force').then(() => { selected = true; });
			await timeout(0);
			const selectedBeforeRefresh = selected;
			await refreshGate.complete();
			await selection;
			assert.deepStrictEqual({
				selectedBeforeRefresh,
				focus: tree.getFocus().map(item => item.resource),
				selection: tree.getSelection().map(item => item.resource),
			}, {
				selectedBeforeRefresh: false,
				focus: [folder.resource],
				selection: [folder.resource],
			});
		});

		function getTreeTarget(item: ExplorerItem | null): HTMLElement {
			if (!item) {
				return tree.getHTMLElement();
			}

			const element = Array.from(tree.getHTMLElement().querySelectorAll<HTMLElement>('[data-resource]')).find(element => element.dataset.resource === item.resource.toString());
			assert.ok(element);
			return element;
		}

		test('only plain single-clicks opt into editor focus without pinning previews', async () => {
			const openEditor = spy(editorService, 'openEditor');
			ds.add(toDisposable(() => openEditor.restore()));
			const click = (item: ExplorerItem, options: MouseEventInit = {}) => getTreeTarget(item).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, ...options }));

			click(first);
			await configuration.setUserConfiguration('explorer.focusEditorOnSingleClick', true);
			click(second);
			tree.setSelection([first], getSelectionKeyboardEvent());
			getTreeTarget(first).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
			click(second, { altKey: true });
			getTreeTarget(first).dispatchEvent(new MouseEvent('auxclick', { bubbles: true, detail: 1, button: 1 }));
			click(second, { shiftKey: true });

			assert.deepStrictEqual(openEditor.args.map(([input, group]) => {
				assert.ok(isResourceEditorInput(input));
				return { preserveFocus: input.options?.preserveFocus, pinned: input.options?.pinned, group };
			}), [
				{ preserveFocus: true, pinned: false, group: ACTIVE_GROUP },
				{ preserveFocus: false, pinned: false, group: ACTIVE_GROUP },
				{ preserveFocus: true, pinned: false, group: ACTIVE_GROUP },
				{ preserveFocus: false, pinned: true, group: ACTIVE_GROUP },
				{ preserveFocus: true, pinned: false, group: SIDE_GROUP },
				{ preserveFocus: true, pinned: true, group: ACTIVE_GROUP }
			]);
		});

		async function showContextMenu(item: ExplorerItem | null, browserEvent: UIEvent = new MouseEvent('contextmenu', { button: 2, bubbles: true })): Promise<void> {
			tree.setFocus(item ? [item] : []);
			const shown = Event.toPromise(menuShown.event);
			getTreeTarget(item).dispatchEvent(browserEvent);
			await shown;
		}

		async function showKeyboardContextMenu(item: ExplorerItem): Promise<void> {
			const event = new KeyboardEvent('keyup', { key: 'F10', shiftKey: true, bubbles: true });
			// StandardKeyboardEvent reads the legacy keyCode, which some browsers ignore in KeyboardEventInit.
			Object.defineProperty(event, 'keyCode', { get: () => 121 });
			await showContextMenu(item, event);
		}

		function assertContext(expected: ExplorerItem[], clicked: ExplorerItem): void {
			assert.deepStrictEqual({
				selection: tree.getSelection().map(item => item.resource),
				commandTargets: view.getContext(true).map(item => item.resource),
				menuTarget: menu?.menuActionOptions?.arg,
				menuSelection: menu?.getActionsContext?.(),
				opened: opened.map(item => item.resource),
			}, {
				selection: expected.map(item => item.resource),
				commandTargets: expected.map(item => item.resource),
				menuTarget: clicked.resource,
				menuSelection: expected.map(item => item.resource),
				opened: [],
			});
		}

		test('passes the registered project URI to folder settings from an in-place row', async () => {
			const registered = URI.parse('file:///workspace/./folder/');
			contextService.setWorkspace(testWorkspace(root.resource, registered));
			const config = new TestConfigurationService({ explorer: { workspaceFolderLayout: 'nested' } });
			const model = ds.add(new ExplorerModel(contextService, uriIdentityService, fileService, config, NullFilesConfigurationService));
			const [project] = model.roots[0].ensureWorkspaceFolderChildren();
			await tree.setInput(model.roots[0]);
			await showContextMenu(project);
			assert.deepStrictEqual({ target: menu?.menuActionOptions?.arg, selection: menu?.getActionsContext?.() }, {
				target: registered, selection: [registered]
			});
		});

		for (const selectionSize of [0, 1, 2]) {
			test(`selects an unselected item with ${selectionSize} previously selected items`, async () => {
				tree.setSelection([first, second].slice(0, selectionSize));

				await showContextMenu(target);

				assertContext([target], target);
			});
		}

		for (const selectionSize of [1, 2]) {
			test(`preserves ${selectionSize} selected items when the target belongs to the selection`, async () => {
				const selection = [first, second].slice(0, selectionSize);
				tree.setSelection(selection);

				await showContextMenu(first);

				assertContext(selection, first);
			});
		}

		test('replaces a selection hidden in a collapsed folder', async () => {
			tree.setSelection([first, second]);
			tree.collapse(folder);
			assert.deepStrictEqual(tree.getSelection(), [first, second]);

			await showContextMenu(target);

			assertContext([target], target);
		});

		test('keeps the compressed-folder navigation target when replacing the selection', async () => {
			const parent = new ExplorerItem(URI.file('/workspace/compact'), fileService, configService, NullFilesConfigurationService, root, true);
			const child = new ExplorerItem(URI.file('/workspace/compact/child'), fileService, configService, NullFilesConfigurationService, parent, true);
			root.addChild(parent);
			parent.addChild(child);
			tree.updateOptions({ compressionEnabled: true });
			await tree.updateChildren(root);
			const controller = new class extends mock<ICompressedNavigationController>() {
				override readonly current = parent;
				override readonly items = [parent, child];
				override readonly index = 0;
				override readonly count = 2;
			};
			controllers.set(parent, [controller]);
			controllers.set(child, [controller]);
			tree.setSelection([first, second]);

			await showContextMenu(child);

			assert.deepStrictEqual({
				selection: tree.getSelection(),
				commandTargets: view.getContext(true),
				menuTarget: menu?.menuActionOptions?.arg,
			}, {
				selection: [child],
				commandTargets: [parent],
				menuTarget: parent.resource,
			});
		});

		test('selects the keyboard context-menu target without opening it', async () => {
			tree.setSelection([first, second]);

			await showKeyboardContextMenu(target);

			assertContext([target], target);
		});

		test('preserves multi-selection for a keyboard context menu on a selected item', async () => {
			tree.setSelection([first, second]);

			await showKeyboardContextMenu(first);

			assertContext([first, second], first);
		});

		test('preserves the selection when cancelling the context menu', async () => {
			tree.setSelection([first, second]);

			await showContextMenu(first);
			menu?.onHide?.(true);

			assertContext([first, second], first);
		});

		test('keeps the newly selected target when cancelling the context menu', async () => {
			tree.setSelection([first, second]);

			await showContextMenu(target);
			menu?.onHide?.(true);

			assertContext([target], target);
		});

		test('leaves the selection unchanged for an editable input', () => {
			tree.setSelection([first, second]);

			const input = dom.append(getTreeTarget(target), $('input'));
			input.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true }));

			assert.deepStrictEqual({ selection: tree.getSelection(), menu }, { selection: [first, second], menu: undefined });
		});

		test('preserves the background context menu', async () => {
			tree.setSelection([first, second]);
			contextService.setWorkspace(testWorkspace(root.resource));
			await showContextMenu(null);
			const single = menu?.menuActionOptions?.arg;
			contextService.setWorkspace(testWorkspace(root.resource, folder.resource));
			await showContextMenu(null);

			assert.deepStrictEqual({
				selection: tree.getSelection(),
				single, multiple: menu?.menuActionOptions?.arg,
				menuSelection: menu?.getActionsContext?.(),
			}, {
				selection: [first, second],
				single: root.resource, multiple: {},
				menuSelection: [],
			});
		});

		test('keeps bulk keyboard commands on the selection after deselecting the focused item', () => {
			tree.setSelection([first, second, target]);
			tree.setFocus([target]);
			tree.setSelection([first, second]);

			assert.deepStrictEqual(view.getContext(true), [first, second]);
		});
	});

	test('decoration provider', async function () {
		const d = new Date().getTime();
		const s1 = createStat.call(this, '/path', 'path', true, false, 8096, d);
		s1.error = new Error('A test error');
		const s2 = createStat.call(this, '/path/to', 'to', true, false, 8096, d, true);
		const s3 = createStat.call(this, '/path/to/stat', 'stat', false, false, 8096, d);
		assert.strictEqual(provideDecorations(s3), undefined);
		assert.deepStrictEqual(provideDecorations(s2), {
			tooltip: 'Symbolic Link',
			letter: '\u2937'
		});
		assert.deepStrictEqual(provideDecorations(s1), {
			tooltip: 'Unable to resolve workspace folder (A test error)',
			letter: '!',
			color: listInvalidItemForeground
		});

		const unknown = createStat.call(this, '/path/to/stat', 'stat', false, false, 8096, d, false, true);
		assert.deepStrictEqual(provideDecorations(unknown), {
			tooltip: 'Unknown File Type',
			letter: '?'
		});
	});

	test('preserves workspace name case only for user named workspaces', async function () {
		const untitledWorkspacesHome = TestEnvironmentService.untitledWorkspacesHome;
		function workspace(configuration: URI | null): IWorkspace {
			return testIWorkspace({ id: 'test', folders: [], configuration });
		}

		assert.deepStrictEqual({
			empty: shouldPreserveWorkspaceNameCase(WorkbenchState.EMPTY, workspace(null), TestEnvironmentService),
			folder: shouldPreserveWorkspaceNameCase(WorkbenchState.FOLDER, workspace(null), TestEnvironmentService),
			untitled: shouldPreserveWorkspaceNameCase(WorkbenchState.WORKSPACE, workspace(joinPath(untitledWorkspacesHome, '1234', 'workspace.json')), TestEnvironmentService),
			untitledDifferentCase: shouldPreserveWorkspaceNameCase(WorkbenchState.WORKSPACE, workspace(joinPath(untitledWorkspacesHome.with({ path: untitledWorkspacesHome.path.toUpperCase() }), '1234', 'workspace.json')), TestEnvironmentService),
			named: shouldPreserveWorkspaceNameCase(WorkbenchState.WORKSPACE, workspace(URI.file('/some/path/myWorkspace.code-workspace')), TestEnvironmentService),
		}, {
			empty: false,
			folder: true,
			untitled: false,
			untitledDifferentCase: false,
			named: true,
		});
	});

	test('compressed navigation controller', async function () {
		const container = $('.file');
		const label = $('.label');
		const labelName1 = $('.label-name');
		const labelName2 = $('.label-name');
		const labelName3 = $('.label-name');
		const d = new Date().getTime();
		const s1 = createStat.call(this, '/path', 'path', true, false, 8096, d);
		const s2 = createStat.call(this, '/path/to', 'to', true, false, 8096, d);
		const s3 = createStat.call(this, '/path/to/stat', 'stat', false, false, 8096, d);

		dom.append(container, label);
		dom.append(label, labelName1);
		dom.append(label, labelName2);
		dom.append(label, labelName3);
		const emitter = new Emitter<void>();

		const navigationController = new CompressedNavigationController('id', [s1, s2, s3], {
			container,
			templateDisposables: ds.add(new DisposableStore()),
			elementDisposables: ds.add(new DisposableStore()),
			contribs: [],
			// eslint-disable-next-line local/code-no-any-casts
			label: <any>{
				container: label,
				onDidRender: emitter.event
			},
		}, 1, false);

		ds.add(navigationController);

		assert.strictEqual(navigationController.count, 3);
		assert.strictEqual(navigationController.index, 2);
		assert.strictEqual(navigationController.current, s3);
		navigationController.next();
		assert.strictEqual(navigationController.current, s3);
		navigationController.previous();
		assert.strictEqual(navigationController.current, s2);
		navigationController.previous();
		assert.strictEqual(navigationController.current, s1);
		navigationController.previous();
		assert.strictEqual(navigationController.current, s1);
		navigationController.last();
		assert.strictEqual(navigationController.current, s3);
		navigationController.first();
		assert.strictEqual(navigationController.current, s1);
		navigationController.setIndex(1);
		assert.strictEqual(navigationController.current, s2);
		navigationController.setIndex(44);
		assert.strictEqual(navigationController.current, s2);
	});
});
