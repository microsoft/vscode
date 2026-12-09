/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { suite, test } from 'node:test';
import { createNativeBuildHooks, getNativeBuildExtraEnv, hashDirectory, headerOverlayDir, isCI, nativeBuildInputsVariable } from '../../npm/pnpm/nativeBuildEnv.ts';

const repoRoot = path.join(import.meta.dirname, '..', '..', '..');

suite('nativeBuildEnv', () => {
	test('hashDirectory changes with the name or content of any file, at any depth', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-build-inputs-'));
		try {
			fs.mkdirSync(path.join(dir, 'sub'));
			fs.writeFileSync(path.join(dir, 'a.h'), 'a');
			fs.writeFileSync(path.join(dir, 'sub', 'b.h'), 'b');
			const hashes = [hashDirectory(dir), hashDirectory(dir)];
			fs.writeFileSync(path.join(dir, 'sub', 'b.h'), 'b2');
			hashes.push(hashDirectory(dir));
			fs.renameSync(path.join(dir, 'a.h'), path.join(dir, 'c.h'));
			hashes.push(hashDirectory(dir));
			assert.deepStrictEqual([hashes[0] === hashes[1], new Set(hashes.slice(1)).size], [true, 3]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test('only hooks with hashHeaderOverlay set the hash of the header overlay', () => {
		assert.deepStrictEqual([
			getNativeBuildExtraEnv(repoRoot, { hashHeaderOverlay: true })[nativeBuildInputsVariable],
			getNativeBuildExtraEnv(repoRoot)[nativeBuildInputsVariable],
			getNativeBuildExtraEnv(path.join(repoRoot, 'remote'))[nativeBuildInputsVariable],
		], [hashDirectory(headerOverlayDir), undefined, undefined]);
	});

	test('isCI recognizes the variables that GitHub Actions and Azure Pipelines set', () => {
		assert.deepStrictEqual(
			[{}, { CI: 'true' }, { TF_BUILD: 'True' }, { GITHUB_ACTIONS: 'true' }, { CI: '' }, { CI: 'false' }].map(env => isCI(env)),
			[false, true, true, true, false, false]);
	});

	test('the hooks turn the side-effects cache off in CI and keep its key', () => {
		const key = { env: ['npm_config_runtime'], excludeNodeVersion: true };
		const sideEffectsCache = (env: NodeJS.ProcessEnv) => createNativeBuildHooks(path.join(repoRoot, 'remote'), {}, env).updateConfig({ sideEffectsCache: { key } }).sideEffectsCache;
		assert.deepStrictEqual([sideEffectsCache({}), sideEffectsCache({ TF_BUILD: 'True' })], [{ key }, { key, read: false, write: false }]);
	});
});
