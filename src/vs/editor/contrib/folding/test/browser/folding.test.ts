/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { Emitter } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { IEditorMouseEvent, MouseTargetType } from '../../../../browser/editorBrowser.js';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { withAsyncTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { FoldingController } from '../../browser/folding.js';

suite('FoldingController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	test('every tap on a folding icon toggles its region on touch devices', () => runWithFakedTimers({}, () => withAsyncTestCodeEditor(['alpha', '\tone', '\ttwo', 'bravo'], {}, async editor => {
		// A test editor has no view to send mouse events, so the test sends them.
		const mouseDown = store.add(new Emitter<IEditorMouseEvent>());
		const mouseUp = store.add(new Emitter<IEditorMouseEvent>());
		sinon.replace(editor, 'onMouseDown', mouseDown.event);
		sinon.replace(editor, 'onMouseUp', mouseUp.event);

		const foldingIcon = upcastPartial<IEditorMouseEvent>({
			event: upcastPartial<IEditorMouseEvent['event']>({ leftButton: true, middleButton: false, altKey: false, shiftKey: false }),
			target: {
				type: MouseTargetType.GUTTER_LINE_DECORATIONS,
				element: document.createElement('div'),
				position: new Position(1, 1),
				range: new Range(1, 1, 1, 1),
				mouseColumn: 1,
				detail: { isAfterLines: false, glyphMarginLeft: 0, glyphMarginWidth: 0, lineNumbersWidth: 0, offsetX: 10 },
			},
		});

		const controller = editor.registerAndInstantiateContribution(FoldingController.ID, FoldingController);
		const foldingModel = await controller.getFoldingModel();
		assert.ok(foldingModel);

		// On touch devices, the editor reports a tap as a mouse up (from `pointerup`),
		// followed by the compatibility mouse down and mouse up.
		const tap = (): boolean | undefined => {
			mouseUp.fire(foldingIcon);
			mouseDown.fire(foldingIcon);
			mouseUp.fire(foldingIcon);
			const region = foldingModel.getRegionAtLine(1);
			return region?.isCollapsed;
		};

		assert.deepStrictEqual([tap(), tap(), tap()], [true, false, true]);
	})));
});
