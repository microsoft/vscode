/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IArcTextReplacement } from '../../../../base/common/editArcTracker.js';
import { computeDetailedDiff, computeDiffCounts, computeDiffHunks, computeWasmDiffCounts } from '../../node/diffWorkerMain.js';
import { FileAccess, nodeModulesPath } from '../../../../base/common/network.js';

suite('Agent Host Diff Worker', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('raw WASM preserves short matches and the git line counts', async () => {
		const url = FileAccess.asFileUri(`${nodeModulesPath}/@vscode/diff/dist/index.js`).toString(true);
		const result = await computeWasmDiffCounts('a a😀a\r\n', 'b b😀b\r\n', 5000, url);
		assert.deepStrictEqual(result, {
			added: 1, removed: 1, usedWasm: true, hitTimeout: false,
			changes: [0, 2, 5].map(startOffset => ({ startOffset, endOffsetExclusive: startOffset + 1, newText: 'b' })),
		});
	});

	test('a failed package import retains precise attribution and does not poison subsequent requests', async () => {
		const url = FileAccess.asFileUri(`${nodeModulesPath}/@vscode/diff/dist/index.js`).toString(true);
		const fallback = await computeWasmDiffCounts('a a a a', 'b b b b', 5000, `${url}.missing`);
		const retry = await computeWasmDiffCounts('a a a a', 'b b b b', 5000, url);
		assert.deepStrictEqual({ fallback, retryUsedWasm: retry.usedWasm }, {
			fallback: {
				added: 1, removed: 1, usedWasm: false, hitTimeout: false,
				changes: [0, 2, 4, 6].map(startOffset => ({ startOffset, endOffsetExclusive: startOffset + 1, newText: 'b' })),
			},
			retryUsedWasm: true,
		});
	});

	test('returns line counts and character edits', () => {
		const result = computeDiffCounts('alpha\nbeta\ngamma', 'alpha\nBETA\ngamma\nomega', 5_000);

		assert.deepStrictEqual({
			added: result.added,
			removed: result.removed,
			applied: applyChanges('alpha\nbeta\ngamma', result.changes),
			changeCount: result.changes.length,
		}, {
			// `gamma` gains a line break, so it changes too.
			added: 3,
			removed: 2,
			applied: 'alpha\nBETA\ngamma\nomega',
			changeCount: 2,
		});
	});

	test('line counts are those of git diff --numstat', () => {
		const cases: [original: string, modified: string, added: number, removed: number][] = [
			// An empty text has no lines, and a final line break ends the last line of the other.
			['', 'one line\n', 1, 0],
			['', 'one line', 1, 0],
			['one line\n', '', 0, 1],
			// A line that gains or loses a final line break changes.
			['first\nlast', 'first\nlast\n', 1, 1],
			['first\nlast\n', 'first\nlast', 1, 1],
			['first\n', 'first\nlast', 1, 0],
			// A short line that matches between changed lines is unchanged.
			['one\ntwo\nthree\nfour\nfive\nsix\n}\nseven\neight\n', 'ONE\nTWO\nTHREE\nFOUR\nFIVE\nSIX\n}\nSEVEN\neight\n', 7, 7],
			// A CRLF line break counts as a LF one, as git counts it with core.autocrlf or text=auto.
			['first\r\nsecond\r\n', 'first\nsecond\nthird\n', 1, 0],
		];

		assert.deepStrictEqual(
			cases.map(([original, modified]) => {
				const result = computeDiffCounts(original, modified, 5000);
				return [original, modified, result.added, result.removed];
			}),
			cases,
		);
	});

	test('line counts of a created or deleted file are exact without searching for a diff', () => {
		const text = Array.from({ length: 20000 }, (_, index) => `line ${index}\n`).join('');

		assert.deepStrictEqual(
			[['', text], [text, '']].map(([original, modified]) => {
				const result = computeDiffCounts(original, modified, 1);
				return [result.added, result.removed, result.hitTimeout];
			}),
			[[20000, 0, false], [0, 20000, false]],
		);
	});

	test('line counts are those of a minimal line diff', () => {
		let seed = 7;
		const random = (max: number) => (seed = seed * 16807 % 2147483647) % max;
		// Few distinct lines, so that lines match in many ways.
		const randomText = () => Array.from({ length: random(12) }, () => 'abc'[random(3)] + '\n').join('') + (random(2) ? 'c' : '');
		const getLines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
		const getCommonLineCount = (original: string[], modified: string[]) => {
			let previous = new Array<number>(modified.length + 1).fill(0);
			for (const line of original) {
				const current = [0];
				for (let index = 0; index < modified.length; index++) {
					current.push(line === modified[index] ? previous[index] + 1 : Math.max(previous[index + 1], current[index]));
				}
				previous = current;
			}
			return previous[modified.length];
		};
		const cases = Array.from({ length: 300 }, () => [randomText(), randomText()]);

		assert.deepStrictEqual(
			cases.map(([original, modified]) => {
				const result = computeDiffCounts(original, modified, 5000);
				return [original, modified, result.added, result.removed];
			}),
			cases.map(([original, modified]) => {
				const originalLines = getLines(original);
				const modifiedLines = getLines(modified);
				const common = getCommonLineCount(originalLines, modifiedLines);
				return [original, modified, modifiedLines.length - common, originalLines.length - common];
			}),
		);
	});

	test('preserves short character matches without changing line counts', () => {
		const before = 'a a a a';
		const after = 'b b b b';
		const result = computeDiffCounts(before, after, 5_000);
		assert.deepStrictEqual({
			...result,
			applied: applyChanges(before, result.changes),
		}, {
			added: 1,
			removed: 1,
			changes: [0, 2, 4, 6].map(offset => ({ startOffset: offset, endOffsetExclusive: offset + 1, newText: 'b' })),
			hitTimeout: false,
			applied: after,
		});
	});

	test('does not sacrifice short matches for a longer consecutive display match', () => {
		const before = 'abcdXYZ';
		const after = 'XYZ a b c d';
		const result = computeDiffCounts(before, after, 5000);
		assert.deepStrictEqual({
			added: result.added,
			removed: result.removed,
			inserted: result.changes.reduce((sum, change) => sum + change.newText.length, 0),
			applied: applyChanges(before, result.changes),
			hitTimeout: result.hitTimeout,
		}, { added: 1, removed: 1, inserted: 7, applied: after, hitTimeout: false });
	});

	test('detailed diff preserves line endings and whitespace changes', () => {
		const original = 'first  \r\nsecond\r\n';
		const modified = 'first \r\nsecond changed\r\n';
		const result = computeDetailedDiff(original, modified, 5000);

		assert.deepStrictEqual({
			content: applyReplacements(original, result.replacements),
			added: result.added,
			removed: result.removed,
			hitTimeout: result.hitTimeout,
		}, {
			content: modified,
			added: 2,
			removed: 2,
			hitTimeout: false,
		});
	});

	test('detailed diff reconstructs line-ending-only changes', () => {
		const original = 'first\r\nsecond\r\n';
		const modified = 'first\nsecond\n';
		const result = computeDetailedDiff(original, modified, 5000);

		assert.deepStrictEqual({
			content: applyReplacements(original, result.replacements),
			hitTimeout: result.hitTimeout,
		}, {
			content: modified,
			hitTimeout: false,
		});
	});

	test('detailed diff reconstructs mixed content and line-ending changes', () => {
		const original = 'first\r\nsecond\r\nthird\r\n';
		const modified = 'first\nchanged\nthird\n';
		const result = computeDetailedDiff(original, modified, 5000);

		assert.deepStrictEqual({
			content: applyReplacements(original, result.replacements),
			hitTimeout: result.hitTimeout,
		}, {
			content: modified,
			hitTimeout: false,
		});
	});

	test('line counts include whitespace-only changes, as git counts them', () => {
		assert.deepStrictEqual(computeDiffCounts('first  \n', 'first \n', 5000), {
			added: 1,
			removed: 1,
			changes: [{ startOffset: 6, endOffsetExclusive: 7, newText: '' }],
			hitTimeout: false,
		});
	});

	test('line counts include reindented lines, as git counts them', () => {
		const original = 'run();\nstop();\n';
		const modified = 'if (ready) {\n\trun();\n\tstop();\n}\n';
		const result = computeDiffCounts(original, modified, 5000);
		assert.deepStrictEqual({
			added: result.added,
			removed: result.removed,
			applied: applyChanges(original, result.changes),
		}, {
			added: 4,
			removed: 2,
			applied: modified,
		});
	});

	test('line counts give an empty text no lines and end the last line of the other text at its final line break', () => {
		const cases: [original: string, modified: string, added: number, removed: number][] = [
			['', 'one line\n', 1, 0],
			['', 'one line', 1, 0],
			['', 'first\r\nsecond\r\n', 2, 0],
			['', '\n', 1, 0],
			['one line\n', '', 0, 1],
			['one line', '', 0, 1],
			// Texts that both have content keep their line diff.
			['one line\n', 'one line\nsecond line\n', 1, 0],
			['first\nsecond\n', 'first\nchanged\n', 1, 1],
		];

		assert.deepStrictEqual(
			cases.map(([original, modified]) => {
				const result = computeDiffCounts(original, modified, 5000);
				return [original, modified, result.added, result.removed, applyChanges(original, result.changes)];
			}),
			cases.map(([original, modified, added, removed]) => [original, modified, added, removed, modified]),
		);
	});

	for (const eol of ['\n', '\r\n']) {
		test(`character edits preserve separated indentation changes with ${JSON.stringify(eol)}`, () => {
			const original = ['const first = 1;', '// unchanged \u{1f600}', 'const last = 2;'].join(eol);
			const modified = ['\tconst first = 1;', '// unchanged \u{1f600}', '\tconst last = 2;'].join(eol);
			const result = computeDiffCounts(original, modified, 5000);
			assert.deepStrictEqual({
				added: result.added,
				removed: result.removed,
				changes: result.changes,
				applied: applyChanges(original, result.changes),
			}, {
				added: 2,
				removed: 2,
				changes: [
					{ startOffset: 0, endOffsetExclusive: 0, newText: '\t' },
					{ startOffset: original.indexOf('const last'), endOffsetExclusive: original.indexOf('const last'), newText: '\t' },
				],
				applied: modified,
			});
		});

		test(`character edits include whitespace-only hunks alongside content changes with ${JSON.stringify(eol)}`, () => {
			const original = ['const first = 1;', '// unchanged', 'const last = 2;'].join(eol);
			const modified = ['\tconst first = 1;', '// unchanged', 'const last = 3;'].join(eol);
			const result = computeDiffCounts(original, modified, 5000);
			assert.deepStrictEqual({
				added: result.added,
				removed: result.removed,
				changes: result.changes,
				applied: applyChanges(original, result.changes),
			}, {
				added: 2,
				removed: 2,
				changes: [
					{ startOffset: 0, endOffsetExclusive: 0, newText: '\t' },
					{ startOffset: original.indexOf('2'), endOffsetExclusive: original.indexOf('2') + 1, newText: '3' },
				],
				applied: modified,
			});
		});
	}

	test('hunks are the changed line ranges, each of which can be applied or undone on its own', () => {
		const original = 'one\ntwo\nthree\nfour\nfive\nsix\n';
		const modified = 'one\nTWO\nthree\nfour\nsix\nseven\n';
		const { hunks, hitTimeout } = computeDiffHunks(original, modified, 5000);

		assert.deepStrictEqual({
			lines: hunks.map(hunk => [hunk.originalStartLineNumber, hunk.originalEndLineNumberExclusive, hunk.modifiedStartLineNumber, hunk.modifiedEndLineNumberExclusive]),
			eachApplied: hunks.map(hunk => applyReplacements(original, hunk.replacements)),
			eachUndone: hunks.map(hunk => applyReplacements(modified, hunk.reverseReplacements)),
			allApplied: applyReplacements(original, hunks.flatMap(hunk => hunk.replacements)),
			hitTimeout,
		}, {
			lines: [[2, 3, 2, 3], [5, 6, 5, 5], [7, 7, 6, 7]],
			eachApplied: [
				'one\nTWO\nthree\nfour\nfive\nsix\n',
				'one\ntwo\nthree\nfour\nsix\n',
				'one\ntwo\nthree\nfour\nfive\nsix\nseven\n',
			],
			eachUndone: [
				'one\ntwo\nthree\nfour\nsix\nseven\n',
				'one\nTWO\nthree\nfour\nfive\nsix\nseven\n',
				'one\nTWO\nthree\nfour\nsix\n',
			],
			allApplied: modified,
			hitTimeout: false,
		});
	});

	test('changes to line endings belong to no hunk, so separated content changes stay separate hunks', () => {
		const original = 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n';
		const modified = 'one\nTWO\nthree\nfour\nFIVE\n';
		const { hunks } = computeDiffHunks(original, modified, 5000);

		assert.deepStrictEqual({
			lineEndingsOnly: computeDiffHunks('first\r\nsecond\r\n', 'first\nsecond\n', 5000).hunks,
			lines: hunks.map(hunk => [hunk.originalStartLineNumber, hunk.originalEndLineNumberExclusive, hunk.modifiedStartLineNumber, hunk.modifiedEndLineNumberExclusive]),
			// Each side keeps its own line endings outside of the hunk.
			eachApplied: hunks.map(hunk => applyReplacements(original, hunk.replacements)),
			eachUndone: hunks.map(hunk => applyReplacements(modified, hunk.reverseReplacements)),
		}, {
			lineEndingsOnly: [],
			lines: [[2, 3, 2, 3], [5, 6, 5, 6]],
			eachApplied: [
				'one\r\nTWO\r\nthree\r\nfour\r\nfive\r\n',
				'one\r\ntwo\r\nthree\r\nfour\r\nFIVE\r\n',
			],
			eachUndone: [
				'one\ntwo\nthree\nfour\nFIVE\n',
				'one\nTWO\nthree\nfour\nfive\n',
			],
		});
	});
});

function applyChanges(content: string, changes: readonly { startOffset: number; endOffsetExclusive: number; newText: string }[]): string {
	let result = '';
	let lastOffset = 0;
	for (const change of changes) {
		result += content.substring(lastOffset, change.startOffset);
		result += change.newText;
		lastOffset = change.endOffsetExclusive;
	}
	return result + content.substring(lastOffset);
}

function applyReplacements(value: string, replacements: readonly IArcTextReplacement[]): string {
	let result = '';
	let offset = 0;
	for (const replacement of replacements) {
		result += value.substring(offset, replacement.start);
		result += replacement.text;
		offset = replacement.endExclusive;
	}
	return result + value.substring(offset);
}
