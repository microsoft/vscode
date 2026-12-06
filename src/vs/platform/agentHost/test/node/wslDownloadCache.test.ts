/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as zlib from 'zlib';
import { timeout } from '../../../../base/common/async.js';
import { newWriteableBufferStream, VSBuffer } from '../../../../base/common/buffer.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import * as path from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import type { IRequestContext, IRequestOptions } from '../../../../base/parts/request/common/request.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IRequestService } from '../../../request/common/request.js';
import { type IWSLCacheKey, WSLDownloadCache } from '../../node/wslDownloadCache.js';

/** Real gzip-compressed bytes for cache integrity checks. */
const VALID_GZIP_BYTES = zlib.gzipSync(Buffer.from('vscode-wsl-archive-payload'));

function makeKey(overrides: Partial<IWSLCacheKey> = {}): IWSLCacheKey {
	return {
		kind: 'cli',
		artifact: 'cli-linux-x64',
		quality: 'insider',
		commit: 'a'.repeat(40),
		...overrides,
	};
}

suite('WSL Download Cache', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let tempDir: string;

	setup(async () => {
		tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-wsl-download-cache-test-'));
	});

	teardown(async () => {
		await fs.promises.rm(tempDir, { recursive: true, force: true });
	});

	test('downloads once and reuses the cached archive across calls without invoking onDownloadStart on cache hit', async () => {
		let requestCount = 0;
		const requestService = new class extends mock<IRequestService>() {
			override async request(_options: IRequestOptions): Promise<IRequestContext> {
				requestCount++;
				const stream = newWriteableBufferStream();
				stream.end(VSBuffer.wrap(VALID_GZIP_BYTES));
				return {
					res: { statusCode: 200, headers: { 'content-length': String(VALID_GZIP_BYTES.length) } },
					stream,
				};
			}
		}();

		const cache = new WSLDownloadCache(tempDir, requestService, new NullLogService());
		const key = makeKey();
		const url = 'https://update.code.visualstudio.com/commit:' + key.commit + '/cli-linux-x64/insider';

		let firstStarted = 0;
		const first = await cache.getOrDownload(key, url, { callSite: 'test', onDownloadStart: () => firstStarted++ });
		let secondStarted = 0;
		const second = await cache.getOrDownload(key, url, { callSite: 'test', onDownloadStart: () => secondStarted++ });

		assert.deepStrictEqual({
			requestCount,
			firstFromCache: first.fromCache,
			secondFromCache: second.fromCache,
			samePath: first.filePath === second.filePath,
			firstStarted,
			secondStarted,
			bytes: await fs.promises.readFile(first.filePath),
		}, {
			requestCount: 1,
			firstFromCache: false,
			secondFromCache: true,
			samePath: true,
			firstStarted: 1,
			secondStarted: 0,
			bytes: VALID_GZIP_BYTES,
		});
	});

	test('deduplicates concurrent downloads and notifies all progress listeners', async () => {
		let requestCount = 0;
		const stream = newWriteableBufferStream();
		const requestService = new class extends mock<IRequestService>() {
			override async request(): Promise<IRequestContext> {
				requestCount++;
				return {
					res: { statusCode: 200, headers: { 'content-length': String(VALID_GZIP_BYTES.length) } },
					stream,
				};
			}
		}();

		const cache = new WSLDownloadCache(tempDir, requestService, new NullLogService());
		const key = makeKey({ kind: 'servers', artifact: 'server-linux-x64' });
		const url = 'https://update.code.visualstudio.com/commit:' + key.commit + '/server-linux-x64/insider';

		const progressA: number[] = [];
		const progressB: number[] = [];
		const first = cache.getOrDownload(key, url, {
			callSite: 'test',
			onProgress: received => progressA.push(received),
		});
		const second = cache.getOrDownload(key, url, {
			callSite: 'test',
			onProgress: received => progressB.push(received),
		});

		await timeout(10);
		stream.write(VSBuffer.wrap(VALID_GZIP_BYTES.subarray(0, 4)));
		stream.end(VSBuffer.wrap(VALID_GZIP_BYTES.subarray(4)));

		const [resultA, resultB] = await Promise.all([first, second]);
		assert.deepStrictEqual({
			requestCount,
			samePath: resultA.filePath === resultB.filePath,
			progressAFinal: progressA.at(-1),
			progressBFinal: progressB.at(-1),
		}, {
			requestCount: 1,
			samePath: true,
			progressAFinal: VALID_GZIP_BYTES.length,
			progressBFinal: VALID_GZIP_BYTES.length,
		});
	});

	test('aborts a stalled body, cancels the request token, destroys the response, and succeeds on retry', async () => {
		let attempt = 0;
		let stalledResponseDestroyed = false;
		let stalledTokenCancelled = false;

		const requestService = new class extends mock<IRequestService>() {
			override async request(_options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
				attempt++;
				if (attempt === 1) {
					disposables.add(token.onCancellationRequested(() => { stalledTokenCancelled = true; }));
					return {
						res: { statusCode: 200, headers: {}, destroy: () => { stalledResponseDestroyed = true; } } as IRequestContext['res'],
						stream: newWriteableBufferStream(),
					};
				}
				const stream = newWriteableBufferStream();
				stream.end(VSBuffer.wrap(VALID_GZIP_BYTES));
				return {
					res: { statusCode: 200, headers: { 'content-length': String(VALID_GZIP_BYTES.length) } },
					stream,
				};
			}
		}();

		const cache = new WSLDownloadCache(tempDir, requestService, new NullLogService());
		const key = makeKey();
		const result = await cache.getOrDownload(key, 'https://example.com/archive.tar.gz', {
			callSite: 'test',
			inactivityTimeoutMs: 50,
			overallTimeoutMs: 5_000,
			maxAttempts: 2,
			retryDelayMs: 10,
		});

		assert.deepStrictEqual({
			attempt,
			stalledTokenCancelled,
			stalledResponseDestroyed,
			exists: fs.existsSync(result.filePath),
		}, {
			attempt: 2,
			stalledTokenCancelled: true,
			stalledResponseDestroyed: true,
			exists: true,
		});
	});

	test('aborts a trickling body once the overall download deadline expires', async () => {
		const stream = newWriteableBufferStream();
		let responseDestroyed = false;
		let requestTokenCancelled = false;
		const requestService = new class extends mock<IRequestService>() {
			override async request(_options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
				disposables.add(token.onCancellationRequested(() => { requestTokenCancelled = true; }));
				return {
					res: { statusCode: 200, headers: {}, destroy: () => { responseDestroyed = true; } } as IRequestContext['res'],
					stream,
				};
			}
		}();

		const cache = new WSLDownloadCache(tempDir, requestService, new NullLogService());
		const key = makeKey();
		const trickle = setInterval(() => {
			if (!responseDestroyed) {
				stream.write(VSBuffer.wrap(VALID_GZIP_BYTES.subarray(0, 1)));
			}
		}, 25);
		try {
			await assert.rejects(
				cache.getOrDownload(key, 'https://example.com/trickle.tar.gz', {
					callSite: 'test',
					inactivityTimeoutMs: 150,
					overallTimeoutMs: 120,
					maxAttempts: 2,
				}),
				/timed out after 0\.12s/,
			);
		} finally {
			clearInterval(trickle);
		}
		assert.deepStrictEqual(
			{ requestTokenCancelled, responseDestroyed, cached: fs.existsSync(cache.getCachePath(key)) },
			{ requestTokenCancelled: true, responseDestroyed: true, cached: false },
		);
	});

	test('evictIfCorrupt preserves valid gzip archives and removes corrupt ones', async () => {
		const cache = new WSLDownloadCache(tempDir, new class extends mock<IRequestService>() { }(), new NullLogService());
		const validKey = makeKey({ commit: '1'.repeat(40) });
		const corruptKey = makeKey({ commit: '2'.repeat(40) });
		const validPath = cache.getCachePath(validKey);
		const corruptPath = cache.getCachePath(corruptKey);
		await fs.promises.mkdir(path.dirname(validPath), { recursive: true });
		await fs.promises.writeFile(validPath, VALID_GZIP_BYTES);
		// Valid gzip magic header but truncated stream.
		await fs.promises.writeFile(corruptPath, VALID_GZIP_BYTES.subarray(0, 10));

		const evictedValid = await cache.evictIfCorrupt(validKey);
		const evictedCorrupt = await cache.evictIfCorrupt(corruptKey);

		assert.deepStrictEqual({
			evictedValid,
			validExists: fs.existsSync(validPath),
			evictedCorrupt,
			corruptExists: fs.existsSync(corruptPath),
		}, {
			evictedValid: false,
			validExists: true,
			evictedCorrupt: true,
			corruptExists: false,
		});
	});

	test('ignores Content-Length mismatch when Content-Encoding is set', async () => {
		const requestService = new class extends mock<IRequestService>() {
			override async request(): Promise<IRequestContext> {
				const stream = newWriteableBufferStream();
				stream.end(VSBuffer.wrap(VALID_GZIP_BYTES));
				return {
					res: { statusCode: 200, headers: { 'content-encoding': 'gzip', 'content-length': '12' } },
					stream,
				};
			}
		}();

		const cache = new WSLDownloadCache(tempDir, requestService, new NullLogService());
		const result = await cache.getOrDownload(makeKey(), 'https://example.com/proxied.tar.gz', { callSite: 'test', maxAttempts: 1 });
		assert.deepStrictEqual(await fs.promises.readFile(result.filePath), VALID_GZIP_BYTES);
	});

	test('rejects truncated or non-gzip downloads without publishing them into the cache', async () => {
		const requestService = new class extends mock<IRequestService>() {
			override async request(): Promise<IRequestContext> {
				const stream = newWriteableBufferStream();
				stream.end(VSBuffer.wrap(VALID_GZIP_BYTES.subarray(0, 4)));
				return {
					res: { statusCode: 200, headers: { 'content-length': String(VALID_GZIP_BYTES.length) } },
					stream,
				};
			}
		}();

		const cache = new WSLDownloadCache(tempDir, requestService, new NullLogService());
		const key = makeKey();
		await assert.rejects(
			cache.getOrDownload(key, 'https://example.com/truncated.tar.gz', {
				callSite: 'test',
				maxAttempts: 1,
			}),
			/incomplete download/,
		);
		assert.strictEqual(fs.existsSync(cache.getCachePath(key)), false);
	});

	test('prunes oldest cached archives beyond the configured limit', async () => {
		const requestService = new class extends mock<IRequestService>() {
			override async request(): Promise<IRequestContext> {
				const stream = newWriteableBufferStream();
				stream.end(VSBuffer.wrap(VALID_GZIP_BYTES));
				return {
					res: { statusCode: 200, headers: { 'content-length': String(VALID_GZIP_BYTES.length) } },
					stream,
				};
			}
		}();

		const cache = new WSLDownloadCache(tempDir, requestService, new NullLogService(), { servers: 2 });
		const commits = ['1'.repeat(40), '2'.repeat(40), '3'.repeat(40)];
		const paths: string[] = [];
		for (let i = 0; i < commits.length; i++) {
			const key = makeKey({ kind: 'servers', artifact: 'server-linux-x64', commit: commits[i] });
			const res = await cache.getOrDownload(key, `https://example.com/${i}.tar.gz`, { callSite: 'test' });
			// Give each file a deterministic distinct mtime so LRU ordering is unambiguous.
			const mtime = new Date(Date.now() - (commits.length - i) * 10_000);
			await fs.promises.utimes(res.filePath, mtime, mtime);
			paths.push(res.filePath);
		}

		// Wait briefly for the fire-and-forget prune triggered by the third download.
		await timeout(50);

		assert.deepStrictEqual(
			paths.map(p => fs.existsSync(p)),
			[false, true, true],
		);
	});
});
