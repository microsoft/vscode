/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ipcRenderer } from 'electron';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

suite('WindowsMainService - Open in Agents mode', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('opens an empty window in Agents mode, scoped to the requested folder', async () => {
		assert.deepStrictEqual(await ipcRenderer.invoke('vscode:test-open-empty-window-agents-mode', 'file:///work/repo'), {
			empty: true, agentsMode: true, agentsModeScope: 'file:///work/repo', agentsModeSession: undefined,
		});
	});

	test('opens an empty window normally without an Agents mode scope', async () => {
		assert.deepStrictEqual(await ipcRenderer.invoke('vscode:test-open-empty-window-agents-mode'), {
			empty: true, agentsMode: undefined, agentsModeScope: undefined, agentsModeSession: undefined,
		});
	});

	test('opens an empty window in Agents mode for a session, carrying the session and the chat to open', async () => {
		assert.deepStrictEqual(await ipcRenderer.invoke('vscode:test-open-empty-window-agents-mode', undefined, { session: 'copilotcli:/s1', chat: 'copilotcli:/s1/chat2' }), {
			empty: true, agentsMode: true, agentsModeScope: undefined, agentsModeSession: { session: 'copilotcli:/s1', chat: 'copilotcli:/s1/chat2' },
		});
	});

	test('a restored empty window gets no session to open', async () => {
		assert.deepStrictEqual(await ipcRenderer.invoke('vscode:test-open-empty-window-agents-mode', undefined, { session: 'copilotcli:/s1' }, true), {
			empty: true, agentsMode: undefined, agentsModeScope: undefined, agentsModeSession: undefined,
		});
	});
});
