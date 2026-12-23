/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { NativeDragAndDropData } from '../../../../../base/browser/ui/list/listView.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { SCMTreeDragAndDrop } from '../../browser/scmViewPane.js';
import { ISCMInput, ISCMResourceGroup } from '../../common/scm.js';

suite('SCM tree drag and drop', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('leaves drags over the input to the input editor', () => {
		const dnd = new SCMTreeDragAndDrop(store.add(new TestInstantiationService()));
		const input = upcastPartial<ISCMInput>({ value: '', validateInput: async () => undefined });
		const group = upcastPartial<ISCMResourceGroup>({ id: 'index' });

		const accepts = [input, group, undefined].map(target =>
			dnd.onDragOver(new NativeDragAndDropData(), target, 0, undefined, new DragEvent('dragover')));

		assert.deepStrictEqual(accepts, [false, true, true]);
	});
});
