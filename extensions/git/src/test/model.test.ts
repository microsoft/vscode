/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { QuickPickItem, Uri, window, workspace } from 'vscode';
import { Model } from '../model';
import { isDescendant } from '../util';

suite('git repository picker', () => {
	teardown(() => sinon.restore());

	test('orders repositories by workspace folder, keeping the active repository first', async () => {
		const folders = ['zebra', 'alpha'].map((name, index) => ({ name, index, uri: Uri.file(`/${name}`) }));
		sinon.stub(workspace, 'getWorkspaceFolder').callsFake(uri => folders.find(folder => isDescendant(folder.uri.fsPath, uri.fsPath)));

		const openRepositories = ['/outside', '/alpha', '/zebra/nested', '/zebra', '/other'].map(root => ({ repository: { root: Uri.file(root).fsPath } }));
		const model = { openRepositories, getRepository: () => openRepositories[0].repository };
		const picks: string[][] = [];
		sinon.stub(window, 'showQuickPick').callsFake(async (items: readonly QuickPickItem[] | Thenable<readonly QuickPickItem[]>) => {
			picks.push((await items).map(item => item.label));
			return undefined;
		});

		const editor = sinon.stub(window, 'activeTextEditor');
		editor.get(() => undefined);
		await Model.prototype.pickRepository.call(model);
		editor.get(() => ({ document: { fileName: '/outside/file.txt' } }));
		await Model.prototype.pickRepository.call(model);

		assert.deepStrictEqual(picks, [
			['nested', 'zebra', 'alpha', 'outside', 'other'],
			['outside', 'nested', 'zebra', 'alpha', 'other']
		]);
	});
});

suite('git model workspace folders', () => {
	teardown(() => sinon.restore());

	test('closes a repository whose workspace folder was removed while it was being opened', async () => {
		const [kept, removed] = ['kept', 'removed'].map((name, index) => ({ name, index, uri: Uri.file(`/${name}`) }));
		let workspaceFolders = [kept, removed];
		sinon.stub(workspace, 'workspaceFolders').get(() => workspaceFolders);
		sinon.stub(window, 'visibleTextEditors').get(() => []);

		const disposed: string[] = [];
		const openRepositories: { repository: { root: string }; dispose(): void }[] = [];
		const model = Object.assign(Object.create(Model.prototype), {
			logger: { trace: () => { }, warn: (message: string) => assert.fail(message) },
			workspaceFolderRepositories: { getFolderLocationSwitches: () => undefined },
			getOpenRepository: (uri: Uri) => openRepositories.find(r => r.repository.root === uri.fsPath),
			openRepository: async (root: string) => {
				if (root === removed.uri.fsPath) {
					workspaceFolders = [kept];
					await model.onDidChangeWorkspaceFolders({ added: [], removed: [removed] });
				}
				openRepositories.push({ repository: { root }, dispose: () => disposed.push(root) });
			}
		});

		await model.onDidChangeWorkspaceFolders({ added: [kept, removed], removed: [] });

		assert.deepStrictEqual(disposed, [removed.uri.fsPath]);
	});
});
