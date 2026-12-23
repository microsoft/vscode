/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ipcRenderer } from 'electron';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

/**
 * Runs steps against a real `BrowserView` in the test host's main process, see `test/unit/electron/index.js`.
 * Automation activity comes from Playwright's file chooser interception on an attached CDP session.
 */
function runFrameCapture(steps: string[]): Promise<{ commands: unknown[]; snapshots: unknown[][] }> {
	return ipcRenderer.invoke('vscode:test-browser-view-frame-capture', steps);
}

const start = ['Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 }];
const stop = 'Page.stopScreencast';

suite('BrowserView frame capture', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('captures tiny unacknowledged frames only while automation is active and the view is hidden', async () => {
		const { commands } = await runFrameCapture([
			'activate', 'settle',
			'show', 'settle',
			'hide', 'settle',
			'deactivate', 'settle',
			'activate', 'settle',
			'dispose', 'settle',
		]);

		assert.deepStrictEqual(commands, [start, stop, start, stop, start]);
	});

	test('serializes visibility and activity changes while start and stop are pending', async () => {
		const { commands, snapshots } = await runFrameCapture([
			'hold 2',
			'activate', 'waitFor 1',
			'show', 'deactivate',
			'release', 'waitFor 2',
			'activate', 'hide', 'snapshot',
			'release', 'settle',
			'deactivate', 'settle',
		]);

		assert.deepStrictEqual({ commands, snapshots }, {
			commands: [start, stop, start, stop],
			snapshots: [[start, stop]],
		});
	});
});
