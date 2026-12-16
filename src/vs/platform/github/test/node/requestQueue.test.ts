/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isCancellationError } from '../../../../base/common/errors.js';
import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { RequestQueue, RequestQueueOptions } from '../../common/requestQueue.js';
import { RequestContext, RequestError, RequestRateLimitError } from '../../common/types.js';
import { FakeScheduler } from './fakeScheduler.js';


function context(overrides: Partial<RequestContext> = {}): RequestContext {
	return {
		account: { host: 'github.example.test', accountId: '1' },
		caller: 'first',
		resource: 'core',
		priority: 'interactive',
		deadline: 60_000,
		cancellationToken: CancellationToken.None,
		...overrides,
	};
}

suite('RequestQueue', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const concurrencyCases: {
		name: string;
		limit: number;
		options?: Partial<RequestQueueOptions>;
		request: (index: number) => RequestContext;
	}[] = [
			{
				name: 'global',
				limit: 12,
				request: index => context({ account: { host: `host-${index}.example.test`, accountId: '1' }, caller: `caller-${index}` }),
			},
			{
				name: 'case-insensitive host',
				limit: 12,
				options: { maximumConcurrency: 16 },
				request: index => context({ account: { host: index % 2 ? 'GITHUB.EXAMPLE.TEST' : 'github.example.test', accountId: String(index) }, caller: `caller-${index}` }),
			},
			{
				name: 'account across callers',
				limit: 10,
				request: index => context({ account: { host: index % 2 ? 'GITHUB.EXAMPLE.TEST' : 'github.example.test', accountId: '1' }, caller: `caller-${index}` }),
			},
			{
				name: 'anonymous account across callers',
				limit: 10,
				request: index => context({ account: { kind: 'anonymous', host: 'github.example.test', origin: 'https://github.example.test' }, caller: `caller-${index}` }),
			},
			{
				name: 'bootstrap and authenticated account',
				limit: 10,
				request: index => context({
					account: index % 2
						? { kind: 'bootstrap', host: 'github.example.test', origin: 'https://github.example.test', accountId: '1' }
						: { host: 'github.example.test', accountId: '1' },
					caller: `caller-${index}`,
				}),
			},
			{
				name: 'caller across accounts and hosts',
				limit: 8,
				request: index => context({ account: { host: `host-${index}.example.test`, accountId: String(index) } }),
			},
		];

	for (const { name, limit, options, request } of concurrencyCases) {
		test(`reaches and enforces the default ${name} concurrency limit`, async () => {
			const scheduler = store.add(new FakeScheduler());
			const queue = store.add(new RequestQueue(scheduler, undefined, options));
			const release = new DeferredPromise<void>();
			let active = 0;
			let maximumActive = 0;
			let completed = 0;
			const requests = Array.from({ length: limit + 3 }, (_, index) => queue.enqueue(request(index), async () => {
				maximumActive = Math.max(maximumActive, ++active);
				await release.p;
				active--;
				completed++;
			}));
			await Promise.resolve();
			const beforeRelease = active;
			await release.complete();
			await Promise.all(requests);
			assert.deepStrictEqual({ beforeRelease, maximumActive, completed, timers: scheduler.pendingCount }, {
				beforeRelease: limit, maximumActive: limit, completed: limit + 3, timers: 0,
			});
		});
	}

	test('prioritizes interactive work and fairly serves callers at the same priority', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, undefined, { maximumAccountConcurrency: 1 }));
		const release = new DeferredPromise<void>();
		const order: string[] = [];
		const first = queue.enqueue(context(), async () => {
			order.push('first');
			await release.p;
		});
		const background = queue.enqueue(context({ priority: 'background' }), async () => { order.push('background'); });
		const firstAgain = queue.enqueue(context(), async () => { order.push('first again'); });
		const second = queue.enqueue(context({ caller: 'second' }), async () => { order.push('second'); });
		const secondAgain = queue.enqueue(context({ caller: 'second' }), async () => { order.push('second again'); });
		await release.complete();
		await Promise.all([first, background, firstAgain, second, secondAgain]);
		assert.deepStrictEqual({ order, timers: scheduler.pendingCount }, {
			order: ['first', 'second', 'first again', 'second again', 'background'],
			timers: 0,
		});
	});

	test('counts parked requests and reserves admission for interactive work', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler,
			request => request.account.kind !== 'anonymous' && request.account.accountId === '1' ? Math.max(0, 1_000 - scheduler.now()) : 0,
			{ maximumRequests: 4, maximumAccountRequests: 4, maximumCallerRequests: 4, reservedInteractiveRequests: 1 }));
		let dispatched = 0;
		const parked = Array.from({ length: 3 }, () => queue.enqueue(context({ priority: 'background' }), async () => { dispatched++; }));
		const completed = Promise.allSettled(parked);
		await assert.rejects(queue.enqueue(context({ priority: 'background' }), async () => { dispatched++; }), { kind: 'overloaded' });
		await queue.enqueue(context({ account: { host: 'github.example.test', accountId: '2' } }), async () => { dispatched++; });
		const beforeReset = dispatched;
		scheduler.advanceBy(1_000);
		await completed;
		assert.deepStrictEqual({ beforeReset, dispatched, timers: scheduler.pendingCount }, {
			beforeReset: 1, dispatched: 4, timers: 0,
		});
	});

	test('wakes parked work when its cooldown expires between drain scans', async () => {
		const scheduler = store.add(new FakeScheduler());
		let samples = 0;
		const queue = store.add(new RequestQueue(scheduler, () => {
			const remaining = Math.max(0, 1 - scheduler.now());
			if (samples++ === 0) {
				scheduler.advanceWallClockBy(1);
			}
			return remaining;
		}));
		let dispatched = false;
		const result = queue.enqueue(context({ deadline: 100 }), async () => {
			dispatched = true;
			return 'completed';
		}).catch(error => error instanceof RequestError ? error.kind : 'unexpected');
		const wakeDelay = scheduler.nextDueTime! - scheduler.now();
		scheduler.advanceBy(1);
		await new Promise(resolve => setTimeout(resolve, 0));
		const dispatchedBeforeDeadline = dispatched;
		scheduler.advanceBy(100);
		assert.deepStrictEqual({ wakeDelay, dispatchedBeforeDeadline, result: await result, timers: scheduler.pendingCount }, {
			wakeDelay: 1, dispatchedBeforeDeadline: true, result: 'completed', timers: 0,
		});
	});

	test('fails requests that may not wait for their delay, at admission and as soon as a wait starts while they are queued', async () => {
		const scheduler = store.add(new FakeScheduler());
		const delaysChanged = store.add(new Emitter<void>());
		let cooldown = 0;
		const queue = store.add(new RequestQueue(scheduler, () => cooldown, { maximumConcurrency: 1 }, undefined, {
			mayWait: request => request.priority !== 'background',
			onDidChangeDelays: delaysChanged.event,
		}));
		const settled = new Map<string, string>();
		const track = (name: string, request: Promise<unknown>) => request.then(() => 'sent', error => error instanceof RequestRateLimitError ? `refused for ${error.retryAfterMs}ms` : 'unexpected').then(outcome => {
			settled.set(name, outcome);
		});
		const release = new DeferredPromise<void>();
		const promotedToken = store.add(new CancellationTokenSource()).token;
		const active = queue.enqueue(context(), () => release.p);
		const requests = [
			track('queuedBackground', queue.enqueue(context({ priority: 'background' }), async () => { })),
			track('promoted', queue.enqueue(context({ priority: 'background', cancellationToken: promotedToken }), async () => { })),
			track('queuedInteractive', queue.enqueue(context(), async () => { })),
		];
		queue.promote(promotedToken, 'interactive');
		cooldown = 1_000;
		await track('atAdmission', queue.enqueue(context({ priority: 'background' }), async () => { }));
		const beforeChange = new Map(settled);
		delaysChanged.fire();
		await requests[0];
		const whileActive = new Map(settled);
		await release.complete();
		await active;
		cooldown = 0;
		scheduler.advanceBy(1_000);
		await Promise.all(requests);
		assert.deepStrictEqual({
			beforeChange: Object.fromEntries(beforeChange),
			whileActive: Object.fromEntries(whileActive),
			final: Object.fromEntries(settled),
			timers: scheduler.pendingCount,
		}, {
			beforeChange: { atAdmission: 'refused for 1000ms' },
			whileActive: { atAdmission: 'refused for 1000ms', queuedBackground: 'refused for 1000ms' },
			final: { atAdmission: 'refused for 1000ms', queuedBackground: 'refused for 1000ms', promoted: 'sent', queuedInteractive: 'sent' },
			timers: 0,
		});
	});

	test('serves a coalesced request for each caller it serves, so a caller that may wait keeps it from being refused', async () => {
		const scheduler = store.add(new FakeScheduler());
		// Like the quota reserve: only background requests have to wait.
		let reserve = 0;
		const queue = store.add(new RequestQueue(scheduler, request => request.priority === 'background' ? reserve : 0, { maximumConcurrency: 1 }, undefined, {
			mayWait: request => request.priority !== 'background',
			onDidChangeDelays: Event.None,
		}));
		const outcome = (request: Promise<unknown>) => request.then(() => 'sent', error => error instanceof RequestRateLimitError ? 'refused' : 'unexpected');
		const release = new DeferredPromise<void>();
		const active = queue.enqueue(context(), () => release.p);
		const joinedByBackground = store.add(new CancellationTokenSource()).token;
		const joinedByEnrichment = store.add(new CancellationTokenSource()).token;
		const requests = {
			enrichmentJoinedByBackground: outcome(queue.enqueue(context({ priority: 'enrichment', cancellationToken: joinedByBackground }), async () => { })),
			backgroundJoinedByEnrichment: outcome(queue.enqueue(context({ priority: 'background', cancellationToken: joinedByEnrichment }), async () => { })),
			backgroundOnly: outcome(queue.enqueue(context({ priority: 'background' }), async () => { })),
		};
		queue.promote(joinedByBackground, 'background');
		queue.promote(joinedByEnrichment, 'enrichment');
		reserve = 1_000;
		await release.complete();
		await active;
		assert.deepStrictEqual({
			enrichmentJoinedByBackground: await requests.enrichmentJoinedByBackground,
			backgroundJoinedByEnrichment: await requests.backgroundJoinedByEnrichment,
			backgroundOnly: await requests.backgroundOnly,
			timers: scheduler.pendingCount,
		}, { enrichmentJoinedByBackground: 'sent', backgroundJoinedByEnrichment: 'sent', backgroundOnly: 'refused', timers: 0 });
	});

	test('bounds retained requests independently by account and caller', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, () => 1_000, {
			maximumAccountRequests: 2, maximumCallerRequests: 2, reservedInteractiveRequests: 0,
		}));
		const first = queue.enqueue(context(), async () => { });
		const second = queue.enqueue(context({ caller: 'second' }), async () => { });
		const other = queue.enqueue(context({ account: { host: 'other.example.test', accountId: '2' } }), async () => { });
		const completed = Promise.allSettled([first, second, other]);
		const errors: string[] = [];
		for (const request of [
			context({ caller: 'third' }),
			context({ account: { host: 'third.example.test', accountId: '3' } }),
		]) {
			await assert.rejects(queue.enqueue(request, async () => { }), error => {
				if (!(error instanceof RequestError)) {
					return false;
				}
				errors.push(error.kind);
				return error.kind === 'overloaded';
			});
		}
		queue.clear();
		await completed;
		assert.deepStrictEqual({ errors, timers: scheduler.pendingCount }, { errors: ['overloaded', 'overloaded'], timers: 0 });
	});

	test('limits active requests per caller without blocking other callers', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, undefined, {
			maximumConcurrency: 3, maximumHostConcurrency: 3, maximumCallerConcurrency: 1,
		}));
		const release = new DeferredPromise<void>();
		const order: string[] = [];
		const first = queue.enqueue(context(), async () => { order.push('first'); await release.p; });
		const second = queue.enqueue(context({ account: { host: 'github.example.test', accountId: '2' } }), async () => { order.push('second'); });
		await queue.enqueue(context({ caller: 'other', account: { host: 'github.example.test', accountId: '3' } }), async () => { order.push('other'); });
		const beforeRelease = [...order];
		await release.complete();
		await Promise.all([first, second]);
		assert.deepStrictEqual({ beforeRelease, order }, {
			beforeRelease: ['first', 'other'], order: ['first', 'other', 'second'],
		});
	});

	test('honors a lower account concurrency limit without blocking other accounts', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, undefined, { maximumAccountConcurrency: 2 }));
		const release = new DeferredPromise<void>();
		const started: number[] = [];
		const requests = Array.from({ length: 4 }, (_, index) => queue.enqueue(context({
			account: { host: 'github.example.test', accountId: index === 3 ? '2' : '1' },
			caller: `caller-${index}`,
		}), async () => {
			started.push(index);
			await release.p;
		}));
		await Promise.resolve();
		const beforeRelease = [...started];
		await release.complete();
		await Promise.all(requests);
		assert.deepStrictEqual({ beforeRelease, completed: started.length, timers: scheduler.pendingCount }, {
			beforeRelease: [0, 1, 3], completed: 4, timers: 0,
		});
	});

	test('enforces global and case-insensitive host concurrency limits', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, undefined, {
			maximumConcurrency: 2, maximumHostConcurrency: 1,
		}));
		const release = new DeferredPromise<void>();
		const firstBatch = new DeferredPromise<void>();
		const started: number[] = [];
		const activeByHost = new Map<string, number>();
		let active = 0;
		let maximumActive = 0;
		let maximumHostActive = 0;
		const requests = [
			{ host: 'GITHUB.EXAMPLE.TEST', accountId: '1' },
			{ host: 'github.example.test', accountId: '2' },
			{ host: 'other.example.test', accountId: '1' },
			{ host: 'third.example.test', accountId: '1' },
		].map((account, index) => queue.enqueue(context({ account, caller: `caller-${index}` }), async () => {
			const host = account.host.toLowerCase();
			const hostActive = (activeByHost.get(host) ?? 0) + 1;
			activeByHost.set(host, hostActive);
			maximumActive = Math.max(maximumActive, ++active);
			maximumHostActive = Math.max(maximumHostActive, hostActive);
			started.push(index);
			if (started.length === 2) {
				await firstBatch.complete();
			}
			await release.p;
			active--;
			activeByHost.set(host, hostActive - 1);
		}));
		await firstBatch.p;
		const beforeRelease = [...started];
		await release.complete();
		await Promise.all(requests);
		assert.deepStrictEqual({ beforeRelease, maximumActive, maximumHostActive, completed: started.length, timers: scheduler.pendingCount }, {
			beforeRelease: [0, 2], maximumActive: 2, maximumHostActive: 1, completed: 4, timers: 0,
		});
	});

	test('expires queued requests without running them', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, undefined, { maximumAccountConcurrency: 1 }));
		const release = new DeferredPromise<void>();
		const active = queue.enqueue(context(), () => release.p);
		let dispatched = false;
		const queued = queue.enqueue(context({ deadline: 10 }), async () => { dispatched = true; });
		const rejected = assert.rejects(queued, { kind: 'timeout' });
		scheduler.advanceBy(10);
		await rejected;
		await release.complete();
		await active;
		assert.deepStrictEqual({ dispatched, timers: scheduler.pendingCount }, { dispatched: false, timers: 0 });
	});

	test('rejects expired queued work after a wall-clock jump without waiting for timers', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, undefined, { maximumAccountConcurrency: 1 }));
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const active = queue.enqueue(context(), async () => {
			await started.complete();
			await release.p;
		});
		await started.p;
		let ran = false;
		let outcome: string | undefined;
		const expired = queue.enqueue(context({ deadline: 100 }), async () => { ran = true; });
		const settled = expired.then(
			() => { outcome = 'success'; },
			error => { outcome = error instanceof RequestError ? error.kind : 'unexpected'; },
		);
		scheduler.advanceWallClockBy(1_000);
		await release.complete();
		await active;
		await Promise.resolve();
		assert.deepStrictEqual({ ran, outcome, timers: scheduler.pendingCount }, {
			ran: false, outcome: 'timeout', timers: 0,
		});
		await settled;
	});

	test('reclaims expired parked admission before rejecting a fresh request', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, () => Math.max(0, 500 - scheduler.now()), {
			maximumRequests: 1, reservedInteractiveRequests: 0,
		}));
		const dispatched: string[] = [];
		const expired = queue.enqueue(context({ deadline: 100 }), async () => { dispatched.push('expired'); });
		const outcome = expired.then(() => 'success', error => error instanceof RequestError ? error.kind : 'unexpected');
		scheduler.advanceWallClockBy(1_000);
		await queue.enqueue(context({ deadline: 2_000 }), async () => { dispatched.push('fresh'); });
		assert.deepStrictEqual({ outcome: await outcome, dispatched, timers: scheduler.pendingCount }, {
			outcome: 'timeout', dispatched: ['fresh'], timers: 0,
		});
	});

	for (const dispatched of [false, true]) {
		test(`reclaims expired active work after a wall-clock jump (dispatched: ${dispatched})`, async () => {
			const scheduler = store.add(new FakeScheduler());
			const queue = store.add(new RequestQueue(scheduler, undefined, { maximumRequests: 1 }));
			const started = new DeferredPromise<CancellationToken>();
			const release = new DeferredPromise<void>();
			const active = queue.enqueue(context({ deadline: 100 }), async (cancellationToken, onDispatch) => {
				if (dispatched) {
					onDispatch();
				}
				await started.complete(cancellationToken);
				await release.p;
			});
			const rejected = assert.rejects(active, { kind: 'timeout', requestDispatched: dispatched });
			const cancellationToken = await started.p;
			scheduler.advanceWallClockBy(1_000);
			let freshDispatched = false;
			const fresh = queue.enqueue(context({ deadline: 2_000 }), async () => { freshDispatched = true; })
				.then(() => 'completed', error => error instanceof RequestError ? error.kind : 'unexpected');
			await new Promise(resolve => setTimeout(resolve, 0));
			const dispatchedBeforeTimer = freshDispatched;
			scheduler.advanceBy(100);
			await rejected;
			await release.complete();
			assert.deepStrictEqual({ aborted: cancellationToken.isCancellationRequested, dispatchedBeforeTimer, outcome: await fresh, timers: scheduler.pendingCount }, {
				aborted: true, dispatchedBeforeTimer: true, outcome: 'completed', timers: 0,
			});
		});
	}

	test('aborts active requests at their deadline and releases capacity', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler));
		const started = new DeferredPromise<CancellationToken>();
		const release = new DeferredPromise<void>();
		const active = queue.enqueue(context({ deadline: 10 }), async cancellationToken => {
			await started.complete(cancellationToken);
			await release.p;
		});
		const rejected = assert.rejects(active, { kind: 'timeout' });
		const cancellationToken = await started.p;
		scheduler.advanceBy(10);
		await rejected;
		const value = await queue.enqueue(context(), async () => 'next');
		await release.complete();
		assert.deepStrictEqual({ aborted: cancellationToken.isCancellationRequested, value, timers: scheduler.pendingCount }, {
			aborted: true, value: 'next', timers: 0,
		});
	});

	test('rejects an overdue active result before its delayed deadline timer fires', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler));
		const started = new DeferredPromise<CancellationToken>();
		const release = new DeferredPromise<string>();
		const pending = queue.enqueue(context({ deadline: 20 }), async (cancellationToken, onDispatch) => {
			onDispatch();
			await started.complete(cancellationToken);
			return release.p;
		});
		const rejected = assert.rejects(pending, { kind: 'timeout', requestDispatched: true });
		const cancellationToken = await started.p;
		scheduler.advanceWallClockBy(60);
		await release.complete('too late');
		await rejected;
		assert.deepStrictEqual({ aborted: cancellationToken.isCancellationRequested, timers: scheduler.pendingCount }, { aborted: true, timers: 0 });
	});

	test('rejects an overdue active failure as a timeout before its delayed timer fires', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler));
		const started = new DeferredPromise<void>();
		const result = new DeferredPromise<void>();
		const pending = queue.enqueue(context({ deadline: 20 }), async (_signal, onDispatch) => {
			onDispatch();
			await started.complete();
			return result.p;
		});
		const rejected = assert.rejects(pending, { kind: 'timeout', requestDispatched: true });
		await started.p;
		scheduler.advanceWallClockBy(60);
		await result.error(new RequestError('late network failure', 'network'));
		await rejected;
		assert.strictEqual(scheduler.pendingCount, 0);
	});

	test('cancels parked work and disposes active and pending work', async () => {
		const scheduler = store.add(new FakeScheduler());
		const queue = store.add(new RequestQueue(scheduler, request => request.resource === 'search' ? 1_000 : 0, { maximumAccountConcurrency: 1 }));
		const controller = store.add(new CancellationTokenSource());
		let parkedRan = false;
		const parked = queue.enqueue(context({ resource: 'search', cancellationToken: controller.token }), async () => { parkedRan = true; });
		const rejected = assert.rejects(parked, isCancellationError);
		controller.cancel();
		await rejected;
		const started = new DeferredPromise<CancellationToken>();
		const release = new DeferredPromise<void>();
		const active = queue.enqueue(context(), async cancellationToken => { await started.complete(cancellationToken); await release.p; });
		const pending = queue.enqueue(context(), async () => { parkedRan = true; });
		const completed = Promise.allSettled([active, pending]);
		const cancellationToken = await started.p;
		queue.dispose();
		await completed;
		await release.complete();
		scheduler.advanceBy(100_000);
		await assert.rejects(queue.enqueue(context(), async () => { }), /disposed/);
		assert.deepStrictEqual({ parkedRan, aborted: cancellationToken.isCancellationRequested, timers: scheduler.pendingCount }, {
			parkedRan: false, aborted: true, timers: 0,
		});
	});
});
