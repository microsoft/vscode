/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ICompressedTreeElement } from '../../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { basename } from '../../../../../base/common/resources.js';
import { ResourceTree } from '../../../../../base/common/resourceTree.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISessionFileChange } from '../../../../services/sessions/common/session.js';
import { ChangesViewMode } from '../../../sessions/common/changes.js';
import { buildChangesTreeChildren, ChangesTreeElement, getChangesTreeElementId, isChangesFileItem, isChangesFileResource, isChangesSectionItem, toIChangesFileItem } from '../../browser/changesViewRenderer.js';

type TreeSnapshot = string | { readonly [label: string]: TreeSnapshot[] };

function snapshot(elements: Iterable<ICompressedTreeElement<ChangesTreeElement>>, ids: string[]): TreeSnapshot[] {
	return [...elements].map(({ element, children }) => {
		ids.push(getChangesTreeElementId(element));
		const label = isChangesSectionItem(element)
			? `${element.name} (${element.fileCount})`
			: ResourceTree.isResourceNode(element) ? `${element.name}/` : isChangesFileItem(element) ? basename(element.uri) : element.name;
		return children ? { [label]: snapshot(children, ids) } : label;
	});
}

suite('ChangesViewRenderer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('builds a final Test Files section with distinct folder identities in list and tree modes', () => {
		const items = (...paths: string[]) => toIChangesFileItem(paths.map(path => ({ uri: URI.file(path), originalUri: URI.file(path), modifiedUri: URI.file(path), insertions: 1, deletions: 0 })));
		const changes = { files: items('/workspace/src/app.ts'), testFiles: items('/workspace/src/app.test.ts', '/workspace/test/helper.ts') };
		const treeRootInfo = { root: { type: 'root' as const, uri: URI.file('/workspace'), name: 'workspace' }, resourceTreeRootUri: URI.file('/workspace') };
		const render = (viewMode: ChangesViewMode, files = changes.files, testFiles = changes.testFiles, rootInfo: typeof treeRootInfo | null = treeRootInfo) => {
			const ids: string[] = [];
			const tree = snapshot(buildChangesTreeChildren({ files, testFiles }, viewMode, rootInfo ?? undefined), ids);
			return { tree, uniqueIds: new Set(ids).size === ids.length };
		};

		assert.deepStrictEqual({
			list: render(ChangesViewMode.List),
			tree: render(ChangesViewMode.Tree),
			onlyTestFilesTree: render(ChangesViewMode.Tree, []),
			multiRootTree: render(ChangesViewMode.Tree, changes.files, changes.testFiles, null),
			withoutTestFiles: render(ChangesViewMode.Tree, changes.files, []),
			emptyTree: render(ChangesViewMode.Tree, [], []),
		}, {
			list: { tree: ['app.ts', { 'Test Files (2)': ['app.test.ts', 'helper.ts'] }], uniqueIds: true },
			tree: {
				tree: [{
					workspace: [
						{ 'src/': ['app.ts'] },
						{ 'Test Files (2)': [{ 'src/': ['app.test.ts'] }, { 'test/': ['helper.ts'] }] },
					],
				}],
				uniqueIds: true,
			},
			onlyTestFilesTree: {
				tree: [{
					workspace: [
						{ 'Test Files (2)': [{ 'src/': ['app.test.ts'] }, { 'test/': ['helper.ts'] }] },
					],
				}],
				uniqueIds: true,
			},
			multiRootTree: {
				tree: [
					{ 'workspace/': [{ 'src/': ['app.ts'] }] },
					{ 'Test Files (2)': [{ 'workspace/': [{ 'src/': ['app.test.ts'] }, { 'test/': ['helper.ts'] }] }] },
				],
				uniqueIds: true,
			},
			withoutTestFiles: { tree: [{ workspace: [{ 'src/': ['app.ts'] }] }], uniqueIds: true },
			emptyTree: { tree: [], uniqueIds: true },
		});

		// Distinct section scopes (multi-repository) keep section and folder IDs unique across repositories.
		const repoIds: string[] = [];
		snapshot(buildChangesTreeChildren(changes, ChangesViewMode.Tree, treeRootInfo, URI.file('/repo-a')), repoIds);
		snapshot(buildChangesTreeChildren(changes, ChangesViewMode.Tree, { root: { type: 'root', uri: URI.file('/repo-b'), name: 'repo-b' }, resourceTreeRootUri: URI.file('/workspace') }, URI.file('/repo-b')), repoIds);
		assert.strictEqual(new Set(repoIds.filter(id => id.startsWith('sessions-changes-section:'))).size, repoIds.filter(id => id.startsWith('sessions-changes-section:')).length);
	});

	test('matches original, modified, display, and deleted file resources', () => {
		const displayUri = URI.file('/workspace/file.ts');
		const originalUri = URI.parse('git:/workspace/file.ts?ref=base');
		const modifiedUri = URI.parse('git:/workspace/file.ts?ref=head');
		const change: ISessionFileChange = {
			uri: displayUri,
			originalUri,
			modifiedUri,
			insertions: 1,
			deletions: 1,
		};
		const deletedDisplayUri = URI.file('/workspace/deleted.ts');
		const deletedOriginalUri = URI.parse('git:/workspace/deleted.ts?ref=base');
		const deletedChange: ISessionFileChange = {
			uri: deletedDisplayUri,
			originalUri: deletedOriginalUri,
			insertions: 0,
			deletions: 1,
		};

		assert.deepStrictEqual({
			original: isChangesFileResource(change, originalUri),
			modified: isChangesFileResource(change, modifiedUri),
			display: isChangesFileResource(change, displayUri),
			unrelated: isChangesFileResource(change, URI.file('/workspace/other.ts')),
			deletedDisplay: isChangesFileResource(deletedChange, deletedDisplayUri),
			deletedOriginal: isChangesFileResource(deletedChange, deletedOriginalUri),
		}, {
			original: true,
			modified: true,
			display: true,
			unrelated: false,
			deletedDisplay: true,
			deletedOriginal: true,
		});
	});
});
