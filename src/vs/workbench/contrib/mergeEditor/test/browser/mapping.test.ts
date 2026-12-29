/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { TextLength } from '../../../../../editor/common/core/text/textLength.js';
import { MergeEditorLineRange } from '../../browser/model/lineRange.js';
import { DocumentRangeMap, LineRangeMapping, RangeMapping } from '../../browser/model/mapping.js';
import { computeMergeUnchangedRegions } from '../../browser/view/mergeEditorUnchangedRegions.js';

suite('merge editor mapping', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('unchanged regions', () => {
		function mapping(start: number, length: number, outputStart: number, outputLength: number): LineRangeMapping {
			return new LineRangeMapping(MergeEditorLineRange.fromLength(start, length), MergeEditorLineRange.fromLength(outputStart, outputLength));
		}

		test('projects common gaps around overlapping changes, boundary insertions and result-only edits', () => {
			const regions = computeMergeUnchangedRegions(42,
				[mapping(1, 0, 1, 2), mapping(14, 3, 16, 0)],
				[mapping(9, 3, 9, 6), mapping(43, 0, 46, 2)],
				[mapping(10, 3, 10, 1), mapping(25, 1, 23, 2)], 2, 3);
			assert.deepStrictEqual(regions.map(({ region, input1, input2 }) =>
				[region.originalLineNumber, input1, input2, region.modifiedLineNumber, region.lineCount]), [
				[3, 5, 3, 3, 4],
				[19, 18, 22, 17, 4],
				[28, 27, 31, 27, 13],
			]);
		});

		test('preserves revealed lines when accepting earlier changes or typing inside a gap', () => {
			const left = [mapping(9, 1, 9, 4)];
			const right = [mapping(45, 1, 45, 1)];
			const initial = computeMergeUnchangedRegions(55, left, right, [], 2, 3);
			assert.deepStrictEqual(initial.map(r => r.region.lineCount), [6, 31, 8]);
			initial[1].region.setState(3, 2, undefined);
			const accepted = computeMergeUnchangedRegions(55, left, right, left, 2, 3, initial);
			assert.strictEqual(accepted[0], initial[0]);
			assert.strictEqual(accepted[1].region.getHiddenModifiedRange(undefined).toString(), '[18,44)');
			accepted[1].region.showAll(undefined);
			const edited = computeMergeUnchangedRegions(55, left, right, [...left, mapping(27, 1, 30, 1)], 2, 3, accepted);
			assert.deepStrictEqual(edited.map(r => r.region.getHiddenModifiedRange(undefined).length), [6, 0, 0, 8]);
		});

		test('keeps identical files and short gaps visible', () => {
			assert.deepStrictEqual(computeMergeUnchangedRegions(40, [], [], [], 3, 3), []);
			assert.deepStrictEqual(computeMergeUnchangedRegions(20, [mapping(6, 1, 6, 1)], [], [mapping(15, 1, 15, 1)], 3, 3), []);
		});
	});

	suite('DocumentRangeMap', () => {
		const documentMap = createDocumentRangeMap([
			'1:3',
			['0:2', '0:3'],
			'1:1',
			['1:2', '3:3'],
			'0:2',
			['0:2', '0:3'],
		]);

		test('map', () => assert.deepStrictEqual(documentMap.rangeMappings.map(m => m.toString()), [
			'[2:4, 2:6) -> [2:4, 2:7)',
			'[3:2, 4:3) -> [3:2, 6:4)',
			'[4:5, 4:7) -> [6:6, 6:9)'
		]));

		function f(this: Mocha.Context) {
			return documentMap.project(parsePos(this.test!.title)).toString();
		}

		test('1:1', function () { assert.deepStrictEqual(f.apply(this), '[1:1, 1:1) -> [1:1, 1:1)'); });
		test('2:3', function () { assert.deepStrictEqual(f.apply(this), '[2:3, 2:3) -> [2:3, 2:3)'); });
		test('2:4', function () { assert.deepStrictEqual(f.apply(this), '[2:4, 2:6) -> [2:4, 2:7)'); });
		test('2:5', function () { assert.deepStrictEqual(f.apply(this), '[2:4, 2:6) -> [2:4, 2:7)'); });
		test('2:6', function () { assert.deepStrictEqual(f.apply(this), '[2:6, 2:6) -> [2:7, 2:7)'); });
		test('2:7', function () { assert.deepStrictEqual(f.apply(this), '[2:7, 2:7) -> [2:8, 2:8)'); });
		test('3:1', function () { assert.deepStrictEqual(f.apply(this), '[3:1, 3:1) -> [3:1, 3:1)'); });
		test('3:2', function () { assert.deepStrictEqual(f.apply(this), '[3:2, 4:3) -> [3:2, 6:4)'); });
		test('4:2', function () { assert.deepStrictEqual(f.apply(this), '[3:2, 4:3) -> [3:2, 6:4)'); });
		test('4:3', function () { assert.deepStrictEqual(f.apply(this), '[4:3, 4:3) -> [6:4, 6:4)'); });
		test('4:4', function () { assert.deepStrictEqual(f.apply(this), '[4:4, 4:4) -> [6:5, 6:5)'); });
		test('4:5', function () { assert.deepStrictEqual(f.apply(this), '[4:5, 4:7) -> [6:6, 6:9)'); });
	});
});

function parsePos(str: string): Position {
	const [lineCount, columnCount] = str.split(':');
	return new Position(parseInt(lineCount, 10), parseInt(columnCount, 10));
}

function parseLengthObj(str: string): TextLength {
	const [lineCount, columnCount] = str.split(':');
	return new TextLength(parseInt(lineCount, 10), parseInt(columnCount, 10));
}

function toPosition(length: TextLength): Position {
	return new Position(length.lineCount + 1, length.columnCount + 1);
}

function createDocumentRangeMap(items: ([string, string] | string)[]) {
	const mappings: RangeMapping[] = [];
	let lastLen1 = new TextLength(0, 0);
	let lastLen2 = new TextLength(0, 0);
	for (const item of items) {
		if (typeof item === 'string') {
			const len = parseLengthObj(item);
			lastLen1 = lastLen1.add(len);
			lastLen2 = lastLen2.add(len);
		} else {
			const len1 = parseLengthObj(item[0]);
			const len2 = parseLengthObj(item[1]);
			mappings.push(new RangeMapping(
				Range.fromPositions(toPosition(lastLen1), toPosition(lastLen1.add(len1))),
				Range.fromPositions(toPosition(lastLen2), toPosition(lastLen2.add(len2))),
			));
			lastLen1 = lastLen1.add(len1);
			lastLen2 = lastLen2.add(len2);
		}
	}

	return new DocumentRangeMap(mappings, lastLen1.lineCount);
}
