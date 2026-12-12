/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('Linux launcher waits for the editor alternative but not for code', { skip: process.platform !== 'linux' }, t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-launcher-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));

	const template = fs.readFileSync(path.join(import.meta.dirname, '../../../resources/linux/bin/code.sh'), 'utf8');
	fs.mkdirSync(path.join(root, 'app/bin'), { recursive: true });
	fs.writeFileSync(path.join(root, 'app/bin/code'), template.replaceAll('@@APPNAME@@', 'code'), { mode: 0o755 });
	// Stand in for Electron, skipping the path to cli.js.
	fs.writeFileSync(path.join(root, 'app/code'), '#!/bin/sh\nshift\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
	fs.symlinkSync('app/bin/code', path.join(root, 'code'));
	fs.symlinkSync('code', path.join(root, 'editor'));

	const args = ['--user-data-dir', root, '--', 'my repo/.git/COMMIT_EDITMSG'];
	const run = (name: string) => execFileSync(path.join(root, name), args, {
		encoding: 'utf8',
		env: { PATH: process.env.PATH, DONT_PROMPT_WSL_INSTALL: '1' }
	}).trimEnd().split('\n');

	assert.deepStrictEqual({ editor: run('editor'), code: run('code') }, { editor: ['--wait', ...args], code: args });
});
