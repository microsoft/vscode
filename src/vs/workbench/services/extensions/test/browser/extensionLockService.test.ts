/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IExtensionLockService } from '../../../../../platform/extensions/common/extensionLock.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { WebLocksExtensionLockService, WindowExtensionLockService } from '../../browser/extensionLockService.js';

suite('ExtensionLockService (browser)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createLog() {
		const log: string[] = [];
		return {
			log,
			/**
			 * Asks for the lock and logs how the request ends.
			 *
			 * @returns A promise that resolves once the request has ended, one way or the other.
			 */
			acquire(service: IExtensionLockService, requestId: string, extensionId: string): Promise<void> {
				return service.acquire(requestId, extensionId).then(
					() => { log.push(`${requestId} granted`); },
					error => { log.push(`${requestId} ${isCancellationError(error) ? 'cancelled' : 'failed'}`); }
				);
			},
		};
	}

	/**
	 * A request that must wait is expected not to be granted. The browser grants Web Locks at
	 * its own pace, so this gives a wrong grant the time to show up.
	 */
	const giveWaitingRequestsTime = () => timeout(50);

	/** Web Locks are shared by all tests, so every test uses a lock of its own. */
	const uniqueExtensionId = () => `publisher.${generateUuid()}`;

	for (const [name, createService] of [
		['Web Locks', () => store.add(new WebLocksExtensionLockService())],
		['window', () => store.add(new WindowExtensionLockService(new NullLogService()))],
	] as const) {

		test(`${name}: grants the lock to one request at a time, in the order asked`, async () => {
			const service = createService();
			const extensionId = uniqueExtensionId();
			const { log, acquire } = createLog();

			const first = acquire(service, 'first', extensionId);
			const second = acquire(service, 'second', extensionId);
			const third = acquire(service, 'third', extensionId);
			await first;
			await giveWaitingRequestsTime();
			log.push('release first');
			await service.release('first');
			await second;
			await giveWaitingRequestsTime();
			log.push('release second');
			await service.release('second');
			await third;
			await service.release('third');

			assert.deepStrictEqual(log, [
				'first granted',
				'release first',
				'second granted',
				'release second',
				'third granted',
			]);
		});

		test(`${name}: a request that is released while it waits is cancelled and skipped`, async () => {
			const service = createService();
			const extensionId = uniqueExtensionId();
			const { log, acquire } = createLog();

			const first = acquire(service, 'first', extensionId);
			const second = acquire(service, 'second', extensionId);
			const third = acquire(service, 'third', extensionId);
			await first;
			await service.release('second');
			await second;
			await giveWaitingRequestsTime();
			log.push('release first');
			await service.release('first');
			await third;
			await service.release('third');

			assert.deepStrictEqual(log, [
				'first granted',
				'second cancelled',
				'release first',
				'third granted',
			]);
		});
	}

	test('Web Locks: the lock is exclusive across windows', async () => {
		const window1 = store.add(new WebLocksExtensionLockService());
		const window2 = store.add(new WebLocksExtensionLockService());
		const extensionId = uniqueExtensionId();
		const { log, acquire } = createLog();

		await acquire(window1, 'window 1', extensionId);
		const sameExtension = acquire(window2, 'window 2', extensionId);
		await acquire(window2, 'window 2, other extension', uniqueExtensionId());
		await giveWaitingRequestsTime();
		log.push('release window 1');
		await window1.release('window 1');
		await sameExtension;
		await window2.release('window 2');
		await window2.release('window 2, other extension');

		assert.deepStrictEqual(log, [
			'window 1 granted',
			'window 2, other extension granted',
			'release window 1',
			'window 2 granted',
		]);
	});

	test('Web Locks: a service that is disposed gives up what it holds and what it waits for', async () => {
		const window1 = store.add(new WebLocksExtensionLockService());
		const window2 = store.add(new WebLocksExtensionLockService());
		const extensionId = uniqueExtensionId();
		const { log, acquire } = createLog();

		await acquire(window1, 'window 1', extensionId);
		const waiting = acquire(window1, 'window 1, waiting', extensionId);
		const otherWindow = acquire(window2, 'window 2', extensionId);
		await giveWaitingRequestsTime();
		log.push('dispose window 1');
		window1.dispose();
		await waiting;
		await otherWindow;

		assert.deepStrictEqual(log, [
			'window 1 granted',
			'dispose window 1',
			'window 1, waiting cancelled',
			'window 2 granted',
		]);
	});
});
