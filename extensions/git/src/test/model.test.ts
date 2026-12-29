/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as path from 'path';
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

suite('git model repository matching', () => {
	test('matches resources under repository.rootRealPath and respects submodules', () => {
		const realRoot = Uri.file('/real/repo').fsPath;
		const aliasRoot = Uri.file('/alias/repo').fsPath;
		const subRelPath = path.join('vendor', 'sub');
		const mainRepo = {
			root: aliasRoot,
			rootRealPath: realRoot,
			submodules: [{ path: subRelPath }]
		};
		const subRepo = {
			root: path.join(realRoot, subRelPath),
			rootRealPath: undefined,
			submodules: []
		};
		const model = {
			openRepositories: [
				{ repository: mainRepo },
				{ repository: subRepo }
			],
			getOpenRepository(this: any, hint: Uri) {
				return (Model.prototype as any).getOpenRepository.call(this, hint);
			}
		};

		const match = (uri: Uri) => Model.prototype.getRepository.call(model, uri);
		assert.strictEqual(match(Uri.file('/alias/repo/file.ts')), mainRepo);
		assert.strictEqual(match(Uri.file('/real/repo/file.ts')), mainRepo);
		assert.strictEqual(match(Uri.file('/real/repo/vendor/sub/inner.ts')), subRepo);
	});
});
