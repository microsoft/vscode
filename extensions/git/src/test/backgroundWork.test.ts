/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as assert from 'assert';
import * as sinon from 'sinon';
import { EventEmitter, Memento, Uri, window } from 'vscode';
import { AutoFetcher } from '../autofetch';
import { Model } from '../model';
import { Repository } from '../repository';
import { toGitUri } from '../uri';
import { PriorityLimiter } from '../util';

suite('git background work of many repositories', () => {
	/** Work that only completes when told to, and records how it ran. */
	class Work {
		readonly started: string[] = [];
		peak = 0;
		private readonly running: (() => void)[] = [];

		run(name: string): Promise<void> {
			this.started.push(name);
			return new Promise(resolve => {
				this.running.push(resolve);
				this.peak = Math.max(this.peak, this.running.length);
			});
		}

		async completeOne(): Promise<void> {
			this.running.shift()?.();
			await flush();
		}

		async completeAll(): Promise<void> {
			await flush();
			while (this.running.length > 0) {
				await this.completeOne();
			}
		}
	}

	interface ITestRepository {
		readonly repository: Repository;
		updateWhenIdleAndWait(): Promise<void>;
		setReady(ready: boolean): void;
	}

	const flush = () => new Promise(resolve => setImmediate(resolve));
	const names = Array.from({ length: 20 }, (_, i) => `r${i}`);
	let clock: sinon.SinonFakeTimers;
	let work: Work;
	let active: Repository[];
	let repositories: ITestRepository[];

	setup(() => {
		clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		work = new Work();
		active = [];
		const limiters = {
			backgroundStatusLimiter: new PriorityLimiter<Repository>(5, () => active),
			backgroundFetchLimiter: new PriorityLimiter<Repository>(5, () => active)
		};
		repositories = names.map(name => {
			let isReady = true;
			const onDidBecomeReady = new EventEmitter<void>();
			const repository = Object.assign(Object.create(Repository.prototype), {
				repositoryResolver: limiters,
				repository: { root: name },
				onDidRunGitStatus: new EventEmitter<void>().event,
				isIdleAndFocused: () => isReady,
				whenIdleAndFocused: () => isReady ? Promise.resolve() : new Promise<void>(resolve => onDidBecomeReady.event(() => resolve())),
				status: () => work.run(name),
				fetchDefault: () => work.run(name)
			});
			return {
				repository,
				updateWhenIdleAndWait: () => repository.updateWhenIdleAndWait(),
				setReady: ready => {
					isReady = ready;
					if (ready) {
						onDidBecomeReady.fire();
					}
				}
			};
		});
	});

	teardown(() => {
		clock.restore();
		sinon.restore();
	});

	test('runs git status in a few repositories at a time, and in all of them', async () => {
		repositories.forEach(repository => repository.updateWhenIdleAndWait());
		await work.completeAll();

		assert.deepStrictEqual({ peak: work.peak, started: work.started }, { peak: 5, started: names });
	});

	test('runs git status next in the repository that is active at that time', async () => {
		active = [repositories[19].repository];
		repositories.forEach(repository => repository.updateWhenIdleAndWait());
		await flush();
		active = [repositories[15].repository];
		await work.completeOne();
		active = [repositories[10].repository];
		await work.completeOne();
		active = [];
		await work.completeOne();

		assert.deepStrictEqual(work.started, ['r0', 'r1', 'r2', 'r3', 'r4', 'r15', 'r10', 'r5']);
	});

	test('waits again, and lets others run, if a repository is not idle or focused when it is its turn', async () => {
		repositories.forEach(repository => repository.updateWhenIdleAndWait());
		await flush();
		repositories[5].setReady(false);
		await work.completeAll();
		const startedWhileBusy = [...work.started];
		repositories[5].setReady(true);
		await work.completeAll();

		assert.deepStrictEqual({ startedWhileBusy, started: work.started.slice(startedWhileBusy.length) },
			{ startedWhileBusy: names.filter(name => name !== 'r5'), started: ['r5'] });
	});

	test('fetches a few repositories at a time, the active one next, and not one whose auto fetch was disabled while waiting', async () => {
		const autoFetchers = repositories.map(({ repository }) => new AutoFetcher(repository, {} as Memento));
		try {
			autoFetchers.forEach(autoFetcher => autoFetcher.enable());
			await flush();
			autoFetchers[10].disable();
			active = [repositories[15].repository];
			await work.completeAll();

			assert.deepStrictEqual({ peak: work.peak, started: work.started },
				{ peak: 5, started: ['r0', 'r1', 'r2', 'r3', 'r4', 'r15', ...names.slice(5).filter(name => name !== 'r10' && name !== 'r15')] });
		} finally {
			autoFetchers.forEach(autoFetcher => autoFetcher.dispose());
		}
	});

	test('a failing fetch does not keep other repositories from fetching', async () => {
		const fetched: string[] = [];
		const autoFetchers = repositories.map(({ repository }, i) => {
			Object.assign(repository, { fetchDefault: async () => { fetched.push(names[i]); throw new Error('offline'); } });
			return new AutoFetcher(repository, {} as Memento);
		});
		try {
			autoFetchers.forEach(autoFetcher => autoFetcher.enable());
			await flush();
			await flush();

			assert.deepStrictEqual(fetched, names);
		} finally {
			autoFetchers.forEach(autoFetcher => autoFetcher.dispose());
		}
	});

	test('the active repositories are the innermost one of the active editor, also of a diff, and the selected one', () => {
		const createOpenRepository = (root: string, selected = false) => ({
			repository: { root: Uri.file(root).fsPath, submodules: [], sourceControl: { sourceControl: { selected } } }
		});
		const model = Object.assign(Object.create(Model.prototype), {
			// The longest root first, which is the order that lookups depend on
			openRepositories: [createOpenRepository('/parent/lib'), createOpenRepository('/parent'), createOpenRepository('/other', true)]
		});
		const activeTextEditor = sinon.stub(window, 'activeTextEditor');
		const getActiveRoots = (uri: Uri | undefined) => {
			activeTextEditor.get(() => uri && { document: { uri } });
			return model.getActiveRepositories().map((repository: Repository) => repository.root);
		};
		const file = Uri.file('/parent/lib/file.txt');
		const roots = [getActiveRoots(file), getActiveRoots(toGitUri(file, 'HEAD')), getActiveRoots(undefined)];

		const lib = Uri.file('/parent/lib').fsPath;
		const other = Uri.file('/other').fsPath;
		assert.deepStrictEqual(roots, [[lib, other], [lib, other], [other]]);
	});
});
