/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import { commands, extensions, LogOutputChannel, Uri, window, workspace } from 'vscode';
import type { API, GitExtension, Repository } from '../api/git';
import { findGit, Git } from '../git';

suite('git worktree conflict open behavior', () => {
	let git: Git;
	let api: API;
	let logger: LogOutputChannel;
	let directory: string;
	let root: string;
	let worktreePath: string;
	let prompts: string[][];
	let promptChoice: string | undefined;
	let openedFolders: { path: string; options: unknown }[];
	const originalGitConfigCount = process.env.GIT_CONFIG_COUNT;
	const settingName = 'worktreeConflictOpenBehavior';

	async function closeRepository(repositoryRoot: string): Promise<void> {
		if (api.getRepository(Uri.file(repositoryRoot))) {
			await commands.executeCommand('git.close', Uri.file(repositoryRoot));
		}
	}

	async function openRepository(repositoryRoot: string): Promise<Repository> {
		const repository = await api.openRepository(Uri.file(repositoryRoot));
		assert.ok(repository);
		return repository;
	}

	async function checkoutBranchUsedByWorktree(): Promise<void> {
		const repository = await openRepository(root);
		await repository.status();
		await commands.executeCommand('git.repositories.checkout', repository.rootUri, { id: 'refs/heads/feature', name: 'feature' });
	}

	function getGlobalSetting(): string | undefined {
		return workspace.getConfiguration('git').inspect<string>(settingName)?.globalValue;
	}

	suiteSetup(async () => {
		// The test host can inherit an incomplete Git config environment from its launcher.
		process.env.GIT_CONFIG_COUNT = '0';
		logger = window.createOutputChannel('git worktree conflict test', { log: true });
		const foundGit = await findGit(['git'], () => true, logger);
		git = new Git({ gitPath: foundGit.path, userAgent: 'git-worktree-conflict-test', version: foundGit.version });

		const extension = extensions.getExtension<GitExtension>('vscode.git');
		assert.ok(extension);
		await extension.activate();
		api = extension.exports.getAPI(1);
	});

	suiteTeardown(() => {
		if (originalGitConfigCount === undefined) {
			delete process.env.GIT_CONFIG_COUNT;
		} else {
			process.env.GIT_CONFIG_COUNT = originalGitConfigCount;
		}
		logger.dispose();
	});

	setup(async () => {
		directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-worktree-conflict-'));
		directory = await fs.promises.realpath(directory);
		root = path.join(directory, 'repository');
		worktreePath = Uri.file(path.join(directory, 'feature')).fsPath;
		await fs.promises.mkdir(root);
		await git.init(root, { defaultBranch: 'main' });
		await git.exec(root, ['config', 'user.name', 'Worktree Tester']);
		await git.exec(root, ['config', 'user.email', 'worktree@example.com']);
		await git.exec(root, ['config', 'commit.gpgsign', 'false']);
		await git.exec(root, ['commit', '--allow-empty', '-m', 'base']);
		await git.exec(root, ['worktree', 'add', '-b', 'feature', worktreePath]);

		prompts = [];
		promptChoice = undefined;
		sinon.stub(window, 'showWarningMessage').callsFake(async (_message: string, ...rest: unknown[]) => {
			prompts.push(rest.filter((item): item is string => typeof item === 'string'));
			return promptChoice as never;
		});

		// Opening a folder would replace the test workspace, so record the call instead
		openedFolders = [];
		const executeCommand = commands.executeCommand.bind(commands);
		sinon.stub(commands, 'executeCommand').callsFake(async (command: string, ...args: unknown[]) => {
			if (command === 'vscode.openFolder') {
				openedFolders.push({ path: (args[0] as Uri).fsPath, options: args[1] });
				return undefined;
			}
			return executeCommand(command, ...args);
		});
	});

	teardown(async () => {
		sinon.restore();
		await workspace.getConfiguration('git').update(settingName, undefined, true);
		await workspace.getConfiguration('git').update(settingName, undefined, false);
		await closeRepository(worktreePath);
		await closeRepository(root);
		await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	});

	test('opens the worktree in the current window without prompting when configured', async () => {
		await workspace.getConfiguration('git').update(settingName, 'currentWindow', true);

		await checkoutBranchUsedByWorktree();

		assert.deepStrictEqual({ prompts, openedFolders }, {
			prompts: [],
			openedFolders: [{ path: worktreePath, options: { forceReuseWindow: true } }]
		});
	});

	test('opens the worktree in a new window without prompting when configured', async () => {
		await workspace.getConfiguration('git').update(settingName, 'newWindow', true);

		await checkoutBranchUsedByWorktree();

		assert.deepStrictEqual({ prompts, openedFolders }, {
			prompts: [],
			openedFolders: [{ path: worktreePath, options: { forceNewWindow: true } }]
		});
	});

	test('remembers "Always Open in Current Window"', async () => {
		promptChoice = 'Always Open in Current Window';

		await checkoutBranchUsedByWorktree();

		assert.deepStrictEqual({ prompts, openedFolders, setting: getGlobalSetting() }, {
			prompts: [['Open Worktree in Current Window', 'Open Worktree in New Window', 'Always Open in Current Window', 'Always Open in New Window']],
			openedFolders: [{ path: worktreePath, options: { forceReuseWindow: true } }],
			setting: 'currentWindow'
		});
	});

	test('remembers "Always Open in New Window"', async () => {
		promptChoice = 'Always Open in New Window';

		await checkoutBranchUsedByWorktree();

		assert.deepStrictEqual({ openedFolders, setting: getGlobalSetting() }, {
			openedFolders: [{ path: worktreePath, options: { forceNewWindow: true } }],
			setting: 'newWindow'
		});
	});

	test('remembers the choice in the workspace when it overrides the setting', async () => {
		await workspace.getConfiguration('git').update(settingName, 'prompt', false);
		promptChoice = 'Always Open in New Window';

		await checkoutBranchUsedByWorktree();

		const inspected = workspace.getConfiguration('git').inspect<string>(settingName);
		assert.deepStrictEqual({ openedFolders, globalValue: inspected?.globalValue, workspaceValue: inspected?.workspaceValue }, {
			openedFolders: [{ path: worktreePath, options: { forceNewWindow: true } }],
			globalValue: undefined,
			workspaceValue: 'newWindow'
		});
	});

	test('does not open the worktree or change the setting when the prompt is cancelled', async () => {
		promptChoice = undefined;

		await checkoutBranchUsedByWorktree();

		assert.deepStrictEqual({ promptCount: prompts.length, openedFolders, setting: getGlobalSetting() }, {
			promptCount: 1,
			openedFolders: [],
			setting: undefined
		});
	});
});
