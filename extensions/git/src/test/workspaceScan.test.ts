/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigurationTarget, extensions, LogOutputChannel, Uri, window, workspace } from 'vscode';
import type { GitExtension } from '../api/git';
import type { GitExtensionImpl } from '../api/extension';
import { findGit, Git } from '../git';
import type { Model } from '../model';
import type { Repository } from '../repository';
import { isDescendant } from '../util';

suite('git workspace scan', () => {
	let git: Git;
	let model: Model;
	let logger: LogOutputChannel;
	let directory: string;
	let root: string;
	let submodulePath: string;
	let worktreePath: string;
	let originalOpenRepositoryInParentFolders: string | undefined;
	let originalDetectSubmodules: boolean | undefined;
	const originalGitConfigCount = process.env.GIT_CONFIG_COUNT;

	function getConfiguration() {
		return workspace.getConfiguration('git');
	}

	async function exec(cwd: string, args: string[]): Promise<void> {
		await git.exec(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args]);
	}

	async function createRepository(repositoryRoot: string): Promise<void> {
		await fs.promises.mkdir(repositoryRoot);
		await git.init(repositoryRoot, { defaultBranch: 'main' });
		await exec(repositoryRoot, ['commit', '--allow-empty', '-m', 'initial commit']);
	}

	// The test folders are outside of the workspace, so the parent repository is scanned as if it were a workspace folder
	function scan(): Promise<void> {
		return model.scanWorkspaceFolders([{ uri: Uri.file(root), name: path.basename(root), index: 0 }]);
	}

	function getTestRepositories(): Repository[] {
		return model.repositories.filter(repository => isDescendant(toFsPath(directory), toFsPath(repository.root)));
	}

	// The kinds of the open repositories of the test, by their path relative to the parent repository
	function getOpenRepositories(): Record<string, string> {
		return Object.fromEntries(getTestRepositories().map(repository => [path.relative(toFsPath(root), toFsPath(repository.root)), repository.kind]));
	}

	// On Windows, `Uri.fsPath` lower cases the drive letter while `fs.realpath`
	// preserves it, so paths are compared in their `Uri.fsPath` form
	function toFsPath(fsPath: string): string {
		return Uri.file(fsPath).fsPath;
	}

	suiteSetup(async () => {
		// The test host can inherit an incomplete Git config environment from its launcher.
		process.env.GIT_CONFIG_COUNT = '0';
		logger = window.createOutputChannel('git workspace scan test', { log: true });
		const foundGit = await findGit(['git'], () => true, logger);
		git = new Git({ gitPath: foundGit.path, userAgent: 'git-workspace-scan-test', version: foundGit.version });

		const extension = extensions.getExtension<GitExtension>('vscode.git');
		assert.ok(extension);
		await extension.activate();
		const gitExtension = extension.exports as GitExtensionImpl;
		assert.ok(gitExtension.model);
		model = gitExtension.model;

		originalOpenRepositoryInParentFolders = getConfiguration().inspect<string>('openRepositoryInParentFolders')?.globalValue;
		originalDetectSubmodules = getConfiguration().inspect<boolean>('detectSubmodules')?.globalValue;
		await getConfiguration().update('openRepositoryInParentFolders', 'always', ConfigurationTarget.Global);
	});

	suiteTeardown(async () => {
		await getConfiguration().update('openRepositoryInParentFolders', originalOpenRepositoryInParentFolders, ConfigurationTarget.Global);
		await getConfiguration().update('detectSubmodules', originalDetectSubmodules, ConfigurationTarget.Global);

		if (originalGitConfigCount === undefined) {
			delete process.env.GIT_CONFIG_COUNT;
		} else {
			process.env.GIT_CONFIG_COUNT = originalGitConfigCount;
		}
		logger.dispose();
	});

	setup(async () => {
		directory = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-workspace-scan-')));
		root = path.join(directory, 'repository');
		submodulePath = path.join(root, 'lib');
		worktreePath = path.join(root, 'feature');

		const submoduleOrigin = path.join(directory, 'lib');
		await createRepository(submoduleOrigin);
		await createRepository(root);
		await exec(root, ['submodule', 'add', '-q', submoduleOrigin, 'lib']);
		await exec(root, ['commit', '-m', 'add submodule']);
		await exec(root, ['worktree', 'add', '-b', 'feature', worktreePath]);
	});

	teardown(async () => {
		for (const repository of getTestRepositories()) {
			// Let the initial status of the repository finish before its folder is deleted
			await repository.status();
			model.close(repository);
		}
		await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	});

	test('does not open a submodule found by the scan when git.detectSubmodules is disabled', async () => {
		await getConfiguration().update('detectSubmodules', false, ConfigurationTarget.Global);

		await scan();

		assert.deepStrictEqual(getOpenRepositories(), { feature: 'worktree' });
	});

	test('opens a submodule found by the scan when git.detectSubmodules is enabled', async () => {
		await getConfiguration().update('detectSubmodules', true, ConfigurationTarget.Global);

		await scan();

		assert.deepStrictEqual(getOpenRepositories(), { feature: 'worktree', lib: 'submodule' });
	});

	test('does not scan the folder of another machine at the path of a folder of this machine', async () => {
		await getConfiguration().update('detectSubmodules', true, ConfigurationTarget.Global);

		await model.scanWorkspaceFolders([{ uri: Uri.file(root).with({ scheme: 'vscode-agent-host', authority: 'remote' }), name: path.basename(root), index: 0 }]);

		assert.deepStrictEqual(getOpenRepositories(), {});
	});

	test('opens a submodule or a worktree that is opened directly when git.detectSubmodules is disabled', async () => {
		await getConfiguration().update('detectSubmodules', false, ConfigurationTarget.Global);

		const opened = [await model.openRepository(submodulePath), await model.openRepository(worktreePath)];

		assert.deepStrictEqual({ opened: opened.map(repository => repository?.kind), repositories: getOpenRepositories() }, {
			opened: ['submodule', 'worktree'],
			repositories: { feature: 'worktree', lib: 'submodule' }
		});
	});
});
