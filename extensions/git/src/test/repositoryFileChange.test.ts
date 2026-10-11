/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Uri } from 'vscode';
import { Repository } from '../repository';

interface IFileChangeHarness {
	readonly isRepositoryHuge: false | { limit: number };
	readonly root: string;
	readonly dotGit: { path: string; commonPath?: string };
	readonly operations: { isIdle(): boolean };
	readonly logger: { trace(message: string): void };
	eventuallyUpdateWhenIdleAndWait(): void;
}

const onFileChange = Reflect.get(Repository.prototype, 'onFileChange') as (this: IFileChangeHarness, uri: Uri) => void;

suite('Repository - onFileChange', () => {
	const base = path.join(path.sep, 'repos');
	const root = path.join(base, 'worktree');
	const dotGit = path.join(base, 'main', '.git', 'worktrees', 'worktree');

	function scheduledUpdates(isRepositoryHuge: false | { limit: number }, paths: string[]): string[] {
		const scheduled: string[] = [];
		for (const changedPath of paths) {
			let updated = false;
			const harness: IFileChangeHarness = {
				isRepositoryHuge,
				root,
				dotGit: { path: dotGit, commonPath: path.join(base, 'main', '.git') },
				operations: { isIdle: () => true },
				logger: { trace: () => { } },
				eventuallyUpdateWhenIdleAndWait: () => { updated = true; }
			};
			onFileChange.call(harness, Uri.file(changedPath));
			if (updated) {
				scheduled.push(path.relative(base, changedPath));
			}
		}
		return scheduled;
	}

	test('a huge repository still refreshes when its root or git folder changes', () => {
		const paths = [
			root,
			path.join(root, 'src', 'file.ts'),
			dotGit,
			path.join(dotGit, 'index'),
			path.join(base, 'main', '.git', 'worktrees')
		];

		assert.deepStrictEqual({
			huge: scheduledUpdates({ limit: 10000 }, paths),
			notHuge: scheduledUpdates(false, paths)
		}, {
			huge: [
				path.join('worktree'),
				path.join('main', '.git', 'worktrees', 'worktree')
			],
			notHuge: paths.map(p => path.relative(base, p))
		});
	});
});

interface IStatusLimitHarness {
	isRepositoryHuge: false | { limit: number };
	readonly didWarnAboutLimit: boolean;
	readonly repository: { root: string; dotGit: { path: string }; getStatus(): Promise<{ status: never[]; statusLength: number; didHitLimit: boolean }> };
	readonly telemetryReporter: { sendTelemetryEvent(): void };
	readonly logger: { info(message: string): void };
	readonly _onDidCheckStatusLimit: { fire(): void };
	isIndexLocked(): Promise<boolean>;
	findKnownHugeFolderPathsToIgnore(): Promise<string[]>;
	markWholeFileConflicts(): Promise<void>;
}

const getStatus = Reflect.get(Repository.prototype, 'getStatus') as (this: IStatusLimitHarness) => Promise<unknown>;
const isIndexLocked = Reflect.get(Repository.prototype, 'isIndexLocked') as (this: IStatusLimitHarness) => Promise<boolean>;

suite('Repository - status limit', () => {
	let dotGit: string;

	setup(async () => {
		dotGit = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'git-status-limit-'));
	});

	teardown(async () => {
		await fs.promises.rm(dotGit, { recursive: true, force: true });
	});

	async function hitStatusLimit(indexLock: 'none' | 'releasedDuringStatus' | 'takenDuringStatus'): Promise<{ huge: false | { limit: number }; warned: boolean }> {
		const indexLockPath = path.join(dotGit, 'index.lock');
		if (indexLock === 'releasedDuringStatus') {
			await fs.promises.writeFile(indexLockPath, '');
		}

		const warning = new Error('warned');
		const harness: IStatusLimitHarness = {
			isRepositoryHuge: false,
			didWarnAboutLimit: false,
			repository: {
				root: dotGit,
				dotGit: { path: dotGit },
				getStatus: async () => {
					if (indexLock === 'releasedDuringStatus') {
						await fs.promises.rm(indexLockPath);
					} else if (indexLock === 'takenDuringStatus') {
						await fs.promises.writeFile(indexLockPath, '');
					}
					return { status: [], statusLength: 10001, didHitLimit: true };
				}
			},
			telemetryReporter: { sendTelemetryEvent: () => { } },
			logger: { info: () => { } },
			_onDidCheckStatusLimit: { fire: () => { } },
			isIndexLocked() { return isIndexLocked.call(this); },
			findKnownHugeFolderPathsToIgnore: () => Promise.reject(warning),
			markWholeFileConflicts: async () => { }
		};

		const warned = await getStatus.call(harness).then(() => false, err => {
			if (err !== warning) {
				throw err;
			}
			return true;
		});
		return { huge: harness.isRepositoryHuge, warned };
	}

	test('a status that hits the limit while another git operation holds the index lock neither warns nor marks the repository as huge', async () => {
		assert.deepStrictEqual({
			none: await hitStatusLimit('none'),
			releasedDuringStatus: await hitStatusLimit('releasedDuringStatus'),
			takenDuringStatus: await hitStatusLimit('takenDuringStatus')
		}, {
			none: { huge: { limit: 10000 }, warned: true },
			releasedDuringStatus: { huge: false, warned: false },
			takenDuringStatus: { huge: false, warned: false }
		});
	});
});
