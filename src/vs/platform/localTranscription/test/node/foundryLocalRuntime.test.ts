/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import * as tar from 'tar';
import { sha256OfFile } from '../../../../base/node/fileHash.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { join } from '../../../../base/common/path.js';
import { Promises } from '../../../../base/node/pfs.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { flakySuite, getRandomTestPath } from '../../../../base/test/node/testUtils.js';
import {
	FOUNDRY_LOCAL_SUPPORTED_PLATFORMS,
	ensureFoundryLocalRuntime,
	foundryLocalPlatformKey,
	isFoundryLocalRuntimeSupported,
	isRuntimeProvisioned,
	publishRuntime,
	promoteDir,
	provisionRuntime,
	requiredRuntimeFileNames,
	resolveProxyUrl,
} from '../../node/foundryLocalRuntime.js';

flakySuite('FoundryLocalRuntime', () => {

	let testDir: string;
	const platformKey = 'linux-x64'; // arbitrary; the cache layout is platform-key agnostic
	const version = '1.2.3';
	const archiveSha256 = '0'.repeat(64);
	const download = { version, urlTemplate: 'http://127.0.0.1:1/{target}.tgz', integrityByTarget: { [platformKey]: archiveSha256 } };

	ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		testDir = getRandomTestPath(tmpdir(), 'vsctests', 'foundry-runtime');
		return fs.promises.mkdir(testDir, { recursive: true });
	});

	teardown(() => Promises.rm(testDir));

	function writePayload(overrideDir: string, key: string): void {
		const targetDir = join(overrideDir, 'prebuilds', key);
		fs.mkdirSync(targetDir, { recursive: true });
		for (const name of requiredRuntimeFileNames(key)) {
			fs.writeFileSync(join(targetDir, name), 'native');
		}
	}

	function writeMarker(overrideDir: string, key: string, receipt = `v1:${version}:${archiveSha256}\n`): void {
		fs.writeFileSync(join(overrideDir, `.complete-${key}`), receipt);
	}

	test('platform key reflects the supported-platform set', () => {
		const expected = FOUNDRY_LOCAL_SUPPORTED_PLATFORMS.has(`${process.platform}-${process.arch}`);
		assert.strictEqual(isFoundryLocalRuntimeSupported(), expected);
		assert.strictEqual(foundryLocalPlatformKey() !== undefined, expected);
	});

	test('isRuntimeProvisioned: false when nothing is present', async () => {
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), false);
	});

	test('isRuntimeProvisioned: true only when marker AND payload are present (cache hit)', async () => {
		writePayload(testDir, platformKey);
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), false);
		writeMarker(testDir, platformKey);
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), true);
	});

	test('isRuntimeProvisioned: ignores legacy markers and receipts for another archive', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey, `${version}\n`);
		const legacy = await isRuntimeProvisioned(testDir, platformKey, download);
		writeMarker(testDir, platformKey);
		const differentPin = await isRuntimeProvisioned(testDir, platformKey, {
			...download,
			integrityByTarget: { [platformKey]: 'f'.repeat(64) },
		});
		assert.deepStrictEqual({ legacy, differentPin }, { legacy: false, differentPin: false });
	});

	test('isRuntimeProvisioned: false when marker present but payload missing (partial cache)', async () => {
		writeMarker(testDir, platformKey);
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), false);
	});

	test('isRuntimeProvisioned: false when one shared library is missing (partial cache)', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey);
		fs.rmSync(join(testDir, 'prebuilds', platformKey, 'libonnxruntime-genai.so'));
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), false);
	});

	test('isRuntimeProvisioned: false when a native file is a directory', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey);
		const library = join(testDir, 'prebuilds', platformKey, 'libonnxruntime-genai.so');
		fs.rmSync(library);
		fs.mkdirSync(library);
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), false);
	});

	test('isRuntimeProvisioned: completed payloads are not rehashed', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey);
		fs.writeFileSync(join(testDir, 'prebuilds', platformKey, 'libonnxruntime-genai.so'), 'changed');
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), true);
	});

	test('requiredRuntimeFileNames: includes addons and shared libraries', () => {
		assert.deepStrictEqual({
			linux: requiredRuntimeFileNames('linux-x64'),
			darwin: requiredRuntimeFileNames('darwin-arm64'),
			win32: requiredRuntimeFileNames('win32-x64'),
		}, {
			linux: ['foundry_local_node.node', 'foundry_local_preload.node', 'libfoundry_local.so', 'libonnxruntime.so.1', 'libonnxruntime-genai.so'],
			darwin: ['foundry_local_node.node', 'foundry_local_preload.node', 'libfoundry_local.dylib', 'libonnxruntime.1.dylib', 'libonnxruntime-genai.dylib'],
			win32: ['foundry_local_node.node', 'foundry_local_preload.node', 'foundry_local.dll', 'Microsoft.Windows.AI.MachineLearning.dll', 'onnxruntime.dll', 'onnxruntime-genai.dll'],
		});
	});

	test('isRuntimeProvisioned: a different arch marker does not satisfy this arch', async () => {
		// A first run for another architecture wrote its marker + payload; this
		// arch has neither and must not be considered provisioned.
		writePayload(testDir, 'win32-x64');
		writeMarker(testDir, 'win32-x64');
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), false);
	});

	test('promoteDir: moves a staged dir into place', async () => {
		const from = join(testDir, 'staging', 'payload');
		fs.mkdirSync(from, { recursive: true });
		fs.writeFileSync(join(from, 'file'), 'data');
		const to = join(testDir, 'final', 'payload');

		await promoteDir(from, to);

		assert.strictEqual(fs.existsSync(join(to, 'file')), true);
		assert.strictEqual(fs.existsSync(from), false);
	});

	test('promoteDir: keeps the existing copy when a concurrent winner already promoted', async () => {
		const to = join(testDir, 'final', 'payload');
		fs.mkdirSync(to, { recursive: true });
		fs.writeFileSync(join(to, 'file'), 'winner');

		const from = join(testDir, 'staging', 'payload');
		fs.mkdirSync(from, { recursive: true });
		fs.writeFileSync(join(from, 'file'), 'loser');

		// Loser's promote must not clobber the winner and must not throw.
		await promoteDir(from, to);

		assert.strictEqual(fs.readFileSync(join(to, 'file'), 'utf8'), 'winner');
	});

	test('publishRuntime: keeps a complete runtime published by another process', async () => {
		const targetDir = join(testDir, 'prebuilds', platformKey);
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey);
		fs.writeFileSync(join(targetDir, 'winner'), 'winner');

		const stagingTarget = join(testDir, 'staging', 'prebuilds', platformKey);
		fs.mkdirSync(stagingTarget, { recursive: true });
		for (const name of requiredRuntimeFileNames(platformKey)) {
			fs.writeFileSync(join(stagingTarget, name), 'loser');
		}

		await publishRuntime(stagingTarget, testDir, platformKey, download, CancellationToken.None);

		assert.deepStrictEqual({
			winner: fs.readFileSync(join(targetDir, 'winner'), 'utf8'),
			stagingStillExists: fs.existsSync(stagingTarget),
		}, {
			winner: 'winner',
			stagingStillExists: true,
		});
	});

	test('publishRuntime: replaces an unmarked existing payload', async () => {
		writePayload(testDir, platformKey);
		const targetDir = join(testDir, 'prebuilds', platformKey);
		fs.writeFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'unmarked');

		const stagingTarget = join(testDir, 'staging', 'prebuilds', platformKey);
		fs.mkdirSync(stagingTarget, { recursive: true });
		for (const name of requiredRuntimeFileNames(platformKey)) {
			fs.writeFileSync(join(stagingTarget, name), 'native');
		}
		await publishRuntime(stagingTarget, testDir, platformKey, download, CancellationToken.None);
		assert.deepStrictEqual({
			completed: await isRuntimeProvisioned(testDir, platformKey, download),
			contents: fs.readFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'utf8'),
		}, {
			completed: true,
			contents: 'native',
		});
	});

	test('publishRuntime: replaces a legacy cached payload', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey, `${version}\n`);
		const targetDir = join(testDir, 'prebuilds', platformKey);
		fs.writeFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'unverified');
		writePayload(join(testDir, 'staging'), platformKey);

		await publishRuntime(join(testDir, 'staging', 'prebuilds', platformKey), testDir, platformKey, download, CancellationToken.None);

		assert.deepStrictEqual({
			completed: await isRuntimeProvisioned(testDir, platformKey, download),
			contents: fs.readFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'utf8'),
		}, {
			completed: true,
			contents: 'native',
		});
	});

	test('publishRuntime: removes a directory marker while repairing the cache', async () => {
		writePayload(testDir, platformKey);
		const targetDir = join(testDir, 'prebuilds', platformKey);
		fs.writeFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'unverified');
		const markerPath = join(testDir, `.complete-${platformKey}`);
		fs.mkdirSync(markerPath);
		fs.writeFileSync(join(markerPath, 'stale'), 'directory marker');
		writePayload(join(testDir, 'staging'), platformKey);

		await publishRuntime(join(testDir, 'staging', 'prebuilds', platformKey), testDir, platformKey, download, CancellationToken.None);

		assert.deepStrictEqual({
			completed: await isRuntimeProvisioned(testDir, platformKey, download),
			contents: fs.readFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'utf8'),
			markerIsFile: fs.statSync(markerPath).isFile(),
		}, {
			completed: true,
			contents: 'native',
			markerIsFile: true,
		});
	});

	test('publishRuntime: repairs a runtime directory replaced by a file', async () => {
		writeMarker(testDir, platformKey);
		const targetDir = join(testDir, 'prebuilds', platformKey);
		fs.mkdirSync(join(testDir, 'prebuilds'));
		fs.writeFileSync(targetDir, 'not a directory');
		writePayload(join(testDir, 'staging'), platformKey);

		await publishRuntime(join(testDir, 'staging', 'prebuilds', platformKey), testDir, platformKey, download, CancellationToken.None);

		assert.deepStrictEqual({
			completed: await isRuntimeProvisioned(testDir, platformKey, download),
			contents: fs.readFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'utf8'),
		}, {
			completed: true,
			contents: 'native',
		});
	});

	test('publishRuntime: does not mark an incomplete staged payload as complete', async () => {
		const stagingTarget = join(testDir, 'staging', 'prebuilds', platformKey);
		fs.mkdirSync(stagingTarget, { recursive: true });
		await assert.rejects(
			publishRuntime(stagingTarget, testDir, platformKey, download, CancellationToken.None),
			/incomplete after publication/,
		);
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, download), false);
	});

	test('resolveProxyUrl: honors scheme-specific vars, ALL_PROXY fallback, and NO_PROXY', () => {
		const actual = {
			none: resolveProxyUrl('https://api.nuget.org/', {}),
			httpsForHttps: resolveProxyUrl('https://api.nuget.org/', { HTTPS_PROXY: 'http://proxy:8080' }),
			httpForHttp: resolveProxyUrl('http://example.com/', { HTTP_PROXY: 'http://proxy:8080', HTTPS_PROXY: 'http://secure:8080' }),
			lowercase: resolveProxyUrl('https://api.nuget.org/', { https_proxy: 'http://proxy:8080' }),
			allProxyFallback: resolveProxyUrl('https://api.nuget.org/', { ALL_PROXY: 'http://proxy:8080' }),
			httpsIgnoresHttpProxy: resolveProxyUrl('https://api.nuget.org/', { HTTP_PROXY: 'http://proxy:8080' }),
			noProxyExact: resolveProxyUrl('https://api.nuget.org/', { HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: 'api.nuget.org' }),
			noProxySuffix: resolveProxyUrl('https://api.nuget.org/', { HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: '.nuget.org' }),
			noProxyWildcard: resolveProxyUrl('https://api.nuget.org/', { HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: '*' }),
			noProxyMiss: resolveProxyUrl('https://api.nuget.org/', { HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: 'example.com' }),
			invalidUrl: resolveProxyUrl('not a url', { HTTPS_PROXY: 'http://proxy:8080' }),
		};

		assert.deepStrictEqual(actual, {
			none: undefined,
			httpsForHttps: 'http://proxy:8080',
			httpForHttp: 'http://proxy:8080',
			lowercase: 'http://proxy:8080',
			allProxyFallback: 'http://proxy:8080',
			httpsIgnoresHttpProxy: undefined,
			noProxyExact: undefined,
			noProxySuffix: undefined,
			noProxyWildcard: undefined,
			noProxyMiss: 'http://proxy:8080',
			invalidUrl: undefined,
		});
	});

	// --- provisionRuntime: download + {target} substitution + extract + verify ---

	/**
	 * Build a runtime tarball fixture (`<target>.tgz`) whose internal layout
	 * matches what `provisionRuntime` extracts and verifies. Set
	 * `omitRuntimeFile` to leave one required file out.
	 */
	async function makeTarball(key: string, opts?: { omitRuntimeFile?: string }): Promise<string> {
		const src = join(testDir, `src-${key}`);
		const targetDir = join(src, 'prebuilds', key);
		fs.mkdirSync(targetDir, { recursive: true });
		for (const name of requiredRuntimeFileNames(key)) {
			if (name !== opts?.omitRuntimeFile) {
				fs.writeFileSync(join(targetDir, name), 'native');
			}
		}
		const tgz = join(testDir, `${key}.tgz`);
		await tar.c({ file: tgz, cwd: src, gzip: true }, ['prebuilds']);
		return tgz;
	}

	async function makeDownload(url: string, tgz: string, key: string = platformKey) {
		return {
			urlTemplate: `${url}/{target}.tgz`,
			version: '1.2.3',
			integrityByTarget: {
				[key]: await sha256OfFile(tgz),
			},
		};
	}

	/**
	 * Serve `/<name>` → the file at `files[name]` (200), everything else 404.
	 * Records requested paths so `{target}` substitution can be asserted.
	 */
	async function startServer(files: Record<string, string>): Promise<{ url: string; requested: string[]; dispose: () => Promise<void> }> {
		const http = await import('http');
		const requested: string[] = [];
		const server = http.createServer((req, res) => {
			const name = (req.url ?? '').replace(/^\//, '');
			requested.push(name);
			const file = files[name];
			if (!file || !fs.existsSync(file)) {
				res.statusCode = 404;
				res.end('not found');
				return;
			}
			res.statusCode = 200;
			fs.createReadStream(file).pipe(res);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const port = (server.address() as AddressInfo).port;
		return {
			url: `http://127.0.0.1:${port}`,
			requested,
			dispose: () => new Promise<void>(resolve => server.close(() => resolve())),
		};
	}

	test('ensureFoundryLocalRuntime: ignores the folder earlier versions publish to', async function () {
		const hostKey = foundryLocalPlatformKey();
		if (!hostKey) {
			this.skip();
		}
		const tgz = await makeTarball(hostKey);
		const server = await startServer({ [`${hostKey}.tgz`]: tgz });
		try {
			const download = await makeDownload(server.url, tgz, hostKey);
			// An unverified copy carrying a valid receipt, as a publication racing an earlier version could leave it.
			const earlierDir = join(testDir, download.version);
			writePayload(earlierDir, hostKey);
			writeMarker(earlierDir, hostKey, `v1:${download.version}:${download.integrityByTarget[hostKey]}\n`);
			fs.writeFileSync(join(earlierDir, 'prebuilds', hostKey, 'foundry_local_node.node'), 'unverified');

			const restored = await ensureFoundryLocalRuntime(testDir, download, CancellationToken.None).catch(err => {
				// Linux hosts with an older glibc refuse to provision before downloading.
				if (err?.code === 'ERR_FOUNDRY_UNSUPPORTED_LIBC') {
					this.skip();
				}
				throw err;
			});
			const reused = await ensureFoundryLocalRuntime(testDir, download, CancellationToken.None);
			assert.deepStrictEqual({
				restored,
				reused,
				requested: server.requested,
				contents: fs.readFileSync(join(restored, 'foundry_local_node.node'), 'utf8'),
			}, {
				restored: join(testDir, 'verified', download.version, 'prebuilds', hostKey),
				reused: restored,
				requested: [`${hostKey}.tgz`],
				contents: 'native',
			});
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: substitutes {target}, extracts the expected layout, writes the marker', async () => {
		const tgz = await makeTarball(platformKey);
		const server = await startServer({ [`${platformKey}.tgz`]: tgz });
		try {
			const overrideDir = join(testDir, '1.2.3');
			const download = await makeDownload(server.url, tgz);
			await provisionRuntime(overrideDir, platformKey, download, CancellationToken.None);

			// {target} was substituted with the platform key in the request URL.
			assert.deepStrictEqual(server.requested, [`${platformKey}.tgz`]);
			// Payload extracted into the cache layout + completion marker written.
			for (const name of requiredRuntimeFileNames(platformKey)) {
				assert.strictEqual(fs.existsSync(join(overrideDir, 'prebuilds', platformKey, name)), true);
			}
			assert.strictEqual(fs.readFileSync(join(overrideDir, `.complete-${platformKey}`), 'utf8'), `v1:${download.version}:${download.integrityByTarget[platformKey]}\n`);
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, download), true);
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: rejects and writes no marker when the download 404s', async () => {
		const server = await startServer({});
		try {
			const overrideDir = join(testDir, '1.2.3');
			const download = { urlTemplate: `${server.url}/{target}.tgz`, version: '1.2.3', integrityByTarget: { [platformKey]: '0'.repeat(64) } };
			await assert.rejects(
				provisionRuntime(overrideDir, platformKey, download, CancellationToken.None),
				/status 404/,
			);
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, download), false);
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: rejects an incomplete payload and writes no marker', async () => {
		const tgz = await makeTarball(platformKey, { omitRuntimeFile: 'libfoundry_local.so' });
		const server = await startServer({ [`${platformKey}.tgz`]: tgz });
		try {
			const overrideDir = join(testDir, '1.2.3');
			const download = await makeDownload(server.url, tgz);
			await assert.rejects(
				provisionRuntime(overrideDir, platformKey, download, CancellationToken.None),
				/expected files are missing/,
			);
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, download), false);
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: rejects a substituted archive without publishing it', async () => {
		const tgz = await makeTarball(platformKey);
		const server = await startServer({ [`${platformKey}.tgz`]: tgz });
		try {
			const download = await makeDownload(server.url, tgz);
			const substituted = { ...download, integrityByTarget: { [platformKey]: '0'.repeat(64) } };
			const overrideDir = join(testDir, '1.2.3');
			await assert.rejects(provisionRuntime(overrideDir, platformKey, substituted, CancellationToken.None), /archive SHA-256/);
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, substituted), false);
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: missing integrity data fails before fetching', async () => {
		const download = { urlTemplate: 'http://127.0.0.1:1/{target}.tgz', version: '1.2.3', integrityByTarget: {} };
		await assert.rejects(provisionRuntime(join(testDir, '1.2.3'), platformKey, download, CancellationToken.None), /Missing or invalid dictation runtime SHA-256 integrity data/);
	});

});
