/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Lazy } from './lazy';

function makeRandomHexString(length: number): string {
	const chars = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'];
	let result = '';
	for (let i = 0; i < length; i++) {
		const idx = Math.floor(chars.length * Math.random());
		result += chars[idx];
	}
	return result;
}

/**
 * A private directory that is unique to this extension instance.
 *
 * `mkdtemp` atomically creates a new directory that is only accessible by the current user, so another local user on a
 * host with a shared temp directory cannot pre-create it or redirect paths inside it.
 */
export const instanceTempDir = new Lazy(() => {
	// eslint-disable-next-line local/code-no-sync-fs -- getTempFile callers immediately pass paths to tsserver; publishing the Lazy directory before mkdtemp completes would race its first use.
	return fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-typescript-'));
});

export function getTempFile(prefix: string): string {
	return path.join(instanceTempDir.value, `${prefix}-${makeRandomHexString(20)}.tmp`);
}
