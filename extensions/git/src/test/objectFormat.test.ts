/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LogOutputChannel, Uri, window } from 'vscode';
import { findGit, Git, Repository } from '../git';

suite('git object formats', () => {
	let git: Git;
	let logger: LogOutputChannel;
	const originalGitConfigCount = process.env.GIT_CONFIG_COUNT;

	suiteSetup(async () => {
		// The test host can inherit an incomplete Git config environment from its launcher.
		process.env.GIT_CONFIG_COUNT = '0';
		logger = window.createOutputChannel('git object formats test', { log: true });
		const foundGit = await findGit(['git'], () => true, logger);
		git = new Git({ gitPath: foundGit.path, userAgent: 'git-object-formats-test', version: foundGit.version });
	});

	suiteTeardown(() => {
		if (originalGitConfigCount === undefined) {
			delete process.env.GIT_CONFIG_COUNT;
		} else {
			process.env.GIT_CONFIG_COUNT = originalGitConfigCount;
		}
		logger?.dispose();
	});

	for (const objectFormat of ['sha1', 'sha256']) {
		test(`reads full object IDs in a ${objectFormat} repository`, async function () {
			if (git.compareGitVersionTo('2.29.0') === -1) {
				this.skip(); // git predates SHA-256 repositories
			}

			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-object-format-'));
			try {
				const root = path.join(directory, 'repository');
				const remote = path.join(directory, 'remote.git');
				const run = async (...args: string[]) => (await git.exec(root, args)).stdout.trim();
				const write = (content: string) => fs.promises.writeFile(path.join(root, 'file.txt'), content);

				// A repository can only push to a remote with the same object format
				await git.exec(directory, ['init', `--object-format=${objectFormat}`, '-b', 'main', root]);
				await git.exec(directory, ['init', '--bare', `--object-format=${objectFormat}`, remote]);
				for (const [key, value] of [['user.name', 'Tester'], ['user.email', 'tester@example.com'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false'], ['core.autocrlf', 'false']]) {
					await run('config', key, value);
				}

				// main: base -> main -> merge of feature, with an annotated tag, a remote and a stash
				await write('a\nb\n');
				await run('add', 'file.txt');
				await run('commit', '-m', 'base');
				await run('checkout', '-b', 'feature');
				await write('a\nb\nc\n');
				await run('commit', '-am', 'feature');
				await run('checkout', 'main');
				await write('z\na\nb\n');
				await run('commit', '-am', 'main');
				await run('merge', '--no-edit', 'feature');
				await run('tag', '-a', 'v1', '-m', 'release');
				await run('remote', 'add', 'origin', remote);
				await run('push', 'origin', 'main', '--tags');
				await write('z\na\nb\nc\nd\n');
				await run('stash');

				const [head, main, feature, base] = (await run('rev-parse', 'HEAD', 'HEAD^1', 'HEAD^2', 'HEAD^1^1')).split('\n');
				const parents = async (ref: string) => (await run('rev-list', '--parents', ref)).split('\n').sort();
				// Detaching HEAD at the same commit leaves everything else unchanged
				await run('checkout', '--detach');

				const repository = new Repository(git, root, undefined, { path: path.join(root, '.git'), isBare: false }, logger);
				const commit = await repository.getCommit('HEAD');
				assert.deepStrictEqual({
					objectIdLength: head.length,
					log: (await repository.log({ maxEntries: 10 })).map(c => [c.hash, ...c.parents].join(' ')).sort(),
					commit: [commit.hash, ...commit.parents].join(' '),
					fileLog: (await repository.logFile(Uri.file(path.join(root, 'file.txt')), { filePaths: true })).map(c => `${c.hash} ${c.filePath ?? ''}`).sort(),
					refs: (await repository.getRefs({})).map(ref => `${ref.name} ${ref.commit}`),
					remoteRefs: (await repository.getRemoteRefs('origin', { heads: true })).map(ref => `${ref.name} ${ref.commit}`),
					stashes: (await repository.getStashes()).map(s => [s.hash, ...s.parents].join(' ')),
					blame: (await repository.blame2('file.txt'))?.map(b => b.hash).sort(),
					detachedHead: (await repository.getHEADFS()).commit,
				}, {
					objectIdLength: objectFormat === 'sha1' ? 40 : 64,
					log: await parents('HEAD'),
					commit: `${head} ${main} ${feature}`,
					fileLog: [`${head} `, `${main} file.txt`, `${feature} file.txt`, `${base} file.txt`].sort(),
					refs: [`feature ${feature}`, `main ${head}`, `origin/main ${head}`, `v1 ${head}`],
					remoteRefs: [`main ${head}`],
					stashes: (await run('rev-list', '--parents', '-n', '1', 'stash@{0}')).split('\n'),
					blame: [base, main, feature].sort(),
					detachedHead: head,
				});
			} finally {
				await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		});
	}
});
