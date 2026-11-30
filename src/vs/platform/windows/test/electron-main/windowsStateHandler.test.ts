/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { tmpdir } from 'os';
import { EventEmitter } from 'events';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { Event } from '../../../../base/common/event.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../log/common/log.js';
import { IStateService } from '../../../state/node/state.js';
import { TestLifecycleMainService } from '../../../test/electron-main/workbenchTestServices.js';
import { IWindowState as IWindowUIState, WindowMode } from '../../../window/electron-main/window.js';
import { IWindowsMainService } from '../../electron-main/windows.js';
import { getWindowsStateStoreData, IWindowsState, IWindowState, restoreWindowsState, WindowsStateHandler } from '../../electron-main/windowsStateHandler.js';
import { IWorkspaceIdentifier } from '../../../workspace/common/workspace.js';

suite('Windows State Storing', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function getUIState(): IWindowUIState {
		return {
			x: 0,
			y: 10,
			width: 100,
			height: 200,
			mode: 0
		};
	}

	function toWorkspace(uri: URI): IWorkspaceIdentifier {
		return {
			id: '1234',
			configPath: uri
		};
	}
	function assertEqualURI(u1: URI | undefined, u2: URI | undefined, message?: string): void {
		assert.strictEqual(u1 && u1.toString(), u2 && u2.toString(), message);
	}

	function assertEqualWorkspace(w1: IWorkspaceIdentifier | undefined, w2: IWorkspaceIdentifier | undefined, message?: string): void {
		if (!w1 || !w2) {
			assert.strictEqual(w1, w2, message);
			return;
		}
		assert.strictEqual(w1.id, w2.id, message);
		assertEqualURI(w1.configPath, w2.configPath, message);
	}

	function assertEqualWindowState(expected: IWindowState | undefined, actual: IWindowState | undefined, message?: string) {
		if (!expected || !actual) {
			assert.deepStrictEqual(expected, actual, message);
			return;
		}
		assert.strictEqual(expected.backupPath, actual.backupPath, message);
		assertEqualURI(expected.folderUri, actual.folderUri, message);
		assert.strictEqual(expected.remoteAuthority, actual.remoteAuthority, message);
		assert.strictEqual(expected.remoteConnectionTokenRequired, actual.remoteConnectionTokenRequired, message);
		assertEqualWorkspace(expected.workspace, actual.workspace, message);
		assert.deepStrictEqual(expected.uiState, actual.uiState, message);
	}

	function assertEqualWindowsState(expected: IWindowsState, actual: IWindowsState, message?: string) {
		assertEqualWindowState(expected.lastPluginDevelopmentHostWindow, actual.lastPluginDevelopmentHostWindow, message);
		assertEqualWindowState(expected.lastActiveWindow, actual.lastActiveWindow, message);
		assert.strictEqual(expected.openedWindows.length, actual.openedWindows.length, message);
		for (let i = 0; i < expected.openedWindows.length; i++) {
			assertEqualWindowState(expected.openedWindows[i], actual.openedWindows[i], message);
		}
	}

	function assertRestoring(state: IWindowsState, message?: string) {
		const stored = getWindowsStateStoreData(state);
		const restored = restoreWindowsState(stored);
		assertEqualWindowsState(state, restored, message);
	}

	const testBackupPath1 = join(tmpdir(), 'windowStateTest', 'backupFolder1');
	const testBackupPath2 = join(tmpdir(), 'windowStateTest', 'backupFolder2');

	const testWSPath = URI.file(join(tmpdir(), 'windowStateTest', 'test.code-workspace'));
	const testFolderURI = URI.file(join(tmpdir(), 'windowStateTest', 'testFolder'));

	const testRemoteFolderURI = URI.parse('foo://bar/c/d');

	test('stores only a non-secret authentication requirement for restoration', () => {
		const state: IWindowsState = {
			openedWindows: [{
				folderUri: URI.parse('vscode-remote://127.0.0.1:8000/project'),
				remoteAuthority: '127.0.0.1:8000',
				remoteConnectionTokenRequired: true,
				uiState: getUIState()
			}]
		};
		assertRestoring(state);
		assert.deepStrictEqual(Object.keys(getWindowsStateStoreData(state).openedWindows[0]).sort(), [
			'agentsMode', 'backupPath', 'folder', 'remoteAuthority', 'remoteConnectionTokenRequired', 'uiState', 'workspaceIdentifier'
		]);
	});

	test('storing and restoring', () => {
		let windowState: IWindowsState;
		windowState = {
			openedWindows: []
		};
		assertRestoring(windowState, 'no windows');
		windowState = {
			openedWindows: [{ backupPath: testBackupPath1, uiState: getUIState() }]
		};
		assertRestoring(windowState, 'empty workspace');

		windowState = {
			openedWindows: [{ backupPath: testBackupPath1, uiState: getUIState(), workspace: toWorkspace(testWSPath) }]
		};
		assertRestoring(windowState, 'workspace');

		windowState = {
			openedWindows: [{ backupPath: testBackupPath2, uiState: getUIState(), folderUri: testFolderURI }]
		};
		assertRestoring(windowState, 'folder');

		// A folder location carried by state of an older version is ignored
		const stored = getWindowsStateStoreData({ openedWindows: [{ backupPath: testBackupPath2, uiState: getUIState(), folderUri: testFolderURI }] });
		const restored = restoreWindowsState({ ...stored, openedWindows: stored.openedWindows.map(window => ({ ...window, folderLocation: { uri: 'file:///alt', label: 'Alt', providerId: 'p' } })) });
		assert.deepStrictEqual(Object.keys(restored.openedWindows[0]).includes('folderLocation'), false);

		windowState = {
			openedWindows: [{ backupPath: testBackupPath1, uiState: getUIState(), folderUri: testFolderURI }, { backupPath: testBackupPath1, uiState: getUIState(), folderUri: testRemoteFolderURI, remoteAuthority: 'bar' }]
		};
		assertRestoring(windowState, 'multiple windows');

		windowState = {
			openedWindows: [{ backupPath: testBackupPath1, uiState: { ...getUIState(), minimized: true }, folderUri: testFolderURI }]
		};
		assertRestoring(windowState, 'minimized window');

		windowState = {
			openedWindows: [
				{ backupPath: testBackupPath1, uiState: { ...getUIState(), alwaysOnTop: true }, folderUri: testFolderURI },
				{ backupPath: testBackupPath2, uiState: { ...getUIState(), alwaysOnTop: false }, folderUri: testRemoteFolderURI, remoteAuthority: 'bar' }
			]
		};
		assertRestoring(windowState, 'independent always-on-top states');

		windowState = {
			lastActiveWindow: { backupPath: testBackupPath2, uiState: getUIState(), folderUri: testFolderURI },
			openedWindows: []
		};
		assertRestoring(windowState, 'lastActiveWindow');

		windowState = {
			lastPluginDevelopmentHostWindow: { backupPath: testBackupPath2, uiState: getUIState(), folderUri: testFolderURI },
			openedWindows: []
		};
		assertRestoring(windowState, 'lastPluginDevelopmentHostWindow');
	});

	test('restores each window in its own Agents mode after a restart', () => {
		const stored = getWindowsStateStoreData({
			lastActiveWindow: { backupPath: testBackupPath1, uiState: getUIState(), agentsMode: true },
			openedWindows: [
				{ backupPath: testBackupPath1, uiState: getUIState(), agentsMode: true },
				{ backupPath: testBackupPath2, uiState: getUIState(), folderUri: testFolderURI },
				{ backupPath: testBackupPath2, uiState: getUIState(), workspace: toWorkspace(testWSPath), agentsMode: true },
			]
		});

		const restored = restoreWindowsState(JSON.parse(JSON.stringify(stored)));

		assert.deepStrictEqual({
			lastActiveWindow: restored.lastActiveWindow?.agentsMode,
			openedWindows: restored.openedWindows.map(window => window.agentsMode),
		}, {
			lastActiveWindow: true,
			openedWindows: [true, undefined, true],
		});
	});

	test('knows which empty windows hot exit restores in Agents mode', () => {
		const testBackupPath3 = join(tmpdir(), 'windowStateTest', 'backupFolder3');
		const state: IWindowsState = {
			lastActiveWindow: { backupPath: testBackupPath1, uiState: getUIState(), agentsMode: true },
			openedWindows: [
				{ backupPath: testBackupPath2, uiState: getUIState(), folderUri: testFolderURI, agentsMode: true },
				{ backupPath: testBackupPath3, uiState: getUIState() },
			]
		};

		const storedState = getWindowsStateStoreData(state);
		const stateService = upcastPartial<IStateService>({ getItem: <T>(key: string) => (key === 'windowsState' ? storedState : undefined) as T | undefined });
		const handler = store.add(new WindowsStateHandler(upcastPartial<IWindowsMainService>({ onDidChangeWindowsCount: Event.None, onDidDestroyWindow: Event.None }), stateService, new TestLifecycleMainService(), new NullLogService(), new TestConfigurationService(), new EventEmitter()));

		assert.deepStrictEqual(['backupFolder1', 'backupFolder2', 'backupFolder3', 'unknown'].map(backupFolder => handler.wasEmptyWindowInAgentsMode(backupFolder)), [true, false, false, false]);
	});

	test('removes the app blur listener when disposed', () => {
		const app = new EventEmitter();
		const handler = store.add(new WindowsStateHandler(
			upcastPartial<IWindowsMainService>({ onDidChangeWindowsCount: Event.None, onDidDestroyWindow: Event.None }),
			upcastPartial<IStateService>({ getItem: () => undefined }), new TestLifecycleMainService(), new NullLogService(), new TestConfigurationService(), app,
		));
		const before = app.listenerCount('browser-window-blur');
		handler.dispose();
		assert.deepStrictEqual({ before, after: app.listenerCount('browser-window-blur') }, { before: 1, after: 0 });
	});

	test('open 1_32', () => {
		const v1_32_workspace = `{
			"openedWindows": [],
			"lastActiveWindow": {
				"workspaceIdentifier": {
					"id": "53b714b46ef1a2d4346568b4f591028c",
					"configURIPath": "file:///home/user/workspaces/testing/custom.code-workspace"
				},
				"backupPath": "/home/user/.config/code-oss-dev/Backups/53b714b46ef1a2d4346568b4f591028c",
				"uiState": {
					"mode": 0,
					"x": 0,
					"y": 27,
					"width": 2560,
					"height": 1364
				}
			}
		}`;

		let windowsState = restoreWindowsState(JSON.parse(v1_32_workspace));
		let expected: IWindowsState = {
			openedWindows: [],
			lastActiveWindow: {
				backupPath: '/home/user/.config/code-oss-dev/Backups/53b714b46ef1a2d4346568b4f591028c',
				uiState: { mode: WindowMode.Maximized, x: 0, y: 27, width: 2560, height: 1364 },
				workspace: { id: '53b714b46ef1a2d4346568b4f591028c', configPath: URI.parse('file:///home/user/workspaces/testing/custom.code-workspace') }
			}
		};

		assertEqualWindowsState(expected, windowsState, 'v1_32_workspace');

		const v1_32_folder = `{
			"openedWindows": [],
			"lastActiveWindow": {
				"folder": "file:///home/user/workspaces/testing/folding",
				"backupPath": "/home/user/.config/code-oss-dev/Backups/1daac1621c6c06f9e916ac8062e5a1b5",
				"uiState": {
					"mode": 1,
					"x": 625,
					"y": 263,
					"width": 1718,
					"height": 953
				}
			}
		}`;

		windowsState = restoreWindowsState(JSON.parse(v1_32_folder));
		expected = {
			openedWindows: [],
			lastActiveWindow: {
				backupPath: '/home/user/.config/code-oss-dev/Backups/1daac1621c6c06f9e916ac8062e5a1b5',
				uiState: { mode: WindowMode.Normal, x: 625, y: 263, width: 1718, height: 953 },
				folderUri: URI.parse('file:///home/user/workspaces/testing/folding')
			}
		};
		assertEqualWindowsState(expected, windowsState, 'v1_32_folder');

		const v1_32_empty_window = ` {
			"openedWindows": [
			],
			"lastActiveWindow": {
				"backupPath": "/home/user/.config/code-oss-dev/Backups/1549539668998",
				"uiState": {
					"mode": 1,
					"x": 768,
					"y": 336,
					"width": 1200,
					"height": 800
				}
			}
		}`;

		windowsState = restoreWindowsState(JSON.parse(v1_32_empty_window));
		expected = {
			openedWindows: [],
			lastActiveWindow: {
				backupPath: '/home/user/.config/code-oss-dev/Backups/1549539668998',
				uiState: { mode: WindowMode.Normal, x: 768, y: 336, width: 1200, height: 800 }
			}
		};
		assertEqualWindowsState(expected, windowsState, 'v1_32_empty_window');
	});
});
