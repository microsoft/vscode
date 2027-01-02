/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Uri } from 'vscode';
import { OperationKind } from '../operation';
import { Repository } from '../repository';

interface IFileChangeHarness {
	readonly isRepositoryHuge: false | { limit: number };
	readonly root: string;
	readonly dotGit: { path: string; commonPath?: string };
	readonly operations: { isIdle(): boolean; isRunning(kind: OperationKind): boolean };
	readonly logger: { trace(message: string): void };
	readonly autorefresh: boolean;
	eventuallyUpdateWhenIdleAndWait(): void;
}

const onFileChange = Reflect.get(Repository.prototype, 'onFileChange') as (this: IFileChangeHarness, uri: Uri) => void;

suite('Repository - onFileChange', () => {
	const base = path.join(path.sep, 'repos');
	const root = path.join(base, 'worktree');
	const dotGit = path.join(base, 'main', '.git', 'worktrees', 'worktree');

	function scheduledUpdates(isRepositoryHuge: false | { limit: number }, paths: string[], operation?: OperationKind, autorefresh = true): string[] {
		const scheduled: string[] = [];
		for (const changedPath of paths) {
			let updated = false;
			const harness: IFileChangeHarness = {
				isRepositoryHuge,
				root,
				dotGit: { path: dotGit, commonPath: path.join(base, 'main', '.git') },
				operations: { isIdle: () => operation === undefined, isRunning: kind => operation === kind },
				logger: { trace: () => { } },
				autorefresh,
				eventuallyUpdateWhenIdleAndWait: () => { updated = true; }
			};
			onFileChange.call(harness, Uri.file(changedPath));
			if (updated) {
				scheduled.push(path.relative(base, changedPath));
			}
		}
		return scheduled;
	}

	test('a huge repository still refreshes when its root, git folder or index changes', () => {
		const paths = [
			root,
			path.join(root, 'src', 'file.ts'),
			path.join(root, 'index'),
			dotGit,
			path.join(dotGit, 'index'),
			path.join(dotGit, 'index.lock'),
			path.join(base, 'main', '.git', 'index'),
			path.join(base, 'main', '.git', 'worktrees')
		];

		assert.deepStrictEqual({
			huge: scheduledUpdates({ limit: 10000 }, paths),
			notHuge: scheduledUpdates(false, paths)
		}, {
			huge: [
				path.join('worktree'),
				path.join('main', '.git', 'worktrees', 'worktree'),
				path.join('main', '.git', 'worktrees', 'worktree', 'index')
			],
			notHuge: paths.map(p => path.relative(base, p))
		});
	});

	test('an index change during a status check schedules a follow-up, but a checkout already updates status', () => {
		const paths = [path.join(root, 'file.ts'), path.join(dotGit, 'index')];
		const index = path.relative(base, path.join(dotGit, 'index'));
		assert.deepStrictEqual({
			status: scheduledUpdates({ limit: 10000 }, paths, OperationKind.Status),
			refresh: scheduledUpdates(false, paths, OperationKind.Refresh),
			checkout: scheduledUpdates({ limit: 10000 }, paths, OperationKind.Checkout)
		}, {
			status: [index],
			refresh: [index],
			checkout: []
		});
	});

	test('no update is scheduled when autorefresh is disabled', () => {
		assert.deepStrictEqual(
			scheduledUpdates(false, [path.join(root, 'src', 'file.ts'), path.join(dotGit, 'index')], undefined, false),
			[]
		);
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
			findKnownHugeFolderPathsToIgnore: () => Promise.reject(warning)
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
