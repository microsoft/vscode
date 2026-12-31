/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { TestContextMenuService } from '../../../../test/browser/workbenchTestServices.js';
import { MergeEditorLineRange } from '../../browser/model/lineRange.js';
import { InputState } from '../../browser/model/modifiedBaseRange.js';
import { EditorGutter } from '../../browser/view/editorGutter.js';
import { MergeConflictGutterItemView, ModifiedBaseRangeGutterItemModel } from '../../browser/view/editors/inputCodeEditorView.js';

suite('MergeConflictGutterItemView', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the checkboxes that scroll out of view or are visible when the gutter is disposed', () => {
		const createItem = (id: string, lineCount: number) => upcastPartial<ModifiedBaseRangeGutterItemModel>({
			id,
			range: MergeEditorLineRange.fromLength(1, lineCount),
			enabled: observableValue('enabled', true),
			toggleState: constObservable<InputState>(InputState.excluded),
			state: constObservable({ handled: false, focused: false }),
		});
		const items = [createItem('0', 1), createItem('1', 100)];

		withTestCodeEditor('\n'.repeat(100), {}, editor => {
			assert.ok(editor instanceof CodeEditorWidget);
			const domNode = $('div');
			const gutter = new EditorGutter(editor, domNode, {
				getIntersectingGutterItems: () => items,
				createView: (item, target) => new MergeConflictGutterItemView(item, target, new TestContextMenuService()),
			});
			const countCheckboxes = () => domNode.querySelectorAll('.accept-conflict-group').length;

			const counts = [countCheckboxes()];
			editor.setScrollTop(500); // the item on line 1 leaves the view
			counts.push(countCheckboxes());
			gutter.dispose();

			// ensureNoDisposablesAreLeakedInTestSuite reports a checkbox that is not disposed
			assert.deepStrictEqual(counts, [2, 1]);
		});
	});
});
