/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtHostConfigProvider, IExtHostConfiguration } from '../../common/extHostConfiguration.js';
import { IExtHostExtensionService } from '../../common/extHostExtensionService.js';
import { IExtHostTerminalService } from '../../common/extHostTerminalService.js';
import { IExtHostTerminalShellIntegration } from '../../common/extHostTerminalShellIntegration.js';
import { ExtHostDebugService } from '../../node/extHostDebugService.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('ExtHostDebugService (node)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let service: ExtHostDebugService;
	let createdTerminals: number;

	setup(() => {
		createdTerminals = 0;
		service = store.add(new ExtHostDebugService(
			SingleProxyRPCProtocol({ $sessionCached() { } }),
			undefined!,
			upcastPartial<IExtHostExtensionService>({ getExtensionRegistry: () => new Promise(() => { }) }),
			upcastPartial<IExtHostConfiguration>({
				getConfigProvider: async () => upcastPartial<ExtHostConfigProvider>({ getConfiguration: () => upcastPartial<vscode.WorkspaceConfiguration>({ get: () => undefined }) })
			}),
			upcastPartial<IExtHostTerminalService>({
				onDidCloseTerminal: Event.None,
				onDidWriteTerminalData: Event.None,
				getDefaultShell: () => 'bash',
				getDefaultShellArgs: () => [],
				createTerminalFromOptions: ({ name }) => {
					createdTerminals++;
					// Without a process id, the terminal counts as running a program
					return upcastPartial<vscode.Terminal>({ name, processId: Promise.resolve(undefined), state: { isInteractedWith: true, shell: undefined }, show() { }, sendText() { } });
				}
			}),
			upcastPartial<IExtHostTerminalShellIntegration>({ onDidChangeTerminalShellIntegration: Event.None }),
			undefined!, undefined!, undefined!, undefined!, undefined!
		));
	});

	function run(sessionId: string): Promise<number | undefined> {
		return service.$runInTerminal({ kind: 'integrated', cwd: '/', args: ['echo'] }, sessionId);
	}

	function end(sessionId: string): Promise<void> {
		return service.$acceptDebugSessionTerminated({ id: sessionId, type: 'test', name: sessionId, folderUri: undefined, configuration: { type: 'test', request: 'launch', name: sessionId }, parent: undefined });
	}

	test('does not reuse the running terminal of a session that ended while the terminal started', () => runWithFakedTimers({}, async () => {
		const first = run('first');
		await timeout(0); // the terminal is created and waits for its shell
		await end('first');
		await first;
		// Its end is not announced, which must not leave a listener behind
		await run('second');
		assert.strictEqual(createdTerminals, 2);
	}));

	test('reuses the terminal of a session that ended later', () => runWithFakedTimers({}, async () => {
		await run('first');
		await end('first');
		await run('second');
		assert.strictEqual(createdTerminals, 1);
	}));

	test('does not reuse the running terminal of a restarted session that ended while the terminal was prepared', () => runWithFakedTimers({}, async () => {
		await run('first');
		await end('first');
		const restarted = run('first');
		await timeout(0);
		await end('first');
		await restarted;
		await run('second');
		assert.strictEqual(createdTerminals, 2);
	}));
});
