/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { EditOperation, ISingleEditOperation } from '../../../common/core/editOperation.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { EndOfLineSequence, IModelDecorationOptions, IModelDeltaDecoration, TrackedRangeStickiness } from '../../../common/model.js';
import { IntervalNode } from '../../../common/model/intervalTree.js';
import { TextModel } from '../../../common/model/textModel.js';
import { createTextModel } from '../testTextModel.js';

// --------- utils

interface ILightWeightDecoration2 {
	range: Range;
	className: string | null | undefined;
}

function modelHasDecorations(model: TextModel, decorations: ILightWeightDecoration2[]) {
	const modelDecorations: ILightWeightDecoration2[] = [];
	const actualDecorations = model.getAllDecorations();
	for (let i = 0, len = actualDecorations.length; i < len; i++) {
		modelDecorations.push({
			range: actualDecorations[i].range,
			className: actualDecorations[i].options.className
		});
	}
	modelDecorations.sort((a, b) => Range.compareRangesUsingStarts(a.range, b.range));
	assert.deepStrictEqual(modelDecorations, decorations);
}

function modelHasDecoration(model: TextModel, startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number, className: string) {
	modelHasDecorations(model, [{
		range: new Range(startLineNumber, startColumn, endLineNumber, endColumn),
		className: className
	}]);
}

function modelHasNoDecorations(model: TextModel) {
	assert.strictEqual(model.getAllDecorations().length, 0, 'Model has no decoration');
}

function addDecoration(model: TextModel, startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number, className: string): string {
	return model.changeDecorations((changeAccessor) => {
		return changeAccessor.addDecoration(new Range(startLineNumber, startColumn, endLineNumber, endColumn), {
			description: 'test',
			className: className
		});
	})!;
}

function lineHasDecorations(model: TextModel, lineNumber: number, decorations: { start: number; end: number; className: string }[]) {
	const lineDecorations: Array<{ start: number; end: number; className: string | null | undefined }> = [];
	const decs = model.getLineDecorations(lineNumber);
	for (let i = 0, len = decs.length; i < len; i++) {
		lineDecorations.push({
			start: decs[i].range.startColumn,
			end: decs[i].range.endColumn,
			className: decs[i].options.className
		});
	}
	assert.deepStrictEqual(lineDecorations, decorations, 'Line decorations');
}

function lineHasNoDecorations(model: TextModel, lineNumber: number) {
	lineHasDecorations(model, lineNumber, []);
}

function lineHasDecoration(model: TextModel, lineNumber: number, start: number, end: number, className: string) {
	lineHasDecorations(model, lineNumber, [{
		start: start,
		end: end,
		className: className
	}]);
}

suite('Editor Model - Model Decorations', () => {
	const LINE1 = 'My First Line';
	const LINE2 = '\t\tMy Second Line';
	const LINE3 = '    Third Line';
	const LINE4 = '';
	const LINE5 = '1';

	// --------- Model Decorations

	let thisModel: TextModel;

	setup(() => {
		const text =
			LINE1 + '\r\n' +
			LINE2 + '\n' +
			LINE3 + '\n' +
			LINE4 + '\r\n' +
			LINE5;
		thisModel = createTextModel(text);
	});

	teardown(() => {
		thisModel.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('single character decoration', () => {
		addDecoration(thisModel, 1, 1, 1, 2, 'myType');
		lineHasDecoration(thisModel, 1, 1, 2, 'myType');
		lineHasNoDecorations(thisModel, 2);
		lineHasNoDecorations(thisModel, 3);
		lineHasNoDecorations(thisModel, 4);
		lineHasNoDecorations(thisModel, 5);
	});

	test('injected text width must be finite and non-negative', () => {
		const widths = [NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0, 1];
		const decorationIds = thisModel.deltaDecorations([], widths.map(widthInEm => ({
			range: new Range(1, 1, 1, 1),
			options: {
				description: 'test',
				after: { content: 'x', widthInEm }
			}
		})));

		assert.deepStrictEqual(decorationIds.map(id => thisModel.getDecorationOptions(id)?.after?.widthInEm), [
			undefined,
			undefined,
			undefined,
			undefined,
			0,
			1
		]);
	});

	test('injected text class names are cleaned', () => {
		const [id] = thisModel.deltaDecorations([], [{
			range: new Range(1, 1, 1, 1),
			options: {
				description: 'test',
				before: { content: 'x', inlineClassName: 'a"><b c="d' },
				after: { content: 'y', inlineClassName: 'my-class other_class' }
			}
		}]);

		const options = thisModel.getDecorationOptions(id);
		assert.deepStrictEqual([options?.before?.inlineClassName, options?.after?.inlineClassName], [
			'a   b c  d',
			'my-class other_class'
		]);
	});

	test('line decoration', () => {
		addDecoration(thisModel, 1, 1, 1, 14, 'myType');
		lineHasDecoration(thisModel, 1, 1, 14, 'myType');
		lineHasNoDecorations(thisModel, 2);
		lineHasNoDecorations(thisModel, 3);
		lineHasNoDecorations(thisModel, 4);
		lineHasNoDecorations(thisModel, 5);
	});

	test('full line decoration', () => {
		addDecoration(thisModel, 1, 1, 2, 1, 'myType');

		const line1Decorations = thisModel.getLineDecorations(1);
		assert.strictEqual(line1Decorations.length, 1);
		assert.strictEqual(line1Decorations[0].options.className, 'myType');

		const line2Decorations = thisModel.getLineDecorations(1);
		assert.strictEqual(line2Decorations.length, 1);
		assert.strictEqual(line2Decorations[0].options.className, 'myType');

		lineHasNoDecorations(thisModel, 3);
		lineHasNoDecorations(thisModel, 4);
		lineHasNoDecorations(thisModel, 5);
	});

	test('multiple line decoration', () => {
		addDecoration(thisModel, 1, 2, 3, 2, 'myType');

		const line1Decorations = thisModel.getLineDecorations(1);
		assert.strictEqual(line1Decorations.length, 1);
		assert.strictEqual(line1Decorations[0].options.className, 'myType');

		const line2Decorations = thisModel.getLineDecorations(1);
		assert.strictEqual(line2Decorations.length, 1);
		assert.strictEqual(line2Decorations[0].options.className, 'myType');

		const line3Decorations = thisModel.getLineDecorations(1);
		assert.strictEqual(line3Decorations.length, 1);
		assert.strictEqual(line3Decorations[0].options.className, 'myType');

		lineHasNoDecorations(thisModel, 4);
		lineHasNoDecorations(thisModel, 5);
	});

	// --------- removing, changing decorations

	test('decoration gets removed', () => {
		const decId = addDecoration(thisModel, 1, 2, 3, 2, 'myType');
		modelHasDecoration(thisModel, 1, 2, 3, 2, 'myType');
		thisModel.changeDecorations((changeAccessor) => {
			changeAccessor.removeDecoration(decId);
		});
		modelHasNoDecorations(thisModel);
	});

	test('decorations get removed', () => {
		const decId1 = addDecoration(thisModel, 1, 2, 3, 2, 'myType1');
		const decId2 = addDecoration(thisModel, 1, 2, 3, 1, 'myType2');
		modelHasDecorations(thisModel, [
			{
				range: new Range(1, 2, 3, 1),
				className: 'myType2'
			},
			{
				range: new Range(1, 2, 3, 2),
				className: 'myType1'
			}
		]);
		thisModel.changeDecorations((changeAccessor) => {
			changeAccessor.removeDecoration(decId1);
		});
		modelHasDecorations(thisModel, [
			{
				range: new Range(1, 2, 3, 1),
				className: 'myType2'
			}
		]);
		thisModel.changeDecorations((changeAccessor) => {
			changeAccessor.removeDecoration(decId2);
		});
		modelHasNoDecorations(thisModel);
	});

	test('decoration range can be changed', () => {
		const decId = addDecoration(thisModel, 1, 2, 3, 2, 'myType');
		modelHasDecoration(thisModel, 1, 2, 3, 2, 'myType');
		thisModel.changeDecorations((changeAccessor) => {
			changeAccessor.changeDecoration(decId, new Range(1, 1, 1, 2));
		});
		modelHasDecoration(thisModel, 1, 1, 1, 2, 'myType');
	});

	// --------- eventing

	test('decorations emit event on add', () => {
		let listenerCalled = 0;
		const disposable = thisModel.onDidChangeDecorations((e) => {
			listenerCalled++;
		});
		addDecoration(thisModel, 1, 2, 3, 2, 'myType');
		assert.strictEqual(listenerCalled, 1, 'listener called');
		disposable.dispose();
	});

	test('decorations emit event on change', () => {
		let listenerCalled = 0;
		const decId = addDecoration(thisModel, 1, 2, 3, 2, 'myType');
		const disposable = thisModel.onDidChangeDecorations((e) => {
			listenerCalled++;
		});
		thisModel.changeDecorations((changeAccessor) => {
			changeAccessor.changeDecoration(decId, new Range(1, 1, 1, 2));
		});
		assert.strictEqual(listenerCalled, 1, 'listener called');
		disposable.dispose();
	});

	test('decorations emit event on remove', () => {
		let listenerCalled = 0;
		const decId = addDecoration(thisModel, 1, 2, 3, 2, 'myType');
		const disposable = thisModel.onDidChangeDecorations((e) => {
			listenerCalled++;
		});
		thisModel.changeDecorations((changeAccessor) => {
			changeAccessor.removeDecoration(decId);
		});
		assert.strictEqual(listenerCalled, 1, 'listener called');
		disposable.dispose();
	});

	test('decorations emit event when inserting one line text before it', () => {
		let listenerCalled = 0;
		addDecoration(thisModel, 1, 2, 3, 2, 'myType');

		const disposable = thisModel.onDidChangeDecorations((e) => {
			listenerCalled++;
		});

		thisModel.applyEdits([EditOperation.insert(new Position(1, 1), 'Hallo ')]);
		assert.strictEqual(listenerCalled, 1, 'listener called');
		disposable.dispose();
	});

	test('decorations do not emit event on no-op deltaDecorations', () => {
		let listenerCalled = 0;

		const disposable = thisModel.onDidChangeDecorations((e) => {
			listenerCalled++;
		});

		thisModel.deltaDecorations([], []);
		thisModel.changeDecorations((accessor) => {
			accessor.deltaDecorations([], []);
		});

		assert.strictEqual(listenerCalled, 0, 'listener not called');
		disposable.dispose();
	});

	// --------- editing text & effects on decorations

	const editingCases: [name: string, decoration: [number, number, number, number], edits: ISingleEditOperation[], expected: [number, number, number, number]][] = [
		['decorations are updated when inserting one line text before it', [1, 2, 3, 2], [EditOperation.insert(new Position(1, 1), 'Hallo ')], [1, 8, 3, 2]],
		['decorations are updated when inserting one line text before it 2', [1, 1, 3, 2], [EditOperation.replace(new Range(1, 1, 1, 1), 'Hallo ')], [1, 1, 3, 2]],
		['decorations are updated when inserting multiple lines text before it', [1, 2, 3, 2], [EditOperation.insert(new Position(1, 1), 'Hallo\nI\'m inserting multiple\nlines')], [3, 7, 5, 2]],
		['decorations change when inserting text after them', [1, 2, 3, 2], [EditOperation.insert(new Position(3, 2), 'Hallo')], [1, 2, 3, 7]],
		['decorations are updated when inserting text inside', [1, 2, 3, 2], [EditOperation.insert(new Position(1, 3), 'Hallo ')], [1, 2, 3, 2]],
		['decorations are updated when inserting text inside 2', [1, 2, 3, 2], [EditOperation.insert(new Position(3, 1), 'Hallo ')], [1, 2, 3, 8]],
		['decorations are updated when inserting text inside 3', [1, 1, 2, 16], [EditOperation.insert(new Position(2, 2), '\n')], [1, 1, 3, 15]],
		['decorations are updated when inserting multiple lines text inside', [1, 2, 3, 2], [EditOperation.insert(new Position(1, 3), 'Hallo\nI\'m inserting multiple\nlines')], [1, 2, 5, 2]],
		['decorations are updated when deleting one line text before it', [1, 2, 3, 2], [EditOperation.delete(new Range(1, 1, 1, 2))], [1, 1, 3, 2]],
		['decorations are updated when deleting multiple lines text before it', [2, 2, 3, 2], [EditOperation.delete(new Range(1, 1, 2, 1))], [1, 2, 2, 2]],
		['decorations are updated when deleting multiple lines text before it 2', [2, 3, 3, 2], [EditOperation.delete(new Range(1, 1, 2, 2))], [1, 2, 2, 2]],
		['decorations are updated when deleting text inside', [1, 2, 4, 1], [EditOperation.delete(new Range(1, 3, 2, 1))], [1, 2, 3, 1]],
		['decorations are updated when deleting text inside 2', [1, 2, 4, 1], [EditOperation.delete(new Range(1, 1, 1, 2)), EditOperation.delete(new Range(4, 1, 4, 1))], [1, 1, 4, 1]],
		['decorations are updated when deleting multiple lines text', [1, 2, 4, 1], [EditOperation.delete(new Range(1, 1, 3, 1))], [1, 1, 2, 1]],
	];
	for (const [name, [startLineNumber, startColumn, endLineNumber, endColumn], edits, [expectedStartLineNumber, expectedStartColumn, expectedEndLineNumber, expectedEndColumn]] of editingCases) {
		test(name, () => {
			addDecoration(thisModel, startLineNumber, startColumn, endLineNumber, endColumn, 'myType');
			modelHasDecoration(thisModel, startLineNumber, startColumn, endLineNumber, endColumn, 'myType');
			thisModel.applyEdits(edits);
			modelHasDecoration(thisModel, expectedStartLineNumber, expectedStartColumn, expectedEndLineNumber, expectedEndColumn, 'myType');
		});
	}

	test('decorations are updated when changing EOL', () => {
		addDecoration(thisModel, 1, 2, 4, 1, 'myType1');
		addDecoration(thisModel, 1, 3, 4, 1, 'myType2');
		addDecoration(thisModel, 1, 4, 4, 1, 'myType3');
		addDecoration(thisModel, 1, 5, 4, 1, 'myType4');
		addDecoration(thisModel, 1, 6, 4, 1, 'myType5');
		addDecoration(thisModel, 1, 7, 4, 1, 'myType6');
		addDecoration(thisModel, 1, 8, 4, 1, 'myType7');
		addDecoration(thisModel, 1, 9, 4, 1, 'myType8');
		addDecoration(thisModel, 1, 10, 4, 1, 'myType9');
		thisModel.applyEdits([EditOperation.insert(new Position(1, 1), 'x')]);
		thisModel.setEOL(EndOfLineSequence.CRLF);
		thisModel.applyEdits([EditOperation.insert(new Position(1, 1), 'x')]);
		modelHasDecorations(thisModel, [
			{ range: new Range(1, 4, 4, 1), className: 'myType1' },
			{ range: new Range(1, 5, 4, 1), className: 'myType2' },
			{ range: new Range(1, 6, 4, 1), className: 'myType3' },
			{ range: new Range(1, 7, 4, 1), className: 'myType4' },
			{ range: new Range(1, 8, 4, 1), className: 'myType5' },
			{ range: new Range(1, 9, 4, 1), className: 'myType6' },
			{ range: new Range(1, 10, 4, 1), className: 'myType7' },
			{ range: new Range(1, 11, 4, 1), className: 'myType8' },
			{ range: new Range(1, 12, 4, 1), className: 'myType9' },
		]);
	});

	test('an apparently simple edit', () => {
		addDecoration(thisModel, 1, 2, 4, 1, 'myType1');
		thisModel.applyEdits([EditOperation.replace(new Range(1, 14, 2, 1), 'x')]);
		modelHasDecorations(thisModel, [
			{ range: new Range(1, 2, 3, 1), className: 'myType1' },
		]);
	});

	test('removeAllDecorationsWithOwnerId can be called after model dispose', () => {
		const model = createTextModel('asd');
		model.dispose();
		model.removeAllDecorationsWithOwnerId(1);
	});

	test('removeAllDecorationsWithOwnerId works', () => {
		thisModel.deltaDecorations([], [{ range: new Range(1, 2, 4, 1), options: { description: 'test', className: 'myType1' } }], 1);
		thisModel.removeAllDecorationsWithOwnerId(1);
		modelHasNoDecorations(thisModel);
	});
});

suite('Decorations and editing', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function _runTest(decRange: Range, stickiness: TrackedRangeStickiness, editRange: Range, editText: string, editForceMoveMarkers: boolean, expectedDecRange: Range, msg: string): void {
		const model = createTextModel([
			'My First Line',
			'My Second Line',
			'Third Line'
		].join('\n'));

		const id = model.deltaDecorations([], [{ range: decRange, options: { description: 'test', stickiness: stickiness } }])[0];
		model.applyEdits([{
			range: editRange,
			text: editText,
			forceMoveMarkers: editForceMoveMarkers
		}]);
		const actual = model.getDecorationRange(id);
		assert.deepStrictEqual(actual, expectedDecRange, msg);

		model.dispose();
	}

	function runTest(decRange: Range, editRange: Range, editText: string, expectedDecRange: Range[][]): void {
		_runTest(decRange, 0, editRange, editText, false, expectedDecRange[0][0], 'no-0-AlwaysGrowsWhenTypingAtEdges');
		_runTest(decRange, 1, editRange, editText, false, expectedDecRange[0][1], 'no-1-NeverGrowsWhenTypingAtEdges');
		_runTest(decRange, 2, editRange, editText, false, expectedDecRange[0][2], 'no-2-GrowsOnlyWhenTypingBefore');
		_runTest(decRange, 3, editRange, editText, false, expectedDecRange[0][3], 'no-3-GrowsOnlyWhenTypingAfter');

		_runTest(decRange, 0, editRange, editText, true, expectedDecRange[1][0], 'force-0-AlwaysGrowsWhenTypingAtEdges');
		_runTest(decRange, 1, editRange, editText, true, expectedDecRange[1][1], 'force-1-NeverGrowsWhenTypingAtEdges');
		_runTest(decRange, 2, editRange, editText, true, expectedDecRange[1][2], 'force-2-GrowsOnlyWhenTypingBefore');
		_runTest(decRange, 3, editRange, editText, true, expectedDecRange[1][3], 'force-3-GrowsOnlyWhenTypingAfter');
	}

	function registerTests(cases: [name: string, decRange: Range, editRange: Range, editText: string, expectedDecRange: Range[][]][]): void {
		for (const [name, decRange, editRange, editText, expectedDecRange] of cases) {
			test(name, () => {
				runTest(decRange, editRange, editText, expectedDecRange);
			});
		}
	}

	suite('insert', () => {
		suite('collapsed dec', () => {
			registerTests([
				['before', new Range(1, 4, 1, 4), new Range(1, 3, 1, 3), 'xx', [
					[new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6)],
					[new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6)]]],
				['equal', new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), 'xx', [
					[new Range(1, 4, 1, 6), new Range(1, 6, 1, 6), new Range(1, 4, 1, 4), new Range(1, 6, 1, 6)],
					[new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6)]]],
				['after', new Range(1, 4, 1, 4), new Range(1, 5, 1, 5), 'xx', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
			]);
		});
		suite('non-collapsed dec', () => {
			registerTests([
				['before', new Range(1, 4, 1, 9), new Range(1, 3, 1, 3), 'xx', [
					[new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11)],
					[new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11)]]],
				['start', new Range(1, 4, 1, 9), new Range(1, 4, 1, 4), 'xx', [
					[new Range(1, 4, 1, 11), new Range(1, 6, 1, 11), new Range(1, 4, 1, 11), new Range(1, 6, 1, 11)],
					[new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11)]]],
				['inside', new Range(1, 4, 1, 9), new Range(1, 5, 1, 5), 'xx', [
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11)],
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11)]]],
				['end', new Range(1, 4, 1, 9), new Range(1, 9, 1, 9), 'xx', [
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 11)],
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11)]]],
				['after', new Range(1, 4, 1, 9), new Range(1, 10, 1, 10), 'xx', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)]]],
			]);
		});
	});

	suite('delete', () => {
		suite('collapsed dec', () => {
			registerTests([
				['edit.end < range.start', new Range(1, 4, 1, 4), new Range(1, 1, 1, 3), '', [
					[new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2)],
					[new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2)]]],
				['edit.end <= range.start', new Range(1, 4, 1, 4), new Range(1, 2, 1, 4), '', [
					[new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2)],
					[new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2), new Range(1, 2, 1, 2)]]],
				['edit.start < range.start && edit.end > range.end', new Range(1, 4, 1, 4), new Range(1, 3, 1, 5), '', [
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)],
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)]]],
				['edit.start >= range.end', new Range(1, 4, 1, 4), new Range(1, 4, 1, 6), '', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
				['edit.start > range.end', new Range(1, 4, 1, 4), new Range(1, 5, 1, 7), '', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
			]);
		});
		suite('non-collapsed dec', () => {
			registerTests([
				['edit.end < range.start', new Range(1, 4, 1, 9), new Range(1, 1, 1, 3), '', [
					[new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7)],
					[new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7)]]],
				['edit.end <= range.start', new Range(1, 4, 1, 9), new Range(1, 2, 1, 4), '', [
					[new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7)],
					[new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7), new Range(1, 2, 1, 7)]]],
				['edit.start < range.start && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 5), '', [
					[new Range(1, 3, 1, 7), new Range(1, 3, 1, 7), new Range(1, 3, 1, 7), new Range(1, 3, 1, 7)],
					[new Range(1, 3, 1, 7), new Range(1, 3, 1, 7), new Range(1, 3, 1, 7), new Range(1, 3, 1, 7)]]],
				['edit.start < range.start && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 9), '', [
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)],
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)]]],
				['edit.start < range.start && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 10), '', [
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)],
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)]]],
				['edit.start == range.start && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 6), '', [
					[new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7)],
					[new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7)]]],
				['edit.start == range.start && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), '', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
				['edit.start == range.start && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 10), '', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
				['edit.start > range.start && edit.start < range.end && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 7), '', [
					[new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7)],
					[new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7)]]],
				['edit.start > range.start && edit.start < range.end && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 9), '', [
					[new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5)],
					[new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5)]]],
				['edit.start > range.start && edit.start < range.end && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 10), '', [
					[new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5)],
					[new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5)]]],
				['edit.start == range.end', new Range(1, 4, 1, 9), new Range(1, 9, 1, 11), '', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)]]],
				['edit.start > range.end', new Range(1, 4, 1, 9), new Range(1, 10, 1, 11), '', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)]]],
			]);
		});
	});

	suite('replace short', () => {
		suite('collapsed dec', () => {
			registerTests([
				['edit.end < range.start', new Range(1, 4, 1, 4), new Range(1, 1, 1, 3), 'c', [
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)],
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)]]],
				['edit.end <= range.start', new Range(1, 4, 1, 4), new Range(1, 2, 1, 4), 'c', [
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)],
					[new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3), new Range(1, 3, 1, 3)]]],
				['edit.start < range.start && edit.end > range.end', new Range(1, 4, 1, 4), new Range(1, 3, 1, 5), 'c', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
				['edit.start >= range.end', new Range(1, 4, 1, 4), new Range(1, 4, 1, 6), 'c', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 5, 1, 5), new Range(1, 5, 1, 5), new Range(1, 5, 1, 5), new Range(1, 5, 1, 5)]]],
				['edit.start > range.end', new Range(1, 4, 1, 4), new Range(1, 5, 1, 7), 'c', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
			]);
		});
		suite('non-collapsed dec', () => {
			registerTests([
				['edit.end < range.start', new Range(1, 4, 1, 9), new Range(1, 1, 1, 3), 'c', [
					[new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8)],
					[new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8)]]],
				['edit.end <= range.start', new Range(1, 4, 1, 9), new Range(1, 2, 1, 4), 'c', [
					[new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8)],
					[new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8), new Range(1, 3, 1, 8)]]],
				['edit.start < range.start && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 5), 'c', [
					[new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8)],
					[new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8)]]],
				['edit.start < range.start && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 9), 'c', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
				['edit.start < range.start && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 10), 'c', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
				['edit.start == range.start && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 6), 'c', [
					[new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8)],
					[new Range(1, 5, 1, 8), new Range(1, 5, 1, 8), new Range(1, 5, 1, 8), new Range(1, 5, 1, 8)]]],
				['edit.start == range.start && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), 'c', [
					[new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5)],
					[new Range(1, 5, 1, 5), new Range(1, 5, 1, 5), new Range(1, 5, 1, 5), new Range(1, 5, 1, 5)]]],
				['edit.start == range.start && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 10), 'c', [
					[new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5), new Range(1, 4, 1, 5)],
					[new Range(1, 5, 1, 5), new Range(1, 5, 1, 5), new Range(1, 5, 1, 5), new Range(1, 5, 1, 5)]]],
				['edit.start > range.start && edit.start < range.end && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 7), 'c', [
					[new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8)],
					[new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8)]]],
				['edit.start > range.start && edit.start < range.end && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 9), 'c', [
					[new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6)],
					[new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6)]]],
				['edit.start > range.start && edit.start < range.end && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 10), 'c', [
					[new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6)],
					[new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6), new Range(1, 4, 1, 6)]]],
				['edit.start == range.end', new Range(1, 4, 1, 9), new Range(1, 9, 1, 11), 'c', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 10), new Range(1, 4, 1, 10), new Range(1, 4, 1, 10), new Range(1, 4, 1, 10)]]],
				['edit.start > range.end', new Range(1, 4, 1, 9), new Range(1, 10, 1, 11), 'c', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)]]],
			]);
		});
	});

	suite('replace long', () => {
		suite('collapsed dec', () => {
			registerTests([
				['edit.end < range.start', new Range(1, 4, 1, 4), new Range(1, 1, 1, 3), 'cccc', [
					[new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6)],
					[new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6)]]],
				['edit.end <= range.start', new Range(1, 4, 1, 4), new Range(1, 2, 1, 4), 'cccc', [
					[new Range(1, 4, 1, 6), new Range(1, 6, 1, 6), new Range(1, 4, 1, 4), new Range(1, 6, 1, 6)],
					[new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6), new Range(1, 6, 1, 6)]]],
				['edit.start < range.start && edit.end > range.end', new Range(1, 4, 1, 4), new Range(1, 3, 1, 5), 'cccc', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 7, 1, 7), new Range(1, 7, 1, 7), new Range(1, 7, 1, 7), new Range(1, 7, 1, 7)]]],
				['edit.start >= range.end', new Range(1, 4, 1, 4), new Range(1, 4, 1, 6), 'cccc', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 8, 1, 8), new Range(1, 8, 1, 8), new Range(1, 8, 1, 8), new Range(1, 8, 1, 8)]]],
				['edit.start > range.end', new Range(1, 4, 1, 4), new Range(1, 5, 1, 7), 'cccc', [
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)],
					[new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4), new Range(1, 4, 1, 4)]]],
			]);
		});
		suite('non-collapsed dec', () => {
			registerTests([
				['edit.end < range.start', new Range(1, 4, 1, 9), new Range(1, 1, 1, 3), 'cccc', [
					[new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11)],
					[new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11)]]],
				['edit.end <= range.start', new Range(1, 4, 1, 9), new Range(1, 2, 1, 4), 'cccc', [
					[new Range(1, 4, 1, 11), new Range(1, 6, 1, 11), new Range(1, 4, 1, 11), new Range(1, 6, 1, 11)],
					[new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11), new Range(1, 6, 1, 11)]]],
				['edit.start < range.start && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 5), 'cccc', [
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11)],
					[new Range(1, 7, 1, 11), new Range(1, 7, 1, 11), new Range(1, 7, 1, 11), new Range(1, 7, 1, 11)]]],
				['edit.start < range.start && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 9), 'cccc', [
					[new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7)],
					[new Range(1, 7, 1, 7), new Range(1, 7, 1, 7), new Range(1, 7, 1, 7), new Range(1, 7, 1, 7)]]],
				['edit.start < range.start && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 3, 1, 10), 'cccc', [
					[new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7), new Range(1, 4, 1, 7)],
					[new Range(1, 7, 1, 7), new Range(1, 7, 1, 7), new Range(1, 7, 1, 7), new Range(1, 7, 1, 7)]]],
				['edit.start == range.start && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 6), 'cccc', [
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11)],
					[new Range(1, 8, 1, 11), new Range(1, 8, 1, 11), new Range(1, 8, 1, 11), new Range(1, 8, 1, 11)]]],
				['edit.start == range.start && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), 'cccc', [
					[new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8)],
					[new Range(1, 8, 1, 8), new Range(1, 8, 1, 8), new Range(1, 8, 1, 8), new Range(1, 8, 1, 8)]]],
				['edit.start == range.start && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 4, 1, 10), 'cccc', [
					[new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8), new Range(1, 4, 1, 8)],
					[new Range(1, 8, 1, 8), new Range(1, 8, 1, 8), new Range(1, 8, 1, 8), new Range(1, 8, 1, 8)]]],
				['edit.start > range.start && edit.start < range.end && edit.end < range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 7), 'cccc', [
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11)],
					[new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11), new Range(1, 4, 1, 11)]]],
				['edit.start > range.start && edit.start < range.end && edit.end == range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 9), 'cccc', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)]]],
				['edit.start > range.start && edit.start < range.end && edit.end > range.end', new Range(1, 4, 1, 9), new Range(1, 5, 1, 10), 'cccc', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)]]],
				['edit.start == range.end', new Range(1, 4, 1, 9), new Range(1, 9, 1, 11), 'cccc', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 13), new Range(1, 4, 1, 13), new Range(1, 4, 1, 13), new Range(1, 4, 1, 13)]]],
				['edit.start > range.end', new Range(1, 4, 1, 9), new Range(1, 10, 1, 11), 'cccc', [
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)],
					[new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9), new Range(1, 4, 1, 9)]]],
			]);
		});
	});
});

interface ILightWeightDecoration {
	id: string;
	range: Range;
}

suite('deltaDecorations', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function decoration(id: string, startLineNumber: number, startColumn: number, endLineNumber: number, endColum: number): ILightWeightDecoration {
		return {
			id: id,
			range: new Range(startLineNumber, startColumn, endLineNumber, endColum)
		};
	}

	function toModelDeltaDecoration(dec: ILightWeightDecoration): IModelDeltaDecoration {
		return {
			range: dec.range,
			options: {
				description: 'test',
				className: dec.id
			}
		};
	}

	function strcmp(a: string, b: string): number {
		if (a === b) {
			return 0;
		}
		if (a < b) {
			return -1;
		}
		return 1;
	}

	function readModelDecorations(model: TextModel, ids: string[]): ILightWeightDecoration[] {
		return ids.map((id) => {
			return {
				range: model.getDecorationRange(id)!,
				id: model.getDecorationOptions(id)!.className!
			};
		});
	}

	function testDeltaDecorations(text: string[], decorations: ILightWeightDecoration[], newDecorations: ILightWeightDecoration[]): void {

		const model = createTextModel(text.join('\n'));

		// Add initial decorations & assert they are added
		const initialIds = model.deltaDecorations([], decorations.map(toModelDeltaDecoration));
		const actualDecorations = readModelDecorations(model, initialIds);

		assert.strictEqual(initialIds.length, decorations.length, 'returns expected cnt of ids');
		assert.strictEqual(initialIds.length, model.getAllDecorations().length, 'does not leak decorations');
		actualDecorations.sort((a, b) => strcmp(a.id, b.id));
		decorations.sort((a, b) => strcmp(a.id, b.id));
		assert.deepStrictEqual(actualDecorations, decorations);

		const newIds = model.deltaDecorations(initialIds, newDecorations.map(toModelDeltaDecoration));
		const actualNewDecorations = readModelDecorations(model, newIds);

		assert.strictEqual(newIds.length, newDecorations.length, 'returns expected cnt of ids');
		assert.strictEqual(newIds.length, model.getAllDecorations().length, 'does not leak decorations');
		actualNewDecorations.sort((a, b) => strcmp(a.id, b.id));
		newDecorations.sort((a, b) => strcmp(a.id, b.id));
		assert.deepStrictEqual(actualDecorations, decorations);

		model.dispose();
	}

	function range(startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number): Range {
		return new Range(startLineNumber, startColumn, endLineNumber, endColumn);
	}

	test('result respects input', () => {
		const model = createTextModel([
			'Hello world,',
			'How are you?'
		].join('\n'));

		const ids = model.deltaDecorations([], [
			toModelDeltaDecoration(decoration('a', 1, 1, 1, 12)),
			toModelDeltaDecoration(decoration('b', 2, 1, 2, 13))
		]);

		assert.deepStrictEqual(model.getDecorationRange(ids[0]), range(1, 1, 1, 12));
		assert.deepStrictEqual(model.getDecorationRange(ids[1]), range(2, 1, 2, 13));

		model.dispose();
	});

	test('deltaDecorations 1', () => {
		testDeltaDecorations(
			[
				'This is a text',
				'That has multiple lines',
				'And is very friendly',
				'Towards testing'
			],
			[
				decoration('a', 1, 1, 1, 2),
				decoration('b', 1, 1, 1, 15),
				decoration('c', 1, 1, 2, 1),
				decoration('d', 1, 1, 2, 24),
				decoration('e', 2, 1, 2, 24),
				decoration('f', 2, 1, 4, 16)
			],
			[
				decoration('x', 1, 1, 1, 2),
				decoration('b', 1, 1, 1, 15),
				decoration('c', 1, 1, 2, 1),
				decoration('d', 1, 1, 2, 24),
				decoration('e', 2, 1, 2, 21),
				decoration('f', 2, 17, 4, 16)
			]
		);
	});

	test('deltaDecorations 2', () => {
		testDeltaDecorations(
			[
				'This is a text',
				'That has multiple lines',
				'And is very friendly',
				'Towards testing'
			],
			[
				decoration('a', 1, 1, 1, 2),
				decoration('b', 1, 2, 1, 3),
				decoration('c', 1, 3, 1, 4),
				decoration('d', 1, 4, 1, 5),
				decoration('e', 1, 5, 1, 6)
			],
			[
				decoration('a', 1, 2, 1, 3),
				decoration('b', 1, 3, 1, 4),
				decoration('c', 1, 4, 1, 5),
				decoration('d', 1, 5, 1, 6)
			]
		);
	});

	test('deltaDecorations 3', () => {
		testDeltaDecorations(
			[
				'This is a text',
				'That has multiple lines',
				'And is very friendly',
				'Towards testing'
			],
			[
				decoration('a', 1, 1, 1, 2),
				decoration('b', 1, 2, 1, 3),
				decoration('c', 1, 3, 1, 4),
				decoration('d', 1, 4, 1, 5),
				decoration('e', 1, 5, 1, 6)
			],
			[]
		);
	});

	test('issue #4317: editor.setDecorations doesn\'t update the hover message', () => {

		const model = createTextModel('Hello world!');

		let ids = model.deltaDecorations([], [{
			range: {
				startLineNumber: 1,
				startColumn: 1,
				endLineNumber: 100,
				endColumn: 1
			},
			options: {
				description: 'test',
				hoverMessage: { value: 'hello1' }
			}
		}]);

		ids = model.deltaDecorations(ids, [{
			range: {
				startLineNumber: 1,
				startColumn: 1,
				endLineNumber: 100,
				endColumn: 1
			},
			options: {
				description: 'test',
				hoverMessage: { value: 'hello2' }
			}
		}]);

		const actualDecoration = model.getDecorationOptions(ids[0]);

		assert.deepStrictEqual(actualDecoration!.hoverMessage, { value: 'hello2' });

		model.dispose();
	});

	test('hover copy content survives decoration updates and can be cleared', () => {
		const model = store.add(createTextModel('Hello world!'));
		const options = { description: 'test', hoverMessage: { value: 'Follow link' } };
		const [id] = model.deltaDecorations([], [{
			range: new Range(1, 1, 1, 5),
			options: { ...options, hoverMessageCopyContent: 'https://example.com' }
		}]);
		const copyContents = [model.getDecorationOptions(id)?.hoverMessageCopyContent];

		model.changeDecorations(accessor => {
			accessor.changeDecorationOptions(id, { ...options, hoverMessageCopyContent: '' });
		});
		copyContents.push(model.getDecorationOptions(id)?.hoverMessageCopyContent);

		model.changeDecorations(accessor => {
			accessor.changeDecorationOptions(id, options);
		});
		copyContents.push(model.getDecorationOptions(id)?.hoverMessageCopyContent);

		assert.deepStrictEqual(copyContents, ['https://example.com', '', undefined]);
	});

	test('model doesn\'t get confused with individual tracked ranges', () => {
		const model = createTextModel([
			'Hello world,',
			'How are you?'
		].join('\n'));

		const trackedRangeId = model.changeDecorations((changeAcessor) => {
			return changeAcessor.addDecoration(
				{
					startLineNumber: 1,
					startColumn: 1,
					endLineNumber: 1,
					endColumn: 1
				},
				{
					description: 'test',
					stickiness: TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges
				}
			);
		});
		model.changeDecorations((changeAccessor) => {
			changeAccessor.removeDecoration(trackedRangeId!);
		});

		let ids = model.deltaDecorations([], [
			toModelDeltaDecoration(decoration('a', 1, 1, 1, 12)),
			toModelDeltaDecoration(decoration('b', 2, 1, 2, 13))
		]);

		assert.deepStrictEqual(model.getDecorationRange(ids[0]), range(1, 1, 1, 12));
		assert.deepStrictEqual(model.getDecorationRange(ids[1]), range(2, 1, 2, 13));

		ids = model.deltaDecorations(ids, [
			toModelDeltaDecoration(decoration('a', 1, 1, 1, 12)),
			toModelDeltaDecoration(decoration('b', 2, 1, 2, 13))
		]);

		assert.deepStrictEqual(model.getDecorationRange(ids[0]), range(1, 1, 1, 12));
		assert.deepStrictEqual(model.getDecorationRange(ids[1]), range(2, 1, 2, 13));

		model.dispose();
	});

	test('issue #16922: Clicking on link doesn\'t seem to do anything', () => {
		const model = createTextModel([
			'Hello world,',
			'How are you?',
			'Fine.',
			'Good.',
		].join('\n'));

		model.deltaDecorations([], [
			{ range: new Range(1, 1, 1, 1), options: { description: 'test', className: '1' } },
			{ range: new Range(1, 13, 1, 13), options: { description: 'test', className: '2' } },
			{ range: new Range(2, 1, 2, 1), options: { description: 'test', className: '3' } },
			{ range: new Range(2, 1, 2, 4), options: { description: 'test', className: '4' } },
			{ range: new Range(2, 8, 2, 13), options: { description: 'test', className: '5' } },
			{ range: new Range(3, 1, 4, 6), options: { description: 'test', className: '6' } },
			{ range: new Range(1, 1, 3, 6), options: { description: 'test', className: 'x1' } },
			{ range: new Range(2, 5, 2, 8), options: { description: 'test', className: 'x2' } },
			{ range: new Range(1, 1, 2, 8), options: { description: 'test', className: 'x3' } },
			{ range: new Range(2, 5, 3, 1), options: { description: 'test', className: 'x4' } },
		]);

		const inRange = model.getDecorationsInRange(new Range(2, 6, 2, 6));

		const inRangeClassNames = inRange.map(d => d.options.className);
		inRangeClassNames.sort();
		assert.deepStrictEqual(inRangeClassNames, ['x1', 'x2', 'x3', 'x4']);

		model.dispose();
	});

	test('issue #41492: URL highlighting persists after pasting over url', () => {

		const model = createTextModel([
			'My First Line'
		].join('\n'));

		const id = model.deltaDecorations([], [{ range: new Range(1, 2, 1, 14), options: { description: 'test', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, collapseOnReplaceEdit: true } }])[0];
		model.applyEdits([{
			range: new Range(1, 1, 1, 14),
			text: 'Some new text that is longer than the previous one',
			forceMoveMarkers: false
		}]);
		const actual = model.getDecorationRange(id);
		assert.deepStrictEqual(actual, new Range(1, 1, 1, 1));

		model.dispose();
	});
});

suite('Margin decorations', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const plain: IModelDecorationOptions = { description: 'plain', className: 'plain' };
	const margin: IModelDecorationOptions = { description: 'margin', glyphMarginClassName: 'margin' };
	const marginInOverviewRuler: IModelDecorationOptions = { ...margin, overviewRuler: { color: 'red', position: 1 } };
	const marginWithInjectedText: IModelDecorationOptions = { ...margin, showIfCollapsed: true, after: { content: 'injected' } };

	function createModelWithLines(lineCount: number): TextModel {
		return createTextModel(new Array(lineCount).fill('0123456789').join('\n'));
	}

	function getMarginRanges(model: TextModel, ownerId?: number): string[] {
		// Read the margin decorations first, because reading all decorations brings all nodes up to date
		const actual = model.getAllMarginDecorations(ownerId).map(d => `${d.id} ${d.range}`).sort();
		const expected = model.getAllDecorations(ownerId).filter(d => d.options.glyphMarginClassName).map(d => `${d.id} ${d.range}`).sort();
		assert.deepStrictEqual(actual, expected);
		return model.getAllMarginDecorations(ownerId).map(d => d.range.toString()).sort();
	}

	/**
	 * Counts the nodes for which `callback` computes the offsets.
	 */
	function countVisitedNodes(callback: () => void): number {
		const original = IntervalNode.prototype.setCachedOffsets;
		let count = 0;
		IntervalNode.prototype.setCachedOffsets = function (...args) {
			count++;
			return original.apply(this, args);
		};
		try {
			callback();
		} finally {
			IntervalNode.prototype.setCachedOffsets = original;
		}
		return count;
	}

	test('issue #350741: finding margin decorations does not visit other decorations', () => {
		const model = createModelWithLines(1000);
		const decorations: IModelDeltaDecoration[] = [];
		for (let lineNumber = 1; lineNumber <= 1000; lineNumber++) {
			decorations.push({ range: new Range(lineNumber, 1, lineNumber, 3), options: plain });
			decorations.push({ range: new Range(lineNumber, 4, lineNumber, 6), options: { ...plain, overviewRuler: { color: 'red', position: 1 } } });
			decorations.push({ range: new Range(lineNumber, 7, lineNumber, 9), options: { ...plain, after: { content: 'injected' } } });
		}
		model.deltaDecorations([], decorations);

		model.applyEdits([EditOperation.insert(new Position(1, 1), 'a\n')]);
		assert.strictEqual(countVisitedNodes(() => assert.strictEqual(model.getAllMarginDecorations().length, 0)), 0);

		model.deltaDecorations([], [margin, marginInOverviewRuler, marginWithInjectedText].map((options, i) => ({ range: new Range(500 + i, 1, 500 + i, 2), options })));
		model.applyEdits([EditOperation.insert(new Position(1, 1), 'b\n')]);
		assert.strictEqual(countVisitedNodes(() => assert.strictEqual(model.getAllMarginDecorations().length, 3)), 3);
		assert.deepStrictEqual(getMarginRanges(model), ['[501,1 -> 501,2]', '[502,1 -> 502,2]', '[503,1 -> 503,2]']);

		model.dispose();
	});

	for (const [name, options] of [['regular', margin], ['overview ruler', marginInOverviewRuler], ['injected text', marginWithInjectedText]] as const) {
		test(`${name} margin decorations are moved, collapsed and deleted`, () => {
			const model = createModelWithLines(10);
			const ids = model.deltaDecorations([], [
				{ range: new Range(2, 1, 2, 5), options },
				{ range: new Range(3, 1, 3, 5), options: plain },
				{ range: new Range(5, 2, 6, 5), options },
			]);
			assert.deepStrictEqual(getMarginRanges(model), ['[2,1 -> 2,5]', '[5,2 -> 6,5]']);

			model.applyEdits([EditOperation.insert(new Position(1, 1), 'a\nb')]);
			assert.deepStrictEqual(getMarginRanges(model), ['[3,1 -> 3,5]', '[6,2 -> 7,5]']);

			model.applyEdits([EditOperation.delete(new Range(6, 1, 8, 1))]);
			assert.deepStrictEqual(getMarginRanges(model), ['[3,1 -> 3,5]', '[6,1 -> 6,1]']);

			model.setEOL(EndOfLineSequence.CRLF);
			model.applyEdits([EditOperation.insert(new Position(1, 1), 'c\n')]);
			assert.deepStrictEqual(getMarginRanges(model), ['[4,1 -> 4,5]', '[7,1 -> 7,1]']);

			model.deltaDecorations([ids[0]], []);
			assert.deepStrictEqual(getMarginRanges(model), ['[7,1 -> 7,1]']);

			model.setValue('');
			assert.deepStrictEqual(getMarginRanges(model), []);

			model.dispose();
		});
	}

	test('margin decorations follow option changes', () => {
		const model = createModelWithLines(3);
		const allOptions = [plain, margin, marginInOverviewRuler, marginWithInjectedText];
		const id = model.deltaDecorations([], [{ range: new Range(2, 1, 2, 5), options: plain }])[0];
		for (const from of allOptions) {
			for (const to of allOptions) {
				for (const options of [from, to]) {
					model.changeDecorations(accessor => accessor.changeDecorationOptions(id, options));
					assert.deepStrictEqual(getMarginRanges(model), options === plain ? [] : ['[2,1 -> 2,5]']);
				}
			}
		}
		model.dispose();
	});

	test('margin decorations of multiple owners', () => {
		const model = createModelWithLines(3);
		model.deltaDecorations([], [{ range: new Range(1, 1, 1, 2), options: margin }], 0);
		model.deltaDecorations([], [{ range: new Range(2, 1, 2, 2), options: margin }], 1);
		model.deltaDecorations([], [{ range: new Range(3, 1, 3, 2), options: marginInOverviewRuler }], 2);

		assert.deepStrictEqual(getMarginRanges(model), ['[1,1 -> 1,2]', '[2,1 -> 2,2]', '[3,1 -> 3,2]']);
		assert.deepStrictEqual(getMarginRanges(model, 1), ['[1,1 -> 1,2]', '[2,1 -> 2,2]']);
		assert.deepStrictEqual(getMarginRanges(model, 2), ['[1,1 -> 1,2]', '[3,1 -> 3,2]']);

		model.removeAllDecorationsWithOwnerId(1);
		assert.deepStrictEqual(getMarginRanges(model), ['[1,1 -> 1,2]', '[3,1 -> 3,2]']);

		model.dispose();
	});
});
