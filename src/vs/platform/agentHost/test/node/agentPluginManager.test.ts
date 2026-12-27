/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Schemas } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileDeleteOptions } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { DiskFileSystemProvider } from '../../../files/node/diskFileSystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';
import { AGENT_CLIENT_SCHEME, toAgentClientUri } from '../../common/agentClientUri.js';
import { AUTOMATION_ACTIVE_CLIENT_ID, toAgentHostFileUri } from '../../common/agentPluginManager.js';
import { customizationId, type ClientPluginCustomization, type PluginCustomization } from '../../common/state/sessionState.js';
import { CustomizationType } from '../../common/state/protocol/state.js';
import { AgentPluginManager, restoreSyncedCustomizationExecutables } from '../../node/agentPluginManager.js';
import { AgentHostAutomationCustomizations } from '../../node/agentHostAutomationCustomizations.js';
import { SYNCED_CUSTOMIZATION_EXECUTABLES, SYNCED_CUSTOMIZATION_SCHEME } from '../../common/agentHostCustomizationUri.js';

/**
 * In-memory provider that can simulate a locked (undeletable) resource, like a
 * directory still held by a running session, so eviction fails with an error.
 */
class LockableInMemoryFileSystemProvider extends InMemoryFileSystemProvider {
	readonly lockedPaths = new Set<string>();
	readonly cacheReadStarted = new DeferredPromise<void>();
	readonly operationLog: string[] = [];
	cacheReadBarrier: DeferredPromise<void> | undefined;

	override async delete(resource: URI, opts: IFileDeleteOptions): Promise<void> {
		for (const locked of this.lockedPaths) {
			if (resource.path.includes(locked)) {
				throw new Error('EBUSY: resource busy or locked');
			}
		}
		return super.delete(resource, opts);
	}

	override async readFile(resource: URI): Promise<Uint8Array> {
		const content = await super.readFile(resource);
		if (this.cacheReadBarrier && resource.path.endsWith('/agentPlugins/cache.json')) {
			this.cacheReadStarted.complete();
			await this.cacheReadBarrier.p;
			this.operationLog.push('cache-read-complete');
		}
		return content;
	}

	override async mkdir(resource: URI): Promise<void> {
		if (this.cacheReadBarrier && resource.path.includes('/agentPlugins/') && !resource.path.endsWith('/cache.json')) {
			this.operationLog.push('plugin-materialize');
		}
		return super.mkdir(resource);
	}
}

suite('AgentPluginManager', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let fileService: FileService;
	let provider: LockableInMemoryFileSystemProvider;
	let manager: AgentPluginManager;
	const basePath = URI.from({ scheme: Schemas.inMemory, path: '/userData' });

	setup(() => {
		fileService = disposables.add(new FileService(new NullLogService()));
		provider = disposables.add(new LockableInMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(Schemas.inMemory, provider));
		disposables.add(fileService.registerProvider(AGENT_CLIENT_SCHEME, disposables.add(new InMemoryFileSystemProvider())));
		manager = new AgentPluginManager(basePath, fileService, new NullLogService());
	});


	function pluginUri(name: string): string {
		return URI.from({ scheme: Schemas.inMemory, path: `/plugins/${name}` }).toString();
	}

	function makeRef(name: string, nonce?: string): ClientPluginCustomization {
		const uri = pluginUri(name);
		return {
			type: CustomizationType.Plugin,
			id: customizationId(uri),
			uri,
			name: `Plugin ${name}`,
			...(nonce !== undefined ? { nonce } : {}),
		};
	}

	async function seedPluginDir(name: string, files: Record<string, string>): Promise<void> {
		const originalUri = URI.from({ scheme: Schemas.inMemory, path: `/plugins/${name}` });
		const agentClientDir = toAgentClientUri(originalUri, 'test-client');
		await fileService.createFolder(agentClientDir);
		for (const [fileName, content] of Object.entries(files)) {
			await fileService.writeFile(URI.joinPath(agentClientDir, fileName), VSBuffer.fromString(content));
		}
	}

	async function readCacheNonces(): Promise<Set<string>> {
		const cachePath = URI.joinPath(basePath, 'agentPlugins', 'cache.json');
		const content = await fileService.readFile(cachePath);
		const entries: { uri: string; nonce: string }[] = JSON.parse(content.value.toString());
		return new Set(entries.map(entry => entry.nonce));
	}

	// ---- syncCustomizations -------------------------------------------------

	suite('syncCustomizations', () => {

		test('rejects executable paths outside the skill bundle', async () => {
			const ref = { ...makeRef('invalid', 'n1'), uri: URI.from({ scheme: SYNCED_CUSTOMIZATION_SCHEME, path: '/bundle' }).toString() };
			const source = toAgentClientUri(URI.parse(ref.uri), 'test-client');
			await fileService.writeFile(URI.joinPath(source, SYNCED_CUSTOMIZATION_EXECUTABLES), VSBuffer.fromString(JSON.stringify(['skills/../outside'])));
			const [result] = await manager.syncCustomizations('test-client', [ref]);
			assert.deepStrictEqual({ kind: result.customization.load?.kind, pluginDir: result.pluginDir }, { kind: 'error', pluginDir: undefined });
		});

		test('accepts bundles from clients without executable metadata', async () => {
			const ref = { ...makeRef('legacy', 'n1'), uri: URI.from({ scheme: SYNCED_CUSTOMIZATION_SCHEME, path: '/legacy' }).toString() };
			const source = toAgentClientUri(URI.parse(ref.uri), 'test-client');
			await fileService.writeFile(URI.joinPath(source, 'skills/probe/SKILL.md'), VSBuffer.fromString('legacy'));
			const [result] = await manager.syncCustomizations('test-client', [ref]);
			assert.deepStrictEqual({ kind: result.customization.load?.kind, content: (await fileService.readFile(URI.joinPath(result.pluginDir!, 'skills/probe/SKILL.md'))).value.toString() }, { kind: 'loaded', content: 'legacy' });
		});

		(isWindows ? test.skip : test)('rejects symlinks in executable metadata paths', async () => {
			const directory = await fs.mkdtemp(join(tmpdir(), 'agent-plugin-symlink-'));
			try {
				disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new DiskFileSystemProvider(new NullLogService()))));
				const bundle = URI.file(directory);
				const outside = URI.joinPath(bundle, 'outside');
				await fileService.writeFile(outside, VSBuffer.fromString('outside'));
				await fileService.writeFile(URI.joinPath(bundle, SYNCED_CUSTOMIZATION_EXECUTABLES), VSBuffer.fromString(JSON.stringify(['skills/probe/run'])));
				await fs.mkdir(URI.joinPath(bundle, 'skills').fsPath);
				await fs.symlink(directory, URI.joinPath(bundle, 'skills/probe').fsPath);
				await assert.rejects(restoreSyncedCustomizationExecutables(fileService, bundle), /Invalid synced customization executable/);
				assert.strictEqual((await fs.stat(outside.fsPath)).mode & 0o111, 0);
			} finally {
				await fs.rm(directory, { recursive: true, force: true });
			}
		});

		(isWindows ? test.skip : test)('restores executable skill files in materialized revisions', async () => {
			const directory = await fs.mkdtemp(join(tmpdir(), 'agent-plugin-executable-'));
			try {
				disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new DiskFileSystemProvider(new NullLogService()))));
				const diskManager = new AgentPluginManager(URI.file(directory), fileService, new NullLogService());
				const ref = { ...makeRef('skill', 'n1'), uri: URI.from({ scheme: SYNCED_CUSTOMIZATION_SCHEME, path: '/bundle' }).toString() };
				const source = toAgentClientUri(URI.parse(ref.uri), 'test-client');
				await fileService.writeFile(URI.joinPath(source, '.plugin/plugin.json'), VSBuffer.fromString('{"name":"bundle"}'));
				await fileService.writeFile(URI.joinPath(source, SYNCED_CUSTOMIZATION_EXECUTABLES), VSBuffer.fromString(JSON.stringify(['skills/probe/scripts/run'])));
				await fileService.writeFile(URI.joinPath(source, 'skills/probe/SKILL.md'), VSBuffer.fromString('---\nname: probe\ndescription: probe\n---\nProbe'));
				await fileService.writeFile(URI.joinPath(source, 'skills/probe/scripts/run'), VSBuffer.fromString('#!/bin/sh\nprintf success'));
				await fileService.writeFile(URI.joinPath(source, 'skills/probe/scripts/data'), VSBuffer.fromString('data'));
				const [result] = await diskManager.syncCustomizations('test-client', [ref]);
				assert.ok(result.pluginDir);
				const script = URI.joinPath(result.pluginDir, 'skills/probe/scripts/run').fsPath;
				const data = URI.joinPath(result.pluginDir, 'skills/probe/scripts/data').fsPath;
				const [cached] = await diskManager.syncCustomizations('test-client', [ref]);
				const automation = new AgentHostAutomationCustomizations(URI.joinPath(URI.file(directory), 'automation'), fileService, new NullLogService(), URI.file(directory));
				const [captured] = (await automation.capture('test-client', [ref], undefined))!;
				const capturedScript = URI.joinPath(URI.parse(captured.uri), 'skills/probe/scripts/run').fsPath;
				assert.deepStrictEqual({
					output: execFileSync(script, { encoding: 'utf8' }),
					automationOutput: execFileSync(capturedScript, { encoding: 'utf8' }),
					executable: Boolean((await fs.stat(script)).mode & 0o100),
					dataExecutable: (await fs.stat(data)).mode & 0o111,
					cached: cached.pluginDir?.toString() === result.pluginDir.toString(),
				}, { output: 'success', automationOutput: 'success', executable: true, dataExecutable: 0, cached: true });
			} finally {
				await fs.rm(directory, { recursive: true, force: true });
			}
		});

		test('uses agent host file URIs in place and reads file URIs from the client', async () => {
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
			const directory = URI.file('/local/bundle');
			await fileService.writeFile(URI.joinPath(directory, 'index.js'), VSBuffer.fromString('host'));
			await fileService.writeFile(URI.joinPath(toAgentClientUri(directory, AUTOMATION_ACTIVE_CLIENT_ID), 'index.js'), VSBuffer.fromString('client-served'));
			const hostRef = { ...makeRef('host', 'revision'), uri: toAgentHostFileUri(directory).toString() };
			const clientRef = { ...makeRef('client', 'revision'), uri: directory.toString() };
			const [host] = await manager.syncCustomizations('not-connected', [hostRef]);
			const cacheExistsAfterHost = await fileService.exists(URI.joinPath(manager.basePath, 'cache.json'));
			const [client] = await manager.syncCustomizations(AUTOMATION_ACTIVE_CLIENT_ID, [clientRef]);
			assert.deepStrictEqual({
				hostPluginDir: host.pluginDir?.toString(),
				hostCustomization: host.customization,
				cacheExistsAfterHost,
				clientCopied: client.pluginDir?.toString() !== directory.toString(),
				clientContent: (await fileService.readFile(URI.joinPath(client.pluginDir!, 'index.js'))).value.toString(),
			}, {
				hostPluginDir: directory.toString(),
				hostCustomization: { ...hostRef, load: { kind: 'loaded' } },
				cacheExistsAfterHost: false,
				clientCopied: true,
				clientContent: 'client-served',
			});
		});

		test('returns loaded status and pluginDir for each synced plugin', async () => {
			await seedPluginDir('alpha', { 'index.js': 'a' });
			await seedPluginDir('beta', { 'index.js': 'b' });

			const results = await manager.syncCustomizations('test-client', [
				makeRef('alpha', 'n1'),
				makeRef('beta', 'n2'),
			]);
			assert.strictEqual(results[0].customization.load?.kind, 'loaded');
			assert.ok(results[0].pluginDir, 'should have pluginDir');
			assert.strictEqual(results[1].customization.load?.kind, 'loaded');
			assert.ok(results[1].pluginDir, 'should have pluginDir');
		});

		test('returns error status without pluginDir when source missing', async () => {
			const results = await manager.syncCustomizations('test-client', [makeRef('nonexistent')]);

			assert.strictEqual(results.length, 1);
			assert.strictEqual(results[0].customization.load?.kind, 'error');
			assert.ok(results[0].customization.load?.kind === 'error' && results[0].customization.load.message);
			assert.strictEqual(results[0].pluginDir, undefined);
		});

		test('mixes loaded and error results', async () => {
			await seedPluginDir('good', { 'index.js': 'ok' });

			const results = await manager.syncCustomizations('test-client', [
				makeRef('good', 'n1'),
				makeRef('missing'),
			]);
			assert.strictEqual(results[1].customization.load?.kind, 'error');
			assert.strictEqual(results[1].pluginDir, undefined);
		});

		test('fires progress callback with changed customization status', async () => {
			await seedPluginDir('prog', { 'index.js': 'content' });

			const progressCalls: PluginCustomization[] = [];
			await manager.syncCustomizations('test-client', [makeRef('prog', 'n1')], status => {
				progressCalls.push(status);
			});

			assert.deepStrictEqual(progressCalls.map(call => call.load?.kind), ['loaded']);
		});

		test('skips copy when nonce matches', async () => {
			await seedPluginDir('cached', { 'index.js': 'v1' });
			const ref = makeRef('cached', 'nonce-abc');

			const result1 = await manager.syncCustomizations('test-client', [ref]);
			assert.ok(result1[0].pluginDir);

			// Second sync with same nonce should still succeed (from cache)
			const result2 = await manager.syncCustomizations('test-client', [ref]);
			assert.ok(result2[0].pluginDir);
			assert.strictEqual(result1[0].pluginDir!.toString(), result2[0].pluginDir!.toString());
		});

		test('new nonce materializes a fresh subdirectory and retains the previous one', async () => {
			await seedPluginDir('rev', { 'index.js': 'v1' });

			const r1 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-1')]);
			const dir1 = r1[0].pluginDir!;

			// Re-seed with new content and sync with a different nonce.
			await seedPluginDir('rev', { 'index.js': 'v2' });
			const r2 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-2')]);
			const dir2 = r2[0].pluginDir!;

			assert.notStrictEqual(dir1.toString(), dir2.toString(), 'new nonce should use a new subdirectory');
			assert.strictEqual(await fileService.exists(dir2), true, 'new nonce subdirectory should exist');
			assert.strictEqual(await fileService.exists(dir1), true, 'superseded nonce should be retained within the window');
			assert.deepStrictEqual(await readCacheNonces(), new Set(['nonce-1', 'nonce-2']));
		});

		test('a nonce that cycles back to a retained revision is a cache hit', async () => {
			await seedPluginDir('rev', { 'index.js': 'v1' });
			const r1 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-1')]);
			const dir1 = r1[0].pluginDir!;

			await seedPluginDir('rev', { 'index.js': 'v2' });
			await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-2')]);

			// Back to the original content. The source no longer matters: a hit
			// must reuse the retained directory rather than re-copying.
			await fileService.del(toAgentClientUri(URI.from({ scheme: Schemas.inMemory, path: '/plugins/rev' }), 'test-client'), { recursive: true });
			const r3 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-1')]);

			assert.strictEqual(r3[0].pluginDir?.toString(), dir1.toString());
			assert.strictEqual((r3[0].customization as PluginCustomization).load?.kind, 'loaded');
			assert.strictEqual((await fileService.readFile(URI.joinPath(dir1, 'index.js'))).value.toString(), 'v1');
		});

		test('evicts the oldest revision once the per-plugin retention window is exceeded', async () => {
			// One more revision than the retention window (8).
			for (let i = 1; i <= 9; i++) {
				await seedPluginDir('rev', { 'index.js': `v${i}` });
				await manager.syncCustomizations('test-client', [makeRef('rev', `nonce-${i}`)]);
			}

			assert.deepStrictEqual(
				await readCacheNonces(),
				new Set(['nonce-2', 'nonce-3', 'nonce-4', 'nonce-5', 'nonce-6', 'nonce-7', 'nonce-8', 'nonce-9']),
			);
		});

		test('retains a locked older nonce so both revisions coexist', async () => {
			await seedPluginDir('rev', { 'index.js': 'v1' });
			const r1 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-1')]);
			const dir1 = r1[0].pluginDir!;

			// Simulate a session still holding the first revision.
			provider.lockedPaths.add(dir1.path);

			await seedPluginDir('rev', { 'index.js': 'v2' });
			const r2 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-2')]);
			const dir2 = r2[0].pluginDir!;

			assert.strictEqual(await fileService.exists(dir1), true, 'locked older nonce should be retained on disk');
			assert.strictEqual(await fileService.exists(dir2), true, 'new nonce subdirectory should exist');
			assert.deepStrictEqual(await readCacheNonces(), new Set(['nonce-1', 'nonce-2']));
		});

		test('evicts a previously locked older nonce on startup once released', async () => {
			await seedPluginDir('rev', { 'index.js': 'v1' });
			const r1 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-1')]);
			const dir1 = r1[0].pluginDir!;
			provider.lockedPaths.add(dir1.path);

			// Push the locked revision out of the retention window so eviction
			// is attempted (and fails) while the lock is held.
			for (let i = 2; i <= 9; i++) {
				await seedPluginDir('rev', { 'index.js': `v${i}` });
				await manager.syncCustomizations('test-client', [makeRef('rev', `nonce-${i}`)]);
			}
			assert.strictEqual(await fileService.exists(dir1), true, 'locked nonce should survive while held');

			// Release the lock and start a fresh manager against the same base path.
			provider.lockedPaths.clear();
			const manager2 = new AgentPluginManager(basePath, fileService, new NullLogService());
			await manager2.syncCustomizations('test-client', [makeRef('rev', 'nonce-9')]);

			assert.strictEqual(await fileService.exists(dir1), false, 'released older nonce should be evicted on startup');
			assert.ok(!(await readCacheNonces()).has('nonce-1'));
		});

		test('drops a stale cache entry when its directory is already gone', async () => {
			await seedPluginDir('rev', { 'index.js': 'v1' });
			const r1 = await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-1')]);
			const dir1 = r1[0].pluginDir!;

			await seedPluginDir('rev', { 'index.js': 'v2' });
			await manager.syncCustomizations('test-client', [makeRef('rev', 'nonce-2')]);

			// nonce-1 is still inside the retention window, so only the missing
			// directory itself can tell us the entry is worthless.
			await fileService.del(dir1, { recursive: true });
			const manager2 = new AgentPluginManager(basePath, fileService, new NullLogService());
			await manager2.syncCustomizations('test-client', [makeRef('rev', 'nonce-2')]);

			assert.deepStrictEqual(await readCacheNonces(), new Set(['nonce-2']));
		});

		test('does not reuse a failed replacement of a missing cached revision', async () => {
			const ref = { ...makeRef('replacement', 'n1'), uri: URI.from({ scheme: SYNCED_CUSTOMIZATION_SCHEME, path: '/replacement' }).toString() };
			const source = toAgentClientUri(URI.parse(ref.uri), 'test-client');
			const metadata = URI.joinPath(source, SYNCED_CUSTOMIZATION_EXECUTABLES);
			await fileService.writeFile(metadata, VSBuffer.fromString('[]'));
			const [first] = await manager.syncCustomizations('test-client', [ref]);
			await fileService.del(first.pluginDir!, { recursive: true });
			await fileService.writeFile(metadata, VSBuffer.fromString(JSON.stringify(['skills/../outside'])));
			const [failed] = await manager.syncCustomizations('test-client', [ref]);
			const restarted = new AgentPluginManager(basePath, fileService, new NullLogService());
			const [retried] = await restarted.syncCustomizations('test-client', [ref]);
			assert.deepStrictEqual([failed.customization.load?.kind, retried.customization.load?.kind], ['error', 'error']);
		});

		test('serializes concurrent syncs of the same URI', async () => {
			await seedPluginDir('concurrent', { 'index.js': 'v1' });
			const ref = makeRef('concurrent', 'n1');

			// Fire two syncs concurrently
			const [r1, r2] = await Promise.all([
				manager.syncCustomizations('test-client', [ref]),
				manager.syncCustomizations('test-client', [ref]),
			]);

			// Both should succeed without error
			assert.strictEqual(r1[0].customization.load?.kind, 'loaded');
			assert.strictEqual(r2[0].customization.load?.kind, 'loaded');
		});

		test('waits for cache initialization before starting concurrent syncs', async () => {
			await seedPluginDir('concurrent', { 'index.js': 'v1' });
			await manager.syncCustomizations('test-client', [makeRef('concurrent', 'n1')]);

			const manager2 = new AgentPluginManager(basePath, fileService, new NullLogService());
			const cacheReadBarrier = provider.cacheReadBarrier = new DeferredPromise<void>();
			const firstSync = manager2.syncCustomizations('test-client', [makeRef('concurrent', 'n2')]);
			await provider.cacheReadStarted.p;

			const secondSync = manager2.syncCustomizations('test-client', [makeRef('concurrent', 'n2')]);
			cacheReadBarrier.complete();
			await Promise.all([firstSync, secondSync]);

			assert.strictEqual(provider.operationLog[0], 'cache-read-complete');
		});
	});

	// ---- LRU eviction -------------------------------------------------------

	suite('LRU eviction', () => {

		test('evicts least recently used plugins when limit exceeded', async () => {
			const smallManager = new AgentPluginManager(basePath, fileService, new NullLogService(), 3);

			for (let i = 1; i <= 4; i++) {
				await seedPluginDir(`plugin-${i}`, { 'index.js': `p${i}` });
				await smallManager.syncCustomizations('test-client', [makeRef(`plugin-${i}`, `n${i}`)]);
			}

			// The evicted dir should no longer exist on disk (cache.json + 3 plugin dirs)
			const evictedDir = URI.joinPath(basePath, 'agentPlugins');
			const listing = await fileService.resolve(evictedDir);
			assert.ok(listing.children);
			const pluginDirs = listing.children.filter(c => c.isDirectory);
			assert.strictEqual(pluginDirs.length, 3, 'should have exactly 3 plugin dirs after eviction');
		});

		test('retains a locked LRU candidate and skips ahead to evict an unlocked one', async () => {
			const smallManager = new AgentPluginManager(basePath, fileService, new NullLogService(), 2);

			await seedPluginDir('plugin-1', { 'index.js': 'p1' });
			const r1 = await smallManager.syncCustomizations('client-1', [makeRef('plugin-1', 'n1')]);
			const dir1 = r1[0].pluginDir!;

			await seedPluginDir('plugin-2', { 'index.js': 'p2' });
			const r2 = await smallManager.syncCustomizations('client-2', [makeRef('plugin-2', 'n2')]);
			const dir2 = r2[0].pluginDir!;

			// Lock the LRU head so its directory can't be deleted.
			provider.lockedPaths.add(dir1.path);

			await seedPluginDir('plugin-3', { 'index.js': 'p3' });
			await smallManager.syncCustomizations('client-3', [makeRef('plugin-3', 'n3')]);

			// plugin-1 should survive (locked) and plugin-2 should be evicted instead.
			assert.strictEqual(await fileService.exists(dir1), true, 'locked plugin-1 should be retained');
			assert.strictEqual(await fileService.exists(dir2), false, 'unlocked plugin-2 should be evicted');
		});
	});

	// ---- cache persistence --------------------------------------------------

	suite('cache persistence', () => {

		test('restores nonce cache from disk on new manager instance', async () => {
			await seedPluginDir('persist1', { 'index.js': 'v1' });
			const ref = makeRef('persist1', 'nonce-persist');

			// Sync with first manager
			await manager.syncCustomizations('test-client', [ref]);

			// Create a new manager pointing to the same base path
			const manager2 = new AgentPluginManager(basePath, fileService, new NullLogService());
			const result = await manager2.syncCustomizations('test-client', [ref]);

			// Should be loaded from cache (nonce match), not error
			assert.strictEqual((result[0].customization as PluginCustomization).load?.kind, 'loaded');
			assert.ok(result[0].pluginDir);
		});
	});
});
