/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { BrowserViewFrameCapture, BrowserViewGroupFrameCapture } from '../../electron-main/browserViewFrameCapture.js';

suite('BrowserViewGroup frame capture', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createView(sendCommand: (method: string) => Promise<void>, isVisible = () => false) {
		return store.add(new BrowserViewFrameCapture({ sendCommand }, isVisible, new NullLogService()));
	}

	test('shares capture across nested leases and groups, and cleans up on removal and disposal', async () => {
		const commands: string[] = [];
		const view = createView(async method => { commands.push(method); });
		const first = store.add(new BrowserViewGroupFrameCapture());
		const second = store.add(new BrowserViewGroupFrameCapture());
		const outer = (await first.acquire(view))!;
		const inner = (await first.acquire(view))!;
		const other = (await second.acquire(view))!;

		await second.release(outer);
		await first.release(inner);
		first.removeView(view);
		await first.release(outer);
		assert.deepStrictEqual(commands, ['Page.startScreencast']);
		second.dispose();
		await second.release(other);
		await view.update();
		assert.deepStrictEqual(commands, ['Page.startScreencast', 'Page.stopScreencast']);
	});

	test('serializes visibility changes and new leases while start and stop are pending', async () => {
		const commands: string[] = [];
		const started = new DeferredPromise<void>();
		const stopped = new DeferredPromise<void>();
		const allowStart = new DeferredPromise<void>();
		const allowStop = new DeferredPromise<void>();
		let visible = false;
		const view = createView(async method => {
			commands.push(method);
			if (commands.length === 1) {
				await started.complete();
				await allowStart.p;
			} else if (commands.length === 2) {
				await stopped.complete();
				await allowStop.p;
			}
		}, () => visible);
		const first = store.add(new BrowserViewGroupFrameCapture());
		const second = store.add(new BrowserViewGroupFrameCapture());
		const pending = first.acquire(view);
		await started.p;
		visible = true;
		const show = view.update();
		first.dispose();
		await allowStart.complete();
		await stopped.p;
		const next = second.acquire(view);
		visible = false;
		const hide = view.update();
		assert.deepStrictEqual(commands, ['Page.startScreencast', 'Page.stopScreencast']);

		await allowStop.complete();
		await Promise.all([show, hide]);
		assert.strictEqual(await pending, undefined);
		await second.release((await next)!);
		assert.deepStrictEqual(commands, ['Page.startScreencast', 'Page.stopScreencast', 'Page.startScreencast', 'Page.stopScreencast']);
	});
});
