/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { collectIndexedSearchDiagnostics, resolveCopilotCacheHome } from '../../node/copilot/copilotIndexedSearchDiagnostics.js';

suite('CopilotIndexedSearchDiagnostics', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;

	setup(async () => {
		root = await mkdtemp(join(tmpdir(), 'copilot-indexed-search-diagnostics-'));
	});

	teardown(async () => {
		await rm(root, { recursive: true, force: true });
	});

	test('resolves the runtime cache home on each platform', () => {
		assert.deepStrictEqual({
			override: resolveCopilotCacheHome({ COPILOT_CACHE_HOME: '/custom' }, 'darwin', '/home/me'),
			darwin: resolveCopilotCacheHome({}, 'darwin', '/home/me'),
			win32: resolveCopilotCacheHome({ LOCALAPPDATA: '/local' }, 'win32', '/home/me'),
			linuxXdg: resolveCopilotCacheHome({ XDG_CACHE_HOME: '/xdg' }, 'linux', '/home/me'),
			linux: resolveCopilotCacheHome({}, 'linux', '/home/me'),
		}, {
			override: '/custom',
			darwin: join('/home/me', 'Library', 'Caches', 'copilot'),
			win32: join('/local', 'copilot'),
			linuxXdg: join('/xdg', 'copilot'),
			linux: join('/home/me', '.cache', 'copilot'),
		});
	});

	test('copies redacted coordinator state and lists namespace files without walking index contents', async () => {
		const cache = join(root, 'cache');
		await mkdir(join(cache, 'tgrep-runtime-v2', 'control'), { recursive: true });
		await writeFile(join(cache, 'tgrep-runtime-v2', 'coordinator.json'), JSON.stringify({ pid: 41, registrations: [{ port: 60278, recoveryToken: 'abc' }] }));
		await writeFile(join(cache, 'tgrep-runtime-v2', 'control', 'ns1.json'), JSON.stringify({ collection_cursor: 7, receipt: { bearer: 'xyz', state: 'preparing' } }));
		await writeFile(join(cache, 'tgrep-runtime-v2', 'control', 'notes.txt'), 'ignored');
		const namespace = join(cache, 'tgrep-shared', 'tgrep-managed-v2', 'ns1');
		await mkdir(join(namespace, 'blocks'), { recursive: true });
		await writeFile(join(namespace, 'catalog.sqlite'), Buffer.alloc(10));
		await writeFile(join(namespace, 'checkpoint.tgm'), Buffer.alloc(5));
		await writeFile(join(namespace, 'blocks', 'sealed'), Buffer.alloc(100));
		const output = join(root, 'output');

		const wrote = await collectIndexedSearchDiagnostics(cache, output);

		const readJson = async (...segments: string[]) => JSON.parse(await readFile(join(output, 'tgrep', ...segments), 'utf8'));
		assert.deepStrictEqual({
			wrote,
			entries: (await readdir(join(output, 'tgrep'), { recursive: true })).map(entry => entry.toString().replace(/\\/g, '/')).sort(),
			coordinator: await readJson('runtime', 'coordinator.json'),
			control: await readJson('runtime', 'control', 'ns1.json'),
			namespaces: await readJson('namespaces.json'),
		}, {
			wrote: true,
			entries: ['namespaces.json', 'runtime', 'runtime/control', 'runtime/control/ns1.json', 'runtime/coordinator.json'],
			coordinator: { pid: 41, registrations: [{ port: 60278, recoveryToken: '<redacted>' }] },
			control: { collection_cursor: 7, receipt: { bearer: '<redacted>', state: 'preparing' } },
			namespaces: { cacheHome: cache, namespaces: [{ name: 'ns1', topLevelBytes: 15, files: [{ name: 'catalog.sqlite', bytes: 10 }, { name: 'checkpoint.tgm', bytes: 5 }] }] },
		});
	});

	test('writes nothing when there is no indexed-search state', async () => {
		const output = join(root, 'output');
		assert.deepStrictEqual({
			wrote: await collectIndexedSearchDiagnostics(join(root, 'missing'), output),
			output: await readdir(output).catch(() => 'missing'),
		}, { wrote: false, output: 'missing' });
	});
});
