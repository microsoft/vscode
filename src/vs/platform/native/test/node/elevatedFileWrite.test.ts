/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { writeElevatedFileArgs } from '../../node/elevatedFileWrite.js';

suite('elevatedFileWrite', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;

	setup(() => {
		dir = mkdtempSync(join(tmpdir(), 'vscode-elevated-file-write-'));
	});

	teardown(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});

	test('writes the arguments as JSON', async () => {
		const argsFile = join(dir, 'args.json');

		await writeElevatedFileArgs(argsFile, { source: 'source.txt', target: 'target.txt' });

		assert.deepStrictEqual(JSON.parse(readFileSync(argsFile, 'utf8')), { source: 'source.txt', target: 'target.txt' });
	});

	(isWindows ? test.skip : test)('creates the arguments file with owner-only permissions', async () => {
		const argsFile = join(dir, 'args.json');

		await writeElevatedFileArgs(argsFile, { source: 'source.txt', target: 'target.txt' });

		assert.strictEqual(statSync(argsFile).mode & 0o777, 0o600);
	});

	test('does not overwrite an existing arguments file', async () => {
		const argsFile = join(dir, 'args.json');
		writeFileSync(argsFile, 'existing contents');

		await assert.rejects(() => writeElevatedFileArgs(argsFile, { source: 'source.txt', target: 'target.txt' }));
		assert.strictEqual(readFileSync(argsFile, 'utf8'), 'existing contents');
	});
});
