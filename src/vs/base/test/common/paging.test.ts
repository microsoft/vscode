/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, disposableTimeout } from '../../common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../common/cancellation.js';
import { CancellationError, isCancellationError } from '../../common/errors.js';
import { IPager, PagedModel } from '../../common/paging.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';

function getPage(pageIndex: number, cancellationToken: CancellationToken): Promise<number[]> {
	if (cancellationToken.isCancellationRequested) {
		return Promise.reject(new CancellationError());
	}

	return Promise.resolve([0, 1, 2, 3, 4].map(i => i + (pageIndex * 5)));
}

class TestPager implements IPager<number> {

	readonly firstPage = [0, 1, 2, 3, 4];
	readonly pageSize = 5;
	readonly total = 100;
	readonly getPage: (pageIndex: number, cancellationToken: CancellationToken) => Promise<number[]>;

	constructor(getPageFn?: (pageIndex: number, cancellationToken: CancellationToken) => Promise<number[]>) {
		this.getPage = getPageFn || getPage;
	}
}

suite('PagedModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('isResolved', () => {
		const pager = new TestPager();
		const model = new PagedModel(pager);

		assert(model.isResolved(0));
		assert(model.isResolved(1));
		assert(model.isResolved(2));
		assert(model.isResolved(3));
		assert(model.isResolved(4));
		assert(!model.isResolved(5));
		assert(!model.isResolved(6));
		assert(!model.isResolved(7));
		assert(!model.isResolved(8));
		assert(!model.isResolved(9));
		assert(!model.isResolved(10));
		assert(!model.isResolved(99));
	});

	test('resolve single', async () => {
		const pager = new TestPager();
		const model = new PagedModel(pager);

		assert(!model.isResolved(5));

		await model.resolve(5, CancellationToken.None);
		assert(model.isResolved(5));
	});

	test('resolve page', async () => {
		const pager = new TestPager();
		const model = new PagedModel(pager);

		assert(!model.isResolved(5));
		assert(!model.isResolved(6));
		assert(!model.isResolved(7));
		assert(!model.isResolved(8));
		assert(!model.isResolved(9));
		assert(!model.isResolved(10));

		await model.resolve(5, CancellationToken.None);
		assert(model.isResolved(5));
		assert(model.isResolved(6));
		assert(model.isResolved(7));
		assert(model.isResolved(8));
		assert(model.isResolved(9));
		assert(!model.isResolved(10));
	});

	test('resolve page 2', async () => {
		const pager = new TestPager();
		const model = new PagedModel(pager);

		assert(!model.isResolved(5));
		assert(!model.isResolved(6));
		assert(!model.isResolved(7));
		assert(!model.isResolved(8));
		assert(!model.isResolved(9));
		assert(!model.isResolved(10));

		await model.resolve(10, CancellationToken.None);
		assert(!model.isResolved(5));
		assert(!model.isResolved(6));
		assert(!model.isResolved(7));
		assert(!model.isResolved(8));
		assert(!model.isResolved(9));
		assert(model.isResolved(10));
	});

	test('preemptive cancellation works', async function () {
		const pager = new TestPager(() => {
			assert(false);
		});

		const model = new PagedModel(pager);

		try {
			await model.resolve(5, CancellationToken.Cancelled);
			return assert(false);
		}
		catch (err) {
			return assert(isCancellationError(err));
		}
	});

	test('cancellation works', function () {
		const pager = new TestPager((_, token) => new Promise((_, e) => {
			store.add(token.onCancellationRequested(() => e(new CancellationError())));
		}));

		const model = new PagedModel(pager);
		const tokenSource = store.add(new CancellationTokenSource());

		const promise = model.resolve(5, tokenSource.token).then(
			() => assert(false),
			err => assert(isCancellationError(err))
		);

		setTimeout(() => tokenSource.cancel(), 10);

		return promise;
	});

	test('resolving a page again after its request was cancelled starts a new request', async () => {
		const requests: DeferredPromise<number[]>[] = [];
		const model = new PagedModel(new TestPager(() => {
			const request = new DeferredPromise<number[]>();
			requests.push(request);
			return request.p;
		}));

		const tokenSource = store.add(new CancellationTokenSource());
		const cancelled = model.resolve(5, tokenSource.token);
		tokenSource.cancel();

		// The cancelled request is still pending at this point
		const resolved = model.resolve(5, CancellationToken.None);
		assert.strictEqual(requests.length, 2);

		// Settling the cancelled request must not affect the new one
		requests[0].error(new CancellationError());
		await assert.rejects(cancelled, isCancellationError);
		const joined = model.resolve(6, CancellationToken.None);
		assert.strictEqual(requests.length, 2);

		requests[1].complete([5, 6, 7, 8, 9]);
		assert.deepStrictEqual(await Promise.all([resolved, joined]), [5, 6]);
	});

	test('a cancelled request that still fulfills does not affect the page', async () => {
		const requests: DeferredPromise<number[]>[] = [];
		const model = new PagedModel(new TestPager(() => {
			const request = new DeferredPromise<number[]>();
			requests.push(request);
			return request.p;
		}));

		const tokenSource = store.add(new CancellationTokenSource());
		const cancelled = model.resolve(5, tokenSource.token);
		tokenSource.cancel();
		const resolved = model.resolve(5, CancellationToken.None);

		// The pager ignores the cancellation and answers while the new request is pending
		const rejected = assert.rejects(cancelled, isCancellationError);
		requests[0].complete([-5, -6, -7, -8, -9]);
		await rejected;
		assert.strictEqual(model.isResolved(5), false);

		requests[1].complete([5, 6, 7, 8, 9]);
		assert.strictEqual(await resolved, 5);
		assert.strictEqual(model.get(5), 5);
	});

	test('cancelling one of two callers of the same index keeps the request alive', async () => {
		const request = new DeferredPromise<number[]>();
		let isCancelled = false;
		const model = new PagedModel(new TestPager((_, token) => {
			store.add(token.onCancellationRequested(() => isCancelled = true));
			return request.p;
		}));

		const tokenSource = store.add(new CancellationTokenSource());
		const first = model.resolve(5, tokenSource.token);
		const second = model.resolve(5, CancellationToken.None);
		tokenSource.cancel();
		assert.strictEqual(isCancelled, false);

		request.complete([5, 6, 7, 8, 9]);
		assert.deepStrictEqual(await Promise.all([first, second]), [5, 5]);
	});

	test('same page cancellation works', function () {
		let state = 'idle';

		const pager = new TestPager((pageIndex, token) => {
			state = 'resolving';

			return new Promise((_, e) => {
				store.add(token.onCancellationRequested(() => {
					state = 'idle';
					e(new CancellationError());
				}));
			});
		});

		const model = new PagedModel(pager);

		assert.strictEqual(state, 'idle');

		const tokenSource1 = new CancellationTokenSource();
		const promise1 = model.resolve(5, tokenSource1.token).then(
			() => assert(false),
			err => assert(isCancellationError(err))
		);

		assert.strictEqual(state, 'resolving');

		const tokenSource2 = new CancellationTokenSource();
		const promise2 = model.resolve(6, tokenSource2.token).then(
			() => assert(false),
			err => assert(isCancellationError(err))
		);

		assert.strictEqual(state, 'resolving');

		store.add(disposableTimeout(() => {
			assert.strictEqual(state, 'resolving');
			tokenSource1.cancel();
			assert.strictEqual(state, 'resolving');

			store.add(disposableTimeout(() => {
				assert.strictEqual(state, 'resolving');
				tokenSource2.cancel();
				assert.strictEqual(state, 'idle');
			}, 10));
		}, 10));

		return Promise.all([promise1, promise2]);
	});
});
