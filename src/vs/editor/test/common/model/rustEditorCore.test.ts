/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { env } from '../../../../base/common/process.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Range } from '../../../common/core/range.js';
import { EndOfLinePreference, EndOfLineSequence, IIdentifiedSingleEditOperation, IModelDecorationOptions, IModelDeltaDecoration, TrackedRangeStickiness } from '../../../common/model.js';
import { getEditorCore, IEditorCore, setEditorCore, typeScriptEditorCore } from '../../../common/model/editorCore.js';
import { loadRustEditorCore } from '../../../common/model/rustEditorCore/rustEditorCore.js';
import { RustTextBuffer } from '../../../common/model/rustEditorCore/rustTextBuffer.js';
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

const TEXTS = ['', 'a', 'xy', ' ', '\t', '\n', '\r\n', '\r', 'hello\nworld', '😀', '\uD83D', 'é\n\n', 'abc abc'];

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

/** Non-overlapping ranges, in random order. */
function randomEdits(random: Random, model: TextModel): IIdentifiedSingleEditOperation[] {
	const edits: IIdentifiedSingleEditOperation[] = [];
	for (let i = 1 + random.int(4); i > 0; i--) {
		const range = randomRange(random, model);
		if (edits.every(edit => !Range.areIntersectingOrTouching(edit.range, range))) {
			edits.push({ range, text: random.pick(TEXTS), forceMoveMarkers: random.chance(0.2) });
		}
	}
	return edits;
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

/** Everything observable about a model, with decoration ids replaced by their creation index. */
function observe(model: TextModel, ids: string[], random: Random) {
	const index = new Map(ids.map((id, i) => [id, i]));
	const describe = (decorations: { id: string; range: Range }[]) => decorations.map(d => `${index.get(d.id)}${d.range}`).sort();
	const lineCount = model.getLineCount();
	const range = randomRange(random, model);
	const offset = random.int(model.getValueLength() + 1);
	const line = 1 + random.int(lineCount);
	return {
		value: model.getValue(undefined, true),
		eol: model.getEOL(),
		lines: model.getLinesContent(),
		length: model.getValueLength(),
		inRange: [model.getValueInRange(range, EndOfLinePreference.LF), model.getValueInRange(range, EndOfLinePreference.CRLF), model.getValueLengthInRange(range), model.getCharacterCountInRange(range)],
		positions: [model.getPositionAt(offset).toString(), model.getOffsetAt(range.getStartPosition())],
		line: [model.getLineFirstNonWhitespaceColumn(line), model.getLineLastNonWhitespaceColumn(line), model.getLineMaxColumn(line)],
		find: [
			model.findMatches('a', false, false, true, null, true).map(m => m.range.toString()),
			model.findMatches('b+c', true, false, false, null, true).map(m => m.range.toString()),
		],
		all: describe(model.getAllDecorations()),
		inRangeDecorations: describe(model.getDecorationsInRange(new Range(1, 1, Math.max(1, lineCount >> 1), 1))),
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
		const model = createTextModel('text');
		assert.ok(model.getTextBuffer() instanceof RustTextBuffer);
		model.dispose();
	});

	test('models match VS Code\'s through random edits', () => {
		for (let seed = 1; seed <= 80; seed++) {
			const random = createRandom(seed);
			const text = Array.from({ length: 1 + random.int(8) }, () => random.pick(TEXTS)).join('');
			const models = [createTextModel(text), createTextModel(text)];
			models[0].switchEditorCore(typeScriptEditorCore);
			models[1].switchEditorCore(core!);
			const ids: string[][] = [[], []];
			const log: string[] = [];
			const both = (action: (model: TextModel, ids: string[], i: number) => void) => models.forEach((model, i) => action(model, ids[i], i));

			for (let step = 0; step < 60; step++) {
				const action = random.int(8);
				log.push(`${step}: action ${action}`);
				if (action === 0) {
					const decorations: IModelDeltaDecoration[] = Array.from({ length: 1 + random.int(4) }, () => ({ range: randomRange(random, models[0]), options: randomOptions(random) }));
					const ownerId = random.int(3);
					const removed = ids[0].map((_, i) => i).filter(() => random.chance(0.3));
					both((model, modelIds, i) => {
						const added = model.deltaDecorations(removed.map(r => modelIds[r]), decorations, ownerId);
						ids[i] = modelIds.map((id, r) => removed.includes(r) ? '' : id).concat(added);
					});
				} else if (action <= 2) {
					const edits = randomEdits(random, models[0]);
					let rejected = false;
					try {
						models[0].applyEdits(edits);
					} catch {
						// Validation can move random ranges onto each other (off surrogate pairs).
						rejected = true;
					}
					if (!rejected) {
						models[1].applyEdits(edits);
					}
				} else if (action === 3 && ids[0].length) {
					const i = random.int(ids[0].length);
					const options = randomOptions(random);
					both((model, modelIds) => model.changeDecorations(accessor => accessor.changeDecorationOptions(modelIds[i], options)));
				} else if (action === 4 && ids[0].length) {
					const i = random.int(ids[0].length);
					const range = randomRange(random, models[0]);
					both((model, modelIds) => model.changeDecorations(accessor => accessor.changeDecoration(modelIds[i], range)));
				} else if (action === 5) {
					const eol = random.pick([EndOfLineSequence.LF, EndOfLineSequence.CRLF]);
					both(model => model.setEOL(eol));
				} else if (action === 6) {
					both(model => model.undo());
				} else {
					both(model => model.redo());
				}
				const seedOf = random.int(1 << 30);
				const [expected, actual] = models.map((model, i) => observe(model, ids[i], createRandom(seedOf)));
				assert.deepStrictEqual(actual, expected, `seed ${seed}, step ${step}\n${log.slice(-6).join('\n')}`);
			}
			models.forEach(model => model.dispose());
		}
	});
});
