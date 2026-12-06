/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IMarkerService } from '../../../../../platform/markers/common/markers.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { withTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { CodeActionController } from '../../browser/codeActionController.js';
import { CodeActionSet } from '../../common/types.js';

suite('CodeActionController', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases owned code actions once replaced or disposed', () => {
		withTestCodeEditor('text', {}, (editor, _viewModel, instantiationService) => {
			instantiationService.stub(IMarkerService, store.add(new MarkerService()));
			instantiationService.stub(IActionWidgetService, { isVisible: false, show() { }, hide() { } });
			instantiationService.stub(IEditorProgressService, { show: () => ({ done() { }, total() { }, worked() { } }), showWhile: async () => { } });
			const controller = instantiationService.createInstance(CodeActionController, editor);
			const disposed: string[] = [];
			const createSet = (name: string): CodeActionSet => ({
				validActions: [], allActions: [], documentation: [], hasAutoFix: false, hasAIFix: false, allAIFixes: false,
				dispose: () => disposed.push(name)
			});

			controller.showOwnedCodeActions(createSet('first'), { x: 0, y: 0 });
			controller.showOwnedCodeActions(createSet('second'), { x: 0, y: 0 });
			const afterReplace = [...disposed];
			controller.dispose();

			assert.deepStrictEqual({ afterReplace, afterDispose: disposed }, { afterReplace: ['first'], afterDispose: ['first', 'second'] });
		});
	});
});
