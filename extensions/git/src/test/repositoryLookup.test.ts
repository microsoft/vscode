/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { EventEmitter, Uri } from 'vscode';
import { Model } from '../model';
import type { Repository } from '../repository';

suite('git repository lookup', () => {
	teardown(() => sinon.restore());

	function createRepository(root: string, submodules: { path: string }[] = []) {
		const onDidRunGitStatus = new EventEmitter<void>();
		const none = new EventEmitter<never>().event;
		const repository = {
			root: Uri.file(root).fsPath, kind: 'repository', submodules, worktrees: [], mergeChanges: [],
			indexChanges: [], workingTreeChanges: [], operations: { shouldDisableCommands: () => false },
			sourceControl: { sourceControl: { onDidDisposeParent: none } },
			attach: () => { }, dispose: () => { },
			onDidChangeState: none, onDidChangeRepository: none, onDidChangeIgnoreRules: none, onDidChangeOriginalResource: none,
			onDidRunOperation: none, onRunOperation: none, onDidRunGitStatus: onDidRunGitStatus.event
		};
		return { repository: repository as unknown as Repository, onDidRunGitStatus };
	}

	function createModel() {
		return Object.assign(Object.create(Model.prototype), {
			logger: { trace: () => { } }, openRepositories: [],
			_onDidOpenRepository: new EventEmitter<Repository>(), _onDidCloseRepository: new EventEmitter<Repository>(),
			eventuallyScanPossibleGitRepository: sinon.stub(), onDidChangeActiveTextEditor: sinon.stub()
		});
	}

	test('finds the innermost repository without sorting the repositories again', () => {
		const model = createModel();
		for (const root of ['/a/nested', '/a', '/a/nested/deep/er', '/other', '/a/nested/deep']) {
			model.open(createRepository(root).repository);
		}
		const sort = sinon.spy(Array.prototype, 'sort');
		const find = (file: string) => (model as Model).getRepository(Uri.file(file))?.root;
		const roots = ['/a/f', '/a/nested/f', '/a/nested/deep/f', '/a/nested/deep/er/f', '/other/f', '/none/f'].map(find);
		const sorted = sort.callCount;
		sort.restore();

		assert.deepStrictEqual({ roots, sorted }, {
			roots: [...['/a', '/a/nested', '/a/nested/deep', '/a/nested/deep/er', '/other'].map(root => Uri.file(root).fsPath), undefined],
			sorted: 0
		});
	});
});
