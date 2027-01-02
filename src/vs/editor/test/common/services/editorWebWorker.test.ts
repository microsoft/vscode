/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../base/common/errors.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Position } from '../../../common/core/position.js';
import { IRange, Range } from '../../../common/core/range.js';
import { TextEdit } from '../../../common/languages.js';
import { DefaultLinesDiffComputer } from '../../../common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { StringEdit } from '../../../common/core/edits/stringEdit.js';
import { ILinesDiffComputer, LinesDiff } from '../../../common/diff/linesDiffComputer.js';
import { ResolvableDiffBackend, resolveLinesDiffComputerWithFallback } from '../../../common/diff/linesDiffWithFallback.js';
import { EditorWorker } from '../../../common/services/editorWebWorker.js';
import { DiffAlgorithmName } from '../../../common/services/editorWorker.js';
import { IDiffTiming } from '../../../common/services/diffTiming.js';
import { getPackageDiffComputer, IPackageDiffComputer } from '../../../common/diff/externalLinesDiffComputer.js';
import { ICommonModel } from '../../../common/services/textModelSync/textModelSync.impl.js';
import { createTextModel } from '../testTextModel.js';

suite('EditorWebWorker', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class WorkerWithModels extends EditorWorker {

		getModel(uri: string) {
			return this._getModel(uri);
		}

		// These tests cover the worker's plumbing; the `@vscode/diff` backends are covered by the fixture tests.
		protected override _resolveLinesDiffComputer(backend: ResolvableDiffBackend): ILinesDiffComputer | Promise<ILinesDiffComputer> {
			return backend === 'legacy' ? super._resolveLinesDiffComputer(backend) : new DefaultLinesDiffComputer();
		}

		private _modelCount = 0;

		addModel(lines: string[], eol: string = '\n') {
			const uri = `test:file#${Date.now()}-${this._modelCount++}`;
			this.$acceptNewModel({
				url: uri,
				versionId: 1,
				lines: lines,
				EOL: eol
			});
			return this._getModel(uri)!;
		}
	}

	let worker: WorkerWithModels;
	let model: ICommonModel;

	for (const hitTimeout of [false, true]) {
		test(`string diff metadata preserves timeout status (${hitTimeout})`, async () => {
			const diff = new DefaultLinesDiffComputer().computeDiff(['aaa', 'zzz'], ['AAA', 'zzz'], {
				ignoreTrimWhitespace: false, maxComputationTimeMs: 500, computeMoves: false,
			});
			const stub = sinon.stub(DefaultLinesDiffComputer.prototype, 'computeDiff').returns({ ...diff, hitTimeout });
			store.add(toDisposable(() => stub.restore()));
			const result = await worker.$computeStringDiff('aaa\nzzz', 'AAA\nzzz', { maxComputationTimeMs: 500 }, 'advanced');
			assert.deepStrictEqual({
				isCoarse: result.isCoarse,
				after: StringEdit.fromJson(result.edit).apply('aaa\nzzz'),
			}, { isCoarse: hitTimeout, after: 'AAA\nzzz' });
		});
	}

	for (const hitTimeout of [false, true]) {
		test(`raw string diffs preserve unchanged inline text and timeout status (${hitTimeout})`, async () => {
			const original = 'beforezafter';
			const modified = 'BEFOREzAFTER';
			const options = { ignoreTrimWhitespace: false, maxComputationTimeMs: 500, computeMoves: false };
			const raw = new DefaultLinesDiffComputer().computeDiffWithRawChanges([original], [modified], options);
			const stub = sinon.stub(DefaultLinesDiffComputer.prototype, 'computeDiffWithRawChanges').returns({ ...raw, diff: { ...raw.diff, hitTimeout } });
			store.add(toDisposable(() => stub.restore()));

			const result = await worker.$computeStringDiff(original, modified, { maxComputationTimeMs: 500, computeRawChanges: true }, 'advanced');

			assert.deepStrictEqual({ ...result, after: StringEdit.fromJson(result.edit).apply(original) }, {
				edit: [{ pos: 0, len: 6, txt: 'BEFORE' }, { pos: 7, len: 5, txt: 'AFTER' }],
				isCoarse: hitTimeout,
				after: modified,
			});
		});
	}

	suite('diff backend fallback', () => {
		const original = ['a', 'b', 'c'];
		const modified = ['a', 'B', 'c'];
		const options = { ignoreTrimWhitespace: false, maxComputationTimeMs: 0, computeMoves: false };
		const validDiff = new DefaultLinesDiffComputer().computeDiff(original, modified, options);
		const invalidDiff = new LinesDiff([], [], false);

		type FakeBackend = LinesDiff | 'throws' | 'failsToLoad';
		const run = async (algorithm: DiffAlgorithmName, backends: Partial<Record<ResolvableDiffBackend, FakeBackend>>, verify: boolean) => {
			const errors: string[] = [];
			const previousHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(e => errors.push((e as Error).message));
			try {
				const computeDiff = await resolveLinesDiffComputerWithFallback(algorithm, backend => {
					const fake = backends[backend];
					if (fake === undefined) {
						throw new Error(`unexpected backend ${backend}`);
					}
					if (fake === 'failsToLoad') {
						return Promise.reject(new Error(`${backend} load failed`));
					}
					return { computeDiff: () => { if (fake === 'throws') { throw new Error(`${backend} failed`); } return fake; } };
				});
				const { result, validity, fallback, backend } = computeDiff(original, modified, options, verify);
				return { backend, fallback, validity, valid: JSON.stringify(result) === JSON.stringify(validDiff), errors };
			} finally {
				setUnexpectedErrorHandler(previousHandler);
			}
		};

		test('advanced prefers wasm, then the TypeScript backend, and uses the built-in algorithm only if the package cannot be loaded', async () => {
			assert.deepStrictEqual({
				wasm: await run('advanced', { wasm: validDiff, ts: invalidDiff }, true),
				wasmThrows: await run('advanced', { wasm: 'throws', ts: validDiff }, false),
				wasmInvalid: await run('advanced', { wasm: invalidDiff, ts: validDiff }, true),
				wasmInvalidUnverified: await run('advanced', { wasm: invalidDiff, ts: validDiff }, false),
				wasmFailsToLoad: await run('advanced', { wasm: 'failsToLoad', ts: validDiff }, false),
				packageFailsToLoad: await run('advanced', { wasm: 'failsToLoad', ts: 'failsToLoad' }, true),
				advancedWasm: await run('advanced-wasm', { wasm: 'throws', ts: validDiff }, false),
				advancedExternal: await run('advanced-external', { ts: validDiff }, false),
			}, {
				wasm: { backend: 'wasm', fallback: undefined, validity: 'valid', valid: true, errors: [] },
				wasmThrows: { backend: 'ts', fallback: 'compute', validity: undefined, valid: true, errors: ['wasm failed'] },
				wasmInvalid: { backend: 'ts', fallback: 'invalid', validity: 'valid', valid: true, errors: [] },
				wasmInvalidUnverified: { backend: 'wasm', fallback: undefined, validity: undefined, valid: false, errors: [] },
				wasmFailsToLoad: { backend: 'ts', fallback: 'load', validity: undefined, valid: true, errors: ['wasm load failed'] },
				packageFailsToLoad: { backend: 'builtin', fallback: 'load', validity: 'valid', valid: true, errors: ['wasm load failed', 'ts load failed'] },
				advancedWasm: { backend: 'ts', fallback: 'compute', validity: undefined, valid: true, errors: ['wasm failed'] },
				advancedExternal: { backend: 'ts', fallback: undefined, validity: undefined, valid: true, errors: [] },
			});
		});

		test('the diff of the last package backend is used as is', async () => {
			assert.deepStrictEqual(await run('advanced', { wasm: invalidDiff, ts: invalidDiff }, true),
				{ backend: 'ts', fallback: 'invalid', validity: 'invalid', valid: false, errors: [] });
			await assert.rejects(run('advanced', { wasm: 'throws', ts: 'throws' }, false), /ts failed/);
		});

		test('the fallback only gets the time that the previous backend left', async () => {
			const budgets: number[] = [];
			const computeDiff = await resolveLinesDiffComputerWithFallback('advanced', backend => ({
				computeDiff: (_original, _modified, backendOptions) => {
					if (backend === 'wasm') {
						const start = Date.now();
						while (Date.now() - start < 50) { }
						return invalidDiff;
					}
					budgets.push(backendOptions.maxComputationTimeMs);
					return validDiff;
				}
			}));
			const hitTimeout = [1000, 0, 10].map(maxComputationTimeMs => computeDiff(original, modified, { ...options, maxComputationTimeMs }, true).result.hitTimeout);
			assert.deepStrictEqual({
				budgets: budgets.map(b => b === 0 ? 'no limit' : 0 < b && b < 1000 ? 'remaining time' : b),
				hitTimeout,
			}, {
				budgets: ['remaining time', 'no limit', 'remaining time'],
				// wasm used up the 10 ms already.
				hitTimeout: [false, false, true],
			});
		});

		test('diffs the model state after the backend has loaded', async () => {
			let finishLoading!: () => void;
			const loaded = new Promise<void>(resolve => finishLoading = resolve);
			class SlowBackendWorker extends WorkerWithModels {
				protected override async _resolveLinesDiffComputer() {
					await loaded;
					return new DefaultLinesDiffComputer();
				}
			}
			const slowWorker = new SlowBackendWorker();
			const originalModel = slowWorker.addModel(['same']);
			const modifiedModel = slowWorker.addModel(['same']);

			const diff = slowWorker.$computeDiff(originalModel.uri.toString(), modifiedModel.uri.toString(), options, 'advanced');
			// An edit arrives while the backend is still loading.
			slowWorker.$acceptModelChanged(modifiedModel.uri.toString(), {
				changes: [{ range: new Range(1, 1, 1, 5), rangeOffset: 0, rangeLength: 4, text: 'edited' }],
				eol: '\n', versionId: 2, isUndoing: false, isRedoing: false,
			});
			finishLoading();

			const result = (await diff)!;
			assert.deepStrictEqual({ identical: result.identical, changes: result.changes.length, backend: result.backend }, { identical: false, changes: 1, backend: 'wasm' });
		});

		test('never falls back for legacy', async () => {
			await assert.rejects(run('legacy', { legacy: 'throws' }, true), /legacy failed/);
			await assert.rejects(run('legacy', { legacy: 'failsToLoad' }, true), /legacy load failed/);
		});
	});
	setup(() => {
		worker = new WorkerWithModels();
		model = worker.addModel([
			'This is line one', //16
			'and this is line number two', //27
			'it is followed by #3', //20
			'and finished with the fourth.', //29
		]);
	});

	suite('diff algorithm rollout', () => {

		/** Replaces the text between the common prefix and suffix, like a coarse diff of `@vscode/diff`. */
		const fakePackage: IPackageDiffComputer = {
			wasm: true,
			computer: {
				computeDiff: (original: string, modified: string) => {
					let prefix = 0;
					while (prefix < original.length && prefix < modified.length && original[prefix] === modified[prefix]) {
						prefix++;
					}
					let suffix = 0;
					while (suffix < original.length - prefix && suffix < modified.length - prefix && original[original.length - 1 - suffix] === modified[modified.length - 1 - suffix]) {
						suffix++;
					}
					const replacements = original === modified ? [] : [{
						range: { start: prefix, endExclusive: original.length - suffix },
						newText: modified.substring(prefix, modified.length - suffix),
						data: { isTrimWhitespaceChange: false },
					}];
					return { edits: { replacements }, moves: [], hitTimeout: false } as unknown as ReturnType<IPackageDiffComputer['computer']['computeDiff']>;
				},
			},
		};

		class RolloutWorker extends WorkerWithModels {
			package: Promise<IPackageDiffComputer> = Promise.resolve(fakePackage);

			protected override _getPackageDiffComputer(): Promise<IPackageDiffComputer> {
				return this.package;
			}
		}

		function withoutTimes(timing: IDiffTiming | undefined) {
			return timing && { ...timing, computeMs: timing.computeMs >= 0, loadMs: timing.loadMs >= 0 };
		}

		test('dirty diff: the package finds the same lines as the legacy algorithm', async () => {
			const worker = new RolloutWorker();
			const cases = [
				[['a', 'b', 'c'], ['a', 'B', 'c']],
				[['a', 'c'], ['a', 'b', 'c']],
				[['a', 'b', 'c'], ['a', 'c']],
			];
			const results = [];
			for (const [originalLines, modifiedLines] of cases) {
				const original = worker.addModel(originalLines).uri.toString();
				const modified = worker.addModel(modifiedLines).uri.toString();
				const legacy = await worker.$computeDirtyDiff(original, modified, false);
				const fromPackage = await worker.$computeDirtyDiff(original, modified, false, { usePackage: true });
				results.push({ legacy: legacy?.map(c => ({ ...c, charChanges: undefined })), fromPackage: fromPackage?.map(c => ({ ...c, charChanges: undefined })) });
			}
			assert.deepStrictEqual(results.map(r => r.fromPackage), results.map(r => r.legacy));
		});

		test('dirty diff: records the timing of a measured call', async () => {
			const worker = new RolloutWorker();
			const original = worker.addModel(['a', 'b', 'c']).uri.toString();
			const modified = worker.addModel(['a', 'B', 'c']).uri.toString();
			await worker.$computeDirtyDiff(original, modified, false, { usePackage: true, measureId: 1 });
			await worker.$computeDirtyDiff(original, modified, false, { usePackage: false, measureId: 2 });
			await worker.$computeDirtyDiff(original, modified, false, { usePackage: true });

			const common = { caller: 'dirtyDiff', computeMs: true, loadMs: true, originalLength: 6, modifiedLength: 6, diffCount: 1, changes: 1, changedChars: 4, timedOut: false, packageFailed: false };
			assert.deepStrictEqual([withoutTimes(worker.$takeDiffTiming(1)), withoutTimes(worker.$takeDiffTiming(2)), worker.$takeDiffTiming(1)], [
				{ ...common, algorithm: 'package', wasm: true },
				{ ...common, algorithm: 'legacy', wasm: false },
				undefined,
			]);
		});

		test('dirty diff: uses the legacy algorithm if the package fails to load', async () => {
			const worker = new RolloutWorker();
			worker.package = Promise.reject(new Error('load failed'));
			const original = worker.addModel(['a', 'b', 'c']).uri.toString();
			const modified = worker.addModel(['a', 'B', 'c']).uri.toString();
			const changes = await worker.$computeDirtyDiff(original, modified, false, { usePackage: true, measureId: 1 });
			const timing = worker.$takeDiffTiming(1);
			assert.deepStrictEqual({ changes: changes?.length, algorithm: timing?.algorithm, packageFailed: timing?.packageFailed }, { changes: 1, algorithm: 'legacy', packageFailed: true });
		});

		test('minimal edits: only non-pretty package diffs preserve short matches', async () => {
			const worker = new RolloutWorker();
			worker.package = getPackageDiffComputer();
			const uri = worker.addModel(['a a a a']).uri.toString();
			const edit = () => [{ text: 'b b b b', range: new Range(1, 1, 1, 8) }];
			await worker.$computeMoreMinimalEdits(uri, edit(), false, { usePackage: true });
			await worker.package;
			const results = [];
			for (const pretty of [false, true]) {
				const edits = await worker.$computeMoreMinimalEdits(uri, edit(), pretty, { usePackage: true, measureId: 1 });
				results.push([worker.$takeDiffTiming(1)?.algorithm, edits.map(e => [e.range.startColumn, e.range.endColumn, e.text])]);
			}
			assert.deepStrictEqual(results, [
				['package', [[1, 2, 'b'], [3, 4, 'b'], [5, 6, 'b'], [7, 8, 'b']]],
				['package', [[1, 8, 'b b b b']]],
			]);
		});

		test('minimal edits: uses the legacy algorithm until the package has loaded, then the package', async () => {
			const worker = new RolloutWorker();
			const uri = worker.addModel(['This is line one']).uri.toString();
			const edit = () => [{ text: 'This is line One', range: new Range(1, 1, 1, 17) }];
			const whileLoading = await worker.$computeMoreMinimalEdits(uri, edit(), false, { usePackage: true, measureId: 1 });
			await worker.package;
			const loaded = await worker.$computeMoreMinimalEdits(uri, edit(), false, { usePackage: true, measureId: 2 });

			const expectedEdits = [{ text: 'O', range: { startLineNumber: 1, startColumn: 14, endLineNumber: 1, endColumn: 15 } }];
			const common = { caller: 'minimalEdits', computeMs: true, loadMs: true, originalLength: 16, modifiedLength: 16, diffCount: 1, changes: 1, changedChars: 2, timedOut: false, packageFailed: false };
			assert.deepStrictEqual({ whileLoading, loaded, timings: [withoutTimes(worker.$takeDiffTiming(1)), withoutTimes(worker.$takeDiffTiming(2))] }, {
				whileLoading: expectedEdits,
				loaded: expectedEdits,
				timings: [{ ...common, algorithm: 'legacy', wasm: false }, { ...common, algorithm: 'package', wasm: true }],
			});
		});
	});

	function assertPositionAt(offset: number, line: number, column: number) {
		const position = model.positionAt(offset);
		assert.strictEqual(position.lineNumber, line);
		assert.strictEqual(position.column, column);
	}

	function assertOffsetAt(lineNumber: number, column: number, offset: number) {
		const actual = model.offsetAt({ lineNumber, column });
		assert.strictEqual(actual, offset);
	}

	test('ICommonModel#offsetAt', () => {
		assertOffsetAt(1, 1, 0);
		assertOffsetAt(1, 2, 1);
		assertOffsetAt(1, 17, 16);
		assertOffsetAt(2, 1, 17);
		assertOffsetAt(2, 4, 20);
		assertOffsetAt(3, 1, 45);
		assertOffsetAt(5, 30, 95);
		assertOffsetAt(5, 31, 95);
		assertOffsetAt(5, Number.MAX_VALUE, 95);
		assertOffsetAt(6, 30, 95);
		assertOffsetAt(Number.MAX_VALUE, 30, 95);
		assertOffsetAt(Number.MAX_VALUE, Number.MAX_VALUE, 95);
	});

	test('ICommonModel#positionAt', () => {
		assertPositionAt(0, 1, 1);
		assertPositionAt(Number.MIN_VALUE, 1, 1);
		assertPositionAt(1, 1, 2);
		assertPositionAt(16, 1, 17);
		assertPositionAt(17, 2, 1);
		assertPositionAt(20, 2, 4);
		assertPositionAt(45, 3, 1);
		assertPositionAt(95, 4, 30);
		assertPositionAt(96, 4, 30);
		assertPositionAt(99, 4, 30);
		assertPositionAt(Number.MAX_VALUE, 4, 30);
	});

	test('ICommonModel#validatePosition, issue #15882', function () {
		const model = worker.addModel(['{"id": "0001","type": "donut","name": "Cake","image":{"url": "images/0001.jpg","width": 200,"height": 200},"thumbnail":{"url": "images/thumbnails/0001.jpg","width": 32,"height": 32}}']);
		assert.strictEqual(model.offsetAt({ lineNumber: 1, column: 2 }), 1);
	});

	test('MoreMinimal', () => {

		return worker.$computeMoreMinimalEdits(model.uri.toString(), [{ text: 'This is line One', range: new Range(1, 1, 1, 17) }], false).then(edits => {
			assert.strictEqual(edits.length, 1);
			const [first] = edits;
			assert.strictEqual(first.text, 'O');
			assert.deepStrictEqual(first.range, { startLineNumber: 1, startColumn: 14, endLineNumber: 1, endColumn: 15 });
		});
	});

	test('MoreMinimal, merge adjacent edits', async function () {

		const model = worker.addModel([
			'one',
			'two',
			'three',
			'four',
			'five'
		], '\n');


		const newEdits = await worker.$computeMoreMinimalEdits(model.uri.toString(), [
			{
				range: new Range(1, 1, 2, 1),
				text: 'one\ntwo\nthree\n',
			}, {
				range: new Range(2, 1, 3, 1),
				text: '',
			}, {
				range: new Range(3, 1, 4, 1),
				text: '',
			}, {
				range: new Range(4, 2, 4, 3),
				text: '4',
			}, {
				range: new Range(5, 3, 5, 5),
				text: '5',
			}
		], false);

		assert.strictEqual(newEdits.length, 2);
		assert.strictEqual(newEdits[0].text, '4');
		assert.strictEqual(newEdits[1].text, '5');
	});

	test('MoreMinimal, issue #15385 newline changes only', function () {

		const model = worker.addModel([
			'{',
			'\t"a":1',
			'}'
		], '\n');

		return worker.$computeMoreMinimalEdits(model.uri.toString(), [{ text: '{\r\n\t"a":1\r\n}', range: new Range(1, 1, 3, 2) }], false).then(edits => {
			assert.strictEqual(edits.length, 0);
		});
	});

	test('MoreMinimal, issue #15385 newline changes and other', function () {

		const model = worker.addModel([
			'{',
			'\t"a":1',
			'}'
		], '\n');

		return worker.$computeMoreMinimalEdits(model.uri.toString(), [{ text: '{\r\n\t"b":1\r\n}', range: new Range(1, 1, 3, 2) }], false).then(edits => {
			assert.strictEqual(edits.length, 1);
			const [first] = edits;
			assert.strictEqual(first.text, 'b');
			assert.deepStrictEqual(first.range, { startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 4 });
		});
	});

	test('MoreMinimal, issue #15385 newline changes and other 2/2', function () {

		const model = worker.addModel([
			'package main',	// 1
			'func foo() {',	// 2
			'}'				// 3
		]);

		return worker.$computeMoreMinimalEdits(model.uri.toString(), [{ text: '\n', range: new Range(3, 2, 4, 1000) }], false).then(edits => {
			assert.strictEqual(edits.length, 1);
			const [first] = edits;
			assert.strictEqual(first.text, '\n');
			assert.deepStrictEqual(first.range, { startLineNumber: 3, startColumn: 2, endLineNumber: 3, endColumn: 2 });
		});
	});

	test('MoreMinimal preserves surrogate pairs', async () => {
		const original = '𫚭齅5龯蝌䶱aＺr灋㊣珸琱璳AbD龪龫藏㒱㓥㓹3UxヅЁЖa偓兘㎜𫟹';
		const modified = '㈢鿃2磷𬸚﹢㘥怐ND䶮ёㄆホ鿃龬鿍a6纷冬督㊣㈱㔾㖏㕽內冚7畫皗Э𫔍';
		const workerModel = worker.addModel([original]);
		const edits = await worker.$computeMoreMinimalEdits(workerModel.uri.toString(), [{
			text: modified,
			range: new Range(1, 1, 1, original.length + 1)
		}], false);
		const textModel = store.add(createTextModel(original));

		textModel.applyEdits(edits);

		assert.strictEqual(textModel.getValue(), modified);
	});

	test('MoreMinimal falls back when a range follows an unpaired high surrogate', async () => {
		const original = 'aX\uD83Dy';
		const modified = 'bX😀y';
		const workerModel = worker.addModel([original]);
		const edits = await worker.$computeMoreMinimalEdits(workerModel.uri.toString(), [{
			text: modified,
			range: new Range(1, 1, 1, original.length + 1)
		}], false);
		const textModel = store.add(createTextModel(original));

		textModel.applyEdits(edits);

		assert.deepStrictEqual({
			edits,
			value: textModel.getValue(),
		}, {
			edits: [{
				text: modified,
				range: new Range(1, 1, 1, original.length + 1),
			}],
			value: modified,
		});
	});

	test('MoreMinimal can delete an unpaired high surrogate at the end of a line', async () => {
		const original = 'AB\uD83D';
		const modified = 'AB';
		const workerModel = worker.addModel([original]);
		const edits = await worker.$computeMoreMinimalEdits(workerModel.uri.toString(), [{
			text: modified,
			range: new Range(1, 1, 1, original.length + 1)
		}], false);
		const textModel = store.add(createTextModel(original));

		textModel.applyEdits(edits);

		assert.deepStrictEqual({
			edits,
			value: textModel.getValue(),
		}, {
			edits: [{
				text: '',
				range: { startLineNumber: 1, startColumn: 3, endLineNumber: 1, endColumn: 4 },
			}],
			value: modified,
		});
	});

	test('MoreMinimal falls back when inserting after an unpaired high surrogate at the end of a line', async () => {
		const original = 'AB\uD83D';
		const modified = 'AB\uD83DX';
		const workerModel = worker.addModel([original]);
		const edits = await worker.$computeMoreMinimalEdits(workerModel.uri.toString(), [{
			text: modified,
			range: new Range(1, 1, 1, original.length + 1)
		}], false);
		const textModel = store.add(createTextModel(original));

		textModel.applyEdits(edits);

		assert.deepStrictEqual({
			edits,
			value: textModel.getValue(),
		}, {
			edits: [{
				text: modified,
				range: new Range(1, 1, 1, original.length + 1),
			}],
			value: modified,
		});
	});

	test('MoreMinimal does not add a line when the edit text ends with a lone \\r at the end of a CRLF line (#236671)', async () => {
		const lines = ['#include "a.h"', '#include "c.h"', '#include "b.h"', '', 'using namespace NS;', ''];
		const workerModel = worker.addModel(lines, '\r\n');
		const edits = await worker.$computeMoreMinimalEdits(workerModel.uri.toString(), [{
			text: '#include "a.h"\r\n#include "b.h"\r\n#include "c.h"\r',
			range: new Range(1, 1, 3, 16)
		}], false);
		const textModel = store.add(createTextModel(lines.join('\r\n')));

		textModel.applyEdits(edits);

		assert.deepStrictEqual(textModel.getLinesContent(), ['#include "a.h"', '#include "b.h"', '#include "c.h"', '', 'using namespace NS;', '']);
	});

	test('computeHumanReadableDiff does not add a line when the edit text ends with a lone \\r at the end of a CRLF line (#236671)', async () => {
		const lines = ['#include "a.h"', '#include "c.h"', '#include "b.h"', '', 'using namespace NS;', ''];
		const workerModel = worker.addModel(lines, '\r\n');
		const edits = worker.$computeHumanReadableDiff(workerModel.uri.toString(), [{
			text: '#include "a.h"\r\n#include "b.h"\r\n#include "c.h"\r',
			range: new Range(1, 1, 3, 16)
		}], { ignoreTrimWhitespace: false, maxComputationTimeMs: 0, computeMoves: false });
		const textModel = store.add(createTextModel(lines.join('\r\n')));

		textModel.applyEdits(edits);

		assert.deepStrictEqual(textModel.getLinesContent(), ['#include "a.h"', '#include "b.h"', '#include "c.h"', '', 'using namespace NS;', '']);
	});

	async function testEdits(lines: string[], edits: TextEdit[]): Promise<unknown> {
		const model = worker.addModel(lines);

		const smallerEdits = await worker.$computeHumanReadableDiff(
			model.uri.toString(),
			edits,
			{ ignoreTrimWhitespace: false, maxComputationTimeMs: 0, computeMoves: false }
		);

		const t1 = applyEdits(model.getValue(), edits);
		const t2 = applyEdits(model.getValue(), smallerEdits);
		assert.deepStrictEqual(t1, t2);

		return smallerEdits.map(e => ({ range: Range.lift(e.range).toString(), text: e.text }));
	}


	test('computeHumanReadableDiff 1', async () => {
		assert.deepStrictEqual(
			await testEdits(
				[
					'function test() {}'
				],
				[{
					text: '\n/** Some Comment */\n',
					range: new Range(1, 1, 1, 1)
				}]),
			([{ range: '[1,1 -> 1,1]', text: '\n/** Some Comment */\n' }])
		);
	});

	test('computeHumanReadableDiff 2', async () => {
		assert.deepStrictEqual(
			await testEdits(
				[
					'function test() {}'
				],
				[{
					text: 'function test(myParam: number) { console.log(myParam); }',
					range: new Range(1, 1, 1, Number.MAX_SAFE_INTEGER)
				}]),
			([{ range: '[1,15 -> 1,15]', text: 'myParam: number' }, { range: '[1,18 -> 1,18]', text: ' console.log(myParam); ' }])
		);
	});

	test('computeHumanReadableDiff 3', async () => {
		assert.deepStrictEqual(
			await testEdits(
				[
					'',
					'',
					'',
					''
				],
				[{
					text: 'function test(myParam: number) { console.log(myParam); }\n\n',
					range: new Range(2, 1, 3, 20)
				}]),
			([{ range: '[2,1 -> 2,1]', text: 'function test(myParam: number) { console.log(myParam); }\n' }])
		);
	});

	test('computeHumanReadableDiff 4', async () => {
		assert.deepStrictEqual(
			await testEdits(
				[
					'function algorithm() {}',
				],
				[{
					text: 'function alm() {}',
					range: new Range(1, 1, 1, Number.MAX_SAFE_INTEGER)
				}]),
			([{ range: '[1,10 -> 1,19]', text: 'alm' }])
		);
	});

	test('[Bug] Getting Message "Overlapping ranges are not allowed" and nothing happens with Inline-Chat ', async function () {
		await testEdits(('const API = require(\'../src/api\');\n\ndescribe(\'API\', () => {\n  let api;\n  let database;\n\n  beforeAll(() => {\n    database = {\n      getAllBooks: jest.fn(),\n      getBooksByAuthor: jest.fn(),\n      getBooksByTitle: jest.fn(),\n    };\n    api = new API(database);\n  });\n\n  describe(\'GET /books\', () => {\n    it(\'should return all books\', async () => {\n      const mockBooks = [{ title: \'Book 1\' }, { title: \'Book 2\' }];\n      database.getAllBooks.mockResolvedValue(mockBooks);\n\n      const req = {};\n      const res = {\n        json: jest.fn(),\n      };\n\n      await api.register({\n        get: (path, handler) => {\n          if (path === \'/books\') {\n            handler(req, res);\n          }\n        },\n      });\n\n      expect(database.getAllBooks).toHaveBeenCalled();\n      expect(res.json).toHaveBeenCalledWith(mockBooks);\n    });\n  });\n\n  describe(\'GET /books/author/:author\', () => {\n    it(\'should return books by author\', async () => {\n      const mockAuthor = \'John Doe\';\n      const mockBooks = [{ title: \'Book 1\', author: mockAuthor }, { title: \'Book 2\', author: mockAuthor }];\n      database.getBooksByAuthor.mockResolvedValue(mockBooks);\n\n      const req = {\n        params: {\n          author: mockAuthor,\n        },\n      };\n      const res = {\n        json: jest.fn(),\n      };\n\n      await api.register({\n        get: (path, handler) => {\n          if (path === `/books/author/${mockAuthor}`) {\n            handler(req, res);\n          }\n        },\n      });\n\n      expect(database.getBooksByAuthor).toHaveBeenCalledWith(mockAuthor);\n      expect(res.json).toHaveBeenCalledWith(mockBooks);\n    });\n  });\n\n  describe(\'GET /books/title/:title\', () => {\n    it(\'should return books by title\', async () => {\n      const mockTitle = \'Book 1\';\n      const mockBooks = [{ title: mockTitle, author: \'John Doe\' }];\n      database.getBooksByTitle.mockResolvedValue(mockBooks);\n\n      const req = {\n        params: {\n          title: mockTitle,\n        },\n      };\n      const res = {\n        json: jest.fn(),\n      };\n\n      await api.register({\n        get: (path, handler) => {\n          if (path === `/books/title/${mockTitle}`) {\n            handler(req, res);\n          }\n        },\n      });\n\n      expect(database.getBooksByTitle).toHaveBeenCalledWith(mockTitle);\n      expect(res.json).toHaveBeenCalledWith(mockBooks);\n    });\n  });\n});\n').split('\n'),
			[{
				range: { startLineNumber: 1, startColumn: 1, endLineNumber: 96, endColumn: 1 },
				text: `const request = require('supertest');\nconst API = require('../src/api');\n\ndescribe('API', () => {\n  let api;\n  let database;\n\n  beforeAll(() => {\n    database = {\n      getAllBooks: jest.fn(),\n      getBooksByAuthor: jest.fn(),\n      getBooksByTitle: jest.fn(),\n    };\n    api = new API(database);\n  });\n\n  describe('GET /books', () => {\n    it('should return all books', async () => {\n      const mockBooks = [{ title: 'Book 1' }, { title: 'Book 2' }];\n      database.getAllBooks.mockResolvedValue(mockBooks);\n\n      const response = await request(api.app).get('/books');\n\n      expect(database.getAllBooks).toHaveBeenCalled();\n      expect(response.status).toBe(200);\n      expect(response.body).toEqual(mockBooks);\n    });\n  });\n\n  describe('GET /books/author/:author', () => {\n    it('should return books by author', async () => {\n      const mockAuthor = 'John Doe';\n      const mockBooks = [{ title: 'Book 1', author: mockAuthor }, { title: 'Book 2', author: mockAuthor }];\n      database.getBooksByAuthor.mockResolvedValue(mockBooks);\n\n      const response = await request(api.app).get(\`/books/author/\${mockAuthor}\`);\n\n      expect(database.getBooksByAuthor).toHaveBeenCalledWith(mockAuthor);\n      expect(response.status).toBe(200);\n      expect(response.body).toEqual(mockBooks);\n    });\n  });\n\n  describe('GET /books/title/:title', () => {\n    it('should return books by title', async () => {\n      const mockTitle = 'Book 1';\n      const mockBooks = [{ title: mockTitle, author: 'John Doe' }];\n      database.getBooksByTitle.mockResolvedValue(mockBooks);\n\n      const response = await request(api.app).get(\`/books/title/\${mockTitle}\`);\n\n      expect(database.getBooksByTitle).toHaveBeenCalledWith(mockTitle);\n      expect(response.status).toBe(200);\n      expect(response.body).toEqual(mockBooks);\n    });\n  });\n});\n`,
			}]
		);
	});

	test('ICommonModel#getValueInRange, issue #17424', function () {

		const model = worker.addModel([
			'package main',	// 1
			'func foo() {',	// 2
			'}'				// 3
		]);

		const value = model.getValueInRange({ startLineNumber: 3, startColumn: 1, endLineNumber: 4, endColumn: 1 });
		assert.strictEqual(value, '}');
	});


	test('textualSuggest, issue #17785', function () {

		const model = worker.addModel([
			'foobar',	// 1
			'f f'	// 2
		]);

		return worker.$textualSuggest([model.uri.toString()], 'f', '[a-z]+', 'img').then((result) => {
			if (!result) {
				assert.ok(false);
			}
			assert.strictEqual(result.words.length, 1);
			assert.strictEqual(typeof result.duration, 'number');
			assert.strictEqual(result.words[0], 'foobar');
		});
	});

	test('get words via iterator, issue #46930', function () {

		const model = worker.addModel([
			'one line',	// 1
			'two line',	// 2
			'',
			'past empty',
			'single',
			'',
			'and now we are done'
		]);

		const words: string[] = [...model.words(/[a-z]+/img)];

		assert.deepStrictEqual(words, ['one', 'line', 'two', 'line', 'past', 'empty', 'single', 'and', 'now', 'we', 'are', 'done']);
	});
});

function applyEdits(text: string, edits: { range: IRange; text: string }[]): string {
	const transformer = new PositionOffsetTransformer(text);
	const offsetEdits = edits.map(e => {
		const range = Range.lift(e.range);
		return ({
			startOffset: transformer.getOffset(range.getStartPosition()),
			endOffset: transformer.getOffset(range.getEndPosition()),
			text: e.text
		});
	});

	offsetEdits.sort((a, b) => b.startOffset - a.startOffset);

	for (const edit of offsetEdits) {
		text = text.substring(0, edit.startOffset) + edit.text + text.substring(edit.endOffset);
	}

	return text;
}

class PositionOffsetTransformer {
	private readonly lineStartOffsetByLineIdx: number[];

	constructor(private readonly text: string) {
		this.lineStartOffsetByLineIdx = [];
		this.lineStartOffsetByLineIdx.push(0);
		for (let i = 0; i < text.length; i++) {
			if (text.charAt(i) === '\n') {
				this.lineStartOffsetByLineIdx.push(i + 1);
			}
		}
		this.lineStartOffsetByLineIdx.push(text.length + 1);
	}

	getOffset(position: Position): number {
		const maxLineOffset = position.lineNumber >= this.lineStartOffsetByLineIdx.length ? this.text.length : (this.lineStartOffsetByLineIdx[position.lineNumber] - 1);
		return Math.min(this.lineStartOffsetByLineIdx[position.lineNumber - 1] + position.column - 1, maxLineOffset);
	}
}
