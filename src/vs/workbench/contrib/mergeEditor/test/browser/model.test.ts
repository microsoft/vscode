/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IReader, transaction, waitForState } from '../../../../../base/common/observable.js';
import { isDefined } from '../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { linesDiffComputers } from '../../../../../editor/common/diff/linesDiffComputers.js';
import { EndOfLinePreference, ITextModel } from '../../../../../editor/common/model.js';
import { createModelServices, createTextModel, instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IMergeDiffComputer, IMergeDiffComputerResult, toLineRange, toRangeMapping } from '../../browser/model/diffComputer.js';
import { DetailedLineRangeMapping } from '../../browser/model/mapping.js';
import { MergeEditorModel } from '../../browser/model/mergeEditorModel.js';
import { MergeEditorTelemetry } from '../../browser/telemetry.js';

suite('merge editor model', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const first of [1, 2] as const) {
		test(`accepting input ${first} leaves the opposite decision open and appends in click order`, async () => {
			await testMergeModel({
				languageId: 'plaintext', base: 'before\nbase\nafter', input1: 'before\nleft\nafter',
				input2: 'before\nright\nextra\nafter', result: 'before\nbase\nafter', resetResult: 'conflictMarkers'
			}, async model => {
				const merge = model.mergeModel;
				const [range] = merge.modifiedBaseRanges.get();
				const other = first === 1 ? 2 : 1;
				const snapshot = () => [model.getResult(), merge.isInputHandled(range, first).get(), merge.isInputHandled(range, other).get(), merge.unhandledConflictsCount.get()];
				const single = [first === 1 ? 'before\nleft\nafter' : 'before\nright\nextra\nafter', true, false, 1];
				const both = [first === 1 ? 'before\nleft\nright\nextra\nafter' : 'before\nright\nextra\nleft\nafter', true, true, 0];
				transaction(tx => merge.applyDecisions([range], first, tx));
				await waitForState(merge.isUpToDate, ready => ready);
				assert.deepStrictEqual(snapshot(), single);
				transaction(tx => merge.setInputHandled(range, other, true, tx));
				assert.deepStrictEqual(snapshot(), [single[0], true, true, 0]);
				await merge.resultTextModel.undo();
				assert.deepStrictEqual(snapshot(), single);
				transaction(tx => merge.applyDecisions([range], other, tx));
				await waitForState(merge.isUpToDate, ready => ready);
				assert.deepStrictEqual(snapshot(), both);
				assert.strictEqual(merge.getLineRangeInResult(range.baseRange).length, 3);
				await merge.resultTextModel.undo();
				await waitForState(merge.isUpToDate, ready => ready);
				assert.deepStrictEqual(snapshot(), single);
				await merge.resultTextModel.redo();
				await waitForState(merge.isUpToDate, ready => ready);
				assert.deepStrictEqual(snapshot(), both);
			});
		});
	}

	test('an insertion keeps the unchanged part of a larger conflict when accepted', async () => {
		const base = 'function fee() {\n  return 250;\n}';
		await testMergeModel({
			languageId: 'plaintext', base, resetResult: 'conflictMarkers', reviewChanges: true,
			result: 'function fee() {\n<<<<<<< HEAD\n  if (member) { return 0; }\n  return 250;\n=======\n  return 295;\n>>>>>>> topic\n}',
			input1: 'function fee() {\n  if (member) { return 0; }\n  return 250;\n}',
			input2: 'function fee() {\n  return 295;\n}'
		}, async model => {
			const merge = model.mergeModel;
			const [range] = merge.modifiedBaseRanges.get();
			assert.strictEqual(model.getResult(), base);
			transaction(tx => merge.applyDecisions([range], 1, tx));
			await waitForState(merge.isUpToDate, ready => ready);
			assert.strictEqual(model.getResult(), merge.input1.textModel.getValue());
			assert.ok(merge.canAcceptInput(range, 2));
			transaction(tx => merge.applyDecisions([range], 2, tx));
			assert.strictEqual(model.getResult(), 'function fee() {\n  if (member) { return 0; }\n  return 250;\n  return 295;\n}');
			await waitForState(merge.isUpToDate, ready => ready);
			transaction(tx => merge.resetConflict(range, tx));
			assert.strictEqual(model.getResult(), base);
		});
	});

	test('reviewing a fresh Git merge offers clean changes without undoing manual edits', async () => {
		await testMergeModel({
			languageId: 'plaintext',
			base: 'start\na\nclean\nb\nbase\nc\nend',
			input1: 'start\na\nfirst\nb\nleft\nc\nend',
			input2: 'start\na\nclean\nb\nright\nc\nsecond',
			result: 'manual\na\nfirst\nb\n<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> topic\nc\nsecond',
			resetResult: 'conflictMarkers', reviewChanges: true
		}, async model => {
			const merge = model.mergeModel;
			const [first, conflict, second] = merge.modifiedBaseRanges.get();
			assert.strictEqual(model.getResult(), 'manual\na\nclean\nb\nbase\nc\nend');
			assert.strictEqual(merge.unhandledConflictsCount.get(), 1);
			assert.strictEqual(merge.pendingChangesCount.get(), 2);
			transaction(tx => {
				merge.applyDecisions([first], 1, tx);
				merge.setInputHandled(second, 2, true, tx);
			});
			assert.strictEqual(model.getResult(), 'manual\na\nfirst\nb\nbase\nc\nend');
			assert.strictEqual(merge.unhandledConflictsCount.get(), 1);
			assert.strictEqual(merge.pendingChangesCount.get(), 0);
			assert.ok(!merge.isHandled(conflict).get());
			await merge.reset(merge.resultTextModel.getVersionId(), true);
			assert.strictEqual(model.getResult(), merge.base.getValue());
			assert.strictEqual(merge.unhandledConflictsCount.get(), 1);
			assert.strictEqual(merge.pendingChangesCount.get(), 2);
		});
	});

	test('edits next to intact markers leave the conflict pending and outside the accepted range', async () => {
		const options = {
			languageId: 'plaintext', base: 'start\nbase\nend', input1: 'start\nleft\nend', input2: 'start\nright\nbase\nend',
			resetResult: 'conflictMarkers'
		} as const;
		const markers = '<<<<<<< HEAD\nleft\n=======\nright\nbase\n>>>>>>> topic';
		await testMergeModel({ ...options, result: `manual\nextra\n${markers}\nedited`, reviewChanges: true }, async model => {
			const merge = model.mergeModel;
			const [range] = merge.modifiedBaseRanges.get();
			assert.deepStrictEqual({
				lines: merge.getLineRangeInResult(range.baseRange).getLines(merge.resultTextModel),
				pending: merge.unhandledConflictsCount.get(),
				canAccept: merge.canAcceptInput(range, 1)
			}, { lines: ['base'], pending: 1, canAccept: true });
			transaction(tx => merge.applyDecisions([range], 1, tx));
			await waitForState(merge.isUpToDate, ready => ready);
			assert.strictEqual(model.getResult(), 'manual\nextra\nleft\nedited');

			// The next diff groups the accepted text and the adjacent edits into a single hunk.
			const saved = merge.saveReviewState();
			assert.ok(saved);
			await testMergeModel({ ...options, result: model.getResult() }, async reopened => {
				const restored = reopened.mergeModel;
				restored.restoreReviewState(saved);
				const [pending] = restored.modifiedBaseRanges.get();
				assert.ok(restored.canAcceptInput(pending, 2));
				transaction(tx => restored.applyDecisions([pending], 2, tx));
				await waitForState(restored.isUpToDate, ready => ready);
				assert.strictEqual(reopened.getResult(), 'manual\nextra\nleft\nright\nbase\nedited');
				assert.deepStrictEqual(restored.getLineRangeInResult(pending.baseRange).getLines(restored.resultTextModel), ['left', 'right', 'base']);
				await restored.resultTextModel.undo();
				await waitForState(restored.isUpToDate, ready => ready);
				assert.strictEqual(reopened.getResult(), model.getResult());
				assert.ok(restored.canAcceptInput(pending, 2));
			});
		});
	});

	test('adjacent insertions stay outside accept, append and reset', async () => {
		await testMergeModel({
			languageId: 'plaintext', base: 'start\nbase\nend', input1: 'start\nleft\nend', input2: 'start\nright\nend',
			result: 'start\nextra\n<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> topic\nend',
			resetResult: 'conflictMarkers', reviewChanges: true
		}, async model => {
			const merge = model.mergeModel;
			assert.strictEqual(merge.unhandledConflictsCount.get(), 1);
			merge.resultTextModel.pushEditOperations(null, [{ range: new Range(4, 1, 4, 1), text: 'after\n' }], () => null);
			await waitForState(merge.isUpToDate, ready => ready);
			transaction(tx => merge.applyDecisions(merge.modifiedBaseRanges.get(), 2, tx));
			await waitForState(merge.isUpToDate, ready => ready);
			assert.strictEqual(model.getResult(), 'start\nextra\nright\nafter\nend');
			transaction(tx => merge.applyDecisions(merge.modifiedBaseRanges.get(), 1, tx));
			assert.strictEqual(model.getResult(), 'start\nextra\nright\nleft\nafter\nend');
			await waitForState(merge.isUpToDate, ready => ready);
			transaction(tx => merge.resetConflict(merge.modifiedBaseRanges.get()[0], tx));
			assert.strictEqual(model.getResult(), 'start\nextra\nbase\nafter\nend');
		});
	});

	test('a fresh conflict with the same inputs cannot inherit an ignored decision', async () => {
		const options = {
			languageId: 'plaintext', base: 'base', input1: 'left', input2: 'right',
			resetResult: 'conflictMarkers', reviewChanges: true
		} as const;
		await testMergeModel({ ...options, result: options.base }, async previous => {
			const merge = previous.mergeModel;
			transaction(tx => merge.setHandled(merge.modifiedBaseRanges.get()[0], true, tx));
			const saved = merge.saveReviewState();
			assert.ok(saved);
			await testMergeModel({ ...options, result: '<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> topic' }, fresh => {
				assert.strictEqual(fresh.getResult(), options.base);
				fresh.mergeModel.restoreReviewState(saved);
				assert.strictEqual(fresh.mergeModel.unhandledConflictsCount.get(), 1);
			});
		});
	});

	test('equal changes need only one decision and never count as conflicts', async () => {
		await testMergeModel({
			languageId: 'plaintext', base: 'base', input1: 'same', input2: 'same',
			result: 'base', resetResult: true, reviewChanges: true
		}, async model => {
			const merge = model.mergeModel;
			const [range] = merge.modifiedBaseRanges.get();
			assert.strictEqual(merge.pendingChangesCount.get(), 1);
			assert.strictEqual(merge.hasUnhandledConflicts.get(), false);
			assert.strictEqual(range.isSimpleConflict, false);
			transaction(tx => merge.applyDecisions([range], 1, tx));
			await waitForState(merge.isUpToDate, ready => ready);
			assert.strictEqual(model.getResult(), 'same');
			assert.strictEqual(merge.pendingChangesCount.get(), 0);
			assert.strictEqual(merge.canAcceptInput(range, 2), false);
		});
	});

	test('a partially resolved working file keeps existing decisions and manual edits', async () => {
		await testMergeModel({
			languageId: 'plaintext', resetResult: 'conflictMarkers', reviewChanges: true,
			base: 'clean\na\nbase\nb\nbase', input1: 'taken\na\nleft\nb\nleft', input2: 'clean\na\nright\nb\nright',
			result: 'taken\na\nmanual\nb\n<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> topic'
		}, async model => {
			const merge = model.mergeModel;
			assert.strictEqual(model.getResult(), 'taken\na\nmanual\nb\nbase');
			assert.strictEqual(merge.unhandledConflictsCount.get(), 1);
			assert.strictEqual(merge.pendingChangesCount.get(), 0);
			transaction(tx => merge.applyDecisions(merge.modifiedBaseRanges.get(), 2, tx));
			assert.strictEqual(model.getResult(), 'taken\na\nmanual\nb\nright');
		});
	});

	test('only restore pending and ignored decisions for the same saved merge', async () => {
		const base = 'base\ncommon\nclean';
		await testMergeModel({
			languageId: 'plaintext', base, result: base, resetResult: true, reviewChanges: true,
			input1: 'left\ncommon\nclean', input2: 'right\ncommon\nchanged'
		}, async model => {
			const merge = model.mergeModel;
			const [conflict, change] = merge.modifiedBaseRanges.get();
			assert.strictEqual(model.getResult(), base);
			assert.strictEqual(merge.saveReviewState(), undefined);
			transaction(tx => {
				merge.setInputHandled(change, 2, true, tx);
				merge.applyDecisions([conflict], 2, tx);
			});
			await waitForState(merge.isUpToDate, ready => ready);
			const saved = merge.saveReviewState();
			assert.ok(saved);
			const inferFromText = () => transaction(tx => {
				merge.setHandled(conflict, true, tx);
				merge.setHandled(change, false, tx);
			});
			inferFromText();
			merge.restoreReviewState(saved);
			assert.ok(merge.canAcceptInput(conflict, 1));
			assert.strictEqual(merge.pendingChangesCount.get(), 0);
			inferFromText();
			merge.resultTextModel.pushEditOperations(null, [{ range: new Range(2, 1, 2, 7), text: 'edited' }], () => null);
			await waitForState(merge.isUpToDate, ready => ready);
			merge.restoreReviewState(saved);
			assert.ok(merge.isHandled(conflict).get());
			assert.strictEqual(merge.pendingChangesCount.get(), 1);
		});
	});

	test('reopening a saved review in the original layout retains a pending decision', async () => {
		const options = {
			languageId: 'plaintext', base: 'base', input1: 'left', input2: 'right',
			result: 'left', resetResult: 'conflictMarkers'
		} as const;
		await testMergeModel({ ...options, result: options.base, reviewChanges: true }, async first => {
			const merge = first.mergeModel;
			transaction(tx => merge.applyDecisions(merge.modifiedBaseRanges.get(), 1, tx));
			await waitForState(merge.isUpToDate, ready => ready);
			const review = merge.saveReviewState();
			assert.ok(review);
			await testMergeModel(options, reopened => {
				const model = reopened.mergeModel;
				assert.ok(!model.isReviewing);
				model.restoreReviewState(review);
				assert.ok(model.isReviewing);
				assert.strictEqual(model.unhandledConflictsCount.get(), 1);
				assert.strictEqual(reopened.getResult(), 'left');
			});
			await testMergeModel({ ...options, resetResult: false }, disabled => {
				disabled.mergeModel.restoreReviewState(review);
				assert.ok(!disabled.mergeModel.isReviewing);
				assert.strictEqual(disabled.mergeModel.unhandledConflictsCount.get(), 0);
			});
		});
	});

	test('a neighboring manual edit stays outside accept, append, reset and undo', async () => {
		const base = 'start\nbase\nend';
		await testMergeModel({
			languageId: 'plaintext', base, result: base,
			input1: 'start\nleft\nend', input2: 'start\nright\nextra\nend',
			resetResult: 'conflictMarkers', reviewChanges: true
		}, async model => {
			const merge = model.mergeModel;
			const [range] = merge.modifiedBaseRanges.get();
			const ready = () => waitForState(merge.isUpToDate, value => value);
			const lines = () => merge.getLineRangeInResult(range.baseRange).getLines(merge.resultTextModel);
			merge.resultTextModel.pushEditOperations(null, [{ range: new Range(1, 1, 1, 6), text: 'manual' }], () => null);
			await ready();
			assert.deepStrictEqual(lines(), ['base']);
			transaction(tx => merge.applyDecisions([range], 2, tx));
			await ready();
			assert.strictEqual(model.getResult(), 'manual\nright\nextra\nend');
			assert.deepStrictEqual(lines(), ['right', 'extra']);
			transaction(tx => merge.applyDecisions([range], 1, tx));
			await ready();
			assert.strictEqual(model.getResult(), 'manual\nright\nextra\nleft\nend');
			assert.deepStrictEqual(lines(), ['right', 'extra', 'left']);
			await merge.resultTextModel.undo();
			await ready();
			assert.deepStrictEqual(lines(), ['right', 'extra']);
			assert.strictEqual(model.getResult(), 'manual\nright\nextra\nend');
			transaction(tx => merge.resetConflict(range, tx));
			await ready();
			assert.strictEqual(model.getResult(), 'manual\nbase\nend');
			assert.strictEqual(merge.isInputHandled(range, 2).get(), false);
			await merge.resultTextModel.undo();
			await ready();
			assert.strictEqual(model.getResult(), 'manual\nright\nextra\nend');
			assert.strictEqual(merge.isInputHandled(range, 2).get(), true);
		});
	});

	test('resolve applies only order-independent edits and undoes the whole group', async () => {
		const base = 'a = 1, b = 2\ncommon\nx = 1, y = 2\nend';
		await testMergeModel({
			languageId: 'plaintext', base, result: base, resetResult: 'conflictMarkers',
			input1: 'a = 3, b = 2\ncommon\nx = 3, y = 2\nend\nleft',
			input2: 'a = 1, b = 4\ncommon\nx = 1, y = 4\nend\nright'
		}, async model => {
			const merge = model.mergeModel;
			const ranges = merge.modifiedBaseRanges.get();
			assert.deepStrictEqual(ranges.map(r => r.isSimpleConflict), [true, true, false]);
			transaction(tx => merge.applyDecisions(ranges, 'resolve', tx));
			await waitForState(merge.isUpToDate, ready => ready);
			assert.strictEqual(model.getResult(), 'a = 3, b = 4\ncommon\nx = 3, y = 4\nend');
			assert.strictEqual(merge.unhandledConflictsCount.get(), 1);
			await merge.resultTextModel.undo();
			await waitForState(merge.isUpToDate, ready => ready);
			assert.strictEqual(model.getResult(), base);
			assert.strictEqual(merge.unhandledConflictsCount.get(), 3);
			transaction(tx => {
				merge.setInputHandled(ranges[0], 1, true, tx);
				merge.applyDecisions([ranges[1]], 2, tx);
			});
			await waitForState(merge.isUpToDate, ready => ready);
			assert.ok(!ranges.some(r => merge.canResolveSimpleConflict(r)));
		});
	});

	test('resetting a conflict reopens just that range and keeps other resolutions', async () => {
		await testMergeModel({
			languageId: 'plaintext',
			base: 'base\ncommon\nbase',
			input1: 'left\ncommon\nleft',
			input2: 'right\ncommon\nright',
			result: '',
			resetResult: true
		}, model => {
			const merge = model.mergeModel;
			model.toggleConflict(0, 1);
			model.toggleConflict(1, 2);
			assert.strictEqual(merge.unhandledConflictsCount.get(), 0);
			const [first, second] = merge.modifiedBaseRanges.get();
			transaction(tx => merge.resetConflict(first, tx));
			assert.strictEqual(model.getResult(), 'base\ncommon\nright');
			assert.strictEqual(merge.unhandledConflictsCount.get(), 1);
			assert.strictEqual(merge.isInputHandled(first, 1).get(), false);
			assert.strictEqual(merge.isInputHandled(first, 2).get(), false);
			assert.strictEqual(merge.isHandled(second).get(), true);
		});
	});

	test('individual reset keeps text and decisions in one undo step', async () => {
		await testMergeModel({
			languageId: 'plaintext',
			base: 'base',
			input1: 'left',
			input2: 'right',
			result: 'base',
			resetResult: 'conflictMarkers'
		}, async model => {
			const merge = model.mergeModel;
			const [range] = merge.modifiedBaseRanges.get();
			model.toggleConflict(0, 1);
			transaction(tx => merge.resetConflict(range, tx));
			const snapshot = () => [model.getResult(), merge.unhandledConflictsCount.get()];
			await merge.resultTextModel.undo();
			assert.deepStrictEqual(snapshot(), ['left', 0]);
			await merge.resultTextModel.redo();
			assert.deepStrictEqual(snapshot(), ['base', 1]);
		});
	});

	test('reset result undoes text and partially ignored conflicts together, separately from typing', async () => {
		await testMergeModel({
			languageId: 'plaintext',
			base: 'base\ncommon\nbase',
			input1: 'left\ncommon\nleft',
			input2: 'right\ncommon\nright',
			result: 'base\ncommon\nbase',
			resetResult: 'conflictMarkers'
		}, async model => {
			const merge = model.mergeModel;
			const result = merge.resultTextModel;
			const [first, second] = merge.modifiedBaseRanges.get();
			transaction(tx => {
				merge.setInputHandled(first, 1, true, tx);
				merge.setHandled(second, true, tx);
			});
			result.pushEditOperations(null, [{ range: new Range(3, 1, 3, 5), text: 'manual' }], () => null);
			const snapshot = () => [model.getResult(), merge.isInputHandled(first, 1).get(),
				merge.isInputHandled(first, 2).get(), merge.unhandledConflictsCount.get()];
			await merge.reset(result.getVersionId());
			const reset = ['base\ncommon\nbase', false, false, 2];
			assert.deepStrictEqual(snapshot(), reset);
			await result.undo();
			assert.deepStrictEqual(snapshot(), ['base\ncommon\nmanual', true, false, 1]);
			await result.redo();
			assert.deepStrictEqual(snapshot(), reset);
		});
	});

	test('reset cannot overwrite edits made after the user confirmed the result version', async () => {
		await testMergeModel({
			languageId: 'plaintext',
			base: 'base',
			input1: 'left',
			input2: 'right',
			result: 'manual',
			resetResult: 'conflictMarkers'
		}, async model => {
			const merge = model.mergeModel;
			const reset = merge.reset(merge.resultTextModel.getVersionId());
			merge.resultTextModel.setValue('newer manual edit');
			await reset;
			assert.strictEqual(model.getResult(), 'newer manual edit');
		});
	});

	test('initializing from Git markers preserves partial resolutions and other edits', async () => {
		await testMergeModel({
			languageId: 'plaintext',
			base: 'header\ncommon\nbase\ncommon\nbase\nend',
			input1: 'header\ncommon\nincoming\ncommon\nincoming\nend',
			input2: 'header\ncommon\ncurrent\ncommon\ncurrent\nand more\nend',
			result: 'hand edited\ncommon\nresolved manually\ncommon\n<<<<<<< HEAD\ncurrent\nand more\n=======\nincoming\n>>>>>>> feature\nend',
			resetResult: 'conflictMarkers'
		}, model => {
			assert.strictEqual(model.getResult(), 'hand edited\ncommon\nresolved manually\ncommon\nbase\nend');
			assert.strictEqual(model.mergeModel.unhandledConflictsCount.get(), 1);
		});
	});

	test('initializing from diff3 keeps edited markers and replaces intact markers at EOF', async () => {
		const edited = '<<<<<<< HEAD\nhand edited\n=======\nright\n>>>>>>> feature';
		await testMergeModel({
			languageId: 'plaintext',
			base: 'one\ncommon\ntwo',
			input1: 'left\ncommon\nleft',
			input2: 'right\ncommon\nright',
			result: edited + '\ncommon\n<<<<<<< HEAD\nleft\n||||||| base\ntwo\n=======\nright\n>>>>>>> feature',
			resetResult: 'conflictMarkers'
		}, model => {
			assert.strictEqual(model.getResult(), edited + '\ncommon\ntwo');
			assert.strictEqual(model.mergeModel.unhandledConflictsCount.get(), 2);
		});
	});

	test('prepend line', async () => {
		await testMergeModel(
			{
				'languageId': 'plaintext',
				'base': 'line1\nline2',
				'input1': '0\nline1\nline2',
				'input2': '0\nline1\nline2',
				'result': ''
			},
			model => {
				assert.deepStrictEqual(model.getProjections(), {
					base: ['⟦⟧₀line1', 'line2'],
					input1: ['⟦0', '⟧₀line1', 'line2'],
					input2: ['⟦0', '⟧₀line1', 'line2'],
					result: ['⟦⟧{unrecognized}₀'],
				});

				model.toggleConflict(0, 1);
				assert.deepStrictEqual(
					{ result: model.getResult() },
					{ result: '0\nline1\nline2' }
				);

				model.toggleConflict(0, 2);
				assert.deepStrictEqual(
					{ result: model.getResult() },
					({ result: '0\n0\nline1\nline2' })
				);
			}
		);
	});

	test('empty base', async () => {
		await testMergeModel(
			{
				'languageId': 'plaintext',
				'base': '',
				'input1': 'input1',
				'input2': 'input2',
				'result': ''
			},
			model => {
				assert.deepStrictEqual(model.getProjections(), {
					base: ['⟦⟧₀'],
					input1: ['⟦input1⟧₀'],
					input2: ['⟦input2⟧₀'],
					result: ['⟦⟧{base}₀'],
				});

				model.toggleConflict(0, 1);
				assert.deepStrictEqual(
					{ result: model.getResult() },
					({ result: 'input1' })
				);

				model.toggleConflict(0, 2);
				assert.deepStrictEqual(
					{ result: model.getResult() },
					({ result: 'input2' })
				);
			}
		);
	});

	test('can merge word changes', async () => {
		await testMergeModel(
			{
				'languageId': 'plaintext',
				'base': 'hello',
				'input1': 'hallo',
				'input2': 'helloworld',
				'result': ''
			},
			model => {
				assert.deepStrictEqual(model.getProjections(), {
					base: ['⟦hello⟧₀'],
					input1: ['⟦hallo⟧₀'],
					input2: ['⟦helloworld⟧₀'],
					result: ['⟦⟧{unrecognized}₀'],
				});

				model.toggleConflict(0, 1);
				model.toggleConflict(0, 2);

				assert.deepStrictEqual(
					{ result: model.getResult() },
					{ result: 'halloworld' }
				);
			}
		);

	});

	test('can combine insertions at end of document', async () => {
		await testMergeModel(
			{
				'languageId': 'plaintext',
				'base': 'Zürich\nBern\nBasel\nChur\nGenf\nThun',
				'input1': 'Zürich\nBern\nChur\nDavos\nGenf\nThun\nfunction f(b:boolean) {}',
				'input2': 'Zürich\nBern\nBasel (FCB)\nChur\nGenf\nThun\nfunction f(a:number) {}',
				'result': 'Zürich\nBern\nBasel\nChur\nDavos\nGenf\nThun'
			},
			model => {
				assert.deepStrictEqual(model.getProjections(), {
					base: ['Zürich', 'Bern', '⟦Basel', '⟧₀Chur', '⟦⟧₁Genf', 'Thun⟦⟧₂'],
					input1: [
						'Zürich',
						'Bern',
						'⟦⟧₀Chur',
						'⟦Davos',
						'⟧₁Genf',
						'Thun',
						'⟦function f(b:boolean) {}⟧₂',
					],
					input2: [
						'Zürich',
						'Bern',
						'⟦Basel (FCB)',
						'⟧₀Chur',
						'⟦⟧₁Genf',
						'Thun',
						'⟦function f(a:number) {}⟧₂',
					],
					result: [
						'Zürich',
						'Bern',
						'⟦Basel',
						'⟧{base}₀Chur',
						'⟦Davos',
						'⟧{1✓}₁Genf',
						'Thun⟦⟧{base}₂',
					],
				});

				model.toggleConflict(2, 1);
				model.toggleConflict(2, 2);

				assert.deepStrictEqual(
					{ result: model.getResult() },
					{
						result:
							'Zürich\nBern\nBasel\nChur\nDavos\nGenf\nThun\nfunction f(b:boolean) {}\nfunction f(a:number) {}',
					}
				);
			}
		);
	});

	test('conflicts are reset', async () => {
		await testMergeModel(
			{
				'languageId': 'typescript',
				'base': `import { h } from 'vs/base/browser/dom';\nimport { Disposable, IDisposable } from 'vs/base/common/lifecycle';\nimport { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';\nimport { EditorOption } from 'vs/editor/common/config/editorOptions';\nimport { autorun, IReader, observableFromEvent, ObservableValue } from 'vs/workbench/contrib/audioCues/browser/observable';\nimport { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';\n`,
				'input1': `import { h } from 'vs/base/browser/dom';\nimport { Disposable, IDisposable } from 'vs/base/common/lifecycle';\nimport { observableSignalFromEvent } from 'vs/base/common/observable';\nimport { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';\nimport { autorun, IReader, observableFromEvent } from 'vs/workbench/contrib/audioCues/browser/observable';\nimport { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';\n`,
				'input2': `import { h } from 'vs/base/browser/dom';\nimport { Disposable, IDisposable } from 'vs/base/common/lifecycle';\nimport { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';\nimport { autorun, IReader, observableFromEvent, ObservableValue } from 'vs/workbench/contrib/audioCues/browser/observable';\nimport { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';\n`,
				'result': `import { h } from 'vs/base/browser/dom';\r\nimport { Disposable, IDisposable } from 'vs/base/common/lifecycle';\r\nimport { observableSignalFromEvent } from 'vs/base/common/observable';\r\nimport { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';\r\n<<<<<<< Updated upstream\r\nimport { autorun, IReader, observableFromEvent, ObservableValue } from 'vs/workbench/contrib/audioCues/browser/observable';\r\n=======\r\nimport { autorun, IReader, observableFromEvent } from 'vs/workbench/contrib/audioCues/browser/observable';\r\n>>>>>>> Stashed changes\r\nimport { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';\r\n`
			},
			model => {
				assert.deepStrictEqual(model.getProjections(), {
					base: [
						`import { h } from 'vs/base/browser/dom';`,
						`import { Disposable, IDisposable } from 'vs/base/common/lifecycle';`,
						`⟦⟧₀import { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';`,
						`⟦import { EditorOption } from 'vs/editor/common/config/editorOptions';`,
						`import { autorun, IReader, observableFromEvent, ObservableValue } from 'vs/workbench/contrib/audioCues/browser/observable';`,
						`⟧₁import { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';`,
						'',
					],
					input1: [
						`import { h } from 'vs/base/browser/dom';`,
						`import { Disposable, IDisposable } from 'vs/base/common/lifecycle';`,
						`⟦import { observableSignalFromEvent } from 'vs/base/common/observable';`,
						`⟧₀import { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';`,
						`⟦import { autorun, IReader, observableFromEvent } from 'vs/workbench/contrib/audioCues/browser/observable';`,
						`⟧₁import { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';`,
						'',
					],
					input2: [
						`import { h } from 'vs/base/browser/dom';`,
						`import { Disposable, IDisposable } from 'vs/base/common/lifecycle';`,
						`⟦⟧₀import { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';`,
						`⟦import { autorun, IReader, observableFromEvent, ObservableValue } from 'vs/workbench/contrib/audioCues/browser/observable';`,
						`⟧₁import { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';`,
						'',
					],
					result: [
						`import { h } from 'vs/base/browser/dom';`,
						`import { Disposable, IDisposable } from 'vs/base/common/lifecycle';`,
						`⟦import { observableSignalFromEvent } from 'vs/base/common/observable';`,
						`⟧{1✓}₀import { CodeEditorWidget } from 'vs/editor/browser/widget/codeEditorWidget';`,
						'⟦<<<<<<< Updated upstream',
						`import { autorun, IReader, observableFromEvent, ObservableValue } from 'vs/workbench/contrib/audioCues/browser/observable';`,
						'=======',
						`import { autorun, IReader, observableFromEvent } from 'vs/workbench/contrib/audioCues/browser/observable';`,
						'>>>>>>> Stashed changes',
						`⟧{unrecognized}₁import { LineRange } from 'vs/workbench/contrib/mergeEditor/browser/model/lineRange';`,
						'',
					],
				});
			}
		);
	});

	test('auto-solve equal edits', async () => {
		await testMergeModel(
			{
				'languageId': 'javascript',
				'base': `const { readFileSync } = require('fs');\n\nlet paths = process.argv.slice(2);\nmain(paths);\n\nfunction main(paths) {\n    // print the welcome message\n    printMessage();\n\n    let data = getLineCountInfo(paths);\n    console.log("Lines: " + data.totalLineCount);\n}\n\n/**\n * Prints the welcome message\n*/\nfunction printMessage() {\n    console.log("Welcome To Line Counter");\n}\n\n/**\n * @param {string[]} paths\n*/\nfunction getLineCountInfo(paths) {\n    let lineCounts = paths.map(path => ({ path, count: getLinesLength(readFileSync(path, 'utf8')) }));\n    return {\n        totalLineCount: lineCounts.reduce((acc, { count }) => acc + count, 0),\n        lineCounts,\n    };\n}\n\n/**\n * @param {string} str\n */\nfunction getLinesLength(str) {\n    return str.split('\\n').length;\n}\n`,
				'input1': `const { readFileSync } = require('fs');\n\nlet paths = process.argv.slice(2);\nmain(paths);\n\nfunction main(paths) {\n    // print the welcome message\n    printMessage();\n\n    const data = getLineCountInfo(paths);\n    console.log("Lines: " + data.totalLineCount);\n}\n\nfunction printMessage() {\n    console.log("Welcome To Line Counter");\n}\n\n/**\n * @param {string[]} paths\n*/\nfunction getLineCountInfo(paths) {\n    let lineCounts = paths.map(path => ({ path, count: getLinesLength(readFileSync(path, 'utf8')) }));\n    return {\n        totalLineCount: lineCounts.reduce((acc, { count }) => acc + count, 0),\n        lineCounts,\n    };\n}\n\n/**\n * @param {string} str\n */\nfunction getLinesLength(str) {\n    return str.split('\\n').length;\n}\n`,
				'input2': `const { readFileSync } = require('fs');\n\nlet paths = process.argv.slice(2);\nrun(paths);\n\nfunction run(paths) {\n    // print the welcome message\n    printMessage();\n\n    const data = getLineCountInfo(paths);\n    console.log("Lines: " + data.totalLineCount);\n}\n\nfunction printMessage() {\n    console.log("Welcome To Line Counter");\n}\n\n/**\n * @param {string[]} paths\n*/\nfunction getLineCountInfo(paths) {\n    let lineCounts = paths.map(path => ({ path, count: getLinesLength(readFileSync(path, 'utf8')) }));\n    return {\n        totalLineCount: lineCounts.reduce((acc, { count }) => acc + count, 0),\n        lineCounts,\n    };\n}\n\n/**\n * @param {string} str\n */\nfunction getLinesLength(str) {\n    return str.split('\\n').length;\n}\n`,
				'result': '<<<<<<< uiae\n>>>>>>> Stashed changes',
				resetResult: true,
			},
			async model => {
				await model.mergeModel.reset();

				assert.deepStrictEqual(model.getResult(), `const { readFileSync } = require('fs');\n\nlet paths = process.argv.slice(2);\nrun(paths);\n\nfunction run(paths) {\n    // print the welcome message\n    printMessage();\n\n    const data = getLineCountInfo(paths);\n    console.log("Lines: " + data.totalLineCount);\n}\n\nfunction printMessage() {\n    console.log("Welcome To Line Counter");\n}\n\n/**\n * @param {string[]} paths\n*/\nfunction getLineCountInfo(paths) {\n    let lineCounts = paths.map(path => ({ path, count: getLinesLength(readFileSync(path, 'utf8')) }));\n    return {\n        totalLineCount: lineCounts.reduce((acc, { count }) => acc + count, 0),\n        lineCounts,\n    };\n}\n\n/**\n * @param {string} str\n */\nfunction getLinesLength(str) {\n    return str.split('\\n').length;\n}\n`);
			}
		);
	});
});

async function testMergeModel(
	options: MergeModelOptions,
	fn: (model: MergeModelInterface) => void | Promise<void>
): Promise<void> {
	const disposables = new DisposableStore();
	const modelInterface = disposables.add(
		new MergeModelInterface(options, createModelServices(disposables))
	);
	try {
		await modelInterface.mergeModel.onInitialized;
		await fn(modelInterface);
	} finally {
		disposables.dispose();
	}
}

interface MergeModelOptions {
	languageId: string;
	input1: string;
	input2: string;
	base: string;
	result: string;
	resetResult?: boolean | 'conflictMarkers';
	reviewChanges?: boolean;
}

function toSmallNumbersDec(value: number): string {
	const smallNumbers = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉'];
	return value.toString().split('').map(c => smallNumbers[parseInt(c)]).join('');
}

class MergeModelInterface extends Disposable {
	public readonly mergeModel: MergeEditorModel;

	constructor(options: MergeModelOptions, instantiationService: IInstantiationService) {
		super();
		const input1TextModel = this._register(createTextModel(options.input1, options.languageId));
		const input2TextModel = this._register(createTextModel(options.input2, options.languageId));
		const baseTextModel = this._register(createTextModel(options.base, options.languageId));
		// Edits and handled flags must share the same undo/redo service.
		const resultTextModel = this._register(instantiateTextModel(instantiationService, options.result, options.languageId));

		const diffComputer: IMergeDiffComputer = {
			async computeDiff(textModel1: ITextModel, textModel2: ITextModel, reader: IReader): Promise<IMergeDiffComputerResult> {
				const result = await linesDiffComputers.getLegacy().computeDiff(
					textModel1.getLinesContent(),
					textModel2.getLinesContent(),
					{ ignoreTrimWhitespace: false, maxComputationTimeMs: 10000, computeMoves: false }
				);
				const changes = result.changes.map(c =>
					new DetailedLineRangeMapping(
						toLineRange(c.original),
						textModel1,
						toLineRange(c.modified),
						textModel2,
						c.innerChanges?.map(ic => toRangeMapping(ic)).filter(isDefined)
					)
				);
				return {
					diffs: changes
				};
			}
		};

		this.mergeModel = this._register(instantiationService.createInstance(MergeEditorModel,
			baseTextModel,
			{
				textModel: input1TextModel,
				description: '',
				detail: '',
				title: '',
			},
			{
				textModel: input2TextModel,
				description: '',
				detail: '',
				title: '',
			},
			resultTextModel,
			diffComputer,
			{
				resetResult: options.resetResult || false,
				reviewChanges: options.reviewChanges
			},
			new MergeEditorTelemetry(NullTelemetryService),
		));
	}

	getProjections(): unknown {
		interface LabeledRange {
			range: Range;
			label: string;
		}
		function applyRanges(textModel: ITextModel, ranges: LabeledRange[]): void {
			textModel.applyEdits(ranges.map(({ range, label }) => ({
				range: range,
				text: `⟦${textModel.getValueInRange(range)}⟧${label}`,
			})));
		}
		const baseRanges = this.mergeModel.modifiedBaseRanges.get();

		const baseTextModel = createTextModel(this.mergeModel.base.getValue());
		applyRanges(
			baseTextModel,
			baseRanges.map<LabeledRange>((r, idx) => ({
				range: r.baseRange.toExclusiveRange(),
				label: toSmallNumbersDec(idx),
			}))
		);

		const input1TextModel = createTextModel(this.mergeModel.input1.textModel.getValue());
		applyRanges(
			input1TextModel,
			baseRanges.map<LabeledRange>((r, idx) => ({
				range: r.input1Range.toExclusiveRange(),
				label: toSmallNumbersDec(idx),
			}))
		);

		const input2TextModel = createTextModel(this.mergeModel.input2.textModel.getValue());
		applyRanges(
			input2TextModel,
			baseRanges.map<LabeledRange>((r, idx) => ({
				range: r.input2Range.toExclusiveRange(),
				label: toSmallNumbersDec(idx),
			}))
		);

		const resultTextModel = createTextModel(this.mergeModel.resultTextModel.getValue());
		applyRanges(
			resultTextModel,
			baseRanges.map<LabeledRange>((r, idx) => ({
				range: this.mergeModel.getLineRangeInResult(r.baseRange).toExclusiveRange(),
				label: `{${this.mergeModel.getState(r).get()}}${toSmallNumbersDec(idx)}`,
			}))
		);

		const result = {
			base: baseTextModel.getValue(EndOfLinePreference.LF).split('\n'),
			input1: input1TextModel.getValue(EndOfLinePreference.LF).split('\n'),
			input2: input2TextModel.getValue(EndOfLinePreference.LF).split('\n'),
			result: resultTextModel.getValue(EndOfLinePreference.LF).split('\n'),
		};
		baseTextModel.dispose();
		input1TextModel.dispose();
		input2TextModel.dispose();
		resultTextModel.dispose();
		return result;
	}

	toggleConflict(conflictIdx: number, inputNumber: 1 | 2): void {
		const baseRange = this.mergeModel.modifiedBaseRanges.get()[conflictIdx];
		if (!baseRange) {
			throw new Error();
		}
		const state = this.mergeModel.getState(baseRange).get();
		transaction(tx => {
			this.mergeModel.setState(baseRange, state.toggle(inputNumber), true, tx);
		});
	}

	getResult(): string {
		return this.mergeModel.resultTextModel.getValue();
	}
}
