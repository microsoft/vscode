/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { workspace, commands, window, Uri, ConfigurationTarget, WorkspaceEdit, Range, Selection, TextDocument, TextEditor, ViewColumn, extensions, env, EventEmitter, TabInputTextDiff, TabInputCustom, TabInputNotebook, TabInputNotebookDiff } from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import type { GitExtension, API, Repository } from '../api/git';
import { Status } from '../api/git.constants';
import { AutoFetcher } from '../autofetch';
import { getIndexDiffInformation, getWorkingTreeAndIndexDiffInformation, getWorkingTreeDiffInformation, toLineChanges } from '../staging';
import { eventToPromise, filterEvent, pathEquals } from '../util';
import { Git, findGit } from '../git';
import { GitIgnoreDecorationProvider } from '../decorationProvider';
import type { GitExtensionImpl } from '../api/extension';
import type { Model } from '../model';
import { toGitUri } from '../uri';

suite('git smoke test', function () {
	const cwd = workspace.workspaceFolders![0].uri.fsPath;

	function file(relativePath: string) {
		return path.join(cwd, relativePath);
	}

	function uri(relativePath: string) {
		return Uri.file(file(relativePath));
	}

	async function open(relativePath: string) {
		const doc = await workspace.openTextDocument(uri(relativePath));
		await window.showTextDocument(doc);
		return doc;
	}

	async function type(doc: TextDocument, text: string) {
		const edit = new WorkspaceEdit();
		const end = doc.lineAt(doc.lineCount - 1).range.end;
		edit.replace(doc.uri, new Range(end, end), text);
		await workspace.applyEdit(edit);
	}

	async function waitForDiff(editor: TextEditor, changes: number, getDiffInformation = getWorkingTreeDiffInformation) {
		const isReady = () => {
			const diff = getDiffInformation(editor);
			return diff?.isStale === false && diff.changes.length === changes;
		};

		if (!isReady()) {
			await eventToPromise(filterEvent(window.onDidChangeTextEditorDiffInformation, e => e.textEditor === editor && isReady()));
		}
	}

	async function openChanged(relativePath: string, committed: string, changed: string) {
		fs.writeFileSync(file(relativePath), committed, 'utf8');
		cp.execSync(`git add ${relativePath}`, { cwd });
		cp.execSync(`git commit -m "add ${relativePath}"`, { cwd });
		fs.writeFileSync(file(relativePath), changed, 'utf8');
		await repository.status();

		const doc = await open(relativePath);
		return { doc, editor: window.activeTextEditor! };
	}

	function staged(relativePath: string) {
		return cp.execSync(`git show :${relativePath}`, { cwd }).toString();
	}

	function getModel(): Model {
		return (extensions.getExtension<GitExtension>('vscode.git')!.exports as GitExtensionImpl).model!;
	}

	let git: API;
	let repository: Repository;

	suiteSetup(async function () {
		fs.writeFileSync(file('app.js'), 'hello', 'utf8');
		fs.writeFileSync(file('index.pug'), 'hello', 'utf8');
		cp.execSync('git init -b main', { cwd });
		cp.execSync('git config user.name testuser', { cwd });
		cp.execSync('git config user.email monacotools@example.com', { cwd });
		cp.execSync('git config commit.gpgsign false', { cwd });
		cp.execSync('git add .', { cwd });
		cp.execSync('git commit -m "initial commit"', { cwd });

		// make sure git is activated
		const ext = extensions.getExtension<GitExtension>('vscode.git');
		await ext?.activate();
		git = ext!.exports.getAPI(1);

		if (git.repositories.length === 0) {
			const onDidOpenRepository = eventToPromise(git.onDidOpenRepository);
			await commands.executeCommand('git.openRepository', cwd);
			await onDidOpenRepository;
		}

		assert.strictEqual(git.repositories.length, 1);
		assert.strictEqual(git.repositories[0].rootUri.fsPath, cwd);

		repository = git.repositories[0];
	});

	test('updates ignored decorations when a nested .gitignore changes outside the editor', async function () {
		const directory = await fs.promises.mkdtemp(file('ignore-test-'));
		const target = Uri.file(path.join(directory, 'generated.txt'));
		const ignoreFile = path.join(directory, '.gitignore');
		const provider = new GitIgnoreDecorationProvider(getModel());
		const isIgnored = async () => !!(await provider.provideFileDecoration(target));
		const afterChange = async (change: () => Promise<void>) => {
			const invalidated = eventToPromise(provider.onDidChangeFileDecorations);
			await change();
			assert.strictEqual(await invalidated, undefined);
			return isIgnored();
		};

		try {
			await fs.promises.writeFile(target.fsPath, '');
			const before = await isIgnored();
			const created = await afterChange(() => fs.promises.writeFile(ignoreFile, '/other.txt\n'));
			const edited = await afterChange(() => fs.promises.appendFile(ignoreFile, '/generated.txt\n'));
			const deleted = await afterChange(() => fs.promises.unlink(ignoreFile));

			assert.deepStrictEqual({ before, created, edited, deleted }, { before: false, created: false, edited: true, deleted: false });
		} finally {
			provider.dispose();
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('invalidates ignored decorations on Git: Refresh but not on ordinary status', async function () {
		const provider = new GitIgnoreDecorationProvider(getModel());
		const changes: (Uri | Uri[] | undefined)[] = [];
		const listener = provider.onDidChangeFileDecorations(e => changes.push(e));
		try {
			await repository.status();
			const status = changes.splice(0);
			await commands.executeCommand('git.refresh', repository.rootUri);
			assert.deepStrictEqual({ status, refresh: changes }, { status: [], refresh: [undefined] });
		} finally {
			listener.dispose();
			provider.dispose();
		}
	});

	for (const untrackedChanges of ['mixed', 'separate']) {
		test(`updates the resource group menu contexts when staging and unstaging a file (untrackedChanges: ${untrackedChanges})`, async function () {
			const config = workspace.getConfiguration('git');
			const previous = config.inspect<string>('untrackedChanges')?.globalValue;
			const { indexGroup, workingTreeGroup, untrackedGroup } = getModel().getRepository(repository.rootUri)!.sourceControl;
			const read = () => ({
				index: indexGroup.contextValue,
				workingTree: workingTreeGroup.contextValue,
				untracked: untrackedGroup.resourceStates.length
			});
			const newFile = file('group-context.txt');

			try {
				await config.update('untrackedChanges', untrackedChanges, ConfigurationTarget.Global);
				await repository.status();
				const initial = read();
				await fs.promises.writeFile(newFile, 'new file');
				await repository.status();
				const created = read();
				await repository.add([newFile]);
				const staged = read();
				await repository.revert([newFile]);
				const unstaged = read();

				const empty = { index: 'gitEmpty', workingTree: 'gitEmpty', untracked: 0 };
				const pending = untrackedChanges === 'mixed' ? { ...empty, workingTree: 'gitNonEmpty' } : { ...empty, untracked: 1 };
				assert.deepStrictEqual({ initial, created, staged, unstaged }, {
					initial: empty,
					created: pending,
					staged: { ...empty, index: 'gitNonEmpty' },
					unstaged: pending
				});
			} finally {
				await config.update('untrackedChanges', previous, ConfigurationTarget.Global);
				await fs.promises.rm(newFile, { force: true });
				await repository.status();
			}
		});
	}

	test('lists nested and top-level untracked files in a stash', async function () {
		const model = getModel();
		const repositoryPath = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));

		try {
			await model.git.init(repositoryPath, { defaultBranch: 'main' });
			await model.git.exec(repositoryPath, ['-c', 'user.name=testuser', '-c', 'user.email=test@example.com', 'commit', '--no-gpg-sign', '--allow-empty', '-m', 'initial']);
			fs.writeFileSync(path.join(repositoryPath, 'top.txt'), 'top level');
			fs.mkdirSync(path.join(repositoryPath, 'src', 'feature'), { recursive: true });
			fs.writeFileSync(path.join(repositoryPath, 'src', 'feature', 'new.ts'), 'nested');
			await model.git.exec(repositoryPath, ['stash', 'push', '--include-untracked']);

			const repository = await model.openRepository(repositoryPath, { openIfParent: true });
			assert.ok(repository);
			// Let the initial status check finish before the temporary repository is removed.
			await repository.status();

			const files = await repository.getObjectFiles('stash^3');
			assert.deepStrictEqual(files.map(entry => entry.file), ['src/feature/new.ts', 'top.txt']);
		} finally {
			const repository = model.getRepository(repositoryPath);
			if (repository) {
				model.close(repository);
			}
			await fs.promises.rm(repositoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('reflects working tree changes', async function () {
		await commands.executeCommand('workbench.view.scm');

		const appjs = await open('app.js');
		await type(appjs, ' world');
		await appjs.save();
		await repository.status();

		assert.strictEqual(repository.state.workingTreeChanges.length, 1);
		assert.strictEqual(repository.state.workingTreeChanges[0].uri.path, appjs.uri.path);
		assert.strictEqual(repository.state.workingTreeChanges[0].status, Status.MODIFIED);

		fs.writeFileSync(file('newfile.txt'), '');
		const newfile = await open('newfile.txt');
		await type(newfile, 'hey there');
		await newfile.save();
		await repository.status();

		assert.strictEqual(repository.state.workingTreeChanges.length, 2);
		assert.strictEqual(repository.state.workingTreeChanges[0].uri.path, appjs.uri.path);
		assert.strictEqual(repository.state.workingTreeChanges[0].status, Status.MODIFIED);
		assert.strictEqual(repository.state.workingTreeChanges[1].uri.path, newfile.uri.path);
		assert.strictEqual(repository.state.workingTreeChanges[1].status, Status.UNTRACKED);
	});

	test('opens diff editor', async function () {
		const appjs = uri('app.js');
		await commands.executeCommand('git.openChange', appjs);

		assert(window.activeTextEditor);
		assert.strictEqual(window.activeTextEditor!.document.uri.path, appjs.path);

		assert(window.tabGroups.activeTabGroup.activeTab);
		assert(window.tabGroups.activeTabGroup.activeTab!.input instanceof TabInputTextDiff);
	});

	test('stages correctly', async function () {
		const appjs = uri('app.js');
		const newfile = uri('newfile.txt');

		await repository.add([appjs.fsPath]);

		assert.strictEqual(repository.state.indexChanges.length, 1);
		assert.strictEqual(repository.state.indexChanges[0].uri.path, appjs.path);
		assert.strictEqual(repository.state.indexChanges[0].status, Status.INDEX_MODIFIED);

		assert.strictEqual(repository.state.workingTreeChanges.length, 1);
		assert.strictEqual(repository.state.workingTreeChanges[0].uri.path, newfile.path);
		assert.strictEqual(repository.state.workingTreeChanges[0].status, Status.UNTRACKED);

		await repository.revert([appjs.fsPath]);

		assert.strictEqual(repository.state.indexChanges.length, 0);

		assert.strictEqual(repository.state.workingTreeChanges.length, 2);
		assert.strictEqual(repository.state.workingTreeChanges[0].uri.path, appjs.path);
		assert.strictEqual(repository.state.workingTreeChanges[0].status, Status.MODIFIED);
		assert.strictEqual(repository.state.workingTreeChanges[1].uri.path, newfile.path);
		assert.strictEqual(repository.state.workingTreeChanges[1].status, Status.UNTRACKED);
	});

	test('stages, commits changes and verifies outgoing change', async function () {
		const appjs = uri('app.js');
		const newfile = uri('newfile.txt');

		await repository.add([appjs.fsPath]);
		await repository.commit('second commit');

		assert.strictEqual(repository.state.workingTreeChanges.length, 1);
		assert.strictEqual(repository.state.workingTreeChanges[0].uri.path, newfile.path);
		assert.strictEqual(repository.state.workingTreeChanges[0].status, Status.UNTRACKED);

		assert.strictEqual(repository.state.indexChanges.length, 0);

		await repository.commit('third commit', { all: true });

		assert.strictEqual(repository.state.workingTreeChanges.length, 0);
		assert.strictEqual(repository.state.indexChanges.length, 0);
	});

	test('offers only local commit actions on a detached HEAD', async function () {
		const staged = file('detached.txt');
		await fs.promises.writeFile(staged, 'local change');
		await repository.add([staged]);

		try {
			await repository.checkout((await repository.getCommit('HEAD')).hash);
			const button = getModel().getRepository(repository.rootUri)!.sourceControl.sourceControl.actionButton;
			assert.deepStrictEqual({
				enabled: button?.enabled,
				primary: button?.command.command,
				secondary: button?.secondaryCommands?.map(group => group.map(c => [c.command, c.arguments?.[1]]))
			}, {
				enabled: true,
				primary: 'git.commit',
				secondary: [[['git.commit', null], ['git.commitAmend', null]]]
			});
		} finally {
			await repository.revert([staged]);
			await fs.promises.rm(staged, { force: true });
			await repository.checkout('main');
		}
	});

	suite('staging merge changes', () => {
		const markers = '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n';

		function addConflict(name: string, stages: number[], contents: string) {
			fs.writeFileSync(file(name), contents);
			const blob = cp.execFileSync('git', ['hash-object', '-w', name], { cwd, encoding: 'utf8' }).trim();
			const input = stages.map(stage => `100644 ${blob} ${stage}\t${name}\n`).join('');
			cp.execSync('git update-index --index-info', { cwd, input });
		}

		for (const [side, stage] of [['us', 2], ['them', 3]] as const) {
			test(`confirms the path for a file added by ${side} and leaves it unmerged on cancel`, async () => {
				fs.mkdirSync(file('new'), { recursive: true });
				const warning = sinon.stub(window, 'showWarningMessage').resolves(undefined);
				try {
					addConflict('new/x.py', [stage], 'print(42)\n');
					await repository.status();
					const resource = getModel().getRepository(repository.rootUri)!.mergeChanges[0];
					const index = cp.execSync('git ls-files --stage', { cwd, encoding: 'utf8' });

					await commands.executeCommand('git.stage', resource);
					await commands.executeCommand('git.stageAllMerge', repository.rootUri);
					fs.writeFileSync(file('new/x.py'), markers);
					await commands.executeCommand('git.stage', resource);

					const expectedPath = workspace.asRelativePath(uri('new/x.py'));
					const prompt = [`Stage "${expectedPath}" to accept this path and mark the conflict as resolved?`, { modal: true }, 'Yes'];
					assert.deepStrictEqual({
						warnings: warning.getCalls().map(call => call.args),
						index: cp.execSync('git ls-files --stage', { cwd, encoding: 'utf8' })
					}, { warnings: [prompt, prompt, prompt], index });
				} finally {
					warning.restore();
					cp.execSync('git rm -f -- new/x.py', { cwd });
					await repository.status();
				}
			});
		}

		test('keeps the merge warning for ordinary conflicts and mixed selections', async () => {
			const warning = sinon.stub(window, 'showWarningMessage').resolves(undefined);
			try {
				addConflict('added.txt', [2], 'added\n');
				addConflict('both.txt', [2, 3], markers);
				addConflict('modified.txt', [1, 2, 3], markers);
				await repository.status();
				const [added, bothAdded, modified] = getModel().getRepository(repository.rootUri)!.mergeChanges;

				await commands.executeCommand('git.stage', bothAdded);
				await commands.executeCommand('git.stage', modified);
				await commands.executeCommand('git.stage', added, modified);
				fs.writeFileSync(file('modified.txt'), 'resolved\n');
				await commands.executeCommand('git.stage', added, modified);

				assert.deepStrictEqual(warning.getCalls().map(call => call.args[0]), [
					'Are you sure you want to stage both.txt with merge conflicts?',
					'Are you sure you want to stage modified.txt with merge conflicts?',
					'Are you sure you want to stage 2 files with merge conflicts?',
					'Are you sure you want to stage added.txt with merge conflicts?'
				]);
			} finally {
				warning.restore();
				cp.execSync('git rm -f -- added.txt both.txt modified.txt', { cwd });
				await repository.status();
			}
		});
	});

	test('Commit & Push finishes without waiting for a response to the no-remotes warning', async function () {
		const staged = file('local.txt');
		fs.writeFileSync(staged, 'local change');
		await repository.add([staged]);
		repository.inputBox.value = 'local commit';

		try {
			await commands.executeCommand('git.commit', repository.rootUri, 'git.push');

			const button = getModel().getRepository(repository.rootUri)!.sourceControl.sourceControl.actionButton;
			assert.deepStrictEqual({
				message: (await repository.getCommit('HEAD')).message,
				command: button?.command.command,
				enabled: button?.enabled
			}, { message: 'local commit', command: 'git.publish', enabled: true });
		} finally {
			await commands.executeCommand('notifications.clearAll');
		}
	});

	test('reads non-UTF-8 encoded commit messages as UTF-8', async function () {
		const expectCommitMessage = 'テスト';
		const commitMessage = Buffer.from('a5c6a5b9a5c8', 'hex'); // Encoded in EUC-JP
		const commitMessageFile = file('commit-message.txt');
		const trackedFileName = 'tracked-file.txt';
		const trackedFile = file(trackedFileName);

		let previousCommitEncoding: string | undefined;
		try {
			previousCommitEncoding = cp.execSync('git config i18n.commitEncoding', { cwd, encoding: 'utf8' }).trim();
		} catch {
			previousCommitEncoding = undefined;
		}

		let previousLogOutputEncoding: string | undefined;
		try {
			previousLogOutputEncoding = cp.execSync('git config i18n.logOutputEncoding', { cwd, encoding: 'utf8' }).trim();
		} catch {
			previousLogOutputEncoding = undefined;
		}

		try {
			fs.writeFileSync(commitMessageFile, commitMessage);
			fs.writeFileSync(trackedFile, 'hello\n');
			cp.execSync(`git add ${trackedFileName}`, { cwd });
			cp.execSync('git config i18n.commitEncoding EUC-JP', { cwd });
			cp.execSync('git config i18n.logOutputEncoding EUC-JP', { cwd });
			cp.execSync(`git commit --file "${commitMessageFile}"`, { cwd });

			const [commitLog] = await repository.log({ maxEntries: 1 });

			assert.strictEqual(commitLog.message, expectCommitMessage);

			const commit = await repository.getCommit(commitLog.hash);
			assert.strictEqual(commit.message, expectCommitMessage);

			// Test internal Git/Repository methods that aren't exposed in the public API.
			const testId = 'git-utf8-encoding-test';
			const logger = window.createOutputChannel(testId, { log: true });
			try {
				const iGit = await findGit(['git'], () => true, logger);
				const internalGit = new Git({ gitPath: iGit.path, userAgent: testId, version: iGit.version });
				const dotGit = await internalGit.getRepositoryDotGit(cwd);
				const internalRepository = internalGit.open(cwd, undefined, dotGit, logger);

				const blame = await internalRepository.blame2(trackedFile);
				assert.strictEqual(blame?.length, 1);
				assert.strictEqual(blame[0].subject, expectCommitMessage);

				const fileLog = await internalRepository.logFile(Uri.file(trackedFile));
				assert.strictEqual(fileLog.length, 1);
				assert.strictEqual(fileLog[0].message, expectCommitMessage);

				const changes = await internalRepository.showChanges(commitLog.hash);
				assert(changes.includes(expectCommitMessage));

				const changesBetween = await internalRepository.showChangesBetween(`${commitLog.hash}^`, commitLog.hash);
				assert(changesBetween.includes(expectCommitMessage));
			} finally {
				logger.dispose();
			}
		} finally {
			// Clean up without masking the original failure
			if (fs.existsSync(commitMessageFile)) {
				fs.unlinkSync(commitMessageFile);
			}

			try {
				if (previousCommitEncoding) {
					cp.execSync(`git config i18n.commitEncoding ${previousCommitEncoding}`, { cwd });
				} else {
					cp.execSync('git config --unset i18n.commitEncoding', { cwd });
				}
			} catch {
				// Ignore cleanup errors if the config was never set or already unset.
			}

			try {
				if (previousLogOutputEncoding) {
					cp.execSync(`git config i18n.logOutputEncoding ${previousLogOutputEncoding}`, { cwd });
				} else {
					cp.execSync('git config --unset i18n.logOutputEncoding', { cwd });
				}
			} catch {
				// Ignore cleanup errors if the config was never set or already unset.
			}
		}
	});

	test('stages the resource of the active custom editor', async function () {
		const imageFileName = 'image.png';
		const image = uri(imageFileName);

		// 1x1 transparent PNG
		fs.writeFileSync(image.fsPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));

		try {
			await repository.status();
			assert(repository.state.workingTreeChanges.some(change => change.uri.path === image.path && change.status === Status.UNTRACKED));

			await commands.executeCommand('vscode.open', image);
			assert(window.tabGroups.activeTabGroup.activeTab?.input instanceof TabInputCustom);

			// git.stage without an argument resolves the resource from the active custom editor
			await commands.executeCommand('git.stage');
			assert(repository.state.indexChanges.some(change => change.uri.path === image.path && change.status === Status.INDEX_ADDED));
		} finally {
			// Remove the image so the following tests start from a clean tree
			await commands.executeCommand('workbench.action.closeActiveEditor');
			cp.execSync(`git rm --cached --ignore-unmatch -q ${imageFileName}`, { cwd });
			fs.unlinkSync(image.fsPath);
			await repository.status();
		}
	});

	test('shows staged and unstaged type changes', async function () {
		// Staging a symlink on Windows depends on core.symlinks and elevated permissions
		if (process.platform === 'win32') {
			this.skip();
		}

		const typeChangeFileName = 'typechange.txt';
		const typeChange = uri(typeChangeFileName);

		fs.writeFileSync(typeChange.fsPath, 'hello', 'utf8');
		cp.execSync(`git add ${typeChangeFileName}`, { cwd });
		cp.execSync('git commit -m "add typechange.txt"', { cwd });

		// Replace the regular file with a symlink
		fs.unlinkSync(typeChange.fsPath);
		fs.symlinkSync('index.pug', typeChange.fsPath);

		function getChangesAndActiveDiff() {
			const input = window.tabGroups.activeTabGroup.activeTab?.input;
			assert(input instanceof TabInputTextDiff);

			return {
				indexChanges: repository.state.indexChanges.map(change => ({ path: change.uri.path, status: change.status })),
				workingTreeChanges: repository.state.workingTreeChanges.map(change => ({ path: change.uri.path, status: change.status })),
				original: input.original.toString(),
				modified: input.modified.toString()
			};
		}

		try {
			// The staged diff compares HEAD with the index
			await repository.add([typeChange.fsPath]);
			await commands.executeCommand('git.openChange', typeChange);
			assert.deepStrictEqual(getChangesAndActiveDiff(), {
				indexChanges: [{ path: typeChange.path, status: Status.TYPE_CHANGED }],
				workingTreeChanges: [],
				original: toGitUri(typeChange, 'HEAD').toString(),
				modified: toGitUri(typeChange, '').toString()
			});

			// The unstaged diff compares HEAD with the working tree
			await repository.revert([typeChange.fsPath]);
			await commands.executeCommand('git.openChange', typeChange);
			assert.deepStrictEqual(getChangesAndActiveDiff(), {
				indexChanges: [],
				workingTreeChanges: [{ path: typeChange.path, status: Status.TYPE_CHANGED }],
				original: toGitUri(typeChange, 'HEAD').toString(),
				modified: typeChange.toString()
			});
		} finally {
			// Restore the committed file so the following tests start from a clean tree
			await commands.executeCommand('workbench.action.closeAllEditors');
			cp.execSync(`git checkout HEAD -- ${typeChangeFileName}`, { cwd });
			await repository.status();
		}
	});

	test('checkout with an explicit ref offers to stash, migrate or discard local changes', async function () {
		const ref = { id: 'refs/heads/feature', name: 'feature' };
		const target = file('index.pug');
		await repository.createBranch(ref.name, true);
		fs.writeFileSync(target, 'feature');
		await repository.commit('change on feature', { all: true });
		await repository.checkout('main');
		fs.writeFileSync(target, 'local edit');
		await repository.status();

		const sandbox = sinon.createSandbox();
		try {
			const error = sandbox.stub(window, 'showErrorMessage').resolves(undefined);
			const warning = sandbox.stub(window, 'showWarningMessage').resolves(undefined);

			await commands.executeCommand('git.checkout', repository, ref.name);
			await commands.executeCommand('git.repositories.checkout', repository.rootUri, ref);
			await commands.executeCommand('git.graph.checkout', repository.rootUri, { references: [ref] }, ref.id);

			const prompt = ['Your local changes would be overwritten by checkout.', { modal: true }, 'Stash & Checkout', 'Migrate Changes', 'Force Checkout'];
			assert.deepStrictEqual({
				errors: error.getCalls().map(call => call.args[0]),
				warnings: warning.getCalls().map(call => call.args),
				branch: repository.state.HEAD?.name,
				content: fs.readFileSync(target, 'utf8')
			}, {
				errors: [],
				warnings: [prompt, prompt, prompt],
				branch: 'main',
				content: 'local edit'
			});
		} finally {
			sandbox.restore();
			cp.execSync('git checkout -- index.pug', { cwd });
			await repository.deleteBranch(ref.name, true);
		}
	});

	// diabled because of https://github.com/microsoft/vscode/issues/327142
	test.skip('opens notebook diff and file from active notebook editor', async function () {
		const committed = JSON.stringify({ cells: [{ cell_type: 'code', source: ['x = 1'], metadata: {}, outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 5 });
		fs.writeFileSync(file('notebook.ipynb'), committed);
		await repository.add([file('notebook.ipynb')]);
		await repository.commit('add notebook');

		fs.writeFileSync(file('notebook.ipynb'), committed.replace('x = 1', 'x = 2'));
		await repository.status();

		try {
			const notebook = await workspace.openNotebookDocument(uri('notebook.ipynb'));
			await window.showNotebookDocument(notebook);

			// git.openChange without an argument resolves the resource from the active notebook editor
			await commands.executeCommand('git.openChange');
			assert(window.tabGroups.activeTabGroup.activeTab?.input instanceof TabInputNotebookDiff);

			// git.openFile toggles back to the notebook from the active notebook diff editor
			await commands.executeCommand('git.openFile');
			assert(window.tabGroups.activeTabGroup.activeTab?.input instanceof TabInputNotebook);
		} finally {
			// Restore the committed content so the following tests start from a clean tree
			fs.writeFileSync(file('notebook.ipynb'), committed);
			await repository.status();
		}
	});

	test('does not stage a revert of the previous commit (#64027)', async function () {
		const name = 'stage-range.txt';
		const { editor } = await openChanged(name, '1\n2\n3\n4\n5\n6\n', '1x\n2\n3\n4\n5\n6x\n');
		await waitForDiff(editor, 2);
		editor.selection = new Selection(0, 0, 0, 0);
		await commands.executeCommand('git.stageSelectedRanges');
		await repository.commit('stage first region');

		await waitForDiff(editor, 1);
		editor.selection = new Selection(5, 0, 5, 0);
		await commands.executeCommand('git.stageSelectedRanges');
		assert.strictEqual(staged(name), '1x\n2\n3\n4\n5\n6x\n');

		await repository.commit('stage second region');
	});

	test('does not stage a change at outdated line numbers', async function () {
		const name = 'stage-moved.txt';
		const { doc, editor } = await openChanged(name, '1\n2\n3\n4\n5\n6\n', 'A\n1\n2\n3\n4\n5\n6x\n');
		await waitForDiff(editor, 2);
		const changes = toLineChanges(getWorkingTreeDiffInformation(editor)!);
		await commands.executeCommand('git.stageChange', doc.uri, changes, 0);

		// Staging line A moved line 6 down in the index, before its document and the changes are updated
		await commands.executeCommand('git.stageChange', doc.uri, changes, 1);
		const beforeUpdate = staged(name);
		await waitForDiff(editor, 1);
		await commands.executeCommand('git.stageChange', doc.uri, changes, 1);
		const afterUpdate = staged(name);

		editor.selection = new Selection(6, 0, 6, 0);
		await commands.executeCommand('git.stageSelectedRanges');

		assert.deepStrictEqual({ beforeUpdate, afterUpdate, updated: staged(name) }, { beforeUpdate: 'A\n1\n2\n3\n4\n5\n6\n', afterUpdate: 'A\n1\n2\n3\n4\n5\n6\n', updated: 'A\n1\n2\n3\n4\n5\n6x\n' });
		await repository.commit('stage both changes');
	});

	test('does not revert a change at outdated line numbers', async function () {
		const { doc, editor } = await openChanged('revert-moved.txt', 'function f() {\n\tif (a) {\n\t\tfoo();\n\t}\n}\n', 'function f() {\n\tif (a) {\n\t}\n};\n');
		await waitForDiff(editor, 2);
		const changes = toLineChanges(getWorkingTreeDiffInformation(editor)!);
		await commands.executeCommand('git.stageChange', doc.uri, changes, 0);

		await commands.executeCommand('git.revertChange', doc.uri, changes, 1);
		const beforeUpdate = doc.getText();
		await waitForDiff(editor, 1);
		await commands.executeCommand('git.revertChange', doc.uri, changes, 1);
		const afterUpdate = doc.getText();

		editor.selection = new Selection(3, 0, 3, 0);
		await commands.executeCommand('git.revertSelectedRanges');

		assert.deepStrictEqual({ beforeUpdate, afterUpdate, updated: doc.getText() }, { beforeUpdate: 'function f() {\n\tif (a) {\n\t}\n};\n', afterUpdate: 'function f() {\n\tif (a) {\n\t}\n};\n', updated: 'function f() {\n\tif (a) {\n\t}\n}\n' });
		await repository.commit('stage the deletion');
	});

	test('stages and reverts a change of the quick diff while a diff editor of the file is open', async function () {
		const name = 'quick-diff-change.txt';
		const { doc } = await openChanged(name, '1\n2\n3\n', '1\n 2\n3\nX\n');
		await commands.executeCommand('git.openChange', doc.uri);
		const editor = await window.showTextDocument(doc, ViewColumn.Beside);

		// The diff editor, opened first, ignores the whitespace change that the quick diff passes
		await waitForDiff(editor, 2);
		await commands.executeCommand('git.stageChange', doc.uri, toLineChanges(getWorkingTreeDiffInformation(editor)!), 1);
		assert.strictEqual(staged(name), '1\n2\n3\nX\n');

		await waitForDiff(editor, 1);
		await commands.executeCommand('git.revertChange', doc.uri, toLineChanges(getWorkingTreeDiffInformation(editor)!), 0);
		assert.strictEqual(doc.getText(), '1\n2\n3\nX\n');

		await repository.commit('stage the added line');
	});

	test('does not unstage a change at outdated line numbers', async function () {
		const name = 'unstage-moved.txt';
		const { doc, editor } = await openChanged(name, '1\n2\n3\n4\n5\n6\n', 'A\n1\n2\n3\n4\n5\n6x\n');
		cp.execSync(`git add ${name}`, { cwd });
		await repository.status();
		await waitForDiff(editor, 0);
		await waitForDiff(editor, 2, getWorkingTreeAndIndexDiffInformation);
		const changes = toLineChanges(getWorkingTreeAndIndexDiffInformation(editor)!);
		await commands.executeCommand('git.unstageChange', doc.uri, changes, 0);

		// Unstaging line A moved line 6 up in the index, before its document and the changes are updated
		await commands.executeCommand('git.unstageChange', doc.uri, changes, 1);
		const beforeUpdate = staged(name);
		await waitForDiff(editor, 1);
		await commands.executeCommand('git.unstageChange', doc.uri, changes, 1);

		assert.deepStrictEqual({ beforeUpdate, updated: staged(name) }, { beforeUpdate: '1\n2\n3\n4\n5\n6x\n', updated: '1\n2\n3\n4\n5\n6\n' });
		await repository.commit('commit the changes', { all: true });
	});

	test('does not unstage selected ranges at outdated line numbers', async function () {
		const name = 'unstage-ranges-moved.txt';
		const { doc } = await openChanged(name, '1\n2\n3\n4\n5\n6\n', 'A\n1\n2\n3\n4\n5\n6x\n');
		cp.execSync(`git add ${name}`, { cwd });
		await repository.status();
		await commands.executeCommand('vscode.diff', toGitUri(doc.uri, 'HEAD'), toGitUri(doc.uri, ''), 'staged');
		const editor = window.activeTextEditor!;
		await waitForDiff(editor, 2, getIndexDiffInformation);
		editor.selection = new Selection(0, 0, 0, 0);
		await commands.executeCommand('git.unstageSelectedRanges');

		// Unstaging line A moved line 6 up in the index, before its document and the changes are updated
		editor.selection = new Selection(6, 0, 6, 0);
		await commands.executeCommand('git.unstageSelectedRanges');
		const beforeUpdate = staged(name);
		await waitForDiff(editor, 1, getIndexDiffInformation);
		editor.selection = new Selection(5, 0, 5, 0);
		await commands.executeCommand('git.unstageSelectedRanges');

		assert.deepStrictEqual({ beforeUpdate, updated: staged(name) }, { beforeUpdate: '1\n2\n3\n4\n5\n6x\n', updated: '1\n2\n3\n4\n5\n6\n' });
		await repository.commit('commit the changes', { all: true });
	});

	test('does not stage changes computed before the index changed', async function () {
		const stageAfterIndexDocumentUpdate = async (name: string, editorKind: 'text' | 'diff' | 'new') => {
			const { doc } = await openChanged(name, '1\n2\n3\n4\n5\n6\n', 'A\n1\n2\n3\n4\n5\n6x\n');
			if (editorKind === 'diff') {
				await commands.executeCommand('git.openChange', doc.uri);
			}

			let editor = window.activeTextEditor!;
			await waitForDiff(editor, 2);
			const original = await workspace.openTextDocument(getWorkingTreeDiffInformation(editor)!.original!);
			const originalChanged = eventToPromise(filterEvent(workspace.onDidChangeTextDocument, e => e.document === original));
			editor.selection = new Selection(0, 0, 0, 0);
			await commands.executeCommand('git.stageSelectedRanges');

			// The document of the index is updated before the changes are, also those of an editor opened meanwhile
			await originalChanged;
			if (editorKind === 'new') {
				editor = await window.showTextDocument(doc, ViewColumn.Two);
				if (!getWorkingTreeDiffInformation(editor)) {
					await eventToPromise(filterEvent(window.onDidChangeTextEditorDiffInformation, e => e.textEditor === editor && !!getWorkingTreeDiffInformation(editor)));
				}
			}

			editor.selection = new Selection(6, 0, 6, 0);
			await commands.executeCommand('git.stageSelectedRanges');
			return staged(name);
		};

		const inTextEditor = await stageAfterIndexDocumentUpdate('stage-index-text.txt', 'text');
		const inDiffEditor = await stageAfterIndexDocumentUpdate('stage-index-diff.txt', 'diff');
		const inNewEditor = await stageAfterIndexDocumentUpdate('stage-index-new.txt', 'new');

		assert.deepStrictEqual({ inTextEditor, inDiffEditor, inNewEditor }, { inTextEditor: 'A\n1\n2\n3\n4\n5\n6\n', inDiffEditor: 'A\n1\n2\n3\n4\n5\n6\n', inNewEditor: 'A\n1\n2\n3\n4\n5\n6\n' });
		await repository.commit('stage the files', { all: true });
	});

	test('stages a change after the index changed without changing the changes', async function () {
		const name = 'stage-same-changes.txt';
		const { editor } = await openChanged(name, '1\n2\n3\n', '1\n2\nx\n');
		await waitForDiff(editor, 1);
		const original = await workspace.openTextDocument(getWorkingTreeDiffInformation(editor)!.original!);
		const originalChanged = eventToPromise(filterEvent(workspace.onDidChangeTextDocument, e => e.document === original));
		const blob = cp.execSync('git hash-object -w --stdin', { cwd, input: '1\n2\ny\n' }).toString().trim();
		cp.execSync(`git update-index --cacheinfo 100644,${blob},${name}`, { cwd });
		await repository.status();
		await originalChanged;

		await waitForDiff(editor, 1);
		editor.selection = new Selection(2, 0, 2, 0);
		await commands.executeCommand('git.stageSelectedRanges');
		assert.strictEqual(staged(name), '1\n2\nx\n');

		await repository.commit('stage the change');
	});

	test('a closed repository runs the operations of an extension that still holds it', async function () {
		const model = getModel();
		const repositoryPath = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		cp.execSync('git init -b main', { cwd: repositoryPath });
		cp.execSync('git -c user.name=testuser -c user.email=monacotools@example.com commit --allow-empty -m "initial commit"', { cwd: repositoryPath });

		try {
			const apiRepository = (await git.openRepository(Uri.file(repositoryPath)))!;
			apiRepository.inputBox.value = 'draft';

			const onDidCloseRepository = eventToPromise(git.onDidCloseRepository);
			model.close(model.getRepository(repositoryPath)!);
			const closedRepository = await onDidCloseRepository;

			await apiRepository.status();
			const commit = await apiRepository.getCommit('HEAD');
			assert.deepStrictEqual(
				{ repositories: git.repositories.map(r => r.rootUri.fsPath), closedInputBox: closedRepository.inputBox.value, message: commit.message },
				{ repositories: [cwd], closedInputBox: 'draft', message: 'initial commit' });
		} finally {
			// On Windows, the closed repository's watchers can hold the folder for a moment
			await fs.promises.rm(repositoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('reports branch and detached worktree refs in a reftable repository', async function () {
		const model = getModel();
		if (model.git.compareGitVersionTo('2.45.0') < 0) {
			this.skip();
		}

		const base = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		const parentPath = path.join(base, 'parent');
		const worktreePath = path.join(base, '.git-worktrees', 'linked checkout');
		const worktrees = async (repository: Repository) => {
			await repository.status();
			return repository.state.worktrees.map(({ ref, detached, main }) => ({ ref, detached, main }));
		};

		try {
			await model.git.exec(base, ['init', '--ref-format=reftable', '-b', 'main', parentPath]);
			const parent = await git.openRepository(Uri.file(parentPath));
			assert.ok(parent);
			const unborn = await worktrees(parent);

			await model.git.exec(parentPath, ['-c', 'user.name=testuser', '-c', 'user.email=test@example.com', 'commit', '--no-gpg-sign', '--allow-empty', '-m', 'initial']);
			await model.git.exec(parentPath, ['worktree', 'add', '-b', 'feature', worktreePath]);
			const attached = await worktrees(parent);

			await model.git.exec(worktreePath, ['checkout', '--detach']);
			const linked = await git.openRepository(Uri.file(worktreePath));
			assert.ok(linked);
			const main = { ref: 'refs/heads/main', detached: false, main: true };
			assert.deepStrictEqual({ unborn, attached, detached: await worktrees(linked) }, {
				unborn: [main],
				attached: [main, { ref: 'refs/heads/feature', detached: false, main: false }],
				detached: [main, { ref: (await linked.getCommit('HEAD')).hash, detached: true, main: false }]
			});
		} finally {
			for (const repositoryPath of [worktreePath, parentPath]) {
				const repository = model.getRepository(repositoryPath);
				if (repository) {
					model.close(repository);
				}
			}
			await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('closing a parent repository closes its worktree', async function () {
		const model = getModel();

		// The worktree finds its parent by the path of the common .git folder, which git reports in full. Unlike
		// fs.realpathSync, the native real path also expands Windows short names such as RUNNER~1.
		const base = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		const parentPath = path.join(base, 'parent');
		const worktreePath = path.join(base, 'worktree');
		fs.mkdirSync(parentPath);
		cp.execSync('git init -b main', { cwd: parentPath });
		cp.execSync('git -c user.name=testuser -c user.email=monacotools@example.com commit --allow-empty -m "initial commit"', { cwd: parentPath });
		cp.execSync(`git worktree add -b worktree "${worktreePath}"`, { cwd: parentPath });

		try {
			const parentRepository = (await git.openRepository(Uri.file(parentPath)))!;
			const worktreeRepository = (await git.openRepository(Uri.file(worktreePath)))!;
			const worktreeFoundParent = model.getRepository(worktreeRepository.rootUri)!.sourceControl.parentRoot !== undefined;

			// The worktree closes while its parent is still open. Compare URIs rather than paths, because on
			// Windows Uri.fsPath lowercases the drive letter.
			const parentOpenWhenWorktreeCloses: boolean[] = [];
			const listener = git.onDidCloseRepository(r => {
				if (r.rootUri.toString() === worktreeRepository.rootUri.toString()) {
					parentOpenWhenWorktreeCloses.push(git.getRepository(parentRepository.rootUri) !== null);
				}
			});
			model.close(model.getRepository(parentRepository.rootUri)!);
			listener.dispose();

			// An extension that still holds the worktree can run operations on it
			const commit = await worktreeRepository.getCommit('HEAD');
			assert.deepStrictEqual(
				{ worktreeFoundParent, repositories: git.repositories.map(r => r.rootUri.fsPath), parentOpenWhenWorktreeCloses, message: commit.message },
				{ worktreeFoundParent: true, repositories: [cwd], parentOpenWhenWorktreeCloses: [true], message: 'initial commit' });
		} finally {
			// On Windows, the closed repositories' watchers can hold the folder for a moment
			await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('autofetch waits for local changes to appear when opening a repository', async function () {
		if (env.isMeteredConnection) {
			this.skip();
		}

		const model = getModel();
		const config = workspace.getConfiguration('git');
		const previous = config.inspect<boolean | 'all'>('autofetch')?.globalValue;
		const repositoryPath = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		const sandbox = sinon.createSandbox();
		const changesAtFetch = Promise.withResolvers<string[]>();
		// On Windows, the test and extension can load separate copies of the Repository class.
		const listener = model.onDidOpenRepository(repository => {
			if (!pathEquals(repository.root, repositoryPath)) {
				return;
			}

			sandbox.stub(repository, 'whenIdleAndFocused').resolves();
			sandbox.stub(repository, 'fetchDefault').callsFake(async () => {
				changesAtFetch.resolve(repository.workingTreeChanges.map(r => path.basename(r.resourceUri.fsPath)));
			});
		});
		try {
			await model.git.exec(repositoryPath, ['init', '-b', 'main']);
			await fs.promises.writeFile(path.join(repositoryPath, 'untracked.txt'), 'new');
			sandbox.stub(model.getRepository(cwd)!, 'fetchDefault').resolves();
			await config.update('autofetch', true, ConfigurationTarget.Global);

			assert.ok(await git.openRepository(Uri.file(repositoryPath)));
			const timeout = setTimeout(() => changesAtFetch.reject(new Error('Timed out waiting for autofetch')), 10000);
			assert.deepStrictEqual(await changesAtFetch.promise.finally(() => clearTimeout(timeout)), ['untracked.txt']);
		} finally {
			listener.dispose();
			const repository = model.getRepository(repositoryPath);
			if (repository) {
				model.close(repository);
			}
			sandbox.restore();
			await config.update('autofetch', previous, ConfigurationTarget.Global);
			await fs.promises.rm(repositoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('autofetch starts without another status when workspace trust is granted after status', async function () {
		if (env.isMeteredConnection) {
			this.skip();
		}

		const model = getModel();
		const repository = model.getRepository(cwd)!;
		const config = workspace.getConfiguration('git');
		const previous = config.inspect<boolean | 'all'>('autofetch')?.globalValue;
		const grantTrust = new EventEmitter<void>();
		const trust = { isTrusted: false, onDidGrantWorkspaceTrust: grantTrust.event };
		const fetch = sinon.stub(repository, 'fetchDefault').resolves();
		const autoFetcher = new AutoFetcher(repository, model.workspaceState, trust);
		try {
			await config.update('autofetch', true, ConfigurationTarget.Global);
			await repository.status();
			const beforeTrust = autoFetcher.enabled;
			trust.isTrusted = true;
			grantTrust.fire();
			assert.deepStrictEqual({ beforeTrust, afterTrust: autoFetcher.enabled }, { beforeTrust: false, afterTrust: true });
		} finally {
			autoFetcher.dispose();
			grantTrust.dispose();
			await config.update('autofetch', previous, ConfigurationTarget.Global);
			fetch.restore();
		}
	});

	test('the source control shows the status, commit messages and visibility of its repository', async function () {
		const model = getModel();
		const repositoryPath = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		const runGit = (command: string) => cp.execSync(`git ${command}`, { cwd: repositoryPath, stdio: 'pipe' });
		runGit('init -b main');
		runGit('config user.name testuser');
		runGit('config user.email monacotools@example.com');
		runGit('config commit.gpgsign false');
		fs.writeFileSync(path.join(repositoryPath, 'modified.txt'), 'one\n');
		fs.writeFileSync(path.join(repositoryPath, 'staged.txt'), 'one\n');
		fs.writeFileSync(path.join(repositoryPath, 'conflict.txt'), 'base\n');
		runGit('add .');
		runGit('commit -m "initial commit"');
		fs.writeFileSync(path.join(repositoryPath, 'modified.txt'), 'two\n');
		fs.writeFileSync(path.join(repositoryPath, 'staged.txt'), 'two\n');
		runGit('add staged.txt');
		fs.writeFileSync(path.join(repositoryPath, 'untracked.txt'), 'new\n');

		try {
			const apiRepository = (await git.openRepository(Uri.file(repositoryPath)))!;
			const repository = model.getRepository(repositoryPath)!;
			const resources = (group: { resourceStates: { resourceUri: Uri; type: number }[] }) => group.resourceStates.map(r => `${path.basename(r.resourceUri.fsPath)}:${r.type}`).sort();

			// Core puts the commit template into an empty input box on its own, so the input box is read only after
			// the extension wrote it
			const read = (withInputBox: boolean) => ({
				merge: resources(repository.sourceControl.mergeGroup),
				index: resources(repository.sourceControl.indexGroup),
				workingTree: resources(repository.sourceControl.workingTreeGroup),
				untracked: resources(repository.sourceControl.untrackedGroup),
				count: repository.sourceControl.sourceControl.count,
				commitTemplate: repository.sourceControl.sourceControl.commitTemplate,
				...withInputBox ? { inputBox: repository.sourceControl.sourceControl.inputBox.value } : {},
				// Commit hashes depend on the time of the commits
				statusBarCommands: repository.sourceControl.sourceControl.statusBarCommands?.map(c => c.title.replace(/\b[0-9a-f]{8}\b/, '<commit>')),
				actionButton: repository.sourceControl.sourceControl.actionButton?.command.title
			});

			// The main thread sends each input box value back, and a value that arrives late overwrites a newer one. A
			// round trip to the main thread makes sure that it sent back the last value before the next step changes
			// the input box.
			const waitForInputBox = async () => { await commands.getCommands(); };

			const actual: Record<string, ReturnType<typeof read> & { inputBoxEnabled?: boolean[] }> = {};
			await apiRepository.status();
			actual.opened = read(false);

			apiRepository.inputBox.value = 'draft';
			await waitForInputBox();
			const inputBoxEnabled: boolean[] = [];
			const operationsListener = model.getRepository(repositoryPath)!.onDidChangeOperations(() => {
				if (inputBoxEnabled.at(-1) !== repository.sourceControl.sourceControl.inputBox.enabled) {
					inputBoxEnabled.push(repository.sourceControl.sourceControl.inputBox.enabled);
				}
			});
			await apiRepository.commit('second commit');
			operationsListener.dispose();
			actual.committed = { ...read(true), inputBoxEnabled };
			await waitForInputBox();

			runGit('add .');
			runGit('commit -m "work in progress"');
			runGit('checkout -b topic');
			fs.writeFileSync(path.join(repositoryPath, 'conflict.txt'), 'topic\n');
			runGit('commit -am "topic change"');
			runGit('checkout main');
			fs.writeFileSync(path.join(repositoryPath, 'conflict.txt'), 'main\n');
			runGit('commit -am "main change"');
			runGit('checkout topic');
			assert.throws(() => runGit('rebase main'));
			await apiRepository.status();
			actual.rebasing = read(true);
			await waitForInputBox();

			runGit('rebase --abort');
			await apiRepository.status();
			actual.rebaseAborted = read(true);

			fs.writeFileSync(path.join(repositoryPath, '.git', 'template.txt'), 'subject from template\n');
			runGit('config commit.template .git/template.txt');
			await apiRepository.status();
			actual.template = read(false);

			const empty = { merge: [], index: [], workingTree: [], untracked: [], count: 0, commitTemplate: '' };
			const onTopic = { ...empty, statusBarCommands: ['$(git-branch) topic', '$(cloud-upload)'], actionButton: '$(cloud-upload) Publish Branch' };
			assert.deepStrictEqual(actual, {
				opened: {
					...empty,
					index: [`staged.txt:${Status.INDEX_MODIFIED}`],
					workingTree: [`modified.txt:${Status.MODIFIED}`, `untracked.txt:${Status.UNTRACKED}`],
					count: 3,
					statusBarCommands: ['$(git-branch-staged-changes) main*+', '$(cloud-upload)'],
					actionButton: '$(check) Commit'
				},
				committed: {
					...empty,
					workingTree: [`modified.txt:${Status.MODIFIED}`, `untracked.txt:${Status.UNTRACKED}`],
					count: 2,
					inputBox: '',
					statusBarCommands: ['$(git-branch-changes) main*', '$(cloud-upload)'],
					actionButton: '$(check) Commit',
					inputBoxEnabled: [false, true]
				},
				rebasing: {
					...empty,
					merge: [`conflict.txt:${Status.BOTH_MODIFIED}`],
					count: 1,
					commitTemplate: 'topic change',
					inputBox: 'topic change',
					statusBarCommands: ['$(git-commit) <commit>! (Rebasing)', '$(cloud-upload)'],
					actionButton: '$(check) Continue'
				},
				rebaseAborted: { ...onTopic, inputBox: '' },
				template: { ...onTopic, commitTemplate: 'subject from template' }
			});
		} finally {
			const repository = model.getRepository(repositoryPath);
			if (repository) {
				model.close(repository);
			}
			// On Windows, the closed repository's watchers can hold the folder for a moment
			await fs.promises.rm(repositoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('a detached repository keeps its status and commit message, and once attached again shows them at once and then the changes made meanwhile', async function () {
		const model = getModel();
		const repositoryPath = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		const runGit = (command: string) => cp.execSync(`git ${command}`, { cwd: repositoryPath, stdio: 'pipe' });
		runGit('init -b main');
		runGit('config user.name testuser');
		runGit('config user.email monacotools@example.com');
		runGit('config commit.gpgsign false');
		fs.writeFileSync(path.join(repositoryPath, 'modified.txt'), 'one\n');
		runGit('add .');
		runGit('commit -m "initial commit"');
		fs.writeFileSync(path.join(repositoryPath, 'modified.txt'), 'two\n');

		try {
			const apiRepository = (await git.openRepository(Uri.file(repositoryPath)))!;
			await apiRepository.status();
			const repository = model.getRepository(repositoryPath)!;
			const detachedSourceControl = repository.sourceControl;
			const changes = () => repository.sourceControl.workingTreeGroup.resourceStates.map(r => path.basename(r.resourceUri.fsPath)).sort();
			const buttons = () => ({
				actionButton: repository.sourceControl.sourceControl.actionButton?.command.title,
				statusBarCommands: repository.sourceControl.sourceControl.statusBarCommands?.map(c => c.title)
			});
			const beforeDetach = buttons();

			repository.sourceControl.inputBox.value = 'draft';
			repository.detach();
			fs.writeFileSync(path.join(repositoryPath, 'untracked.txt'), 'new\n');
			// Longer than file changes take to run git status
			await new Promise(resolve => setTimeout(resolve, 2000));
			const whileDetached = repository.workingTreeChanges.map(r => path.basename(r.resourceUri.fsPath)).sort();

			repository.attach();
			const attachedAgain = { changes: changes(), commitMessage: repository.sourceControl.inputBox.value, ...buttons() };
			const deadline = Date.now() + 10000;
			while (!repository.workingTreeChanges.some(r => path.basename(r.resourceUri.fsPath) === 'untracked.txt') && Date.now() < deadline) {
				await Promise.race([eventToPromise(repository.onDidRunGitStatus), new Promise(resolve => setTimeout(resolve, 1000))]);
			}

			const refreshed = changes();

			// A commit through the API while detached resets the commit message, as it does while attached
			repository.sourceControl.inputBox.value = 'second draft';
			repository.detach();
			await apiRepository.commit('second commit', { all: true });
			repository.attach();
			const committedWhileDetached = repository.sourceControl.inputBox.value;

			assert.deepStrictEqual(
				{ beforeDetach, whileDetached, attachedAgain, refreshed, newSourceControl: repository.sourceControl !== detachedSourceControl, committedWhileDetached },
				{ beforeDetach, whileDetached: ['modified.txt'], attachedAgain: { changes: ['modified.txt'], commitMessage: 'draft', ...beforeDetach }, refreshed: ['modified.txt', 'untracked.txt'], newSourceControl: true, committedWhileDetached: '' });
			assert.ok(beforeDetach.actionButton && beforeDetach.statusBarCommands?.length, JSON.stringify(beforeDetach));
		} finally {
			model.close(model.getRepository(repositoryPath)!);
			// On Windows, the closed repository's watchers can hold the folder for a moment
			await fs.promises.rm(repositoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('a repository that a switch detached is not in the git API until an open attaches it and returns it', async function () {
		const model = getModel();
		const repositoryPath = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		const runGit = (command: string) => cp.execSync(`git ${command}`, { cwd: repositoryPath, stdio: 'pipe' });
		runGit('init -b main');
		runGit('config user.name testuser');
		runGit('config user.email monacotools@example.com');
		runGit('config commit.gpgsign false');
		fs.writeFileSync(path.join(repositoryPath, 'modified.txt'), 'one\n');
		runGit('add .');
		runGit('commit -m "initial commit"');
		fs.writeFileSync(path.join(repositoryPath, 'modified.txt'), 'two\n');

		const events: string[] = [];
		const listeners = [
			git.onDidOpenRepository(r => events.push(`open ${path.basename(r.rootUri.fsPath)}`)),
			git.onDidCloseRepository(r => events.push(`close ${path.basename(r.rootUri.fsPath)}`))
		];
		try {
			// Outside the workspace, so it opens as a repository in a parent folder would
			const repository = (await model.openRepository(repositoryPath, { openIfParent: true }))!;
			await repository.status();

			// A switch of a workspace folder location away from the repository's location detaches it. The location that it
			// switches to does not exist, so nothing opens there.
			const away = Uri.file(`${repositoryPath}-away`);
			await model.workspaceFolderRepositories.switchFolderLocations([{ from: { uri: Uri.file(repositoryPath), name: 'here', index: 0 }, to: { uri: away, name: 'away', index: 0 } }]);
			const state = () => ({ isAttached: repository.isAttached, inApi: git.getRepository(Uri.file(repositoryPath)) !== null });
			const detached = { ...state(), changes: repository.workingTreeChanges.map(r => path.basename(r.resourceUri.fsPath)) };

			// As a visible editor's folder or a folder scan opens it
			const openedAgain = await model.openRepository(repositoryPath);
			const afterOpen = { ...state(), sameRepository: openedAgain === repository };

			const apiRepository = await git.openRepository(Uri.file(repositoryPath));
			const openedAttached = await model.openRepository(repositoryPath);
			const afterAttachedOpens = { sameRepository: openedAttached === repository, changes: apiRepository?.state.workingTreeChanges.map(c => path.basename(c.uri.fsPath)) };

			const name = path.basename(repositoryPath);
			assert.deepStrictEqual({ detached, afterOpen, afterAttachedOpens, events }, {
				detached: { isAttached: false, inApi: false, changes: ['modified.txt'] },
				afterOpen: { isAttached: true, inApi: true, sameRepository: true },
				afterAttachedOpens: { sameRepository: true, changes: ['modified.txt'] },
				events: [`open ${name}`, `close ${name}`, `open ${name}`]
			});
		} finally {
			listeners.forEach(l => l.dispose());
			const repository = model.getRepository(repositoryPath);
			if (repository) {
				model.close(repository);
			}
			// On Windows, the closed repository's watchers can hold the folder for a moment
			await fs.promises.rm(repositoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('a repository object of an extension uses the source control that is shown, also after a detach and attach, and while detached', async function () {
		const model = getModel();
		const repositoryPath = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		cp.execSync('git init -b main', { cwd: repositoryPath });

		try {
			const apiRepository = (await git.openRepository(Uri.file(repositoryPath)))!;
			const repository = model.getRepository(repositoryPath)!;
			repository.detach();
			repository.attach();

			apiRepository.inputBox.value = 'written by the extension';
			const written = repository.sourceControl.inputBox.value;
			repository.sourceControl.inputBox.value = 'typed by the user';
			const read = apiRepository.inputBox.value;

			// As an extension that generates a commit message while a switch of the workspace folder detached the repository
			repository.detach();
			apiRepository.inputBox.value = 'written while detached';
			const readWhileDetached = apiRepository.inputBox.value;
			repository.attach();
			const shownOnceAttached = repository.sourceControl.inputBox.value;

			assert.deepStrictEqual({ written, read, readWhileDetached, shownOnceAttached }, {
				written: 'written by the extension',
				read: 'typed by the user',
				readWhileDetached: 'written while detached',
				shownOnceAttached: 'written while detached'
			});
		} finally {
			const repository = model.getRepository(repositoryPath);
			if (repository) {
				model.close(repository);
			}
			// On Windows, the closed repository's watchers can hold the folder for a moment
			await fs.promises.rm(repositoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	test('a worktree attached as the repository of a workspace folder location is not shown under its main repository', async function () {
		const model = getModel();
		const base = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-smoke-')));
		const parentPath = path.join(base, 'parent');
		const worktreePath = path.join(base, 'worktree');
		fs.mkdirSync(parentPath);
		cp.execSync('git init -b main', { cwd: parentPath });
		cp.execSync('git -c user.name=testuser -c user.email=monacotools@example.com commit --allow-empty -m "initial commit"', { cwd: parentPath });
		cp.execSync(`git worktree add -b worktree "${worktreePath}"`, { cwd: parentPath });

		try {
			await git.openRepository(Uri.file(parentPath));
			const worktreeRepository = (await git.openRepository(Uri.file(worktreePath)))!;
			const worktree = model.getRepository(worktreeRepository.rootUri)!;
			const parentRootWhenOpened = worktree.sourceControl.parentRoot;

			// A switch of a workspace folder to the worktree attaches it this way, see `Model.applyRepositoryChanges`
			worktree.detach();
			worktree.attach(true);

			assert.deepStrictEqual(
				{ parentRootWhenOpened, parentRootAsFolderLocation: worktree.sourceControl.parentRoot },
				{ parentRootWhenOpened: parentPath, parentRootAsFolderLocation: undefined });
		} finally {
			for (const repositoryPath of [worktreePath, parentPath]) {
				const repository = model.getRepository(repositoryPath);
				if (repository) {
					model.close(repository);
				}
			}
			// On Windows, the closed repositories' watchers can hold the folder for a moment
			await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	// diabled because of https://github.com/microsoft/vscode/issues/327142
	test.skip('rename/delete conflict', async function () {
		await commands.executeCommand('workbench.view.scm');

		const appjs = file('app.js');
		const renamejs = file('rename.js');

		await repository.createBranch('test', true);

		// Delete file (test branch)
		fs.unlinkSync(appjs);
		await repository.commit('commit on test', { all: true });

		await repository.checkout('main');

		// Rename file (main branch)
		fs.renameSync(appjs, renamejs);
		await repository.commit('commit on main', { all: true });

		try {
			await repository.merge('test');
		} catch (e) { }

		assert.strictEqual(repository.state.mergeChanges.length, 1);
		assert.strictEqual(repository.state.mergeChanges[0].status, Status.DELETED_BY_THEM);

		assert.strictEqual(repository.state.workingTreeChanges.length, 0);
		assert.strictEqual(repository.state.indexChanges.length, 0);
	});

	for (const enableSmartCommit of [false, true]) {
		test(`commits a merge whose resolution matches HEAD without staging unrelated changes (enableSmartCommit: ${enableSmartCommit})`, async function () {
			const conflictFile = `conflict-${enableSmartCommit}.txt`;
			const branch = `merge-feature-${enableSmartCommit}`;
			const config = workspace.getConfiguration('git');
			await config.update('enableSmartCommit', enableSmartCommit, ConfigurationTarget.Global);

			try {
				fs.writeFileSync(file(conflictFile), 'base\n', 'utf8');
				cp.execSync(`git add ${conflictFile}`, { cwd });
				cp.execSync(`git commit -m "add ${conflictFile}" -- ${conflictFile}`, { cwd });

				cp.execSync(`git checkout -b ${branch}`, { cwd });
				fs.writeFileSync(file(conflictFile), 'feature\n', 'utf8');
				cp.execSync(`git commit -m "feature" -- ${conflictFile}`, { cwd });

				cp.execSync('git checkout main', { cwd });
				fs.writeFileSync(file(conflictFile), 'main\n', 'utf8');
				cp.execSync(`git commit -m "main" -- ${conflictFile}`, { cwd });

				assert.throws(() => cp.execSync(`git merge ${branch}`, { cwd, stdio: 'ignore' }));

				// Resolve the conflict with the HEAD version and modify an unrelated tracked file
				fs.writeFileSync(file(conflictFile), 'main\n', 'utf8');
				cp.execSync(`git add ${conflictFile}`, { cwd });
				fs.writeFileSync(file('app.js'), 'unrelated change', 'utf8');
				await repository.status();

				repository.inputBox.value = `Merge branch '${branch}'`;
				await commands.executeCommand('git.commit');
				await repository.status();

				const parents = cp.execSync('git rev-list --parents -n 1 HEAD', { cwd }).toString().trim().split(' ').length - 1;
				assert.deepStrictEqual({
					parents,
					indexChanges: repository.state.indexChanges.length,
					workingTreeChanges: repository.state.workingTreeChanges.map(change => [path.basename(change.uri.fsPath), change.status])
				}, {
					parents: 2,
					indexChanges: 0,
					workingTreeChanges: [['app.js', Status.MODIFIED]]
				});
			} finally {
				await config.update('enableSmartCommit', undefined, ConfigurationTarget.Global);
				cp.execSync('git checkout -- app.js', { cwd });
				await repository.status();
			}
		});
	}
});
