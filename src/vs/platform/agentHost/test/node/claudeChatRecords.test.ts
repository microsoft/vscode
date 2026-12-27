/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { DisposableTracker, IDisposable, setDisposableTracker, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ClaudeChatRecords } from '../../node/claude/claudeChatRecords.js';
import { fixedChatOwnerRef } from '../../common/agent.js';

suite('ClaudeChatRecords', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const scope = { owner: fixedChatOwnerRef(URI.parse('test:/owner')), resource: URI.parse('test:/resource') };

	suite('record lifetime', () => {

		// The installed tracker cannot be read back, so instead of swapping the suite's tracker mid-test, these
		// tests install a readable one for the whole test (after the outer suite's) and check it for leaks here.
		let tracker: DisposableTracker;
		setup(() => {
			tracker = new DisposableTracker();
			setDisposableTracker(tracker);
		});
		teardown(function (this: Mocha.Context) {
			setDisposableTracker(null);
			if (this.currentTest?.state !== 'failed') {
				assert.strictEqual(tracker.computeLeakingDisposables()?.details, undefined);
			}
		});

		/**
		 * How many disposables a fresh collection still holds after `act`. The count sees a record only because
		 * each record owns one tracked client map; the tests assert that a record is counted, so they fail rather
		 * than pass vacuously if that stops being true.
		 */
		function heldDisposables(act: (records: ClaudeChatRecords<IDisposable>, waiting: CancellationTokenSource) => void): number {
			const before = tracker.getTrackedDisposables().length;
			const records = new ClaudeChatRecords<IDisposable>();
			const waiting = new CancellationTokenSource();
			try {
				act(records, waiting);
				return tracker.getTrackedDisposables().length - before;
			} finally {
				records.dispose();
				waiting.dispose();
			}
		}

		test('reading or removing what a chat does not have creates no record', () => {
			const empty = heldDisposables(() => { });
			assert.deepStrictEqual([
				heldDisposables(records => records.setBacking('chat', { sdkSessionId: 'sdk' })) > empty,
				heldDisposables(records => {
					records.getBacking('chat');
					records.getScope('chat');
					records.getClient('chat', 'client');
					Array.from(records.clients('chat'));
					records.cancelWaitingSends('chat');
				}),
				heldDisposables((records, waiting) => {
					records.deleteClient('chat', 'client');
					records.deleteWaitingSend('chat', waiting);
					records.forget('chat');
				}),
			], [true, empty, empty]);
		});

		test('removing a chat\'s last fact removes its record', () => {
			const empty = heldDisposables(() => { });
			assert.deepStrictEqual([
				heldDisposables(records => records.setBacking('chat', { sdkSessionId: 'sdk' })) > empty,
				heldDisposables(records => {
					records.setBacking('chat', { sdkSessionId: 'sdk' });
					records.setScope('chat', scope);
					records.forget('chat');
				}),
				heldDisposables(records => {
					records.setClient('chat', 'client', toDisposable(() => { }));
					records.deleteClient('chat', 'client');
				}),
				heldDisposables((records, waiting) => {
					records.addWaitingSend('chat', waiting);
					records.forget('chat');
					records.deleteWaitingSend('chat', waiting);
				}),
			], [true, empty, empty, empty]);
		});
	});

	suite('per-chat facts', () => {

		let records: ClaudeChatRecords<IDisposable>;
		setup(() => {
			records = disposables.add(new ClaudeChatRecords<IDisposable>());
		});

		test('facts are kept per chat, and forgetting one chat leaves the others', () => {
			const disposed: string[] = [];
			records.setBacking('a', { sdkSessionId: 'sdk-a' });
			records.setScope('b', scope);
			records.setClient('a', 'client', toDisposable(() => disposed.push('a')));
			records.setClient('b', 'client', toDisposable(() => disposed.push('b')));

			records.forget('a');

			assert.deepStrictEqual({
				backings: [records.getBacking('a'), records.getBacking('b')],
				scopeB: records.getScope('b'),
				clients: [[...records.clients('a')].length, [...records.clients('b')].length],
				disposed,
			}, {
				backings: [undefined, undefined],
				scopeB: scope,
				clients: [0, 1],
				disposed: ['a'],
			});
		});

		test('forgetting a chat leaves its waiting sends cancellable', () => {
			const waiting = disposables.add(new CancellationTokenSource());
			records.setBacking('chat', { sdkSessionId: 'sdk' });
			records.addWaitingSend('chat', waiting);

			records.forget('chat');
			records.cancelWaitingSends('chat');

			assert.deepStrictEqual({ backing: records.getBacking('chat'), cancelled: waiting.token.isCancellationRequested }, { backing: undefined, cancelled: true });
		});

		test('forgetAll forgets every chat even when a client throws while disposing', () => {
			const disposed: string[] = [];
			records.setBacking('a', { sdkSessionId: 'sdk-a' });
			records.setClient('a', 'client', toDisposable(() => { throw new Error('a failed'); }));
			records.setBacking('b', { sdkSessionId: 'sdk-b' });
			records.setClient('b', 'client', toDisposable(() => disposed.push('b')));

			assert.throws(() => records.forgetAll(), /a failed/);
			assert.deepStrictEqual({
				backings: [records.getBacking('a'), records.getBacking('b')],
				disposed,
			}, { backings: [undefined, undefined], disposed: ['b'] });
		});
	});
});
