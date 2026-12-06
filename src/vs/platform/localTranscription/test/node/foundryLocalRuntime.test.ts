/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import * as tar from 'tar';
import { sha256OfDirectory, sha256OfFile } from '../../../../base/node/directoryHash.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { join } from '../../../../base/common/path.js';
import { Promises } from '../../../../base/node/pfs.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { flakySuite, getRandomTestPath } from '../../../../base/test/node/testUtils.js';
import {
	FOUNDRY_LOCAL_SUPPORTED_PLATFORMS,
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

	function writeMarker(overrideDir: string, key: string): void {
		fs.writeFileSync(join(overrideDir, `.complete-${key}`), '1.2.3\n');
	}

	test('platform key reflects the supported-platform set', () => {
		const expected = FOUNDRY_LOCAL_SUPPORTED_PLATFORMS.has(`${process.platform}-${process.arch}`);
		assert.strictEqual(isFoundryLocalRuntimeSupported(), expected);
		assert.strictEqual(foundryLocalPlatformKey() !== undefined, expected);
	});

	test('isRuntimeProvisioned: false when nothing is present', async () => {
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, '0'.repeat(64)), false);
	});

	test('isRuntimeProvisioned: true only when marker AND payload are present (cache hit)', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey);
		const treeSha256 = await sha256OfDirectory(join(testDir, 'prebuilds', platformKey));
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, treeSha256), true);
	});

	test('isRuntimeProvisioned: false when marker present but payload missing (partial cache)', async () => {
		writeMarker(testDir, platformKey);
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, '0'.repeat(64)), false);
	});

	test('isRuntimeProvisioned: false when one shared library is missing (partial cache)', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey);
		fs.rmSync(join(testDir, 'prebuilds', platformKey, 'libonnxruntime-genai.so'));
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, '0'.repeat(64)), false);
	});

	test('isRuntimeProvisioned: false when a cached native library changes', async () => {
		writePayload(testDir, platformKey);
		writeMarker(testDir, platformKey);
		const treeSha256 = await sha256OfDirectory(join(testDir, 'prebuilds', platformKey));
		fs.writeFileSync(join(testDir, 'prebuilds', platformKey, 'libonnxruntime-genai.so'), 'tampered');
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, treeSha256), false);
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
		assert.strictEqual(await isRuntimeProvisioned(testDir, platformKey, '0'.repeat(64)), false);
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
		fs.writeFileSync(join(targetDir, 'winner'), 'winner');

		const stagingTarget = join(testDir, 'staging', 'prebuilds', platformKey);
		fs.mkdirSync(stagingTarget, { recursive: true });
		for (const name of requiredRuntimeFileNames(platformKey)) {
			fs.writeFileSync(join(stagingTarget, name), 'loser');
		}

		const treeSha256 = await sha256OfDirectory(targetDir);
		await publishRuntime(stagingTarget, testDir, platformKey, treeSha256, CancellationToken.None);

		assert.deepStrictEqual({
			winner: fs.readFileSync(join(targetDir, 'winner'), 'utf8'),
			stagingStillExists: fs.existsSync(stagingTarget),
		}, {
			winner: 'winner',
			stagingStillExists: true,
		});
	});

	test('publishRuntime: replaces a complete but altered concurrent payload', async () => {
		writePayload(testDir, platformKey);
		const targetDir = join(testDir, 'prebuilds', platformKey);
		fs.writeFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'tampered');

		const stagingTarget = join(testDir, 'staging', 'prebuilds', platformKey);
		fs.mkdirSync(stagingTarget, { recursive: true });
		for (const name of requiredRuntimeFileNames(platformKey)) {
			fs.writeFileSync(join(stagingTarget, name), 'native');
		}
		const treeSha256 = await sha256OfDirectory(stagingTarget);
		await publishRuntime(stagingTarget, testDir, platformKey, treeSha256, CancellationToken.None);
		assert.deepStrictEqual({
			valid: await sha256OfDirectory(targetDir) === treeSha256,
			contents: fs.readFileSync(join(targetDir, 'libonnxruntime-genai.so'), 'utf8'),
		}, {
			valid: true,
			contents: 'native',
		});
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
				[key]: {
					archiveSha256: await sha256OfFile(tgz),
					treeSha256: await sha256OfDirectory(join(testDir, `src-${key}`, 'prebuilds', key)),
				},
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
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, download.integrityByTarget[platformKey].treeSha256), true);
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: rejects and writes no marker when the download 404s', async () => {
		const server = await startServer({});
		try {
			const overrideDir = join(testDir, '1.2.3');
			const download = { urlTemplate: `${server.url}/{target}.tgz`, version: '1.2.3', integrityByTarget: { [platformKey]: { archiveSha256: '0'.repeat(64), treeSha256: '0'.repeat(64) } } };
			await assert.rejects(
				provisionRuntime(overrideDir, platformKey, download, CancellationToken.None),
				/status 404/,
			);
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, download.integrityByTarget[platformKey].treeSha256), false);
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
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, download.integrityByTarget[platformKey].treeSha256), false);
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: rejects a substituted archive without publishing it', async () => {
		const tgz = await makeTarball(platformKey);
		const server = await startServer({ [`${platformKey}.tgz`]: tgz });
		try {
			const download = await makeDownload(server.url, tgz);
			const expected = download.integrityByTarget[platformKey];
			const substituted = { ...download, integrityByTarget: { [platformKey]: { ...expected, archiveSha256: '0'.repeat(64) } } };
			const overrideDir = join(testDir, '1.2.3');
			await assert.rejects(provisionRuntime(overrideDir, platformKey, substituted, CancellationToken.None), /archive SHA-256/);
			assert.strictEqual(await isRuntimeProvisioned(overrideDir, platformKey, expected.treeSha256), false);
		} finally {
			await server.dispose();
		}
	});

	test('provisionRuntime: missing integrity data fails before fetching', async () => {
		const download = { urlTemplate: 'http://127.0.0.1:1/{target}.tgz', version: '1.2.3', integrityByTarget: {} };
		await assert.rejects(provisionRuntime(join(testDir, '1.2.3'), platformKey, download, CancellationToken.None), /Missing or invalid dictation runtime SHA-256 integrity data/);
	});

	test('provisionRuntime: rejects a mismatched extracted tree', async () => {
		const tgz = await makeTarball(platformKey);
		const server = await startServer({ [`${platformKey}.tgz`]: tgz });
		try {
			const download = await makeDownload(server.url, tgz);
			const expected = download.integrityByTarget[platformKey];
			const substituted = { ...download, integrityByTarget: { [platformKey]: { ...expected, treeSha256: '0'.repeat(64) } } };
			await assert.rejects(provisionRuntime(join(testDir, '1.2.3'), platformKey, substituted, CancellationToken.None), /extracted-tree SHA-256/);
		} finally {
			await server.dispose();
		}
	});
});
