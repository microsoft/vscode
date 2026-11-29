/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ipcRenderer } from 'electron';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

suite('WindowsMainService - Open in Agents mode', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('loads a new local folder and workspace with Agents mode requested', async () => {
		const selectedChat = 'agent-host-copilotcli:/selected-session';
		assert.deepStrictEqual([
			await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'folder', true, selectedChat),
			await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'workspace', true),
		], [
			{ targetMatches: true, remoteAuthority: undefined, agentsMode: true, openedChat: selectedChat },
			{ targetMatches: true, remoteAuthority: undefined, agentsMode: true, openedChat: undefined },
		]);
	});

	test('opens remote and virtual folders normally even when Agents mode is requested', async () => {
		assert.deepStrictEqual([
			await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'remoteFolder', true),
			await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'virtualFolder', true),
		], [
			{ targetMatches: true, remoteAuthority: 'ssh-remote+test', agentsMode: undefined, openedChat: undefined },
			{ targetMatches: true, remoteAuthority: undefined, agentsMode: undefined, openedChat: undefined },
		]);
	});

	test('opens a new local folder normally without an Agents mode request', async () => {
		assert.deepStrictEqual(await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'folder'), {
			targetMatches: true, remoteAuthority: undefined, agentsMode: undefined, openedChat: undefined,
		});
	});

	test('reveals an existing folder or workspace without changing its mode and hands off the session', async () => {
		const session = 'agent-host-copilotcli:/selected';
		assert.deepStrictEqual([
			await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'folder', true, session, true),
			await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'workspace', true, session, true),
		], Array(2).fill({ loaded: false, focused: true, agentsMode: false, openedChat: session, providerAware: true }));
	});

	test('does not opt a local workspace file with a virtual folder into Agents mode', async () => {
		assert.deepStrictEqual(await ipcRenderer.invoke('vscode:test-open-window-agents-mode', 'mixedWorkspace', true), {
			targetMatches: true, remoteAuthority: undefined, agentsMode: undefined, openedChat: undefined,
		});
	});
});
