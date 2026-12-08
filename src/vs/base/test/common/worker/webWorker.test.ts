/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../common/event.js';
import { Disposable } from '../../../common/lifecycle.js';
import { IWebWorker, Message, WebWorkerClient } from '../../../common/worker/webWorker.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../utils.js';

class UnstartedWorker extends Disposable implements IWebWorker {
	private readonly _onDidFailToLoad = this._register(new Emitter<Error>());
	readonly onDidFailToLoad = this._onDidFailToLoad.event;
	readonly onMessage = Event.None;
	readonly onError = Event.None;

	getId(): number {
		return 1;
	}

	postMessage(_message: Message, _transfer: ArrayBuffer[]): void { }

	failToLoad(error: Error): void {
		this._onDidFailToLoad.fire(error);
	}
}

suite('WebWorkerClient', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('fails pending and later requests when the worker fails to load', async () => {
		const worker = new UnstartedWorker();
		const client = store.add(new WebWorkerClient<{ $ping(): string }>(worker));

		const pending = client.proxy.$ping();
		worker.failToLoad(new Error('worker failed to load'));
		const later = client.proxy.$ping();

		const outcomes = await Promise.allSettled([pending, later]);
		assert.deepStrictEqual(
			outcomes.map(outcome => outcome.status === 'rejected' ? (outcome.reason as Error).message : outcome.status),
			['worker failed to load', 'worker failed to load']
		);
	});
});
