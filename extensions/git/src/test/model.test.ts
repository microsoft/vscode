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

	test('sorts matching repositories by matched root length instead of alias root length', () => {
		const parentRepo = {
			root: Uri.file('/very/long/alias/to/repo').fsPath,
			rootRealPath: Uri.file('/real/repo').fsPath,
			submodules: []
		};
		const nestedRepo = {
			root: Uri.file('/real/repo/nested').fsPath,
			rootRealPath: undefined,
			submodules: []
		};
		const model = {
			openRepositories: [
				{ repository: parentRepo },
				{ repository: nestedRepo }
			],
			getOpenRepository(this: any, hint: Uri) {
				return (Model.prototype as any).getOpenRepository.call(this, hint);
			}
		};

		const match = (uri: Uri) => Model.prototype.getRepository.call(model, uri);
		assert.strictEqual(match(Uri.file('/real/repo/nested/file.ts')), nestedRepo);
		assert.strictEqual(match(Uri.file('/real/repo/file.ts')), parentRepo);
		assert.strictEqual(match(Uri.file('/very/long/alias/to/repo/file.ts')), parentRepo);
	});

	test('retains disjoint alias roots with subdirectory offsets for resource and submodule matching', async () => {
		const subRelPath = path.join('vendor', 'sub');
		const repo = {
			root: Uri.file('/real/repo').fsPath,
			rootRealPath: undefined,
			submodules: [{ path: subRelPath }]
		};
		const subRepo = {
			root: Uri.file('/real/repo/vendor/sub').fsPath,
			rootRealPath: undefined,
			submodules: []
		};
		const aliases = new WeakMap<object, { aliasPath: string; canonicalPath: string }[]>();
		const model = {
			openRepositories: [
				{ repository: repo },
				{ repository: subRepo }
			],
			_repositoryAliases: aliases,
			recordRepositoryAlias(this: any, target: object, aliasPath: string, canonicalPath?: string) {
				return (Model.prototype as any).recordRepositoryAlias.call(this, target, aliasPath, canonicalPath);
			},
			getOpenRepository(this: any, hint: Uri) {
				return (Model.prototype as any).getOpenRepository.call(this, hint);
			}
		};

		// Alias pointing to the repo root
		await (Model.prototype as any).recordAliasIfDisjoint.call(model, repo, '/alias/repo', '/real/repo');
		// Alias pointing to a subdirectory inside the repo (including submodule offset)
		await (Model.prototype as any).recordAliasIfDisjoint.call(model, repo, '/alias-sub', '/real/repo/vendor');
		// Descendant of canonical root should not be recorded
		await (Model.prototype as any).recordAliasIfDisjoint.call(model, repo, '/real/repo/src', '/real/repo/src');

		const match = (uri: Uri) => Model.prototype.getRepository.call(model, uri);
		assert.strictEqual(match(Uri.file('/alias/repo/file.ts')), repo);
		assert.strictEqual(match(Uri.file('/alias-sub/file.ts')), repo);
		assert.strictEqual(match(Uri.file('/alias-sub/sub/inner.ts')), subRepo);
		assert.deepStrictEqual(aliases.get(repo), [
			{ aliasPath: Uri.file('/alias/repo').fsPath, canonicalPath: Uri.file('/real/repo').fsPath },
			{ aliasPath: Uri.file('/alias-sub').fsPath, canonicalPath: Uri.file('/real/repo/vendor').fsPath }
		]);
	});
});
