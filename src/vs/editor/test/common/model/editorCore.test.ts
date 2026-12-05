/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { EditOperation } from '../../../common/core/editOperation.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { DefaultEndOfLine, EndOfLineSequence, IModelDeltaDecoration, ITextBuffer, ITextBufferBuilder, TrackedRangeStickiness } from '../../../common/model.js';
import { getEditorCore, IEditorCore, setEditorCore, typeScriptEditorCore } from '../../../common/model/editorCore.js';
import { TextModel } from '../../../common/model/textModel.js';
import { createTextModel } from '../testTextModel.js';

/** VS Code's own data structures under another identity, knowing which buffers it created. */
function createTrackingEditorCore(): IEditorCore {
	const buffers = new WeakSet<ITextBuffer>();
	return {
		...typeScriptEditorCore,
		id: 'tracking',
		createTextBufferBuilder: (): ITextBufferBuilder => {
			const builder = typeScriptEditorCore.createTextBufferBuilder();
			return {
				acceptChunk: chunk => builder.acceptChunk(chunk),
				finish: () => {
					const factory = builder.finish();
					return {
						getFirstLineText: limit => factory.getFirstLineText(limit),
						create: (defaultEOL: DefaultEndOfLine) => {
							const result = factory.create(defaultEOL);
							buffers.add(result.textBuffer);
							return result;
						},
					};
				},
			};
		},
		isOwnTextBuffer: textBuffer => buffers.has(textBuffer),
	};
}

const TEXT = '\uFEFFfirst\r\nsecond line\r\n\tthird';

const DECORATIONS: IModelDeltaDecoration[] = [
	{ range: new Range(1, 2, 1, 4), options: { description: 'a', stickiness: TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges } },
	{ range: new Range(2, 1, 3, 2), options: { description: 'b', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, overviewRuler: { color: 'red', position: 1 } } },
	{ range: new Range(3, 3, 3, 3), options: { description: 'c', after: { content: 'x' } } },
];

function state(model: TextModel, ids: string[]) {
	return {
		value: model.getValue(undefined, true),
		eol: model.getEOL(),
		versionId: model.getVersionId(),
		ranges: ids.map(id => model.getDecorationRange(id)?.toString()),
	};
}

suite('Editor Core switching', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let previousCore: IEditorCore;

	setup(() => {
		previousCore = getEditorCore();
		setEditorCore(typeScriptEditorCore);
	});

	teardown(() => {
		setEditorCore(previousCore);
	});

	test('keeps text, EOL, BOM, version, decorations and undo', () => {
		const core = createTrackingEditorCore();
		const model = store.add(createTextModel(TEXT));
		const control = store.add(createTextModel(TEXT));
		const ids = model.deltaDecorations([], DECORATIONS);
		const controlIds = control.deltaDecorations([], DECORATIONS);
		const edit = (operations: () => ReturnType<typeof EditOperation.insert>[]) => {
			model.applyEdits(operations());
			control.applyEdits(operations());
		};
		edit(() => [EditOperation.insert(new Position(3, 7), '!')]);

		setEditorCore(core);

		assert.strictEqual(getEditorCore(), core);
		assert.ok(core.isOwnTextBuffer(model.getTextBuffer()));
		assert.deepStrictEqual(state(model, ids), state(control, controlIds));

		edit(() => [EditOperation.insert(new Position(1, 2), 'ab'), EditOperation.delete(new Range(2, 1, 2, 3))]);
		assert.deepStrictEqual(state(model, ids), state(control, controlIds));

		model.undo();
		control.undo();
		assert.deepStrictEqual(state(model, ids), state(control, controlIds));

		setEditorCore(typeScriptEditorCore);
		edit(() => [EditOperation.replace(new Range(1, 1, 3, 2), 'x\ny')]);
		assert.deepStrictEqual(state(model, ids), state(control, controlIds));
	});

	test('keeps the EOL of text without line breaks', () => {
		const model = store.add(createTextModel('single line'));
		model.setEOL(EndOfLineSequence.CRLF);

		setEditorCore(createTrackingEditorCore());

		assert.strictEqual(model.getEOL(), '\r\n');
		model.applyEdits([EditOperation.insert(model.getFullModelRange().getEndPosition(), '\n')]);
		assert.strictEqual(model.getValue(), 'single line\r\n');
	});

	test('buffers of other implementations compare by content', () => {
		const a = store.add(createTextModel('same\ntext'));
		setEditorCore(createTrackingEditorCore());
		const b = store.add(createTextModel('same\ntext'));
		const c = store.add(createTextModel('same\ntexts'));

		assert.ok(a.equalsTextBuffer(b.getTextBuffer()));
		assert.ok(b.equalsTextBuffer(a.getTextBuffer()));
		assert.ok(!a.equalsTextBuffer(c.getTextBuffer()));
	});
});
