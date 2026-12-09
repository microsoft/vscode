/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildCanvasServerEnvironment } from '../../../node/canvasPackages/canvasServerProcess.js';

suite('canvasServerProcess', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const host = {
		PATH: '/usr/bin', HOME: '/home/u', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', TMPDIR: '/tmp', LANG: 'en_US.UTF-8', LC_ALL: 'C', LC_CTYPE: 'UTF-8', TZ: 'UTC',
		GITHUB_TOKEN: 'secret', VSCODE_IPC_HOOK: 'x', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', SystemRoot: 'C:\\Windows', Path: 'C:\\bin',
	};

	test('keeps only the allow-listed variables on POSIX', () => {
		assert.deepStrictEqual(buildCanvasServerEnvironment(host, 'darwin'), {
			PATH: '/usr/bin', HOME: '/home/u', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', TMPDIR: '/tmp', LANG: 'en_US.UTF-8', LC_ALL: 'C', LC_CTYPE: 'UTF-8', TZ: 'UTC',
		});
	});

	test('matches names case-insensitively on Windows and adds the Windows variables', () => {
		assert.deepStrictEqual(buildCanvasServerEnvironment({ ...host, ComSpec: 'cmd.exe', 'ProgramFiles(x86)': 'C:\\p', WINDIR: 'C:\\Windows', vscode_x: '1', APPDATA: 'a' }, 'win32'), {
			PATH: '/usr/bin', HOME: '/home/u', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', TMPDIR: '/tmp', LANG: 'en_US.UTF-8', LC_ALL: 'C', LC_CTYPE: 'UTF-8', TZ: 'UTC',
			SystemRoot: 'C:\\Windows', Path: 'C:\\bin', ComSpec: 'cmd.exe', 'ProgramFiles(x86)': 'C:\\p', WINDIR: 'C:\\Windows', APPDATA: 'a',
		});
	});
});
