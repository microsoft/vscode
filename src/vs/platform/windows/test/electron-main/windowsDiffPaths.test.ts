/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileType } from '../../../files/common/files.js';
import { foldersToDiffPaths } from '../../electron-main/windowsDiffPaths.js';

suite('WindowsDiffPaths', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const remoteAuthority = 'test+host';

	function localFolder(path: string) {
		return { workspace: { id: path, uri: URI.file(path) }, type: FileType.Directory, exists: true };
	}

	function localFile(path: string) {
		return { fileUri: URI.file(path), type: FileType.File, exists: true };
	}

	function remoteFolder(path: string, isTypeGuessed = false) {
		return { workspace: { id: path, uri: URI.from({ scheme: 'vscode-remote', authority: remoteAuthority, path }) }, remoteAuthority, isTypeGuessed };
	}

	function remoteFile(path: string, isTypeGuessed = false) {
		return { fileUri: URI.from({ scheme: 'vscode-remote', authority: remoteAuthority, path }), remoteAuthority, isTypeGuessed };
	}

	test('foldersToDiffPaths', () => {
		const toPaths = (...paths: Parameters<typeof foldersToDiffPaths>[0]) => foldersToDiffPaths(paths).map(path => path.fileUri?.path ?? 'folder');

		assert.deepStrictEqual({
			localFolders: toPaths(localFolder('/a'), localFolder('/b')),
			localFolderAndFile: toPaths(localFolder('/a'), localFile('/b')),
			localFiles: toPaths(localFile('/a'), localFile('/b')),
			remoteFolders: toPaths(remoteFolder('/a'), remoteFolder('/b')),
			remoteFolderAndFile: toPaths(remoteFolder('/a'), remoteFile('/b')),
			guessedFolderAndFile: toPaths(remoteFolder('/app', true), remoteFile('/app-1.2', true)),
			knownFolderAndGuessedFile: toPaths(remoteFolder('/app'), remoteFile('/app-1.2', true)),
			oneFolder: toPaths(localFolder('/a')),
			threeFolders: toPaths(localFolder('/a'), localFolder('/b'), localFolder('/c')),
		}, {
			localFolders: ['/a', '/b'],
			localFolderAndFile: ['folder', '/b'],
			localFiles: ['/a', '/b'],
			remoteFolders: ['/a', '/b'],
			remoteFolderAndFile: ['folder', '/b'],
			guessedFolderAndFile: ['/app', '/app-1.2'],
			knownFolderAndGuessedFile: ['/app', '/app-1.2'],
			oneFolder: ['folder'],
			threeFolders: ['folder', 'folder', 'folder'],
		});
	});
});
