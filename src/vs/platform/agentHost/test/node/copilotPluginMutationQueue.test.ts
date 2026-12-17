/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/index.js';
import { NullLogService } from '../../../log/common/log.js';
import { CopilotPluginMutationQueue } from '../../node/copilot/copilotPluginMutationQueue.js';

suite('CopilotPluginMutationQueue', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const busy = new Error('Request plugins.update failed with message: another plugin mutation is still in progress; please try again once it finishes');

	test('waits for runtime maintenance before admitting the next mutation', () => runWithFakedTimers({}, async () => {
		const queue = disposables.add(new CopilotPluginMutationQueue(new NullLogService()));
		const events: string[] = [];
		let attempts = 0;
		const update = queue.run('update plugin', async () => {
			events.push('update');
			if (++attempts === 1) {
				throw busy;
			}
			events.push('applied');
		});
		const uninstall = queue.run('uninstall plugin', async () => { events.push('uninstall'); });
		await Promise.all([update, uninstall]);

		assert.deepStrictEqual(events, ['update', 'update', 'applied', 'uninstall']);
	}));

	test('bounds runtime-busy retries and releases the queue after failure', () => runWithFakedTimers({}, async () => {
		const queue = disposables.add(new CopilotPluginMutationQueue(new NullLogService()));
		let attempts = 0;
		let nextRan = false;
		const start = Date.now();
		const update = queue.run('update plugin', async () => {
			attempts++;
			throw busy;
		});
		const rejected = assert.rejects(update, /another plugin mutation is still in progress/);
		const next = queue.run('next mutation', async () => { nextRan = true; });
		await Promise.all([rejected, next]);

		assert.deepStrictEqual({ elapsed: Date.now() - start, attempts, nextRan }, { elapsed: 60_000, attempts: 61, nextRan: true });
	}));

	test('does not replay a mutation on an ambiguous or unrelated failure', async () => {
		const queue = disposables.add(new CopilotPluginMutationQueue(new NullLogService()));
		let attempts = 0;
		const failed = queue.run('update plugin', async () => {
			attempts++;
			throw new Error('connection lost after applying the update');
		});
		const next = queue.run('next mutation', async () => 'completed');
		await assert.rejects(failed, /connection lost after applying the update/);

		assert.deepStrictEqual({ attempts, next: await next }, { attempts: 1, next: 'completed' });
	});

	test('disposal prevents queued mutations without abandoning an in-flight RPC', async () => {
		const queue = disposables.add(new CopilotPluginMutationQueue(new NullLogService()));
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<void>();
		let nextRan = false;
		const first = queue.run('update plugin', async () => {
			started.complete();
			await pending.p;
			return 'completed';
		});
		await started.p;
		const next = queue.run('next mutation', async () => { nextRan = true; });
		const rejected = assert.rejects(next, CancellationError);
		queue.dispose();
		pending.complete();
		await rejected;

		assert.deepStrictEqual({ result: await first, nextRan }, { result: 'completed', nextRan: false });
	});

	test('disposal stops waiting for a runtime mutation without retrying again', () => runWithFakedTimers({}, async () => {
		const queue = disposables.add(new CopilotPluginMutationQueue(new NullLogService()));
		const started = new DeferredPromise<void>();
		let attempts = 0;
		const update = queue.run('update plugin', async () => {
			attempts++;
			started.complete();
			throw busy;
		});
		const rejected = assert.rejects(update, CancellationError);
		await started.p;
		queue.dispose();
		await rejected;

		assert.strictEqual(attempts, 1);
	}));
});
