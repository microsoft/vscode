/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import { getRepositoryFromUrl } from '../util.js';

suite('github util', function () {

	test('getRepositoryFromUrl - supported formats', function () {
		const urls = [
			'https://github.com/microsoft/vscode',
			'https://github.com/microsoft/vscode.git',
			'https://github.com/microsoft/vscode/',
			'https://github.com/microsoft/vscode.git/',
			'https://www.github.com/microsoft/vscode',
			'https://www.github.com/microsoft/vscode.git',
			'https://user@github.com/microsoft/vscode.git',
			'https://user:token@github.com/microsoft/vscode.git',
			'git://github.com/microsoft/vscode.git',
			'ssh://git@github.com/microsoft/vscode',
			'ssh://git@github.com/microsoft/vscode.git',
			'ssh://git@github.com/microsoft/vscode/',
			'ssh://org-123456@github.com/microsoft/vscode.git',
			'ssh://git@ssh.github.com:443/microsoft/vscode.git',
			'ssh://org-123456@ssh.github.com:443/microsoft/vscode.git',
			'git@github.com:microsoft/vscode.git',
			'git@github.com:microsoft/vscode.git/',
			'org-123456@github.com:microsoft/vscode.git',
			'org-123456@github.com:microsoft/vscode',
		];

		assert.deepStrictEqual(
			urls.map(url => ({ url, repository: getRepositoryFromUrl(url) })),
			urls.map(url => ({ url, repository: { owner: 'microsoft', repo: 'vscode' } })));
	});

	test('getRepositoryFromUrl - unsupported formats', function () {
		const urls = [
			'org-abc@github.com:microsoft/vscode.git',
			'user@github.com:microsoft/vscode.git',
			'git@example.com:microsoft/vscode.git',
			'ssh://org-abc@github.com/microsoft/vscode.git',
			'ssh://git@github.com.example.com/microsoft/vscode.git',
			'ssh://git@ssh.github.com.example.com:443/microsoft/vscode.git',
			'git://github.com.example.com/microsoft/vscode.git',
			'https://www.github.com.example.com/microsoft/vscode.git',
			'https://github.com@example.com/microsoft/vscode.git',
			'https://example.com/@github.com/microsoft/vscode.git',
			'https://example.com?@github.com/microsoft/vscode.git',
			'https://example.com#@github.com/microsoft/vscode.git',
			'https://github.com/microsoft/',
			'https://github.com/microsoft/vscode/issues/',
		];

		assert.deepStrictEqual(
			urls.map(url => ({ url, repository: getRepositoryFromUrl(url) })),
			urls.map(url => ({ url, repository: undefined })));
	});
});
