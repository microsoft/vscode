/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IWebview, IWebviewWheelEvent } from '../../../webview/browser/webview.js';
import { IChatWidget, IChatWidgetService } from '../../browser/chat.js';
import { delegateWebviewScrollToChatWidget } from '../../browser/chatOutputItemRenderer.js';

suite('delegateWebviewScrollToChatWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A wheel event as the time since the previous one, its delta and whether the content of the webview scrolls for it. */
	type WheelInput = readonly [elapsed: number, deltaY: number, scrollsContent: boolean];

	/**
	 * Fires the wheel events and returns the deltas of those that scrolled the chat widget.
	 */
	function scrollChatFor(wheelEvents: readonly WheelInput[]): number[] {
		const onDidWheel = store.add(new Emitter<IWebviewWheelEvent>());
		const scrolledChatBy: number[] = [];
		const delegation = delegateWebviewScrollToChatWidget(
			upcastPartial<IWebview>({ onDidWheel: onDidWheel.event }),
			URI.parse('test://session'),
			upcastPartial<IChatWidgetService>({
				getWidgetBySessionResource: () => upcastPartial<IChatWidget>({ delegateScrollFromMouseWheelEvent: e => scrolledChatBy.push(e.deltaY) }),
			}));
		let timeStamp = 1000;
		for (const [elapsed, deltaY, scrollsContent] of wheelEvents) {
			timeStamp += elapsed;
			onDidWheel.fire(upcastPartial<IWebviewWheelEvent>({ type: 'wheel', deltaMode: 0, deltaX: 0, deltaY, scrollsContent, timeStamp }));
		}
		delegation.dispose();
		onDidWheel.dispose();
		return scrolledChatBy;
	}

	/** Wheel events that follow each other at the end of the content, which does not scroll for them. */
	const every = (elapsed: number, ...deltas: number[]): WheelInput[] => deltas.map(deltaY => [elapsed, deltaY, false]);
	const atEnd = (...deltas: number[]): WheelInput[] => every(16, ...deltas);
	/** Input that goes on at the same speed for longer than inertia is waited for, as while the fingers stay on a trackpad. */
	const steady = (deltaY: number): WheelInput[] => atEnd(...Array.from({ length: 26 }, () => deltaY));
	/**
	 * Inertia at the end of the content for longer than inertia is waited for: its speed, which starts at 3 pixels
	 * per millisecond, decays like that of a trackpad, in whole pixels and in frames that are not all equally long.
	 */
	function inertia(direction: 1 | -1 = 1, frame = 16): WheelInput[] {
		const events: WheelInput[] = [];
		for (let time = 0, event = 0; time < 480; event++) {
			const elapsed = frame + (event % 2 ? 1 : -1);
			time += elapsed;
			events.push([elapsed, direction * Math.round(3 * Math.exp(-time / 325) * elapsed), false]);
		}
		return events;
	}

	test('scrolls the chat for wheel events over a webview, except during a gesture that scrolls the content of the webview', () => {
		assert.deepStrictEqual({
			contentCanNotScroll: scrollChatFor(atEnd(100, 100, -100)),
			contentScrolls: scrollChatFor([[0, 100, true], [16, 100, true], [16, -100, true]]),
			gestureReachesEndOfContent: scrollChatFor([[0, 100, true], [16, 100, true], ...atEnd(100, 80, 0, 60)]),
			newGestureAfterPause: scrollChatFor([[0, 100, true], ...atEnd(100), [301, 100, false], ...atEnd(100)]),
			newGestureBackIntoContent: scrollChatFor([[0, 100, true], ...atEnd(100), [301, 100, false], [16, -100, true], ...atEnd(-100)]),
		}, {
			contentCanNotScroll: [100, 100, -100],
			contentScrolls: [],
			gestureReachesEndOfContent: [],
			newGestureAfterPause: [100, 100],
			newGestureBackIntoContent: [100],
		});
	});

	test('takes a gesture at the end of the content of a webview to be inertia, which faster input or a short pause ends, only while it slows down steadily', () => {
		assert.deepStrictEqual({
			inertia: scrollChatFor([[0, 48, true], ...inertia()]),
			inertiaUpwards: scrollChatFor([[0, -48, true], ...inertia(-1)]),
			inertiaInShortFrames: scrollChatFor([[0, 24, true], ...inertia(1, 8)]),
			inertiaWithEventsWithoutDelta: scrollChatFor([[0, 48, true], ...inertia(), ...atEnd(0, 0, 10), [15, 0, false], [1, 9, false]]),
			// A wheel event that follows another one closely is not faster than them.
			inertiaInUnevenFrames: scrollChatFor([[0, 48, true], ...inertia(), [7, 10, false], [25, 9, false]]),
			// A new gesture shows once two wheel events are faster than the inertia before them.
			newGestureDuringInertia: scrollChatFor([[0, 48, true], ...inertia(), ...atEnd(30, 40)]),
			newGestureUpwardsDuringInertia: scrollChatFor([[0, -48, true], ...inertia(-1), ...atEnd(-30, -40)]),
			newGestureDuringInertiaInShortFrames: scrollChatFor([[0, 24, true], ...inertia(1, 8), ...every(8, 15, 20)]),
			// The first events of a new gesture are not always faster than the inertia before them yet.
			newGestureThatStartsSlowly: scrollChatFor([[0, 48, true], ...inertia(), ...atEnd(0, 12, 30, 40)]),
			shortPauseDuringInertia: scrollChatFor([[0, 48, true], ...inertia(), [51, 3, false], ...atEnd(5)]),
			// Once nothing is known about the speed of the gesture any more, faster input does not start a new gesture.
			inputAfterManyEventsWithoutDelta: scrollChatFor([[0, 48, true], ...inertia(), ...atEnd(...Array.from({ length: 12 }, () => 0)), ...atEnd(32, 32)]),
			// Without slowing down steadily, neither faster input nor a short pause starts a new gesture, however long the input goes on.
			steadyInputThatSpeedsUp: scrollChatFor([[0, 20, true], ...steady(20), ...atEnd(40, 40), [60, 40, false]]),
			slowerSteadyInputThatSpeedsUp: scrollChatFor([[0, 40, true], ...steady(20), ...atEnd(40, 40)]),
			steadyInputInUnevenFrames: scrollChatFor([[0, 20, true], [32, 40, false], ...steady(20), [32, 40, false], ...atEnd(20)]),
			steadyInputWithOneSlowEvent: scrollChatFor([[0, 30, true], ...steady(30), ...atEnd(14, 25, 30)]),
			steadyInputThatSlowsDownOnce: scrollChatFor([[0, 30, true], ...steady(30), ...atEnd(...Array.from({ length: 12 }, () => 15)), ...atEnd(30, 30)]),
			newGestureAfterSteadyInput: scrollChatFor([[0, 20, true], ...steady(20), [301, 20, false], ...atEnd(40)]),
		}, {
			inertia: [],
			inertiaUpwards: [],
			inertiaInShortFrames: [],
			inertiaWithEventsWithoutDelta: [],
			inertiaInUnevenFrames: [],
			newGestureDuringInertia: [40],
			newGestureUpwardsDuringInertia: [-40],
			newGestureDuringInertiaInShortFrames: [20],
			newGestureThatStartsSlowly: [40],
			shortPauseDuringInertia: [3, 5],
			inputAfterManyEventsWithoutDelta: [],
			steadyInputThatSpeedsUp: [],
			slowerSteadyInputThatSpeedsUp: [],
			steadyInputInUnevenFrames: [],
			steadyInputWithOneSlowEvent: [],
			steadyInputThatSlowsDownOnce: [],
			newGestureAfterSteadyInput: [20, 40],
		});
	});
});
