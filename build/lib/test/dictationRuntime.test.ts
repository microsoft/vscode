/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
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
});
