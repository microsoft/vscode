/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as path from 'path';
import * as sinon from 'sinon';
import { Uri } from 'vscode';
import { Model } from '../model';
import { isDescendant, Limiter } from '../util';

suite('git opening many repositories', () => {
	const flush = () => new Promise(resolve => setImmediate(resolve));

	/** A model whose repositories are all in a parent folder of the workspace, so that they do not open. */
	function createModel(getRepositoryRoot: (repoPath: string) => Promise<string>, ignored: string[] = []) {
		const reached: string[] = [];
		const getRepositoryDotGit = sinon.stub().resolves({ path: '', isBare: false });
		const model = Object.assign(Object.create(Model.prototype), {
			logger: { trace: () => { } }, openRepositories: [],
			_locateLimiter: new Limiter(5), _pendingDotGits: new Map(), _pendingOpenCount: 0,
			git: { getRepositoryRoot, getRepositoryDotGit },
			workspaceFolderRepositories: { takeWarmRepositoryAt: () => undefined },
			globalState: { get: () => undefined },
			_closedRepositoriesManager: { isRepositoryClosed: () => false },
			_parentRepositoriesManager: { hasRepository: () => true },
			shouldRepositoryBeIgnored: (root: string) => ignored.includes(root),
			isRepositoryOutsideWorkspace: async (root: string) => { reached.push(root); return true; }
		});
		return { model: model as Model, reached, getRepositoryDotGit };
	}

	test('locates several repositories at the same time, and opens them in order', async () => {
		const paths = Array.from({ length: 8 }, (_, i) => Uri.file(`/r${i}`).fsPath);
		const pending = new Map<string, () => void>();
		let peak = 0;
		const { model, reached } = createModel(repoPath => new Promise(resolve => {
			pending.set(repoPath, () => { pending.delete(repoPath); resolve(repoPath); });
			peak = Math.max(peak, pending.size);
		}));

		const opened = Promise.all(paths.map(repoPath => model.openRepository(repoPath)));
		for (let i = 0; i < 50 && reached.length < paths.length; i++) {
			await new Promise(resolve => setTimeout(resolve, 5));
			// Complete the last one first
			[...pending.values()].at(-1)?.();
		}
		await opened;

		assert.deepStrictEqual({ peak, reached }, { peak: 5, reached: paths });
	});

	test('continues after a folder without a repository', async () => {
		const { model, reached } = createModel(async repoPath => {
			if (repoPath === Uri.file('/none').fsPath) {
				throw new Error('not a git repository');
			}
			return repoPath;
		});

		const opened = await Promise.all(['/a', '/none', '/b'].map(repoPath => model.openRepository(Uri.file(repoPath).fsPath)));
		await flush();

		assert.deepStrictEqual({ opened, reached }, { opened: [undefined, undefined, undefined], reached: [Uri.file('/a').fsPath, Uri.file('/b').fsPath] });
	});

	test('reads more about a repository once, also if many folders are in it, and not if it is ignored', async () => {
		const roots = ['/a', '/b', '/ignored'].map(root => Uri.file(root).fsPath);
		const { model, reached, getRepositoryDotGit } = createModel(async repoPath => roots.find(root => isDescendant(root, repoPath))!, [roots[2]]);
		const open = () => Promise.all(roots.flatMap(root => Array.from({ length: 20 }, (_, i) => model.openRepository(path.join(root, `folder${i}`)))));

		await open();
		const reads = getRepositoryDotGit.args.map(([root]) => root);
		await open();

		// It is read again later, as it can have changed
		assert.deepStrictEqual({ reached: reached.length, reads, later: getRepositoryDotGit.callCount - reads.length }, { reached: 80, reads: [roots[0], roots[1]], later: 2 });
	});
});
