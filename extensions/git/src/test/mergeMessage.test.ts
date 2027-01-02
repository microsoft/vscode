/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { LogOutputChannel } from 'vscode';
import { Git } from '../git';

suite('git merge and squash messages', () => {
	let directory: string;

	setup(async () => {
		directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-merge-message-'));
	});

	teardown(async () => {
		await fs.promises.rm(directory, { recursive: true, force: true });
	});

	async function readMessages(root: string, dotGit: string): Promise<(string | undefined)[]> {
		await fs.promises.mkdir(root, { recursive: true });
		await fs.promises.mkdir(dotGit, { recursive: true });
		await fs.promises.writeFile(path.join(dotGit, 'MERGE_MSG'), 'merge message');
		await fs.promises.writeFile(path.join(dotGit, 'SQUASH_MSG'), 'squash message');

		const git = new Git({ gitPath: 'git', userAgent: 'git-merge-message-test', version: '2.40.0' });
		const repository = git.open(root, undefined, { path: dotGit, isBare: false }, {} as LogOutputChannel);
		return [await repository.getMergeMessage(), await repository.getSquashMessage()];
	}

	test('reads the messages of a repository', async () => {
		const root = path.join(directory, 'repository');

		assert.deepStrictEqual(await readMessages(root, path.join(root, '.git')), ['merge message', 'squash message']);
	});

	test('reads the messages of a linked worktree, whose .git is a file', async () => {
		const root = path.join(directory, 'worktree');
		const dotGit = path.join(directory, 'repository', '.git', 'worktrees', 'worktree');
		await fs.promises.mkdir(root);
		await fs.promises.writeFile(path.join(root, '.git'), `gitdir: ${dotGit}`);

		assert.deepStrictEqual(await readMessages(root, dotGit), ['merge message', 'squash message']);
	});
});
