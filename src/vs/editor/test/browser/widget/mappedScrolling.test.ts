/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { EditorMapping, projectScrollTop } from '../../../browser/widget/diffEditor/utils/mappedScrolling.js';
import { LineRange } from '../../../common/core/ranges/lineRange.js';

suite('Mapped editor scrolling', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function pane(lineCount: number, boundary = (line: number) => (line - 1) * 20, height = 400) {
		return { lineCount, boundary, height, maxScrollTop: Math.max(0, boundary(lineCount + 1) - height) };
	}

	const short = pane(100);
	const long = pane(200);
	const insertion = [{ original: new LineRange(51, 51), modified: new LineRange(51, 151) }];

	test('holds the shorter side throughout a tall insertion and resumes at the matching unchanged line', () => {
		for (const top of [800, 900, 1500, 1900, 2700, 2800]) {
			assert.strictEqual(projectScrollTop(long, short, insertion, true, top), 800);
		}
		assert.strictEqual(projectScrollTop(long, short, insertion, true, 3000), 1000);
		assert.strictEqual(projectScrollTop(short, long, insertion, false, 1000), 3000);
	});

	test('spreads a very tall insertion over the visible approach and departure', () => {
		const project = (top: number) => projectScrollTop(short, long, insertion, false, top);
		assert.strictEqual(project(600), 600);
		assert.strictEqual(project(1000), 3000);
		for (let top = 610; top <= 1000; top += 10) {
			const delta = project(top) - project(top - 10);
			assert.ok(delta >= 0 && delta < 90);
		}
	});

	test('taking over from the shorter side starts at the actual scroll pair', () => {
		const project = (top: number) => projectScrollTop(short, long, insertion, false, top, { source: 800, target: 1800 });
		assert.strictEqual(project(800), 1800);
		assert.ok(project(799) < 1800 && project(799) > 1780);
		assert.ok(project(801) > 1800 && project(801) < 1820);
		assert.strictEqual(project(600), 600);
		assert.strictEqual(project(1000), 3000);
	});

	test('a replacement interpolates through both changed ranges', () => {
		const changes = [{ original: new LineRange(21, 41), modified: new LineRange(21, 141) }];
		assert.strictEqual(projectScrollTop(short, long, changes, false, 400), 1400);
		assert.strictEqual(projectScrollTop(long, short, changes, true, 1400), 400);
	});

	test('unchanged content uses real wrapped heights, view zones and unequal viewports', () => {
		const wrapped = pane(100, n => (n - 1) * 24 + (n > 20 ? 66 : 0), 300);
		assert.strictEqual(projectScrollTop(short, wrapped, [], false, 800), 1116);
		const folded = pane(100, n => (n - 1 - Math.max(0, Math.min(20, n - 10))) * 20);
		assert.strictEqual(projectScrollTop(short, folded, [], false, 800), 400);
		assert.strictEqual(projectScrollTop(folded, short, [], false, 400), 800);
	});

	test('monotone in both directions at file edges and across mixed insertions and deletions', () => {
		const changes: EditorMapping[] = [
			{ original: new LineRange(1, 1), modified: new LineRange(1, 77) },
			{ original: new LineRange(25, 40), modified: new LineRange(101, 101) },
			{ original: new LineRange(101, 101), modified: new LineRange(162, 201) },
		];
		for (const reverse of [false, true]) {
			const source = reverse ? long : short;
			const target = reverse ? short : long;
			let last = 0;
			for (let i = 0; i <= source.maxScrollTop; i++) {
				const value = projectScrollTop(source, target, changes, reverse, i);
				assert.ok(value >= last && value <= target.maxScrollTop);
				last = value;
			}
			assert.strictEqual(last, target.maxScrollTop);
		}
		assert.strictEqual(projectScrollTop(short, pane(2), [], false, 800), 0);
	});

	test('a large unchanged gap does not scan the entire document', () => {
		let queries = 0;
		const huge = pane(1_000_000, line => { queries++; return (line - 1) * 20; });
		assert.strictEqual(projectScrollTop(huge, huge, [], false, 9_000_000), 9_000_000);
		assert.ok(queries < 100);
	});
});
