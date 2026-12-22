/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { ImmortalReference } from '../../../../../base/common/lifecycle.js';
import { extUri } from '../../../../../base/common/resources.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { LineRange } from '../../../../../editor/common/core/ranges/lineRange.js';
import { LineRangeMapping } from '../../../../../editor/common/diff/rangeMapping.js';
import { createTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { QuickDiffWorkbenchController } from '../../browser/quickDiffDecorator.js';
import { IQuickDiffModelService, QuickDiffModel } from '../../browser/quickDiffModel.js';
import { IQuickDiffService, QuickDiffChange } from '../../common/quickDiff.js';

suite('QuickDiffDecorator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function decorations(primaryAdditions: LineRange[], hidden?: 'primary' | 'secondary') {
		const model = store.add(createTextModel('one\ntwo\nX\nY\nZ\nend'));
		const editor = store.add(createTestCodeEditor(model));

		function addition(providerId: string, modified: LineRange): QuickDiffChange {
			return {
				providerId, original: model.uri, modified: model.uri,
				change: {
					originalStartLineNumber: modified.startLineNumber - 1, originalEndLineNumber: 0,
					modifiedStartLineNumber: modified.startLineNumber, modifiedEndLineNumber: modified.endLineNumberExclusive - 1
				},
				change2: new LineRangeMapping(LineRange.ofLength(modified.startLineNumber, 0), modified)
			};
		}

		const quickDiffModel = upcastPartial<QuickDiffModel>({
			onDidChange: Event.None,
			quickDiffs: [
				{ id: 'primary', kind: 'primary', label: 'Working Tree', originalResource: model.uri },
				{ id: 'secondary', kind: 'secondary', label: 'Index', originalResource: model.uri }
			],
			changes: [addition('secondary', new LineRange(3, 6)), ...primaryAdditions.map(range => addition('primary', range))]
		});
		store.add(new QuickDiffWorkbenchController(
			upcastPartial<IEditorService>({ visibleTextEditorControls: [editor], onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None, onDidCloseEditor: Event.None }),
			new TestConfigurationService({ 'scm.diffDecorations': 'gutter', 'scm.diffDecorationsGutterPattern': { added: false } }),
			upcastPartial<IQuickDiffModelService>({ createQuickDiffModelReference: () => new ImmortalReference(quickDiffModel) }),
			upcastPartial<IQuickDiffService>({ providers: [], onDidChangeQuickDiffProviders: Event.None, isQuickDiffProviderVisible: id => id !== hidden }),
			upcastPartial<IUriIdentityService>({ extUri }),
			store.add(new MockContextKeyService())
		));

		return model.getAllDecorations()
			.filter(d => d.options.description === 'dirty-diff-decoration')
			.sort((a, b) => a.range.startLineNumber - b.range.startLineNumber)
			.map(d => [d.options.linesDecorationsClassName, d.range.startLineNumber, d.range.endLineNumber]);
	}

	const primary = 'dirty-diff-glyph dirty-diff-added primary';
	const secondary = 'dirty-diff-glyph dirty-diff-added secondary';

	test('keeps staged lines when adding below them', () => {
		assert.deepStrictEqual(decorations([new LineRange(5, 6)]), [[secondary, 3, 4], [primary, 5, 5]]);
	});

	test('keeps staged lines when adding above them', () => {
		assert.deepStrictEqual(decorations([new LineRange(3, 4)]), [[primary, 3, 3], [secondary, 4, 5]]);
	});

	test('splits staged lines around an insertion in the middle', () => {
		assert.deepStrictEqual(decorations([new LineRange(4, 5)]), [[secondary, 3, 3], [primary, 4, 4], [secondary, 5, 5]]);
	});

	test('keeps the staged line between two unstaged insertions', () => {
		assert.deepStrictEqual(decorations([new LineRange(3, 4), new LineRange(5, 6)]), [[primary, 3, 3], [secondary, 4, 4], [primary, 5, 5]]);
	});

	test('does not double-paint a fully covered addition', () => {
		assert.deepStrictEqual(decorations([new LineRange(3, 6)]), [[primary, 3, 5]]);
	});

	test('does not render a hidden secondary provider', () => {
		assert.deepStrictEqual(decorations([new LineRange(4, 5)], 'secondary'), [[primary, 4, 4]]);
	});

	test('does not paint hidden working tree additions as staged', () => {
		assert.deepStrictEqual(decorations([new LineRange(4, 5)], 'primary'), [[secondary, 3, 3], [secondary, 5, 5]]);
	});
});
