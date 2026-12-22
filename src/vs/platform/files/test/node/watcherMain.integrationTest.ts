/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { fork } from 'child_process';
import { once } from 'events';
import { FileAccess } from '../../../../base/common/network.js';
import { isLinux } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

(isLinux ? suite : suite.skip)('File Watcher (child process)', function () {
	this.timeout(15000);
	ensureNoDisposablesAreLeakedInTestSuite();

	async function runWatcher(parentLoss: 'disconnect' | 'missingPid', useSigterm = true) {
		const missingPid = 0x7fffffff; // Outside the Linux PID range.
		const child = fork(FileAccess.asFileUri('bootstrap-fork.js').fsPath, ['--type=fileWatcher'], {
			env: {
				...process.env,
				ELECTRON_RUN_AS_NODE: process.versions.electron ? '1' : undefined,
				VSCODE_PARENT_PID: String(parentLoss === 'missingPid' ? missingPid : process.pid),
				VSCODE_ESM_ENTRYPOINT: 'vs/platform/files/node/watcher/watcherMain',
				VSCODE_SIGTERM_ON_PARENT_LOSS: useSigterm ? 'true' : undefined
			},
			execArgv: [],
			timeout: 10000,
			killSignal: 'SIGKILL'
		});

		let initialized = false;
		child.once('message', () => {
			initialized = true;
			if (parentLoss === 'disconnect') {
				child.disconnect();
			}
		});

		const [code, signal] = await once(child, 'exit');
		return { initialized, code, signal };
	}

	test('terminates on IPC disconnect while the parent is still alive', async () => {
		assert.deepStrictEqual(await runWatcher('disconnect'), { initialized: true, code: null, signal: 'SIGTERM' });
	});

	test('only uses SIGTERM on parent PID loss when opted in', async () => {
		assert.deepStrictEqual(await Promise.all([runWatcher('missingPid'), runWatcher('missingPid', false)]), [
			{ initialized: true, code: null, signal: 'SIGTERM' },
			{ initialized: true, code: 0, signal: null }
		]);
	});
});
