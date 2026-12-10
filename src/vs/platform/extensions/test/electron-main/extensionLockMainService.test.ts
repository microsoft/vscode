/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../base/common/async.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { NullLogService } from '../../../log/common/log.js';
import { ICodeWindow, LoadReason } from '../../../window/electron-main/window.js';
import { IWindowsMainService } from '../../../windows/electron-main/windows.js';
import { ExtensionLockMainService } from '../../electron-main/extensionLockMainService.js';

suite('ExtensionLockMainService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fakeWindow(id: number): ICodeWindow {
		return new class extends mock<ICodeWindow>() {
			override readonly id = id;
		};
	}

	function createService() {
		const onBeforeCloseWindow = store.add(new Emitter<ICodeWindow>());
		const onDidDestroyWindow = store.add(new Emitter<ICodeWindow>());
		const onDidRenderProcessGone = store.add(new Emitter<ICodeWindow>());
		const onWillLoadWindow = store.add(new Emitter<{ window: ICodeWindow; workspace: undefined; reason: LoadReason }>());

		const service = store.add(new ExtensionLockMainService(
			new class extends mock<IWindowsMainService>() {
				override readonly onDidDestroyWindow = onDidDestroyWindow.event;
				override readonly onDidRenderProcessGone = onDidRenderProcessGone.event;
			},
			new class extends mock<ILifecycleMainService>() {
				override readonly onBeforeCloseWindow = onBeforeCloseWindow.event;
				override readonly onWillLoadWindow = onWillLoadWindow.event;
			},
			new NullLogService()
		));

		const log: string[] = [];

		return {
			service,
			log,
			/** Asks for the lock and logs how the request ends. */
			acquire(windowId: number, requestId: string, extensionId = 'publisher.extension'): void {
				service.acquire(windowId, requestId, extensionId).then(
					() => log.push(`${requestId} granted`),
					error => log.push(`${requestId} ${isCancellationError(error) ? 'cancelled' : 'failed'}`)
				);
			},
			/** Lets everything that is ready to be granted be granted. */
			settle: () => timeout(0),
			closeWindow: (windowId: number) => onBeforeCloseWindow.fire(fakeWindow(windowId)),
			destroyWindow: (windowId: number) => onDidDestroyWindow.fire(fakeWindow(windowId)),
			crashRenderer: (windowId: number) => onDidRenderProcessGone.fire(fakeWindow(windowId)),
			reloadWindow: (windowId: number) => onWillLoadWindow.fire({ window: fakeWindow(windowId), workspace: undefined, reason: LoadReason.RELOAD }),
		};
	}

	test('grants the lock to one request at a time, in the order the windows asked', async () => {
		const { service, log, acquire, settle } = createService();

		acquire(1, 'first');
		acquire(2, 'second');
		acquire(1, 'third');
		await settle();
		log.push('release first');
		await service.release(1, 'first');
		await settle();
		log.push('release second');
		await service.release(2, 'second');
		await settle();

		assert.deepStrictEqual(log, [
			'first granted',
			'release first',
			'second granted',
			'release second',
			'third granted',
		]);
	});

	test('each extension has its own lock, whatever the casing of its id', async () => {
		const { service, log, acquire, settle } = createService();

		acquire(1, 'a1', 'publisher.a');
		acquire(1, 'b1', 'publisher.b');
		acquire(2, 'a2', 'Publisher.A');
		await settle();
		log.push('release a1');
		await service.release(1, 'a1');
		await settle();

		assert.deepStrictEqual(log, [
			'a1 granted',
			'b1 granted',
			'release a1',
			'a2 granted',
		]);
	});

	test('a request that is released while it waits is cancelled and skipped', async () => {
		const { service, log, acquire, settle } = createService();

		acquire(1, 'first');
		acquire(2, 'second');
		acquire(1, 'third');
		await settle();
		await service.release(2, 'second');
		await settle();
		log.push('release first');
		await service.release(1, 'first');
		await settle();

		assert.deepStrictEqual(log, [
			'first granted',
			'second cancelled',
			'release first',
			'third granted',
		]);
	});

	test('a window cannot release the request of another window', async () => {
		const { service, log, acquire, settle } = createService();

		acquire(1, 'first');
		acquire(2, 'second');
		await service.release(2, 'first');
		await settle();

		assert.deepStrictEqual(log, ['first granted']);
	});

	for (const [reason, goAway] of [
		['closes', 'closeWindow'],
		['loses its renderer process', 'crashRenderer'],
		['is destroyed', 'destroyWindow'],
		['loads again', 'reloadWindow'],
	] as const) {
		test(`releases what a window holds and waits for when the window ${reason}`, async () => {
			const fixture = createService();
			const { log, acquire, settle } = fixture;

			acquire(1, 'held by 1', 'publisher.a');
			acquire(2, 'waiting in 2', 'publisher.a');
			acquire(2, 'held by 2', 'publisher.b');
			acquire(1, 'waiting in 1', 'publisher.b');
			acquire(3, 'waiting in 3', 'publisher.b');
			await settle();
			log.push(`window 1 ${reason}`);
			fixture[goAway](1);
			await settle();

			assert.deepStrictEqual(log, [
				'held by 1 granted',
				'held by 2 granted',
				`window 1 ${reason}`,
				'waiting in 1 cancelled',
				'waiting in 2 granted',
			]);
		});
	}
});
