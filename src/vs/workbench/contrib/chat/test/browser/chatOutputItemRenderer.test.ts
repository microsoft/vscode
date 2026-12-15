/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IWebview, IWebviewWheelEvent } from '../../../webview/browser/webview.js';
import { IChatWidget, IChatWidgetService } from '../../browser/chat.js';
import { delegateWebviewScrollToChatWidget } from '../../browser/chatOutputItemRenderer.js';

suite('delegateWebviewScrollToChatWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let clock: sinon.SinonFakeTimers;

	setup(() => {
		clock = sinon.useFakeTimers({ now: 0, toFake: ['Date'] });
	});

	teardown(() => {
		clock.restore();
	});

	/**
	 * Fires the wheel events, each given as the time since the previous one, its delta and whether the content of
	 * the webview scrolls for it, and returns the deltas of those that scrolled the chat widget.
	 */
	function scrollChatFor(wheelEvents: readonly (readonly [elapsed: number, deltaY: number, scrollsContent: boolean])[]): number[] {
		const onDidWheel = store.add(new Emitter<IWebviewWheelEvent>());
		const scrolledChatBy: number[] = [];
		const delegation = delegateWebviewScrollToChatWidget(
			upcastPartial<IWebview>({ onDidWheel: onDidWheel.event }),
			URI.parse('test://session'),
			upcastPartial<IChatWidgetService>({
				getWidgetBySessionResource: () => upcastPartial<IChatWidget>({ delegateScrollFromMouseWheelEvent: e => scrolledChatBy.push(e.deltaY) }),
			}));
		for (const [elapsed, deltaY, scrollsContent] of wheelEvents) {
			clock.tick(elapsed);
			onDidWheel.fire(upcastPartial<IWebviewWheelEvent>({ type: 'wheel', deltaMode: 0, deltaX: 0, deltaY, scrollsContent }));
		}
		delegation.dispose();
		onDidWheel.dispose();
		return scrolledChatBy;
	}

	test('scrolls the chat for wheel events over a webview, except during a gesture that scrolls the content of the webview', () => {
		assert.deepStrictEqual({
			contentCanNotScroll: scrollChatFor([[0, 100, false], [16, 100, false], [16, -100, false]]),
			contentScrolls: scrollChatFor([[0, 100, true], [16, 100, true], [16, -100, true]]),
			gestureReachesEndOfContent: scrollChatFor([[0, 100, true], [16, 100, true], [16, 100, false], [16, 80, false], [16, 0, false], [16, 60, false]]),
			newGestureAtEndOfContent: scrollChatFor([[0, 100, true], [16, 100, false], [301, 100, false], [16, 100, false]]),
			inertiaAtEndOfContent: scrollChatFor([[0, 100, true], [200, 40, false], [201, 30, false], [16, 0, false], [16, 20, false], [16, 10, false]]),
			inertiaAtStartOfContent: scrollChatFor([[0, -100, true], [200, -40, false], [201, -30, false], [16, 0, false], [16, -20, false], [16, -10, false]]),
			newGestureDuringInertia: scrollChatFor([[0, 100, true], [200, 40, false], [201, 30, false], [16, 0, false], [16, 39, false], [16, 45, false]]),
			pauseDuringInertia: scrollChatFor([[0, 100, true], [200, 40, false], [201, 30, false], [51, 20, false]]),
			newGestureBackIntoContent: scrollChatFor([[0, 100, true], [16, 100, false], [301, 100, false], [16, -100, true], [16, -100, false]]),
		}, {
			contentCanNotScroll: [100, 100, -100],
			contentScrolls: [],
			gestureReachesEndOfContent: [],
			newGestureAtEndOfContent: [100, 100],
			inertiaAtEndOfContent: [],
			inertiaAtStartOfContent: [],
			newGestureDuringInertia: [39, 45],
			pauseDuringInertia: [20],
			newGestureBackIntoContent: [100],
		});
	});
});
