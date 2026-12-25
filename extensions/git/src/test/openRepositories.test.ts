/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { Uri } from 'vscode';
import { Model } from '../model';
import { Limiter } from '../util';

suite('git opening many repositories', () => {
	const flush = () => new Promise(resolve => setImmediate(resolve));

	/** A model that locates the repositories when told to, and stops before it creates them. */
	function createModel(getRepositoryRoot: (repoPath: string) => Promise<string>) {
		const reached: string[] = [];
		const getRepositoryDotGit = sinon.stub().resolves({ path: '', isBare: false });
		const model = Object.create(Model.prototype);
		Object.assign(model, {
			logger: { trace: () => { } }, openRepositories: [], _locateLimiter: new Limiter(5),
			git: { getRepositoryRoot, getRepositoryDotGit },
			workspaceFolderRepositories: { takeWarmRepositoryAt: () => undefined },
			shouldRepositoryBeIgnored: (root: string) => { reached.push(root); return true; }
		});
		return { model: model as Model, reached };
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
});
