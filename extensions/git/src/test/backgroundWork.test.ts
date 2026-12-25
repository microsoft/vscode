/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { EventEmitter, Memento } from 'vscode';
import { AutoFetcher } from '../autofetch';
import { Repository } from '../repository';
import { Limiter } from '../util';

interface IStatusHarness {
	readonly root: string;
	readonly isActive: boolean;
	isAttached: boolean;
	whenIdleAndFocused(): Promise<void>;
	status(): Promise<void>;
}

const updateWhenIdleAndWait = Reflect.get(Repository.prototype, 'updateWhenIdleAndWait') as (this: IStatusHarness) => Promise<void>;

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

		async completeAll(): Promise<void> {
			await flush();
			while (this.running.length > 0) {
				this.running.shift()!();
				await flush();
			}
		}
	}

	const flush = () => new Promise(resolve => setImmediate(resolve));
	const names = Array.from({ length: 20 }, (_, i) => `r${i}`);
	let clock: sinon.SinonFakeTimers;

	setup(() => { clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
	teardown(() => clock.restore());

	function createRepository(work: Work, root: string, isActive = false): IStatusHarness {
		return { root, isActive, isAttached: true, whenIdleAndFocused: () => Promise.resolve(), status: () => work.run(root) };
	}

	test('runs git status in a few repositories at a time, and in all of them', async () => {
		const work = new Work();
		names.forEach(name => updateWhenIdleAndWait.call(createRepository(work, name)));
		await work.completeAll();

		assert.deepStrictEqual({ peak: work.peak, started: work.started }, { peak: 5, started: names });
	});

	test('runs git status in the active repository next, and not in one that was detached while waiting', async () => {
		const work = new Work();
		const repositories = names.map(name => createRepository(work, name));
		repositories.forEach(repository => updateWhenIdleAndWait.call(repository));
		updateWhenIdleAndWait.call(createRepository(work, 'active', true));
		await flush();
		repositories[10].isAttached = false;
		await work.completeAll();

		assert.deepStrictEqual(work.started, [...names.slice(0, 5), 'active', ...names.slice(5, 10), ...names.slice(11)]);
	});

	test('fetches a few repositories at a time, and not one whose auto fetch was disabled while waiting', async () => {
		const work = new Work();
		const autoFetchers = names.map(name => new AutoFetcher({
			root: name, onDidRunGitStatus: new EventEmitter<void>().event,
			whenIdleAndFocused: () => Promise.resolve(), fetchDefault: () => work.run(name)
		} as unknown as Repository, {} as Memento));
		try {
			autoFetchers.forEach(autoFetcher => autoFetcher.enable());
			await flush();
			autoFetchers[10].disable();
			await work.completeAll();

			assert.deepStrictEqual({ peak: work.peak, started: work.started }, { peak: 5, started: names.filter(name => name !== 'r10') });
		} finally {
			autoFetchers.forEach(autoFetcher => autoFetcher.dispose());
		}
	});

	test('a failing fetch does not keep other repositories from fetching', async () => {
		const fetched: string[] = [];
		const autoFetchers = names.map(name => new AutoFetcher({
			root: name, onDidRunGitStatus: new EventEmitter<void>().event,
			whenIdleAndFocused: () => Promise.resolve(), fetchDefault: async () => { fetched.push(name); throw new Error('offline'); }
		} as unknown as Repository, {} as Memento));
		try {
			autoFetchers.forEach(autoFetcher => autoFetcher.enable());
			await flush();
			await flush();

			assert.deepStrictEqual(fetched, names);
		} finally {
			autoFetchers.forEach(autoFetcher => autoFetcher.dispose());
		}
	});

	test('a limiter runs prioritized tasks before the ones that are waiting', async () => {
		const limiter = new Limiter<void>(1);
		const order: string[] = [];
		const task = (name: string) => async () => { order.push(name); };
		await Promise.all([limiter.queue(task('first')), limiter.queue(task('second')), limiter.queue(task('prioritized'), true)]);

		assert.deepStrictEqual(order, ['first', 'prioritized', 'second']);
	});
});
