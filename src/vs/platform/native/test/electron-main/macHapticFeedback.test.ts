/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChildProcess } from 'child_process';
import type { BrowserWindow } from 'electron';
import { EventEmitter } from 'events';
import sinon from 'sinon';
import { DeferredPromise } from '../../../../base/common/async.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { playMacHapticFeedback } from '../../electron-main/macHapticFeedback.js';

suite('macOS haptic feedback', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	class TestWindow extends EventEmitter {
		focused = true;
		destroyed = false;
		isFocused(): boolean { return this.focused; }
		isDestroyed(): boolean { return this.destroyed; }
	}

	function createHarness() {
		const window = new TestWindow();
		const completion = new DeferredPromise<{ stdout: string; stderr: string }>();
		const child = new ChildProcess();
		const kill = sinon.stub(child, 'kill').callsFake(() => {
			void completion.error(new Error('Process terminated'));
			return true;
		});
		const run = sinon.spy(() => Object.assign(completion.p, { child }));
		const nativeWindow: BrowserWindow = upcastPartial<BrowserWindow>({
			isFocused: () => window.isFocused(),
			isDestroyed: () => window.isDestroyed(),
			on: (event: string, listener: Parameters<EventEmitter['on']>[1]) => {
				window.on(event, listener);
				return nativeWindow;
			},
			removeListener: (event: string, listener: Parameters<EventEmitter['removeListener']>[1]) => {
				window.removeListener(event, listener);
				return nativeWindow;
			},
		});
		return { window, completion, kill, run, play: () => playMacHapticFeedback(nativeWindow, run) };
	}

	for (const event of ['blur', 'closed']) {
		test(`cancels the process on originating window ${event} and removes listeners`, async () => {
			const harness = createHarness();
			const playback = harness.play();
			harness.window.focused = false;
			harness.window.emit(event);
			harness.window.emit(event);
			const requested = await playback;

			assert.deepStrictEqual({
				requested,
				kills: harness.kill.callCount,
				blurListeners: harness.window.listenerCount('blur'),
				closeListeners: harness.window.listenerCount('closed'),
			}, { requested: false, kills: 1, blurListeners: 0, closeListeners: 0 });
		});
	}

	test('does not start a process for an unfocused or destroyed window', async () => {
		const unfocused = createHarness();
		unfocused.window.focused = false;
		const destroyed = createHarness();
		destroyed.window.destroyed = true;

		assert.deepStrictEqual({
			unfocused: await unfocused.play(),
			destroyed: await destroyed.play(),
			starts: unfocused.run.callCount + destroyed.run.callCount,
		}, { unfocused: false, destroyed: false, starts: 0 });
	});

	test('removes listeners after completion without killing the completed process', async () => {
		const harness = createHarness();
		const playback = harness.play();
		await harness.completion.complete({ stdout: 'true\n', stderr: '' });
		const requested = await playback;
		harness.window.emit('blur');

		assert.deepStrictEqual({
			requested,
			kills: harness.kill.callCount,
			blurListeners: harness.window.listenerCount('blur'),
			closeListeners: harness.window.listenerCount('closed'),
		}, { requested: true, kills: 0, blurListeners: 0, closeListeners: 0 });
	});

	for (const output of ['false\n', 'invalid']) {
		test(`handles script response ${output.trim()} and removes listeners`, async () => {
			const harness = createHarness();
			const playback = harness.play();
			await harness.completion.complete({ stdout: output, stderr: '' });
			if (output === 'invalid') {
				await assert.rejects(playback, /Unexpected response/);
			} else {
				assert.strictEqual(await playback, false);
			}
			assert.deepStrictEqual(harness.window.eventNames(), []);
		});
	}

	test('propagates process failures and removes listeners', async () => {
		const harness = createHarness();
		const playback = harness.play();
		await harness.completion.error(new Error('Unable to start osascript'));

		await assert.rejects(playback, /Unable to start osascript/);
		assert.deepStrictEqual(harness.window.eventNames(), []);
	});
});
