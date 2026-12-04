/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ModifiedFileEntryState } from '../../../chat/common/editing/chatEditingService.js';
import { ChangesViewPane } from '../../browser/changesView.js';
import { IChangesFileItem } from '../../browser/changesViewRenderer.js';

suite('ChangesViewPane', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('names a changed file with its folder in the one repository several folders are in, not otherwise', () => {
		const view = Object.create(ChangesViewPane.prototype) as { getChangesFileAriaLabel(element: IChangesFileItem, labelRoot: { readonly uri: URI | undefined; readonly isSharedRepository: boolean }): string };
		const file = (path: string, root?: URI): IChangesFileItem => ({ type: 'file', uri: URI.file(path), state: ModifiedFileEntryState.Modified, isDeletion: false, changeType: 'modified', linesAdded: 1, linesRemoved: 0, root });
		const mono = URI.file('/work/mono');
		assert.deepStrictEqual({
			shared: [file('/work/mono/app/src/index.ts'), file('/work/mono/lib/src/index.ts')].map(item => view.getChangesFileAriaLabel(item, { uri: mono, isSharedRepository: true })),
			// A folder of its own, or a repository's group, tells them apart already
			oneFolder: view.getChangesFileAriaLabel(file('/work/mono/app/src/index.ts'), { uri: URI.file('/work/mono/app'), isSharedRepository: false }),
			grouped: view.getChangesFileAriaLabel(file('/work/mono/app/src/index.ts', mono), { uri: undefined, isSharedRepository: true }),
		}, {
			shared: ['index.ts, app/src', 'index.ts, lib/src'],
			oneFolder: 'index.ts',
			grouped: 'index.ts',
		});
	});
});
