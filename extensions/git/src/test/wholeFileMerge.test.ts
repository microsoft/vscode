/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { commands, ConfigurationTarget, extensions, LogOutputChannel, Uri, window, workspace } from 'vscode';
import type { GitExtension } from '../api/git';
import type { GitExtensionImpl } from '../api/extension';
import { findGit, Git, GitError, Repository as GitRepository } from '../git';
import type { Model } from '../model';
import type { Repository } from '../repository';

suite('whole-file merge', () => {
	let git: Git;
	let logger: LogOutputChannel;
	const originalGitConfigCount = process.env.GIT_CONFIG_COUNT;

	let directory: string | undefined;

	suiteSetup(async () => {
		// The test host can inherit an incomplete Git config environment from its launcher.
		process.env.GIT_CONFIG_COUNT = '0';
		logger = window.createOutputChannel('git whole-file merge test', { log: true });
		const foundGit = await findGit(['git'], () => true, logger);
		git = new Git({ gitPath: foundGit.path, userAgent: 'git-whole-file-merge-test', version: foundGit.version });
	});

	suiteTeardown(() => {
		if (originalGitConfigCount === undefined) {
			delete process.env.GIT_CONFIG_COUNT;
		} else {
			process.env.GIT_CONFIG_COUNT = originalGitConfigCount;
		}
		logger?.dispose();
	});

	teardown(async () => {
		if (directory) {
			await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			directory = undefined;
		}
	});

	async function initRepository(): Promise<{ root: string; repository: GitRepository }> {
		directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-whole-file-'));
		const root = path.join(directory, 'repository');
		await fs.promises.mkdir(root);
		await git.init(root, { defaultBranch: 'main' });
		await git.exec(root, ['config', 'user.name', 'Whole File Tester']);
		await git.exec(root, ['config', 'user.email', 'whole-file@example.com']);
		await git.exec(root, ['config', 'commit.gpgsign', 'false']);
		await git.exec(root, ['config', 'core.autocrlf', 'false']);
		const repository = new GitRepository(git, root, undefined, { path: path.join(root, '.git'), isBare: false }, logger);
		return { root, repository };
	}

	async function commitAll(root: string, message: string): Promise<void> {
		await git.exec(root, ['add', '-A']);
		await git.exec(root, ['commit', '-m', message]);
	}

	async function mergeExpectingConflict(root: string, ref: string): Promise<void> {
		await assert.rejects(git.exec(root, ['merge', ref]), error => error instanceof GitError);
	}

	test('takes one side of an unmerged binary file and stages it', async () => {
		const { root, repository } = await initRepository();
		const file = path.join(root, 'data.bin');
		await fs.promises.writeFile(path.join(root, '.gitattributes'), 'data.bin binary\n');
		await fs.promises.writeFile(file, 'base');
		await commitAll(root, 'base');

		await git.exec(root, ['checkout', '-b', 'feature']);
		await fs.promises.writeFile(file, 'feature');
		await commitAll(root, 'feature');

		await git.exec(root, ['checkout', 'main']);
		await fs.promises.writeFile(file, 'main');
		await commitAll(root, 'main');

		await git.exec(root, ['checkout', 'feature']);
		await mergeExpectingConflict(root, 'main');

		const before = await fs.promises.readFile(file);
		assert.ok(!before.includes(Buffer.from('<<<<<<<')));
		const unmerged = await git.exec(root, ['ls-files', '-u', '--', 'data.bin']);
		assert.ok(unmerged.stdout.includes(' 2\t'));
		assert.ok(unmerged.stdout.includes(' 3\t'));

		assert.strictEqual(await repository.takeConflictSide(file, 'theirs'), true);

		assert.strictEqual(await fs.promises.readFile(file, 'utf8'), 'main');
		const resolved = await git.exec(root, ['ls-files', '-u', '--', 'data.bin']);
		assert.strictEqual(resolved.stdout, '');
		const hashed = await git.exec(root, ['hash-object', '--', 'data.bin']);
		const staged = await git.exec(root, ['rev-parse', ':data.bin']);
		assert.strictEqual(staged.stdout.trim(), hashed.stdout.trim());
	});

	test('removes the file when the selected side deleted it', async () => {
		const { root, repository } = await initRepository();
		const file = path.join(root, 'gone.txt');
		await fs.promises.writeFile(file, 'base\n');
		await commitAll(root, 'base');

		await git.exec(root, ['checkout', '-b', 'feature']);
		await fs.promises.writeFile(file, 'feature\n');
		await commitAll(root, 'feature');

		await git.exec(root, ['checkout', 'main']);
		await git.exec(root, ['rm', 'gone.txt']);
		await git.exec(root, ['commit', '-m', 'main deletes gone.txt']);

		await git.exec(root, ['checkout', 'feature']);
		await mergeExpectingConflict(root, 'main');

		const unmerged = await git.exec(root, ['ls-files', '-u', '--', 'gone.txt']);
		assert.ok(unmerged.stdout.includes(' 2\t'));
		assert.ok(!unmerged.stdout.includes(' 3\t'));

		assert.strictEqual(await repository.takeConflictSide(file, 'theirs'), true);

		await assert.rejects(fs.promises.access(file));
		const resolved = await git.exec(root, ['ls-files', '-u', '--', 'gone.txt']);
		assert.strictEqual(resolved.stdout, '');
		const status = await git.exec(root, ['status', '--porcelain', '--', 'gone.txt']);
		assert.ok(status.stdout.startsWith('D '), status.stdout);
	});

	test('leaves a file alone when it is not unmerged', async () => {
		const { root, repository } = await initRepository();
		const file = path.join(root, 'clean.txt');
		await fs.promises.writeFile(file, 'same\n');
		await commitAll(root, 'base');

		assert.strictEqual(await repository.takeConflictSide(file, 'ours'), false);
		assert.strictEqual(await repository.takeConflictSide(file, 'theirs'), false);

		assert.strictEqual(await fs.promises.readFile(file, 'utf8'), 'same\n');
		const status = await git.exec(root, ['status', '--porcelain']);
		assert.strictEqual(status.stdout, '');
		const unmerged = await git.exec(root, ['ls-files', '-u']);
		assert.strictEqual(unmerged.stdout, '');
	});

	type FileContent = string | Buffer;

	interface ConflictSides {
		readonly base: FileContent;
		readonly ours: FileContent;
		readonly theirs: FileContent;
	}

	async function writeFiles(root: string, files: { [name: string]: FileContent | undefined }): Promise<void> {
		for (const [name, content] of Object.entries(files)) {
			if (content === undefined) {
				await git.exec(root, ['rm', '-q', '--ignore-unmatch', '--', name]);
			} else {
				await fs.promises.writeFile(path.join(root, name), content);
			}
		}
	}

	// Commits `base` on main, changes it on `feature` ("ours") and on main ("theirs") and merges main into feature.
	// A file that is `undefined` on a side is deleted by that side, `renames` maps a base file to the new name on a side.
	async function createMergeConflict(root: string, base: { [name: string]: FileContent }, ours: { [name: string]: FileContent | undefined }, theirs: { [name: string]: FileContent | undefined }, renames?: { ours?: { [name: string]: string }; theirs?: { [name: string]: string } }): Promise<void> {
		await writeFiles(root, base);
		await commitAll(root, 'base');

		await git.exec(root, ['checkout', '-b', 'feature']);
		for (const [from, to] of Object.entries(renames?.ours ?? {})) {
			await git.exec(root, ['mv', from, to]);
		}
		await writeFiles(root, ours);
		await commitAll(root, 'feature');

		await git.exec(root, ['checkout', 'main']);
		for (const [from, to] of Object.entries(renames?.theirs ?? {})) {
			await git.exec(root, ['mv', from, to]);
		}
		await writeFiles(root, theirs);
		await commitAll(root, 'main');

		await git.exec(root, ['checkout', 'feature']);
		await mergeExpectingConflict(root, 'main');
	}

	function lines(prefix: string, changed?: string): string {
		return Array.from({ length: 12 }, (_, i) => i === 5 && changed ? `${changed}\n` : `${prefix} line ${i}\n`).join('');
	}

	async function porcelainStatuses(root: string): Promise<{ [name: string]: string }> {
		const { stdout } = await git.exec(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no']);
		const result: { [name: string]: string } = {};
		for (const record of stdout.split('\0')) {
			if (record) {
				result[record.slice(3)] = record.slice(0, 2);
			}
		}
		return result;
	}

	async function stagedBlob(root: string, name: string): Promise<string | undefined> {
		const { stdout } = await git.exec(root, ['ls-files', '--stage', '--', name]);
		const entries = stdout.split('\n').filter(Boolean);
		if (entries.length === 0) {
			return undefined;
		}
		assert.strictEqual(entries.length, 1, `${name} still has unmerged stages: ${stdout}`);
		assert.ok(entries[0].split(/\s/)[2] === '0', `${name} is still unmerged: ${stdout}`);
		return (await git.exec(root, ['cat-file', 'blob', `:${name}`])).stdout;
	}

	suite('detection and resolution', () => {
		test('detects a text file with a merge attribute that skips content merge, and takes either side of it', async () => {
			const { root, repository } = await initRepository();
			const names = ['unset-ours.txt', 'unset-theirs.txt', 'binary-ours.txt', 'binary-theirs.txt'];
			await fs.promises.writeFile(path.join(root, '.gitattributes'), 'unset-*.txt -merge\nbinary-*.txt merge=binary\n');
			const base: { [name: string]: string } = {};
			const ours: { [name: string]: string } = {};
			const theirs: { [name: string]: string } = {};
			for (const name of names) {
				base[name] = lines('base');
				ours[name] = lines('base', 'feature change');
				theirs[name] = lines('base', 'main change');
			}
			await createMergeConflict(root, base, ours, theirs);

			for (const name of names) {
				const content = await fs.promises.readFile(path.join(root, name), 'utf8');
				assert.ok(!content.includes('<<<<<<<'), `${name} must not contain conflict markers`);
			}
			assert.deepStrictEqual(
				[...await repository.findWholeFileConflicts(names.map(name => path.join(root, name)))].sort(),
				names.map(name => path.join(root, name)).sort());

			// Current is "ours" (feature) and Incoming is "theirs" (main).
			await repository.takeConflictSide(path.join(root, 'unset-ours.txt'), 'ours');
			await repository.takeConflictSide(path.join(root, 'unset-theirs.txt'), 'theirs');
			await repository.takeConflictSide(path.join(root, 'binary-ours.txt'), 'ours');
			await repository.takeConflictSide(path.join(root, 'binary-theirs.txt'), 'theirs');

			assert.strictEqual(await stagedBlob(root, 'unset-ours.txt'), ours['unset-ours.txt']);
			assert.strictEqual(await stagedBlob(root, 'unset-theirs.txt'), theirs['unset-theirs.txt']);
			assert.strictEqual(await stagedBlob(root, 'binary-ours.txt'), ours['binary-ours.txt']);
			assert.strictEqual(await stagedBlob(root, 'binary-theirs.txt'), theirs['binary-theirs.txt']);
			assert.strictEqual(await fs.promises.readFile(path.join(root, 'unset-theirs.txt'), 'utf8'), theirs['unset-theirs.txt']);
			assert.strictEqual((await git.exec(root, ['ls-files', '-u'])).stdout, '');
		});

		test('does not treat other merge attribute values as skipping content merge', async () => {
			const { root, repository } = await initRepository();
			// `merge` set and an unspecified attribute both still get conflict markers.
			await fs.promises.writeFile(path.join(root, '.gitattributes'), 'set.txt merge\n');
			await createMergeConflict(root,
				{ 'set.txt': lines('base'), 'plain.txt': lines('base') },
				{ 'set.txt': lines('base', 'feature change'), 'plain.txt': lines('base', 'feature change') },
				{ 'set.txt': lines('base', 'main change'), 'plain.txt': lines('base', 'main change') });

			for (const name of ['set.txt', 'plain.txt']) {
				assert.ok((await fs.promises.readFile(path.join(root, name), 'utf8')).includes('<<<<<<<'), name);
			}
			assert.deepStrictEqual([...await repository.findWholeFileConflicts([path.join(root, 'set.txt'), path.join(root, 'plain.txt')])], []);
		});

		test('detects a NUL byte in any one of the three stages', async () => {
			const { root, repository } = await initRepository();
			const nul = (text: string) => Buffer.from(`${text}\n\0\n${text} tail\n`);
			const sides: { [name: string]: ConflictSides } = {
				// Only the common ancestor (stage 1) contains a NUL, so both sides look like text on their own.
				'nul-base.dat': { base: nul('base'), ours: Buffer.from('ours text\n'), theirs: Buffer.from('theirs text\n') },
				'nul-ours.dat': { base: Buffer.from('base text\n'), ours: nul('ours'), theirs: Buffer.from('theirs text\n') },
				'nul-theirs.dat': { base: Buffer.from('base text\n'), ours: Buffer.from('ours text\n'), theirs: nul('theirs') },
			};
			const base: { [name: string]: FileContent } = {};
			const ours: { [name: string]: FileContent } = {};
			const theirs: { [name: string]: FileContent } = {};
			for (const [name, side] of Object.entries(sides)) {
				base[name] = side.base;
				ours[name] = side.ours;
				theirs[name] = side.theirs;
			}
			await createMergeConflict(root, base, ours, theirs);

			const unmerged = Object.keys(sides).map(name => path.join(root, name));
			for (const file of unmerged) {
				assert.ok(!(await fs.promises.readFile(file)).includes(Buffer.from('<<<<<<<')), `${file} must not contain conflict markers`);
			}
			assert.deepStrictEqual([...await repository.findWholeFileConflicts(unmerged)].sort(), [...unmerged].sort());

			await repository.takeConflictSide(unmerged[0], 'theirs');
			await repository.takeConflictSide(unmerged[1], 'ours');
			await repository.takeConflictSide(unmerged[2], 'theirs');
			assert.strictEqual(await stagedBlob(root, 'nul-base.dat'), sides['nul-base.dat'].theirs.toString());
			assert.strictEqual(await stagedBlob(root, 'nul-ours.dat'), sides['nul-ours.dat'].ours.toString());
			assert.strictEqual(await stagedBlob(root, 'nul-theirs.dat'), sides['nul-theirs.dat'].theirs.toString());
		});

		test('only looks for a NUL byte in the first 8000 bytes', async () => {
			const { root, repository } = await initRepository();
			// The NUL byte comes after more than 8000 bytes of text.
			const withLateNul = (text: string) => Buffer.concat([Buffer.from(`${text}\n`.repeat(3000)), Buffer.from('\0\n')]);
			await createMergeConflict(root,
				{ 'late-nul.txt': withLateNul('base') },
				{ 'late-nul.txt': withLateNul('ours') },
				{ 'late-nul.txt': withLateNul('theirs') });

			assert.deepStrictEqual([...await repository.findWholeFileConflicts([path.join(root, 'late-nul.txt')])], []);
		});

		test('classifies a file with a missing side and takes or removes it', async () => {
			const { root, repository } = await initRepository();
			// ud-*: deleted by them, du-*: deleted by us. Each file is resolved with one side.
			await createMergeConflict(root,
				{
					'ud-ours.txt': lines('ud-ours'), 'ud-theirs.txt': lines('ud-theirs'),
					'du-ours.txt': lines('du-ours'), 'du-theirs.txt': lines('du-theirs'),
				},
				{
					'ud-ours.txt': lines('ud-ours', 'feature change'), 'ud-theirs.txt': lines('ud-theirs', 'feature change'),
					'du-ours.txt': undefined, 'du-theirs.txt': undefined,
				},
				{
					'ud-ours.txt': undefined, 'ud-theirs.txt': undefined,
					'du-ours.txt': lines('du-ours', 'main change'), 'du-theirs.txt': lines('du-theirs', 'main change'),
				});

			assert.deepStrictEqual(await porcelainStatuses(root), {
				'ud-ours.txt': 'UD', 'ud-theirs.txt': 'UD', 'du-ours.txt': 'DU', 'du-theirs.txt': 'DU',
			});
			const all = ['ud-ours.txt', 'ud-theirs.txt', 'du-ours.txt', 'du-theirs.txt'].map(name => path.join(root, name));
			assert.deepStrictEqual([...await repository.findWholeFileConflicts(all)].sort(), [...all].sort());

			await repository.takeConflictSide(path.join(root, 'ud-ours.txt'), 'ours');
			await repository.takeConflictSide(path.join(root, 'ud-theirs.txt'), 'theirs');
			await repository.takeConflictSide(path.join(root, 'du-ours.txt'), 'ours');
			await repository.takeConflictSide(path.join(root, 'du-theirs.txt'), 'theirs');

			// Deleted by them, take ours: keep and stage. Deleted by them, take theirs: remove and stage the deletion.
			assert.strictEqual(await stagedBlob(root, 'ud-ours.txt'), lines('ud-ours', 'feature change'));
			assert.strictEqual(await stagedBlob(root, 'ud-theirs.txt'), undefined);
			// Deleted by us, take ours: remove. Deleted by us, take theirs: keep their file and stage it.
			assert.strictEqual(await stagedBlob(root, 'du-ours.txt'), undefined);
			assert.strictEqual(await stagedBlob(root, 'du-theirs.txt'), lines('du-theirs', 'main change'));
			await assert.rejects(fs.promises.access(path.join(root, 'ud-theirs.txt')));
			await assert.rejects(fs.promises.access(path.join(root, 'du-ours.txt')));
			assert.strictEqual(await fs.promises.readFile(path.join(root, 'du-theirs.txt'), 'utf8'), lines('du-theirs', 'main change'));
			assert.deepStrictEqual(await porcelainStatuses(root), {
				'ud-theirs.txt': 'D ', 'du-theirs.txt': 'A ',
			}, 'ud-ours.txt and du-ours.txt are the same as HEAD, the others are staged');
		});

		test('classifies added by us, added by them and both deleted from a rename conflict', async () => {
			const { root, repository } = await initRepository();
			// Both sides rename the same file to different names: the original is deleted by both, and each new name is added by one side.
			await createMergeConflict(root,
				{ 'one.txt': lines('one'), 'two.txt': lines('two') },
				{},
				{},
				{
					ours: { 'one.txt': 'one-us.txt', 'two.txt': 'two-us.txt' },
					theirs: { 'one.txt': 'one-them.txt', 'two.txt': 'two-them.txt' },
				});

			assert.deepStrictEqual(await porcelainStatuses(root), {
				'one.txt': 'DD', 'one-us.txt': 'AU', 'one-them.txt': 'UA',
				'two.txt': 'DD', 'two-us.txt': 'AU', 'two-them.txt': 'UA',
			});
			const all = ['one.txt', 'one-us.txt', 'one-them.txt', 'two.txt', 'two-us.txt', 'two-them.txt'].map(name => path.join(root, name));
			assert.deepStrictEqual([...await repository.findWholeFileConflicts(all)].sort(), [...all].sort());

			// Take Current File for the first group and Take Incoming File for the second.
			for (const name of ['one.txt', 'one-us.txt', 'one-them.txt']) {
				assert.strictEqual(await repository.takeConflictSide(path.join(root, name), 'ours'), true, name);
			}
			for (const name of ['two.txt', 'two-us.txt', 'two-them.txt']) {
				assert.strictEqual(await repository.takeConflictSide(path.join(root, name), 'theirs'), true, name);
			}

			assert.strictEqual((await git.exec(root, ['ls-files', '-u'])).stdout, '');
			// Both deleted is removed whichever side is taken.
			assert.strictEqual(await stagedBlob(root, 'one.txt'), undefined);
			assert.strictEqual(await stagedBlob(root, 'two.txt'), undefined);
			// Added by us is kept by Take Current File and removed by Take Incoming File, added by them the other way round.
			assert.strictEqual(await stagedBlob(root, 'one-us.txt'), lines('one'));
			assert.strictEqual(await stagedBlob(root, 'one-them.txt'), undefined);
			assert.strictEqual(await stagedBlob(root, 'two-us.txt'), undefined);
			assert.strictEqual(await stagedBlob(root, 'two-them.txt'), lines('two'));
			for (const name of ['one.txt', 'one-them.txt', 'two.txt', 'two-us.txt']) {
				await assert.rejects(fs.promises.access(path.join(root, name)), name);
			}
		});

		test('does not classify an ordinary text conflict with markers as a whole-file conflict', async () => {
			const { root, repository } = await initRepository();
			const file = path.join(root, 'text.txt');
			await createMergeConflict(root,
				{ 'text.txt': lines('base') },
				{ 'text.txt': lines('base', 'feature change') },
				{ 'text.txt': lines('base', 'main change') });

			const markers = await fs.promises.readFile(file, 'utf8');
			assert.ok(markers.includes('<<<<<<<') && markers.includes('>>>>>>>'));
			assert.deepStrictEqual([...await repository.findWholeFileConflicts([file])], []);
			// A path that is not unmerged is not classified either.
			assert.deepStrictEqual([...await repository.findWholeFileConflicts([path.join(root, 'missing.txt')])], []);

			// Taking a side still works for it and replaces the markers with that side.
			assert.strictEqual(await repository.takeConflictSide(file, 'ours'), true);
			assert.strictEqual(await stagedBlob(root, 'text.txt'), lines('base', 'feature change'));
		});
	});

	suite('source control resources', () => {
		let model: Model;
		let repository: Repository | undefined;
		let originalDetect: boolean | undefined;

		function getConfiguration() {
			return workspace.getConfiguration('git');
		}

		suiteSetup(async () => {
			const extension = extensions.getExtension<GitExtension>('vscode.git');
			assert.ok(extension);
			await extension.activate();
			const gitExtension = extension.exports as GitExtensionImpl;
			assert.ok(gitExtension.model);
			model = gitExtension.model;
			originalDetect = getConfiguration().inspect<boolean>('detectWholeFileMergeConflicts')?.globalValue;
		});

		teardown(async () => {
			await getConfiguration().update('detectWholeFileMergeConflicts', originalDetect, ConfigurationTarget.Global);
			if (repository) {
				await commands.executeCommand('git.close', Uri.file(repository.root));
				repository = undefined;
			}
		});

		async function openConflictedRepository(): Promise<{ root: string; repository: Repository }> {
			const { root } = await initRepository();
			await fs.promises.writeFile(path.join(root, '.gitattributes'), 'attribute.txt -merge\n');
			const nulBase = Buffer.from('base\0\n');
			await createMergeConflict(root,
				{
					'text.txt': lines('text'), 'attribute.txt': lines('attribute'), 'nul.dat': nulBase,
					'modify-delete.txt': lines('md'), 'delete-modify.txt': lines('dm'), 'rename.txt': lines('rename'), 'clean.txt': 'clean\n',
				},
				{
					'text.txt': lines('text', 'feature change'), 'attribute.txt': lines('attribute', 'feature change'), 'nul.dat': Buffer.from('ours\n'),
					'modify-delete.txt': lines('md', 'feature change'), 'delete-modify.txt': undefined,
				},
				{
					'text.txt': lines('text', 'main change'), 'attribute.txt': lines('attribute', 'main change'), 'nul.dat': Buffer.from('theirs\n'),
					'modify-delete.txt': undefined, 'delete-modify.txt': lines('dm', 'main change'),
				},
				{ ours: { 'rename.txt': 'rename-us.txt' }, theirs: { 'rename.txt': 'rename-them.txt' } });

			await model.openRepository(root, { openIfClosed: true, openIfParent: true });
			const opened = model.getRepository(root);
			assert.ok(opened);
			repository = opened;
			return { root, repository: opened };
		}

		function contextValues(repository: Repository): { [name: string]: string | undefined } {
			const result: { [name: string]: string | undefined } = {};
			for (const resource of repository.mergeChanges) {
				result[path.basename(resource.resourceUri.fsPath)] = resource.contextValue;
			}
			return result;
		}

		test('marks missing-side conflicts as whole-file without the optional scan', async () => {
			const { repository } = await openConflictedRepository();
			await getConfiguration().update('detectWholeFileMergeConflicts', false, ConfigurationTarget.Global);
			await repository.status();

			const values = contextValues(repository);
			assert.deepStrictEqual(Object.keys(values).sort(), [
				'attribute.txt', 'delete-modify.txt', 'modify-delete.txt', 'nul.dat', 'rename-them.txt', 'rename-us.txt', 'rename.txt', 'text.txt',
			]);
			for (const name of ['delete-modify.txt', 'modify-delete.txt', 'rename-them.txt', 'rename-us.txt', 'rename.txt']) {
				assert.strictEqual(values[name], 'wholeFileConflict', name);
			}
			// Both-modified conflicts are only classified when git.detectWholeFileMergeConflicts is enabled.
			for (const name of ['attribute.txt', 'nul.dat', 'text.txt']) {
				assert.notStrictEqual(values[name], 'wholeFileConflict', name);
			}
		});

		test('marks attribute and NUL conflicts as whole-file when detection is enabled, and not an ordinary conflict', async () => {
			const { repository } = await openConflictedRepository();
			await getConfiguration().update('detectWholeFileMergeConflicts', true, ConfigurationTarget.Global);
			await repository.status();

			const values = contextValues(repository);
			for (const name of ['attribute.txt', 'nul.dat', 'delete-modify.txt', 'modify-delete.txt', 'rename-them.txt', 'rename-us.txt', 'rename.txt']) {
				assert.strictEqual(values[name], 'wholeFileConflict', name);
			}
			assert.notStrictEqual(values['text.txt'], 'wholeFileConflict');
		});

		test('Take Current File from the Command Palette does nothing without an active editor on a conflicted file', async () => {
			const { root, repository } = await openConflictedRepository();
			await fs.promises.writeFile(path.join(root, 'clean.txt'), 'changed in the working tree\n');
			await repository.status();
			const conflicts = Object.keys(contextValues(repository)).sort();
			const unmergedBefore = (await git.exec(root, ['ls-files', '-u'])).stdout;

			// No active editor.
			await commands.executeCommand('workbench.action.closeAllEditors');
			assert.strictEqual(await commands.executeCommand('git.acceptMergeCurrentFile'), false);
			assert.strictEqual(await commands.executeCommand('git.acceptMergeIncomingFile'), false);

			// The active editor is a changed file that is not in the Merge Changes group.
			await window.showTextDocument(Uri.file(path.join(root, 'clean.txt')));
			assert.strictEqual(await commands.executeCommand('git.acceptMergeCurrentFile'), false);
			assert.strictEqual(await commands.executeCommand('git.acceptMergeIncomingFile'), false);
			await commands.executeCommand('workbench.action.closeAllEditors');

			await repository.status();
			assert.deepStrictEqual(Object.keys(contextValues(repository)).sort(), conflicts);
			assert.strictEqual((await git.exec(root, ['ls-files', '-u'])).stdout, unmergedBefore);
			assert.strictEqual(await fs.promises.readFile(path.join(root, 'clean.txt'), 'utf8'), 'changed in the working tree\n');
		});

		test('takes a side of the selected conflicts and stages them', async () => {
			const { root, repository } = await openConflictedRepository();
			await getConfiguration().update('detectWholeFileMergeConflicts', true, ConfigurationTarget.Global);
			await repository.status();

			const selected = ['attribute.txt', 'nul.dat', 'modify-delete.txt', 'rename-us.txt'].map(name => Uri.file(path.join(root, name)));
			assert.strictEqual(await repository.takeMergeFile(selected, 'theirs'), true);
			assert.strictEqual(await repository.takeMergeFile([Uri.file(path.join(root, 'not-a-conflict.txt'))], 'theirs'), false);
			await repository.status();

			assert.deepStrictEqual(Object.keys(contextValues(repository)).sort(), ['delete-modify.txt', 'rename-them.txt', 'rename.txt', 'text.txt']);
			assert.strictEqual(await stagedBlob(root, 'attribute.txt'), lines('attribute', 'main change'));
			assert.strictEqual(await stagedBlob(root, 'nul.dat'), 'theirs\n');
			assert.strictEqual(await stagedBlob(root, 'modify-delete.txt'), undefined);
			assert.strictEqual(await stagedBlob(root, 'rename-us.txt'), undefined);
		});
	});
});
