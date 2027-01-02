/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { Uri } from 'vscode';
import { getRelativePath } from '../tasks';

suite('npm tasks', () => {
	test('getRelativePath handles roots with and without trailing slashes', () => {
		assert.strictEqual(getRelativePath(Uri.from({ scheme: 'file', path: '/workspace' }), Uri.from({ scheme: 'file', path: '/workspace/package.json' })), '');
		assert.strictEqual(getRelativePath(Uri.from({ scheme: 'file', path: '/workspace' }), Uri.from({ scheme: 'file', path: '/workspace/app/package.json' })), 'app/');
		assert.strictEqual(getRelativePath(Uri.from({ scheme: 'file', path: '/workspace/' }), Uri.from({ scheme: 'file', path: '/workspace/app/package.json' })), 'app/');
		assert.strictEqual(getRelativePath(Uri.from({ scheme: 'file', path: '/' }), Uri.from({ scheme: 'file', path: '/package.json' })), '');
		assert.strictEqual(getRelativePath(Uri.from({ scheme: 'file', path: '/' }), Uri.from({ scheme: 'file', path: '/app/package.json' })), 'app/');
		assert.strictEqual(getRelativePath(Uri.from({ scheme: 'file', path: '/c:/' }), Uri.from({ scheme: 'file', path: '/c:/app/package.json' })), 'app/');
	});
});
