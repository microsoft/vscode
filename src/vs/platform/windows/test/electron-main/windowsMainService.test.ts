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
			empty: true, agentsMode: true, agentsModeScope: 'file:///work/repo',
		});
	});

	test('opens an empty window normally without an Agents mode scope', async () => {
		assert.deepStrictEqual(await ipcRenderer.invoke('vscode:test-open-empty-window-agents-mode'), {
			empty: true, agentsMode: undefined, agentsModeScope: undefined,
		});
	});
});
