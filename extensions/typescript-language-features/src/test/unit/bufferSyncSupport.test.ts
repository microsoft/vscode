/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { shouldSyncDocument } from '../../tsServer/bufferSyncSupport';

suite('BufferSyncSupport', () => {
	test('only syncs visible documents in agent-managed workspaces', () => {
		const visibleResource = vscode.Uri.file('/workspace/visible.ts');
		const sameVisibleResource = vscode.Uri.file('/workspace/visible.ts');
		const hiddenResource = vscode.Uri.file('/workspace/hidden.ts');

		assert.deepStrictEqual([
			shouldSyncDocument(sameVisibleResource, true, [visibleResource]),
			shouldSyncDocument(hiddenResource, true, [visibleResource]),
			shouldSyncDocument(hiddenResource, false, [visibleResource]),
		], [true, false, true]);
	});
});
