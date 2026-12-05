/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { computeBuiltInDepsCacheKey, computeNodeModulesBaseCacheKey, computePnpmStoreBaseCacheKey, computePnpmStoreCacheKey, type ReadRepositoryFile } from '../../azure-pipelines/common/cacheKeys.ts';

/** Reads the given repository files, every other `package.json` as one that only pins pnpm, and other files as empty. */
function reader(files: Record<string, string> = {}): ReadRepositoryFile {
	return file => Buffer.from(files[file] ?? (file.endsWith('package.json') ? '{"packageManager":"pnpm@12.0.0"}' : ''));
}

suite('build cache keys', () => {
	test('the base key covers what a node_modules folder needs for pnpm install to update its dependencies', () => {
		const args = ['linux', 'x64', 'x64'];
		const base = computeNodeModulesBaseCacheKey(args, reader());
		const changes = (files: Record<string, string>, changedArgs = args) => computeNodeModulesBaseCacheKey(changedArgs, reader(files)) !== base;
		assert.deepStrictEqual({
			lockfile: changes({ 'pnpm-lock.yaml': 'lockfileVersion: \'9.0\'' }),
			dependencies: changes({ 'package.json': '{"packageManager":"pnpm@12.0.0","dependencies":{"a":"1.0.0"}}' }),
			nativeBuildTarget: changes({ 'remote/package.json': '{"packageManager":"pnpm@12.0.0","nativeBuild":{"runtime":"node","target":"24.0.0","disturl":"https://nodejs.org/dist"}}' }),
			nativeBuildHooks: changes({ '.pnpmfile.mjs': 'export const hooks = {};' }),
			salt: changes({ 'build/.cachesalt': 'salt' }),
			nodeVersion: changes({ '.nvmrc': '24.0.0' }),
			pnpmVersion: changes({ 'package.json': '{"packageManager":"pnpm@13.0.0"}' }),
			pnpmSettings: changes({ 'pnpm-workspace.yaml': 'nodeLinker: isolated' }),
			platform: changes({}, ['win32', 'x64', 'x64']),
		}, {
			lockfile: false,
			dependencies: false,
			nativeBuildTarget: true,
			nativeBuildHooks: true,
			salt: true,
			nodeVersion: true,
			pnpmVersion: true,
			pnpmSettings: true,
			platform: true,
		});
	});

	test('a pnpm store can start from the store of other lockfiles, but not of another pnpm version or platform', () => {
		const args = ['linux', 'x64'];
		const base = computePnpmStoreBaseCacheKey(args, reader());
		const key = computePnpmStoreCacheKey(reader());
		const changes = (files: Record<string, string>, changedArgs = args) => ({
			base: computePnpmStoreBaseCacheKey(changedArgs, reader(files)) !== base,
			key: computePnpmStoreCacheKey(reader(files)) !== key,
		});
		assert.deepStrictEqual({
			lockfile: changes({ 'remote/pnpm-lock.yaml': 'lockfileVersion: \'9.0\'' }),
			nativeBuildHooks: changes({ '.pnpmfile.mjs': 'export const hooks = {};' }),
			salt: changes({ 'build/.cachesalt': 'salt' }),
			pnpmVersion: changes({ 'package.json': '{"packageManager":"pnpm@13.0.0"}' }),
			platform: changes({}, ['win32', 'x64']),
		}, {
			lockfile: { base: false, key: true },
			nativeBuildHooks: { base: false, key: false },
			salt: { base: true, key: false },
			pnpmVersion: { base: true, key: false },
			platform: { base: true, key: false },
		});
	});

	suite('built-in extension cache keys', () => {
		test('changes when a pinned extension or its source changes, including web extensions', () => {
			const extension = { name: 'publisher.extension', version: '1.0.0', sha256: 'first', repo: 'https://github.com/publisher/extension' };
			const product = { builtInExtensions: [extension], webBuiltInExtensions: [], extensionsGallery: { serviceUrl: 'https://gallery.example.com' } };
			const key = (value: object, target = 'linux-x64') => computeBuiltInDepsCacheKey(() => target, reader({ 'product.json': JSON.stringify(value) }));
			const base = key(product);
			assert.deepStrictEqual({
				checksum: key({ ...product, builtInExtensions: [{ ...extension, sha256: 'second' }] }) !== base,
				repository: key({ ...product, builtInExtensions: [{ ...extension, repo: 'https://github.com/publisher/other' }] }) !== base,
				gallery: key({ ...product, extensionsGallery: { serviceUrl: 'https://another.example.com' } }) !== base,
				webExtension: key({ ...product, webBuiltInExtensions: [extension] }) !== base,
				unrelatedTarget: key(product, 'win32-x64') !== base,
			}, {
				checksum: true,
				repository: true,
				gallery: true,
				webExtension: true,
				unrelatedTarget: false,
			});
		});

		test('changes for platform-specific extensions when the target or its checksum changes', () => {
			const extension = { name: 'publisher.extension', version: '1.0.0', platformSpecific: { 'linux-x64': 'first', 'win32-x64': 'second' } };
			const product = { builtInExtensions: [], webBuiltInExtensions: [extension] };
			const key = (value: object, target: string) => computeBuiltInDepsCacheKey(() => target, reader({ 'product.json': JSON.stringify(value) }));
			const base = key(product, 'linux-x64');
			assert.deepStrictEqual({
				target: key(product, 'win32-x64') !== base,
				checksum: key({ ...product, webBuiltInExtensions: [{ ...extension, platformSpecific: { ...extension.platformSpecific, 'linux-x64': 'third' } }] }, 'linux-x64') !== base,
			}, { target: true, checksum: true });
		});
	});
});
