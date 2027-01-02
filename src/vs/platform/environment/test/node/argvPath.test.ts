/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getArgvConfigCandidates, getXdgConfigHome, resolveArgvConfigPath } from '../../common/argvPath.js';
import { getArgvConfigPath } from '../../node/argvPath.js';

suite('argvPath', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('getXdgConfigHome', () => {
		test('uses XDG_CONFIG_HOME when absolute and non-empty', () => {
			assert.strictEqual(getXdgConfigHome('/home/user', '/custom/config'), '/custom/config');
		});

		test('falls back to ~/.config when unset, empty, or relative', () => {
			assert.strictEqual(getXdgConfigHome('/home/user', undefined), '/home/user/.config');
			assert.strictEqual(getXdgConfigHome('/home/user', ''), '/home/user/.config');
			assert.strictEqual(getXdgConfigHome('/home/user', './relative/config'), '/home/user/.config');
		});
	});

	suite('getArgvConfigCandidates', () => {
		test('Linux uses XDG primary and legacy fallback with product dataFolderName', () => {
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'linux',
					homeDir: '/home/user',
					dataFolderName: '.vscode',
					xdgConfigHome: '/xdg/config'
				}),
				{
					primary: '/xdg/config/.vscode/argv.json',
					fallback: '/home/user/.vscode/argv.json'
				}
			);
		});

		test('Linux defaults XDG_CONFIG_HOME to ~/.config', () => {
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'linux',
					homeDir: '/home/user',
					dataFolderName: '.vscode-oss'
				}),
				{
					primary: '/home/user/.config/.vscode-oss/argv.json',
					fallback: '/home/user/.vscode-oss/argv.json'
				}
			);
		});

		test('Linux omits duplicate fallback when XDG_CONFIG_HOME equals homeDir', () => {
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'linux',
					homeDir: '/home/user',
					dataFolderName: '.vscode',
					xdgConfigHome: '/home/user'
				}),
				{
					primary: '/home/user/.vscode/argv.json'
				}
			);
		});

		test('preserves stable, Insiders, OSS, and dev dataFolderName variants', () => {
			for (const dataFolderName of ['.vscode', '.vscode-insiders', '.vscode-oss', '.vscode-oss-dev']) {
				assert.deepStrictEqual(
					getArgvConfigCandidates({
						platform: 'linux',
						homeDir: '/home/user',
						dataFolderName,
						xdgConfigHome: '/xdg'
					}),
					{
						primary: `/xdg/${dataFolderName}/argv.json`,
						fallback: `/home/user/${dataFolderName}/argv.json`
					}
				);
			}
		});

		test('portable mode overrides XDG_CONFIG_HOME and legacy path on all platforms', () => {
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'linux',
					homeDir: '/home/user',
					dataFolderName: '.vscode',
					vscodePortable: '/portable',
					xdgConfigHome: '/xdg'
				}),
				{ primary: '/portable/argv.json' }
			);
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'darwin',
					homeDir: '/Users/user',
					dataFolderName: '.vscode',
					vscodePortable: '/portable'
				}),
				{ primary: '/portable/argv.json' }
			);
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'win32',
					homeDir: 'C:\\Users\\user',
					dataFolderName: '.vscode',
					vscodePortable: 'D:\\portable'
				}),
				{ primary: 'D:\\portable\\argv.json' }
			);
		});

		test('Windows and macOS ignore XDG_CONFIG_HOME and keep homeDir path', () => {
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'win32',
					homeDir: 'C:\\Users\\user',
					dataFolderName: '.vscode',
					xdgConfigHome: 'D:\\xdg'
				}),
				{ primary: 'C:\\Users\\user\\.vscode\\argv.json' }
			);
			assert.deepStrictEqual(
				getArgvConfigCandidates({
					platform: 'darwin',
					homeDir: '/Users/user',
					dataFolderName: '.vscode-insiders',
					xdgConfigHome: '/xdg'
				}),
				{ primary: '/Users/user/.vscode-insiders/argv.json' }
			);
		});
	});

	suite('resolveArgvConfigPath', () => {
		const linuxOptions = {
			platform: 'linux',
			homeDir: '/home/user',
			dataFolderName: '.vscode',
			xdgConfigHome: '/xdg'
		};
		const xdgPath = '/xdg/.vscode/argv.json';
		const legacyPath = '/home/user/.vscode/argv.json';

		test('returns XDG path when neither file exists', () => {
			assert.strictEqual(resolveArgvConfigPath(linuxOptions, () => false), xdgPath);
		});

		test('falls back to legacy path when only legacy file exists', () => {
			assert.strictEqual(resolveArgvConfigPath(linuxOptions, p => p === legacyPath), legacyPath);
		});

		test('returns XDG path when only XDG file exists', () => {
			assert.strictEqual(resolveArgvConfigPath(linuxOptions, p => p === xdgPath), xdgPath);
		});

		test('prefers XDG path when both files exist', () => {
			assert.strictEqual(resolveArgvConfigPath(linuxOptions, p => p === xdgPath || p === legacyPath), xdgPath);
		});

		test('portable mode ignores existing XDG and legacy files', () => {
			assert.strictEqual(
				resolveArgvConfigPath({ ...linuxOptions, vscodePortable: '/portable' }, () => true),
				'/portable/argv.json'
			);
		});

		test('ignores relative XDG_CONFIG_HOME when resolving fallback', () => {
			assert.strictEqual(
				resolveArgvConfigPath({ ...linuxOptions, xdgConfigHome: 'relative/xdg' }, () => false),
				'/home/user/.config/.vscode/argv.json'
			);
		});
	});

	test('getArgvConfigPath resolves against real filesystem on Linux without modifying files', () => {
		const root = fs.mkdtempSync(join(tmpdir(), 'vscode-argv-path-'));
		store.add(toDisposable(() => fs.rmSync(root, { recursive: true, force: true })));

		const virtualHome = '/virtual-home';
		const virtualXdg = '/virtual-xdg';
		const toDiskPath = (p: string) => {
			if (p.startsWith(virtualHome)) {
				return join(root, 'home', p.slice(virtualHome.length));
			}
			if (p.startsWith(virtualXdg)) {
				return join(root, 'xdg', p.slice(virtualXdg.length));
			}
			return p;
		};
		const diskExistsSync = (p: string) => fs.existsSync(toDiskPath(p));

		const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: virtualXdg };
		const xdgArgv = `${virtualXdg}/.vscode-oss/argv.json`;
		const legacyArgv = `${virtualHome}/.vscode-oss/argv.json`;

		// Neither exists -> XDG path
		assert.strictEqual(getArgvConfigPath('.vscode-oss', env, virtualHome, 'linux', diskExistsSync), xdgArgv);

		// Only legacy exists -> legacy path (file untouched)
		fs.mkdirSync(join(root, 'home', '.vscode-oss'), { recursive: true });
		fs.writeFileSync(join(root, 'home', '.vscode-oss', 'argv.json'), '{"locale":"en"}');
		assert.strictEqual(getArgvConfigPath('.vscode-oss', env, virtualHome, 'linux', diskExistsSync), legacyArgv);
		assert.strictEqual(fs.existsSync(join(root, 'xdg', '.vscode-oss', 'argv.json')), false);

		// Both exist -> XDG path (legacy file still untouched)
		fs.mkdirSync(join(root, 'xdg', '.vscode-oss'), { recursive: true });
		fs.writeFileSync(join(root, 'xdg', '.vscode-oss', 'argv.json'), '{"locale":"fr"}');
		assert.strictEqual(getArgvConfigPath('.vscode-oss', env, virtualHome, 'linux', diskExistsSync), xdgArgv);
		assert.strictEqual(fs.existsSync(join(root, 'home', '.vscode-oss', 'argv.json')), true);
	});
});
