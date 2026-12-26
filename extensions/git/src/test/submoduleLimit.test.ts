/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { EventEmitter, Uri, window, workspace } from 'vscode';
import { Model } from '../model';
import type { Repository } from '../repository';

suite('git submodule and worktree limit', () => {
	teardown(() => sinon.restore());

	function createRepository(root: string, submodules: { path: string }[] = [], worktrees: { path: string }[] = []) {
		const onDidRunGitStatus = new EventEmitter<void>();
		const none = new EventEmitter<never>().event;
		const repository = {
			root: Uri.file(root).fsPath, kind: 'repository', submodules, worktrees, mergeChanges: [],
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

	for (const kind of ['submodules', 'worktrees'] as const) {
		test(`exceeding the limit of ${kind} warns once and keeps updating the context keys after each git status`, () => {
			const settings: Record<string, unknown> = {
				detectSubmodules: true, detectSubmodulesLimit: 10,
				detectWorktrees: true, detectWorktreesLimit: 10
			};
			const getConfiguration = workspace.getConfiguration;
			sinon.stub(workspace, 'getConfiguration').callsFake((section, scope) => {
				const config = getConfiguration(section, scope);
				return { ...config, get: (key: string, value?: unknown) => settings[key] ?? config.get(key, value) } as typeof config;
			});
			const showWarningMessage = sinon.stub(window, 'showWarningMessage').resolves(undefined);
			const { repository, onDidRunGitStatus } = createRepository('/repository');
			const model = createModel();
			model.open(repository);
			const updatesWhenOpened = model.onDidChangeActiveTextEditor.callCount;

			// They are known once the first git status ran
			(repository[kind] as { path: string }[]).push(...Array.from({ length: 11 }, (_, i) => ({ path: `/${kind}/${i}` })));
			onDidRunGitStatus.fire();
			onDidRunGitStatus.fire();
			onDidRunGitStatus.fire();

			assert.deepStrictEqual({
				warnings: showWarningMessage.callCount,
				opened: model.eventuallyScanPossibleGitRepository.callCount,
				updates: model.onDidChangeActiveTextEditor.callCount - updatesWhenOpened
			}, { warnings: 1, opened: 10, updates: 3 });
		});
	}
});
