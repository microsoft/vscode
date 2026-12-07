/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import type { BrowserWindow } from 'electron';
import { promisify } from 'util';
import { Event } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';

function runHapticScript() {
	// The prototype uses public AppKit through JXA rather than adding a native dependency.
	const script = `ObjC.import('AppKit');
function run(args) {
	const isForeground = () => $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier === Number(args[0]);
	if (!isForeground()) {
		return false;
	}
	const performer = $.NSHapticFeedbackManager.defaultPerformer;
	performer.performFeedbackPatternPerformanceTime($.NSHapticFeedbackPatternGeneric, $.NSHapticFeedbackPerformanceTimeNow);
	$.NSThread.sleepForTimeInterval(0.06);
	if (isForeground()) {
		performer.performFeedbackPatternPerformanceTime($.NSHapticFeedbackPatternGeneric, $.NSHapticFeedbackPerformanceTimeNow);
	}
	return true;
}`;
	return promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, String(process.pid)], { timeout: 2000 });
}

export async function playMacHapticFeedback(window: BrowserWindow, run = runHapticScript): Promise<boolean> {
	if (window.isDestroyed() || !window.isFocused()) {
		return false;
	}

	const disposables = new DisposableStore();
	let interrupted = false;
	try {
		const execution = run();
		disposables.add(Event.once(Event.any(
			Event.fromNodeEventEmitter(window, 'blur'),
			Event.fromNodeEventEmitter(window, 'closed'),
		))(() => {
			interrupted = true;
			execution.child.kill();
		}));
		const { stdout } = await execution;
		if (interrupted) {
			return false;
		}
		const result = stdout.trim();
		if (result !== 'true' && result !== 'false') {
			throw new Error('Unexpected response from the macOS haptic feedback prototype.');
		}
		return result === 'true';
	} catch (error) {
		if (interrupted) {
			return false;
		}
		throw error;
	} finally {
		disposables.dispose();
	}
}
