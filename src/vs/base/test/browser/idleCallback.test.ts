/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { _runWhenIdle, IdleDeadline } from '../../common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

suite('Idle Callback', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('provides a deadline when a requestIdleCallback shim omits it', () => {
		const targetWindow = {
			requestIdleCallback: (callback: IdleRequestCallback) => {
				Reflect.apply(callback, undefined, []);
				return 1;
			},
			cancelIdleCallback: (_handle: number) => { }
		};
		let observed: { didTimeout: boolean; timeRemaining: number } | undefined;
		store.add(_runWhenIdle(targetWindow, (deadline: IdleDeadline) => {
			observed = { didTimeout: deadline.didTimeout, timeRemaining: deadline.timeRemaining() };
		}));
		assert.deepStrictEqual(observed, { didTimeout: true, timeRemaining: 0 });
	});
});
