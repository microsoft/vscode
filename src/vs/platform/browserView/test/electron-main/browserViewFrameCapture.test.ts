/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { BrowserViewFrameCapture } from '../../electron-main/browserViewFrameCapture.js';

suite('BrowserViewFrameCapture', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createCapture(sendCommand: (method: string, params?: unknown) => Promise<unknown>, isVisible: () => boolean) {
		const onDidChange = store.add(new Emitter<void>());
		const automation = {
			isAutomationActive: false,
			onDidChangeAutomationActive: onDidChange.event,
			sendCommand,
		};
		const capture = store.add(new BrowserViewFrameCapture(automation, isVisible, new NullLogService()));
		const setActive = (active: boolean) => {
			automation.isAutomationActive = active;
			onDidChange.fire();
			return capture.update();
		};
		return { capture, setActive };
	}

	test('captures tiny unacknowledged frames only while automation is active and the view is hidden', async () => {
		const commands: unknown[] = [];
		let visible = false;
		const { capture, setActive } = createCapture(async (method, params) => { commands.push(params ? [method, params] : method); }, () => visible);

		await setActive(true);
		visible = true;
		await capture.update();
		visible = false;
		await capture.update();
		await setActive(false);
		await setActive(true);
		capture.dispose();
		await setActive(false);

		assert.deepStrictEqual(commands, [
			['Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 }],
			'Page.stopScreencast',
			['Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 }],
			'Page.stopScreencast',
			['Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 }],
		]);
	});

	test('serializes visibility and activity changes while start and stop are pending', async () => {
		const commands: string[] = [];
		const started = new DeferredPromise<void>();
		const stopped = new DeferredPromise<void>();
		const allowStart = new DeferredPromise<void>();
		const allowStop = new DeferredPromise<void>();
		let visible = false;
		const { capture, setActive } = createCapture(async method => {
			commands.push(method);
			if (commands.length === 1) {
				await started.complete();
				await allowStart.p;
			} else if (commands.length === 2) {
				await stopped.complete();
				await allowStop.p;
			}
		}, () => visible);

		const start = setActive(true);
		await started.p;
		visible = true;
		const show = capture.update();
		const inactive = setActive(false);
		await allowStart.complete();
		await stopped.p;
		const active = setActive(true);
		visible = false;
		const hide = capture.update();
		assert.deepStrictEqual(commands, ['Page.startScreencast', 'Page.stopScreencast']);

		await allowStop.complete();
		await Promise.all([start, show, inactive, active, hide]);
		await setActive(false);
		assert.deepStrictEqual(commands, ['Page.startScreencast', 'Page.stopScreencast', 'Page.startScreencast', 'Page.stopScreencast']);
	});
});
