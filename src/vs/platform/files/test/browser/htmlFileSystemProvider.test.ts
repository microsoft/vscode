/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { joinPath } from '../../../../base/common/resources.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { HTMLFileSystemProvider } from '../../browser/htmlFileSystemProvider.js';
import { FileSystemProviderErrorCode, toFileSystemProviderErrorCode } from '../../common/files.js';

suite('HTMLFileSystemProvider', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('readdir stops iterating as soon as the limit is exceeded', async () => {
		const provider = disposables.add(new HTMLFileSystemProvider(undefined, 'test', new NullLogService()));
		const child = upcastPartial<FileSystemFileHandle>({ kind: 'file' });
		const resource = await provider.registerDirectoryHandle(upcastPartial<FileSystemDirectoryHandle>({
			kind: 'directory',
			name: 'root',
			async *[Symbol.asyncIterator]() {
				yield ['one', child];
				yield ['two', child];
				throw new Error('Read past the limit');
			}
		}));

		await assert.rejects(provider.readdir(resource, 1), error => error instanceof Error && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.FileTooLarge);
	});

	test('resolves registered and nested directory handles', async () => {
		const nestedHandle = upcastPartial<FileSystemDirectoryHandle>({
			kind: 'directory',
			name: 'nested',
		});
		const rootHandle = upcastPartial<FileSystemDirectoryHandle>({
			kind: 'directory',
			name: 'root',
			getDirectoryHandle: async name => {
				if (name === nestedHandle.name) {
					return nestedHandle;
				}
				throw new DOMException('Not found', 'NotFoundError');
			},
		});
		const provider = disposables.add(new HTMLFileSystemProvider(undefined, 'test', new NullLogService()));
		const rootResource = await provider.registerDirectoryHandle(rootHandle);

		assert.deepStrictEqual({
			root: await provider.getDirectoryHandle(rootResource) === rootHandle,
			nested: await provider.getDirectoryHandle(joinPath(rootResource, nestedHandle.name)) === nestedHandle,
		}, {
			root: true,
			nested: true,
		});
	});
});
