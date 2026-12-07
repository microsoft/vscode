/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { suite, test } from 'node:test';
import { load } from 'js-yaml';
import {
	fetchDependencyLibraries,
	getStandardArtifacts,
	type IFoundryDependencyVersions,
	normalizeOrtLibraryName,
	requiredDependencyLibraryNames,
	verifyNugetPackageHash,
} from '../../dictation-runtime/nuget.ts';
import { getPinnedRuntimeIntegrityByTarget, getRuntimeVersion, resolveSdkPackageRoot, SDK_PACKAGE_NAME, SUPPORTED_TARGETS } from '../../dictation-runtime/common.ts';

const dependencies: IFoundryDependencyVersions = {
	onnxruntime: { version: '1.31.0' },
	'onnxruntime-genai': { version: '0.18.0' },
};

suite('dictation runtime', () => {
	test('pins one archive hash string per runtime target', () => {
		const hashes = getPinnedRuntimeIntegrityByTarget();
		assert.deepStrictEqual(
			Object.keys(hashes).sort().map(target => ({ target, valid: typeof hashes[target] === 'string' && /^[a-f0-9]{64}$/.test(hashes[target]) })),
			[...SUPPORTED_TARGETS].sort().map(target => ({ target, valid: true })),
		);
	});

	test('matches the installed SDK and its native dependencies to the packaged runtime', () => {
		const sdkRoot = resolveSdkPackageRoot();
		const sdkPackage = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'package.json'), 'utf8'));
		const sdkDependencies = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'deps_versions.json'), 'utf8'));
		// pnpm approves install scripts in the workspace's allowBuilds
		const workspace = load(fs.readFileSync(path.resolve(import.meta.dirname, '../../../pnpm-workspace.yaml'), 'utf8')) as { allowBuilds?: Record<string, boolean> };
		assert.deepStrictEqual({
			version: sdkPackage.version,
			artifacts: getStandardArtifacts(sdkDependencies),
			allowedInstallScript: workspace.allowBuilds?.[`${SDK_PACKAGE_NAME}@${getRuntimeVersion()}`],
		}, {
			version: getRuntimeVersion(),
			artifacts: getStandardArtifacts(dependencies),
			allowedInstallScript: true,
		});
	});

	test('uses the Foundry Local 2.x dependency artifact set', () => {
		assert.deepStrictEqual(getStandardArtifacts(dependencies), [
			{ name: 'Microsoft.ML.OnnxRuntime', version: '1.31.0' },
			{ name: 'Microsoft.ML.OnnxRuntimeGenAI.Foundry', version: '0.18.0' },
		]);
	});

	test('requires the platform-specific 2.x dependency names', () => {
		assert.deepStrictEqual({
			linux: requiredDependencyLibraryNames('linux-x64', dependencies),
			darwin: requiredDependencyLibraryNames('darwin-arm64', dependencies),
			win32: requiredDependencyLibraryNames('win32-arm64', dependencies),
		}, {
			linux: ['libonnxruntime.so.1', 'libonnxruntime-genai.so'],
			darwin: ['libonnxruntime.1.dylib', 'libonnxruntime-genai.dylib'],
			win32: ['onnxruntime.dll', 'onnxruntime-genai.dll'],
		});
	});

	test('normalizes the Linux ONNX Runtime soname', () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-runtime-test-'));
		try {
			fs.writeFileSync(path.join(directory, 'libonnxruntime.so'), 'runtime');
			normalizeOrtLibraryName(directory, 'linux-x64', dependencies.onnxruntime.version);
			assert.deepStrictEqual(fs.readdirSync(directory), ['libonnxruntime.so.1']);
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});

	test('downloads when normalized dependency libraries are present', async () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-runtime-test-'));
		try {
			for (const target of ['linux-x64', 'darwin-arm64']) {
				const targetDirectory = path.join(directory, target);
				fs.mkdirSync(targetDirectory);
				for (const name of requiredDependencyLibraryNames(target, dependencies)) {
					fs.writeFileSync(path.join(targetDirectory, name), 'runtime');
				}
				await assert.rejects(
					fetchDependencyLibraries(target, getStandardArtifacts(dependencies), targetDirectory, { feeds: [] }),
					/Failed to download Microsoft\.ML\.OnnxRuntime 1\.31\.0 from any feed/,
				);
			}
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});

	test('rejects an unpinned native dependency version before fetching', async () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-runtime-test-'));
		try {
			const binDir = path.join(directory, 'native');
			const futureDependencies = { ...dependencies, onnxruntime: { version: '1.31.1' } };
			await assert.rejects(
				fetchDependencyLibraries('win32-x64', getStandardArtifacts(futureDependencies), binDir, { feeds: [] }),
				/NuGet SHA-512 pins .* must match exactly/,
			);
			assert.strictEqual(fs.existsSync(binDir), false);
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});

	test('rejects modified NuGet package bytes before extraction', async () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-runtime-test-'));
		try {
			const artifact = { name: 'Microsoft.ML.OnnxRuntime', version: '1.31.0' };
			const nupkgPath = path.join(directory, 'fixture.nupkg');
			const original = Buffer.from('trusted package');
			fs.writeFileSync(nupkgPath, original);
			const expectedSha512 = createHash('sha512').update(original).digest('hex');
			await verifyNugetPackageHash(nupkgPath, artifact, expectedSha512);

			fs.writeFileSync(nupkgPath, 'modified package');
			await assert.rejects(verifyNugetPackageHash(nupkgPath, artifact, expectedSha512), /SHA-512 mismatch for Microsoft\.ML\.OnnxRuntime 1\.31\.0/);
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});

	test('rejects an unverified download before opening its ZIP', async () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-runtime-test-'));
		try {
			const binDir = path.join(directory, 'native');
			const baseAddress = 'https://nuget.example.test/flat/';
			const downloadedUrls: string[] = [];
			await assert.rejects(
				fetchDependencyLibraries('win32-x64', getStandardArtifacts(dependencies), binDir, {
					feeds: ['https://nuget.example.test/index.json'],
					downloads: {
						toString: async () => JSON.stringify({ resources: [{ '@type': 'PackageBaseAddress/3.0.0', '@id': baseAddress }] }),
						toFile: async (url, dest) => {
							downloadedUrls.push(url);
							// AdmZip rejects this fixture if construction precedes hash verification.
							fs.writeFileSync(dest, 'not a ZIP archive');
						},
					},
				}),
				/SHA-512 mismatch for Microsoft\.ML\.OnnxRuntime 1\.31\.0/,
			);
			assert.deepStrictEqual({
				downloadedUrls,
				extractedFiles: fs.readdirSync(binDir),
			}, {
				downloadedUrls: [`${baseAddress}microsoft.ml.onnxruntime/1.31.0/microsoft.ml.onnxruntime.1.31.0.nupkg`],
				extractedFiles: [],
			});
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});
});
