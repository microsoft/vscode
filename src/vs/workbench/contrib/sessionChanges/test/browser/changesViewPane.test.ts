/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ICompressedTreeElement } from '../../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ModifiedFileEntryState } from '../../../chat/common/editing/chatEditingService.js';
import { IChangesRepository } from '../../../sessions/common/changesRepositories.js';
import { ChangesViewMode } from '../../../sessions/common/changes.js';
import { ChangesViewPane } from '../../browser/changesView.js';
import { ChangesTreeElement, IChangesFileItem, isChangesFileItem, isChangesRootItem } from '../../browser/changesViewRenderer.js';
import { ISessionChangesByKind } from '../../browser/sessionChangesTestFiles.js';

suite('ChangesViewPane', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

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
