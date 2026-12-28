/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { getBaseLayerHoverDelegate, setBaseLayerHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate2.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { TestContextMenuService } from '../../../../test/browser/workbenchTestServices.js';
import { MergeEditorLineRange } from '../../browser/model/lineRange.js';
import { InputState } from '../../browser/model/modifiedBaseRange.js';
import { EditorGutter } from '../../browser/view/editorGutter.js';
import { MergeConflictGutterItemView, ModifiedBaseRangeGutterItemModel } from '../../browser/view/editors/inputCodeEditorView.js';

suite('MergeConflictGutterItemView', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let hovers: Set<HTMLElement>;

	setup(() => {
		hovers = new Set();
		const previous = getBaseLayerHoverDelegate();
		setBaseLayerHoverDelegate({
			...previous,
			setupDelayedHover: target => {
				hovers.add(target);
				return toDisposable(() => hovers.delete(target));
			},
		});
		disposables.add(toDisposable(() => setBaseLayerHoverDelegate(previous)));
	});

	const item = upcastPartial<ModifiedBaseRangeGutterItemModel>({
		id: '0',
		range: MergeEditorLineRange.fromLength(1, 1),
		enabled: observableValue('enabled', true),
		toggleState: constObservable<InputState>(InputState.excluded),
		state: constObservable({ handled: false, focused: false }),
	});

	test('removes the hover of the checkbox when disposed', () => {
		const view = new MergeConflictGutterItemView(item, $('div'), new TestContextMenuService());
		const hoversBefore = hovers.size;
		view.dispose();

		assert.deepStrictEqual([hoversBefore, hovers.size], [1, 0]);
	});

	test('is disposed with the gutter', () => {
		const editor = upcastPartial<CodeEditorWidget>({
			onDidScrollChange: Event.None,
			onDidChangeModel: Event.None,
			onDidChangeViewZones: Event.None,
			onDidContentSizeChange: Event.None,
			hasModel: (() => true) as CodeEditorWidget['hasModel'],
			getModel: () => upcastPartial<ITextModel>({ getLineCount: () => 1 }),
			getScrollTop: () => 0,
			getVisibleRanges: () => [new Range(1, 1, 1, 1)],
			getTopForLineNumber: () => 0,
			getBottomForLineNumber: () => 20,
		});
		const gutter = new EditorGutter(editor, $('div'), {
			getIntersectingGutterItems: () => [item],
			createView: (item, target) => new MergeConflictGutterItemView(item, target, new TestContextMenuService()),
		});
		const hoversBefore = hovers.size;
		gutter.dispose();

		assert.deepStrictEqual([hoversBefore, hovers.size], [1, 0]);
	});
});
