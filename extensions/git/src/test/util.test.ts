/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { Disposable, Event } from 'vscode';
import { eventOrTimeout } from '../util';

suite('util', () => {

	test('eventOrTimeout leaves neither a listener nor a timer behind', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const listeners = new Set<(e: void) => unknown>();
			const event: Event<void> = listener => {
				listeners.add(listener);
				return new Disposable(() => listeners.delete(listener));
			};
			const remaining = () => ({ listeners: listeners.size, timers: clock.countTimers() });

			const delayed = eventOrTimeout(event, 1000);
			const whileWaiting = remaining();
			clock.tick(1000);
			await delayed;
			const afterDelay = remaining();

			const notified = eventOrTimeout(event, 1000);
			listeners.forEach(listener => listener());
			await notified;

			assert.deepStrictEqual({ whileWaiting, afterDelay, afterEvent: remaining() }, {
				whileWaiting: { listeners: 1, timers: 1 },
				afterDelay: { listeners: 0, timers: 0 },
				afterEvent: { listeners: 0, timers: 0 }
			});
		} finally {
			clock.restore();
		}
	});
});
