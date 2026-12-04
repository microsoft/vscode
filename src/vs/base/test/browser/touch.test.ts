/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { addDisposableListener } from '../../browser/dom.js';
import { EventType, Gesture, GestureEvent } from '../../browser/touch.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

suite('Touch gesture travel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a tap reports its furthest excursion, including the lift position', function () {
		if (!Gesture.isTouchDevice()) {
			this.skip();
		}
		const target = document.body.appendChild(document.createElement('div'));
		try {
			store.add(Gesture.addTarget(target));
			const travel: number[] = [];
			store.add(addDisposableListener(target, EventType.Tap, (e: GestureEvent) => travel.push(e.maxTravel!)));
			function touch(type: string, x: number): void {
				const touches = { length: 1, item: () => ({ identifier: 1, pageX: x, pageY: 10, target }) };
				target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
					targetTouches: touches, changedTouches: touches
				}));
			}
			touch('touchstart', 0);
			touch('touchmove', 40);
			touch('touchmove', 2);
			touch('touchend', 1);
			touch('touchstart', 0);
			touch('touchend', 19);
			assert.deepStrictEqual(travel, [40, 19]);
		} finally {
			target.remove();
		}
	});
});
