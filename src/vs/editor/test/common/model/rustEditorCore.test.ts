/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { env } from '../../../../base/common/process.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Range } from '../../../common/core/range.js';
import { EndOfLineSequence, IModelDecorationOptions, IModelDeltaDecoration, TrackedRangeStickiness } from '../../../common/model.js';
import { getEditorCore, IEditorCore, setEditorCore, typeScriptEditorCore } from '../../../common/model/editorCore.js';
import { loadRustEditorCore } from '../../../common/model/rustEditorCore/rustEditorCore.js';
import { TextModel } from '../../../common/model/textModel.js';
import { createTextModel } from '../testTextModel.js';

// `VSCODE_TEST_EDITOR_CORE=rust` runs every suite of the test run on the Rust editor core.
if (env.VSCODE_TEST_EDITOR_CORE === 'rust') {
	suiteSetup(async () => setEditorCore(await loadRustEditorCore()));
	suiteTeardown(() => setEditorCore(typeScriptEditorCore));
}

/** Deterministic random numbers, so a failing run can be replayed. */
function createRandom(seed: number) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		int: (max: number) => Math.floor(next() * max),
		pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)],
		chance: (p: number) => next() < p,
	};
}

type Random = ReturnType<typeof createRandom>;

const TEXTS = ['', 'a', 'xy', '\n', '\r\n', 'hello\nworld', '\t', '😀', 'é\n\n'];

function randomRange(random: Random, model: TextModel): Range {
	const lineCount = model.getLineCount();
	const startLine = 1 + random.int(lineCount);
	const endLine = startLine + random.int(lineCount - startLine + 1);
	const startColumn = 1 + random.int(model.getLineMaxColumn(startLine));
	const endColumn = startLine === endLine
		? startColumn + random.int(model.getLineMaxColumn(endLine) - startColumn + 1)
		: 1 + random.int(model.getLineMaxColumn(endLine));
	return new Range(startLine, startColumn, endLine, endColumn);
}

function randomOptions(random: Random): IModelDecorationOptions {
	return {
		description: 'test',
		stickiness: random.pick([TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges, TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, TrackedRangeStickiness.GrowsOnlyWhenTypingBefore, TrackedRangeStickiness.GrowsOnlyWhenTypingAfter]),
		className: random.pick([undefined, 'squiggly-error', 'squiggly-warning', 'some-class']),
		glyphMarginClassName: random.chance(0.2) ? 'glyph' : undefined,
		overviewRuler: random.chance(0.3) ? { color: 'red', position: 1 } : undefined,
		after: random.chance(0.15) ? { content: 'after' } : undefined,
		before: random.chance(0.1) ? { content: 'before' } : undefined,
		showIfCollapsed: random.chance(0.5),
		collapseOnReplaceEdit: random.chance(0.2),
	};
}

function snapshot(model: TextModel) {
	const full = model.getFullModelRange();
	const describe = (decorations: { id: string; range: Range }[]) => decorations.map(d => `${d.id}${d.range}`).sort();
	return {
		value: model.getValue(),
		all: describe(model.getAllDecorations()),
		inRange: describe(model.getDecorationsInRange(new Range(1, 1, Math.max(1, full.endLineNumber >> 1), 1))),
		ownerOne: describe(model.getAllDecorations(1, true)),
		overviewRuler: describe(model.getOverviewRulerDecorations()),
		margin: describe(model.getAllMarginDecorations()),
		injected: describe(model.getInjectedTextDecorations()),
	};
}

suite('Rust editor core', () => {

	ensureNoDisposablesAreLeakedInTestSuite();
	let core: IEditorCore | undefined;

	suiteSetup(async function () {
		try {
			core = await loadRustEditorCore();
		} catch {
			// @vscode/editor-view is optional; Code - OSS does not have it.
			this.skip();
		}
	});

	test('runs the test run on the Rust editor core when asked', function () {
		if (env.VSCODE_TEST_EDITOR_CORE !== 'rust') {
			this.skip();
		}
		assert.strictEqual(getEditorCore().id, 'rust');
	});

	test('decorations match VS Code\'s through random edits', () => {
		for (let seed = 1; seed <= 60; seed++) {
			const random = createRandom(seed);
			const text = Array.from({ length: 1 + random.int(8) }, () => random.pick(TEXTS)).join('');
			const control = createTextModel(text);
			const model = createTextModel(text);
			model.switchEditorCore(core!);

			const ids: string[][] = [[], []];
			const log: string[] = [];
			for (let step = 0; step < 80; step++) {
				const action = random.int(6);
				log.push(`${step}: action ${action}`);
				const state = `seed ${seed}, step ${step}\n${log.slice(-6).join('\n')}`;
				if (action === 0) {
					const decorations: IModelDeltaDecoration[] = Array.from({ length: 1 + random.int(4) }, () => ({ range: randomRange(random, control), options: randomOptions(random) }));
					const ownerId = random.int(3);
					const removed = ids[0].filter(() => random.chance(0.3));
					const removedIndices = removed.map(id => ids[0].indexOf(id));
					const added0 = control.deltaDecorations(removed, decorations, ownerId);
					const added1 = model.deltaDecorations(removedIndices.map(i => ids[1][i]), decorations, ownerId);
					ids[0] = ids[0].filter(id => !removed.includes(id)).concat(added0);
					ids[1] = ids[1].filter((_, i) => !removedIndices.includes(i)).concat(added1);
				} else if (action === 1 || action === 2) {
					const range = randomRange(random, control);
					const edit = { range, text: random.pick(TEXTS), forceMoveMarkers: random.chance(0.2) };
					control.applyEdits([edit]);
					model.applyEdits([edit]);
				} else if (action === 3 && ids[0].length) {
					const i = random.int(ids[0].length);
					const options = randomOptions(random);
					control.changeDecorations(accessor => accessor.changeDecorationOptions(ids[0][i], options));
					model.changeDecorations(accessor => accessor.changeDecorationOptions(ids[1][i], options));
				} else if (action === 4 && ids[0].length) {
					const i = random.int(ids[0].length);
					const range = randomRange(random, control);
					control.changeDecorations(accessor => accessor.changeDecoration(ids[0][i], range));
					model.changeDecorations(accessor => accessor.changeDecoration(ids[1][i], range));
				} else if (action === 5 && random.chance(0.3)) {
					const eol = random.pick([EndOfLineSequence.LF, EndOfLineSequence.CRLF]);
					control.setEOL(eol);
					model.setEOL(eol);
				}
				const expected = snapshot(control);
				const actual = snapshot(model);
				// Decoration ids differ between the models; compare by position in creation order.
				const rename = (values: string[]) => values.map(v => {
					const id = v.substring(0, v.indexOf('['));
					return `${ids[1].indexOf(id)}${v.substring(id.length)}`;
				}).sort();
				const renameControl = (values: string[]) => values.map(v => {
					const id = v.substring(0, v.indexOf('['));
					return `${ids[0].indexOf(id)}${v.substring(id.length)}`;
				}).sort();
				assert.deepStrictEqual(
					{ ...actual, all: rename(actual.all), inRange: rename(actual.inRange), ownerOne: rename(actual.ownerOne), overviewRuler: rename(actual.overviewRuler), margin: rename(actual.margin), injected: rename(actual.injected) },
					{ ...expected, all: renameControl(expected.all), inRange: renameControl(expected.inRange), ownerOne: renameControl(expected.ownerOne), overviewRuler: renameControl(expected.overviewRuler), margin: renameControl(expected.margin), injected: renameControl(expected.injected) },
					state
				);
			}
			control.dispose();
			model.dispose();
		}
	});
});
