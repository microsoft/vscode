/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { formatFusionPassDuration, getFusionPassAnswerIndex, getFusionPassCreditRows, getFusionPassLabel, getFusionPassOutcome, getFusionPassSentence, isFusionPassMovedPast, type IFusionPassState } from '../../common/chatFusionPasses.js';

suite('chatFusionPasses', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('names each pass and its sentence as the GitHub Copilot app does', () => {
		const kinds = ['primary', 'judge', 'repair', 'draft', 'critic', 'revision', 'follow_up'];
		assert.deepStrictEqual(kinds.map(kind => [
			getFusionPassLabel(kind),
			getFusionPassSentence(kind, 'running', 'Model'),
			getFusionPassSentence(kind, 'succeeded', 'Model'),
			getFusionPassSentence(kind, 'failed', 'Model'),
		]), [
			['Main pass', 'Fusion is responding with Model', 'Fusion responded with Model', 'Fusion was responding with Model'],
			['Review pass', 'Fusion is reviewing with Model', 'Fusion reviewed with Model', 'Fusion was reviewing with Model'],
			['Fix pass', 'Fusion is applying fixes with Model', 'Fusion applied fixes with Model', 'Fusion was applying fixes with Model'],
			['Draft pass', 'Fusion is drafting with Model', 'Fusion drafted with Model', 'Fusion was drafting with Model'],
			['Critique pass', 'Fusion is reviewing the draft with Model', 'Fusion reviewed the draft with Model', 'Fusion was reviewing the draft with Model'],
			['Revision pass', 'Fusion is revising with Model', 'Fusion revised with Model', 'Fusion was revising with Model'],
			['Follow-up pass', 'Fusion is continuing with Model', 'Fusion continued with Model', 'Fusion was continuing with Model'],
		]);
	});

	test('spells out outcomes as text', () => {
		assert.deepStrictEqual({
			approved: getFusionPassOutcome('succeeded', 'approved', undefined),
			changesRequested: getFusionPassOutcome('succeeded', 'changesRequested', undefined),
			plain: getFusionPassOutcome('succeeded', undefined, undefined),
			stopped: getFusionPassOutcome('cancelled', 'approved', undefined),
			failed: getFusionPassOutcome('failed', undefined, 'Rate limited'),
			failedWithoutReason: getFusionPassOutcome('failed', undefined, undefined),
			running: getFusionPassOutcome('running', undefined, undefined),
		}, {
			approved: { beside: 'Approved' },
			changesRequested: { beside: 'Changes requested' },
			plain: {},
			stopped: { beside: 'Stopped' },
			failed: { line: 'Failed: Rate limited' },
			failedWithoutReason: { line: 'Failed' },
			running: {},
		});
		assert.deepStrictEqual([formatFusionPassDuration(450), formatFusionPassDuration(8200), formatFusionPassDuration(65_000)], ['<1s', '8s', '1m 5s']);
	});

	suite('collapse rule', () => {
		const pass = (id: string, phaseKind: string, status: IFusionPassState['status'], hasOutput = true, extra: Partial<IFusionPassState> = {}): IFusionPassState =>
		({ id, phaseKind, status, hasOutput, scope: phaseKind === 'judge' || phaseKind === 'critic' ? 'review' : 'root', ...extra });
		const movedPast = (passes: IFusionPassState[], runEnded: boolean) => passes.map((_, index) => isFusionPassMovedPast(passes, index, runEnded));

		test('keeps the running pass and passes without output open', () => {
			assert.deepStrictEqual(movedPast([pass('a', 'primary', 'running'), pass('b', 'judge', 'running', false)], false), [false, false]);
		});

		test('a review does not move the run past the pass it reviews', () => {
			const cascade = [pass('a', 'primary', 'succeeded'), pass('b', 'judge', 'succeeded')];
			assert.deepStrictEqual(movedPast(cascade, false), [false, false]);
		});

		test('a later pass showing output closes the passes before it', () => {
			const critique = [pass('a', 'draft', 'succeeded'), pass('b', 'critic', 'succeeded'), pass('c', 'revision', 'running')];
			assert.deepStrictEqual(movedPast(critique, false), [true, true, false]);
			const notYet = [pass('a', 'draft', 'succeeded'), pass('b', 'critic', 'succeeded'), pass('c', 'revision', 'running', false)];
			assert.deepStrictEqual(movedPast(notYet, false), [false, false, false]);
		});

		test('once the run ends every finished pass but the answer closes, and the answer is the last main pass that succeeded', () => {
			const approved = [pass('a', 'primary', 'succeeded'), pass('b', 'judge', 'succeeded')];
			const fixed = [pass('a', 'primary', 'succeeded'), pass('b', 'judge', 'succeeded'), pass('c', 'repair', 'succeeded')];
			const fixFailed = [pass('a', 'primary', 'succeeded'), pass('b', 'judge', 'succeeded'), pass('c', 'repair', 'failed')];
			assert.deepStrictEqual({
				approved: [getFusionPassAnswerIndex(approved, true), movedPast(approved, true)],
				fixed: [getFusionPassAnswerIndex(fixed, true), movedPast(fixed, true)],
				fixFailed: [getFusionPassAnswerIndex(fixFailed, true), movedPast(fixFailed, true)],
				running: getFusionPassAnswerIndex(approved, false),
			}, {
				approved: [0, [false, true]],
				fixed: [2, [true, true, false]],
				fixFailed: [0, [false, true, true]],
				running: undefined,
			});
		});

		test('never closes a pass that handed work to another session or agent', () => {
			assert.deepStrictEqual(movedPast([pass('a', 'draft', 'succeeded', true, { handedOff: true }), pass('b', 'revision', 'succeeded')], true), [false, false]);
		});

		test('a run that ended without an answer keeps its last main pass open', () => {
			assert.deepStrictEqual({
				stopped: movedPast([pass('a', 'primary', 'cancelled')], true),
				failedFix: movedPast([pass('a', 'primary', 'failed'), pass('b', 'judge', 'succeeded'), pass('c', 'repair', 'failed')], true),
			}, {
				stopped: [false],
				failedFix: [true, true, false],
			});
		});
	});

	suite('AI credits per step and model', () => {
		test('needs two passes and a reported cost', () => {
			assert.deepStrictEqual([
				getFusionPassCreditRows([{ phaseKind: 'primary', status: 'succeeded', model: 'a', modelName: 'A', credits: 1 }], 1),
				getFusionPassCreditRows([{ phaseKind: 'primary', status: 'succeeded', model: 'a', modelName: 'A' }, { phaseKind: 'judge', status: 'succeeded', model: 'b', modelName: 'B' }], 1),
			], [undefined, undefined]);
		});

		test('sums the same step and model, marks steps that did not finish, and adds up to the total', () => {
			const rows = getFusionPassCreditRows([
				{ phaseKind: 'draft', status: 'succeeded', model: 'a', modelName: 'A', credits: 0.44 },
				{ phaseKind: 'critic', status: 'succeeded', model: 'b', modelName: 'B', credits: 0.06 },
				{ phaseKind: 'critic', status: 'succeeded', model: 'b', modelName: 'B', credits: 0.05 },
				{ phaseKind: 'repair', status: 'failed', model: 'a', modelName: 'A', credits: 0.21 },
				{ phaseKind: 'revision', status: 'cancelled', model: 'a', modelName: 'A', credits: 0.34 },
				{ phaseKind: 'follow_up', status: 'running', model: 'a', modelName: 'A' },
			], 1.4);
			assert.deepStrictEqual(rows?.map(row => [row.label, row.modelName, row.credits]), [
				['Draft', 'A', 0.5],
				['Critique', 'B', 0.1],
				['Fix (failed)', 'A', 0.2],
				['Revision (stopped)', 'A', 0.3],
				['Follow-up (running)', 'A', 0],
				['Routing', 'Copilot Fusion', 0.3],
			]);
			assert.strictEqual(Math.round(rows!.reduce((sum, row) => sum + row.credits, 0) * 10), 14);
		});

		test('leaves out a routing row when nothing was billed outside the passes', () => {
			const rows = getFusionPassCreditRows([
				{ phaseKind: 'primary', status: 'succeeded', model: 'a', modelName: 'A', credits: 9.116674 },
				{ phaseKind: 'judge', status: 'succeeded', model: 'b', modelName: 'B', credits: 0.0939043 },
			], 9.2105783);
			assert.deepStrictEqual(rows?.map(row => [row.label, row.credits]), [['Answer', 9.1], ['Review', 0.1]]);
		});

		test('gives a step stopped before its cost was reported the rest of the total', () => {
			const rows = getFusionPassCreditRows([
				{ phaseKind: 'draft', status: 'succeeded', model: 'a', modelName: 'A', credits: 4.2 },
				{ phaseKind: 'critic', status: 'succeeded', model: 'b', modelName: 'B', credits: 0.1 },
				{ phaseKind: 'revision', status: 'cancelled', model: 'a', modelName: 'A' },
			], 6);
			assert.deepStrictEqual(rows?.map(row => [row.label, row.credits]), [['Draft', 4.2], ['Critique', 0.1], ['Revision (stopped)', 1.7]]);
		});
	});
});
