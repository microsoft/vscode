/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChildProcess, fork } from 'child_process';
import { once } from 'events';
import { FileAccess } from '../../../../base/common/network.js';
import { isLinux } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

(isLinux ? suite : suite.skip)('File Watcher (child process)', function () {
	this.timeout(15000);
	ensureNoDisposablesAreLeakedInTestSuite();

	async function assertWatcherTermination(parentPid: number, onReady?: (watcher: ChildProcess) => void): Promise<void> {
		const watcher = fork(FileAccess.asFileUri('bootstrap-fork').fsPath, ['--type=fileWatcher'], {
			env: {
				...process.env,
				VSCODE_ESM_ENTRYPOINT: 'vs/platform/files/node/watcher/watcherMain',
				VSCODE_PARENT_PID: String(parentPid)
			},
			execArgv: [],
			signal: AbortSignal.timeout(10000),
			killSignal: 'SIGKILL'
		});

		let initialized = false;
		watcher.once('message', () => {
			initialized = true;
			onReady?.(watcher);
		});

		// An idle watcher can exit cleanly even if a scan would block shutdown.
		// Check the signal path without relying on the duration of a scan.
		const [code, signal] = await once(watcher, 'exit');
		assert.deepStrictEqual({ initialized, code, signal }, { initialized: true, code: null, signal: 'SIGTERM' });
	}

	test('terminates when its only IPC client disconnects while the parent is still alive', async () => {
		await assertWatcherTermination(process.pid, watcher => watcher.disconnect());
	});

	test('terminates when the parent PID disappears even if IPC is still open', async () => {
		await assertWatcherTermination(0x7fffffff); // Outside the Linux PID range, so the probe returns ESRCH.
	});
});
