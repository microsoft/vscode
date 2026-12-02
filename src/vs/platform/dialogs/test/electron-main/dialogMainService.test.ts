/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { BrowserWindow, MessageBoxReturnValue, OpenDialogReturnValue, SaveDialogReturnValue } from 'electron';
import { DeferredPromise, Queue } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { DialogMainService } from '../../electron-main/dialogMainService.js';

type DialogResult = MessageBoxReturnValue | SaveDialogReturnValue | OpenDialogReturnValue;

interface TestDialogMainService {
	getWindowDialogQueue<T extends DialogResult>(window?: BrowserWindow): Queue<T>;
	windowDialogQueues: Map<number, Queue<DialogResult>>;
	hasOpenDialogs(window?: BrowserWindow): boolean;
}

suite('DialogMainService', () => {

	const productService: IProductService = {
		_serviceBrand: undefined,
		...product,
		nameLong: 'Test'
	};

	test('discards a per-window dialog queue after it drains', async () => {
		const service = new DialogMainService(new NullLogService(), productService) as unknown as TestDialogMainService;
		const window = { id: 1 } as BrowserWindow;
		const queue = service.getWindowDialogQueue<MessageBoxReturnValue>(window);

		assert.strictEqual(service.windowDialogQueues.size, 1);
		await queue.queue(async () => ({ response: 0, checkboxChecked: false }));
		await queue.whenIdle();
		assert.strictEqual(service.windowDialogQueues.size, 0);
	});

	test('reports the open dialogs of a given window only while they show', async () => {
		const service = new DialogMainService(new NullLogService(), productService) as unknown as TestDialogMainService;
		const window = { id: 1 } as BrowserWindow;
		const otherWindow = { id: 2 } as BrowserWindow;
		const queue = service.getWindowDialogQueue<MessageBoxReturnValue>(window);
		const result = new DeferredPromise<MessageBoxReturnValue>();

		const dialog = queue.queue(() => result.p);
		const whileShowing = [service.hasOpenDialogs(window), service.hasOpenDialogs(otherWindow), service.hasOpenDialogs()];
		result.complete({ response: 0, checkboxChecked: false });
		await dialog;
		await queue.whenIdle();

		assert.deepStrictEqual({ whileShowing, afterClose: service.hasOpenDialogs(window) }, { whileShowing: [true, false, true], afterClose: false });
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
