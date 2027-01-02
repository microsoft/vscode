/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ICompressedTreeElement } from '../../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyChangeEvent, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { WorkbenchCompressibleObjectTree } from '../../../../../platform/list/browser/listService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ModifiedFileEntryState } from '../../../chat/common/editing/chatEditingService.js';
import { IChangesRepository } from '../../../sessions/common/changesRepositories.js';
import { ChangesViewMode } from '../../../sessions/common/changes.js';
import { IChangesViewService } from '../../../sessions/common/changesViewService.js';
import { ChangesViewPane } from '../../browser/changesView.js';
import { ChangesTreeElement, IChangesFileItem, isChangesFileItem, isChangesRootItem, toIChangesFileItem } from '../../browser/changesViewRenderer.js';
import { SessionChangesEditorInput } from '../../browser/sessionChangesEditorInput.js';
import { ISessionChangesByKind } from '../../browser/sessionChangesTestFiles.js';

suite('ChangesViewPane', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('selects the file the user scrolls to in an active Changes editor showing the diffs of its session, also once its rows are rebuilt, without revealing it again or narrowing a selection that has it', () => {
		const session = URI.parse('agent-session:/one');
		const file = (path: string): IChangesFileItem => ({ type: 'file', uri: URI.file(path), state: ModifiedFileEntryState.Modified, isDeletion: false, changeType: 'modified', linesAdded: 1, linesRemoved: 0 });
		const rowsByUri = (rows: readonly IChangesFileItem[]) => new ResourceMap(rows.map(row => [row.uri, row] as const));
		const rows = [file('/repo/src/app.ts'), file('/repo/src/util.ts'), file('/repo/test/app.test.ts')];
		// As in the main window, the scope of a Changes editor is the session the window shows, whichever session its diffs show
		const changesEditor = (shownSession: URI) => ({
			getId: () => SessionChangesEditorInput.EDITOR_ID,
			changesScope: { changes: { resourceObs: constObservable(session) } },
			shownSession: constObservable(shownSession),
			currentFile: observableValue<URI | undefined>('currentFile', undefined),
		});
		const ofSession = changesEditor(session);
		const ofOtherSession = changesEditor(URI.parse('agent-session:/two'));
		const onDidActiveEditorChange = store.add(new Emitter<void>());
		const editorService = { onDidActiveEditorChange: onDidActiveEditorChange.event, activeEditorPane: ofSession as object };
		const renderedFileRows = observableValue('renderedFileRows', rowsByUri(rows));
		let selection: IChangesFileItem[] = [];
		const revealed: string[] = [];
		const view = Object.create(ChangesViewPane.prototype) as { followChangesEditor(): IDisposable };
		Object.assign(view, {
			editorService,
			scope: { changes: { resourceObs: constObservable(session) } },
			renderedFileRows,
			tree: { getSelection: () => selection, setFocus: () => { }, setSelection: (elements: IChangesFileItem[]) => selection = elements, reveal: (row: IChangesFileItem) => revealed.push(basename(row.uri)) },
		});
		store.add(view.followChangesEditor());
		const selected = () => selection.map(row => basename(row.uri));

		ofSession.currentFile.set(URI.file('/repo/src/app.ts'), undefined);
		const opened = selected();
		ofSession.currentFile.set(URI.file('/repo/test/app.test.ts'), undefined);
		const scrolled = selected();
		editorService.activeEditorPane = ofOtherSession;
		onDidActiveEditorChange.fire();
		ofOtherSession.currentFile.set(URI.file('/repo/src/util.ts'), undefined);
		const otherSessionScrolled = selected();
		editorService.activeEditorPane = ofSession;
		onDidActiveEditorChange.fire();
		// Rebuilt rows, as in another view mode, with the selection that mode had last
		const rebuiltRows = rows.map(row => ({ ...row }));
		selection = [rebuiltRows[0]];
		renderedFileRows.set(rowsByUri(rebuiltRows), undefined);
		const rebuilt = selected();
		// Shift-clicking util.ts selects a range and reveals util.ts in the editor
		selection = [rebuiltRows[1], rebuiltRows[2]];
		ofSession.currentFile.set(URI.file('/repo/src/util.ts'), undefined);
		renderedFileRows.set(rowsByUri(rebuiltRows), undefined);
		const multiSelected = selected();

		assert.deepStrictEqual({ opened, scrolled, otherSessionScrolled, rebuilt, multiSelected, revealed }, {
			opened: ['app.ts'],
			scrolled: ['app.test.ts'],
			otherSessionScrolled: ['app.test.ts'],
			rebuilt: ['app.test.ts'],
			multiSelected: ['util.ts', 'app.test.ts'],
			// Coming back to the editor, whose file is selected already, does not reveal it again
			revealed: ['app.ts', 'app.test.ts', 'app.test.ts'],
		});
	});

	test('rendering Changes rows adds no window context listeners in the view or modal sidebar', () => {
		let subscriptions = 0;
		const context = store.add(new class extends ContextKeyService {
			override get onDidChangeContext(): Event<IContextKeyChangeEvent> {
				const event = super.onDidChangeContext;
				return (listener, thisArgs, disposables) => {
					subscriptions++;
					return event(listener, thisArgs, disposables);
				};
			}
		}(new TestConfigurationService()));
		const instantiationService = workbenchInstantiationService({ contextKeyService: () => context }, store);
		const viewContext = store.add(context.createScoped(document.createElement('div')));
		const scopedInstantiationService = store.add(instantiationService.createChild(new ServiceCollection([IContextKeyService, viewContext])));
		const changesViewService = instantiationService.stub(IChangesViewService, {
			viewModeObs: constObservable(ChangesViewMode.List),
			getSharedRepositoryRoot: () => undefined,
		});
		const changes = {
			changesetObs: constObservable(undefined),
			hasGitRepositoryObs: constObservable(true),
			reviewCommentCountByFileObs: constObservable(new Map<string, number>()),
			agentFeedbackCountByFileObs: constObservable(new Map<string, number>()),
		};
		const view = Object.create(ChangesViewPane.prototype) as {
			createChangesTree(container: HTMLElement, visibility: Event<boolean>, disposables: DisposableStore, getSelection?: () => IChangesFileItem[], contextKeyService?: IContextKeyService): WorkbenchCompressibleObjectTree<ChangesTreeElement>;
		};
		Object.assign(view, { instantiationService, scopedInstantiationService, changesViewService, scope: { changes, session: constObservable(undefined), chat: constObservable(undefined) } });
		const files = toIChangesFileItem(Array.from({ length: 20 }, (_, i) => ({ modifiedUri: URI.file(`/workspace/${i}.ts`), insertions: 1, deletions: 0 })));
		const render = (inSidebar: boolean) => {
			const container = document.createElement('div');
			const sidebar = inSidebar ? store.add(context.createScoped(container)) : undefined;
			const tree = view.createChangesTree(container, Event.None, store.add(new DisposableStore()), undefined, sidebar);
			tree.layout(600, 300);
			const before = subscriptions;
			tree.setChildren(null, files.map(element => ({ element })));
			return { rows: container.querySelectorAll('.chat-collapsible-list-action-bar').length, windowListeners: subscriptions - before };
		};
		assert.deepStrictEqual({ view: render(false), sidebar: render(true) }, {
			view: { rows: 20, windowListeners: 0 },
			sidebar: { rows: 20, windowListeners: 0 },
		});
	});

	test('names a changed file with its folder in the one repository several folders are in, not otherwise', () => {
		const view = Object.create(ChangesViewPane.prototype) as { getChangesFileAriaLabel(element: IChangesFileItem, labelRoot: { readonly uri: URI | undefined; readonly isSharedRepository: boolean }): string };
		const file = (path: string, root?: URI): IChangesFileItem => ({ type: 'file', uri: URI.file(path), state: ModifiedFileEntryState.Modified, isDeletion: false, changeType: 'modified', linesAdded: 1, linesRemoved: 0, root });
		const mono = URI.file('/work/mono');
		assert.deepStrictEqual({
			shared: [file('/work/mono/app/src/index.ts'), file('/work/mono/lib/src/index.ts')].map(item => view.getChangesFileAriaLabel(item, { uri: mono, isSharedRepository: true })),
			// A folder of its own, or a repository's group, tells them apart already
			oneFolder: view.getChangesFileAriaLabel(file('/work/mono/app/src/index.ts'), { uri: URI.file('/work/mono/app'), isSharedRepository: false }),
			grouped: view.getChangesFileAriaLabel(file('/work/mono/app/src/index.ts', mono), { uri: undefined, isSharedRepository: true }),
		}, {
			shared: ['index.ts, app/src', 'index.ts, lib/src'],
			oneFolder: 'index.ts',
			grouped: 'index.ts',
		});
	});

	test('lists the files of one picked repository without its root row, but a tree, and a repository that failed, keep it', () => {
		const api: IChangesRepository = { root: URI.file('/work/api'), folder: URI.file('/work/api'), folders: [URI.file('/work/api')], name: 'api', description: undefined, kind: undefined, gitRepository: undefined };
		const web: IChangesRepository = { ...api, root: URI.file('/work/web'), folder: URI.file('/work/web'), folders: [URI.file('/work/web')], name: 'web' };
		const rowsOf = (viewMode: ChangesViewMode, failed = false) => {
			const view = Object.create(ChangesViewPane.prototype) as { getRepositoryChildren(changes: ISessionChangesByKind<IChangesFileItem>, viewMode: ChangesViewMode, reader: undefined): ICompressedTreeElement<ChangesTreeElement>[] | undefined };
			Object.assign(view, {
				scope: { changes: { repositoriesObs: constObservable([api, web]), repositoryObs: constObservable(api), changesetObs: constObservable(undefined) } },
				changesViewService: { findRepositoryFailure: () => failed ? { workingDirectory: api.root, message: 'Not loaded' } : undefined },
			});
			const file: IChangesFileItem = { type: 'file', uri: URI.file('/work/api/src/a.ts'), state: ModifiedFileEntryState.Modified, isDeletion: false, changeType: 'modified', linesAdded: 1, linesRemoved: 0 };
			const describe = (element: ICompressedTreeElement<ChangesTreeElement>): string[] => [
				isChangesFileItem(element.element) ? `file ${basename(element.element.uri)}` : isChangesRootItem(element.element) ? `root ${element.element.name}` : `folder ${element.element.name}`,
				...[...element.children ?? []].flatMap(child => describe(child).map(row => `  ${row}`)),
			];
			return (view.getRepositoryChildren({ files: [file], testFiles: [] }, viewMode, undefined) ?? []).flatMap(describe);
		};
		assert.deepStrictEqual({ list: rowsOf(ChangesViewMode.List), tree: rowsOf(ChangesViewMode.Tree), failedList: rowsOf(ChangesViewMode.List, true) }, {
			list: ['file a.ts'],
			tree: ['root api', '  folder src', '    file a.ts'],
			failedList: ['root api', '  file a.ts'],
		});
	});

	test('shows the files header, with its Repository picker, while one of several repositories without changes is shown', () => {
		const view = Object.create(ChangesViewPane.prototype) as { isFilesHeaderVisible(state: { isUntitled: boolean; hasGitRepository: boolean; hasEntries: boolean; showsRepository: boolean }): boolean };
		// A session on a folder in no Git repository, with repositories in it
		const ofFolderWithRepositories = (state: { isUntitled?: boolean; hasEntries?: boolean; showsRepository?: boolean }) => view.isFilesHeaderVisible({ isUntitled: false, hasGitRepository: false, hasEntries: false, showsRepository: false, ...state });
		assert.deepStrictEqual({
			emptyRepositoryShown: ofFolderWithRepositories({ showsRepository: true }),
			noRepositoryNorChanges: ofFolderWithRepositories({}),
			untitled: ofFolderWithRepositories({ isUntitled: true, showsRepository: true }),
		}, { emptyRepositoryShown: true, noRepositoryNorChanges: false, untitled: false });
	});
});
