/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { LogOutputChannel, window } from 'vscode';
import { Status } from '../api/git.constants';
import { findGit, Git, Repository } from '../git';

suite('git diff changes', () => {
	let testRoot: string;
	let logger: LogOutputChannel;
	let git: Git;
	let repository: Repository;

	const exec = (...args: string[]) => git.exec(testRoot, args);

	suiteSetup(async () => {
		logger = window.createOutputChannel('git diff changes test', { log: true });
		const foundGit = await findGit(['git'], () => true, logger);
		git = new Git({ gitPath: foundGit.path, userAgent: 'git-diff-changes-test', version: foundGit.version });
	});

	suiteTeardown(() => logger.dispose());

	setup(async () => {
		testRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vscode-git-diff-changes-')));
		await exec('init', '-b', 'main');
		await exec('config', 'user.name', 'Test');
		await exec('config', 'user.email', 'test@example.com');
		await exec('config', 'commit.gpgsign', 'false');
		repository = new Repository(git, testRoot, undefined, { path: path.join(testRoot, '.git'), isBare: false }, logger);

		await fs.writeFile(path.join(testRoot, 'link'), 'text\n');
		await fs.writeFile(path.join(testRoot, 'source.txt'), 'one\ntwo\nthree\nfour\n');
		await commit('initial');
	});

	teardown(() => fs.rm(testRoot, { recursive: true, force: true }));

	async function commit(message: string): Promise<void> {
		await exec('add', '-A');
		await exec('commit', '-m', message);
	}

	(process.platform === 'win32' ? test.skip : test)('includes files whose type changed and the changes after them', async () => {
		await fs.rm(path.join(testRoot, 'link'));
		await fs.symlink('source.txt', path.join(testRoot, 'link'));
		await fs.appendFile(path.join(testRoot, 'source.txt'), 'five\n');
		await commit('type change');

		const trees = await repository.diffTrees('HEAD^', 'HEAD');
		const between = await repository.diffBetween('HEAD^', 'HEAD');

		assert.ok(Array.isArray(between));
		assert.deepStrictEqual({
			trees: trees.map(change => [path.basename(change.uri.fsPath), change.status, change.insertions]),
			between: between.map(change => [path.basename(change.uri.fsPath), change.status])
		}, {
			trees: [['link', Status.TYPE_CHANGED, 1], ['source.txt', Status.MODIFIED, 1]],
			between: [['link', Status.TYPE_CHANGED], ['source.txt', Status.MODIFIED]]
		});
	});

	test('includes copied files when diff.renames is set to copies', async () => {
		await exec('config', 'diff.renames', 'copies');
		await fs.copyFile(path.join(testRoot, 'source.txt'), path.join(testRoot, 'copy.txt'));
		await fs.appendFile(path.join(testRoot, 'source.txt'), 'five\n');
		await commit('copy');

		const changes = await repository.diffBetween('HEAD^', 'HEAD');

		assert.ok(Array.isArray(changes));
		assert.deepStrictEqual(changes.map(change => [path.basename(change.originalUri.fsPath), path.basename(change.uri.fsPath), change.status]), [
			['source.txt', 'copy.txt', Status.INDEX_COPIED],
			['source.txt', 'source.txt', Status.MODIFIED]
		]);
	});
});
