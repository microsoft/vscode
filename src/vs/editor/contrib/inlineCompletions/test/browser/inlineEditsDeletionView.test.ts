/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../browser/widget/codeEditor/codeEditorWidget.js';
import { Range } from '../../../../common/core/range.js';
import { LineRange } from '../../../../common/core/ranges/lineRange.js';
import { createCodeEditorServices } from '../../../../test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../test/common/testTextModel.js';
import { InlineCompletionEditorType } from '../../browser/model/provideInlineCompletions.js';
import { InlineEditTabAction } from '../../browser/view/inlineEdits/inlineEditsViewInterface.js';
import { InlineEditsDeletionView } from '../../browser/view/inlineEdits/inlineEditsViews/inlineEditsDeletionView.js';
import { InlineEditWithChanges } from '../../browser/view/inlineEdits/inlineEditWithChanges.js';

suite('InlineEditsDeletionView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('moving the deletion down without scrolling does not create an inverted rect', () => {
		const errors: unknown[] = [];
		const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(e => errors.push(e));
		store.add(toDisposable(() => setUnexpectedErrorHandler(previousErrorHandler)));

		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const instantiationService = createCodeEditorServices(store);
		const editor = store.add(instantiationService.createInstance(CodeEditorWidget, container, {}, { contributions: [] }));
		editor.setModel(store.add(createTextModel(Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n'))));
		editor.layout({ width: 500, height: 300 });
		editor.setScrollTop(400);
		editor.render(true);

		const originalRange = new LineRange(30, 31);
		const edit = observableValue<InlineEditWithChanges | undefined>('edit', undefined);
		const uiState = observableValue<{ originalRange: LineRange; deletions: Range[]; editorType: InlineCompletionEditorType } | undefined>('uiState', undefined);
		store.add(new InlineEditsDeletionView(editor, edit, uiState, constObservable(InlineEditTabAction.Inactive)));

		// The view only reads the original line range of the edit.
		const partialEdit: Partial<InlineEditWithChanges> = { originalLineRange: originalRange };
		transaction(tx => {
			edit.set(partialEdit as InlineEditWithChanges, tx);
			uiState.set({ originalRange, deletions: [new Range(30, 1, 30, 8)], editorType: InlineCompletionEditorType.TextEditor }, tx);
		});

		editor.render(true);
		// A view zone above the deletion moves both lines down without scrolling. The next synchronous render
		// (e.g. mouse hit testing) updates the observed top before the observed bottom. The zone must be taller than
		// the deleted line so that the transient top is below the stale bottom.
		editor.changeViewZones(accessor => {
			accessor.addZone({ afterLineNumber: 25, heightInPx: 100, domNode: document.createElement('div') });
		});
		editor.render(true);

		const overlay = container.querySelector<HTMLElement>('.originalOverlayDeletion');
		const scrollTop = editor.getScrollTop();
		assert.deepStrictEqual({
			errors: errors.map(e => String(e)),
			overlay: { top: overlay?.style.top, height: overlay?.style.height },
		}, {
			errors: [],
			overlay: {
				top: `${editor.getTopForLineNumber(30) - scrollTop}px`,
				height: `${editor.getTopForLineNumber(31) - editor.getTopForLineNumber(30)}px`,
			},
		});
	});
});
