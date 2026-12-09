/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as sinon from 'sinon';
import { ConfigurationTarget, extensions, workspace } from 'vscode';
import type { GitExtension } from '../api/git';
import type { GitExtensionImpl } from '../api/extension';
import type { Model } from '../model';
import type { Repository } from '../repository';
import { eventToPromise, filterEvent } from '../util';

suite('git model configuration changes', () => {
	let model: Model;

	async function update(section: string, key: string, value: unknown): Promise<void> {
		const onDidChange = eventToPromise(filterEvent(workspace.onDidChangeConfiguration, e => e.affectsConfiguration(`${section}.${key}`)));
		await workspace.getConfiguration(section).update(key, value, ConfigurationTarget.Global);
		await onDidChange;
	}

	suiteSetup(async () => {
		const extension = extensions.getExtension<GitExtension>('vscode.git');
		assert.ok(extension);
		await extension.activate();
		const gitExtension = extension.exports as GitExtensionImpl;
		assert.ok(gitExtension.model);
		model = gitExtension.model;
		await model.isInitialized;
	});

	test('opens the repositories of the workspace folders again only when a git setting changes', async () => {
		const folders = (workspace.workspaceFolders ?? []).map(folder => folder.uri);

		// Only the workspace folders without a repository are opened again, so close the ones that other suites opened
		const closedRepositories = new Set<Repository>();
		for (const folder of folders) {
			const repository = model.getRepository(folder);
			if (repository) {
				model.close(repository);
				closedRepositories.add(repository);
			}
		}

		const originalTabSize = workspace.getConfiguration('editor').inspect<number>('tabSize')?.globalValue;
		const originalConfirmSync = workspace.getConfiguration('git').inspect<boolean>('confirmSync')?.globalValue;
		const openRepository = sinon.stub(model, 'openRepository').resolves(undefined);

		try {
			await update('editor', 'tabSize', (workspace.getConfiguration('editor').get<number>('tabSize') ?? 4) + 1);
			const openedForEditorSetting = openRepository.args.map(([repoPath]) => repoPath);

			openRepository.resetHistory();
			await update('git', 'confirmSync', !workspace.getConfiguration('git').get<boolean>('confirmSync'));
			const openedForGitSetting = openRepository.args.map(([repoPath]) => repoPath);

			assert.deepStrictEqual({ editorSetting: openedForEditorSetting, gitSetting: openedForGitSetting }, {
				editorSetting: [],
				gitSetting: folders.map(folder => folder.fsPath)
			});
		} finally {
			await workspace.getConfiguration('editor').update('tabSize', originalTabSize, ConfigurationTarget.Global);
			await workspace.getConfiguration('git').update('confirmSync', originalConfirmSync, ConfigurationTarget.Global);
			openRepository.restore();

			for (const repository of closedRepositories) {
				await model.openRepository(repository.root, { openIfClosed: true });
			}
		}
	});

	test('does not open a detached repository when Git is disabled for its workspace folder', async () => {
		const folder = workspace.workspaceFolders?.[0];
		assert.ok(folder);
		const configuration = workspace.getConfiguration('git', folder.uri);
		const previousValue = configuration.inspect<boolean>('enabled')?.workspaceFolderValue;

		try {
			await configuration.update('enabled', false, ConfigurationTarget.WorkspaceFolder);
			assert.strictEqual(await model.openDetachedRepository(folder.uri.fsPath), undefined);
		} finally {
			await configuration.update('enabled', previousValue, ConfigurationTarget.WorkspaceFolder);
		}
	});
});
