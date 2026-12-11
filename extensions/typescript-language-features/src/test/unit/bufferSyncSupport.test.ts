/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { shouldSyncDocument } from '../../tsServer/bufferSyncSupport';
import { ResourceMap } from '../../utils/resourceMap';

suite('BufferSyncSupport', () => {
	test('matches visible resources using filesystem case sensitivity', () => {
		const visibleResource = vscode.Uri.file('/workspace/Foo.ts');
		const caseVariant = vscode.Uri.file('/workspace/foo.ts');
		const caseSensitiveDocuments = new ResourceMap<vscode.Uri>(resource => resource.path, { onCaseInsensitiveFileSystem: false });
		const caseInsensitiveDocuments = new ResourceMap<vscode.Uri>(resource => resource.path, { onCaseInsensitiveFileSystem: true });
		caseSensitiveDocuments.set(visibleResource, visibleResource);
		caseInsensitiveDocuments.set(visibleResource, visibleResource);

		assert.deepStrictEqual([
			shouldSyncDocument(caseVariant, true, caseSensitiveDocuments),
			shouldSyncDocument(caseVariant, true, caseInsensitiveDocuments),
			shouldSyncDocument(caseVariant, false, caseSensitiveDocuments),
		], [false, true, true]);
	});
});
